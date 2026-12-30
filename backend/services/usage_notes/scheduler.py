"""The usage notes' one background task.

Each :meth:`UsageNotesScheduler.tick` writes the flags that wait, brings the file to the
current week, then, from :data:`STARTUP_DELAY_S` after the start: asks for the deletions
that are due (also while the notes are off or the receiver is closed), and sends last week's
note once its time has come and the receiver says it accepts notes. What fails is tried
again after a random while. A flag wakes it early, and so does a request to delete.

Every step is on disk before the next begins, so the task can be cancelled anywhere.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from typing import Optional

import structlog

from backend.services import usage_notes
from backend.services.background_tasks import track_background_task
from backend.services.shutdown_state import is_shutting_down
from backend.services.usage_notes import flags, note, schema, sender, store

logger = structlog.get_logger(__name__)

STARTUP_DELAY_S = 60.0
MAX_SLEEP_S = 900.0  # also after sleep/resume and clock changes
MIN_SLEEP_S = 1.0
FORGET_ANSWER_S = 5.0
"""How long the page waits for a deletion before it is told that it waits."""

_active: Optional["UsageNotesScheduler"] = None


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _holds(until: Optional[datetime], now: datetime) -> bool:
    """Whether ``until`` still holds something back. A moment further away than any the
    app sets came from a wrong clock and does not."""
    return until is not None and now < until <= now + note.ASK_EVERY


class UsageNotesScheduler:
    """See the module docstring. Use it from one event loop."""

    def __init__(self) -> None:
        self._task: Optional[asyncio.Task[None]] = None
        self._wake = asyncio.Event()
        # One request at a time: a number is never deleted while its note is being sent.
        self._sending = asyncio.Lock()
        # On the event loop's clock, which nobody sets.
        self._network_from: Optional[float] = None
        self._forget_from: Optional[datetime] = None

    def start(self) -> None:
        """Start the task; without a receiver address there is nothing to do."""
        global _active
        if self._task is not None:
            return
        if usage_notes.RECEIVER_URL is None:
            logger.info("usage_notes_skipped", reason="no_address")
            return
        loop = asyncio.get_running_loop()

        def wake() -> None:
            loop.call_soon_threadsafe(self._wake.set)

        self._network_from = loop.time() + STARTUP_DELAY_S
        self._task = asyncio.create_task(self._run(), name="usage_notes")
        flags.set_listener(wake)
        _active = self

    async def stop(self) -> None:
        """End the task, cutting off a request it is making, and write the flags noted so
        far; later ones are lost. A cut-off note counts as possibly stored and goes out
        again in the next run. A deletion ``forget_soon`` started is not waited for here.
        Idempotent."""
        global _active
        if _active is self:
            _active = None
        task, self._task = self._task, None
        if task is None:
            return
        flags.set_listener(None)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        # A cancelled step's thread may still run. The drain waits for one that drains, the
        # read for one that is writing; ``note.settle`` writes nothing once shutdown began.
        await asyncio.to_thread(flags.drain)
        await asyncio.to_thread(store.read)

    async def _run(self) -> None:
        while not is_shutting_down():
            try:
                delay = await self.tick()
            except Exception as e:
                logger.error("usage_notes_tick_failed", error_type=type(e).__name__)
                delay = MAX_SLEEP_S
            try:
                await asyncio.wait_for(self._wake.wait(), timeout=delay)
            except TimeoutError:
                pass
            self._wake.clear()

    async def tick(self) -> float:
        """Do what is due; return the seconds until something may be due again."""
        await asyncio.to_thread(flags.drain)
        state = await asyncio.to_thread(note.settle)
        now = _now()
        waits = [(schema.week_end(schema.week_of(now)) - now).total_seconds()]
        startup = (self._network_from or 0.0) - asyncio.get_running_loop().time()
        reason = "file_unreadable" if state.trouble else sender.blocked_reason()
        if self._network_from is not None and startup > 0:
            reason = reason or "startup"
            waits.append(startup)
        if reason is not None:
            logger.debug("usage_network_skipped", reason=reason)
        else:
            if not _holds(self._forget_from, now):
                await self.forget_waiting()
            await self._send()
            state = await asyncio.to_thread(store.read)
            now = _now()
            moments = [f.after for f in state.forget]
            if state.due:
                moments += [state.due.send_at, state.ask_from]
            # Those already past are held back by something else.
            waits += [(m - now).total_seconds() for m in moments if m and m > now]
        return max(MIN_SLEEP_S, min(*waits, MAX_SLEEP_S))

    async def forget_waiting(self) -> None:
        """Ask for every deletion that waits; a failure is tried again later."""
        async with self._sending:
            ids = await asyncio.to_thread(note.deletions_due)
            self._forget_from = None
            for start in range(0, len(ids), sender.FORGET_MAX_IDS):
                chunk = ids[start : start + sender.FORGET_MAX_IDS]
                if not await sender.forget(chunk):
                    self._forget_from = note.later(note.RETRY_S)
                    return
                await asyncio.to_thread(note.forgotten, frozenset(chunk))

    async def _send(self) -> None:
        async with self._sending:
            state = await asyncio.to_thread(store.read)
            due = state.due
            if due is None or not store.is_on(state) or _now() < due.send_at:
                return
            if not await asyncio.to_thread(note.available):
                return  # it has logged why
            if schema.week_of(_now()) != schema.next_week(due.note.week):
                logger.debug("usage_note_skipped", reason="clock_behind")
                return
            if not await self._receiver_accepts(state):
                return
            claimed = await asyncio.to_thread(note.begin_send, due.note.id)
            if claimed is None:
                return
            outcome = await sender.send_note(claimed.body)
            await asyncio.to_thread(note.end_send, claimed, outcome)

    async def _receiver_accepts(self, state: store.State) -> bool:
        """The receiver's last answer while it holds, else a new one."""
        if _holds(state.ask_from, _now()):
            if not state.asked_open:
                logger.debug("usage_note_skipped", reason="receiver_last_said_no")
            return state.asked_open
        accepts = await sender.accepts_notes(schema.load().version)
        await asyncio.to_thread(note.keep_receiver_state, accepts)
        return accepts is True


async def _forget_now(scheduler: UsageNotesScheduler) -> None:
    try:
        await scheduler.forget_waiting()
    except Exception as e:
        logger.error("usage_forget_failed", status=None, error_type=type(e).__name__)


async def forget_soon() -> None:
    """Try the waiting deletions now and wait at most :data:`FORGET_ANSWER_S` for them.

    Without a running scheduler, or where nothing may be sent, they go on waiting.
    """
    reason = "not_running" if _active is None else sender.blocked_reason()
    if _active is None or reason is not None:
        logger.info("usage_forget_skipped", reason=reason)
        return
    task = track_background_task(_forget_now(_active), name="usage_forget")
    await asyncio.wait({task}, timeout=FORGET_ANSWER_S)
    if _active is not None:
        _active._wake.set()  # to look at what still waits
