"""Recap period and not-subscribed days (spec section 4): pure date arithmetic."""

from datetime import date, timedelta
from typing import Any

import pytest

from backend.services.memories.recap_period import (
    Period,
    Streak,
    build_period,
    collective_quiet_days,
    missing_days,
    quiet_threshold,
)

D = date


def days(start: date, end: date, skip: tuple[date, ...] = ()) -> dict[date, int]:
    """One message on every date of ``[start, end]`` except ``skip``."""
    out: dict[date, int] = {}
    d = start
    while d <= end:
        if d not in skip:
            out[d] = 1
        d += timedelta(days=1)
    return out


def span(start: date, end: date) -> tuple[date, ...]:
    return tuple(days(start, end))


def period(msgs: dict[date, int], today: date = D(2026, 12, 10), **kw: Any) -> Period:
    p = build_period(2026, today, msgs, **kw)
    assert p is not None
    return p


# --- period start / end -----------------------------------------------------


def test_full_year_daily_poster_has_no_off_days():
    p = period(days(D(2026, 1, 1), D(2026, 12, 8)), subscription_start=None)
    assert (p.start, p.end, p.ended) == (D(2026, 1, 1), D(2026, 12, 8), False)
    assert p.off == frozenset()
    assert p.off_by_rule == {"recorded": 0, "evidence": 0, "inferred": 0}
    assert p.days_subscribed == 342  # Jan 1 .. Dec 8 inclusive
    assert (p.days_with_messages, p.messages) == (342, 342)


def test_subscription_start_inside_the_year_is_the_start():
    p = period(days(D(2026, 3, 1), D(2026, 12, 1)), subscription_start=D(2026, 3, 1))
    assert p.start == D(2026, 3, 1)


def test_first_message_more_than_21_days_after_the_start_wins():
    p = period(days(D(2026, 3, 30), D(2026, 12, 1)), subscription_start=D(2026, 3, 1))
    assert p.start == D(2026, 3, 30)  # gap of 29 days


def test_first_message_exactly_21_days_after_start_keeps_the_start():
    p = period(days(D(2026, 3, 22), D(2026, 12, 1)), subscription_start=D(2026, 3, 1))
    assert p.start == D(2026, 3, 1)


def test_first_message_before_the_subscription_start_wins():
    p = period(days(D(2026, 2, 20), D(2026, 12, 1)), subscription_start=D(2026, 3, 1))
    assert p.start == D(2026, 2, 20)


def test_subscription_start_in_an_earlier_year_means_jan_1():
    p = period(days(D(2026, 1, 5), D(2026, 12, 1)), subscription_start=D(2024, 6, 1))
    assert p.start == D(2026, 1, 1)


def test_subscription_start_in_a_later_year_falls_back_to_the_first_message():
    p = period(days(D(2026, 2, 15), D(2026, 12, 1)), subscription_start=D(2027, 1, 3))
    assert p.start == D(2026, 2, 15)  # Jan 1 rule, gap 45 days


def test_unknown_subscription_start_with_early_first_message():
    p = period(days(D(2026, 1, 10), D(2026, 12, 1)), subscription_start=None)
    assert p.start == D(2026, 1, 1)


def test_ended_after_21_days_without_a_message():
    msgs = days(D(2026, 1, 1), D(2026, 11, 1))
    assert period(msgs, subscription_start=None).ended is True  # 39 days
    msgs = days(D(2026, 1, 1), D(2026, 12, 1))
    assert period(msgs, subscription_start=None).ended is False  # 9 days


@pytest.mark.parametrize(
    ("last", "today", "ended"),
    [
        (D(2026, 11, 19), D(2026, 12, 10), False),  # 21 quiet days: not ended
        (D(2026, 11, 18), D(2026, 12, 10), True),  # 22 quiet days: ended
        # a past year is judged on Dec 31
        (D(2026, 12, 10), D(2027, 2, 1), False),  # 21 days before Dec 31
        (D(2026, 12, 9), D(2027, 2, 1), True),  # 22 days before Dec 31
    ],
)
def test_the_silence_rule_ends_after_more_than_21_days(last, today, ended):
    msgs = days(last - timedelta(days=39), last)
    assert period(msgs, today=today, subscription_start=None).ended is ended


