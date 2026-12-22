"""Per-message facts for Memories: query and aggregate helpers (spec 3.2).

The memory index (:mod:`backend.services.memories.index`) writes one row per
message to the ``message_facts`` table. Year-scoped features (the recap's
year window, On This Day, calendar cells) read those rows instead of re-reading
``messages.json`` for every slide. The intended pattern is one query, then
pure helpers on the returned list::

    facts = await get_facts(service_data_dir, member_dir, start, end, until=now)
    agg = aggregate(facts)                       # counts, hour histogram
    first, last = first_last(facts, types={"text"})
    nick = select(facts, nickname=True)          # %%% messages
    voices = voice_durations(facts, min_seconds=4)
    texts = load_texts(service_data_dir, member_dir, [f.id for f in picks])

Table ``message_facts`` (key ``(service_dir, member_dir, id)``; every query is
scoped by the key prefix; one secondary index, ``message_facts_by_clock`` on
``(service_dir, member_dir, hour, minute)``, serves :func:`facts_at_clock`):

==============  =========  ====================================================
column          type       meaning
==============  =========  ====================================================
id              INTEGER    message id
ts_utc          TEXT       ``YYYY-MM-DDTHH:MM:SSZ``
jst_date        TEXT       ``YYYY-MM-DD`` in JST
hour, minute    INTEGER    JST clock time
type            TEXT       ``text`` / ``picture`` / ``video`` / ``voice`` / …
is_promo        INTEGER    0/1. Words: own text is promo. Media without text:
                           the nearest text within +-3 min is promo.
has_nickname    INTEGER    0/1, own text contains ``%%%`` (promo included)
greeting_mask   INTEGER    ``lexicon.GREETING_BITS`` of own text (promo included)
chars           INTEGER    length of own text (0 for media without a caption)
importance      INTEGER    non-promo, non-welcome messages with own text only,
                           else NULL
photo_score     INTEGER    non-promo picture/video only, else NULL
burst_id        INTEGER    id of the burst's first item, else NULL
caption_id      INTEGER    picture/video: own id when it has its own caption,
                           else the paired text's id, else NULL
favorited       INTEGER    0/1, ``is_favorite`` from ``messages.json``
media_file      TEXT       as written by pysaka (relative, may use ``\\``)
duration_s      REAL       ``media_duration`` (voice / video), else NULL
is_welcome      INTEGER    0/1, the automatic welcome a room sends when the fan
                           subscribes (``selection.welcome_ids``). Never her
                           words: ``select`` and ``aggregate.first``/``last``
                           skip it unless asked; counts keep it.
is_qa           INTEGER    0/1, a text that is a Q&A post (``selection.is_qa``):
                           never "her longest words" (record.longest, recap S07
                           and the ``longest`` title, the timeline top slot)
==============  =========  ====================================================

API (dates are JST calendar dates, inclusive; results sorted by ``(ts, id)``).
Every bulk row read holds ``index.row_reads()`` (one at a time, process-wide;
see ``index._ROW_READS``):

- ``async get_facts(service_data_dir, member_dir, start=None, end=None, *,
  types=None, include_promo=True, until=None) -> list[Fact]`` -- makes sure the
  index is fresh (``get_member_index``), then queries. ``[]`` if the index
  could not be built (see "Failed against empty" for what is counted).
- ``facts_in_range(...)`` -- same query without the freshness check (blocking;
  call via ``asyncio.to_thread``). ``facts_for_date(sdir, mdir, day)``.
- ``async get_facts_on(service_data_dir, member_dir, *, day=None,
  month_day=None) -> list[Fact]`` -- exactly one of ``day`` (one JST date) or
  ``month_day`` (``MM-DD`` in every year, for On This Day) must be given, else
  ``ValueError``. Same freshness check as ``get_facts``; ``[]`` when the index
  is unavailable or the read fails (``memory_facts_read_failed``).
- ``facts_on_month_day(sdir, mdir, month_day)`` -- the ``MM-DD`` query without
  the freshness check (blocking).
- ``async get_rooms_facts_on(sdir, mdirs, *, day=None, month_day=None) ->
  list[list[Fact]]`` -- ``get_facts_on`` of several rooms, one list per room:
  the rooms whose index is current are checked and read in one worker hop
  over one connection, every other room by ``get_facts_on``.
- ``facts_at_clock(sdir, mdir, start_minute, end_minute) -> list[Fact]`` --
  facts whose JST time of day ``hour*60+minute`` lies in
  ``[start_minute, end_minute]`` (minutes of the day, 0..1439) on any date,
  by ``(ts, id)``. ``start_minute > end_minute`` wraps midnight (split into
  ``[start, 1439]`` and ``[0, end]``). Blocking, no freshness check; uses the
  clock index, so a +-2 min window reads only those rows. ``ValueError`` for
  a minute outside 0..1439.
- ``async get_facts_at_clock(sdir, mdir, start_minute, end_minute)`` -- the
  same after the freshness check; ``[]`` when the index is unavailable or the
  read fails (同じ時刻, spec 14.3).
- ``facts_at_clock_rooms(sdir, mdirs, start_minute, end_minute)`` -- the
  clock query for several rooms over one connection (blocking), ``{mdir:
  [Fact]}``.
- ``async get_rooms_facts_at_clock(sdir, mdirs, start_minute, end_minute)``
  -- the per-minute 同じ時刻 read: skips the freshness check of a room whose
  ``messages.json`` size + mtime are unchanged since its last check (within
  :data:`CLOCK_FRESH_TTL_S`), then reads every room over one connection.
- Pure helpers on a fact list: ``select`` (types / promo / welcome / nickname
  / greeting / favourited / hours / date range filters), ``on_date``,
  ``first_last``, ``by_year``, ``aggregate`` -> :class:`Aggregate`,
  ``year_aggregates``, ``bursts``, ``voice_durations``,
  ``is_new_year_midnight``.
- ``get_person_facts(sdir, summary, start=None, end=None, *, types=None,
  health=None) -> [(member_dir, Fact)]`` -- the facts of all of a person's 1:1 rooms (``MemberSummary.member_dirs``) merged and
  sorted by ``(ts, id)``; each fact is tagged with its room's ``member_dir``
  (relative POSIX string) so ``load_texts`` can be called per room.
- ``load_texts(sdir, mdir, ids=None, *, health=None) -> {id: text}`` -- one
  read of ``messages.json`` for the message text, which the table does not
  store.

Failed against empty: a failed fact query reads as ``[]``, a room whose
index could not be built reads as ``[]``, a stale index
(``MemberIndex.cache_stale``) still answers from the table and an unreadable
``messages.json`` reads as ``{}``, each logged; the views use that as is. Each
such room read is counted per reason (:data:`FACTS_READ_FAILED`,
:data:`ROOM_OUT_OF_REACH`, :data:`INDEX_FOLDER_UNAVAILABLE` (the index
database's folder could not be made), :data:`INDEX_STALE`,
:data:`TEXTS_UNREADABLE`; a
person whose start is not settled yet counts :data:`START_UNSETTLED`, see
:func:`get_person_facts`) in a :class:`ReadHealth`, so a cache never
remembers the answer; what the read returns is the same. A room without an
index counts only when a file it needs could not be reached
(:data:`ROOM_OUT_OF_REACH`: for a listed room, its ``messages.json`` left
after the listing, or missing at the listing while the index holds the room,
which may heal; a room out of reach for a while counts :data:`ROOM_HELD_OUT`
beside it); a ``messages.json`` that was read and
could not be built is an empty room and counts nothing, since the same bytes
fail the same way (:func:`_fresh_index`). The
health counted in is the ``health=`` the caller passed to ``get_facts`` /
``get_person_facts`` / ``load_texts`` (the recap's caches), else the one of
the view build running in this context (:func:`collecting`, set by
``view_cache.cached_view`` around its build; it reaches worker threads and
tasks started inside the build). A health made inside a build also counts in
that build's, and a build's in the enclosing build's.

Text is deliberately not stored: the cache stays small and the archive stays
the only copy of her words. A feature that needs text (fragments, keyword
matching) calls ``load_texts`` once.
"""

