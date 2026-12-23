"""Memories notification scheduler (``backend/services/memories/notify_scheduler.py``).

``tick()`` is driven directly with an injected clock (``time_machine`` with
``tick=False``), a recording ``send``, a fake ``load_settings`` and a synthetic
archive in a tmp output dir. The loop tests use a fake ``sleep`` that records
the waits and moves the travelled clock.
"""

from __future__ import annotations

import asyncio
import json
import re
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
import time_machine
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

from backend.services import app_state, settings_store, shutdown_state
from backend.services.memories import index as mi
from backend.services.memories import notify_content as nc
from backend.services.memories import notify_scheduler as ns
from backend.services.memories import oshi as oshi_mod
from backend.services.memories import people, recap
from backend.tests.memories_archive import (
    msg,
    unplug,
    write_room,
    write_side_inputs,
)

HINATA = "hinatazaka46"
HINATA_NAME = "日向坂46"
SORA = "messages/34 空野 ひかり/58 空野 ひかり"
KUMO = "messages/40 雲井 つばさ/64 雲井 つばさ"
NAMES = ("空野", "雲井", "ひかり", "つばさ")
WORDS = "ありがとう、またね"
JST = ZoneInfo("Asia/Tokyo")
CODE_RE = re.compile(r"^(\*|[a-z0-9_:.\-]{0,64})$")


def jst(y, mo, d, h=0, mi_=0, s=0):
    return datetime(y, mo, d, h, mi_, s, tzinfo=JST).astimezone(timezone.utc)


NOON = jst(2026, 11, 10, 12)


# --- fixtures ---------------------------------------------------------------------------


@pytest.fixture(autouse=True)
def safe_logs():
    """Across every test: scheduler events carry ids, codes and counts only."""
    with capture_logs() as logs:
        yield logs
    for event in logs:
        name = event["event"]
        if not name.startswith(("memories_notify", "memories_card")):
            continue
        for key, value in event.items():
            if key in ("event", "log_level") or value is None:
                continue
            if isinstance(value, (bool, int, float)):
                continue
            assert isinstance(value, str), (name, key)
            if key == "where":
                assert re.fullmatch(r"[A-Za-z0-9_.:]{1,160}", value)
                continue
            if key == "error_type":
                assert re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,63}", value)
                continue
            assert CODE_RE.match(value), (name, key, value)
            for bad in NAMES:
                assert bad not in value


@pytest.fixture(autouse=True)
def _reset_shutdown():
    shutdown_state.reset_for_tests()
    yield
    shutdown_state.reset_for_tests()
    ns._active = None


@pytest.fixture
def out(tmp_path, monkeypatch):
    mi.set_db_path(tmp_path / "idx.db")
    app_state.set_db_path(tmp_path / "app.db")
    app_state.init_db()
    root = tmp_path / "out"
    monkeypatch.setattr(people, "output_dir", lambda: root)

    async def oshi(service):
        return {"空野ひかり"} if service == HINATA else set()

    monkeypatch.setattr(oshi_mod, "oshi_names", oshi)
    return root


@pytest.fixture
def svc(out):
    sdir = out / HINATA_NAME
    room(sdir, SORA, [msg(1, "2023-11-10T03:00:00Z", content=WORDS)])
    return sdir


def room(sdir, path, msgs):
    _, gid_group, mid_name = path.split("/")
    return write_room(sdir, gid_group, mid_name, msgs)


class Clock:
    """A travelled clock: ``now()`` is the travelled instant, ``move`` sets it."""

    def __init__(self, traveller):
        self._t = traveller

    def now(self):
        return datetime.now(timezone.utc)

    def move(self, when):
        self._t.move_to(when)


@pytest.fixture
def clock():
    with time_machine.travel(NOON, tick=False) as t:
        yield Clock(t)


class Harness:
    def __init__(self, clock, **settings):
        self.clock = clock
        self.settings = {**settings_store._SETTINGS_DEFAULTS, **settings}
        self.sent: list = []
        self.in_memories = False
        self.send_result = True
        self.syncing: set[str] = set()  # services with a sync running or queued
        # (service, year) the recap preparation has not finished; every other
        # year reads as prepared
        self.unprepared: set[tuple[str, int]] = set()
        self.prepared_asked: list[tuple[str, int, datetime]] = []

    def prepared(self, service, year, now):
        self.prepared_asked.append((service, year, now))
        return (service, year) not in self.unprepared

    async def load(self):
        return dict(self.settings)

    async def send(self, plan):
        self.sent.append(plan)
        return self.send_result

    def make(self, services=(HINATA,), **kw):
        kw.setdefault("clock", self.clock.now)
        kw.setdefault("load_settings", self.load)
        kw.setdefault("send", self.send)
        kw.setdefault("in_memories", lambda: self.in_memories)
        kw.setdefault("sync_in_progress", lambda service: service in self.syncing)
        kw.setdefault("recap_prepared", self.prepared)
        return ns.MemoriesNotifyScheduler(list(services), **kw)


@pytest.fixture
def h(clock, svc):
    return Harness(clock)


def rows():
    with closing(app_state._connect()) as c:
        return {
            (k, s, sub, occ): outcome
            for k, s, sub, occ, outcome in c.execute(
                "SELECT kind, service, subject, occasion, outcome "
                "FROM memories_notify_log"
            )
        }


def skips(logs, reason):
    return [
        e
        for e in logs
        if e["event"] == "memories_notify_skip" and e.get("reason") == reason
    ]


def kinds(plans):
    return [p.kind for p in plans]


# --- On This Day: the slot, the ledger, catch-up ------------------------------------------


@pytest.mark.asyncio
async def test_on_this_day_fires_at_the_slot_once(h):
    s = h.make()
    h.clock.move(jst(2026, 11, 10, 11, 59, 59))
    r = await s.tick()
    assert h.sent == [] and r.sent == 0
    h.clock.move(NOON)
    r = await s.tick()
    assert kinds(h.sent) == ["on_this_day"] and r.sent == 1 and r.due == 1
    assert rows()[("on_this_day", "*", "", "2026-11-10")] == "sent"
    h.clock.move(jst(2026, 11, 10, 12, 15))
    await s.tick()
    assert len(h.sent) == 1


@pytest.mark.asyncio
async def test_next_in_s_points_at_the_slot(h):
    h.clock.move(jst(2026, 11, 10, 11, 59))
    r = await h.make().tick()
    assert r.next_in_s == 60


@pytest.mark.asyncio
async def test_restart_the_same_day_sends_nothing(h, safe_logs):
    await h.make().tick()
    assert len(h.sent) == 1
    h.clock.move(jst(2026, 11, 10, 15))
    await h.make().tick()  # a new instance on the same DB
    assert len(h.sent) == 1
    assert any(e["kind"] == "on_this_day" for e in skips(safe_logs, "already_done"))


@pytest.mark.asyncio
async def test_missed_slot_catches_up_the_same_day_only(h):
    h.clock.move(jst(2026, 11, 11, 9))
    await h.make().tick()
    assert h.sent == []  # 11-10 is gone; 11-11's slot is ahead
    assert rows() == {}
    h.clock.move(jst(2026, 11, 10, 18))
    await h.make().tick()
    assert kinds(h.sent) == ["on_this_day"]
    assert h.sent[0].occasion == "2026-11-10"


@pytest.mark.asyncio
async def test_no_moment_today_records_empty(h, safe_logs):
    h.clock.move(jst(2026, 11, 11, 12))
    await h.make().tick()
    assert h.sent == []
    assert rows() == {("on_this_day", "*", "", "2026-11-11"): "empty"}
    assert skips(safe_logs, "empty")


def _unreachable(monkeypatch, folder):
    """Listing ``folder`` or anything below it raises ``PermissionError`` (a
    share or drive that cannot be reached); returns the put-back callable."""
    real = mi.os.scandir

    def scandir(path):
        p = Path(path)
        if p == folder or folder in p.parents:
            raise PermissionError(path)
        return real(path)

    monkeypatch.setattr(mi.os, "scandir", scandir)
    return lambda: monkeypatch.setattr(mi.os, "scandir", real)


@pytest.mark.asyncio
async def test_on_this_day_while_the_archive_is_away_stays_owed(
    h, out, svc, safe_logs, monkeypatch
):
    """A listing that was not whole cannot say there is no moment today: the
    day is not recorded, and the toast goes out once the archive is back."""
    await mi.build_all(svc)  # her room was indexed, then the archive is away
    plug_in = unplug(out, monkeypatch)
    s = h.make()
    await s.tick()
    h.clock.move(jst(2026, 11, 10, 12, 5))
    await s.tick()
    assert h.sent == [] and rows() == {}
    assert not skips(safe_logs, "empty")
    owed = [e for e in skips(safe_logs, "rooms_unlisted") if e["kind"] == "on_this_day"]
    assert [e["count"] for e in owed] == [1]
    plug_in()
    h.clock.move(jst(2026, 11, 10, 12, 10))
    await s.tick()
    h.clock.move(jst(2026, 11, 10, 12, 15))
    await s.tick()
    assert kinds(h.sent) == ["on_this_day"]
    assert rows() == {("on_this_day", "*", "", "2026-11-10"): "sent"}


@pytest.mark.asyncio
async def test_on_this_day_while_messages_is_gone_records_empty(h, svc, safe_logs):
    """The storage can be listed and her ``messages`` folder is not there: a
    whole, empty listing, so the day is empty (not owed for good)."""
    await mi.build_all(svc)
    (svc / "messages").rename(svc / "messages.old")
    await h.make().tick()
    assert h.sent == []
    assert rows() == {("on_this_day", "*", "", "2026-11-10"): "empty"}
    assert not skips(safe_logs, "rooms_unlisted")


async def _owed_then_sent_once(h, safe_logs, put_back) -> None:
    """Two ticks while the archive is out of reach: nothing sent, nothing
    recorded; then ``put_back()`` and two more ticks: sent once."""
    s = h.make()
    await s.tick()
    h.clock.move(jst(2026, 11, 10, 12, 5))
    await s.tick()
    assert h.sent == [] and rows() == {}
    assert not skips(safe_logs, "empty")
    owed = [e for e in skips(safe_logs, "rooms_unlisted") if e["kind"] == "on_this_day"]
    assert len(owed) == 1  # one line, throttled
    put_back()
    h.clock.move(jst(2026, 11, 10, 12, 10))
    await s.tick()
    h.clock.move(jst(2026, 11, 10, 12, 15))
    await s.tick()
    assert kinds(h.sent) == ["on_this_day"]
    assert rows() == {("on_this_day", "*", "", "2026-11-10"): "sent"}


@pytest.mark.asyncio
async def test_on_this_day_while_the_service_folder_is_away_stays_owed(
    h, svc, safe_logs, monkeypatch
):
    await mi.build_all(svc)  # her room was indexed, then the folder is away
    put_back = _unreachable(monkeypatch, svc)
    await _owed_then_sent_once(h, safe_logs, put_back)


@pytest.mark.asyncio
async def test_on_this_day_while_the_output_folder_is_away_stays_owed(
    h, out, svc, safe_logs, monkeypatch
):
    await mi.build_all(svc)  # an unplugged drive takes the output folder
    await _owed_then_sent_once(h, safe_logs, unplug(out, monkeypatch))


@pytest.mark.asyncio
async def test_an_owed_on_this_day_that_lapses_at_midnight_leaves_one_line(
    h, out, svc, safe_logs, monkeypatch
):
    """Still owed when the JST day ends: no row, nothing sent, one line."""
    await mi.build_all(svc)
    unplug(out, monkeypatch)
    s = h.make()
    await s.tick()
    h.clock.move(jst(2026, 11, 10, 23, 59))
    await s.tick()
    assert not skips(safe_logs, "owed_lapsed")
    h.clock.move(jst(2026, 11, 11, 0, 5))
    await s.tick()
    h.clock.move(jst(2026, 11, 11, 0, 10))
    await s.tick()
    (lapsed,) = skips(safe_logs, "owed_lapsed")
    assert (lapsed["kind"], lapsed["occasion"]) == ("on_this_day", "2026-11-10")
    assert h.sent == [] and rows() == {}


@pytest.mark.asyncio
async def test_a_card_check_waits_for_a_whole_listing(
    h, out, svc, safe_logs, monkeypatch
):
    """No card check from a listing that is not whole; the first-tick check
    stays due and runs once the archive is back."""
    await mi.build_all(svc)
    plug_in = unplug(out, monkeypatch)
    s = h.make()
    await s.tick()
    assert not [e for e in safe_logs if e["event"] == "memories_card_check"]
    plug_in()
    h.clock.move(jst(2026, 11, 10, 12, 5))
    await s.tick()
    checks = [e for e in safe_logs if e["event"] == "memories_card_check"]
    assert [e["service"] for e in checks] == [HINATA]


@pytest.mark.asyncio
async def test_on_this_day_while_its_listing_raises_stays_owed(
    h, svc, safe_logs, monkeypatch
):
    await mi.build_all(svc)
    real = mi.list_members_checked
    broken = [True]

    async def listing(sdir):
        if broken[0]:
            raise OSError("listing failed")
        return await real(sdir)

    monkeypatch.setattr(mi, "list_members_checked", listing)
    await _owed_then_sent_once(h, safe_logs, lambda: broken.__setitem__(0, False))
    assert failures(safe_logs, "list") == [("*", HINATA)]  # throttled


@pytest.mark.asyncio
async def test_on_this_day_while_her_room_is_out_of_reach_stays_owed(h, svc, safe_logs):
    """The listing is whole, but the room holding the day's moment cannot be
    read just now: the day may only look empty, so it stays owed, and the
    toast goes out once her file is back the same day."""
    await mi.build_all(svc)
    path = svc / SORA / "messages.json"
    path.rename(path.with_name("messages.json.tmp"))
    s = h.make()
    await s.tick()
    h.clock.move(jst(2026, 11, 10, 12, 5))
    await s.tick()
    assert h.sent == [] and rows() == {}
    assert not skips(safe_logs, "empty")
    owed = [
        e for e in skips(safe_logs, "room_out_of_reach") if e["kind"] == "on_this_day"
    ]
    assert [(e["count"], e["log_level"]) for e in owed] == [(1, "info")]  # throttled
    path.with_name("messages.json.tmp").rename(path)
    h.clock.move(jst(2026, 11, 10, 12, 10))
    await s.tick()
    assert kinds(h.sent) == ["on_this_day"]
    assert rows() == {("on_this_day", "*", "", "2026-11-10"): "sent"}


@pytest.mark.asyncio
async def test_on_this_day_with_nothing_archived_records_empty(h, svc, safe_logs):
    """Nothing archived yet is a whole, empty listing: the day is empty."""
    (svc / "messages").rename(svc / "messages.gone")
    await h.make().tick()
    assert h.sent == []
    assert rows() == {("on_this_day", "*", "", "2026-11-10"): "empty"}
    assert not skips(safe_logs, "rooms_unlisted")


@pytest.mark.asyncio
async def test_slot_setting_moves_the_fire(h):
    h.settings["memories_notify_time"] = "18:00"
    s = h.make()
    await s.tick()
    assert h.sent == []
    h.clock.move(jst(2026, 11, 10, 18))
    await s.tick()
    assert kinds(h.sent) == ["on_this_day"]


