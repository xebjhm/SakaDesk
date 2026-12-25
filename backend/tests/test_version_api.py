"""Tests for version API endpoints (GET /api/version, upgrade lifecycle)."""

from datetime import datetime, timezone, timedelta
from unittest.mock import MagicMock, patch

import httpx
import pytest
import respx
import structlog.testing
from fastapi.testclient import TestClient

from backend.main import app
from backend.services.upgrade_service import (
    InstallerInfo,
    UpdateFetchFailed,
    UpdateNotVerified,
)

client = TestClient(app)

_SHA = "ab" * 32
_FAKE_INFO = InstallerInfo(
    url="https://github.com/xebjhm/SakaDesk/releases/download/v1.0.0/SakaDesk-1.0.0-Setup.exe",
    size=1,
    digest=None,
    sha256=_SHA,
)


def _reset_version_cache():
    """Reset the module-level cache and upgrade state between tests."""
    import backend.api.version as v

    v._cache = {
        "last_check": None,
        "latest_version": None,
        "release_url": None,
        "release_notes": None,
        "error": None,
    }
    v._download_task = None
    v._upgrade_state = v._fresh_upgrade_state()
    v._upgrade_notice = None


class TestGetCurrentVersion:
    """Tests for GET /api/version/current."""

    def test_get_current_version(self):
        """Returns the current app version."""
        response = client.get("/api/version/current")
        assert response.status_code == 200
        data = response.json()
        assert "version" in data
        assert isinstance(data["version"], str)


class TestCheckVersion:
    """Tests for GET /api/version."""

    def setup_method(self):
        _reset_version_cache()

    @patch("backend.api.version._fetch_latest_release")
    def test_check_version_no_update(self, mock_fetch):
        """Returns no update when latest == current."""
        from backend.version import APP_VERSION

        mock_fetch.return_value = {
            "last_check": datetime.now(timezone.utc),
            "latest_version": APP_VERSION.lstrip("v"),
            "release_url": "https://github.com/test",
            "release_notes": "notes",
            "error": None,
        }
        response = client.get("/api/version")
        assert response.status_code == 200
        data = response.json()
        assert data["current_version"] == APP_VERSION
        assert data["update_available"] is False

    @patch("backend.api.version._fetch_latest_release")
    def test_check_version_update_available(self, mock_fetch):
        """Returns update_available when a newer version exists."""
        mock_fetch.return_value = {
            "last_check": datetime.now(timezone.utc),
            "latest_version": "99.99.99",
            "release_url": "https://github.com/test",
            "release_notes": "big update",
            "error": None,
        }
        response = client.get("/api/version")
        assert response.status_code == 200
        data = response.json()
        assert data["update_available"] is True
        assert data["latest_version"] == "99.99.99"
        assert data["release_url"] == "https://github.com/test"

    @patch("backend.api.version._fetch_latest_release")
    def test_check_version_with_error(self, mock_fetch):
        """Returns error when fetch fails."""
        mock_fetch.return_value = {
            "last_check": datetime.now(timezone.utc),
            "latest_version": None,
            "release_url": None,
            "release_notes": None,
            "error": "rate_limited",
        }
        response = client.get("/api/version")
        assert response.status_code == 200
        data = response.json()
        assert data["update_available"] is False
        assert data["error"] == "rate_limited"


class TestKnownUpdateSurvivesFailedCheck:
    """A failed check neither hides a known update nor blocks "Try again"."""

    _URL = "https://api.github.com/repos/xebjhm/SakaDesk/releases/latest"

    def setup_method(self):
        _reset_version_cache()

    teardown_method = setup_method

    @respx.mock
    def test_a_failed_check_keeps_the_known_update(self):
        import backend.api.version as v

        v._cache.update(
            last_check=datetime.now(timezone.utc) - timedelta(hours=2),
            latest_version="99.0.0",
        )
        respx.get(self._URL).mock(side_effect=httpx.ConnectError("offline"))

        data = client.get("/api/version").json()

        assert data["error"] == "offline"
        assert data["latest_version"] == "99.0.0"
        assert data["update_available"] is True

    @respx.mock
    def test_start_ignores_a_cached_failure(self):
        import backend.api.version as v

        v._cache.update(
            last_check=datetime.now(timezone.utc),
            latest_version="99.0.0",
            error="timeout",
        )
        route = respx.get(self._URL).mock(
            return_value=httpx.Response(
                200, json={"tag_name": "v99.0.0", "html_url": "u", "body": "更新 🎉"}
            )
        )

        with (
            patch.object(v, "is_upgrade_supported", return_value=True),
            patch.object(v, "_download_and_prepare_upgrade") as prepare,
        ):
            data = client.post("/api/version/upgrade/start").json()

        assert route.call_count == 1
        assert data["success"] is True
        prepare.assert_called_once()


class TestStartAfterAnAnswerWithoutAVersion:
    def setup_method(self):
        _reset_version_cache()

    teardown_method = setup_method

    @respx.mock
    def test_start_asks_github_again(self):
        """Such an answer is cached for an hour; "Try again" must not wait for it."""
        import backend.api.version as v

        v._cache.update(last_check=datetime.now(timezone.utc), latest_version=None)
        respx.get(v.GITHUB_API_URL).respond(200, json={"tag_name": "v99.0.0"})
        with (
            patch.object(v, "is_upgrade_supported", return_value=True),
            patch.object(v, "_download_and_prepare_upgrade"),
        ):
            data = client.post("/api/version/upgrade/start").json()
        assert data == {"success": True, "version": "99.0.0"}


class TestErrorCacheTTL:
    """Tests for shorter error cache duration."""

    def setup_method(self):
        _reset_version_cache()

    def test_error_cache_expires_after_5_minutes(self):
        """Error responses use a shorter cache TTL than successes."""
        import backend.api.version as v

        # Simulate a cached error from 6 minutes ago
        v._cache["last_check"] = datetime.now(timezone.utc) - timedelta(minutes=6)
        v._cache["error"] = "timeout"
        v._cache["latest_version"] = None

        # Cache should be stale — _fetch_latest_release would re-fetch
        # We verify by checking the TTL logic directly
        from backend.api.version import ERROR_CACHE_DURATION

        cache_age = datetime.now(timezone.utc) - v._cache["last_check"]
        assert cache_age > ERROR_CACHE_DURATION

    def test_success_cache_survives_5_minutes(self):
        """Successful responses use the full 1-hour cache."""
        import backend.api.version as v

        v._cache["last_check"] = datetime.now(timezone.utc) - timedelta(minutes=6)
        v._cache["error"] = None
        v._cache["latest_version"] = "1.0.0"

        from backend.api.version import CACHE_DURATION

        cache_age = datetime.now(timezone.utc) - v._cache["last_check"]
        assert cache_age < CACHE_DURATION

    def test_force_bypasses_fresh_cache(self):
        """The manual 'Check for updates' (force=True) skips the cache and does a
        live fetch even when a fresh cached result exists; the automatic
        (force=False) path returns the cache without any network call. This is
        the fix for 'open app before a release -> manual check never detects it'."""
        import asyncio
        from unittest.mock import AsyncMock, MagicMock, patch

        import backend.api.version as v

        # Fresh cache (checked just now) holding an OLD latest version.
        v._cache["last_check"] = datetime.now(timezone.utc)
        v._cache["latest_version"] = "0.3.0"
        v._cache["error"] = None

        resp = MagicMock()
        resp.status_code = 200
        resp.json.return_value = {
            "tag_name": "v0.3.1",
            "html_url": "u",
            "body": "notes",
        }
        session = AsyncMock()
        session.get = AsyncMock(return_value=resp)
        cm = MagicMock()
        cm.__aenter__ = AsyncMock(return_value=session)
        cm.__aexit__ = AsyncMock(return_value=False)

        with patch("backend.api.version.httpx.AsyncClient", return_value=cm):
            # Automatic check: fresh cache returned, no network call.
            cached = asyncio.run(v._fetch_latest_release(force=False))
            assert cached["latest_version"] == "0.3.0"
            session.get.assert_not_called()

            # Manual check: bypasses the cache, hits GitHub, updates the version.
            fresh = asyncio.run(v._fetch_latest_release(force=True))
            assert fresh["latest_version"] == "0.3.1"
            session.get.assert_called_once()


