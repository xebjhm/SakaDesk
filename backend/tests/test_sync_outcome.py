"""How a sync ends: complete, complete with something left out, or failed with a
code (alignment audit 2026-12-25: SYNC-2, SYNC-3, SYNC-8)."""

import asyncio
import contextlib
import copy
import errno
import json
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import aiohttp
import pytest
import time_machine
from pysaka import (
    ApiError,
    RateLimitedError,
    SessionExpiredError,
    StorageFullError,
    SyncManager,
)
from structlog.testing import capture_logs

from backend.api import sync as sync_api
from backend.api.profile import ProfileResponse
from backend.api.progress import ProgressManager, SyncProgress
from backend.services import first_sync, session_store
from backend.services.service_utils import get_service_display_name
from backend.services.sync_coordinator import SyncCoordinator, failure_code
from backend.services.sync_service import SyncService
from backend.tests.test_session_store import NEW, NEWER
from backend.tests.test_sync_service_core import (
    _make_message,
    _make_metadata,
    _mock_sync_manager,
    _run_start_sync,
)
from backend.tests.test_verify_media import _repairable

BEFORE = "2026-11-01T00:00:00+00:00"
SERVICE_ID = "hinatazaka46"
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


def _manager_with_a_failing_file(
    tmp_path: Path, rooms: list[dict[str, Any]]
) -> MagicMock:
    """A manager whose one room queues two files, the second of which fails."""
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

    async def process(_session, queue, item_callback=None, run=None):
        for item in queue:
            await item_callback(item["message_id"] == 10)
        return {}

    manager.sync_member = AsyncMock(side_effect=sync_member)
    manager.process_media_queue = AsyncMock(side_effect=process)
    manager.update_message_metadata = AsyncMock()
    return manager


@pytest.mark.asyncio
async def test_failed_files_are_counted_and_last_sync_stays(tmp_path):
    rooms = [_room(100)]
    manager = _manager_with_a_failing_file(tmp_path, rooms)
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


# --- the room list, and files the service did not provide -------------------------


@pytest.mark.asyncio
async def test_a_refused_room_list_is_a_failure_and_keeps_the_session(tmp_path):
    manager = _manager([])
    manager.client.get_groups = AsyncMock(side_effect=ApiError("private", 403))
    with patch.object(SyncService, "_forget_session") as forget:
        done, progress, saved, logs = await _sync(tmp_path, manager, [])
    assert done is False
    progress.complete.assert_not_called()
    progress.error.assert_called_once_with("server_error", code="server_error")
    assert saved == {}  # "last synced" is not touched
    forget.assert_not_called()
    assert "private" not in str(logs)


@pytest.mark.asyncio
async def test_given_up_files_leave_the_sync_complete_and_are_counted(tmp_path):
    rooms = [_room(100)]
    manager = _manager(rooms)
    threads: list[threading.Thread] = []

    def given_up() -> list[dict[str, Any]]:
        threads.append(threading.current_thread())
        return [{"message_id": 10}, {"message_id": 11}]

    manager.given_up_media = given_up
    done, progress, saved, logs = await _sync(tmp_path, manager, rooms)
    assert done is True
    progress.complete.assert_called_once_with()
    assert saved["last_sync"] > BEFORE
    assert "last_partial_sync" not in saved
    assert saved["given_up_files"] == 2
    (line,) = [e for e in logs if e["event"] == "given_up_media"]
    assert line["count"] == 2
    assert threads and threads[0] is not threading.main_thread()


@pytest.mark.asyncio
async def test_no_given_up_file_left_removes_the_count(tmp_path):
    rooms = [_room(100)]
    manager = _manager(rooms)
    manager.given_up_media = MagicMock(return_value=[])
    _, _, saved, _ = await _sync(tmp_path, manager, rooms, given_up_files=2)
    assert "given_up_files" not in saved


@pytest.mark.asyncio
@pytest.mark.parametrize("why", ["count_failed", "sync_state_unreadable"])
async def test_an_unknown_count_keeps_the_last_known_one(tmp_path, why):
    rooms = [_room(100)]
    manager = _manager(rooms)
    if why == "count_failed":
        manager.given_up_media = MagicMock(side_effect=OSError("C:/Users/花子"))
    else:
        manager.sync_state_problem = "unreadable"
        manager.given_up_media = MagicMock(return_value=[])
    done, _, saved, logs = await _sync(tmp_path, manager, rooms, given_up_files=2)
    assert done is True
    assert saved["given_up_files"] == 2
    (line,) = [e for e in logs if e["event"] == "given_up_media_unknown"]
    assert line["reason"] == why
    assert "花子" not in str(logs)


def _files_that_fail(manager: MagicMock, member_dir: Path, ids: list[int]) -> None:
    """The run queues one picture per id, and none of them can be fetched."""

    async def sync_member(_session, _group, _member, queue, **_kwargs):
        queue.extend(
            {
                "message_id": mid,
                "member_dir": member_dir,
                "media_type": "picture",
                "url": f"u{mid}",
                "path": member_dir / "picture" / f"{mid}.jpg",
                "timestamp": "2026-11-20T05:00:00Z",
            }
            for mid in ids
        )
        return len(ids)

    async def process(_session, queue, item_callback=None, run=None):
        for _ in queue:
            await item_callback(False)
        return {}

    manager.sync_member = AsyncMock(side_effect=sync_member)
    manager.process_media_queue = AsyncMock(side_effect=process)


