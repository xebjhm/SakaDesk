"""The ``/api/usage-notes`` routes."""

from __future__ import annotations

import asyncio
import threading

import httpx
import pytest
import respx
import time_machine
from fastapi.testclient import TestClient

from backend.api import usage_notes as usage_api
from backend.main import app
from backend.services import usage_notes
from backend.services.usage_notes import flags, note, scheduler, store
from backend.tests import usage_notes_env as env

client = TestClient(app)
BASE = "/api/usage-notes"
ON = {**env.STATUS_OFF, "on": True}


@pytest.fixture(autouse=True)
def path(monkeypatch, tmp_path):
    yield env.prepare(monkeypatch, tmp_path)
    env.reset()


def _post(route: str, body: object = None):
    return client.post(f"{BASE}/{route}", json=body)


def test_without_an_address_everything_is_refused_and_nothing_written(
    monkeypatch, path
):
    monkeypatch.setattr(usage_notes, "RECEIVER_URL", None)
    nothing = dict.fromkeys(env.STATUS_OFF, False)
    assert client.get(f"{BASE}/status").json() == nothing
    for route, body in (
        ("switch", {"on": True, "schema": 1}),
        ("switch", {"on": False}),
        ("delete", None),
        ("invite", {"answer": "later"}),
    ):
        response = _post(route, body)
        assert (response.status_code, response.json()["code"]) == (409, "unavailable")
    assert client.get(f"{BASE}/sent").json() == {"notes": []}
    assert client.get(f"{BASE}/preview").status_code == 200
    assert _post("use", {"feature": "chats"}).status_code == 204
    assert not flags._waiting and not path.exists()


def test_turning_on_needs_the_schema_that_was_shown(path):
    missing = _post("switch", {"on": True})
    assert (missing.status_code, missing.json()["code"]) == (400, "invalid_request")
    other = _post("switch", {"on": True, "schema": 2})
    assert (other.status_code, other.json()["code"]) == (409, "schema_changed")
    assert _post("switch", {"on": "yes", "schema": 1}).status_code == 422
    assert not path.exists()
    assert _post("switch", {"on": True, "schema": 1}).json() == ON
    assert _post("switch", {"on": False}).json() == env.STATUS_OFF


@time_machine.travel(env.THURSDAY, tick=False)
def test_the_preview_has_what_the_page_reported():
    _post("switch", {"on": True, "schema": 1})
    assert _post("use", {"feature": "search"}).status_code == 204
    assert _post("use", {"problem": "page_crash"}).status_code == 204
    assert _post("use", {"feature": "autostart"}).status_code == 204
    assert client.get(f"{BASE}/preview").json() == {
        "note": {
            "schema": 1,
            "week": "2026-W53",
            "id": None,
            "version": "0.7.0",
            "windows": "11",
            "language": "ja",
            "features": ["search", "incoming_call", "notifications", "tray"],
            "problems": ["page_crash"],
        }
    }


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"feature": "そらまめ"},
        {"problem": "sync_failed"},
        {"feature": "chats", "problem": "page_crash"},
    ],
)
def test_an_unknown_use_is_refused(body):
    response = _post("use", body)
    assert (response.status_code, response.json()["code"]) == (400, "invalid_request")


def test_the_invitation_takes_only_not_now():
    assert _post("invite", {"answer": "never"}).status_code == 422
    assert _post("invite", {"answer": "later"}).json() == env.STATUS_OFF
    assert store.read().invite_answered


def test_a_file_that_cannot_be_opened_or_written_has_its_own_code(monkeypatch):
    def raising(error):
        def step(*args, **kwargs):
            raise error

        return step

    with monkeypatch.context() as patched:
        patched.setattr(store, "retry_held", raising(PermissionError()))
        response = _post("delete")
        assert (response.status_code, response.json()["code"]) == (503, "unreadable")
    monkeypatch.setattr(store, "_write", raising(OSError("full")))
    response = _post("switch", {"on": True, "schema": 1})
    assert (response.status_code, response.json()["code"]) == (503, "not_saved")


def test_a_copy_that_cannot_make_notes_can_still_turn_off_and_delete(monkeypatch):
    _post("switch", {"on": True, "schema": 1})
    monkeypatch.setattr(note, "APP_VERSION", "0.7.0rc1")
    refused = _post("switch", {"on": True, "schema": 1})
    assert (refused.status_code, refused.json()["code"]) == (409, "unavailable")
    assert client.get(f"{BASE}/preview").status_code == 409
    assert store.read().on
    assert _post("switch", {"on": False}).status_code == 200
    assert not store.read().on
    assert _post("delete").status_code == 200


@pytest.mark.parametrize("given_up", [True, False])
@pytest.mark.parametrize("later", ["off", "delete"])
def test_a_later_change_wins_over_a_slow_earlier_one(monkeypatch, later, given_up):
    reading, release = threading.Event(), threading.Event()
    real = note.gather

    def slow(kept=None):
        reading.set()
        release.wait(5)
        return real(kept)

    monkeypatch.setattr(note, "gather", slow)

    async def scenario() -> None:
        on = usage_api.SwitchRequest.model_validate({"on": True, "schema": 1})
        first = asyncio.create_task(usage_api.post_switch(on))
        assert await asyncio.to_thread(reading.wait, 5)
        if given_up:
            first.cancel()
        second = asyncio.create_task(
            usage_api.post_delete()
            if later == "delete"
            else usage_api.post_switch(usage_api.SwitchRequest(on=False))
        )
        await asyncio.sleep(0.05)
        assert not second.done()
        release.set()
        assert (await second).on is False
        await asyncio.gather(first, return_exceptions=True)

    asyncio.run(scenario())
    assert store.read().invite_answered  # the first change did run
    assert not store.read().on


@pytest.mark.parametrize("online", [True, False])
def test_deleting_answers_after_a_first_try(monkeypatch, online):
    with time_machine.travel(env.THURSDAY, tick=False):
        note.switch(True)
    with time_machine.travel(env.MONDAY, tick=False):
        note.settle()
        with respx.mock() as router:
            router.get(env.STATE).respond(200, json=env.OPEN)
            router.post(env.NOTES).respond(204)
            with time_machine.travel(env.DUE, tick=False):
                env.tick()
        monkeypatch.setattr(scheduler, "_active", scheduler.UsageNotesScheduler())
        with respx.mock() as router:
            route = router.post(env.FORGET)
            if online:
                route.respond(204)
            else:
                route.mock(side_effect=httpx.ConnectError("offline"))
            status = _post("delete").json()
            assert route.call_count == 1
        assert status == {**env.STATUS_OFF, "forget_waiting": not online}
        assert client.get(f"{BASE}/sent").json() == {"notes": []}