class TestVersionCheckFailureLogging:
    """Every failed GitHub lookup leaves a codes-only breadcrumb."""

    def setup_method(self):
        _reset_version_cache()

    @staticmethod
    def _fetch(status=None, raises=None):
        import asyncio
        from unittest.mock import AsyncMock, MagicMock, patch

        import backend.api.version as v

        resp = MagicMock()
        resp.status_code = status
        session = AsyncMock()
        if raises is not None:
            session.get = AsyncMock(side_effect=raises)
        else:
            session.get = AsyncMock(return_value=resp)
        cm = MagicMock()
        cm.__aenter__ = AsyncMock(return_value=session)
        cm.__aexit__ = AsyncMock(return_value=False)
        with patch("backend.api.version.httpx.AsyncClient", return_value=cm):
            with structlog.testing.capture_logs() as logs:
                asyncio.run(v._fetch_latest_release(force=True))
        return [e for e in logs if e["event"] == "version_check_failed"]

    def test_404_403_and_other_statuses_are_logged_with_the_code(self):
        for status in (404, 403, 500):
            events = self._fetch(status=status)
            assert [(e["status"], e["log_level"]) for e in events] == [
                (status, "warning")
            ]

    def test_a_timeout_is_logged(self):
        import httpx

        events = self._fetch(raises=httpx.ReadTimeout("slow"))
        assert [e["reason"] for e in events] == ["timeout"]


class TestUpgradeStatus:
    """Tests for GET /api/version/upgrade/status."""

    def setup_method(self):
        _reset_version_cache()

    def test_upgrade_status_idle(self):
        """Returns idle state when no upgrade is in progress."""
        response = client.get("/api/version/upgrade/status")
        assert response.status_code == 200
        data = response.json()
        assert data["state"] == "idle"
        assert data["progress"] == 0.0

    def test_upgrade_status_reflects_state(self):
        """Returns current upgrade state."""
        import backend.api.version as v

        v._upgrade_state["state"] = "downloading"
        v._upgrade_state["progress"] = 50.0
        v._upgrade_state["version"] = "1.0.0"
        response = client.get("/api/version/upgrade/status")
        data = response.json()
        assert data["state"] == "downloading"
        assert data["progress"] == 50.0
        assert data["version"] == "1.0.0"


class TestStartUpgrade:
    """Tests for POST /api/version/upgrade/start."""

    def setup_method(self):
        _reset_version_cache()

    @patch("backend.api.version.is_upgrade_supported", return_value=False)
    def test_start_upgrade_not_supported(self, mock_supported):
        """Returns error when upgrade is not supported on the platform."""
        response = client.post("/api/version/upgrade/start")
        assert response.status_code == 200
        data = response.json()
        assert data["success"] is False
        assert data["error_code"] == "unsupported_platform"

    @patch("backend.api.version.is_upgrade_supported", return_value=True)
    @patch("backend.api.version._fetch_latest_release")
    def test_start_upgrade_no_version(self, mock_fetch, mock_supported):
        """Returns error when no version is available."""
        mock_fetch.return_value = {
            "last_check": datetime.now(timezone.utc),
            "latest_version": None,
            "release_url": None,
            "release_notes": None,
            "error": "no_release",
        }
        response = client.post("/api/version/upgrade/start")
        data = response.json()
        assert data["success"] is False

    @patch("backend.api.version.is_upgrade_supported", return_value=True)
    def test_start_upgrade_already_downloading(self, mock_supported):
        """Returns error when upgrade is already in progress."""
        import backend.api.version as v

        v._upgrade_state["state"] = "downloading"
        response = client.post("/api/version/upgrade/start")
        data = response.json()
        assert data["success"] is False
        assert data["error_code"] == "already_downloading"

    @patch("backend.api.version.is_upgrade_supported", return_value=True)
    def test_start_while_downloading_answers_with_a_code(self, mock_supported):
        """The UI attaches to the running download on this code, not on the text."""
        import backend.api.version as v

        v._upgrade_state["state"] = "downloading"
        data = client.post("/api/version/upgrade/start").json()
        assert data["error_code"] == "already_downloading"
        assert v._upgrade_state["state"] == "downloading"

    @patch("backend.api.version.is_upgrade_supported", return_value=True)
    @patch("backend.api.version._fetch_latest_release")
    def test_start_upgrade_already_up_to_date(self, mock_fetch, mock_supported):
        """Returns error when already on the latest version."""
        from backend.version import APP_VERSION

        mock_fetch.return_value = {
            "last_check": datetime.now(timezone.utc),
            "latest_version": APP_VERSION.lstrip("v"),
            "release_url": "https://github.com/test",
            "release_notes": "same version",
            "error": None,
        }
        response = client.post("/api/version/upgrade/start")
        data = response.json()
        assert data["success"] is False
        assert data["error_code"] == "up_to_date"

    @patch("backend.api.version.is_upgrade_supported", return_value=True)
    @patch("backend.api.version._fetch_latest_release")
    def test_start_upgrade_success(self, mock_fetch, mock_supported):
        """Successfully starts an upgrade."""
        mock_fetch.return_value = {
            "last_check": datetime.now(timezone.utc),
            "latest_version": "2.0.0",
            "release_url": "https://github.com/test",
            "release_notes": "new version",
            "error": None,
        }
        response = client.post("/api/version/upgrade/start")
        data = response.json()
        assert data["success"] is True
        assert data["version"] == "2.0.0"

    @patch("backend.api.version.is_upgrade_supported", return_value=True)
    @patch("backend.api.version._fetch_latest_release")
    def test_start_upgrade_rolls_back_state_on_no_version(
        self, mock_fetch, mock_supported
    ):
        """SD-BE-API-06: on an early-return error the state must roll back to
        idle, not stay stuck at 'downloading' (which would wedge every later
        start with 'Upgrade already in progress')."""
        import backend.api.version as v

        mock_fetch.return_value = {
            "last_check": datetime.now(timezone.utc),
            "latest_version": None,
            "release_url": None,
            "release_notes": None,
            "error": "no_release",
        }
        response = client.post("/api/version/upgrade/start")
        assert response.json()["success"] is False
        # The claimed "downloading" state was rolled back.
        assert v._upgrade_state["state"] == "idle"

    @patch("backend.api.version.is_upgrade_supported", return_value=True)
    @patch("backend.api.version._fetch_latest_release")
    def test_start_upgrade_rolls_back_state_when_up_to_date(
        self, mock_fetch, mock_supported
    ):
        """SD-BE-API-06: the 'already up to date' early return also rolls back."""
        from backend.version import APP_VERSION
        import backend.api.version as v

        mock_fetch.return_value = {
            "last_check": datetime.now(timezone.utc),
            "latest_version": APP_VERSION.lstrip("v"),
            "release_url": "https://github.com/test",
            "release_notes": "same",
            "error": None,
        }
        response = client.post("/api/version/upgrade/start")
        assert response.json()["success"] is False
        assert v._upgrade_state["state"] == "idle"

    @patch("backend.api.version.is_upgrade_supported", return_value=True)
    def test_start_upgrade_second_concurrent_start_is_rejected(self, mock_supported):
        """SD-BE-API-06: the guard and the state write must not be separated by
        an await. We simulate the race by making the version fetch check the
        state DURING its await -- the state must already read 'downloading' by
        then, so a concurrent request observes the claim and is rejected before
        a second download is scheduled."""
        import asyncio

        import backend.api.version as v

        observed = {}

        async def fake_fetch(force: bool = False):
            # This runs at the first await inside start_upgrade. By this point
            # the state must already be claimed (SD-BE-API-06 fix); a racing
            # request arriving now would see "downloading" and bail.
            observed["state_during_fetch"] = v._upgrade_state["state"]
            second = client.post("/api/version/upgrade/start")
            observed["second_response"] = second.json()
            await asyncio.sleep(0)
            return {
                "last_check": datetime.now(timezone.utc),
                "latest_version": "2.0.0",
                "release_url": "https://github.com/test",
                "release_notes": "new",
                "error": None,
            }

        with patch("backend.api.version._fetch_latest_release", side_effect=fake_fetch):
            with patch("backend.api.version._download_and_prepare_upgrade"):
                response = client.post("/api/version/upgrade/start")

        assert response.json()["success"] is True
        # The state was already claimed before the first await.
        assert observed["state_during_fetch"] == "downloading"
        # The concurrent second start observed the claim and was rejected.
        assert observed["second_response"]["success"] is False
        assert observed["second_response"]["error_code"] == "already_downloading"

    def test_start_upgrade_rejects_during_shutdown(self):
        """C1c: refuse to spawn the upgrade-download writer once shutdown has
        begun -- otherwise it would still be running (and writing the
        installer into the data dir) after data_lock.release()."""
        from backend.services import shutdown_state

        shutdown_state.begin_shutdown()
        try:
            with patch(
                "backend.api.version._download_and_prepare_upgrade"
            ) as mock_download:
                response = client.post("/api/version/upgrade/start")

            data = response.json()
            assert data["success"] is False
            assert data["error_code"] == "shutting_down"
            mock_download.assert_not_called()
        finally:
            shutdown_state.reset_for_tests()

    @patch("backend.api.version.is_upgrade_supported", return_value=True)
    @patch("backend.api.version._fetch_latest_release")
    def test_start_upgrade_schedules_download_when_not_shutting_down(
        self, mock_fetch, mock_supported
    ):
        """Control for test_start_upgrade_rejects_during_shutdown: outside of
        shutdown, the endpoint still schedules the download background task
        as before."""
        from backend.services import shutdown_state

        assert shutdown_state.is_shutting_down() is False

        mock_fetch.return_value = {
            "last_check": datetime.now(timezone.utc),
            "latest_version": "2.0.0",
            "release_url": "https://github.com/test",
            "release_notes": "new version",
            "error": None,
        }
        with patch(
            "backend.api.version._download_and_prepare_upgrade"
        ) as mock_download:
            response = client.post("/api/version/upgrade/start")

        data = response.json()
        assert data["success"] is True
        assert data["version"] == "2.0.0"
        mock_download.assert_called_once()


