"""Failure lines of the chat and favourite routes carry ids and a type, never text."""

import getpass
import json
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi import HTTPException
from structlog.testing import capture_logs

from backend.api import chat_features, favorites
from backend.services import desktop_runtime
from backend.version import APP_VERSION

SVC = "hinatazaka46"
PRIVATE = "C:\\Users\\花子\\日向坂46\\2 月丘 みのり\\messages.json"


def _nothing_private(logs) -> None:
    assert logs
    for private in ("花子", "月丘", "Users"):
        assert private not in repr(logs)


def _line(logs, event):
    (line,) = [e for e in logs if e["event"] == event]
    return line


def _client(monkeypatch, module, **methods):
    client, session = MagicMock(**methods), MagicMock(close=AsyncMock())
    monkeypatch.setattr(
        module, "_get_client_and_session", AsyncMock(return_value=(client, session))
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "module,call,method,event",
    [
        (favorites, "add_favorite", "add_favorite", "favorite_add_failed"),
        (favorites, "remove_favorite", "remove_favorite", "favorite_remove_failed"),
        (
            chat_features,
            "get_streak",
            "get_subscription_streak",
            "streak_fetch_failed",
        ),
    ],
)
async def test_a_failed_call_logs_its_type_only(
    monkeypatch, module, call, method, event
):
    _client(monkeypatch, module, **{method: AsyncMock(side_effect=OSError(PRIVATE))})
    with capture_logs() as logs:
        try:
            await getattr(module, call)(7, service=SVC)
        except HTTPException:
            pass
    line = _line(logs, event)
    assert line["error_type"] == "OSError" and line["service"] == SVC
    _nothing_private(logs)


@pytest.mark.asyncio
async def test_the_streak_answer_is_logged_by_its_keys(monkeypatch):
    answer = AsyncMock(return_value={"current": 12, "note": "花子"})
    _client(monkeypatch, chat_features, get_subscription_streak=answer)
    with capture_logs() as logs:
        await chat_features.get_streak(7, service=SVC)
    assert _line(logs, "streak_api_response")["keys"] == ["current", "note"]
    _nothing_private(logs)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "module,event",
    [(favorites, "favorite_client_failed"), (chat_features, "chat_client_failed")],
)
async def test_a_client_that_cannot_be_built_logs_its_type_only(
    monkeypatch, module, event
):
    monkeypatch.setattr(module, "is_test_mode", lambda: False)
    monkeypatch.setattr(module, "get_token_manager", lambda: None)
    monkeypatch.setattr(
        module.session_store, "aload", AsyncMock(side_effect=OSError(PRIVATE))
    )
    with capture_logs() as logs, pytest.raises(HTTPException):
        await module._get_client_and_session(SVC)
    assert _line(logs, event)["error_type"] == "OSError"
    _nothing_private(logs)


@pytest.mark.asyncio
async def test_a_failed_phone_read_logs_its_type_only(monkeypatch):
    monkeypatch.setattr(chat_features, "is_test_mode", lambda: False)
    monkeypatch.setattr(chat_features, "get_token_manager", lambda: None)
    monkeypatch.setattr(
        "backend.services.settings_store.load_config",
        AsyncMock(return_value={"sync_read_to_phone": True}),
    )
    monkeypatch.setattr(
        chat_features.session_store, "aload", AsyncMock(side_effect=OSError(PRIVATE))
    )
    req = chat_features.MarkRoomReadRemoteRequest(service=SVC, group_id=1)
    with capture_logs() as logs:
        assert await chat_features.mark_room_read_remote(req) == {"ok": False}
    line = _line(logs, "mark_room_read_remote failed")
    assert line["error_type"] == "OSError"
    _nothing_private(logs)


def test_a_member_file_that_cannot_be_updated_logs_no_path(tmp_path, monkeypatch):
    folder = tmp_path / "日向坂46" / "messages" / "1 月丘 みのり" / "2 月丘 みのり"
    folder.mkdir(parents=True)
    (folder / "messages.json").write_text(
        json.dumps({"messages": []}), encoding="utf-8"
    )
    monkeypatch.setattr(favorites, "_get_output_dir", lambda: tmp_path)
    monkeypatch.setattr(
        favorites, "get_messages_summary", MagicMock(side_effect=OSError(PRIVATE))
    )
    with capture_logs() as logs:
        assert favorites._update_local_favorite(7, True, SVC) is False
    line = _line(logs, "favorite_local_update_failed")
    assert line["error_type"] == "OSError" and line["message_id"] == 7
    _nothing_private(logs)


def test_start_up_line_names_versions_and_machine():
    with capture_logs() as logs:
        desktop_runtime.log_app_start_info()
    line = _line(logs, "app_start_info")
    values = {k: v for k, v in line.items() if k not in ("event", "log_level")}
    assert set(values) == {
        "app_version",
        "sdk_version",
        "os",
        "os_build",
        "locale",
        "ram_gb",
        "cpu_count",
        "frozen",
    }
    assert values["app_version"] == APP_VERSION and values["sdk_version"]
    for value in values.values():
        assert str(Path.home()) not in str(value)
        assert getpass.getuser() not in str(value)


def test_memory_is_reported_in_whole_gigabytes():
    def status(reference):
        reference._obj.ullTotalPhys = 16 * 2**30 - 5 * 2**20  # firmware keeps some
        return 1

    kernel32 = MagicMock(GlobalMemoryStatusEx=status)
    assert desktop_runtime.ram_gb(kernel32=kernel32) == 16