def _records(ids: list[int]) -> list[dict[str, Any]]:
    return [{"group_id": 100, "member_id": 1, "message_id": i} for i in ids]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("failing", "before", "after", "files_left"),
    [
        ([11], [], [11], 0),
        ([11], [9], [9, 11], 0),
        # 9 came back in the meantime: the numbers are equal, the files are not.
        ([11], [9], [11], 0),
        ([11, 12], [9], [9, 11], 1),
        # Failed, but not given up: the next sync asks again.
        ([12], [9], [9], 1),
    ],
)
async def test_a_file_given_up_in_this_run_is_not_left_for_the_next(
    tmp_path, failing, before, after, files_left
):
    rooms = [_room(100)]
    manager = _manager(rooms)
    member_dir = tmp_path / "日向坂46" / "messages" / "100 r" / "1 m"
    _files_that_fail(manager, member_dir, failing)
    manager.given_up_media = MagicMock(side_effect=[_records(before), _records(after)])
    done, progress, saved, _ = await _sync(tmp_path, manager, rooms)
    assert done is True
    assert saved["given_up_files"] == len(after)
    if files_left:
        left_out = {"rooms": 0, "files": files_left}
        progress.complete.assert_called_once_with(left_out=left_out)
        assert saved["last_sync"] == BEFORE
        assert saved["last_partial_sync"] > BEFORE
    else:
        progress.complete.assert_called_once_with()
        assert saved["last_sync"] > BEFORE
        assert "last_partial_sync" not in saved


@pytest.mark.asyncio
@pytest.mark.parametrize("unknown", ["before", "after"])
async def test_an_unknown_list_takes_no_failed_file_off(tmp_path, unknown):
    rooms = [_room(100)]
    manager = _manager(rooms)
    member_dir = tmp_path / "日向坂46" / "messages" / "100 r" / "1 m"
    _files_that_fail(manager, member_dir, [11])
    answers: list[Any] = [[], _records([11])]
    answers[0 if unknown == "before" else 1] = OSError("x")
    manager.given_up_media = MagicMock(side_effect=answers)
    _, progress, saved, _ = await _sync(tmp_path, manager, rooms)
    progress.complete.assert_called_once_with(left_out={"rooms": 0, "files": 1})
    assert saved["last_sync"] == BEFORE


@pytest.mark.asyncio
async def test_a_gone_file_over_five_syncs_and_the_one_after(tmp_path):
    """pysaka's real SyncManager through start_sync, one sync a day; only the
    client is a stand-in. The fifth try gives the file up."""
    rooms = [_room(100)]
    archive = tmp_path / "日向坂46"
    archive.mkdir()
    client = _manager(rooms).client
    client.get_messages = AsyncMock(
        return_value=[
            {
                **_make_message(11, 1, "2026-11-20T05:00:00Z"),
                "type": "picture",
                "text": "",
                "file": "https://cdn.example/11.jpg",
            },
            {**_make_message(12, 1, "2026-11-20T06:00:00Z"), "type": "text"},
        ]
    )
    client.get_past_messages = AsyncMock(return_value=[])
    client.download_file = AsyncMock(return_value=False)
    client.take_unavailable_reason = MagicMock(return_value="http_404")

    metadata: dict[str, Any] = _make_metadata(last_sync=BEFORE)
    seen: list[tuple[Any, bool, Any, int]] = []
    for day in range(6):
        now = datetime(2026, 12, 1, tzinfo=timezone.utc) + timedelta(days=day)
        client.download_file.reset_mock()
        progress = MagicMock()
        saved: dict[str, Any] = {}
        with time_machine.travel(now, tick=False):
            manager = SyncManager(client, archive)
            manager.mark_history_scanned(100)
            # Keep the run to messages: no profile images or letters requests.
            manager._archive_profile_images_safely = AsyncMock()
            manager.sync_letters = AsyncMock(return_value=0)
            assert await _run_start_sync(
                SyncService(),
                tmp_path,
                groups=rooms,
                members=MEMBERS,
                mock_manager=manager,
                metadata=copy.deepcopy(metadata),
                saved=saved,
                progress_mock=progress,
            )
        metadata = copy.deepcopy(saved)
        progress.complete.assert_called_once()
        seen.append(
            (
                progress.complete.call_args.kwargs.get("left_out"),
                saved["last_sync"] == now.isoformat(),
                saved.get("given_up_files"),
                client.download_file.await_count,
            )
        )
    tried_again = ({"rooms": 0, "files": 1}, False, None, 1)
    assert seen == [tried_again] * 4 + [(None, True, 1, 1), (None, True, 1, 0)]


# --- the nickname, asked for once per session -------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "first",
    [
        ProfileResponse(error="not_signed_in"),
        ProfileResponse(error="no_name"),
        ProfileResponse(error="network"),
        RuntimeError("花子"),
    ],
    ids=["not_signed_in", "no_name", "network", "raised"],
)
async def test_the_nickname_is_asked_for_until_a_refresh_gave_one(tmp_path, first):
    rooms = [_room(100)]
    svc = SyncService()
    refresh = AsyncMock(side_effect=[first, ProfileResponse(nickname="花子")])
    cached = AsyncMock(return_value=ProfileResponse(nickname="花子"))
    asked: list[tuple[int, int]] = []
    with (
        patch("backend.api.profile.refresh_profile", refresh),
        patch("backend.api.profile.get_profile", cached),
        capture_logs() as logs,
    ):
        for _ in range(3):
            progress = MagicMock()
            saved: dict[str, Any] = {}
            done = await _run_start_sync(
                svc,
                tmp_path,
                groups=rooms,
                members=MEMBERS,
                mock_manager=_manager(rooms),
                metadata=_make_metadata(last_sync=BEFORE),
                saved=saved,
                progress_mock=progress,
            )
            # The nickname never decides how the sync ends.
            assert done is True
            progress.error.assert_not_called()
            progress.complete.assert_called_once_with()
            assert saved["last_sync"] > BEFORE
            asked.append((refresh.await_count, cached.await_count))
    # Failed once, asked again and answered, then taken from the settings.
    assert asked == [(1, 0), (2, 0), (2, 1)]
    outcomes = [e["outcome"] for e in logs if e["event"] == "sync_profile_refresh"]
    codes = [first.error] if isinstance(first, ProfileResponse) else []
    assert outcomes == [*codes, "ok"]
    assert "花子" not in str(logs)


