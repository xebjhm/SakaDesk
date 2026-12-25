"""How a sync ends: complete, complete with something left out, or failed with a
code (alignment audit 2026-12-25: SYNC-2, SYNC-3, SYNC-8)."""

import asyncio
import errno
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import aiohttp
import pytest
from pysaka import ApiError, RateLimitedError
from structlog.testing import capture_logs

from backend.api.progress import ProgressManager, SyncProgress
from backend.services.sync_coordinator import SyncCoordinator, failure_code
from backend.services.sync_service import SyncService
from backend.tests.test_sync_service_core import (
    _make_message,
    _make_metadata,
    _mock_sync_manager,
    _run_start_sync,
)

BEFORE = "2026-11-01T00:00:00+00:00"
MEMBERS = [{"id": 1, "name": "空野 ひかり", "thumbnail": None, "portrait": None}]


def _room(gid: int) -> dict[str, Any]:
    return {
        "id": gid,
        "name": f"部屋{gid}",
        "state": "open",
        "subscription": {"state": "active"},
    }


def _manager(rooms: list[dict[str, Any]]) -> MagicMock:
    client = MagicMock()
    client.access_token = "tok"
    client.refresh_if_needed = AsyncMock()
    client.get_groups = AsyncMock(return_value=rooms)
    client.get_members = AsyncMock(return_value=MEMBERS)
    client.get_messages = AsyncMock(
        return_value=[_make_message(10, 1, "2026-11-20T05:00:00Z")]
    )
    manager = _mock_sync_manager()
    manager.get_last_ts = MagicMock(return_value="2026-11-20T12:00:00Z")
    manager.get_last_id = MagicMock(return_value=5)
    manager.sync_member = AsyncMock(return_value=1)
    manager.process_media_queue = AsyncMock(return_value={})
    manager.client = client
    return manager


def _failing_for(gid: int, error: Exception, result: Any) -> AsyncMock:
    async def call(_session, group_id, **_kwargs):
        if group_id == gid:
            raise error
        return result

    return AsyncMock(side_effect=call)


async def _sync(
    tmp_path: Path, manager: MagicMock, rooms: list[dict[str, Any]], **metadata: Any
) -> tuple[bool, MagicMock, dict[str, Any], list[Any]]:
    progress = MagicMock()
    saved: dict[str, Any] = {}
    with capture_logs() as logs:
        done = await _run_start_sync(
            SyncService(),
            tmp_path,
            groups=rooms,
            members=MEMBERS,
            mock_manager=manager,
            metadata={**_make_metadata(last_sync=BEFORE), **metadata},
            saved=saved,
            progress_mock=progress,
        )
    return done, progress, saved, logs


@pytest.mark.asyncio
async def test_no_member_list_at_all_is_a_failure(tmp_path):
    rooms = [_room(100), _room(200)]
    manager = _manager(rooms)
    manager.client.get_members = AsyncMock(side_effect=ApiError("private", 503))
    done, progress, saved, _ = await _sync(tmp_path, manager, rooms)
    assert done is False
    progress.complete.assert_not_called()
    progress.error.assert_called_once_with("server_error", code="server_error")
    assert saved["last_sync"] == BEFORE


@pytest.mark.asyncio
@pytest.mark.parametrize("what", ["get_members", "get_messages"])
async def test_an_unread_room_is_counted_and_last_sync_stays(tmp_path, what):
    rooms = [_room(100), _room(200)]
    manager = _manager(rooms)
    result = getattr(manager.client, what).return_value
    setattr(manager.client, what, _failing_for(200, ApiError("private", 503), result))
    done, progress, saved, logs = await _sync(tmp_path, manager, rooms)
    assert done is True
    progress.error.assert_not_called()
    progress.complete.assert_called_once_with(left_out={"rooms": 1, "files": 0})
    assert saved["last_sync"] == BEFORE
    assert saved["last_partial_sync"] > BEFORE
    (line,) = [e for e in logs if e["event"] == "sync_left_out"]
    assert (line["rooms"], line["files"], line["group_ids"]) == (1, 0, [200])
    assert "private" not in str(line)