def test_messages_after_today_or_in_other_years_are_ignored():
    msgs = days(D(2025, 12, 1), D(2026, 12, 20))
    msgs.update(days(D(2027, 1, 1), D(2027, 1, 5)))
    p = period(msgs, today=D(2026, 12, 10), subscription_start=None)
    assert p.end == D(2026, 12, 10)
    assert p.messages == 344  # Jan 1 .. Dec 10


def test_year_end_caps_the_period_at_dec_31():
    p = build_period(
        2026,
        D(2027, 2, 1),
        days(D(2026, 1, 1), D(2027, 1, 20)),
        subscription_start=None,
    )
    assert p is not None and p.end == D(2026, 12, 31)


def test_no_message_in_the_year_is_none():
    assert build_period(2026, D(2026, 12, 10), {}, subscription_start=None) is None
    other_year = days(D(2025, 1, 1), D(2025, 12, 31))
    assert (
        build_period(2026, D(2026, 12, 10), other_year, subscription_start=None) is None
    )


def test_messages_only_after_today_is_none():
    msgs = days(D(2026, 12, 11), D(2026, 12, 20))
    assert build_period(2026, D(2026, 12, 10), msgs, subscription_start=None) is None


def test_zero_counts_are_not_messages():
    msgs = {D(2026, 5, 1): 0, D(2026, 5, 2): 3}
    p = period(msgs, subscription_start=None)
    assert (p.start, p.end, p.messages, p.days_with_messages) == (
        D(2026, 5, 2),
        D(2026, 5, 2),
        3,
        1,
    )


# --- recorded ---------------------------------------------------------------


def test_recorded_gap_between_streaks_is_off():
    gap = span(D(2026, 8, 15), D(2026, 8, 28))
    msgs = days(D(2026, 1, 1), D(2026, 12, 1), skip=gap)
    streaks = [
        Streak(D(2026, 1, 1), D(2026, 1, 5), D(2026, 8, 14)),
        Streak(D(2026, 8, 29), D(2026, 8, 29), D(2026, 12, 1)),
    ]
    p = period(msgs, subscription_start=None, streaks=streaks)
    assert p.off == frozenset(gap)
    assert p.off_by_rule == {"recorded": 14, "evidence": 0, "inferred": 0}


def test_recorded_sorts_streaks_and_keeps_days_with_messages():
    gap = span(D(2026, 8, 15), D(2026, 8, 28))
    msgs = days(D(2026, 1, 1), D(2026, 12, 1), skip=gap)
    msgs[D(2026, 8, 20)] = 2  # a message inside the gap stays a message day
    streaks = [
        Streak(D(2026, 8, 29), D(2026, 8, 29), D(2026, 12, 1)),
        Streak(D(2026, 1, 1), D(2026, 1, 5), D(2026, 8, 14)),
    ]
    p = period(msgs, subscription_start=None, streaks=streaks)
    assert D(2026, 8, 20) not in p.off
    assert p.off_by_rule["recorded"] == 13


def test_recorded_days_outside_the_period_are_ignored():
    # The first streak was last seen in 2025 and the second starts Mar 1:
    # Jan 1 .. Feb 28 is a recorded gap, but the period starts at the first
    # message (Mar 1), so none of it counts.
    msgs = days(D(2026, 3, 1), D(2026, 12, 1))
    streaks = [
        Streak(D(2025, 1, 1), D(2025, 1, 5), D(2025, 12, 1)),
        Streak(D(2026, 3, 1), D(2026, 3, 1), D(2026, 12, 1)),
    ]
    p = period(msgs, subscription_start=None, streaks=streaks)
    assert p.start == D(2026, 3, 1)
    assert p.off == frozenset()


# --- evidence ---------------------------------------------------------------


def test_evidence_run_before_a_known_start_is_off():
    gap = span(D(2026, 8, 15), D(2026, 8, 28))
    msgs = days(D(2026, 1, 1), D(2026, 10, 31), skip=gap)
    p = period(msgs, subscription_start=None, known_starts=[D(2026, 8, 29)])
    assert p.off == frozenset(gap)
    assert p.off_by_rule == {"recorded": 0, "evidence": 14, "inferred": 0}


def test_evidence_takes_the_start_of_a_streak_too():
    gap = span(D(2026, 8, 15), D(2026, 8, 28))
    msgs = days(D(2026, 1, 1), D(2026, 10, 31), skip=gap)
    streaks = [Streak(D(2026, 8, 29), D(2026, 8, 29), D(2026, 10, 31))]
    p = period(msgs, subscription_start=None, streaks=streaks)
    assert p.off_by_rule["evidence"] == 14


