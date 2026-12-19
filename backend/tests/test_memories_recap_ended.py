"""The recap's "ended": one shared decision (``reach.period_ended``).

The silence rule (``recap_period.build_period``: more than 21 days without
her message) is corrected by the server's state: for the year that contains
today the subscription decides alone; for a past year a still running
subscription keeps a quiet tail open while nothing came after it. Member
names and folders are made up.
"""

from __future__ import annotations

import dataclasses
import json
from datetime import date, datetime, timedelta, timezone
from unittest.mock import patch

import pytest
import time_machine
from structlog.testing import capture_logs

from backend.services import app_state
from backend.services.memories import index as mi
from backend.services.memories import oshi as oshi_mod
from backend.services.memories import recap
from backend.services.memories import recap_personal as rp
from backend.services.memories import subscription_state
from backend.services.memories.reach import (
    AFTER_GRADUATION,
    UNSUBSCRIBED,
    Ended,
    Standing,
    period_ended,
    unreached,
)
from backend.services.memories.recap_period import build_period
from backend.tests.test_memories_recap import (
    HIKARI,
    IMAGE_SIZES,
    JST,
    SERVICE,
    SHIZUKU,
    SVC_NAME,
    build,
    every,
    full_rows,
    summary_of,
    write_images,
    write_room,
    write_subs,
)


def period_of(year: int, today: date, first: date, last: date, step: int = 1):
    """Her period of ``year`` with a message every ``step`` days in ``[first, last]``."""
    days = {}
    d = first
    while d <= last:
        days[d] = 1
        d += timedelta(days=step)
    p = build_period(
        year, today, days, subscription_start=None, streaks=(), known_starts=()
    )
    assert p is not None
    return p


RUNNING = Standing(None, None)


# --- the pure decision ---------------------------------------------------------


def test_this_year_quiet_and_subscribed_has_not_ended():
    today = date(2026, 12, 10)
    p = period_of(2026, today, date(2026, 1, 1), date(2026, 11, 10))
    assert p.ended  # the silence rule: 30 quiet days
    standing = Standing(None, date(2026, 11, 10))
    assert period_ended(p, today, standing, starts=()) == (False, "running")


def test_this_year_the_server_ended_it_five_days_after_her_last_message():
    today = date(2026, 12, 10)
    p = period_of(2026, today, date(2026, 1, 1), date(2026, 12, 5))
    assert not p.ended  # five days: not by silence
    standing = Standing(Ended(UNSUBSCRIBED, date(2026, 12, 5)), date(2026, 12, 5))
    assert period_ended(p, today, standing, starts=()) == (True, "server_ended")


def test_this_year_graduated_five_days_ago_has_ended():
    today = date(2026, 12, 10)
    p = period_of(2026, today, date(2026, 1, 1), date(2026, 12, 5))
    standing = Standing(Ended(AFTER_GRADUATION, date(2026, 12, 5)), date(2026, 12, 5))
    assert period_ended(p, today, standing, starts=()) == (True, "graduated")


def test_a_past_year_quiet_since_early_december_and_still_running_stays_open():
    today = date(2027, 1, 20)
    p = period_of(2026, today, date(2026, 1, 1), date(2026, 12, 3))
    assert p.ended  # 28 quiet days to Dec 31
    standing = Standing(None, date(2026, 12, 3))  # nothing since
    assert period_ended(p, today, standing, starts=()) == (False, "quiet_still_running")


def test_a_past_year_with_a_later_message_keeps_the_silence_rule():
    today = date(2027, 1, 20)
    p = period_of(2026, today, date(2026, 1, 1), date(2026, 12, 3))
    standing = Standing(None, date(2027, 1, 5))  # she wrote again in January
    assert period_ended(p, today, standing, starts=()) == (True, "silence")


def test_a_past_year_the_server_ended_keeps_the_silence_rule():
    today = date(2027, 1, 20)
    p = period_of(2026, today, date(2026, 1, 1), date(2026, 12, 3))
    standing = Standing(Ended(UNSUBSCRIBED, date(2026, 12, 3)), date(2026, 12, 3))
    assert period_ended(p, today, standing, starts=()) == (True, "silence")
    open_tail = period_of(2026, today, date(2026, 1, 1), date(2026, 12, 29))
    assert period_ended(open_tail, today, standing, starts=()) == (False, "silence")


