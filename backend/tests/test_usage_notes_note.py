"""Making the week's note, the switch, the invitation and the app's own signals."""

from __future__ import annotations

import asyncio
import json
import threading
from datetime import timedelta
from types import SimpleNamespace

import pytest
import time_machine
from structlog.testing import capture_logs

from backend.services import (
    autostart,
    quarantine,
    session_alert,
    settings_store,
    shutdown_state,
)
from backend.services.sync_coordinator import KIND_SYNC, SyncCoordinator, SyncJob
from backend.services.usage_notes import flags, note, schema, store
from backend.tests import usage_notes_env as env

DEFAULTS_ON = ["incoming_call", "notifications", "tray"]


@pytest.fixture(autouse=True)
def path(monkeypatch, tmp_path):
    yield env.prepare(monkeypatch, tmp_path)
    env.reset()


def _on(*features: str) -> None:
    note.switch(True)
    for feature in features:
        flags.use(feature)
    flags.drain()


def test_the_preview_is_what_the_finished_week_becomes():
    with time_machine.travel(env.THURSDAY, tick=False):
        _on("chats")
        flags.problem("page_crash")
        preview = note.preview()
    assert preview["id"] is None and preview["week"] == "2026-W53"
    with time_machine.travel(env.MONDAY, tick=False):
        state = note.settle()
    made = json.loads(state.due.note.body)
    assert schema.ID_RE.fullmatch(made["id"])
    assert {**made, "id": None} == preview
    assert list(made) == list(preview)
    assert (state.week.week, state.week.features) == ("2027-W01", ())


def test_a_week_counts_for_the_last_version_that_ran_in_it(monkeypatch):
    with time_machine.travel(env.THURSDAY, tick=False):
        _on()
        monkeypatch.setattr(note, "APP_VERSION", "0.7.1")
        monkeypatch.setattr(note, "resolve_ui_language", lambda settings: "yue")
        flags.use("chats")
        flags.drain()  # writing a flag keeps the facts too
        preview = note.preview()
    monkeypatch.setattr(note, "APP_VERSION", "0.8.0")
    monkeypatch.setattr(note, "resolve_ui_language", lambda settings: "en")
    with time_machine.travel(env.MONDAY, tick=False):
        state = note.settle()
        assert note.preview()["version"] == "0.8.0"
    made = json.loads(state.due.note.body)
    assert (made["version"], made["language"]) == ("0.7.1", "yue")
    assert {**made, "id": None} == preview


def test_a_clock_set_back_and_forward_makes_one_note():
    with time_machine.travel(env.THURSDAY, tick=False):
        _on("chats")
    with time_machine.travel(env.MONDAY, tick=False):
        made = note.settle()
        flags.use("search")
        flags.drain()
        before = store.read()
    with time_machine.travel(env.THURSDAY, tick=False):
        flags.use("blogs")
        flags.drain()
        assert note.settle() == before
    with time_machine.travel(env.MONDAY, tick=False):
        after = note.settle()
    assert after == before and after.due == made.due
    assert after.week.features == ("search",)


def test_no_second_note_after_a_new_start_in_the_same_week():
    """Off and on again behind the clock opens a week whose note was already made."""
    with time_machine.travel(env.THURSDAY, tick=False):
        _on("chats")
    with time_machine.travel(env.MONDAY, tick=False):
        note.settle()
        note.delete_all()
    with time_machine.travel(env.THURSDAY, tick=False):
        _on("blogs")
    with time_machine.travel(env.MONDAY, tick=False), capture_logs() as logs:
        assert note.settle().due is None
    (line,) = [e for e in logs if e["event"] == "usage_week_dropped"]
    assert line["reason"] == "already_made"


def test_a_note_made_years_ahead_does_not_stop_the_later_ones():
    with time_machine.travel(env.THURSDAY, tick=False):
        _on("chats")
        store.change(lambda s: store.replace(s, last_week="2032-W10"))
    with time_machine.travel(env.MONDAY, tick=False):
        state = note.settle()
    assert state.due is not None and state.last_week == "2026-W53"