from __future__ import annotations

import asyncio
import contextlib
import contextvars
import functools
import json
import threading
import time
from collections import Counter
from collections.abc import Callable, Iterable, Iterator, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime
from pathlib import Path
from typing import Any

import structlog

from backend.services.memories import index as mi
from backend.services.memories.lexicon import GREETING_BITS
from backend.services.memories.selection import JST, classes_from_mask

logger = structlog.get_logger(__name__)

FACTS_READ_FAILED = "facts_read_failed"
INDEX_STALE = "index_stale"
TEXTS_UNREADABLE = "texts_unreadable"
# a person whose listed start is not the one her rooms' welcome dates give now
START_UNSETTLED = "start_unsettled"
# a scan built from a room listing that was not whole (``index.list_members_checked``)
ROOMS_UNLISTED = "rooms_unlisted"
# a room whose index could not be built because a file it needs could not be
# reached (``MemberIndex.out_of_reach``): for a listed room, its ``messages.json``
# left after the listing, or missing at the listing while the index holds it
ROOM_OUT_OF_REACH = "room_out_of_reach"
# counted beside ROOM_OUT_OF_REACH for a room out of reach that is held out
# (``MemberIndex.held_out``: out of reach on ``index.HOLD_OUT_READS`` reads in
# a row over ``index.HOLD_OUT_SPAN_S``): a group list whose only reads that
# were not whole are held-out rooms may be served without them, never stored
ROOM_HELD_OUT = "room_held_out"
# a room whose index could not be built because the index database's folder
# could not be made (``MemberIndex.index_folder_unavailable``): not the room's
# file, the same effect as ROOM_OUT_OF_REACH
INDEX_FOLDER_UNAVAILABLE = "index_folder_unavailable"
# ``memory_facts_unavailable``'s reason for a room whose ``messages.json`` was
# read and could not be built; not a mark (the same bytes fail the same way)
ROOM_UNBUILDABLE = "room_unbuildable"
# the reasons that mean a room's facts could not be read: an answer built
# without them cannot tell "nothing there" from "not read" (:func:`facts_unread`)
FACTS_UNREAD = (FACTS_READ_FAILED, ROOM_OUT_OF_REACH, INDEX_FOLDER_UNAVAILABLE)


# The health of the view build running in this context (``collecting``), else None.
_BUILD: contextvars.ContextVar[ReadHealth | None] = contextvars.ContextVar(
    "memories_read_health", default=None
)
# Reads of one build run in parallel worker threads and share its counters;
# ``ReadHealth.note`` counts under this lock so no count is lost.
_NOTE_LOCK = threading.Lock()


@dataclass
class ReadHealth:
    """The rooms whose reads were not whole, counted per reason code.

    ``rooms`` maps :data:`FACTS_READ_FAILED` / :data:`ROOM_OUT_OF_REACH` /
    :data:`INDEX_FOLDER_UNAVAILABLE` / :data:`INDEX_STALE` /
    :data:`TEXTS_UNREADABLE` to the number of room
    reads that hit it, :data:`ROOM_HELD_OUT` to the number of those out of
    reach whose room was held out,
    :data:`START_UNSETTLED` to the number of person reads whose listed start
    is not the one her welcome dates give, :data:`ROOMS_UNLISTED` to the
    number of service-wide scans whose room listing was not whole (counted
    by the recap scans, ``recap``), and the
    codes other readers count through :meth:`note` to their own failed reads:
    ``people.LETTERS_UNREADABLE`` (a room's ``letters.json``) and
    ``subscriptions.UNREADABLE`` (``subscriptions_unreadable``: failed reads
    of ``subscriptions.json``, not rooms). Empty when every read was whole.
    ``parent`` is the health of the view build this one was made in
    (``_BUILD`` at construction); :meth:`note` counts in it too, and so up the
    chain, under ``_NOTE_LOCK``.
    """

    rooms: Counter[str] = field(default_factory=Counter)
    parent: ReadHealth | None = field(
        default_factory=lambda: _BUILD.get(), repr=False, compare=False
    )

    def note(self, reason: str) -> None:
        with _NOTE_LOCK:
            h: ReadHealth | None = self
            while h is not None:
                h.rooms[reason] += 1
                h = h.parent

    @property
    def whole(self) -> bool:
        return not self.rooms


