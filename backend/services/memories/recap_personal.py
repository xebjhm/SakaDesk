"""The personal year poster (spec 2026-12-18 recap posters §4): its rules.

One poster per group and year that belongs to the fan. The year is drawn as
a rising line with up to nine of the fan's own moments on it. Every entry
comes from a deterministic rule over the fan's own data: the members' cards
as :mod:`cards` earns them, the fan's letters, and the opening's first
message of the year. No entry ranks members against each other: the first
message of the year names the member who wrote first, and a tie between
entries only decides which one is drawn.

The rules run in four steps:

- ``collect_events`` turns the inputs into events (§4.2). An anniversary
  enters only when it is an earned card of the binder (:mod:`cards`: its
  date is not after the last day the fan was still receiving her messages,
  ``reach.reached_until``) and, stricter, when the fan was still receiving
  her messages on that very date (:func:`reach.unreached`): the date lies
  in her recap period (:func:`recap_inputs.year_period`, running on to
  the year's last day so far while the period has not ended) and is not one
  of its not-subscribed days (``off``, or ``tail_off`` after her last
  message), and, for a graduated member, it is not after her last own
  message. Whether the period has ended is the recap's own decision, and
  :func:`reach.period_ended` is its one full description: for the year that
  contains today, subscribed now it runs on whatever her silence, ended it
  stops at her last message of the year; for a past year in which she never
  wrote again it has ended when the fan no longer receives her messages,
  stays open only while the server explicitly states the subscription
  active and no later subscription start is known, and otherwise (or when
  she wrote again) the silence rule decides. So every anniversary here is an
  earned card of the binder, and the binder may hold one the poster leaves
  out.
  ``unreached_anniversaries`` counts the dropped ones by reason, with the
  slots the cards already left unearned in the year.
- ``merge_events`` joins the events of one kind, key, number and day (§4.3
  step 1). The entry keeps one, two, or three-or-more member ids, which the
  frontend's line names as her, both, or "with n people". A merged
  anniversary whose members share one known start date carries the note
  ``counted_from``.
- ``pick_events`` puts ``first_of_year`` first, then the rest by weight,
  taking each entry while the caps hold (§4.3 step 2). Ties go to the
  earlier date, then the lower member id (an entry without one first), then
  the key and the number. The caps are nine entries in all, two per calendar month, three
  per kind, and, once the year has three or more people, two per member
  alone. The chosen entries are drawn by date (§4.3 step 3), and
  ``letter_month`` sits on the first of its month, month only.
- ``build_personal`` makes the route's payload (§5). Fewer than four
  entries are not offered (§4.3 step 4).

These functions are pure: no I/O and no clock. ``personal_poster_checked`` is
the loader. It takes the year's people from the members overview, evaluates
each person's cards as of ``now`` and her recap period, and reads the fan's
letters (their lengths, never their text). It builds in a worker thread and
caches the payload in the recap's in-process scan cache. The cache key is
the overview's, plus the oshi set, ``cards.CARDS_VERSION``, a stat of every
room's ``letters.json``, a stat of ``subscriptions.json`` and the server's
stated groups, lapsed and active (``subscription_state.server_states``, read
once per call and handed to the overview). The rooms are listed once per
call: the key and the overview it builds on a miss use that one listing
(handed to ``recap.members_overview_checked`` as ``listing``). A payload
built from a room listing that was not whole
(``index.list_members_checked``; no cached payload is read either), while
a room read was not whole (in the overview,
``recap.members_overview_checked``, or a person's facts read with a
``facts.ReadHealth``) or while ``subscriptions.json`` could not be read is
returned but not cached (``recap.read_incomplete`` ``scan=personal`` for the
listing, the person reads and that file). Each call logs
one ``recap.personal`` line with the outcome (``hit``, ``miss`` or
``uncacheable``), year, people, entries, offered and elapsed_ms; a built
poster that left anniversaries out logs one ``memories_skip`` line per
reason with its count. This is a rule module: ``recap.RULES_VERSION``
covers its source.

Input invariants, which the loader guarantees and these functions do not
check: every datetime is aware (a naive one would be read in the machine's
zone and the output would no longer be deterministic), and ``members`` holds
each member once (a duplicate would double the people count).
"""

from __future__ import annotations

