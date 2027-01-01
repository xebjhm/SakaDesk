from fastapi.testclient import TestClient
from backend.main import app

client = TestClient(app)


def test_get_status_returns_all_services():
    """GET /api/auth/status returns status for all services."""
    response = client.get("/api/auth/status")
    assert response.status_code == 200
    data = response.json()
    assert "services" in data
    assert "hinatazaka46" in data["services"]
    assert "nogizaka46" in data["services"]
    assert "sakurazaka46" in data["services"]


def test_login_requires_service_param():
    """POST /api/auth/login without service param returns 422."""
    response = client.post("/api/auth/login")
    assert response.status_code == 422


def test_refresh_requires_service_param():
    """POST /api/auth/refresh-if-needed without service param returns 422."""
    response = client.post("/api/auth/refresh-if-needed")
    assert response.status_code == 422


def test_logout_requires_service_param():
    """POST /api/auth/logout without service param returns 422."""
    response = client.post("/api/auth/logout")
    assert response.status_code == 422


def test_login_invalid_service_returns_400():
    """POST /api/auth/login with invalid service returns 400."""
    response = client.post("/api/auth/login?service=invalid_service")
    assert response.status_code == 400


def test_logout_invalid_service_returns_400():
    """POST /api/auth/logout with invalid service returns 400."""
    response = client.post("/api/auth/logout?service=invalid_service")
    assert response.status_code == 400


def test_refresh_invalid_service_returns_400():
    """POST /api/auth/refresh-if-needed with invalid service returns 400."""
    response = client.post("/api/auth/refresh-if-needed?service=invalid_service")
    assert response.status_code == 400


# ---------------------------------------------------------------------------
# POST /api/auth/login/cancel (loading UX L6). The browser login is always faked:
# a real login would end the live app's single session.
# ---------------------------------------------------------------------------

import asyncio  # noqa: E402
import contextlib  # noqa: E402
from unittest.mock import AsyncMock, MagicMock, patch  # noqa: E402

import httpx  # noqa: E402
import pytest  # noqa: E402
from structlog.testing import capture_logs  # noqa: E402

from backend.api import auth as auth_api  # noqa: E402
from backend.services import session_store  # noqa: E402
from backend.tests.test_session_store import (  # noqa: E402
    EMPTY_STORE,
    NEVER_SHOWN_BACK,
    NEW,
    OLD,
    AlwaysFailingWrites,
    FakeTM,
    never_shown_back,
    shown_back_late,
)


@pytest.fixture(autouse=True)
def _fresh_login_state():
    """The module-level AuthService is shared: never leak login state."""
    yield
    svc = auth_api.auth_service
    svc._cancelled.clear()
    svc._pending_cancels.clear()
    svc._finished_attempts.clear()
    svc._clear_active_login()


def _hanging_login(started: asyncio.Event):
    async def fake_login(**_kwargs):
        started.set()
        await asyncio.Event().wait()

    return fake_login


def _async_client() -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://testserver"
    )


def test_login_cancel_requires_service_param():
    assert client.post("/api/auth/login/cancel").status_code == 422


def test_login_cancel_invalid_service_returns_400():
    response = client.post("/api/auth/login/cancel?service=invalid_service")
    assert response.status_code == 400


def test_login_cancel_without_login_returns_false():
    response = client.post("/api/auth/login/cancel?service=hinatazaka46")
    assert response.status_code == 200
    assert response.json() == {"cancelled": False}


