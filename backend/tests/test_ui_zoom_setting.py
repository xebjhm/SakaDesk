"""Interface zoom (``ui_zoom``): stored, validated, served and handed to the window."""

from __future__ import annotations

import json

import pytest
from structlog.testing import capture_logs

from backend.services import app_state, desktop_bridge, settings_store


@pytest.fixture
def zoom_env(tmp_path, monkeypatch):
    monkeypatch.setenv("SAKADESK_DATA_DIR", str(tmp_path))
    app_state.set_db_path(tmp_path / "app_state.db")
    app_state.init_db()
    applied: list[int] = []
    desktop_bridge.set_ui_zoom_handler(applied.append)
    yield tmp_path, applied
    desktop_bridge.set_ui_zoom_handler(None)


def test_default_and_steps():
    assert settings_store._SETTINGS_DEFAULTS["ui_zoom"] == 100
    assert settings_store.UI_ZOOM_STEPS == (80, 90, 100, 110, 125, 150)


@pytest.mark.parametrize("value", [80, 90, 100, 110, 125, 150])
def test_resolve_accepts_every_step(value):
    assert settings_store.resolve_ui_zoom(value) == value


@pytest.mark.parametrize("value", [95, 0, 300, "125", 1.25, True, None, [125]])
def test_resolve_falls_back_with_a_breadcrumb(value):
    settings_store.reset_ui_zoom_warnings_for_tests()
    with capture_logs() as logs:
        assert settings_store.resolve_ui_zoom(value) == 100
    ev = [e for e in logs if e["event"] == "ui_zoom_invalid"]
    assert ev == [
        {
            "event": "ui_zoom_invalid",
            "value_type": type(value).__name__,
            "fallback": 100,
            "log_level": "warning",
        }
    ]


def test_resolve_warns_once_per_value():
    settings_store.reset_ui_zoom_warnings_for_tests()
    with capture_logs() as logs:
        settings_store.resolve_ui_zoom(95)
        settings_store.resolve_ui_zoom(95)
    assert len([e for e in logs if e["event"] == "ui_zoom_invalid"]) == 1


def test_get_serves_the_default(client, zoom_env):
    assert client.get("/api/settings").json()["ui_zoom"] == 100


def test_get_serves_a_hand_edited_value_as_the_default(client, zoom_env):
    tmp_path, _ = zoom_env
    (tmp_path / "settings.json").write_text(
        json.dumps({"ui_zoom": 333}), encoding="utf-8"
    )
    assert client.get("/api/settings").json()["ui_zoom"] == 100


def test_post_persists_and_applies_to_the_window(client, zoom_env):
    tmp_path, applied = zoom_env
    r = client.post("/api/settings", json={"ui_zoom": 125})
    assert r.status_code == 200
    assert r.json()["ui_zoom"] == 125
    saved = json.loads((tmp_path / "settings.json").read_text(encoding="utf-8"))
    assert saved["ui_zoom"] == 125
    assert applied == [125]


@pytest.mark.parametrize("value", [95, 0, 300, True, "125", 1.25])
def test_post_off_step_is_422_and_changes_nothing(client, zoom_env, value):
    tmp_path, applied = zoom_env
    with capture_logs() as logs:
        r = client.post("/api/settings", json={"ui_zoom": value})
    assert r.status_code == 422
    assert applied == []
    assert not (tmp_path / "settings.json").exists() or "ui_zoom" not in json.loads(
        (tmp_path / "settings.json").read_text(encoding="utf-8")
    )
    assert any(
        e["event"] == "settings_rejected" and e["field"] == "ui_zoom" for e in logs
    )


def test_post_without_zoom_leaves_the_window_alone(client, zoom_env):
    _, applied = zoom_env
    client.post("/api/settings", json={"close_to_tray": False})
    assert applied == []


class TestBridge:
    def test_without_a_window_it_logs_once(self):
        desktop_bridge.set_ui_zoom_handler(None)
        with capture_logs() as logs:
            desktop_bridge.set_ui_zoom(125)
            desktop_bridge.set_ui_zoom(150)
        assert [e for e in logs if e["event"] == "ui_zoom_unhandled"] == [
            {"event": "ui_zoom_unhandled", "reason": "no_handler", "log_level": "info"}
        ]

    def test_a_failing_handler_never_raises(self):
        def boom(_percent: int) -> None:
            raise RuntimeError("gone")

        desktop_bridge.set_ui_zoom_handler(boom)
        try:
            with capture_logs() as logs:
                desktop_bridge.set_ui_zoom(125)
            assert {
                "event": "ui_zoom_failed",
                "error_type": "RuntimeError",
                "log_level": "warning",
            } in logs
        finally:
            desktop_bridge.set_ui_zoom_handler(None)
