"""What a sync that is stopped or fails midway leaves behind (audit SYNC-1, SYNC-4).

The length / mute data of every media file already fetched, and the room state
the server gave, must be on disk whatever ends the run; and a file whose data
was lost earlier is probed by a later sync or Verify & Fix.
"""

from __future__ import annotations

import asyncio
import json
import threading
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock

import pytest
from pysaka import SyncManager
from structlog.testing import capture_logs

from backend.services import sync_service as ss
from backend.services.sync_service import SyncService
from backend.tests.test_sync_service_core import (
    _make_metadata,
    _mock_sync_manager,
    _run_start_sync,
)

pytestmark = pytest.mark.asyncio

GROUPS = [
    {
        "id": 100,
        "name": "架空の部屋🌸",
        "state": "open",
        "subscription": {"state": "active"},
        "unread_count": 4,
    }
]
MEMBERS = [{"id": 11, "name": "月丘 みのり", "thumbnail": None, "portrait": None}]


def _member_dir(tmp_path: Path) -> Path:
    return tmp_path / "日向坂46" / "messages" / "100 架空の部屋" / "11 月丘 みのり"


def _manager(member_dir: Path, message_ids: list[int], process) -> MagicMock:
    """A manager that queues one voice per id and downloads through ``process``."""
    client = MagicMock()
    client.access_token = "tok"
    client.refresh_if_needed = AsyncMock()
    client.get_groups = AsyncMock(return_value=GROUPS)
    client.get_members = AsyncMock(return_value=MEMBERS)
    client.get_messages = AsyncMock(return_value=[])

    async def sync_member(_session, _group, _member, queue, **_kw):
        queue.extend(
            {
                "message_id": i,
                "member_dir": member_dir,
                "media_type": "voice",
                "url": f"https://cdn.example/{i}.m4a",
                "path": member_dir / "voice" / f"{i}.m4a",
                "timestamp": "2026-11-04T11:00:00Z",
            }
            for i in message_ids
        )
        return 0

    mgr = _mock_sync_manager()
    mgr.client = client
    mgr.get_last_ts = MagicMock(return_value="2026-11-04T11:00:00Z")
    mgr.get_last_id = MagicMock(return_value=1)
    mgr.sync_member = AsyncMock(side_effect=sync_member)
    mgr.backfill_past_messages = AsyncMock(return_value=0)
    mgr.sync_letters = AsyncMock(return_value=0)
    mgr.process_media_queue = AsyncMock(side_effect=process)
    mgr.update_message_metadata = AsyncMock()
    return mgr


def _stopping_after_first_chunk(member_dir: Path, exc: BaseException):
    calls: list[int] = []

    async def process(_session, queue, item_callback=None, run=None):
        calls.append(len(queue))
        if len(calls) > 1:
            raise exc
        return {member_dir: {i["message_id"]: {"media_duration": 2.5} for i in queue}}

    return process


@pytest.mark.parametrize("exc", [asyncio.CancelledError(), RuntimeError("disk")])
async def test_a_stop_between_chunks_keeps_the_fetched_files_metadata(tmp_path, exc):
    member_dir = _member_dir(tmp_path)
    mgr = _manager(
        member_dir, list(range(1, 61)), _stopping_after_first_chunk(member_dir, exc)
    )
    run = _run_start_sync(
        SyncService(), tmp_path, groups=GROUPS, members=MEMBERS, mock_manager=mgr
    )
    if isinstance(exc, asyncio.CancelledError):
        with pytest.raises(asyncio.CancelledError):
            await run
    else:
        assert await run is False

    mgr.update_message_metadata.assert_awaited_once()
    messages_file, fields = mgr.update_message_metadata.await_args.args
    assert messages_file == member_dir / "messages.json"
    assert set(fields) == set(range(1, 51))  # the whole first chunk


