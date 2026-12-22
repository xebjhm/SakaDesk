"""Where a slow Memories request spent its time: one breadcrumb per slow request.

``backend.api.memories`` opens :func:`request_probe` around every route. While
it is open, the code the request runs adds what it measures to the request's
probe (a context variable, so worker threads started with
``asyncio.to_thread`` see it too):

- :func:`phase` names the part of the route that runs from here on. The time
  before the first call is the phase ``start``: the path checks, for the
  routes that mark their own phases. A route without marks of its own
  reports its own work as ``start`` and carries the phases that the code it
  calls marks: the personal poster's listing and key are ``start``, then
  come the phases of the overview it builds inside it, and its own build
  falls in the overview's last phase. The last phase also holds the sending
  of the response.
- :class:`TimedExecutor`, installed as the event loop's default executor by
  :func:`install`, times each worker hop the request starts
  (``asyncio.to_thread``, ``loop.run_in_executor(None, ...)``): the time
  from the submit until the call starts on a worker thread (``queue``: the
  wait for a free thread, and that thread's wait for the interpreter lock),
  the call itself (``run``), the CPU time its thread got during the call
  (``cpu``, from the thread CPU clock) and the time from the end of the
  call to the request's next step on the event loop (``resume``): its next
  hop, its next phase mark or its end, whichever comes first. The reading
  is taken at that step, so a timed hop wakes the loop once, as an untimed
  one does. ``resume`` holds the loop thread's wait to run the request
  again and what the request does on the loop until that step. For calls
  that run one after the other it is exact. Calls that overlap (started
  together) each count until that step, whichever of the request's tasks
  takes it: a finished call then also counts its wait for the calls still
  running, and the sum can exceed the wall time.
- ``index._connect`` reports every connection it opens (:func:`connected`);
  ``index.row_reads`` and ``index.get_member_index`` report the time they
  waited for the row-read lock and for the room's build lock
  (:func:`lock_waited`). A connection and the row-read lock are taken inside
  a hop, so their time is part of ``run``; the room lock is awaited on the
  event loop, outside every hop.

A request that ends at or above :data:`SLOW_MS` logs one info
``memories.api.slow`` (codes, counts and milliseconds only):

- ``route``: the route function's name; ``total_ms``;
- ``phases``: milliseconds per phase name, in the order they ran;
- ``hops``, ``queue_ms``, ``run_ms``, ``cpu_ms``, ``resume_ms``: the worker
  hops and the sums over them (``hops`` is 0 on a loop without
  :class:`TimedExecutor`);
- ``connects``, ``connect_ms``: index database connections opened;
- ``row_lock_ms``, ``room_lock_ms``: time waited for the two locks.

How to read it, per hop (divide the sums by ``hops``):

- ``run_ms`` far above ``cpu_ms`` with the lock waits near 0: the worker
  threads waited inside their calls (for the interpreter lock or the disk).
- ``queue_ms`` and ``resume_ms`` of a few milliseconds per hop: the
  interpreter lock. A thread computing in Python holds it for up to the
  switch interval (``sys.getswitchinterval()``, 5 ms by default) before
  another thread gets it, so each hop beside such a thread can wait that
  long or longer on each side; without one the two are well under a
  millisecond.
- ``queue_ms`` far above that per hop, or close to ``total_ms``: no worker
  thread was free.
- ``resume_ms`` far above that per hop: the event loop thread was kept
  busy, or the request itself worked or waited there between its hops (a
  wait for a room lock that follows a hop is in it).
- For calls that run one after the other, ``total_ms - queue_ms - run_ms -
  resume_ms`` is the request's time on the event loop thread before its
  first hop, between a phase mark and the hop after it, and from the last
  phase mark to the request's end when no hop follows that mark.
- ``cpu_ms`` is a coarse count on Windows, where the thread CPU clock moves
  in timer ticks (15.625 ms by default): a value there is a whole number of
  ticks, so read it over many hops.

Work the request starts in background tasks counts until the request ends.
A faster request logs nothing.
"""

from __future__ import annotations

import asyncio
import contextlib
import contextvars
import threading
import time
import weakref
from collections.abc import Callable, Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from typing import Any

import structlog

logger = structlog.get_logger(__name__)

# A request at or above this many milliseconds logs ``memories.api.slow``.
SLOW_MS = 1000

LOCK_ROW = "row"
LOCK_ROOM = "room"


class _Probe:
    """What one request measured. Worker threads add under ``lock``."""

    def __init__(self, route: str) -> None:
        self.route = route
        self.lock = threading.Lock()
        self.closed = False
        self.started = time.perf_counter()
        self.phase = "start"
        self.phase_started = self.started
        self.phases: dict[str, float] = {}
        self.hops = 0
        self.queue = 0.0
        self.run = 0.0
        self.cpu = 0.0
        self.resume = 0.0
        # when each call ended whose resume time is not taken yet
        self.ended: list[float] = []
        self.connects = 0
        self.connect = 0.0
        self.locks = {LOCK_ROW: 0.0, LOCK_ROOM: 0.0}

    def enter_phase(self, name: str, now: float) -> None:
        self.phases[self.phase] = (
            self.phases.get(self.phase, 0.0) + now - self.phase_started
        )
        self.phase = name
        self.phase_started = now

    def take_resume(self, now: float) -> None:
        """Count the time from the end of each finished call to ``now``.

        Called at a step of the request on the event loop, with ``now`` read
        under ``lock``.
        """
        for ended in self.ended:
            self.resume += now - ended
        self.ended.clear()