# --- the credential store cannot be opened at all ---------------------------------

SERVICE = "hinatazaka46"


def _no_manager():
    raise RuntimeError("C:/Users/花子")


def _keep_in_memory(token: str) -> None:
    """A sign-in the store refused: only this run's memory holds it."""
    session_store.save(
        SERVICE,
        token,
        None,
        {"session": "c"},
        tm=session_store.open_store(_no_manager),
    )


@contextlib.contextmanager
def _without_a_store(svc: SyncService, tmp_path: Path, client: MagicMock):
    """``svc`` with its own ``load_config`` and a token manager that cannot be
    made; gives the ``Client`` class and the progress it uses."""
    ss = "backend.services.sync_service"
    settings = {"is_configured": True, "output_dir": str(tmp_path)}
    with (
        patch.object(svc, "load_app_settings", AsyncMock(return_value=settings)),
        patch(f"{ss}.is_test_mode", return_value=False),
        patch(f"{ss}.get_token_manager", side_effect=_no_manager),
        patch(f"{ss}.get_service_display_name", return_value="日向坂46"),
        patch(f"{ss}.get_session_dir", return_value=tmp_path / "session"),
        patch(f"{ss}.Client", return_value=client) as client_class,
        patch(f"{ss}.progress_manager") as progress_manager,
        patch("backend.api.auth.auth_service.invalidate_session"),
    ):
        yield client_class, progress_manager.get.return_value


def _signed_in_client(token: str) -> MagicMock:
    client = _manager([]).client
    client.access_token = token
    client.refresh_token = None
    client.cookies = {"session": "c"}
    return client


@pytest.mark.asyncio
async def test_without_a_store_a_sync_starts_with_the_sign_in_kept_in_memory(tmp_path):
    _keep_in_memory(NEW)
    svc = SyncService(SERVICE)
    client = _signed_in_client(NEW)
    with _without_a_store(svc, tmp_path, client) as (client_class, progress):
        assert await svc.start_sync() is True
    assert client_class.call_args.kwargs["access_token"] == NEW
    client.get_groups.assert_awaited_once()
    progress.complete.assert_called_once_with()
    progress.error.assert_not_called()


@pytest.mark.asyncio
async def test_without_a_store_or_a_kept_sign_in_the_sync_only_fails(tmp_path):
    """Not a SessionExpiredError, which would ask the user to sign in again."""
    svc = SyncService(SERVICE)
    client = _signed_in_client(NEW)
    with (
        _without_a_store(svc, tmp_path, client) as (client_class, progress),
        patch.object(svc, "_forget_session") as forget,
        capture_logs() as logs,
    ):
        assert await svc.start_sync() is False
    client_class.assert_not_called()
    forget.assert_not_called()
    progress.error.assert_called_once_with("sync_failed", code="sync_failed")
    events = [e["event"] for e in logs]
    assert "credential_store_not_opened" in events
    (line,) = [e for e in logs if e["event"] == "Config load error"]
    assert line["error_type"] == "CredentialStoreError"
    assert "花子" not in str(logs)


@pytest.mark.asyncio
async def test_without_a_store_a_renewed_sign_in_is_kept_in_memory(tmp_path):
    _keep_in_memory(NEW)
    svc = SyncService(SERVICE)
    client = _signed_in_client(NEW)

    async def renew(*_args, **_kwargs):
        client.access_token = NEWER

    client.refresh_if_needed = AsyncMock(side_effect=renew)
    with _without_a_store(svc, tmp_path, client):
        await svc._authenticated_client(MagicMock())
        assert (await svc.load_config())["access_token"] == NEWER


@pytest.mark.asyncio
async def test_without_a_store_an_expired_session_is_still_reported(tmp_path):
    """The delete cannot be done; the service's answer is what the user sees."""
    _keep_in_memory(NEW)
    svc = SyncService(SERVICE)
    client = _signed_in_client(NEW)
    client.refresh_if_needed = AsyncMock(side_effect=SessionExpiredError("private"))
    client.get_groups = AsyncMock(side_effect=SessionExpiredError("private"))
    with (
        _without_a_store(svc, tmp_path, client),
        capture_logs() as logs,
        pytest.raises(SessionExpiredError),
    ):
        await svc._authenticated_client(MagicMock())
    (line,) = [e for e in logs if e["event"] == "session_forget_failed"]
    assert line["error_type"] == "CredentialStoreError"
    assert "花子" not in str(logs) and NEW not in str(logs)


# --- the first-sync marker -------------------------------------------------------

MARKER = "first_sync_completed_at"
LEFT_OUT = "first_sync_left_out"
_ONE_RUN = {"gids": [200], "runs": 1}


