"""What an interrupted sync keeps: rooms read to the end, the cursors of media
that landed, and the list of media still owed."""

from __future__ import annotations

import asyncio
import json
import threading
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import aiohttp
import pytest
from pysaka import (
    ApiError,
    Client,
    Group,
    MediaRun,
    RateLimitedError,
    SessionExpiredError,
    StorageFullError,
    SyncManager,
)
from structlog.testing import capture_logs

from backend.api.progress import SyncProgress
from backend.services.sync_service import (
    ConnectionProbe,
    MediaConnectionLost,
    SyncService,
)
from backend.tests import test_sync_call_popup as popup
from backend.tests.test_sync_outcome import (
    BEFORE,
    LEFT_OUT,
    MARKER,
    MEMBERS,
    _assert_stopped_for_storage,
    _failing_for,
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
# Posts in the room but is not in its member list (graduated).
EXTRA = {"id": 5, "name": "月丘 みのり"}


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
    assert "reason" not in line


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
    assert line["reason"] == "earlier_cursors"


@pytest.mark.parametrize(
    "queued_by", [None, "sync_member", "backfill_past_messages", "sync_letters"]
)
async def test_an_extra_authors_media_delays_the_mark_of_a_first_read_room(
    tmp_path, queued_by
):
    """No later sync has to ask for it: she is synced only when she has rows in
    the window, and nothing says that media of hers is missing."""
    manager, order = _recording(tmp_path, [7])
    manager.extra_room_members = AsyncMock(return_value=[EXTRA])
    listed_sync = manager.sync_member.side_effect

    def queues(step: str) -> Any:
        async def call(session, group, member, media_queue=None, **kwargs):
            if member["id"] != EXTRA["id"]:
                if step == "sync_member":
                    return await listed_sync(session, group, member, media_queue)
                return 0
            if step == queued_by:
                media_queue.append(_item(tmp_path, 7, 7999))
            return 1 if step == "sync_member" else 0

        return AsyncMock(side_effect=call)

    for step in ("sync_member", "backfill_past_messages", "sync_letters"):
        setattr(manager, step, queues(step))
    _, _, _, logs = await _sync(tmp_path, manager, [_room(7)])
    (line,) = _events(logs, "room_history_marked")
    marked_early = order.index("mark_history_scanned:7") < order.index(
        "process_media_queue"
    )
    assert marked_early is (queued_by is None)
    assert (line["when"], line.get("reason")) == (
        ("after_history", None)
        if queued_by is None
        else ("after_media", "extra_author_media")
    )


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


async def test_the_popup_voice_shares_the_runs_connection_question(tmp_path):
    member_dir = tmp_path / "日向坂46" / "messages" / "1 g" / "2 m"
    manager, seen = popup._manager(member_dir, items=[(10, "voice"), (11, "picture")])
    real = SyncService._download_media
    probes: list[Any] = []

    async def download(self, *args, connection_probe=None, **kwargs):
        probes.append(connection_probe)
        await real(self, *args, connection_probe=connection_probe, **kwargs)

    with patch.object(SyncService, "_download_media", download):
        _, tasks = await popup._run(tmp_path, manager)
    await popup._close(tasks)
    assert seen == [[10], [11]]
    voice, rest = probes
    assert isinstance(voice, ConnectionProbe)
    assert voice is rest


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
    rows = manager.client.get_messages.return_value

    async def get_messages(_session, gid, **_kwargs):
        # Each room queues its file only once the one before is being saved.
        while manager.save_owed_media.call_count < gids.index(gid):
            await asyncio.sleep(0.001)
        return rows

    manager.client.get_messages = AsyncMock(side_effect=get_messages)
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
    # How many depends on which rooms finish during a save: one that held their
    # files too is not repeated. The last is the save before the downloads.
    assert len(landed) >= 2
    assert landed == sorted(landed) and landed[-1] == 3
    assert not any(overlapped)


@pytest.mark.parametrize("first_save", [True, False])
async def test_a_room_that_queued_nothing_saves_only_what_is_not_saved_yet(
    tmp_path, first_save
):
    manager, _ = _recording(tmp_path, [7, 8])
    queueing = manager.sync_member.side_effect

    async def sync_member(session, group, member, queue, **kwargs):
        if group["id"] == 8:
            return 1
        return await queueing(session, group, member, queue, **kwargs)

    rows = manager.client.get_messages.return_value

    async def get_messages(_session, gid, **_kwargs):
        while gid == 8 and not manager.save_owed_media.called:
            await asyncio.sleep(0.001)
        return rows

    manager.client.get_messages = AsyncMock(side_effect=get_messages)
    manager.sync_member = AsyncMock(side_effect=sync_member)
    manager.save_owed_media = MagicMock(side_effect=[first_save, True, True])
    await _sync(tmp_path, manager, [_room(7), _room(8)])
    # Room 7, room 8 only when 7's save failed, and before the downloads.
    assert manager.save_owed_media.call_count == (2 if first_save else 3)


async def test_a_save_between_queueing_and_the_new_hold_is_repeated(tmp_path):
    """Room 8 saves room 7's file with the hold 7's member had before. Room 7 then
    adds no file, but its member's hold is a new one."""
    manager, _ = _recording(tmp_path, [7, 8])
    hold = "old"
    saved_holds: list[str] = []
    queued = asyncio.Event()

    async def sync_member(_session, group, _member, queue, **_kwargs):
        nonlocal hold
        if group["id"] == 8:
            await queued.wait()
            return 1
        queue.append(_item(tmp_path, 7, 7000))
        queued.set()
        while not saved_holds:
            await asyncio.sleep(0.001)
        hold = "new"
        return 1

    def save(queue: list[dict[str, Any]]) -> bool:
        assert [i["message_id"] for i in queue] == [7000]
        saved_holds.append(hold)
        return True

    manager.sync_member = AsyncMock(side_effect=sync_member)
    manager.save_owed_media = MagicMock(side_effect=save)
    await _sync(tmp_path, manager, [_room(7), _room(8)])
    # Room 8, room 7, and before the downloads.
    assert saved_holds == ["old", "new", "new"]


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


# --- several runs on pysaka's real SyncManager --------------------------------------


def _row(mid: int, author: int, at: str, *, picture: bool = False) -> dict[str, Any]:
    row = _make_message(mid, author, at)
    if not picture:
        return {**row, "type": "text"}
    url = f"https://cdn.example/{mid}.jpg"
    return {**row, "type": "picture", "text": "", "file": url}


class _Archive:
    """Only the client is a stand-in, and every run reads from the disk what the
    last one left. ``rows`` is each room's timeline."""

    def __init__(self, tmp_path: Path, rows: dict[int, list[dict[str, Any]]]) -> None:
        self.tmp_path = tmp_path
        self.folder = tmp_path / "日向坂46"
        self.folder.mkdir()
        self.owed = self.folder / SyncManager.OWED_MEDIA_FILE
        self.rows = rows
        self.rooms = [_room(gid) for gid in rows]
        # The ``since_ts`` of every timeline request, by run.
        self.windows: list[list[str | None]] = []
        self.client = _manager(self.rooms).client
        self.client.get_past_messages = AsyncMock(return_value=[])
        self.client.get_letters = AsyncMock(return_value=[])
        self.client.get_member = AsyncMock(return_value=EXTRA)
        self.client.take_unavailable_reason = MagicMock(return_value=None)
        self.client.get_messages = AsyncMock(side_effect=self._get_messages)

    async def _get_messages(self, _session, gid, since_ts=None, **_kwargs):
        self.windows[-1].append(since_ts)
        return [
            r
            for r in self.rows[gid]
            if since_ts is None or r["published_at"] >= since_ts
        ]

    def manager(self) -> SyncManager:
        return SyncManager(self.client, self.folder)

    async def run(
        self, *, fails: tuple[str, ...] = (), killed_at: tuple[str, ...] = ()
    ) -> list[str]:
        """One sync; the names of the files it fetched. A file of ``fails`` is
        not fetched, one of ``killed_at`` cancels the run."""
        fetched: list[str] = []

        async def download(_session, _url, path, *_args, **_kwargs):
            if path.name in killed_at:
                raise asyncio.CancelledError
            if path.name in fails:
                return False
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"picture")
            fetched.append(path.name)
            return True

        self.client.download_file = AsyncMock(side_effect=download)
        self.windows.append([])
        manager = self.manager()
        manager._archive_profile_images_safely = AsyncMock()  # messages only
        sync = _run_start_sync(
            SyncService(),
            self.tmp_path,
            groups=self.rooms,
            members=MEMBERS,
            mock_manager=manager,
        )
        if killed_at:
            with pytest.raises(asyncio.CancelledError):
                await sync
        else:
            assert await sync is True
        return fetched


