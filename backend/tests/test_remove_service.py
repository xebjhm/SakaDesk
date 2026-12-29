"""Removing a service: its sync stops, its sign-in goes, its files stay.

No browser, no network, no real credential store: the token manager is a dict
and the browser profile a temp folder.
"""

import copy
import sqlite3
from contextlib import closing
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient
from pysaka.credentials import CredentialStoreError
from structlog.testing import capture_logs

from backend.api import auth as auth_api
from backend.main import app
from backend.services import (
    auth_service,
    auto_sync_scheduler,
    blog_service,
    refresh_gate,
    session_store,
    sync_coordinator,
)
from backend.services.auth_service import (
    AuthService,
    ChromeNotFoundError,
)
from backend.services.memories import notify_scheduler

H = "hinatazaka46"
N = "nogizaka46"
S = "sakurazaka46"
Y = "yodel"


class FakeTM:
    def __init__(self, *services: str) -> None:
        self.data = {
            s: {"access_token": f"token-{s}", "cookies": {"session": "c"}}
            for s in services
        }
        self.delete_error: Exception | None = None  # what a strict delete raises
        self.on_delete = lambda service: None

    def load_session(self, group):
        return copy.deepcopy(self.data.get(group))

    def delete_session(self, group):
        self.on_delete(group)
        self.data.pop(group, None)

    def load_session_strict(self, group):
        return self.load_session(group)

    def delete_session_strict(self, group):
        self.on_delete(group)
        if self.delete_error is not None:
            raise self.delete_error
        return self.data.pop(group, None) is not None


class FakeCoordinator:
    def __init__(self) -> None:
        self.calls: list[str] = []
        self.blogs = MagicMock()

    async def cancel_service(self, service: str) -> str:
        self.calls.append(service)
        return "cancelled"


@pytest.fixture
def world(tmp_path, monkeypatch):
    """(service, token manager factory, coordinator, profile folder)."""
    monkeypatch.setattr(auth_service, "is_test_mode", lambda: False)
    coordinator = FakeCoordinator()
    monkeypatch.setattr(sync_coordinator, "get_coordinator", lambda: coordinator)
    monkeypatch.setattr(
        blog_service, "get_blog_backup_manager", lambda: coordinator.blogs
    )
    profile = tmp_path / "auth_data"
    network = profile / "Default" / "Network"
    network.mkdir(parents=True)
    with closing(sqlite3.connect(network / "Cookies")) as c, c:
        c.execute("CREATE TABLE cookies (host_key TEXT)")
        c.executemany(
            "INSERT INTO cookies VALUES (?)",
            [
                ("message.hinatazaka46.com",),
                (".message.hinatazaka46.com",),
                ("message.sakurazaka46.com",),
                (".accounts.example",),
            ],
        )
    monkeypatch.setattr(auth_service, "get_session_dir", lambda: profile)
    svc = AuthService()

    def signed_in(*services: str) -> FakeTM:
        tm = FakeTM(*services)
        monkeypatch.setattr(auth_service, "get_token_manager", lambda: tm)
        return tm

    return svc, signed_in, coordinator, profile


def _hosts(profile) -> list[str]:
    path = profile / "Default" / "Network" / "Cookies"
    with closing(sqlite3.connect(path)) as c:
        return sorted(r[0] for r in c.execute("SELECT host_key FROM cookies"))


@pytest.mark.asyncio
async def test_remove_stops_the_sync_before_and_after_deleting_the_sign_in(world):
    svc, signed_in, coordinator, _ = world
    tm = signed_in(H, S)
    cancelled_before: list[int] = []
    tm.on_delete = lambda service: cancelled_before.append(len(coordinator.calls))
    with capture_logs() as logs:
        assert await svc.remove_service(H) is True
    assert cancelled_before == [1]
    assert coordinator.calls == [H, H]  # one that started meanwhile goes too
    coordinator.blogs.stop.assert_called_once_with([H])
    assert set(tm.data) == {S}
    assert (await svc.get_status(H))["authenticated"] is False
    (line,) = [e for e in logs if e["event"] == "service_remove"]
    assert line["outcome"] == "removed"


@pytest.mark.asyncio
async def test_remove_clears_only_its_own_cookies_while_another_is_signed_in(world):
    svc, signed_in, _, profile = world
    signed_in(H, S)
    await svc.remove_service(H)
    assert _hosts(profile) == [".accounts.example", "message.sakurazaka46.com"]


