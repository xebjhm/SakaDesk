"""The face worker (spec §6.5): one daemon thread owns the models and analyses queued files.

- **One thread** (``faces``), a plain daemon ``threading.Thread`` like
  ``media_pregen``'s, so it is never joined at exit. It enters Windows
  background mode (``low_priority``), removes the video copies a crash may
  have left in ``<app data>/faces_tmp`` (:func:`clear_leftover_copies`,
  ``faces.tmp_cleared`` with ``removed`` and ``failed`` when either is not
  zero; a clean-up that raises leaves ``faces.tmp_clear_failed`` with
  ``error_type`` and nothing else happens), then waits for
  the first job it may run and only then builds and loads the engine. The
  engine is built, loaded, used and dropped on this thread only.
- **Load failure**: a failed load (``FacesUnavailable``, or any other error
  as ``load_failed``) makes the worker ``unavailable`` for the session
  (``faces.unavailable``, ``reason``, ``dropped``). Every queued and later job
  is dropped, the thread ends (no retry), and the recap builds without
  faces. A crash of the thread itself does the same (``reason="crashed"``).
- **Idle unload**: after :data:`IDLE_UNLOAD_S` seconds without a job (idle or
  paused) the engine is dropped (``faces.state``, ``state="idle_unloaded"``,
  ``idle_s``, ``forgotten``) and the remembered analysis failures are
  forgotten (one more try per idle cycle, never sooner); the next job builds
  and loads it again, and a failed re-load is a failed load.
- **Priority queue**: :data:`P_RECAP` < :data:`P_OSHI` < :data:`P_BACKGROUND`
  (lower first). Inside :data:`P_RECAP`, the urgent priority (a recap
  request's jobs, the poster's chosen photo included), the newest batch goes
  first (a batch is one :meth:`FaceWorker.enqueue` call; inside a batch, the
  order given): the member the fan opened last is not stuck behind an
  earlier one. A file asked for again at the urgent priority while it waits
  moves to the newest batch (``faces.queued`` ``moved``; not counted as
  queued again).
  A job moved while the worker is already taking it (before it is marked
  in progress, e.g. during the model load) runs once more and finds its row
  fresh: one ``queued``, two outcomes (the second ``skipped``).
  :data:`P_OSHI` and :data:`P_BACKGROUND` stay first queued, first served.
  A file queued again keeps its better priority (a worse one never demotes
  it), and nothing is queued twice; a file queued again while it is the job
  in progress always gets a new entry, at the better of the asked priority
  and the one of the pass in progress (that pass finds a fresh row unless
  the file changed meanwhile).
- **Pause**: before every job the predicate (default
  ``media_pregen.default_is_busy``) is asked. Its ``budget_full`` (the
  thumbnail cache) never pauses this worker. A job at :data:`P_RECAP`
  yields only to ``shutdown`` (the fan is waiting on it); a background
  job yields to every other reason. While paused the thread checks again
  every ``poll_s``, or at once when a job is queued. Each pause and resume
  logs ``faces.pause`` once (``state``, ``reason``, ``paused_ms``); the
  first urgent job served while the pause holds logs ``state="preempted"``
  once for that preemption and the pause goes on (its ``paused_ms`` covers
  all of it). When the queue runs dry during a preemption, nothing is left
  to hold back: the pause ends (``state="ended"``, ``paused_reason``
  cleared). A predicate that
  raises counts as not busy (``faces.busy_check_failed``).
- **Per job** (each outcome is a :meth:`FaceWorker.snapshot` count):
  ``missing`` (no file before the analysis, or gone during an analysis that
  found nothing, and nothing stored; ``faces.item_missing``, ``stage`` =
  ``before`` / ``during``);
  ``failed_before`` (the same unchanged file's analysis already raised since
  the last idle unload; ``faces.item_failed_before``); ``skipped`` (a fresh
  store row: ``faces.item`` ``reason="fresh_row"``); ``done`` or
  ``unreadable`` (analysed and stored; an unreadable file is stored as
  such, so it is not retried until it changes); ``failed``
  (the analysis raised; ``faces.item_failed``, ``stage="analyse"``,
  ``error_type``; nothing stored, and remembered as above);
  ``store_failed`` (the store raised, e.g. a locked database;
  ``faces.item_failed``, ``stage="store"``; or the file's ``stat`` raised
  anything but "not found", e.g. a locked file, before the analysis or
  after an analysis that found nothing: ``stage="stat"``, nothing stored;
  not remembered, so a later
  job tries again); ``cancelled`` (the worker is stopping: no database read,
  analysis or write starts, and a result that arrives is dropped;
  ``faces.item_cancelled``). These breadcrumbs are info or warning level;
  ``faces.item`` (debug) records every job.
- **Progress**: :meth:`FaceWorker.snapshot`; :meth:`FaceWorker.pending_for`
  counts the jobs still queued for one service folder (the recap
  preparation's "the worker still has jobs for the service"). When the queue runs dry,
  ``faces.batch`` logs the counts of that stretch and its ``seconds``.
- **Stored rows**: :func:`rows_stored` counts the rows the worker has
  stored in this process (one per ``done`` or ``unreadable`` job, raised on
  the face thread as soon as the store's write has returned; it never goes
  back). The worker is the face store's only writer, so the count moves
  with every write that moves the store's generation, and a reader can
  tell that the store changed without a database read.
- **Drained**: a **stretch** is the run of jobs between two moments at
  which the whole queue is empty (every service folder, every priority).
  When a job ends, no job of any folder is left, and a job of that
  stretch stored a row (``done`` or ``unreadable``), the face thread calls
  the listener set with :func:`set_drained_listener` once, with no
  argument; a listener that raises logs ``faces.drained_listener_failed``
  (``error_type``) and the worker goes on. A worker that turns unavailable
  (``faces.unavailable``) in a stretch that stored a row calls it once
  too, since no job of that stretch will end. A stretch that stored
  nothing (every job ``skipped``, ``failed``, ``failed_before``,
  ``missing``, ``store_failed`` or ``cancelled``: no row moved the faces
  token, so a recap built again would be the same, and a job that keeps
  failing never wakes anyone in a loop), and jobs dropped by a stop, tell
  nothing. A worker that turns unavailable in a stretch that stored
  nothing tells nothing either, although that turn itself changes what
  the recap builds (without faces from then on): see the known limit in
  ``recap_prep``'s module docstring.
- **Waiting**: :meth:`FaceWorker.wait_for` returns ``False`` at once when
  the worker is unavailable, stopped or stopping (``stop()`` begun or the
  app's shutdown flag set). Otherwise it waits while any of the given jobs
  is pending; once none is, it returns ``False`` when one of them ended
  ``store_failed`` or ``cancelled`` since it was last queued, else ``True``.
  So a job that fails its store write early does not cut short the wait
  for the others, and a job queued again during a pass that ended
  ``store_failed`` is waited for until its next pass, whose outcome
  decides. It also returns ``False`` when the timeout passes. It polls
  every :data:`WAIT_POLL_S` and stops at whichever comes first: the polls the timeout allows, or the
  deadline ``timeout_s`` after the call on the event loop's clock, so a slow
  loop never stretches the caller's budget (``math.inf`` waits for the
  jobs; a negative or NaN timeout checks once).
- **Stop**: :meth:`FaceWorker.stop` marks the worker ``stopped`` at once
  (waiters return, later jobs are refused), wakes the thread and waits at
  most :data:`STOP_TIMEOUT_S` for it off the event loop. A thread inside an
  analysis is abandoned (it is a daemon); it starts nothing more, and at
  most the one store write already in flight can still land. The app's
  shutdown flag ends the thread the same way (``stopped`` set in the same
  lock section that empties the queue).

States (:meth:`FaceWorker.snapshot` ``state``): ``idle`` (no engine loaded:
before the first job and after an idle unload), ``loading``, ``running``
(engine loaded, working or waiting for work; also while an urgent job
preempts a pause), ``paused``, ``unavailable`` and ``stopped`` (both
final). ``faces.unavailable`` carries the reason and, for a
``FacesUnavailable``, the type of its cause as ``error_type``. Locking: one
condition (``_cv``) guards the queue, the state and the counts; it is never
held while the engine, the store, the busy predicate or the logger runs.

Logs carry codes, counts, priorities and durations only: never a path, a
name, a box or an embedding (``faces.state``, ``faces.loaded``,
``faces.queued``, ``faces.item`` (debug), ``faces.item_missing``,
``faces.item_failed``, ``faces.item_failed_before``, ``faces.item_cancelled``,
``faces.batch``, ``faces.pause``, ``faces.unavailable``,
``faces.busy_check_failed``, ``faces.drained_listener_failed``, ``faces.tmp_cleared``, ``faces.tmp_clear_failed``,
``faces.tmp_unlistable``).
"""