def _room_200_unread(rooms: list[dict[str, Any]]) -> MagicMock:
    manager = _manager(rooms)
    result = manager.client.get_messages.return_value
    manager.client.get_messages = _failing_for(200, ApiError("private", 503), result)
    return manager


@pytest.mark.asyncio
async def test_clean_first_run_sets_the_marker(tmp_path):
    rooms = [_room(100)]
    done, _, saved, _ = await _sync(tmp_path, _manager(rooms), rooms, last_sync=None)
    assert done is True
    assert saved[MARKER] == saved["last_sync"]


@pytest.mark.asyncio
async def test_files_left_out_still_set_the_marker(tmp_path):
    rooms = [_room(100)]
    manager = _manager_with_a_failing_file(tmp_path, rooms)
    done, progress, saved, _ = await _sync(tmp_path, manager, rooms)
    assert done is True
    progress.complete.assert_called_once_with(left_out={"rooms": 0, "files": 1})
    assert saved[MARKER] > BEFORE
    assert "first_sync_left_out_rooms" not in saved


@pytest.mark.asyncio
async def test_room_left_out_does_not_set_it_on_the_first_run(tmp_path):
    rooms = [_room(100), _room(200)]
    done, _, saved, _ = await _sync(tmp_path, _room_200_unread(rooms), rooms)
    assert done is True
    assert MARKER not in saved
    assert saved["first_sync_left_out"] == {"gids": [200], "runs": 1}


@pytest.mark.asyncio
async def test_second_run_with_the_same_room_left_out_sets_it(tmp_path):
    rooms = [_room(100), _room(200)]
    _, _, first, _ = await _sync(tmp_path, _room_200_unread(rooms), rooms)
    _, _, second, _ = await _sync(tmp_path, _room_200_unread(rooms), rooms, **first)
    assert second[MARKER] > BEFORE
    assert second["first_sync_left_out_rooms"] == 1


@pytest.mark.asyncio
async def test_account_without_groups_sets_it(tmp_path):
    done, progress, saved, _ = await _sync(tmp_path, _manager([]), [])
    assert done is True
    progress.complete.assert_called_once_with()
    assert saved[MARKER] > BEFORE
    assert saved["last_sync"] == BEFORE


@pytest.mark.asyncio
async def test_cancelled_run_sets_nothing(tmp_path):
    rooms = [_room(100)]
    manager = _manager(rooms)
    # After phase 3 and before the end-of-run save.
    manager.finalize_deferred_media = MagicMock(side_effect=asyncio.CancelledError())
    saved: dict[str, Any] = {}
    with pytest.raises(asyncio.CancelledError):
        await _run_start_sync(
            SyncService(),
            tmp_path,
            groups=rooms,
            members=MEMBERS,
            mock_manager=manager,
            metadata={**_make_metadata(last_sync=BEFORE), LEFT_OUT: _ONE_RUN},
            saved=saved,
        )
    assert "server_groups" in saved  # the early save ran
    assert MARKER not in saved
    assert saved[LEFT_OUT] == _ONE_RUN


@pytest.mark.asyncio
async def test_session_expired_run_sets_nothing(tmp_path):
    rooms = [_room(100)]
    manager = _manager(rooms)
    manager.client.get_messages = AsyncMock(side_effect=SessionExpiredError("private"))
    saved: dict[str, Any] = {}
    with pytest.raises(SessionExpiredError):
        await _run_start_sync(
            SyncService(),
            tmp_path,
            groups=rooms,
            members=MEMBERS,
            mock_manager=manager,
            metadata={**_make_metadata(last_sync=BEFORE), LEFT_OUT: _ONE_RUN},
            saved=saved,
        )
    assert "server_groups" in saved
    assert MARKER not in saved
    assert saved[LEFT_OUT] == _ONE_RUN


@pytest.mark.asyncio
async def test_unreadable_metadata_of_an_existing_archive_is_marked_complete(tmp_path):
    folder = tmp_path / "日向坂46"
    folder.mkdir()
    (folder / "sync_metadata.json").write_text("{", encoding="utf-8")
    rooms = [_room(100), _room(200)]
    done, _, saved, logs = await _sync(tmp_path, _room_200_unread(rooms), rooms)
    assert done is True
    assert saved[MARKER] > BEFORE
    (line,) = [e for e in logs if e["event"] == "first_sync_marked"]
    assert (line["service"], line["reason"]) == (
        "hinatazaka46",
        "metadata_unreadable",
    )


@pytest.mark.asyncio
async def test_a_marker_stamped_between_load_and_save_is_kept(tmp_path):
    svc = SyncService()
    svc.service_data_dir = tmp_path
    svc.metadata_file = tmp_path / "sync_metadata.json"
    svc.metadata_file.write_text('{"groups": {}}', encoding="utf-8")
    loaded = await svc.load_metadata(svc.metadata_file)
    # A recognition stamps the file while the run holds its copy.
    svc.metadata_file.write_text(json.dumps({MARKER: BEFORE}), encoding="utf-8")

    await svc.save_metadata(dict(loaded))  # the early save writes a copy
    await svc.save_metadata(loaded)

    stored = json.loads(svc.metadata_file.read_text(encoding="utf-8"))
    assert stored[MARKER] == BEFORE

    svc.metadata_file.write_text("{", encoding="utf-8")
    await svc.save_metadata({"groups": {}})
    stored = json.loads(svc.metadata_file.read_text(encoding="utf-8"))
    assert stored == {"groups": {}}


# --- runs in which every room failed ---------------------------------------------