@pytest.mark.asyncio
async def test_local_zone_does_not_move_the_jst_slot(out, svc):
    """Machine in New York across its DST end (11-01 02:00 local): 12:00 JST
    is 03:00 UTC on both sides."""
    ny = ZoneInfo("America/New_York")
    room(
        svc,
        KUMO,
        [
            msg(1, "2024-11-01T03:00:00Z", content=WORDS),
            msg(2, "2024-11-02T03:00:00Z", content=WORDS),
        ],
    )
    edt = datetime(2026, 10, 31, 22, 59, 59, tzinfo=ny)  # 11-01 02:59:59 UTC
    with time_machine.travel(edt, tick=False) as t:
        hh = Harness(Clock(t))
        s = hh.make()
        await s.tick()
        assert hh.sent == []
        t.move_to(datetime(2026, 10, 31, 23, 0, tzinfo=ny))  # EDT, 03:00 UTC
        await s.tick()
        assert [p.occasion for p in hh.sent] == ["2026-11-01"]
        t.move_to(datetime(2026, 11, 1, 21, 59, 59, tzinfo=ny))  # EST, 02:59:59 UTC
        await s.tick()
        assert len(hh.sent) == 1
        t.move_to(datetime(2026, 11, 1, 22, 0, tzinfo=ny))  # EST, 03:00 UTC
        assert datetime.now(timezone.utc).hour == 3
        await s.tick()
        assert [p.occasion for p in hh.sent] == ["2026-11-01", "2026-11-02"]


# --- birthdays ----------------------------------------------------------------------------


@pytest.fixture
def bday(out, clock):
    sdir = out / HINATA_NAME
    room(sdir, SORA, [msg(1, "2023-01-05T03:00:00Z", content=WORDS)])
    write_side_inputs(sdir, birthdays={"空野ひかり": "2002-09-10"})
    return Harness(clock, memories_notify_on_this_day=False)


@pytest.mark.asyncio
async def test_birthday_fires_at_midnight_jst(bday):
    s = bday.make()
    bday.clock.move(jst(2026, 9, 9, 12))
    await s.tick()
    assert kinds(bday.sent) == ["birthday_soon"]  # the 1-day reminder
    assert bday.sent[0].occasion == "2026-09-10:1"
    bday.clock.move(jst(2026, 9, 9, 23, 59, 59))
    await s.tick()
    assert len(bday.sent) == 1
    bday.clock.move(jst(2026, 9, 10))
    await s.tick()
    assert kinds(bday.sent) == ["birthday_soon", "birthday"]
    assert rows()[("birthday", HINATA, "58", "2026-09-10")] == "sent"


@pytest.mark.asyncio
async def test_leap_day_birthday_falls_on_feb_28(out, clock):
    sdir = out / HINATA_NAME
    room(sdir, SORA, [msg(1, "2023-01-05T03:00:00Z", content=WORDS)])
    write_side_inputs(sdir, birthdays={"空野ひかり": "2004-02-29"})
    hh = Harness(clock, memories_notify_on_this_day=False)
    hh.clock.move(jst(2027, 2, 28))
    await hh.make().tick()
    assert kinds(hh.sent) == ["birthday"]
    hh.clock.move(jst(2027, 3, 1, 12))
    await hh.make().tick()
    assert len(hh.sent) == 1


@pytest.mark.asyncio
async def test_graduated_birthday_is_recorded_skipped(out, clock, safe_logs):
    sdir = out / HINATA_NAME
    room(sdir, KUMO, [msg(1, "2023-01-05T03:00:00Z", content=WORDS)])
    write_side_inputs(
        sdir, birthdays={"雲井つばさ": "1999-04-27"}, closed_groups=["40"]
    )
    hh = Harness(clock, memories_notify_on_this_day=False)
    hh.clock.move(jst(2026, 4, 27))
    await hh.make().tick()
    assert hh.sent == []
    assert rows() == {("birthday", HINATA, "64", "2026-04-27"): "skipped"}
    await hh.make().tick()
    assert len(skips(safe_logs, "graduated")) == 1  # not re-logged every tick


def _partial_scan(monkeypatch, without_group: str):
    """A failed scan that lists every room but those of ``without_group``;
    returns the put-back callable."""
    real = mi._scan_rooms

    def partial(service_data_dir, *, fresh=True):
        rooms, _ = real(service_data_dir, fresh=fresh)
        kept = tuple(r for r in rooms if not r[0].name.startswith(f"{without_group} "))
        return kept, "failed"

    monkeypatch.setattr(mi, "_scan_rooms", partial)
    return lambda: monkeypatch.setattr(mi, "_scan_rooms", real)


@pytest.mark.asyncio
async def test_a_birthday_from_a_failed_scan_stays_owed(
    out, clock, safe_logs, monkeypatch
):
    """Her closed group's room is listed, her open group's is not: she would
    read ``graduated`` and be recorded ``skipped`` for good. A listing that
    is not whole records nothing; the birthday is sent once it is whole."""
    sdir = out / HINATA_NAME
    room(sdir, KUMO, [msg(1, "2023-01-05T03:00:00Z", content=WORDS)])
    room(
        sdir, "messages/34 雲井 つばさ/66 雲井 つばさ", [msg(1, "2023-01-05T03:00:00Z")]
    )
    write_side_inputs(
        sdir, birthdays={"雲井つばさ": "1999-04-27"}, closed_groups=["40"]
    )
    hh = Harness(clock, memories_notify_on_this_day=False)
    hh.clock.move(jst(2026, 4, 27))
    s = hh.make()
    put_back = _partial_scan(monkeypatch, "34")
    await s.tick()
    hh.clock.move(jst(2026, 4, 27, 0, 5))
    await s.tick()
    assert hh.sent == [] and rows() == {}
    assert not skips(safe_logs, "graduated")
    held = [e for e in skips(safe_logs, "rooms_unlisted") if e["kind"] == "birthday"]
    assert [(e["service"], e["count"], e["log_level"]) for e in held] == [
        (HINATA, 1, "info")  # once, not every tick
    ]
    put_back()
    hh.clock.move(jst(2026, 4, 27, 0, 10))
    await s.tick()
    assert kinds(hh.sent) == ["birthday"]
    assert list(rows().values()) == ["sent"]


@pytest.mark.asyncio
async def test_an_anniversary_from_a_listing_that_is_not_whole_stays_owed(
    out, clock, safe_logs, monkeypatch
):
    """Her start may come from part of her rooms: nothing is recorded or
    sent from such a listing; the anniversary goes out once it is whole."""
    sdir = out / HINATA_NAME
    room(sdir, SORA, [msg(1, "2024-01-05T03:00:00Z", content=WORDS)])
    room(sdir, KUMO, [msg(1, "2024-01-05T03:00:00Z", content=WORDS)])
    write_side_inputs(sdir, sub_starts={"34": "2025-11-10", "40": "2025-11-10"})
    hh = Harness(clock, memories_notify_on_this_day=False)
    s = hh.make()
    put_back = _partial_scan(monkeypatch, "40")
    await s.tick()
    assert hh.sent == [] and rows() == {}
    held = [e for e in skips(safe_logs, "rooms_unlisted") if e["kind"] == "anniversary"]
    assert [(e["service"], e["count"]) for e in held] == [(HINATA, 1)]
    put_back()
    hh.clock.move(jst(2026, 11, 10, 12, 5))
    await s.tick()
    assert kinds(hh.sent) == ["anniversary"]
    got = rows()
    assert got[("anniversary", HINATA, "58", "y1@2026-11-10")] == "sent"
    assert got[("anniversary", HINATA, "64", "y1@2026-11-10")] == "sent"


@pytest.mark.asyncio
async def test_bad_birthday_is_logged_once(out, clock, safe_logs):
    sdir = out / HINATA_NAME
    room(sdir, SORA, [msg(1, "2023-01-05T03:00:00Z", content=WORDS)])
    write_side_inputs(sdir, birthdays={"空野ひかり": "not-a-date"})
    hh = Harness(clock, memories_notify_on_this_day=False)
    s = hh.make()
    await s.tick()
    await s.tick()
    assert [e["member_id"] for e in skips(safe_logs, "bad_birthday")] == ["58"]


# --- anniversaries --------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_anniversary_coalesces_and_claims_every_member(out, clock):
    sdir = out / HINATA_NAME
    room(sdir, SORA, [msg(1, "2024-01-05T03:00:00Z", content=WORDS)])
    room(sdir, KUMO, [msg(1, "2024-01-05T03:00:00Z", content=WORDS)])
    write_side_inputs(sdir, sub_starts={"34": "2025-11-10", "40": "2025-11-10"})
    hh = Harness(clock, memories_notify_on_this_day=False)
    await hh.make().tick()
    assert kinds(hh.sent) == ["anniversary"]
    got = rows()
    assert got[("anniversary", HINATA, "58", "y1@2026-11-10")] == "sent"
    assert got[("anniversary", HINATA, "64", "y1@2026-11-10")] == "sent"
    hh.clock.move(jst(2026, 11, 10, 13))
    await hh.make().tick()
    assert len(hh.sent) == 1


# --- recap ---------------------------------------------------------------------------------


def stub_recap_years(monkeypatch, years, whole=True):
    async def fake(sdir, *, now):
        return list(years), whole

    monkeypatch.setattr(recap, "recap_years_checked", fake)


@pytest.mark.asyncio
async def test_a_recap_year_from_an_incomplete_scan_is_asked_again(h, monkeypatch):
    stub_recap_years(monkeypatch, [], whole=False)  # a room could not be read
    h.settings["memories_notify_on_this_day"] = False
    h.clock.move(jst(2027, 1, 9, 8))
    sched = h.make()
    with capture_logs() as logs:
        await sched.tick()
        h.clock.move(jst(2027, 1, 9, 8, 30))  # inside the interval: no line
        await sched.tick()
        h.clock.move(jst(2027, 1, 9, 9, 1))  # past it: one more line
        await sched.tick()
    assert h.sent == [] and rows() == {}
    assert [e for e in logs if e["event"] == "memories_notify_failed"] == []
    skips = [
        (e["log_level"], e["kind"], e["service"], e["count"])
        for e in logs
        if e["event"] == "memories_notify_skip"
        and e.get("reason") == "recap_years_incomplete"
    ]
    assert skips == [("info", "recap", HINATA, 1)] * 2
    stub_recap_years(monkeypatch, [2026])  # the read works again
    h.clock.move(jst(2027, 1, 9, 9))
    await h.make().tick()
    assert [(p.kind, p.subject, p.occasion) for p in h.sent] == [
        ("recap", "ready", "2026")
    ]


@pytest.mark.asyncio
async def test_recap_ready_on_first_launch_in_january(h, monkeypatch):
    stub_recap_years(monkeypatch, [2026])
    h.settings["memories_notify_on_this_day"] = False
    h.clock.move(jst(2027, 1, 9, 8))
    await h.make().tick()
    assert [(p.kind, p.subject, p.occasion) for p in h.sent] == [
        ("recap", "ready", "2026")
    ]
    h.clock.move(jst(2027, 1, 20, 8))
    await h.make().tick()
    h.clock.move(jst(2027, 2, 1, 12))
    await h.make().tick()
    assert len(h.sent) == 1


@pytest.mark.asyncio
async def test_recap_open_only_with_a_recap(h, monkeypatch):
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2025])
    h.clock.move(jst(2026, 12, 1, 12))
    await h.make().tick()
    assert h.sent == []
    assert rows() == {}  # still owed: nothing terminal is recorded


def recap_sent(h):
    return [(p.kind, p.subject, p.occasion) for p in h.sent]


def on_finish(s):
    """An event set once ``s`` has written a toast's outcome (after the send)."""
    done = asyncio.Event()
    real = s._finish

    async def finish(keys, outcome):
        await real(keys, outcome)
        done.set()

    s._finish = finish
    return done


@pytest.mark.asyncio
async def test_recap_ready_waits_for_the_year_then_sends_once(h, monkeypatch):
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [])  # the first sync has not brought 2026 yet
    h.clock.move(jst(2027, 1, 1, 0, 5))
    s = h.make()
    with capture_logs() as logs:
        r = await s.tick()
    assert h.sent == [] and rows() == {}
    assert r.due == 1
    (quiet,) = skips(logs, "no_recap_yet")
    assert quiet["log_level"] == "debug"
    assert (quiet["kind"], quiet["service"], quiet["count"]) == ("recap", HINATA, 1)
    assert not [
        e
        for e in logs
        if e["event"] == "memories_notify_skip"
        and e["kind"] == "recap"
        and e["log_level"] != "debug"
    ]
    stub_recap_years(monkeypatch, [2026])  # the sync finished: the year qualifies
    h.clock.move(jst(2027, 1, 1, 0, 20))
    await s.tick()
    assert recap_sent(h) == [("recap", "ready", "2026")]
    assert rows() == {("recap", HINATA, "ready", "2026"): "sent"}
    h.clock.move(jst(2027, 1, 1, 0, 35))
    with capture_logs() as logs:
        await s.tick()
    assert len(h.sent) == 1
    assert [e["kind"] for e in skips(logs, "already_done")] == ["recap"]


@pytest.mark.asyncio
async def test_recap_open_waits_for_the_year_within_its_day(h, monkeypatch):
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2025])
    h.clock.move(jst(2026, 12, 1, 12))
    s = h.make()
    await s.tick()
    assert h.sent == [] and rows() == {}
    stub_recap_years(monkeypatch, [2025, 2026])
    h.clock.move(jst(2026, 12, 1, 18))
    await s.tick()
    assert recap_sent(h) == [("recap", "open", "2026")]
    assert rows() == {("recap", HINATA, "open", "2026"): "sent"}
    h.clock.move(jst(2026, 12, 1, 23, 50))
    await s.tick()
    assert len(h.sent) == 1


@pytest.mark.asyncio
async def test_a_no_recap_row_from_an_older_version_does_not_block(h, monkeypatch):
    key = ("recap", HINATA, "ready", "2026")
    app_state.claim_memory_notification(*key, "pending")
    app_state.finish_memory_notification(*key, "sent")
    with closing(app_state._connect()) as c, c:  # what 0.5.0 wrote
        c.execute("UPDATE memories_notify_log SET outcome='no_recap'")
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2026])
    h.clock.move(jst(2027, 1, 3, 9))
    # Two ticks that really overlap: both pass the ledger read (the legacy row
    # leaves the occasion owed) and wait for each other before claiming, so
    # the claim alone decides; the winner is held inside its send until the
    # other tick's claim has returned.
    real_claim = app_state.aclaim_memory_notification
    arrived: list[int] = []
    both_arrived, both_claimed = asyncio.Event(), asyncio.Event()
    claims: list[bool] = []

    async def claim(*args, **kw):
        if args[:1] != ("recap",) or len(args) != 4:
            return await real_claim(*args, **kw)
        arrived.append(1)
        if len(arrived) == 2:
            both_arrived.set()
        await both_arrived.wait()
        won = await real_claim(*args, **kw)
        claims.append(won)
        if len(claims) == 2:
            both_claimed.set()
        return won

    async def held_send(plan):
        await both_claimed.wait()
        return await h.send(plan)

    monkeypatch.setattr(app_state, "aclaim_memory_notification", claim)
    s = h.make(send=held_send)
    await asyncio.wait_for(asyncio.gather(s.tick(), s.tick()), timeout=10)
    assert sorted(claims) == [False, True]
    assert recap_sent(h) == [("recap", "ready", "2026")]
    assert rows() == {key: "sent"}
    monkeypatch.setattr(app_state, "aclaim_memory_notification", real_claim)
    h.clock.move(jst(2027, 1, 4, 9))
    await h.make().tick()  # a restart: still one
    assert len(h.sent) == 1


@pytest.mark.asyncio
async def test_a_recap_year_listed_only_after_its_window_is_never_sent(h, monkeypatch):
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [])
    h.clock.move(jst(2027, 1, 31, 23, 50))
    await h.make().tick()
    assert h.sent == [] and rows() == {}
    stub_recap_years(monkeypatch, [2026])
    for when in (jst(2027, 2, 1, 0, 0), jst(2027, 2, 1, 12), jst(2027, 12, 2, 12)):
        h.clock.move(when)
        await h.make().tick()
    assert [p for p in h.sent if p.kind == "recap" and p.subject == "ready"] == []
    assert ("recap", HINATA, "ready", "2026") not in rows()


