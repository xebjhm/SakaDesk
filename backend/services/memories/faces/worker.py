"""The face worker (spec §6.5): one daemon thread owns the models and analyses queued files.

- **One thread** (``faces``), a plain daemon ``threading.Thread`` like
  ``media_pregen``'s, so it is never joined at exit. It enters Windows
  background mode (``low_priority``), removes the video copies a crash may
  have left in ``<app data>/faces_tmp`` (:func:`clear_leftover_copies`,
  ``faces.tmp_cleared`` with ``removed`` when it removed any), then waits for
  the first job it may run and only then builds and loads the engine. The
  engine is built, loaded, used and dropped on this thread only.
- **Load failure**: a failed load (``FacesUnavailable``, or any other error
  as ``load_failed``) makes the worker ``unavailable`` for the session
  (``faces.unavailable``, ``reason``, ``dropped``). Every queued and later job
  is dropped, the thread ends (no retry), and the recap builds without
  faces. A crash of the thread itself does the same (``reason="crashed"``).
- **Idle unload**: after :data:`IDLE_UNLOAD_S` seconds without a job (idle or
  paused) the engine is dropped (``faces.state``, ``state="idle_unloaded"``,
  ``idle_s``); the next job builds and loads it again, and a failed re-load
  is a failed load.
- **Priority queue**: :data:`P_PICK` < :data:`P_RECAP` < :data:`P_OSHI` <
  :data:`P_BACKGROUND` (lower first, then first queued). A file queued again
  keeps its better priority, and nothing is queued twice.
- **Pause**: before every job the predicate (default
  ``media_pregen.default_is_busy``) is asked. Its ``budget_full`` (the
  thumbnail cache) never pauses this worker. A job at :data:`P_RECAP` or
  better yields only to ``shutdown`` (the fan is waiting on it); a background
  job yields to every other reason. While paused the thread checks again
  every ``poll_s``, or at once when a job is queued. Each pause and resume
  logs ``faces.pause`` once (``state``, ``reason``, ``paused_ms``). A
  predicate that raises counts as not busy (``faces.busy_check_failed``).
- **Per job**: the file's stamp. A missing file is ``missing``; a fresh
  store row is ``skipped``; otherwise the file is analysed and stored (an
  unreadable file is stored as such, ``unreadable``, so it is not retried
  until it changes; a file that vanished during the analysis is ``missing``
  and nothing is stored). An exception is ``failed`` (``faces.item_failed``,
  ``kind``, ``stage`` = ``analyse`` or ``store``, ``error_type``) and nothing
  is stored. A file whose analysis raised is not analysed again in this run
  of the worker until it changes (later jobs for it are ``skipped``); a store
  error is not remembered, so a later job for the file tries again. A result
  that arrives after :meth:`FaceWorker.stop` is dropped, not stored.
- **Progress**: :meth:`FaceWorker.snapshot`. When the queue runs dry,
  ``faces.batch`` logs the counts of that stretch and its ``seconds``.
- **Waiting**: :meth:`FaceWorker.wait_for` returns ``True`` when none of the
  given jobs is pending, and ``False`` when the worker is unavailable or
  stopped or the timeout passes. It polls every :data:`WAIT_POLL_S` and
  counts its polls, so it never depends on a clock.
- **Stop**: :meth:`FaceWorker.stop` marks the worker ``stopped`` at once
  (waiters return, later jobs are refused), wakes the thread and waits at
  most :data:`STOP_TIMEOUT_S` for it off the event loop. A thread inside an
  analysis is abandoned (it is a daemon) and stores nothing more.

States (:meth:`FaceWorker.snapshot` ``state``): ``idle`` (no engine loaded:
before the first job and after an idle unload), ``loading``, ``running``
(engine loaded, working or waiting for work), ``paused``, ``unavailable``
and ``stopped`` (both final). Locking: one condition (``_cv``) guards the
queue, the state and the counts; it is never held while the engine, the
store, the busy predicate or the logger runs.

Logs carry codes, counts, priorities and durations only: never a path, a
name, a box or an embedding (``faces.state``, ``faces.loaded``,
``faces.queued``, ``faces.item`` (debug), ``faces.batch``, ``faces.pause``,
``faces.unavailable``, ``faces.item_failed``, ``faces.busy_check_failed``,
``faces.tmp_cleared``).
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

P_PICK, P_RECAP, P_OSHI, P_BACKGROUND = 0, 1, 2, 3
POLL_PAUSED_S = 2.0
IDLE_WAIT_S = 1.0
IDLE_UNLOAD_S = 600.0
STOP_TIMEOUT_S = 5.0
WAIT_POLL_S = 0.1
_COUNTS = ("queued", "done", "skipped", "failed", "missing", "unreadable")
_FINAL = ("unavailable", "stopped")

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


def clear_leftover_copies(folder: Path) -> int:
    """Remove the regular files directly inside ``folder``; the number removed.

    No recursion; links (and a ``folder`` that is itself a link or junction)
    are left alone, so nothing outside the folder is touched. Errors are
    ignored: a file that cannot go now goes at the next start.
    """
    removed = 0
    try:
        if folder.is_symlink() or os.path.isjunction(folder):
            return 0
        with os.scandir(folder) as it:
            entries = list(it)
    except OSError:
        return 0
    for entry in entries:
        try:
            if entry.is_file(follow_symlinks=False):
                os.unlink(entry.path)
                removed += 1
        except OSError:
            continue
    return removed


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
        self._heap: list[tuple[int, int, JobKey]] = []
        self._pending: dict[JobKey, tuple[int, int, FaceJob]] = {}
        self._queued_gen = 0  # raised by every enqueue that added a job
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
        self._seq = itertools.count()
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
        added = 0
        with self._cv:
            if self._state in _FINAL:
                return 0
            for job in jobs:
                have = self._pending.get(job.key)
                if have is not None and have[0] <= priority:
                    continue
                seq = next(self._seq)
                self._pending[job.key] = (priority, seq, job)
                heapq.heappush(self._heap, (priority, seq, job.key))
                added += 1
            if added:
                self._counts["queued"] += added
                self._queued_gen += 1
                self._cv.notify_all()
            pending = len(self._pending)
        if added:
            logger.info("faces.queued", jobs=added, priority=priority, pending=pending)
        return added

    def pending(self, jobs: Sequence[FaceJob]) -> int:
        with self._cv:
            return sum(1 for j in jobs if j.key in self._pending)

    async def wait_for(self, jobs: Sequence[FaceJob], timeout_s: float) -> bool:
        polls = max(0, math.ceil(max(0.0, timeout_s) / WAIT_POLL_S))
        for i in range(polls + 1):
            done = self._settled(jobs)
            if done is not None:
                return done
            if i < polls:
                await asyncio.sleep(WAIT_POLL_S)
        return False

    def _settled(self, jobs: Sequence[FaceJob]) -> bool | None:
        """``False`` when turned off, ``True`` when none is pending, else ``None``.

        One lock for both checks: turning off also empties the queue, so two
        separate checks could take dropped jobs for done ones.
        """
        with self._cv:
            if self._state in _FINAL:
                return False
            if any(j.key in self._pending for j in jobs):
                return None
            return True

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
            self._state = "stopped"
            self._reason = None
            self._pending.clear()
            self._heap.clear()
            self._cv.notify_all()
            t = self.thread
        if t is not None and t.is_alive():
            await asyncio.to_thread(t.join, STOP_TIMEOUT_S)
        logger.info(
            "faces.state", state="stopped", abandoned=t is not None and t.is_alive()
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
            removed = clear_leftover_copies(get_app_data_dir() / TMP_DIR)
            if removed:
                logger.info("faces.tmp_cleared", removed=removed)
            self._loop()
            self._set_state("stopped")  # stop() or the app's shutdown flag
        except BaseException as exc:  # noqa: BLE001 - the thread never takes the app down
            self._unavailable("crashed", type(exc).__name__)

    def _loop(self) -> None:
        engine: FaceEngine | None = None
        last_used = time.monotonic()
        while not self._stopping():
            nxt = self._next()
            if nxt is None:
                self._flush_batch()
                engine = self._unload_if_idle(engine, last_used)
                self._wait_for_work(engine, last_used)
                continue
            priority, seq, job, gen = nxt
            reason = self._pause_reason(priority)
            if reason is not None:
                self._pause(reason)
                engine = self._unload_if_idle(engine, last_used)
                self._wait_paused(gen)
                continue
            self._resume(engine is not None)
            if engine is None:
                engine = self._load()
                if engine is None:
                    return
            self._process(engine, job)
            last_used = time.monotonic()
            self._finish(job.key, seq)

    def _next(self) -> tuple[int, int, FaceJob, int] | None:
        """The first job (left queued) and the enqueue generation seen; ``None`` when dry."""
        with self._cv:
            while self._heap:
                priority, seq, key = self._heap[0]
                have = self._pending.get(key)
                if have is None or have[1] != seq:
                    heapq.heappop(self._heap)  # stale: done, or queued again since
                    continue
                return priority, seq, have[2], self._queued_gen
            return None

    def _finish(self, key: JobKey, seq: int) -> None:
        # Queued again (better priority) during the analysis: that entry stays
        # and runs too, finding the row fresh unless the file changed meanwhile.
        with self._cv:
            have = self._pending.get(key)
            if have is not None and have[1] == seq:
                del self._pending[key]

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
        logger.info("faces.state", state="idle_unloaded", idle_s=round(idle, 1))
        return None  # the only reference: the models are freed here, on this thread

    def _load(self) -> FaceEngine | None:
        self._set_state("loading")
        started = time.monotonic()
        try:
            engine = self._engine_factory()
            engine.load()
        except FacesUnavailable as exc:
            self._unavailable(exc.reason, None)
            return None
        except Exception as exc:  # noqa: BLE001 - any load failure turns faces off
            self._unavailable("load_failed", type(exc).__name__)
            return None
        with self._cv:
            self._model_id = engine.model_id
        logger.info("faces.loaded", ms=round((time.monotonic() - started) * 1000))
        self._set_state("running")
        return engine

    def _pause_reason(self, priority: int) -> str | None:
        try:
            reason = self._is_busy()
        except Exception as exc:  # noqa: BLE001 - a broken check never stops the worker
            logger.warning("faces.busy_check_failed", error_type=type(exc).__name__)
            return None
        if reason == "budget_full":
            return None
        if priority <= P_RECAP and reason != "shutdown":
            return None
        return reason

    def _pause(self, reason: str) -> None:
        with self._cv:
            if reason == self._reason or self._state in _FINAL:
                return
            if self._reason is None:
                self._paused_at = time.monotonic()
            self._reason = reason
            self._state = "paused"
        logger.info("faces.pause", state="paused", reason=reason, paused_ms=0)

    def _resume(self, loaded: bool) -> None:
        with self._cv:
            reason, self._reason = self._reason, None
            if reason is None:
                return
            if self._state not in _FINAL:
                self._state = "running" if loaded else "idle"
        logger.info(
            "faces.pause",
            state="resumed",
            reason=reason,
            paused_ms=round((time.monotonic() - self._paused_at) * 1000),
        )

    def _process(self, engine: FaceEngine, job: FaceJob) -> None:
        started = time.monotonic()
        outcome = self._outcome(engine, job)
        if outcome != "cancelled":
            with self._cv:
                self._counts[outcome] += 1
                self._batch[outcome] += 1
                if self._batch_started is None:
                    self._batch_started = started
        logger.debug(
            "faces.item",
            kind=job.kind,
            outcome=outcome,
            ms=round((time.monotonic() - started) * 1000),
        )

    def _outcome(self, engine: FaceEngine, job: FaceJob) -> str:
        st = store.stamp(job.path)
        if st is None:
            return "missing"
        if (job.key, st) in self._failed:
            return (
                "skipped"  # its analysis raised in this run; not again until it changes
            )
        args = (job.service_dir, job.member_dir, job.media_file, st, engine.model_id)
        try:
            if store.fresh(job.kind, *args):
                return "skipped"
        except Exception as exc:  # noqa: BLE001 - sqlite3.Error: a locked or damaged db
            return self._item_failed(job, "store", exc)
        try:
            res: PhotoFaces | VideoFaces | None = (
                engine.analyse_photo(job.path)
                if job.kind == "photo"
                else engine.analyse_video(job.path)
            )
        except Exception as exc:  # noqa: BLE001 - one bad file never stops the worker
            self._failed.add((job.key, st))
            return self._item_failed(job, "analyse", exc)
        if res is None and store.stamp(job.path) is None:
            return "missing"  # vanished meanwhile: not "unreadable"
        if self._stop.is_set():
            return "cancelled"  # never write after stop()
        try:
            if job.kind == "photo":
                store.put_photo(*args, cast(PhotoFaces | None, res))
            else:
                store.put_video(*args, cast(VideoFaces | None, res))
        except Exception as exc:  # noqa: BLE001 - sqlite3.Error: a locked or damaged db
            return self._item_failed(job, "store", exc)
        return "done" if res is not None else "unreadable"

    def _item_failed(self, job: FaceJob, stage: str, exc: BaseException) -> str:
        logger.warning(
            "faces.item_failed",
            kind=job.kind,
            stage=stage,
            error_type=type(exc).__name__,
        )
        return "failed"

    def _flush_batch(self) -> None:
        with self._cv:
            if not self._batch or self._batch_started is None:
                return
            counts = {k: self._batch[k] for k in _COUNTS[1:]}
            seconds = round(time.monotonic() - self._batch_started, 1)
            self._batch.clear()
            self._batch_started = None
        logger.info("faces.batch", **counts, seconds=seconds)

    def _unavailable(self, reason: str, error_type: str | None) -> None:
        with self._cv:
            dropped = len(self._pending)
            self._pending.clear()
            self._heap.clear()
            if self._state != "stopped":
                self._state = "unavailable"
            self._reason = None
        logger.warning(
            "faces.unavailable", reason=reason, dropped=dropped, error_type=error_type
        )


# --- the module API ---------------------------------------------------------------

_active: FaceWorker | None = None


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
    global _active
    _active = None
