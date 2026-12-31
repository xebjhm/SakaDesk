"""Year recap: window, tiers, phase, cache, payload v8, overview, years (spec §4, §9).

Turns one person's message facts (:func:`facts.get_person_facts`, every 1:1
room merged) into the JSON payload the recap API serves.

Per member (:func:`build_member_recap`, payload ``version`` 8):

- ``phase`` is ``final`` from Jan 1 00:00 JST of ``Y + 1``, else ``partial``.
- The facts window runs from Jan 1 00:00 JST of ``Y`` to ``min(now, Dec 31
  23:59:59)`` and is *not* cut by the subscription start
  (:func:`recap_inputs.facts_window`). ``tier`` = :func:`tier_for` on its
  non-promo facts, the subscription welcome included
  (:func:`recap_inputs.window_items`): full >= 150, standard 30-149, short
  10-29, none < 10. The overview, the years shelf and the quiet days use the
  same window and count.
- ``period`` is :func:`recap_period.build_period` on her own (non-welcome)
  messages per JST date, with the streaks and stored starts of her groups
  from ``subscriptions.json``; ``None`` when she has no message in the window.
  Its ``ended`` is the shared decision (``reach.period_ended`` through
  ``recap_inputs.year_period``): graduation and the server's subscription
  state (``sync_metadata.json``, read once per request) correct the
  silence rule, so the payload's ``period.ended``, the months range, the
  year grid and the poster styles all read one value. ``period.open_to`` is
  the year's last day so far (``min(today JST, Dec 31)``): the year grid
  draws a day as yet to come only after it. The cache key's JST date
  (``_data_hash``) changes with it.
- ``full`` and ``standard`` with a period get slides: the archive half
  (:mod:`recap_inputs`: items, texts, the text pass, the photo pool with file
  sizes) feeds :func:`recap_slides.build_slides`, with the service's
  collective quiet days (:func:`_quiet_days`). Fewer than four slides after
  the cover, ``short``, ``none`` or no period give ``slides: []`` and
  ``poster: None``; ``tier`` and ``period`` stay as computed. A ``poster``
  block names the styles it can draw (``styles``), the Title page's ``facts``
  and ``phrase`` and the ``counts`` of the Year map's footnote
  (:func:`recap_slides.poster_block`); it is ``None`` only when no style can
  be drawn.
- ``faces`` (§6.5) comes from :func:`recap_inputs.attach_faces` when the
  slide inputs were built: ``ready``, ``partial`` or ``unavailable``.
  Without slide inputs (a short or none tier, or no period) it is ``ready``
  when faces are on and ``unavailable`` when off. Faces are on while the
  face worker (``faces.worker.active()``) is available. The face modules
  (numpy, the face store, the worker) are imported only inside the face
  steps, so an app whose numpy cannot be imported starts and builds every
  recap with faces off. On a cache miss with a recap tier, the
  member-year's pool jobs (:func:`recap_inputs.face_jobs_for`) are cut to
  those still to do (:func:`recap_inputs.pending_jobs`: no missing file, no
  fresh row) and queued at ``P_RECAP`` before the service's quiet days are
  scanned, so the worker runs during the scan. Then they are awaited for at
  most :data:`FACE_WAIT_S` counted from the request's start (the job list
  and the scan included); with none left nothing is queued and nothing
  awaited. The background pass's build (:func:`prep_member_recap`) queues
  them at ``P_BACKGROUND`` instead and does not await them, so its
  ``faces`` is ``partial`` while one is pending; everything else is the
  page's build. It is logged as ``recap.faces_wait`` (``pool``: the jobs listed,
  the pool's and a chosen photo's outside it; ``jobs`` queued; ``ready``;
  ``waited_ms``, 0 when nothing was awaited). The worker is read again after the wait, so
  one that could not load builds without faces. The fan's chosen photo,
  when it is outside the pool, is one more job of that list
  (:func:`recap_inputs.face_jobs_for`). A failed read of that listing
  (``subscriptions.json`` or a caption's room texts) logs
  ``recap.read_incomplete`` (``scan`` ``face_jobs``) and makes ``faces``
  ``partial`` for that answer, so it is served and not stored, and the next
  request lists the jobs again. Otherwise ``faces`` is ``ready`` when
  no existing pool file, nor the chosen photo outside the pool, lacks a
  fresh row (``recap.build``'s ``faces_missing`` counts the pool,
  ``extra_missing`` the chosen photo), or the worker finished with every
  queued job (a file it could not analyse counts as finished, without
  faces; a job whose result could not be stored, or that was cancelled,
  does not: ``FaceWorker.wait_for``), else ``partial``. A ``partial``
  payload is never cached; nor is one built while a face step failed
  (``recap.faces_failed``: ``stage`` ``token``, ``jobs`` (listing or queueing
  the jobs), ``wait``, ``read`` or ``identity``, ``error_type``; any
  exception): such a build runs without faces, and a recap request never
  fails because of a face step. A build made while the face modules cannot be
  imported (``stage`` ``import``) is a faces-off build and is cached as one:
  the import is tried on every request before the cache is read.
- ``member`` is ``{id, name, avatar_url, graduated}`` (the newest room's
  icon).

At most one member build per (service, person, year) and inputs (the JST
date and the choice row it read) runs at a time (:func:`_guarded_build`, in
process, per event loop): a call made while one with the same inputs is in
flight joins it and takes its payload or its exception. Two builds of one
member-year can run at once when the date or the choice row changed between
their starts. A joiner
builds for itself when the build's caller was cancelled, and when it is the
page joining a background build that left face jobs it did not wait for. The
background pass's call (:func:`prep_member_recap`) also returns a
:class:`PrepOutcome`: ``stored``, ``faces_pending``, ``served_unstored``,
``failed_read`` or ``not_eligible``, with the existing reason code. A
recap row whose write failed is never called ``stored``.

Quiet days (spec §7.3): every member whose tier for ``Y`` is ``full`` or
``standard`` is eligible; one who misses more than six days of her period is
not considered; a missing day counts for her when her next text, at most two
days later, has a cause word (``recap_lexicon.QUIET_CAUSE``: a disaster, an
accident or incident, mourning, or the restraint itself); a day counted by
``recap_period.quiet_threshold(eligible)`` members — ``min(3, eligible)``,
never fewer than two, none with fewer than two eligible — is a collective
quiet day (a day of restraint, 自粛). Computed only on a recap cache miss and
cached in process like the other service-wide scans; one scan per service
and year runs at a time, and texts are read only for the days enough
members share. A cached recap is keyed by her own rooms only, so a change
in the quiet days caused by other members' messages reaches it on the next
JST day (the hash carries the date).

Payloads are cached in the memory-index DB (``recap_cache``), keyed by service,
person (sorted room folders) and year. ``data_hash`` folds ``PAYLOAD_VERSION``,
``RULES_VERSION``, ``recap_lexicon.fingerprint()``, the stat of
``subscriptions.json``, every room's member-index ``data_hash``, ``phase``,
the JST date of ``now`` (a partial recap can change daily) and the faces
token (:func:`_faces_token`: ``faces-off``, or the worker's model id and the
face store's generation), the fan's choice row (``recap_choice.token``:
``-`` without one; a row that cannot be read (a store error or a damaged
row) builds without it, uncached, and logs ``recap.choice_unreadable``) and
her standing with the server (:func:`_standing_token`: graduated,
subscribed now, stated active). The choice row is read once per request
(:func:`_read_choice`) and passed to the job list and the build. The faces
token is read again once the face wait is over and before the build reads
the store, and the payload is stored under the hash it gives: it includes
the recap's own job writes, and a store write during the build makes the
next request miss.

Invalidation rule: a cached recap is served only while its inputs and its
rules are unchanged. New messages or favourites change a room's index hash; a
new subscription sighting changes the stat of ``subscriptions.json``; a new
JST day or phase changes the date and phase; any face-store write or a
change of the faces' model or availability changes the faces token; a
changed word list changes the lexicon fingerprint; a stored or cleared
poster choice changes the choice token; a change in her standing with the
server changes the standing token; a contract change that an older
frontend could not read bumps ``PAYLOAD_VERSION`` (fields added beside the
existing ones, as the ``message_id`` / ``member_path`` of the text pieces,
keep it and reach cached recaps through ``RULES_VERSION``); and any change
to a rule module (thresholds, picks, order) must bump ``RULES_VERSION``, which the ratchet test
``test_memories_recap_rules_version.py`` enforces against a digest of the
sixteen rule modules' sources. Each room's ``letters.json`` is part of the
hash (its stat): the Title page counts the fan's letters.
``transcriptions.json`` is not read and is not part of it. The personal
poster's scan key adds the same stat (``recap_personal``).
The in-process scan caches fold the same two versions.

A read that failed is never remembered as a fact. The recap reads her facts
and texts with a ``facts.ReadHealth``: when a fact query failed, one of her
rooms was out of reach (``facts.ROOM_OUT_OF_REACH``: its ``messages.json``
left after she was listed, or was missing at the listing while the index
held the room), the index database's folder could not be made
(``facts.INDEX_FOLDER_UNAVAILABLE``) or a ``messages.json`` could not be
read for one of her rooms,
:func:`build_member_recap` stores nothing and raises :class:`RecapUnreadable`
(the route answers 503); when a room's index is stale (its rows could not be
written, so the table holds older rows) or a ``letters.json`` of hers
could not be read (``people.LETTERS_UNREADABLE``) the build is returned once
and not stored; and when the quiet-days scan it used was not whole, it takes no
quiet day from that scan and is not stored either
(``quiet_days_incomplete``). A ``subscriptions.json`` that could not be read
(``subscriptions.UNREADABLE``, carried on ``recap_inputs.Subscriptions``) is
counted in the reading build's ``ReadHealth`` (``recap_inputs.note_unreadable``):
the member recap and the picker lists are returned once and not stored.
The in-process scans (the quiet days, the members overview, the years
shelf, the personal poster) answer from what they could read and
store nothing when the room listing they are built from was not whole
(``rooms_unlisted``: the ``messages`` folder away or its listing failed;
such a scan neither reads nor stores a cached answer; a listing that keeps
failing keeps these scans at 503, look for ``memory_members_listed`` with
``reason`` ``scan_failed`` or ``messages_away`` and ``memory_index_scan_failed``,
since a recap from a short listing would claim more than the data proves),
when any of their
room reads was not whole, or when a person's
listed start was not the one her welcome dates give (``start_unsettled``)
(:func:`members_overview_checked`, :func:`recap_years_checked` and
``recap_personal.personal_poster_checked`` say so to their callers; the
routes then answer 503 ``recap_unreadable``, for ``start_unsettled`` as for
``index_stale``, and Retry builds it again; except the years shelf and the
members overview when every read that was not whole is a room held out
(``facts.ROOM_HELD_OUT``): their routes serve them without her, unstored
(``api.memories._held_out_only``)). The years shelf reads no start:
for ``start_unsettled`` alone :func:`recap_years_checked` calls its list
whole, and its route serves it (not stored, so the next request reads
again); with any other reason it is refused as above. Each such build logs
``recap.read_incomplete`` once per
reason (``facts_read_failed`` / ``room_out_of_reach`` / ``room_held_out`` /
``index_folder_unavailable`` / ``index_stale`` / ``texts_unreadable`` /
``start_unsettled`` / ``rooms_unlisted`` / ``letters_unreadable`` /
``subscriptions_unreadable`` / ``quiet_days_incomplete``) with
the number of rooms (of listings for ``rooms_unlisted``) and its
``member_id`` and ``year``, or its ``scan``. A
``ReadHealth`` made while a ``view_cache.cached_view`` build runs also counts
in that build's, so a cached view that used such an answer is not stored
either.

:func:`build_members_overview` (the opening: tiers, oshi, role titles) and
:func:`recap_years` (the shelf of yearbooks) count in the same facts window
as the recap. The overview's ``first`` title goes by her together days
(``recap_inputs.together_of``, the memoir header's N) counted only up to
the last day of the recap's year, not up to today (in the current year: up
to today; ``recap_inputs.year_last_day``); a member whose start is after
that year has no days in it. The subscription start breaks its ties and feeds the star
order's subscription-age tie-break. It is withheld from every member when a
listed member outside the titled tiers (tier ``none``) has a greater
:func:`first_metric` (bounded the same way) than every titled one
(:func:`first_withheld`); the other titles are then given as if ``first``
did not exist. They and the quiet days scan every member, so their
results are cached in process, keyed by every room's member-index
``data_hash``, the people
(rooms, subscription start), the JST date of ``now`` and, for the overview,
the year, the oshi names, the stat of ``subscriptions.json`` and each
person's standing with the server; for the quiet days, the year and the
stat of ``subscriptions.json``.

Logs carry ids, codes, counts and milliseconds only -- never text, names or
paths: ``recap.cache`` (``outcome`` ``hit`` / ``miss`` / ``uncacheable``),
``recap.cache_skipped`` (``reason`` ``faces_partial`` / ``faces_failed``),
``recap.faces_wait``, ``recap.faces_failed`` (``stage`` ``import`` /
``token`` / ``jobs`` / ``wait``, and ``read`` / ``identity`` from
``recap_inputs``, ``error_type``), ``recap.build`` (with the
face counts), ``recap.identity`` (``mode``, ``faces``, ``her``,
``not_her``, and the background's ``bg_faces`` and ``bg_rooms``; with the
slide inputs only), ``recap.built``, ``recap.build_joined`` (``year``,
``origin`` ``page`` / ``prep``, ``flight``: the origin of the build
joined), ``recap.build_retry`` (``origin``, ``reason`` ``owner_cancelled`` /
``faces_pending``), ``recap.build_cancelled`` (``origin``,
``error_type``), ``recap.prep_build`` (``outcome``, ``reason``,
``elapsed_ms``), ``recap.prep_build_failed`` (``error_type``),
``recap.prep_build_cancelled`` (``elapsed_ms``),
``recap.quiet_days`` (``outcome``
``hit`` / ``miss`` / ``uncacheable``), ``recap.overview``,
``recap.overview_cache`` (``outcome`` ``hit`` / ``miss`` / ``uncacheable``,
``listing`` ``own`` / ``caller``: the room listing it made or the one its
caller passed, as the personal poster does; for the slow-request line
of ``request_timing`` the overview names its phases ``list``, ``inputs``,
``key`` and ``view``),
``recap.titles``, ``recap.title_first`` (debug: ``with_days``,
``without_days``, ``top_days_shared``, ``decided_by``, ``withheld``; see
:func:`first_decision`), ``recap.years`` (``outcome`` ``hit`` /
``miss`` / ``uncacheable``), ``recap.choice_unreadable``,
``recap.cache_read_failed``,
``recap.cache_write_failed`` and ``recap.stat_failed`` (``error_type``),
``recap.read_incomplete`` (``reason``, ``rooms``), the choice's
``recap.choice_applied`` / ``recap.choice_stale`` (``part``, ``reason``) /
``recap.choice_skipped`` (``reason``), the picker's ``recap.picker_cache``
(``outcome`` ``hit`` / ``miss`` / ``uncacheable``),
``recap.picker_cache_skipped`` (``reason`` ``faces_failed``),
``recap.picker_skipped`` (``reason`` ``no_period``) and
``recap.picker_built`` (``photos``, ``missing_files``: pictures left out
because their file is missing, ``sentences``, ``elapsed_ms``) (and the
slide modules' ``recap.select`` / ``recap.slide_skipped``).

The poster picker's lists (:func:`build_picker_lists`, spec §8.3): every
picture of her period whose file exists and every sentence the picker
offers, in ``recap_choice``'s orders. Built in a worker thread from the
same inputs as the recap (``recap_inputs.build_inputs`` with
``more_photos``), without a choice, the quiet days or the slides; no face
job is queued and nothing is awaited: the pictures outside the pool get the
faces the store already holds, faced with the pool's identity, and no file
of theirs is opened. A member-year without a period gives empty lists. The
lists are cached in process (:data:`_PICKER_CACHE`, the newest
:data:`PICKER_CACHE_MAX` member-years), keyed by service, person and year
and checked against ``_data_hash`` with the choice token ``-`` (the lists
never depend on the choice row), so a data, rules, day, phase or face-store
change rebuilds them; a build whose rooms lack an index hash, whose face
store cannot be read, whose face step failed or whose room reads were not
whole is not cached (a failed fact or text read, or a room out of reach,
raises :class:`RecapUnreadable`, as for the member recap; a face step
that failed during the build itself logs ``recap.picker_cache_skipped``); a
failed import of the face modules builds, and caches, the lists without
faces. They never touch the recap's own cache.
"""

