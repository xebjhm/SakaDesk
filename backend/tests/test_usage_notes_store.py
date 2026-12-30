"""The usage notes' schema, file and flags."""

from __future__ import annotations

import json
import sys
from datetime import datetime, timedelta, timezone

import pytest
import time_machine
from structlog.testing import capture_logs

from backend.services import usage_notes
from backend.services.usage_notes import flags, note, schema, store
from backend.tests import usage_notes_env as env

ID = "0123456789abcdef0123456789abcdef"
OTHER_ID = "f" * 32


@pytest.fixture(autouse=True)
def path(monkeypatch, tmp_path):
    yield env.prepare(monkeypatch, tmp_path)
    env.reset()


# --- the schema and the weeks ---


def test_the_schema_is_found_in_the_repository_and_when_frozen(monkeypatch, tmp_path):
    assert schema.schema_path().is_file()
    assert schema.load().version == 1
    monkeypatch.setattr(sys, "_MEIPASS", str(tmp_path), raising=False)
    assert schema.schema_path() == tmp_path / "data" / "usage" / "schema.json"


def test_the_build_puts_the_schema_where_the_frozen_app_looks():
    spec = schema.schema_path().parents[2] / "tooling" / "build_windows.spec"
    text = spec.read_text(encoding="utf-8")
    assert "'data' / 'usage' / 'schema.json'), 'data/usage')" in text
    assert schema.BUNDLE_DIR == "data/usage"


@pytest.mark.parametrize(
    ("moment", "week"),
    [
        (datetime(2026, 12, 27, 23, 59, 59, tzinfo=timezone.utc), "2026-W52"),
        (datetime(2026, 12, 28, tzinfo=timezone.utc), "2026-W53"),
        (datetime(2027, 1, 3, 23, 59, 59, tzinfo=timezone.utc), "2026-W53"),
        (datetime(2027, 1, 4, tzinfo=timezone.utc), "2027-W01"),
        # Monday morning in Japan is still Sunday in UTC.
        (
            datetime(2027, 1, 4, 8, 0, tzinfo=timezone(timedelta(hours=9))),
            "2026-W53",
        ),
    ],
)
def test_weeks_are_iso_weeks_in_utc(moment, week):
    assert schema.week_of(moment) == week


def test_the_week_after_crosses_the_year():
    assert schema.next_week("2026-W52") == "2026-W53"
    assert schema.next_week("2026-W53") == "2027-W01"
    assert schema.week_end("2026-W53") == datetime(2027, 1, 4, tzinfo=timezone.utc)


@pytest.mark.parametrize("week", ["2027-W53", "2026-W00", "2026-W5", "", None, 3])
def test_a_week_that_does_not_exist_is_none(week):
    assert not schema.is_week(week)


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        ({"schema": 2}, "schema"),
        ({"week": "2027-W53"}, "week"),
        ({"id": None}, "id"),
        ({"version": "0.7.0rc1"}, "version"),
        ({"version": "0.7.٣"}, "version"),
        ({"windows": "7"}, "windows"),
        ({"language": "fr"}, "language"),
        ({"features": ["さくら"]}, "features"),
        ({"features": ["chats", "chats"]}, "features"),
        ({"features": ["blogs", "chats"]}, "features"),
        ({"problems": ["boom"]}, "problems"),
        ({"member": "x"}, "fields"),
    ],
)
def test_only_listed_values_pass(change, reason):
    good = {
        "schema": 1,
        "week": "2026-W53",
        "id": ID,
        "version": "0.7.0",
        "windows": "11",
        "language": "ja",
        "features": ["chats", "blogs"],
        "problems": [],
    }
    assert json.loads(schema.encode(good)) == good
    with pytest.raises(schema.NoteRefused, match=f"^{reason}$"):
        schema.encode({**good, **change})


# --- the file ---


def _full_state() -> store.State:
    body = json.dumps({"week": "2026-W53", "id": ID})
    kept = store.kept_note(body)
    return store.State(
        on=True,
        agreed_schema=1,
        first_sync=env.THURSDAY.date(),
        invite_answered=True,
        week=store.Week(
            "2027-W01",
            ("chats",),
            ("page_crash",),
            store.Facts("0.7.0", "11", "ja", ("tray",)),
        ),
        last_week="2026-W53",
        due=store.DueNote(kept, env.MONDAY, failures=2),
        sent=(store.KeptNote(body, "2026-W53", ID, unsure=True),),
        forget=(
            store.Forget(OTHER_ID, twice=True),
            store.Forget(OTHER_ID, twice=False, after=env.MONDAY),
        ),
        ask_from=env.MONDAY,
        asked_open=True,
    )


def test_a_state_reads_back_as_it_was_written(path):
    state = _full_state()
    store.change(lambda _: state)
    assert store.read() == state
    assert list(path.parent.glob("*.tmp")) == []