async def test_second_run_after_a_kill_reads_no_finished_room_again(tmp_path):
    picture_at, text_at = "2026-11-20T05:00:00Z", "2026-11-20T06:00:00Z"
    archive = _Archive(
        tmp_path,
        {
            gid: [_row(gid + 1, 1, picture_at, picture=True), _row(gid + 2, 1, text_at)]
            for gid in (100, 200)
        },
    )
    await archive.run(killed_at=("101.jpg", "201.jpg"))
    assert archive.windows[0] == [None, None]
    stored = json.loads(archive.owed.read_text(encoding="utf-8"))
    assert sorted(i["message_id"] for i in stored["items"]) == [101, 201]
    assert stored["complete"] is True
    state = archive.manager()
    assert state.history_scanned(100) and state.history_scanned(200)
    assert state.get_last_ts(100, 1) == picture_at  # held by its picture

    assert sorted(await archive.run()) == ["101.jpg", "201.jpg"]
    full_reads_in_run_2 = sum(1 for since in archive.windows[1] if since is None)
    assert full_reads_in_run_2 == 0
    assert archive.windows[1] == [_minus_overlap(text_at)] * 2
    assert not archive.owed.exists()
    state = archive.manager()
    for gid in (100, 200):
        assert state.get_last_ts(gid, 1) == text_at
        assert "media_hold_release_ts" not in state.sync_state[f"{gid}_1"]


@pytest.mark.parametrize("what", ["only_post", "letter", "past"])
async def test_an_extra_authors_media_is_fetched_after_a_kill(tmp_path, what):
    """Her posts are far older than the listed member's cursor, and nothing in
    the stored state says that a file of hers is missing."""
    hers = _row(11, EXTRA["id"], "2026-11-01T01:00:00Z", picture=what == "only_post")
    archive = _Archive(tmp_path, {100: [hers, _row(12, 1, "2026-11-20T09:00:00Z")]})
    missing = "11.jpg"
    if what == "letter":
        missing = "900.jpg"
        written_at = "2026-10-30T00:00:00Z"
        archive.client.get_letters = AsyncMock(
            return_value=[
                {
                    "id": 900,
                    "member_id": EXTRA["id"],
                    "text": "手紙🌸",
                    "file": "https://cdn.example/letters/900.jpg",
                    "created_at": written_at,
                    "updated_at": written_at,
                }
            ]
        )
    elif what == "past":
        missing = "3.jpg"
        past = _row(3, EXTRA["id"], "2026-10-31T00:00:00Z", picture=True)
        archive.client.get_past_messages = AsyncMock(return_value=[past])

    await archive.run(killed_at=(missing,))
    assert not archive.manager().history_scanned(100)
    archive.owed.unlink()  # it must not depend on the list

    assert await archive.run() == [missing]
    assert archive.manager().history_scanned(100)


@pytest.mark.parametrize("not_landed", [None, 30])
async def test_a_kill_after_two_chunks_leaves_the_cursor_at_the_oldest_missing_file(
    tmp_path, not_landed
):
    def at(n: int) -> str:
        return f"2026-11-20T{5 + n // 60:02d}:{n % 60:02d}:00Z"

    pictures = [_row(1000 + n, 1, at(n), picture=True) for n in range(150)]
    newest = "2026-11-20T09:00:00Z"
    archive = _Archive(tmp_path, {100: [*pictures, _row(2000, 1, newest)]})
    fails = () if not_landed is None else (f"{1000 + not_landed}.jpg",)
    fetched = await archive.run(
        fails=fails, killed_at=tuple(f"{1000 + n}.jpg" for n in range(100, 150))
    )
    assert len(fetched) == 100 - len(fails)
    state = archive.manager()
    oldest_missing = 100 if not_landed is None else not_landed
    assert state.get_last_ts(100, 1) == at(oldest_missing)
    assert state.sync_state["100_1"]["media_hold_release_ts"] == newest


async def test_an_extra_authors_held_file_is_fetched_by_the_next_run(tmp_path):
    held_at = "2026-11-01T01:00:00Z"
    archive = _Archive(
        tmp_path,
        {
            100: [
                _row(11, EXTRA["id"], held_at, picture=True),
                _row(12, EXTRA["id"], "2026-11-01T02:00:00Z"),
                _row(13, 1, "2026-11-20T09:00:00Z"),
            ]
        },
    )
    assert await archive.run(fails=("11.jpg",)) == []
    state = archive.manager()
    assert state.history_scanned(100)
    assert state.get_last_ts(100, EXTRA["id"]) == held_at

    assert await archive.run() == ["11.jpg"]
    assert archive.windows == [[None], [_minus_overlap(held_at)]]
    # Nothing holds her cursor now, so the window follows the listed member.
    assert await archive.run() == []
    assert archive.windows[2] == [_minus_overlap("2026-11-20T09:00:00Z")]


