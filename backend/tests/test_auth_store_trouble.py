"""A credential store that cannot be reached never reads as signed out and leaves
the way to sign in open; the log says whether a sign-in was stored, kept for this
run or refused; a rate-limited renewal waits as long as it was asked to; a new
sign-in forgets the nickname of the account before it; the lines that repeat while
the store is away are limited.

The token manager is ``FakeTM`` (a dict): no network, no browser, no real store.
"""

import time
from unittest.mock import AsyncMock

import pytest
from pysaka import ApiError, RateLimitedError
from structlog.testing import capture_logs

from backend.services import auth_service as auth_mod
from backend.services import session_alert, session_store, settings_store
from backend.services.auth_service import AuthService
from backend.services.log_throttle import LogThrottle
from backend.services.memories import notify_scheduler
from backend.tests.test_log_throttle import FakeClock
from backend.tests.test_session_store import (
    EMPTY_STORE,
    NEVER_SHOWN_BACK,
    NOW,
    OLD,
    AlwaysFailingWrites,
    FakeTM,
    jwt,
    never_shown_back,
    shown_back_late,
)

SVC = "hinatazaka46"
LIVE = jwt(NOW + 3600, "live")
EXPIRED = jwt(NOW - 1800, "expired")
# ``token_expired`` without ``session_expired``: "will be tried again".
UNAVAILABLE = {"authenticated": False, "token_expired": True, "store_unavailable": True}


@pytest.fixture
def tm(monkeypatch) -> FakeTM:
    store = FakeTM()
    monkeypatch.setattr(auth_mod, "get_token_manager", lambda: store)
    monkeypatch.setattr(auth_mod, "is_test_mode", lambda: False)
    monkeypatch.setattr(
        notify_scheduler,
        "read_selected_services",
        AsyncMock(return_value=frozenset({SVC})),
    )
    return store


@pytest.fixture
def svc(tm, tmp_path, monkeypatch) -> AuthService:
    monkeypatch.setattr(auth_mod, "get_session_dir", lambda: tmp_path / "none")
    return AuthService()


@pytest.mark.asyncio
async def test_an_unreachable_store_is_not_signed_out_and_heals(tm, svc):
    tm.put(SVC, LIVE)
    tm.trouble[SVC] = "unavailable"
    with capture_logs() as logs:
        status = await svc.get_status(SVC)
    assert status == UNAVAILABLE
    assert "auth_status_unverified" in [e["event"] for e in logs]
    assert LIVE not in str(logs)
    assert session_alert.mark_kind(SVC) is None and session_alert._strikes == {}

    del tm.trouble[SVC]
    assert (await svc.get_status(SVC))["authenticated"] is True


@pytest.mark.asyncio
async def test_the_remembered_session_stays_signed_in_while_the_store_is_away(tm, svc):
    session_store.save(SVC, LIVE, None, {"session": "c"}, tm=tm)
    tm.trouble[SVC] = "unavailable"
    assert (await svc.get_status(SVC))["authenticated"] is True
    assert (await svc.refresh_if_needed(SVC))["status"] == "valid"


@pytest.mark.asyncio
async def test_the_timer_does_not_say_no_token_while_the_store_is_away(tm, svc):
    tm.put(SVC, LIVE)
    tm.trouble[SVC] = "unavailable"
    assert (await svc.refresh_if_needed(SVC))["status"] == "error"


@pytest.mark.asyncio
async def test_a_damaged_entry_means_sign_in_again(tm, svc):
    tm.put(SVC, LIVE)
    tm.trouble[SVC] = "unreadable"
    assert await svc.get_status(SVC) == {"authenticated": False}
    assert (await svc.refresh_if_needed(SVC))["status"] == "no_token"
    assert tm.deletes == []


def _no_manager():
    raise RuntimeError("C:\\Users\\花子")


@pytest.mark.asyncio
@pytest.mark.parametrize("signed_in", [True, False])
async def test_a_store_that_is_not_ready_at_the_start_is_read_again(
    tm, svc, monkeypatch, signed_in
):
    if signed_in:
        tm.put(SVC, LIVE)
    answers = [_no_manager, lambda: tm]

    def get_manager():
        return (answers.pop(0) if len(answers) > 1 else answers[0])()

    monkeypatch.setattr(auth_mod, "get_token_manager", get_manager)
    status = await svc.get_status(SVC)
    assert status["authenticated"] is signed_in
    assert "store_unavailable" not in status and "token_expired" not in status


