"""Breadcrumbs of the sync service's session reads and writes carry codes only.

A credential-store (keyring) error's text can hold what the store was asked
for; the lines that log such an error carry its type, never its text.
"""

from __future__ import annotations

from unittest.mock import AsyncMock, patch

import pytest
from structlog.testing import capture_logs

from backend.services import sync_service as ss
from backend.services.sync_service import SyncService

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
