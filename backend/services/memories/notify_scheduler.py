"""Memories notification scheduler (spec 15, 9.3).

One asyncio task, started by the FastAPI lifespan (``main.py``) after the
auto-sync scheduler and stopped before the write barrier, because it writes
``app_state.db`` (the ledger and the card baselines) under the data lock.

Each :meth:`MemoriesNotifyScheduler.tick`:

1. reads the clock and the settings; the daily slot is
   ``memories_notify_time`` (JST, ``notify_rules.parse_slot``); the output
   dir is resolved once, in a thread;
2. stops when shutdown has begun or :meth:`~MemoriesNotifyScheduler.stop`
   was called (``reason=shutting_down``);
3. lists every service with the checked listing (once per tick; every
   builder reads this listing but the recap builder, which lists again
   through ``notify_content.recap_plan`` -> ``recap.recap_years_checked``)
   and keeps those with a data dir or a listing
   that was not whole (an archive away while the index holds its rooms, or a
   listing that failed or raised; such a service is kept with no people,
   see :meth:`~MemoriesNotifyScheduler._service_data`), then keeps only the
   groups the fan currently has
   selected (:func:`read_selected_services`, see *Selected groups* below);
   builds the candidate occasions (``notify_rules``) from those and keeps
   only those whose window is open now;
4. with ``notifications_enabled`` off, logs ``notifications_off`` (debug),
   records nothing and only runs the due card checks silently (step 8);
5. drops the kinds whose toggle is off (``kind_off``, debug, nothing
   recorded), so turning a toggle on later the same day still delivers;
6. drops the occasions already in the ledger (``already_done``);
7. builds the plans (``notify_content``). On This Day with no moment is
   recorded ``empty`` only when every service's room listing was whole (a
   ``messages`` folder that is gone, the nearest folder above it that exists
   listable, is a whole, empty listing) and every room's facts could be
   read; when a listing was not (its storage away: no folder above
   ``messages`` there at all, or one that cannot be listed, while the index
   holds its rooms, or the listing failed or raised; see
   :meth:`MemoriesNotifyScheduler._service_data`), or a room's facts could
   not be read (``facts.facts_unread``: a room out of reach, a
   failed fact query), the day may only look empty and stays owed,
   unrecorded, and is asked again on the next tick
   (``memories_notify_skip reason=rooms_unlisted``, info, ``count`` = such
   services; else ``reason`` that room code, ``count`` = such room reads; at
   most once per reason per :data:`FAILURE_LOG_INTERVAL`).
   Only that verdict waits: a moment found in the services that did list is
   sent on the same tick, and the day has no second toast, so when the
   service out of reach held the better moment the day's toast is the other
   one. A day still owed when the JST day ends lapses unrecorded, as a
   missed slot does; the first tick of the next day writes one
   ``memories_notify_skip reason=owed_lapsed`` with its ``occasion`` date
   (kept in memory: after a restart there is no such line). Every explicit
   :class:`~notify_content.Skipped` is recorded ``skipped`` (one row each,
   so the skip is not re-logged every tick). A recap year without a recap
   at this tick records nothing: the occasion stays owed while its window
   is open and every later tick asks again
   (``memories_notify_skip reason=no_recap_yet``, debug, ``count`` per
   service). The birthday, birthday reminder and anniversary occasions of a
   service whose listing was not whole are not built (a person listed with
   part of her rooms could read ``graduated`` or get a start from part of
   them): nothing is recorded, they stay owed and are asked again
   (``memories_notify_skip kind=birthday|anniversary reason=rooms_unlisted``,
   info, ``count`` = such occasions, at most once per kind and service per
   :data:`FAILURE_LOG_INTERVAL`). A recap occasion whose years scan could
   not read every room, whether or not the scan lists its year from the
   other rooms, is owed and unrecorded the same way
   (``reason=recap_years_incomplete``, info, ``count`` per service, at most
   once per service per :data:`FAILURE_LOG_INTERVAL`). The recap occasions
   of a service with a sync running or queued
   (:func:`sync_in_progress`, the sync coordinator's queue) are held the
   same way, unbuilt and unrecorded (``reason=sync_running``, debug,
   ``count`` per service), so the toast never says a recap is ready while
   its messages are still downloading; every other kind is not held. A
   recap year on the shelf that the background preparation has not
   prepared yet (:func:`recap_prepared`, ``recap_prep.prepared``) is owed
   and unrecorded the same way (``reason=not_prepared_yet``, debug,
   ``count`` per service); it is read last, after the sync hold, the years
   scan and its holds, so a scan that is not whole keeps its own reason
   even while an earlier answer still says prepared. A preparation pass
   that ends prepared wakes the loop (:func:`recap_was_prepared`, the
   ``recap_prep.on_prepared`` listener ``main.py`` sets) only when that
   service and year is in the waiting set: a tick adds each (service, year)
   to it at the moment it decides ``not_prepared_yet``, and replaces it, at
   the end of its recap builds, with the ones that tick left waiting (so a
   service whose recaps it held at ``sync_running``, a recap kind turned
   off or a group no longer selected drops out); a tick with notifications
   off empties it, and one that stops before the end of its builds
   (shutdown, a failure) leaves it as it was, with what it added. A call
   before the first tick, or with nothing of that service and year
   waiting, wakes nothing. The wake only ends the
   wait, and every tick reads the answer again, because it can turn true
   without a wake. A
   finished sync wakes the loop (:meth:`request_card_check`, set once its
   Memories refresh is scheduled, before the refresh has run; not at all
   when the refresh cannot be scheduled), so a held or newly possible
   recap is looked at again on the woken tick or, if that tick still sees
   the job, on the card-check tick :data:`CARD_CHECK_DELAY_S` later. For
   such a sync the preparation's answer is false first through the
   refresh's pending mark and then, once the refresh has ended, through
   the drop that comes with the sync's request for a pass, so such a tick
   delivers the recap only once that pass has ended prepared; until then
   it holds it at ``not_prepared_yet``, and the pass's
   ``recap_was_prepared`` call ends the wait. A failed sync wakes nothing:
   when it opened its mark, its recap waits for that pass in the same way;
   when it stopped before the mark, nothing changed, and the next tick, at
   the latest :data:`MAX_SLEEP_S` later, delivers what the stored data
   gives;
8. runs the card checks that are due: every service with data on the first
   tick after start, and each service :data:`CARD_CHECK_DELAY_S` after
   :meth:`request_card_check` (a finished sync). A due check of a service
   whose listing was not whole is held (no check from a short listing, so no
   baseline moves; ``memories_notify_skip kind=card reason=rooms_unlisted``,
   info, at most once per service per :data:`FAILURE_LOG_INTERVAL`): it uses
   up its due mark, never sets the wake, and is asked again on every later
   tick at the loop's ordinary pace, running once on the first tick whose
   listing is whole. They run whatever the
   settings: with ``notifications_enabled`` or ``memories_notify_cards`` off
   they advance the baselines **silently** (no toast, no ledger row), so
   turning notifications back on never floods old cards. A group that is not
   selected is checked silently in the same way, so adding it back never
   floods either. When live, a toast's baseline advance is applied only
   after its keys are claimed;
9. delivers recap, birthday, anniversary, birthday_soon, on_this_day, card.
   Each plan claims every occasion it covers before the toast (at most once:
   a failed or interrupted show is never retried) and finishes only the keys
   it claimed. In Memories the claims are finished ``suppressed`` and no
   toast is shown. Shutdown is checked before every unit, never in the
   middle of one;
10. logs ``memories_notify_tick`` (``due`` = occasions still owed, i.e. open,
    enabled and not yet in the ledger, plus card toasts; ``sent``,
    ``suppressed``, ``next_in_s``).

Selected groups (spec 1.2, Memories follow the active services): the backend
has no list of its own of the groups the fan shows. Removing a group from the
rail deletes its login (``AuthService.remove_service``) and drops it from the
frontend's persisted store, but its archive stays, and so does the login of a
group removed before that was so. So the scheduler reads that store's ``state.selectedServices``
from the ``sakadesk-app-state`` pref (:func:`read_selected_services`, in a
thread). When the pref is missing or unreadable it falls back to every group
(``memories_notify_selected_fallback``, debug, with ``reason``). A group with
data that is not selected is skipped before any occasion is built:
``memories_notify_skip reason=not_selected`` (debug, once per tick, with
``count``), and no ledger row is written, so adding it back the same day
still delivers that day's toasts.

Failures are isolated: each service's listing, each On This Day build, each
per-service birthday / anniversary block, each recap occasion, each
per-service card check and each delivery unit catches its own error, so one
bad file, builder or claim never silences the others. ``memories_notify_failed``
carries ``stage`` (``list`` / ``selected`` / ``build`` / ``cards`` /
``deliver`` / ``send`` inside a tick; ``tick`` / ``prune`` for the loop;
``card_request`` for :func:`request_card_check`; ``prepared_wake`` for
:func:`recap_was_prepared`), ``kind``, ``service``,
``error_type`` and ``where`` (the innermost frame as
``module:function:line``; code, never data). A repeat of the same
(``stage``, ``kind``, ``error_type``) is logged at most once per
:data:`FAILURE_LOG_INTERVAL`, with ``repeats`` = the failures suppressed
since the last line. A failed card check keeps its pending mark, re-armed
to retry :data:`CARD_CHECK_DELAY_S` later; each further failure in a row
doubles that wait, up to :data:`CARD_RETRY_MAX_S`, and one check that runs
brings it back (``memories_card_check_backoff``, info, per change of the
wait: ``service``, ``delay_s``, ``failures``, ``reason=recovered`` on the
way back).

The loop waits :data:`STARTUP_DELAY_S` (any wake that happens ends that
wait early: a settings change or a card-check request; a prepared wake
cannot, as none comes before the first tick), prunes ledger rows older than
:data:`PRUNE_AFTER` once, then ticks and waits until the next slot / JST
midnight / due card check, at most :data:`MAX_SLEEP_S`, or until woken
(:func:`memories_notify_settings_changed`, :func:`request_card_check`,
:func:`recap_was_prepared`). A
day's On This Day left owed (a listing that is not whole, or a room whose
facts could not be read) and a card check held for a listing that is not
whole set no wake of their own: they are tried again at that ordinary pace.

Logs carry ids, codes and counts only, and one date: ``memories_notify_tick``,
``memories_notify_skip`` (``kind``, ``service``, ``reason``, ``count`` /
``member_id`` / ``occasion``, the JST date of a lapsed On This Day),
``memories_notify_failed`` (``stage``, ``error_type``, plus
``kind`` / ``service``), ``memories_card_check``,
``memories_card_check_backoff`` and ``memories_notify_wake_requested``
(``woken``; from :func:`recap_was_prepared` also ``source``, ``service``
and the recap ``year``). Never a title, body, name, route or path.
(``binder.subscription_start`` itself logs a bad stored start at most once
per person per JST day, on every path.)
"""

