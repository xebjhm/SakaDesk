"""The background preparation of the season's year recap (design 2026-12-23 §1, §2, §5).

In the recap season (:func:`prep_season_year`, JST: December prepares the
current year, January the year before; never a past year otherwise) one
**pass** for one service builds, through the same functions the Memories
routes call, so that every row and in-process entry it leaves is the one
the page then reads:

1. the years shelf (``recap.recap_years_checked``); a shelf that is not
   whole stops the pass (``prep.skip`` ``reason=years_incomplete``), and so
   does a season year that is not on it (``reason=year_not_on_shelf``);
2. the group overview (``recap.members_overview_checked``); one that is not
   whole stops the pass (``reason=overview_incomplete``);
3. every member the overview lists with a ``full`` or ``standard`` tier,
   one at a time, resolved as the route resolves her
   (``people.resolve_person`` on her ``member_path``) and built through the
   member build's background mode (``recap.prep_member_recap``: its face
   jobs queued at background priority, never awaited);
4. the "My year" poster (``recap_personal.personal_poster_checked``).

Nothing new is stored and no key changes: what each builder stores, and
what it serves without storing, is its own rule.

**Background priority.** Before each step and before each member the pass
asks ``media_pregen.default_is_busy`` and stops when it names a reason
(``prep.yield``, ``reason``, ``step``), except ``budget_full`` (the
thumbnail cache's own limit, which the face worker ignores too); a check
that raises counts as not busy (``prep.busy_check_failed``,
``error_type``), as in the face worker. A stopped pass is **owed**: the
next wake of any service also requests it (``prep.wake``
``source=owed``). After ``begin_shutdown`` the check answers
``shutdown``, so a pass stops at its next checkpoint.

**One pass per service.** :func:`request_safely` (any wake) schedules a
pass of one service as a tracked task; a request while one runs marks one
more pass, which starts when the running one ends (``prep.wake``
``outcome=coalesced``), the face feed's pattern. Requests are refused
before :func:`start` and after :func:`stop` (``prep.skip``
``reason=not_started``). A pass that raises is contained (``prep.failed``,
``stage=pass``, ``error_type``); so is a request that cannot be scheduled
(``stage=request``). One member whose build raises never stops the others
(``prep.member_failed`` ``reason=build_error``, ``error_type``).

**Members** (from ``recap.PrepOutcome``, never from a read health
collected around the call: a joined build's reads count only in its
first caller's context):

- ``stored`` and ``not_eligible``, and ``served_unstored`` with
  ``faces_failed`` (the face step failed for good: her recap works without
  faces): built (``prep.member_built``, ``reason`` the outcome's reason);
- ``faces_pending``: waiting (``prep.member_wait``
  ``reason=faces_pending``), left for a later pass;
- ``failed_read``, any other ``served_unstored`` (``choice_unreadable``,
  ``uncacheable``, ``cache_write_failed``: the row is not stored, so the
  page builds again), a member the listing misses (``rooms_unlisted``,
  ``member_not_found``) and a build that raised: failed
  (``prep.member_failed``, ``reason``).

**Prepared** (:func:`prepared`): the last pass of the JST day that
**ended** (ran to its end, not stopped, not cancelled) for that service
and year saw the shelf, the overview and the poster whole (a poster
that is whole and not offered is legitimately absent), and no failed
member. A member left waiting counts only while the face worker still has
jobs of that service (``FaceWorker.pending_for``); with none left she
counts as built with what there is. A pass that stopped leaves the day's
earlier answer as it was. The answer lives in process, per (service,
year, JST date): after a restart, and from JST midnight, it is false until
a pass ends. Each pass that ends prepared calls every :func:`on_prepared`
listener once, on the event loop (a listener that raises:
``prep.listener_failed``, ``service``, ``error_type``).

**Lifecycle** (:func:`start`, :func:`stop`): requests are taken from
:func:`start` on; :func:`stop` refuses later ones and cancels the passes
in flight. A service without its archive folder is skipped (``prep.skip``
``reason=no_archive``).

Logs carry codes, ids and counts only: ``prep.wake`` (``service``,
``source``, ``outcome`` ``scheduled`` / ``coalesced``), ``prep.skip``
(``service``, ``reason``), ``prep.yield`` (``service``, ``reason``,
``step``, ``built``, ``waiting``, ``failed``), ``prep.member_built`` /
``prep.member_wait`` / ``prep.member_failed`` (``service``,
``member_id``, ``reason``, ``elapsed_ms``), ``prep.done`` (``service``,
``year``, ``members``, ``built``, ``waiting``, ``failed``, ``elapsed_ms``,
``prepared``), ``prep.failed``, ``prep.busy_check_failed`` and
``prep.listener_failed``.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import date, datetime, timezone
from pathlib import Path

import structlog

from backend.services.background_tasks import track_background_task
from backend.services.memories import people, recap, recap_personal
from backend.services.memories.recap import RECAP_TIERS, PrepOutcome
from backend.services.memories.selection import JST

logger = structlog.get_logger(__name__)

STARTUP_DELAY_S = 90.0  # after the face feed's own 60 s start-up delay
MAX_SLEEP_S = 900.0  # the longest wait between two looks at the JST date
_NOT_BUSY = (None, "budget_full")  # the face worker ignores the thumbnail budget too
_BUILT_UNSTORED = ("faces_failed",)  # served_unstored reasons that count as built

PreparedListener = Callable[[str, int], None]


@dataclass(frozen=True)
class _Ended:
    """The last pass of a JST day that ran to its end, for one (service, year)."""

    service_dir: str
    whole: bool  # shelf, overview, poster whole and no failed member
    waiting: int  # members left with face jobs pending


# Event-loop state: the answers of today, the per-service guard, the
# listeners and the service's own tasks.
_ended: dict[tuple[str, int, date], _Ended] = {}
_running: set[str] = set()
_again: set[str] = set()
_owed: set[str] = set()
_listeners: list[PreparedListener] = []
_tasks: set[asyncio.Task[None]] = set()
_services: list[str] = []
_wake_task: asyncio.Task[None] | None = None
_loop: asyncio.AbstractEventLoop | None = None
_sleep = asyncio.sleep
_clock = time.perf_counter


def _reset_for_tests() -> None:
    global _wake_task, _loop
    _ended.clear()
    _running.clear()
    _again.clear()
    _owed.clear()
    _listeners.clear()
    _tasks.clear()
    _services.clear()
    _wake_task = None
    _loop = None


def _now() -> datetime:
    return datetime.now(timezone.utc)


def prep_season_year(today: date) -> int | None:
    """The recap year the pass prepares on ``today`` (a JST date), else ``None``.

    December 1 - January 31: December prepares the current year, January the
    year before. The face feed starts earlier (``faces.feed.feed_season_year``).
    """
    if today.month == 12:
        return today.year
    if today.month == 1:
        return today.year - 1
    return None


def _ms(started: float) -> int:
    return round((_clock() - started) * 1000)


def _is_busy() -> str | None:
    from backend.services.media_pregen import default_is_busy

    return default_is_busy()


def _busy() -> str | None:
    """Why the pass must stop now, or ``None`` (see the module docstring)."""
    try:
        reason = _is_busy()
    except Exception as exc:  # noqa: BLE001 - a broken check never stops the pass
        logger.warning("prep.busy_check_failed", error_type=type(exc).__name__)
        return None
    return None if reason in _NOT_BUSY else reason


def _worker_jobs(service_dir: str) -> int:
    """Jobs the face worker still holds for ``service_dir``; 0 without a worker."""
    try:
        from backend.services.memories.faces import worker as face_worker
    except Exception:  # noqa: BLE001 - the face modules cannot be imported: faces off
        return 0
    w = face_worker.active()
    if w is None or not w.available():
        return 0
    return w.pending_for(service_dir)


# --- the answer ------------------------------------------------------------------


def prepared(service: str, year: int, *, now: datetime | None = None) -> bool:
    """Whether ``year`` of ``service`` is prepared on the JST day of ``now``.

    ``now`` (aware) defaults to the clock. See the module docstring.
    """
    today = (now if now is not None else _now()).astimezone(JST).date()
    ended = _ended.get((service, year, today))
    if ended is None or not ended.whole:
        return False
    return ended.waiting == 0 or _worker_jobs(ended.service_dir) == 0


def on_prepared(listener: PreparedListener) -> Callable[[], None]:
    """Call ``listener(service, year)`` after each pass that ends prepared.

    Called on the event loop, once per such pass. Returns the function that
    removes it again.
    """
    _listeners.append(listener)

    def remove() -> None:
        if listener in _listeners:
            _listeners.remove(listener)

    return remove


def _tell(service: str, year: int) -> None:
    for listener in list(_listeners):
        try:
            listener(service, year)
        except Exception as exc:  # noqa: BLE001 - a listener never fails the pass
            logger.warning(
                "prep.listener_failed", service=service, error_type=type(exc).__name__
            )


# --- one pass --------------------------------------------------------------------


@dataclass
class _Tally:
    members: int = 0
    built: int = 0
    waiting: int = 0
    failed: int = 0


def _stopped(service: str, step: str, tally: _Tally) -> bool:
    """Check the busy state before ``step``; ``True`` (and owed) when the pass must stop."""
    reason = _busy()
    if reason is None:
        return False
    _owed.add(service)
    logger.info(
        "prep.yield",
        service=service,
        reason=reason,
        step=step,
        built=tally.built,
        waiting=tally.waiting,
        failed=tally.failed,
    )
    return True


def _skip(service: str, reason: str) -> None:
    logger.info("prep.skip", service=service, reason=reason)


async def run_pass(service: str) -> bool:
    """One pass of ``service`` (unguarded); ``True`` when it ended prepared."""
    started = _clock()
    now = _now()
    today = now.astimezone(JST).date()
    year = prep_season_year(today)
    if year is None:
        _skip(service, "out_of_season")
        return False
    try:
        sdd = people.service_data_dir(service)
    except ValueError:
        _skip(service, "unknown_service")
        return False
    if not await asyncio.to_thread(sdd.is_dir):
        _skip(service, "no_archive")
        return False
    tally = _Tally()
    _owed.discard(service)

    def end(whole: bool) -> bool:
        _ended[(service, year, today)] = _Ended(str(sdd), whole, tally.waiting)
        for key in [k for k in _ended if k[2] != today]:
            del _ended[key]  # only today's answers are ever read
        return prepared(service, year, now=now)

    if _stopped(service, "years", tally):
        return False
    years, whole = await recap.recap_years_checked(sdd, now=now)
    if not whole:
        _skip(service, "years_incomplete")
        return end(False)
    if year not in years:
        _skip(service, "year_not_on_shelf")
        return end(False)
    if _stopped(service, "overview", tally):
        return False
    overview, whole = await recap.members_overview_checked(service, sdd, year, now=now)
    if not whole:
        _skip(service, "overview_incomplete")
        return end(False)
    for row in overview.get("members", []):
        if row.get("tier") not in RECAP_TIERS:
            continue
        if _stopped(service, "member", tally):
            return False
        tally.members += 1
        await _member(service, sdd, row, year, now, tally)
    if _stopped(service, "poster", tally):
        return False
    _, poster_whole = await recap_personal.personal_poster_checked(
        service, sdd, year, now=now
    )
    ok = end(poster_whole and tally.failed == 0)
    logger.info(
        "prep.done",
        service=service,
        year=year,
        members=tally.members,
        built=tally.built,
        waiting=tally.waiting,
        failed=tally.failed,
        elapsed_ms=_ms(started),
        prepared=ok,
    )
    if ok:
        _tell(service, year)
    return ok


async def _member(
    service: str,
    sdd: Path,
    row: dict,
    year: int,
    now: datetime,
    tally: _Tally,
) -> None:
    """Build one listed member through the background mode and count her."""
    started = _clock()
    member_id = row.get("member_id")

    def failed(reason: str, **extra: str) -> None:
        tally.failed += 1
        logger.info(
            "prep.member_failed",
            service=service,
            member_id=member_id,
            reason=reason,
            elapsed_ms=_ms(started),
            **extra,
        )

    try:
        summary = await people.resolve_person(sdd, str(row.get("member_path")))
    except people.RoomsUnlisted:
        return failed("rooms_unlisted")
    except Exception as exc:  # noqa: BLE001 - one member never stops the others
        return failed("resolve_error", error_type=type(exc).__name__)
    if summary is None:
        return failed("member_not_found")
    try:
        out: PrepOutcome = await recap.prep_member_recap(
            service, sdd, summary, year, now=now
        )
    except Exception as exc:  # noqa: BLE001 - one member never stops the others
        return failed("build_error", error_type=type(exc).__name__)
    if out.code == "faces_pending":
        tally.waiting += 1
        logger.info(
            "prep.member_wait",
            service=service,
            member_id=member_id,
            reason="faces_pending",
            elapsed_ms=_ms(started),
        )
        return None
    built = out.code in ("stored", "not_eligible") or (
        out.code == "served_unstored" and out.reason in _BUILT_UNSTORED
    )
    if not built:
        return failed(out.reason)
    tally.built += 1
    logger.info(
        "prep.member_built",
        service=service,
        member_id=member_id,
        reason=out.reason,
        elapsed_ms=_ms(started),
    )
    return None


# --- requests --------------------------------------------------------------------


async def _pass_logged(service: str) -> None:
    try:
        await run_pass(service)
    except Exception as exc:  # noqa: BLE001 - a pass never fails its wake
        logger.warning(
            "prep.failed", stage="pass", service=service, error_type=type(exc).__name__
        )


async def _guarded(service: str) -> None:
    """Passes of ``service`` while requests keep coming (it is in ``_running``)."""
    try:
        while True:
            _again.discard(service)
            await _pass_logged(service)
            if service not in _again:
                return
    finally:
        _running.discard(service)
        _again.discard(service)


def _claim(service: str, source: str) -> bool:
    """``True`` when the caller runs the pass; else one more pass is marked."""
    if service in _running:
        _again.add(service)
        logger.info("prep.wake", service=service, source=source, outcome="coalesced")
        return False
    _running.add(service)
    logger.info("prep.wake", service=service, source=source, outcome="scheduled")
    return True


def _schedule(service: str, source: str) -> None:
    if not _claim(service, source):
        return
    coro = _guarded(service)
    try:
        task = track_background_task(coro, name="recap_prep")
    except BaseException:
        coro.close()
        _running.discard(service)
        raise
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)


def request_safely(service: str, *, source: str) -> None:
    """Request a pass of ``service`` (on the loop thread); never raises.

    ``source`` is the wake's code (``sync``, ``faces_drained``, ...). The
    services owed a pass that stopped are requested with it. See the module
    docstring for the guard and the refusals.
    """
    try:
        if _loop is None:
            _skip(service, "not_started")
            return
        _schedule(service, source)
        for owed in sorted(_owed - {service}):
            _schedule(owed, "owed")
    except Exception as exc:  # noqa: BLE001 - a wake never fails its caller
        logger.warning(
            "prep.failed",
            stage="request",
            service=service,
            error_type=type(exc).__name__,
        )


# --- lifecycle -------------------------------------------------------------------


def start(services: Sequence[str]) -> None:
    """Accept requests for ``services`` on the running loop. Idempotent."""
    global _loop
    if _loop is not None:
        return
    _loop = asyncio.get_running_loop()
    _services[:] = list(services)


async def stop() -> None:
    """Refuse later requests, cancel the passes in flight and wait for them.

    A cancelled pass records nothing: only a pass that ran to its end
    changes :func:`prepared`.
    """
    global _loop, _wake_task
    _loop = None
    tasks = [t for t in (_wake_task, *_tasks) if t is not None]
    _wake_task = None
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    _tasks.clear()
