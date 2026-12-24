"""When the face worker is fed (spec §6.5 a–b).

- :func:`feed_service`: the photo and video pools of every member of one
  service whose tier for the year is ``full`` or ``standard``. Oshi members
  are queued first at ``P_OSHI``, the others at ``P_BACKGROUND``. Only the
  files still to do are queued (:func:`recap_inputs.pending_jobs`: no
  missing file, no fresh row). Nothing is fed without an active, available
  worker (``outcome="off"``), and a feed stops early when the worker turns
  off meanwhile (``outcome="stopped"``).
- **One member never stops the others.** Each member's steps are contained:
  the face store's ``sqlite3.Error`` counts in ``store_failed`` (one
  ``faces.feed_store_failed`` warning with ``service`` and ``error_type``),
  a facts read that was not whole in ``read_failed``, any other error in
  ``failed`` (one ``faces.feed_member_failed`` warning with ``service`` and
  ``error_type``), and the feed goes on with the next member. Cancellation
  still propagates.
- **What a pass reads.** Once per pass: the member list, the oshi names, the
  ``subscriptions.json`` stat and the index hash of every room in one batch
  (:func:`index.data_hashes`, the hash the recap's cache key folds in).
  A member whose rooms are unchanged since this process last fed her (same
  service folder, year, model id, ``subscriptions.json`` stat and room
  hashes; the memo :data:`_memo`) costs nothing more: no facts are read
  (``unchanged``). A changed member costs her facts of the recap year (one
  indexed query per room, Jan 1 – Dec 31 JST, the facts window's days), her
  pool's job list (:func:`recap_inputs.face_jobs_for`: ``subscriptions.json``
  and her room's ``messages.json`` for the captions), two ``stat`` calls per
  pool file and one face-store read per kind. A member is remembered only
  after a pass that reached her end: no failure, no store error, a whole
  facts read, the worker still available, every room hash known and no pool
  file missing on disk
  (a file that arrives later is picked up by a later feed). The memo lives
  for the process.
- **Season** (:func:`feed_season_year`, JST): Nov 24 – Jan 31, the recap
  season (Dec 1 – Jan 31, ``recap_prep.prep_season_year``) plus a head start
  of :data:`FEED_HEAD_START_DAYS` days, so the year's photos are analysed
  before the recap opens on Dec 1. November and December feed the current
  year, January the year before. Outside it nothing is fed in the
  background (``outcome="off_season"``). A recap the fan opens is fed by
  ``recap.build_member_recap`` itself at ``P_RECAP``, any time of the year.
  ``off`` and ``off_season`` are logged at info once per process, service
  and outcome, then at debug.
- :func:`request_service_safely`: the sync hook (after the index build) and
  the recap preparation's JST midnight wake (``recap_prep``; so an app left
  open across the start of the season is fed).
  :func:`feed_at_startup`: once, :data:`STARTUP_DELAY_S` after start-up,
  oshi services first, when start-up is in season. Both go through one guard per service: while a feed
  of a service runs, a new request for it only marks it for one more pass
  (``outcome="coalesced"``), which starts when the running one ends. So at
  most one feed per service runs and at most one waits, however many syncs
  end meanwhile.
- The poster's chosen photo outside the pool is not fed here: its job rides
  on the recap request's own jobs at ``P_RECAP``
  (:func:`recap_inputs.face_jobs_for`).

Logs carry codes, counts and milliseconds only: ``faces.feed`` (``service``,
``outcome``; after a pass also ``year``, ``members`` (fed), ``unchanged``,
``pool`` (jobs before the store filter), ``jobs`` (jobs queued),
``store_failed``, ``read_failed``, ``failed`` and ``ms``),
``faces.feed_store_failed`` and ``faces.feed_member_failed`` (``service``,
``error_type``), ``faces.feed_failed`` (``service``,
``error_type``; at start-up ``stage="oshi_services"`` and ``error_type``
when the oshi services cannot be read) and ``faces.feed_startup``
(``outcome``; when done also ``services`` and ``jobs``).
"""

from __future__ import annotations

import asyncio
import sqlite3
import time
from collections import Counter
from collections.abc import Sequence
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import structlog

from backend.services.background_tasks import track_background_task
from backend.services.memories import facts as mf
from backend.services.memories import index as mi
from backend.services.memories import oshi as oshi_mod
from backend.services.memories import people, recap
from backend.services.memories import recap_inputs as ri
from backend.services.memories import subscriptions
from backend.services.memories.faces import store
from backend.services.memories.faces import worker as face_worker
from backend.services.memories.faces.worker import (
    P_BACKGROUND,
    P_OSHI,
    FaceJob,
)
from backend.services.memories.recap_prep import prep_season_year
from backend.services.memories.selection import JST

