"""The shared "last day the fan was still receiving her messages" (``reach.py``)."""

from __future__ import annotations

import random
from datetime import date, timedelta

from backend.services.memories import reach as rc
from backend.services.memories.recap_period import Period, Streak, build_period

TODAY = date(2026, 11, 10)
LAST_OWN = date(2025, 12, 3)


def streak(start: str, seen_to: str) -> Streak:
    return Streak(
        date.fromisoformat(start),
        date.fromisoformat(start),
        date.fromisoformat(seen_to),
    )


def test_last_sighting_is_the_latest_seen_to():
    assert rc.last_sighting(()) is None
    rows = (streak("2024-07-24", "2025-03-01"), streak("2025-06-01", "2026-01-31"))
    assert rc.last_sighting(rows) == date(2026, 1, 31)


def test_an_ended_subscription_reaches_to_the_last_sighting():
    gone = rc.ended_of(False, False, LAST_OWN, seen_to=date(2026, 8, 1))
    assert gone == rc.Ended(rc.UNSUBSCRIBED, LAST_OWN, date(2026, 8, 1))
    assert rc.reached_until(gone, TODAY) == date(2026, 8, 1)
    assert gone.by_sighting(TODAY)


def test_her_last_message_wins_when_it_is_later():
    gone = rc.ended_of(False, False, LAST_OWN, seen_to=date(2025, 11, 1))
    assert rc.reached_until(gone, TODAY) == LAST_OWN
    assert not gone.by_sighting(TODAY)


def test_without_a_streak_it_is_her_last_message_as_before():
    gone = rc.ended_of(False, False, LAST_OWN)
    assert rc.reached_until(gone, TODAY) == LAST_OWN
    assert not gone.by_sighting(TODAY)
    assert rc.reached_until(rc.ended_of(False, False, None), TODAY) is None


def test_a_sighting_without_her_message_still_reaches():
    gone = rc.ended_of(False, False, None, seen_to=date(2026, 2, 1))
    assert rc.reached_until(gone, TODAY) == date(2026, 2, 1)
    assert gone.by_sighting(TODAY)


def test_a_sighting_after_today_is_capped():
    gone = rc.ended_of(False, False, LAST_OWN, seen_to=date(2027, 1, 5))
    assert rc.reached_until(gone, TODAY) == TODAY
    assert not gone.by_sighting(TODAY)  # the day is today's cap, not the sighting
    assert gone.by_sighting(date(2027, 1, 5))  # on the sighting day itself


def test_her_last_message_after_today_is_never_by_sighting():
    gone = rc.ended_of(False, False, date(2027, 2, 1), seen_to=date(2027, 1, 5))
    assert not gone.by_sighting(TODAY)


def test_a_graduated_member_ignores_the_sighting():
    grad = rc.ended_of(True, False, LAST_OWN, seen_to=date(2026, 8, 1))
    assert grad.reason == rc.AFTER_GRADUATION
    assert rc.reached_until(grad, TODAY) == LAST_OWN
    assert not grad.by_sighting(TODAY)


def test_a_running_subscription_is_today():
    assert rc.ended_of(False, True, LAST_OWN, seen_to=date(2026, 8, 1)) is None
    assert rc.reached_until(None, TODAY) == TODAY


# --- "together for N days": the days the fan was subscribed -------------------------


def span(first: date, last: date) -> list[date]:
    return [first + timedelta(days=i) for i in range((last - first).days + 1)]


def period(
    start: str,
    end: str,
    *,
    ended: bool = False,
    off: tuple[date, ...] = (),
    tail_off: tuple[date, ...] = (),
) -> Period:
    return Period(
        start=date.fromisoformat(start),
        end=date.fromisoformat(end),
        ended=ended,
        off=frozenset(off),
        off_by_rule={},
        days_subscribed=0,
        days_with_messages=0,
        messages=0,
        tail_off=frozenset(tail_off),
    )


def daily(first: date, last: date) -> dict[date, int]:
    return {d: 1 for d in span(first, last)}


def calendar(start: date, until: date) -> int:
    return (until - start).days + 1