@pytest.mark.asyncio
async def test_failed_files_are_counted_and_last_sync_stays(tmp_path):
    rooms = [_room(100)]
    manager = _manager(rooms)
    member_dir = tmp_path / "日向坂46" / "messages" / "100 r" / "1 m"

    async def sync_member(_session, _group, _member, queue, **_kwargs):
        for mid in (10, 11):
            queue.append(
                {
                    "message_id": mid,
                    "member_dir": member_dir,
                    "media_type": "picture",
                    "url": f"u{mid}",
                    "path": member_dir / "picture" / f"{mid}.jpg",
                    "timestamp": "2026-11-20T05:00:00Z",
                }
            )
        return 2

    async def process(_session, queue, item_callback=None):
        for item in queue:
            await item_callback(item["message_id"] == 10)
        return {}

    manager.sync_member = AsyncMock(side_effect=sync_member)
    manager.process_media_queue = AsyncMock(side_effect=process)
    manager.update_message_metadata = AsyncMock()
    done, progress, saved, _ = await _sync(tmp_path, manager, rooms)
    assert done is True
    progress.complete.assert_called_once_with(left_out={"rooms": 0, "files": 1})
    assert saved["last_sync"] == BEFORE


@pytest.mark.asyncio
async def test_a_clean_sync_moves_last_sync_and_clears_the_partial_mark(tmp_path):
    rooms = [_room(100)]
    done, progress, saved, _ = await _sync(
        tmp_path, _manager(rooms), rooms, last_partial_sync=BEFORE
    )
    assert done is True
    progress.complete.assert_called_once_with()
    assert saved["last_sync"] > BEFORE
    assert "last_partial_sync" not in saved


@pytest.mark.asyncio
async def test_every_room_failing_reports_why(tmp_path):
    rooms = [_room(100)]
    manager = _manager(rooms)
    offline = ApiError("private")
    offline.__cause__ = aiohttp.ClientConnectionError("private")
    manager.client.get_messages = AsyncMock(side_effect=offline)
    done, progress, _, _ = await _sync(tmp_path, manager, rooms)
    assert done is False
    progress.error.assert_called_once_with("network", code="network")


def _caused(error: Exception, cause: Exception) -> Exception:
    error.__cause__ = cause
    return error


def _content_type_error() -> aiohttp.ContentTypeError:
    return aiohttp.ContentTypeError(MagicMock(), (), status=200, message="x")


@pytest.mark.parametrize(
    ("error", "code"),
    [
        (RateLimitedError("x"), "rate_limited"),
        (aiohttp.ClientConnectionError(), "network"),
        (asyncio.TimeoutError(), "network"),
        (ConnectionResetError(), "network"),
        (ApiError("x", 503), "server_error"),
        (_caused(ApiError("x"), asyncio.TimeoutError()), "network"),
        (_caused(RuntimeError("x"), ApiError("x", 500)), "server_error"),
        (OSError(errno.ENOSPC, "x"), "storage"),
        (_caused(RuntimeError("x"), OSError(errno.ENOSPC, "x")), "storage"),
        # Not known to be a full disk: a read, a lock, a missing file or drive.
        (PermissionError(errno.EACCES, "x"), "sync_failed"),
        (FileNotFoundError(errno.ENOENT, "x"), "sync_failed"),
        (TimeoutError(errno.ETIMEDOUT, "x"), "sync_failed"),
        # A maintenance page: the service answered, the connection is fine.
        (_content_type_error(), "server_error"),
        (_caused(ApiError("x"), _content_type_error()), "server_error"),
        (aiohttp.ClientPayloadError("x"), "network"),
        (aiohttp.InvalidURL("x"), "sync_failed"),
        (ValueError("x"), "sync_failed"),
    ],
)
def test_failure_code(error, code):
    assert failure_code(error) == code


def test_left_out_is_reported_until_the_next_run():
    progress = SyncProgress()
    assert progress.get_status()["left_out"] is None
    progress.complete(left_out={"rooms": 1, "files": 2})
    assert progress.get_status()["left_out"] == {"rooms": 1, "files": 2}
    progress.reset()
    assert progress.get_status()["left_out"] is None


@pytest.mark.asyncio
async def test_a_sequence_reports_why_and_what_was_left_out():
    progress = ProgressManager()
    started: dict[str, dict[str, Any]] = {}

    async def run_job(job) -> None:
        tracker = progress.get(job.service)
        started[job.service] = tracker.get_status()
        if job.service == "sakurazaka46":
            tracker.error("network", code="network")
        elif job.service == "yodel":
            tracker.error("boom")
        else:
            tracker.complete(left_out={"rooms": 1, "files": 2})

    coordinator = SyncCoordinator(
        run_job=run_job,
        register_task=lambda job, task: None,
        cancel_running=AsyncMock(),
        progress=progress,
        on_sequence_end=lambda seq: None,
    )
    coordinator.start_sequence(
        ["nogizaka46", "sakurazaka46", "hinatazaka46", "yodel"],
        blocking=True,
        origin="api",
    )
    await coordinator.wait_idle()
    sequence = coordinator.snapshot()["sequence"]
    assert sequence["left_out"] == {"rooms": 2, "files": 4}
    assert sequence["error_codes"] == {
        "sakurazaka46": "network",
        "yodel": "sync_failed",
    }
    assert started["nogizaka46"]["detail_code"] == "initializing"