@contextlib.contextmanager
def collecting() -> Iterator[ReadHealth]:
    """The health of one build: every read in this context (worker threads
    and tasks started inside it included) that is given no explicit health
    counts in it, and in the enclosing build's. Unset again on exit, also on
    an exception or a cancellation.

    It sees only reads that inherit this context (tasks and
    ``asyncio.to_thread``): a read in a plain ``threading.Thread`` or a
    ``loop.run_in_executor`` call started inside it is not counted.

    A pending build closed from outside its own context (a coroutine closed
    at shutdown) cannot reset the token: that ``ValueError`` is caught and
    logged ``memories_read_health_reset_skipped`` (debug); the build's own
    context, where the value was set, is not used again.
    """
    health = ReadHealth()
    token = _BUILD.set(health)
    try:
        yield health
    finally:
        try:
            _BUILD.reset(token)
        except ValueError:  # the token belongs to another context
            logger.debug("memories_read_health_reset_skipped", reason="other_context")


def _mark(health: ReadHealth | None, reason: str) -> None:
    """Count ``reason`` in ``health``, else in the build of this context, if any."""
    target = health if health is not None else _BUILD.get()
    if target is not None:
        target.note(reason)


def facts_unread(health: ReadHealth) -> str | None:
    """The first of :data:`FACTS_UNREAD` that ``health`` counted, else ``None``.

    The one test for "a room's facts could not be read": the member recap
    and the poster picker answer 503 on it; the timeline month answers 503
    on it only for a month that was not found (a month found is served);
    the notifier keeps the day's On This Day owed on it when no moment was
    found.
    """
    return next((r for r in FACTS_UNREAD if health.rooms[r]), None)


def note_failed_read(reason: str) -> None:
    """Count a failed read (``reason``, a code) in the build of this context, if any.

    For readers outside this module whose failure must keep a view build
    from being stored (``view_cache.cached_view``), e.g. an unreadable
    ``subscriptions.json``.
    """
    _mark(None, reason)


@dataclass(frozen=True)
class Fact:
    """One ``message_facts`` row."""

    id: int
    ts: datetime  # aware UTC
    jst_date: date
    hour: int
    minute: int
    type: str
    is_promo: bool
    has_nickname: bool
    greeting_mask: int
    chars: int
    importance: int | None
    photo_score: int | None
    burst_id: int | None
    caption_id: int | None
    favorited: bool
    media_file: str | None
    duration_s: float | None
    is_welcome: bool = False
    is_qa: bool = False

    @property
    def jst(self) -> datetime:
        return self.ts.astimezone(JST)

    @property
    def greetings(self) -> frozenset[str]:
        return classes_from_mask(self.greeting_mask)

    def has_greeting(self, name: str) -> bool:
        return bool(self.greeting_mask & GREETING_BITS[name])


def _row_to_fact(row: tuple) -> Fact:
    (
        mid,
        ts,
        jst_date,
        hour,
        minute,
        type_,
        promo,
        nick,
        mask,
        chars,
        imp,
        photo,
        burst,
        caption,
        fav,
        media,
        duration,
        welcome,
        qa,
    ) = row
    return Fact(
        id=mid,
        # ``ts_utc`` is always ``YYYY-MM-DDTHH:MM:SSZ`` (``index._utc_iso``);
        # fromisoformat reads it as aware UTC, ~50x faster than strptime.
        ts=datetime.fromisoformat(ts),
        jst_date=date.fromisoformat(jst_date),
        hour=hour,
        minute=minute,
        type=type_,
        is_promo=bool(promo),
        has_nickname=bool(nick),
        greeting_mask=mask,
        chars=chars,
        importance=imp,
        photo_score=photo,
        burst_id=burst,
        caption_id=caption,
        favorited=bool(fav),
        media_file=media,
        duration_s=duration,
        is_welcome=bool(welcome),
        is_qa=bool(qa),
    )


_SELECT = f"SELECT {', '.join(mi.FACT_COLUMNS)} FROM message_facts"


def _range_query(
    service_data_dir: Path,
    member_dir: Path,
    start: date | None = None,
    end: date | None = None,
    *,
    types: Iterable[str] | None = None,
    include_promo: bool = True,
    until: datetime | None = None,
) -> tuple[str, list[object]]:
    """SQL + args of :func:`facts_in_range`."""
    where = ["service_dir=?", "member_dir=?"]
    args: list[object] = [str(service_data_dir), mi._rel(service_data_dir, member_dir)]
    if start is not None:
        where.append("jst_date>=?")
        args.append(start.isoformat())
    if end is not None:
        where.append("jst_date<=?")
        args.append(end.isoformat())
    if types is not None:
        type_list = sorted(set(types))
        where.append(f"type IN ({','.join('?' * len(type_list))})")
        args.extend(type_list)
    if not include_promo:
        where.append("is_promo=0")
    if until is not None:
        where.append("ts_utc<=?")
        args.append(mi._utc_iso(until))
    return f"{_SELECT} WHERE {' AND '.join(where)} ORDER BY ts_utc, id", args


def facts_in_range(
    service_data_dir: Path,
    member_dir: Path,
    start: date | None = None,
    end: date | None = None,
    *,
    types: Iterable[str] | None = None,
    include_promo: bool = True,
    until: datetime | None = None,
) -> list[Fact]:
    """Facts with ``start <= jst_date <= end`` (and ``ts <= until``). Blocking.

    Reads the cache as is; use :func:`get_facts` to rebuild a stale index first.
    """
    sql, args = _range_query(
        service_data_dir,
        member_dir,
        start,
        end,
        types=types,
        include_promo=include_promo,
        until=until,
    )
    with mi.row_reads(), contextlib.closing(mi._connect()) as c:
        rows = c.execute(sql, args).fetchall()
    return [_row_to_fact(r) for r in rows]