# --- the next run finishes what is owed first ---------------------------------------


def _owing(
    tmp_path: Path, *, items: int = 1, expired: int = 0, **loaded: Any
) -> tuple[MagicMock, list[str]]:
    """:func:`_recording` for room 7 with a list of ``items`` + ``expired`` files
    (message ids from 1 and from 501) that an earlier run saved."""
    manager, order = _recording(tmp_path, [7])
    answer = {
        "items": [_item(tmp_path, 7, 1 + n) for n in range(items)],
        "expired_items": [_item(tmp_path, 7, 501 + n) for n in range(expired)],
        "total": items + expired,
        "saved": 0,
        "expired": expired,
        "refused": 0,
        "complete": True,
        **loaded,
    }

    def load() -> dict[str, Any]:
        order.append("load_owed_media")
        return answer

    rows = manager.client.get_messages.return_value

    async def get_messages(*_args, **_kwargs):
        order.append("get_messages")
        return rows

    manager.load_owed_media = MagicMock(side_effect=load)
    manager.client.get_messages = AsyncMock(side_effect=get_messages)
    return manager, order


def _watched(manager: MagicMock) -> list[dict[str, Any]]:
    """The status at the start of every download call, filled during the run."""
    statuses: list[dict[str, Any]] = []
    process = manager.process_media_queue.side_effect

    async def watching(session, queue, item_callback=None, run=None):
        statuses.append(manager.tracker.get_status())
        return await process(session, queue, item_callback=item_callback, run=run)

    manager.process_media_queue = AsyncMock(side_effect=watching)
    return statuses


async def _sync_with_real_progress(tmp_path: Path, manager: MagicMock) -> Any:
    """:func:`_sync` shows its progress on a mock; here it is a real tracker."""
    tracker = manager.tracker = SyncProgress()
    shown = MagicMock()
    for name in (
        "set_resumed",
        "add_failed",
        "set_detail",
        "set_detail_code",
        "extend_total",
    ):
        setattr(shown, name, getattr(tracker, name))
    service = SyncService()
    resume = service._resume_owed_media

    async def connected(session, _progress, *args, **kwargs):
        # _run_start_sync replaces these on the object it is given.
        for name in ("start_phase", "set_completed", "complete", "update", "error"):
            setattr(shown, name, getattr(tracker, name))
        return await resume(session, shown, *args, **kwargs)

    with patch.object(service, "_resume_owed_media", side_effect=connected):
        assert await _run_start_sync(
            service,
            tmp_path,
            groups=[_room(7)],
            members=MEMBERS,
            mock_manager=manager,
            progress_mock=shown,
        )
    return tracker


def _ids(items: list[dict[str, Any]]) -> list[int]:
    return [i["message_id"] for i in items]


def _phases(progress: MagicMock) -> list[str]:
    return [c.args[0] for c in progress.start_phase.call_args_list]


async def test_owed_files_are_downloaded_before_any_history_is_read(tmp_path):
    manager, order = _owing(tmp_path)
    done, progress, _, logs = await _sync(tmp_path, manager, [_room(7)])
    assert done is True
    assert order.index("process_media_queue") < order.index("get_messages")
    assert _ids(manager.process_media_queue.await_args_list[0].args[1]) == [1]
    assert _phases(progress) == [
        "scanning",
        "discovering",
        "resuming",
        "syncing",
        "downloading",
    ]
    # Not this run's own media: neither saved again nor fetched twice.
    assert _ids(manager.save_owed_media.call_args.args[0]) == [7000]
    assert _ids(manager.process_media_queue.await_args_list[1].args[1]) == [7000]
    (line,) = _events(logs, "owed_media_resumed")
    keys = ("total", "saved", "expired", "refused", "complete", "downloaded", "failed")
    assert [line[k] for k in keys] == [1, 0, 0, 0, True, 1, 0]


async def test_owed_list_is_cleared_before_the_first_room_is_read(tmp_path):
    manager, order = _owing(tmp_path)
    await _sync(tmp_path, manager, [_room(7)])
    cleared = order.index("clear_owed_media")
    assert order.index("process_media_queue") < cleared
    assert cleared < order.index("sync_member:7")
    assert cleared < order.index("save_owed_media")


async def test_progress_starts_at_what_was_already_saved(tmp_path):
    manager, _ = _owing(tmp_path, items=30, expired=6, total=100, saved=60, refused=4)
    statuses = _watched(manager)
    await _sync_with_real_progress(tmp_path, manager)
    assert statuses[0]["phase"] == "resuming"
    # Expired and refused files cannot be finished here: not part of the bar.
    assert statuses[0]["total"] == 90
    assert statuses[0]["completed"] == 60 and statuses[0]["resumed"] == 60
    assert statuses[1]["phase"] == "downloading"
    assert (statuses[1]["completed"], statuses[1]["resumed"]) == (0, 0)


async def test_the_resuming_bar_moves_with_every_file_and_ends_full(tmp_path):
    manager, _ = _owing(tmp_path, items=3, total=5, saved=2)

    async def process(_session, queue, item_callback=None, run=None):
        for n in range(len(queue)):
            await item_callback(n != 1)
        return {}

    manager.process_media_queue = AsyncMock(side_effect=process)
    _, progress, _, logs = await _sync(tmp_path, manager, [_room(7)])
    progress_calls = [c.args[0] for c in progress.set_completed.call_args_list]
    start = progress_calls.index(2)
    assert progress_calls[start : start + 4] == [2, 3, 4, 5]
    progress.set_resumed.assert_called_once_with(2)
    progress.add_failed.assert_not_called()
    (line,) = _events(logs, "owed_media_resumed")
    assert (line["downloaded"], line["failed"]) == (2, 1)


async def test_no_owed_list_means_no_resuming_phase(tmp_path):
    manager, order = _owing(tmp_path, items=0)
    _, progress, _, logs = await _sync(tmp_path, manager, [_room(7)])
    assert "resuming" not in _phases(progress)
    assert manager.process_media_queue.await_count == 1
    assert order.count("clear_owed_media") == 1  # the one at the end
    assert not _events(logs, "owed_media_resumed")
    (line,) = _events(logs, "owed_media_resume_skipped")
    assert line["reason"] == "no_list"


