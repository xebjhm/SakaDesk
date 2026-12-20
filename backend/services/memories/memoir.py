"""The member memoir's list and header (spec 5, 5.1).

- :func:`list_memoir_members` -- the left list: every person of the service,
  oshi first (``people.sort_people``), each with her current avatar and her
  binder progress (the ``progress`` of ``binder.binder_payload``).
  ``member_path`` is the chat path of her newest room and ``member_paths``
  the chat paths of all her rooms, oldest first (so a page can match a
  route path of any of her rooms to her row). Progress is cached per
  person by the binder view itself (key ``person_key``, hash
  ``binder.binder_hash``), so after a sync only the people whose hash changed
  are evaluated, at most :data:`EVAL_CONCURRENCY` at a time (one failing
  row cancels the others and its error propagates). The assembled
  list is one more text-free ``view_cache`` row (view ``memoir_members``, key
  ``all``) whose hash covers :data:`MEMBERS_VERSION`, every person's
  ``binder_hash`` (room hashes, the JST date, letters / icon stats, ...) and
  the oshi set.
- :func:`memoir_header` -- the header: name, current avatar, graduation and
  three chips. A chip is ``None`` when its value would be 0 or is unknown, so
  the UI hides it (spec 1.1: never show "0"). The chips are cached (view
  ``memoir_header``, key ``person_key``, hash over :data:`HEADER_VERSION`,
  ``people.room_hashes``, the JST date, the start date, graduation, the
  server's subscription state from one ``subscription_state.server_states``
  read per request -- ``still_subscribed`` and ``known_active``, both read
  by the recap's period decision -- and ``subscriptions.file_stat``). The
  build reads her facts and ``subscriptions.json`` once
  (``recap_inputs.load_subscriptions``, in a worker; an ``OSError`` there
  counts as a failed read, ``subscriptions.UNREADABLE``, so that header is
  served but never stored); the chips, her periods and the day count are
  computed in one worker:

  - ``subscription_days`` = "together for N days": N of
    ``reach.together_days`` from the archived earliest subscription start
    (``binder.subscription_start``) to ``until``, the last day the fan was
    still receiving her messages (``reach.reached_until`` of
    ``binder.person_ended``, the binder's anniversary rule): today while
    she is subscribed and the member has not graduated; for an ended
    subscription the later of her last own message and the last day the
    app saw the subscription active; for a graduated member her last own
    message. A day the app proves subscribed (in ``[start, seen_to]`` of a
    streak of her groups in ``subscriptions.json``) always counts. Any
    other day follows the year recap's own model: each year's decided
    period (``recap_inputs.member_period`` with
    ``reach.person_standing``) leaves out its not-subscribed days, the
    stretch after an ended period and the days before a period's start; a
    year without an own message of hers so far counts only its proven
    days, so without a sighting N stands still in the first days of
    January until her first message of the year. N is never larger than
    the calendar count ``(until - start).days + 1``. ``None`` when N is 0, without a
    (parsable) start, or when ``until`` is unknown (ended without an own
    message and without a sighting);
  - ``nickname_count`` = ``aggregate(facts).nickname_count`` (promo included,
    the subscription welcome not);
    ``None`` at 0, which also hides the 被叫名字 entry;
  - ``voice_seconds`` = ``aggregate(facts).voice_seconds``; ``None`` at 0.

Logs (ids, codes and counts only; ``person`` = first member id):
``memories_memoir_members`` (``count``, ``oshi``) when the list is built and
``memories_memoir_header`` (``person``, ``hidden`` = chips hidden); per
header build the debug ``memories_memoir_days`` (``person``, ``calendar``,
``days`` = N, ``left_out`` = days per ``reach.LEFT_*`` cause, ``proven_extra`` =
days counted only because proven) when a start and
``until`` are known, else one debug ``memories_skip`` (``view=memoir_header``,
``person``, ``reason`` = ``together_no_start`` / ``together_until_unknown``),
and the debug ``memories_reach`` of ``binder.log_reach``
(``view=memoir_header``).
"""