@pytest.mark.parametrize("outcome", ["pending", "sent", "failed", "suppressed"])
@pytest.mark.asyncio
async def test_a_recap_row_already_in_the_ledger_still_blocks(h, monkeypatch, outcome):
    key = ("recap", HINATA, "ready", "2026")
    app_state.claim_memory_notification(*key, "pending")
    app_state.finish_memory_notification(*key, outcome)
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2026])
    h.clock.move(jst(2027, 1, 3, 9))
    await h.make().tick()
    assert h.sent == [] and rows() == {key: outcome}


@pytest.mark.asyncio
async def test_a_finished_sync_wakes_a_tick_that_sends_the_owed_recap(h, monkeypatch):
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [])
    h.clock.move(jst(2027, 1, 1, 9))
    sleep = FakeSleep(h.clock, limit=2)
    s = h.make(sleep=sleep)
    s.start()
    await asyncio.wait_for(sleep.reached.wait(), 5)  # startup wait + first tick
    assert h.sent == [] and rows() == {}
    stub_recap_years(monkeypatch, [2026])
    finished = on_finish(s)
    # Every later sleep blocks: only the woken tick can deliver.
    ns.request_card_check(HINATA)  # what sync_service does after a sync
    await asyncio.wait_for(finished.wait(), 30)
    assert recap_sent(h) == [("recap", "ready", "2026")]
    assert rows() == {("recap", HINATA, "ready", "2026"): "sent"}
    await s.stop()


@pytest.mark.asyncio
async def test_recap_open_sends_when_the_year_has_one(h, monkeypatch):
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2026])
    h.clock.move(jst(2026, 12, 1, 12))
    await h.make().tick()
    assert [(p.subject, p.occasion) for p in h.sent] == [("open", "2026")]


# --- recap held while its service syncs ----------------------------------------------


@pytest.mark.asyncio
async def test_a_recap_is_held_while_its_sync_runs(h, monkeypatch):
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2026])  # listed from the first rooms on disk
    h.syncing.add(HINATA)
    h.clock.move(jst(2027, 1, 1, 9))
    s = h.make()
    with capture_logs() as logs:
        r = await s.tick()
    assert h.sent == [] and rows() == {}
    assert r.due == 1  # still owed
    (held,) = skips(logs, "sync_running")
    assert held["log_level"] == "debug"
    assert (held["kind"], held["service"], held["count"]) == ("recap", HINATA, 1)
    # the sync ends in failure (no wake): a later tick delivers what is stored
    h.syncing.clear()
    h.clock.move(jst(2027, 1, 1, 9, 15))
    await s.tick()
    assert recap_sent(h) == [("recap", "ready", "2026")]
    assert rows() == {("recap", HINATA, "ready", "2026"): "sent"}
    h.clock.move(jst(2027, 1, 1, 9, 30))
    await s.tick()
    assert len(h.sent) == 1


@pytest.mark.asyncio
async def test_the_tick_woken_by_the_finished_sync_sends_the_held_recap(h, monkeypatch):
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2026])
    h.syncing.add(HINATA)
    h.clock.move(jst(2027, 1, 1, 9))
    sleep = FakeSleep(h.clock, limit=2)
    s = h.make(sleep=sleep)
    s.start()
    await asyncio.wait_for(sleep.reached.wait(), 5)  # startup wait + first tick
    assert h.sent == [] and rows() == {}
    finished = on_finish(s)
    h.syncing.clear()  # the sync finished ...
    ns.request_card_check(HINATA)  # ... and sync_service wakes the scheduler
    await asyncio.wait_for(finished.wait(), 30)
    assert recap_sent(h) == [("recap", "ready", "2026")]
    assert rows() == {("recap", HINATA, "ready", "2026"): "sent"}
    await s.stop()


class StepSleep:
    """A fake sleep the test steps by hand: each call is announced on
    ``entered`` (its seconds) and returns, moving the travelled clock, only
    after a permit is put on ``permits``."""

    def __init__(self, clock):
        self.clock = clock
        self.entered: asyncio.Queue[float] = asyncio.Queue()
        self.permits: asyncio.Queue[None] = asyncio.Queue()

    async def __call__(self, seconds):
        self.entered.put_nowait(seconds)
        await self.permits.get()
        self.clock.move(self.clock.now() + timedelta(seconds=seconds))


@pytest.mark.asyncio
async def test_a_woken_tick_that_still_sees_the_sync_leaves_it_to_the_card_tick(
    h, monkeypatch, safe_logs
):
    # The app's order: sync_service wakes the scheduler from inside the
    # finishing job, before the coordinator clears it.
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2026])
    h.syncing.add(HINATA)
    h.clock.move(jst(2027, 1, 1, 9))
    sleep = StepSleep(h.clock)
    s = h.make(sleep=sleep)
    finished = on_finish(s)
    s.start()
    assert await asyncio.wait_for(sleep.entered.get(), 30) == ns.STARTUP_DELAY_S
    sleep.permits.put_nowait(None)
    await asyncio.wait_for(sleep.entered.get(), 30)  # first tick held, waiting
    ns.request_card_check(HINATA)  # the job still runs
    woken_wait = await asyncio.wait_for(sleep.entered.get(), 30)
    assert woken_wait == ns.CARD_CHECK_DELAY_S  # the card-check tick is due next
    assert h.sent == [] and rows() == {}
    held = skips(safe_logs, "sync_running")
    assert [(e["service"], e["count"]) for e in held] == [(HINATA, 1), (HINATA, 1)]
    h.syncing.clear()  # now the coordinator ends the job
    sleep.permits.put_nowait(None)  # CARD_CHECK_DELAY_S pass
    await asyncio.wait_for(finished.wait(), 30)
    assert recap_sent(h) == [("recap", "ready", "2026")]
    assert rows() == {("recap", HINATA, "ready", "2026"): "sent"}
    assert s._card_pending == {}  # the card check ran on that tick too
    await s.stop()


@pytest.mark.asyncio
async def test_only_recaps_are_held_during_a_sync(h, monkeypatch):
    h.syncing.add(HINATA)
    await h.make().tick()  # NOON on 2026-11-10: the On This Day of 2023
    assert kinds(h.sent) == ["on_this_day"]
    assert rows() == {("on_this_day", "*", "", "2026-11-10"): "sent"}


@pytest.mark.asyncio
async def test_a_sync_of_another_service_does_not_hold_the_recap(h, monkeypatch):
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2026])
    h.syncing.add("nogizaka46")
    h.clock.move(jst(2027, 1, 1, 9))
    await h.make().tick()
    assert recap_sent(h) == [("recap", "ready", "2026")]


@pytest.mark.asyncio
async def test_a_recap_held_until_its_window_closed_is_never_sent(h, monkeypatch):
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2026])
    h.syncing.add(HINATA)
    h.clock.move(jst(2027, 1, 31, 23, 50))
    await h.make().tick()
    assert h.sent == [] and rows() == {}
    h.syncing.clear()
    for when in (jst(2027, 2, 1, 0, 0), jst(2027, 2, 1, 12)):
        h.clock.move(when)
        await h.make().tick()
    assert [p for p in h.sent if p.kind == "recap"] == []
    assert ("recap", HINATA, "ready", "2026") not in rows()


@pytest.mark.asyncio
async def test_an_unreadable_sync_state_holds_the_recap(h, monkeypatch, safe_logs):
    def boom(service):
        raise RuntimeError("x")

    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2026])
    h.clock.move(jst(2027, 1, 1, 9))
    await h.make(sync_in_progress=boom).tick()
    assert h.sent == [] and rows() == {}
    failed = [e for e in safe_logs if e["event"] == "memories_notify_failed"]
    assert [(e["stage"], e["kind"], e["error_type"]) for e in failed] == [
        ("build", "recap", "RuntimeError")
    ]
    await h.make().tick()
    assert recap_sent(h) == [("recap", "ready", "2026")]


# --- recap held until the year is prepared (background recap B3) ------------------------


def recap_skips(logs, reason):
    return [
        (e["log_level"], e["service"], e.get("count"))
        for e in skips(logs, reason)
        if e["kind"] == "recap"
    ]


@pytest.mark.asyncio
async def test_recap_open_waits_until_the_year_is_prepared(h, monkeypatch):
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2026])  # on the shelf, not prepared yet
    h.unprepared.add((HINATA, 2026))
    h.clock.move(jst(2026, 12, 1, 12))
    s = h.make()
    with capture_logs() as logs:
        r = await s.tick()
    assert h.sent == [] and rows() == {}  # the key is left unclaimed
    assert r.due == 1  # still owed
    assert recap_skips(logs, "not_prepared_yet") == [("debug", HINATA, 1)]
    assert recap_skips(logs, "no_recap_yet") == []
    assert h.prepared_asked == [(HINATA, 2026, jst(2026, 12, 1, 12))]
    h.unprepared.clear()  # a pass ended prepared
    h.clock.move(jst(2026, 12, 1, 12, 15))
    await s.tick()
    assert recap_sent(h) == [("recap", "open", "2026")]
    assert rows() == {("recap", HINATA, "open", "2026"): "sent"}


@pytest.mark.asyncio
async def test_recap_ready_in_january_needs_the_year_prepared(h, monkeypatch):
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2026])
    h.unprepared.add((HINATA, 2026))
    h.clock.move(jst(2027, 1, 1, 0, 5))  # ready's window opens at 00:00
    s = h.make()
    with capture_logs() as logs:
        await s.tick()
    assert h.sent == [] and rows() == {}
    assert recap_skips(logs, "not_prepared_yet") == [("debug", HINATA, 1)]
    assert h.prepared_asked == [(HINATA, 2026, jst(2027, 1, 1, 0, 5))]
    h.unprepared.clear()
    h.clock.move(jst(2027, 1, 1, 0, 20))
    await s.tick()
    assert recap_sent(h) == [("recap", "ready", "2026")]


@pytest.mark.asyncio
async def test_a_recap_not_prepared_by_dec_31_is_never_sent(h, monkeypatch):
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2026])
    h.unprepared.add((HINATA, 2026))
    h.clock.move(jst(2026, 12, 31, 23, 50))
    await h.make().tick()
    h.unprepared.clear()
    h.clock.move(jst(2027, 1, 1, 0, 5))
    await h.make().tick()
    assert recap_sent(h) == [("recap", "ready", "2026")]  # not the open one
    assert ("recap", HINATA, "open", "2026") not in rows()


@pytest.mark.asyncio
async def test_no_recap_yet_is_decided_before_prepared(h, monkeypatch, safe_logs):
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2025])  # 2026 not on the shelf
    h.clock.move(jst(2026, 12, 1, 12))
    await h.make().tick()
    assert h.sent == [] and rows() == {}
    assert recap_skips(safe_logs, "no_recap_yet") == [("debug", HINATA, 1)]
    assert recap_skips(safe_logs, "not_prepared_yet") == []
    assert h.prepared_asked == []


@pytest.mark.asyncio
async def test_a_sync_hold_is_decided_before_prepared(h, monkeypatch, safe_logs):
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2026])
    h.syncing.add(HINATA)
    h.clock.move(jst(2026, 12, 1, 12))
    await h.make().tick()
    assert h.sent == [] and rows() == {}
    assert recap_skips(safe_logs, "sync_running") == [("debug", HINATA, 1)]
    assert h.prepared_asked == []


@pytest.mark.asyncio
async def test_an_incomplete_years_scan_holds_before_a_stale_prepared(
    h, monkeypatch, safe_logs
):
    """``prepared`` may still say true from an earlier pass (the archive went
    away after it): the years scan, not whole, holds the notice first, with
    its own reason, and ``prepared`` is not even asked."""
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [], whole=False)
    h.clock.move(jst(2026, 12, 1, 12))
    await h.make().tick()
    assert h.sent == [] and rows() == {}
    assert recap_skips(safe_logs, "recap_years_incomplete") == [("info", HINATA, 1)]
    assert recap_skips(safe_logs, "not_prepared_yet") == []
    assert h.prepared_asked == []


@pytest.mark.asyncio
async def test_a_failing_prepared_read_keeps_the_recap_owed(h, monkeypatch, safe_logs):
    def boom(service, year, now):
        raise RuntimeError("x")

    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2026])
    h.clock.move(jst(2026, 12, 1, 12))
    await h.make(recap_prepared=boom).tick()
    assert h.sent == [] and rows() == {}
    failed = [e for e in safe_logs if e["event"] == "memories_notify_failed"]
    assert [(e["stage"], e["kind"], e["error_type"]) for e in failed] == [
        ("build", "recap", "RuntimeError")
    ]
    await h.make().tick()
    assert recap_sent(h) == [("recap", "open", "2026")]


@pytest.mark.asyncio
async def test_a_legacy_no_recap_row_plus_prepared_sends(h, monkeypatch):
    key = ("recap", HINATA, "open", "2026")
    app_state.claim_memory_notification(*key, "pending")
    with closing(app_state._connect()) as c, c:  # what 0.5.0 wrote
        c.execute("UPDATE memories_notify_log SET outcome='no_recap'")
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2026])
    h.unprepared.add((HINATA, 2026))
    h.clock.move(jst(2026, 12, 3, 12))
    await h.make().tick()
    assert h.sent == [] and rows() == {key: "no_recap"}  # untouched, still owed
    h.unprepared.clear()
    await h.make().tick()
    assert recap_sent(h) == [("recap", "open", "2026")]
    assert rows() == {key: "sent"}


@pytest.mark.parametrize("off", ["memories_notify_recap", "notifications_enabled"])
@pytest.mark.asyncio
async def test_settings_off_send_no_recap_and_ask_nothing(h, monkeypatch, off):
    h.settings["memories_notify_on_this_day"] = False
    h.settings[off] = False
    stub_recap_years(monkeypatch, [2026])
    h.clock.move(jst(2026, 12, 1, 12))
    await h.make().tick()
    assert h.sent == [] and rows() == {}  # nothing recorded, as before
    assert h.prepared_asked == []


@pytest.fixture
def real_year(out, monkeypatch):
    """``<out>/日向坂46`` with two rooms of a full 2026, indexed."""
    from backend.tests import test_memories_recap as tr

    svc = out / tr.SVC_NAME
    svc.mkdir(parents=True)
    tr.write_room(svc, tr.HIKARI, tr.full_rows())
    tr.write_room(svc, tr.SHIZUKU, tr.full_rows(tr.SHIZUKU))
    tr.write_subs(svc, {"34": "2024-07-24", "40": "2024-07-24"})
    tr._no_oshi(monkeypatch)
    return svc


@pytest.mark.asyncio
async def test_an_archive_away_between_passes_holds_before_prepared(
    clock, real_year, out, monkeypatch, safe_logs
):
    """The seam B2 left: the archive goes away after a pass ended prepared,
    so ``prepared`` still says true; the years scan is not whole and holds
    the notice with ``recap_years_incomplete`` before ``prepared`` is read."""
    await mi.build_all(real_year)  # her rooms were indexed, then the drive left
    h = Harness(clock, memories_notify_on_this_day=False)
    clock.move(jst(2026, 12, 10, 12))
    plug_in = unplug(out, monkeypatch)
    await h.make().tick()
    assert h.sent == [] and rows() == {}
    assert recap_skips(safe_logs, "recap_years_incomplete") == [("info", HINATA, 1)]
    assert recap_skips(safe_logs, "not_prepared_yet") == []
    assert h.prepared_asked == []
    plug_in()
    clock.move(jst(2026, 12, 10, 12, 15))
    await h.make().tick()
    assert recap_sent(h) == [("recap", "open", "2026")]