import asyncio
import copy
import sys
import time
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime
from pathlib import Path
from typing import Any, Literal

import structlog

from backend.services.archive_urls import parse_iso
from backend.services.memories import binder, recap
from backend.services.memories import recap_inputs as ri
from backend.services.memories import cards as cards_mod
from backend.services.memories import facts as mf
from backend.services.memories import index as mi
from backend.services.memories import oshi as oshi_mod
from backend.services.memories import subscription_state
from backend.services.memories.cards import Card
from backend.services.memories.people import read_fan_letters
from backend.services.memories.reach import Reach, person_standing, unreached
from backend.services.memories.recap_slides_base import own_chars
from backend.services.memories.selection import JST

logger = structlog.get_logger(__name__)

CAP_TOTAL = 9
CAP_MONTH = 2
CAP_KIND = 3
CAP_MEMBER = 2
MEMBER_CAP_FROM = 3  # the per-member cap applies once the year has this many people
MIN_ENTRIES = 4
OSHI_BONUS = 10
LONGEST_MIN_CHARS = 200
MONTH_MIN_LETTERS = 10
MONTH_MIN_YEAR = 20
# JST: a first message before 01:00 on Jan 1 is "as the year began"
NEWYEAR_BEFORE_HOUR = 1

# card key -> (kind, event key, n, weight); ``anniv.y{k}`` and the birthday
# stack are read by :func:`_card_event` itself.
# the closed set of ``Event.kind``
EventKind = Literal[
    "began",
    "anniv",
    "letter_first",
    "letter_n",
    "voice_hour",
    "count",
    "moment",
    "birthday",
    "letter_longest",
    "letter_month",
    "first_of_year",
]

_CARD_EVENTS: Mapping[str, tuple[EventKind, str, int | None, int]] = {
    "first.message": ("began", "began", None, 90),
    "anniv.d1000": ("anniv", "anniv.days", 1000, 85),
    "anniv.d500": ("anniv", "anniv.days", 500, 80),
    "anniv.d100": ("anniv", "anniv.days", 100, 70),
    "you.letter.1": ("letter_first", "letter_first", 1, 80),
    "you.letter.50": ("letter_n", "letter_n", 50, 75),
    "you.letter.10": ("letter_n", "letter_n", 10, 65),
    "count.voice_hour": ("voice_hour", "voice_hour", None, 60),
    "count.messages.10000": ("count", "count.messages", 10000, 60),
    "count.messages.5000": ("count", "count.messages", 5000, 60),
    "count.nicknames.100": ("count", "count.nicknames", 100, 55),
    "count.pictures.1000": ("count", "count.pictures", 1000, 50),
    "count.messages.1000": ("count", "count.messages", 1000, 45),
    "moment.oyasumi.100": ("moment", "moment.oyasumi", 100, 40),
    "moment.daisuki.100": ("moment", "moment.daisuki", 100, 40),
}
_ANNIV_YEARS_WEIGHT = 85
_BIRTHDAY_WEIGHT = 50
_LONGEST_WEIGHT = 70
_MONTH_WEIGHT = 60
_FIRST_WEIGHT = 0  # never compared: first_of_year is picked before the rest
_FIXED_NOTES = frozenset({"letter_longest", "letter_month", "birthday"})


@dataclass(frozen=True)
class Member:
    """One of the year's people: a member who sent the fan a message in Y."""

    member_id: str
    name: str
    oshi: bool


@dataclass(frozen=True)
class FanLetter:
    """A letter the fan wrote: to whom, when (aware) and how long (own chars).

    ``created`` is an aware datetime only; the loader guarantees it.
    """

    member_id: str
    created: datetime
    chars: int


@dataclass(frozen=True)
class FirstMessage:
    """The year's first own message across the group (the opening's).

    ``ts`` is an aware datetime only; the loader guarantees it.
    """

    member_id: str
    ts: datetime


@dataclass(frozen=True)
class PersonalInputs:
    """Everything the rules read. Datetimes are aware only and ``members``
    lists each member once; the loader guarantees both. ``reach`` holds each
    member's :class:`Reach` by member id."""

    year: int
    phase: str
    members: Sequence[Member]
    cards: Mapping[str, Sequence[Card]]
    starts: Mapping[str, date | None]
    letters: Sequence[FanLetter]
    first_message: FirstMessage | None
    oyasumi: int
    reach: Mapping[str, Reach]


