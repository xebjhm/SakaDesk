"""POST /api/settings saves the translation target language with the other settings.

"Reset to defaults" is one request and one write: the settings and the cleared
target language are all stored, or none of them is.
"""

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.main import app
from backend.services import settings_store


@pytest.fixture
def settings_file(tmp_path, monkeypatch):
    path = tmp_path / "settings.json"
    path.write_text(
        json.dumps(
            {
                "output_dir": str(tmp_path / "データ"),
                "is_configured": True,
                "sync_interval_minutes": 5,
                "translation_provider": "gemini",
                "translation_model": "m1",
                "translation_target_language": "zh-TW",
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(settings_store, "get_settings_path", lambda: path)
    return path


def _saved(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def test_an_explicit_null_clears_it_together_with_the_other_fields(settings_file):
    response = TestClient(app).post(
        "/api/settings",
        json={"sync_interval_minutes": 15, "translation_target_language": None},
    )
    assert response.status_code == 200
    saved = _saved(settings_file)
    assert saved["sync_interval_minutes"] == 15
    assert saved["translation_target_language"] is None
    assert saved["translation_provider"] == "gemini"
    assert saved["translation_model"] == "m1"


def test_left_out_it_is_not_touched(settings_file):
    response = TestClient(app).post("/api/settings", json={"sync_interval_minutes": 15})
    assert response.status_code == 200
    assert _saved(settings_file)["translation_target_language"] == "zh-TW"


def test_a_refused_request_changes_neither_value(settings_file):
    response = TestClient(app).post(
        "/api/settings",
        json={"sync_interval_minutes": 0, "translation_target_language": None},
    )
    assert response.status_code == 422
    saved = _saved(settings_file)
    assert saved["sync_interval_minutes"] == 5
    assert saved["translation_target_language"] == "zh-TW"


def test_a_failed_write_changes_neither_value(settings_file, monkeypatch):
    def refuse(*_args, **_kwargs):
        raise PermissionError("refused")

    monkeypatch.setattr("os.replace", refuse)
    client = TestClient(app, raise_server_exceptions=False)
    response = client.post(
        "/api/settings",
        json={"sync_interval_minutes": 15, "translation_target_language": None},
    )
    assert response.status_code >= 500
    saved = _saved(settings_file)
    assert saved["sync_interval_minutes"] == 5
    assert saved["translation_target_language"] == "zh-TW"