@pytest.mark.asyncio
async def test_remove_never_empties_the_profile_another_group_may_need(world):
    """S signed in through the profile; its stored entry cannot be read now, which
    pysaka reports like "no entry"."""
    svc, signed_in, _, profile = world
    signed_in(H)
    await svc.remove_service(H)
    assert _hosts(profile) == [".accounts.example", "message.sakurazaka46.com"]


@pytest.mark.asyncio
async def test_a_renewal_that_outlasts_the_gate_makes_the_removal_fail(
    world, monkeypatch
):
    """Nothing is deleted behind the renewal's back; it stores its result, and
    the removal works once it is over."""
    svc, signed_in, coordinator, profile = world
    tm = signed_in(H)
    tm.save_session = lambda group, token, refresh=None, cookies=None: tm.data.update(
        {group: {"access_token": token, "refresh_token": refresh, "cookies": cookies}}
    )
    monkeypatch.setattr(refresh_gate, "GATE_WAIT_SECONDS", 0.01)
    async with refresh_gate.hold(H):
        with capture_logs() as logs:
            assert await svc.remove_service(H) is False
        assert set(tm.data) == {H}
        session_store.save(H, "renewed", None, {"session": "c2"}, tm=tm)
    assert tm.data[H]["access_token"] == "renewed"
    assert len(_hosts(profile)) == 4
    coordinator.blogs.stop.assert_not_called()
    (line,) = [e for e in logs if e["event"] == "service_remove"]
    assert line["outcome"] == "renewal_running"

    assert await svc.remove_service(H) is True
    session_store.save(H, "late", None, {"session": "c3"}, tm=tm)
    assert tm.data == {}


@pytest.mark.asyncio
async def test_remove_leaves_the_profile_alone_while_a_login_window_uses_it(world):
    svc, signed_in, _, profile = world
    signed_in(H)
    async with svc._browser_lock:
        assert await svc.remove_service(H) is True
    assert len(_hosts(profile)) == 4


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("error", "outcome"),
    [
        (CredentialStoreError("not_deleted", "StoreError"), "still_stored"),
        (CredentialStoreError("unavailable", "StoreError"), "unverified"),
        (CredentialStoreError("unreadable"), "unverified"),
        (RuntimeError("C:\\Users\\花子"), "unverified"),
    ],
)
async def test_a_removal_the_store_does_not_confirm_changes_nothing(
    world, error, outcome
):
    """The group stays signed in and removing it can be tried again."""
    svc, signed_in, coordinator, profile = world
    tm = signed_in(H)
    tm.delete_error = error
    with capture_logs() as logs:
        assert await svc.remove_service(H) is False
    (line,) = [e for e in logs if e["event"] == "service_remove"]
    assert line["outcome"] == outcome
    (failed,) = [e for e in logs if e["event"] == "service_remove_failed"]
    assert failed["reason"] == getattr(error, "reason", None)
    assert "花子" not in str(logs) and f"token-{H}" not in str(logs)
    assert set(tm.data) == {H}
    assert len(_hosts(profile)) == 4
    coordinator.blogs.stop.assert_not_called()

    tm.delete_error = None
    assert await svc.remove_service(H) is True
    assert tm.data == {}


@pytest.mark.asyncio
@pytest.mark.parametrize("confirmed", [True, False])
async def test_only_a_confirmed_removal_forgets_the_nickname(
    world, monkeypatch, confirmed
):
    svc, signed_in, _, _ = world
    tm = signed_in(H)
    if not confirmed:
        tm.delete_error = CredentialStoreError("unavailable")
    config = {"user_nicknames": {H: "花子", S: "月"}}

    async def update(updater):
        updater(config)
        return config

    monkeypatch.setattr(
        auth_service.settings_store, "load_config", AsyncMock(return_value=config)
    )
    monkeypatch.setattr(auth_service.settings_store, "update_config", update)
    assert await svc.remove_service(H) is confirmed
    assert (H in config["user_nicknames"]) is not confirmed
    assert config["user_nicknames"][S] == "月"


@pytest.mark.asyncio
async def test_a_group_whose_sign_in_is_already_gone_can_be_removed(world):
    svc, signed_in, _, _ = world
    signed_in()
    assert await svc.remove_service(H) is True