@pytest.mark.asyncio
async def test_login_cancel_during_login_answers_409_and_true():
    started = asyncio.Event()
    with patch("backend.services.auth_service.BrowserAuth") as mock_auth:
        mock_auth.login = AsyncMock(side_effect=_hanging_login(started))
        with patch.object(auth_api.auth_service, "_save_credentials") as save:
            async with _async_client() as ac:
                login = asyncio.create_task(
                    ac.post("/api/auth/login?service=hinatazaka46")
                )
                await asyncio.wait_for(started.wait(), timeout=2)
                cancel = await ac.post("/api/auth/login/cancel?service=hinatazaka46")
                login_response = await asyncio.wait_for(login, timeout=2)
    assert cancel.status_code == 200
    assert cancel.json() == {"cancelled": True}
    assert login_response.status_code == 409
    assert login_response.json() == {"detail": "login_cancelled"}
    save.assert_not_called()
    assert auth_api.auth_service._active_login_task is None
    assert not auth_api.auth_service._browser_lock.locked()


@pytest.mark.asyncio
async def test_login_cancel_after_success_keeps_credentials():
    tm = MagicMock()
    # The store reads back what was saved (session_store verifies it).
    tm.load_session.return_value = {"access_token": "fixture-token"}
    with patch("backend.services.auth_service.BrowserAuth") as mock_auth:
        mock_auth.login = AsyncMock(return_value={"access_token": "fixture-token"})
        with patch("backend.services.auth_service.get_token_manager", return_value=tm):
            async with _async_client() as ac:
                login = await ac.post("/api/auth/login?service=hinatazaka46")
                cancel = await ac.post("/api/auth/login/cancel?service=hinatazaka46")
    assert login.status_code == 200
    assert cancel.json() == {"cancelled": False}
    tm.save_session.assert_called_once()
    tm.delete_session.assert_not_called()


@pytest.mark.asyncio
async def test_login_shutdown_cancellation_still_propagates():
    """Without the user's Cancel (no marker), a cancellation, e.g. shutdown, is
    not turned into a 409: it propagates out of the route."""
    started = asyncio.Event()
    with patch("backend.services.auth_service.BrowserAuth") as mock_auth:
        mock_auth.login = AsyncMock(side_effect=_hanging_login(started))
        route = asyncio.create_task(auth_api.login("hinatazaka46", None))
        await asyncio.wait_for(started.wait(), timeout=2)
        route.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await route
    assert route.cancelled()
    assert auth_api.auth_service._active_login_task is None


# L6 fix round 1: early cancel over the API, shutdown during a cancel.


@pytest.mark.asyncio
async def test_login_cancel_before_login_arrives_answers_409_without_browser():
    with patch("backend.services.auth_service.BrowserAuth") as mock_auth:
        mock_auth.login = AsyncMock(return_value={"access_token": "fixture-token"})
        async with _async_client() as ac:
            cancel = await ac.post(
                "/api/auth/login/cancel?service=hinatazaka46&attempt=early-1"
            )
            login = await ac.post(
                "/api/auth/login?service=hinatazaka46&attempt=early-1"
            )
    assert cancel.json() == {"cancelled": True}
    assert login.status_code == 409
    assert login.json() == {"detail": "login_cancelled"}
    mock_auth.login.assert_not_called()


def test_login_attempt_must_be_a_code():
    response = client.post("/api/auth/login/cancel?service=hinatazaka46&attempt=a/b")
    assert response.status_code == 422


@pytest.mark.asyncio
async def test_shutdown_cancel_landing_with_the_users_cancel_still_propagates():
    """The user's cancel and a shutdown both request cancellation before it is
    delivered: the route must not swallow the shutdown as a 409."""
    started = asyncio.Event()
    svc = auth_api.auth_service
    with patch("backend.services.auth_service.BrowserAuth") as mock_auth:
        mock_auth.login = AsyncMock(side_effect=_hanging_login(started))
        route = asyncio.create_task(auth_api.login("hinatazaka46", None))
        await asyncio.wait_for(started.wait(), timeout=2)
        canceller = asyncio.create_task(svc.cancel_login("hinatazaka46"))
        await asyncio.sleep(0)  # the user's cancel is requested
        route.cancel()  # shutdown, before the first cancel is delivered
        with contextlib.suppress(asyncio.CancelledError):
            await route
        assert await canceller is True
    assert route.cancelled()
    assert "hinatazaka46" not in svc._cancelled