def test_a_missing_file_is_off_and_no_read_makes_it(path):
    assert not store.is_on(store.read())
    assert note.status() == env.STATUS_OFF
    note.sent_notes()
    note.preview()
    note.settle()
    assert not path.exists()


def test_a_state_never_shows_its_content():
    state = _full_state()
    shown = repr(state) + repr(state.due) + repr(state.sent) + repr(state.forget)
    assert ID not in shown and OTHER_ID not in shown and "chats" not in shown


@pytest.mark.parametrize(
    ("content", "reason"),
    [
        (b"", "not_json"),
        (b'{"forget": [{"id": "' + ID.encode() + b'"', "not_json"),
        (b"\xff\xfe\x00", "not_json"),
        (b"[]", "not_object"),
        (b'{"format": 2}', "format"),
        (b'{"format": 1, "on": true}', "content"),
    ],
)
def test_a_damaged_file_is_off_said_once_and_left_alone(path, content, reason):
    path.write_bytes(content)
    with capture_logs() as logs, time_machine.travel(env.THURSDAY, tick=False):
        flags.use("chats")
        flags.sync_completed()
        flags.drain()
        note.settle()
        assert note.status() == {**env.STATUS_OFF, "unreadable": True}
        assert note.sent_notes() == []
    assert path.read_bytes() == content
    (line,) = [e for e in logs if e["event"] == "usage_notes_file_unreadable"]
    assert line["reason"] == reason
    assert ID not in repr(logs)


def test_one_bad_entry_makes_the_whole_file_unreadable(path):
    store.change(lambda _: _full_state())
    raw = json.loads(path.read_text(encoding="utf-8"))
    raw["forget"][0]["id"] = "短い"
    path.write_text(json.dumps(raw), encoding="utf-8")
    assert store.read().trouble == "content"


@pytest.mark.parametrize(
    "act",
    [
        note.delete_all,
        note.decline_invite,
        lambda: note.switch(True),
        lambda: note.switch(False),
    ],
)
def test_the_users_change_keeps_every_legible_number_for_deletion(path, act):
    store.change(lambda _: _full_state())
    path.write_text(path.read_text(encoding="utf-8")[:-5], encoding="utf-8")
    with capture_logs() as logs:
        act()
    state = store.read()
    assert state.trouble is None and state.invite_answered
    assert {(f.id, f.twice) for f in state.forget} == {(ID, True), (OTHER_ID, True)}
    (line,) = [e for e in logs if e["event"] == "usage_notes_file_replaced"]
    assert line["count"] == 2
    assert ID not in repr(logs) and OTHER_ID not in repr(logs)


def test_a_file_that_cannot_be_opened_is_never_replaced(path, monkeypatch):
    store.change(lambda _: _full_state())
    before = path.read_bytes()

    def held(step):
        raise PermissionError

    with monkeypatch.context() as patched:
        patched.setattr(store, "retry_held", held)
        assert note.status()["unreadable"] is True
        with pytest.raises(store.FileHeld):
            note.delete_all()
        # What happens meanwhile is not known to be unwanted, so it waits.
        with time_machine.travel(env.MONDAY, tick=False):
            flags.use("search")
            flags.drain()
        assert flags._waiting
    assert path.read_bytes() == before
    with time_machine.travel(env.MONDAY, tick=False):
        flags.drain()
    assert store.read().week.features == ("chats", "search")


def test_a_write_is_flushed_and_a_failed_one_leaves_the_old_file(path, monkeypatch):
    synced = []
    monkeypatch.setattr(store.os, "fsync", synced.append)
    store.change(lambda _: _full_state())
    assert len(synced) == 1
    before = path.read_bytes()

    def fails(fd):
        raise OSError("disk full")

    monkeypatch.setattr(store.os, "fsync", fails)
    with pytest.raises(OSError):
        store.change(lambda _: store.State())
    assert path.read_bytes() == before
    assert list(path.parent.glob("*.tmp")) == []


# --- the flags ---


def test_nothing_is_kept_without_an_address(path, monkeypatch):
    monkeypatch.setattr(usage_notes, "RECEIVER_URL", None)
    flags.use("chats")
    flags.problem("sync_failed")
    flags.sync_completed()
    assert not flags._waiting and flags._sync_day is None
    flags.drain()
    assert not path.exists()


@pytest.mark.parametrize("reason", ["test", "development", "version_form"])
def test_a_run_that_takes_no_part_records_nothing(path, monkeypatch, reason):
    with time_machine.travel(env.THURSDAY, tick=False):
        note.switch(True)
        before = path.read_bytes()
        flags.reset_for_tests()
        if reason == "test":
            monkeypatch.setattr(
                "backend.services.auto_sync_scheduler.scheduler_allowed_in_env",
                lambda: False,
            )
        elif reason == "development":
            monkeypatch.setattr(usage_notes, "sys", object())
        else:
            monkeypatch.setattr(note, "APP_VERSION", "0.7.0rc1")
        flags.use("chats")
        flags.sync_completed()
        flags.drain()
        flags.use("blogs")
        assert not flags._waiting
        note.settle()
    with time_machine.travel(env.MONDAY, tick=False):
        note.settle()
    assert path.read_bytes() == before