from __future__ import annotations

import asyncio
import json
import re
from collections.abc import Awaitable, Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from typing import Any, Optional

import structlog

from backend.services import app_state, notification_service, settings_store, ui_state
from backend.services.memories import binder, people
from backend.services.memories import facts as mf
from backend.services.memories import index as mi
from backend.services.memories import notify_content as nc
from backend.services.memories import recap_prep, subscriptions
from backend.services.memories.cards import parse_birthday
from backend.services.memories.notify_rules import (
    SETTING_FOR_KIND,
    Occasion,
    anniversary_occasions,
    birthday_occasions,
    is_open,
    jst_today,
    next_wake,
    on_this_day_occasion,
    parse_slot,
    recap_occasions,
)
from backend.services.notification_planner import MemoryToastPlan
from backend.services.shutdown_state import is_shutting_down

logger = structlog.get_logger(__name__)

STARTUP_DELAY_S = 60.0
MAX_SLEEP_S = 900.0  # re-evaluate at least every 15 min (sleep/resume, clock changes)
CARD_CHECK_DELAY_S = 120.0  # after a sync, let the memory index build first
# A card check that raised again and again: each failure in a row doubles the
# wait before the next try, from CARD_CHECK_DELAY_S up to this (a failure that
# lasts costs one light try an hour, not one every 2 minutes)
CARD_RETRY_MAX_S = 3600.0
STOP_TIMEOUT_S = 5.0
PRUNE_AFTER = timedelta(days=400)
RETRY_AFTER_FAILURE_S = 60.0  # the wait after a tick that raised
FAILURE_LOG_INTERVAL = timedelta(hours=1)  # one line per repeating failure
APP_STATE_PREF = "sakadesk-app-state"  # the frontend's persisted zustand store

DELIVERY_ORDER = (
    "recap",
    "birthday",
    "anniversary",
    "birthday_soon",
    "on_this_day",
    "card",
)