def test_evidence_needs_a_message_before_the_start():
    # Period starts Aug 10 (subscription start, first message 19 days later);
    # the streak start Aug 29 has no message before it inside the period.
    msgs = days(D(2026, 8, 29), D(2026, 10, 31))
    p = period(msgs, subscription_start=D(2026, 8, 10), known_starts=[D(2026, 8, 29)])
    assert p.start == D(2026, 8, 10)
    assert p.off_by_rule["evidence"] == 0


def test_evidence_does_nothing_when_the_day_before_has_a_message():
    msgs = days(D(2026, 1, 1), D(2026, 10, 31))
    p = period(msgs, subscription_start=None, known_starts=[D(2026, 8, 29)])
    assert p.off == frozenset()


def test_evidence_ignores_starts_outside_the_period():
    msgs = days(D(2026, 2, 1), D(2026, 10, 31), skip=(D(2026, 5, 5),))
    p = period(
        msgs,
        subscription_start=None,
        known_starts=[D(2026, 2, 1), D(2025, 6, 1), D(2026, 12, 20)],
    )
    # Feb 1 is the period start (not > start); 2025 and after-end are outside.
    assert p.off == frozenset()


# --- inferred ---------------------------------------------------------------


def test_inferred_hole_of_a_daily_poster_is_off():
    # Jan 1 .. Oct 27 = 300 days, hole Mar 1..10 = 10 days: n = 290,
    # r = 290/290 = 1.0, (1 - r) ** 10 = 0 -> n * r * 0 = 0 < 0.01 -> off.
    hole = span(D(2026, 3, 1), D(2026, 3, 10))
    msgs = days(D(2026, 1, 1), D(2026, 10, 27), skip=hole)
    p = period(msgs, subscription_start=None)
    assert p.off == frozenset(hole)
    assert p.off_by_rule == {"recorded": 0, "evidence": 0, "inferred": 10}
    assert p.days_subscribed == 290
    assert missing_days(p, msgs) == []


def test_inferred_sparse_poster_keeps_a_nine_day_hole():
    # One message every 4 days to day 100, then every 4 days from day 110:
    # a 9-day hole (days 101..109). r is about 0.25, so n * r * 0.75 ** 9 is
    # about n * 0.019, far above 0.01 -> not off. Natural 3-day gaps are < 7.
    first = D(2026, 1, 1)
    msgs = {first + timedelta(days=o): 1 for o in range(0, 101, 4)}
    msgs.update({first + timedelta(days=o): 1 for o in range(110, 300, 4)})
    p = period(msgs, subscription_start=None)
    assert p.off == frozenset()
    assert len(missing_days(p, msgs)) == p.days_subscribed - p.days_with_messages


def test_six_day_hole_is_never_off():
    hole = span(D(2026, 3, 1), D(2026, 3, 6))
    msgs = days(D(2026, 1, 1), D(2026, 10, 27), skip=hole)
    p = period(msgs, subscription_start=None)
    assert p.off == frozenset()
    assert missing_days(p, msgs) == list(hole)


def test_seven_day_hole_of_a_daily_poster_is_off():
    hole = span(D(2026, 3, 1), D(2026, 3, 7))
    p = period(days(D(2026, 1, 1), D(2026, 10, 27), skip=hole), subscription_start=None)
    assert p.off_by_rule["inferred"] == 7


# --- rule order -------------------------------------------------------------


def test_rule_order_recorded_wins_over_evidence_and_inferred():
    hole = span(D(2026, 3, 1), D(2026, 3, 10))
    msgs = days(D(2026, 1, 1), D(2026, 10, 27), skip=hole)
    streaks = [
        Streak(D(2026, 1, 1), D(2026, 1, 1), D(2026, 2, 28)),
        Streak(D(2026, 3, 11), D(2026, 3, 11), D(2026, 10, 27)),
    ]
    p = period(msgs, subscription_start=None, streaks=streaks)
    assert p.off_by_rule == {"recorded": 10, "evidence": 0, "inferred": 0}
    assert len(p.off) == 10


def test_evidence_wins_over_inferred():
    hole = span(D(2026, 3, 1), D(2026, 3, 10))
    msgs = days(D(2026, 1, 1), D(2026, 10, 27), skip=hole)
    p = period(msgs, subscription_start=None, known_starts=[D(2026, 3, 11)])
    assert p.off_by_rule == {"recorded": 0, "evidence": 10, "inferred": 0}