@dataclass(frozen=True)
class Event:
    kind: EventKind
    key: str
    n: int | None
    day: date
    member_id: str | None
    weight: int


@dataclass(frozen=True)
class Entry:
    kind: str
    key: str
    n: int | None
    day: date
    month_only: bool
    member_ids: tuple[str, ...]
    weight: int
    note: dict[str, str] | None


def _id_key(member_id: str) -> tuple[int, str]:
    """Member ids sort as numbers; a non-numeric id sorts after every number."""
    return (
        (int(member_id), member_id)
        if member_id.isascii() and member_id.isdecimal()
        else (sys.maxsize, member_id)
    )


def _card_event(card: Card, member_id: str, year: int) -> Event | None:
    if card.key == "special.birthday":
        day = next((y.date for y in card.years if y.year == year), None)
        if day is None:
            return None
        return Event("birthday", "birthday", None, day, member_id, _BIRTHDAY_WEIGHT)
    if not card.earned or card.date is None or card.date.year != year:
        return None
    fixed = _CARD_EVENTS.get(card.key)
    if fixed is not None:
        kind, key, n, weight = fixed
        return Event(kind, key, n, card.date, member_id, weight)
    tail = card.key.removeprefix("anniv.y")
    if card.key.startswith("anniv.y") and tail.isdigit():
        return Event(
            "anniv", "anniv.years", int(tail), card.date, member_id, _ANNIV_YEARS_WEIGHT
        )
    return None


def _card_events(inp: PersonalInputs) -> list[tuple[Event, str | None]]:
    """Every card event of the year with the reason it is left out, if any."""
    out: list[tuple[Event, str | None]] = []
    for m in inp.members:
        for card in inp.cards.get(m.member_id, ()):
            event = _card_event(card, m.member_id, inp.year)
            if event is None:
                continue
            why = (
                unreached(inp.reach.get(m.member_id), event.day)
                if event.kind == "anniv"
                else None
            )
            out.append((event, why))
    return out


def unreached_anniversaries(inp: PersonalInputs) -> Counter[str]:
    """The anniversaries of the year left out, counted by reason.

    The earned cards ``collect_events`` drops, plus the passed slots
    :mod:`cards` already left unearned in the year (``Card.unreached``).
    """
    dropped = Counter(why for _, why in _card_events(inp) if why is not None)
    for m in inp.members:
        for card in inp.cards.get(m.member_id, ()):
            if card.unreached is not None and card.unreached[1].year == inp.year:
                dropped[card.unreached[0]] += 1
    return dropped


def _year_letters(inp: PersonalInputs) -> list[FanLetter]:
    people = {m.member_id for m in inp.members}
    return [
        lt
        for lt in inp.letters
        if lt.member_id in people and lt.created.astimezone(JST).year == inp.year
    ]


def _longest(letters: Sequence[FanLetter]) -> Event | None:
    if not letters:
        return None
    best = min(letters, key=lambda lt: (-lt.chars, lt.created, _id_key(lt.member_id)))
    if best.chars < LONGEST_MIN_CHARS:
        return None
    day = best.created.astimezone(JST).date()
    return Event(
        "letter_longest",
        "letter_longest",
        best.chars,
        day,
        best.member_id,
        _LONGEST_WEIGHT,
    )


def _letter_month(letters: Sequence[FanLetter], year: int) -> Event | None:
    if len(letters) < MONTH_MIN_YEAR:
        return None
    months = Counter(lt.created.astimezone(JST).month for lt in letters)
    month, count = min(months.items(), key=lambda kv: (-kv[1], kv[0]))
    if count < MONTH_MIN_LETTERS:
        return None
    return Event(
        "letter_month", "letter_month", count, date(year, month, 1), None, _MONTH_WEIGHT
    )


def collect_events(inp: PersonalInputs) -> list[Event]:
    """Every event of year ``inp.year`` (§4.2), in a stable order."""
    people = {m.member_id for m in inp.members}
    out: list[Event] = []
    first = inp.first_message
    if first is not None and first.member_id in people:
        local = first.ts.astimezone(JST)
        if local.year == inp.year:
            newyear = (
                local.month == 1 and local.day == 1 and local.hour < NEWYEAR_BEFORE_HOUR
            )
            key = "first_of_year.newyear" if newyear else "first_of_year.plain"
            out.append(
                Event(
                    "first_of_year",
                    key,
                    None,
                    local.date(),
                    first.member_id,
                    _FIRST_WEIGHT,
                )
            )
    out.extend(event for event, why in _card_events(inp) if why is None)
    letters = _year_letters(inp)
    for event in (_longest(letters), _letter_month(letters, inp.year)):
        if event is not None:
            out.append(event)
    return out


