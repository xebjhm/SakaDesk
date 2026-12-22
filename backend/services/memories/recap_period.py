"""The year recap's period and the days the fan was not subscribed (spec section 4).

Pure date arithmetic on plain data: no I/O, no model, no randomness. A day
without a message is either the member's own silence or a day the fan was not
subscribed. Every date in ``[start, seen_to]`` of a recorded streak is *proven*
subscribed (the API reported a streak that began on ``start`` and the app still
saw it on ``seen_to``, both while the server reported the subscription active:
``subscriptions.archive_subscription_starts`` records no sighting otherwise)
and no rule ever claims it; starts known without
sighting ranges prove nothing. Three rules tell the rest apart, applied in this
order and each date counted once under the first rule that claimed it:

1. *recorded*: message-less days between one recorded streak's ``seen_to`` and
   the next streak's ``start``;
2. *evidence*: the message-less run ending the day before a known streak start
   inside the period, when a message exists earlier in the period;
3. *inferred*: a message-less run of at least ``INFER_MIN_RUN`` days that her
   own rhythm cannot explain (``n * r * (1 - r) ** L < INFER_P``); a run with
   any proven date is skipped whole (her silence is established for part of
   it, so the rest stays neutral).

A collective quiet day (spec §7.3) is a date that counts for at least
``quiet_threshold(eligible)`` members: ``min(QUIET_MEMBERS, eligible)`` and
never fewer than ``QUIET_MIN_MEMBERS``; with fewer eligible members there is
none.

All dates are the recap's JST calendar dates; the caller converts.
"""

from collections import Counter
from collections.abc import Mapping, Sequence
from collections.abc import Set as AbstractSet
from dataclasses import dataclass, field
from datetime import date, timedelta

ENDED_AFTER_DAYS = 21
LEADING_GAP_DAYS = 21
INFER_MIN_RUN = 7
INFER_P = 0.01
QUIET_MEMBERS = 3  # a collective quiet day counts for min(3, eligible) members
QUIET_MIN_MEMBERS = 2  # and never for fewer: one day off is not a collective pause

_ONE_DAY = timedelta(days=1)


@dataclass(frozen=True)
class Streak:
    """One sighting range of a streak start (``subscriptions.json`` ``streaks``).

    ``start_observed``: ``start`` is only the first day the app saw the group
    active again after a lapse, not a start the service reported; it proves
    and bounds like any start but is never evidence of a lapse before it.
    """

    start: date
    seen_from: date
    seen_to: date
    start_observed: bool = False


@dataclass(frozen=True)
class Period:
    """The member-year's period; ``off`` are the not-subscribed days.

    ``off``, ``off_by_rule``, ``days_subscribed`` and the message counts are
    over ``[start, end]`` (the cover's numbers). ``tail_off`` are the
    not-subscribed days of the *tail*, after ``end`` up to the year's last
    day so far (``min(today, Dec 31)``), found by the recorded and evidence
    rules only (``tail_off_by_rule``); every reader that looks past ``end``
    (the year map, the personal poster) reads them with ``off``.
    ``off_rule`` names the rule (``recorded`` / ``evidence`` / ``inferred``)
    that made each day of ``off`` and ``tail_off`` off (empty for a period
    built by hand).
    """

    start: date
    end: date
    ended: bool
    off: frozenset[date]
    off_by_rule: dict[str, int]
    days_subscribed: int
    days_with_messages: int
    messages: int
    tail_off: frozenset[date] = frozenset()
    tail_off_by_rule: dict[str, int] = field(
        default_factory=lambda: {"recorded": 0, "evidence": 0}
    )
    off_rule: Mapping[date, str] = field(default_factory=dict)


def _dates(first: date, last: date) -> list[date]:
    return [first + timedelta(days=i) for i in range((last - first).days + 1)]