class TestInstallUpgrade:
    """Tests for POST /api/version/upgrade/install."""

    def setup_method(self):
        _reset_version_cache()

    def test_install_upgrade_wrong_state(self):
        """Returns error when not in 'ready' state."""
        response = client.post("/api/version/upgrade/install")
        data = response.json()
        assert data["success"] is False
        assert data["error_code"] == "not_ready"

    def test_install_upgrade_no_installer(self):
        """Returns error when installer path is missing."""
        import backend.api.version as v

        v._upgrade_state["state"] = "ready"
        v._upgrade_state["installer_path"] = None
        response = client.post("/api/version/upgrade/install")
        data = response.json()
        assert data["success"] is False
        assert data["error_code"] == "installer_missing"

    @patch("backend.api.version.launch_installer", return_value=True)
    def test_install_upgrade_success(self, mock_launch, tmp_path):
        """Successfully launches installer when ready."""
        import backend.api.version as v

        # Capture the scheduled exit coroutine and close it (never run it) so we
        # don't os._exit the test process and don't leak an un-awaited coroutine.
        scheduled = []

        def capture(coro):
            scheduled.append(coro)
            coro.close()
            return MagicMock()

        installer = tmp_path / "SakaDesk-1.0.0-Setup.exe"
        installer.touch()
        v._upgrade_state["state"] = "ready"
        v._upgrade_state["installer_path"] = installer
        v._upgrade_state["installer_sha256"] = _SHA
        with patch("backend.api.version.asyncio.create_task", side_effect=capture):
            response = client.post("/api/version/upgrade/install")
        data = response.json()
        assert data["success"] is True
        assert len(scheduled) == 1
        mock_launch.assert_called_once_with(installer, expected_sha256=_SHA)

    @patch("backend.api.version.launch_installer", return_value=False)
    def test_install_upgrade_failure(self, mock_launch, tmp_path):
        """Returns error when installer launch fails."""
        import backend.api.version as v

        installer = tmp_path / "SakaDesk-1.0.0-Setup.exe"
        installer.touch()
        v._upgrade_state["state"] = "ready"
        v._upgrade_state["installer_path"] = installer
        v._upgrade_state["installer_sha256"] = _SHA
        response = client.post("/api/version/upgrade/install")
        data = response.json()
        assert data["success"] is False