from __future__ import annotations

import asyncio
import contextlib
import copy
import hashlib
import json
import sqlite3
import time
from collections import Counter, OrderedDict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import date, datetime
from pathlib import Path
from types import MappingProxyType
from typing import TYPE_CHECKING, Any, Literal

import structlog

from backend.services.memories import reach
from backend.services.memories import facts as mf
from backend.services.memories import index as mi
from backend.services.memories import oshi as oshi_mod
from backend.services.memories import people
from backend.services.memories import recap_choice, recap_lexicon, user_store
from backend.services.memories import recap_inputs as ri
from backend.services.memories import request_timing
from backend.services.memories import subscription_state
from backend.services.memories import subscriptions
from backend.services.memories.reach import Standing
from backend.services.memories.recap_inputs import Item
from backend.services.memories.recap_period import (
    quiet_threshold,
    Period,
    collective_quiet_days,
)
from backend.services.memories.recap_slides import build_slides
from backend.services.memories.recap_slides_base import photo_json
from backend.services.memories.recap_text import Line
from backend.services.memories.selection import JST

if TYPE_CHECKING:  # the face modules need numpy: imported where they are used
    from backend.services.memories.faces.worker import FaceJob, FaceWorker
    from backend.services.memories.user_store import RecapChoice

logger = structlog.get_logger(__name__)

PAYLOAD_VERSION = 8  # the contract number served as ``version`` (spec §9)
# Bump when a rule module changes (any of the sixteen recap modules; the
# ratchet test_memories_recap_rules_version.py pins it to their sources).
RULES_VERSION = 37

TIER_FULL = 150
TIER_STANDARD = 30
TIER_SHORT = 10
RECAP_TIERS = ("full", "standard")  # tiers that get slides
FACE_WAIT_S = (
    12.0  # §6.5: the longest a recap waits for its pool, from the request's start
)
_STORE_FAILED = "-"  # the faces token's generation when the face store cannot be read
_clock = time.perf_counter  # the request's clock (tests step it)
_QUIET_LOCKS: dict[tuple[int, str, int], asyncio.Lock] = {}

# Overview role titles, in tie-break order. ``first`` ("the one who's been
# with you longest") goes by her together days N (``recap_inputs.together_of``,
# the memoir header's number, up to the recap year's last day), the earlier
# start breaking a tie of N.
TITLE_ORDER = (
    "morning",
    "nickname",
    "longest",
    "voice",
    "night",
    "photos",
    "first",
)


class RecapUnreadable(RuntimeError):
    """A member recap whose facts or texts could not be read; nothing was stored.

    ``reason`` is ``facts.FACTS_READ_FAILED``, ``facts.ROOM_OUT_OF_REACH``
    (one of her rooms could not be reached),
    ``facts.INDEX_FOLDER_UNAVAILABLE`` (the index database's folder could not
    be made) or ``facts.TEXTS_UNREADABLE``.
    """

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def _read_incomplete(health: mf.ReadHealth, **ids: object) -> None:
    """One ``recap.read_incomplete`` per reason of a build whose reads were not whole."""
    for reason, rooms in sorted(health.rooms.items()):
        logger.warning("recap.read_incomplete", reason=reason, rooms=rooms, **ids)


def _listing_health(listed: bool) -> mf.ReadHealth:
    """The read health of a service-wide scan, holding one
    :data:`facts.ROOMS_UNLISTED` when the room listing it is built from was
    not whole (``index.list_members_checked``)."""
    health = mf.ReadHealth()
    if not listed:
        health.note(mf.ROOMS_UNLISTED)
    return health


# --- pure rules -----------------------------------------------------------------


def phase_flags(year: int, now: datetime) -> str:
    """The phase of the ``year`` recap at ``now`` (aware): ``partial`` or ``final``."""
    return "final" if now >= datetime(year + 1, 1, 1, tzinfo=JST) else "partial"