async def test_a_sync_stopped_during_media_has_saved_the_room_state(tmp_path):
    member_dir = _member_dir(tmp_path)
    mgr = _manager(
        member_dir,
        list(range(1, 61)),
        _stopping_after_first_chunk(member_dir, asyncio.CancelledError()),
    )
    saved: dict = {}
    with pytest.raises(asyncio.CancelledError):
        await _run_start_sync(
            SyncService(),
            tmp_path,
            groups=GROUPS,
            members=MEMBERS,
            mock_manager=mgr,
            saved=saved,
        )
    assert saved["server_groups"]["100"] == {
        "state": "open",
        "is_active": True,
        "unread_count": 4,
    }
    assert "last_sync" not in saved  # never finished: neither None nor a time


async def test_a_stopped_sync_keeps_the_previous_last_sync(tmp_path):
    member_dir = _member_dir(tmp_path)
    mgr = _manager(
        member_dir,
        list(range(1, 61)),
        _stopping_after_first_chunk(member_dir, asyncio.CancelledError()),
    )
    saved: dict = {}
    with pytest.raises(asyncio.CancelledError):
        await _run_start_sync(
            SyncService(),
            tmp_path,
            groups=GROUPS,
            members=MEMBERS,
            mock_manager=mgr,
            metadata=_make_metadata(last_sync="2026-11-01T00:00:00+00:00"),
            saved=saved,
        )
    assert saved["last_sync"] == "2026-11-01T00:00:00+00:00"
    assert saved["server_groups"]["100"]["unread_count"] == 4


def _service(tmp_path: Path) -> SyncService:
    svc = SyncService()
    svc.service_data_dir = tmp_path
    svc.metadata_file = tmp_path / "sync_metadata.json"
    return svc


async def test_an_unreadable_metadata_file_is_not_replaced_early(tmp_path):
    """Its content may only be locked for a moment: an interrupted run must not
    replace it with one that lost the last-sync time."""
    svc = _service(tmp_path)
    svc.metadata_file.write_text("{ broken", encoding="utf-8")
    metadata = {"groups": {}, "last_sync": None, "server_groups": {"100": {}}}
    with capture_logs() as logs:
        await svc._save_discovered_metadata(metadata)
    assert svc.metadata_file.read_text(encoding="utf-8") == "{ broken"
    (line,) = [e for e in logs if e["event"] == "sync_metadata_early_save_skipped"]
    assert line["reason"] == "stored_unreadable"


async def test_a_failing_early_save_never_fails_the_sync(tmp_path, monkeypatch):
    svc = _service(tmp_path)
    monkeypatch.setattr(
        svc, "save_metadata", AsyncMock(side_effect=PermissionError("C:\\Users\\花子"))
    )
    with capture_logs() as logs:
        await svc._save_discovered_metadata({"groups": {}, "last_sync": None})
    (line,) = [e for e in logs if e["event"] == "sync_metadata_early_save_failed"]
    assert line["error_type"] == "PermissionError"
    assert "花子" not in repr(logs)


# --- filling in what an earlier stop lost ------------------------------------


def _row(service_dir: Path, mid: int, kind: str, *, present: bool = True, **extra):
    rel = Path("messages") / "100 架空の部屋" / "11 月丘 みのり" / kind / f"{mid}.bin"
    if present:
        (service_dir / rel).parent.mkdir(parents=True, exist_ok=True)
        (service_dir / rel).write_bytes(b"x")
    return {"id": mid, "type": kind, "media_file": str(rel), "content": "🌸", **extra}


def _rows(member_dir: Path) -> dict[int, dict]:
    data = json.loads((member_dir / "messages.json").read_text(encoding="utf-8"))
    return {m["id"]: m for m in data["messages"]}


def _fake_probe(probed: list[tuple[str, str]], threads: list[int] | None = None):
    def probe(path: Path, kind: str) -> dict:
        probed.append((path.name, kind))
        if threads is not None:
            threads.append(threading.get_ident())
        if path.name == "9.bin":  # not a readable media file
            return {"duration": None, "is_muted": kind == "video"}
        return {"duration": 3.0, "is_muted": True if kind == "video" else None}

    return probe