@pytest.mark.parametrize(
    ("when", "later", "which"),
    [
        (jst(2026, 12, 10, 12), jst(2026, 12, 10, 12, 15), "open"),
        (jst(2027, 1, 9, 9), jst(2027, 1, 9, 9, 15), "ready"),
    ],
)
@pytest.mark.asyncio
async def test_a_room_held_out_holds_a_listed_year_even_when_prepared(
    clock, real_year, monkeypatch, when, later, which
):
    """The owner's ruling (wait until it can be read): one room held out, the
    year still listed from her group mate's room, and a stale ``prepared``
    answer of true. The years scan is not whole, so the notice stays owed
    and unrecorded with ``recap_years_incomplete``, and ``prepared`` is not
    asked. Once her room can be read again the notice is sent."""
    from backend.services.memories import facts as mf
    from backend.tests import test_memories_recap as tr

    hold = {"now": 1000.0}
    monkeypatch.setattr(mi, "_hold_clock", lambda: hold["now"])
    real = mi._load_msgs
    unreadable = {"on": True}

    def load(path: Path):
        if unreadable["on"] and path.parent.name == tr.SHIZUKU[1]:
            raise PermissionError(13, "denied")
        return real(path)

    monkeypatch.setattr(mi, "_load_msgs", load)
    h = Harness(clock, memories_notify_on_this_day=False)  # prepared: true
    clock.move(when)
    await h.make().tick()  # out of reach, not held yet: not whole either
    assert h.sent == [] and rows() == {}
    hold["now"] += mi.HOLD_OUT_SPAN_S
    with capture_logs() as logs:
        await h.make().tick()
    assert any(
        e["event"] == "recap.read_incomplete" and e.get("reason") == mf.ROOM_HELD_OUT
        for e in logs
    )  # she is held out now
    years = [e for e in logs if e["event"] == "recap.years"]
    assert years and all(e["count"] >= 1 for e in years)  # 2026 is still listed
    assert h.sent == [] and rows() == {}
    assert recap_skips(logs, "recap_years_incomplete") == [("info", HINATA, 1)]
    assert recap_skips(logs, "not_prepared_yet") == []
    assert h.prepared_asked == []
    unreadable["on"] = False  # her room can be read again
    clock.move(later)
    await h.make().tick()
    assert recap_sent(h) == [("recap", which, "2026")]


@pytest.fixture
def prep_hook():
    """``recap_was_prepared`` registered with the real ``recap_prep`` hook, as
    ``main.py`` wires it; removed after the test."""
    from backend.services.memories import recap_prep

    remove = recap_prep.on_prepared(ns.recap_was_prepared)
    yield recap_prep
    remove()


@pytest.mark.asyncio
async def test_a_pass_that_ends_prepared_wakes_a_tick_that_sends(
    h, monkeypatch, prep_hook, safe_logs
):
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2026])
    h.unprepared.add((HINATA, 2026))
    h.clock.move(jst(2026, 12, 1, 12))
    sleep = FakeSleep(h.clock, limit=2)
    s = h.make(sleep=sleep)
    s.start()
    await asyncio.wait_for(sleep.reached.wait(), 5)  # startup wait + first tick
    assert h.sent == [] and rows() == {}
    finished = on_finish(s)
    # Every later sleep blocks: only the woken tick can deliver.
    h.unprepared.clear()
    prep_hook._tell(HINATA, 2026)  # what a pass that ends prepared calls
    await asyncio.wait_for(finished.wait(), 30)
    assert recap_sent(h) == [("recap", "open", "2026")]
    assert rows() == {("recap", HINATA, "open", "2026"): "sent"}
    (woke,) = [e for e in safe_logs if e["event"] == "memories_notify_wake_requested"]
    assert (woke["source"], woke["service"], woke["year"], woke["woken"]) == (
        "recap_prepared",
        HINATA,
        2026,
        True,
    )
    await s.stop()


def owed_until_prepared(h, monkeypatch):
    """Dec 1 at the slot, 2026 on the shelf and not prepared yet."""
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2026])
    h.unprepared.add((HINATA, 2026))
    h.clock.move(jst(2026, 12, 1, 12))


async def started_past_first_tick(h, **kw):
    """A started scheduler on a ``StepSleep``, held in its wait after the
    first tick; returns ``(scheduler, sleep)``."""
    sleep = StepSleep(h.clock)
    s = h.make(sleep=sleep, **kw)
    s.start()
    assert await asyncio.wait_for(sleep.entered.get(), 30) == ns.STARTUP_DELAY_S
    sleep.permits.put_nowait(None)
    await asyncio.wait_for(sleep.entered.get(), 30)  # first tick done, waiting
    return s, sleep


def wake_lines(logs):
    return [
        (e["log_level"], e["woken"], e.get("reason"))
        for e in logs
        if e["event"] == "memories_notify_wake_requested"
    ]


@pytest.mark.asyncio
async def test_a_hook_call_alone_never_sends(h, monkeypatch, prep_hook):
    """The hook only ends the loop's wait. The woken tick reads ``prepared``
    itself: still false, so it records nothing and sends nothing; the send
    comes from a tick whose own read is true, and the ledger keeps it once."""
    owed_until_prepared(h, monkeypatch)
    s, sleep = await started_past_first_tick(h)
    assert h.sent == [] and rows() == {}
    asked = len(h.prepared_asked)
    prep_hook._tell(HINATA, 2026)  # the answer was dropped again since
    await asyncio.wait_for(sleep.entered.get(), 30)  # the woken tick ran
    assert len(h.prepared_asked) == asked + 1  # it read prepared itself
    assert h.sent == [] and rows() == {}
    h.unprepared.clear()
    prep_hook._tell(HINATA, 2026)
    await asyncio.wait_for(sleep.entered.get(), 30)
    assert recap_sent(h) == [("recap", "open", "2026")]
    assert rows() == {("recap", HINATA, "open", "2026"): "sent"}
    await s.stop()


@pytest.mark.asyncio
async def test_after_the_send_further_hook_calls_wake_nothing(
    h, monkeypatch, prep_hook
):
    owed_until_prepared(h, monkeypatch)
    s, sleep = await started_past_first_tick(h)
    h.unprepared.clear()
    prep_hook._tell(HINATA, 2026)
    await asyncio.wait_for(sleep.entered.get(), 30)
    assert recap_sent(h) == [("recap", "open", "2026")]
    with capture_logs() as logs:
        prep_hook._tell(HINATA, 2026)  # the next sync's pass ends prepared
    assert not s._wake.is_set()  # no tick
    assert wake_lines(logs) == [("debug", False, "nothing_waiting")]
    await s.stop()


@pytest.mark.asyncio
async def test_a_hook_call_with_nothing_waiting_wakes_nothing(h, monkeypatch):
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2025])  # no_recap_yet: not waiting on prepared
    h.clock.move(jst(2026, 12, 1, 12))
    s, sleep = await started_past_first_tick(h)
    with capture_logs() as logs:
        ns.recap_was_prepared(HINATA, 2026)
    assert not s._wake.is_set()
    assert wake_lines(logs) == [("debug", False, "nothing_waiting")]
    await s.stop()


@pytest.mark.asyncio
async def test_a_hook_call_before_the_first_tick_wakes_nothing(h, monkeypatch):
    """The first tick, after the start-up wait, reads ``prepared`` itself."""
    owed_until_prepared(h, monkeypatch)
    sleep = StepSleep(h.clock)
    s = h.make(sleep=sleep)
    s.start()
    assert await asyncio.wait_for(sleep.entered.get(), 30) == ns.STARTUP_DELAY_S
    with capture_logs() as logs:
        ns.recap_was_prepared(HINATA, 2026)
    assert not s._wake.is_set()  # the start-up wait goes on
    assert wake_lines(logs) == [("debug", False, "nothing_waiting")]
    await s.stop()


@pytest.mark.asyncio
async def test_a_hook_for_another_service_or_year_wakes_nothing(h, monkeypatch):
    owed_until_prepared(h, monkeypatch)
    s, sleep = await started_past_first_tick(h)
    with capture_logs() as logs:
        ns.recap_was_prepared("sakurazaka46", 2026)
        ns.recap_was_prepared(HINATA, 2025)
    assert not s._wake.is_set()
    assert wake_lines(logs) == [("debug", False, "nothing_waiting")] * 2
    await s.stop()


@pytest.mark.asyncio
async def test_a_notice_no_longer_owed_for_that_reason_clears_the_wait(h, monkeypatch):
    owed_until_prepared(h, monkeypatch)
    s, sleep = await started_past_first_tick(h)
    h.settings["memories_notify_recap"] = False  # the fan turned it off
    s.wake()
    await asyncio.wait_for(sleep.entered.get(), 30)  # that tick builds no recap
    ns.recap_was_prepared(HINATA, 2026)
    assert not s._wake.is_set()
    await s.stop()


@pytest.mark.asyncio
async def test_the_prepared_wake_is_safe_from_another_thread(h, monkeypatch):
    import threading

    owed_until_prepared(h, monkeypatch)
    s, sleep = await started_past_first_tick(h)
    t = threading.Thread(target=ns.recap_was_prepared, args=(HINATA, 2026))
    t.start()
    t.join()
    # handed to the loop: the woken tick runs and waits again
    await asyncio.wait_for(sleep.entered.get(), 30)
    await s.stop()


@pytest.mark.asyncio
async def test_the_prepared_wake_never_raises(h, monkeypatch, safe_logs):
    owed_until_prepared(h, monkeypatch)
    s = h.make()
    await s.tick()  # leaves the notice waiting on prepared

    def boom():
        raise RuntimeError("loop closed")

    monkeypatch.setattr(s, "wake_from_anywhere", boom)
    monkeypatch.setattr(ns, "_active", s)
    ns.recap_was_prepared(HINATA, 2026)  # does not raise
    failed = [e for e in safe_logs if e["event"] == "memories_notify_failed"]
    assert [(e["stage"], e["error_type"]) for e in failed] == [
        ("prepared_wake", "RuntimeError")
    ]


@pytest.mark.asyncio
async def test_the_prepared_wake_after_stop_returns_early(h, monkeypatch, safe_logs):
    """After ``stop()`` no scheduler is active: the hook wakes nothing,
    reaches no loop and raises nothing."""
    owed_until_prepared(h, monkeypatch)
    s, sleep = await started_past_first_tick(h)
    await s.stop()
    with capture_logs() as logs:
        ns.recap_was_prepared(HINATA, 2026)
    assert wake_lines(logs) == [("debug", False, None)]
    assert [e for e in safe_logs if e["event"] == "memories_notify_failed"] == []


def test_the_prepared_wake_without_a_scheduler_is_a_quiet_no_op(safe_logs):
    ns._active = None
    ns.recap_was_prepared(HINATA, 2026)
    (line,) = [e for e in safe_logs if e["event"] == "memories_notify_wake_requested"]
    assert (line["log_level"], line["woken"]) == ("debug", False)


@pytest.mark.asyncio
async def test_a_prepared_wake_during_the_deciding_tick_is_not_lost(h, monkeypatch):
    """Carried item 7: a pass that ends prepared after the tick decided
    ``not_prepared_yet`` but before the tick ended still wakes the next tick
    (the decision is published at once, not at the end of the builds)."""
    owed_until_prepared(h, monkeypatch)
    s = h.make()
    monkeypatch.setattr(ns, "_active", s)
    real = ns._quiet_skip
    heard: list[bool] = []

    def skip(kind, service, reason, count):
        real(kind, service, reason, count)
        if reason == "not_prepared_yet":  # after the decision, inside the tick
            heard.append(s.waiting_for_prepared(service, 2026))
            ns.recap_was_prepared(service, 2026)  # the pass ends prepared now

    monkeypatch.setattr(ns, "_quiet_skip", skip)
    await s.tick()
    assert heard == [True]
    assert s._wake.is_set()  # the next tick runs at once
    assert s.waiting_for_prepared(HINATA, 2026)


# --- not for someone already there (background recap B3) -----------------------------


@pytest.mark.asyncio
async def test_recap_open_of_a_year_already_opened_is_recorded_skipped(
    h, monkeypatch, safe_logs
):
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2026])
    app_state.mark_recap_opened(HINATA, 2026)
    h.clock.move(jst(2026, 12, 1, 12))
    await h.make().tick()
    assert h.sent == []
    assert rows() == {("recap", HINATA, "open", "2026"): "skipped"}
    assert recap_skips(safe_logs, "already_opened") == [("info", HINATA, None)]
    h.clock.move(jst(2026, 12, 2, 12))  # a second day does not send either
    await h.make().tick()
    assert h.sent == []
    assert rows() == {("recap", HINATA, "open", "2026"): "skipped"}


@pytest.mark.asyncio
async def test_recap_ready_is_sent_with_the_marker_present(h, monkeypatch):
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2026])
    app_state.mark_recap_opened(HINATA, 2026)
    h.clock.move(jst(2027, 1, 3, 9))
    await h.make().tick()
    assert recap_sent(h) == [("recap", "ready", "2026")]


@pytest.mark.asyncio
async def test_an_opened_year_is_skipped_while_not_prepared(h, monkeypatch, safe_logs):
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2026])
    app_state.mark_recap_opened(HINATA, 2026)
    h.unprepared.add((HINATA, 2026))
    h.clock.move(jst(2026, 12, 1, 12))
    await h.make().tick()
    assert h.sent == []
    assert rows() == {("recap", HINATA, "open", "2026"): "skipped"}
    assert recap_skips(safe_logs, "not_prepared_yet") == []
    assert h.prepared_asked == []  # decided inside the plan, before prepared


@pytest.mark.asyncio
async def test_a_marker_with_a_scan_not_whole_stays_owed(h, monkeypatch, safe_logs):
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2026], whole=False)
    app_state.mark_recap_opened(HINATA, 2026)
    h.clock.move(jst(2026, 12, 1, 12))
    await h.make().tick()
    assert h.sent == [] and rows() == {}
    assert recap_skips(safe_logs, "recap_years_incomplete") == [("info", HINATA, 1)]
    assert recap_skips(safe_logs, "already_opened") == []


@pytest.mark.asyncio
async def test_a_marker_read_that_fails_leaves_the_recap_owed(
    h, monkeypatch, safe_logs
):
    import sqlite3

    async def boom(service, year):
        raise sqlite3.OperationalError("database is locked")

    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2026])
    app_state.mark_recap_opened(HINATA, 2026)
    monkeypatch.setattr(app_state, "arecap_opened", boom)
    h.clock.move(jst(2026, 12, 1, 12))
    await h.make().tick()
    assert h.sent == [] and rows() == {}
    failed = [e for e in safe_logs if e["event"] == "memories_notify_failed"]
    assert [(e["stage"], e["kind"], e["error_type"]) for e in failed] == [
        ("build", "recap", "OperationalError")
    ]


@pytest.mark.asyncio
async def test_a_plan_without_a_year_is_a_build_failure_not_a_reason(
    h, monkeypatch, safe_logs
):
    """Never ``not_prepared_yet`` for anything but a false ``prepared``."""
    import dataclasses

    from backend.services.memories import notify_rules as nr

    def no_year(service, today, slot):
        return [
            dataclasses.replace(o, number=None)
            for o in nr.recap_occasions(service, today, slot)
        ]

    async def a_plan(ctx, service, sdir, occ):
        return nc.MemoryToastPlan(
            kind="recap",
            service=service,
            subject=occ.subject,
            occasion=occ.occasion,
            title="t",
            body="b",
            avatar=None,
            hero=None,
            route={"page": "recap"},
            member_id=None,
        )

    monkeypatch.setattr(ns, "recap_occasions", no_year)
    monkeypatch.setattr(nc, "recap_plan", a_plan)
    h.settings["memories_notify_on_this_day"] = False
    h.clock.move(jst(2026, 12, 1, 12))
    await h.make().tick()
    assert h.sent == [] and rows() == {}
    assert recap_skips(safe_logs, "not_prepared_yet") == []
    assert h.prepared_asked == []
    failed = [e for e in safe_logs if e["event"] == "memories_notify_failed"]
    assert [(e["stage"], e["kind"], e["error_type"]) for e in failed] == [
        ("build", "recap", "ValueError")
    ]


def test_the_default_prepared_answer_is_the_preparations(monkeypatch):
    from backend.services.memories import recap_prep

    asked = []

    def fake(service, year, *, now=None):
        asked.append((service, year, now))
        return True

    monkeypatch.setattr(recap_prep, "prepared", fake)
    when = jst(2026, 12, 1, 12)
    assert ns.recap_prepared(HINATA, 2026, when) is True
    assert asked == [(HINATA, 2026, when)]