from __future__ import annotations

import asyncio
import heapq
import itertools
import math
import os
import threading
import time
from collections import Counter
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal, cast

import structlog

from backend.services import low_priority, shutdown_state
from backend.services.memories.faces import store
from backend.services.memories.faces.detector import (
    MODEL_ID,
    TMP_DIR,
    FaceEngine,
    FacesUnavailable,
    OpenCVEngine,
    PhotoFaces,
    VideoFaces,
)
from backend.services.platform import get_app_data_dir

logger = structlog.get_logger(__name__)

P_RECAP, P_OSHI, P_BACKGROUND = 1, 2, 3
POLL_PAUSED_S = 2.0
IDLE_WAIT_S = 1.0
IDLE_UNLOAD_S = 600.0
STOP_TIMEOUT_S = 5.0
WAIT_POLL_S = 0.1
_COUNTS = (
    "queued",
    "done",
    "skipped",
    "failed",
    "missing",
    "unreadable",
    "store_failed",
    "failed_before",
    "cancelled",
)
_FINAL = ("unavailable", "stopped")
_UNSETTLED = ("store_failed", "cancelled")  # outcomes wait_for does not call done
_URGENT = (P_RECAP,)  # served newest batch first
_WROTE = ("done", "unreadable")  # outcomes that stored a row

