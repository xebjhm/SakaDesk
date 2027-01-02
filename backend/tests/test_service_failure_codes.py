"""The routes that call a message service answer a failure with a stable code.

Never the exception's text, and never a value that looks like a real answer.
"""

import copy
import errno
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi.testclient import TestClient
from pysaka import (
    ApiError,
    Client,
    Group,
    RateLimitedError,
    RefreshFailedError,
    SessionExpiredError,
    StorageFullError,
)
from structlog.testing import capture_logs

from backend.api import chat_features, favorites, profile
from backend.main import app
from backend.services import session_store
from backend.services.sync_coordinator import failure_code
from backend.services.sync_service import MediaConnectionLost

http = TestClient(app)
SVC = "hinatazaka46"
PRIVATE = "https://example.invalid/x?token=秘密🌸"

FAILURES = [
    (ApiError(PRIVATE, 403), 502, "refused"),
    (ApiError(PRIVATE, 401), 502, "refused"),
    (ApiError(PRIVATE, 503), 503, "unavailable"),
    (ApiError(PRIVATE), 503, "unavailable"),
    (RateLimitedError(PRIVATE, 30), 429, "rate_limited"),
    (SessionExpiredError(PRIVATE), 401, "not_signed_in"),
    (RefreshFailedError(PRIVATE), 401, "not_signed_in"),
    (OSError(PRIVATE), 500, "failed"),
]


def _line(logs, event):
    (line,) = [e for e in logs if e["event"] == event]
    return line


def _use(monkeypatch, module, client):
    session = MagicMock(close=AsyncMock())
    monkeypatch.setattr(
        module, "_get_client_and_session", AsyncMock(return_value=(client, session))
    )
    return session


# --- streak -----------------------------------------------------------------


def _streak(monkeypatch, **answer):
    client = MagicMock(get_subscription_streak=AsyncMock(**answer))
    session = _use(monkeypatch, chat_features, client)
    with capture_logs() as logs:
        response = http.get(f"/api/chat/streak/40?service={SVC}")
    session.close.assert_awaited_once()
    return response, logs


@pytest.mark.parametrize("error,status,code", FAILURES)
def test_a_failed_streak_is_a_code_and_never_zero_days(
    monkeypatch, error, status, code
):
    response, logs = _streak(monkeypatch, side_effect=error)
    assert response.status_code == status
    assert response.json() == {"detail": code, "code": code}
    line = _line(logs, "streak_fetch_failed")
    assert (line["code"], line["group_id"]) == (code, 40)
    assert line["status"] == getattr(error, "status_code", None)
    assert "秘密" not in repr(logs)


def test_a_403_from_the_service_reaches_the_screen_as_refused(monkeypatch):
    """Through the SDK's own client: it raises where it used to answer None."""
    answer = MagicMock(status=403, headers={})
    request = MagicMock(
        __aenter__=AsyncMock(return_value=answer),
        __aexit__=AsyncMock(return_value=False),
    )
    session = MagicMock(close=AsyncMock(), get=MagicMock(return_value=request))
    client = Client(group=Group.HINATAZAKA46, access_token="token")
    monkeypatch.setattr(
        chat_features,
        "_get_client_and_session",
        AsyncMock(return_value=(client, session)),
    )
    response = http.get(f"/api/chat/streak/40?service={SVC}")
    assert response.status_code == 502
    assert response.json()["code"] == "refused"


@pytest.mark.parametrize(
    "answer",
    [
        {"note": "花子"},
        ["花子"],
        {},
        [],
        {"current": None},
        {"current": None, "consecutive_day": None},
        {"current": "花子"},
        {"current": "3"},
        {"current": True},
    ],
)
def test_a_streak_answer_without_a_count_is_not_zero_days(monkeypatch, answer):
    response, logs = _streak(monkeypatch, return_value=answer)
    assert response.status_code == 502
    assert response.json()["code"] == "unreadable"
    assert _line(logs, "streak_fetch_failed")["code"] == "unreadable"
    assert "花子" not in repr(logs)


@pytest.mark.parametrize(
    "answer,days",
    [
        ({"current": None, "consecutive_day": 12}, 12),
        ({"consecutive_day": 12}, 12),
        ({"current": 0, "consecutive_day": 12}, 12),
        ({"current": 12, "consecutive_day": 0}, 12),
        ({"current": 0}, 0),
        ({"current": None, "consecutive_day": 0}, 0),
    ],
)
def test_the_first_day_count_above_zero_is_taken_else_zero(monkeypatch, answer, days):
    response, _ = _streak(monkeypatch, return_value=answer)
    assert response.status_code == 200
    assert response.json()["days"] == days