@pytest.mark.parametrize("left", ["expired", "refused", "saved"])
async def test_a_list_with_nothing_to_download_is_only_cleared(tmp_path, left):
    counts = {"expired": 2} if left == "expired" else {left: 2, "total": 2}
    manager, order = _owing(tmp_path, items=0, complete=left != "refused", **counts)
    _, progress, _, logs = await _sync(tmp_path, manager, [_room(7)])
    assert "resuming" not in _phases(progress)
    assert manager.process_media_queue.await_count == 1
    assert order.index("clear_owed_media") < order.index("get_messages")
    (line,) = _events(logs, "owed_media_resumed")
    assert (line["total"], line[left], line["downloaded"]) == (2, 2, 0)


async def test_incomplete_list_downloads_without_a_tracker(tmp_path):
    manager, order = _owing(tmp_path, complete=False)
    with patch(f"{SS}.MediaCursorTracker") as built:
        _, _, _, logs = await _sync(tmp_path, manager, [_room(7)])
    assert _ids(manager.process_media_queue.await_args_list[0].args[1]) == [1]
    built.assert_called_once()  # phase 3's
    assert _ids(built.call_args.args[1]) == [7000]
    (line,) = _events(logs, "owed_media_tracker_skipped")
    assert line["reason"] == "incomplete"
    assert order.index("clear_owed_media") < order.index("sync_member:7")


async def test_expired_items_are_given_to_the_tracker_and_not_downloaded(tmp_path):
    manager, _ = _owing(tmp_path, items=2, expired=1)
    with patch(f"{SS}.MediaCursorTracker") as built:
        await _sync(tmp_path, manager, [_room(7)])
    assert _ids(built.call_args_list[0].args[1]) == [1, 2, 501]
    downloads = [_ids(c.args[1]) for c in manager.process_media_queue.await_args_list]
    assert downloads == [[1, 2], [7000]]


async def test_an_owed_file_outside_the_folder_is_not_downloaded_but_still_holds(
    tmp_path,
):
    manager, _ = _owing(tmp_path, items=2)
    outside = manager.load_owed_media.side_effect()["items"][1]
    outside["path"] = tmp_path / "other" / "2.jpg"
    with patch(f"{SS}.MediaCursorTracker") as built:
        _, _, _, logs = await _sync(tmp_path, manager, [_room(7)])
    assert _ids(manager.process_media_queue.await_args_list[0].args[1]) == [1]
    assert _ids(built.call_args_list[0].args[1]) == [1, 2]
    (line,) = _events(logs, "media_item_rejected")
    assert (line["phase"], line["count"]) == ("resume", 1)


async def test_owed_run_is_not_settled_toward_given_up(tmp_path):
    manager, _ = _owing(tmp_path)
    await _sync(tmp_path, manager, [_room(7)])
    resuming, downloading = [
        c.kwargs["run"] for c in manager.process_media_queue.await_args_list
    ]
    assert isinstance(resuming, MediaRun) and resuming is not downloading
    (settled,) = manager.settle_media_run.call_args_list
    assert settled.args[0] is downloading


async def test_dead_links_fall_back_to_the_history_read(tmp_path):
    manager, _ = _owing(tmp_path, items=2)
    calls = 0

    async def process(_session, queue, item_callback=None, run=None):
        nonlocal calls
        calls += 1
        for _ in queue:
            await item_callback(calls > 1)  # the links of the list are dead
        return {}

    async def sync_member(_session, _group, _member, queue, **_kwargs):
        queue.extend(_item(tmp_path, 7, mid) for mid in (1, 2))
        return 2

    manager.process_media_queue = AsyncMock(side_effect=process)
    manager.sync_member = AsyncMock(side_effect=sync_member)
    tracker = await _sync_with_real_progress(tmp_path, manager)
    assert _ids(manager.process_media_queue.await_args_list[1].args[1]) == [1, 2]
    final = tracker.get_status()
    assert final["state"] == "complete" and final["failed"] == 0
    assert final["left_out"] is None
    manager.settle_media_run.assert_called_once()


async def test_the_folders_of_resumed_files_get_their_lost_metadata(tmp_path):
    """A voice that landed just before the kill is not in the list any more, and
    nothing else queues media for its member in this run."""
    manager, _ = _owing(tmp_path)
    manager.sync_member = AsyncMock(return_value=1)
    with patch.object(SyncService, "_fill_media_metadata", AsyncMock()) as fill:
        await _sync(tmp_path, manager, [_room(7)])
    fill.assert_awaited_once_with(_item(tmp_path, 7, 1)["member_dir"])


@pytest.mark.parametrize("at", ["download", "settle"])
async def test_a_full_disk_while_resuming_stops_the_run(tmp_path, at):
    manager, order = _owing(tmp_path)
    with patch(f"{SS}.MediaCursorTracker") as built:
        if at == "download":
            manager.process_media_queue = AsyncMock(side_effect=StorageFullError())
        else:
            built.return_value.settle.side_effect = StorageFullError()
        done, progress, saved, logs = await _sync(tmp_path, manager, [_room(7)])
    _assert_stopped_for_storage(done, progress, saved, logs, phase="resuming")
    assert "get_messages" not in order
    manager.save_owed_media.assert_not_called()
    manager.clear_owed_media.assert_not_called()
    (line,) = _events(logs, "owed_media_resume_stopped")
    assert line["error_type"] == "StorageFullError"


async def test_second_run_finishes_the_owed_files_before_reading_rooms(tmp_path):
    picture_at, text_at = "2026-11-20T05:00:00Z", "2026-11-20T06:00:00Z"
    archive = _Archive(
        tmp_path,
        {
            gid: [_row(gid + 1, 1, picture_at, picture=True), _row(gid + 2, 1, text_at)]
            for gid in (100, 200)
        },
    )
    await archive.run(killed_at=("101.jpg", "201.jpg"))
    assert archive.owed.exists()

    on_disk_at_read: list[tuple[bool, bool]] = []
    read = archive.client.get_messages.side_effect

    async def get_messages(*args, **kwargs):
        pictures = sorted(p.name for p in archive.folder.rglob("*.jpg"))
        on_disk_at_read.append(
            (pictures == ["101.jpg", "201.jpg"], archive.owed.exists())
        )
        return await read(*args, **kwargs)

    archive.client.get_messages = AsyncMock(side_effect=get_messages)
    assert sorted(await archive.run()) == ["101.jpg", "201.jpg"]
    assert on_disk_at_read == [(True, False)] * 2
    assert archive.windows[1] == [_minus_overlap(text_at)] * 2
    state = archive.manager()
    for gid in (100, 200):
        assert state.get_last_ts(gid, 1) == text_at
        assert "media_hold_release_ts" not in state.sync_state[f"{gid}_1"]


