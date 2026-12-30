"""Sending and deleting: what goes out, when, and what a crash or a deletion leaves.

``respx`` stands in for the receiver; no request reaches a network."""

from __future__ import annotations

import asyncio
import json
from datetime import timedelta

import httpx
import pytest
import respx
import time_machine
from structlog.testing import capture_logs

from backend.services import platform, shutdown_state, usage_notes
from backend.services.usage_notes import flags, note, scheduler, sender, store
from backend.tests import usage_notes_env as env

HOUR = env.hours(1)


@pytest.fixture(autouse=True)
def path(monkeypatch, tmp_path):
    yield env.prepare(monkeypatch, tmp_path)
    env.reset()


@pytest.fixture
def receiver():
    """An open receiver that accepts everything."""
    with respx.mock(assert_all_called=False) as router:
        router.get(env.STATE, name="state").respond(200, json=env.OPEN)
        router.post(env.NOTES, name="notes").respond(204)
        router.post(env.FORGET, name="forget").respond(204)
        yield router


def _fixed_note() -> str:
    """Last week's note, due at once; returns its bytes as text."""
    with time_machine.travel(env.THURSDAY, tick=False):
        note.switch(True)
        flags.use("chats")
        flags.drain()
    with time_machine.travel(env.MONDAY, tick=False):
        return note.settle().due.note.body


def _tick_at(moment) -> float:
    with time_machine.travel(moment, tick=False):
        return env.tick()


def _bodies(route) -> list[bytes]:
    return [call.request.content for call in route.calls]


def _forgotten(receiver) -> list[list[str]]:
    return [json.loads(body)["ids"] for body in _bodies(receiver["forget"])]


# --- what goes out ---


def test_the_fixed_bytes_go_out_once(receiver):
    body = _fixed_note()
    _tick_at(env.DUE)
    _tick_at(env.DUE + env.hours(7))
    assert _bodies(receiver["notes"]) == [body.encode("utf-8")]
    with time_machine.travel(env.DUE, tick=False):
        assert note.sent_notes() == [json.loads(body)]
    assert not store.read().sent[0].unsure


def test_both_posts_are_plain_json_and_name_nobody(receiver):
    _fixed_note()
    _tick_at(env.DUE)
    with time_machine.travel(env.DUE, tick=False):
        note.delete_all()
        env.tick()
    for name in ("notes", "forget"):
        headers = receiver[name].calls.last.request.headers
        assert headers["content-type"] == "application/json"
        assert headers["user-agent"] == "SakaDesk"
        assert set(headers) == {
            "host",
            "accept",
            "accept-encoding",
            "connection",
            "content-type",
            "content-length",
            "user-agent",
        }


def test_the_note_waits_for_its_time(receiver, monkeypatch):
    monkeypatch.setattr(note, "uniform", lambda low, high: high)
    _fixed_note()
    assert _tick_at(env.MONDAY + timedelta(minutes=20)) == 600.0
    assert not receiver.calls
    # The app was closed at that moment: it goes out after the next start.
    _tick_at(env.MONDAY + timedelta(days=5))
    assert receiver["notes"].call_count == 1


# --- when nothing goes out ---


def _no_address(monkeypatch):
    monkeypatch.setattr(usage_notes, "RECEIVER_URL", None)


def _test_mode(monkeypatch):
    monkeypatch.setattr(
        "backend.services.auto_sync_scheduler.scheduler_allowed_in_env", lambda: False
    )


def _dev_mode(monkeypatch):
    monkeypatch.setattr(platform, "is_dev_mode", lambda: True)


def _from_source(monkeypatch):
    monkeypatch.setattr(usage_notes, "sys", object())


def _shutdown(monkeypatch):
    shutdown_state.begin_shutdown()


@pytest.mark.parametrize(
    ("block", "reason"),
    [
        (_no_address, "no_address"),
        (_test_mode, "test"),
        (_dev_mode, "development"),
        (_from_source, "development"),
        (_shutdown, "shutting_down"),
    ],
)
def test_a_blocked_run_makes_no_request(receiver, monkeypatch, block, reason):
    body = _fixed_note()
    store.change(
        lambda s: store.replace(s, forget=(store.Forget("a" * 32, twice=False),))
    )
    block(monkeypatch)
    assert sender.blocked_reason() == reason
    _tick_at(env.DUE)

    async def directly():
        assert await sender.send_note(body) == "blocked"
        assert await sender.forget(["a" * 32]) is False
        assert await sender.accepts_notes(1) is None

    asyncio.run(directly())
    assert not receiver.calls


def test_nothing_goes_out_while_off(receiver):
    _fixed_note()
    note.switch(False)
    _tick_at(env.DUE)
    assert not receiver.calls


