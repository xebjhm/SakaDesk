"""Breadcrumbs of the sync service carry ids, codes, counts and error types only.

A credential-store (keyring) error's text can hold what the store was asked
for, and a file error's text holds a path with the Windows user name; a line
about an error carries its type, never its text.
"""

from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from structlog.testing import capture_logs

from backend.services import sync_service as ss
from backend.services.sync_service import SyncService
from backend.tests.test_sync_service_core import _mock_sync_manager, _run_start_sync

SECRET = "keyring said: token=eyJ-not-for-logs"


def _no_secret(logs) -> None:
    for e in logs:
        assert SECRET not in repr(e), e["event"]


@pytest.mark.asyncio
async def test_a_config_load_error_logs_its_type_only(monkeypatch):
    svc = SyncService()
    monkeypatch.setattr(ss, "is_test_mode", lambda: False)
    monkeypatch.setattr(ss, "get_token_manager", lambda: object())
    monkeypatch.setattr(
        ss.session_store, "aload", AsyncMock(side_effect=RuntimeError(SECRET))
    )
    with capture_logs() as logs:
        assert await svc.load_config() == {}
    (line,) = [e for e in logs if e["event"] == "Config load error"]
    assert line["error_type"] == "RuntimeError" and "error" not in line
    _no_secret(logs)


class _RefreshingClient:
    """A pysaka ``Client`` whose refresh hands out a new token."""

    def __init__(self, **kw):
        self.access_token = kw["access_token"]
        self.refresh_token = "r2"
        self.cookies = {}

    async def refresh_if_needed(self, session, min_seconds_remaining):
        self.access_token = "new-token"


@pytest.mark.asyncio
async def test_a_failed_save_of_refreshed_tokens_logs_its_type_only(monkeypatch):
    svc = SyncService()
    monkeypatch.setattr(ss, "Client", _RefreshingClient)
    monkeypatch.setattr(ss, "get_session_dir", lambda: "auth")
    monkeypatch.setattr(svc, "_get_group", lambda: "hinatazaka46")
    monkeypatch.setattr(
        svc, "load_config", AsyncMock(return_value={"access_token": "old-token"})
    )
    monkeypatch.setattr(
        ss.session_store,
        "finish_off_loop",
        AsyncMock(side_effect=RuntimeError(SECRET)),
    )
    with capture_logs() as logs, patch.object(ss.refresh_gate, "hold") as hold:
        hold.return_value.__aenter__ = AsyncMock(return_value=None)
        hold.return_value.__aexit__ = AsyncMock(return_value=False)
        client = await svc._authenticated_client(session=None)
    assert client.access_token == "new-token"
    (line,) = [e for e in logs if e["event"] == "Failed to save refreshed tokens"]
    assert line["error_type"] == "RuntimeError" and "error" not in line
    assert "exc_info" not in line
    _no_secret(logs)


# --- the sync's own failure lines (audit SYNC-9) -------------------------------

PRIVATE = "C:\\Users\\花子\\日向坂46\\11 月丘 みのり\\messages.json"
GROUP = {
    "id": 100,
    "name": "月丘 みのり",
    "state": "open",
    "subscription": {"state": "active"},
}
MEMBER = {"id": 11, "name": "月丘 みのり", "thumbnail": None, "portrait": None}


def _nothing_private(logs) -> None:
    for e in logs:
        # repr doubles the backslashes, so look for the names inside the path
        for text in ("花子", "月丘", "messages.json"):
            assert text not in repr(e), e["event"]
        assert "exc_info" not in e, e["event"]


def _manager():
    client = MagicMock()
    client.access_token = "tok"
    client.refresh_if_needed = AsyncMock()
    client.get_groups = AsyncMock(return_value=[GROUP])
    client.get_members = AsyncMock(return_value=[MEMBER])
    client.get_messages = AsyncMock(return_value=[])
    mgr = _mock_sync_manager()
    mgr.client = client
    mgr.get_last_ts = MagicMock(return_value=None)
    mgr.get_last_id = MagicMock(return_value=None)
    mgr.sync_member = AsyncMock(return_value=0)
    mgr.backfill_past_messages = AsyncMock(return_value=0)
    mgr.sync_letters = AsyncMock(return_value=0)
    mgr.process_media_queue = AsyncMock(return_value={})
    mgr.update_message_metadata = AsyncMock()
    return mgr


async def _sync(tmp_path, mgr):
    with capture_logs() as logs:
        ok = await _run_start_sync(
            SyncService(), tmp_path, groups=[GROUP], members=[MEMBER], mock_manager=mgr
        )
    return ok, logs


@pytest.mark.asyncio
async def test_unreadable_metadata_logs_no_path(tmp_path, monkeypatch):
    svc = SyncService()
    monkeypatch.setattr(svc, "get_output_dir", AsyncMock(return_value=tmp_path))
    monkeypatch.setattr(ss, "get_service_display_name", lambda service: "日向坂46")
    (tmp_path / "日向坂46").mkdir()
    (tmp_path / "日向坂46" / "sync_metadata.json").write_text("{ x", encoding="utf-8")
    with capture_logs() as logs:
        assert await svc.load_metadata() == {"groups": {}, "last_sync": None}
    (line,) = [e for e in logs if e["event"] == "Failed to load sync metadata"]
    assert line["error_type"] == "JSONDecodeError"
    assert "error" not in line and "metadata_file" not in line
    assert str(tmp_path) not in repr(logs)