def test_without_a_break_it_is_the_calendar_count():
    start, until = date(2025, 3, 1), date(2026, 11, 10)
    periods = {
        2025: period("2025-03-01", "2025-12-31"),
        2026: period("2026-01-01", "2026-11-08"),  # quiet since: still running
    }
    got = rc.together_days(start, until, periods, proven=())
    assert got.days == got.calendar == calendar(start, until)
    assert got.left_out == {}


def test_a_running_subscription_counts_up_to_today():
    start, today = date(2026, 1, 1), date(2026, 11, 10)
    p = {2026: period("2026-01-01", "2026-10-01")}  # 40 quiet days, not ended
    assert rc.together_days(start, today, p, proven=()).days == calendar(start, today)


def test_an_ended_period_stops_at_its_end():
    start, until = date(2026, 1, 1), date(2026, 10, 1)
    p = {2026: period("2026-01-01", "2026-10-01", ended=True)}
    assert rc.together_days(start, until, p, proven=()).days == calendar(start, until)
    # the last sighting reaches past her last message: those days stay out
    later = rc.together_days(start, date(2026, 10, 20), p, proven=())
    assert later.days == calendar(start, until)
    assert later.left_out == {rc.LEFT_AFTER_END: 19}


def _built(year: int, today: date, days, **kw) -> Period:
    p = build_period(year, today, days, subscription_start=date(year, 1, 1), **kw)
    assert p is not None
    return p


def test_a_recorded_break_is_left_out():
    days = {
        **daily(date(2026, 1, 1), date(2026, 3, 31)),
        **daily(date(2026, 6, 1), date(2026, 11, 10)),
    }
    s1 = Streak(date(2026, 1, 1), date(2026, 1, 1), date(2026, 3, 31), True)
    s2 = Streak(date(2026, 6, 1), date(2026, 6, 1), date(2026, 11, 10), True)
    p = _built(2026, date(2026, 11, 10), days, streaks=(s1, s2))
    assert p.off_by_rule["recorded"] == 61
    got = rc.together_days(date(2026, 1, 1), date(2026, 11, 10), {2026: p}, proven=())
    assert got.days == calendar(date(2026, 1, 1), date(2026, 11, 10)) - 61
    assert got.left_out == {rc.LEFT_OFF: 61}
    assert got.off_by_rule == {"recorded": 61}


def test_an_evidence_break_is_left_out():
    days = {
        **daily(date(2026, 1, 1), date(2026, 1, 31)),
        **daily(date(2026, 3, 1), date(2026, 11, 10)),
    }
    p = _built(2026, date(2026, 11, 10), days, known_starts=(date(2026, 3, 1),))
    assert p.off_by_rule["evidence"] == 28
    got = rc.together_days(date(2026, 1, 1), date(2026, 11, 10), {2026: p}, proven=())
    assert got.left_out == {rc.LEFT_OFF: 28}
    assert got.off_by_rule == {"evidence": 28}


def test_an_inferred_break_is_left_out():
    days = {
        **daily(date(2026, 1, 1), date(2026, 4, 30)),
        **daily(date(2026, 6, 1), date(2026, 11, 10)),
    }
    p = _built(2026, date(2026, 11, 10), days)
    assert p.off_by_rule["inferred"] == 31
    got = rc.together_days(date(2026, 1, 1), date(2026, 11, 10), {2026: p}, proven=())
    assert got.days == calendar(date(2026, 1, 1), date(2026, 11, 10)) - 31
    assert got.off_by_rule == {"inferred": 31}


def test_a_break_across_new_year_is_left_out():
    start, until = date(2025, 6, 1), date(2026, 11, 10)
    periods = {
        2025: period("2025-06-01", "2025-12-10", ended=True),
        2026: period("2026-02-15", "2026-11-10"),  # came back late: no Jan 1 start
    }
    got = rc.together_days(start, until, periods, proven=())
    assert got.left_out == {rc.LEFT_AFTER_END: 21, rc.LEFT_BEFORE_START: 45}
    assert got.days == calendar(start, until) - 66


