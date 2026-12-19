"""Extended tests for settings API — covers global GET/POST, fresh-install check,
init-service endpoint, and blog backup toggle (the folder picker and output_dir
binding are in test_settings_output_dir.py).

Existing test_settings.py covers per-service GET/POST and invalid-service.
This file covers the remaining untested routes and branches.
"""

import contextlib
from unittest.mock import AsyncMock, patch

import pytest

from fastapi.testclient import TestClient
from structlog.testing import capture_logs

from backend.main import app

client = TestClient(app)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _default_config(**overrides):
    """Return a settings dict that satisfies SettingsResponse fields."""
    base = {
        "output_dir": "/tmp/test-output",
        "auto_sync_enabled": True,
        "sync_interval_minutes": 1,
        "adaptive_sync_enabled": True,
        "is_configured": True,
        "notifications_enabled": True,
        "blogs_full_backup": False,
        "auto_download_updates": True,
    }
    base.update(overrides)
    return base


@contextlib.contextmanager
def _patch_store(load_return=None, update_side_effect=None):
    """Patch the async settings_store functions used by the API layer.

    - load_return: dict returned by _store_load
    - update_side_effect: callable(updater_fn) -> dict  (simulates read-modify-write)
    """
    if load_return is None:
        load_return = _default_config()

    mock_load = AsyncMock(return_value=load_return)

    async def _default_update(updater_fn):
        cfg = dict(load_return)
        updater_fn(cfg)
        return cfg

    mock_update = AsyncMock(side_effect=update_side_effect or _default_update)

    with (
        patch("backend.api.settings._store_load", mock_load),
        patch("backend.api.settings._store_update", mock_update),
        patch("backend.api.settings.set_notifications_enabled"),
    ):
        yield mock_load, mock_update


# ===========================================================================
# GET /api/settings
# ===========================================================================


class TestGetSettings:
    """Tests for GET /api/settings (global settings retrieval)."""

    def test_returns_all_fields(self):
        """Response includes every SettingsResponse field."""
        cfg = _default_config(user_nickname="TestUser", language="ja")
        with _patch_store(load_return=cfg):
            response = client.get("/api/settings")
        assert response.status_code == 200
        data = response.json()
        assert data["output_dir"] == "/tmp/test-output"
        assert data["auto_sync_enabled"] is True
        assert data["sync_interval_minutes"] == 1
        assert data["adaptive_sync_enabled"] is True
        assert data["is_configured"] is True
        assert data["user_nickname"] == "TestUser"
        assert data["notifications_enabled"] is True
        assert data["blogs_full_backup"] is False
        assert data["language"] == "ja"

    def test_uses_default_output_dir_when_absent(self):
        """When output_dir is missing from config, the platform default is used."""
        cfg = _default_config()
        del cfg["output_dir"]
        with (
            _patch_store(load_return=cfg),
            patch(
                "backend.api.settings.get_default_output_dir",
                return_value="/fallback/dir",
            ),
        ):
            response = client.get("/api/settings")
        assert response.status_code == 200
        assert response.json()["output_dir"] == "/fallback/dir"

    def test_syncs_notification_state(self):
        """GET /api/settings calls set_notifications_enabled with persisted value."""
        cfg = _default_config(notifications_enabled=False)
        with (
            patch("backend.api.settings._store_load", AsyncMock(return_value=cfg)),
            patch("backend.api.settings._store_update"),
            patch("backend.api.settings.set_notifications_enabled") as mock_notify,
        ):
            response = client.get("/api/settings")
        assert response.status_code == 200
        mock_notify.assert_called_once_with(False)

    def test_optional_fields_default_to_none(self):
        """user_nickname and language default to None when not in config."""
        cfg = _default_config()  # no user_nickname or language key
        with _patch_store(load_return=cfg):
            response = client.get("/api/settings")
        assert response.status_code == 200
        data = response.json()
        assert data["user_nickname"] is None
        assert data["language"] is None


