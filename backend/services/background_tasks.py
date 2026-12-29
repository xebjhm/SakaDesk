"""Shared retention helper for fire-and-forget `asyncio` background tasks.

`asyncio.create_task(coro())` without keeping a reference to the returned
`Task` is a well-known asyncio pitfall (see the stdlib docs' note on
`create_task`: "the event loop only keeps weak references to tasks... the
task can disappear mid-execution"). `backend/api/ai.py`'s `/ask` endpoint
already has to guard against exactly this for its ask tasks
(`_pending_ask_tasks`); `track_background_task` is the same
add-to-a-retained-module-level-set / discard-via-done-callback /
log-any-exception pattern, extracted so every OTHER fire-and-forget KB-index
hook (`/index/rebuild`, and the sync/blog/transcription post-sync KB-index
hooks) gets the same guarantee without re-implementing it at each call site --
a multi-minute first index (or a slow rebuild) can otherwise be silently
garbage-collected partway through.
"""

from __future__ import annotations

import asyncio
from typing import Any, Coroutine

import structlog

from backend.services import refresh_gate

logger = structlog.get_logger(__name__)

# How long the shutdown drain waits. A cancelled session renewal may need
# ``RENEWAL_CANCEL_GRACE_SECONDS`` to save its new cookie; the extra second is
# for that save and the unwinding.
DRAIN_TIMEOUT_SECONDS = refresh_gate.RENEWAL_CANCEL_GRACE_SECONDS + 1.0

# Retained so the event loop's weak task references can never GC one of these
# mid-run; `_on_task_done` discards each entry once it actually finishes.
_background_tasks: set[asyncio.Task] = set()


def track_background_task(coro: Coroutine[Any, Any, Any], *, name: str) -> asyncio.Task:
    """Schedule `coro` via `asyncio.create_task`, retained so it can't be GC'd.

    `name` identifies the task in the exception log (`background_task.failed`)
    if `coro` raises -- callers should pass something specific enough to tell
    hooks apart (e.g. `"index_rebuild"`, `"sync_knowledge_index"`).

    Raises `RuntimeError` if there is no running event loop, same as a bare
    `asyncio.create_task` -- callers that may run outside one (e.g.
    `transcription_service`'s sync-context callers) must still guard this
    themselves.
    """
    task = asyncio.create_task(coro)
    _background_tasks.add(task)
    task.add_done_callback(lambda t: _on_task_done(t, name))
    return task


def _on_task_done(task: asyncio.Task, name: str) -> None:
    _background_tasks.discard(task)
    if task.cancelled():
        return
    exc = task.exception()
    if exc is not None:
        logger.error("background_task.failed", name=name, exc_info=exc)


async def drain_background_tasks(timeout: float = DRAIN_TIMEOUT_SECONDS) -> None:
    """Shutdown-barrier hook (C1a): cancel every tracked task and wait for it
    to actually finish unwinding before returning.

    This is the app-shutdown write barrier's coverage for the
    `track_background_task` family (e.g. `sync_search_index`, which writes
    `search_index.db`) -- without it, a fire-and-forget writer task could
    still be mid-write when `data_lock.release()` runs. Cancelling and then
    waiting (rather than just calling `.cancel()`) guarantees this
    returns only once every task is done/cancelled, not merely "asked to
    stop". A session renewal is not cut off by that cancel: its
    refresh-and-save step gets `refresh_gate.RENEWAL_CANCEL_GRACE_SECONDS`
    to finish first, because cutting it off can lose the sign-in. Every
    caller that renews is a tracked task today; the refresh-and-save steps
    in `refresh_gate.running_renewals` are waited for as well (and not
    cancelled here), so a renewal no tracked task owns is still waited
    for. Never takes longer than
    `timeout`, so a writer that swallows `CancelledError` and hangs cannot
    deadlock shutdown; what is still running then is logged loudly with its
    count (I2 posture: never fail silently).
    """
    tasks = set(_background_tasks)
    for task in tasks:
        task.cancel()
    waiting = tasks | refresh_gate.running_renewals()
    if not waiting:
        return
    # asyncio.wait, not wait_for(gather): on a timeout that would cancel every
    # task again and then wait for them without a limit.
    _, still_running = await asyncio.wait(waiting, timeout=timeout)
    if still_running:
        logger.error(
            "drain_background_tasks.timed_out",
            timeout=timeout,
            outstanding=len(still_running),
        )