class TestQuiesceWorkersBeforeExit:
    """SD-BE-SVC-01: the write barrier + index-worker kill must run BEFORE
    ``os._exit(0)`` on the upgrade path, so the installer never races an
    orphaned worker holding _internal DLLs (which rolls back the upgrade)."""

    def setup_method(self):
        from backend.services import shutdown_state

        shutdown_state.reset_for_tests()

    def teardown_method(self):
        from backend.services import shutdown_state

        shutdown_state.reset_for_tests()

    def test_quiesce_runs_barrier_and_kills_children(self):
        """The helper flags shutdown, drains writers, terminates every
        multiprocessing child, and releases the data lock."""
        import asyncio
        from unittest.mock import AsyncMock, MagicMock

        import backend.api.version as v
        from backend.services import shutdown_state

        child = MagicMock()
        child.is_alive.return_value = False  # dies cleanly after terminate+join
        release = MagicMock()

        with patch("backend.main.quiesce_writers", new=AsyncMock()) as mock_quiesce:
            with patch("backend.main.data_lock") as mock_lock:
                mock_lock.release = release
                with patch("multiprocessing.active_children", return_value=[child]):
                    asyncio.run(v._quiesce_workers_before_exit())

        # Shutdown flag set so no new writer can spawn.
        assert shutdown_state.is_shutting_down() is True
        # Writer barrier drained.
        mock_quiesce.assert_awaited_once()
        # Every child worker terminated + joined (the DLL-holding index worker).
        child.terminate.assert_called_once()
        child.join.assert_called_once()
        # It died cleanly, so no kill escalation was needed.
        child.kill.assert_not_called()
        # Data lock released for the incoming instance.
        release.assert_called_once()

    def test_quiesce_escalates_to_kill_when_child_survives(self):
        """A child that survives terminate+join may still hold _internal DLLs
        (the exact cause of an upgrade rollback) — escalate to kill() instead of
        letting it survive silently."""
        import asyncio
        from unittest.mock import AsyncMock, MagicMock

        import backend.api.version as v

        child = MagicMock()
        child.is_alive.return_value = True  # outlives the terminate+join

        with patch("backend.main.quiesce_writers", new=AsyncMock()):
            with patch("backend.main.data_lock"):
                with patch("multiprocessing.active_children", return_value=[child]):
                    asyncio.run(v._quiesce_workers_before_exit())

        child.terminate.assert_called_once()
        child.kill.assert_called_once()  # escalated instead of silently surviving

    def test_exit_failures_log_the_step_and_type_but_no_user_path(self):
        """An OSError message can hold the Windows account name: log its type."""
        import asyncio
        from unittest.mock import AsyncMock

        import backend.api.version as v

        denied = OSError(r"denied C:\Users\空野ひかり\SakaDesk")
        stuck = MagicMock(pid=1)
        stuck.is_alive.return_value = True
        stuck.kill.side_effect = denied
        broken = MagicMock(pid=2)
        broken.terminate.side_effect = denied

        with structlog.testing.capture_logs() as logs:
            with (
                patch("backend.main.quiesce_writers", new=AsyncMock()),
                patch("backend.main.data_lock") as lock,
                patch("multiprocessing.active_children", return_value=[stuck, broken]),
            ):
                lock.release.side_effect = denied
                asyncio.run(v._quiesce_workers_before_exit())
            with (
                patch(
                    "backend.main.quiesce_writers", new=AsyncMock(side_effect=denied)
                ),
                patch("backend.main.data_lock"),
                patch("multiprocessing.active_children", side_effect=denied),
            ):
                asyncio.run(v._quiesce_workers_before_exit())

        assert "空野ひかり" not in repr(logs)
        failed = [e for e in logs if e["event"] == "upgrade_exit_step_failed"]
        assert [(e["step"], e["error_type"]) for e in failed] == [
            ("release_data_lock", "OSError"),
            ("quiesce_writers", "OSError"),
            ("terminate_children", "OSError"),
        ]
        for event in ("child_kill_failed", "child_terminate_failed"):
            (entry,) = [e for e in logs if e["event"] == event]
            assert entry["error_type"] == "OSError"

    def test_delayed_exit_failure_logs_no_user_path(self, tmp_path):
        """The scheduled exit logs the error type only, and still exits."""
        import asyncio
        from unittest.mock import AsyncMock

        import backend.api.version as v

        installer = tmp_path / "SakaDesk-1.0.0-Setup.exe"
        installer.touch()
        v._upgrade_state.update(
            state="ready", installer_path=installer, installer_sha256=_SHA
        )
        captured = {}

        with (
            patch("backend.api.version.launch_installer", return_value=True),
            patch(
                "backend.api.version.asyncio.create_task",
                side_effect=lambda coro: captured.update(coro=coro),
            ),
        ):
            assert client.post("/api/version/upgrade/install").json()["success"]

        denied = OSError(r"denied C:\Users\空野ひかり\SakaDesk")
        with (
            structlog.testing.capture_logs() as logs,
            patch("backend.api.version.asyncio.sleep", new=AsyncMock()),
            patch(
                "backend.api.version._quiesce_workers_before_exit", side_effect=denied
            ),
            patch("backend.api.version.os._exit") as exit_,
        ):
            asyncio.run(captured["coro"])

        exit_.assert_called_once_with(0)
        assert "空野ひかり" not in repr(logs)
        (entry,) = [e for e in logs if e["event"] == "upgrade_exit_step_failed"]
        assert (entry["step"], entry["error_type"]) == ("delayed_exit", "OSError")

    def test_delayed_exit_quiesces_before_os_exit(self, tmp_path):
        """End-to-end: install schedules an exit coroutine that awaits the
        barrier and only THEN calls os._exit(0) -- never the reverse order."""
        import asyncio
        from unittest.mock import AsyncMock

        import backend.api.version as v

        v._upgrade_state["state"] = "ready"
        installer = tmp_path / "SakaDesk-1.0.0-Setup.exe"
        installer.touch()
        v._upgrade_state["installer_path"] = installer
        v._upgrade_state["installer_sha256"] = _SHA

        order = []

        captured = {}

        def capture_task(coro):
            captured["coro"] = coro

            # Close the un-run coroutine so pytest doesn't warn; we run it
            # explicitly below with the barrier mocked.
            class _Dummy:
                def __init__(self, c):
                    self._c = c

            return _Dummy(coro)

        async def fake_quiesce():
            order.append("quiesce")

        def fake_exit(code):
            order.append(("exit", code))
            raise SystemExit(code)  # stop the coroutine like os._exit would

        with patch("backend.api.version.launch_installer", return_value=True):
            with patch(
                "backend.api.version.asyncio.create_task", side_effect=capture_task
            ):
                resp = client.post("/api/version/upgrade/install")

        assert resp.json()["success"] is True

        # Now run the captured _delayed_exit coroutine with sleep/barrier/exit
        # all stubbed, and assert the ordering.
        with patch("backend.api.version.asyncio.sleep", new=AsyncMock()):
            with patch(
                "backend.api.version._quiesce_workers_before_exit",
                side_effect=fake_quiesce,
            ):
                with patch("backend.api.version.os._exit", side_effect=fake_exit):
                    try:
                        asyncio.run(captured["coro"])
                    except SystemExit:
                        pass

        assert order == ["quiesce", ("exit", 0)]


class TestCancelUpgrade:
    """Tests for POST /api/version/upgrade/cancel."""

    def setup_method(self):
        _reset_version_cache()

    @patch("backend.api.version.cleanup_upgrade_files")
    def test_cancel_upgrade(self, mock_cleanup):
        """Cancelling resets state to idle."""
        import backend.api.version as v

        v._upgrade_state["state"] = "downloading"
        v._upgrade_state["progress"] = 50.0
        response = client.post("/api/version/upgrade/cancel")
        data = response.json()
        assert data["success"] is True
        assert v._upgrade_state["state"] == "idle"
        assert v._upgrade_state["progress"] == 0.0
        mock_cleanup.assert_called_once()


