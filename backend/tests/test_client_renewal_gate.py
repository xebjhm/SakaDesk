"""A 401 on any client of a service renews once, inside the gate, and is saved.

pysaka's real ``Client`` runs against a stub of aiohttp's session (``FakeSession``)
and a stub server that rotates the session cookie on every renewal and refuses a
cookie it already replaced (the worst case: the real service's answer to a used
cookie is not known). No network, no keyring, no browser.
"""

import ast
import asyncio
import threading
import time
from http.cookies import SimpleCookie
from pathlib import Path
from unittest.mock import AsyncMock, patch

import aiohttp
import pytest
from fastapi import HTTPException
from pysaka import (
    ApiError,
    RateLimitedError,
    RefreshFailedError,
    SessionExpiredError,
)
from structlog.testing import capture_logs

from backend.api import chat_features, favorites, profile
from backend.services import (
    auth_service as auth_mod,
    background_tasks,
    refresh_gate,
    session_alert,
    session_store,
    sync_service,
)
from backend.services.auth_service import AuthService
from backend.tests.test_session_store import NOW, FakeTM, jwt

SVC = "hinatazaka46"
LIVE = jwt(NOW + 1800, "live")  # not expired by its own clock, refused by the server
EXPIRED = jwt(NOW - 1800, "expired")


class Server:
    """The service: one valid token and one valid cookie at a time."""

    def __init__(self) -> None:
        self.token = "none-yet"  # so the stored token is answered with 401
        self.cookie = "cookie-0"
        self.renewals = 0
        self.rejections = 0
        self.accepted: list[str] = []
        self.refuse_with: tuple[int, dict] | None = None
        self.refuse_every_token = False
        self.issued = asyncio.Event()  # a renewal rotated the cookie
        self.answer = asyncio.Event()  # lets that renewal's answer through
        self.answer.set()
        self.open_after_rejections: int | None = None

    async def handle(self, url, headers, cookies):
        if url.endswith("/update_token"):
            return await self._renew(cookies)
        if self.refuse_every_token or (
            headers.get("Authorization") != f"Bearer {self.token}"
        ):
            self.rejections += 1
            if self.rejections == self.open_after_rejections:
                self.answer.set()
            return FakeResponse(401, {})
        self.accepted.append(url)
        if url.endswith("/profile"):
            return FakeResponse(200, {"name": "花子🌸"})
        if url.endswith("/consecutive-subscription-day"):
            return FakeResponse(200, {"current": 12})
        if url.endswith("/groups"):
            return FakeResponse(
                200, [{"id": 1, "name": "月", "subscription": {"state": "active"}}]
            )
        return FakeResponse(200, {"messages": [], "letters": []})

    async def _renew(self, cookies):
        self.renewals += 1
        if self.refuse_with is not None:
            await self.answer.wait()
            return FakeResponse(*self.refuse_with)
        if cookies.get("session") != self.cookie:
            return FakeResponse(400, {"code": "invalid_parameter"})
        self.cookie = f"cookie-{self.renewals}"
        self.token = jwt(NOW + 3600 + self.renewals, f"renewed-{self.renewals}")
        answer = FakeResponse(200, {"access_token": self.token}, self.cookie)
        self.issued.set()
        await self.answer.wait()
        return answer


class FakeResponse:
    def __init__(self, status, body, session_cookie=None) -> None:
        self.status = status
        self.headers: dict[str, str] = {}
        self.cookies = SimpleCookie()
        if session_cookie is not None:
            self.cookies["session"] = session_cookie
        self._body = body

    async def json(self):
        return self._body


class _Request:
    def __init__(self, server, url, headers, cookies) -> None:
        self._args = (url, dict(headers or {}), dict(cookies or {}))
        self._server = server

    async def __aenter__(self):
        return await self._server.handle(*self._args)

    async def __aexit__(self, *exc):
        return False


def _fake_session(server):
    class FakeSession:
        def __init__(self, **_kw) -> None:
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def close(self) -> None:
            pass

        def get(self, url, *, headers=None, params=None):
            return _Request(server, url, headers, None)

        def post(self, url, *, headers=None, json=None, cookies=None):
            return _Request(server, url, headers, cookies)

        def delete(self, url, *, headers=None):
            return _Request(server, url, headers, None)

    return FakeSession


