"""Phase 3 and files answered with 403: one ``MediaRun`` per sync, settled once
after the last download, so such a file counts only beside a fetched one."""

from __future__ import annotations

import asyncio
import copy
import threading
from datetime import datetime, timedelta, timezone
from functools import partial
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest
import time_machine
from pysaka import Client, MediaRun, SyncManager

from backend.services.sync_service import SyncService
from backend.tests import test_sync_call_popup as popup
from backend.tests import test_sync_interruption as interruption
from backend.tests.test_sync_outcome import (
    BEFORE,
    MEMBERS,
    _files_that_fail,
    _manager,
    _room,
    _sync,
)
from backend.tests.test_sync_service_core import (
    _make_message,
    _make_metadata,
    _run_start_sync,
)

pytestmark = pytest.mark.asyncio

ROOMS = [_room(100)]
START = datetime(2026, 12, 1, tzinfo=timezone.utc)
REFUSED = 11
LEFT_OUT = {"rooms": 0, "files": 1}


# --- pysaka's real SyncManager and download code; only the network is a stand-in ---


def _picture(message_id: int, published_at: str) -> dict[str, Any]:
    return {
        **_make_message(message_id, 1, published_at),
        "type": "picture",
        "text": "",
        "file": f"https://cdn.example/{message_id}.jpg",
    }


def _client(asked: list[str]) -> MagicMock:
    """Every file is fetched except ``REFUSED``, which is answered with 403."""

    async def get_media(
        _session: Any, url: str, part: Path
    ) -> tuple[int, int, None, None]:
        # pysaka 0.5.3 streams a body into ``part`` and answers with its size.
        asked.append(url.rsplit("/", 1)[-1])
        if url.endswith(f"/{REFUSED}.jpg"):
            return 403, 0, None, None
        part.write_bytes(b"picture")
        return 200, len(b"picture"), None, None

    real = Client(access_token="tok")
    real._get_media = get_media
    client = _manager(ROOMS).client
    client.get_past_messages = AsyncMock(return_value=[])
    # One attempt per sync: the waits between attempts are pysaka's own subject.
    client.download_file = partial(real.download_file, retries=1)
    client.take_unavailable_reason = real.take_unavailable_reason
    return client


async def _syncs_20_hours_apart(
    tmp_path: Path, count: int, *, with_fetched: bool
) -> list[dict[str, Any]]:
    """Run ``count`` syncs; ``with_fetched`` adds one new, good picture to each."""
    archive = tmp_path / "日向坂46"
    archive.mkdir()
    asked: list[str] = []
    client = _client(asked)
    messages = [_picture(REFUSED, "2026-11-20T05:00:00Z")]
    metadata: dict[str, Any] = _make_metadata(last_sync=BEFORE)
    seen: list[dict[str, Any]] = []
    for n in range(count):
        if with_fetched:
            messages.append(_picture(20 + n, f"2026-11-20T06:0{n}:00Z"))
        client.get_messages = AsyncMock(return_value=copy.deepcopy(messages))
        asked.clear()
        progress = MagicMock()
        saved: dict[str, Any] = {}
        now = START + n * timedelta(hours=20)
        with time_machine.travel(now, tick=False):
            manager = SyncManager(client, archive)
            manager.mark_history_scanned(100)
            # Keep the run to messages: no profile images or letters requests.
            manager._archive_profile_images_safely = AsyncMock()
            manager.sync_letters = AsyncMock(return_value=0)
            assert await _run_start_sync(
                SyncService(),
                tmp_path,
                groups=ROOMS,
                members=MEMBERS,
                mock_manager=manager,
                metadata=copy.deepcopy(metadata),
                saved=saved,
                progress_mock=progress,
            )
        metadata = copy.deepcopy(saved)
        progress.complete.assert_called_once()
        # Read back from disk: the settle must have saved what it counted.
        stored = SyncManager(client, archive).sync_state["100_1"]
        record = (stored.get("unavailable_media") or {}).get(str(REFUSED)) or {}
        seen.append(
            {
                "asked": sorted(asked),
                "tries": record.get("tries"),
                "reason": record.get("reason"),
                "left_out": progress.complete.call_args.kwargs.get("left_out"),
                "complete": saved["last_sync"] == now.isoformat(),
                "partial": "last_partial_sync" in saved,
                "given_up": saved.get("given_up_files"),
            }
        )
    return seen


async def test_a_403_beside_a_fetched_file_is_given_up_at_the_fifth_sync(tmp_path):
    seen = await _syncs_20_hours_apart(tmp_path, 6, with_fetched=True)
    waiting = {
        "reason": "http_403",
        "left_out": LEFT_OUT,
        "complete": False,
        "partial": True,
        "given_up": None,
    }
    done = {
        "tries": 5,
        "reason": "http_403",
        "left_out": None,
        "complete": True,
        "partial": False,
        "given_up": 1,
    }
    assert seen == [
        *(
            {**waiting, "tries": n + 1, "asked": ["11.jpg", f"2{n}.jpg"]}
            for n in range(4)
        ),
        # Given up by this sync's own settle, so it is complete already.
        {**done, "asked": ["11.jpg", "24.jpg"]},
        {**done, "asked": ["25.jpg"]},
    ]