def _write_archive(service_dir: Path) -> Path:
    member_dir = service_dir / "messages" / "100 架空の部屋" / "11 月丘 みのり"
    rows = [
        _row(service_dir, 1, "voice"),
        _row(service_dir, 2, "video"),
        _row(service_dir, 3, "voice", media_duration=7.0),
        _row(service_dir, 4, "voice", present=False),
        _row(service_dir, 5, "picture"),
        _row(service_dir, 9, "video"),
        {"id": 6, "type": "voice", "media_file": "../outside.m4a"},
    ]
    (member_dir / "messages.json").write_text(
        json.dumps({"messages": rows}, ensure_ascii=False), encoding="utf-8"
    )
    return member_dir


async def test_fill_probes_only_files_on_disk_without_data(tmp_path, monkeypatch):
    svc = _service(tmp_path)
    svc.manager = SyncManager(MagicMock(), tmp_path)
    member_dir = _write_archive(tmp_path)
    probed: list[tuple[str, str]] = []
    threads: list[int] = []
    monkeypatch.setattr(ss, "get_audio_metadata", _fake_probe(probed, threads))

    with capture_logs() as logs:
        assert await svc._fill_media_metadata(member_dir) == 2

    assert probed == [("1.bin", "voice"), ("2.bin", "video"), ("9.bin", "video")]
    assert threading.get_ident() not in threads  # never on the event loop
    rows = _rows(member_dir)
    assert rows[1]["media_duration"] == 3.0 and "is_muted" not in rows[1]
    assert rows[2]["media_duration"] == 3.0 and rows[2]["is_muted"] is True
    assert rows[3]["media_duration"] == 7.0
    assert rows[1]["content"] == "🌸"
    # Unreadable: no length proves the probe, so no mute claim is written.
    assert "is_muted" not in rows[9] and "media_duration" not in rows[9]
    (line,) = [e for e in logs if e["event"] == "media_metadata_filled"]
    assert (line["probed"], line["filled"]) == (3, 2)
    assert "月丘" not in repr(logs)

    # Filled rows need nothing more; the unreadable file is not tried again.
    probed.clear()
    assert await svc._fill_media_metadata(member_dir) == 0
    assert probed == []


async def test_a_sync_fills_the_members_it_downloaded_media_for(tmp_path, monkeypatch):
    member_dir = _member_dir(tmp_path)

    async def process(_session, queue, item_callback=None, run=None):
        return {}

    mgr = _manager(member_dir, [60], process)
    svc = SyncService()
    fill = AsyncMock(return_value=0)
    monkeypatch.setattr(svc, "_fill_media_metadata", fill)
    assert await _run_start_sync(
        svc, tmp_path, groups=GROUPS, members=MEMBERS, mock_manager=mgr
    )
    fill.assert_awaited_once_with(member_dir)


async def test_verify_fills_lost_metadata_of_files_on_disk(tmp_path, monkeypatch):
    from backend.tests.test_verify_media import _verify_service

    svc, output_dir = _verify_service(tmp_path, monkeypatch, MagicMock())
    service_dir = output_dir / "日向坂46"
    member_dir = service_dir / "messages" / "100 架空の部屋" / "11 月丘 みのり"
    row = _row(service_dir, 1, "voice")
    (member_dir / "messages.json").write_text(
        json.dumps({"messages": [row]}, ensure_ascii=False), encoding="utf-8"
    )
    monkeypatch.setattr(ss, "get_audio_metadata", _fake_probe([]))
    asked: list[str] = []
    monkeypatch.setattr(svc, "_request_recap_prep", lambda: asked.append("asked"))

    totals = await svc.verify_and_fix_media()

    assert totals["missing"] == 0
    assert _rows(member_dir)[1]["media_duration"] == 3.0
    assert asked == ["asked"]  # messages.json changed, as after a repair