NotifyKey = app_state.NotifyKey
ClockFn = Callable[[], datetime]
SleepFn = Callable[[float], Awaitable[Any]]
LoadSettingsFn = Callable[[], Awaitable[Mapping[str, Any]]]
SendFn = Callable[[MemoryToastPlan], Awaitable[bool]]
SelectedFn = Callable[[], Awaitable[Optional[frozenset[str]]]]
SyncInProgressFn = Callable[[str], bool]
RecapPreparedFn = Callable[[str, int, datetime], bool]

_active: Optional["MemoriesNotifyScheduler"] = None


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _selected_from_prefs() -> tuple[Optional[frozenset[str]], str]:
    """``(selected services, "")`` or ``(None, reason code)``. Blocking."""
    try:
        raw = app_state.get_prefs().get(APP_STATE_PREF)
    except Exception:
        return None, "unreadable"
    if raw is None:
        return None, "missing"
    try:
        bundle = json.loads(raw) if isinstance(raw, str) else raw
        selected = bundle["state"]["selectedServices"]
    except (ValueError, KeyError, TypeError):
        return None, "unreadable"
    if not isinstance(selected, list) or not all(isinstance(s, str) for s in selected):
        return None, "unreadable"
    return frozenset(selected), ""


def sync_in_progress(service: str) -> bool:
    """Whether a sync of ``service`` runs or waits in the sync coordinator.

    The coordinator's queue is the one source of truth: every sync path
    enqueues there. Imported lazily, like the auto-sync scheduler does,
    because the coordinator reaches the sync API, which imports this module.
    """
    from backend.services.sync_coordinator import get_coordinator

    return get_coordinator().sync_in_progress(service)


def recap_prepared(service: str, year: int, now: datetime) -> bool:
    """Whether the background preparation has prepared ``year`` of
    ``service`` on the JST day of ``now`` (``recap_prep.prepared``), read at
    the moment a recap notice is decided, never cached."""
    return recap_prep.prepared(service, year, now=now)


async def read_selected_services() -> Optional[frozenset[str]]:
    """The groups the fan has selected in the app, or ``None`` = every group.

    Read from the frontend's persisted store (the ``sakadesk-app-state``
    pref, ``state.selectedServices``) in a thread; see *Selected groups* in
    the module docstring. ``None`` when the pref is missing or unreadable,
    with a ``memories_notify_selected_fallback`` debug breadcrumb (``reason``).
    """
    selected, reason = await asyncio.to_thread(_selected_from_prefs)
    if selected is None:
        logger.debug("memories_notify_selected_fallback", reason=reason)
    return selected


def _key(occ: Occasion) -> NotifyKey:
    return (occ.kind, occ.service, occ.subject, occ.occasion)


@dataclass(frozen=True)
class TickResult:
    due: int  # occasions still owed (open, enabled, not in the ledger) + card toasts
    sent: int
    suppressed: int
    next_in_s: float


@dataclass
class _Unit:
    """One toast and every ledger key it covers (the first decides the claim);
    a card toast also carries the baseline advance applied after the claim."""

    plan: MemoryToastPlan
    covered: list[NotifyKey]
    advance: nc.BaselineAdvance | None = None


@dataclass
class _ServiceData:
    sdir: Path
    summaries: Sequence[mi.MemberSummary]
    whole: bool = True  # the room listing was whole (``mi.list_members_checked``)


@dataclass
class _Counts:
    due: int = 0
    sent: int = 0
    suppressed: int = 0
    units: list[_Unit] = field(default_factory=list)
    # (service, year) of the recap notices this tick left at not_prepared_yet
    awaiting: set[tuple[str, int]] = field(default_factory=set)


class _Halted(BaseException):
    """Internal: shutdown began or stop() was called; leave the tick now.

    A ``BaseException`` so the per-unit ``except Exception`` isolation never
    swallows it.
    """


def _skip(kind: str, service: str, reason: str, **extra: Any) -> None:
    logger.info(
        "memories_notify_skip", kind=kind, service=service, reason=reason, **extra
    )


def _quiet_skip(kind: str, service: str, reason: str, count: int) -> None:
    """A skip that repeats every tick while a setting stays off: debug level."""
    logger.debug(
        "memories_notify_skip", kind=kind, service=service, reason=reason, count=count
    )


_NOT_CODE = re.compile(r"[^A-Za-z0-9_.:]")


def _where(exc: BaseException) -> str:
    """The innermost frame of ``exc`` as ``module:function:line`` (code only)."""
    tb = exc.__traceback__
    if tb is None:
        return "unknown"
    while tb.tb_next is not None:
        tb = tb.tb_next
    frame = tb.tb_frame
    module = frame.f_globals.get("__name__", "unknown")
    return _NOT_CODE.sub("_", f"{module}:{frame.f_code.co_name}:{tb.tb_lineno}")