@pytest.mark.asyncio
async def test_users_cancel_during_shutdown_propagates():
    started = asyncio.Event()
    svc = auth_api.auth_service
    with patch("backend.services.auth_service.BrowserAuth") as mock_auth:
        mock_auth.login = AsyncMock(side_effect=_hanging_login(started))
        with patch("backend.api.auth.is_shutting_down", return_value=True):
            route = asyncio.create_task(auth_api.login("hinatazaka46", None))
            await asyncio.wait_for(started.wait(), timeout=2)
            assert await svc.cancel_login("hinatazaka46") is True
            with contextlib.suppress(asyncio.CancelledError):
                await route
    assert route.cancelled()


# ---------------------------------------------------------------------------
# POST /api/auth/login answers whether the credential store took the sign-in.
# The browser is faked and the store is a double from test_session_store.
# ---------------------------------------------------------------------------

SERVICE = "hinatazaka46"


def _store_away() -> AlwaysFailingWrites:
    """A store that can be neither read nor written."""
    tm = AlwaysFailingWrites()
    tm.failing = True
    tm.trouble[SERVICE] = "unavailable"
    return tm


def _no_manager():
    raise RuntimeError("C:\\Users\\花子")


async def _sign_in_over_the_api(
    get_manager, service: str = SERVICE, token: str = "fixture-token"
):
    with patch("backend.services.auth_service.BrowserAuth") as mock_auth:
        mock_auth.login = AsyncMock(return_value={"access_token": token})
        with patch("backend.services.auth_service.get_token_manager", get_manager):
            async with _async_client() as ac:
                return await ac.post(f"/api/auth/login?service={service}")


def _not_stored_lines(logs) -> list[dict]:
    return [e for e in logs if e["event"] == "login_not_stored"]


def _not_stored_line(reason: str) -> dict:
    """The whole line: the service id and a reason code, nothing else."""
    return {
        "event": "login_not_stored",
        "log_level": "warning",
        "service": SERVICE,
        "reason": reason,
    }


@pytest.mark.asyncio
async def test_login_answers_stored_when_the_store_took_the_sign_in():
    tm = FakeTM()
    with capture_logs() as logs:
        response = await _sign_in_over_the_api(lambda: tm)
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "service": SERVICE, "stored": True}
    assert tm.data[SERVICE]["access_token"] == "fixture-token"
    assert _not_stored_lines(logs) == []


@pytest.mark.asyncio
@pytest.mark.parametrize("opens", [True, False])
async def test_login_answers_not_stored_when_only_memory_holds_the_sign_in(opens):
    tm = _store_away()
    with capture_logs() as logs:
        response = await _sign_in_over_the_api((lambda: tm) if opens else _no_manager)
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "service": SERVICE, "stored": False}
    assert _not_stored_lines(logs) == [_not_stored_line("not_written")]
    assert "fixture-token" not in str(logs) and "花子" not in str(logs)


@pytest.mark.asyncio
@pytest.mark.parametrize("ending", [*NEVER_SHOWN_BACK, EMPTY_STORE])
async def test_login_answers_not_stored_when_the_store_never_showed_it_back(ending):
    tm = never_shown_back(ending, SERVICE)
    with capture_logs() as logs:
        response = await _sign_in_over_the_api(lambda: tm, token=NEW)
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "service": SERVICE, "stored": False}
    assert _not_stored_lines(logs) == [_not_stored_line("not_confirmed")]
    assert not [e for e in logs if e["event"] == "Credentials saved to TokenManager"]
    assert NEW not in str(logs)
    # The sign-in works in this run: an older stored one is corrected, not used,
    # and a store that stayed empty does not sign the person out.
    before = None if ending == EMPTY_STORE else OLD
    assert (tm.data.get(SERVICE) or {}).get("access_token") == before
    loaded = session_store.load(SERVICE, tm=tm)
    assert loaded is not None and loaded["access_token"] == NEW