def tier_for(nonpromo_count: int) -> str:
    """Tier by a count of her non-promo messages."""
    if nonpromo_count >= TIER_FULL:
        return "full"
    if nonpromo_count >= TIER_STANDARD:
        return "standard"
    if nonpromo_count >= TIER_SHORT:
        return "short"
    return "none"


def _qualifies(title: str, value: float | None) -> bool:
    if value is None:
        return False
    return title == "first" or value > 0


def assign_titles(
    metrics: dict[str, dict[str, float | None]], order: Sequence[str]
) -> dict[str, str | None]:
    """Distinct role titles that are literally true superlatives.

    ``metrics[member][title]`` is higher-is-better. A value qualifies when it
    is not ``None`` and, for counts, above 0 (``first`` is
    :func:`first_metric`: any value qualifies, a member without one has
    ``None``). A member *leads* a title when
    their qualifying value is the top value among all members in
    ``metrics`` (ties all lead).

    Only leaders can hold a title; each member holds at most one title and each
    title goes to at most one member. Among those pairs the assignment titles
    as many members as possible (a maximum bipartite matching). Ties are broken
    deterministically: members earlier in ``order`` (star order) are titled
    first, and each member tries titles in :data:`TITLE_ORDER`. So the leader
    of a title either holds it or holds another title they truly lead, unless
    a tied co-leader holds it. Members who lead nothing (or whose titles all
    went to tied co-leaders) get ``None``. Logs ``recap.titles`` with counts.
    """
    out: dict[str, str | None] = {k: None for k in order}
    members = [k for k in order if k in metrics]
    leads: dict[str, list[str]] = {k: [] for k in members}
    for t in TITLE_ORDER:
        vals = {
            k: v
            for k in members
            if _qualifies(t, v := metrics[k].get(t)) and v is not None
        }
        if not vals:
            continue
        top = max(vals.values())
        for k in members:
            if vals.get(k) == top:
                leads[k].append(t)
    holder: dict[str, str] = {}  # title -> member

    def augment(k: str, seen: set[str]) -> bool:
        for t in leads[k]:
            if t in seen:
                continue
            seen.add(t)
            if t not in holder or augment(holder[t], seen):
                holder[t] = k
                return True
        return False

    for k in members:
        augment(k, set())
    for t, k in holder.items():
        out[k] = t
    logger.info(
        "recap.titles",
        members=len(members),
        leaders=sum(1 for k in members if leads[k]),
        titled=len(holder),
    )
    return out


# --- cache ----------------------------------------------------------------------

_CACHE_SCHEMA = (
    "CREATE TABLE IF NOT EXISTS recap_cache (service TEXT, person_key TEXT, "
    "year INTEGER, data_hash TEXT, payload TEXT, "
    "PRIMARY KEY(service, person_key, year))"
)


def _stat(path: Path) -> str:
    """``size:mtime_ns`` of ``path`` for a cache key, ``-`` when it cannot be
    stat'ed. A missing file is the quiet case; any other ``OSError`` logs
    ``recap.stat_failed`` (``error_type``)."""
    try:
        st = path.stat()
    except FileNotFoundError:
        return "-"
    except OSError as e:
        logger.warning("recap.stat_failed", error_type=type(e).__name__)
        return "-"
    return f"{st.st_size}:{st.st_mtime_ns}"


# the stat every cache hash over subscriptions.json shares
_subscriptions_stat = subscriptions.file_stat


def _letters_stat(service_data_dir: Path, rooms: Mapping[str, Any]) -> str:
    """The stat of each room's ``letters.json`` (the Title page's ``letters`` fact)."""
    return ",".join(
        _stat(service_data_dir / rel / "letters.json") for rel in sorted(rooms)
    )


def _face_worker() -> FaceWorker | None:
    """The app's face worker while it is available (faces on), else ``None``.

    Imports the face modules: raises what that import raises (numpy or the
    face store cannot be imported); the caller treats it as faces off, cached
    like any faces-off build.
    """
    from backend.services.memories.faces import worker as face_worker

    fw = face_worker.active()
    return fw if fw is not None and fw.available() else None


def _import_failed(e: BaseException) -> None:
    """The breadcrumb of a face import that failed: faces are off for this build."""
    logger.warning("recap.faces_failed", stage="import", error_type=type(e).__name__)


def _faces_token(model: str | None) -> str:
    """Blocking: what the cache knows of the face store (``faces-off`` when off).

    ``{model}:{generation}``; a store that cannot be read (any exception)
    gives ``{model}:-`` and one ``recap.faces_failed`` (``stage="token"``).
    """
    if model is None:
        return "faces-off"
    try:
        from backend.services.memories.faces import store as face_store

        return f"{model}:{face_store.generation()}"
    except Exception as e:  # noqa: BLE001 - faces never fail a recap
        logger.warning("recap.faces_failed", stage="token", error_type=type(e).__name__)
        return f"{model}:{_STORE_FAILED}"


def _token_failed(model: str | None, token: str) -> bool:
    return model is not None and token == f"{model}:{_STORE_FAILED}"


def _data_hash(
    service_data_dir: Path,
    rooms: dict[str, mi.MemberIndex],
    phase: str,
    now: datetime,
    faces_token: str,
    choice_token: str,
    standing_token: str,
) -> str:
    parts = [
        str(PAYLOAD_VERSION),
        str(RULES_VERSION),
        recap_lexicon.fingerprint(),
        str(service_data_dir),
        phase,
    ]
    parts.append(now.astimezone(JST).date().isoformat())
    parts.append(_subscriptions_stat(service_data_dir))
    parts.append(_letters_stat(service_data_dir, rooms))
    for rel in sorted(rooms):
        parts += [rel, rooms[rel].data_hash]
    parts.append(faces_token)
    parts.append(choice_token)
    parts.append(standing_token)
    return hashlib.sha256("|".join(parts).encode("utf-8")).hexdigest()


def _standing_token(
    summary: mi.MemberSummary, states: subscription_state.ServerStates
) -> str:
    """What the period's decided ``ended`` reads besides her facts.

    Graduated, subscribed now (``subscription_state.still_subscribed``) and
    stated active (``subscription_state.known_active``); her last own
    message is covered by the rooms' index hashes.
    """
    subscribed = subscription_state.still_subscribed(summary, states.lapsed)
    known = subscription_state.known_active(summary, states.active)
    return f"graduated={summary.graduated}:subscribed={subscribed}:known={known}"


def _cache_get(service: str, person: str, year: int, data_hash: str) -> dict | None:
    try:
        with contextlib.closing(mi._connect()) as c:
            c.execute(_CACHE_SCHEMA)
            row = c.execute(
                "SELECT data_hash, payload FROM recap_cache "
                "WHERE service=? AND person_key=? AND year=?",
                (service, person, year),
            ).fetchone()
        if row and row[0] == data_hash:
            payload = json.loads(row[1])
            return payload if isinstance(payload, dict) else None
    except (sqlite3.Error, ValueError) as e:
        logger.warning("recap.cache_read_failed", error_type=type(e).__name__)
    return None


def _cache_put(
    service: str, person: str, year: int, data_hash: str, payload: dict
) -> bool:
    """Store one recap row; ``False`` (and ``recap.cache_write_failed``) when
    the write failed."""
    try:
        with contextlib.closing(mi._connect()) as c, c:
            c.execute(_CACHE_SCHEMA)
            c.execute(
                "INSERT OR REPLACE INTO recap_cache"
                "(service, person_key, year, data_hash, payload) VALUES (?,?,?,?,?)",
                (
                    service,
                    person,
                    year,
                    data_hash,
                    json.dumps(payload, ensure_ascii=False),
                ),
            )
    except sqlite3.Error as e:
        logger.warning("recap.cache_write_failed", error_type=type(e).__name__)
        return False
    return True


# Service-wide scans (the years shelf, the members overview, the quiet days)
# are cached in process, keyed by every room's member-index ``data_hash`` plus
# the JST date.
_SCAN_CACHE_MAX = 16
_scan_cache: OrderedDict[str, Any] = OrderedDict()


async def _scan_key(
    kind: str,
    service_data_dir: Path,
    summaries: Sequence[mi.MemberSummary],
    now: datetime,
    *extra: object,
) -> str | None:
    """Cache key of a service-wide scan, or ``None`` when a room has no index.

    The rooms' hashes come from one ``index.data_hashes`` call: one worker
    hop checks every room, and only a room that is not current goes through
    ``index.get_member_index``.
    """
    parts = [str(PAYLOAD_VERSION), str(RULES_VERSION), kind, str(service_data_dir)]
    parts.append(now.astimezone(JST).date().isoformat())
    parts += [str(x) for x in extra]
    ordered = sorted(summaries, key=people.person_key)
    hashes = iter(
        await mi.data_hashes(
            service_data_dir,
            [service_data_dir / rel for s in ordered for rel in s.member_dirs],
        )
    )
    for s in ordered:
        parts.append(repr(s))
        for rel in s.member_dirs:
            data_hash = next(hashes)
            if not data_hash:
                return None
            parts += [rel, data_hash]
    return hashlib.sha256("|".join(parts).encode("utf-8")).hexdigest()


def _scan_get(key: str | None) -> Any:
    if key is None or key not in _scan_cache:
        return None
    _scan_cache.move_to_end(key)
    return _scan_cache[key]


def _scan_put(key: str | None, value: Any) -> None:
    if key is None:
        return
    _scan_cache[key] = value
    _scan_cache.move_to_end(key)
    while len(_scan_cache) > _SCAN_CACHE_MAX:
        _scan_cache.popitem(last=False)


# --- composition (payload v8) ---------------------------------------------------


def _period_json(period: Period | None, open_to: date) -> dict[str, Any] | None:
    """The payload's period; ``open_to`` is the year's last day so far.

    ``open_to`` = ``min(today JST, Dec 31)``: the year map draws a day after
    ``end`` as yet to come only when it is later than this day (the frontend
    never computes "today").
    """
    if period is None:
        return None
    return {
        "start": period.start.isoformat(),
        "end": period.end.isoformat(),
        "ended": period.ended,
        "open_to": open_to.isoformat(),
        "days_subscribed": period.days_subscribed,
        "days_with_messages": period.days_with_messages,
        "messages": period.messages,
    }


