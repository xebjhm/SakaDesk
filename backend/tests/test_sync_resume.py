"""What an interrupted sync keeps: rooms read to the end, the cursors of media
that landed, and the list of media still owed."""

from __future__ import annotations

import asyncio
import json
import threading
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from pysaka import MediaRun, SessionExpiredError, StorageFullError, SyncManager
from structlog.testing import capture_logs

from backend.services.sync_service import SyncService
from backend.tests import test_sync_call_popup as popup
from backend.tests.test_sync_outcome import (
    MEMBERS,
    _assert_stopped_for_storage,
    _manager,
    _room,
    _sync,
)
from backend.tests.test_sync_service_core import (
    _make_message,
    _minus_overlap,
    _run_start_sync,
)

pytestmark = pytest.mark.asyncio

SS = "backend.services.sync_service"


def _item(tmp_path: Path, gid: int, mid: int) -> dict[str, Any]:
    member_dir = (
        tmp_path / "日向坂46" / "messages" / f"{gid} 部屋{gid}" / "1 空野 ひかり"
    )
    return {
        "message_id": mid,
        "member_dir": member_dir,
        "media_type": "picture",
        "url": f"https://cdn.example/{mid}.jpg",
        "path": member_dir / "picture" / f"{mid}.jpg",
        "timestamp": "2026-11-20T05:00:00Z",
        "state_key": f"{gid}_1",
    }


def _recording(
    tmp_path: Path, gids: list[int], *, files: int = 1, scanned: bool = False
) -> tuple[MagicMock, list[str]]:
    """A manager without any cursor whose rooms queue ``files`` pictures each, and
    the order of the calls that matter here. Every file is fetched."""
    manager = _manager([_room(gid) for gid in gids])
    order: list[str] = []
    manager.get_last_ts = MagicMock(return_value=None)
    manager.history_scanned = MagicMock(return_value=scanned)

    async def sync_member(_session, group, _member, queue, **_kwargs):
        order.append(f"sync_member:{group['id']}")
        queue.extend(
            _item(tmp_path, group["id"], group["id"] * 1000 + n) for n in range(files)
        )
        return files

    async def process(_session, queue, item_callback=None, run=None):
        order.append("process_media_queue")
        for _ in queue:
            await item_callback(True)
        return {}

    def mark(gid: int) -> bool:
        order.append(f"mark_history_scanned:{gid}")
        return True

    def save(_queue: list[dict[str, Any]]) -> bool:
        order.append("save_owed_media")
        return True

    manager.sync_member = AsyncMock(side_effect=sync_member)
    manager.process_media_queue = AsyncMock(side_effect=process)
    manager.update_message_metadata = AsyncMock()
    manager.mark_history_scanned = MagicMock(side_effect=mark)
    manager.save_owed_media = MagicMock(side_effect=save)
    manager.clear_owed_media = MagicMock(
        side_effect=lambda: order.append("clear_owed_media")
    )
    return manager, order


def _events(logs: list[Any], name: str) -> list[Any]:
    return [e for e in logs if e["event"] == name]


# --- when a room's history counts as read ------------------------------------------


async def test_first_read_room_is_marked_before_the_media_phase(tmp_path):
    manager, order = _recording(tmp_path, [7])
    done, _, _, logs = await _sync(tmp_path, manager, [_room(7)])
    assert done is True
    assert order.index("mark_history_scanned:7") < order.index("process_media_queue")
    manager.mark_history_scanned.assert_called_once_with(7)
    (line,) = _events(logs, "room_history_marked")
    assert (line["group_id"], line["when"]) == (7, "after_history")


@pytest.mark.parametrize("who", ["listed", "extra_without_a_hold"])
async def test_room_with_earlier_cursors_is_marked_only_after_the_media_phase(
    tmp_path, who
):
    manager, order = _recording(tmp_path, [8])
    holder = 1 if who == "listed" else 5
    manager.sync_state = {f"8_{holder}": {}}
    manager.get_last_ts = MagicMock(
        side_effect=lambda _gid, mid: "2026-11-01T00:00:00Z" if mid == holder else None
    )
    _, _, _, logs = await _sync(tmp_path, manager, [_room(8)])
    assert order.index("mark_history_scanned:8") > order.index("process_media_queue")
    (line,) = _events(logs, "room_history_marked")
    assert (line["group_id"], line["when"]) == (8, "after_media")