def _before_the_route_asks(act):
    """Run ``act`` where another thread can get in: after the login saved the
    sign-in and before the route asks whether it is stored."""
    real = auth_api.auth_service.login_with_browser

    async def login(service, attempt=None):
        done = await real(service, attempt)
        act()
        return done

    return patch.object(auth_api.auth_service, "login_with_browser", login)


@pytest.mark.asyncio
async def test_login_answers_not_stored_when_the_sign_in_is_gone_before_it_asks():
    tm = FakeTM()
    with _before_the_route_asks(lambda: session_store.delete(SERVICE, tm=tm)):
        with capture_logs() as logs:
            response = await _sign_in_over_the_api(lambda: tm)
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "service": SERVICE, "stored": False}
    # Stored when the login asked, removed before the route did.
    assert [e for e in logs if e["event"] == "Credentials saved to TokenManager"]
    assert SERVICE not in tm.data


@pytest.mark.asyncio
async def test_login_answers_not_stored_after_a_read_of_a_store_that_stayed_empty():
    tm = never_shown_back(EMPTY_STORE, SERVICE)
    with _before_the_route_asks(lambda: session_store.load(SERVICE, tm=tm)):
        with capture_logs() as logs:
            response = await _sign_in_over_the_api(lambda: tm, token=NEW)
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "service": SERVICE, "stored": False}
    assert _not_stored_lines(logs) == [_not_stored_line("not_confirmed")]
    assert NEW not in str(logs)
    # Still held: the next read gives this run's session; nothing was written for it.
    loaded = session_store.load(SERVICE, tm=tm)
    assert loaded is not None and loaded["access_token"] == NEW
    assert SERVICE not in tm.data


def _answered_lines(logs) -> list[dict]:
    """The route's own line for an answer that is not "stored"."""
    return [e for e in logs if e["event"] == "login_answered_not_stored"]


@pytest.mark.asyncio
async def test_login_answers_stored_once_a_read_showed_the_sign_in_back():
    """Both read-backs of the save fail in passing; the next read shows it."""
    tm = shown_back_late(SERVICE)
    # The store read that a status check makes, before the route asks.
    with _before_the_route_asks(lambda: session_store.load(SERVICE, tm=tm)):
        with capture_logs() as logs:
            response = await _sign_in_over_the_api(lambda: tm, token=NEW)
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "service": SERVICE, "stored": True}
    # Not confirmed when the login asked; shown back before the route did.
    assert _not_stored_lines(logs) == [_not_stored_line("not_confirmed")]
    assert _answered_lines(logs) == []
    assert tm.data[SERVICE]["access_token"] == NEW


@pytest.mark.asyncio
@pytest.mark.parametrize("reason", ["not_written", "not_confirmed", "not_held", None])
async def test_login_logs_the_reason_of_an_answer_that_is_not_stored(reason):
    """One line of the route's own, under the id the store keeps the session under."""
    if reason == "not_written":
        tm = _store_away()
    elif reason == "not_confirmed":
        tm = never_shown_back(EMPTY_STORE, SERVICE)
    else:
        tm = FakeTM()

    def before_it_asks() -> None:
        if reason == "not_held":
            session_store.delete(SERVICE, tm=tm)

    with _before_the_route_asks(before_it_asks):
        with capture_logs() as logs:
            response = await _sign_in_over_the_api(lambda: tm, "Hinatazaka46")
    assert response.json()["stored"] is (reason is None)
    expected = {
        "event": "login_answered_not_stored",
        "log_level": "warning",
        "service": SERVICE,
        "reason": reason,
    }
    assert _answered_lines(logs) == ([] if reason is None else [expected])
    if reason == "not_held":
        # The login had logged it as saved: only the route's line tells it apart.
        assert _not_stored_lines(logs) == []
    assert "fixture-token" not in str(logs)