def test_a_round_cut_off_by_the_stop_writes_nothing(monkeypatch, path):
    with time_machine.travel(env.THURSDAY, tick=False):
        _on("chats")
    before = path.read_bytes()
    real = note.gather

    def slow(kept=None):
        shutdown_state.begin_shutdown()  # while the facts are being read
        return real(kept)

    monkeypatch.setattr(note, "gather", slow)
    with time_machine.travel(env.MONDAY, tick=False):
        note.settle()
    assert path.read_bytes() == before


def test_a_second_drain_ends_after_the_first(monkeypatch):
    started, release = threading.Event(), threading.Event()
    order = []

    def slow(*args):
        started.set()
        release.wait(5)
        order.append("first")

    monkeypatch.setattr(note, "keep_flags", slow)
    flags.use("chats")
    first = threading.Thread(target=flags.drain)
    first.start()
    assert started.wait(5)
    second = threading.Thread(target=lambda: (flags.drain(), order.append("second")))
    second.start()
    second.join(0.05)
    assert second.is_alive()
    release.set()
    first.join(5)
    second.join(5)
    assert order == ["first", "second"]


def test_a_week_from_a_clock_years_ahead_does_not_block_the_notes():
    with time_machine.travel(env.MONDAY + timedelta(days=2000), tick=False):
        _on("chats")
    with time_machine.travel(env.THURSDAY, tick=False):
        state = note.settle()
    assert (state.week.week, state.week.features) == ("2026-W53", ())


def test_a_fixed_note_never_changes_and_later_flags_go_to_the_next(monkeypatch):
    with time_machine.travel(env.THURSDAY, tick=False):
        _on("chats")
    with time_machine.travel(env.MONDAY, tick=False):
        flags.use("search")
        flags.drain()  # the flag comes before the scheduler has seen the new week
        fixed = store.read().due.note.body
        monkeypatch.setattr(note, "APP_VERSION", "0.8.0")
        note.settle()
    state = store.read()
    assert state.due.note.body == fixed
    assert json.loads(fixed)["features"] == ["chats", *DEFAULTS_ON]
    assert state.week.features == ("search",)


def test_a_flag_of_the_last_minute_still_reaches_its_week():
    with time_machine.travel(env.THURSDAY, tick=False):
        _on()
        flags.use("memories")
    with time_machine.travel(env.MONDAY, tick=False):
        flags.drain()
    assert "memories" in json.loads(store.read().due.note.body)["features"]


def test_off_all_week_or_two_weeks_away_makes_no_note():
    with time_machine.travel(env.THURSDAY, tick=False):
        note.settle()
        _on("chats")
    with time_machine.travel(env.MONDAY + timedelta(days=7), tick=False):
        state = note.settle()
    assert state.due is None and state.week.week == "2027-W02"


def test_an_unsent_note_is_dropped_when_its_week_to_send_is_over():
    with time_machine.travel(env.THURSDAY, tick=False):
        _on()
    with time_machine.travel(env.MONDAY, tick=False):
        note.settle()
    with time_machine.travel(env.MONDAY + timedelta(days=7), tick=False):
        state = note.settle()
        assert json.loads(state.due.note.body)["week"] == "2027-W01"
        assert state.sent == ()


@pytest.mark.parametrize(("pick", "minutes"), [(min, 2), (max, 30)])
def test_a_note_goes_out_2_to_30_minutes_after_it_is_made(monkeypatch, pick, minutes):
    monkeypatch.setattr(note, "uniform", lambda low, high: pick(low, high))
    with time_machine.travel(env.THURSDAY, tick=False):
        _on()
    with time_machine.travel(env.MONDAY, tick=False):
        due = note.settle().due
    assert due.send_at == env.MONDAY + timedelta(minutes=minutes)


