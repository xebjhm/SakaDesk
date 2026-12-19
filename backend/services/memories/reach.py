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
  the server and not graduated). For a past year with no own message of
  hers after the period's end: ended when the fan no longer receives her
  messages now (the answer the year gave on its Dec 31 when the
  subscription had ended by then; a cancel after the year also closes a
  past year that was open until then, the stricter direction); open when the
  server explicitly states the subscription active now and no subscription
  start after the end is known (that would prove a break); otherwise the
  silence rule. With an own message after the end, the silence rule.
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
from backend.services.memories.subscription_state import (
    ServerStates,
    known_active,
    still_subscribed,
)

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
    states: ServerStates,
) -> Standing:
    """Her :class:`Standing`: :func:`person_ended`, her last own day, and
    whether the server states one of her groups active
    (``subscription_state.known_active``), all from one ``states`` read.

    The recap's period of a year decides its ``ended`` from it
    (``recap_inputs.decided_period``).
    """
    return Standing(
        person_ended(summary, tagged, states.lapsed),
        last_own_day(f for _, f in tagged),
        known_active=known_active(summary, states.active),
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
    """``graduated`` / ``server_ended`` when the fan no longer receives her messages."""
    if standing.ended is None:
        return None
    return GRADUATED if standing.ended.reason == AFTER_GRADUATION else SERVER_ENDED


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