def test_the_default_sync_state_is_the_coordinators(monkeypatch):
    from backend.services import sync_coordinator as sc

    asked = []

    class Fake:
        def sync_in_progress(self, service):
            asked.append(service)
            return True

    monkeypatch.setattr(sc, "get_coordinator", lambda: Fake())
    assert ns.sync_in_progress(HINATA) is True
    assert asked == [HINATA]


@pytest.mark.asyncio
async def test_recap_open_after_a_missed_dec_1_is_sent_on_dec_2(h, monkeypatch):
    """The PC was off on Dec 1: the first tick inside Dec 2's window sends it."""
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2026])
    h.clock.move(jst(2026, 12, 2, 11, 59))  # before the slot: not yet
    await h.make().tick()
    assert h.sent == [] and rows() == {}
    h.clock.move(jst(2026, 12, 2, 12))
    await h.make().tick()
    assert recap_sent(h) == [("recap", "open", "2026")]
    assert rows() == {("recap", HINATA, "open", "2026"): "sent"}


@pytest.mark.asyncio
async def test_recap_open_is_due_on_dec_31_and_not_after(h, monkeypatch):
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2026])
    h.clock.move(jst(2026, 12, 31, 23, 59))
    await h.make().tick()
    assert recap_sent(h) == [("recap", "open", "2026")]
    h.clock.move(jst(2027, 1, 1, 9))  # January: only ``ready`` is due
    h.sent.clear()
    await h.make().tick()
    assert recap_sent(h) == [("recap", "ready", "2026")]


@pytest.mark.asyncio
async def test_recap_open_is_not_due_in_november_or_january(h, monkeypatch):
    h.settings["memories_notify_on_this_day"] = False
    h.settings["memories_notify_recap"] = True
    stub_recap_years(monkeypatch, [2025, 2026])
    for when in (jst(2026, 11, 30, 23, 59), jst(2027, 1, 1, 12)):
        h.clock.move(when)
        await h.make().tick()
    assert ("recap", "open", "2026") not in recap_sent(h)
    assert ("recap", HINATA, "open", "2026") not in rows()


@pytest.mark.asyncio
async def test_recap_open_is_sent_once_in_the_month(h, monkeypatch, safe_logs):
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2026])
    for day in (1, 2, 15, 31):
        h.clock.move(jst(2026, 12, day, 12, 30))
        await h.make().tick()
    assert recap_sent(h) == [("recap", "open", "2026")]
    assert rows() == {("recap", HINATA, "open", "2026"): "sent"}
    assert [e["kind"] for e in skips(safe_logs, "already_done")] == ["recap"] * 3


@pytest.mark.asyncio
async def test_a_december_day_that_ends_owed_leaves_the_key_for_the_next(
    h, monkeypatch
):
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2025])  # 2026 is not on the shelf yet
    h.clock.move(jst(2026, 12, 1, 23, 59))
    await h.make().tick()
    assert h.sent == [] and rows() == {}
    stub_recap_years(monkeypatch, [2025, 2026])
    h.clock.move(jst(2026, 12, 2, 0, 30))  # before Dec 2's slot: not yet
    await h.make().tick()
    assert h.sent == [] and rows() == {}
    h.clock.move(jst(2026, 12, 2, 12))
    await h.make().tick()
    assert recap_sent(h) == [("recap", "open", "2026")]


@pytest.mark.asyncio
async def test_nothing_more_is_sent_on_dec_25(h, monkeypatch):
    """No Christmas notice: Dec 25 has only the month's ``open``, already sent."""
    h.settings["memories_notify_on_this_day"] = False
    stub_recap_years(monkeypatch, [2026])
    h.clock.move(jst(2026, 12, 1, 12))
    await h.make().tick()
    assert recap_sent(h) == [("recap", "open", "2026")]
    h.clock.move(jst(2026, 12, 25, 12))
    await h.make().tick()
    assert len(h.sent) == 1
    assert rows() == {("recap", HINATA, "open", "2026"): "sent"}


# --- at-most-once ----------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_concurrent_ticks_send_one_toast(h):
    s = h.make()
    await asyncio.gather(s.tick(), s.tick())
    assert len(h.sent) == 1


@pytest.mark.asyncio
async def test_failed_send_is_recorded_and_never_retried(h):
    h.send_result = False
    s = h.make()
    await s.tick()
    assert rows()[("on_this_day", "*", "", "2026-11-10")] == "failed"
    h.send_result = True
    h.clock.move(jst(2026, 11, 10, 12, 15))
    await s.tick()
    assert len(h.sent) == 1


@pytest.mark.asyncio
async def test_raising_send_is_failed(h, safe_logs):
    async def boom(plan):
        raise RuntimeError("toast")

    await h.make(send=boom).tick()
    assert rows()[("on_this_day", "*", "", "2026-11-10")] == "failed"
    assert any(
        e["event"] == "memories_notify_failed" and e["stage"] == "send"
        for e in safe_logs
    )


@pytest.mark.asyncio
async def test_cancelled_send_leaves_pending_and_never_resends(h):
    async def cancelled(plan):
        raise asyncio.CancelledError

    with pytest.raises(asyncio.CancelledError):
        await h.make(send=cancelled).tick()
    assert rows()[("on_this_day", "*", "", "2026-11-10")] == "pending"
    h.clock.move(jst(2026, 11, 10, 12, 15))
    await h.make().tick()
    assert h.sent == []


# --- settings ------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_notifications_off_records_nothing_then_on_sends(h, safe_logs):
    h.settings["notifications_enabled"] = False
    s = h.make()
    await s.tick()
    assert h.sent == [] and rows() == {}
    assert skips(safe_logs, "notifications_off")[0]["count"] == 1
    h.settings["notifications_enabled"] = True
    h.clock.move(jst(2026, 11, 10, 13))
    await s.tick()
    assert kinds(h.sent) == ["on_this_day"]


@pytest.mark.asyncio
async def test_kind_off_records_nothing_then_on_sends(h, safe_logs):
    h.settings["memories_notify_on_this_day"] = False
    s = h.make()
    await s.tick()
    assert h.sent == [] and rows() == {}
    off = skips(safe_logs, "kind_off")
    assert off[0]["kind"] == "on_this_day" and off[0]["count"] == 1
    h.settings["memories_notify_on_this_day"] = True
    h.clock.move(jst(2026, 11, 10, 13))
    await s.tick()
    assert kinds(h.sent) == ["on_this_day"]


@pytest.mark.asyncio
async def test_off_and_kind_off_skips_are_debug(h, safe_logs):
    h.settings["memories_notify_on_this_day"] = False
    await h.make().tick()
    h.settings["notifications_enabled"] = False
    await h.make().tick()
    quiet = skips(safe_logs, "kind_off") + skips(safe_logs, "notifications_off")
    assert len(quiet) == 2 and {e["log_level"] for e in quiet} == {"debug"}


@pytest.mark.asyncio
async def test_due_counts_only_occasions_still_owed(h):
    assert (await h.make().tick()).due == 1
    h.clock.move(jst(2026, 11, 10, 13))
    r = await h.make().tick()
    assert r.due == 0 and r.sent == 0


# --- in Memories -----------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_in_memories_suppresses_and_never_resends(h, safe_logs):
    h.in_memories = True
    s = h.make()
    r = await s.tick()
    assert h.sent == [] and r.suppressed == 1
    assert rows()[("on_this_day", "*", "", "2026-11-10")] == "suppressed"
    assert skips(safe_logs, "in_memories")
    h.in_memories = False
    h.clock.move(jst(2026, 11, 10, 12, 15))
    await s.tick()
    assert h.sent == []


# --- cards -----------------------------------------------------------------------------------


SORA_DAYS = [
    msg(1, "2024-11-10T03:00:00Z", content=WORDS),
    msg(2, "2025-06-01T03:00:00Z", content=WORDS),
]


@pytest.fixture
def cards(out, clock):
    sdir = out / HINATA_NAME
    room(sdir, SORA, SORA_DAYS)
    hh = Harness(clock, memories_notify_cards=True, memories_notify_on_this_day=False)
    return hh, sdir


@pytest.mark.asyncio
async def test_first_tick_seeds_cards_then_a_new_foil_card_notifies(cards, safe_logs):
    hh, sdir = cards
    s = hh.make()
    await s.tick()  # first tick: every service is checked, silently seeded
    assert hh.sent == []
    assert app_state.get_card_baseline(HINATA, "58") is not None
    check = [e for e in safe_logs if e["event"] == "memories_card_check"]
    assert check[0]["seeded"] == 1 and check[0]["service"] == HINATA
    # a midnight message arrives with a sync
    room(sdir, SORA, [*SORA_DAYS, msg(3, "2026-11-09T15:03:00Z", content=WORDS)])
    s.request_card_check(HINATA)
    hh.clock.move(NOON + timedelta(seconds=ns.CARD_CHECK_DELAY_S - 1))
    r = await s.tick()
    assert hh.sent == []  # too early: the index builds first
    assert r.next_in_s == 1
    hh.clock.move(NOON + timedelta(seconds=ns.CARD_CHECK_DELAY_S))
    await s.tick()
    assert kinds(hh.sent) == ["card"]
    assert rows()[("card", HINATA, "58", "moment.midnight")] == "sent"
    assert s._card_pending == {}


@pytest.mark.asyncio
async def test_card_baseline_never_shrinks(cards, monkeypatch):
    hh, sdir = cards
    s = hh.make()
    await s.tick()
    before, _ = app_state.get_card_baseline(HINATA, "58")
    from backend.services.memories import binder

    async def only_first(*args, **kwargs):
        return [c for c in await real(*args, **kwargs) if c.key == "first.message"]

    real = binder.evaluate_person
    monkeypatch.setattr(binder, "evaluate_person", only_first)
    room(sdir, SORA, [*SORA_DAYS, msg(3, "2026-11-01T03:00:00Z", content=WORDS)])
    s.request_card_check(HINATA)
    hh.clock.move(NOON + timedelta(seconds=ns.CARD_CHECK_DELAY_S))
    await s.tick()
    after, _ = app_state.get_card_baseline(HINATA, "58")
    assert before <= after and len(before) > 1


@pytest.mark.asyncio
async def test_card_check_for_a_service_without_data_clears_the_mark(cards):
    hh, _ = cards
    s = hh.make(services=(HINATA, "sakurazaka46"))
    await s.tick()
    s.request_card_check("sakurazaka46")
    hh.clock.move(NOON + timedelta(seconds=ns.CARD_CHECK_DELAY_S))
    await s.tick()
    assert s._card_pending == {}


@pytest.mark.asyncio
async def test_card_toast_suppressed_in_memories(cards):
    hh, sdir = cards
    s = hh.make()
    await s.tick()
    room(sdir, SORA, [*SORA_DAYS, msg(3, "2026-11-09T15:03:00Z", content=WORDS)])
    s.request_card_check(HINATA)
    hh.in_memories = True
    hh.clock.move(NOON + timedelta(seconds=ns.CARD_CHECK_DELAY_S))
    await s.tick()
    assert hh.sent == []
    assert rows()[("card", HINATA, "58", "moment.midnight")] == "suppressed"


# --- services ----------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_unknown_service_is_skipped(h, safe_logs):
    await h.make(services=("nope", HINATA)).tick()
    assert kinds(h.sent) == ["on_this_day"]
    assert any(e["service"] == "nope" for e in skips(safe_logs, "unavailable"))


# --- shutdown --------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_tick_after_begin_shutdown_does_nothing(h, safe_logs):
    shutdown_state.begin_shutdown()
    await h.make().tick()
    assert h.sent == [] and rows() == {}
    assert skips(safe_logs, "shutting_down")


@pytest.mark.asyncio
async def test_shutdown_between_units_stops_delivery(out, clock, monkeypatch):
    sdir = out / HINATA_NAME
    room(sdir, SORA, [msg(1, "2023-11-10T03:00:00Z", content=WORDS)])
    write_side_inputs(sdir, birthdays={"空野ひかり": "2002-11-11"})
    hh = Harness(clock)

    async def send_then_shutdown(plan):
        hh.sent.append(plan)
        shutdown_state.begin_shutdown()
        return True

    await hh.make(send=send_then_shutdown).tick()
    # birthday_soon is delivered before on_this_day; on_this_day never claimed
    assert kinds(hh.sent) == ["birthday_soon"]
    assert ("on_this_day", "*", "", "2026-11-10") not in rows()


@pytest.mark.asyncio
async def test_shutdown_while_building_stops(h, monkeypatch):
    s = h.make()
    real = mi.list_members_checked

    async def listing(sdir):
        shutdown_state.begin_shutdown()
        return await real(sdir)

    monkeypatch.setattr(mi, "list_members_checked", listing)
    await s.tick()
    assert h.sent == [] and rows() == {}


@pytest.mark.asyncio
async def test_shutdown_before_empty_claim_writes_nothing(h, monkeypatch):
    h.clock.move(jst(2026, 11, 11, 12))
    s = h.make()

    async def none_and_stop(ctx, services, occasion):
        shutdown_state.begin_shutdown()
        return None

    monkeypatch.setattr(nc, "on_this_day_plan", none_and_stop)
    await s.tick()
    assert rows() == {}


@pytest.mark.asyncio
async def test_shutdown_before_skip_claim_writes_nothing(out, clock, monkeypatch):
    sdir = out / HINATA_NAME
    room(sdir, KUMO, [msg(1, "2023-01-05T03:00:00Z", content=WORDS)])
    write_side_inputs(
        sdir, birthdays={"雲井つばさ": "1999-04-27"}, closed_groups=["40"]
    )
    hh = Harness(clock, memories_notify_on_this_day=False)
    hh.clock.move(jst(2026, 4, 27))
    real = nc.birthday_plans

    async def plans_then_stop(*args):
        got = await real(*args)
        shutdown_state.begin_shutdown()
        return got

    monkeypatch.setattr(nc, "birthday_plans", plans_then_stop)
    await hh.make().tick()
    assert rows() == {}


@pytest.mark.asyncio
async def test_shutdown_before_card_check_stops(cards):
    hh, _ = cards
    s = hh.make()
    shutdown_state.begin_shutdown()
    await s.tick()
    assert app_state.get_card_baseline(HINATA, "58") is None


# --- the loop ----------------------------------------------------------------------------------


class FakeSleep:
    """Records waits and moves the travelled clock; blocks after ``limit`` calls."""

    def __init__(self, clock, limit):
        self.clock = clock
        self.limit = limit
        self.waits: list[float] = []
        self.reached = asyncio.Event()

    async def __call__(self, seconds):
        self.waits.append(seconds)
        if len(self.waits) >= self.limit:
            self.reached.set()
            await asyncio.Event().wait()
        self.clock.move(self.clock.now() + timedelta(seconds=seconds))


@pytest.mark.asyncio
async def test_loop_waits_startup_prunes_ticks_and_stops(h, monkeypatch):
    pruned = []
    real_prune = app_state.aprune_memory_notifications

    async def prune(before):
        pruned.append(before)
        return await real_prune(before)

    monkeypatch.setattr(app_state, "aprune_memory_notifications", prune)
    h.clock.move(jst(2026, 11, 10, 11, 58))
    sleep = FakeSleep(h.clock, limit=3)
    s = h.make(sleep=sleep)
    s.start()
    s.start()  # idempotent
    assert ns._active is s
    await asyncio.wait_for(sleep.reached.wait(), 5)
    assert sleep.waits[0] == ns.STARTUP_DELAY_S
    assert sleep.waits[1] == 60  # 11:59 -> slot at 12:00
    assert kinds(h.sent) == ["on_this_day"]  # ticked at 12:00
    assert len(pruned) == 1
    assert pruned[0] == jst(2026, 11, 10, 11, 59) - ns.PRUNE_AFTER
    await s.stop()
    await s.stop()  # idempotent
    assert ns._active is None