async def test_incomplete_room_is_not_marked_at_all(tmp_path):
    manager, order = _recording(tmp_path, [7])
    manager.room_archive_complete = AsyncMock(return_value=False)
    _, _, _, logs = await _sync(tmp_path, manager, [_room(7)])
    assert "process_media_queue" in order
    manager.mark_history_scanned.assert_not_called()
    assert not _events(logs, "room_history_marked")


# --- the fetch window --------------------------------------------------------------


async def test_window_starts_at_an_extra_authors_held_cursor(tmp_path):
    held = "2026-11-01T01:00:00Z"
    cursors = {
        (100, 1): "2026-11-01T09:00:00Z",
        (100, 5): held,
        (1001, 5): "2025-01-01T00:00:00Z",  # another room
    }
    manager = _manager([_room(100)])
    manager.sync_state = {
        "room_100": {},
        "100_1": {},
        "100_5": {"media_hold_release_ts": "2026-11-01T08:00:00Z"},
        "100_6": {},  # no cursor: not a reason to read everything
        "1001_5": {"media_hold_release_ts": "2025-02-01T00:00:00Z"},
    }
    manager.get_last_ts = MagicMock(
        side_effect=lambda gid, mid: cursors.get((gid, mid))
    )
    _, _, _, logs = await _sync(tmp_path, manager, [_room(100)])
    (call,) = manager.client.get_messages.await_args_list
    assert call.kwargs["since_ts"] == _minus_overlap(held)
    (line,) = _events(logs, "room_window_widened")
    assert (line["group_id"], line["authors"]) == (100, 1)


async def test_an_extra_author_without_a_hold_never_widens_the_window(tmp_path):
    """A graduated member's cursor stays at her last post for good."""
    listed = "2026-11-01T09:00:00Z"
    cursors = {(100, 1): listed, (100, 5): "2026-11-01T01:00:00Z"}
    manager = _manager([_room(100)])
    manager.sync_state = {"100_1": {}, "100_5": {"last_message_id": 3}}
    manager.get_last_ts = MagicMock(
        side_effect=lambda gid, mid: cursors.get((gid, mid))
    )
    _, _, _, logs = await _sync(tmp_path, manager, [_room(100)])
    (call,) = manager.client.get_messages.await_args_list
    assert call.kwargs["since_ts"] == _minus_overlap(listed)
    assert not _events(logs, "room_window_widened")


# --- cursors move with the media ---------------------------------------------------


async def test_cursors_are_settled_after_every_chunk(tmp_path):
    svc = SyncService()
    order: list[str] = []
    queue = [_item(tmp_path, 100, n) for n in range(120)]
    member_dir = queue[0]["member_dir"]

    async def process(_session, chunk, **_kwargs):
        order.append("download")
        return {member_dir: {chunk[0]["message_id"]: {"width": 1}}}

    svc.manager = MagicMock()
    svc.manager.process_media_queue = AsyncMock(side_effect=process)
    svc.manager.update_message_metadata = AsyncMock(
        side_effect=lambda *_a: order.append("metadata")
    )
    tracker = MagicMock()
    tracker.settle.side_effect = lambda _chunk: order.append("settle")
    await svc._download_media(
        MagicMock(),
        queue,
        on_item=AsyncMock(),
        media_run=MediaRun(),
        tracker=tracker,
    )
    assert [len(c.args[0]) for c in tracker.settle.call_args_list] == [50, 50, 20]
    # A cursor must not pass a message whose metadata is not written yet.
    assert order == ["download", "metadata", "settle"] * 3


async def test_final_settle_runs_after_settle_media_run(tmp_path):
    manager, order = _recording(tmp_path, [7, 8], files=2)
    manager.settle_media_run = MagicMock(
        side_effect=lambda _run: order.append("settle_media_run")
    )
    tracker = MagicMock()
    tracker.settle.side_effect = lambda queue: order.append(f"settle:{len(queue)}")

    def build(_manager: Any, queue: list[dict[str, Any]]) -> MagicMock:
        order.append(f"tracker:{len(queue)}")
        return tracker

    with patch(f"{SS}.MediaCursorTracker", side_effect=build) as built:
        await _sync(tmp_path, manager, [_room(7), _room(8)])
    built.assert_called_once()
    steps = [s for s in order if s.startswith(("settle", "tracker", "sync_member"))]
    assert sorted(steps[:2]) == ["sync_member:7", "sync_member:8"]
    assert steps[2:] == ["tracker:4", "settle:4", "settle_media_run", "settle:4"]