class TestParseVersion:
    """Tests for version parsing and comparison helpers.

    XREPO-10 / SD-BE-API-21: the parser must handle suffixed tags
    (0.3.3-hotfix1, v0.4.0-rc1) instead of collapsing them to (0, 0, 0),
    order a pre-release below the same final release, and keep plain X.Y.Z
    numeric ordering (0.3.10 > 0.3.9) correct.
    """

    def test_parse_version_with_v_prefix(self):
        from backend.api.version import _parse_version

        assert _parse_version("v1.2.3") == (1, 2, 3, 1)

    def test_parse_version_without_prefix(self):
        from backend.api.version import _parse_version

        assert _parse_version("0.5.1") == (0, 5, 1, 1)

    def test_parse_version_invalid(self):
        # A tag with no leading numeric component at all is unparseable and
        # sorts below everything (it must never be offered as an update).
        from backend.api.version import _parse_version

        assert _parse_version("invalid") == (0, 0, 0, 0)

    def test_parse_version_double_digit_patch(self):
        # 0.3.10 must parse to (0, 3, 10), not be mangled by string compare.
        from backend.api.version import _parse_version

        assert _parse_version("0.3.10") == (0, 3, 10, 1)

    def test_parse_version_prerelease_suffix(self):
        # A hyphenated pre-release suffix keeps its numeric core but is ranked
        # as a pre-release (release_rank 0 < a final release's 1).
        from backend.api.version import _parse_version

        assert _parse_version("0.3.3-hotfix1") == (0, 3, 3, 0)
        assert _parse_version("v0.4.0-rc1") == (0, 4, 0, 0)

    def test_parse_version_pep440_prerelease_suffix(self):
        # PEP 440 style dev/rc suffixes (0.3.2.dev0, 0.4.0rc1) also parse to
        # their numeric core, ranked as pre-releases.
        from backend.api.version import _parse_version

        assert _parse_version("0.3.2.dev0") == (0, 3, 2, 0)
        assert _parse_version("0.4.0rc1") == (0, 4, 0, 0)

    def test_parse_version_missing_components(self):
        # Fewer than three components pad with zeros.
        from backend.api.version import _parse_version

        assert _parse_version("1") == (1, 0, 0, 1)
        assert _parse_version("1.2") == (1, 2, 0, 1)

    def test_is_newer_true(self):
        from backend.api.version import _is_newer

        assert _is_newer("1.1.0", "1.0.0") is True

    def test_is_newer_false_same(self):
        from backend.api.version import _is_newer

        assert _is_newer("1.0.0", "1.0.0") is False

    def test_is_newer_false_older(self):
        from backend.api.version import _is_newer

        assert _is_newer("0.9.0", "1.0.0") is False

    def test_is_newer_double_digit_patch(self):
        # 0.3.10 IS newer than 0.3.9 (the regression a naive string compare hits).
        from backend.api.version import _is_newer

        assert _is_newer("0.3.10", "0.3.9") is True
        assert _is_newer("0.3.9", "0.3.10") is False

    def test_prerelease_not_newer_than_final(self):
        # A published pre-release of the SAME X.Y.Z is NOT offered over the
        # installed final release; and the final release IS newer than the rc.
        from backend.api.version import _is_newer

        assert _is_newer("0.4.0-rc1", "0.4.0") is False
        assert _is_newer("0.4.0", "0.4.0-rc1") is True

    def test_prerelease_of_higher_version_is_newer(self):
        # A pre-release of a strictly higher version is still an upgrade.
        from backend.api.version import _is_newer

        assert _is_newer("0.5.0-rc1", "0.4.0") is True

    def test_current_prerelease_does_not_loop(self):
        # If the CURRENT (installed) version carries a pre-release suffix, the
        # matching final release is newer (offered once) but the same
        # pre-release is not "newer" than itself (no perpetual update prompt).
        from backend.api.version import _is_newer

        assert _is_newer("0.3.2", "0.3.2.dev0") is True
        assert _is_newer("0.3.2.dev0", "0.3.2.dev0") is False


class TestPrepareUpgradeLogs:
    """The prepared-upgrade breadcrumbs never carry the installer's user path."""

    def setup_method(self):
        _reset_version_cache()

    def test_ready_and_failure_logs_carry_no_user_path(self, tmp_path):
        import asyncio

        from types import SimpleNamespace

        import backend.api.version as v

        account = "空野ひかり"
        installer = tmp_path / "Users" / account / "SakaDesk-1.0.0-Setup.exe"

        async def info(_version):
            return SimpleNamespace(sha256="ab" * 32)

        async def download(_info, _cb):
            return installer

        async def boom(_version):
            raise OSError(f"denied {installer}")

        with structlog.testing.capture_logs() as logs:
            with (
                patch.object(v, "get_installer_info", info),
                patch.object(v, "download_installer", download),
            ):
                asyncio.run(v._download_and_prepare_upgrade("1.0.0"))
            assert v._upgrade_state["state"] == "ready"
            with patch.object(v, "get_installer_info", boom):
                asyncio.run(v._download_and_prepare_upgrade("1.0.0"))
        assert account not in repr(logs)
        (ready,) = [e for e in logs if e["event"] == "Upgrade ready"]
        assert ready["file_name"] == "SakaDesk-1.0.0-Setup.exe"
        (failed,) = [e for e in logs if e["event"] == "Upgrade preparation failed"]
        assert failed["error_type"] == "OSError"


class TestCancelStopsDownload:
    """0.4.1: cancel must stop the running download, and a superseded download
    must never mark a newer attempt "ready" (the 0.3.4 → 0.4.0 WinError 32 bug:
    cancel left download #1 running, auto-download started #2 into the same
    file, #1 reported ready, launching hit #2's open write handle)."""

    def setup_method(self):
        _reset_version_cache()

    def test_cancel_cancels_and_awaits_running_download(self, tmp_path):
        import asyncio

        import backend.api.version as v

        events: list[str] = []

        async def scenario():
            gate = asyncio.Event()

            async def info(_version):
                return _FAKE_INFO

            async def download(_info, _cb):
                try:
                    await gate.wait()
                except asyncio.CancelledError:
                    events.append("download_cancelled")
                    raise
                return tmp_path / "x.exe"

            with (
                patch.object(v, "get_installer_info", info),
                patch.object(v, "download_installer", download),
                patch.object(
                    v, "cleanup_upgrade_files", lambda: events.append("cleanup")
                ),
            ):
                v._upgrade_generation += 1
                v._upgrade_state["state"] = "downloading"
                v._download_task = asyncio.create_task(
                    v._download_and_prepare_upgrade("1.0.0", v._upgrade_generation)
                )
                await asyncio.sleep(0)
                await v.cancel_upgrade()

        asyncio.run(scenario())
        # The download stopped (closing its file) BEFORE the directory cleanup.
        assert events == ["download_cancelled", "cleanup"]
        assert v._upgrade_state["state"] == "idle"
        assert v._download_task is None

    def test_superseded_download_does_not_report_ready(self, tmp_path):
        import asyncio

        import backend.api.version as v

        async def info(_version):
            return _FAKE_INFO

        async def download(_info, _cb):
            return tmp_path / "x.exe"

        old_generation = v._upgrade_generation + 1
        v._upgrade_generation = old_generation + 1  # a cancel/new start happened
        v._upgrade_state["state"] = "downloading"
        with (
            patch.object(v, "get_installer_info", info),
            patch.object(v, "download_installer", download),
        ):
            asyncio.run(v._download_and_prepare_upgrade("1.0.0", old_generation))
        assert v._upgrade_state["state"] == "downloading"
        assert v._upgrade_state["installer_path"] is None

    def test_start_tracks_the_download_task(self):
        import backend.api.version as v

        with (
            patch.object(
                v,
                "_fetch_latest_release",
                return_value={"error": None, "latest_version": "99.0.0"},
            ),
            patch.object(v, "is_upgrade_supported", return_value=True),
            patch.object(v, "_download_and_prepare_upgrade") as prepare,
        ):
            before = v._upgrade_generation
            response = client.post("/api/version/upgrade/start")
        assert response.json()["success"] is True
        assert v._upgrade_generation == before + 1
        prepare.assert_called_once_with("99.0.0", before + 1)