@pytest.mark.asyncio
async def test_a_store_that_never_opens_says_so_every_time(tm, svc, monkeypatch):
    monkeypatch.setattr(auth_mod, "get_token_manager", _no_manager)
    with capture_logs() as logs:
        for _ in range(3):
            assert await svc.get_status(SVC) == UNAVAILABLE
    assert "花子" not in str(logs)
    assert session_alert.mark_kind(SVC) is None


@pytest.mark.asyncio
@pytest.mark.parametrize("opens", [True, False])
async def test_a_sign_in_while_the_store_is_away_works_for_this_run(
    svc, monkeypatch, opens
):
    tm = AlwaysFailingWrites()
    tm.failing = True
    tm.trouble[SVC] = "unavailable"
    monkeypatch.setattr(
        auth_mod, "get_token_manager", (lambda: tm) if opens else _no_manager
    )
    assert await svc.get_status(SVC) == UNAVAILABLE
    creds = {"access_token": LIVE, "cookies": {"session": "c"}}
    monkeypatch.setattr(auth_mod.BrowserAuth, "login", AsyncMock(return_value=creds))

    assert await svc.login_with_browser(SVC) is True
    assert (await svc.get_status(SVC))["authenticated"] is True
    assert (await svc.refresh_if_needed(SVC))["status"] == "valid"

    tm.failing = False
    del tm.trouble[SVC]
    monkeypatch.setattr(auth_mod, "get_token_manager", lambda: tm)
    assert (await svc.refresh_if_needed(SVC))["status"] == "valid"
    assert tm.data[SVC]["access_token"] == LIVE  # stored once the store is back


# --- what the log says of a sign-in: stored, kept for this run, or refused ----------

SAVED = "Credentials saved to TokenManager"
SIGNED_IN = "Login successful"
NOT_STORED = "login_not_stored"


def _sign_in_lines(logs) -> list[dict]:
    return [e for e in logs if e["event"] in (SAVED, SIGNED_IN, NOT_STORED)]


@pytest.mark.asyncio
async def test_a_stored_sign_in_is_logged_as_saved(tm, svc, monkeypatch):
    _browser_signs_in(monkeypatch)
    with capture_logs() as logs:
        assert await svc.login_with_browser(SVC) is True
    assert tm.data[SVC]["access_token"] == LIVE
    assert _sign_in_lines(logs) == [
        {"event": SAVED, "log_level": "info", "service": SVC},
        {"event": SIGNED_IN, "log_level": "info", "service": SVC},
    ]
    assert session_store.is_unwritten(SVC) is False


@pytest.mark.asyncio
@pytest.mark.parametrize("opens", [True, False])
async def test_a_sign_in_the_store_did_not_take_is_not_logged_as_saved(
    svc, monkeypatch, opens
):
    tm = AlwaysFailingWrites()
    tm.failing = True
    tm.trouble[SVC] = "unavailable"
    monkeypatch.setattr(
        auth_mod, "get_token_manager", (lambda: tm) if opens else _no_manager
    )
    _browser_signs_in(monkeypatch)
    with capture_logs() as logs:
        assert await svc.login_with_browser(SVC) is True
    assert _sign_in_lines(logs) == [
        {
            "event": NOT_STORED,
            "log_level": "warning",
            "service": SVC,
            "reason": "not_written",
        },
        {"event": SIGNED_IN, "log_level": "info", "service": SVC},
    ]
    assert not [e["event"] for e in logs if "saved" in e["event"].lower()]
    assert LIVE not in str(logs) and "花子" not in str(logs)
    assert session_store.is_unwritten(SVC) is True


def _stored_token(tm):
    return (tm.data.get(SVC) or {}).get("access_token")