async def test_a_stop_while_resuming_keeps_the_list_as_it_was(tmp_path):
    archive = _Archive(
        tmp_path,
        {
            100: [
                _row(101, 1, "2026-11-20T05:00:00Z", picture=True),
                _row(102, 1, "2026-11-20T06:00:00Z", picture=True),
            ]
        },
    )
    await archive.run(killed_at=("101.jpg", "102.jpg"))
    before = archive.owed.read_bytes()

    assert await archive.run(killed_at=("102.jpg",)) == ["101.jpg"]
    assert archive.windows[1] == []  # it never came to the rooms
    assert archive.owed.read_bytes() == before

    with capture_logs() as logs:
        assert await archive.run() == ["102.jpg"]  # not 101 again
    (line,) = _events(logs, "owed_media_resumed")
    assert (line["total"], line["saved"], line["downloaded"]) == (2, 1, 1)
    assert not archive.owed.exists()
    state = archive.manager()
    assert state.get_last_ts(100, 1) == "2026-11-20T06:00:00Z"
    assert "media_hold_release_ts" not in state.sync_state["100_1"]


async def test_an_owed_file_that_fails_is_asked_for_again_in_the_same_run(tmp_path):
    first, second, newest = (f"2026-11-20T{hour}:00:00Z" for hour in ("05", "06", "07"))
    archive = _Archive(
        tmp_path,
        {
            100: [
                _row(101, 1, first, picture=True),
                _row(102, 1, second, picture=True),
                _row(103, 1, newest),
            ]
        },
    )
    await archive.run(killed_at=("101.jpg", "102.jpg"))
    listed_at_read: list[bool] = []
    read = archive.client.get_messages.side_effect

    async def get_messages(*args, **kwargs):
        listed_at_read.append(archive.owed.exists())
        return await read(*args, **kwargs)

    archive.client.get_messages = AsyncMock(side_effect=get_messages)
    assert await archive.run(fails=("102.jpg",)) == ["101.jpg"]
    assert listed_at_read == [False]
    # The cursor stopped at the file that is missing.
    assert archive.windows[1] == [_minus_overlap(second)]
    asked = [c.args[2].name for c in archive.client.download_file.await_args_list]
    assert sorted(asked) == ["101.jpg", "102.jpg", "102.jpg"]
    state = archive.manager()
    assert state.get_last_ts(100, 1) == second
    assert state.sync_state["100_1"]["media_hold_release_ts"] == newest
    assert not archive.owed.exists()


async def test_an_unreadable_list_never_stops_a_sync_and_is_removed(tmp_path):
    archive = _Archive(tmp_path, {100: [_row(101, 1, "2026-11-20T05:00:00Z")]})
    archive.owed.write_text('{"version": 1, "items": [', encoding="utf-8")
    assert await archive.run() == []
    assert len(archive.windows[0]) == 1
    assert not archive.owed.exists()


# --- a missing file that only the list remembers ------------------------------------

HERS_AT, LATER_AT = "2026-11-20T05:00:00Z", "2026-11-20T09:00:00Z"


def _dropped(logs: list[Any]) -> dict[str, int]:
    """The reasons of ``owed_media_dropped`` that counted a file."""
    reasons = ("on_disk", "given_up", "cursor_held", "room_closed", "room_read")
    lines = _events(logs, "owed_media_dropped")
    assert len(lines) <= 1
    return {r: line[r] for line in lines for r in reasons if line[r]}


async def _killed_with_an_unlisted_authors_newest_picture(
    tmp_path: Path, *, url: str | None = None
) -> _Archive:
    """Her newest message has the picture, so her cursor has no hold, and the
    listed member's cursor is far later. The room was scanned before."""
    archive = _Archive(tmp_path, {100: [_row(10, 1, "2026-11-19T05:00:00Z")]})
    await archive.run()
    hers = _row(11, EXTRA["id"], HERS_AT, picture=True)
    if url is not None:
        hers["file"] = url
    archive.rows[100] += [hers, _row(12, 1, LATER_AT)]
    await archive.run(killed_at=("11.jpg",))
    state = archive.manager()
    assert state.history_scanned(100)
    assert state.get_last_ts(100, EXTRA["id"]) == HERS_AT
    assert "media_hold_release_ts" not in state.sync_state[f"100_{EXTRA['id']}"]
    return archive


async def test_an_unlisted_authors_file_that_fails_is_never_forgotten(tmp_path):
    archive = await _killed_with_an_unlisted_authors_newest_picture(tmp_path)
    with capture_logs() as logs:
        assert await archive.run(fails=("11.jpg",)) == []
    (line,) = _events(logs, "owed_media_unprotected")
    assert (line["rooms"], line["files"]) == (1, 1)
    (line,) = _events(logs, "room_window_widened")
    assert (line["authors"], line["reason"]) == (1, "unprotected_media")
    assert archive.windows[-1] == [_minus_overlap(HERS_AT)]
    asked = [c.args[2].name for c in archive.client.download_file.await_args_list]
    assert asked == ["11.jpg", "11.jpg"]  # from the list, and after the read
    (line,) = _events(logs, "sync_left_out")
    assert line["files"] == 1
    (line,) = _events(logs, "owed_media_kept")
    assert (line["rooms"], line["files"]) == (1, 1)

    assert await archive.run() == ["11.jpg"]
    assert not archive.owed.exists()
    # Widened only while the file was missing.
    assert archive.windows[-1] == [_minus_overlap(LATER_AT)]


async def test_an_unlisted_authors_expired_link_is_renewed_by_the_read(tmp_path):
    archive = await _killed_with_an_unlisted_authors_newest_picture(
        tmp_path, url="https://cdn.example/11.jpg?Expires=1000"
    )
    archive.rows[100][1]["file"] = "https://cdn.example/11.jpg"
    with capture_logs() as logs:
        assert await archive.run() == ["11.jpg"]
    assert archive.windows[-1] == [_minus_overlap(HERS_AT)]
    assert not archive.owed.exists()
    assert _dropped(logs) == {"on_disk": 1}


@pytest.mark.parametrize("expired", [False, True])
async def test_a_second_kill_after_the_resuming_phase_forgets_nothing(
    tmp_path, expired
):
    url = "https://cdn.example/11.jpg?Expires=1000" if expired else None
    archive = await _killed_with_an_unlisted_authors_newest_picture(tmp_path, url=url)
    archive.rows[100][1]["file"] = "https://cdn.example/11.jpg"
    with patch.object(
        SyncManager, "history_scanned", side_effect=asyncio.CancelledError()
    ):  # the first thing phase 2 asks
        await archive.run(fails=("11.jpg",), killed_at=("none",))
    assert archive.windows[-1] == []
    stored = json.loads(archive.owed.read_text(encoding="utf-8"))
    assert _ids(stored["items"]) == [11]

    assert await archive.run() == ["11.jpg"]
    assert not archive.owed.exists()