async def test_the_popup_voice_stays_in_the_list_and_in_the_tracker(tmp_path):
    """It is downloaded apart from the rest, but it may hold a cursor too."""
    member_dir = tmp_path / "日向坂46" / "messages" / "1 g" / "2 m"
    manager, seen = popup._manager(member_dir, items=[(10, "voice"), (11, "picture")])
    manager.save_owed_media = MagicMock(return_value=True)
    with patch(f"{SS}.MediaCursorTracker") as built:
        _, tasks = await popup._run(tmp_path, manager)
    await popup._close(tasks)
    assert seen == [[10], [11]]

    def ids(call: Any) -> list[int]:
        return [i["message_id"] for i in call.args[-1]]

    assert ids(manager.save_owed_media.call_args) == [10, 11]
    assert ids(built.call_args) == [10, 11]
    settled = [ids(c) for c in built.return_value.settle.call_args_list]
    assert settled == [[10], [11], [10, 11]]


async def test_a_full_disk_while_settling_stops_the_run(tmp_path):
    manager, _ = _recording(tmp_path, [7], files=120)
    with patch(f"{SS}.MediaCursorTracker") as built:
        built.return_value.settle.side_effect = StorageFullError()
        done, progress, saved, logs = await _sync(tmp_path, manager, [_room(7)])
    assert manager.process_media_queue.await_count == 1
    manager.clear_owed_media.assert_not_called()
    _assert_stopped_for_storage(done, progress, saved, logs, phase="downloading")


# --- the list of owed media --------------------------------------------------------


async def test_owed_list_is_saved_per_room_and_cleared_at_the_end(tmp_path):
    gids = [7, 8, 9]
    manager, order = _recording(tmp_path, gids)
    loop_thread = threading.current_thread()
    threads: list[threading.Thread] = []
    save = manager.save_owed_media.side_effect

    def saving(queue: list[dict[str, Any]]) -> bool:
        threads.append(threading.current_thread())
        return save(queue)

    manager.save_owed_media = MagicMock(side_effect=saving)
    await _sync(tmp_path, manager, [_room(gid) for gid in gids])
    assert manager.save_owed_media.call_count == len(gids) + 1
    assert order[-1] != "save_owed_media" and "clear_owed_media" in order
    assert order.index("clear_owed_media") > order.index("process_media_queue")
    manager.clear_owed_media.assert_called_once_with()
    last = manager.save_owed_media.call_args.args[0]
    assert sorted(i["message_id"] for i in last) == [7000, 8000, 9000]
    assert loop_thread not in threads


async def test_saves_never_overlap_and_never_shrink(tmp_path):
    gids = [7, 8, 9]
    manager, _ = _recording(tmp_path, gids)
    guard = threading.Lock()
    overlapped: list[bool] = []
    landed: list[int] = []

    def save(queue: list[dict[str, Any]]) -> bool:
        free = guard.acquire(blocking=False)
        overlapped.append(not free)
        threading.Event().wait(0.02)  # the other rooms finish meanwhile
        landed.append(len(queue))
        if free:
            guard.release()
        return True

    manager.save_owed_media = MagicMock(side_effect=save)
    await _sync(tmp_path, manager, [_room(gid) for gid in gids])
    assert overlapped == [False] * 4
    assert landed == sorted(landed) and landed[-1] == 3


async def test_a_run_without_media_saves_no_list(tmp_path):
    manager, _ = _recording(tmp_path, [7], files=0)
    await _sync(tmp_path, manager, [_room(7)])
    manager.save_owed_media.assert_not_called()
    manager.clear_owed_media.assert_called_once_with()


@pytest.mark.parametrize("how", ["returns_false", "raises"])
async def test_a_failed_save_is_logged_and_the_run_goes_on(tmp_path, how):
    manager, _ = _recording(tmp_path, [7])
    manager.save_owed_media = MagicMock(
        **(
            {"return_value": False}
            if how == "returns_false"
            else {"side_effect": PermissionError("C:/Users/花子")}
        )
    )
    done, progress, _, logs = await _sync(tmp_path, manager, [_room(7)])
    assert done is True
    progress.error.assert_not_called()
    lines = _events(logs, "owed_media_save_failed")
    assert len(lines) == 2  # after the room, and before the downloads
    expected = (
        ("write_failed", None)
        if how == "returns_false"
        else ("error", "PermissionError")
    )
    assert {(e["reason"], e["error_type"]) for e in lines} == {expected}
    assert {e["items"] for e in lines} == {1}
    assert "花子" not in str(logs)