def facts_for_date(service_data_dir: Path, member_dir: Path, day: date) -> list[Fact]:
    """All facts on one JST date. Blocking."""
    return facts_in_range(service_data_dir, member_dir, day, day)


def _month_day_query(
    service_data_dir: Path, member_dir: Path, month_day: str
) -> tuple[str, list[object]]:
    """SQL + args of :func:`facts_on_month_day`."""
    sql = (
        f"{_SELECT} WHERE service_dir=? AND member_dir=? AND substr(jst_date, 6)=? "
        "ORDER BY ts_utc, id"
    )
    return sql, [
        str(service_data_dir),
        mi._rel(service_data_dir, member_dir),
        month_day,
    ]


def facts_on_month_day(
    service_data_dir: Path, member_dir: Path, month_day: str
) -> list[Fact]:
    """Facts whose JST date is ``MM-DD`` in any year, by ``(ts, id)``. Blocking."""
    sql, args = _month_day_query(service_data_dir, member_dir, month_day)
    with mi.row_reads(), contextlib.closing(mi._connect()) as c:
        rows = c.execute(sql, args).fetchall()
    return [_row_to_fact(r) for r in rows]


MINUTES_PER_DAY = 24 * 60


def _clock_query(
    service_data_dir: Path, member_dir: Path, start: int, end: int
) -> tuple[str, list[object]]:
    """SQL + args for one non-wrapping clock range ``start <= end``.

    The ``hour BETWEEN`` bound lets SQLite seek the clock index; the exact
    minute filter runs on the few rows of those hours.
    """
    sql = (
        f"{_SELECT} WHERE service_dir=? AND member_dir=? AND hour BETWEEN ? AND ? "
        "AND (hour*60+minute) BETWEEN ? AND ? ORDER BY ts_utc, id"
    )
    args: list[object] = [
        str(service_data_dir),
        mi._rel(service_data_dir, member_dir),
        start // 60,
        end // 60,
        start,
        end,
    ]
    return sql, args


def _clock_ranges(start_minute: int, end_minute: int) -> list[tuple[int, int]]:
    """One or (across midnight) two non-wrapping ranges; ``ValueError`` if invalid."""
    for minute in (start_minute, end_minute):
        if not 0 <= minute < MINUTES_PER_DAY:
            raise ValueError("minute must be 0..1439")
    if start_minute <= end_minute:
        return [(start_minute, end_minute)]
    return [(start_minute, MINUTES_PER_DAY - 1), (0, end_minute)]


def _clock_facts(
    c: Any,
    service_data_dir: Path,
    member_dir: Path,
    ranges: list[tuple[int, int]],
) -> list[Fact]:
    rows: list[tuple] = []
    for start, end in ranges:
        sql, args = _clock_query(service_data_dir, member_dir, start, end)
        rows.extend(c.execute(sql, args).fetchall())
    facts = [_row_to_fact(r) for r in rows]
    if len(ranges) > 1:
        facts.sort(key=lambda f: (f.ts, f.id))
    return facts


def facts_at_clock(
    service_data_dir: Path, member_dir: Path, start_minute: int, end_minute: int
) -> list[Fact]:
    """Facts at a JST time of day in ``[start_minute, end_minute]``. Blocking.

    Minutes of the day (0..1439); ``start_minute > end_minute`` wraps
    midnight. Sorted by ``(ts, id)``. ``ValueError`` for an out-of-range minute.
    """
    ranges = _clock_ranges(start_minute, end_minute)
    with mi.row_reads(), contextlib.closing(mi._connect()) as c:
        return _clock_facts(c, service_data_dir, member_dir, ranges)


def facts_at_clock_rooms(
    service_data_dir: Path,
    member_dirs: Sequence[Path],
    start_minute: int,
    end_minute: int,
) -> dict[Path, list[Fact]]:
    """:func:`facts_at_clock` for several rooms over one connection. Blocking."""
    ranges = _clock_ranges(start_minute, end_minute)
    with mi.row_reads(), contextlib.closing(mi._connect()) as c:
        return {d: _clock_facts(c, service_data_dir, d, ranges) for d in member_dirs}


async def _fresh_index(
    service_data_dir: Path, member_dir: Path, health: ReadHealth | None = None
) -> mi.MemberIndex | None:
    """The room's index after the freshness check, or ``None`` when unavailable.

    Unavailable is an index without a hash (``memory_index_failed`` logged
    by the index); it logs ``memory_facts_unavailable`` with a ``reason``.
    When a file it needs could not be reached (``MemberIndex.out_of_reach``)
    the reason is :data:`ROOM_OUT_OF_REACH`, a warning, and it counts as
    :data:`ROOM_OUT_OF_REACH` in ``health``, else in this context's build
    (:func:`_mark`), so nothing built from the read is stored; a room held
    out (``MemberIndex.held_out``) counts :data:`ROOM_HELD_OUT` as well, and
    its line carries ``held_out=True``. When it is the index database's
    folder that could not be made (``MemberIndex.index_folder_unavailable``)
    the reason and the count are :data:`INDEX_FOLDER_UNAVAILABLE` instead,
    with the same effect. Any other
    index without a hash (the file was read and could not be built) logs
    :data:`ROOM_UNBUILDABLE` (info) and counts nothing. A stale index (its
    rows could not be written) is still returned; it counts as
    :data:`INDEX_STALE` in the same way.
    """
    idx = await mi.get_member_index(service_data_dir, member_dir)
    if not idx.data_hash:
        if idx.index_folder_unavailable:
            logger.warning(
                "memory_facts_unavailable",
                member_id=idx.member_id,
                reason=INDEX_FOLDER_UNAVAILABLE,
            )
            _mark(health, INDEX_FOLDER_UNAVAILABLE)
        elif idx.out_of_reach:
            logger.warning(
                "memory_facts_unavailable",
                member_id=idx.member_id,
                reason=ROOM_OUT_OF_REACH,
                **({"held_out": True} if idx.held_out else {}),
            )
            _mark(health, ROOM_OUT_OF_REACH)
            if idx.held_out:
                _mark(health, ROOM_HELD_OUT)
        else:
            logger.info(
                "memory_facts_unavailable",
                member_id=idx.member_id,
                reason=ROOM_UNBUILDABLE,
            )
        return None
    if idx.cache_stale:
        logger.warning("memory_facts_stale", member_id=idx.member_id)
        _mark(health, INDEX_STALE)
    return idx