@pytest.mark.parametrize("room", ["unknown", "closed"])
async def test_every_save_names_the_files_only_the_list_remembers(tmp_path, room):
    """Room 9 is not read in this run, and its author has no hold."""
    manager, order = _owing(tmp_path)
    owed = manager.load_owed_media.side_effect()["items"][0]
    owed["state_key"] = "9_5"
    manager.sync_state = {"9_5": {"last_sync_ts": owed["timestamp"]}}
    rooms = [_room(7)]
    if room == "closed":
        rooms.append({**_room(9), "state": "closed"})
    manager.client.get_groups = AsyncMock(return_value=rooms)
    _, _, _, logs = await _sync(tmp_path, manager, rooms)
    saved = [_ids(c.args[0]) for c in manager.save_owed_media.call_args_list]
    # After the resuming phase, after room 7, before the downloads.
    assert saved[:3] == [[1], [7000, 1], [7000, 1]]
    # A closed room never brings the file back, so it is not kept for ever.
    assert saved[3:] == ([[1]] if room == "unknown" else [])
    assert order.count("clear_owed_media") == (0 if room == "unknown" else 1)
    assert _dropped(logs) == ({} if room == "unknown" else {"room_closed": 1})


async def test_a_carried_file_that_was_given_up_leaves_the_list(tmp_path):
    manager, _ = _owing(tmp_path)
    owed = manager.load_owed_media.side_effect()["items"][0]
    owed["state_key"] = "9_5"
    manager.sync_state = {"9_5": {"last_sync_ts": owed["timestamp"]}}
    manager.given_up_media = MagicMock(
        return_value=[{"group_id": 9, "member_id": 5, "message_id": 1}]
    )
    _, _, _, logs = await _sync(tmp_path, manager, [_room(7)])
    assert _dropped(logs) == {"given_up": 1}
    assert not _events(logs, "owed_media_kept")
    manager.clear_owed_media.assert_called_once_with()


async def test_a_stop_saves_the_queue_and_the_carried_files_once_each(tmp_path):
    manager, order = _owing(tmp_path, items=2)
    elsewhere, hers = manager.load_owed_media.side_effect()["items"]
    elsewhere["state_key"], hers["state_key"] = "9_5", "7_5"
    manager.sync_state = {
        key: {"last_sync_ts": hers["timestamp"]} for key in ("9_5", "7_5")
    }

    async def sync_member(_session, _group, _member, queue, **_kwargs):
        queue.append(_item(tmp_path, 7, 7000))
        queue.append(dict(hers))  # the read queued hers again
        raise SessionExpiredError("expired")

    manager.sync_member = AsyncMock(side_effect=sync_member)
    with pytest.raises(SessionExpiredError):
        await _sync(tmp_path, manager, [_room(7)])
    saved = [_ids(c.args[0]) for c in manager.save_owed_media.call_args_list]
    assert saved == [[1, 2], [7000, 2, 1]]
    assert "clear_owed_media" not in order


async def test_a_file_whose_message_is_no_longer_offered_is_dropped(tmp_path):
    archive = await _killed_with_an_unlisted_authors_newest_picture(tmp_path)
    archive.rows[100].pop(1)
    with capture_logs() as logs:
        assert await archive.run(fails=("11.jpg",)) == []
    assert archive.windows[-1] == [_minus_overlap(HERS_AT)]
    assert _dropped(logs) == {"room_read": 1}
    assert not archive.owed.exists()


async def test_a_file_that_holds_her_cursor_again_needs_no_list(tmp_path):
    archive = await _killed_with_an_unlisted_authors_newest_picture(tmp_path)
    archive.rows[100].append(_row(13, EXTRA["id"], "2026-11-20T06:00:00Z"))
    with capture_logs() as logs:
        assert await archive.run(fails=("11.jpg",)) == []
    assert _dropped(logs) == {"cursor_held": 1}
    assert not archive.owed.exists()
    assert await archive.run() == ["11.jpg"]


@pytest.mark.parametrize("stored", ["no_entry", "no_cursor"])
async def test_an_unlisted_author_without_a_stored_cursor_is_carried(tmp_path, stored):
    archive = await _killed_with_an_unlisted_authors_newest_picture(tmp_path)
    key = f"100_{EXTRA['id']}"
    state = archive.manager()
    if stored == "no_entry":
        del state.sync_state[key]
    else:
        del state.sync_state[key]["last_sync_ts"]
    assert state.save_sync_state()

    with capture_logs() as logs:
        assert await archive.run(fails=("11.jpg",)) == []
    (line,) = _events(logs, "owed_media_unprotected")
    assert (line["rooms"], line["files"]) == (1, 1)
    assert archive.windows[-1] == [_minus_overlap(HERS_AT)]
    assert await archive.run() == ["11.jpg"]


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


# --- a lost connection ---------------------------------------------------------------


def _no_answer() -> ApiError:
    """A network failure as pysaka raises it."""
    error = ApiError("private")
    error.__cause__ = aiohttp.ClientConnectionError("private")
    return error


def _offline(manager: MagicMock, *, fetched: int = 0, refused: bool = False) -> None:
    """Every download call fetches its first ``fetched`` files and fails the rest
    (with ``refused`` they are held for a 403, as pysaka holds them), and the API
    does not answer."""

    async def process(_session, queue, item_callback=None, run=None):
        for n, item in enumerate(queue):
            if n >= fetched and refused:
                run.held[item["path"]] = item
            await item_callback(n < fetched)
        return {}

    manager.process_media_queue = AsyncMock(side_effect=process)
    manager.client.get_profile = AsyncMock(side_effect=_no_answer())


def _assert_stopped_for_network(
    done: bool, progress: MagicMock, saved: dict[str, Any], logs: list[Any]
) -> None:
    assert done is False
    progress.error.assert_called_once_with("network", code="network")
    progress.complete.assert_not_called()
    assert saved["last_sync"] == BEFORE
    assert "last_partial_sync" not in saved
    assert LEFT_OUT not in saved
    (line,) = _events(logs, "sync_stopped")
    assert (line["reason"], line["phase"]) == ("network", "downloading")


