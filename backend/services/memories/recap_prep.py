"""The background preparation of the season's year recap (design 2026-12-23 §1, §2, §5).

In the recap season (:func:`prep_season_year`, JST: December prepares the
current year, January the year before; never a past year otherwise) one
**pass** for one service builds, through the same functions the Memories
routes call, so that every row and in-process entry it leaves is the one
the page then reads:

1. the years shelf (``recap.recap_years_checked``); a shelf that is not
   whole stops the pass (``prep.skip`` ``reason=years_incomplete``), and so
   does a season year that is not on it (``reason=year_not_on_shelf``);
2. the group overview (``recap.members_overview_checked``), built over the
   pass's one room listing (``index.list_members_checked``, passed as its
   ``listing``); one that is not whole, the listing included, stops the
   pass (``reason=overview_incomplete``);
3. every member the overview lists with a ``full`` or ``standard`` tier,
   one at a time, resolved from that same whole listing
   (``people.person_in_listing`` on her ``member_path``, the route's own
   path check), so a member counts only when the listing she was resolved
   from was whole, and built through the member build's background mode
   (``recap.prep_member_recap``: its face jobs queued at background
   priority, never awaited);
4. the "My year" poster (``recap_personal.personal_poster_checked``).

So a pass over members whose stored rows are all current lists the rooms
three times, whatever the number of members: the years shelf and the
poster each list them themselves (neither takes a caller's listing), and
the pass once for the overview and the members. Each member that is built
(her row missing or no longer current) adds one listing: her build's
quiet-days scan makes its own, in the pinned ``recap`` module.

Nothing new is stored and no key changes: what each builder stores, and
what it serves without storing, is its own rule.

**Background priority.** Before each step and before each member the pass
asks ``media_pregen.default_is_busy`` and stops when it names a reason
(``prep.yield``, ``reason``, ``step``), except ``budget_full`` (the
thumbnail cache's own limit, which the face worker ignores too); a check
that raises counts as not busy (``prep.busy_check_failed``,
``error_type``), as in the face worker. A stopped pass is **owed** (one
that stopped for ``shutdown`` too): the next request of any service
through :func:`request_safely` (the ``sync`` wake; the start-up, midnight
and drained wakes run a pass of every service anyway) also
asks for the owed passes (``prep.wake`` ``source=owed``), and they are
asked for again on their own: a pass that stops for any reason but
``shutdown`` starts the one timer for owed passes
(``recap_prep_retry``, a tracked task; at most one is alive, none is
started while nothing is owed, none before :func:`start` or after
:func:`stop`; it ends at its first look that finds nothing owed, so it can
outlive the owed set by one :data:`RETRY_AFTER_S` sleep). Every
:data:`RETRY_AFTER_S` it asks the busy check again; while the app is still
busy the services stay owed and it logs only ``prep.retry_wait`` at debug
(``reason``, ``owed``), since that can last for hours while the app is in
use. Once the check names no reason (or only ``budget_full``) it asks for
every owed pass (``prep.wake`` ``source=retry``; out of season one is no
longer owed instead); a retry brings no new data, so it drops no answer.
**The owed passes run one at a time**, whoever asks for them (the
``owed`` wake or the timer): one tracked task (``recap_prep_owed``) runs
them one after another, sorted, each service once per run, as the
start-up and midnight wakes run theirs; while it runs, another ask only
returns, and it takes every service owed when it gets to it (but the
service whose request started it, which runs its own pass beside it).
When that task cannot be started the services stay owed: a request
contains it as any (``stage=request``), the timer logs ``prep.failed``
``stage=retry`` (no service, as when the timer itself cannot be started)
and its next look starts it. A pass is no longer owed from its
start, so one that returns before its first check (out of season, an
unknown service, the archive away) is not retried; its next real wake
runs it. A pass that stops again stays owed until the timer's next look
or a run of owed passes that has not run it yet. The timer's looks are
:data:`RETRY_AFTER_S` apart (each sleep starts when the previous look
ends), so that bound holds between two looks, not from the moment a pass
stopped: a pass that stops late in a sleep is looked at again seconds
later, and a service that becomes owed while a run is going, and that
the run has not run yet, is taken by that run when it gets to it.
The timer ends when nothing is owed
after a look, when the check answers ``shutdown`` (never retried), and at
:func:`stop`. After ``begin_shutdown`` the check answers ``shutdown``, so
a pass stops at its next checkpoint.

**One pass per service.** :func:`request_safely` (the ``sync`` wake)
schedules a pass of its service as a tracked task (``recap_prep``); the
start-up and midnight wakes run theirs inside the wake task, the owed
passes inside theirs (see above) and the drained passes inside theirs
(see **Wakes**). Whoever asks, a
request while a pass of that service runs marks one more pass, which
starts when the running one ends (``prep.wake`` ``outcome=coalesced``),
the face feed's pattern. Requests are refused
before :func:`start` and after :func:`stop` (``prep.skip``
``reason=not_started``), and out of season, when no wake runs a pass at
all (``prep.skip`` ``reason=out_of_season``, at info the first time per
service, then at debug, as the face feed's quiet outcomes; a pass that
starts out of season logs it at info). A pass that raises is contained
(``prep.failed``, ``stage=pass``, ``error_type``) and drops the service's
answers (see **Prepared**). A request that cannot be scheduled is
contained too (``prep.failed``, ``stage=request``); it drops answers only
as any request of its source does (a :data:`FRESH_DATA_SOURCES` request
drops them before it is scheduled). One member whose build raises never stops the others
(``prep.member_failed`` ``reason=build_error``, ``error_type``).

**Members** (from ``recap.PrepOutcome``, never from a read health
collected around the call: a joined build's reads count only in its
first caller's context):

- ``stored`` with reason ``hit`` (her stored row was current): built and
  **current**, with no line of her own (``prep.done`` counts her in
  ``built`` and in ``current``);
- any other ``stored``, ``not_eligible``, and ``served_unstored`` with
  ``faces_failed`` (the face step failed for good: her recap works without
  faces): built (``prep.member_built``, ``reason`` the outcome's reason);
- ``faces_pending``: waiting (``prep.member_wait``
  ``reason=faces_pending``), left for a later pass;
- ``failed_read``, any other ``served_unstored`` (``choice_unreadable``,
  ``uncacheable``, ``cache_write_failed``: the row is not stored, so the
  page builds again), a member the whole listing does not hold
  (``member_not_found``), one whose lookup raised (``resolve_error``,
  ``error_type``) and a build that raised: failed (``prep.member_failed``,
  ``reason``).

Each member's step runs inside ``held_log.hold``: the lines its reads
write through ``held_log`` (``memories_person_resolved`` and each room's
``memory_index_hit``) are dropped for a current member and written, before
her own line, for every other one; they are written when her step ends and
carry that time, so they follow lines written meanwhile outside the hold
(the pinned module's own, for one) although they were made before them.
The page's own requests write them as before. The pinned ``recap`` module
still writes ``recap.cache`` and ``recap.prep_build`` for every member, so
a pass over unchanged data costs those two lines per member and a few per
pass.

**Prepared** (:func:`prepared`): the last pass of the JST day that
**ended** (not stopped by a busy app, not cancelled; a ``prep.skip`` for
the shelf or the overview ends it not prepared) for that service and
year saw the shelf with the year on it, the overview and the poster whole
(a poster that is whole and not offered is legitimately absent), and no
failed member, and no face row was stored since that pass started. A
member left waiting keeps it false while the face worker still has jobs of
that service folder (``FaceWorker.pending_for``); with none left she
counts as built with what there is, and :func:`prepared` turns true with
no :func:`on_prepared` call when those jobs stored no row (a stretch that
stored no face row is no wake); when they stored one, the rule below keeps
it false until a later pass ends prepared. **A face row voids every
answer.** Every stored member row is keyed on the faces token, one
counter for the whole face store, and the identity rule reads the faces
of every service under the output folder, so a face row stored for any
service, at any priority (a page request's too), leaves the stored member
rows of every service stale. :func:`prepared` compares the face worker's
count of stored rows (``worker.rows_stored``) with the count the pass read
when it started: it is false, for every service, from the moment the
worker counts a row (see :func:`prepared` for the one read that can still
see true) until a pass of that service that started after the row ends
prepared. A pass during which a row is stored therefore leaves its answer
false (its ``prep.done`` says ``prepared=False``) and tells no listener;
once the face worker's whole queue has run dry, its drained wake asks for
a pass of every service in season (see **Wakes**). A known limit: the
faces token also changes when the face worker turns unavailable (a failed
load or a crash: every later build is one without faces), and the worker
tells of that turn only when its stretch had stored a row. When it had
stored none the count does not move, so the answers stay true and each
member's row is built again, without faces, when first opened, until a
sync's request or the next JST day drops them. A pass that stopped
for a busy app leaves the day's earlier answer as it was, unless
something dropped it or a face row voided it. A wake that follows new
data (:data:`FRESH_DATA_SOURCES`: ``sync``, new messages of its service;
``faces_drained``, new face rows, for every service in season), a pass
that raised and a pass that finds no archive folder each drop every
answer of the service (``prep.forget``, ``service``, ``reason`` the
source, ``pass_failed`` or ``no_archive``, ``answers``), so it is false
until a pass that read the new data ends prepared. A pass in flight when
its service's answers are dropped records no answer when it ends
(``prep.skip`` ``reason=data_changed``; its ``prep.done`` says
``prepared=False``): it read the older data. The wakes ``startup``,
``midnight``, ``owed`` and ``retry`` bring no new data and drop nothing
(at start-up and at a new JST day there is no answer of that day yet).
Whatever the answer, :func:`prepared`
is false while a sync writes the service or its Memories refresh is
pending (``index.refresh_pending`` on the service folder of the pass that
gave it). Every sync that opened its writing mark then makes its own
``sync`` request, which drops the answer: a sync that completed after its
refresh's mark ends, whatever the refresh's outcome (at once when the
refresh cannot be scheduled); one that ended otherwise (cancelled, a
session that expired or could not be refreshed, any error) as its writing
mark closes, except during shutdown, when nothing may be scheduled
(``recap_prep_request_skipped`` ``reason=shutdown`` from the sync
service; the answer ends with the process). A sync that stops before it
opens the mark changes nothing. A Verify & Fix run that reached a repair
step (it may have written media and ``messages.json``) ends the same way
as a sync that did not complete, whether the repair finished, failed or
was cancelled, with the same exception during shutdown; one that reached
no repair step drops nothing. A repair has no writing mark, so nothing
holds the answer while it runs: one given before the run stays true until
that closing request, and a pass that ends meanwhile can end prepared over
data the repair is still writing. The fan's own actions that move a member's
key (a favourite added or removed, a poster choice stored or cleared)
drop no answer: it stays as it was, and those rows are built again when
first opened. (A face row is not such a write: it voids every answer, see
above.) The answer lives in process, per
(service, year, JST date): after a restart, and from JST midnight, it is
false until a pass ends; a pass drops only the answers of days before its
own. Each pass that ends prepared calls every :func:`on_prepared`
listener once, on the event loop (a listener that raises:
``prep.listener_failed``, ``service``, ``error_type``).

**Wakes** (:func:`start`, :func:`stop`; the app starts it in ``lifespan``
behind ``scheduler_allowed_in_env`` and stops it before the write
barrier). One tracked task (``recap_prep_wakes``) waits
:data:`STARTUP_DELAY_S` (after the face feed's own start-up delay), reads
the JST date (before the passes, so passes that cross midnight do not cost
that day's midnight wake), then runs a pass of every service, oshi services first
(``media_pregen.default_oshi_services``), one after another
(``source=startup``; "every service" is each one given to :func:`start`
and each one :func:`request_safely` was called for since, in season or
not); then it sleeps until JST midnight (at most
:data:`MAX_SLEEP_S` at a time, so a clock change or a resume is seen) and,
once per new JST day, asks the face feed for every service in the same
order (``faces.feed.request_service_safely``; the feed decides its own
season; a feed module that cannot be imported logs ``prep.failed``
``stage=feed``) and runs a pass of every service again
(``source=midnight``). Other wakes: the sync service's requests
(``source=sync``: at the end of a completed sync's Memories refresh,
``sync_service._refresh_memories``, or at once when that refresh cannot
be scheduled; as the writing mark of a sync that did not complete closes;
and at the end of a Verify & Fix run that reached a repair step, see
**Prepared**); the face worker's
whole queue running dry (no job of any service folder, at any priority,
left) after a stretch that stored a face row (``source=faces_drained``;
a stretch that stored nothing is no wake, so a job that keeps failing
never loops), or the worker turning unavailable in such a stretch; and
the owed passes' timer (``source=retry``, see **Background priority**).
:func:`start` sets the worker's drained listener (``prep.failed``
``stage=drained_hook`` when the face modules cannot be imported: no such
wake then), which hops from the face thread to the loop
(``prep.drained_dropped``, ``reason`` ``not_started`` or ``loop_closed``,
info the first time each and then debug, when the wake cannot reach the
loop). There the wake drops the answers of every service in season
(``prep.forget`` ``reason=faces_drained``, one line per service that had
one) and marks each **due**; one tracked task (``recap_prep_drained``)
runs the due services, sorted, one after another, each through the same
guard as any pass (``prep.wake`` ``source=faces_drained``). While it runs
another drained wake only marks services due again: one still due is not
run twice, one it has already run is run once more. So one stretch gives
at most one pass per service. When that task cannot be started the due
services become owed (``prep.failed`` ``stage=drained``, the timer
armed). The passes ask for nothing themselves: a pass whose builds queue
no face job that stores a row leads to no further pass. :func:`stop`
clears the listener, cancels the wakes, the timer, the owed and the
drained passes' tasks and the passes in flight and waits for them. A
service without its archive folder (deleted, or away with its drive) is skipped
(``prep.skip`` ``reason=no_archive``) and its answers are dropped
(``prep.forget`` ``reason=no_archive``): nothing of it could be checked.

Logs carry codes, ids and counts only: ``prep.wake`` (``service``,
``source``, ``outcome`` ``scheduled`` / ``coalesced``), ``prep.skip``
(``service``, ``reason``), ``prep.yield`` (``service``, ``reason``,
``step``, ``built``, ``waiting``, ``failed``), ``prep.member_built`` /
``prep.member_wait`` / ``prep.member_failed`` (``service``,
``member_id``, ``reason``, ``elapsed_ms``), ``prep.done`` (``service``,
``year``, ``members``, ``built``, ``current``, ``waiting``, ``failed``,
``elapsed_ms``, ``prepared``), ``prep.forget`` (``service``, ``reason``, ``answers``),
``prep.retry_wait`` (debug: ``reason``, ``owed``), ``prep.failed``
(``stage`` ``pass`` / ``request`` / ``retry`` / ``feed`` / ``drained`` /
``drained_hook``, and ``sync_hook`` from the sync service; ``service``,
``error_type``), ``prep.busy_check_failed``, ``prep.listener_failed``,
``prep.drained_dropped`` (``reason``) and ``prep.faces_unavailable``
(``error_type``: the face modules cannot be imported, so no worker holds a
job or stores a row; info once, then debug, since the notifier asks on
every tick).
``prep.wake`` sources: ``startup``, ``midnight``, ``sync``,
``faces_drained``, ``owed`` and ``retry``.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from datetime import time as dt_time
from pathlib import Path

import structlog

from backend.services.background_tasks import track_background_task
from backend.services.memories import held_log, people, recap, recap_personal
from backend.services.memories import index as mi
from backend.services.memories.recap import RECAP_TIERS, PrepOutcome
from backend.services.memories.selection import JST

logger = structlog.get_logger(__name__)

STARTUP_DELAY_S = 90.0  # after the face feed's own 60 s start-up delay
MAX_SLEEP_S = 900.0  # the longest wait between two looks at the JST date
# How long an owed pass waits before the app is asked again whether it is
# still busy: a blog backup after a sync lasts seconds, a foreground request
# holds the app 3 s; 30 s keeps the retry rare while the app is in use.
RETRY_AFTER_S = 30.0
_NOT_BUSY = (None, "budget_full")  # the face worker ignores the thumbnail budget too
_BUILT_UNSTORED = ("faces_failed",)  # served_unstored reasons that count as built
# Wake sources that follow new data: every answer of the service is dropped.
# No caller in the app sends ``faces_drained`` through ``request_safely`` any
# more: the drained wake drops the answers itself (``_drained``).
FRESH_DATA_SOURCES = ("sync", "faces_drained")

PreparedListener = Callable[[str, int], None]


@dataclass(frozen=True)
class _Ended:
    """The last pass of a JST day that ended, for one (service, year)."""

    service_dir: str
    whole: bool  # shelf with the year, overview, poster whole; no failed member
    waiting: int  # members left with face jobs pending
    faces: int  # the face worker's stored-row count when the pass started


# Event-loop state: the answers (today's, and at most the older days' a
# pass has not dropped yet), the per-service guard, the data epochs, the
# quiet skips, the listeners and the service's own tasks. One exception:
# ``_on_drained`` runs on the face thread and may add to ``_told`` (through
# ``_once``); a set's ``add`` is atomic under the interpreter lock, and the
# worst a race costs is one more info line where a debug one was due.
_ended: dict[tuple[str, int, date], _Ended] = {}
_running: set[str] = set()
_again: set[str] = set()
_owed: set[str] = set()
# service -> how many times its answers were dropped (every ``_forget``: a
# request with new data, a pass that raised, a pass that found no archive);
# a pass records its answer only if this did not move.
_epochs: dict[str, int] = {}
_told: set[tuple[str, str]] = set()  # quiet skips already logged at info
_listeners: list[PreparedListener] = []
_tasks: set[asyncio.Task[None]] = set()
# The services the start-up, midnight and drained wakes run: those given to
# ``start`` and those a request came for since (``_join``).
_services: list[str] = []
_wake_task: asyncio.Task[None] | None = None
_retry_task: asyncio.Task[None] | None = None  # the one timer for owed passes
_owed_task: asyncio.Task[None] | None = None  # runs the owed passes, one at a time
# Services a drained stretch asked a pass for, not yet started by the task
# that runs them one at a time (``_drained_task``).
_drained_due: set[str] = set()
_drained_task: asyncio.Task[None] | None = None
_loop: asyncio.AbstractEventLoop | None = None
_sleep = asyncio.sleep
_retry_sleep = asyncio.sleep  # the owed passes' timer (tests step it)
_clock = time.perf_counter


def _reset_for_tests() -> None:
    global _wake_task, _retry_task, _owed_task, _drained_task, _loop
    _ended.clear()
    _running.clear()
    _again.clear()
    _owed.clear()
    _drained_due.clear()
    _drained_task = None
    _epochs.clear()
    _told.clear()
    _listeners.clear()
    _tasks.clear()
    _services.clear()
    _wake_task = None
    _retry_task = None
    _owed_task = None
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


def _once(event: str, key: str, **fields: str) -> None:
    """``event`` at info the first time per ``key``, then at debug (it may
    repeat on every notifier tick or face stretch)."""
    first = ("*", key) not in _told
    _told.add(("*", key))
    (logger.info if first else logger.debug)(event, **fields)


def _worker_jobs(service_dir: str) -> int:
    """Jobs the face worker still holds for ``service_dir``; 0 without a worker
    (``prep.faces_unavailable``, ``error_type``, once, when the face modules
    cannot be imported)."""
    try:
        from backend.services.memories.faces import worker as face_worker
    except Exception as exc:  # noqa: BLE001 - the face modules cannot be imported
        _once(
            "prep.faces_unavailable", "faces_unavailable", error_type=type(exc).__name__
        )
        return 0
    w = face_worker.active()
    if w is None or not w.available():
        return 0
    return w.pending_for(service_dir)


def _faces_stored() -> int:
    """The face worker's count of stored rows (``worker.rows_stored``: no
    database read); 0 when the face modules cannot be imported (then no
    row is ever stored; ``prep.faces_unavailable`` once, as above)."""
    try:
        from backend.services.memories.faces import worker as face_worker
    except Exception as exc:  # noqa: BLE001 - the face modules cannot be imported
        _once(
            "prep.faces_unavailable", "faces_unavailable", error_type=type(exc).__name__
        )
        return 0
    return face_worker.rows_stored()


# --- the answer ------------------------------------------------------------------


def prepared(service: str, year: int, *, now: datetime | None = None) -> bool:
    """Whether ``year`` of ``service`` is prepared on the JST day of ``now``.

    ``now`` (aware) defaults to the clock. Always false while a sync writes
    the service or its Memories refresh is pending
    (``index.refresh_pending``), and false from the moment the face worker
    has stored a face row after the pass that gave the answer started
    (``worker.rows_stored`` moved; any service folder, any priority: the
    faces token every stored member row is keyed on is one counter for the
    whole face store). The worker raises that count on its thread right
    after the store's write returns, so the only read that can still see
    true over such a row is one made between that write's commit and the
    count (on the face thread, only the store's connection is closed in
    between). A face worker that turns unavailable without having stored a
    row in that stretch moves the faces token and not the count: the answer
    stays true (the module docstring's known limit). See the module
    docstring.
    """
    today = (now if now is not None else _now()).astimezone(JST).date()
    ended = _ended.get((service, year, today))
    if ended is None or not ended.whole:
        return False
    if _faces_stored() != ended.faces:
        return False  # a face row was stored since: every stored row is stale
    if mi.refresh_pending(Path(ended.service_dir)):
        return False  # its data is being written: the answer may be stale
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
    built: int = 0  # current included
    current: int = 0  # built: her stored row was current (a cache hit)
    waiting: int = 0
    failed: int = 0


def _stopped(service: str, step: str, tally: _Tally) -> bool:
    """Check the busy state before ``step``; ``True`` (and owed, with the
    retry timer armed unless the reason is ``shutdown``) when the pass must stop."""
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
    if reason != "shutdown":
        _arm_retry()
    return True


def _arm_retry() -> None:
    """Start the one timer for the owed passes, unless it runs or the service
    is not started; never raises."""
    global _retry_task
    if _loop is None or (_retry_task is not None and not _retry_task.done()):
        return
    coro = _retry_owed()
    try:
        _retry_task = track_background_task(coro, name="recap_prep_retry")
    except Exception as exc:  # noqa: BLE001 - the next wake still asks for them
        coro.close()
        logger.warning(
            "prep.failed", stage="retry", service=None, error_type=type(exc).__name__
        )


async def _retry_owed() -> None:
    """Every :data:`RETRY_AFTER_S` while a service is owed: ask the busy check,
    and once it names no reason run the owed passes, one after another
    (:func:`_run_owed_soon`, ``source=retry``; one out of season is no longer
    owed). Ends when nothing is owed after a look, on ``shutdown`` and when
    the service is stopped."""
    global _retry_task
    try:
        while True:
            await _retry_sleep(RETRY_AFTER_S)
            if _loop is None or not _owed:
                return
            reason = _busy()
            if reason == "shutdown":
                return
            if reason is not None:
                logger.debug("prep.retry_wait", reason=reason, owed=len(_owed))
                continue
            for service in sorted(_owed):
                if not _in_season(service):
                    _owed.discard(service)  # no pass runs out of season
            try:
                _run_owed_soon("retry")
            except Exception as exc:  # noqa: BLE001 - still owed: next look
                logger.warning(
                    "prep.failed",
                    stage="retry",
                    service=None,
                    error_type=type(exc).__name__,
                )
            if not _owed:
                return
    finally:
        if _retry_task is asyncio.current_task():
            _retry_task = None


def _run_owed_soon(source: str, exclude: frozenset[str] = frozenset()) -> None:
    """Run every owed service but ``exclude`` one after another, in one
    tracked task (``recap_prep_owed``). While that task runs it takes every
    service owed when it gets to it (but its own ``exclude``), so a second
    call only returns. Raises when the task cannot be created."""
    global _owed_task
    if _owed_task is not None and not _owed_task.done():
        return
    if not _owed - exclude:
        return
    coro = _run_owed(source, exclude)
    try:
        task = track_background_task(coro, name="recap_prep_owed")
    except BaseException:
        coro.close()
        raise
    _owed_task = task
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)


async def _run_owed(source: str, exclude: frozenset[str]) -> None:
    """The owed passes, sorted, one at a time; each service once per run (a
    pass that stops again stays owed for the timer's next look)."""
    global _owed_task
    tried: set[str] = set()
    try:
        while _loop is not None:
            todo = sorted(_owed - exclude - tried)
            if not todo:
                return
            service = todo[0]
            tried.add(service)
            if not _in_season(service):
                _owed.discard(service)  # no pass runs out of season
                continue
            if _claim(service, source):
                await _guarded(service)
    finally:
        if _owed_task is asyncio.current_task():
            _owed_task = None


def _skip(service: str | None, reason: str) -> None:
    logger.info("prep.skip", service=service, reason=reason)


def _skip_quiet(service: str, reason: str) -> None:
    """``prep.skip`` at info the first time per service and reason, then debug."""
    first = (service, reason) not in _told
    _told.add((service, reason))
    log = logger.info if first else logger.debug
    log("prep.skip", service=service, reason=reason)


def _in_season(service: str) -> bool:
    """Whether a wake of ``service`` may run now; out of season a quiet skip."""
    if prep_season_year(_now().astimezone(JST).date()) is not None:
        return True
    _skip_quiet(service, "out_of_season")
    return False


def _forget(service: str, reason: str) -> None:
    """Drop every answer of ``service`` and void the passes in flight for it."""
    _epochs[service] = _epochs.get(service, 0) + 1
    keys = [k for k in _ended if k[0] == service]
    for key in keys:
        del _ended[key]
    if keys:
        logger.info("prep.forget", service=service, reason=reason, answers=len(keys))


async def run_pass(service: str) -> bool:
    """One pass of ``service`` (unguarded); ``True`` when it ended prepared."""
    started = _clock()
    # No longer owed from the start: a pass that returns at a gate below (out
    # of season, unknown service, archive away) is not one a retry can help;
    # one that yields re-owes itself in ``_stopped``.
    _owed.discard(service)
    now = _now()
    today = now.astimezone(JST).date()
    year = prep_season_year(today)
    if year is None:
        _skip(service, "out_of_season")
        return False
    try:
        # it reads the settings file: off the loop
        sdd = await asyncio.to_thread(people.service_data_dir, service)
    except ValueError:
        _skip(service, "unknown_service")
        return False
    if not await asyncio.to_thread(sdd.is_dir):
        _skip(service, "no_archive")
        _forget(service, "no_archive")  # away or gone: nothing here is checked
        return False
    tally = _Tally()
    epoch = _epochs.get(service, 0)
    # Before any read of the recap's data: a row stored later voids the answer.
    faces = _faces_stored()

    def end(whole: bool) -> bool:
        if _epochs.get(service, 0) != epoch:
            _skip(service, "data_changed")  # read before new data: no answer
            return False
        _ended[(service, year, today)] = _Ended(str(sdd), whole, tally.waiting, faces)
        for key in [k for k in _ended if k[2] < today]:
            del _ended[key]  # older days are never read again
        return prepared(service, year, now=now)  # false if a face row came since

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
    # The pass's one room listing: the overview is built over it, and every
    # member is resolved from it (whole, or the overview is not whole).
    listing = await mi.list_members_checked(sdd)
    overview, whole = await recap.members_overview_checked(
        service, sdd, year, now=now, listing=listing
    )
    if not whole:
        _skip(service, "overview_incomplete")
        return end(False)
    for row in overview.get("members", []):
        if row.get("tier") not in RECAP_TIERS:
            continue
        if _stopped(service, "member", tally):
            return False
        tally.members += 1
        await _member(service, sdd, listing[0], row, year, now, tally)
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
        current=tally.current,
        waiting=tally.waiting,
        failed=tally.failed,
        elapsed_ms=_ms(started),
        prepared=ok,
    )
    if ok:
        _tell(service, year)
    return ok


_Outcome = tuple[str, str, dict[str, str]]  # kind, reason, extra fields


async def _member(
    service: str,
    sdd: Path,
    summaries: Sequence[mi.MemberSummary],
    row: dict,
    year: int,
    now: datetime,
    tally: _Tally,
) -> None:
    """Build one listed member through the background mode and count her.

    The lines the step's reads write through ``held_log`` (her person
    lookup, each room index hit) are held: dropped when her stored row was
    current (no line for her at all; ``prep.done`` counts her in
    ``current``), else written when her step ends, with that time, before
    her own line.
    """
    started = _clock()
    with held_log.hold() as held:
        try:
            kind, reason, extra = await _member_outcome(
                service, sdd, summaries, row, year, now
            )
        except BaseException:
            held_log.release(held)  # a cancelled step keeps its breadcrumbs
            raise
    if kind == "current":
        tally.built += 1
        tally.current += 1
        return
    held_log.release(held)
    fields = {
        "service": service,
        "member_id": row.get("member_id"),
        "reason": reason,
        "elapsed_ms": _ms(started),
        **extra,
    }
    if kind == "waiting":
        tally.waiting += 1
        logger.info("prep.member_wait", **fields)
    elif kind == "built":
        tally.built += 1
        logger.info("prep.member_built", **fields)
    else:
        tally.failed += 1
        logger.info("prep.member_failed", **fields)


async def _member_outcome(
    service: str,
    sdd: Path,
    summaries: Sequence[mi.MemberSummary],
    row: dict,
    year: int,
    now: datetime,
) -> _Outcome:
    """What one member's step came to (see **Members**); logs nothing itself."""
    try:
        summary = await asyncio.to_thread(
            people.person_in_listing, sdd, str(row.get("member_path")), summaries
        )
    except Exception as exc:  # noqa: BLE001 - one member never stops the others
        return "failed", "resolve_error", {"error_type": type(exc).__name__}
    if summary is None:
        return "failed", "member_not_found", {}
    try:
        out: PrepOutcome = await recap.prep_member_recap(
            service, sdd, summary, year, now=now
        )
    except Exception as exc:  # noqa: BLE001 - one member never stops the others
        return "failed", "build_error", {"error_type": type(exc).__name__}
    if out.code == "faces_pending":
        return "waiting", "faces_pending", {}
    if out.code == "stored" and out.reason == "hit":
        return "current", "hit", {}
    built = out.code in ("stored", "not_eligible") or (
        out.code == "served_unstored" and out.reason in _BUILT_UNSTORED
    )
    return ("built" if built else "failed"), out.reason, {}


# --- requests --------------------------------------------------------------------


async def _pass_logged(service: str) -> None:
    try:
        await run_pass(service)
    except Exception as exc:  # noqa: BLE001 - a pass never fails its wake
        logger.warning(
            "prep.failed", stage="pass", service=service, error_type=type(exc).__name__
        )
        _forget(service, "pass_failed")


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


def _join(service: str) -> None:
    """Count ``service`` among those the wakes run, in the sync order."""
    from backend.services.sync_coordinator import order_services

    if service not in _services:
        _services[:] = order_services([*_services, service])


def request_safely(service: str, *, source: str) -> None:
    """Request a pass of ``service`` (on the loop thread); never raises.

    A service that was not given to :func:`start` (a group added while the
    app runs) joins the ones the midnight and the drained wake run, also when
    the request comes out of season and starts no pass; a request before
    :func:`start` or after :func:`stop` joins nothing.

    ``source`` is the wake's code (``sync`` in the app; the drained wake
    does not come through here, it drops the answers itself in
    :func:`_drained` and runs its passes in its own task). A
    source in :data:`FRESH_DATA_SOURCES` first drops the service's answers
    (:func:`prepared` is false until a pass that read the new data ends
    prepared). The passes owed by passes that stopped are asked for with it
    (one task runs them one after another, see the module docstring, as
    for the guard and the refusals).
    """
    try:
        if _loop is None:
            _skip(service, "not_started")
            return
        _join(service)
        if not _in_season(service):
            return
        if source in FRESH_DATA_SOURCES:
            _forget(service, source)
        _schedule(service, source)
        _run_owed_soon("owed", frozenset({service}))
    except Exception as exc:  # noqa: BLE001 - a wake never fails its caller
        logger.warning(
            "prep.failed",
            stage="request",
            service=service,
            error_type=type(exc).__name__,
        )


# --- wakes -----------------------------------------------------------------------


def _until_midnight(now: datetime) -> float:
    """Seconds to the next JST midnight, at most :data:`MAX_SLEEP_S`, never below 1."""
    today = now.astimezone(JST).date()
    midnight = datetime.combine(today + timedelta(days=1), dt_time(0), tzinfo=JST)
    seconds = (midnight - now).total_seconds()
    return max(1.0, min(seconds, MAX_SLEEP_S))


async def _oshi_services() -> list[str]:
    from backend.services.media_pregen import default_oshi_services

    return await default_oshi_services()


async def _ordered() -> list[str]:
    """The services, oshi services first."""
    services = list(_services)
    oshi = await _oshi_services()  # never raises: an unreadable setting gives []
    first = [s for s in oshi if s in services]
    return [*first, *(s for s in services if s not in first)]


async def _wake_all(source: str, services: Sequence[str]) -> None:
    """One pass of each of ``services`` after another (out of season: a quiet skip)."""
    for service in services:
        if _loop is None:
            return
        if not _in_season(service):
            continue
        if _claim(service, source):
            await _guarded(service)


def _feed_all(services: Sequence[str]) -> None:
    """Ask the face feed for each of ``services`` (the feed decides its own season)."""
    try:
        from backend.services.memories.faces import feed
    except Exception as exc:  # noqa: BLE001 - the face libraries cannot be imported
        logger.warning(
            "prep.failed", stage="feed", service=None, error_type=type(exc).__name__
        )
        return
    for service in services:
        feed.request_service_safely(service)


async def _wakes(startup_delay_s: float) -> None:
    """The start-up wake, then one wake per new JST day (see the module docstring)."""
    await _sleep(startup_delay_s)
    day = _now().astimezone(JST).date()  # before the passes: they may cross midnight
    await _wake_all("startup", await _ordered())
    while True:
        await _sleep(_until_midnight(_now()))
        today = _now().astimezone(JST).date()
        if today == day:
            continue
        day = today
        services = await _ordered()
        _feed_all(services)
        await _wake_all("midnight", services)


def _on_drained() -> None:
    """The face worker's drained listener, on its thread: hop to the loop
    (:func:`_drained`). A wake that cannot reach it is dropped
    (``prep.drained_dropped``, ``reason`` ``not_started`` or
    ``loop_closed``, info the first time each, then debug)."""
    loop = _loop
    if loop is None:
        _once("prep.drained_dropped", "drained_not_started", reason="not_started")
        return
    try:
        loop.call_soon_threadsafe(_drained)
    except RuntimeError:  # the loop is closed: the app is going away
        _once("prep.drained_dropped", "drained_loop_closed", reason="loop_closed")


def _drained() -> None:
    """On the loop, after a stretch of face jobs that stored a row: drop the
    answers of every service in season (``prep.forget``
    ``reason=faces_drained``) and ask one pass of each, run one at a time
    (:func:`_run_drained_soon`); never raises."""
    try:
        if _loop is None:
            _once("prep.drained_dropped", "drained_not_started", reason="not_started")
            return
        due = [s for s in _services if _in_season(s)]
        for service in due:
            _forget(service, "faces_drained")
        _drained_due.update(due)
        try:
            _run_drained_soon()
        except Exception as exc:  # noqa: BLE001 - the owed passes' timer takes them
            logger.warning(
                "prep.failed",
                stage="drained",
                service=None,
                error_type=type(exc).__name__,
            )
            _owed.update(_drained_due)
            _drained_due.clear()
            _arm_retry()
    except Exception as exc:  # noqa: BLE001 - a wake never fails the loop
        logger.warning(
            "prep.failed", stage="drained", service=None, error_type=type(exc).__name__
        )


def _run_drained_soon() -> None:
    """Run the services a stretch asked for, one after another, in one
    tracked task (``recap_prep_drained``). While that task runs it takes
    every service still due when it gets to it, so a second call only
    returns. Raises when the task cannot be created."""
    global _drained_task
    if _drained_task is not None and not _drained_task.done():
        return
    if not _drained_due:
        return
    coro = _run_drained()
    try:
        task = track_background_task(coro, name="recap_prep_drained")
    except BaseException:
        coro.close()
        raise
    _drained_task = task
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)