async def _read(
    idx: mi.MemberIndex,
    fn: Callable[..., list[Fact]],
    *args: Any,
    health: ReadHealth | None = None,
    **kwargs: Any,
) -> list[Fact]:
    """Run a blocking fact query in a worker; ``[]`` (logged) when it fails.

    A failure counts as :data:`FACTS_READ_FAILED` in ``health``, else in this
    context's build (:func:`_mark`).
    """
    try:
        facts = await asyncio.to_thread(fn, *args, **kwargs)
    except Exception as e:  # noqa: BLE001 - a cache read must never raise
        logger.warning(
            "memory_facts_read_failed",
            member_id=idx.member_id,
            error_type=type(e).__name__,
        )
        _mark(health, FACTS_READ_FAILED)
        return []
    logger.debug("memory_facts_read", member_id=idx.member_id, count=len(facts))
    return facts


async def get_facts(
    service_data_dir: Path,
    member_dir: Path,
    start: date | None = None,
    end: date | None = None,
    *,
    types: Iterable[str] | None = None,
    include_promo: bool = True,
    until: datetime | None = None,
    health: ReadHealth | None = None,
) -> list[Fact]:
    """Fresh facts for one room: rebuilds the index when stale, then queries.

    ``health`` counts a stale index or a failed query (see the module
    docstring); the result is the same with or without it.
    """
    idx = await _fresh_index(service_data_dir, member_dir, health)
    if idx is None:
        return []
    type_list = list(types) if types is not None else None
    return await _read(
        idx,
        facts_in_range,
        service_data_dir,
        member_dir,
        start,
        end,
        health=health,
        types=type_list,
        include_promo=include_promo,
        until=until,
    )


async def get_facts_on(
    service_data_dir: Path,
    member_dir: Path,
    *,
    day: date | None = None,
    month_day: str | None = None,
) -> list[Fact]:
    """Fresh facts of one room on one JST ``day`` or on ``month_day`` in every year.

    Exactly one of ``day`` / ``month_day`` (``MM-DD``) must be given, else
    ``ValueError``. ``[]`` when the index is unavailable or the read fails.
    It takes no ``health``: what :func:`_fresh_index` counts (a room out of
    reach, an index folder that cannot be made, a stale index) and a failed
    read (:data:`FACTS_READ_FAILED`, by :func:`_read`) count in the build
    of this context (:func:`_mark`; :func:`collecting`), if there is one.
    """
    if (day is None) == (month_day is None):
        raise ValueError("pass exactly one of day or month_day")
    idx = await _fresh_index(service_data_dir, member_dir)
    if idx is None:
        return []
    if day is not None:
        return await _read(idx, facts_for_date, service_data_dir, member_dir, day)
    return await _read(idx, facts_on_month_day, service_data_dir, member_dir, month_day)


@dataclass(frozen=True)
class _RoomRead:
    """One current room's part of :func:`_current_rooms_facts`.

    ``error_type`` is the exception type of a failed read (``facts`` is then
    empty), else ``None``.
    """

    member_id: str
    facts: list[Fact]
    error_type: str | None = None


def _current_rooms_facts(
    service_data_dir: Path,
    member_dirs: Sequence[Path],
    query: Callable[[Path, Path], tuple[str, list[object]]],
) -> list[_RoomRead | None]:
    """Per room, the facts of its ``query`` when its index is current, else ``None``. Blocking.

    One connection: ``index.current_indexes`` checks every room, then the
    current ones are read under one ``index.row_reads()``, each with the SQL
    + args ``query(service_data_dir, member_dir)`` gives. A room whose read
    fails gives its error type and no facts; the other rooms keep theirs.
    Raises when the connection cannot be opened.
    """
    out: list[_RoomRead | None] = [None] * len(member_dirs)
    with contextlib.closing(mi._connect()) as c:
        current = mi.current_indexes(c, service_data_dir, member_dirs)
        if not any(idx is not None for idx in current):
            return out
        with mi.row_reads():
            for n, (d, idx) in enumerate(zip(member_dirs, current)):
                if idx is None:
                    continue
                try:
                    sql, args = query(service_data_dir, d)
                    facts = [_row_to_fact(r) for r in c.execute(sql, args).fetchall()]
                except Exception as e:  # noqa: BLE001 - one room's failed read
                    out[n] = _RoomRead(idx.member_id, [], type(e).__name__)
                else:
                    out[n] = _RoomRead(idx.member_id, facts)
    return out