def test_early_january_stands_still_until_her_first_message():
    start = date(2026, 1, 1)
    periods = {2026: period("2026-01-01", "2026-12-31"), 2027: None}
    jan5 = rc.together_days(start, date(2027, 1, 5), periods, proven=())
    assert jan5.days == 365  # the whole of 2026, nothing of 2027 yet
    assert jan5.left_out == {rc.LEFT_NO_PERIOD: 5}
    assert rc.together_days(start, date(2027, 1, 1), periods, proven=()).days == 365


def test_the_first_day_clips_a_period_that_starts_before_it():
    p = {
        2026: period(
            "2026-01-01",
            "2026-11-10",
            off=tuple(span(date(2026, 2, 1), date(2026, 2, 10))),
        )
    }
    got = rc.together_days(date(2026, 2, 5), date(2026, 11, 10), p, proven=())
    assert got.calendar == calendar(date(2026, 2, 5), date(2026, 11, 10))
    assert got.left_out == {rc.LEFT_OFF: 6}  # Feb 5..10 only


def test_a_tail_off_day_is_left_out_while_the_period_runs():
    tail = tuple(span(date(2026, 10, 2), date(2026, 10, 20)))
    p = {2026: period("2026-01-01", "2026-10-01", tail_off=tail)}
    got = rc.together_days(date(2026, 1, 1), date(2026, 11, 10), p, proven=())
    assert got.left_out == {rc.LEFT_TAIL_OFF: 19}


def test_a_start_after_until_counts_nothing():
    got = rc.together_days(date(2026, 11, 11), date(2026, 11, 10), {}, proven=())
    assert got.days == 0 and got.calendar == 0


def test_never_more_than_the_calendar_count():
    rng = random.Random(20261220)
    today = date(2026, 11, 10)
    for _ in range(300):
        start = date(2022, 1, 1) + timedelta(days=rng.randrange(0, 1700))
        days: dict[date, int] = {}
        d = start - timedelta(days=rng.randrange(0, 60))
        while d <= today:
            if rng.random() < rng.choice((0.2, 0.6, 0.95)):
                days[d] = 1
            d += timedelta(days=rng.choice((1, 1, 1, 2, 9, 40)))
        starts = tuple(
            start + timedelta(days=rng.randrange(0, 1500))
            for _ in range(rng.randrange(0, 3))
        )
        periods = {
            y: build_period(
                y, today, days, subscription_start=start, known_starts=starts
            )
            for y in range(start.year, today.year + 1)
        }
        until = today - timedelta(days=rng.randrange(0, 200))
        proven = []
        for _ in range(rng.randrange(0, 3)):
            a = start + timedelta(days=rng.randrange(-100, 1700))
            proven.append(Streak(a, a, a + timedelta(days=rng.randrange(0, 400))))
        plain = rc.together_days(start, until, periods, proven=())
        got = rc.together_days(start, until, periods, proven=proven)
        assert 0 <= plain.days <= got.days <= max(got.calendar, 0)
        assert got.days - got.proven_extra == plain.days
        assert got.days + sum(got.left_out.values()) == max(got.calendar, 0)


# --- proven days count -----------------------------------------------------------


def seen(start: str, seen_to: str, observed: bool = False) -> Streak:
    a = date.fromisoformat(start)
    return Streak(a, a, date.fromisoformat(seen_to), observed)


def test_proven_leading_days_before_her_first_message_count():
    start, until = date(2026, 1, 1), date(2026, 11, 10)
    p = {2026: period("2026-02-15", "2026-11-10")}  # her first message came late
    plain = rc.together_days(start, until, p, proven=())
    assert plain.left_out == {rc.LEFT_BEFORE_START: 45}
    got = rc.together_days(start, until, p, proven=[seen("2026-01-01", "2026-01-20")])
    assert got.days == plain.days + 20 and got.proven_extra == 20
    assert got.left_out == {rc.LEFT_BEFORE_START: 25}  # Jan 21 .. Feb 14: unproven