@pytest.mark.parametrize(
    ("answer", "wait"),
    [
        (httpx.Response(200, json={"schema": 1, "open": False}), 6),
        (httpx.Response(200, json={"schema": 2, "open": True}), 6),
        (httpx.Response(200, json={"schema": True, "open": True}), 0.25),
        (httpx.Response(200, json={"schema": 1, "open": "true"}), 0.25),
        (httpx.Response(200, json=["open"]), 0.25),
        (httpx.Response(200, text="<html>"), 0.25),
        (httpx.Response(302, headers={"Location": "https://else.invalid"}), 0.25),
        (httpx.Response(503), 0.25),
        (httpx.ConnectError("offline"), 0.25),
    ],
)
def test_no_clear_yes_means_no_note_and_a_wait(receiver, answer, wait):
    """A clear no holds for 6 hours; without a clear answer it asks again soon."""
    _fixed_note()
    if isinstance(answer, Exception):
        receiver["state"].mock(side_effect=answer)
    else:
        receiver["state"].mock(return_value=answer)
    _tick_at(env.DUE)
    env.reset()  # a restart does not ask sooner
    with capture_logs() as logs:
        _tick_at(env.DUE + env.hours(wait * 0.9))
    assert receiver["state"].call_count == 1
    assert "receiver_last_said_no" in [e.get("reason") for e in logs]
    _tick_at(env.DUE + env.hours(wait))
    assert receiver["state"].call_count == 2
    assert not receiver["notes"].called


def test_a_question_time_from_a_wrong_clock_does_not_hold_the_note(receiver):
    _fixed_note()
    store.change(lambda s: store.replace(s, ask_from=env.DUE + timedelta(days=900)))
    _tick_at(env.DUE)
    assert receiver["notes"].call_count == 1


def test_a_note_waits_while_the_clock_is_behind(receiver):
    _fixed_note()
    store.change(
        lambda s: store.replace(s, due=store.replace(s.due, send_at=env.THURSDAY))
    )
    _tick_at(env.THURSDAY)
    assert not receiver.calls
    _tick_at(env.DUE)
    assert receiver["notes"].call_count == 1


def test_a_copy_that_cannot_make_notes_sends_none_but_deletes(receiver, monkeypatch):
    _fixed_note()
    store.change(
        lambda s: store.replace(s, forget=(store.Forget("a" * 32, twice=False),))
    )
    monkeypatch.setattr(note, "APP_VERSION", "0.7.0rc1")
    _tick_at(env.DUE)
    assert _forgotten(receiver) == [["a" * 32]]
    assert not receiver["notes"].called and not receiver["state"].called


# --- failures and crashes ---


@pytest.mark.parametrize(
    ("answer", "outcome"),
    [
        (httpx.Response(429), "later"),
        (httpx.Response(415), "later"),
        (httpx.Response(503), "unsure"),
        (httpx.ConnectError("offline"), "later"),
        (httpx.ReadTimeout("slow"), "unsure"),
        (httpx.Response(500), "unsure"),
        (httpx.Response(404), "unsure"),
        (httpx.Response(200), "unsure"),
    ],
)
def test_a_failure_is_tried_again_with_the_same_bytes(receiver, answer, outcome):
    body = _fixed_note()
    receiver["notes"].mock(side_effect=[answer, httpx.Response(204)])
    with capture_logs() as logs:
        _tick_at(env.DUE)
        assert store.read().due.note.unsure is (outcome == "unsure")
        _tick_at(env.DUE + env.hours(0.2))
        assert receiver["notes"].call_count == 1
        env.reset()
        _tick_at(env.DUE + env.hours(0.25))
    assert _bodies(receiver["notes"]) == [body.encode("utf-8")] * 2
    assert store.read().due is None and not store.read().sent[0].unsure
    (line,) = [e for e in logs if e["event"] == "usage_note_failed"]
    assert line["outcome"] == outcome
    assert json.loads(body)["id"] not in repr(logs)


def test_only_the_first_retry_is_soon(receiver):
    _fixed_note()
    receiver["notes"].respond(429)
    for wait, calls in ((0, 1), (0.25, 2), (1.2, 2), (1.25, 3)):
        _tick_at(env.DUE + env.hours(wait))
        assert receiver["notes"].call_count == calls


@pytest.mark.parametrize("status", [400, 413])
def test_a_refused_note_is_not_sent_again(receiver, status):
    _fixed_note()
    receiver["notes"].respond(status)
    _tick_at(env.DUE)
    _tick_at(env.DUE + env.hours(7))
    assert receiver["notes"].call_count == 1
    assert store.read().due is None and store.read().sent == ()