def _all_unread(rooms: list[dict[str, Any]], error: Exception, what: str) -> MagicMock:
    manager = _manager(rooms)
    setattr(manager.client, what, AsyncMock(side_effect=error))
    return manager


def _offline() -> ApiError:
    return _caused(ApiError("private"), aiohttp.ClientConnectionError("private"))


@pytest.mark.asyncio
@pytest.mark.parametrize("what", ["get_members", "get_messages"])
async def test_one_room_account_failing_three_times_well_apart_opens_with_a_count(
    tmp_path, what
):
    rooms = [_room(100)]
    saved: dict[str, Any] = {}
    start = datetime(2027, 1, 2, tzinfo=timezone.utc)
    # The second run comes seconds after the first (a retry): not counted.
    for seconds in (0, 5, 600, 1200):
        manager = _all_unread(rooms, ApiError("private", 503), what)
        with time_machine.travel(start + timedelta(seconds=seconds), tick=False):
            done, progress, saved, logs = await _sync(tmp_path, manager, rooms, **saved)
        assert done is False  # still an error to the user
        progress.error.assert_called_once_with("server_error", code="server_error")
        assert (MARKER in saved) is (seconds == 1200)
        skipped = [e for e in logs if e["event"] == "first_sync_run_not_counted"]
        assert [e["reason"] for e in skipped] == ["too_soon"] * (seconds == 5)
    assert saved["first_sync_left_out_rooms"] == 1
    assert saved["last_sync"] == BEFORE


@pytest.mark.asyncio
@pytest.mark.parametrize("what", ["get_members", "get_messages"])
@pytest.mark.parametrize(
    "error", [_offline(), OSError(errno.ENOSPC, "x"), RateLimitedError("x")]
)
async def test_every_room_failing_on_the_network_never_counts(tmp_path, what, error):
    rooms = [_room(100)]
    saved: dict[str, Any] = {}
    for _ in range(2):
        manager = _all_unread(rooms, error, what)
        done, _, saved, logs = await _sync(tmp_path, manager, rooms, **saved)
        assert done is False
        assert "first_sync_run_not_counted" in [e["event"] for e in logs]
    assert MARKER not in saved
    assert LEFT_OUT not in saved


@pytest.mark.asyncio
@pytest.mark.parametrize("between", ["network", "session_expired"])
async def test_a_failed_run_between_two_partial_runs_does_not_advance_the_count(
    tmp_path, between
):
    rooms = [_room(100), _room(200)]
    _, _, first, _ = await _sync(tmp_path, _room_200_unread(rooms), rooms)
    assert first[LEFT_OUT] == _ONE_RUN

    if between == "network":
        manager = _all_unread(rooms, _offline(), "get_messages")
        done, _, middle, _ = await _sync(tmp_path, manager, rooms, **first)
        assert done is False
    else:
        manager = _all_unread(rooms, SessionExpiredError("private"), "get_messages")
        middle = {}
        with pytest.raises(SessionExpiredError):
            await _run_start_sync(
                SyncService(),
                tmp_path,
                groups=rooms,
                members=MEMBERS,
                mock_manager=manager,
                metadata=copy.deepcopy(first),
                saved=middle,
            )
    assert middle[LEFT_OUT] == _ONE_RUN
    assert MARKER not in middle

    _, _, third, _ = await _sync(tmp_path, _room_200_unread(rooms), rooms, **middle)
    assert third[MARKER] > BEFORE


# --- the account without rooms, and the real load and save -----------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("answer", [None, {"id": 1}, [{"id": "../x"}]])
async def test_a_malformed_room_list_does_not_set_the_marker(tmp_path, answer):
    done, progress, saved, logs = await _sync(tmp_path, _manager(answer), [])
    assert done is False
    progress.error.assert_called_once_with("server_error", code="server_error")
    progress.complete.assert_not_called()
    assert saved == {}
    (line,) = [e for e in logs if e["event"] == "first_sync_not_marked"]
    assert line["reason"] == "groups_answer_malformed"


@pytest.mark.asyncio
async def test_an_account_without_groups_records_the_folder_as_used(tmp_path):
    with patch.object(first_sync, "record_root_seen", AsyncMock()) as record:
        await _sync(tmp_path, _manager([]), [])
    record.assert_awaited_once_with(tmp_path, None)


async def _real_sync(tmp_path: Path, manager: MagicMock) -> bool:
    """``start_sync`` with the real ``load_metadata`` and ``save_metadata``."""
    svc = SyncService(SERVICE_ID)
    ss = "backend.services.sync_service"
    settings = {"is_configured": True, "output_dir": str(tmp_path)}
    session = AsyncMock()
    session.__aenter__ = AsyncMock(return_value=AsyncMock())
    session.__aexit__ = AsyncMock(return_value=False)
    with (
        patch.object(svc, "load_app_settings", AsyncMock(return_value=settings)),
        patch.object(
            svc, "load_config", AsyncMock(return_value={"access_token": "tok"})
        ),
        patch(f"{ss}.get_session_dir", return_value=tmp_path / "session"),
        patch(f"{ss}.aiohttp.TCPConnector"),
        patch(f"{ss}.aiohttp.ClientSession", return_value=session),
        patch(f"{ss}.Client", return_value=manager.client),
        patch(f"{ss}.SyncManager", return_value=manager),
        patch(f"{ss}.progress_manager"),
        patch(f"{ss}.send_planned", AsyncMock()),
    ):
        return await svc.start_sync()