# ===========================================================================
# POST /api/settings
# ===========================================================================


class TestUpdateSettings:
    """Tests for POST /api/settings (global settings update)."""

    def test_update_output_dir_marks_configured(self, tmp_path):
        """Saving a picked output_dir also sets is_configured to True."""
        from backend.services import output_dir_policy

        cfg = _default_config(is_configured=False)
        picked = tmp_path / "new-output"
        output_dir_policy.grant(str(picked))

        async def _update(updater_fn):
            updater_fn(cfg)
            return cfg

        try:
            with _patch_store(load_return=cfg, update_side_effect=_update):
                response = client.post(
                    "/api/settings", json={"output_dir": str(picked)}
                )
        finally:
            output_dir_policy.clear_grants_for_tests()
        assert response.status_code == 200
        data = response.json()
        assert data["output_dir"] == str(picked)
        assert data["is_configured"] is True

    def test_update_auto_sync(self):
        """Toggle auto_sync_enabled."""
        cfg = _default_config(auto_sync_enabled=True)

        async def _update(updater_fn):
            updater_fn(cfg)
            return cfg

        with _patch_store(load_return=cfg, update_side_effect=_update):
            response = client.post(
                "/api/settings",
                json={
                    "auto_sync_enabled": False,
                },
            )
        assert response.status_code == 200
        assert response.json()["auto_sync_enabled"] is False

    def test_update_sync_interval(self):
        """Update sync_interval_minutes."""
        cfg = _default_config(sync_interval_minutes=1)

        async def _update(updater_fn):
            updater_fn(cfg)
            return cfg

        with _patch_store(load_return=cfg, update_side_effect=_update):
            response = client.post(
                "/api/settings",
                json={
                    "sync_interval_minutes": 30,
                },
            )
        assert response.status_code == 200
        assert response.json()["sync_interval_minutes"] == 30

    def test_reject_non_positive_sync_interval(self):
        """SD-BE-API-22: a zero/negative interval is rejected (422) rather than
        persisted and echoed into an immediate-retry auto-sync loop."""
        for bad in (0, -5):
            response = client.post(
                "/api/settings",
                json={"sync_interval_minutes": bad},
            )
            assert response.status_code == 422, bad

    def test_update_adaptive_sync(self):
        """Toggle adaptive_sync_enabled."""
        cfg = _default_config(adaptive_sync_enabled=True)

        async def _update(updater_fn):
            updater_fn(cfg)
            return cfg

        with _patch_store(load_return=cfg, update_side_effect=_update):
            response = client.post(
                "/api/settings",
                json={
                    "adaptive_sync_enabled": False,
                },
            )
        assert response.status_code == 200
        assert response.json()["adaptive_sync_enabled"] is False

    def test_update_notifications(self):
        """Toggle notifications_enabled also calls set_notifications_enabled."""
        cfg = _default_config(notifications_enabled=True)

        async def _update(updater_fn):
            updater_fn(cfg)
            return cfg

        with (
            patch("backend.api.settings._store_load", AsyncMock(return_value=cfg)),
            patch("backend.api.settings._store_update", AsyncMock(side_effect=_update)),
            patch("backend.api.settings.set_notifications_enabled") as mock_notify,
        ):
            response = client.post(
                "/api/settings",
                json={
                    "notifications_enabled": False,
                },
            )
        assert response.status_code == 200
        assert response.json()["notifications_enabled"] is False
        # Called once during _apply inside update_settings
        mock_notify.assert_called_with(False)

    def test_hide_content_defaults_false_and_round_trips(self):
        """notifications_hide_content: absent -> False; POST persists and echoes it."""
        cfg = _default_config()
        with _patch_store(load_return=cfg):
            assert (
                client.get("/api/settings").json()["notifications_hide_content"]
                is False
            )
            response = client.post(
                "/api/settings", json={"notifications_hide_content": True}
            )
        assert response.status_code == 200
        assert response.json()["notifications_hide_content"] is True

    def test_oshi_members_round_trips(self):
        """oshi_members: absent -> None; POST persists and echoes it."""
        cfg = _default_config()
        with _patch_store(load_return=cfg):
            assert client.get("/api/settings").json()["oshi_members"] is None
            response = client.post(
                "/api/settings", json={"oshi_members": {"hinatazaka46": ["12"]}}
            )
        assert response.status_code == 200
        assert response.json()["oshi_members"] == {"hinatazaka46": ["12"]}

    def test_update_blogs_full_backup(self):
        """Toggle blogs_full_backup."""
        cfg = _default_config(blogs_full_backup=False)

        async def _update(updater_fn):
            updater_fn(cfg)
            return cfg

        with _patch_store(load_return=cfg, update_side_effect=_update):
            response = client.post(
                "/api/settings",
                json={
                    "blogs_full_backup": True,
                },
            )
        assert response.status_code == 200
        assert response.json()["blogs_full_backup"] is True

    def test_update_auto_download_updates(self):
        """Toggle auto_download_updates."""
        cfg = _default_config(auto_download_updates=False)

        async def _update(updater_fn):
            updater_fn(cfg)
            return cfg

        with _patch_store(load_return=cfg, update_side_effect=_update):
            response = client.post(
                "/api/settings",
                json={
                    "auto_download_updates": True,
                },
            )
        assert response.status_code == 200
        assert response.json()["auto_download_updates"] is True

    def test_update_multiple_fields(self, tmp_path):
        """Update several fields at once (output_dir from the folder picker)."""
        from backend.services import output_dir_policy

        cfg = _default_config()
        picked = tmp_path / "multi-update"
        output_dir_policy.grant(str(picked))

        async def _update(updater_fn):
            updater_fn(cfg)
            return cfg

        try:
            with _patch_store(load_return=cfg, update_side_effect=_update):
                response = client.post(
                    "/api/settings",
                    json={
                        "output_dir": str(picked),
                        "auto_sync_enabled": False,
                        "sync_interval_minutes": 60,
                        "blogs_full_backup": True,
                    },
                )
        finally:
            output_dir_policy.clear_grants_for_tests()
        assert response.status_code == 200
        data = response.json()
        assert data["output_dir"] == str(picked)
        assert data["auto_sync_enabled"] is False
        assert data["sync_interval_minutes"] == 60
        assert data["blogs_full_backup"] is True

    def test_update_empty_body_no_changes(self):
        """Empty update body leaves config unchanged."""
        cfg = _default_config()
        original_dir = cfg["output_dir"]

        async def _update(updater_fn):
            updater_fn(cfg)
            return cfg

        with _patch_store(load_return=cfg, update_side_effect=_update):
            response = client.post("/api/settings", json={})
        assert response.status_code == 200
        assert response.json()["output_dir"] == original_dir

    def test_update_uses_default_output_dir_when_absent(self):
        """Response falls back to platform default when output_dir not in config."""
        cfg = _default_config()
        del cfg["output_dir"]

        async def _update(updater_fn):
            updater_fn(cfg)
            return cfg

        with (
            _patch_store(load_return=cfg, update_side_effect=_update),
            patch(
                "backend.api.settings.get_default_output_dir",
                return_value="/platform/default",
            ),
        ):
            response = client.post(
                "/api/settings",
                json={
                    "auto_sync_enabled": False,
                },
            )
        assert response.status_code == 200
        assert response.json()["output_dir"] == "/platform/default"