def _note(
    kind: str, ids: tuple[str, ...], starts: Mapping[str, date | None]
) -> dict[str, str] | None:
    if kind in _FIXED_NOTES:
        return {"key": kind}
    if kind == "anniv" and len(ids) >= 2:
        shared = {starts.get(i) for i in ids}
        if len(shared) == 1:
            (start,) = shared
            if start is not None:
                return {"key": "counted_from", "date": start.isoformat()}
    return None


def merge_events(events: Sequence[Event], inp: PersonalInputs) -> list[Entry]:
    """Join the events of one kind, key, number and day (§4.3 step 1)."""
    oshi = {m.member_id for m in inp.members if m.oshi}
    groups: dict[tuple[str, str, int | None, date], list[Event]] = {}
    for event in events:
        groups.setdefault((event.kind, event.key, event.n, event.day), []).append(event)
    out: list[Entry] = []
    for (kind, key, n, day), group in groups.items():
        ids = tuple(
            sorted({e.member_id for e in group if e.member_id is not None}, key=_id_key)
        )
        weight = max(e.weight for e in group)
        if len(ids) == 1 and ids[0] in oshi:
            weight += OSHI_BONUS  # an event about her alone
        out.append(
            Entry(
                kind,
                key,
                n,
                day,
                kind == "letter_month",
                ids,
                weight,
                _note(kind, ids, inp.starts),
            )
        )
    return out


def _pick_key(e: Entry) -> tuple[Any, ...]:
    """Weight first; ties: the earlier date, then the lower member id (none first)."""
    who = _id_key(e.member_ids[0]) if e.member_ids else (-1, "")
    return (-e.weight, e.day, who, e.key, e.n or 0)


def pick_events(entries: Sequence[Entry], people: int) -> list[Entry]:
    """The entries drawn, by date (§4.3 steps 2-3)."""
    first = sorted(
        (e for e in entries if e.kind == "first_of_year"), key=lambda e: e.day
    )
    rest = sorted((e for e in entries if e.kind != "first_of_year"), key=_pick_key)
    chosen: list[Entry] = []
    months: Counter[int] = Counter()
    kinds: Counter[str] = Counter()
    alone: Counter[str] = Counter()
    for e in [*first, *rest]:
        if len(chosen) >= CAP_TOTAL:
            break
        if months[e.day.month] >= CAP_MONTH or kinds[e.kind] >= CAP_KIND:
            continue
        solo = e.member_ids[0] if len(e.member_ids) == 1 else None
        if people >= MEMBER_CAP_FROM and solo is not None and alone[solo] >= CAP_MEMBER:
            continue
        chosen.append(e)
        months[e.day.month] += 1
        kinds[e.kind] += 1
        if solo is not None:
            alone[solo] += 1
    order = {id(e): i for i, e in enumerate(chosen)}
    return sorted(chosen, key=lambda e: (e.day, order[id(e)]))


def build_personal(inp: PersonalInputs) -> dict[str, Any]:
    """The payload of ``GET …/recap/{year}/personal`` (spec §5)."""
    people = len(inp.members)
    picked = pick_events(merge_events(collect_events(inp), inp), people)
    offered = len(picked) >= MIN_ENTRIES
    names = {m.member_id: m.name for m in inp.members}
    single = inp.members[0] if people == 1 else None
    return {
        "year": inp.year,
        "phase": inp.phase,
        "offered": offered,
        "people": people,
        "single": {"member_id": single.member_id, "name": single.name}
        if single
        else None,
        "entries": [
            {
                "date": e.day.isoformat(),
                "month_only": e.month_only,
                "kind": e.kind,
                "key": e.key,
                "n": e.n,
                "members": [{"member_id": i, "name": names[i]} for i in e.member_ids],
                "note": e.note,
            }
            for e in picked
        ]
        if offered
        else [],
        "footer": {
            "people": people,
            "letters": len(_year_letters(inp)),
            "oyasumi": inp.oyasumi,
        },
    }