class TestStartInstallHardening:
    def setup_method(self):
        _reset_version_cache()

    def test_cancel_during_version_fetch_aborts_start(self):
        import asyncio

        import backend.api.version as v

        async def fetch():
            await v.cancel_upgrade()  # the user cancels while the fetch runs
            return {"error": None, "latest_version": "99.0.0"}

        with (
            patch.object(v, "_fetch_latest_release", fetch),
            patch.object(v, "is_upgrade_supported", return_value=True),
            patch.object(v, "cleanup_upgrade_files"),
            patch.object(v, "_download_and_prepare_upgrade") as prepare,
        ):
            result = asyncio.run(v.start_upgrade())
        assert result["success"] is False
        prepare.assert_not_called()
        assert v._upgrade_state["state"] == "idle"

    def test_second_install_during_launch_is_refused(self, tmp_path):
        import asyncio

        import backend.api.version as v

        installer = tmp_path / "SakaDesk-9.0.0-Setup.exe"
        installer.touch()
        v._upgrade_state["state"] = "ready"
        v._upgrade_state["installer_path"] = installer
        v._upgrade_state["installer_sha256"] = _SHA
        seen: list[dict] = []

        async def slow_launch(_path, *, expected_sha256):
            seen.append(await v.install_upgrade())  # a second click mid-retry
            return False

        with patch.object(v, "launch_installer", slow_launch):
            first = asyncio.run(v.install_upgrade())
        assert first["success"] is False
        assert seen[0]["success"] is False
        assert seen[0]["error_code"] == "not_ready"
        assert v._upgrade_state["state"] == "error"


class TestGenerationGuardDuringDownload:
    """Release review: the generation guard after download_installer and the
    cancel timeout / task-error branches."""

    def setup_method(self):
        _reset_version_cache()

    def _run(self, coro):
        import asyncio

        return asyncio.run(coro)

    def test_superseded_while_downloading_does_not_report_ready(self, tmp_path):
        import asyncio

        import backend.api.version as v

        async def scenario():
            gate, reached = asyncio.Event(), asyncio.Event()

            async def info(_version):
                return _FAKE_INFO

            async def download(_info, _cb):
                reached.set()
                await gate.wait()
                return tmp_path / "x.exe"

            with (
                patch.object(v, "get_installer_info", info),
                patch.object(v, "download_installer", download),
            ):
                v._upgrade_generation += 1
                v._upgrade_state["state"] = "downloading"
                task = asyncio.create_task(
                    v._download_and_prepare_upgrade("1.0.0", v._upgrade_generation)
                )
                await reached.wait()
                v._upgrade_generation += 1  # a cancel / new start mid-stream
                gate.set()
                await task

        self._run(scenario())
        assert v._upgrade_state["state"] == "downloading"
        assert v._upgrade_state["installer_path"] is None

    def test_superseded_download_failure_does_not_mark_error(self):
        import asyncio

        import backend.api.version as v

        async def scenario():
            gate = asyncio.Event()

            async def info(_version):
                return _FAKE_INFO

            async def download(_info, _cb):
                await gate.wait()
                raise OSError("folder removed under me")

            with (
                patch.object(v, "get_installer_info", info),
                patch.object(v, "download_installer", download),
            ):
                v._upgrade_generation += 1
                task = asyncio.create_task(
                    v._download_and_prepare_upgrade("1.0.0", v._upgrade_generation)
                )
                await asyncio.sleep(0)
                v._upgrade_generation += 1
                v._upgrade_state["state"] = "downloading"  # the newer attempt
                gate.set()
                await task

        self._run(scenario())
        assert v._upgrade_state["state"] == "downloading"
        assert v._upgrade_state["error_code"] is None

    def test_superseded_not_verified_does_not_mark_error(self):
        import asyncio

        import backend.api.version as v

        async def scenario():
            gate = asyncio.Event()

            async def info(_version):
                await gate.wait()
                raise UpdateNotVerified("unknown_key")

            with patch.object(v, "get_installer_info", info):
                v._upgrade_generation += 1
                task = asyncio.create_task(
                    v._download_and_prepare_upgrade("1.0.0", v._upgrade_generation)
                )
                await asyncio.sleep(0)
                v._upgrade_generation += 1
                v._upgrade_state["state"] = "downloading"  # the newer attempt
                gate.set()
                await task

        self._run(scenario())
        assert v._upgrade_state["state"] == "downloading"
        assert v._upgrade_state["error_code"] is None

    def test_cancel_wait_timeout_still_cleans_up_and_ignores_late_result(
        self, tmp_path
    ):
        import asyncio

        import backend.api.version as v

        cleaned: list[bool] = []

        async def scenario():
            gate = asyncio.Event()

            async def info(_version):
                return _FAKE_INFO

            async def stubborn(_info, _cb):
                try:
                    await asyncio.sleep(30)
                except asyncio.CancelledError:
                    await gate.wait()  # ignores the cancel for a while
                return tmp_path / "x.exe"

            with (
                patch.object(v, "_CANCEL_WAIT_SECONDS", 0.01),
                patch.object(v, "get_installer_info", info),
                patch.object(v, "download_installer", stubborn),
                patch.object(v, "cleanup_upgrade_files", lambda: cleaned.append(True)),
            ):
                v._upgrade_generation += 1
                v._upgrade_state["state"] = "downloading"
                task = asyncio.create_task(
                    v._download_and_prepare_upgrade("1.0.0", v._upgrade_generation)
                )
                v._download_task = task
                await asyncio.sleep(0)
                result = await v.cancel_upgrade()
                assert result["success"] is True
                gate.set()
                await task

        with structlog.testing.capture_logs() as logs:
            self._run(scenario())
        assert cleaned == [True]
        assert any(e["event"] == "upgrade_cancel_wait_timeout" for e in logs)
        assert v._upgrade_state["state"] == "idle"

    def test_cancel_when_task_raises_its_own_error(self):
        import asyncio

        import backend.api.version as v

        cleaned: list[bool] = []

        async def scenario():
            async def info(_version):
                return _FAKE_INFO

            async def broken(_info, _cb):
                try:
                    await asyncio.sleep(30)
                except asyncio.CancelledError:
                    raise RuntimeError("boom on cancel")

            async def runner():
                # Not _download_and_prepare_upgrade: its except would swallow it.
                await broken(None, None)

            with patch.object(v, "cleanup_upgrade_files", lambda: cleaned.append(True)):
                v._download_task = asyncio.create_task(runner())
                await asyncio.sleep(0)
                result = await v.cancel_upgrade()
            assert result["success"] is True

        self._run(scenario())
        assert cleaned == [True]
        assert v._upgrade_state["state"] == "idle"

    def test_cancel_handler_cancelled_itself_reraises(self):
        import asyncio

        import backend.api.version as v

        cleaned: list[bool] = []

        async def scenario():
            async def slow():
                try:
                    await asyncio.sleep(30)
                except asyncio.CancelledError:
                    await asyncio.sleep(30)  # slow to unwind

            with patch.object(v, "cleanup_upgrade_files", lambda: cleaned.append(True)):
                v._download_task = asyncio.create_task(slow())
                await asyncio.sleep(0)
                handler = asyncio.create_task(v.cancel_upgrade())
                await asyncio.sleep(0.01)
                handler.cancel()  # e.g. server shutdown
                try:
                    await handler
                    raised = False
                except asyncio.CancelledError:
                    raised = True
            return raised

        assert self._run(scenario()) is True
        assert cleaned == []  # the data dir is not touched after the cancel

    def test_install_exception_does_not_stick_in_launching(self, tmp_path):
        import asyncio

        import backend.api.version as v

        installer = tmp_path / "SakaDesk-9.0.0-Setup.exe"
        installer.touch()
        v._upgrade_state["state"] = "ready"
        v._upgrade_state["installer_path"] = installer
        v._upgrade_state["installer_sha256"] = _SHA

        async def explode(_path, *, expected_sha256):
            raise OSError("logs dir unavailable")

        with patch.object(v, "launch_installer", explode):
            result = asyncio.run(v.install_upgrade())
        assert result["success"] is False
        assert v._upgrade_state["state"] == "error"