async def get_rooms_facts_on(
    service_data_dir: Path,
    member_dirs: Sequence[Path],
    *,
    day: date | None = None,
    month_day: str | None = None,
) -> list[list[Fact]]:
    """:func:`get_facts_on` of several rooms: one list per room, in the order given.

    The rooms whose index is current are checked and read in one worker hop
    over one connection (:func:`_current_rooms_facts`), whatever their
    number, each with the query of its single-room read
    (:func:`facts_for_date` for ``day``, :func:`facts_on_month_day` for
    ``month_day``). Every other room (new data, no stored index, files that
    cannot be read) is then read by :func:`get_facts_on`, which builds it or
    serves its stored index while a sync writes, and counts a room out of
    reach as :data:`ROOM_OUT_OF_REACH` (:func:`_fresh_index`); so is every
    room when the hop fails (``memory_facts_batch_failed``, ``error_type``).
    A current room whose read fails gives ``[]``, logs
    ``memory_facts_read_failed`` and counts as :data:`FACTS_READ_FAILED` in
    this context's build
    (:func:`_mark`), as a single-room read does. Logs one
    ``memory_facts_rooms`` (``rooms``; ``fresh``: read in the hop;
    ``fallback``: read one at a time; ``failed`` and ``count``: failed reads
    and facts of the hop). ``ValueError`` unless exactly one of ``day`` /
    ``month_day`` is given.
    """
    query: Callable[[Path, Path], tuple[str, list[object]]]
    if day is not None and month_day is None:
        query = functools.partial(_range_query, start=day, end=day)
    elif month_day is not None and day is None:
        query = functools.partial(_month_day_query, month_day=month_day)
    else:
        raise ValueError("pass exactly one of day or month_day")
    if not member_dirs:
        return []
    try:
        reads = await asyncio.to_thread(
            _current_rooms_facts, service_data_dir, member_dirs, query
        )
    except Exception as e:  # noqa: BLE001 - a cache read must never raise
        logger.warning("memory_facts_batch_failed", error_type=type(e).__name__)
        reads = [None] * len(member_dirs)
    out: list[list[Fact]] = []
    fresh = failed = count = 0
    for d, read in zip(member_dirs, reads):
        if read is None:
            out.append(
                await get_facts_on(service_data_dir, d, day=day, month_day=month_day)
            )
            continue
        fresh += 1
        if read.error_type is not None:
            failed += 1
            logger.warning(
                "memory_facts_read_failed",
                member_id=read.member_id,
                error_type=read.error_type,
            )
            _mark(None, FACTS_READ_FAILED)
        count += len(read.facts)
        out.append(read.facts)
    logger.info(
        "memory_facts_rooms",
        rooms=len(out),
        fresh=fresh,
        fallback=len(out) - fresh,
        failed=failed,
        count=count,
    )
    return out


async def get_facts_at_clock(
    service_data_dir: Path, member_dir: Path, start_minute: int, end_minute: int
) -> list[Fact]:
    """Fresh facts of one room at a JST time of day (see :func:`facts_at_clock`).

    ``[]`` when the index is unavailable or the read fails.
    """
    idx = await _fresh_index(service_data_dir, member_dir)
    if idx is None:
        return []
    return await _read(
        idx, facts_at_clock, service_data_dir, member_dir, start_minute, end_minute
    )


# (index db, service dir, room) -> (messages.json (mtime_ns, size), checked at)
_clock_fresh: dict[tuple[str, str, str], tuple[tuple[int, int], float]] = {}
CLOCK_FRESH_TTL_S = 600.0
_CLOCK_FRESH_MAX = 4096


def _messages_sigs(member_dirs: Sequence[Path]) -> list[tuple[int, int] | None]:
    """``(mtime_ns, size)`` of each room's ``messages.json``; ``None`` if unreadable."""
    out: list[tuple[int, int] | None] = []
    for d in member_dirs:
        try:
            st = (d / "messages.json").stat()
        except OSError:
            out.append(None)
        else:
            out.append((st.st_mtime_ns, st.st_size))
    return out


async def get_rooms_facts_at_clock(
    service_data_dir: Path,
    member_dirs: Sequence[Path],
    start_minute: int,
    end_minute: int,
) -> dict[Path, list[Fact]]:
    """Fresh clock facts of several rooms (同じ時刻's per-minute read).

    Like :func:`get_facts_at_clock` per room, but cheap enough to run every
    minute: a room whose ``messages.json`` size + mtime are unchanged since
    its last successful freshness check (within :data:`CLOCK_FRESH_TTL_S`)
    skips the check, and every room is then read over one connection. The
    rows of a clock query depend only on ``messages.json`` and the derivation
    rules (fixed per process), so an unchanged file means unchanged rows.
    Rooms whose index is unavailable are left out; one whose files could
    not be reached counts as :data:`ROOM_OUT_OF_REACH` in this context's
    build (:func:`_fresh_index`). ``{}`` (logged) when the
    read fails (each room counts as :data:`FACTS_READ_FAILED` in this
    context's build, :func:`_mark`). ``ValueError`` for an out-of-range minute.
    """
    _clock_ranges(start_minute, end_minute)  # validate before any I/O
    sigs = await asyncio.to_thread(_messages_sigs, member_dirs)
    db = str(mi._known_path() or mi._path())  # the path without a folder check
    now = time.monotonic()
    ready: list[Path] = []
    checked = 0
    for d, sig in zip(member_dirs, sigs):
        key = (db, str(service_data_dir), str(d))
        seen = _clock_fresh.get(key)
        if sig is not None and seen is not None and seen[0] == sig:
            if now - seen[1] < CLOCK_FRESH_TTL_S:
                ready.append(d)
                continue
        checked += 1
        idx = await _fresh_index(service_data_dir, d)
        if idx is None:
            _clock_fresh.pop(key, None)
            continue
        if sig is not None and not idx.cache_stale:
            if len(_clock_fresh) >= _CLOCK_FRESH_MAX:
                _clock_fresh.clear()
            _clock_fresh[key] = (sig, now)
        ready.append(d)
    try:
        out = await asyncio.to_thread(
            facts_at_clock_rooms, service_data_dir, ready, start_minute, end_minute
        )
    except Exception as e:  # noqa: BLE001 - a cache read must never raise
        logger.warning(
            "memory_facts_read_failed", rooms=len(ready), error_type=type(e).__name__
        )
        for _ in ready:
            _mark(None, FACTS_READ_FAILED)
        return {}
    logger.debug(
        "memory_facts_read",
        rooms=len(ready),
        checked=checked,
        count=sum(len(v) for v in out.values()),
    )
    return out