@pytest.mark.parametrize(("removed", "status"), [(True, 200), (False, 500)])
def test_the_remove_route(removed, status):
    with patch.object(
        auth_api.auth_service, "remove_service", AsyncMock(return_value=removed)
    ) as remove:
        response = TestClient(app).post(f"/api/auth/remove?service={H}")
    remove.assert_awaited_once_with(H)
    assert response.status_code == status
    if not removed:
        assert response.json() == {"detail": "sign_in_not_removed"}


def test_the_remove_route_refuses_an_unknown_service():
    response = TestClient(app).post("/api/auth/remove?service=nope")
    assert response.status_code == 400


# --- a group that is not on the rail ------------------------------------------


def _select(monkeypatch, selected) -> None:
    monkeypatch.setattr(
        notify_scheduler, "read_selected_services", AsyncMock(return_value=selected)
    )


EXPIRED = {"authenticated": False, "token_expired": True}


@pytest.fixture
def expired_statuses(world, monkeypatch):
    """Every stored sign-in reads expired; returns (service, renewals asked for)."""
    svc, signed_in, _, _ = world
    signed_in(H, S)
    renewed: list[str] = []

    async def renew(service: str) -> str:
        renewed.append(service)
        return "error"

    monkeypatch.setattr(svc, "_get_service_auth_status", lambda s: dict(EXPIRED))
    monkeypatch.setattr(svc, "_renew_for_status", renew)
    return svc, renewed


@pytest.mark.asyncio
async def test_a_group_that_is_not_selected_is_never_renewed(
    expired_statuses, monkeypatch
):
    """Its stored sign-in stays (it may belong to the CLI), but nothing uses it."""
    svc, renewed = expired_statuses
    _select(monkeypatch, frozenset({H}))
    services = (await svc.get_status())["services"]
    assert services[S] == {"authenticated": False}
    assert services[H] == EXPIRED
    assert await svc.get_status(S) == {"authenticated": False}
    assert renewed == [H]


@pytest.mark.asyncio
@pytest.mark.parametrize("selected", [None, frozenset()])
async def test_every_group_is_read_when_the_selection_is_unknown_or_empty(
    expired_statuses, monkeypatch, selected
):
    svc, renewed = expired_statuses
    _select(monkeypatch, selected)
    await svc.get_status()
    assert sorted(renewed) == sorted([H, N, S, Y])


@pytest.mark.asyncio
async def test_a_group_signed_in_to_before_its_selection_is_saved_reads_signed_in(
    world, monkeypatch
):
    svc, signed_in, _, _ = world
    tm = signed_in(H)
    tm.save_session = lambda group, token, refresh=None, cookies=None: tm.data.update(
        {group: {"access_token": token, "refresh_token": refresh, "cookies": cookies}}
    )
    monkeypatch.setattr(svc, "_is_token_expired", lambda token: False)
    _select(monkeypatch, frozenset({H}))
    with patch.object(auth_service, "BrowserAuth") as browser:
        browser.login = AsyncMock(return_value={"access_token": "new", "cookies": {}})
        assert await svc.login_with_browser(S) is True
    assert (await svc.get_status(S))["authenticated"] is True
    assert (await svc.get_status())["services"][S]["authenticated"] is True


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("selected", "expected"),
    [(frozenset({S, H}), {H, S}), (frozenset(), set()), (None, {H, N, S, Y})],
)
async def test_the_start_up_jobs_get_the_selected_groups(
    monkeypatch, selected, expected
):
    _select(monkeypatch, selected)
    assert set(await auto_sync_scheduler.selected_services()) == expected


def test_the_app_starts_its_preparation_jobs_for_the_selected_groups_only(monkeypatch):
    from backend import main
    from backend.services import media_pregen, shutdown_state
    from backend.services.memories import recap_prep

    class Idle:
        def __init__(self, services):
            pass

        def start(self):
            pass

        async def stop(self):
            pass

    started: dict[str, list[str]] = {}

    async def faces(services):
        started["faces"] = list(services)

    monkeypatch.setattr(auto_sync_scheduler, "scheduler_allowed_in_env", lambda: True)
    monkeypatch.setattr(auto_sync_scheduler, "AutoSyncScheduler", Idle)
    monkeypatch.setattr(notify_scheduler, "MemoriesNotifyScheduler", Idle)
    monkeypatch.setattr(recap_prep, "start", lambda s: started.update(recap=list(s)))
    monkeypatch.setattr(media_pregen, "start", lambda s: started.update(media=list(s)))
    monkeypatch.setattr(main, "_start_face_worker", faces)
    _select(monkeypatch, frozenset({H}))
    try:
        with TestClient(main.app):
            pass
    finally:
        shutdown_state.reset_for_tests()
    assert started == {"recap": [H], "media": [H], "faces": [H]}