class TestSignedUpdates:
    """Plan E: unverified releases and changed installers end in error_code not_verified."""

    def setup_method(self):
        _reset_version_cache()

    def test_an_unverified_release_reports_not_verified(self):
        import asyncio

        import backend.api.version as v

        async def info(_version):
            raise UpdateNotVerified("unknown_key")

        with patch.object(v, "get_installer_info", info):
            asyncio.run(v._download_and_prepare_upgrade("1.0.0"))
        status = client.get("/api/version/upgrade/status").json()
        assert status["state"] == "error"
        assert status["error_code"] == "not_verified"
        assert "error" not in status

    def test_ready_keeps_the_signed_hash(self, tmp_path):
        import asyncio

        import backend.api.version as v

        installer = tmp_path / "SakaDesk-1.0.0-Setup.exe"

        async def info(_version):
            return _FAKE_INFO

        async def download(_info, _cb):
            return installer

        with (
            patch.object(v, "get_installer_info", info),
            patch.object(v, "download_installer", download),
        ):
            asyncio.run(v._download_and_prepare_upgrade("1.0.0"))
        assert v._upgrade_state["state"] == "ready"
        assert v._upgrade_state["installer_sha256"] == _SHA
        assert client.get("/api/version/upgrade/status").json()["error_code"] is None

    def test_install_passes_the_signed_hash(self, tmp_path):
        import backend.api.version as v

        installer = tmp_path / "SakaDesk-1.0.0-Setup.exe"
        installer.touch()
        v._upgrade_state.update(
            state="ready", installer_path=installer, installer_sha256=_SHA
        )
        with patch(
            "backend.api.version.launch_installer", return_value=False
        ) as launch:
            client.post("/api/version/upgrade/install")
        launch.assert_called_once_with(installer, expected_sha256=_SHA)

    def test_install_refuses_without_a_signed_hash(self, tmp_path):
        import backend.api.version as v

        installer = tmp_path / "SakaDesk-1.0.0-Setup.exe"
        installer.touch()
        v._upgrade_state.update(
            state="ready", installer_path=installer, installer_sha256=None
        )
        with patch("backend.api.version.launch_installer") as launch:
            data = client.post("/api/version/upgrade/install").json()
        assert data == {"success": False, "error_code": "not_verified"}
        launch.assert_not_called()
        assert v._upgrade_state["state"] == "error"

    def test_install_reports_an_installer_changed_after_download(self, tmp_path):
        import asyncio

        import backend.api.version as v

        installer = tmp_path / "SakaDesk-1.0.0-Setup.exe"
        installer.touch()
        v._upgrade_state.update(
            state="ready", installer_path=installer, installer_sha256=_SHA
        )

        async def changed(_path, *, expected_sha256):
            raise UpdateNotVerified("hash_mismatch")

        with patch.object(v, "launch_installer", changed):
            result = asyncio.run(v.install_upgrade())
        assert result["error_code"] == "not_verified"
        assert v._upgrade_state["state"] == "error"
        assert v._upgrade_state["error_code"] == "not_verified"

    def test_cancel_clears_the_code_and_the_hash(self):
        import backend.api.version as v

        v._upgrade_state.update(
            state="error", error_code="not_verified", installer_sha256=_SHA
        )
        client.post("/api/version/upgrade/cancel")
        assert v._upgrade_state == v._fresh_upgrade_state()


class TestNullReleaseFields:
    """Hardening #64: a release whose notes or tag are null must not break update checks."""

    def setup_method(self):
        _reset_version_cache()

    @respx.mock
    def test_null_body_and_url_are_tolerated(self):
        import asyncio

        import backend.api.version as v

        respx.get(v.GITHUB_API_URL).respond(
            200, json={"tag_name": "v9.9.9", "body": None, "html_url": None}
        )
        cache = asyncio.run(v._fetch_latest_release(force=True))
        assert cache["error"] is None
        assert cache["latest_version"] == "9.9.9"
        assert cache["release_notes"] == ""
        assert cache["release_url"] is None

    @respx.mock
    def test_a_null_tag_means_no_version(self):
        import asyncio

        import backend.api.version as v

        respx.get(v.GITHUB_API_URL).respond(200, json={"tag_name": None, "body": None})
        with structlog.testing.capture_logs() as logs:
            cache = asyncio.run(v._fetch_latest_release(force=True))
        assert cache["error"] is None
        assert cache["latest_version"] is None
        assert [
            e["reason"] for e in logs if e["event"] == "version_check_unexpected_body"
        ] == ["no_tag"]

    @respx.mock
    def test_a_tag_of_only_v_means_no_version(self):
        import asyncio

        import backend.api.version as v

        respx.get(v.GITHUB_API_URL).respond(200, json={"tag_name": "v", "body": None})
        with structlog.testing.capture_logs() as logs:
            cache = asyncio.run(v._fetch_latest_release(force=True))
        assert cache["error"] is None
        assert cache["latest_version"] is None
        assert [
            e["reason"] for e in logs if e["event"] == "version_check_unexpected_body"
        ] == ["no_tag"]

    @respx.mock
    def test_a_non_object_body_is_logged_and_tolerated(self):
        import asyncio

        import backend.api.version as v

        respx.get(v.GITHUB_API_URL).respond(200, json=["unexpected"])
        with structlog.testing.capture_logs() as logs:
            cache = asyncio.run(v._fetch_latest_release(force=True))
        assert cache["error"] is None
        assert cache["latest_version"] is None
        assert [
            e["reason"] for e in logs if e["event"] == "version_check_unexpected_body"
        ] == [
            "not_object",
            "no_tag",
        ]

    @respx.mock
    def test_the_endpoint_survives_a_null_tag(self):
        import backend.api.version as v

        respx.get(v.GITHUB_API_URL).respond(200, json={"tag_name": None, "body": None})
        response = client.get("/api/version?force=true")
        assert response.status_code == 200
        data = response.json()
        assert data["update_available"] is False
        assert data["latest_version"] is None
        assert data["error"] is None

    @respx.mock
    def test_an_unexpected_failure_shows_no_exception_text(self):
        import asyncio

        import backend.api.version as v

        respx.get(v.GITHUB_API_URL).respond(200, content=b"not json at C:\\Users\\x")
        cache = asyncio.run(v._fetch_latest_release(force=True))
        assert cache["error"] == "check_failed"