async def test_the_early_save_skips_what_load_metadata_could_not_read(tmp_path):
    svc = _service(tmp_path)
    svc.metadata_file.write_text("{ 壊れた", encoding="utf-8")
    metadata = await svc.load_metadata()
    metadata["server_groups"] = {"100": {"state": "open"}}
    await svc._save_discovered_metadata(metadata)
    assert svc.metadata_file.read_text(encoding="utf-8") == "{ 壊れた"


def _write_voices(service_dir: Path, count: int) -> Path:
    member_dir = service_dir / "messages" / "100 架空の部屋" / "11 月丘 みのり"
    rows = [_row(service_dir, 100 + i, "voice") for i in range(count)]
    (member_dir / "messages.json").write_text(
        json.dumps({"messages": rows}, ensure_ascii=False), encoding="utf-8"
    )
    return member_dir


def _fill_events(logs) -> list[tuple]:
    return [
        (e["reason"], e.get("count"), e.get("error_type"))
        for e in logs
        if e["event"] == "media_metadata_fill_failed"
    ]


async def test_fill_counts_only_what_reached_the_disk(tmp_path, monkeypatch):
    """pysaka logs a failed write and returns as usual."""
    svc = _service(tmp_path)
    svc.manager = MagicMock(update_message_metadata=AsyncMock())  # writes nothing
    member_dir = _write_voices(tmp_path, 3)
    probed: list[tuple[str, str]] = []
    monkeypatch.setattr(ss, "get_audio_metadata", _fake_probe(probed))
    written: list[str] = []

    with capture_logs() as logs:
        filled = await svc._fill_media_metadata(
            member_dir, lambda: written.append("written")
        )

    assert (filled, written) == (0, [])
    assert _fill_events(logs) == [("not_written", 3, None)]
    (start,) = [e for e in logs if e["event"] == "media_metadata_fill_started"]
    assert start["count"] == 3
    (line,) = [e for e in logs if e["event"] == "media_metadata_filled"]
    assert (line["probed"], line["filled"], line["not_written"]) == (3, 0, 3)
    # They are readable files, so the next fill tries them again.
    svc.manager = SyncManager(MagicMock(), tmp_path)
    assert await svc._fill_media_metadata(member_dir) == 3


async def test_a_failing_fill_logs_its_type_and_never_raises(tmp_path, monkeypatch):
    svc = _service(tmp_path)
    svc.manager = MagicMock(
        update_message_metadata=AsyncMock(side_effect=PermissionError("C:\\花子"))
    )
    member_dir = _write_voices(tmp_path, 1)
    monkeypatch.setattr(ss, "get_audio_metadata", _fake_probe([]))
    with capture_logs() as logs:
        assert await svc._fill_media_metadata(member_dir) == 0
    assert _fill_events(logs) == [
        ("error", None, "PermissionError"),
        ("not_written", 1, None),
    ]
    assert "花子" not in repr(logs)


def _counting_writes(monkeypatch, stop_at: int | None = None) -> list[int]:
    """Record the size of each write; the write number ``stop_at`` is cancelled."""
    sizes: list[int] = []
    real = SyncManager.update_message_metadata

    async def update(self, messages_file, metadata):
        sizes.append(len(metadata))
        if len(sizes) == stop_at:
            raise asyncio.CancelledError()
        await real(self, messages_file, metadata)

    monkeypatch.setattr(SyncManager, "update_message_metadata", update)
    return sizes


async def test_a_large_fill_is_written_in_batches(tmp_path, monkeypatch):
    sizes = _counting_writes(monkeypatch)
    svc = _service(tmp_path)
    svc.manager = SyncManager(MagicMock(), tmp_path)
    member_dir = _write_voices(tmp_path, 60)
    monkeypatch.setattr(ss, "get_audio_metadata", _fake_probe([]))
    assert await svc._fill_media_metadata(member_dir) == 60
    assert sizes == [50, 10]
    assert all(r["media_duration"] == 3.0 for r in _rows(member_dir).values())