logger = structlog.get_logger(__name__)

STARTUP_DELAY_S = 60.0
FEED_HEAD_START_DAYS = 7  # the feed's season opens this many days before Dec 1

# Event-loop state (see the module docstring): the per-service guard, the
# memo of unchanged members, and the quiet outcomes already logged at info.
_running: set[str] = set()
_again: set[str] = set()
# (service folder, year, person key) -> (model id, subscriptions stat, room hashes)
_MemoKey = tuple[str, int, str]
_MemoState = tuple[str, str, tuple[tuple[str, str], ...]]
_memo: dict[_MemoKey, _MemoState] = {}
_told: set[tuple[str, str]] = set()


def _reset_for_tests() -> None:
    _running.clear()
    _again.clear()
    _memo.clear()
    _told.clear()


def _now() -> datetime:
    return datetime.now(timezone.utc)


def feed_season_year(today: date) -> int | None:
    """The recap year fed in the background on ``today`` (a JST date), else ``None``.

    The recap season (``recap_prep.prep_season_year``: December 1 - January
    31) plus a head start of :data:`FEED_HEAD_START_DAYS` days before
    December 1 (November 24 - 30 feed that year), so the year's photos are
    analysed before the recap opens. Only this, the feed's own season, starts
    early.
    """
    opens = date(today.year, 12, 1)
    if opens - timedelta(days=FEED_HEAD_START_DAYS) <= today < opens:
        return today.year
    return prep_season_year(today)


def _log_quiet(service: str, outcome: str) -> None:
    """``faces.feed`` for ``off`` / ``off_season``: info the first time, then debug."""
    first = (service, outcome) not in _told
    _told.add((service, outcome))
    log = logger.info if first else logger.debug
    log("faces.feed", service=service, outcome=outcome)


def _todo(jobs: list[FaceJob], model: str) -> tuple[list[FaceJob], int]:
    """Blocking: ``(jobs still to do, pool files missing on disk)``; may raise ``sqlite3.Error``."""
    missing = sum(1 for j in jobs if store.stamp(j.path) is None)
    return ri.pending_jobs(jobs, model), missing


async def feed_service(service: str, *, now: datetime, year: int | None = None) -> int:
    """Queue the pools of one service's recap members; returns the jobs queued.

    ``year`` overrides the season (``now`` must be aware). The pass runs in one
    ``subscriptions.read_warning_scope``: an unreadable ``subscriptions.json``
    warns once per pass.
    """
    with subscriptions.read_warning_scope():
        return await _feed_pass(service, now=now, year=year)


async def _feed_pass(service: str, *, now: datetime, year: int | None) -> int:
    """One pass of :func:`feed_service`."""
    fw = face_worker.active()
    if fw is None or not fw.available():
        _log_quiet(service, "off")
        return 0
    yr = year if year is not None else feed_season_year(now.astimezone(JST).date())
    if yr is None:
        _log_quiet(service, "off_season")
        return 0
    started = time.perf_counter()
    sdd = people.service_data_dir(service)
    summaries = await mi.list_members(sdd)
    oshi = await oshi_mod.oshi_names(service)
    model = fw.model_id
    subs = await asyncio.to_thread(recap._subscriptions_stat, sdd)
    rels = [rel for s in summaries for rel in s.member_dirs]
    hashes = dict(zip(rels, await mi.data_hashes(sdd, [sdd / r for r in rels])))
    tally: Counter[str] = Counter()
    outcome = "queued"
    for s in sorted(
        summaries, key=lambda s: (s.name_norm not in oshi, people.person_key(s))
    ):
        if not fw.available():
            outcome = "stopped"
            break
        key = (str(sdd), yr, people.person_key(s))
        state = (model, subs, tuple((r, hashes[r]) for r in sorted(s.member_dirs)))
        if _memo.get(key) == state:
            tally["unchanged"] += 1
            continue
        priority = P_OSHI if s.name_norm in oshi else P_BACKGROUND
        try:
            done = await _feed_member(
                fw, service, sdd, s, yr, now, model, priority, tally
            )
        except Exception as exc:  # noqa: BLE001 - one member never stops the others
            tally["failed"] += 1
            logger.warning(
                "faces.feed_member_failed",
                service=service,
                error_type=type(exc).__name__,
            )
            continue
        if done and fw.available() and all(h for _, h in state[2]):
            _memo[key] = state
    logger.info(
        "faces.feed",
        service=service,
        year=yr,
        members=tally["members"],
        unchanged=tally["unchanged"],
        pool=tally["pool"],
        jobs=tally["jobs"],
        store_failed=tally["store_failed"],
        read_failed=tally["read_failed"],
        failed=tally["failed"],
        outcome=outcome,
        ms=round((time.perf_counter() - started) * 1000),
    )
    return tally["jobs"]