async def test_a_chunk_with_no_success_ends_the_run_as_network(tmp_path):
    manager, _ = _recording(tmp_path, [8], files=150)
    # Earlier cursors: the room is marked only after the media phase.
    manager.sync_state = {"8_1": {}}
    manager.get_last_ts = MagicMock(return_value="2026-11-01T00:00:00Z")
    _offline(manager)
    done, progress, saved, logs = await _sync(tmp_path, manager, [_room(8)])
    assert manager.process_media_queue.await_count == 1
    manager.client.get_profile.assert_awaited_once()
    _assert_stopped_for_network(done, progress, saved, logs)
    assert saved[MARKER] > BEFORE  # every room was read
    manager.clear_owed_media.assert_not_called()
    assert len(manager.save_owed_media.call_args.args[0]) == 150
    manager.settle_media_run.assert_not_called()
    manager.mark_history_scanned.assert_not_called()
    (line,) = _events(logs, "media_connection_lost")
    assert (line["chunk_items"], line["processed"], line["remaining"]) == (50, 50, 100)


async def test_a_connection_lost_midway_stops_after_the_first_empty_chunk(tmp_path):
    manager, _ = _recording(tmp_path, [7], files=150)
    calls = 0

    async def process(_session, queue, item_callback=None, run=None):
        nonlocal calls
        calls += 1
        for _ in queue:
            await item_callback(calls == 1)
        return {}

    manager.process_media_queue = AsyncMock(side_effect=process)
    manager.client.get_profile = AsyncMock(side_effect=_no_answer())
    done, progress, saved, logs = await _sync(tmp_path, manager, [_room(7)])
    assert calls == 2
    _assert_stopped_for_network(done, progress, saved, logs)
    assert saved[MARKER] > BEFORE  # every room was read
    (line,) = _events(logs, "media_connection_lost")
    assert (line["processed"], line["remaining"]) == (100, 50)


async def test_a_question_without_an_answer_in_time_is_a_lost_connection(tmp_path):
    manager, _ = _recording(tmp_path, [7], files=60)
    _offline(manager)

    async def hang(_session):
        await asyncio.Event().wait()

    manager.client.get_profile = AsyncMock(side_effect=hang)
    with patch(f"{SS}.CONNECTION_PROBE_TIMEOUT", 0.01):
        done, progress, saved, logs = await _sync(tmp_path, manager, [_room(7)])
    _assert_stopped_for_network(done, progress, saved, logs)
    assert saved[MARKER] > BEFORE  # every room was read


async def test_a_first_sync_cut_off_in_the_downloads_opens_without_a_last_sync(
    tmp_path,
):
    manager, _ = _recording(tmp_path, [7], files=60)
    _offline(manager)
    done, progress, saved, logs = await _sync(
        tmp_path, manager, [_room(7)], last_sync=None
    )
    assert done is False
    progress.error.assert_called_once_with("network", code="network")
    assert isinstance(saved[MARKER], str)
    assert "last_sync" not in saved
    assert len(_events(logs, "first_sync_marked")) == 1
    assert len(manager.save_owed_media.call_args.args[0]) == 60
    manager.clear_owed_media.assert_not_called()


async def test_a_lost_connection_with_a_room_left_out_sets_no_marker(tmp_path):
    manager, _ = _recording(tmp_path, [7, 8], files=60)
    rows = manager.client.get_messages.return_value
    manager.client.get_messages = _failing_for(8, ApiError("private", 503), rows)
    _offline(manager)
    rooms = [_room(7), _room(8)]
    done, progress, saved, logs = await _sync(tmp_path, manager, rooms)
    _assert_stopped_for_network(done, progress, saved, logs)
    assert MARKER not in saved


async def test_a_marker_that_cannot_be_saved_keeps_the_network_outcome(tmp_path):
    manager, _ = _recording(tmp_path, [7], files=60)
    _offline(manager)
    real = SyncService._save_stopped_run

    async def save(self, *args, **kwargs):
        self.save_metadata = AsyncMock(side_effect=PermissionError("private"))
        await real(self, *args, **kwargs)

    with patch.object(SyncService, "_save_stopped_run", save):
        done, progress, saved, logs = await _sync(tmp_path, manager, [_room(7)])
    _assert_stopped_for_network(done, progress, saved, logs)
    assert MARKER not in saved
    (line,) = _events(logs, "first_sync_mark_failed")
    assert line["error_type"] == "PermissionError"
    assert "private" not in str(logs)


@pytest.mark.parametrize(
    "answer",
    [
        {"return_value": {}},
        {"side_effect": RateLimitedError("private", 30)},
        {"side_effect": ApiError("private", 503)},
        {"side_effect": SessionExpiredError("private")},
    ],
    ids=["answers", "rate_limited", "server_error", "signed_out"],
)
async def test_an_api_that_answers_keeps_the_downloads_going(tmp_path, answer):
    manager, _ = _recording(tmp_path, [7], files=150)
    _offline(manager)
    manager.client.get_profile = AsyncMock(**answer)
    done, progress, _, logs = await _sync(tmp_path, manager, [_room(7)])
    assert done is True
    progress.error.assert_not_called()
    assert manager.process_media_queue.await_count == 3
    manager.client.get_profile.assert_awaited_once()  # three dead chunks
    (line,) = _events(logs, "media_chunk_failed_connection_ok")
    assert (line["chunk_items"], line["processed"], line["remaining"]) == (50, 50, 100)
    assert not _events(logs, "media_connection_lost")
    assert "private" not in str(logs)


@pytest.mark.parametrize(
    "files,fetched,refused",
    [(120, 0, True), (9, 0, False), (120, 1, False)],
    ids=["refusals", "small_chunk", "one_success"],
)
async def test_failures_that_do_not_mean_a_lost_connection(
    tmp_path, files, fetched, refused
):
    manager, _ = _recording(tmp_path, [7], files=files)
    _offline(manager, fetched=fetched, refused=refused)
    done, progress, _, logs = await _sync(tmp_path, manager, [_room(7)])
    assert done is True
    assert manager.process_media_queue.await_count == (files + 49) // 50
    progress.error.assert_not_called()
    manager.client.get_profile.assert_not_awaited()
    assert not _events(logs, "media_connection_lost")
    manager.settle_media_run.assert_called_once()