@pytest.mark.asyncio
async def test_login_answers_stored_when_the_second_save_was_shown_back():
    tm = FakeTM()
    tm.put(SERVICE, OLD)
    tm.drop_saves[SERVICE] = 1
    with capture_logs() as logs:
        response = await _sign_in_over_the_api(lambda: tm, token=NEW)
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "service": SERVICE, "stored": True}
    assert tm.data[SERVICE]["access_token"] == NEW
    assert _not_stored_lines(logs) == []
    assert [e for e in logs if e["event"] == "Credentials saved to TokenManager"]


@pytest.mark.asyncio
async def test_login_reads_the_store_under_the_id_the_sign_in_was_kept_under():
    """A service id is accepted in any case; the store keeps it in lower case."""
    tm = _store_away()
    response = await _sign_in_over_the_api(lambda: tm, "Hinatazaka46")
    assert response.status_code == 200
    assert response.json() == {
        "status": "ok",
        "service": "Hinatazaka46",
        "stored": False,
    }


@pytest.mark.asyncio
async def test_login_finds_a_stored_sign_in_under_the_id_it_was_kept_under():
    """Asked under the id as it was given, nothing would be remembered."""
    tm = FakeTM()
    response = await _sign_in_over_the_api(lambda: tm, "Hinatazaka46")
    assert response.status_code == 200
    assert response.json()["stored"] is True


@pytest.mark.asyncio
async def test_login_answers_401_when_a_store_that_can_be_read_refuses_the_sign_in():
    tm = AlwaysFailingWrites()
    tm.failing = True
    with capture_logs() as logs:
        response = await _sign_in_over_the_api(lambda: tm)
    assert response.status_code == 401
    assert response.json() == {"detail": "Login failed", "code": "login_failed"}
    assert _not_stored_lines(logs) == []


# ---------------------------------------------------------------------------
# The Chrome check before login, and why a login failed.
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("state", [True, False, None])
def test_browser_endpoint_reports_each_state(state):
    with patch.object(auth_api, "chrome_installed", return_value=state):
        response = client.get("/api/auth/browser")
    assert response.status_code == 200
    assert response.json() == {"chrome": state}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("reason", "code"),
    [
        ("closed", "login_closed"),
        ("timeout", "login_timeout"),
        ("offline", "login_offline"),
        ("error", "login_failed"),
        (None, "login_failed"),
    ],
)
async def test_login_answers_with_the_reason(reason, code):
    async def fake_login(**kwargs):
        if reason is not None:
            kwargs["on_failure"](reason)
        return None

    with patch("backend.services.auth_service.BrowserAuth") as mock_auth:
        mock_auth.login = AsyncMock(side_effect=fake_login)
        with capture_logs() as logs:
            async with _async_client() as ac:
                response = await ac.post(f"/api/auth/login?service={SERVICE}")
    assert response.status_code == 401
    assert response.json() == {"detail": "Login failed", "code": code}
    assert [e for e in logs if e["event"] == "browser_login_failed"] == [
        {
            "event": "browser_login_failed",
            "log_level": "warning",
            "service": SERVICE,
            "code": code,
        }
    ]
    # Read once by the route: nothing is left for a later login.
    assert SERVICE not in auth_api.auth_service._login_failures


@pytest.mark.asyncio
async def test_login_that_raises_answers_login_failed():
    with patch("backend.services.auth_service.BrowserAuth") as mock_auth:
        mock_auth.login = AsyncMock(side_effect=RuntimeError("C:\\Users\\花子"))
        with capture_logs() as logs:
            async with _async_client() as ac:
                response = await ac.post(f"/api/auth/login?service={SERVICE}")
    assert response.status_code == 401
    assert response.json() == {"detail": "Login failed", "code": "login_failed"}
    (line,) = [e for e in logs if e["event"] == "Login error"]
    assert line["code"] == "login_failed"
    assert "花子" not in str(logs)