def test_a_note_made_in_the_last_minutes_still_goes_out_in_its_week():
    end = schema.week_end("2027-W01")
    with time_machine.travel(env.THURSDAY, tick=False):
        _on()
    with time_machine.travel(end - timedelta(minutes=1), tick=False):
        assert note.settle().due.send_at < end


# --- the switches ---


def test_the_switches_come_from_their_own_sources(monkeypatch):
    monkeypatch.setattr(
        settings_store,
        "read_config_sync",
        lambda: {"blogs_full_backup": True, "close_to_tray": "yes"},
    )
    monkeypatch.setattr(autostart, "state", lambda **_: autostart.STATE_ON)
    assert note.preview()["features"] == ["blog_backup", "autostart"]


def test_a_switch_that_cannot_be_read_is_left_out(monkeypatch):
    def held():
        raise PermissionError

    monkeypatch.setattr(settings_store, "read_config_sync", held)
    monkeypatch.setattr(autostart, "state", lambda **_: autostart.STATE_UNKNOWN)
    assert note.preview()["features"] == []


def test_settings_that_cannot_be_read_leave_the_weeks_facts_alone(monkeypatch):
    def held():
        raise PermissionError

    with time_machine.travel(env.THURSDAY, tick=False):
        _on("chats")
        monkeypatch.setattr(settings_store, "read_config_sync", held)
        monkeypatch.setattr(note, "resolve_ui_language", lambda settings: None)
        monkeypatch.setattr(note, "APP_VERSION", "0.7.1")
        preview = note.preview()
    assert preview["features"] == ["chats", *DEFAULTS_ON]
    assert (preview["language"], preview["version"]) == ("ja", "0.7.1")


@pytest.mark.parametrize(
    ("major", "build", "name"),
    [(10, 19045, "10"), (10, 22000, "11"), (6, 9600, "other")],
)
def test_windows_is_named_by_its_build(monkeypatch, major, build, name):
    monkeypatch.undo()
    version = SimpleNamespace(major=major, build=build)
    monkeypatch.setattr(note, "sys", SimpleNamespace(getwindowsversion=lambda: version))
    assert note.windows_version() == name


def test_an_unknown_language_is_sent_as_the_fallback(monkeypatch):
    monkeypatch.setattr(note, "resolve_ui_language", lambda settings: None)
    assert note.preview()["language"] == "en"


def test_a_version_that_does_not_fit_makes_the_notes_unavailable(monkeypatch):
    monkeypatch.setattr(note, "APP_VERSION", "0.7.0rc1")
    assert note.status()["available"] is False


# --- the invitation and the schema's consent ---


def test_the_invitation_is_due_after_14_days_and_not_now_is_final():
    with time_machine.travel(env.THURSDAY, tick=False):
        flags.sync_completed()
        flags.drain()
        assert note.status()["invite"] is False
    with time_machine.travel(env.THURSDAY + timedelta(days=13), tick=False):
        assert note.status()["invite"] is False
    with time_machine.travel(env.THURSDAY + timedelta(days=14), tick=False):
        assert note.status()["invite"] is True
        note.decline_invite()
        assert note.status()["invite"] is False
        note.delete_all()
    with time_machine.travel(env.THURSDAY + timedelta(days=99), tick=False):
        flags.sync_completed()
        flags.drain()
        assert note.status()["invite"] is False


def test_turning_on_answers_the_invitation():
    note.switch(True)
    assert note.switch(False).invite_answered


def test_a_new_schema_needs_a_new_consent(monkeypatch):
    with time_machine.travel(env.THURSDAY, tick=False):
        _on("chats")
        changed = schema.Schema(2, *list(vars(schema.load()).values())[1:])
        monkeypatch.setattr(schema, "load", lambda: changed)
        assert note.status()["on"] is False
        flags.use("search")
        flags.drain()
        assert store.read().week.features == ("chats",)
        assert note.preview()["features"] == DEFAULTS_ON
    with time_machine.travel(env.MONDAY, tick=False):
        assert note.settle().due is None
        assert note.status()["invite"] is False


# --- where the app notes a problem ---