# ===========================================================================
# GET /api/settings/fresh
# ===========================================================================


class TestFreshInstallCheck:
    """Tests for GET /api/settings/fresh."""

    def test_fresh_when_dir_does_not_exist(self, tmp_path):
        """is_fresh=True when the output directory does not exist."""
        missing = tmp_path / "nonexistent"
        cfg = _default_config(output_dir=str(missing))
        with _patch_store(load_return=cfg):
            response = client.get("/api/settings/fresh")
        assert response.status_code == 200
        data = response.json()
        assert data["is_fresh"] is True
        assert data["output_dir"] == str(missing)

    def test_fresh_when_dir_is_empty(self, tmp_path):
        """is_fresh=True when the output directory is empty."""
        cfg = _default_config(output_dir=str(tmp_path))
        with _patch_store(load_return=cfg):
            response = client.get("/api/settings/fresh")
        assert response.status_code == 200
        assert response.json()["is_fresh"] is True

    def test_fresh_when_only_metadata(self, tmp_path):
        """is_fresh=True when directory only contains ignored files."""
        (tmp_path / "sync_metadata.json").write_text("{}", encoding="utf-8")
        (tmp_path / ".gitkeep").write_text("", encoding="utf-8")
        cfg = _default_config(output_dir=str(tmp_path))
        with _patch_store(load_return=cfg):
            response = client.get("/api/settings/fresh")
        assert response.status_code == 200
        assert response.json()["is_fresh"] is True

    def test_not_fresh_when_data_present(self, tmp_path):
        """is_fresh=False when real data files exist."""
        (tmp_path / "messages.db").write_text("data", encoding="utf-8")
        cfg = _default_config(output_dir=str(tmp_path))
        with _patch_store(load_return=cfg):
            response = client.get("/api/settings/fresh")
        assert response.status_code == 200
        assert response.json()["is_fresh"] is False

    def test_not_fresh_with_metadata_and_data(self, tmp_path):
        """is_fresh=False even when metadata files are present alongside real data."""
        (tmp_path / "sync_metadata.json").write_text("{}", encoding="utf-8")
        (tmp_path / "user_data.json").write_text("{}", encoding="utf-8")
        cfg = _default_config(output_dir=str(tmp_path))
        with _patch_store(load_return=cfg):
            response = client.get("/api/settings/fresh")
        assert response.status_code == 200
        assert response.json()["is_fresh"] is False

    def test_uses_default_dir_when_config_missing(self, tmp_path):
        """Falls back to platform default when output_dir is absent from config."""
        cfg = _default_config()
        del cfg["output_dir"]
        with (
            _patch_store(load_return=cfg),
            patch(
                "backend.api.settings.get_default_output_dir",
                return_value=str(tmp_path),
            ),
        ):
            response = client.get("/api/settings/fresh")
        assert response.status_code == 200
        assert response.json()["output_dir"] == str(tmp_path)