def test_partly_recorded_run_leaves_the_proven_rest_to_her():
    # Hole Mar 1..10; the recorded gap only covers Mar 1..4 (streak b starts
    # Mar 5), so Mar 5..10 are proven subscribed: her own silence, not off.
    hole = span(D(2026, 3, 1), D(2026, 3, 10))
    msgs = days(D(2026, 1, 1), D(2026, 10, 27), skip=hole)
    streaks = [
        Streak(D(2026, 1, 1), D(2026, 1, 1), D(2026, 2, 28)),
        Streak(D(2026, 3, 5), D(2026, 3, 5), D(2026, 10, 27)),
    ]
    p = period(msgs, subscription_start=None, streaks=streaks)
    assert p.off_by_rule == {"recorded": 4, "evidence": 0, "inferred": 0}
    assert missing_days(p, msgs) == list(span(D(2026, 3, 5), D(2026, 3, 10)))


# --- missing_days / days_subscribed ----------------------------------------


def test_missing_days_excludes_off_days_and_lists_her_silence():
    hole = span(D(2026, 3, 1), D(2026, 3, 10))
    quiet = (D(2026, 6, 1), D(2026, 6, 2))
    msgs = days(D(2026, 1, 1), D(2026, 10, 27), skip=hole + quiet)
    p = period(msgs, subscription_start=None)
    assert missing_days(p, msgs) == [D(2026, 6, 1), D(2026, 6, 2)]
    assert p.days_subscribed == 300 - 10
    assert p.days_with_messages == 288


# --- collective quiet days --------------------------------------------------


def test_collective_quiet_days_need_three_members():
    d, e = D(2026, 5, 1), D(2026, 5, 2)
    per = {"a": {d}, "b": {d}, "c": {d, e}}
    assert collective_quiet_days(per, 5) == {d}


def test_collective_quiet_days_threshold_follows_eligible():
    d = D(2026, 5, 1)
    per = {"a": {d}, "b": {d}, "c": set()}
    assert collective_quiet_days(per, 2) == {d}
    assert collective_quiet_days(per, 3) == set()
    assert collective_quiet_days({"a": {d}, "b": set()}, 2) == set()  # both needed


def test_collective_quiet_days_never_from_fewer_than_two_members():
    d = D(2026, 5, 1)
    assert collective_quiet_days({"a": {D(2026, 5, 1)}}, 0) == set()
    assert collective_quiet_days({"a": {d}}, 1) == set()  # her own day off
    assert collective_quiet_days({"a": {d}, "b": {d}}, 1) == set()


def test_quiet_threshold():
    assert [quiet_threshold(n) for n in range(6)] == [None, None, 2, 3, 3, 3]


# --- inference threshold, leading gap, leap day, year end ------------------


def _threshold_messages(miss_every: int) -> dict[date, int]:
    """301 message-capable days (Jan 1 first) with one 7-day hole after day 101.

    Every ``miss_every``-th capable day (index % miss_every == miss_every - 1)
    has no message; misses are single days, never next to the hole, and the
    last capable day (index 300) has a message.
    """
    first = D(2026, 1, 1)
    hole = range(102, 109)  # offsets Jan 1 + 102 .. 108
    msgs: dict[date, int] = {}
    index = 0
    for offset in range(0, 308):
        if offset in hole:
            continue
        if index % miss_every != miss_every - 1:
            msgs[first + timedelta(days=offset)] = 1
        index += 1
    return msgs


def test_inference_threshold_just_below_is_off():
    # n = 301, a miss every 5th capable day: 60 misses, 241 message days, so
    # r = 241 / 301 = 0.8007, L = 7: n * r * (1 - r) ** 7 = 241 * 0.1993 ** 7
    # = 241 * 1.27e-5 = 0.0031 < 0.01 -> the hole is off.
    p = period(_threshold_messages(5), subscription_start=None)
    assert p.days_with_messages == 241
    assert p.off == frozenset(span(D(2026, 4, 13), D(2026, 4, 19)))
    assert p.off_by_rule["inferred"] == 7


def test_inference_threshold_just_above_is_not_off():
    # n = 301, a miss every 4th capable day: 75 misses, 226 message days, so
    # r = 226 / 301 = 0.7508, L = 7: n * r * (1 - r) ** 7 = 226 * 0.2492 ** 7
    # = 226 * 6.0e-5 = 0.0136 > 0.01 -> the hole stays her silence.
    p = period(_threshold_messages(4), subscription_start=None)
    assert p.days_with_messages == 226
    assert p.off == frozenset()