# --- the loader ---------------------------------------------------------------------


def _letters_token(
    service_data_dir: Path, summaries: Sequence[mi.MemberSummary]
) -> str:
    """A stat of every room's ``letters.json``: a new letter changes no index hash."""
    return ";".join(
        f"{room}={recap._stat(service_data_dir / room / 'letters.json')}"
        for s in summaries
        for room in s.member_dirs
    )


def _fan_letters(
    service: str,
    service_data_dir: Path,
    summary: mi.MemberSummary,
    member_id: str,
    health: mf.ReadHealth,
) -> tuple[list[tuple[str, int, date]], list[FanLetter]]:
    """The fan's letters to her: the cards' rows and the poster's lengths.

    Both come from :func:`people.read_fan_letters`, the reader behind
    :func:`people.letters_of`, so the cards' rows and its skip line are the
    binder's own; a letters file that could not be read counts in
    ``health``. Every ``created`` there is aware
    (:func:`archive_urls.parse_iso`), so every ``FanLetter.created`` is aware.
    The letter's text is measured (``own_chars``) and dropped.
    """
    rows = read_fan_letters(service, service_data_dir, summary, health)
    dated = [
        (room, lid, created.astimezone(JST).date()) for created, room, lid, _ in rows
    ]
    fan = [
        FanLetter(member_id, created, own_chars(letter.text))
        for created, _, _, letter in rows
    ]
    return dated, fan


def _reach(
    subs: ri.Subscriptions,
    summary: mi.MemberSummary,
    tagged: list[ri.Item],
    year: int,
    now: datetime,
    states: subscription_state.ServerStates,
) -> Reach:
    """Blocking: her :class:`reach.Reach` of ``year`` from her facts (no text read).

    The period is the recap's own (:func:`recap_inputs.year_period`: her
    own non-promo messages of the year), with the recap's decided ``ended``
    (:func:`reach.person_standing` over ``states``, the server's stated
    groups); ``last_own`` is her last own message in the archive
    (``reach.last_own_day``).
    """
    standing = person_standing(summary, tagged, states)
    period = ri.year_period(
        summary, tagged, year, now, ri.streak_inputs(subs, summary), standing
    )
    today = now.astimezone(JST).date()
    return Reach(
        period, min(today, date(year, 12, 31)), summary.graduated, standing.last_own
    )


def _ms(started: float) -> int:
    """Milliseconds since ``started`` (a ``time.perf_counter`` value)."""
    return round((time.perf_counter() - started) * 1000)