@pytest.mark.asyncio
@pytest.mark.parametrize("ending", [*NEVER_SHOWN_BACK, EMPTY_STORE])
async def test_a_sign_in_the_store_never_showed_back_is_not_logged_as_saved(
    svc, monkeypatch, ending
):
    tm = never_shown_back(ending, SVC)
    monkeypatch.setattr(auth_mod, "get_token_manager", lambda: tm)
    _browser_signs_in(monkeypatch)
    with capture_logs() as logs:
        assert await svc.login_with_browser(SVC) is True
    assert _sign_in_lines(logs) == [
        {
            "event": NOT_STORED,
            "log_level": "warning",
            "service": SVC,
            "reason": "not_confirmed",
        },
        {"event": SIGNED_IN, "log_level": "info", "service": SVC},
    ]
    assert not [e["event"] for e in logs if "saved" in e["event"].lower()]
    assert LIVE not in str(logs)
    assert session_store.not_stored_reason(SVC) == "not_confirmed"
    assert session_store.is_unwritten(SVC) is False
    empty = ending == EMPTY_STORE
    assert _stored_token(tm) == (None if empty else OLD)

    # The sign-in works in this run: an older stored one is corrected, not used,
    # and a store that stayed empty does not sign the person out.
    assert (await svc.get_status(SVC))["authenticated"] is True
    assert _stored_token(tm) == (None if empty else LIVE)
    assert session_store.not_stored_reason(SVC) == ("not_confirmed" if empty else None)


def _not_stored(reason: str) -> dict:
    return {
        "event": NOT_STORED,
        "log_level": "warning",
        "service": SVC,
        "reason": reason,
    }


def _between_the_save_and_the_question(monkeypatch, svc: AuthService, act) -> None:
    """Run ``act`` once where another thread can get in: after the save of the
    sign-in returned and before ``_save_credentials`` asks whether it is stored."""
    real = svc._invalidate_session_cache
    waiting = [act]

    def invalidate(group_value=None):
        if waiting:
            waiting.pop()()
        real(group_value)

    monkeypatch.setattr(svc, "_invalidate_session_cache", invalidate)


@pytest.mark.asyncio
async def test_a_sign_in_removed_before_the_question_is_not_logged_as_saved(
    tm, svc, monkeypatch
):
    _browser_signs_in(monkeypatch)
    _between_the_save_and_the_question(
        monkeypatch, svc, lambda: session_store.delete(SVC, tm=tm)
    )
    with capture_logs() as logs:
        assert await svc.login_with_browser(SVC) is True
    assert _sign_in_lines(logs) == [
        _not_stored("not_held"),
        {"event": SIGNED_IN, "log_level": "info", "service": SVC},
    ]
    assert not [e["event"] for e in logs if "saved" in e["event"].lower()]
    assert session_store.not_stored_reason(SVC) == "not_held"
    assert (await svc.get_status(SVC))["authenticated"] is False


@pytest.mark.asyncio
async def test_a_read_of_the_empty_store_before_the_question_keeps_the_sign_in(
    svc, monkeypatch
):
    tm = never_shown_back(EMPTY_STORE, SVC)
    monkeypatch.setattr(auth_mod, "get_token_manager", lambda: tm)
    _browser_signs_in(monkeypatch)
    _between_the_save_and_the_question(
        monkeypatch, svc, lambda: session_store.load(SVC, tm=tm)
    )
    with capture_logs() as logs:
        assert await svc.login_with_browser(SVC) is True
    assert _sign_in_lines(logs) == [
        _not_stored("not_confirmed"),
        {"event": SIGNED_IN, "log_level": "info", "service": SVC},
    ]
    kept = _lines(logs, "credential_store_missing_kept")
    assert [(e["service"], e["reason"]) for e in kept] == [(SVC, "not_confirmed")]
    assert LIVE not in str(logs)
    # A status read after the login: signed in, and nothing was written for it.
    assert (await svc.get_status(SVC))["authenticated"] is True
    assert session_store.not_stored_reason(SVC) == "not_confirmed"
    assert SVC not in tm.data