@pytest.mark.asyncio
async def test_the_start_up_blog_backup_skips_a_group_that_is_not_selected(monkeypatch):
    import asyncio

    from backend import main
    from backend.services import session_store

    class NoStartupWait:
        def __getattr__(self, name):
            return getattr(asyncio, name)

        @staticmethod
        async def sleep(delay):
            await asyncio.sleep(0)

    manager = MagicMock()
    monkeypatch.setattr(main, "asyncio", NoStartupWait())
    monkeypatch.setattr("pysaka.credentials.get_token_manager", MagicMock())
    monkeypatch.setattr(
        "backend.services.settings_store.load_config",
        AsyncMock(return_value={"blogs_full_backup": True, "is_configured": True}),
    )
    monkeypatch.setattr(blog_service, "get_blog_backup_manager", lambda: manager)
    monkeypatch.setattr(blog_service, "_is_blog_supported", lambda s: True)
    monkeypatch.setattr(
        session_store, "aload", AsyncMock(return_value={"access_token": "t"})
    )
    _select(monkeypatch, frozenset({H}))
    await main._deferred_blog_backup()
    manager.start.assert_called_once_with([H])


@pytest.mark.asyncio
async def test_the_start_up_backup_leaves_out_only_the_group_it_cannot_read(
    monkeypatch,
):
    import asyncio

    from backend import main

    class NoStartupWait:
        def __getattr__(self, name):
            return getattr(asyncio, name)

        @staticmethod
        async def sleep(delay):
            await asyncio.sleep(0)

    async def aload(service, *, tm=None):
        if service == N:
            raise CredentialStoreError("unavailable", "StoreError")
        return {"access_token": "t"}

    manager = MagicMock()
    monkeypatch.setattr(main, "asyncio", NoStartupWait())
    monkeypatch.setattr("pysaka.credentials.get_token_manager", MagicMock())
    monkeypatch.setattr(
        "backend.services.settings_store.load_config",
        AsyncMock(return_value={"blogs_full_backup": True, "is_configured": True}),
    )
    monkeypatch.setattr(blog_service, "get_blog_backup_manager", lambda: manager)
    monkeypatch.setattr(blog_service, "_is_blog_supported", lambda s: True)
    monkeypatch.setattr(session_store, "aload", aload)
    _select(monkeypatch, frozenset({H, N, S}))
    with capture_logs() as logs:
        await main._deferred_blog_backup()
    ((started,), _) = manager.start.call_args
    assert sorted(started) == sorted([H, S])
    (line,) = [e for e in logs if e["event"] == "blog_backup_resume_skipped"]
    assert (line["service"], line["reason"]) == (N, "unreadable")


# --- sign-in without Google Chrome --------------------------------------------


NO_CHROME = (
    "BrowserType.launch_persistent_context: Chromium distribution 'chrome' is not "
    'found at C:\\Users\\花子\\chrome.exe\nRun "playwright install chrome"'
)


@pytest.mark.asyncio
async def test_a_missing_chrome_has_its_own_error_and_leaves_no_path_in_the_log(world):
    svc, _, _, _ = world
    with patch.object(auth_service, "BrowserAuth") as browser:
        browser.login = AsyncMock(side_effect=RuntimeError(NO_CHROME))
        with capture_logs() as logs, pytest.raises(ChromeNotFoundError):
            await svc.login_with_browser(H)
    (line,) = [e for e in logs if e["event"] == "browser_login_failed"]
    assert line["code"] == "chrome_not_found"
    assert "花子" not in str(logs)
    assert not svc._browser_lock.locked()


def test_the_login_route_answers_a_code_for_a_missing_chrome():
    with patch.object(
        auth_api.auth_service,
        "login_with_browser",
        AsyncMock(side_effect=ChromeNotFoundError()),
    ):
        response = TestClient(app).post(f"/api/auth/login?service={H}")
    assert response.status_code == 503
    assert response.json() == {"detail": "chrome_not_found"}