async def test_run_killed_in_the_media_phase_keeps_the_owed_list(tmp_path):
    manager, _ = _recording(tmp_path, [7], files=120)
    manager.process_media_queue = AsyncMock(side_effect=[{}, asyncio.CancelledError()])
    with pytest.raises(asyncio.CancelledError):
        await _sync(tmp_path, manager, [_room(7)])
    assert manager.process_media_queue.await_count == 2
    manager.clear_owed_media.assert_not_called()
    # The list saved before the first download names every file already.
    assert manager.save_owed_media.call_count == 2
    assert len(manager.save_owed_media.call_args.args[0]) == 120


# --- a stop between two saves ------------------------------------------------------


def _stopping_at_the_second_member(
    tmp_path: Path, error: BaseException
) -> tuple[MagicMock, list[str]]:
    """The room's first member queued a file when ``error`` ends the room; a
    ``CancelledError`` is a cancel of the whole run, as ``cancel()`` does it."""
    manager, order = _recording(tmp_path, [7])
    second = {"id": 2, "name": "海辺 しずく", "thumbnail": None, "portrait": None}
    manager.client.get_members = AsyncMock(return_value=[*MEMBERS, second])
    queue_one = manager.sync_member.side_effect

    async def sync_member(session, group, member, queue, **kwargs):
        if member["id"] == 2:
            if isinstance(error, asyncio.CancelledError):
                manager.run_task.cancel()
                await asyncio.Event().wait()
            raise error
        return await queue_one(session, group, member, queue, **kwargs)

    manager.sync_member = AsyncMock(side_effect=sync_member)
    return manager, order


@pytest.mark.parametrize(
    "error", [SessionExpiredError("x"), asyncio.CancelledError(), RuntimeError("x")]
)
async def test_a_stop_inside_a_room_saves_what_it_queued(tmp_path, error):
    manager, order = _stopping_at_the_second_member(tmp_path, error)
    progress = MagicMock()
    with capture_logs() as logs:
        run = asyncio.ensure_future(
            _run_start_sync(
                SyncService(),
                tmp_path,
                groups=[_room(7)],
                members=MEMBERS,
                mock_manager=manager,
                progress_mock=progress,
            )
        )
        manager.run_task = run
        if isinstance(error, RuntimeError):
            assert await run is False
            progress.error.assert_called_once_with("sync_failed", code="sync_failed")
        else:
            with pytest.raises(type(error)):
                await run
    manager.process_media_queue.assert_not_awaited()
    manager.save_owed_media.assert_called_once()
    assert [i["message_id"] for i in manager.save_owed_media.call_args.args[0]] == [
        7000
    ]
    assert order[-1] == "save_owed_media"
    manager.clear_owed_media.assert_not_called()
    (line,) = _events(logs, "owed_media_saved_on_stop")
    assert line["items"] == 1


@pytest.mark.parametrize(
    "failure", [StorageFullError(), PermissionError("C:/Users/花子"), False]
)
async def test_a_failed_save_on_the_stop_path_never_hides_why_it_stopped(
    tmp_path, failure
):
    error = SessionExpiredError("expired")
    manager, _ = _stopping_at_the_second_member(tmp_path, error)
    manager.save_owed_media = MagicMock(side_effect=[failure])
    with capture_logs() as logs, pytest.raises(SessionExpiredError) as raised:
        await _run_start_sync(
            SyncService(),
            tmp_path,
            groups=[_room(7)],
            members=MEMBERS,
            mock_manager=manager,
        )
    assert raised.value is error
    (line,) = _events(logs, "owed_media_save_failed")
    reasons = {StorageFullError: "storage", PermissionError: "error"}
    assert line["reason"] == reasons.get(type(failure), "write_failed")
    assert not _events(logs, "owed_media_saved_on_stop")
    assert "花子" not in str(logs)


async def test_a_full_disk_at_a_rooms_save_stops_the_run(tmp_path):
    manager, _ = _recording(tmp_path, [7])
    manager.save_owed_media = MagicMock(side_effect=StorageFullError())
    done, progress, saved, logs = await _sync(tmp_path, manager, [_room(7)])
    manager.process_media_queue.assert_not_awaited()
    _assert_stopped_for_storage(done, progress, saved, logs, phase="syncing")
    # Tried once more at the end, in case space was freed.
    assert manager.save_owed_media.call_count == 2
    (line,) = _events(logs, "owed_media_save_failed")
    assert line["reason"] == "storage"