@pytest.mark.asyncio
async def test_a_status_read_that_shows_the_sign_in_back_confirms_it(svc, monkeypatch):
    tm = shown_back_late(SVC)
    monkeypatch.setattr(auth_mod, "get_token_manager", lambda: tm)
    _browser_signs_in(monkeypatch)
    with capture_logs() as logs:
        assert await svc.login_with_browser(SVC) is True
        assert session_store.not_stored_reason(SVC) == "not_confirmed"
        assert (await svc.get_status(SVC))["authenticated"] is True
    assert _sign_in_lines(logs) == [
        _not_stored("not_confirmed"),
        {"event": SIGNED_IN, "log_level": "info", "service": SVC},
    ]
    assert _lines(logs, "credential_store_confirmed") == [
        {"event": "credential_store_confirmed", "log_level": "info", "service": SVC}
    ]
    assert session_store.not_stored_reason(SVC) is None
    assert LIVE not in str(logs)


@pytest.mark.asyncio
async def test_a_sign_in_shown_back_at_the_second_save_is_logged_as_saved(
    tm, svc, monkeypatch
):
    tm.put(SVC, OLD)
    tm.drop_saves[SVC] = 1
    _browser_signs_in(monkeypatch)
    with capture_logs() as logs:
        assert await svc.login_with_browser(SVC) is True
    assert tm.data[SVC]["access_token"] == LIVE
    assert _sign_in_lines(logs) == [
        {"event": SAVED, "log_level": "info", "service": SVC},
        {"event": SIGNED_IN, "log_level": "info", "service": SVC},
    ]


@pytest.mark.asyncio
async def test_a_sign_in_the_store_refuses_is_logged_as_failed(svc, monkeypatch):
    tm = AlwaysFailingWrites()  # it can be read, and refuses the write
    tm.failing = True
    monkeypatch.setattr(auth_mod, "get_token_manager", lambda: tm)
    _browser_signs_in(monkeypatch)
    with capture_logs() as logs:
        assert await svc.login_with_browser(SVC) is False
    assert _lines(logs, "Failed to save credentials") == [
        {
            "event": "Failed to save credentials",
            "log_level": "error",
            "service": SVC,
            "error_type": "OSError",
        }
    ]
    assert _sign_in_lines(logs) == []
    assert session_store.is_unwritten(SVC) is False
    assert (await svc.get_status(SVC))["authenticated"] is False


# --- the lines that repeat while the store is away -------------------------------


def _lines(logs, event):
    return [e for e in logs if e["event"] == event]


@pytest.fixture
def outage_clock(monkeypatch) -> FakeClock:
    """The module's throttle with its own numbers, on a fake clock."""
    clock = FakeClock()
    real = auth_mod._store_outage_logs
    assert (real.limit, real.window_s) == (8, 600.0)
    monkeypatch.setattr(
        auth_mod,
        "_store_outage_logs",
        LogThrottle(limit=real.limit, window_s=real.window_s, clock=clock),
    )
    return clock


async def _renew_again(svc: AuthService) -> str:
    """One more renewal try, with the cooldown of the one before it over."""
    session_alert._reset_for_tests()
    return await svc.renew_expired(SVC)


@pytest.mark.asyncio
async def test_unverified_status_lines_stop_at_the_limit_and_the_answer_stays(
    tm, svc, outage_clock
):
    tm.trouble[SVC] = "unavailable"
    with capture_logs() as logs:
        for _ in range(11):
            assert await svc.get_status(SVC) == UNAVAILABLE
    line = {
        "event": "auth_status_unverified",
        "log_level": "warning",
        "service": SVC,
        "reason": "unavailable",
        "error_type": "StoreError",
    }
    assert _lines(logs, "auth_status_unverified") == [line] * 8
    assert _lines(logs, "log_throttled") == []

    outage_clock.now += 599.0
    with capture_logs() as logs:
        assert await svc.get_status(SVC) == UNAVAILABLE
    assert _lines(logs, "auth_status_unverified") == []

    outage_clock.now += 1.0
    with capture_logs() as logs:
        assert await svc.get_status(SVC) == UNAVAILABLE
    names = ("log_throttled", "auth_status_unverified")
    assert [e for e in logs if e["event"] in names] == [
        {
            "event": "log_throttled",
            "log_level": "warning",
            "event_name": "auth_status_unverified",
            "suppressed": 4,
        },
        line,
    ]