def test_a_proven_tail_after_an_ended_period_counts():
    start, until = date(2026, 1, 1), date(2026, 11, 10)
    p = {2026: period("2026-01-01", "2026-10-01", ended=True)}
    got = rc.together_days(start, until, p, proven=[seen("2025-06-01", "2026-10-20")])
    assert got.proven_extra == 19  # Oct 2 .. Oct 20
    assert got.left_out == {rc.LEFT_AFTER_END: 21}  # Oct 21 .. Nov 10: unproven
    assert got.days == calendar(start, until) - 21


def test_a_year_without_a_message_counts_its_proven_days_only():
    start, until = date(2025, 1, 1), date(2026, 11, 10)
    p = {2025: None, 2026: period("2026-01-01", "2026-11-10")}
    got = rc.together_days(
        start, until, p, proven=[seen("2025-03-01", "2025-03-31", observed=True)]
    )
    assert got.proven_extra == 31
    assert got.left_out == {rc.LEFT_NO_PERIOD: 365 - 31}
    assert got.days == calendar(date(2026, 1, 1), until) + 31


def test_a_proven_day_inside_the_period_counts_once():
    start, until = date(2026, 1, 1), date(2026, 11, 10)
    p = {2026: period("2026-01-01", "2026-11-10")}
    twice = [seen("2026-01-01", "2026-06-30"), seen("2026-03-01", "2026-11-10")]
    got = rc.together_days(start, until, p, proven=twice)
    assert got.days == calendar(start, until) and got.proven_extra == 0


def test_a_proven_day_outside_start_and_until_does_not_count():
    start, until = date(2026, 3, 1), date(2026, 3, 31)
    p = {2026: None}
    got = rc.together_days(start, until, p, proven=[seen("2026-01-01", "2026-12-31")])
    assert got.days == got.calendar == 31 and got.proven_extra == 31


def test_off_days_are_split_by_the_rule_that_made_them_off():
    """A recorded break, an evidence break and an inferred one in one year:
    ``off_by_rule`` names each and sums to ``left_out["off"]``; the tail's
    off days are split the same way; N is unchanged by the split."""
    days = {
        **daily(date(2026, 1, 1), date(2026, 1, 31)),
        **daily(date(2026, 3, 1), date(2026, 4, 30)),  # Feb: evidence (start Mar 1)
        **daily(date(2026, 6, 1), date(2026, 7, 31)),  # May: inferred
        **daily(date(2026, 9, 1), date(2026, 10, 1)),  # Aug: recorded
    }
    s1 = Streak(date(2026, 6, 1), date(2026, 6, 1), date(2026, 7, 31), True)
    s2 = Streak(date(2026, 9, 1), date(2026, 9, 1), date(2026, 10, 1), True)
    today = date(2026, 11, 10)
    p = _built(2026, today, days, streaks=(s1, s2), known_starts=(date(2026, 3, 1),))
    got = rc.together_days(date(2026, 1, 1), today, {2026: p}, proven=())
    assert got.off_by_rule == {"evidence": 28, "inferred": 31, "recorded": 31}
    assert sum(got.off_by_rule.values()) == got.left_out[rc.LEFT_OFF]
    assert got.days + sum(got.left_out.values()) == got.calendar
    assert got.tail_off_by_rule == {}


def test_tail_off_days_are_split_by_rule():
    days = daily(date(2026, 1, 1), date(2026, 10, 25))  # quiet since: still running
    today = date(2026, 11, 10)
    p = _built(2026, today, days, known_starts=(date(2026, 11, 5),))
    got = rc.together_days(date(2026, 1, 1), today, {2026: p}, proven=())
    assert got.left_out.get(rc.LEFT_TAIL_OFF) == 10  # Oct 26 .. Nov 4
    assert got.tail_off_by_rule == {"evidence": 10}
    assert got.off_by_rule == {}


def test_a_hand_built_period_without_rules_reads_as_unknown():
    p = {
        2026: period(
            "2026-01-01",
            "2026-11-10",
            off=tuple(span(date(2026, 2, 1), date(2026, 2, 3))),
        )
    }
    got = rc.together_days(date(2026, 1, 1), date(2026, 11, 10), p, proven=())
    assert got.off_by_rule == {"unknown": 3}