async def _feed_member(
    fw: face_worker.FaceWorker,
    service: str,
    sdd: Path,
    s: mi.MemberSummary,
    yr: int,
    now: datetime,
    model: str,
    priority: int,
    tally: Counter[str],
) -> bool:
    """Queue one member's pool; ``True`` when she may be remembered (nothing left out).

    A facts read that was not whole (a failed query, a stale index, or her
    listed start not settled yet: ``start_unsettled``) counts in
    ``read_failed`` and is never remembered, whatever its rows gave.
    """
    health = mf.ReadHealth(parent=None)
    tagged = await mf.get_person_facts(
        sdd, s, date(yr, 1, 1), date(yr, 12, 31), health=health
    )
    if not health.whole:
        tally["read_failed"] += 1
    window = await asyncio.to_thread(ri.window_items, tagged, yr, now)
    if recap.tier_for(len(window)) not in recap.RECAP_TIERS:
        return health.whole
    jobs = await asyncio.to_thread(ri.face_jobs_for, sdd, s, tagged, yr, now)
    try:
        todo, missing = await asyncio.to_thread(_todo, jobs, model)
    except sqlite3.Error as exc:
        tally["store_failed"] += 1
        logger.warning(
            "faces.feed_store_failed", service=service, error_type=type(exc).__name__
        )
        return False
    tally["members"] += 1
    tally["pool"] += len(jobs)
    if todo:
        tally["jobs"] += fw.enqueue(todo, priority)
    return missing == 0 and health.whole


async def _feed_logged(service: str) -> int:
    try:
        return await feed_service(service, now=_now())
    except Exception as exc:  # noqa: BLE001 - a feed never fails its caller
        logger.warning(
            "faces.feed_failed", service=service, error_type=type(exc).__name__
        )
        return 0


async def _feed_guarded(service: str) -> int:
    """One feed of ``service`` at a time; a request meanwhile adds one more pass."""
    if service in _running:
        _again.add(service)
        logger.info("faces.feed", service=service, outcome="coalesced")
        return 0
    _running.add(service)
    total = 0
    try:
        while True:
            _again.discard(service)
            total += await _feed_logged(service)
            if service not in _again:
                return total
    finally:
        _running.discard(service)
        _again.discard(service)


def request_service_safely(service: str) -> None:
    """Schedule a feed of ``service`` (on the loop thread); never raises.

    A coroutine that cannot be scheduled (no running loop) is closed.
    """
    coro = _feed_guarded(service)
    try:
        track_background_task(coro, name="faces_feed")
    except Exception as exc:  # noqa: BLE001
        coro.close()
        logger.warning(
            "faces.feed_failed", service=service, error_type=type(exc).__name__
        )


async def _oshi_services() -> list[str]:
    from backend.services.media_pregen import default_oshi_services

    return await default_oshi_services()


async def feed_at_startup(
    services: Sequence[str], *, delay_s: float = STARTUP_DELAY_S
) -> int:
    """In season, feed every service once after ``delay_s``, oshi services first.

    When the oshi services cannot be read (any exception), one
    ``faces.feed_failed`` (``stage="oshi_services"``, ``error_type``) and
    the services are fed in the order given.
    """
    if feed_season_year(_now().astimezone(JST).date()) is None:
        logger.info("faces.feed_startup", outcome="off_season")
        return 0
    await asyncio.sleep(delay_s)
    try:
        oshi = await _oshi_services()
    except Exception as exc:  # noqa: BLE001 - the order is a preference only
        logger.warning(
            "faces.feed_failed", stage="oshi_services", error_type=type(exc).__name__
        )
        oshi = []
    first = [s for s in oshi if s in services]
    order = [*first, *(s for s in services if s not in first)]
    total = 0
    for service in order:
        total += await _feed_guarded(service)
    logger.info("faces.feed_startup", outcome="done", services=len(order), jobs=total)
    return total