def test_nothing_is_kept_while_off(path):
    flags.use("chats")  # not known yet whether the notes are on: it waits
    flags.drain()
    assert not path.exists()
    flags.use("blogs")
    assert not flags._waiting


@time_machine.travel(env.THURSDAY, tick=False)
def test_flags_from_before_the_first_read_are_written_once(path, monkeypatch):
    note.switch(True)
    flags.reset_for_tests()  # a new start
    flags.problem("update_unfinished")
    flags.use("search")
    flags.use("chats")
    flags.drain()
    week = store.read().week
    assert (week.features, week.problems) == (
        ("chats", "search"),
        ("update_unfinished",),
    )
    woken = []
    flags.set_listener(lambda: woken.append(1))
    flags.use("chats")
    assert not woken and not flags._waiting
    flags.use("blogs")
    flags.use("blogs")
    assert woken == [1]


@time_machine.travel(env.THURSDAY, tick=False)
def test_a_flag_never_raises_and_waits_when_it_cannot_be_written(monkeypatch):
    note.switch(True)

    def closed():
        raise RuntimeError("Event loop is closed")

    flags.set_listener(closed)
    flags.use("chats")
    with monkeypatch.context() as patched:

        def full(path, data):
            raise OSError("disk full")

        patched.setattr(store, "_write", full)
        flags.drain()
    assert store.read().week.features == ()
    flags.drain()
    assert store.read().week.features == ("chats",)


@pytest.mark.parametrize("seen_off", [True, False])
@time_machine.travel(env.THURSDAY, tick=False)
def test_what_happened_while_off_is_not_recorded_after_turning_on(
    path, monkeypatch, seen_off
):
    """Noted while the file was held, so while it was not known that they were off."""
    note.decline_invite()
    flags.reset_for_tests()

    def held(step):
        raise PermissionError

    with monkeypatch.context() as patched:
        patched.setattr(store, "retry_held", held)
        note.status()
        flags.use("chats")
        flags.drain()
        assert flags._waiting
    if seen_off:
        note.status()
        assert not flags._waiting
    note.switch(True)
    assert "chats" not in note.preview()["features"]


@pytest.mark.parametrize("fails", [True, False])
@time_machine.travel(env.THURSDAY, tick=False)
def test_turning_off_during_a_drain_drops_what_it_took(monkeypatch, fails):
    note.switch(True)
    flags.use("chats")
    real = note.keep_flags

    def interrupted(*args):
        note.switch(False)
        note.switch(True)
        if fails:
            raise OSError("disk full")
        real(*args)

    with monkeypatch.context() as patched:
        patched.setattr(note, "keep_flags", interrupted)
        flags.drain()
    assert not flags._waiting
    assert "chats" not in note.preview()["features"]


@time_machine.travel(env.THURSDAY, tick=False)
def test_the_first_sync_day_waits_while_off():
    """Off drops the flags only: the day is for the invitation."""
    flags.sync_completed()
    note.status()
    flags.drain()
    assert store.read().first_sync == env.THURSDAY.date()


def test_without_a_readable_schema_turning_off_still_works(monkeypatch):
    note.switch(True)

    def missing():
        raise FileNotFoundError

    monkeypatch.setattr(schema, "load", missing)
    assert note.switch(False).on is False


@time_machine.travel(env.THURSDAY, tick=False)
def test_a_switch_or_an_unknown_value_is_never_a_flag():
    note.switch(True)
    flags.use("tray")
    flags.use("そらまめ")
    flags.problem("そらまめ")
    flags.drain()
    week = store.read().week
    assert (week.features, week.problems) == ((), ())


@time_machine.travel(env.THURSDAY, tick=False)
def test_turning_off_and_on_starts_the_week_again():
    note.switch(True)
    flags.use("chats")
    flags.drain()
    flags.use("blogs")
    note.switch(False)
    assert store.read().week is None and not flags._waiting
    note.switch(True)
    assert store.read().week.features == ()
    flags.use("chats")
    flags.drain()
    assert store.read().week.features == ("chats",)


@time_machine.travel(env.THURSDAY, tick=False)
def test_the_first_sync_day_is_kept_once_also_while_off():
    flags.sync_completed()
    flags.drain()
    with time_machine.travel(env.THURSDAY + timedelta(days=3), tick=False):
        flags.sync_completed()
        flags.drain()
    assert store.read().first_sync == env.THURSDAY.date()
