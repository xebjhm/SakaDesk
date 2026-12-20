"""Up to which day the fan was still receiving one member's messages.

One rule for every Memories statement that celebrates a date of the
subscription or counts its days. Pure: no I/O, no clock, no logging.

- :func:`ended_of` / :func:`reached_until` -- *the last day the fan was
  still receiving her messages*: a graduated member's last own message; else,
  when the server reports the subscription as ended
  (``subscription_state.still_subscribed`` false), the later of her last own
  message in the archive and the last day the app saw the subscription
  active (:func:`last_sighting`: the latest ``seen_to`` over the streaks of
  her groups in ``subscriptions.json``), never after today; else (subscribed
  now) today. So an anniversary earned while subscribed stays earned after
  the subscription ends. No silence heuristic and no per-day check. The
  binder's anniversary cards (:mod:`cards`) count up to it, and the memoir
  header's "together" days (:func:`together_days`) end on it.
- :func:`period_ended` -- whether her recap period of a year has *ended*:
  the one decision the recap's payload (``period.ended``), its months
  range, its year grid, the poster styles and the personal poster's
  :func:`unreached` all read. ``recap_period.build_period`` gives the
  silence rule (more than 21 days without her message);
  ``recap_inputs.decided_period`` replaces it with this decision. For the
  year that contains today it is "not running" (running: subscribed now per
  the server and not graduated). For a past year with no own message of
  hers after the period's end: ended when the fan no longer receives her
  messages now (the answer the year gave on its Dec 31 when the
  subscription had ended by then; a cancel after the year also closes a
  past year that was open until then, the stricter direction); open when the
  server explicitly states the subscription active now and no subscription
  start after the end is known (that would prove a break); otherwise the
  silence rule. With an own message after the end, the silence rule.
- :func:`together_days` -- the memoir header's "together for N days": the
  days from the first day to :func:`reached_until` on which the fan was
  subscribed. A day *proven* subscribed counts (``recap_period``'s meaning:
  a date in ``[start, seen_to]`` of a streak recorded for one of her
  groups, an observed start included). Any other day follows the recap's
  own model, her decided period of each year (``recap_inputs.member_period``
  with her standing): a day inside the period and not one of its
  not-subscribed days (``off``), or after the period's end while it has not
  ended and not one of ``tail_off``. So, unless proven, a year without a
  period counts no day, and the days before a period's start and after an
  ended period's end count none either: every not-subscribed day the recap
  finds (recorded, evidence, inferred) is left out, and a break across New
  Year too (the recap never claims a proven day, so a proven day is never
  one of them). N is never larger than the calendar count. Without a
  sighting it stands still in the first days of January until her first
  message of the year (no period yet), and a year's days count from its
  period's start (January 1 when her first message of the year comes
  within ``recap_period.LEADING_GAP_DAYS``, else that message).
- :class:`Reach` / :func:`unreached` -- the personal year poster's stricter
  per-day check (:mod:`recap_personal`), on top of the earned cards: the day
  must lie in her recap period of that year (the decided one) and not on
  one of its not-subscribed days.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import TYPE_CHECKING, Final, Literal

import structlog

from backend.services.memories.facts import Fact
from backend.services.memories.recap_period import Period, Streak
from backend.services.memories.subscription_state import (
    ServerStates,
    known_active,
    still_subscribed,
)

if TYPE_CHECKING:
    from backend.services.memories.index import MemberSummary

logger = structlog.get_logger(__name__)

NO_PERIOD = "anniv_no_period"
AFTER_GRADUATION: Final = "anniv_after_graduation"
UNSUBSCRIBED: Final = "anniv_unsubscribed"
# the closed set of ``Ended.reason``
EndReason = Literal["anniv_after_graduation", "anniv_unsubscribed"]

# why ``together_days`` left a day out
LEFT_NO_PERIOD = "no_period"  # her year has no period (no own message of hers yet)
LEFT_BEFORE_START = "before_start"  # before the period's start
LEFT_OFF = "off"  # a not-subscribed day of the period (any of the three rules)
LEFT_AFTER_END = "after_end"  # after the end of a period that has ended
LEFT_TAIL_OFF = "tail_off"  # a not-subscribed day after the end of a running period

# why ``period_ended`` decided as it did (the ``recap_period_ended_by_state`` reason)
RUNNING = "running"
SERVER_ENDED = "server_ended"
GRADUATED = "graduated"
QUIET_STILL_RUNNING = "quiet_still_running"
SILENCE = "silence"


@dataclass(frozen=True)
class Ended:
    """The fan no longer receives her messages: why, her last own day, the last sighting.

    ``reason`` is ``anniv_after_graduation`` or ``anniv_unsubscribed``;
    ``last_day`` is the JST date of her last own message, ``None`` without one;
    ``seen_to`` is the last day the app saw the subscription active
    (:func:`last_sighting`), ``None`` without a streak. :func:`reached_until`
    reads ``seen_to`` only for ``anniv_unsubscribed``.
    """

    reason: EndReason
    last_day: date | None
    seen_to: date | None = None

    def by_sighting(self, today: date) -> bool:
        """True when :func:`reached_until` of ``today`` returns the last
        sighting itself: not her last own day, and not the cap at today."""
        return (
            self.reason == UNSUBSCRIBED
            and self.seen_to is not None
            and self.seen_to <= today
            and (self.last_day is None or self.seen_to > self.last_day)
        )


def last_own_day(facts: Iterable[Fact]) -> date | None:
    """JST date of her last own message: non-promo, not the subscription welcome."""
    days = [f.jst_date for f in facts if not f.is_promo and not f.is_welcome]
    return max(days, default=None)


def last_sighting(streaks: Iterable[Streak]) -> date | None:
    """The last day the app saw the subscription active: the latest ``seen_to``."""
    return max((s.seen_to for s in streaks), default=None)


def ended_of(
    graduated: bool,
    subscribed: bool,
    last_own: date | None,
    seen_to: date | None = None,
) -> Ended | None:
    """``None`` while the fan still receives her messages (subscribed, not graduated).

    ``seen_to`` (:func:`last_sighting`) is kept only on an ended subscription.
    """
    if graduated:
        return Ended(AFTER_GRADUATION, last_own)
    if not subscribed:
        return Ended(UNSUBSCRIBED, last_own, seen_to)
    return None


def person_ended(
    summary: MemberSummary,
    tagged: Sequence[tuple[str, Fact]],
    lapsed: frozenset[str],
    *,
    streaks: Iterable[Streak],
) -> Ended | None:
    """:func:`ended_of` for her: graduation, the server's state, her last own
    day and the last sighting of her groups' subscription.

    ``lapsed`` holds the groups the server reports as no longer subscribed
    (``subscription_state.lapsed_groups``); ``streaks`` are the recorded
    streaks of her groups (``recap_inputs.streak_inputs``). ``None`` while
    the fan still receives her messages. The binder's anniversary cards, the
    memoir header and the personal poster read it (as
    ``binder.person_ended``), so all three end on the same day.
    """
    return ended_of(
        summary.graduated,
        still_subscribed(summary, lapsed),
        last_own_day(f for _, f in tagged),
        last_sighting(streaks),
    )


def person_standing(
    summary: MemberSummary,
    tagged: Sequence[tuple[str, Fact]],
    states: ServerStates,
) -> Standing:
    """Her :class:`Standing`: :func:`person_ended`, her last own day, and
    whether the server states one of her groups active
    (``subscription_state.known_active``), all from one ``states`` read.

    The recap's period of a year decides its ``ended`` from it
    (``recap_inputs.decided_period``). :func:`period_ended` reads only
    ``ended.reason``, so ``ended`` carries no sighting here.
    """
    return Standing(
        person_ended(summary, tagged, states.lapsed, streaks=()),
        last_own_day(f for _, f in tagged),
        known_active=known_active(summary, states.active),
    )


def reached_until(ended: Ended | None, today: date) -> date | None:
    """The last day the fan was still receiving her messages, at most ``today``.

    ``today`` while she still does. For an ended subscription
    (``anniv_unsubscribed``) the later of her last own day and the last
    sighting (``Ended.seen_to``); for a graduated member her last own day.
    ``None`` when neither is known.
    """
    if ended is None:
        return today
    day = ended.last_day
    if ended.reason == UNSUBSCRIBED and ended.seen_to is not None:
        day = ended.seen_to if day is None else max(day, ended.seen_to)
    if day is None:
        return None
    return min(day, today)


@dataclass(frozen=True)
class Standing:
    """Where the fan stands with her now: the inputs of :func:`period_ended`.

    ``ended`` is :func:`person_ended` for her (``None`` while subscribed
    now and not graduated, an unknown server state counting as subscribed);
    ``last_own`` the JST date of her last own message in the whole archive
    (:func:`last_own_day`); ``known_active`` whether the server explicitly
    states one of her groups active (``subscription_state.known_active``;
    never the soft default; ``False`` unless given).
    """

    ended: Ended | None
    last_own: date | None
    known_active: bool = False


def period_ended(
    period: Period, today: date, standing: Standing, *, starts: Iterable[date]
) -> tuple[bool, str]:
    """The shared "ended" of her period of a year, and why.

    ``period.ended`` is the silence rule. For the year that contains
    ``today`` (JST) the period has ended exactly when the fan no longer
    receives her messages: ``running``, else ``graduated`` or
    ``server_ended``. For a past year whose ``period.end`` is her last own
    message (none after it in the archive): ended (``graduated`` /
    ``server_ended``) when the fan no longer receives her messages now --
    the answer the year gave on its Dec 31 when the subscription had ended
    by then, and also when it ended only after the year, which closes a past
    year that was open until then; open (``quiet_still_running``) when
    she is running now, the server explicitly states it
    (``standing.known_active``), and no known subscription start of hers
    (``starts``: the streak starts, observed ones included, and the archived
    earliest start, ``recap_inputs.StreakInputs.decision_starts``) lies after
    ``period.end`` -- such a start proves a break; otherwise the silence rule
    (``silence``). With an own message after ``period.end``, the silence rule.
    """
    ended = _ended_reason(standing)
    if period.start.year == today.year:
        return (False, RUNNING) if ended is None else (True, ended)
    last = standing.last_own
    if last is None or last <= period.end:  # she never wrote again
        if ended is not None:
            return True, ended
        # Limit: only the breaks still in subscriptions.json are known. When
        # that file was lost (corrupt, moved aside), a break it had recorded
        # is no longer in ``starts``, so a past year can be kept open again.
        if standing.known_active and all(d <= period.end for d in starts):
            return False, QUIET_STILL_RUNNING
    return period.ended, SILENCE


def _ended_reason(standing: Standing) -> str | None:
    """``graduated`` / ``server_ended`` when the fan no longer receives her messages.

    A reason outside :data:`EndReason` (only a hand-built ``Ended`` can hold
    one) still reads as ``server_ended`` and logs
    ``reach.ended_reason_unknown`` (warning).
    """
    if standing.ended is None:
        return None
    reason = standing.ended.reason
    if reason == AFTER_GRADUATION:
        return GRADUATED
    if reason != UNSUBSCRIBED:
        logger.warning("reach.ended_reason_unknown")
    return SERVER_ENDED


@dataclass(frozen=True)
class TogetherDays:
    """The result of :func:`together_days`.

    ``days`` is N; ``calendar`` the calendar count ``(until - start).days +
    1`` (0 when ``start`` is after ``until``); ``left_out`` the days left out
    per cause (``LEFT_*`` codes, only the causes that left a day out), so
    ``days + sum(left_out.values()) == calendar``; ``proven_extra`` the days
    in ``days`` that count only because they are proven (the period rule
    alone would leave them out). ``off_by_rule`` / ``tail_off_by_rule``
    split ``left_out[LEFT_OFF]`` / ``left_out[LEFT_TAIL_OFF]`` by the period
    rule that made each day off (``Period.off_rule``: ``recorded`` /
    ``evidence`` / ``inferred``; ``unknown`` for a period without rules),
    only the rules that left a day out, each summing to its cause.
    """

    days: int
    calendar: int
    left_out: dict[str, int]
    proven_extra: int = 0
    off_by_rule: dict[str, int] = field(default_factory=dict)
    tail_off_by_rule: dict[str, int] = field(default_factory=dict)


def _left_out(day: date, period: Period | None) -> str | None:
    """Why :func:`together_days` leaves ``day`` out; ``None`` when it counts."""
    if period is None:
        return LEFT_NO_PERIOD
    if day < period.start:
        return LEFT_BEFORE_START
    if day <= period.end:
        return LEFT_OFF if day in period.off else None
    if period.ended:
        return LEFT_AFTER_END
    return LEFT_TAIL_OFF if day in period.tail_off else None


def together_days(
    start: date,
    until: date,
    periods: Mapping[int, Period | None],
    *,
    proven: Iterable[Streak],
) -> TogetherDays:
    """The days ``d`` with ``start <= d <= until`` on which the fan was subscribed.

    ``start`` is her first day (``binder.subscription_start``), ``until``
    :func:`reached_until`; ``periods`` her decided period of each calendar
    year (``recap_inputs.member_period`` with her standing; a missing or
    ``None`` year has none); ``proven`` the recorded streaks of her groups
    (``recap_inputs.StreakInputs.streaks``). Each day counts at most once:
    when it lies in ``[s.start, s.seen_to]`` of a streak ``s`` of ``proven``,
    or when, with ``P`` its year's period, ``P.start <= d <= P.end`` and
    ``d`` is not in ``P.off``, or ``P.end < d``, ``P`` has not ended and
    ``d`` is not in ``P.tail_off`` (see the module docstring for what
    follows from it). Pure.
    """
    ranges = [(s.start, s.seen_to) for s in proven]
    left: dict[str, int] = {}
    by_rule: dict[str, dict[str, int]] = {LEFT_OFF: {}, LEFT_TAIL_OFF: {}}
    days = extra = 0
    calendar = max((until - start).days + 1, 0)
    for i in range(calendar):
        day = start + timedelta(days=i)
        why = _left_out(day, periods.get(day.year))
        if why is None:
            days += 1
        elif any(a <= day <= b for a, b in ranges):
            days += 1
            extra += 1
        else:
            left[why] = left.get(why, 0) + 1
            split = by_rule.get(why)
            if split is not None:
                period = periods.get(day.year)
                rule = period.off_rule.get(day, "unknown") if period else "unknown"
                split[rule] = split.get(rule, 0) + 1
    return TogetherDays(
        days,
        calendar,
        left,
        extra,
        off_by_rule=dict(sorted(by_rule[LEFT_OFF].items())),
        tail_off_by_rule=dict(sorted(by_rule[LEFT_TAIL_OFF].items())),
    )


@dataclass(frozen=True)
class Reach:
    """When the fan was receiving one member's messages in one year (the poster).

    ``period`` is her recap period of the year
    (:func:`recap_inputs.member_period`; ``None`` without a message): its
    ``off`` days are the days the fan was not subscribed. While the period
    has not ended it runs on to ``open_to``, the year's last day so far
    (``min(today, Dec 31)``); ``period.ended`` is the shared decision
    (:func:`period_ended`, applied by ``recap_inputs.decided_period``).
    ``last_own`` is the JST date of her last own message in the archive; it
    bounds a ``graduated`` member.
    """

    period: Period | None
    open_to: date
    graduated: bool
    last_own: date | None


def unreached(reach: Reach | None, day: date) -> str | None:
    """Why the poster leaves an anniversary on ``day`` out; ``None`` if it keeps it.

    ``reach`` is the member's :class:`Reach` of ``day``'s year.
    ``anniv_no_period`` without a period, ``anniv_after_graduation`` after a
    graduated member's last own message, ``anniv_unsubscribed`` outside her
    period or on one of its not-subscribed days (``off``, or ``tail_off``
    after her last message while the period runs). A quiet day inside the
    period is kept.
    """
    if reach is None or reach.period is None:
        return NO_PERIOD
    if reach.graduated and (reach.last_own is None or day > reach.last_own):
        return AFTER_GRADUATION
    period = reach.period
    end = period.end if period.ended else reach.open_to
    if not period.start <= day <= end or day in period.off or day in period.tail_off:
        return UNSUBSCRIBED
    return None


__all__ = [
    "AFTER_GRADUATION",
    "GRADUATED",
    "LEFT_AFTER_END",
    "LEFT_BEFORE_START",
    "LEFT_NO_PERIOD",
    "LEFT_OFF",
    "LEFT_TAIL_OFF",
    "NO_PERIOD",
    "QUIET_STILL_RUNNING",
    "RUNNING",
    "SERVER_ENDED",
    "SILENCE",
    "UNSUBSCRIBED",
    "EndReason",
    "Ended",
    "Reach",
    "Standing",
    "TogetherDays",
    "ended_of",
    "last_own_day",
    "last_sighting",
    "period_ended",
    "person_ended",
    "person_standing",
    "reached_until",
    "together_days",
    "unreached",
]