def test_a_past_year_with_a_known_start_after_its_end_keeps_the_silence_rule():
    """A subscription start after the period's end proves a break (G3)."""
    today = date(2027, 1, 20)
    p = period_of(2026, today, date(2026, 1, 1), date(2026, 12, 3))
    standing = Standing(None, date(2026, 12, 3))  # running, nothing since
    later = (date(2025, 4, 1), date(2027, 1, 5))  # she was subscribed again in Jan
    assert period_ended(p, today, standing, starts=later) == (True, "silence")
    on_end = (date(2025, 4, 1), date(2026, 12, 3))  # a start on the end day: no break
    assert period_ended(p, today, standing, starts=on_end) == (
        False,
        "quiet_still_running",
    )


def test_this_year_a_later_start_changes_nothing():
    today = date(2026, 12, 10)
    p = period_of(2026, today, date(2026, 1, 1), date(2026, 11, 10))
    standing = Standing(None, date(2026, 11, 10))
    assert period_ended(p, today, standing, starts=(date(2026, 12, 1),)) == (
        False,
        "running",
    )


def test_the_poster_reads_the_decided_period():
    """A quiet, subscribed past December keeps a later anniversary on the poster."""
    today = date(2027, 1, 20)
    p = period_of(2026, today, date(2026, 1, 1), date(2026, 12, 3))
    reach = rp.Reach(p, date(2026, 12, 31), False, date(2026, 12, 3))
    assert unreached(reach, date(2026, 12, 20)) == UNSUBSCRIBED  # silence alone
    decided = rp.ri.decided_period(
        p, today, Standing(None, date(2026, 12, 3)), "58", starts=()
    )
    kept = rp.Reach(decided, date(2026, 12, 31), False, date(2026, 12, 3))
    assert unreached(kept, date(2026, 12, 20)) is None


def test_the_decision_logs_only_when_it_differs_from_the_silence_rule():
    today = date(2026, 12, 10)
    quiet = period_of(2026, today, date(2026, 1, 1), date(2026, 11, 10))
    with capture_logs() as logs:
        out = rp.ri.decided_period(quiet, today, RUNNING, "58", starts=())
    assert out is not None and out.ended is False
    lines = [e for e in logs if e["event"] == "recap_period_ended_by_state"]
    assert lines == [
        {
            "event": "recap_period_ended_by_state",
            "log_level": "debug",
            "member_id": "58",
            "year": 2026,
            "silence_rule": True,
            "decided": False,
            "reason": "running",
        }
    ]
    busy = period_of(2026, today, date(2026, 1, 1), date(2026, 12, 9))
    with capture_logs() as logs:
        rp.ri.decided_period(busy, today, RUNNING, "58", starts=())
    assert not [e for e in logs if e["event"] == "recap_period_ended_by_state"]


# --- the member recap ----------------------------------------------------------

QUIET_NOW = datetime(2026, 12, 10, 12, 0, tzinfo=JST)


def lapse(sdir, *groups):
    """The server reports these groups' subscriptions as no longer active."""
    (sdir / "sync_metadata.json").write_text(
        json.dumps({"server_groups": {g: {"is_active": False} for g in groups}}),
        encoding="utf-8",
    )


@pytest.fixture
def svc(tmp_path, monkeypatch):
    async def no_oshi(service):
        return set()

    monkeypatch.setattr(oshi_mod, "oshi_names", no_oshi)
    mi.set_db_path(tmp_path / "idx.db")
    app_state.set_db_path(tmp_path / "app.db")
    app_state.init_db()
    s = tmp_path / SVC_NAME
    s.mkdir()
    return s


def rows_until(last: str):
    """The full-tier year of ``test_memories_recap`` cut after the JST date ``last``."""
    cut = datetime.fromisoformat(last).replace(tzinfo=JST) + timedelta(days=1)
    limit = cut.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return [r for r in full_rows() if r["timestamp"] < limit]


def write_year(svc, last: str):
    write_room(svc, HIKARI, rows_until(last))
    write_images(svc, HIKARI, IMAGE_SIZES)
    write_subs(svc, {"34": "2024-07-24"})


@pytest.fixture
def quiet(svc):
    """A full year that went quiet on 2026-11-10 (30 days before QUIET_NOW)."""
    write_year(svc, "2026-11-10")
    return svc


def year_map(payload):
    return next(s["data"] for s in payload["slides"] if s["key"] == "year_map")


@pytest.mark.asyncio
async def test_this_year_quiet_and_subscribed_the_recap_runs_to_december(quiet):
    with capture_logs() as logs:
        p = await build(quiet, "空野ひかり", QUIET_NOW)
    end = date.fromisoformat(p["period"]["end"])
    assert (QUIET_NOW.date() - end).days > 21  # ended by the silence rule
    assert p["period"]["ended"] is False
    assert year_map(p)["month_to"] == 12
    assert any(
        e["event"] == "recap_period_ended_by_state" and e["reason"] == "running"
        for e in logs
    )