async def _run_drained() -> None:
    """The due services, sorted, one at a time; a service asked for again
    by a later stretch while this runs is run again (it is due again),
    one still due is not run twice."""
    global _drained_task
    try:
        while _loop is not None and _drained_due:
            service = min(_drained_due)
            _drained_due.discard(service)
            if not _in_season(service):
                continue  # no pass runs out of season
            if _claim(service, "faces_drained"):
                await _guarded(service)
    finally:
        if _drained_task is asyncio.current_task():
            _drained_task = None


def _set_drained_listener(listener: Callable[[], None] | None) -> None:
    try:
        from backend.services.memories.faces import worker as face_worker
    except Exception as exc:  # noqa: BLE001 - faces off: no drained wake
        logger.warning(
            "prep.failed",
            stage="drained_hook",
            service=None,
            error_type=type(exc).__name__,
        )
        return
    face_worker.set_drained_listener(listener)


# --- lifecycle -------------------------------------------------------------------


def start(services: Sequence[str], *, startup_delay_s: float = STARTUP_DELAY_S) -> None:
    """Take requests and start the wakes of ``services`` on the running loop.

    A service a later request names joins them (:func:`request_safely`).
    Idempotent while started. The wakes run as one tracked task
    (``recap_prep_wakes``); the face worker's drained listener is set.
    """
    global _loop, _wake_task
    if _loop is not None:
        return
    _loop = asyncio.get_running_loop()
    _services[:] = list(services)
    _set_drained_listener(_on_drained)
    _wake_task = track_background_task(_wakes(startup_delay_s), name="recap_prep_wakes")


async def stop() -> None:
    """Refuse later requests, clear the drained listener, cancel the wakes,
    the owed passes' timer, the tasks that run the owed and the drained
    passes and the passes in flight, and wait for those tasks.

    A cancelled pass records nothing: only a pass that ran to its end
    changes :func:`prepared`. The cancel stops tasks, not threads: a step
    a pass had already handed to a worker thread (``asyncio.to_thread``: a
    cache write to the index database, for one) runs to its end on its own,
    possibly after this returns; SQLite commits or rolls back that write
    itself.
    """
    global _loop, _wake_task, _retry_task, _owed_task, _drained_task
    _loop = None
    _set_drained_listener(None)
    tasks = [t for t in (_wake_task, _retry_task, *_tasks) if t is not None]
    _wake_task = None
    _retry_task = None
    _owed_task = None  # one of ``_tasks``
    _drained_task = None  # one of ``_tasks``
    _drained_due.clear()
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    _tasks.clear()