# ===========================================================================
# POST /api/settings/service/{service}/init
# ===========================================================================


class TestInitServiceSettings:
    """Tests for POST /api/settings/service/{service}/init."""

    @patch("backend.api.settings._store_update")
    def test_init_new_service(self, mock_update):
        """Initializing a new service creates default settings."""
        cfg = _default_config()
        cfg["services"] = {}

        async def _update(updater_fn):
            updater_fn(cfg)
            return cfg

        mock_update.side_effect = _update
        with patch("backend.api.settings.set_notifications_enabled"):
            response = client.post("/api/settings/service/hinatazaka46/init")
        assert response.status_code == 200
        data = response.json()
        assert data["sync_enabled"] is True
        assert data["adaptive_sync_enabled"] is True
        assert data["last_sync"] is None
        assert data["blogs_full_backup"] is False

    @patch("backend.api.settings._store_update")
    def test_init_existing_service_preserves(self, mock_update):
        """Initializing an already-configured service does not overwrite."""
        existing_svc = {
            "sync_enabled": False,
            "adaptive_sync_enabled": False,
            "last_sync": "2025-06-01T00:00:00Z",
            "blogs_full_backup": True,
        }
        cfg = _default_config()
        cfg["services"] = {"hinatazaka46": existing_svc}

        async def _update(updater_fn):
            updater_fn(cfg)
            return cfg

        mock_update.side_effect = _update
        with patch("backend.api.settings.set_notifications_enabled"):
            response = client.post("/api/settings/service/hinatazaka46/init")
        assert response.status_code == 200
        data = response.json()
        # Should preserve the existing values, not reset to defaults
        assert data["sync_enabled"] is False
        assert data["blogs_full_backup"] is True
        assert data["last_sync"] == "2025-06-01T00:00:00Z"

    @patch("backend.api.settings._store_update")
    def test_init_creates_services_dict_if_missing(self, mock_update):
        """init creates the 'services' key when config has none."""
        cfg = _default_config()
        # No "services" key at all

        async def _update(updater_fn):
            updater_fn(cfg)
            return cfg

        mock_update.side_effect = _update
        with patch("backend.api.settings.set_notifications_enabled"):
            response = client.post("/api/settings/service/sakurazaka46/init")
        assert response.status_code == 200
        data = response.json()
        assert data["sync_enabled"] is True
        # Verify the config was mutated to include "services"
        assert "services" in cfg
        assert "sakurazaka46" in cfg["services"]

    def test_init_invalid_service(self):
        """Invalid service returns 400."""
        response = client.post("/api/settings/service/invalid_service/init")
        assert response.status_code == 400
        assert "invalid service" in response.json()["detail"].lower()


