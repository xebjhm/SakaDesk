"""When the face worker is fed (spec §6.5 a–c).

- :func:`feed_service`: the photo and video pools of every member of one
  service whose tier for the year is ``full`` or ``standard``. Oshi members
  are queued first at ``P_OSHI``, the others at ``P_BACKGROUND``. Only the
  files still to do are queued (:func:`recap_inputs.pending_jobs`: no
  missing file, no fresh row), so an archive already analysed costs one
  store read per member. A store error for one member skips that member
  (counted in ``store_failed``) and the feed goes on with the next. Nothing
  is fed without an active, available worker (``outcome="off"``), and a
  feed stops early when the worker turns off meanwhile
  (``outcome="stopped"``).
- **Season** (:func:`season_year`, JST): Dec 1 – Jan 31. December feeds the
  current year, January the year before. Outside it nothing is fed in the
  background (``outcome="off_season"``). A recap the fan opens is fed by
  ``recap.build_member_recap`` itself at ``P_RECAP``, any time of the year.
- :func:`request_service_safely`: the sync hook (after the index build).
  :func:`feed_at_startup`: once, :data:`STARTUP_DELAY_S` after start-up,
  oshi services first. Both go through one guard per service: while a feed
  of a service runs, a new request for it only marks it for one more pass
  (``outcome="coalesced"``), which starts when the running one ends. So at
  most one feed per service runs and at most one waits, however many syncs
  end meanwhile.
- :func:`photo_job` / :func:`request_photo`: one photo at ``P_PICK``, for the
  poster picker's photos outside the pool (R4).

Logs carry codes and counts only: ``faces.feed`` (``service``, ``outcome``;
when queued also ``year``, ``members``, ``pool`` (jobs before the store
filter), ``jobs`` (jobs queued) and ``store_failed``) and
``faces.feed_failed`` (``error_type``).
"""

from __future__ import annotations

import asyncio
import sqlite3
from collections.abc import Sequence
from datetime import date, datetime, timezone
from pathlib import Path

import structlog

from backend.services.background_tasks import track_background_task
from backend.services.memories import facts as mf
from backend.services.memories import index as mi
from backend.services.memories import oshi as oshi_mod
from backend.services.memories import people, recap
from backend.services.memories import recap_inputs as ri
from backend.services.memories.faces import worker as face_worker
from backend.services.memories.faces.worker import (
    P_BACKGROUND,
    P_OSHI,
    P_PICK,
    FaceJob,
)
from backend.services.memories.selection import JST

logger = structlog.get_logger(__name__)

STARTUP_DELAY_S = 60.0

# Event-loop state of the per-service guard (see the module docstring).
_running: set[str] = set()
_again: set[str] = set()


def _now() -> datetime:
    return datetime.now(timezone.utc)


def season_year(today: date) -> int | None:
    """The recap year fed in the background on ``today`` (a JST date), else ``None``."""
    if today.month == 12:
        return today.year
    if today.month == 1:
        return today.year - 1
    return None


async def feed_service(service: str, *, now: datetime, year: int | None = None) -> int:
    """Queue the pools of one service's recap members; returns the jobs queued.

    ``year`` overrides the season (``now`` must be aware).
    """
    fw = face_worker.active()
    if fw is None or not fw.available():
        logger.info("faces.feed", service=service, outcome="off")
        return 0
    yr = year if year is not None else season_year(now.astimezone(JST).date())
    if yr is None:
        logger.info("faces.feed", service=service, outcome="off_season")
        return 0
    sdd = people.service_data_dir(service)
    summaries = await mi.list_members(sdd)
    oshi = await oshi_mod.oshi_names(service)
    model = fw.model_id
    queued = members = pool = store_failed = 0
    outcome = "queued"
    for s in sorted(
        summaries, key=lambda s: (s.name_norm not in oshi, people.person_key(s))
    ):
        if not fw.available():
            outcome = "stopped"
            break
        tagged = await mf.get_person_facts(sdd, s)
        window = await asyncio.to_thread(ri.window_items, tagged, yr, now)
        if recap.tier_for(len(window)) not in recap.RECAP_TIERS:
            continue
        jobs = await asyncio.to_thread(ri.face_jobs_for, sdd, s, tagged, yr, now)
        try:
            todo = await asyncio.to_thread(ri.pending_jobs, jobs, model)
        except sqlite3.Error:
            store_failed += 1
            continue
        members += 1
        pool += len(jobs)
        if todo:
            queued += fw.enqueue(todo, P_OSHI if s.name_norm in oshi else P_BACKGROUND)
    logger.info(
        "faces.feed",
        service=service,
        year=yr,
        members=members,
        pool=pool,
        jobs=queued,
        store_failed=store_failed,
        outcome=outcome,
    )
    return queued


async def _feed_logged(service: str) -> int:
    try:
        return await feed_service(service, now=_now())
    except Exception as exc:  # noqa: BLE001 - a feed never fails its caller
        logger.warning("faces.feed_failed", error_type=type(exc).__name__)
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
    """Schedule a feed of ``service`` (on the loop thread); never raises."""
    try:
        track_background_task(_feed_guarded(service), name="faces_feed")
    except Exception as exc:  # noqa: BLE001
        logger.warning("faces.feed_failed", error_type=type(exc).__name__)


async def _oshi_services() -> list[str]:
    from backend.services.media_pregen import default_oshi_services

    return await default_oshi_services()


async def feed_at_startup(
    services: Sequence[str], *, delay_s: float = STARTUP_DELAY_S
) -> int:
    """In season, feed every service once after ``delay_s``, oshi services first."""
    if season_year(_now().astimezone(JST).date()) is None:
        return 0
    await asyncio.sleep(delay_s)
    first = [s for s in await _oshi_services() if s in services]
    total = 0
    for service in [*first, *(s for s in services if s not in first)]:
        total += await _feed_guarded(service)
    return total


def photo_job(
    service_data_dir: Path, member_dir: str, media_file: str
) -> FaceJob | None:
    """The ``P_PICK`` job of one photo; ``None`` for an unusable ``media_file``."""
    rel = people.media_rel(media_file)
    if rel is None:
        return None
    return FaceJob(
        "photo", str(service_data_dir), member_dir, rel, service_data_dir / rel
    )


def request_photo(job: FaceJob) -> bool:
    """Queue one photo at ``P_PICK``; ``False`` without a worker."""
    fw = face_worker.active()
    if fw is None or not fw.available():
        return False
    fw.enqueue([job], P_PICK)  # 0 when already queued at P_PICK: still accepted
    return True