def _runs(span: list[date], message_dates: AbstractSet[date]) -> list[list[date]]:
    """Maximal runs of message-less dates in ``span`` (chronological).

    ``span`` ends on a message date (the period end), so no run is left open.
    """
    runs: list[list[date]] = []
    cur: list[date] = []
    for d in span:
        if d in message_dates:
            if cur:
                runs.append(cur)
                cur = []
        else:
            cur.append(d)
    return runs


def build_period(
    year: int,
    today: date,
    message_days: Mapping[date, int],
    *,
    subscription_start: date | None,
    streaks: Sequence[Streak] = (),
    known_starts: Sequence[date] = (),
) -> Period | None:
    """Return the period of ``year`` and its not-subscribed days.

    ``message_days`` holds the non-promo messages per date (any year; only
    dates of ``year`` up to ``min(today, Dec 31)`` count). ``known_starts`` are
    streak starts known without sighting ranges (e.g. the archived
    ``earliest_start``) and prove nothing; the starts of ``streaks`` are used
    the same way (except a ``start_observed`` one, which the evidence rule
    never takes), and each streak also proves ``[start, seen_to]`` subscribed
    (a streak is only seen while the server reports the subscription active).
    ``ended`` here is only the *silence rule*, judged on ``min(today, Dec
    31)``: more than ``ENDED_AFTER_DAYS`` days between ``end`` and that day,
    so a past year does not end later just because it is viewed later. It is
    not the final word: ``recap_inputs.member_period`` (given her standing)
    replaces it with ``reach.period_ended``, which the server's subscription
    state and graduation decide (``recap_inputs.decided_period``) and which
    keeps this silence rule only for a past year that state cannot settle.
    Returns ``None`` when no counted date has a message.
    """
    jan_1 = date(year, 1, 1)
    limit = min(today, date(year, 12, 31))
    counts = {d: c for d, c in message_days.items() if jan_1 <= d <= limit and c > 0}
    if not counts:
        return None
    first, end = min(counts), max(counts)

    if subscription_start is None or subscription_start > end:
        start = jan_1
    else:
        start = max(jan_1, subscription_start)
    if first < start or (first - start).days > LEADING_GAP_DAYS:
        start = first

    span = _dates(start, end)
    message_dates = frozenset(counts)
    runs = _runs(span, message_dates)

    claimed: dict[str, set[date]] = {
        "recorded": set(),
        "evidence": set(),
        "inferred": set(),
    }
    taken: set[date] = set()
    proven: set[date] = set()
    for streak in streaks:  # only the period's dates matter
        proven.update(_dates(max(streak.start, start), min(streak.seen_to, end)))

    def claim(rule: str, dates: Sequence[date]) -> None:
        fresh = [d for d in dates if d not in taken and d not in proven]
        claimed[rule].update(fresh)
        taken.update(fresh)

    # 1. recorded
    ordered = sorted(streaks, key=lambda s: s.start)
    for a, b in zip(ordered, ordered[1:]):
        claim(
            "recorded",
            [
                d
                for d in _dates(start, end)
                if a.seen_to < d < b.start and d not in message_dates
            ],
        )

    # 2. evidence
    for s in sorted(_evidence_starts(streaks, known_starts)):
        if not start < s <= end:
            continue
        if not any(d < s for d in message_dates):
            continue
        run: list[date] = []
        d = s - _ONE_DAY
        while d >= start and d not in message_dates:
            run.append(d)
            d -= _ONE_DAY
        claim("evidence", run)

    # 3. inferred
    long_runs = [r for r in runs if len(r) >= INFER_MIN_RUN]
    n = len(span) - sum(len(r) for r in long_runs)
    rate = len(message_dates) / max(n, 1)
    for r in long_runs:
        if all(d in taken for d in r) or any(d in proven for d in r):
            continue
        if n * rate * (1 - rate) ** len(r) < INFER_P:
            claim("inferred", r)

    tail_off, tail_by_rule, tail_rule = _tail_off(
        end, limit, message_dates, streaks, known_starts
    )
    off = frozenset(taken)
    off_rule = {d: rule for rule, dates in claimed.items() for d in dates}
    off_rule.update(tail_rule)
    return Period(
        start=start,
        end=end,
        ended=(limit - end).days > ENDED_AFTER_DAYS,
        off=off,
        off_by_rule={rule: len(dates) for rule, dates in claimed.items()},
        days_subscribed=len(span) - len(off),
        days_with_messages=len(message_dates),
        messages=sum(counts.values()),
        tail_off=tail_off,
        tail_off_by_rule=tail_by_rule,
        off_rule=off_rule,
    )


