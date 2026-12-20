"""A held credential-store call never stops the event loop.

``session_store`` holds a blocking lock around every credential-store call,
and the OS store itself can take hundreds of milliseconds. Every caller on
the event loop runs those calls in a worker thread, so while a store call is
held (a fake store that blocks on an event) the loop keeps running other
coroutines. A caller that ran the call on the loop would freeze it until the
watchdog releases the store: the loop would never see the call in progress.
"""

import asyncio
import threading
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from backend.api import chat_features, favorites, translation
from backend.services import auth_service as auth_mod
from backend.services import session_store, sync_service

SERVICE = "hinatazaka46"
WATCHDOG_S = 3.0


class HeldStore:
    """A token manager (and its raw ``store``) whose every call blocks until released."""

    def __init__(self) -> None:
        self.inside = False
        self.entered = threading.Event()
        self.release = threading.Event()
        self.calls: list[str] = []
        self.store = SimpleNamespace(
            load=lambda group: self._held("store.load"),
            save=lambda group, data: self._held("store.save"),
            delete=lambda group: self._held("store.delete"),
        )

    def _held(self, name: str):
        self.calls.append(name)
        self.inside = True
        self.entered.set()
        try:
            self.release.wait(WATCHDOG_S)  # the watchdog: a blocked loop ends here
        finally:
            self.inside = False
        return None

    def load_session(self, service):
        return self._held("load_session")

    def save_session(self, service, access_token, refresh_token=None, cookies=None):
        return self._held("save_session")

    def delete_session(self, service):
        return self._held("delete_session")


@pytest.fixture
def held(monkeypatch):
    store = HeldStore()
    for module in (chat_features, favorites, translation, auth_mod, sync_service):
        monkeypatch.setattr(module, "get_token_manager", lambda: store)
    monkeypatch.setattr(translation, "_key_status_cache", None)
    yield store
    store.release.set()


async def _assert_loop_runs_while_held(store: HeldStore, call) -> None:
    task = asyncio.ensure_future(call())
    seen_inside = False
    for _ in range(int(WATCHDOG_S * 100)):
        await asyncio.sleep(0.01)  # another coroutine's turn on the loop
        if store.inside:
            seen_inside = True
            break
        if task.done():
            break
    store.release.set()
    try:
        await asyncio.wait_for(task, timeout=WATCHDOG_S * 2)
    except HTTPException:
        pass  # the callers answer 401 for the empty store; not what this tests
    assert store.calls, "the caller never reached the credential store"
    assert seen_inside, "the event loop was blocked while the store call was held"


def _sync_load_config(mp):
    return sync_service.SyncService(SERVICE).load_config()


def _chat_client(mp):
    return chat_features._get_client_and_session(SERVICE)


def _favorites_client(mp):
    return favorites._get_client_and_session(SERVICE)


def _mark_room_read(mp):
    from backend.services import settings_store

    async def phone_sync_on():
        return {"sync_read_to_phone": True}

    mp.setattr(settings_store, "load_config", phone_sync_on)
    req = chat_features.MarkRoomReadRemoteRequest(service=SERVICE, group_id=1)
    return chat_features.mark_room_read_remote(req)


def _logout(mp):
    return auth_mod.AuthService().logout(SERVICE)


def _login(mp):
    from unittest.mock import AsyncMock

    from backend.services import session_alert

    mp.setattr(
        auth_mod.BrowserAuth, "login", AsyncMock(return_value={"access_token": "t"})
    )
    mp.setattr(session_alert, "clear", AsyncMock())
    return auth_mod.AuthService().login_with_browser(SERVICE)


def _clear_api_key(mp):
    return translation.clear_api_key()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "call",
    [
        _sync_load_config,
        _chat_client,
        _favorites_client,
        _mark_room_read,
        _logout,
        _login,
        _clear_api_key,
    ],
    ids=lambda f: f.__name__.lstrip("_"),
)
async def test_a_held_store_call_leaves_the_loop_free(held, call, monkeypatch):
    await _assert_loop_runs_while_held(held, lambda: call(monkeypatch))


@pytest.mark.asyncio
async def test_aload_reads_in_a_worker_thread(held):
    await _assert_loop_runs_while_held(
        held, lambda: session_store.aload(SERVICE, tm=held)
    )


@pytest.mark.asyncio
async def test_a_cancelled_write_finishes_before_the_cancel_propagates(held):
    """``finish_off_loop``: a cancellation waits for the store call, then propagates."""
    done: list[str] = []

    def write() -> None:
        session_store.save(SERVICE, "token", tm=held)
        done.append("written")

    task = asyncio.ensure_future(session_store.finish_off_loop(write))
    while not held.inside:
        await asyncio.sleep(0.01)
    task.cancel()
    await asyncio.sleep(0.05)
    assert not task.done() and done == []  # still waiting for the write
    held.release.set()
    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(task, timeout=WATCHDOG_S * 2)
    assert done == ["written"]


@pytest.mark.asyncio
@pytest.mark.parametrize("error_survives_cancel", [False, True])
async def test_a_write_that_fails_after_a_cancel(held, error_survives_cancel):
    """By default the cancellation propagates; with ``error_survives_cancel``
    the write's own error does (the renewal's save)."""

    def write() -> None:
        session_store.save(SERVICE, "token", tm=held)
        raise OSError("store write failed")

    task = asyncio.ensure_future(
        session_store.finish_off_loop(
            write, error_survives_cancel=error_survives_cancel
        )
    )
    while not held.inside:
        await asyncio.sleep(0.01)
    task.cancel()
    held.release.set()
    expected = OSError if error_survives_cancel else asyncio.CancelledError
    with pytest.raises(expected):
        await asyncio.wait_for(task, timeout=WATCHDOG_S * 2)