class MemoriesNotifyScheduler:
    """Computes due Memories occasions and delivers their toasts (one task)."""

    def __init__(
        self,
        services: Iterable[str],
        *,
        clock: ClockFn = _utc_now,
        sleep: SleepFn = asyncio.sleep,
        load_settings: LoadSettingsFn = settings_store.load_config,
        send: SendFn = notification_service.send_memory,
        in_memories: Callable[[], bool] = ui_state.memories_in_view,
        selected_services: SelectedFn = read_selected_services,
        sync_in_progress: SyncInProgressFn = sync_in_progress,
        recap_prepared: RecapPreparedFn = recap_prepared,
    ) -> None:
        self._services = list(services)
        self._clock = clock
        self._sleep = sleep
        self._load_settings = load_settings
        self._send = send
        self._in_memories = in_memories
        self._selected_services = selected_services
        self._sync_in_progress = sync_in_progress
        self._recap_prepared = recap_prepared
        self._task: asyncio.Task[None] | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._wake = asyncio.Event()
        self._stopping = False
        self._first_card_check = True
        self._card_pending: dict[str, datetime] = {}
        # services whose due card check is held until a listing is whole; kept
        # apart from ``_card_pending`` so a held check never sets the wake
        self._card_held: set[str] = set()
        # service -> card checks that raised in a row (the retry's backoff)
        self._card_failures: dict[str, int] = {}
        self._bad_birthdays: set[tuple[str, str]] = set()
        # (stage, kind, error_type) -> (last logged at, suppressed since)
        self._failure_log: dict[tuple[str, str, str], tuple[datetime, int]] = {}
        # service -> when its recap_years_incomplete skip was last logged
        self._incomplete_log: dict[str, datetime] = {}
        # reason -> when an owed On This Day was last logged with it
        self._otd_owed_log: dict[str, datetime] = {}
        # service -> when its held card check was last logged
        self._card_held_log: dict[str, datetime] = {}
        # (kind, service) -> when its held birthdays / anniversaries were logged
        self._person_held_log: dict[tuple[str, str], datetime] = {}
        # the JST day whose On This Day this instance last left owed
        self._otd_owed: date | None = None
        # (service, year) of the recap notices left owed with
        # not_prepared_yet: the only ones a prepared wake is for. Filled and
        # cleared by the tick only: each one is added the moment the tick
        # decides it, the set is replaced at the end of the tick's recap
        # builds with the ones that tick left waiting, and emptied by a tick
        # with notifications off (see the module docstring); always replaced
        # as a whole frozenset, so another thread reads a consistent set
        self._awaiting_prepared: frozenset[tuple[str, int]] = frozenset()

    # --- lifecycle --------------------------------------------------------------

    def start(self) -> None:
        """Create the one ``memories_notify`` task. Idempotent while running."""
        global _active
        if self._task is not None:
            return
        self._stopping = False
        self._loop = asyncio.get_running_loop()
        self._task = asyncio.create_task(self._run(), name="memories_notify")
        _active = self

    async def stop(self) -> None:
        """Ask the loop to exit at its next check point; after
        :data:`STOP_TIMEOUT_S` cancel it. Idempotent."""
        global _active
        if _active is self:
            _active = None
        self._stopping = True
        self._wake.set()
        task, self._task = self._task, None
        if task is None:
            return
        done, _ = await asyncio.wait({task}, timeout=STOP_TIMEOUT_S)
        if not done:
            task.cancel()
        await asyncio.gather(task, return_exceptions=True)

    def wake(self) -> None:
        """End the current wait early (settings changed). Event-loop thread only."""
        self._wake.set()

    def waiting_for_prepared(self, service: str, year: int) -> bool:
        """Whether the recap notice of (``service``, ``year``) is in the
        waiting set: a tick decided ``not_prepared_yet`` for it, and no tick
        since replaced the set without it or emptied it (see the module
        docstring). False before the first tick. Safe from any thread (the
        set is replaced as a whole)."""
        return (service, year) in self._awaiting_prepared

    def wake_from_anywhere(self) -> None:
        """:meth:`wake` from any thread. The cases:

        - on the loop that started the task: the event is set at once;
        - on any other thread (or another loop): the set is handed to that
          loop with ``call_soon_threadsafe``;
        - before :meth:`start` (no loop yet): the event is set at once.

        The only caller, :func:`recap_was_prepared`, reaches it only while
        this scheduler is the active one, which ends in :meth:`stop` before
        the loop can close; were the loop closed anyway,
        ``call_soon_threadsafe`` would raise ``RuntimeError``, which that
        caller catches."""
        loop = self._loop
        try:
            running: asyncio.AbstractEventLoop | None = asyncio.get_running_loop()
        except RuntimeError:
            running = None
        if loop is None or running is loop:
            self._wake.set()
        else:
            loop.call_soon_threadsafe(self._wake.set)

    def request_card_check(self, service: str) -> None:
        """Mark ``service`` for a card check :data:`CARD_CHECK_DELAY_S` from now.

        A pending mark is kept (the check is not pushed back by every sync,
        and a retry backed off after failures is not brought forward). A
        service this scheduler does not know is ignored (debug
        breadcrumb). Wakes the loop so its wait includes the new due time.
        """
        if service not in self._services:
            logger.debug("memories_notify_card_check_ignored", service="unknown")
            return
        self._card_pending.setdefault(service, self._clock())
        self._wake.set()

    def _failed(self, stage: str, kind: str, service: str, exc: BaseException) -> None:
        """``memories_notify_failed``, once per (stage, kind, error_type) per
        :data:`FAILURE_LOG_INTERVAL`; ``repeats`` counts the suppressed ones."""
        key = (stage, kind, type(exc).__name__)
        now = self._clock()
        last = self._failure_log.get(key)
        if last is not None and now - last[0] < FAILURE_LOG_INTERVAL:
            self._failure_log[key] = (last[0], last[1] + 1)
            return
        self._failure_log[key] = (now, 0)
        logger.error(
            "memories_notify_failed",
            stage=stage,
            kind=kind,
            service=service,
            error_type=key[2],
            where=_where(exc),
            repeats=last[1] if last is not None else 0,
        )

    def _halted(self) -> bool:
        return self._stopping or is_shutting_down()

    def _check(self) -> None:
        if self._halted():
            raise _Halted

    # --- the loop -------------------------------------------------------------------

    async def _wait(self, seconds: float) -> None:
        """Sleep ``seconds`` or until woken (same pattern as AutoSyncScheduler)."""
        sleeper = asyncio.ensure_future(self._sleep(seconds))
        waker = asyncio.ensure_future(self._wake.wait())
        try:
            await asyncio.wait({sleeper, waker}, return_when=asyncio.FIRST_COMPLETED)
            if sleeper.done():
                sleeper.result()  # surface a sleep failure
            else:
                self._wake.clear()
        finally:
            for pending in (sleeper, waker):
                if not pending.done():
                    pending.cancel()
            await asyncio.gather(sleeper, waker, return_exceptions=True)

    async def _run(self) -> None:
        await self._wait(STARTUP_DELAY_S)
        if self._halted():
            return
        try:
            pruned = await app_state.aprune_memory_notifications(
                self._clock() - PRUNE_AFTER
            )
            logger.info("memories_notify_pruned", count=pruned)
        except Exception as exc:
            self._failed("prune", "*", "*", exc)
        while not self._halted():
            try:
                delay = (await self.tick()).next_in_s
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                self._failed("tick", "*", "*", exc)
                delay = RETRY_AFTER_FAILURE_S
            if self._halted():
                return
            await self._wait(delay)

    # --- one tick -------------------------------------------------------------------

    async def tick(self) -> TickResult:
        """One evaluation (public for tests); see the module docstring.

        It runs in one ``subscriptions.read_warning_scope``: an unreadable
        ``subscriptions.json`` warns once per tick.
        """
        with subscriptions.read_warning_scope():
            return await self._tick()

    async def _tick(self) -> TickResult:
        now = self._clock()
        self._otd_lapsed(jst_today(now))
        settings = await self._load_settings()
        slot = parse_slot(settings.get("memories_notify_time"))
        notify_on = bool(settings.get("notifications_enabled", True))
        cards_on = bool(settings.get(SETTING_FOR_KIND["card"], False))
        counts = _Counts()
        try:
            self._check()
            base = await asyncio.to_thread(people.output_dir)
            data = await self._service_data(base)
            shown = await self._only_selected(data)
            occasions = [
                o for o in self._occasions(shown, now, slot) if is_open(o.window, now)
            ]
            ctx = await nc.load_context(settings, now)
            if not notify_on:
                self._otd_owed = None  # not asked any more: nothing lapses
                self._awaiting_prepared = frozenset()  # no recap is asked
                if occasions:
                    _quiet_skip("*", "*", "notifications_off", len(occasions))
                await self._check_cards(ctx, data, set(), now, counts)
                return self._result(now, slot, counts)
            occasions = self._drop_kinds_off(occasions, settings)
            if not any(o.kind == "on_this_day" for o in occasions):
                self._otd_owed = None  # not asked any more: nothing lapses
            occasions = await self._drop_done(occasions)
            counts.due = len(occasions)
            await self._build(ctx, shown, base, occasions, counts)
            self._awaiting_prepared = frozenset(counts.awaiting)
            await self._check_cards(
                ctx, data, set(shown) if cards_on else set(), now, counts
            )
            counts.due += sum(1 for u in counts.units if u.plan.kind == "card")
            await self._deliver(counts)
        except _Halted:
            _skip("*", "*", "shutting_down")
        return self._result(now, slot, counts)

    def _result(self, now: datetime, slot: time, counts: _Counts) -> TickResult:
        next_in = next_wake(now, slot, MAX_SLEEP_S)
        if self._card_pending:
            earliest = min(self._card_pending.values())
            card_in = (earliest - now).total_seconds() + CARD_CHECK_DELAY_S
            next_in = max(1.0, min(next_in, card_in))
        result = TickResult(counts.due, counts.sent, counts.suppressed, next_in)
        logger.info(
            "memories_notify_tick",
            due=counts.due,
            sent=counts.sent,
            suppressed=counts.suppressed,
            next_in_s=round(next_in, 1),
        )
        return result

    async def _service_data(self, base: Path) -> dict[str, _ServiceData]:
        """Every service with a data dir, its people, and whether its room
        listing was whole (listing runs in a thread).

        The checked listing decides whether a service counts
        (``mi.list_members_checked``, D1): a data dir that is not there is
        listed all the same. When the storage cannot be reached (no folder
        above ``messages`` exists, as with an unplugged drive, or one on the
        way up cannot be listed) and the index holds stored rows for it, the
        listing is not whole and the service is kept with no people; a
        whole, empty listing of a data dir that is not there (gone while the
        nearest folder above it that exists can be listed, or nothing
        archived) leaves the service out, as a service without a data dir.
        A listing that raised (``memories_notify_failed stage=list``) is kept
        as not whole with no people. A service that is not whole holds the
        day's On This Day verdict ``empty`` and its card check (see
        :meth:`_check_cards`)."""
        out: dict[str, _ServiceData] = {}
        for service in self._services:
            self._check()
            try:
                sdir = people.service_data_dir(service, base)
            except ValueError:
                _skip("*", service, "unavailable")
                continue
            try:
                summaries, whole = await mi.list_members_checked(sdir)
                if whole and not summaries:
                    if not await asyncio.to_thread(sdir.is_dir):
                        continue  # nothing archived: no data dir to speak of
            except Exception as exc:
                self._failed("list", "*", service, exc)
                summaries, whole = [], False
            out[service] = _ServiceData(sdir, summaries, whole)
        self._check()
        return out

    async def _only_selected(
        self, data: Mapping[str, _ServiceData]
    ) -> dict[str, _ServiceData]:
        """``data`` limited to the selected groups (all when unknown); the
        rest is logged once, at debug (``not_selected``, ``count``)."""
        try:
            selected = await self._selected_services()
        except Exception as exc:
            self._failed("selected", "*", "*", exc)
            selected = None
        if selected is None:
            return dict(data)
        shown = {s: d for s, d in data.items() if s in selected}
        hidden = len(data) - len(shown)
        if hidden:
            _quiet_skip("*", "*", "not_selected", hidden)
        return shown

    def _occasions(
        self, data: Mapping[str, _ServiceData], now: datetime, slot: time
    ) -> list[Occasion]:
        today = jst_today(now)
        out = [on_this_day_occasion(today, slot)]
        for service, sd in data.items():
            for summary in sd.summaries:
                mid = people.member_id(summary)
                if mid is None:
                    continue
                if summary.birthday and parse_birthday(summary.birthday) is None:
                    if (service, mid) not in self._bad_birthdays:
                        self._bad_birthdays.add((service, mid))
                        _skip("birthday", service, "bad_birthday", member_id=mid)
                out += birthday_occasions(service, mid, summary.birthday, today, slot)
                start = binder.subscription_start(summary)
                out += anniversary_occasions(service, mid, start, today, slot)
            out += recap_occasions(service, today, slot)
        return out

    def _drop_kinds_off(
        self, occasions: list[Occasion], settings: Mapping[str, Any]
    ) -> list[Occasion]:
        kept: list[Occasion] = []
        off: dict[str, int] = {}
        for occ in occasions:
            if settings.get(SETTING_FOR_KIND[occ.kind], True):
                kept.append(occ)
            else:
                off[occ.kind] = off.get(occ.kind, 0) + 1
        for kind, count in off.items():
            _quiet_skip(kind, "*", "kind_off", count)
        return kept

    async def _drop_done(self, occasions: list[Occasion]) -> list[Occasion]:
        if not occasions:
            return []
        done = await app_state.amemory_notifications_done([_key(o) for o in occasions])
        dropped: dict[str, int] = {}
        kept: list[Occasion] = []
        for occ in occasions:
            if _key(occ) in done:
                dropped[occ.kind] = dropped.get(occ.kind, 0) + 1
            else:
                kept.append(occ)
        for kind, count in dropped.items():
            _quiet_skip(kind, "*", "already_done", count)
        return kept

    async def _record(self, occ: Occasion, outcome: str) -> None:
        """A terminal ledger row without a toast (never written once halted)."""
        self._check()
        await app_state.aclaim_memory_notification(*_key(occ), outcome)

    async def _record_skipped(self, skipped: Sequence[nc.Skipped]) -> None:
        for s in skipped:
            await self._record(s.occasion, "skipped")

    async def _build(
        self,
        ctx: nc.Context,
        data: Mapping[str, _ServiceData],
        base: Path,
        occasions: list[Occasion],
        counts: _Counts,
    ) -> None:
        by_kind: dict[tuple[str, str], list[Occasion]] = {}
        for occ in occasions:
            by_kind.setdefault((occ.kind, occ.service), []).append(occ)

        listed = {s: (sd.sdir, sd.summaries) for s, sd in data.items()}
        for occ in by_kind.get(("on_this_day", "*"), []):
            self._check()
            try:
                with mf.collecting() as health:
                    otd = await nc.on_this_day_plan(
                        ctx, list(data), occ, base=base, listed=listed
                    )
                unlisted = sum(1 for sd in data.values() if not sd.whole)
                unread = mf.facts_unread(health)
                if otd is None and unlisted:
                    self._otd_owed = occ.day
                    self._otd_owed_skip(mf.ROOMS_UNLISTED, unlisted)
                elif otd is None and unread is not None:
                    self._otd_owed = occ.day
                    self._otd_owed_skip(unread, health.rooms[unread])
                elif otd is None:
                    _skip("on_this_day", "*", "empty")
                    await self._record(occ, "empty")
                    self._otd_owed = None
                else:
                    counts.units.append(_Unit(otd, [_key(occ)]))
                    self._otd_owed = None
            except Exception as exc:
                self._failed("build", "on_this_day", "*", exc)

        for service, sd in data.items():
            births = by_kind.get(("birthday", service), []) + by_kind.get(
                ("birthday_soon", service), []
            )
            annivs = by_kind.get(("anniversary", service), [])
            if not sd.whole:
                # her rooms may be listed in part: no skip or start from it
                for kind, held in (("birthday", births), ("anniversary", annivs)):
                    if held:
                        self._person_owed_skip(kind, service, len(held))
                births, annivs = [], []
            if births:
                self._check()
                try:
                    plans, skipped = await nc.birthday_plans(
                        ctx, service, sd.sdir, sd.summaries, births
                    )
                    await self._record_skipped(skipped)
                    counts.units += [
                        _Unit(p, [(p.kind, p.service, p.subject, p.occasion)])
                        for p in plans
                    ]
                except Exception as exc:
                    self._failed("build", "birthday", service, exc)
            if annivs:
                self._check()
                try:
                    oshi = await people.oshi_rooms(service, sd.summaries)
                    ordered = people.sort_people(sd.summaries, oshi)
                    groups, skipped = await nc.anniversary_plans(
                        ctx, service, sd.sdir, ordered, annivs
                    )
                    await self._record_skipped(skipped)
                    counts.units += [
                        _Unit(p, [_key(o) for o in covered]) for p, covered in groups
                    ]
                except Exception as exc:
                    self._failed("build", "anniversary", service, exc)
            recaps = by_kind.get(("recap", service), [])
            if recaps and not self._recap_held(service, len(recaps)):
                owed: dict[str, int] = {}
                incomplete = 0
                for occ in recaps:
                    self._check()
                    try:
                        reason = await self._build_recap(ctx, service, sd, occ, counts)
                    except nc.RecapYearsIncomplete:
                        incomplete += 1
                    except Exception as exc:
                        self._failed("build", "recap", service, exc)
                    else:
                        if reason is not None:
                            owed[reason] = owed.get(reason, 0) + 1
                        if reason == "not_prepared_yet" and occ.number is not None:
                            counts.awaiting.add((service, occ.number))
                            # published at once (no await since the read):
                            # a pass that ends prepared from now on wakes
                            self._awaiting_prepared = self._awaiting_prepared | {
                                (service, occ.number)
                            }
                for reason, count in owed.items():
                    _quiet_skip("recap", service, reason, count)
                if incomplete:
                    self._years_incomplete(service, incomplete)

    def _otd_lapsed(self, today: date) -> None:
        """The On This Day this instance left owed on an earlier JST day was
        never sent: it lapses unrecorded (a missed slot is caught up the same
        day only). One ``memories_notify_skip reason=owed_lapsed`` with the
        day's ``occasion`` date; kept in memory, so a restart in between
        writes none. A day the fan switched off after it was left owed (On
        This Day or notifications off) is no longer asked and writes none."""
        owed = self._otd_owed
        if owed is None or owed >= today:
            return
        self._otd_owed = None
        logger.info(
            "memories_notify_skip",
            kind="on_this_day",
            service="*",
            reason="owed_lapsed",
            occasion=owed.isoformat(),
        )

    def _person_owed_skip(self, kind: str, service: str, count: int) -> None:
        """The birthday (with its reminders) or anniversary occasions of a
        service whose room listing was not whole are not built: a person may
        be listed with part of her rooms, so she could read ``graduated`` (a
        ``skipped`` row for good) or have a start taken from part of her
        rooms. Nothing is recorded; they stay owed and are asked again on a
        later tick. ``memories_notify_skip`` (``kind`` ``birthday`` or
        ``anniversary``, ``reason=rooms_unlisted``, ``count`` = such
        occasions) at info, at most once per kind and service per
        :data:`FAILURE_LOG_INTERVAL`."""
        now = self._clock()
        last = self._person_held_log.get((kind, service))
        if last is not None and now - last < FAILURE_LOG_INTERVAL:
            return
        self._person_held_log[(kind, service)] = now
        _skip(kind, service, mf.ROOMS_UNLISTED, count=count)

    def _otd_owed_skip(self, reason: str, count: int) -> None:
        """No On This Day moment while ``count`` reads were not whole: the day
        may only look empty, so it stays owed, unrecorded, and is asked again
        on a later tick. ``reason`` is ``rooms_unlisted`` (``count`` services
        whose room listing was not whole) or the code ``facts.facts_unread``
        gave for a room whose facts could not be read (``count`` such room
        reads), e.g. ``room_out_of_reach``. ``memories_notify_skip`` at info,
        at most once per reason per :data:`FAILURE_LOG_INTERVAL`."""
        now = self._clock()
        last = self._otd_owed_log.get(reason)
        if last is not None and now - last < FAILURE_LOG_INTERVAL:
            return
        self._otd_owed_log[reason] = now
        logger.info(
            "memories_notify_skip",
            kind="on_this_day",
            service="*",
            reason=reason,
            count=count,
        )

    def _years_incomplete(self, service: str, count: int) -> None:
        """``count`` recap occasions of ``service`` whose years scan was not
        whole (:class:`~notify_content.RecapYearsIncomplete`): still owed,
        nothing recorded, asked again on a later tick. ``memories_notify_skip
        reason=recap_years_incomplete`` at info, at most once per service per
        :data:`FAILURE_LOG_INTERVAL`."""
        now = self._clock()
        last = self._incomplete_log.get(service)
        if last is not None and now - last < FAILURE_LOG_INTERVAL:
            return
        self._incomplete_log[service] = now
        logger.info(
            "memories_notify_skip",
            kind="recap",
            service=service,
            reason="recap_years_incomplete",
            count=count,
        )

    def _recap_held(self, service: str, count: int) -> bool:
        """True while a sync of ``service`` runs or waits: its ``count`` recap
        occasions stay owed, unbuilt and unrecorded (``sync_running``, debug).
        A failed read of the sync state holds them too (asked again next tick)."""
        try:
            held = self._sync_in_progress(service)
        except Exception as exc:
            self._failed("build", "recap", service, exc)
            return True
        if held:
            _quiet_skip("recap", service, "sync_running", count)
        return held

    async def _build_recap(
        self,
        ctx: nc.Context,
        service: str,
        sd: _ServiceData,
        occ: Occasion,
        counts: _Counts,
    ) -> str | None:
        """Build one recap occasion. Returns the reason it is still owed
        (nothing recorded, asked again on a later tick), else ``None``:
        ``no_recap_yet`` when a whole years scan does not list its year, and
        ``not_prepared_yet`` when it lists it but the background preparation
        has not prepared it (:func:`recap_prepared`, read only after every
        other check). A :class:`~notify_content.RecapYearsIncomplete` from a
        years scan that was not whole, listed year or not, propagates before
        ``recap_prepared`` is read."""
        got = await nc.recap_plan(ctx, service, sd.sdir, occ)
        if got is None:
            return "no_recap_yet"
        if isinstance(got, nc.Skipped):
            await self._record_skipped([got])
            return None
        year = occ.number
        if year is None:
            # recap_plan gives Skipped(no_recap) for an occasion without a
            # year, so a plan always has one; never a false reason here
            raise ValueError("recap plan without a year")
        if not self._recap_prepared(service, year, ctx.now):
            return "not_prepared_yet"
        counts.units.append(_Unit(got, [_key(occ)]))
        return None

    async def _check_cards(
        self,
        ctx: nc.Context,
        data: Mapping[str, _ServiceData],
        live: set[str],
        now: datetime,
        counts: _Counts,
    ) -> None:
        """Run the due card checks of every service in ``data`` whose room
        listing was whole. A due check of a service whose listing was not
        whole is held: it uses up its due mark (a mark sets the loop's wake)
        and is asked again on every later tick, at the loop's ordinary pace
        (at most :data:`MAX_SLEEP_S` apart, sooner after a sync or at the
        slot), until it runs on the first tick whose listing is whole (see
        :meth:`_card_hold`). A service in
        ``live``: card toasts become delivery units whose advance waits for the
        claim; any other (notifications or cards off, group not selected):
        every advance is applied at once, silently (no toast, no ledger row)."""
        ready = now - timedelta(seconds=CARD_CHECK_DELAY_S)
        due = {s for s, at in self._card_pending.items() if at <= ready}
        due |= self._card_held
        if self._first_card_check:
            due |= set(data)
        self._first_card_check = False
        for service in [s for s in self._services if s in due]:
            self._check()
            mark = self._card_pending.get(service)
            sd = data.get(service)
            if sd is not None and not sd.whole:
                self._card_hold(service, mark, ready, now)
                continue
            self._card_held.discard(service)
            try:
                if sd is not None:
                    await self._check_service_cards(
                        ctx, service, sd, counts, service in live
                    )
            except Exception as exc:
                self._failed("cards", "card", service, exc)
                self._card_retry(service, now)
                continue
            if sd is not None:  # no check ran without the service's data
                self._card_recovered(service)
            # Only a due, unchanged mark is used up; a first-tick check keeps a
            # mark that is not due yet, so the delayed check still runs.
            if mark is not None and mark <= ready:
                if self._card_pending.get(service) == mark:
                    del self._card_pending[service]

    def _card_retry(self, service: str, now: datetime) -> None:
        """Keep the mark of a card check that raised, re-armed with a backoff:
        the n-th failure in a row retries ``CARD_CHECK_DELAY_S * 2**(n-1)``
        from now, at most :data:`CARD_RETRY_MAX_S`. Each change of that wait
        logs ``memories_card_check_backoff`` (info, ``service``, ``delay_s``,
        ``failures``)."""
        failures = self._card_failures.get(service, 0) + 1
        self._card_failures[service] = failures
        delay = _retry_delay(failures)
        self._card_pending[service] = now + timedelta(
            seconds=delay - CARD_CHECK_DELAY_S
        )
        if delay != _retry_delay(failures - 1):
            logger.info(
                "memories_card_check_backoff",
                service=service,
                delay_s=delay,
                failures=failures,
            )

    def _card_recovered(self, service: str) -> None:
        """A card check that ran without raising (called only when the tick
        had the service's data, so a check ran): the retry wait is back to
        normal, with one ``memories_card_check_backoff``
        (``reason=recovered``) when it was longer. A due check of a service
        the tick has no data for runs nothing and keeps the failures in a
        row."""
        failures = self._card_failures.pop(service, 0)
        if _retry_delay(failures) != CARD_CHECK_DELAY_S:
            logger.info(
                "memories_card_check_backoff",
                service=service,
                delay_s=CARD_CHECK_DELAY_S,
                failures=0,
                reason="recovered",
            )

    def _card_hold(
        self, service: str, mark: datetime | None, ready: datetime, now: datetime
    ) -> None:
        """Hold the due card check of ``service``, whose listing was not whole:
        no check from a short listing, so no baseline moves. A due mark is used
        up (it would set the wake to one second); a mark not due yet stays.
        ``memories_notify_skip kind=card reason=rooms_unlisted`` at info, at
        most once per service per :data:`FAILURE_LOG_INTERVAL`."""
        self._card_held.add(service)
        if mark is not None and mark <= ready:
            del self._card_pending[service]
        last = self._card_held_log.get(service)
        if last is not None and now - last < FAILURE_LOG_INTERVAL:
            return
        self._card_held_log[service] = now
        _skip("card", service, "rooms_unlisted")

    async def _check_service_cards(
        self,
        ctx: nc.Context,
        service: str,
        sd: _ServiceData,
        counts: _Counts,
        live: bool,
    ) -> None:
        oshi = await people.oshi_rooms(service, sd.summaries)
        check = await nc.card_plans(ctx, service, sd.sdir, sd.summaries, oshi)
        logger.info("memories_card_check", service=service, live=live, **check.counts)
        silent = check.silent if live else check.advances()
        for advance in silent:
            self._check()
            await advance.apply()
        if live:
            counts.units += [
                _Unit(
                    t.plan,
                    [("card", service, t.plan.subject, k) for k in t.keys],
                    t.advance,
                )
                for t in check.toasts
            ]

    async def _deliver(self, counts: _Counts) -> None:
        order = {kind: i for i, kind in enumerate(DELIVERY_ORDER)}
        for unit in sorted(counts.units, key=lambda u: order[u.plan.kind]):
            self._check()
            try:
                await self._deliver_one(unit, counts)
            except Exception as exc:
                self._failed("deliver", unit.plan.kind, unit.plan.service, exc)

    async def _deliver_one(self, unit: _Unit, counts: _Counts) -> None:
        plan = unit.plan
        first, *rest = unit.covered
        if not await app_state.aclaim_memory_notification(*first):
            _quiet_skip(plan.kind, plan.service, "already_done", 1)
            await self._advance(unit)  # another path claimed these keys
            return
        claimed = [first]
        for key in rest:
            if await app_state.aclaim_memory_notification(*key):
                claimed.append(key)
        if self._in_memories():
            _skip(plan.kind, plan.service, "in_memories", member_id=plan.member_id)
            await self._finish(claimed, "suppressed")
            counts.suppressed += 1
            await self._advance(unit)
            return
        try:
            ok = await self._send(plan)
        except asyncio.CancelledError:
            raise  # the claim stays pending: never resent
        except Exception as exc:
            self._failed("send", plan.kind, plan.service, exc)
            ok = False
        await self._finish(claimed, "sent" if ok else "failed")
        counts.sent += int(ok)
        await self._advance(unit)

    async def _advance(self, unit: _Unit) -> None:
        """A card toast's baseline advance, after its outcome is written (a
        failed write never costs the toast; a crash before it is recovered by
        the next check, whose claim finds the row and only advances)."""
        if unit.advance is not None:
            await unit.advance.apply()

    async def _finish(self, keys: Sequence[NotifyKey], outcome: str) -> None:
        for key in keys:
            await app_state.afinish_memory_notification(*key, outcome)