async def get_person_facts(
    service_data_dir: Path,
    summary: mi.MemberSummary,
    start: date | None = None,
    end: date | None = None,
    *,
    types: Iterable[str] | None = None,
    health: ReadHealth | None = None,
) -> list[tuple[str, Fact]]:
    """Facts of every 1:1 room of one person, ``(member_dir, fact)``, by ``(ts, id)``.

    ``member_dir`` is the relative POSIX string from ``summary.member_dirs``;
    resolve it with ``service_data_dir / member_dir`` for :func:`load_texts`.
    The memory index is per room, so the key of a fact is ``(member_dir, id)``.
    The ids themselves are unique per service: the official API addresses a
    message by id alone (pysaka ``/messages/{id}/favorite``) and the chat's
    favourite toggle sends only ``(service, id)``, so a per-service lookup
    by id (e.g. ``app_state.favorited_at``) is valid.
    The rows are read and sorted off the event loop. ``start`` / ``end`` /
    ``types`` narrow the query as in :func:`get_facts` (a view that needs one
    month or only media reads only those rows). ``health`` counts each room
    whose index was stale, whose query failed or whose files could not be
    reached (see the module docstring),
    and :data:`START_UNSETTLED` once when her welcome dates give a start and
    ``summary.subscription_start`` is not it
    (``memory_facts_start_unsettled``). The dates are those of her fresh
    indexes, and for a room that gave no index now its stored row's date (the
    one the listing read); the start is :func:`index.earliest_welcome` of
    them, the listing's own rule. So the mark means the listing saw other
    dates than this read: usually a room of hers had no row yet when she was
    listed (a sync was writing it); also when a rebuild changed a room's
    welcome date after the listing, when the listing's own read of the
    stored rows failed, or when a listing's build of her room was cancelled:
    the room is then remembered as tried while its worker thread still
    writes the row (``index.list_members_checked``). A view built from it is served and not
    stored. When the stored dates cannot be read here there is no mark.
    """
    tagged: list[tuple[str, Fact]] = []
    welcomes: dict[str, str] = {}
    unbuilt: list[str] = []
    type_list = list(types) if types is not None else None
    for rel in summary.member_dirs:
        member_dir = service_data_dir / rel
        idx = await _fresh_index(service_data_dir, member_dir, health)
        if idx is None:
            unbuilt.append(rel)
            continue
        if idx.welcome_date:
            welcomes[rel] = idx.welcome_date
        facts = await _read(
            idx,
            facts_in_range,
            service_data_dir,
            member_dir,
            start,
            end,
            health=health,
            types=type_list,
        )
        tagged.extend((rel, f) for f in facts)
    if await _start_unsettled(service_data_dir, summary, welcomes, unbuilt):
        logger.info("memory_facts_start_unsettled", member_id=_member_id(summary))
        _mark(health, START_UNSETTLED)
    return await asyncio.to_thread(_sorted_tagged, tagged)


async def _start_unsettled(
    service_data_dir: Path,
    summary: mi.MemberSummary,
    welcomes: dict[str, str],
    unbuilt: list[str],
) -> bool:
    """Whether her welcome dates give a start other than the listed one.

    ``welcomes`` holds the dates of her fresh indexes; the rooms in
    ``unbuilt`` gave no index now and count with their stored row's date
    (one small read, only when there are such rooms). False when that read
    fails or no date is known."""
    if unbuilt:
        stored = await asyncio.to_thread(
            mi.stored_welcome_dates, service_data_dir, unbuilt
        )
        if stored is None:
            return False
        welcomes = {**welcomes, **stored}
    start = mi.earliest_welcome(summary.member_dirs, welcomes)
    return start is not None and summary.subscription_start != start


def _member_id(summary: mi.MemberSummary) -> str | None:
    return summary.member_ids[0] if summary.member_ids else None


def _sorted_tagged(tagged: list[tuple[str, Fact]]) -> list[tuple[str, Fact]]:
    """Sort by ``(ts, id, member_dir)``. Blocking; run in a worker thread."""
    tagged.sort(key=lambda t: (t[1].ts, t[1].id, t[0]))
    return tagged


# --- pure helpers -----------------------------------------------------------


def select(
    facts: Iterable[Fact],
    *,
    types: Iterable[str] | None = None,
    include_promo: bool = False,
    include_welcome: bool = False,
    nickname: bool | None = None,
    greeting: str | None = None,
    favorited: bool | None = None,
    hours: Iterable[int] | None = None,
    start: date | None = None,
    end: date | None = None,
) -> list[Fact]:
    """Filter a fact list.

    Promo is EXCLUDED unless ``include_promo``; the subscription welcome is
    EXCLUDED unless ``include_welcome`` (it is never her words).
    """
    type_set = set(types) if types is not None else None
    hour_set = set(hours) if hours is not None else None
    bit = GREETING_BITS[greeting] if greeting is not None else 0
    out = []
    for f in facts:
        if f.is_promo and not include_promo:
            continue
        if f.is_welcome and not include_welcome:
            continue
        if type_set is not None and f.type not in type_set:
            continue
        if nickname is not None and f.has_nickname != nickname:
            continue
        if bit and not f.greeting_mask & bit:
            continue
        if favorited is not None and f.favorited != favorited:
            continue
        if hour_set is not None and f.hour not in hour_set:
            continue
        if start is not None and f.jst_date < start:
            continue
        if end is not None and f.jst_date > end:
            continue
        out.append(f)
    return out


def on_date(facts: Iterable[Fact], day: date) -> list[Fact]:
    """Facts on one JST date (promo included)."""
    return [f for f in facts if f.jst_date == day]


def first_last(
    facts: Iterable[Fact],
    *,
    types: Iterable[str] | None = None,
    include_promo: bool = False,
) -> tuple[Fact | None, Fact | None]:
    """First and last fact after :func:`select` filtering (input must be sorted).

    The subscription welcome is never first or last.
    """
    picked = select(facts, types=types, include_promo=include_promo)
    return (picked[0], picked[-1]) if picked else (None, None)


# 元旦 midnight: 1/1 JST, 00:00 up to (not including) this minute.
NEW_YEAR_MIDNIGHT_MINUTES = 30


MORNING_HOURS = range(4, 12)