async def test_a_verify_cancelled_during_a_fill_drops_the_recap_answer(
    tmp_path, monkeypatch
):
    from backend.tests.test_verify_media import _verify_service

    svc, output_dir = _verify_service(tmp_path, monkeypatch, MagicMock())
    member_dir = _write_voices(output_dir / "日向坂46", 60)
    monkeypatch.setattr(ss, "get_audio_metadata", _fake_probe([]))
    _counting_writes(monkeypatch, stop_at=2)
    asked: list[str] = []
    monkeypatch.setattr(svc, "_request_recap_prep", lambda: asked.append("asked"))

    with pytest.raises(asyncio.CancelledError):
        await svc.verify_and_fix_media()

    done = [r for r in _rows(member_dir).values() if "media_duration" in r]
    assert len(done) == 50  # the first batch stays
    assert asked == ["asked"]


async def test_a_verify_that_filled_nothing_keeps_the_recap_answer(
    tmp_path, monkeypatch
):
    from backend.tests.test_verify_media import _verify_service

    svc, output_dir = _verify_service(tmp_path, monkeypatch, MagicMock())
    _write_voices(output_dir / "日向坂46", 2)
    monkeypatch.setattr(ss, "get_audio_metadata", lambda path, kind: {"duration": None})
    asked: list[str] = []
    monkeypatch.setattr(svc, "_request_recap_prep", lambda: asked.append("asked"))
    await svc.verify_and_fix_media()
    assert asked == []


# --- what was written reaches the search index (audit SYNC-5) ------------------

SECOND_GROUP = {**GROUPS[0], "id": 200, "name": "別の部屋"}
SECOND_MEMBER = {**MEMBERS[0], "id": 12, "name": "星野 かなた"}


async def _nothing_queued(_session, _queue, item_callback=None, run=None):
    return {}


class _Search:
    """Stands in for the search service and runs the captured index jobs."""

    def __init__(self, monkeypatch) -> None:
        self.index_members = AsyncMock(return_value=1)
        self.jobs: list = []
        monkeypatch.setattr(
            "backend.services.search_service.get_search_service", lambda: self
        )

        def track(coro, name=None):
            if name == "sync_search_index":
                self.jobs.append(coro)
            else:
                coro.close()

        monkeypatch.setattr(ss, "track_background_task", track)

    async def run_jobs(self) -> None:
        jobs, self.jobs = self.jobs, []
        for job in jobs:
            await job

    def last_call(self) -> tuple[list, list]:
        call = self.index_members.await_args
        pairs = [(g["id"], m["id"]) for g, m in call.args[0]]
        return pairs, sorted(call.kwargs["full_member_scan"])


def _pending(tmp_path: Path) -> dict[tuple[int, int], bool]:
    path = tmp_path / "日向坂46" / ss.SEARCH_PENDING_FILE
    if not path.exists():
        return {}
    rows = json.loads(path.read_text(encoding="utf-8"))
    return {(r["group"]["id"], r["member"]["id"]): r["full_scan"] for r in rows}


async def test_an_expired_session_in_one_room_keeps_the_others_toast_and_index(
    tmp_path, monkeypatch
):
    from pysaka import SessionExpiredError

    from backend.tests.test_sync_service_core import _report_new

    search = _Search(monkeypatch)
    mgr = _manager(_member_dir(tmp_path), [], _nothing_queued)
    mgr.client.get_groups = AsyncMock(return_value=[SECOND_GROUP, GROUPS[0]])

    async def get_messages(_session, gid, **_kw):
        if gid == 200:
            raise SessionExpiredError("expired")
        return []

    async def sync_member(_session, group, member, _queue, **kw):
        _report_new(kw["on_new_messages"], group, member, 2)
        return 2

    mgr.client.get_messages = AsyncMock(side_effect=get_messages)
    mgr.sync_member = AsyncMock(side_effect=sync_member)
    notify = AsyncMock()

    with pytest.raises(SessionExpiredError):
        await _run_start_sync(
            SyncService(),
            tmp_path,
            groups=GROUPS,
            members=MEMBERS,
            mock_manager=mgr,
            notify_mock=notify,
        )
    await search.run_jobs()

    notify.assert_awaited_once()
    assert search.last_call() == ([(100, 11)], [])
    assert _pending(tmp_path) == {}