def test_a_streak_of_zero_is_a_good_answer(monkeypatch):
    response, _ = _streak(monkeypatch, return_value={"current": 0})
    assert response.status_code == 200
    assert response.json()["days"] == 0


# The shape for a room that is not subscribed to at present: no "current" at all.
NO_CURRENT = {
    "current_start_at_date": "2001-02-03T04:05:06Z",
    "id": 7,
    "max": 34,
    "today": 0,
}


def test_an_answer_with_no_current_is_zero_days(monkeypatch):
    response, logs = _streak(monkeypatch, return_value=NO_CURRENT)
    assert response.status_code == 200
    assert response.json() == {"days": 0, "is_active": False, "start_date": None}
    line = _line(logs, "streak_none")
    assert line["log_level"] == "info"
    assert (line["service"], line["group_id"]) == (SVC, 40)
    assert line["reason"] == "no_current"
    assert not [e for e in logs if e["event"] == "streak_fetch_failed"]
    assert "2001-02-03" not in repr(logs)


@pytest.mark.parametrize(
    "answer",
    [
        {**NO_CURRENT, "current": None},
        {**NO_CURRENT, "consecutive_day": None},
        *(
            {key: value for key, value in NO_CURRENT.items() if key != missing}
            for missing in ("current_start_at_date", "max", "today")
        ),
    ],
)
def test_only_the_whole_no_current_shape_is_zero_days(monkeypatch, answer):
    response, logs = _streak(monkeypatch, return_value=answer)
    assert response.status_code == 502
    assert response.json()["code"] == "unreadable"
    assert _line(logs, "streak_fetch_failed")["log_level"] == "warning"


@pytest.mark.parametrize("field", ["current", "consecutive_day"])
def test_the_no_current_shape_with_a_count_keeps_its_start_date(monkeypatch, field):
    response, _ = _streak(monkeypatch, return_value={**NO_CURRENT, field: 12})
    assert response.status_code == 200
    assert response.json() == {
        "days": 12,
        "is_active": True,
        "start_date": NO_CURRENT["current_start_at_date"],
    }


def test_a_streak_the_service_does_not_know_is_logged_as_not_found(monkeypatch):
    response, logs = _streak(monkeypatch, return_value=None)
    assert response.status_code == 200
    assert response.json()["days"] == 0
    assert _line(logs, "streak_none")["reason"] == "not_found"


@pytest.mark.parametrize(
    "module,url,event",
    [
        (chat_features, f"/api/chat/streak/40?service={SVC}", "chat_client_skipped"),
        (favorites, f"/api/favorites/7?service={SVC}", "favorite_client_skipped"),
    ],
)
def test_without_a_sign_in_the_answer_is_a_code(monkeypatch, module, url, event):
    monkeypatch.setattr(module, "is_test_mode", lambda: False)
    monkeypatch.setattr(module, "get_token_manager", lambda: None)
    monkeypatch.setattr(module.session_store, "aload", AsyncMock(return_value=None))
    with capture_logs() as logs:
        response = http.request("GET" if module is chat_features else "POST", url)
    assert response.status_code == 401
    assert response.json()["code"] == "not_signed_in"
    assert _line(logs, event)["code"] == "not_signed_in"


# --- favourites ---------------------------------------------------------------


@pytest.mark.parametrize("method,was", [("POST", False), ("DELETE", True)])
@pytest.mark.parametrize("error,_status,code", FAILURES)
def test_a_failed_favourite_is_a_code_and_changes_nothing(
    monkeypatch, method, was, error, _status, code
):
    call = AsyncMock(side_effect=error)
    _use(monkeypatch, favorites, MagicMock(add_favorite=call, remove_favorite=call))
    local, log = MagicMock(), AsyncMock()
    monkeypatch.setattr(favorites, "_update_local_favorite", local)
    monkeypatch.setattr(favorites, "_record_favorite_log", log)
    with capture_logs() as logs:
        response = http.request(method, f"/api/favorites/7?service={SVC}")
    assert response.status_code == 200
    assert response.json() == {
        "success": False,
        "message_id": 7,
        "is_favorite": was,
        "error": code,
    }
    local.assert_not_called()
    log.assert_not_awaited()
    verb = "add" if method == "POST" else "remove"
    assert _line(logs, f"favorite_{verb}_failed")["code"] == code
    assert "秘密" not in repr(logs)