@pytest.mark.asyncio
async def test_a_verify_starts_with_a_code_and_no_sentence():
    progress = ProgressManager()
    started: list[dict[str, Any]] = []

    async def run_job(job) -> None:
        started.append(progress.get(job.service).get_status())
        progress.get(job.service).complete()

    coordinator = SyncCoordinator(
        run_job=run_job,
        register_task=lambda job, task: None,
        cancel_running=AsyncMock(),
        progress=progress,
        on_sequence_end=lambda seq: None,
    )
    coordinator.enqueue("yodel", kind="verify", origin="api")
    await coordinator.wait_idle()
    assert started[0]["detail_code"] == "scanning_media"
    assert started[0]["detail"] == ""


@pytest.mark.asyncio
@pytest.mark.parametrize("step", ["backfill_past_messages", "sync_letters"])
async def test_a_failed_step_after_the_messages_leaves_the_room_out(tmp_path, step):
    """pysaka raises here only for a real failure (e.g. the disk)."""
    rooms = [_room(100)]
    manager = _manager(rooms)
    setattr(manager, step, AsyncMock(side_effect=PermissionError("private")))
    done, progress, saved, _ = await _sync(tmp_path, manager, rooms)
    assert done is True
    progress.complete.assert_called_once_with(left_out={"rooms": 1, "files": 0})
    assert saved["last_sync"] == BEFORE


@pytest.mark.asyncio
@pytest.mark.parametrize("last_ts", ["2026-11-20T05:00:00Z", None])
async def test_messages_that_could_not_be_saved_leave_the_room_out(tmp_path, last_ts):
    """pysaka returns 0, and does not raise, when messages.json cannot be written."""
    rooms = [_room(100)]
    manager = _manager(rooms)
    manager.get_last_ts = MagicMock(return_value=last_ts)
    manager.sync_member = AsyncMock(return_value=0)
    done, progress, saved, logs = await _sync(tmp_path, manager, rooms)
    assert done is True
    progress.complete.assert_called_once_with(left_out={"rooms": 1, "files": 0})
    assert saved["last_sync"] == BEFORE
    (line,) = [e for e in logs if e["event"] == "member_messages_not_saved"]
    assert (line["group_id"], line["member_id"]) == (100, 1)


@pytest.mark.asyncio
async def test_a_room_scan_counts_unsaved_rows_older_than_the_cursor(tmp_path):
    rooms = [_room(100)]
    manager = _manager(rooms)
    manager.history_scanned = MagicMock(return_value=False)
    manager.sync_member = AsyncMock(return_value=0)
    _, progress, _, _ = await _sync(tmp_path, manager, rooms)
    progress.complete.assert_called_once_with(left_out={"rooms": 1, "files": 0})


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "rows",
    [
        [],
        [_make_message(10, 2, "2026-11-20T13:00:00Z")],
        [_make_message(10, 1, "2026-11-20T11:59:00Z")],
        [{**_make_message(10, 1, "2026-11-20T13:00:00Z"), "text": ""}],
        [{**_make_message(10, 1, "2026-11-20T13:00:00Z"), "id": "x-1"}],
    ],
    ids=["none", "another member", "before the cursor", "empty entry", "bad id"],
)
async def test_nothing_to_save_is_a_clean_sync(tmp_path, rows):
    """0 also means "nothing new": it must never hold "Last synced" back."""
    rooms = [_room(100)]
    manager = _manager(rooms)
    manager.client.get_messages = AsyncMock(return_value=rows)
    manager.sync_member = AsyncMock(return_value=0)
    _, progress, saved, _ = await _sync(tmp_path, manager, rooms)
    progress.complete.assert_called_once_with()
    assert saved["last_sync"] > BEFORE


@pytest.mark.asyncio
async def test_a_first_sync_that_is_partial_records_its_time(tmp_path):
    rooms = [_room(100)]
    manager = _manager(rooms)
    manager.sync_member = AsyncMock(return_value=0)
    manager.get_last_ts = MagicMock(return_value=None)
    done, _, saved, _ = await _sync(tmp_path, manager, rooms, last_sync=None)
    assert done is True
    assert "last_sync" not in saved
    assert saved["last_partial_sync"] > BEFORE