async def test_a_chunk_of_files_already_on_disk_does_not_stop_the_run(tmp_path):
    """On pysaka's real queue and client: a file that is there is reported
    fetched without a request."""
    queue = [_item(tmp_path, 7, n) for n in range(60)]
    for item in queue:
        item["path"].parent.mkdir(parents=True, exist_ok=True)
        item["path"].write_bytes(b"picture")
    client = Client(group=Group.HINATAZAKA46, access_token="token")
    session = MagicMock()
    svc = SyncService()
    svc.manager = SyncManager(client, tmp_path / "日向坂46")
    svc.manager.update_message_metadata = AsyncMock()
    on_item = AsyncMock()
    ask = AsyncMock(return_value=False)
    await svc._download_media(
        session,
        queue,
        on_item=on_item,
        media_run=MediaRun(),
        tracker=None,
        connection_probe=ConnectionProbe(ask),
    )
    assert [c.args[0] for c in on_item.await_args_list] == [True] * 60
    session.get.assert_not_called()
    ask.assert_not_awaited()


async def test_a_lost_connection_while_resuming_still_reads_the_rooms(tmp_path):
    manager, _ = _owing(tmp_path, items=60)
    manager.sync_state = {}
    loaded = manager.load_owed_media.side_effect()
    # Posted by an author outside the member list: only the list remembers it.
    loaded["items"][-1]["state_key"] = "7_5"
    calls = 0

    async def process(_session, queue, item_callback=None, run=None):
        nonlocal calls
        calls += 1
        for _ in queue:
            await item_callback(calls > 1)
        return {}

    manager.process_media_queue = AsyncMock(side_effect=process)
    manager.client.get_profile = AsyncMock(side_effect=_no_answer())
    rows = manager.client.get_messages.side_effect
    at_first_read: list[tuple[int, int]] = []

    async def get_messages(*args, **kwargs):
        at_first_read.append(
            (manager.save_owed_media.call_count, manager.clear_owed_media.call_count)
        )
        return await rows(*args, **kwargs)

    manager.client.get_messages = AsyncMock(side_effect=get_messages)
    done, progress, _, logs = await _sync(tmp_path, manager, [_room(7)])
    assert done is True
    progress.error.assert_not_called()
    assert at_first_read == [(0, 0)]
    first_save = manager.save_owed_media.call_args_list[0].args[0]
    assert _ids(first_save) == [7000, 60]
    (line,) = _events(logs, "owed_media_resume_stopped")
    assert (line["reason"], line["carried"]) == ("network", 1)
    assert line["error_type"] == MediaConnectionLost.__name__
    assert not _events(logs, "owed_media_resumed")
    assert not _events(logs, "sync_stopped")


async def test_a_connection_gone_while_resuming_fails_at_the_first_room(tmp_path):
    names = tuple(f"{1000 + n}.jpg" for n in range(60))
    rows = [
        _row(1000 + n, 1, f"2026-11-20T05:{n:02d}:00Z", picture=True) for n in range(60)
    ]
    archive = _Archive(tmp_path, {100: rows})
    await archive.run(killed_at=names)
    owed = archive.owed.read_bytes()

    archive.client.download_file = AsyncMock(return_value=False)
    archive.client.get_profile = AsyncMock(side_effect=_no_answer())
    archive.client.get_messages = AsyncMock(side_effect=_no_answer())
    manager = archive.manager()
    manager._archive_profile_images_safely = AsyncMock()
    progress = MagicMock()
    with capture_logs() as logs:
        done = await _run_start_sync(
            SyncService(),
            tmp_path,
            groups=archive.rooms,
            members=MEMBERS,
            mock_manager=manager,
            progress_mock=progress,
        )
    assert done is False
    archive.client.get_messages.assert_awaited()
    progress.error.assert_called_once_with("network", code="network")
    assert archive.owed.read_bytes() == owed
    (line,) = _events(logs, "owed_media_resume_stopped")
    assert line["reason"] == "network"


async def test_only_an_answer_that_is_there_is_remembered(tmp_path):
    """Lost while resuming, back for the rooms, lost again in the media phase."""
    manager, _ = _owing(tmp_path, items=60)
    manager.sync_state = {}

    async def sync_member(_session, _group, _member, queue, **_kwargs):
        queue.extend(_item(tmp_path, 7, 7000 + n) for n in range(20))
        return 20

    manager.sync_member = AsyncMock(side_effect=sync_member)
    _offline(manager)
    done, progress, saved, logs = await _sync(tmp_path, manager, [_room(7)])
    assert manager.client.get_profile.await_count == 2
    _assert_stopped_for_network(done, progress, saved, logs)
    assert saved[MARKER] > BEFORE  # every room was read
    assert len(_events(logs, "media_connection_lost")) == 2
    manager.clear_owed_media.assert_not_called()


async def test_a_cancel_during_the_question_stays_a_cancel(tmp_path):
    manager, _ = _recording(tmp_path, [7], files=60)
    _offline(manager)

    async def cancelled(_session):
        manager.run_task.cancel()
        await asyncio.Event().wait()

    manager.client.get_profile = AsyncMock(side_effect=cancelled)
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
        with pytest.raises(asyncio.CancelledError):
            await run
    manager.client.get_profile.assert_awaited_once()
    progress.error.assert_called_once_with("CANCELLED")
    assert not _events(logs, "media_connection_lost")
    assert not _events(logs, "sync_stopped")


async def test_files_that_are_gone_do_not_stop_a_run_whose_api_answers(tmp_path):
    """On pysaka's real queue: a 404 is counted there and never held."""
    names = tuple(f"{1000 + n}.jpg" for n in range(12))
    rows = [
        _row(1000 + n, 1, f"2026-11-20T05:{n:02d}:00Z", picture=True) for n in range(12)
    ]
    archive = _Archive(tmp_path, {100: rows})
    archive.client.take_unavailable_reason = MagicMock(return_value="http_404")
    # The profile step of a real manager reads the profile too: count the question.
    with (
        patch.object(
            SyncService, "_connection_is_up", AsyncMock(return_value=True)
        ) as asked,
        capture_logs() as logs,
    ):
        assert await archive.run(fails=names) == []
    asked.assert_awaited_once()
    (line,) = _events(logs, "media_chunk_failed_connection_ok")
    assert (line["chunk_items"], line["processed"], line["remaining"]) == (12, 12, 0)
    assert not _events(logs, "media_connection_lost")


async def test_without_a_question_to_ask_a_dead_chunk_stops_nothing(tmp_path):
    svc = SyncService()
    svc.manager = MagicMock()
    _offline(svc.manager)
    svc.manager.update_message_metadata = AsyncMock()
    with capture_logs() as logs:
        await svc._download_media(
            MagicMock(),
            [_item(tmp_path, 7, n) for n in range(60)],
            on_item=AsyncMock(),
            media_run=MediaRun(),
            tracker=None,
            connection_probe=None,
        )
    assert svc.manager.process_media_queue.await_count == 2
    assert not _events(logs, "media_connection_lost")