@pytest.mark.asyncio
async def test_an_unknown_server_state_counts_as_subscribed(quiet):
    # an entry for another group only, then an unreadable file
    (quiet / "sync_metadata.json").write_text(
        json.dumps({"server_groups": {"99": {"is_active": False}}}), encoding="utf-8"
    )
    assert (await build(quiet, "空野ひかり", QUIET_NOW))["period"]["ended"] is False
    (quiet / "sync_metadata.json").write_text("{not json", encoding="utf-8")
    assert (await build(quiet, "空野ひかり", QUIET_NOW))["period"]["ended"] is False


@pytest.mark.asyncio
async def test_the_recap_of_a_member_the_server_ended_five_days_after_her_last(svc):
    write_year(svc, "2026-12-05")
    lapse(svc, "34")
    p = await build(svc, "空野ひかり", QUIET_NOW)
    end = date.fromisoformat(p["period"]["end"])
    assert (QUIET_NOW.date() - end).days <= 21  # not ended by the silence rule
    assert p["period"]["ended"] is True


@pytest.mark.asyncio
async def test_a_change_of_the_lapsed_set_misses_the_recap_cache(quiet):
    first = await build(quiet, "空野ひかり", QUIET_NOW)
    assert first["period"]["ended"] is False
    lapse(quiet, "34")
    with capture_logs() as logs:
        second = await build(quiet, "空野ひかり", QUIET_NOW)
    assert [e["outcome"] for e in logs if e["event"] == "recap.cache"] == ["miss"]
    assert second["period"]["ended"] is True
    assert year_map(second)["month_to"] == 11


@pytest.mark.asyncio
async def test_a_past_quiet_december_stays_open_while_still_subscribed(svc):
    write_room(svc, HIKARI, every(1, date(2025, 11, 1), date(2025, 12, 3), 100))
    p = await build(svc, "空野ひかり", datetime(2026, 1, 20, 12, tzinfo=JST), 2025)
    assert p["period"]["ended"] is False
    lapse(svc, "34")
    p = await build(svc, "空野ひかり", datetime(2026, 1, 20, 12, tzinfo=JST), 2025)
    assert p["period"]["ended"] is True  # the silence rule


@pytest.mark.asyncio
async def test_a_past_quiet_december_with_a_new_streak_after_it_has_ended(svc):
    write_room(svc, HIKARI, every(1, date(2025, 11, 1), date(2025, 12, 3), 100))
    write_subs(
        svc,
        {"34": "2025-11-01"},
        {
            "34": [
                {
                    "start": "2026-01-10",
                    "seen_from": "2026-01-10",
                    "seen_to": "2026-01-19",
                }
            ]
        },
    )
    p = await build(svc, "空野ひかり", datetime(2026, 1, 20, 12, tzinfo=JST), 2025)
    assert p["period"]["ended"] is True  # the break keeps the silence rule


@pytest.mark.asyncio
async def test_the_member_recap_reads_the_server_state_once(quiet):
    with patch.object(
        subscription_state,
        "lapsed_groups",
        wraps=subscription_state.lapsed_groups,
    ) as spy:
        await build(quiet, "空野ひかり", QUIET_NOW)
    assert spy.call_count == 1


@pytest.mark.asyncio
async def test_the_overview_and_the_personal_poster_read_it_once(quiet):
    write_room(quiet, SHIZUKU, every(1, date(2026, 10, 5), date(2026, 11, 20), 900))
    with (
        time_machine.travel(QUIET_NOW, tick=False),
        patch.object(
            subscription_state,
            "lapsed_groups",
            wraps=subscription_state.lapsed_groups,
        ) as spy,
    ):
        now = datetime.now(timezone.utc)
        await recap.build_members_overview(SERVICE, quiet, 2026, now=now)
        assert spy.call_count <= 1
        spy.reset_mock()
        await rp.build_personal_poster(SERVICE, quiet, 2026, now=now)
        assert spy.call_count == 1


@pytest.mark.asyncio
async def test_the_personal_poster_decides_with_the_same_rule(quiet):
    with time_machine.travel(QUIET_NOW, tick=False):
        s = await summary_of(quiet, "空野ひかり")
        now = datetime.now(timezone.utc)
        tagged = await rp.mf.get_person_facts(quiet, s)
    subs = rp.ri.Subscriptions({}, {})
    reach = rp._reach(subs, s, tagged, 2026, now, frozenset())
    assert reach.period is not None and reach.period.ended is False
    ended = rp._reach(subs, s, tagged, 2026, now, frozenset({"34"}))
    assert ended.period is not None and ended.period.ended is True
    graduated = dataclasses.replace(s, graduated=True)
    out = rp._reach(subs, graduated, tagged, 2026, now, frozenset())
    assert out.period is not None and out.period.ended is True