JobKey = tuple[str, str, str, str]


@dataclass(frozen=True)
class FaceJob:
    """One file to analyse; ``media_file`` is service-relative with ``/``."""

    kind: Literal["photo", "video"]
    service_dir: str
    member_dir: str
    media_file: str
    path: Path

    @property
    def key(self) -> JobKey:
        return (self.kind, self.service_dir, self.member_dir, self.media_file)


def _default_is_busy() -> str | None:
    from backend.services.media_pregen import default_is_busy

    return default_is_busy()


def clear_leftover_copies(folder: Path) -> tuple[int, int]:
    """Remove the regular files directly inside ``folder``: ``(removed, failed)``.

    No recursion; links (and a ``folder`` that is itself a link or junction)
    are left alone, so nothing outside the folder is touched. Errors are
    counted, not raised: a file that cannot go now goes at the next start.
    A missing folder is ``(0, 0)``; one that cannot be listed is ``(0, 0)``
    with one ``faces.tmp_unlistable`` warning (``error_type``).
    """
    removed = failed = 0
    try:
        if folder.is_symlink() or os.path.isjunction(folder):
            return 0, 0
        with os.scandir(folder) as it:
            entries = list(it)
    except FileNotFoundError:
        return 0, 0
    except OSError as e:
        logger.warning("faces.tmp_unlistable", error_type=type(e).__name__)
        return 0, 0
    for entry in entries:
        try:
            if not entry.is_file(follow_symlinks=False):
                continue
            os.unlink(entry.path)
        except OSError:
            failed += 1
            continue
        removed += 1
    return removed, failed