@pytest.mark.asyncio
async def test_loop_survives_a_failing_tick_and_prune(h, monkeypatch, safe_logs):
    async def boom(*args, **kwargs):
        raise RuntimeError("x")

    monkeypatch.setattr(app_state, "aprune_memory_notifications", boom)
    sleep = FakeSleep(h.clock, limit=3)
    s = h.make(sleep=sleep, load_settings=boom)
    s.start()
    await asyncio.wait_for(sleep.reached.wait(), 5)
    await s.stop()
    stages = {e["stage"] for e in safe_logs if e["event"] == "memories_notify_failed"}
    assert stages == {"tick", "prune"}
    assert sleep.waits[1] == ns.RETRY_AFTER_FAILURE_S


@pytest.mark.asyncio
async def test_wake_ends_the_wait_and_reticks(h):
    sleep = FakeSleep(h.clock, limit=2)
    h.settings["memories_notify_on_this_day"] = False
    s = h.make(sleep=sleep)
    s.start()
    await asyncio.wait_for(sleep.reached.wait(), 5)
    ticks = []
    real = s.tick

    async def counted():
        ticks.append(1)
        return await real()

    s.tick = counted  # type: ignore[method-assign]
    sleep.limit = 99
    h.settings["memories_notify_on_this_day"] = True
    assert ns.memories_notify_settings_changed() is True
    for _ in range(200):
        if h.sent:
            break
        await asyncio.sleep(0.01)
    assert kinds(h.sent) == ["on_this_day"] and ticks
    await s.stop()


@pytest.mark.asyncio
async def test_stop_during_startup_wait_exits(h):
    sleep = FakeSleep(h.clock, limit=1)
    s = h.make(sleep=sleep)
    s.start()
    await asyncio.wait_for(sleep.reached.wait(), 5)
    await asyncio.wait_for(s.stop(), ns.STOP_TIMEOUT_S + 1)
    assert h.sent == []


@pytest.mark.asyncio
async def test_stop_while_send_hangs_returns_in_time(h, monkeypatch):
    monkeypatch.setattr(ns, "STOP_TIMEOUT_S", 0.2)
    started = asyncio.Event()

    async def hang(plan):
        started.set()
        await asyncio.Event().wait()

    async def no_wait(seconds):
        await asyncio.sleep(0)

    s = h.make(send=hang, sleep=no_wait)
    s.start()
    await asyncio.wait_for(started.wait(), 5)
    shutdown_state.begin_shutdown()
    before = rows()
    loop = asyncio.get_running_loop()
    t0 = loop.time()
    await s.stop()
    assert loop.time() - t0 < ns.STOP_TIMEOUT_S + 1
    assert rows() == before  # no claim written after begin_shutdown()
    assert before[("on_this_day", "*", "", "2026-11-10")] == "pending"


@pytest.mark.asyncio
async def test_request_card_check_wakes_and_schedules(cards):
    hh, sdir = cards
    sleep = FakeSleep(hh.clock, limit=2)
    s = hh.make(sleep=sleep)
    s.start()
    await asyncio.wait_for(sleep.reached.wait(), 5)  # first tick seeded
    room(sdir, SORA, [*SORA_DAYS, msg(3, "2026-11-09T15:03:00Z", content=WORDS)])
    sleep.reached.clear()
    sleep.limit = 4
    ns.request_card_check(HINATA)
    await asyncio.wait_for(sleep.reached.wait(), 5)
    # woken -> re-tick (not due yet) -> waits CARD_CHECK_DELAY_S -> card toast
    assert ns.CARD_CHECK_DELAY_S in sleep.waits
    for _ in range(200):
        if hh.sent:
            break
        await asyncio.sleep(0.01)
    assert kinds(hh.sent) == ["card"]
    await s.stop()


def test_module_hooks_without_a_scheduler(safe_logs):
    ns._active = None
    assert ns.memories_notify_settings_changed() is False
    ns.request_card_check(HINATA)  # never raises
    woken = [e for e in safe_logs if e["event"] == "memories_notify_wake_requested"]
    assert woken[-1]["woken"] is False
    assert any(e["event"] == "memories_notify_card_check_ignored" for e in safe_logs)


def test_request_card_check_never_raises(monkeypatch, safe_logs):
    class Broken:
        def request_card_check(self, service):
            raise RuntimeError("x")

    monkeypatch.setattr(ns, "_active", Broken())
    ns.request_card_check(HINATA)
    assert any(
        e["event"] == "memories_notify_failed" and e["stage"] == "card_request"
        for e in safe_logs
    )


# --- lifespan ----------------------------------------------------------------------------------


def test_lifespan_skips_the_scheduler_under_pytest(tmp_path, monkeypatch):
    from backend.main import app

    with capture_logs() as logs:
        with TestClient(app):
            assert ns._active is None
    assert any(
        e["event"] == "memories_notify_skipped" and e["reason"] == "env" for e in logs
    )


def test_lifespan_starts_and_stops_the_scheduler(tmp_path, monkeypatch):
    from backend.main import app
    from backend.services import auto_sync_scheduler

    started, stopped = [], []

    class Fake:
        def __init__(self, services):
            self.services = list(services)

        def start(self):
            started.append(self.services)

        async def stop(self):
            stopped.append("memories")

    class FakeAuto(Fake):
        async def stop(self):
            stopped.append("auto_sync")

    import backend.main as main_mod

    real_quiesce = main_mod.quiesce_writers

    async def quiesce():
        stopped.append("quiesce_writers")
        await real_quiesce()

    monkeypatch.setattr(auto_sync_scheduler, "scheduler_allowed_in_env", lambda: True)
    monkeypatch.setattr(auto_sync_scheduler, "AutoSyncScheduler", FakeAuto)
    monkeypatch.setattr(ns, "MemoriesNotifyScheduler", Fake)
    monkeypatch.setattr(main_mod, "quiesce_writers", quiesce)
    with TestClient(app):
        pass
    assert HINATA in started[-1]
    assert stopped == ["auto_sync", "memories", "quiesce_writers"]


# --- edges -------------------------------------------------------------------------------------


def test_default_clock_is_aware_utc():
    s = ns.MemoriesNotifyScheduler([HINATA])
    assert s._clock().tzinfo is timezone.utc


@pytest.mark.asyncio
async def test_person_without_member_id_has_no_occasions(bday, monkeypatch):
    monkeypatch.setattr(people, "member_id", lambda summary: None)
    bday.clock.move(jst(2026, 9, 10))
    await bday.make().tick()
    assert bday.sent == [] and rows() == {}


@pytest.mark.asyncio
async def test_loop_exits_when_shutdown_begins_during_a_tick(h):
    async def send_then_shutdown(plan):
        h.sent.append(plan)
        shutdown_state.begin_shutdown()
        return True

    sleep = FakeSleep(h.clock, limit=99)
    s = h.make(send=send_then_shutdown, sleep=sleep)
    s.start()
    task = s._task
    assert task is not None
    await asyncio.wait_for(asyncio.shield(task), 5)  # exits on its own
    assert sleep.waits == [ns.STARTUP_DELAY_S]
    assert rows()[("on_this_day", "*", "", "2026-11-10")] == "sent"
    await s.stop()


# --- fix wave 1: error isolation ---------------------------------------------------------------


@pytest.fixture
def busy(out, clock):
    """11-10 at 12:00 JST: an On This Day moment and a 1-day birthday reminder."""
    sdir = out / HINATA_NAME
    room(sdir, SORA, [msg(1, "2023-11-10T03:00:00Z", content=WORDS)])
    write_side_inputs(sdir, birthdays={"空野ひかり": "2002-11-11"})
    return Harness(clock)


def failures(logs, stage):
    return [
        (e.get("kind"), e.get("service"))
        for e in logs
        if e["event"] == "memories_notify_failed" and e["stage"] == stage
    ]


async def _boom(*args, **kwargs):
    raise RuntimeError("bad data")


@pytest.mark.asyncio
async def test_failing_birthday_builder_does_not_silence_on_this_day(
    busy, monkeypatch, safe_logs
):
    monkeypatch.setattr(nc, "birthday_plans", _boom)
    await busy.make().tick()
    assert kinds(busy.sent) == ["on_this_day"]
    assert failures(safe_logs, "build") == [("birthday", HINATA)]


@pytest.mark.asyncio
async def test_failing_on_this_day_builder_does_not_silence_birthdays(
    busy, monkeypatch, safe_logs
):
    monkeypatch.setattr(nc, "on_this_day_plan", _boom)
    await busy.make().tick()
    assert kinds(busy.sent) == ["birthday_soon"]
    assert failures(safe_logs, "build") == [("on_this_day", "*")]
    assert ("on_this_day", "*", "", "2026-11-10") not in rows()


@pytest.mark.asyncio
async def test_failing_recap_builder_does_not_silence_on_this_day(
    out, clock, monkeypatch, safe_logs
):
    sdir = out / HINATA_NAME
    room(sdir, SORA, [msg(1, "2025-12-01T03:00:00Z", content=WORDS)])
    monkeypatch.setattr(nc, "recap_plan", _boom)
    hh = Harness(clock)
    hh.clock.move(jst(2026, 12, 1, 12))
    await hh.make().tick()
    assert kinds(hh.sent) == ["on_this_day"]
    assert failures(safe_logs, "build") == [("recap", HINATA)]


@pytest.mark.asyncio
async def test_failing_anniversary_builder_does_not_silence_on_this_day(
    out, clock, monkeypatch, safe_logs
):
    sdir = out / HINATA_NAME
    room(sdir, SORA, [msg(1, "2023-11-10T03:00:00Z", content=WORDS)])
    write_side_inputs(sdir, sub_starts={"34": "2025-11-10"})
    monkeypatch.setattr(nc, "anniversary_plans", _boom)
    hh = Harness(clock)
    await hh.make().tick()
    assert kinds(hh.sent) == ["on_this_day"]
    assert failures(safe_logs, "build") == [("anniversary", HINATA)]


@pytest.mark.asyncio
async def test_failing_claim_does_not_drop_later_units(busy, monkeypatch, safe_logs):
    real = app_state.aclaim_memory_notification

    async def claim(kind, *rest, **kw):
        if kind == "birthday_soon":
            raise RuntimeError("locked")
        return await real(kind, *rest, **kw)

    monkeypatch.setattr(app_state, "aclaim_memory_notification", claim)
    await busy.make().tick()
    assert kinds(busy.sent) == ["on_this_day"]
    assert failures(safe_logs, "deliver") == [("birthday_soon", HINATA)]


@pytest.mark.asyncio
async def test_failing_card_check_does_not_silence_on_this_day(
    busy, monkeypatch, safe_logs
):
    busy.settings["memories_notify_cards"] = True
    monkeypatch.setattr(nc, "card_plans", _boom)
    s = busy.make()
    await s.tick()
    assert kinds(busy.sent) == ["birthday_soon", "on_this_day"]
    assert failures(safe_logs, "cards") == [("card", HINATA)]


@pytest.mark.asyncio
async def test_card_baseline_advances_only_after_the_claim(cards, monkeypatch):
    hh, sdir = cards
    s = hh.make()
    await s.tick()  # seed
    seeded, _ = app_state.get_card_baseline(HINATA, "58")
    room(sdir, SORA, [*SORA_DAYS, msg(3, "2026-11-09T15:03:00Z", content=WORDS)])
    real = app_state.aclaim_memory_notification

    async def claim(kind, *rest, **kw):
        if kind == "card":
            raise RuntimeError("locked")
        return await real(kind, *rest, **kw)

    monkeypatch.setattr(app_state, "aclaim_memory_notification", claim)
    s.request_card_check(HINATA)
    hh.clock.move(NOON + timedelta(seconds=ns.CARD_CHECK_DELAY_S))
    await s.tick()
    assert hh.sent == []
    assert app_state.get_card_baseline(HINATA, "58")[0] == seeded  # not absorbed
    monkeypatch.setattr(app_state, "aclaim_memory_notification", real)
    s.request_card_check(HINATA)
    hh.clock.move(NOON + timedelta(seconds=2 * ns.CARD_CHECK_DELAY_S))
    await s.tick()
    assert kinds(hh.sent) == ["card"]
    assert "moment.midnight" in app_state.get_card_baseline(HINATA, "58")[0]


@pytest.mark.asyncio
async def test_card_baseline_not_advanced_when_halted_before_delivery(
    cards, monkeypatch
):
    hh, sdir = cards
    s = hh.make()
    await s.tick()  # seed
    seeded, _ = app_state.get_card_baseline(HINATA, "58")
    room(sdir, SORA, [*SORA_DAYS, msg(3, "2026-11-09T15:03:00Z", content=WORDS)])
    real = nc.card_plans

    async def plans_then_stop(*args):
        got = await real(*args)
        shutdown_state.begin_shutdown()
        return got

    monkeypatch.setattr(nc, "card_plans", plans_then_stop)
    s.request_card_check(HINATA)
    hh.clock.move(NOON + timedelta(seconds=ns.CARD_CHECK_DELAY_S))
    await s.tick()
    assert hh.sent == [] and rows() == {}
    assert app_state.get_card_baseline(HINATA, "58")[0] == seeded


# --- fix wave 1: silent baseline advance (ruling) ----------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "off", [{"notifications_enabled": False}, {"memories_notify_cards": False}]
)
async def test_cards_advance_silently_while_off(cards, off):
    hh, sdir = cards
    hh.settings.update(off)
    s = hh.make()
    await s.tick()  # first tick seeds even while off
    assert app_state.get_card_baseline(HINATA, "58") is not None
    room(sdir, SORA, [*SORA_DAYS, msg(3, "2026-11-09T15:03:00Z", content=WORDS)])
    s.request_card_check(HINATA)
    hh.clock.move(NOON + timedelta(seconds=ns.CARD_CHECK_DELAY_S))
    await s.tick()
    assert hh.sent == [] and rows() == {}
    assert "moment.midnight" in app_state.get_card_baseline(HINATA, "58")[0]
    assert s._card_pending == {}
    # turning it back on never floods the card earned while off
    hh.settings.update(notifications_enabled=True, memories_notify_cards=True)
    s.request_card_check(HINATA)
    hh.clock.move(NOON + timedelta(seconds=2 * ns.CARD_CHECK_DELAY_S))
    await s.tick()
    assert hh.sent == []


# --- fix wave 1: rate-limited bad start log (ruling) -------------------------------------------


@pytest.mark.asyncio
async def test_bad_subscription_start_logged_once_per_member_per_day(
    out, clock, safe_logs
):
    sdir = out / HINATA_NAME
    room(sdir, SORA, [msg(1, "2023-11-10T03:00:00Z", content=WORDS)])
    write_side_inputs(sdir, sub_starts={"34": "not-a-date"})
    hh = Harness(clock, memories_notify_on_this_day=False)
    s = hh.make()

    def bad_starts():
        return [
            e
            for e in safe_logs
            if e["event"] == "memories_skip"
            and e.get("reason") == "bad_subscription_start"
        ]

    await s.tick()  # also the silent first card seed (binder parses it too)
    first = len(bad_starts())
    assert first >= 1
    hh.clock.move(jst(2026, 11, 10, 18))
    await s.tick()
    assert len(bad_starts()) == first  # same JST day: not repeated
    hh.clock.move(jst(2026, 11, 11, 9))
    await s.tick()
    assert len(bad_starts()) == first + 1


# --- fix wave 1: minors ------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_first_tick_keeps_an_undue_card_mark(cards, safe_logs):
    hh, _ = cards
    s = hh.make()
    s.request_card_check(HINATA)  # a launch-time sync, not due for 120 s
    await s.tick()  # first tick: checks every service ...
    assert HINATA in s._card_pending  # ... but keeps the undue mark
    hh.clock.move(NOON + timedelta(seconds=ns.CARD_CHECK_DELAY_S))
    await s.tick()
    assert s._card_pending == {}
    checks = [e for e in safe_logs if e["event"] == "memories_card_check"]
    assert len(checks) == 2