def _member_block(service_data_dir: Path, summary: mi.MemberSummary) -> dict:
    newest = summary.member_dirs[-1]
    return {
        "id": summary.member_ids[0],
        "name": summary.name,
        "avatar_url": people.current_avatars(service_data_dir, [newest]).get(newest),
        "graduated": summary.graduated,
    }


def _build_sync(
    service: str,
    service_data_dir: Path,
    summary: mi.MemberSummary,
    year: int,
    now: datetime,
    window: list[Item],
    quiet_days: frozenset[date],
    faces_model: str | None,
    faces_settled: bool,
    choice: RecapChoice | None,
    letter_days: tuple[date, ...],
    standing: Standing,
    subs: ri.Subscriptions,
    health: mf.ReadHealth | None = None,
    faces_listed: bool = True,
) -> tuple[dict, bool]:
    """Blocking: the v8 payload of one member-year and whether a face step failed.

    ``window`` is :func:`recap_inputs.window_items` of her facts;
    ``faces_model`` the face worker's model id, ``None`` when faces are off;
    ``faces_settled`` whether the worker finished with every job the request
    queued (see the module docstring); ``choice`` the fan's poster choice row
    (``None`` without one); ``letter_days`` the JST dates of the fan's letters
    (:func:`_letter_days`); ``standing`` her :class:`reach.Standing`
    (``reach.person_standing``), from which the period's ``ended`` is
    decided (``recap_inputs.decided_period``); ``subs`` the request's one
    load of ``subscriptions.json`` (a failed read counts in ``health``);
    ``health`` counts a room whose texts could not be read; ``faces_listed``
    is False when a read of the face-job listing failed, so ``faces`` is
    ``partial`` instead of ``ready`` (in the payload and in ``recap.build``).
    """
    phase = phase_flags(year, now)
    tier = tier_for(len(window))
    own = ri.own_items(window)
    ri.note_unreadable(subs, health)
    member_id = summary.member_ids[0] if summary.member_ids else None
    period = ri.year_period(
        summary, window, year, now, ri.streak_inputs(subs, summary), standing
    )
    slides: list[dict[str, Any]] = []
    poster: dict[str, Any] | None = None
    stats: ri.InputStats | None = None
    if tier in RECAP_TIERS and period is not None:
        inp, stats = ri.build_inputs(
            service=service,
            service_data_dir=service_data_dir,
            summary=summary,
            year=year,
            period=period,
            own=own,
            quiet_days=quiet_days,
            load=ri.room_loader(service_data_dir, health),
            faces_model=faces_model,
            faces_settled=faces_settled,
            choice=choice,
        )
        inp = replace(inp, letter_days=letter_days)
        slides, poster = build_slides(inp)
    off = period.off_by_rule if period is not None else {}
    tail = period.tail_off_by_rule if period is not None else {}
    faces = stats.faces if stats else ("ready" if faces_model else "unavailable")
    if not faces_listed and faces == "ready":
        faces = "partial"  # jobs a whole listing would queue may be missing
    if stats:
        logger.info(
            "recap.identity",
            member_id=member_id,
            year=year,
            mode=stats.identity,
            faces=stats.faces_counted,
            her=stats.her_photos,
            not_her=stats.not_her_photos,
            bg_faces=stats.bg_faces,
            bg_rooms=stats.bg_rooms,
        )
    logger.info(
        "recap.build",
        service=service,
        member_id=member_id,
        year=year,
        phase=phase,
        tier=tier,
        rooms=len(summary.member_dirs),
        facts=len(window),
        slides=len(slides),
        period_days=(period.end - period.start).days + 1 if period else 0,
        off_days=len(period.off) if period else 0,
        off_recorded=off.get("recorded", 0),
        off_evidence=off.get("evidence", 0),
        off_inferred=off.get("inferred", 0),
        tail_off_recorded=tail.get("recorded", 0),
        tail_off_evidence=tail.get("evidence", 0),
        sentences=stats.sentences if stats else 0,
        candidates=stats.candidates if stats else 0,
        qa_skipped=stats.qa_skipped if stats else 0,
        text_ms=stats.text_ms if stats else 0,
        photos=stats.photos if stats else 0,
        sizes_unreadable=stats.sizes_unreadable if stats else 0,
        quiet_days=len(quiet_days),
        faces=faces,
        faces_missing=stats.faces_missing if stats else 0,
        extra_missing=stats.extra_missing if stats else 0,
        identity=stats.identity if stats else "off",
        her_photos=stats.her_photos if stats else 0,
        not_her_photos=stats.not_her_photos if stats else 0,
        dim_photos=stats.dim_photos if stats else 0,
        videos_scored=stats.videos_scored if stats else 0,
    )
    payload = {
        "year": year,
        "phase": phase,
        "tier": tier,
        "version": PAYLOAD_VERSION,
        "member": _member_block(service_data_dir, summary),
        "period": _period_json(
            period, min(now.astimezone(JST).date(), date(year, 12, 31))
        ),
        "faces": faces,
        "slides": slides,
        "poster": poster,
    }
    return payload, bool(stats and stats.faces_failed)


def _member_quiet_days(
    subs: ri.Subscriptions,
    summary: mi.MemberSummary,
    tagged: list[Item],
    year: int,
    now: datetime,
) -> tuple[bool, dict[date, Item] | None]:
    """Blocking: ``(eligible, her quiet-day candidates or None)`` for one member.

    Facts only (:func:`recap_inputs.quiet_candidates`); no text is read.
    """
    window = ri.window_items(tagged, year, now)
    if tier_for(len(window)) not in RECAP_TIERS:
        return False, None
    own = ri.own_items(window)
    days = ri.message_days(own)
    period = ri.year_period(
        summary, window, year, now, ri.streak_inputs(subs, summary), None
    )
    # a recap tier always has a message, hence a period; guard all the same
    return True, None if period is None else ri.quiet_candidates(period, days, own)


async def _quiet_days(
    service_data_dir: Path, year: int, now: datetime
) -> frozenset[date]:
    """The service's collective quiet days of ``year`` (:func:`_quiet_days_checked`)."""
    days, _ = await _quiet_days_checked(service_data_dir, year, now)
    return days


async def _quiet_days_checked(
    service_data_dir: Path,
    year: int,
    now: datetime,
    subs: ri.Subscriptions | None = None,
) -> tuple[frozenset[date], mf.ReadHealth]:
    """The service's collective quiet days of ``year`` (see the module docstring),
    and the scan's read health (empty for an answer from the cache).
    ``subs`` is the caller's load of ``subscriptions.json`` when it has one
    (loaded on a miss otherwise); the key folds in its ``stat``, taken before
    that load, else a stat taken before the load on the miss.

    One scan per ``(service, year)`` at a time (a lock; the second caller
    reads the cache). Each member's candidate days come from her facts; only
    days that enough members share to reach ``quiet_threshold`` have their
    texts read.
    """
    lock_key = (id(asyncio.get_running_loop()), str(service_data_dir), year)
    async with _QUIET_LOCKS.setdefault(lock_key, asyncio.Lock()):
        return await _quiet_days_locked(service_data_dir, year, now, subs)


async def _quiet_days_locked(
    service_data_dir: Path,
    year: int,
    now: datetime,
    subs: ri.Subscriptions | None,
) -> tuple[frozenset[date], mf.ReadHealth]:
    started = time.perf_counter()
    summaries, listed = await mi.list_members_checked(service_data_dir)
    stat = (
        subs.stat
        if subs is not None
        else await asyncio.to_thread(_subscriptions_stat, service_data_dir)
    )
    key = (
        await _scan_key("quiet", service_data_dir, summaries, now, year, stat)
        if listed
        else None
    )
    hit = _scan_get(key)
    if hit is not None:
        logger.info("recap.quiet_days", outcome="hit", year=year, days=len(hit))
        return frozenset(hit), mf.ReadHealth()
    candidates: dict[str, dict[date, Item]] = {}
    eligible = 0
    health = _listing_health(listed)
    if subs is None:
        subs = await asyncio.to_thread(ri.load_subscriptions, service_data_dir)
    ri.note_unreadable(subs, health)
    for s in summaries:
        tagged = await mf.get_person_facts(service_data_dir, s, health=health)
        ok, found = await asyncio.to_thread(
            _member_quiet_days, subs, s, tagged, year, now
        )
        eligible += ok
        if found is not None:
            candidates[people.person_key(s)] = found
    tally = Counter(d for found in candidates.values() for d in found)
    threshold = quiet_threshold(eligible)
    shared = (
        set() if threshold is None else {d for d, n in tally.items() if n >= threshold}
    )
    load = ri.room_loader(service_data_dir, health)
    per_member: dict[str, set[date]] = {}
    for person, found in candidates.items():
        wanted = {d: it for d, it in found.items() if d in shared}
        per_member[person] = await asyncio.to_thread(ri.confirm_quiet, wanted, load)
    out = frozenset(collective_quiet_days(per_member, eligible))
    if health.whole:
        _scan_put(key, out)
    else:
        _read_incomplete(health, scan="quiet", year=year)
    logger.info(
        "recap.quiet_days",
        outcome="miss" if key and health.whole else "uncacheable",
        year=year,
        members=len(summaries),
        eligible=eligible,
        considered=len(candidates),
        candidate_days=len(shared),
        days=len(out),
        ms=round((time.perf_counter() - started) * 1000),
    )
    return out, health


# --- public API -----------------------------------------------------------------


async def _room_indexes(
    service_data_dir: Path, summary: mi.MemberSummary
) -> dict[str, mi.MemberIndex]:
    return {
        rel: await mi.get_member_index(service_data_dir, service_data_dir / rel)
        for rel in summary.member_dirs
    }


async def _letter_days(
    service: str,
    service_data_dir: Path,
    summary: mi.MemberSummary,
    health: mf.ReadHealth | None = None,
) -> tuple[date, ...]:
    """JST dates of the fan's letters to her (``people.letters_of``), for the
    facts; a letters file that could not be read counts in ``health``."""
    rows = await people.letters_of(service, service_data_dir, summary, health)
    return tuple(d for _, _, d in rows)