from __future__ import annotations

import asyncio
from collections.abc import Sequence
from datetime import date, datetime
from pathlib import Path

import structlog

from backend.services.memories import binder
from backend.services.memories import index as mi
from backend.services.memories import people, subscription_state, subscriptions
from backend.services.memories import recap_inputs as ri
from backend.services.memories.facts import Fact, aggregate, get_person_facts
from backend.services.memories.reach import (
    Ended,
    TogetherDays,
    person_standing,
    reached_until,
    together_days,
)
from backend.services.memories.recap_period import Period
from backend.services.memories.selection import JST
from backend.services.memories.view_cache import cached_view, view_hash

logger = structlog.get_logger(__name__)

VIEW_MEMBERS = "memoir_members"
VIEW_HEADER = "memoir_header"
# Bump on any rule or payload change of the list / the header chips.
MEMBERS_VERSION = 2
HEADER_VERSION = 3
# why the "together" chip was not computed (``memories_skip`` reasons)
SKIP_NO_START = "together_no_start"
SKIP_UNTIL_UNKNOWN = "together_until_unknown"
# Binder evaluations run at once on a members-list miss.
EVAL_CONCURRENCY = 4


def _member_id(summary: mi.MemberSummary) -> str | None:
    return summary.member_ids[0] if summary.member_ids else None


def _newest_room(summary: mi.MemberSummary) -> str:
    """Her newest room (``member_dirs`` is oldest first)."""
    return summary.member_dirs[-1]


async def list_memoir_members(service: str, sdir: Path, *, now: datetime) -> dict:
    """The memoir's member list: ``{"members": [...]}``, oshi first, cached."""
    summaries = await mi.list_members(sdir)
    oshi = await people.oshi_rooms(service, summaries)
    ordered = people.sort_people(summaries, oshi)
    lapsed = await binder.read_lapsed(sdir)  # once for the whole list
    subs = await binder.read_subscriptions(sdir)  # once too, for every miss
    hashes = [
        await binder.binder_hash(sdir, s, now=now, lapsed=lapsed) for s in ordered
    ]
    data_hash = view_hash(MEMBERS_VERSION, hashes, sorted(oshi))
    gate = asyncio.Semaphore(EVAL_CONCURRENCY)

    async def row(s: mi.MemberSummary, binder_hash: str) -> dict:
        async with gate:
            # a per-person binder cache hit evaluates nothing
            payload = await binder.binder_payload(
                service,
                sdir,
                s,
                now=now,
                data_hash=binder_hash,
                lapsed=lapsed,
                subs=subs,
            )
            timeline = await people.avatar_timelines(sdir, s)
        return {
            "member_path": people.chat_path(sdir, _newest_room(s)),
            "member_paths": [people.chat_path(sdir, room) for room in s.member_dirs],
            "member_id": s.member_ids[-1] if s.member_ids else None,
            "name": s.name,
            "avatar_url": timeline.current,
            "oshi": s.name_norm in oshi,
            "graduated": s.graduated,
            "progress": payload["progress"],  # {"earned", "total"}
        }

    async def build() -> dict:
        tasks = [asyncio.ensure_future(row(s, h)) for s, h in zip(ordered, hashes)]
        try:
            rows = list(await asyncio.gather(*tasks))
        except BaseException:
            for t in tasks:  # fail fast: stop the other rows, keep the error
                t.cancel()
            raise
        logger.info("memories_memoir_members", count=len(rows), oshi=len(oshi))
        return {"members": rows}

    return await cached_view(sdir, VIEW_MEMBERS, "all", data_hash, build)