@pytest.mark.asyncio
async def test_unknown_service_card_request_is_ignored(h):
    s = h.make()
    s.request_card_check("not_a_service")
    assert s._card_pending == {}
    r = await s.tick()
    assert r.next_in_s > 1


@pytest.mark.asyncio
async def test_finish_writes_only_the_keys_this_unit_claimed(out, clock, monkeypatch):
    sdir = out / HINATA_NAME
    room(sdir, SORA, [msg(1, "2024-01-05T03:00:00Z", content=WORDS)])
    room(sdir, KUMO, [msg(1, "2024-01-05T03:00:00Z", content=WORDS)])
    write_side_inputs(sdir, sub_starts={"34": "2025-11-10", "40": "2025-11-10"})
    other = ("anniversary", HINATA, "64", "y1@2026-11-10")
    app_state.claim_memory_notification(*other, "failed")  # another path's row

    async def nothing_done(keys):
        return set()  # as if the other path wrote after this tick's lookup

    monkeypatch.setattr(app_state, "amemory_notifications_done", nothing_done)
    hh = Harness(clock, memories_notify_on_this_day=False)
    await hh.make().tick()
    got = rows()
    assert got[("anniversary", HINATA, "58", "y1@2026-11-10")] == "sent"
    assert got[other] == "failed"


@pytest.mark.asyncio
async def test_output_dir_is_resolved_once_per_tick_off_the_loop(h, monkeypatch):
    import threading

    root = people.output_dir()
    calls = []

    def output_dir():
        calls.append(threading.current_thread() is threading.main_thread())
        return root

    monkeypatch.setattr(people, "output_dir", output_dir)
    await h.make(services=(HINATA, "sakurazaka46")).tick()
    assert kinds(h.sent) == ["on_this_day"]
    assert calls == [False]


@pytest.mark.asyncio
async def test_card_already_claimed_elsewhere_still_advances(cards, monkeypatch):
    hh, sdir = cards
    s = hh.make()
    await s.tick()  # seed
    room(sdir, SORA, [*SORA_DAYS, msg(3, "2026-11-09T15:03:00Z", content=WORDS)])
    real = app_state.aclaim_memory_notification

    async def claim(kind, *rest, **kw):
        if kind == "card":
            return False  # a concurrent tick took it
        return await real(kind, *rest, **kw)

    monkeypatch.setattr(app_state, "aclaim_memory_notification", claim)
    s.request_card_check(HINATA)
    hh.clock.move(NOON + timedelta(seconds=ns.CARD_CHECK_DELAY_S))
    await s.tick()
    assert hh.sent == []
    assert "moment.midnight" in app_state.get_card_baseline(HINATA, "58")[0]


# --- fix wave 2 --------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_bad_start_not_relogged_when_her_data_changes_the_same_day(
    cards, safe_logs
):
    hh, sdir = cards
    write_side_inputs(sdir, sub_starts={"34": "not-a-date"})
    s = hh.make()

    def bad_starts():
        return [
            e
            for e in safe_logs
            if e["event"] == "memories_skip"
            and e.get("reason") == "bad_subscription_start"
        ]

    await s.tick()  # occasions + the first card seed
    assert len(bad_starts()) == 1
    room(sdir, SORA, [*SORA_DAYS, msg(3, "2026-11-10T01:00:00Z", content=WORDS)])
    s.request_card_check(HINATA)
    hh.clock.move(NOON + timedelta(seconds=ns.CARD_CHECK_DELAY_S))
    await s.tick()  # re-evaluates her cards (hash changed)
    assert len(bad_starts()) == 1


@pytest.mark.asyncio
async def test_one_service_listing_error_does_not_abort_the_tick(
    out, svc, clock, monkeypatch, safe_logs
):
    (out / "櫻坂46").mkdir(parents=True)
    real = mi.list_members_checked

    async def listing(sdir):
        if sdir.name == "櫻坂46":
            raise ValueError("bad group id")
        return await real(sdir)

    monkeypatch.setattr(mi, "list_members_checked", listing)
    hh = Harness(clock)
    await hh.make(services=("sakurazaka46", HINATA)).tick()
    assert kinds(hh.sent) == ["on_this_day"]
    assert failures(safe_logs, "list") == [("*", "sakurazaka46")]


@pytest.mark.asyncio
async def test_failed_card_check_keeps_its_mark_and_retries_after_the_delay(
    cards, monkeypatch
):
    hh, sdir = cards
    s = hh.make()
    await s.tick()  # seed
    room(sdir, SORA, [*SORA_DAYS, msg(3, "2026-11-09T15:03:00Z", content=WORDS)])
    real = nc.card_plans
    fail = {"left": 1}

    async def flaky(*args):
        if fail["left"]:
            fail["left"] -= 1
            raise RuntimeError("locked")
        return await real(*args)

    monkeypatch.setattr(nc, "card_plans", flaky)
    s.request_card_check(HINATA)
    t1 = NOON + timedelta(seconds=ns.CARD_CHECK_DELAY_S)
    hh.clock.move(t1)
    await s.tick()
    assert hh.sent == [] and s._card_pending == {HINATA: t1}  # re-armed
    hh.clock.move(t1 + timedelta(seconds=ns.CARD_CHECK_DELAY_S - 1))
    r = await s.tick()
    assert hh.sent == [] and r.next_in_s == 1
    hh.clock.move(t1 + timedelta(seconds=ns.CARD_CHECK_DELAY_S))
    await s.tick()
    assert kinds(hh.sent) == ["card"] and s._card_pending == {}


@pytest.mark.asyncio
async def test_a_card_check_that_keeps_raising_backs_off_to_an_hour(
    cards, monkeypatch, safe_logs
):
    """Not every 2 minutes for ever: each failure in a row doubles the wait
    (120 s, 240 s, ... at most an hour), one line per change of the wait, and
    one success brings it back to normal."""
    hh, sdir = cards
    s = hh.make()
    await s.tick()  # seed
    calls = []
    broken = [True]
    real = nc.card_plans

    async def failing(*args):
        calls.append(hh.clock.now())
        if broken[0]:
            raise RuntimeError("locked")
        return await real(*args)

    monkeypatch.setattr(nc, "card_plans", failing)
    s.request_card_check(HINATA)
    now = NOON + timedelta(seconds=ns.CARD_CHECK_DELAY_S)
    waits = []
    for _ in range(7):
        hh.clock.move(now)
        await s.tick()
        (mark,) = s._card_pending.values()
        wait = (mark - now).total_seconds() + ns.CARD_CHECK_DELAY_S
        waits.append(wait)
        hh.clock.move(now + timedelta(seconds=wait - 1))
        await s.tick()  # not due yet: no check
        now += timedelta(seconds=wait)
    assert waits == [120.0, 240.0, 480.0, 960.0, 1920.0, 3600.0, 3600.0]
    assert len(calls) == 7
    lines = [e for e in safe_logs if e["event"] == "memories_card_check_backoff"]
    assert [(e["service"], e["delay_s"], e["log_level"]) for e in lines] == [
        (HINATA, 240.0, "info"),
        (HINATA, 480.0, "info"),
        (HINATA, 960.0, "info"),
        (HINATA, 1920.0, "info"),
        (HINATA, 3600.0, "info"),
    ]
    broken[0] = False
    hh.clock.move(now)
    await s.tick()  # one success
    assert s._card_pending == {} and not s._card_failures
    (back,) = [e for e in safe_logs if e["event"] == "memories_card_check_backoff"][5:]
    assert (back["delay_s"], back["reason"]) == (ns.CARD_CHECK_DELAY_S, "recovered")
    # normal again: a failure after it retries after the ordinary delay
    broken[0] = True
    s.request_card_check(HINATA)
    later = now + timedelta(seconds=ns.CARD_CHECK_DELAY_S)
    hh.clock.move(later)
    await s.tick()
    assert s._card_pending == {HINATA: later}


@pytest.mark.asyncio
async def test_a_tick_without_the_service_does_not_end_the_backoff(
    cards, monkeypatch, safe_logs
):
    """No check ran while the service folder was not there (the tick has no
    data for it): no ``recovered`` line, the failures in a row are kept, and
    the next failure goes on doubling the wait."""
    hh, sdir = cards
    s = hh.make()
    await s.tick()  # seed
    calls = []

    async def failing(*args):
        calls.append(hh.clock.now())
        raise RuntimeError("locked")

    monkeypatch.setattr(nc, "card_plans", failing)
    s.request_card_check(HINATA)
    now = NOON + timedelta(seconds=ns.CARD_CHECK_DELAY_S)
    for _ in range(4):  # 120, 240, 480, 960: the next wait would be 1920
        hh.clock.move(now)
        await s.tick()
        (mark,) = s._card_pending.values()
        now = mark + timedelta(seconds=ns.CARD_CHECK_DELAY_S)
    assert s._card_failures == {HINATA: 4} and len(calls) == 4
    away = sdir.with_name(sdir.name + ".old")
    sdir.rename(away)  # gone: a whole, empty listing; the tick leaves it out
    hh.clock.move(now)
    await s.tick()
    assert len(calls) == 4  # nothing ran
    lines = [e for e in safe_logs if e["event"] == "memories_card_check_backoff"]
    assert not [e for e in lines if e.get("reason") == "recovered"]
    assert s._card_failures == {HINATA: 4}
    away.rename(sdir)
    s.request_card_check(HINATA)
    now += timedelta(seconds=ns.CARD_CHECK_DELAY_S)
    hh.clock.move(now)
    await s.tick()
    assert len(calls) == 5 and s._card_failures == {HINATA: 5}
    (mark,) = s._card_pending.values()
    assert (mark - now).total_seconds() + ns.CARD_CHECK_DELAY_S == 1920.0


@pytest.mark.asyncio
async def test_a_room_held_out_does_not_hold_the_card_toasts_of_the_others(
    cards, monkeypatch, safe_logs
):
    """One room that cannot be read (held out of the lists) leaves the
    listing whole: the other rooms' card checks run and toast."""
    hh, sdir = cards
    room(sdir, KUMO, SORA_DAYS)
    s = hh.make()
    await s.tick()  # seed both
    monkeypatch.setattr(mi, "HOLD_OUT_READS", 1)
    monkeypatch.setattr(mi, "HOLD_OUT_SPAN_S", 0.0)
    real = mi._load_msgs

    def kumo_unreadable(path):
        if path.parent.name == "64 雲井 つばさ":
            raise PermissionError(13, "denied")
        return real(path)

    monkeypatch.setattr(mi, "_load_msgs", kumo_unreadable)
    room(sdir, KUMO, [*SORA_DAYS, msg(4, "2026-11-09T16:00:00Z", content=WORDS)])
    room(sdir, SORA, [*SORA_DAYS, msg(3, "2026-11-09T15:03:00Z", content=WORDS)])
    s.request_card_check(HINATA)
    hh.clock.move(NOON + timedelta(seconds=ns.CARD_CHECK_DELAY_S))
    await s.tick()
    assert [(p.kind, p.subject) for p in hh.sent] == [("card", "58")]
    assert not [e for e in skips(safe_logs, "rooms_unlisted") if e["kind"] == "card"]
    assert [e for e in safe_logs if e.get("held_out")]  # she was held out


@pytest.mark.asyncio
async def test_a_gone_messages_folder_does_not_hold_the_card_check(cards, safe_logs):
    """Gone is a whole, empty listing: the check runs (nobody to check) and
    is not held."""
    hh, sdir = cards
    s = hh.make()
    await s.tick()  # seed
    (sdir / "messages").rename(sdir / "messages.old")
    s.request_card_check(HINATA)
    hh.clock.move(NOON + timedelta(seconds=ns.CARD_CHECK_DELAY_S))
    await s.tick()
    checks = [e for e in safe_logs if e["event"] == "memories_card_check"]
    assert [(e["service"], e["persons"]) for e in checks][-1] == (HINATA, 0)
    assert not [e for e in skips(safe_logs, "rooms_unlisted") if e["kind"] == "card"]
    assert s._card_pending == {} and not s._card_held


def test_the_card_backoff_cap_is_an_hour():
    assert ns.CARD_RETRY_MAX_S == 3600.0


async def _new_midnight_card(hh, sdir, s):
    await s.tick()  # seed
    seeded, _ = app_state.get_card_baseline(HINATA, "58")
    room(sdir, SORA, [*SORA_DAYS, msg(3, "2026-11-09T15:03:00Z", content=WORDS)])
    s.request_card_check(HINATA)
    hh.clock.move(hh.clock.now() + timedelta(seconds=ns.CARD_CHECK_DELAY_S))
    return seeded


CARD_KEY = ("card", HINATA, "58", "moment.midnight")


@pytest.mark.asyncio
@pytest.mark.parametrize("how", ["false", "raise"])
async def test_card_send_failure_ends_failed_and_advances(cards, how):
    hh, sdir = cards

    async def bad_send(plan):
        hh.sent.append(plan)
        if how == "raise":
            raise RuntimeError("toast")
        return False

    s = hh.make(send=bad_send)
    await _new_midnight_card(hh, sdir, s)
    await s.tick()
    assert rows()[CARD_KEY] == "failed"
    assert "moment.midnight" in app_state.get_card_baseline(HINATA, "58")[0]
    s.request_card_check(HINATA)
    hh.clock.move(hh.clock.now() + timedelta(seconds=ns.CARD_CHECK_DELAY_S))
    await s.tick()
    assert len(hh.sent) == 1  # never retried


@pytest.mark.asyncio
async def test_card_crash_after_claim_recovers_without_a_duplicate(cards):
    hh, sdir = cards

    async def crash(plan):
        raise asyncio.CancelledError  # the process dies mid-show

    s = hh.make(send=crash)
    seeded = await _new_midnight_card(hh, sdir, s)
    with pytest.raises(asyncio.CancelledError):
        await s.tick()
    assert rows()[CARD_KEY] == "pending"  # a real pending row
    assert app_state.get_card_baseline(HINATA, "58")[0] == seeded  # not advanced
    # restart: a new instance; its first tick re-checks the card
    s2 = hh.make()
    hh.clock.move(hh.clock.now() + timedelta(minutes=5))
    await s2.tick()
    assert hh.sent == []  # the ledger blocks the duplicate
    assert rows()[CARD_KEY] == "pending"
    assert "moment.midnight" in app_state.get_card_baseline(HINATA, "58")[0]


@pytest.mark.asyncio
async def test_card_baseline_write_failure_never_costs_the_toast(
    cards, monkeypatch, safe_logs
):
    hh, sdir = cards
    s = hh.make()
    await _new_midnight_card(hh, sdir, s)
    real_apply = nc.BaselineAdvance.apply

    async def broken(self):
        raise RuntimeError("locked")

    monkeypatch.setattr(nc.BaselineAdvance, "apply", broken)
    await s.tick()
    assert kinds(hh.sent) == ["card"] and rows()[CARD_KEY] == "sent"
    assert failures(safe_logs, "deliver") == [("card", HINATA)]
    monkeypatch.setattr(nc.BaselineAdvance, "apply", real_apply)
    s.request_card_check(HINATA)
    hh.clock.move(hh.clock.now() + timedelta(seconds=ns.CARD_CHECK_DELAY_S))
    await s.tick()
    assert len(hh.sent) == 1  # recovered by the ledger, no duplicate
    assert "moment.midnight" in app_state.get_card_baseline(HINATA, "58")[0]