def message_kind(f: Fact) -> str | None:
    """The kind 初見と今 pairs and 歷年同一天 joins on (one rule for both).

    ``photo`` (a picture), ``video``, ``voice``; for a text that is not a
    Q&A post (``Fact.is_qa``): ``ohayo`` (おはよう sent 04:00-11:59 JST, so a
    quoted おはよう at night is not a morning greeting), else ``oyasumi`` (a
    text with おやすみ); otherwise ``None``.
    """
    if f.type == "picture":
        return "photo"
    if f.type in ("video", "voice"):
        return f.type
    if f.type != "text" or f.is_qa:
        return None
    if f.has_greeting("ohayo") and f.hour in MORNING_HOURS:
        return "ohayo"
    return "oyasumi" if f.has_greeting("oyasumi") else None


def is_new_year_midnight(f: Fact) -> bool:
    """Sent on January 1 (JST) before 00:30: the 元旦 message of the recap's
    S01 and the binder's ``special.newyear``."""
    return (
        (f.jst_date.month, f.jst_date.day) == (1, 1)
        and f.hour == 0
        and f.minute < NEW_YEAR_MIDNIGHT_MINUTES
    )


def by_year(facts: Iterable[Fact]) -> dict[int, list[Fact]]:
    """Facts grouped by JST year, order kept."""
    out: dict[int, list[Fact]] = {}
    for f in facts:
        out.setdefault(f.jst_date.year, []).append(f)
    return out


def bursts(facts: Iterable[Fact]) -> dict[int, list[Fact]]:
    """``burst_id -> items`` (promo included; filter with ``is_promo``)."""
    out: dict[int, list[Fact]] = {}
    for f in facts:
        if f.burst_id is not None:
            out.setdefault(f.burst_id, []).append(f)
    return out


def voice_durations(
    facts: Iterable[Fact], *, min_seconds: float = 0.0
) -> list[tuple[Fact, float]]:
    """``(voice fact, seconds)`` for voices with a known duration >= ``min_seconds``."""
    return [
        (f, f.duration_s)
        for f in facts
        if f.type == "voice"
        and f.duration_s is not None
        and f.duration_s >= min_seconds
    ]


@dataclass(frozen=True)
class Aggregate:
    """Counts over a fact list. ``nonpromo_*`` / ``hour_hist`` / greetings exclude promo.

    The subscription welcome counts as a message (``total``, ``counts``,
    ``nonpromo_counts``, ``hour_hist``) but never as her words: it is left out
    of ``nickname_count``, ``greeting_counts``, ``first`` and ``last``.
    """

    total: int = 0
    counts: dict[str, int] = field(default_factory=dict)  # type -> all
    nonpromo_counts: dict[str, int] = field(default_factory=dict)
    hour_hist: list[int] = field(default_factory=lambda: [0] * 24)
    nickname_count: int = 0  # promo included, like MemberIndex.nickname_count
    greeting_counts: dict[str, int] = field(default_factory=dict)  # multi-label
    favorites: int = 0
    voice_count: int = 0
    voice_seconds: float = 0.0
    media_in_bursts: int = 0  # non-promo picture/video inside a burst
    active_days: int = 0
    first: Fact | None = None  # first non-promo, non-welcome
    last: Fact | None = None  # last non-promo, non-welcome

    @property
    def nonpromo_total(self) -> int:
        return sum(self.nonpromo_counts.values())


def aggregate(facts: Iterable[Fact]) -> Aggregate:
    """One pass over ``facts`` (sorted) -> :class:`Aggregate`."""
    counts: Counter[str] = Counter()
    nonpromo: Counter[str] = Counter()
    greetings: Counter[str] = Counter()
    hist = [0] * 24
    days: set[date] = set()
    total = nick = favs = voices = in_bursts = 0
    seconds = 0.0
    first: Fact | None = None
    last: Fact | None = None
    for f in facts:
        total += 1
        counts[f.type] += 1
        days.add(f.jst_date)
        nick += f.has_nickname and not f.is_welcome
        favs += f.favorited
        if f.type == "voice":
            voices += 1
            seconds += f.duration_s or 0.0
        if f.is_promo:
            continue
        nonpromo[f.type] += 1
        hist[f.hour] += 1
        if f.burst_id is not None and f.type in ("picture", "video"):
            in_bursts += 1
        if f.is_welcome:
            continue
        greetings.update(classes_from_mask(f.greeting_mask))
        if first is None:
            first = f
        last = f
    return Aggregate(
        total=total,
        counts=dict(counts),
        nonpromo_counts=dict(nonpromo),
        hour_hist=hist,
        nickname_count=nick,
        greeting_counts=dict(greetings),
        favorites=favs,
        voice_count=voices,
        voice_seconds=round(seconds, 3),
        media_in_bursts=in_bursts,
        active_days=len(days),
        first=first,
        last=last,
    )


def year_aggregates(facts: Iterable[Fact]) -> dict[int, Aggregate]:
    """:func:`aggregate` per JST year."""
    return {y: aggregate(fs) for y, fs in by_year(facts).items()}


def load_texts(
    service_data_dir: Path,
    member_dir: Path,
    ids: Iterable[int] | None = None,
    *,
    health: ReadHealth | None = None,
) -> dict[int, str]:
    """``{id: content}`` from one read of ``messages.json``. Blocking.

    ``ids`` limits the result; ``None`` returns every message's text. A
    missing or unreadable file yields ``{}`` (``memory_texts_unreadable``,
    with the room's ``member_id``) and counts as :data:`TEXTS_UNREADABLE` in
    ``health``, else in this context's build (:func:`_mark`).
    """
    wanted = set(ids) if ids is not None else None
    path = member_dir / "messages.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        out: dict[int, str] = {}
        for m in data["messages"]:
            try:
                mid = int(m["id"])
            except (KeyError, TypeError, ValueError):
                continue
            if wanted is None or mid in wanted:
                out[mid] = str(m.get("content") or "")
    except (OSError, ValueError, KeyError, TypeError) as e:
        logger.warning(
            "memory_texts_unreadable",
            member_id=mi._leading_id(member_dir.name),
            error_type=type(e).__name__,
        )
        _mark(health, TEXTS_UNREADABLE)
        return {}
    return out