@pytest.fixture
def tm(monkeypatch) -> FakeTM:
    store = FakeTM()
    store.put(SVC, LIVE, cookies={"session": "cookie-0"})
    for module in (
        auth_mod,
        chat_features,
        favorites,
        profile,
        session_store,
        sync_service,
    ):
        monkeypatch.setattr(module, "get_token_manager", lambda: store)
    return store


@pytest.fixture
def world(monkeypatch, tmp_path, tm):
    """``build()`` (call it inside the test's loop) installs and returns the server."""
    for module in (auth_mod, chat_features, favorites, sync_service):
        monkeypatch.setattr(module, "is_test_mode", lambda: False)
    # A folder that does not exist: pysaka then never tries its headless browser.
    no_dir = tmp_path / "no-browser-profile"
    for module in (auth_mod, chat_features, favorites, profile, sync_service):
        monkeypatch.setattr(module, "get_session_dir", lambda: no_dir)
    monkeypatch.setattr(
        "pysaka.auth.BrowserAuth.refresh_token_headless", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(aiohttp, "TCPConnector", lambda **_kw: None)
    monkeypatch.setattr("backend.api.auth.auth_service", AuthService())
    monkeypatch.setattr(
        session_alert, "_load_settings", AsyncMock(return_value={"language": "en"})
    )
    monkeypatch.setattr(session_alert, "send_login_alert", AsyncMock(return_value=True))
    monkeypatch.setattr(
        session_alert.desktop_bridge, "set_tray_alert", lambda _on: None
    )
    monkeypatch.setattr(session_alert, "schedule_refresh", lambda: None)
    monkeypatch.setattr(favorites, "_update_local_favorite", lambda *_a: True)
    monkeypatch.setattr(favorites, "_record_favorite_log", AsyncMock())
    monkeypatch.setattr(profile, "_store_load", AsyncMock(return_value={}))
    monkeypatch.setattr(profile, "_store_update", AsyncMock())
    monkeypatch.setattr(
        "backend.services.settings_store.load_config",
        AsyncMock(return_value={"sync_read_to_phone": True}),
    )

    def build() -> Server:
        server = Server()
        monkeypatch.setattr(aiohttp, "ClientSession", _fake_session(server))
        return server

    return build


# --- the calls: each returns whether the request itself worked ---------------


async def _add_favorite() -> bool:
    return (await favorites.add_favorite(7, service=SVC)).success


async def _remove_favorite() -> bool:
    return (await favorites.remove_favorite(7, service=SVC)).success


async def _streak() -> bool:
    try:
        return (await chat_features.get_streak(1, service=SVC)).days == 12
    except HTTPException:
        return False


async def _letters() -> bool:
    try:
        return (await chat_features.get_letters(1, service=SVC)).total == 0
    except HTTPException:
        return False


async def _profile() -> bool:
    return (await profile.get_profile(SVC)).nickname == "花子🌸"


async def _mark_read() -> bool:
    req = chat_features.MarkRoomReadRemoteRequest(service=SVC, group_id=1)
    return bool((await chat_features.mark_room_read_remote(req))["ok"])


async def _running_sync() -> bool:
    session = aiohttp.ClientSession()
    client = await sync_service.SyncService(SVC)._authenticated_client(session)
    try:
        return len(await client.get_groups(session)) == 1
    except (SessionExpiredError, RefreshFailedError, ApiError):
        return False


async def _check_new_messages() -> bool:
    svc = sync_service.SyncService(SVC)
    member = {
        "group_id": 1,
        "member_id": 2,
        "member_name": "月丘 みのり",
        "last_sync_ts": "2026-12-01T00:00:00Z",
    }
    svc.load_metadata = AsyncMock(  # type: ignore[method-assign]
        return_value={
            "groups": {"1_2": member},
            "server_groups": {"1": {"is_active": True}},
        }
    )
    return await svc.check_new_messages() == []


CALLS = [
    _add_favorite,
    _remove_favorite,
    _streak,
    _letters,
    _profile,
    _mark_read,
    _running_sync,
    _check_new_messages,
]


async def _renewals_done() -> None:
    loop = asyncio.get_running_loop()
    tasks = [t for t in background_tasks._background_tasks if t.get_loop() is loop]
    await asyncio.gather(*tasks)


@pytest.mark.asyncio
@pytest.mark.parametrize("call", CALLS)
async def test_a_401_renews_once_in_the_gate_and_saves_the_new_pair(
    world, tm, monkeypatch, call
):
    server = world()
    gate_during_renewal: list[bool] = []
    real_renew = server._renew

    async def renew(cookies):
        gate_during_renewal.append(refresh_gate._lock_for(SVC).locked())
        return await real_renew(cookies)

    monkeypatch.setattr(server, "_renew", renew)

    assert await call() is True

    assert gate_during_renewal == [True]
    assert server.accepted  # the request was repeated with the new token
    assert tm.data[SVC]["access_token"] == server.token
    assert tm.data[SVC]["cookies"] == {"session": server.cookie}
    assert not refresh_gate._lock_for(SVC).locked()


@pytest.mark.asyncio
async def test_an_expired_token_is_renewed_the_same_way(world, tm):
    """The PC woke from sleep: the stored token is past its expiry."""
    server = world()
    tm.put(SVC, EXPIRED, cookies={"session": "cookie-0"})
    assert await _streak() is True
    assert server.renewals == 1
    assert tm.data[SVC]["access_token"] == server.token
    assert tm.data[SVC]["cookies"] == {"session": server.cookie}


@pytest.mark.asyncio
async def test_calls_refused_together_share_one_renewal(world, tm):
    server = world()
    session = aiohttp.ClientSession()
    client = await sync_service.SyncService(SVC)._authenticated_client(session)
    # The renewal is answered only once all three requests were refused.
    server.answer.clear()
    server.open_after_rejections = 3
    favorite, streak, groups = await asyncio.wait_for(
        asyncio.gather(_add_favorite(), _streak(), client.get_groups(session)), 10
    )
    assert favorite is True and streak is True and len(groups) == 1
    assert server.renewals == 1
    assert tm.data[SVC]["access_token"] == server.token
    assert tm.data[SVC]["cookies"] == {"session": server.cookie}


@pytest.mark.asyncio
@pytest.mark.parametrize("call", [c for c in CALLS if c is not _check_new_messages])
async def test_a_dead_session_is_reported_and_the_store_is_untouched(world, tm, call):
    server = world()
    server.refuse_with = (400, {"code": "invalid_parameter"})
    before = tm.load_session(SVC)

    assert await call() is False

    assert session_alert.mark_kind(SVC) == "expired"
    assert tm.data[SVC] == before
    assert tm.saves == [] and tm.deletes == []


@pytest.mark.asyncio
async def test_a_failed_renewal_starts_the_cooldown_and_blocks_the_next(world, tm):
    server = world()
    server.refuse_with = (503, {})
    before = tm.load_session(SVC)

    assert await _add_favorite() is False
    assert session_alert.mark_kind(SVC) is None  # one strike, as at launch
    assert session_alert.renew_block_reason(SVC) == "cooldown"

    assert await _streak() is False  # inside the cooldown: no second attempt
    assert server.renewals == 1
    assert tm.data[SVC] == before
    assert tm.saves == [] and tm.deletes == []


@pytest.mark.asyncio
@pytest.mark.parametrize("call", CALLS)
async def test_cancelling_the_call_keeps_the_credentials_already_issued(
    world, tm, call
):
    server = world()
    server.answer.clear()
    task = asyncio.ensure_future(call())
    await asyncio.wait_for(server.issued.wait(), 10)  # the old cookie is used up
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task

    server.answer.set()
    await asyncio.wait_for(_renewals_done(), 10)
    assert server.renewals == 1
    assert tm.data[SVC]["access_token"] == server.token
    assert tm.data[SVC]["cookies"] == {"session": server.cookie}


@pytest.mark.asyncio
async def test_a_long_sync_picks_up_what_the_timer_renewed(world, tm):
    """The sync's own cookie is used up by then: sending it would end the session."""
    from backend.api.auth import auth_service

    server = world()
    server.token = LIVE
    session = aiohttp.ClientSession()
    client = await sync_service.SyncService(SVC)._authenticated_client(session)

    timer = await auth_service.refresh_if_needed(SVC, threshold_minutes=60)
    assert timer["status"] == "refreshed"
    assert client.access_token == LIVE  # the sync still holds the old pair

    assert len(await client.get_groups(session)) == 1
    assert server.renewals == 1
    assert client.access_token == server.token
    assert client.cookies == {"session": server.cookie}
    assert session_alert.mark_kind(SVC) is None


@pytest.mark.asyncio
async def test_a_401_after_a_logout_neither_renews_nor_marks(world, tm):
    server = world()
    session = aiohttp.ClientSession()
    client = await sync_service.SyncService(SVC)._authenticated_client(session)
    session_store.delete(SVC, tm=tm)

    with pytest.raises(RefreshFailedError):
        await client.get_groups(session)

    assert server.renewals == 0
    assert SVC not in tm.data
    assert session_alert.mark_kind(SVC) is None


@pytest.mark.asyncio
async def test_a_cancelled_timer_renewal_saves_before_the_gate_opens(world):
    """The timer's request ends at once; its renewal keeps the gate until it saved."""
    world()
    svc = AuthService()
    writing, finish = threading.Event(), threading.Event()
    saved: list[str] = []

    def slow_save(service, client):
        writing.set()
        finish.wait(5)
        saved.append(service)
        return 3600.0

    svc._save_refreshed = slow_save  # type: ignore[method-assign]
    with patch.object(
        auth_mod.Client, "refresh_access_token", AsyncMock(return_value=True)
    ):
        task = asyncio.ensure_future(svc.refresh_if_needed(SVC, threshold_minutes=60))
        assert await asyncio.to_thread(writing.wait, 5)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        still_held = refresh_gate._lock_for(SVC).locked()
        finish.set()
        await asyncio.wait_for(_renewals_done(), 10)
    assert still_held
    assert saved == [SVC]


@pytest.mark.asyncio
async def test_a_cancelled_timer_request_does_not_start_the_grace(
    world, tm, monkeypatch
):
    """Quitting cancels the request first; only the later drain limits the renewal."""
    monkeypatch.setattr(refresh_gate, "RENEWAL_CANCEL_GRACE_SECONDS", 0.05)
    server = world()
    tm.put(SVC, EXPIRED, cookies={"session": "cookie-0"})
    server.answer.clear()
    request = asyncio.ensure_future(_timer())
    await asyncio.wait_for(server.issued.wait(), 10)
    request.cancel()
    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(request, 10)
    assert refresh_gate._lock_for(SVC).locked()

    server.answer.set()
    await asyncio.wait_for(_renewals_done(), 10)
    assert server.renewals == 1
    assert tm.data[SVC]["access_token"] == server.token
    assert tm.data[SVC]["cookies"] == {"session": server.cookie}
    assert not refresh_gate._lock_for(SVC).locked()


# --- the owner of the renewal is cancelled ------------------------------------


async def _start_sync_client():
    session = aiohttp.ClientSession()
    return await sync_service.SyncService(SVC)._authenticated_client(session)


async def _timer():
    from backend.api.auth import auth_service

    return await auth_service.refresh_if_needed(SVC)


async def _renewal_after_a_401():
    from backend.api.auth import auth_service

    return await auth_service._renew_and_report(SVC, EXPIRED)


async def _renewal_of_the_timer():
    from backend.api.auth import auth_service

    return await auth_service._refresh_when_due(SVC, 10)


OWNERS = [_start_sync_client, _renewal_of_the_timer, _renewal_after_a_401]


@pytest.mark.asyncio
@pytest.mark.parametrize("owner", OWNERS)
async def test_cancelling_the_owner_waits_for_the_answer_and_the_save(world, tm, owner):
    server = world()
    tm.put(SVC, EXPIRED, cookies={"session": "cookie-0"})
    server.answer.clear()
    task = asyncio.ensure_future(owner())
    await asyncio.wait_for(server.issued.wait(), 10)  # the old cookie is used up
    task.cancel()
    await asyncio.sleep(0)
    task.cancel()  # a second one does not cut it short either
    done, _ = await asyncio.wait({task}, timeout=0.05)
    assert not done and refresh_gate._lock_for(SVC).locked()

    server.answer.set()
    with capture_logs() as logs, pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(task, 10)

    assert server.renewals == 1
    assert tm.data[SVC]["access_token"] == server.token
    assert tm.data[SVC]["cookies"] == {"session": server.cookie}
    assert not refresh_gate._lock_for(SVC).locked()
    (line,) = [e for e in logs if e["event"] == "session_renew_cancelled"]
    assert line["outcome"] == "finished"


@pytest.mark.asyncio
@pytest.mark.parametrize("owner", OWNERS)
async def test_a_cancelled_renewal_without_an_answer_ends_at_the_bound(
    world, tm, monkeypatch, owner
):
    monkeypatch.setattr(refresh_gate, "RENEWAL_CANCEL_GRACE_SECONDS", 0.05)
    server = world()
    tm.put(SVC, EXPIRED, cookies={"session": "cookie-0"})
    server.answer.clear()
    task = asyncio.ensure_future(owner())
    await asyncio.wait_for(server.issued.wait(), 10)
    with capture_logs() as logs:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(task, 10)
    (line,) = [e for e in logs if e["event"] == "session_renew_cancelled"]
    assert line["outcome"] == "cut" and line["grace_s"] == 0.05
    assert not refresh_gate._lock_for(SVC).locked()
    assert not refresh_gate.running_renewals()
    assert tm.saves == [] and tm.deletes == []


@pytest.mark.asyncio
@pytest.mark.parametrize("owner", OWNERS)
async def test_a_write_that_outlasts_the_grace_is_logged_as_saved(
    world, tm, monkeypatch, owner
):
    monkeypatch.setattr(refresh_gate, "RENEWAL_CANCEL_GRACE_SECONDS", 0.0)
    server = world()
    tm.put(SVC, EXPIRED, cookies={"session": "cookie-0"})
    writing, finish = threading.Event(), threading.Event()
    real_save = session_store.save

    def slow_save(*args, **kwargs):
        writing.set()
        finish.wait(5)
        return real_save(*args, **kwargs)

    monkeypatch.setattr(session_store, "save", slow_save)
    task = asyncio.ensure_future(owner())
    assert await asyncio.to_thread(writing.wait, 5)
    with capture_logs() as logs:
        task.cancel()
        done, _ = await asyncio.wait({task}, timeout=0.05)
        finish.set()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(task, 10)
    assert not done
    (line,) = [e for e in logs if e["event"] == "session_renew_cancelled"]
    assert line["outcome"] == "finished_late"
    assert tm.data[SVC]["access_token"] == server.token
    assert tm.data[SVC]["cookies"] == {"session": server.cookie}


@pytest.mark.asyncio
@pytest.mark.parametrize("call", [_add_favorite, _timer])
async def test_quitting_during_a_renewal_waits_for_it(world, tm, call):
    """The renewal of a 401 and the timer's are tracked tasks the drain waits for."""
    server = world()
    tm.put(SVC, EXPIRED, cookies={"session": "cookie-0"})
    server.answer.clear()
    request = asyncio.ensure_future(call())
    await asyncio.wait_for(server.issued.wait(), 10)
    request.cancel()
    drain = asyncio.ensure_future(background_tasks.drain_background_tasks())
    done, _ = await asyncio.wait({drain}, timeout=0.05)
    assert not done

    server.answer.set()
    await asyncio.wait_for(drain, 10)
    assert tm.data[SVC]["access_token"] == server.token
    assert tm.data[SVC]["cookies"] == {"session": server.cookie}
    with pytest.raises(asyncio.CancelledError):
        await request


# --- the renewal could not be asked for (the coming SDK's ApiError) ------------

UNAVAILABLE = [ApiError("Server error 503", 503), RateLimitedError("429", 30.0)]


def _refresh_raises(monkeypatch, error):
    refresh = AsyncMock(side_effect=error)
    monkeypatch.setattr(auth_mod.Client, "refresh_access_token", refresh)
    return refresh


@pytest.mark.asyncio
@pytest.mark.parametrize("error", UNAVAILABLE)
async def test_a_sync_goes_on_with_a_token_that_is_still_valid(
    world, tm, monkeypatch, error
):
    server = world()
    soon = jwt(time.time() + 200, "soon")  # inside the sync's 300 s renewal window
    tm.put(SVC, soon)
    server.token = soon
    refresh = _refresh_raises(monkeypatch, error)

    with capture_logs() as logs:
        assert await _running_sync() is True

    refresh.assert_awaited_once()
    (line,) = [e for e in logs if e["event"] == "sync_start_renewal_unavailable"]
    assert line["token_valid"] is True and line["error_type"] == type(error).__name__
    assert tm.data[SVC]["access_token"] == soon
    assert tm.saves == [] and tm.deletes == []


@pytest.mark.asyncio
@pytest.mark.parametrize("error", UNAVAILABLE)
async def test_a_sync_with_an_expired_token_ends_as_a_passing_failure(
    world, tm, monkeypatch, error
):
    world()
    tm.put(SVC, EXPIRED)
    _refresh_raises(monkeypatch, error)

    with capture_logs() as logs, pytest.raises(ApiError):
        await _start_sync_client()

    (line,) = [e for e in logs if e["event"] == "sync_start_renewal_unavailable"]
    assert line["token_valid"] is False
    assert tm.data[SVC]["access_token"] == EXPIRED
    assert tm.saves == [] and tm.deletes == []


@pytest.mark.asyncio
@pytest.mark.parametrize("error", UNAVAILABLE)
async def test_a_401_in_a_sync_that_cannot_renew_now_counts_no_strike(
    world, tm, monkeypatch, error
):
    """Neither the failed attempt nor the one the cooldown skips says "sign in"."""
    world()
    session = aiohttp.ClientSession()
    client = await _start_sync_client()
    refresh = _refresh_raises(monkeypatch, error)

    for _ in range(2):
        with pytest.raises(ApiError):
            await client.get_groups(session)

    refresh.assert_awaited_once()
    assert session_alert.renew_block_reason(SVC) == "cooldown"
    assert session_alert._strikes == {}
    assert session_alert.mark_kind(SVC) is None


@pytest.mark.asyncio
async def test_the_timer_reports_a_passing_failure_without_a_strike(
    world, tm, monkeypatch
):
    world()
    tm.put(SVC, EXPIRED)
    _refresh_raises(monkeypatch, UNAVAILABLE[0])
    assert (await _timer())["status"] == "error"
    assert session_alert._strikes == {}
    assert session_alert.mark_kind(SVC) is None


# --- adopting, and refusals that are not a dead session ------------------------


async def _cooldown() -> None:
    session_alert.note_renew_failure(SVC)


async def _refresh_failed_mark() -> None:
    now = time.monotonic()
    gap = session_alert.REFRESH_FAILED_STRIKE_GAP_SECONDS
    await session_alert.report(SVC, "refresh_failed", now=now - gap)
    assert await session_alert.report(SVC, "refresh_failed", now=now)


@pytest.mark.asyncio
@pytest.mark.parametrize("block", [_cooldown, _refresh_failed_mark])
async def test_a_newer_stored_pair_is_adopted_while_renewals_are_blocked(
    world, tm, block
):
    server = world()
    session = aiohttp.ClientSession()
    client = await _start_sync_client()
    server.token = jwt(NOW + 3600, "newer")
    session_store.save(SVC, server.token, None, {"session": "newer"}, tm=tm)
    await block()

    assert len(await client.get_groups(session)) == 1
    assert server.renewals == 0
    assert client.cookies == {"session": "newer"}


@pytest.mark.asyncio
async def test_a_401_waits_for_a_renewal_whose_status_call_gave_up(world, tm):
    """The status call starts the cooldown when it stops waiting for its renewal."""
    server = world()
    server.answer.clear()
    server.open_after_rejections = 2
    first = asyncio.ensure_future(_add_favorite())
    await asyncio.wait_for(server.issued.wait(), 10)
    session_alert.note_renew_failure(SVC)

    assert await asyncio.wait_for(_streak(), 10) is True
    assert await first is True
    assert server.renewals == 1


@pytest.mark.asyncio
async def test_calls_refused_together_share_one_failed_renewal(world, tm):
    server = world()
    server.refuse_with = (503, {})
    server.answer.clear()
    server.open_after_rejections = 2
    results = await asyncio.wait_for(asyncio.gather(_add_favorite(), _streak()), 10)
    assert results == [False, False]
    assert server.renewals == 1
    assert session_alert.mark_kind(SVC) is None
    assert tm.saves == [] and tm.deletes == []


@pytest.mark.asyncio
async def test_an_endpoint_that_always_refuses_does_not_mark_the_service(world, tm):
    server = world()
    server.refuse_every_token = True
    assert await _streak() is False
    assert server.renewals == 1
    assert session_alert.mark_kind(SVC) is None
    assert tm.data[SVC]["access_token"] == server.token


@pytest.mark.asyncio
async def test_no_stored_cookie_ends_the_session_only_with_an_expired_token(world, tm):
    server = world()
    tm.put(SVC, LIVE, cookies={})
    assert await _streak() is False
    assert session_alert.mark_kind(SVC) is None

    session_alert._reset_for_tests()
    tm.put(SVC, EXPIRED, cookies={})
    assert await _streak() is False
    assert session_alert.mark_kind(SVC) == "expired"
    assert server.renewals == 0


@pytest.mark.asyncio
async def test_a_store_that_cannot_be_read_back_is_not_an_empty_group_list(
    world, tm, monkeypatch
):
    world()
    session = aiohttp.ClientSession()
    client = await _start_sync_client()
    monkeypatch.setattr(
        session_store, "aload", AsyncMock(side_effect=OSError("C:\\Users\\花子"))
    )
    with capture_logs() as logs, pytest.raises(ApiError):
        await client.get_groups(session)
    (line,) = [e for e in logs if e["event"] == "session_renew_client"]
    assert line["outcome"] == "store_unreadable" and line["error_type"] == "OSError"
    assert "花子" not in repr(logs)


# --- no new client may renew on its own ---------------------------------------

# (file, function) that build a client for a renewal made while holding the gate.
_RENEWS_IN_THE_GATE = {
    ("services/auth_service.py", "_refresh_then_save"),
    ("services/sync_service.py", "_authenticated_client"),
}


def _calls(node: ast.AST, name: str) -> bool:
    """Calls ``name(...)`` or ``pysaka.name(...)`` (also ``pysaka.client.name``)."""
    for n in ast.walk(node):
        if isinstance(n, ast.Call):
            called = ast.unparse(n.func)
            if called == name or (
                called.startswith("pysaka.") and called.endswith(f".{name}")
            ):
                return True
    return False


def _renames_client(tree: ast.AST) -> bool:
    """Imports pysaka's ``Client`` under another name, which would hide it here."""
    return any(
        isinstance(n, ast.ImportFrom)
        and (n.module or "").startswith("pysaka")
        and any(a.name == "Client" and a.asname for a in n.names)
        for n in ast.walk(tree)
    )


def test_every_client_is_bound_to_the_gate():
    """A function that builds pysaka's ``Client`` also calls ``renew_through_gate``."""
    backend = Path(__file__).resolve().parents[1]
    builders, unbound = set(), set()
    for folder in ("api", "services"):
        for path in sorted((backend / folder).rglob("*.py")):
            tree = ast.parse(path.read_text(encoding="utf-8"))
            assert not _renames_client(tree), path.name
            for fn in ast.walk(tree):
                if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    continue
                if not _calls(fn, "Client"):
                    continue
                where = (path.relative_to(backend).as_posix(), fn.name)
                builders.add(where)
                if not _calls(fn, "renew_through_gate"):
                    unbound.add(where)
    assert _RENEWS_IN_THE_GATE <= builders
    assert unbound <= _RENEWS_IN_THE_GATE