class FaceWorker:
    """See the module docstring.

    ``idle_unload_s`` (default :data:`IDLE_UNLOAD_S`) is how long the engine
    stays loaded without a job; tests shrink it.
    """

    def __init__(
        self,
        *,
        engine_factory: Callable[[], FaceEngine] = OpenCVEngine,
        is_busy: Callable[[], str | None] = _default_is_busy,
        thread_factory: Callable[..., threading.Thread] = threading.Thread,
        poll_s: float = POLL_PAUSED_S,
        idle_unload_s: float = IDLE_UNLOAD_S,
    ) -> None:
        self._engine_factory = engine_factory
        self._is_busy = is_busy
        self._thread_factory = thread_factory
        self._poll_s = poll_s
        self._idle_unload_s = idle_unload_s
        self._cv = threading.Condition()
        # --- guarded by _cv ---
        # (priority, -batch for an urgent job else 0, seq, key)
        self._heap: list[tuple[int, int, int, JobKey]] = []
        self._pending: dict[JobKey, tuple[int, int, FaceJob]] = {}
        self._queued_gen = 0  # raised by every enqueue that added or moved a job
        self._seq = itertools.count()
        self._batches = itertools.count(1)
        # Jobs whose last outcome was store_failed / cancelled since last queued.
        self._unsettled: set[JobKey] = set()
        # The job in progress: (key, seq, priority).
        self._current: tuple[JobKey, int, int] | None = None
        self._preempting = False  # an urgent job already ran during this pause
        # Whether a job stored a row since the whole queue last ran dry.
        self._stretch_wrote = False
        self._state = "idle"
        self._reason: str | None = None
        self._counts: Counter[str] = Counter()
        self._batch: Counter[str] = Counter()
        self._batch_started: float | None = None
        # The factory's own model id (``OpenCVEngine.model_id``) until a load tells.
        self._model_id: str = getattr(engine_factory, "model_id", MODEL_ID)
        self.thread: threading.Thread | None = None
        # --- set by stop(), read anywhere ---
        self._stop = threading.Event()
        # --- face thread only ---
        self._paused_at = 0.0
        self._failed: set[tuple[JobKey, store.Stamp]] = set()

    # --- any thread -------------------------------------------------------------

    def start(self) -> None:
        """Start the thread once; a no-op when started, stopped or unavailable."""
        with self._cv:
            if self.thread is not None or self._state in _FINAL:
                return
            self.thread = self._thread_factory(
                target=self._run, name="faces", daemon=True
            )
            self.thread.start()

    def available(self) -> bool:
        with self._cv:
            return self._state not in _FINAL

    @property
    def model_id(self) -> str:
        """The model id rows are written with; needs no loaded engine."""
        with self._cv:
            return self._model_id

    def enqueue(self, jobs: Sequence[FaceJob], priority: int) -> int:
        """Queue ``jobs`` as one batch; the number of entries added (see the module)."""
        added = moved = 0
        with self._cv:
            if self._state in _FINAL:
                return 0
            batch = next(self._batches)
            for job in jobs:
                self._unsettled.discard(job.key)  # waited for afresh
                have = self._pending.get(job.key)
                cur = self._current
                in_progress = (
                    have is not None
                    and cur is not None
                    and cur[:2] == (job.key, have[1])
                )
                move = (
                    have is not None
                    and not in_progress
                    and have[0] == priority
                    and priority in _URGENT
                )
                if have is not None and have[0] <= priority and not in_progress:
                    if not move:
                        continue
                if in_progress and cur is not None:
                    priority_of = min(priority, cur[2])  # never less urgent
                else:
                    priority_of = priority
                seq = next(self._seq)
                order = -batch if priority_of in _URGENT else 0
                self._pending[job.key] = (priority_of, seq, job)
                heapq.heappush(self._heap, (priority_of, order, seq, job.key))
                if move:
                    moved += 1
                else:
                    added += 1
            if added:
                self._counts["queued"] += added
            if added or moved:
                self._queued_gen += 1
                self._cv.notify_all()
            pending = len(self._pending)
        if added or moved:
            logger.info(
                "faces.queued",
                jobs=added,
                moved=moved,
                priority=priority,
                pending=pending,
            )
        return added

    def pending(self, jobs: Sequence[FaceJob]) -> int:
        with self._cv:
            return sum(1 for j in jobs if j.key in self._pending)

    def pending_for(self, service_dir: str) -> int:
        """Jobs still queued (the one in progress included) for ``service_dir``."""
        with self._cv:
            return sum(1 for key in self._pending if key[1] == service_dir)

    async def wait_for(self, jobs: Sequence[FaceJob], timeout_s: float) -> bool:
        """See the module docstring: bounded by the polls and by a loop-clock deadline."""
        budget = timeout_s if timeout_s > 0 else 0.0  # also NaN
        loop = asyncio.get_running_loop()
        deadline = loop.time() + budget
        polls = math.ceil(budget / WAIT_POLL_S) if math.isfinite(budget) else None
        done_polls = 0
        while True:
            done = self._settled(jobs)
            if done is not None:
                return done
            if polls is not None and done_polls >= polls:
                return False
            left = deadline - loop.time()
            if left <= 0:
                return False
            done_polls += 1
            await asyncio.sleep(min(WAIT_POLL_S, left))

    def _settled(self, jobs: Sequence[FaceJob]) -> bool | None:
        """``None`` while one is pending; then ``False`` if one is unsettled, else ``True``.

        ``False`` at once when off or stopping. One lock for all checks:
        turning off also empties the queue, so separate checks could take
        dropped jobs for done ones.
        """
        with self._cv:
            if self._state in _FINAL or self._stopping():
                return False
            if any(j.key in self._pending for j in jobs):
                return None
            return not any(j.key in self._unsettled for j in jobs)

    def snapshot(self) -> dict[str, Any]:
        with self._cv:
            return {
                "state": self._state,
                "paused_reason": self._reason,
                "pending": len(self._pending),
                **{k: self._counts[k] for k in _COUNTS},
            }

    async def stop(self) -> None:
        self._stop.set()
        with self._cv:
            first = self._state != "stopped"
            self._state = "stopped"
            self._reason = None
            self._pending.clear()
            self._heap.clear()
            self._cv.notify_all()
            t = self.thread
        if t is not None and t.is_alive():
            await asyncio.to_thread(t.join, STOP_TIMEOUT_S)
        if first:
            logger.info(
                "faces.state",
                state="stopped",
                abandoned=t is not None and t.is_alive(),
            )

    # --- the face thread --------------------------------------------------------

    def _stopping(self) -> bool:
        return self._stop.is_set() or shutdown_state.is_shutting_down()

    def _set_state(self, state: str) -> None:
        with self._cv:
            changed = state != self._state and self._state not in _FINAL
            if changed:
                self._state = state
        if changed:
            logger.info("faces.state", state=state)

    def _run(self) -> None:
        try:
            low_priority.enter_background_mode()
            self._clear_tmp()
            self._loop()
            self._ended()  # stop() or the app's shutdown flag
        except BaseException as exc:  # noqa: BLE001 - the thread never takes the app down
            self._unavailable("crashed", type(exc).__name__)

    def _clear_tmp(self) -> None:
        try:
            removed, failed = clear_leftover_copies(get_app_data_dir() / TMP_DIR)
        except Exception as exc:  # noqa: BLE001 - a clean-up never turns faces off
            logger.warning("faces.tmp_clear_failed", error_type=type(exc).__name__)
            return
        if removed or failed:
            logger.info("faces.tmp_cleared", removed=removed, failed=failed)

    def _ended(self) -> None:
        """Stopped and the queue emptied in one lock section (see ``_settled``)."""
        with self._cv:
            self._pending.clear()
            self._heap.clear()
            self._reason = None
            changed = self._state not in _FINAL
            if changed:
                self._state = "stopped"
        if changed:
            logger.info("faces.state", state="stopped")

    def _loop(self) -> None:
        engine: FaceEngine | None = None
        last_used = time.monotonic()
        while not self._stopping():
            nxt = self._next()
            if nxt is None:
                self._end_pause()
                self._flush_batch()
                engine = self._unload_if_idle(engine, last_used)
                self._wait_for_work(engine, last_used)
                continue
            priority, seq, job, gen = nxt
            busy, reason = self._pause_reason(priority)
            if reason is not None:
                self._pause(reason)
                engine = self._unload_if_idle(engine, last_used)
                self._wait_paused(gen)
                continue
            self._resume(engine is not None, busy)
            if engine is None:
                engine = self._load()
                if engine is None:
                    return
                if self._stopping():
                    return  # stopped during the load: start nothing
            with self._cv:
                self._current = (job.key, seq, priority)
            outcome = self._process(engine, job)
            last_used = time.monotonic()
            self._finish(job.key, seq)
            self._note_drained(outcome in _WROTE)

    def _next(self) -> tuple[int, int, FaceJob, int] | None:
        """The first job (left queued) and the enqueue generation seen; ``None`` when dry."""
        with self._cv:
            while self._heap:
                priority, _, seq, key = self._heap[0]
                have = self._pending.get(key)
                if have is None or have[1] != seq:
                    heapq.heappop(self._heap)  # stale: done, or queued again since
                    continue
                return priority, seq, have[2], self._queued_gen
            return None

    def _finish(self, key: JobKey, seq: int) -> None:
        # Queued again during the analysis: that entry stays and runs too,
        # finding the row fresh unless the file changed meanwhile.
        with self._cv:
            self._current = None
            have = self._pending.get(key)
            if have is not None and have[1] == seq:
                del self._pending[key]

    def _note_drained(self, wrote: bool) -> None:
        """After a job ended: tell the drained listener when the whole queue is
        empty and a job of the stretch stored a row (see the module
        docstring); never raises."""
        with self._cv:
            self._stretch_wrote = self._stretch_wrote or wrote
            if self._pending:
                return
            tell, self._stretch_wrote = self._stretch_wrote, False
        if tell:  # else nothing new stored: a recap built again would be the same
            _tell_drained()

    def _unavailable(self, reason: str, error_type: str | None) -> None:
        with self._cv:
            dropped = len(self._pending)
            self._pending.clear()
            self._heap.clear()
            if self._state != "stopped":
                self._state = "unavailable"
            self._reason = None
            tell, self._stretch_wrote = self._stretch_wrote, False
        logger.warning(
            "faces.unavailable", reason=reason, dropped=dropped, error_type=error_type
        )
        if tell:  # the stretch stored a row and none of its jobs will end
            _tell_drained()

    def _wait_for_work(self, engine: FaceEngine | None, last_used: float) -> None:
        timeout = IDLE_WAIT_S
        if engine is not None:
            left = last_used + self._idle_unload_s - time.monotonic()
            timeout = min(timeout, max(0.0, left))
        with self._cv:
            if not self._heap and not self._stop.is_set() and timeout > 0:
                self._cv.wait(timeout)

    def _wait_paused(self, gen: int) -> None:
        with self._cv:
            if self._queued_gen == gen and not self._stop.is_set():
                self._cv.wait(self._poll_s)

    def _unload_if_idle(
        self, engine: FaceEngine | None, last_used: float
    ) -> FaceEngine | None:
        if engine is None:
            return None
        idle = time.monotonic() - last_used
        if idle < self._idle_unload_s:
            return engine
        with self._cv:
            if self._state == "running":
                self._state = "idle"
        forgotten = len(self._failed)
        self._failed.clear()  # one more try per idle cycle for a passing failure
        logger.info(
            "faces.state",
            state="idle_unloaded",
            idle_s=round(idle, 1),
            forgotten=forgotten,
        )
        return None  # the only reference: the models are freed here, on this thread

    def _load(self) -> FaceEngine | None:
        self._set_state("loading")
        started = time.monotonic()
        try:
            engine = self._engine_factory()
            engine.load()
        except FacesUnavailable as exc:
            cause = exc.__cause__
            self._unavailable(exc.reason, type(cause).__name__ if cause else None)
            return None
        except Exception as exc:  # noqa: BLE001 - any load failure turns faces off
            self._unavailable("load_failed", type(exc).__name__)
            return None
        with self._cv:
            self._model_id = engine.model_id
        logger.info("faces.loaded", ms=round((time.monotonic() - started) * 1000))
        self._set_state("running")
        return engine

    def _pause_reason(self, priority: int) -> tuple[str | None, str | None]:
        """``(busy, pause)``: why the app is busy, and whether this job must wait."""
        try:
            busy = self._is_busy()
        except Exception as exc:  # noqa: BLE001 - a broken check never stops the worker
            logger.warning("faces.busy_check_failed", error_type=type(exc).__name__)
            return None, None
        if busy == "budget_full":  # the thumbnail cache's own limit
            return None, None
        if priority <= P_RECAP and busy != "shutdown":
            return busy, None
        return busy, busy

    def _pause(self, reason: str) -> None:
        with self._cv:
            if self._state in _FINAL:
                return
            self._state = "paused"  # also back from a preemption: no new breadcrumb
            self._preempting = False
            if reason == self._reason:
                return
            if self._reason is None:
                self._paused_at = time.monotonic()
            self._reason = reason
        logger.info("faces.pause", state="paused", reason=reason, paused_ms=0)

    def _resume(self, loaded: bool, busy: str | None) -> None:
        """The head job may run: end the pause, or note an urgent job preempting it."""
        with self._cv:
            reason = self._reason
            if reason is None:
                return
            preempted = busy is not None
            if self._state not in _FINAL:
                self._state = "running" if loaded else "idle"
            if preempted:
                if self._preempting:
                    return  # one line per preemption, not per urgent job
                self._preempting = True
            else:
                self._reason = None
                self._preempting = False
        logger.info(
            "faces.pause",
            state="preempted" if preempted else "resumed",
            reason=reason,
            paused_ms=round((time.monotonic() - self._paused_at) * 1000),
        )

    def _end_pause(self) -> None:
        """The queue ran dry during a preemption: nothing is left to hold back."""
        with self._cv:
            reason, self._reason = self._reason, None
            self._preempting = False
        if reason is not None:
            logger.info(
                "faces.pause",
                state="ended",
                reason=reason,
                paused_ms=round((time.monotonic() - self._paused_at) * 1000),
            )

    def _process(self, engine: FaceEngine, job: FaceJob) -> str:
        started = time.monotonic()
        outcome = self._outcome(engine, job)
        with self._cv:
            self._counts[outcome] += 1
            self._batch[outcome] += 1
            if self._batch_started is None:
                self._batch_started = started
            if outcome in _UNSETTLED:
                self._unsettled.add(job.key)
            else:
                self._unsettled.discard(job.key)
        extra = {"reason": "fresh_row"} if outcome == "skipped" else {}
        logger.debug(
            "faces.item",
            kind=job.kind,
            outcome=outcome,
            ms=round((time.monotonic() - started) * 1000),
            **extra,
        )
        return outcome

    def _outcome(self, engine: FaceEngine, job: FaceJob) -> str:
        if self._stopping():
            return self._cancelled(job)
        st, stat_error = store.read_stamp(job.path)
        if stat_error is not None:
            return self._item_failed(job, "stat", stat_error)
        if st is None:
            return self._missing(job, "before")
        if (job.key, st) in self._failed:
            # Its analysis raised since the last idle unload: not again until then.
            logger.info("faces.item_failed_before", kind=job.kind)
            return "failed_before"
        args = (job.service_dir, job.member_dir, job.media_file, st, engine.model_id)
        try:
            if store.fresh(job.kind, *args):
                return "skipped"
        except Exception as exc:  # noqa: BLE001 - sqlite3.Error: a locked or damaged db
            return self._item_failed(job, "store", type(exc).__name__)
        if self._stopping():
            return self._cancelled(job)
        try:
            res: PhotoFaces | VideoFaces | None = (
                engine.analyse_photo(job.path)
                if job.kind == "photo"
                else engine.analyse_video(job.path)
            )
        except Exception as exc:  # noqa: BLE001 - one bad file never stops the worker
            self._failed.add((job.key, st))
            return self._item_failed(job, "analyse", type(exc).__name__)
        if res is None:
            after, stat_error = store.read_stamp(job.path)
            if stat_error is not None:
                return self._item_failed(job, "stat", stat_error)
            if after is None:
                return self._missing(job, "during")  # vanished: not "unreadable"
        if self._stopping():
            return self._cancelled(job)
        try:
            if job.kind == "photo":
                store.put_photo(*args, cast(PhotoFaces | None, res))
            else:
                store.put_video(*args, cast(VideoFaces | None, res))
        except Exception as exc:  # noqa: BLE001 - sqlite3.Error: a locked or damaged db
            return self._item_failed(job, "store", type(exc).__name__)
        _count_row()  # at once: readers of rows_stored() see the write
        return "done" if res is not None else "unreadable"

    def _item_failed(self, job: FaceJob, stage: str, error_type: str) -> str:
        """``faces.item_failed`` with ``error_type``, the exception's class name."""
        logger.warning(
            "faces.item_failed",
            kind=job.kind,
            stage=stage,
            error_type=error_type,
        )
        return "failed" if stage == "analyse" else "store_failed"

    def _missing(self, job: FaceJob, stage: str) -> str:
        logger.info("faces.item_missing", kind=job.kind, stage=stage)
        return "missing"

    def _cancelled(self, job: FaceJob) -> str:
        logger.info("faces.item_cancelled", kind=job.kind)
        return "cancelled"

    def _flush_batch(self) -> None:
        with self._cv:
            if not self._batch or self._batch_started is None:
                return
            counts = {k: self._batch[k] for k in _COUNTS[1:]}
            seconds = round(time.monotonic() - self._batch_started, 1)
            self._batch.clear()
            self._batch_started = None
        logger.info("faces.batch", **counts, seconds=seconds)