def _metadata_path(tmp_path: Path) -> Path:
    return tmp_path / get_service_display_name(SERVICE_ID) / "sync_metadata.json"


def _status_of(tmp_path: Path) -> str:
    return first_sync.service_status(tmp_path, SERVICE_ID, root_seen=None)


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["every_room", "session_expired", "no_rooms"])
async def test_a_damaged_file_is_left_untouched_by_a_run_that_cannot_replace_it(
    tmp_path, failure
):
    path = _metadata_path(tmp_path)
    path.parent.mkdir()
    damaged = '{"groups": 花'.encode()
    path.write_bytes(damaged)
    if failure == "no_rooms":
        assert await _real_sync(tmp_path, _manager([])) is True
    elif failure == "every_room":
        manager = _all_unread([_room(100)], ApiError("private", 503), "get_messages")
        assert await _real_sync(tmp_path, manager) is False
    else:
        error = SessionExpiredError("private")
        manager = _all_unread([_room(100)], error, "get_messages")
        with pytest.raises(SessionExpiredError):
            await _real_sync(tmp_path, manager)
    assert path.read_bytes() == damaged
    assert _status_of(tmp_path) == "unknown"


@pytest.mark.asyncio
async def test_a_first_run_with_a_room_left_out_reads_pending(tmp_path):
    rooms = [_room(100), _room(200)]
    assert await _real_sync(tmp_path, _room_200_unread(rooms)) is True
    stored = json.loads(_metadata_path(tmp_path).read_text(encoding="utf-8"))
    assert stored[LEFT_OUT] == _ONE_RUN
    assert _status_of(tmp_path) == "pending"


@pytest.mark.asyncio
async def test_a_marker_found_on_disk_takes_over_the_rooms_left_out(tmp_path):
    svc = SyncService()
    svc.service_data_dir = tmp_path
    svc.metadata_file = tmp_path / "sync_metadata.json"
    svc.metadata_file.write_text(json.dumps({MARKER: BEFORE}), encoding="utf-8")

    await svc.save_metadata({"groups": {}, LEFT_OUT: _ONE_RUN})

    stored = json.loads(svc.metadata_file.read_text(encoding="utf-8"))
    assert stored == {"groups": {}, MARKER: BEFORE, "first_sync_left_out_rooms": 1}


# --- a partial run that does not count -------------------------------------------


def _room_100_failing(rooms: list[dict[str, Any]], error: Exception) -> MagicMock:
    manager = _manager(rooms)
    result = manager.client.get_messages.return_value
    manager.client.get_messages = _failing_for(100, error, result)
    return manager


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("error", "reason"),
    [(RateLimitedError("x"), "rate_limited"), (_offline(), "network")],
)
async def test_a_partial_run_with_a_failure_not_the_rooms_own_never_counts(
    tmp_path, error, reason
):
    rooms = [_room(100), _room(200)]
    saved: dict[str, Any] = {}
    for _ in range(2):
        manager = _room_100_failing(rooms, error)
        done, _, saved, logs = await _sync(tmp_path, manager, rooms, **saved)
        assert done is True
        (line,) = [e for e in logs if e["event"] == "first_sync_run_not_counted"]
        assert (line["reason"], line["service"]) == (reason, SERVICE_ID)
    assert MARKER not in saved
    assert LEFT_OUT not in saved


@pytest.mark.asyncio
@pytest.mark.parametrize("step", ["backfill_past_messages", "sync_letters"])
async def test_a_network_failure_after_the_timeline_never_counts(tmp_path, step):
    rooms = [_room(100)]
    saved: dict[str, Any] = {}
    for _ in range(2):
        manager = _manager(rooms)
        setattr(manager, step, AsyncMock(side_effect=ConnectionError("private")))
        done, _, saved, _ = await _sync(tmp_path, manager, rooms, **saved)
        assert done is True
    assert MARKER not in saved
    assert LEFT_OUT not in saved


@pytest.mark.asyncio
async def test_a_marked_service_counts_the_rooms_a_network_failure_left_out(tmp_path):
    rooms = [_room(100), _room(200)]
    done, _, saved, _ = await _sync(
        tmp_path, _room_100_failing(rooms, _offline()), rooms, **{MARKER: BEFORE}
    )
    assert done is True
    assert saved[MARKER] == BEFORE
    assert saved["first_sync_left_out_rooms"] == 1


@pytest.mark.asyncio
async def test_a_default_loaded_over_a_file_does_not_mark_an_account_without_rooms(
    tmp_path,
):
    path = _metadata_path(tmp_path)
    path.parent.mkdir()
    path.write_text('{"groups": {}}', encoding="utf-8")
    # Readable at both checks; only the load itself answered the default.
    done, _, saved, logs = await _sync(tmp_path, _manager([]), [], last_sync=None)
    assert done is True
    assert saved == {}
    (line,) = [e for e in logs if e["event"] == "first_sync_not_marked"]
    assert line["reason"] == "metadata_unreadable"


# --- the output drive is full ------------------------------------------------------


def _assert_stopped_for_storage(
    done: bool,
    progress: MagicMock,
    saved: dict[str, Any],
    logs: list[Any],
    *,
    phase: str,
) -> None:
    assert done is False
    progress.error.assert_called_once_with("storage", code="storage")
    progress.complete.assert_not_called()
    # Only the early save ran: nothing says this run happened.
    assert saved["last_sync"] == BEFORE
    assert "last_partial_sync" not in saved
    assert MARKER not in saved
    assert LEFT_OUT not in saved
    (line,) = [e for e in logs if e["event"] == "sync_stopped"]
    assert (line["reason"], line["phase"]) == ("storage", phase)
    events = {e["event"] for e in logs}
    assert not events & {"group_sync_failed", "sync_left_out"}