@pytest.mark.asyncio
async def test_a_failed_room_and_run_log_no_error_text(tmp_path):
    mgr = _manager()
    mgr.sync_member = AsyncMock(side_effect=PermissionError(PRIVATE))
    ok, logs = await _sync(tmp_path, mgr)
    assert ok is False
    (room,) = [e for e in logs if e["event"] == "group_sync_failed"]
    assert (room["group_id"], room["error_type"]) == (100, "PermissionError")
    assert "sync_service.py:" in room["origin"]  # our own line, below the library's
    (run,) = [e for e in logs if e["event"] == "Sync error"]
    assert run["error_type"] == "RuntimeError"
    assert run["origin"].startswith("sync_service.py:")  # where, without the text
    _nothing_private(logs)


@pytest.mark.asyncio
async def test_a_failed_member_list_logs_its_status_not_its_text(tmp_path):
    from pysaka import ApiError

    mgr = _manager()
    mgr.client.get_members = AsyncMock(side_effect=ApiError(PRIVATE, 503))
    _, logs = await _sync(tmp_path, mgr)
    (line,) = [e for e in logs if e["event"] == "group_members_failed"]
    assert (line["error_type"], line["status_code"]) == ("ApiError", 503)
    _nothing_private(logs)


@pytest.mark.asyncio
async def test_a_completed_sync_logs_no_names_and_the_real_download_count(tmp_path):
    """A 1:1 room carries the member's name, so rooms are logged by id."""
    member_dir = tmp_path / "日向坂46" / "messages" / "100 r" / "11 m"
    mgr = _manager()
    mgr.history_scanned = MagicMock(return_value=False)

    async def sync_member(_session, _group, _member, queue, **_kw):
        queue.extend(
            {
                "message_id": i,
                "member_dir": member_dir,
                "path": member_dir / "voice" / f"{i}.m4a",
            }
            for i in (1, 2, 3)
        )
        return 0

    async def process(_session, queue, item_callback=None, run=None):
        for i, _ in enumerate(queue):
            await item_callback(i == 0)  # one arrives, two fail
        return {}

    mgr.sync_member = AsyncMock(side_effect=sync_member)
    mgr.process_media_queue = AsyncMock(side_effect=process)
    ok, logs = await _sync(tmp_path, mgr)
    assert ok is True
    assert [e for e in logs if e["event"] == "room_history_scan_started"]
    assert [e for e in logs if e["event"] == "group_sync_done"]
    (done,) = [e for e in logs if e["event"] == "sync_complete"]
    assert done["media_downloaded"] == 1
    _nothing_private(logs)


@pytest.mark.asyncio
async def test_verify_logs_counts_without_the_unresolved_members(tmp_path, monkeypatch):
    from backend.tests.test_verify_media import _verify_service

    class Client:
        async def get_messages(self, session, gid, since_ts=None):
            return []

    svc, output_dir = _verify_service(tmp_path, monkeypatch, Client())
    member_dir = output_dir / "日向坂46" / "messages" / "100 r" / "11 月丘 みのり"
    member_dir.mkdir(parents=True)
    (member_dir / "messages.json").write_text(
        '{"messages": [{"id": 1, "type": "voice"}, {"id": 2, "type": "picture",'
        ' "media_file": "messages/100 r/11 月丘 みのり/picture/2.jpg"}]}',
        encoding="utf-8",
    )
    with capture_logs() as logs:
        totals = await svc.verify_and_fix_media()
    assert totals["unresolved_items"][0]["member"] == "月丘 みのり"  # still shown
    (line,) = [e for e in logs if e["event"] == "verify_complete"]
    assert (line["unresolved"], line["missing"]) == (1, 1)
    assert "unresolved_items" not in line and "月丘" not in repr(line)


@pytest.mark.parametrize("job", ["run_sync_task", "run_verify_task"])
def test_an_unexpected_job_error_logs_type_and_origin_only(job):
    from backend.api import sync as api

    svc = MagicMock()
    svc.start_sync = AsyncMock(side_effect=PermissionError(PRIVATE))
    svc.verify_and_fix_media = AsyncMock(side_effect=PermissionError(PRIVATE))
    args = ("hinatazaka46", True, False) if job == "run_sync_task" else ("yodel",)
    with (
        patch.object(api, "get_sync_service", return_value=svc),
        patch.object(api, "progress_manager"),
        patch.object(api, "schedule_refresh"),
        capture_logs() as logs,
    ):
        asyncio.run(getattr(api, job)(*args))
    (line,) = [e for e in logs if e["event"] in ("sync_failed", "verify_failed")]
    assert line["error_type"] == "PermissionError" and line["origin"]
    _nothing_private(logs)


def test_error_origin_names_our_own_frame_below_a_library_one():
    import json

    from backend.services.sync_coordinator import error_origin

    try:
        json.loads("{ 花子")
    except ValueError as e:
        origin = error_origin(e)
    library, own = origin.split(" < ")
    assert library.startswith("decoder.py:")
    assert own.startswith("test_sync_service_logging.py:")
    assert "花子" not in origin and "/" not in origin
    assert error_origin(ValueError("never raised")) == ""