def test_a_crash_between_sending_and_marking_sends_the_same_bytes(
    receiver, monkeypatch
):
    body = _fixed_note()

    def crash(*args):
        raise KeyboardInterrupt

    with monkeypatch.context() as patched:
        patched.setattr(note, "end_send", crash)
        with pytest.raises(KeyboardInterrupt):
            _tick_at(env.DUE)
    env.reset()
    assert store.read().due.note.unsure
    _tick_at(env.DUE + HOUR)
    assert _bodies(receiver["notes"]) == [body.encode("utf-8")] * 2


def test_an_unclear_note_whose_week_is_over_can_still_be_deleted(receiver):
    body = _fixed_note()
    receiver["notes"].mock(side_effect=httpx.ReadTimeout("slow"))
    _tick_at(env.DUE)
    note.switch(False)
    with time_machine.travel(env.DUE + timedelta(days=8), tick=False):
        note.settle()
        assert note.sent_notes() == [json.loads(body)]
        assert note.delete_all().forget[0].twice


@pytest.mark.parametrize(
    ("status", "kept"), [(429, []), (400, []), (204, [False]), (503, [True])]
)
def test_turning_off_during_a_send_keeps_only_what_may_be_stored(
    receiver, status, kept
):
    _fixed_note()

    def off_then(status):
        def answer(request):
            note.switch(False)
            return httpx.Response(status)

        return answer

    receiver["notes"].mock(side_effect=off_then(status))
    _tick_at(env.DUE)
    assert [n.unsure for n in store.read().sent] == kept


# --- deleting ---


def test_a_deletion_waits_offline_survives_a_restart_and_ignores_a_closed_receiver(
    receiver,
):
    note_id = json.loads(_fixed_note())["id"]
    _tick_at(env.DUE)
    receiver["state"].respond(503)
    receiver["forget"].mock(
        side_effect=[httpx.ConnectError("offline"), httpx.Response(204)]
    )
    current = scheduler.UsageNotesScheduler()
    with time_machine.travel(env.DUE, tick=False):
        note.delete_all()
        env.tick(current)
        env.tick(current)  # not again before an hour
        assert receiver["forget"].call_count == 1
        assert note.status() == {**env.STATUS_OFF, "forget_waiting": True}
        env.reset()
        env.tick()
        assert note.status() == env.STATUS_OFF
    assert _forgotten(receiver) == [[note_id], [note_id]]
    # The send had a clear answer, so one accepted deletion is enough.
    assert store.read() == store.State(invite_answered=True, last_week="2026-W53")


@pytest.mark.parametrize(
    "answer", [httpx.ReadTimeout("slow"), httpx.Response(503), httpx.Response(500)]
)
def test_a_note_without_a_clear_answer_is_deleted_twice(receiver, answer):
    note_id = json.loads(_fixed_note())["id"]
    receiver["notes"].mock(side_effect=[answer])
    _tick_at(env.DUE)
    with time_machine.travel(env.DUE, tick=False):
        assert [n["id"] for n in note.sent_notes()] == [note_id]
        note.delete_all()
        env.tick()
        assert note.status()["forget_waiting"] is False  # accepted once
    env.reset()
    _tick_at(env.DUE + env.hours(0.9))
    assert _forgotten(receiver) == [[note_id]]
    assert [f.id for f in store.read().forget] == [note_id]
    env.reset()
    _tick_at(env.DUE + HOUR)
    assert _forgotten(receiver) == [[note_id]] * 2
    assert store.read().forget == ()


def test_the_hour_starts_when_the_first_deletion_is_accepted(receiver):
    _fixed_note()
    receiver["notes"].mock(side_effect=httpx.ReadTimeout("slow"))
    _tick_at(env.DUE)
    note.delete_all()
    receiver["forget"].respond(500)
    _tick_at(env.DUE)
    receiver["forget"].respond(204)
    _tick_at(env.DUE + env.hours(5))
    _tick_at(env.DUE + env.hours(5.9))
    assert receiver["forget"].call_count == 2
    _tick_at(env.DUE + env.hours(6))
    assert receiver["forget"].call_count == 3
    assert store.read().forget == ()