def _face_todo(
    service_data_dir: Path,
    summary: mi.MemberSummary,
    tagged: list[Item],
    year: int,
    now: datetime,
    model: str,
    choice: RecapChoice | None,
    listing: mf.ReadHealth,
    subs: ri.Subscriptions,
) -> tuple[int, list[FaceJob]] | None:
    """Blocking: ``(jobs listed, jobs still to do)``; ``None`` when a step failed.

    The jobs listed are the pool's jobs plus the fan's chosen photo outside
    the pool, when there is one (``recap.faces_wait`` logs the count as
    ``pool``). A failed read of the listing (``subscriptions.json``, a
    room's texts) counts in ``listing``.

    Listing the pool's jobs or reading the store may fail (any exception):
    that leaves one ``recap.faces_failed`` (``stage="jobs"``).
    """
    try:
        jobs = ri.face_jobs_for(
            service_data_dir,
            summary,
            tagged,
            year,
            now,
            choice=choice,
            health=listing,
            subs=subs,
        )
        return len(jobs), ri.pending_jobs(jobs, model)
    except Exception as e:  # noqa: BLE001 - faces never fail a recap
        logger.warning("recap.faces_failed", stage="jobs", error_type=type(e).__name__)
        return None


def _enqueue(
    fw: FaceWorker, todo: list[FaceJob], origin: BuildOrigin
) -> FaceWorker | None:
    """Queue ``todo`` at ``P_RECAP`` for the page, ``P_BACKGROUND`` for the
    background pass (``origin`` ``prep``): ``fw``, or ``None`` when that failed.

    A failure (any exception) leaves one ``recap.faces_failed``
    (``stage="jobs"``).
    """
    if not todo:
        return fw
    try:
        from backend.services.memories.faces.worker import P_BACKGROUND, P_RECAP

        fw.enqueue(todo, P_RECAP if origin == "page" else P_BACKGROUND)
    except Exception as e:  # noqa: BLE001 - faces never fail a recap
        logger.warning("recap.faces_failed", stage="jobs", error_type=type(e).__name__)
        return None
    return fw


async def _read_choice(
    service: str, person: str, year: int, member_id: str | None
) -> tuple[RecapChoice | None, bool]:
    """The fan's choice row, and whether it could be read (else built without it, uncached).

    A store error (``sqlite3.Error``) and a damaged row (``ValueError``: a
    ``set_at`` that does not parse) are both "could not be read".
    """
    try:
        return await user_store.arecap_choice(service, person, year), True
    except (sqlite3.Error, ValueError) as e:
        logger.warning(
            "recap.choice_unreadable",
            member_id=member_id,
            year=year,
            error_type=type(e).__name__,
        )
        return None, False


BuildOrigin = Literal["page", "prep"]
PrepCode = Literal[
    "stored", "faces_pending", "served_unstored", "failed_read", "not_eligible"
]


@dataclass(frozen=True)
class PrepOutcome:
    """What a background build of one member-year came to (:func:`prep_member_recap`).

    ``code``, in this order of precedence:

    - ``failed_read``: a read failed; ``reason`` is the existing code:
      ``RecapUnreadable.reason`` when the build raised; else the first in
      name order of her reads' ``ReadHealth`` codes (``index_stale``,
      ``letters_unreadable``, ``start_unsettled``,
      ``subscriptions_unreadable`` …); else ``quiet_days_incomplete``; else
      the first in name order of the face-job listing's codes. Not stored.
    - ``faces_pending``: built whole but ``faces`` is ``partial`` (face jobs
      of her pool still pending); ``reason`` ``faces_partial``. Not stored.
    - ``served_unstored``: built whole and not stored for a reason waiting
      for faces does not heal; ``reason`` ``faces_failed``,
      ``choice_unreadable``, ``uncacheable`` (a room without an index hash)
      or ``cache_write_failed``.
    - ``not_eligible``: everything was read and ``slides`` is empty (no
      recap to show for that year); ``reason`` her ``tier``. Stored or a
      cache hit.
    - ``stored``: stored now (``reason`` ``miss``) or the stored row already
      matched (``reason`` ``hit``).

    ``payload`` is the build's payload, ``None`` for a
    :class:`RecapUnreadable`.
    """

    code: PrepCode
    reason: str
    payload: dict | None


@dataclass(frozen=True)
class _Built:
    """One finished member build, shared with the callers that joined it.

    ``unwaited``: a background build that left face jobs it did not wait for.
    """

    payload: dict
    code: PrepCode
    reason: str
    origin: BuildOrigin
    unwaited: bool = False


@dataclass
class _Flight:
    """A member build in flight: its origin and the future its joiners await.

    The future's result is ``None`` when the build ended without one (its
    caller was cancelled): a joiner then tries again.
    """

    origin: BuildOrigin
    future: asyncio.Future[_Built | None]


# One member build at a time per (running loop, service, person, year, JST
# day, choice token, choice read): a caller joins only a build of its own inputs.
_FlightKey = tuple[int, str, str, int, str, str, bool]
_FLIGHTS: dict[_FlightKey, _Flight] = {}


async def _join(flight: _Flight) -> _Built | None:
    """Await a build in flight without cancelling it when the joiner is cancelled."""
    return await asyncio.shield(flight.future)


async def _guarded_build(
    service: str,
    service_data_dir: Path,
    summary: mi.MemberSummary,
    year: int,
    *,
    now: datetime,
    origin: BuildOrigin,
) -> _Built:
    """:func:`_build_member`, at most one at a time per member-year and inputs.

    The fan's choice row is read first (:func:`_read_choice`, once per try)
    and passed to the build. The key is the running loop, the service, the
    person (her sorted room folders), the year, the JST date of ``now`` (so
    the phase too), the choice token and whether the row could be read: a
    caller joins only a build that read the same choice on the same day. A
    caller that finds such a build in flight joins it (``recap.build_joined``:
    ``year``, ``origin`` its own, ``flight`` the build's) and takes its
    result: the same payload object, or the same exception. That build used
    the first caller's ``now`` and ``summary`` and the archive as it read
    it; a change written while it ran reaches the next request. A joiner
    tries again (``recap.build_retry``, ``reason``) when the build's caller
    was cancelled (``owner_cancelled``), and when it is the page joining a
    background build that left face jobs it did not wait for
    (``faces_pending``, whatever that build's code), since the page has its
    own priority and its own wait. Trying again reads the choice again, then
    joins a newer build in flight or makes its own. The guard is released
    however the build ends; a build ended by cancellation (or any other
    ``BaseException``) logs ``recap.build_cancelled`` (``origin``,
    ``error_type``).
    """
    member_id = summary.member_ids[0] if summary.member_ids else None
    person = people.person_key(summary)
    day = now.astimezone(JST).date().isoformat()
    loop = asyncio.get_running_loop()
    while True:
        choice, choice_ok = await _read_choice(service, person, year, member_id)
        key = (
            id(loop),
            service,
            person,
            year,
            day,
            recap_choice.token(choice),
            choice_ok,
        )
        flight = _FLIGHTS.get(key)
        if flight is None:
            break
        logger.info(
            "recap.build_joined",
            member_id=member_id,
            year=year,
            origin=origin,
            flight=flight.origin,
        )
        built = await _join(flight)
        if built is None:
            reason = "owner_cancelled"
        elif origin == "page" and built.unwaited:
            reason = "faces_pending"
        else:
            return built
        logger.info(
            "recap.build_retry",
            member_id=member_id,
            year=year,
            origin=origin,
            reason=reason,
        )
    # no await between the lookup above and this insert
    future: asyncio.Future[_Built | None] = loop.create_future()
    _FLIGHTS[key] = _Flight(origin, future)
    try:
        built = await _build_member(
            service,
            service_data_dir,
            summary,
            year,
            now=now,
            origin=origin,
            choice=choice,
            choice_ok=choice_ok,
        )
    except Exception as e:
        future.set_exception(e)
        future.exception()  # retrieved: no "never retrieved" warning without joiners
        raise
    except BaseException as e:  # cancelled: the joiners build for themselves
        logger.info(
            "recap.build_cancelled",
            member_id=member_id,
            year=year,
            origin=origin,
            error_type=type(e).__name__,
        )
        future.set_result(None)
        raise
    finally:
        del _FLIGHTS[key]
    future.set_result(built)
    return built


async def build_member_recap(
    service: str,
    service_data_dir: Path,
    summary: mi.MemberSummary,
    year: int,
    *,
    now: datetime,
) -> dict:
    """The per-member recap payload v8 for ``year`` (see the module docstring),
    as the page asks for it.

    ``summary`` is the person (all their 1:1 rooms); ``now`` must be aware.
    At most one build per member-year and inputs (the JST date and the choice
    row) runs at a time (:func:`_guarded_build`): a call made while one with
    the same inputs is in flight takes its result. Facts
    come only from :func:`facts.get_person_facts`; the composition runs in a
    worker thread. Its own build queues the pool's missing face jobs at
    ``P_RECAP`` and waits for them at most :data:`FACE_WAIT_S` from that
    build's start; a call that joined a build in flight first spends that
    build's time (and builds for itself after it only as
    :func:`_guarded_build` says). Cached in ``recap_cache``
    unless ``faces`` is ``partial``, a face step failed, the choice row
    could not be read, one of her rooms lacks an index hash or one of her
    rooms' index is stale (a failed import of the face modules is faces
    off, and cached). :class:`RecapUnreadable` when a fact query or a text
    read of one of her rooms failed or one of her rooms was out of reach
    (nothing is stored). When the quiet-days scan it used was
    not whole, the build takes no quiet day from it and is not stored
    (``recap.read_incomplete``
    ``reason=quiet_days_incomplete``). When ``subscriptions.json`` could not
    be read the build is returned once and not stored (``recap.read_incomplete``
    ``reason=subscriptions_unreadable``; its ``rooms`` counts failed reads of
    that file, not rooms).
    """
    built = await _guarded_build(
        service, service_data_dir, summary, year, now=now, origin="page"
    )
    return built.payload