@pytest.mark.parametrize("method", ["POST", "DELETE"])
def test_a_message_the_service_does_not_know_is_not_found(monkeypatch, method):
    call = AsyncMock(return_value=False)
    _use(monkeypatch, favorites, MagicMock(add_favorite=call, remove_favorite=call))
    body = http.request(method, f"/api/favorites/7?service={SVC}").json()
    assert (body["success"], body["error"]) == (False, "not_found")


@pytest.mark.parametrize("method,now", [("POST", True), ("DELETE", False)])
def test_a_saved_favourite_stays_saved_when_the_archive_cannot_be_written(
    monkeypatch, method, now
):
    """The service holds the new state, so the star must show it."""
    call = AsyncMock(return_value=True)
    _use(monkeypatch, favorites, MagicMock(add_favorite=call, remove_favorite=call))
    monkeypatch.setattr(
        favorites, "_update_local_favorite", MagicMock(side_effect=OSError(PRIVATE))
    )
    monkeypatch.setattr(favorites, "_record_favorite_log", AsyncMock())
    with capture_logs() as logs:
        body = http.request(method, f"/api/favorites/7?service={SVC}").json()
    assert (body["success"], body["is_favorite"]) == (True, now)
    line = _line(logs, "favorite_local_update_failed")
    assert (line["error_type"], line["message_id"]) == ("OSError", 7)
    assert "秘密" not in repr(logs)


# --- profile ------------------------------------------------------------------


@pytest.fixture
def nicknames(monkeypatch):
    """The stored nicknames, behind the settings store's two calls."""
    config = {"user_nicknames": {SVC: "花子🌸", "sakurazaka46": "月子"}}

    async def update(updater):
        updater(config)
        return config

    monkeypatch.setattr(
        profile, "_store_load", AsyncMock(side_effect=lambda: copy.deepcopy(config))
    )
    monkeypatch.setattr(profile, "_store_update", update)
    monkeypatch.setattr(profile, "get_token_manager", lambda: None)
    monkeypatch.setattr(
        profile.session_store, "aload", AsyncMock(return_value={"access_token": "t"})
    )
    return config["user_nicknames"]


def _refresh(monkeypatch, **answer):
    client = MagicMock(get_profile=AsyncMock(**answer))
    monkeypatch.setattr(profile, "Client", MagicMock(return_value=client))
    with capture_logs() as logs:
        response = http.post(f"/api/profile/refresh?service={SVC}")
    assert response.status_code == 200
    assert "花子" not in repr(logs) and "秘密" not in repr(logs)
    return response.json(), logs


@pytest.mark.parametrize("error,_status,code", FAILURES)
def test_a_failed_refresh_is_a_code_and_keeps_the_nickname(
    monkeypatch, nicknames, error, _status, code
):
    body, logs = _refresh(monkeypatch, side_effect=error)
    assert body == {"nickname": None, "error": code}
    assert nicknames == {SVC: "花子🌸", "sakurazaka46": "月子"}
    assert _line(logs, "profile_fetch_failed")["code"] == code


def test_a_refresh_without_a_sign_in_keeps_the_nickname(monkeypatch, nicknames):
    monkeypatch.setattr(profile.session_store, "aload", AsyncMock(return_value=None))
    body, _ = _refresh(monkeypatch)
    assert body["error"] == "not_signed_in"
    assert nicknames[SVC] == "花子🌸"


@pytest.mark.parametrize("answer", [None, {}, {"id": 1}])
def test_an_answer_without_a_name_field_keeps_the_nickname(
    monkeypatch, nicknames, answer
):
    body, _ = _refresh(monkeypatch, return_value=answer)
    assert body["error"] == "no_name"
    assert nicknames[SVC] == "花子🌸"


def test_a_new_name_replaces_the_nickname(monkeypatch, nicknames):
    body, _ = _refresh(monkeypatch, return_value={"name": "新しい名前"})
    assert body == {"nickname": "新しい名前", "error": None}
    assert nicknames == {SVC: "新しい名前", "sakurazaka46": "月子"}


def test_an_empty_name_clears_only_this_nickname(monkeypatch, nicknames):
    body, _ = _refresh(monkeypatch, return_value={"name": ""})
    assert body == {"nickname": None, "error": "no_name"}
    assert nicknames == {"sakurazaka46": "月子"}