def test_leading_gap_up_to_21_days_is_judged_like_any_other_run():
    # subscription_start Jan 1, first message Jan 11 (10 days later, <= 21):
    # the period starts Jan 1 and Jan 1..10 is a 10-day run. Span Jan 1 ..
    # Oct 27 = 300, n = 290, 290 message days, r = 1 -> 0 < 0.01 -> off.
    msgs = days(D(2026, 1, 11), D(2026, 10, 27))
    p = period(msgs, subscription_start=D(2026, 1, 1))
    assert p.start == D(2026, 1, 1)
    assert p.off == frozenset(span(D(2026, 1, 1), D(2026, 1, 10)))
    assert p.off_by_rule["inferred"] == 10
    assert p.days_subscribed == 290


def test_short_leading_gap_stays_her_silence():
    # First message Jan 6: the 5-day run is shorter than 7, never inferred.
    msgs = days(D(2026, 1, 6), D(2026, 10, 27))
    p = period(msgs, subscription_start=D(2026, 1, 1))
    assert p.start == D(2026, 1, 1) and p.off == frozenset()
    assert missing_days(p, msgs) == list(span(D(2026, 1, 1), D(2026, 1, 5)))


def test_recorded_gap_across_a_leap_day():
    msgs = days(D(2028, 1, 1), D(2028, 6, 30), skip=(D(2028, 2, 29),))
    streaks = [
        Streak(D(2028, 1, 1), D(2028, 1, 1), D(2028, 2, 28)),
        Streak(D(2028, 3, 1), D(2028, 3, 1), D(2028, 6, 30)),
    ]
    p = build_period(
        2028, D(2028, 7, 1), msgs, subscription_start=None, streaks=streaks
    )
    assert p is not None
    assert p.off == frozenset({D(2028, 2, 29)})
    assert p.off_by_rule["recorded"] == 1


def test_last_message_on_dec_31_with_today_in_january():
    msgs = days(D(2026, 1, 1), D(2026, 12, 31))
    p = build_period(2026, D(2027, 1, 15), msgs, subscription_start=None)
    assert p is not None
    assert (p.end, p.ended, p.messages) == (D(2026, 12, 31), False, 365)
    p = build_period(2026, D(2027, 2, 1), msgs, subscription_start=None)
    assert p is not None and p.ended is False  # judged on Dec 31, not today


def test_ended_is_judged_on_dec_31_for_a_past_year():
    def ended(last: date, today: date) -> bool:
        p = build_period(
            2026, today, days(D(2026, 1, 1), last), subscription_start=None
        )
        assert p is not None
        return p.ended

    assert ended(D(2026, 12, 30), D(2027, 1, 25)) is False  # 1 day before Dec 31
    assert ended(D(2026, 12, 5), D(2027, 1, 25)) is True  # 26 days before Dec 31
    assert ended(D(2026, 11, 20), D(2026, 12, 5)) is False  # 15 days
    assert ended(D(2026, 11, 20), D(2026, 12, 20)) is True  # 30 days


# --- proven subscription days ----------------------------------------------


def test_a_hiatus_inside_one_sighted_streak_is_her_silence():
    # A daily poster's real 10-day hiatus; the same streak was seen before and
    # after it, so every day of it is proven subscribed and nothing is off.
    hole = span(D(2026, 3, 1), D(2026, 3, 10))
    msgs = days(D(2026, 1, 1), D(2026, 10, 27), skip=hole)
    streaks = [Streak(D(2026, 1, 1), D(2026, 1, 5), D(2026, 10, 27))]
    p = period(msgs, subscription_start=None, streaks=streaks)
    assert p.off == frozenset()
    assert p.off_by_rule == {"recorded": 0, "evidence": 0, "inferred": 0}
    assert missing_days(p, msgs) == list(hole)


def test_a_streak_start_long_before_its_first_sighting_proves_the_days_between():
    hole = span(D(2026, 3, 1), D(2026, 3, 10))
    msgs = days(D(2026, 1, 1), D(2026, 10, 27), skip=hole)
    streaks = [Streak(D(2026, 1, 1), D(2026, 6, 1), D(2026, 10, 27))]
    p = period(msgs, subscription_start=None, streaks=streaks)
    assert p.off == frozenset()