# --- the module API ---------------------------------------------------------------

_active: FaceWorker | None = None
_drained_listener: Callable[[], None] | None = None
_rows_lock = threading.Lock()
_rows_stored = 0  # guarded by _rows_lock; never reset (see rows_stored)


def rows_stored() -> int:
    """The rows every worker of this process has stored so far (see the
    module docstring, **Stored rows**); any thread, no database read."""
    with _rows_lock:
        return _rows_stored


def _count_row() -> None:
    global _rows_stored
    with _rows_lock:
        _rows_stored += 1


def set_drained_listener(listener: Callable[[], None] | None) -> None:
    """Set (or clear, ``None``) the one drained listener (see the module docstring)."""
    global _drained_listener
    _drained_listener = listener


def _tell_drained() -> None:
    """Call the drained listener, if one is set; never raises."""
    listener = _drained_listener
    if listener is None:
        return
    try:
        listener()
    except Exception as exc:  # noqa: BLE001 - a listener never stops the worker
        logger.warning("faces.drained_listener_failed", error_type=type(exc).__name__)


def start(**kwargs: Any) -> FaceWorker:
    """Create and start the app's worker (once; later calls return it)."""
    global _active
    if _active is None:
        _active = FaceWorker(**kwargs)
        _active.start()
    return _active


def active() -> FaceWorker | None:
    return _active


async def stop() -> None:
    """Stop the worker (the ``_writer_stops`` hook). A no-op when none runs."""
    global _active
    worker, _active = _active, None
    if worker is not None:
        await worker.stop()


def _reset_for_tests() -> None:
    global _active, _drained_listener
    _active = None
    _drained_listener = None