# --- the year's last day so far, served for the year map (G4) --------------------


@pytest.mark.asyncio
async def test_the_period_serves_the_years_last_day_so_far(quiet, svc):
    p = await build(quiet, "空野ひかり", QUIET_NOW)
    assert p["period"]["open_to"] == "2026-12-10"  # the year of today: today
    p = await build(quiet, "空野ひかり", datetime(2027, 1, 20, 12, tzinfo=JST))
    assert p["period"]["open_to"] == "2026-12-31"  # a past year: its Dec 31


@pytest.mark.asyncio
async def test_a_graduated_members_period_serves_the_same_day(quiet):
    with time_machine.travel(QUIET_NOW, tick=False):
        s = dataclasses.replace(await summary_of(quiet, "空野ひかり"), graduated=True)
        p = await recap.build_member_recap(
            SERVICE, quiet, s, 2026, now=datetime.now(timezone.utc)
        )
    assert p["period"]["ended"] is True
    assert p["period"]["open_to"] == "2026-12-10"


# --- a recorded lapse after her last message (H1) ---------------------------------


async def _archive_days(sdir, first: date, last: date, state, start_of) -> None:
    """Daily subscription checks from ``first`` to ``last`` with the server's state."""
    from unittest.mock import AsyncMock

    from backend.services.memories.subscriptions import archive_subscription_starts

    client = AsyncMock()
    day = first
    while day <= last:
        client.get_subscription_streak = AsyncMock(
            return_value={"current_start_at_date": start_of(day)}
        )
        await archive_subscription_starts(
            client, None, [34], sdir, active={"34": state(day)}, today=day
        )
        day += timedelta(days=1)


@pytest.mark.asyncio
async def test_a_recorded_lapse_after_her_last_message_is_not_her_silence(svc):
    lapse_from, back = date(2026, 10, 16), date(2026, 11, 20)
    today = date(2026, 12, 19)
    write_room(svc, HIKARI, rows_until("2026-09-30"))
    write_images(svc, HIKARI, IMAGE_SIZES)
    await _archive_days(
        svc,
        date(2026, 1, 1),
        today,
        lambda d: not lapse_from <= d < back,
        lambda d: "2025-11-01" if d < back else "2026-11-20",
    )
    (svc / "sync_metadata.json").write_text(
        json.dumps({"server_groups": {"34": {"is_active": True}}}), encoding="utf-8"
    )
    now = datetime(2026, 12, 19, 12, tzinfo=JST)
    with capture_logs() as built:
        p = await build(svc, "空野ひかり", now)
    (line,) = [e for e in built if e["event"] == "recap.build"]
    assert (line["tail_off_recorded"], line["tail_off_evidence"]) == (35, 0)
    assert line["off_days"] == 0
    period = p["period"]
    # the cover's numbers stay over [start, end]
    end = period["end"]
    assert end <= "2026-09-30" and period["ended"] is False
    assert period["open_to"] == "2026-12-19"
    span = (date.fromisoformat(end) - date.fromisoformat(period["start"])).days + 1
    assert period["days_subscribed"] == span  # no off day inside [start, end]
    lapse = {
        (lapse_from + timedelta(days=i)).isoformat()
        for i in range((back - lapse_from).days)
    }
    off = set(year_map(p)["off"])
    assert lapse <= off
    assert "2026-10-15" not in off and "2026-11-20" not in off
    assert {d for d in off if d > end} == lapse
    # the personal poster drops the first anniversary (Nov 1) on a lapsed day
    with time_machine.travel(now, tick=False):
        s = await summary_of(svc, "空野ひかり")
        tagged = await rp.mf.get_person_facts(svc, s)
        subs = rp.ri.load_subscriptions(svc)
        reach = rp._reach(
            subs, s, tagged, 2026, datetime.now(timezone.utc), frozenset()
        )
    assert unreached(reach, date(2026, 11, 1)) == UNSUBSCRIBED
    assert unreached(reach, date(2026, 12, 1)) is None
    with (
        time_machine.travel(now, tick=False),
        capture_logs() as logs,
    ):
        await rp.build_personal_poster(
            SERVICE, svc, 2026, now=datetime.now(timezone.utc)
        )
    assert any(
        e["event"] == "memories_skip"
        and e.get("view") == "personal"
        and e.get("reason") == "anniv_unsubscribed"
        for e in logs
    )