class TestFailuresReachTheUiAsCodes:
    """No sentence and no exception text leaves the backend, only stable codes."""

    def setup_method(self):
        _reset_version_cache()

    teardown_method = setup_method

    @staticmethod
    def _prepare(info, download=None):
        import asyncio

        import backend.api.version as v

        async def get_info(_version):
            if isinstance(info, Exception):
                raise info
            return info

        async def get_file(_info, _cb):
            if isinstance(download, Exception):
                raise download
            return download

        with (
            patch.object(v, "get_installer_info", get_info),
            patch.object(v, "download_installer", get_file),
        ):
            asyncio.run(v._download_and_prepare_upgrade("1.0.0"))
        return client.get("/api/version/upgrade/status")

    def test_an_exception_text_never_reaches_the_status(self):
        path = r"C:\Users\空野ひかり\SakaDesk\upgrade"
        response = self._prepare(_FAKE_INFO, PermissionError(f"denied {path}"))
        assert "空野ひかり" not in response.text
        assert response.json()["state"] == "error"
        assert response.json()["error_code"] == "prepare_failed"

    def test_each_kind_of_failure_has_its_code(self):
        import errno

        full = OSError(errno.ENOSPC, "no space")
        assert self._prepare(None).json()["error_code"] == "installer_unavailable"
        assert self._prepare(_FAKE_INFO).json()["error_code"] == "prepare_failed"
        assert self._prepare(_FAKE_INFO, full).json()["error_code"] == "no_space"
        offline = UpdateFetchFailed("offline")
        broken = UpdateFetchFailed("download_failed")
        assert self._prepare(offline).json()["error_code"] == "offline"
        assert (
            self._prepare(_FAKE_INFO, broken).json()["error_code"] == "download_failed"
        )

    @respx.mock
    def test_a_refused_check_answers_with_a_code(self):
        import backend.api.version as v

        for status, code in (
            (404, "no_release"),
            (403, "rate_limited"),
            (500, "github_error"),
        ):
            respx.get(v.GITHUB_API_URL).respond(status)
            data = client.get("/api/version?force=true").json()
            assert data["error"] == code


class TestUpdateThatDidNotFinish:
    """An update that fails after the hand-over to Setup is noticed at the next start."""

    @pytest.fixture(autouse=True)
    def _own_data_dir(self, tmp_path, monkeypatch):
        monkeypatch.setenv("SAKADESK_DATA_DIR", str(tmp_path))
        _reset_version_cache()
        yield
        _reset_version_cache()

    @staticmethod
    def _install(tmp_path, launched):
        """Hand version 99.0.0 to Setup (never really started, the app never exits)."""
        import backend.api.version as v

        installer = tmp_path / "SakaDesk-99.0.0-Setup.exe"
        installer.touch()
        v._upgrade_state.update(
            state="ready",
            version="99.0.0",
            installer_path=installer,
            installer_sha256=_SHA,
        )
        with (
            patch.object(v, "launch_installer", return_value=launched),
            patch.object(
                v.asyncio, "create_task", side_effect=lambda coro: coro.close()
            ),
        ):
            assert (
                client.post("/api/version/upgrade/install").json()["success"]
                is launched
            )

    @staticmethod
    def _start(version=None):
        """A new start of the app: nothing in memory, then the start-up step."""
        import backend.api.version as v

        _reset_version_cache()
        with patch.object(v, "APP_VERSION", version or v.APP_VERSION):
            v.settle_previous_upgrade()
        return client.get("/api/version/upgrade/status").json()["notice"]

    def test_the_same_version_after_a_hand_over_gives_a_notice(self, tmp_path):
        self._install(tmp_path, launched=True)
        with structlog.testing.capture_logs() as logs:
            notice = self._start()
        assert notice == {"code": "install_unfinished", "version": "99.0.0"}
        assert "upgrade_handover_unfinished" in [e["event"] for e in logs]

    def test_the_notice_is_given_until_seen_and_then_never_again(self, tmp_path):
        self._install(tmp_path, launched=True)
        assert self._start() is not None
        assert self._start() is not None  # closed before the UI could show it
        assert client.post("/api/version/upgrade/notice/seen").json()["success"]
        assert client.get("/api/version/upgrade/status").json()["notice"] is None
        assert self._start() is None

    def test_a_finished_update_says_nothing_and_ends_the_matter(self, tmp_path):
        self._install(tmp_path, launched=True)
        with structlog.testing.capture_logs() as logs:
            assert self._start("99.0.0") is None
        assert "upgrade_handover_finished" in [e["event"] for e in logs]
        assert self._start() is None

    def test_a_setup_that_never_started_is_not_reported_later(self, tmp_path):
        self._install(tmp_path, launched=False)
        assert self._start() is None

    def test_a_second_launch_can_tell_that_setup_is_taking_over(self, tmp_path):
        """DESK-1: it must not start when an app has closed for an update."""
        from backend.services.desktop_runtime import update_is_installing

        assert update_is_installing() is False
        self._install(tmp_path, launched=True)
        assert update_is_installing() is True
        self._start("99.0.0")  # the update finished
        assert update_is_installing() is False
        _reset_version_cache()
        self._install(tmp_path, launched=False)
        assert update_is_installing() is False

    def test_an_installer_refused_before_the_launch_is_not_reported_later(
        self, tmp_path
    ):
        import backend.api.version as v

        installer = tmp_path / "SakaDesk-99.0.0-Setup.exe"
        installer.touch()
        v._upgrade_state.update(
            state="ready",
            version="99.0.0",
            installer_path=installer,
            installer_sha256=_SHA,
        )
        with patch.object(
            v, "launch_installer", side_effect=UpdateNotVerified("hash_mismatch")
        ):
            data = client.post("/api/version/upgrade/install").json()
        assert data["error_code"] == "not_verified"
        assert self._start() is None

    def test_a_record_that_cannot_be_written_does_not_stop_the_update(self, tmp_path):
        (tmp_path / "upgrade_handover.json").mkdir()  # the replace then fails
        with structlog.testing.capture_logs() as logs:
            self._install(tmp_path, launched=True)
        assert "upgrade_handover_record_failed" in [e["event"] for e in logs]

    def test_an_unusable_record_is_dropped(self, tmp_path):
        record = tmp_path / "upgrade_handover.json"
        for content in ("{", "[]", '{"from_version": "1.0.0", "to_version": "空"}'):
            record.write_text(content, encoding="utf-8")
            assert self._start() is None
            assert not record.exists()

    def test_the_app_start_runs_the_check(self):
        import inspect

        import backend.main as main

        assert "version.settle_previous_upgrade()" in inspect.getsource(main.lifespan)


class TestFinishedDownloadSurvivesARestart:
    """Start-up keeps the finished download of a newer version, and nothing else."""

    @pytest.fixture(autouse=True)
    def _own_data_dir(self, tmp_path, monkeypatch):
        monkeypatch.setenv("SAKADESK_DATA_DIR", str(tmp_path))
        _reset_version_cache()
        yield
        _reset_version_cache()

    def test_only_the_newest_newer_installer_is_kept(self, tmp_path):
        import backend.api.version as v

        folder = tmp_path / "upgrade"
        (folder / "SakaDesk-99.2.0-Setup.exe").mkdir(parents=True)  # not a file
        for name in (
            "SakaDesk-0.0.1-Setup.exe",
            f"SakaDesk-{v.APP_VERSION}-Setup.exe",
            "SakaDesk-99.0.0-Setup.exe",
            "SakaDesk-99.0.10-Setup.exe",
            "SakaDesk-99.1.0-Setup.exe.1a2b3c4d.part",
            "メモ.txt",
        ):
            (folder / name).write_bytes(b"MZ")
        v.settle_previous_upgrade()
        assert [p.name for p in folder.iterdir()] == ["SakaDesk-99.0.10-Setup.exe"]

    def test_the_folder_goes_when_nothing_in_it_is_newer(self, tmp_path):
        import backend.api.version as v

        folder = tmp_path / "upgrade"
        folder.mkdir()
        (folder / f"SakaDesk-{v.APP_VERSION}-Setup.exe").write_bytes(b"MZ")
        v.settle_previous_upgrade()
        assert not folder.exists()