def _evidence_starts(
    streaks: Sequence[Streak], known_starts: Sequence[date]
) -> set[date]:
    """The starts the evidence rule may use: never a ``start_observed`` one."""
    return {s.start for s in streaks if not s.start_observed} | set(known_starts)


def _tail_off(
    end: date,
    limit: date,
    message_dates: AbstractSet[date],
    streaks: Sequence[Streak],
    known_starts: Sequence[date],
) -> tuple[frozenset[date], dict[str, int], dict[date, str]]:
    """Not-subscribed days of the tail ``(end, limit]``, their count per rule
    and the rule of each.

    The tail holds no message of hers (``end`` is her last one up to
    ``limit``). The same rules and guards as inside the period, recorded
    first, then evidence; a proven day is never claimed. The inferred rule
    never applies here: with no message to measure against it would be the
    silence rule again.
    """
    if limit <= end:
        return frozenset(), {"recorded": 0, "evidence": 0}, {}
    tail = _dates(end + _ONE_DAY, limit)
    proven: set[date] = set()
    for streak in streaks:
        proven.update(_dates(max(streak.start, tail[0]), min(streak.seen_to, limit)))
    claimed: dict[str, set[date]] = {"recorded": set(), "evidence": set()}
    taken: set[date] = set()

    def claim(rule: str, dates: Sequence[date]) -> None:
        fresh = [d for d in dates if d not in taken and d not in proven]
        claimed[rule].update(fresh)
        taken.update(fresh)

    ordered = sorted(streaks, key=lambda s: s.start)
    for a, b in zip(ordered, ordered[1:]):
        claim("recorded", [d for d in tail if a.seen_to < d < b.start])
    for s in sorted(_evidence_starts(streaks, known_starts)):
        if not end < s <= limit:
            continue
        claim("evidence", [d for d in tail if d < s and d not in message_dates])
    rule_of = {d: rule for rule, dates in claimed.items() for d in dates}
    return frozenset(taken), {rule: len(d) for rule, d in claimed.items()}, rule_of


def missing_days(period: Period, message_days: Mapping[date, int]) -> list[date]:
    """Message-less, subscribed dates inside the period (her own silence)."""
    return [
        d
        for d in _dates(period.start, period.end)
        if message_days.get(d, 0) <= 0 and d not in period.off
    ]


def quiet_threshold(eligible: int) -> int | None:
    """Members a collective quiet day needs: ``min(QUIET_MEMBERS, eligible)``.

    ``None`` (no collective quiet day) below ``QUIET_MIN_MEMBERS`` eligible
    members, so the threshold is never below two.
    """
    if eligible < QUIET_MIN_MEMBERS:
        return None
    return min(QUIET_MEMBERS, eligible)


def collective_quiet_days(
    per_member: Mapping[str, AbstractSet[date]], eligible: int
) -> set[date]:
    """Dates present for at least ``quiet_threshold(eligible)`` members.

    Empty with fewer than ``QUIET_MIN_MEMBERS`` eligible members.
    """
    threshold = quiet_threshold(eligible)
    if threshold is None:
        return set()
    tally = Counter(d for dates in per_member.values() for d in dates)
    return {d for d, n in tally.items() if n >= threshold}