@pytest.mark.asyncio
async def test_renewals_that_cannot_read_the_store_stop_logging_at_the_limit(
    tm, svc, outage_clock
):
    tm.trouble[SVC] = "unavailable"
    with capture_logs() as logs:
        for _ in range(10):
            assert await _renew_again(svc) == "error"
    line = {
        "event": "session_renew_error",
        "log_level": "warning",
        "service": SVC,
        "error_type": "CredentialStoreError",
    }
    assert _lines(logs, "session_renew_error") == [line] * 8

    outage_clock.now += 600.0
    with capture_logs() as logs:
        assert await _renew_again(svc) == "error"
    assert _lines(logs, "session_renew_error") == [line]
    (summary,) = _lines(logs, "log_throttled")
    assert summary["event_name"] == "session_renew_error"
    assert summary["suppressed"] == 2


@pytest.mark.asyncio
async def test_a_renewal_that_failed_for_another_reason_is_logged_every_time(
    tm, svc, monkeypatch, outage_clock
):
    monkeypatch.setattr(
        auth_mod.Client,
        "refresh_access_token",
        AsyncMock(side_effect=ApiError("Server error 503", 503)),
    )
    tm.trouble[SVC] = "unavailable"
    for _ in range(9):  # the store-outage lines are used up
        assert await _renew_again(svc) == "error"
    del tm.trouble[SVC]
    tm.put(SVC, EXPIRED)
    with capture_logs() as logs:
        for _ in range(12):
            assert await _renew_again(svc) == "error"
    assert (
        _lines(logs, "session_renew_error")
        == [
            {
                "event": "session_renew_error",
                "log_level": "warning",
                "service": SVC,
                "error_type": "ApiError",
            }
        ]
        * 12
    )
    assert _lines(logs, "log_throttled") == []


@pytest.mark.asyncio
@pytest.mark.parametrize("status_first", [True, False])
async def test_one_store_outage_line_at_its_limit_does_not_silence_the_other(
    tm, svc, outage_clock, status_first
):
    tm.trouble[SVC] = "unavailable"

    def read_status() -> None:
        assert svc._get_service_auth_status(SVC) == UNAVAILABLE

    with capture_logs() as logs:
        if status_first:
            for _ in range(9):
                read_status()
            assert await _renew_again(svc) == "error"
        else:
            for _ in range(9):
                assert await _renew_again(svc) == "error"
            read_status()
    assert len(_lines(logs, "auth_status_unverified")) == (8 if status_first else 1)
    assert len(_lines(logs, "session_renew_error")) == (1 if status_first else 8)


@pytest.mark.asyncio
async def test_all_services_share_one_budget_of_unverified_status_lines(
    tm, svc, monkeypatch, outage_clock
):
    services = ["hinatazaka46", "nogizaka46", "sakurazaka46", "yodel"]
    monkeypatch.setattr(  # nothing selected: a status check reads every service
        notify_scheduler,
        "read_selected_services",
        AsyncMock(return_value=frozenset()),
    )
    for service in services:
        tm.trouble[service] = "unavailable"
    everything_away = {"services": {service: UNAVAILABLE for service in services}}

    with capture_logs() as logs:
        for _ in range(2):
            assert await svc.get_status() == everything_away
    named = [e["service"] for e in _lines(logs, "auth_status_unverified")]
    assert sorted(named) == sorted(services * 2)

    with capture_logs() as logs:
        assert await svc.get_status() == everything_away
    assert _lines(logs, "auth_status_unverified") == []


# --- the nickname of the account before ----------------------------------------


@pytest.fixture
def nicknames(monkeypatch) -> dict:
    config = {"user_nicknames": {SVC: "花子", "yodel": "月"}}

    async def update(updater):
        updater(config)
        return config

    monkeypatch.setattr(settings_store, "load_config", AsyncMock(return_value=config))
    monkeypatch.setattr(settings_store, "update_config", update)
    return config["user_nicknames"]


def _browser_signs_in(monkeypatch) -> None:
    monkeypatch.setattr(
        auth_mod.BrowserAuth, "login", AsyncMock(return_value={"access_token": LIVE})
    )


@pytest.mark.asyncio
async def test_a_new_sign_in_forgets_only_its_own_nickname(
    tm, svc, nicknames, monkeypatch
):
    _browser_signs_in(monkeypatch)
    with capture_logs() as logs:
        assert await svc.login_with_browser(SVC) is True
    assert nicknames == {"yodel": "月"}
    assert "花子" not in str(logs)