def _second_room_still_fetching(manager: MagicMock) -> None:
    """Room 200 is still fetching its timeline when room 100 gets its own."""
    rows = manager.client.get_messages.return_value

    async def get_messages(_session, group_id, **_kwargs):
        for _ in range(1 if group_id == 100 else 5):
            await asyncio.sleep(0)
        return rows

    manager.client.get_messages = AsyncMock(side_effect=get_messages)


@pytest.mark.asyncio
async def test_full_disk_in_a_room_stops_the_run_at_once(tmp_path):
    rooms = [_room(100), _room(200)]
    manager = _manager(rooms)
    _second_room_still_fetching(manager)
    manager.sync_member = AsyncMock(side_effect=StorageFullError())
    done, progress, saved, logs = await _sync(tmp_path, manager, rooms)
    assert manager.client.get_messages.await_count == 2  # both rooms had started
    manager.sync_member.assert_awaited_once()
    assert manager.sync_member.await_args.args[1]["id"] == 100
    manager.process_media_queue.assert_not_awaited()
    _assert_stopped_for_storage(done, progress, saved, logs, phase="syncing")


async def _full_disk_in_a_member_step(tmp_path: Path, step: str) -> None:
    rooms = [_room(100), _room(200)]
    manager = _manager(rooms)
    _second_room_still_fetching(manager)
    setattr(manager, step, AsyncMock(side_effect=StorageFullError()))
    done, progress, saved, logs = await _sync(tmp_path, manager, rooms)
    manager.sync_member.assert_awaited_once()
    _assert_stopped_for_storage(done, progress, saved, logs, phase="syncing")


@pytest.mark.asyncio
async def test_full_disk_in_the_backfill_stops_the_run(tmp_path):
    await _full_disk_in_a_member_step(tmp_path, "backfill_past_messages")


@pytest.mark.asyncio
async def test_full_disk_in_the_letters_sync_stops_the_run(tmp_path):
    await _full_disk_in_a_member_step(tmp_path, "sync_letters")


@pytest.mark.asyncio
async def test_full_disk_in_the_media_phase_stops_after_that_chunk(tmp_path):
    rooms = [_room(100)]
    manager = _manager(rooms)
    member_dir = tmp_path / "日向坂46" / "messages" / "100 r" / "1 m"
    _files_that_fail(manager, member_dir, list(range(1, 121)))  # three chunks
    manager.process_media_queue = AsyncMock(side_effect=StorageFullError())
    done, progress, saved, logs = await _sync(tmp_path, manager, rooms)
    assert manager.process_media_queue.await_count == 1
    _assert_stopped_for_storage(done, progress, saved, logs, phase="downloading")


@pytest.mark.asyncio
async def test_full_disk_while_filling_in_media_data_is_not_swallowed(tmp_path):
    svc = SyncService()
    on_write = MagicMock()
    item = (10, "voice", tmp_path / "10.m4a")
    with (
        patch.object(svc, "_media_without_metadata", return_value=[item]),
        patch.object(svc, "_probe_media", return_value={10: {"media_duration": 1}}),
        patch.object(
            svc, "_save_media_metadata", AsyncMock(side_effect=StorageFullError())
        ),
        pytest.raises(StorageFullError),
    ):
        await svc._fill_media_metadata(tmp_path, on_write)
    on_write.assert_called_once_with()


@pytest.mark.asyncio
async def test_full_disk_in_verify_reports_storage(tmp_path, monkeypatch):
    progress = ProgressManager()
    svc, _ = _repairable(tmp_path, monkeypatch)
    reconcile = AsyncMock(side_effect=StorageFullError())
    monkeypatch.setattr(SyncManager, "reconcile_member_media", reconcile)
    monkeypatch.setattr(svc, "_request_recap_prep_unless_shutdown", MagicMock())
    with (
        patch.object(sync_api, "progress_manager", progress),
        patch("backend.services.sync_service.progress_manager", progress),
        patch.object(sync_api, "get_sync_service", return_value=svc),
    ):
        await sync_api.run_verify_task(SERVICE_ID)
    reconcile.assert_awaited_once()
    assert progress.get(SERVICE_ID).get_status()["error_code"] == "storage"


@pytest.mark.asyncio
async def test_full_disk_in_the_post_save_fill_completes_the_run(tmp_path):
    rooms = [_room(100)]
    manager = _manager(rooms)
    messages = tmp_path / "日向坂46" / "messages" / "100 r"

    async def sync_member(_session, _group, _member, queue, **_kwargs):
        queue.extend(
            {
                "message_id": mid,
                "member_dir": messages / f"{mid} m",
                "media_type": "voice",
                "url": f"u{mid}",
                "path": messages / f"{mid} m" / "voice" / f"{mid}.m4a",
                "timestamp": "2026-11-20T05:00:00Z",
            }
            for mid in (10, 11)
        )
        return 2

    async def process(_session, queue, item_callback=None, run=None):
        for _ in queue:
            await item_callback(True)
        return {}

    manager.sync_member = AsyncMock(side_effect=sync_member)
    manager.process_media_queue = AsyncMock(side_effect=process)
    manager.update_message_metadata = AsyncMock(side_effect=StorageFullError())
    item = (10, "voice", messages / "10.m4a")
    with (
        patch.object(SyncService, "_media_without_metadata", return_value=[item]),
        patch.object(
            SyncService, "_probe_media", return_value={10: {"media_duration": 1}}
        ),
    ):
        done, progress, saved, logs = await _sync(tmp_path, manager, rooms)
    assert done is True
    progress.complete.assert_called_once_with()
    progress.error.assert_not_called()
    assert saved["last_sync"] > BEFORE
    assert manager.update_message_metadata.await_count == 1  # the second is not tried
    (line,) = [e for e in logs if e["event"] == "media_data_fill_stopped"]
    assert line["reason"] == "storage"
    assert "sync_stopped" not in [e["event"] for e in logs]