async def prep_member_recap(
    service: str,
    service_data_dir: Path,
    summary: mi.MemberSummary,
    year: int,
    *,
    now: datetime,
) -> PrepOutcome:
    """:func:`build_member_recap` for the background pass, with its :class:`PrepOutcome`.

    It differs from the page's call in two ways only: the pool's missing
    face jobs are queued at ``P_BACKGROUND``, and they are not awaited (the
    build reads the faces the store holds, so ``faces`` is ``partial``
    while one is pending). The same hash and the same rules apply, so a row
    it stores is the row the page reads. It shares the page's single-flight
    guard. A :class:`RecapUnreadable` becomes ``failed_read``; any other
    exception is raised (``recap.prep_build_failed``, ``error_type``), and
    a cancellation too (``recap.prep_build_cancelled``, ``elapsed_ms``).
    Logs ``recap.prep_build`` (``outcome``, ``reason``, ``elapsed_ms``).
    """
    started = _clock()
    member_id = summary.member_ids[0] if summary.member_ids else None
    try:
        built = await _guarded_build(
            service, service_data_dir, summary, year, now=now, origin="prep"
        )
    except RecapUnreadable as e:
        out = PrepOutcome("failed_read", e.reason, None)
    except asyncio.CancelledError:
        logger.info(
            "recap.prep_build_cancelled",
            member_id=member_id,
            year=year,
            elapsed_ms=round((_clock() - started) * 1000),
        )
        raise
    except Exception as e:
        logger.warning(
            "recap.prep_build_failed",
            member_id=member_id,
            year=year,
            error_type=type(e).__name__,
        )
        raise
    else:
        out = PrepOutcome(built.code, built.reason, built.payload)
    logger.info(
        "recap.prep_build",
        member_id=member_id,
        year=year,
        outcome=out.code,
        reason=out.reason,
        elapsed_ms=round((_clock() - started) * 1000),
    )
    return out


async def _build_member(
    service: str,
    service_data_dir: Path,
    summary: mi.MemberSummary,
    year: int,
    *,
    now: datetime,
    origin: BuildOrigin,
    choice: RecapChoice | None,
    choice_ok: bool,
) -> _Built:
    """One member build, unguarded (:func:`build_member_recap` describes it).

    ``origin`` ``page`` queues at ``P_RECAP`` and waits; ``prep`` queues at
    ``P_BACKGROUND`` and does not wait (``settled`` only when nothing was
    left to do). ``choice`` and ``choice_ok`` are the request's one read of
    the choice row (:func:`_read_choice`). The code and reason are
    :class:`PrepOutcome`'s.
    """
    started = _clock()
    member_id = summary.member_ids[0] if summary.member_ids else None
    rooms = await _room_indexes(service_data_dir, summary)
    phase = phase_flags(year, now)
    cacheable = all(idx.data_hash for idx in rooms.values())
    person = people.person_key(summary)
    ctoken = recap_choice.token(choice)
    cacheable = cacheable and choice_ok
    states = await asyncio.to_thread(
        subscription_state.server_states, service_data_dir, view="recap"
    )
    stoken = _standing_token(summary, states)
    faces_failed = False
    try:
        fw = _face_worker()
    except Exception as e:  # noqa: BLE001 - faces never fail a recap
        # Faces are off for this build, which is cached as such: the key's face
        # token is ``faces-off`` only while no worker answers, so a start where
        # the import works misses. The breadcrumb is logged on every request.
        _import_failed(e)
        fw = None
    model = fw.model_id if fw else None
    token = await asyncio.to_thread(_faces_token, model)
    if _token_failed(model, token):
        faces_failed, fw = True, None  # no faces for this build
    if cacheable:
        data_hash = await asyncio.to_thread(
            _data_hash, service_data_dir, rooms, phase, now, token, ctoken, stoken
        )
        hit = await asyncio.to_thread(_cache_get, service, person, year, data_hash)
        if hit is not None:
            logger.info("recap.cache", outcome="hit", member_id=member_id, year=year)
            if not hit.get("slides"):
                return _Built(hit, "not_eligible", str(hit.get("tier")), origin)
            return _Built(hit, "stored", "hit", origin)
    logger.info(
        "recap.cache",
        outcome="miss" if cacheable else "uncacheable",
        member_id=member_id,
        year=year,
    )
    health = mf.ReadHealth()
    tagged = await mf.get_person_facts(service_data_dir, summary, health=health)
    unread = mf.facts_unread(health)
    if unread is not None:
        _read_incomplete(health, member_id=member_id, year=year)
        raise RecapUnreadable(unread)
    window = await asyncio.to_thread(ri.window_items, tagged, year, now)
    standing = await asyncio.to_thread(reach.person_standing, summary, tagged, states)
    # one load for the face-job listing, the quiet days and the build
    subs = await asyncio.to_thread(ri.load_subscriptions, service_data_dir)
    recap_tier = tier_for(len(window)) in RECAP_TIERS
    pool = 0
    todo: list[FaceJob] = []
    listing = mf.ReadHealth()  # the face-job listing's own reads
    if fw is not None and recap_tier:
        # Queued before the quiet-days scan, so the worker runs during it.
        listed = await asyncio.to_thread(
            _face_todo,
            service_data_dir,
            summary,
            tagged,
            year,
            now,
            fw.model_id,
            choice,
            listing,
            subs,
        )
        if not listing.whole:
            _read_incomplete(listing, member_id=member_id, year=year, scan="face_jobs")
        if listed is None:
            faces_failed, fw = True, None
        else:
            pool, todo = listed
            fw = _enqueue(fw, todo, origin)
            faces_failed = fw is None
    quiet: frozenset[date] = frozenset()
    letters: tuple[date, ...] = ()
    quiet_whole = True
    if recap_tier:
        quiet, scan = await _quiet_days_checked(service_data_dir, year, now, subs)
        if not scan.whole:
            # a day another member's unread room hid (or showed) is not known:
            # take none, and do not store this build
            quiet, quiet_whole = frozenset(), False
            logger.warning(
                "recap.read_incomplete",
                reason="quiet_days_incomplete",
                rooms=sum(scan.rooms.values()),
                member_id=member_id,
                year=year,
            )
        letters = await _letter_days(service, service_data_dir, summary, health)
    settled = False
    if fw is not None and recap_tier:
        waited = _clock()
        settled = True  # nothing to do, or the worker finished with it all
        if todo and origin == "prep":
            settled = False  # the background pass does not wait for its jobs
        elif todo:
            budget = max(0.0, FACE_WAIT_S - (waited - started))
            try:
                settled = await fw.wait_for(todo, budget)
            except Exception as e:  # noqa: BLE001 - faces never fail a recap
                logger.warning(
                    "recap.faces_failed", stage="wait", error_type=type(e).__name__
                )
                faces_failed, fw, settled = True, None, False
        if fw is not None:
            logger.info(
                "recap.faces_wait",
                member_id=member_id,
                year=year,
                pool=pool,
                jobs=len(todo),
                ready=settled,
                waited_ms=round((_clock() - waited) * 1000) if todo else 0,
            )
            fw = _face_worker()  # a worker that could not load builds without faces
    model = fw.model_id if fw else None
    if not faces_failed:
        # Read before the build: a store write during it makes the next request miss.
        token = await asyncio.to_thread(_faces_token, model)
        faces_failed = _token_failed(model, token)
        if faces_failed:
            model = None
    payload, build_failed = await asyncio.to_thread(
        _build_sync,
        service,
        service_data_dir,
        summary,
        year,
        now,
        window,
        quiet,
        model,
        settled,
        choice,
        letters,
        standing,
        subs,
        health,
        listing.whole,
    )
    if not health.whole:
        _read_incomplete(health, member_id=member_id, year=year)
        if mf.TEXTS_UNREADABLE in health.rooms:
            raise RecapUnreadable(mf.TEXTS_UNREADABLE)
    faces_failed = faces_failed or build_failed
    reason = "faces_partial" if payload["faces"] == "partial" else None
    reason = reason or ("faces_failed" if faces_failed else None)
    written = False
    if reason is not None:
        logger.info(
            "recap.cache_skipped",
            reason=reason,
            member_id=member_id,
            year=year,
        )
    elif cacheable and health.whole and quiet_whole:
        data_hash = await asyncio.to_thread(
            _data_hash, service_data_dir, rooms, phase, now, token, ctoken, stoken
        )
        written = await asyncio.to_thread(
            _cache_put, service, person, year, data_hash, payload
        )
    logger.info(
        "recap.built",
        member_id=member_id,
        year=year,
        elapsed_ms=round((_clock() - started) * 1000),
    )
    code, why = _outcome(
        payload,
        health=health,
        quiet_whole=quiet_whole,
        listing=listing,
        faces_failed=faces_failed,
        choice_ok=choice_ok,
        cacheable=cacheable,
        written=written,
    )
    return _Built(payload, code, why, origin, unwaited=origin == "prep" and bool(todo))


def _outcome(
    payload: dict,
    *,
    health: mf.ReadHealth,
    quiet_whole: bool,
    listing: mf.ReadHealth,
    faces_failed: bool,
    choice_ok: bool,
    cacheable: bool,
    written: bool,
) -> tuple[PrepCode, str]:
    """:class:`PrepOutcome`'s code and reason for a build that was not a cache hit."""
    if not health.whole:
        return "failed_read", min(health.rooms)
    if not quiet_whole:
        return "failed_read", "quiet_days_incomplete"
    if not listing.whole:
        return "failed_read", min(listing.rooms)
    if payload["faces"] == "partial":
        return "faces_pending", "faces_partial"
    if faces_failed:
        return "served_unstored", "faces_failed"
    if not choice_ok:
        return "served_unstored", "choice_unreadable"
    if not cacheable:
        return "served_unstored", "uncacheable"
    if not written:
        return "served_unstored", "cache_write_failed"
    if not payload["slides"]:
        return "not_eligible", str(payload["tier"])
    return "stored", "miss"


# ``first_metric``'s weight of one together day: above every date ordinal
_FIRST_DAY_WEIGHT = 10_000_000


def first_metric(days: int | None, start: date | None) -> float | None:
    """The ``first`` title's value: more together days lead, and of equal
    days the earlier start. ``days`` are her together days up to the recap
    year's last day (:func:`_member_stats`). ``None`` (never titled
    ``first``) without a start, with ``until`` unknown, or with N of 0 (also
    for a start after the year)."""
    if days is None or days <= 0 or start is None:
        return None
    return float(days * _FIRST_DAY_WEIGHT - start.toordinal())


def first_withheld(
    titled: Sequence[float | None], quiet: Sequence[float | None]
) -> bool:
    """Whether nobody holds ``first``: the largest :func:`first_metric` of the
    listed members outside the titled tiers (``quiet``, tier ``none``) is
    greater than the largest of the titled ones (``titled``). A member
    without a metric blocks nothing; equal metrics do not block (the titled
    member's statement is still true); without a titled metric nobody leads
    ``first`` anyway, so nothing is withheld."""
    top_titled = max((v for v in titled if v is not None), default=None)
    top_quiet = max((v for v in quiet if v is not None), default=None)
    return top_titled is not None and top_quiet is not None and top_quiet > top_titled