@pytest.mark.asyncio
async def test_a_sign_in_that_failed_keeps_the_nickname(
    tm, svc, nicknames, monkeypatch
):
    monkeypatch.setattr(auth_mod.BrowserAuth, "login", AsyncMock(return_value=None))
    assert await svc.login_with_browser(SVC) is False
    assert nicknames[SVC] == "花子"


@pytest.mark.asyncio
@pytest.mark.parametrize("works", [True, False])
async def test_a_renewal_keeps_the_nickname(tm, svc, nicknames, monkeypatch, works):
    tm.put(SVC, EXPIRED)

    async def refresh(client, session):
        if not works:
            raise ApiError("Server error 503", 503)
        client.access_token = LIVE
        return True

    monkeypatch.setattr(auth_mod.Client, "refresh_access_token", refresh)
    assert await svc.renew_expired(SVC) == ("ok" if works else "error")
    assert nicknames[SVC] == "花子"


@pytest.mark.asyncio
async def test_settings_that_cannot_be_written_do_not_fail_the_sign_in(
    tm, svc, nicknames, monkeypatch
):
    monkeypatch.setattr(
        settings_store, "update_config", AsyncMock(side_effect=OSError("C:\\花子"))
    )
    _browser_signs_in(monkeypatch)
    with capture_logs() as logs:
        assert await svc.login_with_browser(SVC) is True
    (line,) = [e for e in logs if e["event"] == "profile_nickname_clear_failed"]
    assert line["error_type"] == "OSError" and "花子" not in str(logs)


# --- a renewal the service answered with 429 -----------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["renew_expired", "refresh_if_needed"])
@pytest.mark.parametrize(
    ("error", "wait"),
    [
        (RateLimitedError("429", 300.0), 300.0),
        (RateLimitedError("429", 5.0), 60.0),
        (RateLimitedError("429"), 60.0),
        (RateLimitedError("429", 86400.0), 900.0),
        (ApiError("Server error 503", 503), 60.0),
    ],
)
async def test_the_next_renewal_waits_as_long_as_the_service_asked(
    tm, svc, monkeypatch, path, error, wait
):
    tm.put(SVC, EXPIRED)
    monkeypatch.setattr(
        auth_mod.Client, "refresh_access_token", AsyncMock(side_effect=error)
    )
    before = time.monotonic()
    await getattr(svc, path)(SVC)
    after = time.monotonic()
    reason = session_alert.renew_block_reason
    assert reason(SVC, now=before + wait - 1) == "cooldown"
    assert reason(SVC, now=after + wait + 1) is None


@pytest.mark.asyncio
async def test_a_marked_group_waits_its_slow_retry_and_the_extra_time(
    tm, svc, monkeypatch
):
    tm.put(SVC, EXPIRED)
    now = time.monotonic()
    first = now - 2 * session_alert.MARKED_RETRY_SECONDS
    monkeypatch.setattr(session_alert, "send_login_alert", AsyncMock(return_value=True))
    monkeypatch.setattr(session_alert, "_load_settings", AsyncMock(return_value={}))
    monkeypatch.setattr(
        session_alert.desktop_bridge, "set_tray_alert", lambda _on: None
    )
    monkeypatch.setattr(session_alert, "schedule_refresh", lambda: None)
    await session_alert.report(SVC, "refresh_failed", now=first)
    later = first + session_alert.REFRESH_FAILED_STRIKE_GAP_SECONDS
    assert await session_alert.report(SVC, "refresh_failed", now=later)
    assert session_alert.may_renew(SVC)  # the slow retry is due
    monkeypatch.setattr(
        auth_mod.Client,
        "refresh_access_token",
        AsyncMock(side_effect=RateLimitedError("429", 300.0)),
    )

    before = time.monotonic()
    assert await svc.renew_expired(SVC) == "error"
    after = time.monotonic()
    wait = session_alert.MARKED_RETRY_SECONDS + 300.0 - 60.0
    reason = session_alert.renew_block_reason
    assert reason(SVC, now=before + wait - 1) == "marked_retry_wait"
    assert reason(SVC, now=after + wait + 1) is None
    assert session_alert.mark_kind(SVC) == "refresh_failed"