async def test_a_failed_index_update_is_done_by_the_next_sync(tmp_path, monkeypatch):
    """Recovered history lies below the watermark, so it stays a full scan."""
    search = _Search(monkeypatch)
    mgr = _manager(_member_dir(tmp_path), [], _nothing_queued)
    mgr.backfill_past_messages = AsyncMock(return_value=5)
    svc = SyncService()

    async def sync() -> None:
        assert await _run_start_sync(
            svc, tmp_path, groups=GROUPS, members=MEMBERS, mock_manager=mgr
        )
        await search.run_jobs()

    search.index_members.side_effect = RuntimeError("C:\\Users\\花子")
    with capture_logs() as logs:
        await sync()
    assert _pending(tmp_path) == {(100, 11): True}
    (line,) = [e for e in logs if e["event"].startswith("Search index update failed")]
    assert (line["error_type"], line["pending"]) == ("RuntimeError", 1)
    assert "花子" not in repr(logs)

    # Nothing new in the next run: she is indexed all the same, then forgotten.
    mgr.backfill_past_messages = AsyncMock(return_value=0)
    search.index_members.side_effect = None
    await sync()
    assert search.last_call() == ([(100, 11)], [(100, 11)])
    assert _pending(tmp_path) == {}

    search.index_members.reset_mock()
    await sync()
    search.index_members.assert_not_awaited()


async def _cancel_while_writing_the_second_member(tmp_path, before_cancel=None) -> None:
    mgr = _manager(_member_dir(tmp_path), [], _nothing_queued)
    mgr.client.get_members = AsyncMock(return_value=[*MEMBERS, SECOND_MEMBER])
    writing = asyncio.Event()

    async def sync_member(_session, _group, member, _queue, **_kw):
        if member["id"] == 12:
            writing.set()
            await asyncio.Event().wait()
        return 1

    mgr.sync_member = AsyncMock(side_effect=sync_member)
    run = asyncio.ensure_future(
        _run_start_sync(
            SyncService(), tmp_path, groups=GROUPS, members=MEMBERS, mock_manager=mgr
        )
    )
    await asyncio.wait_for(writing.wait(), timeout=10)
    # A killed app would leave this: every member noted before any write.
    assert _pending(tmp_path) == {(100, 11): True, (100, 12): True}
    if before_cancel is not None:
        before_cancel()
    run.cancel()
    with pytest.raises(asyncio.CancelledError):
        await run


async def test_a_sync_cancelled_while_writing_indexes_what_it_wrote(
    tmp_path, monkeypatch
):
    search = _Search(monkeypatch)
    await _cancel_while_writing_the_second_member(tmp_path)
    await search.run_jobs()
    pairs, full = search.last_call()
    assert sorted(pairs) == [(100, 11), (100, 12)]
    assert full == [(100, 12)]
    # Her cancelled write may still land after the job: she stays noted.
    assert _pending(tmp_path) == {(100, 12): True}


async def test_a_sync_stopped_by_shutdown_leaves_the_index_to_the_next_one(
    tmp_path, monkeypatch
):
    search = _Search(monkeypatch)
    with capture_logs() as logs:
        await _cancel_while_writing_the_second_member(
            tmp_path, lambda: monkeypatch.setattr(ss, "is_shutting_down", lambda: True)
        )
    assert search.jobs == []
    assert _pending(tmp_path) == {(100, 11): True, (100, 12): True}
    (line,) = [e for e in logs if e["event"] == "search_index_deferred"]
    assert (line["reason"], line["count"]) == ("shutdown", 2)