def test_an_unknown_service_is_a_code(monkeypatch):
    for response in (
        http.get("/api/profile?service=花"),
        http.post("/api/profile/refresh?service=花"),
    ):
        assert response.json() == {"nickname": None, "error": "unknown_service"}


# --- a credential store that cannot be opened -----------------------------------

STREAK = ("GET", f"/api/chat/streak/40?service={SVC}", None)
MARK_READ = (
    "POST",
    "/api/chat/mark-room-read-remote",
    {"service": SVC, "group_id": 40},
)
FAVORITE = ("POST", f"/api/favorites/7?service={SVC}", None)
PROFILE = ("POST", f"/api/profile/refresh?service={SVC}", None)


@pytest.fixture
def closed_store(monkeypatch):
    """Making the token manager fails in all three modules; the SDK client is a
    stand-in whose calls work. Gives that client's class."""

    def refuse():
        raise RuntimeError(PRIVATE)

    client = MagicMock(
        get_subscription_streak=AsyncMock(return_value={"current": 12}),
        mark_group_read=AsyncMock(return_value=True),
        add_favorite=AsyncMock(return_value=True),
        get_profile=AsyncMock(return_value={"name": "花子🌸"}),
    )
    client_class = MagicMock(return_value=client)
    for module in (chat_features, favorites, profile):
        monkeypatch.setattr(module, "get_token_manager", refuse)
        monkeypatch.setattr(module, "Client", client_class)
    for module in (chat_features, favorites):
        monkeypatch.setattr(module, "is_test_mode", lambda: False)
    monkeypatch.setattr(favorites, "_update_local_favorite", MagicMock())
    monkeypatch.setattr(favorites, "_record_favorite_log", AsyncMock())
    monkeypatch.setattr(profile, "_store_update", AsyncMock())
    monkeypatch.setattr(
        "backend.services.settings_store.load_config",
        AsyncMock(return_value={"sync_read_to_phone": True}),
    )
    client_class.refuse = refuse
    return client_class


@pytest.mark.parametrize(
    "route,field,value",
    [
        (STREAK, "days", 12),
        (MARK_READ, "ok", True),
        (FAVORITE, "success", True),
        (PROFILE, "nickname", "花子🌸"),
    ],
)
def test_a_sign_in_kept_in_memory_is_used_without_the_store(
    closed_store, route, field, value
):
    session_store.save(
        SVC, "kept-token", tm=session_store.open_store(closed_store.refuse)
    )
    method, url, body = route
    response = http.request(method, url, json=body)
    assert response.status_code == 200
    assert response.json()[field] == value
    assert closed_store.call_args.kwargs["access_token"] == "kept-token"


@pytest.mark.parametrize(
    "route,status,answer",
    [
        (STREAK, 500, {"detail": "failed", "code": "failed"}),
        (MARK_READ, 200, {"ok": False}),
        (FAVORITE, 500, {"detail": "failed", "code": "failed"}),
        (PROFILE, 200, {"nickname": None, "error": "failed"}),
    ],
)
def test_a_store_that_cannot_be_opened_is_not_a_lost_sign_in(
    closed_store, route, status, answer
):
    method, url, body = route
    with capture_logs() as logs:
        response = http.request(method, url, json=body)
    assert response.status_code == status
    assert response.json() == answer
    closed_store.assert_not_called()
    assert _line(logs, "credential_store_not_opened")["error_type"] == "RuntimeError"
    assert "not_signed_in" not in repr(logs) and "秘密" not in repr(logs)


# --- a full output drive ----------------------------------------------------------


def test_storage_full_error_maps_to_storage():
    assert failure_code(StorageFullError()) == "storage"
    # As pysaka raises it, and as a caller may wrap it.
    full = StorageFullError()
    full.__cause__ = OSError(errno.ENOSPC, "x")
    assert failure_code(full) == "storage"
    wrapped = RuntimeError("x")
    wrapped.__cause__ = StorageFullError()
    assert failure_code(wrapped) == "storage"


# --- a lost connection in the media phase ----------------------------------------


def test_a_lost_media_connection_maps_to_network():
    assert failure_code(MediaConnectionLost()) == "network"
    wrapped = RuntimeError("x")
    wrapped.__cause__ = MediaConnectionLost()
    assert failure_code(wrapped) == "network"