def _retry_delay(failures: int) -> float:
    """The wait before the next card check after ``failures`` in a row:
    :data:`CARD_CHECK_DELAY_S` for none or one, doubled for each more, at
    most :data:`CARD_RETRY_MAX_S`."""
    # the shift is bounded: a failure that lasts for months stays a small int
    doubled = CARD_CHECK_DELAY_S * float(1 << min(max(failures - 1, 0), 16))
    return min(doubled, CARD_RETRY_MAX_S)


def memories_notify_settings_changed() -> bool:
    """Wake the running scheduler after a Memories notify setting (or the
    global notifications switch) changed.

    Returns whether a scheduler was woken; logs ``memories_notify_wake_requested``.
    """
    scheduler = _active
    if scheduler is not None:
        scheduler.wake()
    logger.info("memories_notify_wake_requested", woken=scheduler is not None)
    return scheduler is not None


def recap_was_prepared(service: str, year: int) -> None:
    """The ``recap_prep.on_prepared`` listener: a preparation pass ended
    prepared. It wakes the running scheduler only when the notice of
    (``service``, ``year``) is in that scheduler's waiting set, owed with
    ``not_prepared_yet`` (:meth:`MemoriesNotifyScheduler.waiting_for_prepared`;
    a tick adds it the moment it decides so, even while that tick still runs);
    the woken tick reads :func:`recap_prepared` and the ledger itself and
    sends what is owed (the call itself sends nothing). Otherwise (no
    scheduler, a call before the first tick, nothing of that service and
    year waiting, the notice already sent or recorded) it wakes nothing.

    Safe from any thread or task (:meth:`MemoriesNotifyScheduler.wake_from_anywhere`)
    and never raises: a failed wake is ``memories_notify_failed``
    (``stage=prepared_wake``, ``error_type``), and the loop's own ticks read
    the answer anyway. Logs ``memories_notify_wake_requested``
    (``source=recap_prepared``, ``service``, ``year``, ``woken``): info for
    a wake, debug otherwise (with ``reason=nothing_waiting`` when a
    scheduler runs).
    """
    try:
        scheduler = _active
        if scheduler is None:
            logger.debug(
                "memories_notify_wake_requested",
                source="recap_prepared",
                service=service,
                year=year,
                woken=False,
            )
            return
        if not scheduler.waiting_for_prepared(service, year):
            logger.debug(
                "memories_notify_wake_requested",
                source="recap_prepared",
                service=service,
                year=year,
                woken=False,
                reason="nothing_waiting",
            )
            return
        scheduler.wake_from_anywhere()
        logger.info(
            "memories_notify_wake_requested",
            source="recap_prepared",
            service=service,
            year=year,
            woken=True,
        )
    except Exception as exc:  # noqa: BLE001 - never raise into the pass
        logger.error(
            "memories_notify_failed",
            stage="prepared_wake",
            error_type=type(exc).__name__,
        )


def request_card_check(service: str) -> None:
    """Ask the running scheduler for a card check of ``service`` (after a sync).

    A no-op (debug breadcrumb) without a scheduler. Never raises.
    """
    scheduler = _active
    if scheduler is None:
        logger.debug("memories_notify_card_check_ignored", service=service)
        return
    try:
        scheduler.request_card_check(service)
    except Exception as exc:
        logger.error(
            "memories_notify_failed",
            stage="card_request",
            error_type=type(exc).__name__,
        )


__all__ = [
    "CARD_CHECK_DELAY_S",
    "CARD_RETRY_MAX_S",
    "DELIVERY_ORDER",
    "MAX_SLEEP_S",
    "PRUNE_AFTER",
    "STARTUP_DELAY_S",
    "STOP_TIMEOUT_S",
    "MemoriesNotifyScheduler",
    "TickResult",
    "memories_notify_settings_changed",
    "recap_prepared",
    "recap_was_prepared",
    "request_card_check",
    "sync_in_progress",
]
