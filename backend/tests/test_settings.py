"""Tests for the settings API and the settings file it reads."""

import contextlib
import json
import pytest
import tempfile
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from structlog.testing import capture_logs

from backend.main import app
from backend.services import settings_store

client = TestClient(app)


@pytest.fixture
def temp_settings_file():
    """Create a temporary settings file for isolated testing."""
    with tempfile.NamedTemporaryFile(mode="w", suffix=".json", delete=False) as f:
        settings_path = Path(f.name)
    # Write empty initial config
    settings_path.write_text("{}")
    yield settings_path
    # Cleanup
    if settings_path.exists():
        settings_path.unlink()


@contextlib.contextmanager
def patch_settings_file(temp_path: Path):
    """Patch settings file path in both the API module and the centralized store."""
    with (
        patch("backend.api.settings.SETTINGS_FILE", temp_path),
        patch(
            "backend.services.settings_store.get_settings_path", return_value=temp_path
        ),
    ):
        yield


def test_a_file_with_the_old_per_service_settings_loads_and_keeps_them(
    temp_settings_file,
):
    """Nothing reads ``services`` any more, but settings saved before still hold it."""
    stored = {
        "is_configured": True,
        "output_dir": "D:/保存先🌸",
        "services": {
            "hinatazaka46": {
                "sync_enabled": False,
                "adaptive_sync_enabled": False,
                "last_sync": "2026-01-15T12:00:00Z",
                "blogs_full_backup": True,
            }
        },
    }
    temp_settings_file.write_text(
        json.dumps(stored, ensure_ascii=False), encoding="utf-8"
    )
    with patch_settings_file(temp_settings_file), capture_logs() as logs:
        loaded = client.get("/api/settings")
        saved = client.post("/api/settings", json={"notifications_hide_content": True})
        assert settings_store.set_aside_notice_pending() is False
    assert loaded.status_code == 200 and saved.status_code == 200
    assert loaded.json()["output_dir"] == "D:/保存先🌸"
    assert loaded.json()["is_configured"] is True
    # The old per-service switch never becomes the app-wide one.
    assert loaded.json()["blogs_full_backup"] is False
    assert not [e for e in logs if e["event"] == "settings_unreadable"]

    kept = json.loads(temp_settings_file.read_text(encoding="utf-8"))
    assert kept["services"] == stored["services"]
    assert kept["notifications_hide_content"] is True