def first_decision(
    rows: Sequence[tuple[str, int | None, date | None]],
    holder: str | None,
    withheld: bool,
) -> tuple[bool, str]:
    """``(top_days_shared, decided_by)`` of the ``recap.title_first`` breadcrumb.

    ``rows`` are the titled-tier members' ``(member_id, together days,
    subscription start)``; ``holder`` is the member titled ``first``, if any.
    ``top_days_shared``: more than one member has the largest N.
    ``decided_by`` says what decided the title among the members with the
    holder's N and a :func:`first_metric`: ``days`` (she alone has it),
    ``start`` (the earliest start among them is hers alone), ``order`` (the
    same N and start: the star order of :func:`assign_titles`), or ``none``
    when nobody holds ``first`` or it is withheld.
    """
    known = [d for _, d, _ in rows if d is not None]
    shared = len(known) > 1 and known.count(max(known)) > 1
    held = next((r for r in rows if r[0] == holder), None)
    if withheld or held is None:
        return shared, "none"
    _, days, start = held
    tied = [r for r in rows if r[1] == days and first_metric(r[1], r[2]) is not None]
    if len(tied) <= 1:
        return shared, "days"
    if sum(1 for r in tied if r[2] == start) == 1:
        return shared, "start"
    return shared, "order"


@dataclass(frozen=True)
class _MemberStats:
    tier: str
    metrics: dict[str, float | None]
    favorites: int
    oyasumi: int
    first: Item | None
    # her together days up to the year's last day (today in the current
    # year; ``recap_inputs.year_last_day``); None when there are none
    together: int | None = None


def _member_stats(
    summary: mi.MemberSummary,
    tagged: list[Item],
    year: int,
    now: datetime,
    states: subscription_state.ServerStates,
    subs: ri.Subscriptions,
) -> _MemberStats:
    """Her tier, title metrics, ★ and おやすみ counts of ``year``, and her
    first own message of the window. The ``first`` metric is
    :func:`first_metric` of her together days (``recap_inputs.together_of``
    over ``states`` and ``subs``, the memoir header's recipe) counted up to
    ``recap_inputs.year_last_day`` (Dec 31 of ``year``, or today in the
    current year: then exactly the header's N) and her subscription start.
    Blocking; no I/O."""
    start, end = ri.facts_window(year, now)
    window = [i for i in tagged if start <= i[1].ts <= end]  # promo included
    nonpromo = ri.window_items(tagged, year, now)  # the tier population
    # her words: never the welcome (it still counts toward the tier)
    own = ri.own_items(nonpromo)
    words = [i for i in own if i[1].chars > 0]
    sub = ri.parse_day(summary.subscription_start)
    si = ri.streak_inputs(subs, summary)
    ended = reach.person_ended(summary, tagged, states.lapsed, streaks=si.streaks)
    together = ri.together_of(
        summary,
        tagged,
        sub,
        now,
        ended,
        states,
        si,
        through=ri.year_last_day(year, now),
    )
    days = together.days if together is not None and together.days > 0 else None
    metrics: dict[str, float | None] = {
        "morning": sum(1 for i in words if i[1].has_greeting("ohayo")),
        "nickname": sum(1 for i in words if i[1].has_nickname),
        "longest": max((i[1].chars for i in words if not i[1].is_qa), default=0),
        "voice": sum(1 for i in nonpromo if i[1].type == "voice"),
        # distinct nights (the title says "the most nights"), not messages
        "night": len({i[1].jst_date for i in nonpromo if 21 <= i[1].hour <= 23}),
        "photos": sum(1 for i in nonpromo if i[1].type == "picture"),
        "first": first_metric(days, sub),
    }
    return _MemberStats(
        tier=tier_for(len(nonpromo)),
        metrics=metrics,
        favorites=sum(1 for i in window if i[1].favorited),
        oyasumi=sum(1 for i in words if i[1].has_greeting("oyasumi")),
        first=own[0] if own else None,
        together=days,
    )


async def build_members_overview(
    service: str, service_data_dir: Path, year: int, *, now: datetime
) -> dict:
    """The multi-member opening payload (:func:`members_overview_checked`)."""
    out, _ = await members_overview_checked(service, service_data_dir, year, now=now)
    return out


async def members_overview_checked(
    service: str,
    service_data_dir: Path,
    year: int,
    *,
    now: datetime,
    states: subscription_state.ServerStates | None = None,
    subs: ri.Subscriptions | None = None,
    listing: tuple[list[mi.MemberSummary], bool] | None = None,
) -> tuple[dict, bool]:
    """The multi-member opening payload: tiers, oshi, distinct role titles.

    Lists every person with at least one own non-promo message in the facts
    window of ``year`` (the recap's window, not cut by the subscription
    start). The ``first`` title goes by her together days N, her memoir
    header's recipe counted up to the year's last day (:func:`first_metric`,
    :func:`_member_stats`; the earlier subscription start breaks a tie of
    N); the star order's subscription-age tie-break reads the subscription
    start. The room listing (``listing``, the pair
    ``index.list_members_checked`` returns, when the caller has made it, as
    the personal poster does, so both are built over one listing; else one
    made here), the server states (``states`` when the caller
    has read them, as the personal poster does) and ``subscriptions.json``
    (``subs`` when the caller has loaded it, as the personal poster does)
    are read once per build. The cache key is made from that listing,
    whoever made it, so equal listings share one stored overview; it folds
    in the stat of
    ``subscriptions.json`` (``subs.stat``, taken before the caller's load,
    else one taken before the load on a miss) and each person's standing
    (:func:`_standing_token`).
    Titles go only to members whose tier is ``short`` or above (a ``short``
    member has no recap of her own but is titled) who truly lead the title
    (:func:`assign_titles`, tie-break by star order), and ``first`` to
    nobody when a listed member of tier ``none`` has been with the fan
    longer (:func:`first_withheld`); only title keys are
    returned, never ranks or values. Cached in process (see the module
    docstring). Also returns whether every read was whole (the room listing,
    every room read, and the read of ``subscriptions.json``): when not, a
    member the listing missed or whose facts
    could not be read is left out, a failed read of ``subscriptions.json``
    leaves every member's streaks and stored starts out, and nothing is
    stored.
    """
    phase = phase_flags(year, now)
    request_timing.phase("list")
    source = "own" if listing is None else "caller"
    if listing is None:
        listing = await mi.list_members_checked(service_data_dir)
    summaries, listed = listing
    request_timing.phase("inputs")
    oshi = await oshi_mod.oshi_names(service)
    # once for the key and the build, as the memoir header does
    if states is None:
        states = await asyncio.to_thread(
            subscription_state.server_states, service_data_dir, view="recap"
        )
    sub_stat = (
        subs.stat
        if subs is not None
        else await asyncio.to_thread(_subscriptions_stat, service_data_dir)
    )
    standings = [
        _standing_token(s, states) for s in sorted(summaries, key=people.person_key)
    ]
    request_timing.phase("key")
    key = (
        await _scan_key(
            "overview",
            service_data_dir,
            summaries,
            now,
            year,
            sorted(oshi),
            sub_stat,
            *standings,
        )
        if listed
        else None
    )
    request_timing.phase("view")
    hit = _scan_get(key)
    if hit is not None:
        logger.info("recap.overview_cache", outcome="hit", year=year, listing=source)
        return copy.deepcopy(hit), True
    stats: list[tuple[mi.MemberSummary, _MemberStats]] = []
    health = _listing_health(listed)
    if subs is None:
        subs = await asyncio.to_thread(ri.load_subscriptions, service_data_dir)
    ri.note_unreadable(subs, health)
    for s in summaries:
        tagged = await mf.get_person_facts(service_data_dir, s, health=health)
        st = await asyncio.to_thread(_member_stats, s, tagged, year, now, states, subs)
        if st.first is not None:
            stats.append((s, st))
    out = await asyncio.to_thread(
        _overview_sync, service, service_data_dir, year, phase, oshi, stats
    )
    if health.whole:
        _scan_put(key, copy.deepcopy(out))
    else:
        _read_incomplete(health, scan="overview", year=year)
    logger.info(
        "recap.overview_cache",
        outcome="miss" if key and health.whole else "uncacheable",
        year=year,
        listing=source,
    )
    return out, health.whole


def _overview_sync(
    service: str,
    service_data_dir: Path,
    year: int,
    phase: str,
    oshi: set[str],
    stats: list[tuple[mi.MemberSummary, _MemberStats]],
) -> dict:
    # oshi -> the fan's ★ count -> subscription age; never message volume.
    star = sorted(
        enumerate(stats),
        key=lambda e: (
            e[1][0].name_norm not in oshi,
            -e[1][1].favorites,
            ri.parse_day(e[1][0].subscription_start) or date.max,
            e[0],
        ),
    )
    star_order = [e[1][0].member_ids[0] for e in star]
    eligible = {s.member_ids[0]: st.metrics for s, st in stats if st.tier != "none"}
    withheld = first_withheld(
        [st.metrics["first"] for _, st in stats if st.tier != "none"],
        [st.metrics["first"] for _, st in stats if st.tier == "none"],
    )
    if withheld:  # a listed member with fewer messages has been with the fan longer
        eligible = {k: {**m, "first": None} for k, m in eligible.items()}
    titles = assign_titles(eligible, [k for k in star_order if k in eligible])
    rows = [
        (s.member_ids[0], st.together, ri.parse_day(s.subscription_start))
        for s, st in stats
        if st.tier != "none"
    ]
    known = [n for _, n, _ in rows if n is not None]
    holder = next((k for k, t in titles.items() if t == "first"), None)
    top_days_shared, decided_by = first_decision(rows, holder, withheld)
    logger.debug(
        "recap.title_first",
        year=year,
        with_days=len(known),
        without_days=len(rows) - len(known),
        top_days_shared=top_days_shared,
        decided_by=decided_by,
        withheld=withheld,
    )
    members = [
        {
            "member_path": people.chat_path(service_data_dir, s.member_dirs[0]),
            "member_id": s.member_ids[0],
            "name": s.name,
            "tier": st.tier,
            "oshi": s.name_norm in oshi,
            "title_key": f"recap.titles.{titles[s.member_ids[0]]}"
            if titles.get(s.member_ids[0])
            else None,
        }
        for s, st in stats
    ]
    firsts = [(st.first, s) for s, st in stats if st.first is not None]
    first = min(firsts, key=lambda x: (x[0][1].ts, x[0][1].id)) if firsts else None
    oyasumi_total = sum(st.oyasumi for _, st in stats)
    logger.info(
        "recap.overview",
        service=service,
        year=year,
        phase=phase,
        members=len(members),
        titled=sum(1 for t in titles.values() if t),
    )
    return {
        "year": year,
        "phase": phase,
        "members": members,
        "opening": {
            "star_order": star_order,
            "first_message": {
                "member_id": first[1].member_ids[0],
                "ts": people.iso_utc(first[0][1].ts),
            }
            if first
            else None,
            "oyasumi_total": oyasumi_total or None,
        },
    }