@pytest.mark.asyncio
async def test_a_full_disk_at_the_early_save_stops_before_any_timeline(tmp_path):
    manager = _manager([_room(100)])
    full = AsyncMock(side_effect=OSError(errno.ENOSPC, "x"))
    with (
        patch.object(SyncService, "save_metadata", full),
        capture_logs() as logs,
    ):
        assert await _real_sync(tmp_path, manager) is False
    manager.client.get_messages.assert_not_awaited()
    (line,) = [e for e in logs if e["event"] == "sync_stopped"]
    assert (line["reason"], line["phase"]) == ("storage", "discovering")


@pytest.mark.asyncio
async def test_a_full_disk_stops_a_scan_already_fetching_at_its_next_page(tmp_path):
    rooms = [_room(100), _room(200)]
    manager = _manager(rooms)
    manager.history_scanned = MagicMock(side_effect=lambda gid: gid == 100)
    rows = manager.client.get_messages.return_value
    pages: list[int] = []

    async def get_messages(_session, group_id, progress_callback=None, **_kwargs):
        if group_id == 100:
            await asyncio.sleep(0)
            return rows
        for page in range(5):
            await asyncio.sleep(0)
            progress_callback("2026-11-20T05:00:00Z", page)
            pages.append(page)
        return rows

    manager.client.get_messages = AsyncMock(side_effect=get_messages)
    manager.sync_member = AsyncMock(side_effect=StorageFullError())
    done, progress, saved, logs = await _sync(tmp_path, manager, rooms)
    assert len(pages) < 5
    assert "room_history_scan_fetch_failed" not in [e["event"] for e in logs]
    _assert_stopped_for_storage(done, progress, saved, logs, phase="syncing")


@pytest.mark.asyncio
async def test_a_room_waiting_for_its_scan_never_fetches_on_a_full_disk(tmp_path):
    rooms = [_room(100), _room(200), _room(300)]
    manager = _manager(rooms)
    manager.history_scanned = MagicMock(side_effect=lambda gid: gid == 300)
    rows = manager.client.get_messages.return_value

    async def get_messages(_session, group_id, **_kwargs):
        for _ in range(1 if group_id == 300 else 5):
            await asyncio.sleep(0)
        return rows

    manager.client.get_messages = AsyncMock(side_effect=get_messages)
    manager.sync_member = AsyncMock(side_effect=StorageFullError())
    done, progress, saved, logs = await _sync(tmp_path, manager, rooms)
    fetched = [c.args[1] for c in manager.client.get_messages.await_args_list]
    assert fetched == [100, 300]  # 200 was still waiting for the scan slot
    _assert_stopped_for_storage(done, progress, saved, logs, phase="syncing")


@pytest.mark.asyncio
async def test_a_full_disk_beside_a_failed_room_records_no_first_sync_run(tmp_path):
    rooms = [_room(100), _room(200)]
    manager = _manager(rooms)
    rows = manager.client.get_messages.return_value
    manager.client.get_messages = _failing_for(100, ApiError("private", 503), rows)
    manager.sync_member = AsyncMock(side_effect=StorageFullError())
    with patch.object(SyncService, "_record_failed_run", AsyncMock()) as record:
        done, progress, saved, _ = await _sync(tmp_path, manager, rooms)
    assert done is False
    progress.error.assert_called_once_with("storage", code="storage")
    record.assert_not_awaited()
    assert saved["last_sync"] == BEFORE
    assert not {MARKER, LEFT_OUT, "last_partial_sync"} & set(saved)


@pytest.mark.asyncio
async def test_full_disk_while_saving_a_chunks_data_stops_the_run(tmp_path):
    rooms = [_room(100)]
    manager = _manager(rooms)
    member_dir = tmp_path / "日向坂46" / "messages" / "100 r" / "1 m"
    _files_that_fail(manager, member_dir, list(range(1, 121)))  # three chunks
    manager.process_media_queue = AsyncMock(
        return_value={member_dir: {1: {"media_duration": 1}}}
    )
    manager.update_message_metadata = AsyncMock(side_effect=StorageFullError())
    done, progress, saved, logs = await _sync(tmp_path, manager, rooms)
    assert manager.process_media_queue.await_count == 1
    _assert_stopped_for_storage(done, progress, saved, logs, phase="downloading")


@pytest.mark.asyncio
async def test_full_disk_in_the_extra_members_step_stops_the_run(tmp_path):
    """In a room being scanned any other error there lets the room go on."""
    rooms = [_room(100)]
    manager = _manager(rooms)
    manager.history_scanned = MagicMock(return_value=False)
    manager.extra_room_members = AsyncMock(side_effect=StorageFullError())
    done, progress, saved, logs = await _sync(tmp_path, manager, rooms)
    manager.sync_member.assert_not_awaited()
    _assert_stopped_for_storage(done, progress, saved, logs, phase="syncing")
