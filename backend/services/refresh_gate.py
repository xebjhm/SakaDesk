"""Per-service single-flight gate for access-token refreshes (spec B1 §2).

Every refresh rotates the session cookie, so two concurrent refreshes for one
service can invalidate each other. ``AuthService.get_status`` /
``refresh_if_needed`` / ``renew_for_client`` (a client that got a 401, see
``auth_service.renew_through_gate``) and ``SyncService._authenticated_client``
all refresh inside ``hold(service)``; a caller that waited re-reads the stored
token and usually finds it already renewed. The lock is not reentrant. Locks
are created lazily and re-created when the running loop changes (tests,
restarts).

For the same reason a refresh must not be cut off once its request is out: the
new cookie would be lost while the stored one is already used up. Both places
that refresh and save do it through ``finish_on_cancel``, inside the gate.
"""

from __future__ import annotations

import asyncio
import contextlib
import contextvars
import threading
from collections.abc import AsyncIterator, Coroutine
from contextlib import asynccontextmanager
from typing import Any, TypeVar

import structlog

logger = structlog.get_logger(__name__)

_T = TypeVar("_T")

GATE_WAIT_SECONDS = 120.0

# How long a cancelled refresh-and-save may still run (``finish_on_cancel``).
# ``background_tasks.DRAIN_TIMEOUT_SECONDS`` is derived from it.
RENEWAL_CANCEL_GRACE_SECONDS = 4.0

_locks: dict[str, tuple[asyncio.AbstractEventLoop, asyncio.Lock]] = {}

# The refresh-and-save tasks of ``finish_on_cancel`` that are still running.
_running: set[asyncio.Task[Any]] = set()

# Set once the work of the current ``finish_on_cancel`` has stored its result
# (``note_saved``). Worker threads of ``asyncio.to_thread`` see it too.
_saved: contextvars.ContextVar[threading.Event | None] = contextvars.ContextVar(
    "refresh_saved", default=None
)


def _lock_for(service: str) -> asyncio.Lock:
    loop = asyncio.get_running_loop()
    entry = _locks.get(service)
    if entry is None or entry[0] is not loop:
        entry = (loop, asyncio.Lock())
        _locks[service] = entry
    return entry[1]


@asynccontextmanager
async def hold(service: str) -> AsyncIterator[None]:
    """Hold ``service``'s refresh lock; raises ``TimeoutError`` after ``GATE_WAIT_SECONDS``."""
    lock = _lock_for(service)
    contended = lock.locked()
    try:
        async with asyncio.timeout(GATE_WAIT_SECONDS):
            await lock.acquire()
    except TimeoutError:
        logger.warning(
            "session_renew_wait_timeout", service=service, waited_s=GATE_WAIT_SECONDS
        )
        raise
    if contended:
        logger.info("session_renew_waited", service=service)
    try:
        yield
    finally:
        lock.release()


def running_renewals() -> set[asyncio.Task[Any]]:
    """The refresh-and-save tasks still running on this loop (the shutdown drain waits for them)."""
    loop = asyncio.get_running_loop()
    return {job for job in _running if job.get_loop() is loop}


def note_saved() -> None:
    """Tell ``finish_on_cancel`` that the renewed session is stored.

    Called from the blocking save; does nothing outside ``finish_on_cancel``.
    """
    saved = _saved.get()
    if saved is not None:
        saved.set()


async def finish_on_cancel(service: str, work: Coroutine[Any, Any, _T]) -> _T:
    """Run ``work`` (a refresh and the save of its result); the caller holds the gate.

    When the caller is cancelled, ``work`` gets up to
    ``RENEWAL_CANCEL_GRACE_SECONDS`` to finish, then the cancellation
    propagates; further cancellations do not shorten that. ``work`` still
    running after it is cancelled and awaited, so the gate never opens while it
    runs (a store write that already began still ends). Logs
    ``session_renew_cancelled`` with ``outcome``: ``finished``, ``failed``
    (``error_type``), ``finished_late`` (the time ran out during the store
    write, which still saved the result: ``note_saved``) or ``cut`` (nothing
    saved). Without a cancellation, what ``work`` returns or raises reaches the
    caller.
    """
    saved = threading.Event()
    context = contextvars.copy_context()
    context.run(_saved.set, saved)
    job = asyncio.create_task(work, context=context)
    _running.add(job)
    job.add_done_callback(_running.discard)
    try:
        return await asyncio.shield(job)
    except asyncio.CancelledError:
        loop = asyncio.get_running_loop()
        deadline = loop.time() + RENEWAL_CANCEL_GRACE_SECONDS
        while not job.done() and (left := deadline - loop.time()) > 0:
            with contextlib.suppress(asyncio.CancelledError):
                await asyncio.wait({job}, timeout=left)
        if not job.done():
            job.cancel()
        while not job.done():
            with contextlib.suppress(asyncio.CancelledError):
                await asyncio.wait({job})
        if job.cancelled() and saved.is_set():
            logger.info(
                "session_renew_cancelled",
                service=service,
                outcome="finished_late",
                grace_s=RENEWAL_CANCEL_GRACE_SECONDS,
            )
        elif job.cancelled():
            logger.warning(
                "session_renew_cancelled",
                service=service,
                outcome="cut",
                grace_s=RENEWAL_CANCEL_GRACE_SECONDS,
            )
        elif (error := job.exception()) is not None:
            logger.warning(
                "session_renew_cancelled",
                service=service,
                outcome="failed",
                error_type=type(error).__name__,
            )
        else:
            logger.info("session_renew_cancelled", service=service, outcome="finished")
        raise