async def personal_poster_checked(
    service: str, service_data_dir: Path, year: int, *, now: datetime
) -> tuple[dict[str, Any], bool]:
    """The personal year poster of ``year`` (spec §5), cached in process.

    ``people`` are the members of :func:`recap.build_members_overview`: every
    member with at least one own message in the year. Each person's cards
    are evaluated as of ``now`` with the binder's start date, the server's
    subscription state and her groups' streaks (``binder.person_ended``, the
    binder's own function, so a card ends on the binder's day). Avatar
    changes and keyword hits play no part here. One ``recap.personal`` line
    per call: outcome, year, counts and milliseconds.

    The rules' input invariants hold here: letter times come from
    :func:`archive_urls.parse_iso` (aware or dropped), the opening's first
    message time comes from the same parser, and each member id enters
    ``members`` once (a repeated id in the overview is skipped).

    The rooms are listed once per call (``index.list_members_checked``):
    the scan key is made from that listing and, on a miss, the nested
    overview is built from it too (its ``listing``), so a room that comes or
    goes during the call cannot give a stored poster that holds other people
    than its key's listing (a room that left is a failed read: the poster
    comes back without her, not whole, and is not stored).

    Also returns whether every read was whole (the room listing, every room
    read, and the reads of ``subscriptions.json``, here and in the nested
    overview): when not, the
    poster may lack a person's cards or read her reach without the streaks,
    and the poster is not stored. The nested overview is stored under the
    key of the poster's listing when its own reads were whole
    (``recap.members_overview_checked``), the key the route's own call makes
    from an equal listing.
    """
    started = time.perf_counter()
    listing = await mi.list_members_checked(service_data_dir)
    summaries, listed = listing
    oshi = await oshi_mod.oshi_names(service)
    token = await asyncio.to_thread(_letters_token, service_data_dir, summaries)
    subs_stat = await asyncio.to_thread(recap._subscriptions_stat, service_data_dir)
    states = await asyncio.to_thread(
        subscription_state.server_states, service_data_dir, view="personal"
    )
    lapsed = states.lapsed
    key = (
        await recap._scan_key(
            "personal",
            service_data_dir,
            summaries,
            now,
            year,
            sorted(oshi),
            cards_mod.CARDS_VERSION,
            token,
            subs_stat,
            sorted(lapsed),
            sorted(states.active),
        )
        if listed
        else None
    )
    hit = recap._scan_get(key)
    if hit is not None:
        logger.info(
            "recap.personal",
            outcome="hit",
            year=year,
            people=hit["people"],
            entries=len(hit["entries"]),
            offered=hit["offered"],
            elapsed_ms=_ms(started),
        )
        return copy.deepcopy(hit), True
    # one load for the opening (on its miss) and the poster
    subs = await asyncio.to_thread(ri.load_subscriptions, service_data_dir)
    overview, whole = await recap.members_overview_checked(  # over the key's listing
        service,
        service_data_dir,
        year,
        now=now,
        states=states,
        subs=subs,
        listing=listing,
    )
    health = recap._listing_health(listed)
    by_id = {s.member_ids[0]: s for s in summaries if s.member_ids}
    today = now.astimezone(JST).date()
    members: list[Member] = []
    cards: dict[str, list[Card]] = {}
    starts: dict[str, date | None] = {}
    reach: dict[str, Reach] = {}
    letters: list[FanLetter] = []
    skipped: Counter[str] = Counter()
    ri.note_unreadable(subs, health)
    for row in overview["members"]:
        mid = row["member_id"]
        summary = by_id.get(mid)
        if summary is None:
            skipped["unknown_member"] += 1
            continue
        if mid in cards:
            skipped["repeated_member"] += 1
            continue
        members.append(Member(mid, row["name"], bool(row["oshi"])))
        dated, fan = await asyncio.to_thread(
            _fan_letters, service, service_data_dir, summary, mid, health
        )
        start = binder.subscription_start(summary)
        facts = await mf.get_person_facts(service_data_dir, summary, health=health)
        ended = binder.person_ended(
            summary, facts, lapsed, streaks=ri.streak_inputs(subs, summary).streaks
        )
        binder.log_reach("personal", summary, ended, today)
        inputs = cards_mod.CardInputs(
            facts=facts,
            today=today,
            subscription_start=start,
            birthday=summary.birthday,
            graduated=summary.graduated,
            letters=dated,
            avatar_changes=(),
            ended=ended,
        )
        cards[mid] = await asyncio.to_thread(cards_mod.evaluate, inputs)
        starts[mid] = start
        reach[mid] = await asyncio.to_thread(
            _reach, subs, summary, facts, year, now, states
        )
        letters.extend(fan)
    for reason, count in sorted(skipped.items()):
        logger.warning("memories_skip", view="personal", reason=reason, count=count)
    first = overview["opening"]["first_message"]
    first_ts = parse_iso(first["ts"]) if first else None
    personal_inputs = PersonalInputs(
        year=year,
        phase=overview["phase"],
        members=members,
        cards=cards,
        starts=starts,
        letters=letters,
        first_message=FirstMessage(first["member_id"], first_ts)
        if first and first_ts
        else None,
        oyasumi=overview["opening"]["oyasumi_total"] or 0,
        reach=reach,
    )
    payload = await asyncio.to_thread(build_personal, personal_inputs)
    dropped = unreached_anniversaries(personal_inputs)
    for reason, count in sorted(dropped.items()):
        logger.info("memories_skip", view="personal", reason=reason, count=count)
    whole = whole and health.whole
    if whole:
        recap._scan_put(key, copy.deepcopy(payload))
    else:
        recap._read_incomplete(health, scan="personal", year=year)
    logger.info(
        "recap.personal",
        outcome="miss" if key and whole else "uncacheable",
        year=year,
        people=payload["people"],
        entries=len(payload["entries"]),
        offered=payload["offered"],
        elapsed_ms=_ms(started),
    )
    return payload, whole
