"""Up to which day the fan was still receiving one member's messages.

One rule for every Memories statement that celebrates a date of the
subscription or counts its days. Pure: no I/O, no clock, no logging.

- :func:`ended_of` / :func:`reached_until` -- *the last day the fan was
  still receiving her messages*: a graduated member's last own message; else,
  when the server reports the subscription as ended
  (``subscription_state.still_subscribed`` false), her last own message in
  the archive; else (subscribed now) today. No silence heuristic and no
  per-day check: a break in between is not subtracted. The binder's
  anniversary cards (:mod:`cards`) and the memoir header's "together" days
  (:mod:`memoir`) count up to it.
- :func:`period_ended` -- whether her recap period of a year has *ended*:
  the one decision the recap's payload (``period.ended``), its months
  range, its year grid, the poster styles and the personal poster's
  :func:`unreached` all read. ``recap_period.build_period`` gives the
  silence rule (more than 21 days without her message);
  ``recap_inputs.decided_period`` replaces it with this decision. For the
  year that contains today it is "not running" (running: subscribed now per
  the server and not graduated). For a past year a running subscription
  keeps the period open while she has no own message after its end and no
  subscription start after its end is known (that would prove a break);
  otherwise the silence rule stands.
- :class:`Reach` / :func:`unreached` -- the personal year poster's stricter
  per-day check (:mod:`recap_personal`), on top of the earned cards: the day
  must lie in her recap period of that year (the decided one) and not on
  one of its not-subscribed days.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import date
from typing import TYPE_CHECKING

from backend.services.memories.facts import Fact
from backend.services.memories.recap_period import Period
from backend.services.memories.subscription_state import still_subscribed

if TYPE_CHECKING:
    from backend.services.memories.index import MemberSummary

NO_PERIOD = "anniv_no_period"
AFTER_GRADUATION = "anniv_after_graduation"
UNSUBSCRIBED = "anniv_unsubscribed"

# why ``period_ended`` decided as it did (the ``recap_period_ended_by_state`` reason)
RUNNING = "running"
SERVER_ENDED = "server_ended"
GRADUATED = "graduated"
QUIET_STILL_RUNNING = "quiet_still_running"
SILENCE = "silence"


@dataclass(frozen=True)
class Ended:
    """The fan no longer receives her messages: why, and her last own day.

    ``reason`` is ``anniv_after_graduation`` or ``anniv_unsubscribed``;
    ``last_day`` is the JST date of her last own message, ``None`` without one.
    """

    reason: str
    last_day: date | None


def last_own_day(facts: Iterable[Fact]) -> date | None:
    """JST date of her last own message: non-promo, not the subscription welcome."""
    days = [f.jst_date for f in facts if not f.is_promo and not f.is_welcome]
    return max(days, default=None)


def ended_of(graduated: bool, subscribed: bool, last_own: date | None) -> Ended | None:
    """``None`` while the fan still receives her messages (subscribed, not graduated)."""
    if graduated:
        return Ended(AFTER_GRADUATION, last_own)
    if not subscribed:
        return Ended(UNSUBSCRIBED, last_own)
    return None


def person_ended(
    summary: MemberSummary,
    tagged: Sequence[tuple[str, Fact]],
    lapsed: frozenset[str],
) -> Ended | None:
    """:func:`ended_of` for her: graduation, the server's state, her last own day.

    ``lapsed`` holds the groups the server reports as no longer subscribed
    (``subscription_state.lapsed_groups``). ``None`` while the fan still
    receives her messages. The binder's anniversary cards, the memoir
    header and the personal poster read it (as ``binder.person_ended``).
    """
    return ended_of(
        summary.graduated,
        still_subscribed(summary, lapsed),
        last_own_day(f for _, f in tagged),
    )


def person_standing(
    summary: MemberSummary,
    tagged: Sequence[tuple[str, Fact]],
    lapsed: frozenset[str],
) -> Standing:
    """Her :class:`Standing`: :func:`person_ended` and her last own day.

    The recap's period of a year decides its ``ended`` from it
    (``recap_inputs.decided_period``).
    """
    return Standing(
        person_ended(summary, tagged, lapsed), last_own_day(f for _, f in tagged)
    )


def reached_until(ended: Ended | None, today: date) -> date | None:
    """The last day the fan was still receiving her messages, at most ``today``.

    ``today`` while she still does; else her last own day (``None`` without one).
    """
    if ended is None:
        return today
    if ended.last_day is None:
        return None
    return min(ended.last_day, today)


@dataclass(frozen=True)
class Standing:
    """Where the fan stands with her now: the inputs of :func:`period_ended`.

    ``ended`` is :func:`person_ended` for her (``None`` while subscribed
    now and not graduated); ``last_own`` the JST date of her
    last own message in the whole archive (:func:`last_own_day`).
    """

    ended: Ended | None
    last_own: date | None


def period_ended(
    period: Period, today: date, standing: Standing, *, starts: Iterable[date]
) -> tuple[bool, str]:
    """The shared "ended" of her period of a year, and why.

    ``period.ended`` is the silence rule. For the year that contains
    ``today`` (JST) the period has ended exactly when the fan no longer
    receives her messages: ``running``, else ``graduated`` or
    ``server_ended``. For a past year a running subscription keeps it open
    while her last own message is on or before ``period.end`` and no known
    subscription start of hers (``starts``: the streak starts and the
    archived earliest start, ``recap_inputs.streak_inputs``) lies after
    ``period.end`` -- such a start proves a break (``quiet_still_running``);
    otherwise the silence rule stands (``silence``).
    """
    running = standing.ended is None
    if period.start.year == today.year:
        if standing.ended is None:
            return False, RUNNING
        if standing.ended.reason == AFTER_GRADUATION:
            return True, GRADUATED
        return True, SERVER_ENDED
    last = standing.last_own
    quiet_since = last is None or last <= period.end
    if running and quiet_since and all(d <= period.end for d in starts):
        return False, QUIET_STILL_RUNNING
    return period.ended, SILENCE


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
    "NO_PERIOD",
    "QUIET_STILL_RUNNING",
    "RUNNING",
    "SERVER_ENDED",
    "SILENCE",
    "UNSUBSCRIBED",
    "Ended",
    "Reach",
    "Standing",
    "ended_of",
    "last_own_day",
    "period_ended",
    "person_ended",
    "person_standing",
    "reached_until",
    "unreached",
]