def test_a_run_before_every_streak_start_is_still_inferred():
    hole = span(D(2026, 3, 1), D(2026, 3, 10))
    msgs = days(D(2026, 1, 1), D(2026, 10, 27), skip=hole)
    streaks = [Streak(D(2026, 6, 1), D(2026, 6, 1), D(2026, 10, 27))]
    p = period(msgs, subscription_start=None, streaks=streaks)
    assert p.off == frozenset(hole)
    assert p.off_by_rule == {"recorded": 0, "evidence": 0, "inferred": 10}


def test_another_groups_streak_covering_a_lapse_proves_the_gap():
    # Group X lapses Aug 15..28 and re-starts Aug 29; group Y's streak runs
    # through the whole gap, so the fan was subscribed to this person.
    gap = span(D(2026, 8, 15), D(2026, 8, 28))
    msgs = days(D(2026, 1, 1), D(2026, 12, 1), skip=gap)
    streaks = [
        Streak(D(2026, 1, 1), D(2026, 1, 1), D(2026, 8, 14)),
        Streak(D(2026, 8, 29), D(2026, 8, 29), D(2026, 12, 1)),
        Streak(D(2026, 1, 1), D(2026, 1, 2), D(2026, 12, 1)),
    ]
    p = period(msgs, subscription_start=None, streaks=streaks)
    assert p.off == frozenset()
    assert p.off_by_rule == {"recorded": 0, "evidence": 0, "inferred": 0}


def test_known_starts_without_sightings_prove_nothing():
    hole = span(D(2026, 3, 1), D(2026, 3, 10))
    msgs = days(D(2026, 1, 1), D(2026, 10, 27), skip=hole)
    p = period(msgs, subscription_start=None, known_starts=[D(2026, 1, 1)])
    assert p.off_by_rule["inferred"] == 10


# --- the tail after her last message (``tail_off``) -------------------------------


def test_a_recorded_lapse_after_her_last_message_is_tail_off():
    # She last wrote Sep 30; the fan lapsed Oct 16 .. Nov 19 (recorded), then came back.
    msgs = days(D(2026, 1, 1), D(2026, 9, 30))
    streaks = [
        Streak(D(2025, 1, 1), D(2026, 1, 1), D(2026, 10, 15)),
        Streak(D(2026, 11, 20), D(2026, 11, 20), D(2026, 12, 19)),
    ]
    p = period(msgs, D(2026, 12, 19), subscription_start=D(2025, 1, 1), streaks=streaks)
    assert p.end == D(2026, 9, 30)
    assert p.tail_off == frozenset(span(D(2026, 10, 16), D(2026, 11, 19)))
    assert p.tail_off_by_rule == {"recorded": 35, "evidence": 0}
    # the cover's numbers stay over [start, end]
    assert p.off == frozenset()
    assert p.off_by_rule == {"recorded": 0, "evidence": 0, "inferred": 0}
    assert p.days_subscribed == (p.end - p.start).days + 1


def test_a_tail_without_a_lapse_has_no_off_day():
    msgs = days(D(2026, 1, 1), D(2026, 9, 30))
    p = period(msgs, D(2026, 12, 19), subscription_start=None)
    assert p.tail_off == frozenset()  # the inferred rule never applies in the tail
    assert p.tail_off_by_rule == {"recorded": 0, "evidence": 0}


def test_a_known_start_in_the_tail_claims_the_run_before_it_by_evidence():
    msgs = days(D(2026, 1, 1), D(2026, 9, 30))
    p = period(
        msgs, D(2026, 12, 19), subscription_start=None, known_starts=[D(2026, 11, 20)]
    )
    assert p.tail_off == frozenset(span(D(2026, 10, 1), D(2026, 11, 19)))
    assert p.tail_off_by_rule == {"recorded": 0, "evidence": 50}


def test_a_proven_tail_day_is_never_off():
    msgs = days(D(2026, 1, 1), D(2026, 9, 30))
    streaks = [Streak(D(2026, 10, 10), D(2026, 10, 10), D(2026, 12, 19))]
    p = period(msgs, D(2026, 12, 19), subscription_start=None, streaks=streaks)
    # the evidence run before Oct 10 is off; the streak's proven days are not
    assert p.tail_off == frozenset(span(D(2026, 10, 1), D(2026, 10, 9)))
    assert not p.tail_off & set(span(D(2026, 10, 10), D(2026, 12, 19)))