def _recap_years_of(
    summary: mi.MemberSummary, tagged: list[Item], now: datetime
) -> set[int]:
    """JST years whose facts window holds enough of her messages for a recap.

    A recap needs tier ``full`` or ``standard`` (``RECAP_TIERS``); the count is
    the recap's tier population (:func:`recap_inputs.window_items`).
    """
    years = {f.jst_date.year for _, f in tagged}
    return {
        y
        for y in years
        if tier_for(len(ri.window_items(tagged, y, now))) in RECAP_TIERS
    }


async def recap_years(service_data_dir: Path, *, now: datetime) -> list[int]:
    """The shelf of yearbooks (:func:`recap_years_checked`)."""
    years, _ = await recap_years_checked(service_data_dir, now=now)
    return years


async def recap_years_checked(
    service_data_dir: Path, *, now: datetime
) -> tuple[list[int], bool]:
    """The shelf of yearbooks: JST years in which at least one member has a recap.

    A year is listed when some member's tier for it is ``full`` or ``standard``
    (a ``short`` member gets the quiet-member card, not a recap; the same
    window and count as the recap and :func:`build_members_overview`).
    Ascending; the current year is included once it qualifies (the frontend
    decides when it opens). The recap notifications gate on this list. Also
    returns whether the list is whole: the room listing it is built from
    (``index.list_members_checked``) and every room read were whole. The list
    reads no person's start, so a start that is not settled yet
    (``start_unsettled`` alone) leaves it whole, but it is not stored and
    ``recap.years`` logs ``outcome`` ``unsettled`` (a stored list logs
    ``miss``); when the listing or a room read was not whole, the list may
    lack a year, nothing is stored and ``outcome`` is ``uncacheable``.
    """
    summaries, listed = await mi.list_members_checked(service_data_dir)
    key = await _scan_key("years", service_data_dir, summaries, now) if listed else None
    hit = _scan_get(key)
    if hit is not None:
        logger.info(
            "recap.years", outcome="hit", members=len(summaries), count=len(hit)
        )
        return list(hit), True
    years: set[int] = set()
    health = _listing_health(listed)
    for s in summaries:
        tagged = await mf.get_person_facts(service_data_dir, s, health=health)
        years |= await asyncio.to_thread(_recap_years_of, s, tagged, now)
    out = sorted(years)
    whole = not set(health.rooms) - {mf.START_UNSETTLED}
    if health.whole:
        _scan_put(key, tuple(out))
    else:
        _read_incomplete(health, scan="years")
    if not whole or not key:
        outcome = "uncacheable"
    else:
        outcome = "miss" if health.whole else "unsettled"
    logger.info("recap.years", outcome=outcome, members=len(summaries), count=len(out))
    return out, whole


# --- the poster picker's lists ----------------------------------------------------

PICKER_CACHE_MAX = 4  # member-years whose picker lists stay in process


@dataclass(frozen=True)
class PickerLists:
    """One member-year's picker lists (see the module docstring)."""

    # §9 Photo objects (photo_json), in order; shared by every request served
    # from the cache, so read only (the photos route slices, never mutates)
    photos: tuple[dict[str, Any], ...]
    sentences: tuple[Line, ...]  # in order; filtered and served per request
    # room folder -> chat path, for sentence_json; a read-only MappingProxyType
    inp_paths: Mapping[str, str]


_EMPTY_PICKER = PickerLists((), (), MappingProxyType({}))
_PICKER_CACHE: OrderedDict[tuple[str, str, int], tuple[str, PickerLists]] = (
    OrderedDict()
)


def _picker_sync(
    service: str,
    service_data_dir: Path,
    summary: mi.MemberSummary,
    year: int,
    now: datetime,
    tagged: list[Item],
    faces_model: str | None,
    health: mf.ReadHealth | None = None,
) -> tuple[PickerLists, bool, int]:
    """Blocking: the picker lists of one member-year, whether a face step failed
    and how many listed pictures were dropped because their file is missing.

    ``None`` period: empty lists (``recap.picker_skipped``). ``health`` counts
    a room whose texts could not be read.
    """
    own = ri.own_items(ri.window_items(tagged, year, now))
    subs = ri.load_subscriptions(service_data_dir)
    ri.note_unreadable(subs, health)
    period = ri.year_period(
        summary,
        tagged,
        year,
        now,
        ri.streak_inputs(subs, summary),
        None,  # the lists read the period's days, never its "ended"
    )
    if period is None:
        member_id = summary.member_ids[0] if summary.member_ids else None
        logger.info(
            "recap.picker_skipped", reason="no_period", member_id=member_id, year=year
        )
        return _EMPTY_PICKER, False, 0
    inp, stats = ri.build_inputs(
        service=service,
        service_data_dir=service_data_dir,
        summary=summary,
        year=year,
        period=period,
        own=own,
        quiet_days=frozenset(),
        load=ri.room_loader(service_data_dir, health),
        faces_model=faces_model,
        faces_settled=True,
        more_photos=True,
    )
    photos = []
    missing = 0
    for p in recap_choice.picker_photos(inp):
        rel = people.media_rel(p.media_file)
        if rel is not None and (service_data_dir / rel).is_file():
            photos.append(photo_json(inp, p))
        else:
            missing += 1  # counted on recap.picker_built
    lists = PickerLists(
        tuple(photos),
        tuple(recap_choice.picker_sentences(inp)),
        MappingProxyType(dict(inp.paths)),
    )
    return lists, stats.faces_failed, missing


async def build_picker_lists(
    service: str,
    service_data_dir: Path,
    summary: mi.MemberSummary,
    year: int,
    *,
    now: datetime,
) -> PickerLists:
    """The poster picker's lists of one member-year (see the module docstring).

    ``now`` must be aware. Cached in process unless a room lacks an index
    hash, one of her rooms' index is stale, the face store cannot be read or a
    face step failed (a failed import of the face modules is faces off, and
    cached). :class:`RecapUnreadable` when a fact query or a text read of one
    of her rooms failed or one of her rooms was out of reach (nothing is
    stored). When ``subscriptions.json`` could
    not be read the lists are returned once and not stored. Each read that was
    not whole logs ``recap.read_incomplete`` with ``scan="picker"`` (for
    ``reason=subscriptions_unreadable`` its ``rooms`` counts failed reads of
    that file, not rooms).
    """
    started = _clock()
    member_id = summary.member_ids[0] if summary.member_ids else None
    rooms = await _room_indexes(service_data_dir, summary)
    person = people.person_key(summary)
    try:
        fw = _face_worker()
    except Exception as e:  # noqa: BLE001 - faces never fail a picker list
        # Faces are off for this build, which is cached as such (see build_member_recap).
        _import_failed(e)
        fw = None
    model = fw.model_id if fw else None
    token = await asyncio.to_thread(_faces_token, model)
    failed = _token_failed(model, token)
    if failed:
        model = None  # no faces for this build
    cacheable = not failed and all(idx.data_hash for idx in rooms.values())
    key = (service, person, year)
    data_hash = ""
    if cacheable:
        data_hash = await asyncio.to_thread(
            _data_hash,
            service_data_dir,
            rooms,
            phase_flags(year, now),
            now,
            token,
            recap_choice.token(None),
            "-",  # the lists do not read the period's "ended"
        )
        hit = _PICKER_CACHE.get(key)
        if hit is not None and hit[0] == data_hash:
            _PICKER_CACHE.move_to_end(key)
            logger.info(
                "recap.picker_cache", outcome="hit", member_id=member_id, year=year
            )
            return hit[1]
    logger.info(
        "recap.picker_cache",
        outcome="miss" if cacheable else "uncacheable",
        member_id=member_id,
        year=year,
    )
    health = mf.ReadHealth()
    tagged = await mf.get_person_facts(service_data_dir, summary, health=health)
    unread = mf.facts_unread(health)
    if unread is not None:
        _read_incomplete(health, scan="picker", member_id=member_id, year=year)
        raise RecapUnreadable(unread)
    lists, build_failed, missing = await asyncio.to_thread(
        _picker_sync,
        service,
        service_data_dir,
        summary,
        year,
        now,
        tagged,
        model,
        health,
    )
    if not health.whole:
        _read_incomplete(health, scan="picker", member_id=member_id, year=year)
        if mf.TEXTS_UNREADABLE in health.rooms:
            raise RecapUnreadable(mf.TEXTS_UNREADABLE)
    if cacheable and build_failed:
        logger.info(
            "recap.picker_cache_skipped",
            reason="faces_failed",
            member_id=member_id,
            year=year,
        )
    elif cacheable and health.whole:
        _PICKER_CACHE[key] = (data_hash, lists)
        _PICKER_CACHE.move_to_end(key)
        while len(_PICKER_CACHE) > PICKER_CACHE_MAX:
            _PICKER_CACHE.popitem(last=False)
    logger.info(
        "recap.picker_built",
        member_id=member_id,
        year=year,
        photos=len(lists.photos),
        missing_files=missing,
        sentences=len(lists.sentences),
        elapsed_ms=round((_clock() - started) * 1000),
    )
    return lists


__all__ = [
    "RecapUnreadable",
    "assign_titles",
    "build_member_recap",
    "build_members_overview",
    "build_picker_lists",
    "members_overview_checked",
    "phase_flags",
    "recap_years",
    "recap_years_checked",
    "tier_for",
]