async def test_an_index_job_keeps_the_notes_of_a_later_run(tmp_path, monkeypatch):
    search = _Search(monkeypatch)
    svc = _service(tmp_path)
    path = tmp_path / ss.SEARCH_PENDING_FILE
    members = {(100, 11): (GROUPS[0], MEMBERS[0])}
    svc._start_search_index(members, [], "first run")
    later = svc._pending_entries(members, {(100, 11)}, "later run")
    svc._change_index_pending(path, lambda _entries: later)
    await search.run_jobs()
    assert svc._read_index_pending(path) == later


@pytest.mark.parametrize("reason", ["damaged", "io_error"])
async def test_an_unreadable_pending_file_never_stops_a_sync(
    tmp_path, monkeypatch, reason
):
    """What it named is unknown, so every member of the run is indexed in full."""
    search = _Search(monkeypatch)
    path = tmp_path / "日向坂46" / ss.SEARCH_PENDING_FILE
    path.parent.mkdir()
    path.write_text("[{ 壊れた", encoding="utf-8")
    if reason == "io_error":
        real, locked = Path.read_text, [True]

        def read_text(self, *args, **kwargs):
            if self == path and locked:
                locked.pop()  # held by another program for a moment
                raise PermissionError("C:\\Users\\花子")
            return real(self, *args, **kwargs)

        monkeypatch.setattr(Path, "read_text", read_text)
    mgr = _manager(_member_dir(tmp_path), [], _nothing_queued)
    mgr.extra_room_members = AsyncMock(return_value=[SECOND_MEMBER])
    with capture_logs() as logs:
        assert await _run_start_sync(
            SyncService(), tmp_path, groups=GROUPS, members=MEMBERS, mock_manager=mgr
        )
        assert _pending(tmp_path) == {(100, 11): True, (100, 12): True}
        await search.run_jobs()
    (line,) = [e for e in logs if e["event"] == "search_pending_unreadable"]
    assert line["reason"] == reason
    assert "花子" not in repr(logs)
    # The file alone does not make an empty archive look like a filled one.
    (start,) = [e for e in logs if e["event"] == "sync_start"]
    assert start["is_fresh"] is True
    pairs, full = search.last_call()
    assert sorted(pairs) == full == [(100, 11), (100, 12)]
    assert not path.exists()


async def test_an_unreadable_pending_file_is_never_removed_as_empty(tmp_path):
    svc = _service(tmp_path)
    path = tmp_path / ss.SEARCH_PENDING_FILE
    path.write_text("[{ 壊れた", encoding="utf-8")
    assert svc._change_index_pending(path, lambda entries: entries) is None
    assert path.read_text(encoding="utf-8") == "[{ 壊れた"


class _Indexed(int):
    """Like the search service's ``IndexedCount``."""

    unread: frozenset = frozenset()


async def test_a_member_the_index_could_not_read_stays_owed(tmp_path, monkeypatch):
    search = _Search(monkeypatch)
    indexed = _Indexed(1)
    indexed.unread = frozenset({(100, 12)})
    search.index_members.return_value = indexed
    mgr = _manager(_member_dir(tmp_path), [], _nothing_queued)
    mgr.client.get_members = AsyncMock(return_value=[*MEMBERS, SECOND_MEMBER])
    mgr.backfill_past_messages = AsyncMock(return_value=5)
    svc = SyncService()

    async def sync() -> list:
        with capture_logs() as logs:
            assert await _run_start_sync(
                svc, tmp_path, groups=GROUPS, members=MEMBERS, mock_manager=mgr
            )
            await search.run_jobs()
        return logs

    logs = await sync()
    assert _pending(tmp_path) == {(100, 12): True}
    (line,) = [e for e in logs if e["event"] == "Search index updated"]
    assert (line["indexed"], line["unread"]) == (1, 1)

    mgr.backfill_past_messages = AsyncMock(return_value=0)
    search.index_members.return_value = _Indexed(1)
    logs = await sync()
    assert search.last_call() == ([(100, 12)], [(100, 12)])
    assert _pending(tmp_path) == {}
    (line,) = [e for e in logs if e["event"] == "search_index_carried_over"]
    assert line["count"] == 1