async def test_a_stop_after_the_list_was_cleared_saves_nothing(tmp_path):
    manager, order = _recording(tmp_path, [7])
    manager.finalize_deferred_media = MagicMock(side_effect=asyncio.CancelledError())
    with pytest.raises(asyncio.CancelledError):
        await _sync(tmp_path, manager, [_room(7)])
    assert manager.save_owed_media.call_count == 2
    assert order[-1] == "clear_owed_media"


# --- two runs on pysaka's real SyncManager -----------------------------------------


async def test_second_run_after_a_kill_reads_no_finished_room_again(tmp_path):
    """Only the client is a stand-in: what survives the kill is on the disk."""
    rooms = [_room(100), _room(200)]
    archive = tmp_path / "日向坂46"
    archive.mkdir()
    owed = archive / SyncManager.OWED_MEDIA_FILE
    client = _manager(rooms).client
    client.get_past_messages = AsyncMock(return_value=[])
    picture_at, text_at = "2026-11-20T05:00:00Z", "2026-11-20T06:00:00Z"

    async def get_messages(_session, gid, since_ts=None, **_kwargs):
        rows = [
            {
                **_make_message(gid + 1, 1, picture_at),
                "type": "picture",
                "text": "",
                "file": f"https://cdn.example/{gid + 1}.jpg",
            },
            {**_make_message(gid + 2, 1, text_at), "type": "text"},
        ]
        return [r for r in rows if since_ts is None or r["published_at"] >= since_ts]

    async def download(_session, _url, path, *_args, **_kwargs):
        path.write_bytes(b"picture")
        return True

    async def run() -> SyncManager:
        client.get_messages = AsyncMock(side_effect=get_messages)
        manager = SyncManager(client, archive)  # reads what the last run left
        # Keep the run to messages: no profile images or letters requests.
        manager._archive_profile_images_safely = AsyncMock()
        manager.sync_letters = AsyncMock(return_value=0)
        try:
            await _run_start_sync(
                SyncService(),
                tmp_path,
                groups=rooms,
                members=MEMBERS,
                mock_manager=manager,
            )
        finally:
            windows.append(
                [c.kwargs["since_ts"] for c in client.get_messages.await_args_list]
            )
        return manager

    windows: list[list[str | None]] = []
    client.download_file = AsyncMock(side_effect=asyncio.CancelledError())
    with pytest.raises(asyncio.CancelledError):
        await run()
    assert windows[0] == [None, None]
    stored = json.loads(owed.read_text(encoding="utf-8"))
    assert sorted(i["message_id"] for i in stored["items"]) == [101, 201]
    assert stored["complete"] is True
    state = SyncManager(client, archive)
    assert state.history_scanned(100) and state.history_scanned(200)
    assert state.get_last_ts(100, 1) == picture_at  # held by its picture

    client.download_file = AsyncMock(side_effect=download)
    await run()
    full_reads_in_run_2 = sum(1 for since in windows[1] if since is None)
    assert full_reads_in_run_2 == 0
    assert windows[1] == [_minus_overlap(picture_at)] * 2
    assert client.download_file.await_count == 2
    assert not owed.exists()
    state = SyncManager(client, archive)
    for gid in (100, 200):
        assert state.get_last_ts(gid, 1) == text_at
        assert "media_hold_release_ts" not in state.sync_state[f"{gid}_1"]


# --- the free space at the start ---------------------------------------------------


async def test_the_free_space_is_logged_once_at_the_start(tmp_path):
    asked: list[tuple[Path, threading.Thread]] = []

    def fields(path: Path) -> dict[str, Any]:
        asked.append((path, threading.current_thread()))
        return {"free_gb": 3, "low": True}

    manager, _ = _recording(tmp_path, [7])
    with patch(f"{SS}.free_space_log_fields", side_effect=fields):
        done, _, _, logs = await _sync(tmp_path, manager, [_room(7)])
    assert done is True
    ((path, thread),) = asked
    assert path == tmp_path and thread is not threading.current_thread()
    (line,) = _events(logs, "sync_free_space")
    assert (line["service"], line["free_gb"], line["low"]) == ("hinatazaka46", 3, True)