async def test_a_sync_whose_only_file_answers_403_counts_nothing(tmp_path):
    seen = await _syncs_20_hours_apart(tmp_path, 6, with_fetched=False)
    assert (
        seen
        == [
            {
                "asked": ["11.jpg"],
                "tries": None,
                "reason": None,
                "left_out": LEFT_OUT,
                "complete": False,
                "partial": True,
                "given_up": None,
            }
        ]
        * 6
    )


# --- the wiring --------------------------------------------------------------------


def _runs(manager: MagicMock) -> list[Any]:
    """The ``run`` of every download call, in order."""
    return [c.kwargs.get("run") for c in manager.process_media_queue.await_args_list]


async def test_the_popup_voice_and_the_chunks_share_one_run(tmp_path):
    member_dir = tmp_path / "日向坂46" / "messages" / "1 g" / "2 m"
    pictures = [(i, "picture") for i in range(11, 71)]  # two chunks
    manager, seen = popup._manager(member_dir, items=[(10, "voice"), *pictures])
    order: list[str] = []
    settled_in: list[threading.Thread] = []
    download = manager.process_media_queue.side_effect

    async def media(*args: Any, **kwargs: Any) -> Any:
        order.append("media")
        return await download(*args, **kwargs)

    def settle(_run: MediaRun) -> dict[str, int]:
        order.append("settle")
        settled_in.append(threading.current_thread())
        return {"held": 0, "fetched": 61, "counted": 0}

    def given_up() -> list[dict[str, Any]]:
        order.append("given_up")
        return []

    manager.process_media_queue = AsyncMock(side_effect=media)
    manager.settle_media_run = MagicMock(side_effect=settle)
    manager.given_up_media = MagicMock(side_effect=given_up)
    _, tasks = await popup._run(tmp_path, manager)
    await popup._close(tasks)

    assert [len(ids) for ids in seen] == [1, 50, 10]
    runs = _runs(manager)
    assert isinstance(runs[0], MediaRun)
    assert all(run is runs[0] for run in runs)
    manager.settle_media_run.assert_called_once()
    assert manager.settle_media_run.call_args.args[0] is runs[0]
    # Before the list that decides which failed files are left for the next sync.
    assert order == ["given_up", "media", "media", "media", "settle", "given_up"]
    assert settled_in == [threading.current_thread()]  # on the event loop


@pytest.mark.parametrize("exc", [asyncio.CancelledError(), RuntimeError("disk")])
async def test_a_sync_stopped_in_phase_3_does_not_settle(tmp_path, exc):
    member_dir = interruption._member_dir(tmp_path)
    manager = interruption._manager(
        member_dir,
        list(range(1, 61)),
        interruption._stopping_after_first_chunk(member_dir, exc),
    )
    sync = _run_start_sync(
        SyncService(),
        tmp_path,
        groups=interruption.GROUPS,
        members=interruption.MEMBERS,
        mock_manager=manager,
    )
    if isinstance(exc, asyncio.CancelledError):
        with pytest.raises(asyncio.CancelledError):
            await sync
    else:
        assert await sync is False
    runs = _runs(manager)
    assert len(runs) == 2 and isinstance(runs[0], MediaRun)
    manager.settle_media_run.assert_not_called()


async def test_every_sync_gets_a_new_run(tmp_path):
    service = SyncService()
    member_dir = tmp_path / "日向坂46" / "messages" / "100 r" / "1 m"
    runs: list[Any] = []
    for _ in range(2):
        manager = _manager(ROOMS)
        _files_that_fail(manager, member_dir, [REFUSED])
        assert await _run_start_sync(
            service, tmp_path, groups=ROOMS, members=MEMBERS, mock_manager=manager
        )
        runs += _runs(manager)
        manager.settle_media_run.assert_called_once()
    first, second = runs
    assert isinstance(first, MediaRun) and isinstance(second, MediaRun)
    assert first is not second


async def test_a_sync_without_media_settles_nothing(tmp_path):
    manager = _manager(ROOMS)
    done, _, _, _ = await _sync(tmp_path, manager, ROOMS)
    assert done is True
    manager.process_media_queue.assert_not_awaited()
    manager.settle_media_run.assert_not_called()


async def test_a_failing_settle_does_not_fail_the_sync(tmp_path):
    manager = _manager(ROOMS)
    member_dir = tmp_path / "日向坂46" / "messages" / "100 r" / "1 m"
    _files_that_fail(manager, member_dir, [REFUSED])
    manager.settle_media_run = MagicMock(side_effect=OSError("C:/Users/花子/x.jpg"))
    done, progress, saved, logs = await _sync(tmp_path, manager, ROOMS)
    assert done is True
    progress.error.assert_not_called()
    # The file failed and was not counted: it is left for the next sync.
    progress.complete.assert_called_once_with(left_out=LEFT_OUT)
    assert saved["last_partial_sync"] > BEFORE
    manager.finalize_deferred_media.assert_called_once_with()
    (line,) = [e for e in logs if e["event"] == "media_run_settle_failed"]
    assert (line["log_level"], line["error_type"]) == ("warning", "OSError")
    assert "sync_service.py:" in line["origin"]
    assert "花子" not in str(logs)
