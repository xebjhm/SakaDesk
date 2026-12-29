"""How a sync ends: the blog backup start, and what a cancel reports.

``TestBlogBackupManager`` covers the manager's own start / stop contract; the
tests after it run a real ``start_sync`` to its end.
"""

import asyncio
import threading
from types import SimpleNamespace

from unittest.mock import patch, AsyncMock, MagicMock

import pytest
from structlog.testing import capture_logs

from backend.api.progress import SyncProgress
from backend.services.blog_service import BlogBackupManager
from backend.services.sync_coordinator import SyncCoordinator
from backend.services.sync_service import SyncService
from backend.tests.test_sync_service_core import _mock_sync_manager, _run_start_sync


class TestBlogBackupManager:
    """start() / stop() can be called from the sync's event loop or any thread."""

    def test_manager_start_is_synchronous(self):
        """start() must be a regular function, not a coroutine."""
        manager = BlogBackupManager()
        with patch.object(manager, "_run_backup", new_callable=AsyncMock):
            result = manager.start(["hinatazaka46"])
            assert not asyncio.iscoroutine(result)
        manager.shutdown()

    def test_manager_start_is_thread_safe(self):
        """start() can be called from any thread without errors."""
        manager = BlogBackupManager()
        errors = []

        def call_start():
            try:
                with patch.object(manager, "_run_backup", new_callable=AsyncMock):
                    manager.start(["hinatazaka46"])
            except Exception as e:
                errors.append(e)

        threads = [threading.Thread(target=call_start) for _ in range(5)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

        assert not errors, f"Thread-safety errors: {errors}"
        manager.shutdown()

    def test_stop_is_synchronous(self):
        """stop() must be a regular function, not a coroutine."""
        manager = BlogBackupManager()
        result = manager.stop()
        assert not asyncio.iscoroutine(result)

    def test_running_services_returns_list(self):
        """running_services() returns a list snapshot."""
        manager = BlogBackupManager()
        result = manager.running_services()
        assert isinstance(result, list)
        assert len(result) == 0

    def test_shutdown_stops_thread(self):
        """shutdown() should clean up the background thread."""
        manager = BlogBackupManager()
        entered = threading.Event()

        async def mock_run_backup(service, cancel_event):
            entered.set()
            while not cancel_event.is_set():
                await asyncio.sleep(0.01)

        with patch.object(manager, "_run_backup", side_effect=mock_run_backup):
            manager.start(["hinatazaka46"])
            assert entered.wait(timeout=5), "_run_backup was never entered"
            assert manager._thread is not None
            assert manager._thread.is_alive()

        manager.shutdown()
        assert manager._thread is None or not manager._thread.is_alive()
        assert manager._loop is None


GROUP = {
    "id": 100,
    "name": "架空の部屋🌸",
    "state": "open",
    "subscription": {"state": "active"},
}
MEMBER = {"id": 11, "name": "月丘 みのり", "thumbnail": None, "portrait": None}


def _sync_manager(sync_member) -> MagicMock:
    client = MagicMock()
    client.access_token = "tok"
    client.refresh_if_needed = AsyncMock()
    client.get_groups = AsyncMock(return_value=[GROUP])
    client.get_members = AsyncMock(return_value=[MEMBER])
    client.get_messages = AsyncMock(return_value=[])
    manager = _mock_sync_manager()
    manager.client = client
    manager.get_last_ts = MagicMock(return_value="2026-11-04T11:00:00Z")
    manager.get_last_id = MagicMock(return_value=1)
    manager.sync_member = sync_member
    manager.backfill_past_messages = AsyncMock(return_value=0)
    manager.sync_letters = AsyncMock(return_value=0)
    manager.process_media_queue = AsyncMock(return_value={})
    manager.update_message_metadata = AsyncMock()
    return manager


async def _finish_a_sync(tmp_path, *, full_backup, backup_manager):
    with (
        patch(
            "backend.services.settings_store.load_config",
            AsyncMock(return_value={"blogs_full_backup": full_backup}),
        ),
        patch(
            "backend.services.blog_service.get_blog_backup_manager",
            return_value=backup_manager,
        ),
        capture_logs() as logs,
    ):
        result = await _run_start_sync(
            SyncService("hinatazaka46"),
            tmp_path,
            groups=[GROUP],
            members=[MEMBER],
            mock_manager=_sync_manager(AsyncMock(return_value=0)),
        )
    return result, [e for e in logs if e["event"].startswith("Blog backup")]


@pytest.mark.asyncio
async def test_a_finished_sync_starts_the_blog_backup(tmp_path):
    backup = MagicMock()
    result, logs = await _finish_a_sync(
        tmp_path, full_backup=True, backup_manager=backup
    )
    assert result is True
    backup.start.assert_called_once_with(["hinatazaka46"])
    (line,) = logs
    assert line["event"] == "Blog backup auto-enqueued after sync"
    assert line["service"] == "hinatazaka46"


@pytest.mark.asyncio
async def test_no_blog_backup_when_the_setting_is_off(tmp_path):
    backup = MagicMock()
    result, logs = await _finish_a_sync(
        tmp_path, full_backup=False, backup_manager=backup
    )
    assert result is True
    backup.start.assert_not_called()
    assert logs == []


@pytest.mark.asyncio
async def test_a_failing_blog_backup_start_never_fails_the_sync(tmp_path):
    backup = MagicMock()
    backup.start.side_effect = RuntimeError("C:\\Users\\花子")
    result, logs = await _finish_a_sync(
        tmp_path, full_backup=True, backup_manager=backup
    )
    assert result is True
    (line,) = logs
    assert line["event"] == "Blog backup auto-enqueue failed (non-fatal)"
    assert line["error_type"] == "RuntimeError"
    assert "花子" not in repr(logs)


class _RealProgress(SyncProgress):
    """Keeps its methods: ``_run_start_sync`` replaces them with mocks."""

    def __setattr__(self, name, value):
        if not isinstance(value, MagicMock):
            super().__setattr__(name, value)


@pytest.mark.asyncio
async def test_a_cancelled_sync_ends_as_cancelled_for_the_coordinator(tmp_path):
    writing = asyncio.Event()

    async def sync_member(*_args, **_kw):
        writing.set()
        await asyncio.Event().wait()

    progress = _RealProgress()
    backup = MagicMock()
    svc = SyncService("hinatazaka46")
    # A cancel while writing starts an index job: never the real worker.
    search = MagicMock(index_members=AsyncMock(return_value=0))
    with (
        patch(
            "backend.services.blog_service.get_blog_backup_manager",
            return_value=backup,
        ),
        patch(
            "backend.services.settings_store.load_config",
            AsyncMock(return_value={"blogs_full_backup": True}),
        ),
        patch(
            "backend.services.search_service.get_search_service", return_value=search
        ),
    ):
        run = asyncio.ensure_future(
            _run_start_sync(
                svc,
                tmp_path,
                groups=[GROUP],
                members=[MEMBER],
                mock_manager=_sync_manager(sync_member),
                progress_mock=progress,
            )
        )
        await asyncio.wait_for(writing.wait(), timeout=10)
        assert progress.get_status()["state"] == "running"
        run.cancel()
        with pytest.raises(asyncio.CancelledError):
            await run

    status = progress.get_status()
    assert (status["state"], status["error_code"]) == ("error", "cancelled")
    assert svc.running is False
    backup.start.assert_not_called()

    # The coordinator sees a cancelled task; the state gives the same answer
    # should the task have ended by itself.
    reader = SimpleNamespace(_progress=SimpleNamespace(get=lambda _service: progress))
    job = SimpleNamespace(service="hinatazaka46")
    ended = SimpleNamespace(cancelled=lambda: False)
    assert SyncCoordinator._outcome(reader, job, run) == "cancelled"
    assert SyncCoordinator._outcome(reader, job, ended) == "cancelled"