def test_a_note_in_flight_while_deleting_is_deleted_after_it_and_twice(receiver):
    note_id = json.loads(_fixed_note())["id"]
    order: list[str] = []

    async def scenario() -> None:
        started, release = asyncio.Event(), asyncio.Event()

        async def slow(request):
            order.append("note")
            started.set()
            await release.wait()
            order.append("stored")
            return httpx.Response(204)

        def forget(request):
            order.append("forget")
            return httpx.Response(204)

        receiver["notes"].mock(side_effect=slow)
        receiver["forget"].mock(side_effect=forget)
        current = scheduler.UsageNotesScheduler()
        scheduler._active = current
        sending = asyncio.create_task(current.tick())
        await started.wait()
        await asyncio.to_thread(note.delete_all)
        deleting = asyncio.create_task(scheduler.forget_soon())
        await asyncio.sleep(0.05)
        assert order == ["note"]
        release.set()
        await asyncio.gather(sending, deleting)

    with time_machine.travel(env.DUE, tick=False):
        asyncio.run(scenario())
        assert note.sent_notes() == []
        assert note.status() == env.STATUS_OFF
    assert order == ["note", "stored", "forget"]
    env.reset()
    _tick_at(env.DUE + HOUR)
    assert _forgotten(receiver) == [[note_id]] * 2
    assert store.read().forget == ()


def test_a_note_never_tried_needs_no_deletion(receiver):
    _fixed_note()
    assert note.delete_all().forget == ()


def test_many_deletions_go_out_32_at_a_time(receiver):
    ids = [f"{n:032x}" for n in range(40)]
    store.change(
        lambda s: store.State(forget=tuple(store.Forget(i, twice=False) for i in ids))
    )
    _tick_at(env.DUE)
    assert _forgotten(receiver) == [ids[:32], ids[32:]]
    assert store.read().forget == ()


def test_a_clock_far_ahead_hides_sent_notes_but_loses_no_deletion(receiver):
    note_id = json.loads(_fixed_note())["id"]
    _tick_at(env.DUE)
    ahead = env.MONDAY + timedelta(days=90)
    with time_machine.travel(ahead - timedelta(seconds=301), tick=False):
        assert len(note.sent_notes()) == 1
    with time_machine.travel(ahead, tick=False):
        assert note.sent_notes() == []
        note.settle()
        note.delete_all()
        note.settle()
        env.tick()
    assert _forgotten(receiver) == [[note_id]]


def test_a_second_deletion_set_by_a_wrong_clock_starts_its_hour_again(receiver):
    far = env.DUE + timedelta(days=900)
    store.change(
        lambda s: store.State(forget=(store.Forget("a" * 32, False, after=far),))
    )
    _tick_at(env.DUE)
    assert not receiver["forget"].called
    _tick_at(env.DUE + HOUR)
    assert _forgotten(receiver) == [["a" * 32]]


def test_only_the_newest_sent_notes_are_kept(receiver):
    kept = [
        store.kept_note(json.dumps({"week": f"2025-W{n:02d}", "id": f"{n:032x}"}))
        for n in range(1, 40)
    ]
    store.change(lambda s: store.replace(s, sent=tuple(kept)))
    assert note.settle().sent == tuple(kept[-note.SENT_KEPT :])


def test_a_damaged_file_during_a_send_is_named_as_such(path):
    path.write_text("{", encoding="utf-8")
    with capture_logs() as logs:
        assert note.begin_send("a" * 32) is None
        env.tick()
        asyncio.run(scheduler.forget_soon())
    reasons = [(e["event"], e["reason"]) for e in logs if "reason" in e]
    assert ("usage_note_skipped", "file_unreadable") in reasons
    assert ("usage_network_skipped", "file_unreadable") in reasons
    assert ("usage_forget_skipped", "not_running") in reasons


# --- the task ---


def test_the_task_writes_flags_at_once_and_waits_with_the_network(receiver):
    _fixed_note()

    async def scenario() -> None:
        current = scheduler.UsageNotesScheduler()
        current.start()
        flags.use("search")
        for _ in range(200):
            if "search" in store.read().week.features:
                break
            await asyncio.sleep(0.01)
        flags.use("memories")
        await current.stop()
        await current.stop()

    with time_machine.travel(env.DUE):
        asyncio.run(scenario())
    assert store.read().week.features == ("search", "memories")
    assert not receiver.calls
    assert scheduler._active is None and flags._listener is None


def test_without_an_address_there_is_no_task(monkeypatch, path):
    monkeypatch.setattr(usage_notes, "RECEIVER_URL", None)

    async def scenario() -> None:
        current = scheduler.UsageNotesScheduler()
        current.start()
        assert current._task is None
        await current.stop()

    asyncio.run(scenario())
    assert not path.exists()


def test_the_file_is_never_touched_on_the_event_loop(receiver, monkeypatch):
    _fixed_note()
    real = store._read

    def checked(path):
        with pytest.raises(RuntimeError):
            asyncio.get_running_loop()
        return real(path)

    monkeypatch.setattr(store, "_read", checked)
    _tick_at(env.DUE)
    assert receiver["notes"].call_count == 1