_probe: contextvars.ContextVar[_Probe | None] = contextvars.ContextVar(
    "memories_request_probe", default=None
)


def _open() -> _Probe | None:
    """The probe of the request this code runs for, while that request is open."""
    probe = _probe.get()
    return probe if probe is not None and not probe.closed else None


def _ms(seconds: float) -> int:
    return round(seconds * 1000)


@contextlib.contextmanager
def request_probe(route: str) -> Iterator[None]:
    """Measure the block as one request of ``route``; log it when it was slow.

    See the module docstring for the line. A probe closed from another
    context than the one that opened it cannot reset its token: that is a
    debug ``memories_request_probe_reset_skipped``.
    """
    probe = _Probe(route)
    token = _probe.set(probe)
    try:
        yield
    finally:
        with probe.lock:
            ended = time.perf_counter()
            probe.closed = True
            probe.take_resume(ended)
            probe.enter_phase("", ended)
        try:
            _probe.reset(token)
        except ValueError:  # closed from another context (shutdown)
            logger.debug("memories_request_probe_reset_skipped")
        total_ms = _ms(ended - probe.started)
        if total_ms >= SLOW_MS:
            logger.info(
                "memories.api.slow",
                route=route,
                total_ms=total_ms,
                phases={name: _ms(s) for name, s in probe.phases.items()},
                hops=probe.hops,
                queue_ms=_ms(probe.queue),
                run_ms=_ms(probe.run),
                cpu_ms=_ms(probe.cpu),
                resume_ms=_ms(probe.resume),
                connects=probe.connects,
                connect_ms=_ms(probe.connect),
                row_lock_ms=_ms(probe.locks[LOCK_ROW]),
                room_lock_ms=_ms(probe.locks[LOCK_ROOM]),
            )


def phase(name: str) -> None:
    """Name the part of the request that runs from here on (a short code).

    A phase mark is a step of the request on the event loop: it takes the
    resume time of the request's finished calls (``_Probe.take_resume``).
    """
    probe = _open()
    if probe is not None:
        with probe.lock:
            now = time.perf_counter()
            probe.take_resume(now)
            probe.enter_phase(name, now)


def connected(started: float) -> None:
    """Report one index database connection opened since ``started``.

    ``started`` is a ``time.perf_counter()`` reading, as for :func:`lock_waited`.
    """
    probe = _open()
    if probe is not None:
        waited = time.perf_counter() - started
        with probe.lock:
            probe.connects += 1
            probe.connect += waited


def lock_waited(kind: str, started: float) -> None:
    """Report the wait since ``started`` for a lock (:data:`LOCK_ROW` / :data:`LOCK_ROOM`)."""
    probe = _open()
    if probe is not None:
        waited = time.perf_counter() - started
        with probe.lock:
            probe.locks[kind] += waited


class _Hop:
    """One timed call on a worker thread."""

    def __init__(self, probe: _Probe, fn: Callable[..., Any], submitted: float) -> None:
        self.probe = probe
        self.fn = fn
        self.submitted = submitted

    def run(self, *args: Any, **kwargs: Any) -> Any:
        began = time.perf_counter()
        cpu_began = time.thread_time()
        try:
            return self.fn(*args, **kwargs)
        finally:
            cpu = time.thread_time() - cpu_began
            ended = time.perf_counter()
            with self.probe.lock:
                self.probe.hops += 1
                self.probe.queue += began - self.submitted
                self.probe.run += ended - began
                self.probe.cpu += cpu
                if not self.probe.closed:
                    self.probe.ended.append(ended)


class TimedExecutor(ThreadPoolExecutor):
    """A thread pool that times the calls an open request probe submits.

    A call submitted without an open probe goes straight to the pool. A
    submit is a step of its request: it takes the resume time of the
    request's finished calls (``_Probe.take_resume``).
    """

    def submit(
        self, fn: Callable[..., Any], /, *args: Any, **kwargs: Any
    ) -> Future[Any]:
        probe = _open()
        if probe is None:
            return super().submit(fn, *args, **kwargs)
        with probe.lock:
            now = time.perf_counter()
            probe.take_resume(now)
        return super().submit(_Hop(probe, fn, now).run, *args, **kwargs)


_installed: weakref.WeakSet[asyncio.AbstractEventLoop] = weakref.WeakSet()


def install(loop: asyncio.AbstractEventLoop) -> None:
    """Make a :class:`TimedExecutor` the default executor of ``loop``, once.

    Same pool as the one asyncio creates by itself (default worker count,
    ``asyncio`` thread names); the loop shuts it down when it closes.
    """
    if loop in _installed:
        return
    loop.set_default_executor(TimedExecutor(thread_name_prefix="asyncio"))
    _installed.add(loop)


__all__ = [
    "LOCK_ROOM",
    "LOCK_ROW",
    "SLOW_MS",
    "TimedExecutor",
    "connected",
    "install",
    "lock_waited",
    "phase",
    "request_probe",
]