@pytest.fixture
def seen(monkeypatch):
    found: list[str] = []
    monkeypatch.setattr(flags, "problem", found.append)
    monkeypatch.setattr(flags, "sync_completed", lambda: found.append("synced"))
    return found


def test_a_file_set_aside_is_a_recovered_file(seen, tmp_path):
    damaged = tmp_path / "x.json"
    damaged.write_text("{", encoding="utf-8")
    quarantine.set_aside(damaged, kind="transcript")
    quarantine.forget("transcript")
    assert seen == ["file_recovered"]


def test_damaged_settings_are_unreadable_settings(seen, tmp_path):
    (tmp_path / "settings.json").write_text("{", encoding="utf-8")
    settings_store.read_config_sync()
    quarantine.forget("settings")
    assert seen == ["settings_unreadable"]


def test_a_lost_sign_in_is_noted_when_it_is_marked(seen, monkeypatch):
    async def no_toast(service):
        return None

    monkeypatch.setattr(session_alert, "_toast", no_toast)
    monkeypatch.setattr(session_alert, "schedule_refresh", lambda: None)
    asyncio.run(session_alert.report("hinatazaka46", "expired"))
    asyncio.run(session_alert.report("hinatazaka46", "expired"))
    assert seen == ["sign_in_lost"]


@pytest.mark.parametrize(
    ("kind", "outcome", "expected"),
    [
        (KIND_SYNC, "complete", ["synced"]),
        (KIND_SYNC, "error", ["sync_failed"]),
        (KIND_SYNC, "cancelled", []),
        ("verify", "error", []),
    ],
)
def test_a_finished_sync_is_noted(seen, kind, outcome, expected):
    job = SyncJob(service="hinatazaka46", kind=kind)
    SyncCoordinator()._end_job(job, outcome, 0.0)
    assert seen == expected


def test_an_unfinished_update_is_noted(seen, monkeypatch):
    from backend.api import version

    handover = SimpleNamespace(from_version=version.APP_VERSION, to_version="9.9.9")
    monkeypatch.setattr(version, "read_handover", lambda: handover)
    monkeypatch.setattr(version, "finished_download_versions", lambda: [])
    monkeypatch.setattr(version, "cleanup_upgrade_files", lambda keep: None)
    monkeypatch.setattr(version, "_upgrade_notice", None)
    version.settle_previous_upgrade()
    assert seen == ["update_unfinished"]


@pytest.mark.parametrize(
    ("fails", "reason", "expected"),
    [
        (True, None, ["sign_in_not_kept"]),
        (False, "not_written", ["sign_in_not_kept"]),
        (False, "not_confirmed", []),
        (False, "not_held", []),
        (False, None, []),
    ],
)
def test_only_a_sign_in_that_was_not_written_is_noted(
    seen, monkeypatch, fails, reason, expected
):
    from backend.services import auth_service, session_store

    def save(*args, **kwargs):
        if fails:
            raise OSError("refused")

    monkeypatch.setattr(auth_service, "_open_store", lambda: None)
    monkeypatch.setattr(session_store, "save", save)
    monkeypatch.setattr(session_store, "not_stored_reason", lambda group: reason)
    service = auth_service.AuthService()
    try:
        service._save_credentials("hinatazaka46", {})
    except OSError:
        assert fails
    assert seen == expected


def test_no_log_line_holds_a_number_or_a_value():
    with capture_logs() as logs:
        with time_machine.travel(env.THURSDAY, tick=False):
            _on("transcription")
            flags.problem("page_crash")
            flags.drain()
        with time_machine.travel(env.MONDAY, tick=False):
            made = json.loads(note.settle().due.note.body)
            note.delete_all()
            note.decline_invite()
    dropped = [e["reason"] for e in logs if e["event"] == "usage_note_dropped"]
    assert dropped == ["deleted"]
    assert "usage_invite_answered" in [e["event"] for e in logs]
    text = repr(logs)
    assert logs
    for value in (made["id"], "transcription", "page_crash", "2026-W53"):
        assert value not in text