class TestSchedulerWake:
    """Changing a scheduling setting wakes the auto-sync scheduler (once)."""

    @staticmethod
    def _post(body, cfg=None):
        cfg = cfg or _default_config(
            auto_sync_enabled=True, sync_interval_minutes=15, adaptive_sync_enabled=True
        )
        with (
            _patch_store(load_return=cfg),
            patch("backend.api.settings.wake_scheduler") as wake,
        ):
            response = client.post("/api/settings", json=body)
        assert response.status_code == 200
        return wake

    @pytest.mark.parametrize(
        "body",
        [
            {"auto_sync_enabled": False},
            {"sync_interval_minutes": 30},
            {"adaptive_sync_enabled": False},
            {"auto_sync_enabled": False, "sync_interval_minutes": 30},
        ],
    )
    def test_changed_schedule_setting_wakes_the_scheduler(self, body):
        self._post(body).assert_called_once_with()

    @pytest.mark.parametrize(
        "body",
        [
            {},
            {"auto_sync_enabled": True},  # same value as stored
            {"sync_interval_minutes": 15},
            {"notifications_enabled": False},
            {"close_to_tray": False},
        ],
    )
    def test_unchanged_or_unrelated_settings_do_not_wake(self, body):
        self._post(body).assert_not_called()


class TestSettingsBounds:
    """report-hardening #54/#56 (audit 2026-11-13)."""

    @pytest.mark.parametrize("minutes", [0, 1441, 10**30])
    def test_an_interval_outside_one_minute_to_a_day_is_refused(self, minutes):
        with capture_logs() as logs:
            resp = client.post("/api/settings", json={"sync_interval_minutes": minutes})
        assert resp.status_code == 422
        assert {
            "event": "settings_rejected",
            "field": "sync_interval_minutes",
            "reason": "range",
            "log_level": "info",
        } in logs

    @pytest.mark.parametrize(
        "oshi",
        [
            {f"s{i}": [] for i in range(9)},
            {"hinatazaka46": [f"m{i}" for i in range(101)]},
            {"hinatazaka46": ["あ" * 65]},
            {"k" * 65: []},
        ],
    )
    def test_oversized_oshi_lists_are_refused(self, oshi):
        with capture_logs() as logs:
            resp = client.post("/api/settings", json={"oshi_members": oshi})
        assert resp.status_code == 422
        assert any(
            e["event"] == "settings_rejected" and e["field"] == "oshi_members"
            for e in logs
        )
        assert "あああ" not in repr(logs)

    def test_a_normal_oshi_list_is_accepted_by_the_model(self):
        from backend.api.settings import SettingsUpdate

        update = SettingsUpdate(
            oshi_members={"hinatazaka46": ["空野ひかり", "海辺しずく"]},
            sync_interval_minutes=1440,
        )
        assert update.sync_interval_minutes == 1440