@pytest.mark.asyncio
async def test_repeated_failure_is_logged_once_per_hour(busy, monkeypatch, safe_logs):
    monkeypatch.setattr(nc, "birthday_plans", _boom)
    s = busy.make()

    def logged():
        return [
            e
            for e in safe_logs
            if e["event"] == "memories_notify_failed" and e["stage"] == "build"
        ]

    await s.tick()
    busy.clock.move(NOON + timedelta(minutes=15))
    await s.tick()
    busy.clock.move(NOON + timedelta(minutes=30))
    await s.tick()
    assert len(logged()) == 1
    first = logged()[0]
    assert first["kind"] == "birthday" and first["repeats"] == 0
    assert re.search(r"test_memories_notify_scheduler:_boom:\d+$", first["where"])
    busy.clock.move(NOON + timedelta(hours=1))
    await s.tick()
    assert [e["repeats"] for e in logged()] == [0, 2]


def test_where_without_a_traceback_is_unknown():
    assert ns._where(RuntimeError("x")) == "unknown"


# --- wave fixes: selected groups, shared listing --------------------------

SAKURA = "sakurazaka46"
SAKURA_NAME = "櫻坂46"
HAYA = "messages/43 葉山 千里/67 葉山 千里"


def select(services):
    """Store the frontend's persisted bundle as the app does (a JSON string)."""
    bundle = {"state": {"selectedServices": list(services)}, "version": 4}
    app_state.set_prefs({ns.APP_STATE_PREF: json.dumps(bundle)})


@pytest.fixture
def two_groups(out, svc, clock):
    """Hinata (On This Day moment) and Sakura (a birthday today, an OTD moment)."""
    sakura = out / SAKURA_NAME
    room(sakura, HAYA, [msg(1, "2023-11-10T03:00:00Z", content=WORDS)])
    write_side_inputs(sakura, birthdays={"葉山千里": "2001-11-10"})
    return Harness(clock)


@pytest.mark.asyncio
async def test_unselected_group_with_data_never_notifies(two_groups, safe_logs):
    hh = two_groups
    select([HINATA])  # Sakura removed from the rail; its archive stays
    s = hh.make(services=(HINATA, SAKURA))
    await s.tick()
    assert [(p.kind, p.service) for p in hh.sent] == [("on_this_day", HINATA)]
    assert not [k for k in rows() if k[1] == SAKURA]  # no ledger row at all
    (skip,) = skips(safe_logs, "not_selected")
    assert skip["log_level"] == "debug" and skip["count"] == 1
    # added back the same day: that day's birthday is still delivered
    select([HINATA, SAKURA])
    hh.clock.move(jst(2026, 11, 10, 12, 15))
    await s.tick()
    assert [(p.kind, p.service) for p in hh.sent[1:]] == [("birthday", SAKURA)]


@pytest.mark.asyncio
async def test_unselected_group_never_takes_the_on_this_day_slot(
    two_groups, monkeypatch
):
    hh = two_groups
    hh.settings["memories_notify_birthday"] = False

    async def oshi(service):  # both oshi: the first listed group wins the tie
        return {"空野ひかり", "葉山千里"}

    monkeypatch.setattr(oshi_mod, "oshi_names", oshi)
    await hh.make(services=(SAKURA, HINATA)).tick()
    assert [p.service for p in hh.sent] == [SAKURA]  # sanity: Sakura would win
    app_state.set_prefs({})
    with closing(app_state._connect()) as c, c:
        c.execute("DELETE FROM memories_notify_log")
    select([HINATA])
    hh.sent.clear()
    await hh.make(services=(SAKURA, HINATA)).tick()
    assert [(p.kind, p.service) for p in hh.sent] == [("on_this_day", HINATA)]


@pytest.mark.asyncio
async def test_unselected_group_cards_advance_silently(out, svc, clock):
    sakura = out / SAKURA_NAME
    days = [
        msg(1, "2024-11-10T03:00:00Z", content=WORDS),
        msg(2, "2025-06-01T03:00:00Z", content=WORDS),
    ]
    room(sakura, HAYA, days)
    hh = Harness(clock, memories_notify_cards=True, memories_notify_on_this_day=False)
    select([HINATA])
    s = hh.make(services=(HINATA, SAKURA))
    await s.tick()  # first tick seeds both groups' baselines
    assert app_state.get_card_baseline(SAKURA, "67") is not None
    room(sakura, HAYA, [*days, msg(3, "2026-11-09T15:03:00Z", content=WORDS)])
    s.request_card_check(SAKURA)
    hh.clock.move(NOON + timedelta(seconds=ns.CARD_CHECK_DELAY_S))
    await s.tick()
    assert hh.sent == [] and not [k for k in rows() if k[1] == SAKURA]
    assert "moment.midnight" in app_state.get_card_baseline(SAKURA, "67")[0]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("stored", "reason"),
    [
        (None, "missing"),
        ("not json", "unreadable"),
        (json.dumps({"state": {}}), "unreadable"),
        (json.dumps({"state": {"selectedServices": "hinatazaka46"}}), "unreadable"),
        (json.dumps({"state": {"selectedServices": [1]}}), "unreadable"),
    ],
)
async def test_unreadable_selection_falls_back_to_every_group(
    two_groups, safe_logs, stored, reason
):
    if stored is not None:
        app_state.set_prefs({ns.APP_STATE_PREF: stored})
    assert await ns.read_selected_services() is None
    (fallback,) = [
        e for e in safe_logs if e["event"] == "memories_notify_selected_fallback"
    ]
    assert fallback["reason"] == reason and fallback["log_level"] == "debug"
    await two_groups.make(services=(HINATA, SAKURA)).tick()
    assert {(p.kind, p.service) for p in two_groups.sent} == {
        ("on_this_day", HINATA),
        ("birthday", SAKURA),
    }


@pytest.mark.asyncio
async def test_selection_read_from_the_stored_bundle(out):
    select([HINATA, SAKURA])
    assert await ns.read_selected_services() == frozenset({HINATA, SAKURA})
    app_state.set_prefs({ns.APP_STATE_PREF: {"state": {"selectedServices": []}}})
    assert await ns.read_selected_services() == frozenset()


@pytest.mark.asyncio
async def test_failing_selection_reader_falls_back_and_is_logged(two_groups, safe_logs):
    async def boom():
        raise RuntimeError("prefs")

    await two_groups.make(services=(HINATA, SAKURA), selected_services=boom).tick()
    assert len(two_groups.sent) == 2
    assert failures(safe_logs, "selected") == [("*", "*")]


@pytest.mark.asyncio
async def test_members_are_listed_once_per_tick(two_groups, monkeypatch):
    real = mi.list_members_checked
    calls: list[str] = []

    async def listing(sdir):
        calls.append(sdir.name)
        return await real(sdir)

    monkeypatch.setattr(mi, "list_members_checked", listing)
    await two_groups.make(services=(HINATA, SAKURA)).tick()
    assert kinds(two_groups.sent) == ["birthday", "on_this_day"]
    assert sorted(calls) == sorted([HINATA_NAME, SAKURA_NAME])


@pytest.mark.asyncio
async def test_prefs_read_error_falls_back(out, monkeypatch, safe_logs):
    def broken():
        raise OSError("locked")

    monkeypatch.setattr(app_state, "get_prefs", broken)
    assert await ns.read_selected_services() is None
    (fallback,) = [
        e for e in safe_logs if e["event"] == "memories_notify_selected_fallback"
    ]
    assert fallback["reason"] == "unreadable"


# --- an unreadable subscriptions.json warns once per tick --------------------------------


def _subscriptions_unreadable(monkeypatch):
    from backend.services.memories import subscriptions as subs_mod

    real = subs_mod._read_strict

    def strict(path):
        if path.name == "subscriptions.json":
            raise subs_mod._Unreadable from PermissionError()
        return real(path)

    monkeypatch.setattr(subs_mod, "_read_strict", strict)


@pytest.mark.asyncio
async def test_an_unreadable_history_warns_once_per_tick(h, monkeypatch):
    _subscriptions_unreadable(monkeypatch)
    s = h.make()
    for n in range(2):
        with capture_logs() as logs:
            await s.tick()
        warnings = [e for e in logs if e["event"] == "subscription_starts_unreadable"]
        assert len(warnings) == 1  # each tick warns again, once
        repeats = [
            e["count"]
            for e in logs
            if e["event"] == "subscription_starts_unreadable_repeats"
        ]
        if n == 0:  # the first tick read it more than once
            assert len(repeats) == 1 and repeats[0] > 0
        else:
            assert len(repeats) <= 1


@pytest.mark.asyncio
async def test_a_moment_from_a_listed_service_is_sent_while_another_is_away(
    two_groups, out, safe_logs, monkeypatch
):
    """Only the verdict ``empty`` waits for whole listings: a moment from a
    service that did list is sent on the same tick, once for the day."""
    hh = two_groups
    sakura = out / SAKURA_NAME
    await mi.build_all(sakura)
    put_back = _unreachable(monkeypatch, sakura)
    s = hh.make(services=(HINATA, SAKURA))
    await s.tick()
    assert [(p.kind, p.service) for p in hh.sent] == [("on_this_day", HINATA)]
    assert rows()[("on_this_day", "*", "", "2026-11-10")] == "sent"
    assert [e for e in skips(safe_logs, "rooms_unlisted") if e["kind"] == "card"]
    put_back()
    hh.clock.move(jst(2026, 11, 10, 12, 15))
    await s.tick()
    assert [p.kind for p in hh.sent].count("on_this_day") == 1


# --- a held card check never sets the loop's pace ---------------------------------------


def _not_whole(state, svc, monkeypatch):
    """Put the indexed service ``svc`` in one of the states whose listing is
    not whole; returns the callable that puts it back."""
    if state == "messages_away":  # an unplugged drive takes the output root
        return unplug(svc.parent, monkeypatch)
    if state == "service_away":
        return _unreachable(monkeypatch, svc)
    if state == "raises":  # the listing itself raises (``stage=list``)
        listing = mi.list_members_checked

        async def raising(service_data_dir, *a, **kw):
            if service_data_dir == svc:
                raise RuntimeError("listing raised")
            return await listing(service_data_dir, *a, **kw)

        monkeypatch.setattr(mi, "list_members_checked", raising)
        return lambda: monkeypatch.setattr(mi, "list_members_checked", listing)
    real = mi._scan_rooms  # a failed scan that still lists her

    def partial(service_data_dir, *, fresh=True):
        rooms, _ = real(service_data_dir, fresh=fresh)
        return rooms, "failed"

    monkeypatch.setattr(mi, "_scan_rooms", partial)
    return lambda: monkeypatch.setattr(mi, "_scan_rooms", real)


NOT_WHOLE = ("messages_away", "service_away", "partial_scan", "raises")


def _plain_wake(h):
    slot = ns.parse_slot(h.settings["memories_notify_time"])
    return ns.next_wake(h.clock.now(), slot, ns.MAX_SLEEP_S)


@pytest.mark.asyncio
@pytest.mark.parametrize("state", NOT_WHOLE)
async def test_a_held_card_check_leaves_the_wake_as_with_whole_listings(
    h, svc, monkeypatch, state
):
    await mi.build_all(svc)
    _not_whole(state, svc, monkeypatch)
    s = h.make()
    r = await s.tick()  # the first-tick check is held
    assert r.next_in_s == _plain_wake(h)
    s.request_card_check(HINATA)  # a sync's mark comes due while not whole
    h.clock.move(h.clock.now() + timedelta(seconds=ns.CARD_CHECK_DELAY_S + 1))
    r = await s.tick()
    assert r.next_in_s == _plain_wake(h)


class UntilSleep:
    """The loop's sleep: moves the travelled clock and blocks once ``span``
    of scheduler time has passed since the first wait."""

    def __init__(self, clock, span):
        self.clock = clock
        self.end = clock.now() + span
        self.waits: list[float] = []
        self.reached = asyncio.Event()

    async def __call__(self, seconds):
        if self.clock.now() >= self.end:
            self.reached.set()
            await asyncio.Event().wait()
        self.waits.append(seconds)
        self.clock.move(self.clock.now() + timedelta(seconds=seconds))


async def _waits_over(h, span):
    sleep = UntilSleep(h.clock, span)
    s = h.make(sleep=sleep)
    s.start()
    await asyncio.wait_for(sleep.reached.wait(), 10)
    await s.stop()
    return sleep.waits


@pytest.mark.asyncio
@pytest.mark.parametrize("state", NOT_WHOLE)
async def test_thirty_minutes_while_not_whole_tick_as_often_as_while_whole(
    h, svc, monkeypatch, state
):
    await mi.build_all(svc)
    whole = await _waits_over(h, timedelta(minutes=30))
    _not_whole(state, svc, monkeypatch)  # a new instance: its first check is held
    held = await _waits_over(h, timedelta(minutes=30))
    assert len(held) == len(whole) <= 4
    assert min(held) >= ns.STARTUP_DELAY_S


@pytest.mark.asyncio
@pytest.mark.parametrize("state", NOT_WHOLE)
async def test_a_held_card_check_runs_once_on_the_first_whole_tick(
    h, svc, monkeypatch, safe_logs, state
):
    await mi.build_all(svc)
    put_back = _not_whole(state, svc, monkeypatch)
    s = h.make()
    await s.tick()
    h.clock.move(jst(2026, 11, 10, 12, 5))
    await s.tick()
    assert not [e for e in safe_logs if e["event"] == "memories_card_check"]
    put_back()
    for minute in (10, 15, 20):
        h.clock.move(jst(2026, 11, 10, 12, minute))
        await s.tick()
    checks = [e for e in safe_logs if e["event"] == "memories_card_check"]
    assert [e["service"] for e in checks] == [HINATA]


@pytest.mark.asyncio
async def test_a_card_check_from_a_partial_listing_is_held_and_moves_no_baseline(
    h, svc, monkeypatch, safe_logs
):
    """A failed scan that still lists her cannot say which of her rooms are
    missing: the check is held, her baseline is not seeded from part of them,
    and the hold is one info line per interval."""
    await mi.build_all(svc)
    put_back = _not_whole("partial_scan", svc, monkeypatch)
    s = h.make()
    for minute in (0, 15, 30, 45):
        h.clock.move(jst(2026, 11, 10, 12, minute))
        await s.tick()
    assert app_state.get_card_baseline(HINATA, "58") is None
    held = [e for e in skips(safe_logs, "rooms_unlisted") if e["kind"] == "card"]
    assert [(e["service"], e["log_level"]) for e in held] == [(HINATA, "info")]
    put_back()
    h.clock.move(jst(2026, 11, 10, 13))
    await s.tick()
    assert app_state.get_card_baseline(HINATA, "58") is not None


@pytest.mark.asyncio
async def test_a_held_service_the_tick_then_leaves_out_drops_its_hold(
    h, svc, monkeypatch, safe_logs
):
    """Held while not whole, then its data dir is gone (a whole, empty
    listing leaves the service out of the tick's data): the hold ends with
    no check run, no baseline moved and no backoff line."""
    await mi.build_all(svc)
    put_back = _not_whole("service_away", svc, monkeypatch)
    s = h.make()
    await s.tick()
    assert s._card_held == {HINATA}
    put_back()
    svc.rename(svc.with_name(svc.name + ".old"))
    h.clock.move(jst(2026, 11, 10, 12, 5))
    await s.tick()
    assert s._card_held == set() and s._card_pending == {}
    assert not [e for e in safe_logs if e["event"] == "memories_card_check"]
    assert not [e for e in safe_logs if e["event"] == "memories_card_check_backoff"]
    assert app_state.get_card_baseline(HINATA, "58") is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "setting", ["memories_notify_on_this_day", "notifications_enabled"]
)
async def test_no_lapse_line_for_a_day_switched_off_after_it_was_owed(
    h, svc, safe_logs, setting, monkeypatch
):
    await mi.build_all(svc)
    unplug(svc.parent, monkeypatch)
    s = h.make()
    await s.tick()  # owed
    h.settings[setting] = False
    h.clock.move(jst(2026, 11, 10, 13))
    await s.tick()  # the fan switched it off: no longer asked
    h.clock.move(jst(2026, 11, 11, 0, 5))
    await s.tick()
    assert not skips(safe_logs, "owed_lapsed")