def _periods(
    summary: mi.MemberSummary,
    tagged: Sequence[tuple[str, Fact]],
    now: datetime,
    states: subscription_state.ServerStates,
    si: ri.StreakInputs,
    years: range,
) -> dict[int, Period | None]:
    """Her decided recap period of each of ``years``, as the recap builds it."""
    standing = person_standing(summary, tagged, states)
    out: dict[int, Period | None] = {}
    for year in years:
        own = ri.own_items(ri.window_items(tagged, year, now))
        out[year] = ri.member_period(
            year,
            now,
            ri.message_days(own),
            si,
            standing=standing,
            member_id=_member_id(summary),
        )
    return out


def _chips(
    summary: mi.MemberSummary,
    tagged: Sequence[tuple[str, Fact]],
    start: date | None,
    now: datetime,
    ended: Ended | None,
    states: subscription_state.ServerStates,
    si: ri.StreakInputs,
) -> tuple[dict, TogetherDays | None]:
    """The header chips (see the module docstring) and the day count behind
    ``subscription_days`` (``None`` without a start or ``until``). No I/O;
    runs in a worker."""
    agg = aggregate(f for _, f in tagged)
    until = reached_until(ended, now.astimezone(JST).date())
    together = None
    if start is not None and until is not None:
        years = range(start.year, until.year + 1)
        periods = _periods(summary, tagged, now, states, si, years)
        together = together_days(start, until, periods, proven=si.streaks)
    days = together.days if together is not None else 0
    chips = {
        "subscription_days": days if days > 0 else None,
        "nickname_count": agg.nickname_count or None,
        "voice_seconds": agg.voice_seconds or None,
    }
    return chips, together


async def memoir_header(
    service: str, sdir: Path, summary: mi.MemberSummary, *, now: datetime
) -> dict:
    """The memoir header of one person (see the module docstring)."""
    today = now.astimezone(JST).date()
    # once for the hash and the build
    states = await asyncio.to_thread(
        subscription_state.server_states, sdir, view=binder.VIEW
    )
    data_hash = view_hash(
        HEADER_VERSION,
        await people.room_hashes(sdir, summary),
        today.isoformat(),
        summary.subscription_start,
        summary.graduated,
        subscription_state.still_subscribed(summary, states.lapsed),
        subscription_state.known_active(summary, states.active),
        await asyncio.to_thread(subscriptions.file_stat, sdir),
    )

    async def build() -> dict:
        tagged = await get_person_facts(sdir, summary)
        start = binder.subscription_start(summary)
        subs = await asyncio.to_thread(ri.load_subscriptions, sdir)
        si = ri.streak_inputs(subs, summary)
        ended = binder.person_ended(summary, tagged, states.lapsed, streaks=si.streaks)
        binder.log_reach(VIEW_HEADER, summary, ended, today)
        chips, together = await asyncio.to_thread(
            _chips, summary, tagged, start, now, ended, states, si
        )
        if together is None:
            # the chip is hidden: which of its two dates is unknown
            logger.debug(
                "memories_skip",
                view=VIEW_HEADER,
                person=_member_id(summary),
                reason=SKIP_NO_START if start is None else SKIP_UNTIL_UNKNOWN,
            )
        else:
            logger.debug(
                "memories_memoir_days",
                person=_member_id(summary),
                calendar=together.calendar,
                days=together.days,
                left_out=dict(sorted(together.left_out.items())),
                proven_extra=together.proven_extra,
            )
        return chips

    chips = await cached_view(
        sdir, VIEW_HEADER, people.person_key(summary), data_hash, build
    )
    timeline = await people.avatar_timelines(sdir, summary)
    logger.info(
        "memories_memoir_header",
        person=_member_id(summary),
        hidden=sum(v is None for v in chips.values()),
    )
    return {
        "member_path": people.chat_path(sdir, _newest_room(summary)),
        "name": summary.name,
        "avatar_url": timeline.current,
        "graduated": summary.graduated,
        "chips": chips,
    }


__all__ = ["list_memoir_members", "memoir_header"]
