# === LOGGING CONFIGURATION MUST BE FIRST ===
# This MUST happen before importing any modules that use logging
# Otherwise, loggers are cached as unconfigured and won't route properly

import sys
import logging
from pathlib import Path
import os

# Force UTF-8 for stdout/stderr to prevent encoding errors on Windows
# This keeps 'print()' calls in dependencies (like pymsg) safe even if console is hidden/CP1252
if sys.stdout and hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[union-attr]
if sys.stderr and hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8")  # type: ignore[union-attr]

# Determine log directory (inline to avoid importing platform module yet).
# Mirror the precedence in platform.get_app_data_dir(): SAKADESK_DATA_DIR wins so
# that isolated/test runs (which point it at a temp dir) redirect logs too, instead
# of leaking debug.log into the real %LOCALAPPDATA%\SakaDesk\logs.
_data_dir_override = os.environ.get("SAKADESK_DATA_DIR")
if _data_dir_override:
    _app_dir = Path(_data_dir_override)
elif os.name == "nt":  # Windows
    base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
    _app_dir = Path(base) / "SakaDesk"
else:  # Linux/Mac (dev)
    _app_dir = Path.home() / ".SakaDesk"
log_dir = _app_dir / "logs"
log_dir.mkdir(parents=True, exist_ok=True)
log_file = log_dir / "debug.log"

# Configure pysaka's unified logging system (structlog-based)
from pysaka.logging import configure_logging  # noqa: E402

configure_logging(
    log_file=log_file,
    log_level=logging.DEBUG,
    console_level=logging.INFO,
    file_level=logging.DEBUG,
)

# A second, small record of events at INFO and above, allow-listed values only. Attached
# here because configure_logging starts by removing every handler of the root logger.
from backend.services.report_trail import attach_trail  # noqa: E402

attach_trail(log_dir)

# Which versions and what kind of machine this log is from, before the imports
# below can fail.
from backend.services.desktop_runtime import log_app_start_info  # noqa: E402

log_app_start_info()

# === NOW SAFE TO IMPORT OTHER MODULES ===
import asyncio  # noqa: E402
import mimetypes  # noqa: E402
from collections.abc import Callable, Sequence  # noqa: E402
from contextlib import asynccontextmanager  # noqa: E402
from urllib.parse import urlparse  # noqa: E402

import structlog  # noqa: E402
from fastapi import FastAPI, Request  # noqa: E402
from fastapi.responses import JSONResponse  # noqa: E402
from fastapi.staticfiles import StaticFiles  # noqa: E402
from fastapi.responses import FileResponse  # noqa: E402
from starlette.datastructures import Headers  # noqa: E402
from starlette.middleware.trustedhost import TrustedHostMiddleware  # noqa: E402
from starlette.types import Receive, Scope, Send  # noqa: E402
from backend.api import (  # noqa: E402
    auth,
    account,
    content,
    sync,
    settings,
    diagnostics,
    profile,
    report,
    version,
    favorites,
    chat_features,
    client_log,
    ui_state,
    call_popup,
    blogs,
    search,
    read_states,
    transcription,
    translation,
    app_state as app_state_api,
    memories,
    archive,
    media,
    session,
    usage_notes as usage_notes_api,
    window as window_api,
    app as app_api,
)
from backend.api_no_store import ApiNoStoreMiddleware  # noqa: E402
from backend.security_headers import DOCS_CSP, AppWithSecurityHeaders  # noqa: E402
from backend.services import api_auth, log_throttle  # noqa: E402
from backend.services import app_state  # noqa: E402
from backend.services.data_lock import DataDirLock  # noqa: E402
from backend.services.desktop_runtime import (  # noqa: E402
    DRAIN_LIMIT_S,
    RENEWAL_WAIT_S,
    STOP_STEPS_S,
    run_shutdown_step,
)
from backend.services.platform import get_app_data_dir  # noqa: E402
from backend.services.shutdown_state import begin_shutdown  # noqa: E402

logger = structlog.get_logger(__name__)

# OS-level exclusive lock over the data directory's writer subsystem (see
# backend/services/data_lock.py). Acquired on startup, off the event loop, so
# a close->reopen race between an outgoing and incoming instance never lets
# both write at once. Released after every writer below has been stopped
# and drained, has gone over its time limit and been left running, or has
# failed to stop (see quiesce_writers / lifespan shutdown).
data_lock = DataDirLock(get_app_data_dir() / ".write.lock")

# How long start-up waits for a closing instance to release the lock.
DATA_LOCK_TIMEOUT_S = 10.0

# Registry of writer-stop thunks (each call returns an awaitable). Services
# register their real stop() during startup; kept as an indirection so the
# barrier itself is unit-testable without booting real services.
_writer_stops: list = []

# The last writer hook. It has its own limit, so slow hooks before it cannot use
# up the time tracked tasks need to unwind.
_DRAIN_HOOK = "background_tasks.drain_background_tasks"

# Event-loop time by which the lifespan's stop steps must have ended; None while
# the app runs. The in-app upgrade also calls quiesce_writers(), without a limit.
_stop_deadline: float | None = None


def _stop_time_left() -> float | None:
    """Seconds left for the stop steps, or None when they have no limit."""
    if _stop_deadline is None:
        return None
    return _stop_deadline - asyncio.get_running_loop().time()


def _step_name(hook: Callable) -> str:
    """``module.function`` of a stop hook, without the package path."""
    module = getattr(hook, "__module__", None) or "unknown"
    name = getattr(hook, "__name__", None) or type(hook).__name__
    return f"{module.rsplit('.', 1)[-1]}.{name}"


async def _wait_for_renewals(services: Sequence[str]) -> None:
    """Wait at most RENEWAL_WAIT_S until no session renewal is in flight.

    A renewal rotates the session cookie on the server, so one that is cut off
    before it saved the new cookie loses the session. Every renewal holds its
    service's ``refresh_gate``: getting the gate means it has ended. At the limit
    it logs ``shutdown_renewal_wait_timed_out`` and the shutdown goes on.
    """
    from backend.services import refresh_gate

    async def gate_is_free(service: str) -> None:
        async with refresh_gate.hold(service):
            pass

    waits = {asyncio.create_task(gate_is_free(s)): s for s in services}
    if not waits:
        return
    _, pending = await asyncio.wait(waits, timeout=RENEWAL_WAIT_S)
    for wait in pending:
        wait.cancel()
    await asyncio.gather(*waits, return_exceptions=True)
    if pending:
        logger.error(
            "shutdown_renewal_wait_timed_out",
            limit_s=RENEWAL_WAIT_S,
            services=sorted(waits[wait] for wait in pending),
        )


async def quiesce_writers() -> None:
    """Stop and drain every data-dir writer.

    One that went over its time limit, or whose stop failed, may still write.

    Per-hook error isolation (I2): one failing hook must not skip the others,
    since a hung/failed sync stop must not also leave the blog or search
    writer undrained. But a failure here must never be swallowed silently --
    logged at ERROR with the hook's name, because releasing the lock right
    after is the one place this really matters: if a writer wasn't actually
    drained, an incoming instance can now race it. Blocking release forever
    on a hung writer would be worse (the next instance could never write), so
    this still proceeds to release -- just loudly, not silently.

    During the lifespan's shutdown the hooks share the time left of
    STOP_STEPS_S; the last one, the task drain, always has DRAIN_LIMIT_S. A hook
    over its limit is left running and logged (``run_shutdown_step``).
    """
    for make in list(_writer_stops):
        hook_name = getattr(make, "__name__", None) or type(make).__name__
        step_name = _step_name(make)
        limit = _stop_time_left()
        if limit is not None and step_name == _DRAIN_HOOK:
            limit = DRAIN_LIMIT_S
        try:
            await run_shutdown_step(step_name, make, limit)
        except Exception:
            logger.error(
                "writer stop failed; writer may not be fully drained; "
                "releasing lock anyway to avoid deadlock",
                hook=hook_name,
                exc_info=True,
            )


async def _stop_sync_coordinator() -> None:
    """Drop every queued sync/verify job and stop the coordinator's runner."""
    from backend.services.sync_coordinator import get_coordinator

    await get_coordinator().stop()


async def _stop_all_sync_services() -> None:
    """Stop every lazily-created SyncService (SVC-S1 writer barrier).

    ``backend.api.sync`` creates one ``SyncService`` per messaging service on
    first use, so the set of instances is only known at shutdown time —
    imported locally (not at module load) to avoid a circular import with
    ``backend.api.sync`` -> ``backend.main``.
    """
    from backend.api.sync import _sync_services

    for svc in list(_sync_services.values()):
        await svc.stop()


async def _stop_face_worker() -> None:
    """Stop the face worker (a ``_writer_stops`` hook with its own name).

    When the face modules cannot be imported (numpy or the face store cannot
    load), no worker was ever started: it returns quietly, with one
    ``faces_worker_stop_skipped`` (``reason="import_failed"``, ``error_type``).
    """
    try:
        from backend.services.memories.faces import worker as face_worker
    except Exception as exc:
        logger.info(
            "faces_worker_stop_skipped",
            reason="import_failed",
            error_type=type(exc).__name__,
        )
        return
    await face_worker.stop()


async def _start_face_worker(services: Sequence[str]) -> None:
    """Start the face worker, then schedule its start-up feed (spec §6.5).

    The sync coordinator is created first: the worker's busy check reads it
    from the face thread. A second call keeps the one worker
    (``worker.start``). Never raises. Anything failing up to the start
    means faces are off for this session: ``faces_worker_start_failed``
    (``stage="start"``, ``error_type``), a worker left half-started is
    stopped and dropped (a stop that fails too logs ``stage="cleanup"``),
    and no feed is scheduled. A start-up feed that
    cannot be scheduled logs ``stage="feed"`` (its coroutine is closed) and
    keeps the worker: syncs and recaps still feed it. The app starts as
    usual either way.
    """
    try:
        from backend.services.background_tasks import track_background_task
        from backend.services.memories.faces import feed as faces_feed
        from backend.services.memories.faces import worker as face_worker
        from backend.services.sync_coordinator import get_coordinator

        get_coordinator()
        face_worker.start()
    except Exception as exc:
        logger.warning(
            "faces_worker_start_failed", stage="start", error_type=type(exc).__name__
        )
        try:
            await _stop_face_worker()
        except Exception as stop_exc:  # noqa: BLE001 - the app starts either way
            logger.warning(
                "faces_worker_start_failed",
                stage="cleanup",
                error_type=type(stop_exc).__name__,
            )
        return
    coro = faces_feed.feed_at_startup(services)
    try:
        track_background_task(coro, name="faces_feed_startup")
    except Exception as exc:
        coro.close()
        logger.warning(
            "faces_worker_start_failed", stage="feed", error_type=type(exc).__name__
        )


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Manage startup and shutdown lifecycle for the application."""
    global _stop_deadline
    _stop_deadline = None
    # --- Startup ---
    # Notice an update that did not finish; keep a finished download of a newer
    # version and remove every other leftover upgrade file.
    version.settle_previous_upgrade()

    # Let desktop threads (the tray) schedule coroutines on this loop.
    from backend.services import desktop_bridge

    desktop_bridge.set_server_loop(asyncio.get_running_loop())

    # Worker hops started by a Memories request are timed for its slow-request
    # line (memories.api.slow). Best effort: without it that line has hops=0.
    from backend.services.memories import request_timing

    try:
        request_timing.install(asyncio.get_running_loop())
    except Exception as exc:
        logger.warning("request_timing_install_failed", error_type=type(exc).__name__)

    # Windows only: finish closing sockets the browser reset (aborted media
    # downloads) instead of leaving them half-open. Keeps the Proactor loop,
    # which login's Playwright subprocess needs. See proactor_resets.
    # Best effort: a failure here must never stop the server from starting.
    from backend.services import proactor_resets

    try:
        proactor_resets.install_proactor_reset_guard()
    except Exception as exc:
        logger.warning("proactor_reset_guard_failed", error_type=type(exc).__name__)

    # Windows only: a browser that resets a connection before it is accepted
    # must not make CPython close the listening socket (the backend would stop
    # accepting for good). Same best-effort rule as above.
    try:
        proactor_resets.install_proactor_accept_guard()
    except Exception as exc:
        logger.warning("proactor_accept_guard_failed", error_type=type(exc).__name__)

    # Windows only: the re-armed resets above would each still log CPython's
    # "Task exception was never retrieved" at ERROR; downgrade exactly that
    # report to a debug breadcrumb. Same best-effort rule as above.
    try:
        proactor_resets.install_accept_reset_log_filter(asyncio.get_running_loop())
    except Exception as exc:
        logger.warning(
            "proactor_accept_log_filter_failed", error_type=type(exc).__name__
        )

    # Port-independent app state (SQLite) must exist before any reader/writer
    # touches it.
    app_state.init_db()

    # Acquire the data-dir write lock off the event loop so a close->reopen
    # race (a prior instance still draining) never blocks server startup or
    # the UI. If a stale holder does not release within the timeout, log and
    # proceed anyway — atomic writes bound the worst case to a last-writer-
    # wins on a single file, not corruption (see data_lock.py / design doc).
    def _acquire_data_lock() -> bool:
        return data_lock.acquire(timeout=DATA_LOCK_TIMEOUT_S)

    if not await asyncio.to_thread(_acquire_data_lock):
        logger.warning("data_dir_lock_acquire_timed_out", waited_s=DATA_LOCK_TIMEOUT_S)

    # Before any start-up job: an install that synced before the first-sync
    # marker existed gets it, once, so it is never read as new.
    from backend.api.auth import auth_service
    from backend.services.first_sync import recognise_existing_installs

    try:
        await recognise_existing_installs(auth_service.stored_sign_ins)
    except Exception as exc:
        logger.warning(
            "first_sync_gate_migration_failed", error_type=type(exc).__name__
        )

    # Register every data-dir writer's stop hook so shutdown can quiesce them
    # all before releasing the lock above. Reset first: the TestClient (and a
    # theoretical app restart within one process) re-runs this lifespan
    # against the same module-level list, and stale thunks from a prior
    # startup must not accumulate / run twice.
    from backend.services.blog_service import get_blog_backup_manager
    from backend.services.search_service import stop_search_service
    from backend.services.background_tasks import (
        drain_background_tasks,
        track_background_task,
    )

    # Order matters: stop_search_service must run before drain_background_tasks
    # -- a tracked background task (e.g. verify-and-fix media) writes through
    # the search executors, so draining tracked tasks before search is stopped
    # would let that write race stop_search_service's own teardown.
    _writer_stops.clear()
    # The sync coordinator first: drop its queued jobs so cancelling the running
    # sync below cannot start the next one (spec 2026-11-10 S1).
    _writer_stops.append(_stop_sync_coordinator)
    _writer_stops.append(_stop_all_sync_services)
    _writer_stops.append(get_blog_backup_manager().stop_async)
    _writer_stops.append(stop_search_service)
    # The thumbnail pre-generation worker: stopped (its thread abandoned after
    # media_pregen.STOP_TIMEOUT_S) before tracked tasks drain.
    from backend.services import media_pregen

    _writer_stops.append(media_pregen.stop)
    # The face worker (its thread abandoned after worker.STOP_TIMEOUT_S; a
    # no-op when it never started), before tracked tasks (its feeds) drain.
    _writer_stops.append(_stop_face_worker)
    _writer_stops.append(drain_background_tasks)

    background_task = asyncio.create_task(_deferred_blog_backup())

    from backend.services.memories.exports import sweep_loop

    export_sweep_task = asyncio.create_task(sweep_loop())

    # Warm the translation key-status cache in the background so the first
    # Settings -> AI open is instant instead of paying the OS keyring read then.
    from backend.api.translation import warm_key_status_cache

    # Retain via the tracked-task registry so it isn't garbage-collected mid-flight
    # and is drained on shutdown (SD-BE-API-11).
    track_background_task(warm_key_status_cache(), name="warm_key_status_cache")

    # Background auto-sync (one task per service). Started last so everything it
    # relies on exists; skipped under pytest / E2E test mode (see
    # scheduler_allowed_in_env) so TestClient(app) never spawns real syncs.
    from backend.services.auto_sync_scheduler import (
        AutoSyncScheduler,
        scheduler_allowed_in_env,
        selected_services,
    )
    from backend.services.service_utils import get_all_services

    auto_sync_scheduler: AutoSyncScheduler | None = None
    if scheduler_allowed_in_env():
        auto_sync_scheduler = AutoSyncScheduler(get_all_services())
        auto_sync_scheduler.start()
    else:
        logger.info("auto_sync_scheduler_skipped", reason="env")

    # Memories notifications (spec 15): one background task, same env gate.
    from backend.services.memories import notify_scheduler

    memories_notifier: notify_scheduler.MemoriesNotifyScheduler | None = None
    if scheduler_allowed_in_env():
        memories_notifier = notify_scheduler.MemoriesNotifyScheduler(get_all_services())
        memories_notifier.start()
    else:
        logger.info("memories_notify_skipped", reason="env")

    # App usage notes: one background task, same env gate. It does nothing while
    # no receiver address is set.
    from backend.services.usage_notes.scheduler import UsageNotesScheduler

    usage_notes_scheduler: UsageNotesScheduler | None = None
    if scheduler_allowed_in_env():
        usage_notes_scheduler = UsageNotesScheduler()
        usage_notes_scheduler.start()
    else:
        logger.info("usage_notes_skipped", reason="env")

    # The background preparation of the season's year recap (its wakes and
    # passes, recap_prep), same env gate; stopped before the write barrier.
    from backend.services.memories import recap_prep

    recap_prep_started = False
    stop_prepared_wake: Callable[[], None] | None = None
    # The preparation jobs below work on the groups on the rail only (a removed
    # group's files stay as they are); a group added later joins each of
    # them with its first sync.
    job_services = await selected_services() if scheduler_allowed_in_env() else []
    if scheduler_allowed_in_env():
        logger.info("startup_jobs_services", services=job_services)
        recap_prep.start(job_services)
        recap_prep_started = True
        # A pass that ends prepared wakes the notifier, whose tick then reads
        # the answer itself (the listener never raises into the pass).
        stop_prepared_wake = recap_prep.on_prepared(notify_scheduler.recap_was_prepared)
    else:
        logger.info("recap_prep_skipped", reason="env")

    # Thumbnail pre-generation (idle, throttled; stopped via _writer_stops above).
    # The face worker and its start-up feed (spec §6.5), same env gate.
    if scheduler_allowed_in_env():
        media_pregen.start(job_services)
        await _start_face_worker(job_services)
    else:
        logger.info("media_pregen_skipped", reason="env")
        logger.info("faces_worker_skipped", reason="env")

    yield

    # --- Shutdown ---
    # Flip the shutdown flag FIRST, before anything else -- this is the
    # signal read paths check (search_service.build_full_index's untracked
    # spawn sites; sync/verify start entry points) to refuse spawning a NEW
    # writer once shutdown has begun (C1c). A writer spawned after this point
    # but before quiesce_writers() would otherwise escape the barrier
    # entirely, since quiesce_writers() only drains writers that already
    # existed at the moment it runs.
    begin_shutdown()

    # Before anything is stopped: the steps below cancel syncs and tracked tasks,
    # and any of them may be renewing a session.
    await _wait_for_renewals(get_all_services())
    _stop_deadline = asyncio.get_running_loop().time() + STOP_STEPS_S

    # Desktop threads must stop scheduling onto this loop, and a waiting
    # debounced tray refresh must not outlive it.
    from backend.services.tray_tooltip import cancel_pending

    desktop_bridge.set_server_loop(None)
    await cancel_pending()

    # Cancel the deferred blog backup if it's still pending
    if not background_task.done():
        background_task.cancel()
        try:
            await background_task
        except asyncio.CancelledError:
            pass

    export_sweep_task.cancel()
    try:
        await export_sweep_task
    except asyncio.CancelledError:
        pass

    # Drop any popup call (no toast) before syncs and writers stop.
    from backend.services.call_popup import get_call_popup_controller

    await run_shutdown_step(
        "call_popup.shutdown",
        get_call_popup_controller().shutdown,
        _stop_time_left(),
    )
    # Its host calls run on their own pool: stop it without waiting on a
    # thread a wedged popup may still hold.
    desktop_bridge.shutdown_call_popup_executor()

    # Stop the auto-sync scheduler before the write barrier so it cannot launch
    # a sync while writers are being drained (launch_sync also refuses once
    # begin_shutdown() has run).
    if auto_sync_scheduler is not None:
        await run_shutdown_step(
            "auto_sync_scheduler.stop", auto_sync_scheduler.stop, _stop_time_left()
        )

    # The Memories notifier writes app_state.db (ledger, card baselines) under
    # the data lock, so it must stop before the write barrier below; a pass
    # ending now no longer wakes it.
    if stop_prepared_wake is not None:
        stop_prepared_wake()
    if memories_notifier is not None:
        await run_shutdown_step(
            "notify_scheduler.stop", memories_notifier.stop, _stop_time_left()
        )

    # Writes usage_notes.json, so it stops before the write barrier too. Usage flags
    # raised after this stop are lost.
    if usage_notes_scheduler is not None:
        await run_shutdown_step(
            "usage_notes.stop", usage_notes_scheduler.stop, _stop_time_left()
        )

    # The recap preparation builds through the face worker and the recap
    # cache (memories_index.db), so its tasks end before the write barrier.
    # A step a pass already runs in a worker thread (a cache write, for one)
    # is not stopped and may end after it; SQLite completes that write itself.
    if recap_prep_started:
        await run_shutdown_step("recap_prep.stop", recap_prep.stop, _stop_time_left())

    # Ordered write barrier (must not be reordered): quiesce+drain every
    # writer registered above, THEN allow final synchronous writes (window
    # geometry, saved by desktop.py's on_closing before process exit), THEN
    # release the lock. Releasing before every writer is stopped would let a
    # still-running writer race an incoming instance. After this sequence
    # no writer that stopped within its limit writes again; one over its
    # limit, or whose stop failed, was logged and may still write (see
    # quiesce_writers).
    await quiesce_writers()
    _stop_deadline = None
    # (Final synchronous writes — e.g. window geometry — happen in
    # desktop.py's on_closing, which already runs before this lifespan's
    # shutdown is signalled via should_exit; no additional write is needed
    # here.)
    data_lock.release()

    # Flush and close all log file handlers so the uninstaller can delete the data directory
    for handler in logging.root.handlers[:]:
        try:
            handler.flush()
            handler.close()
        except Exception:
            pass
    logger.info("Shutdown complete - file handles released")


async def _deferred_blog_backup():
    """Auto-resume blog backup of the selected groups if enabled but not
    triggered by sync. A group whose sign-in cannot be read is left out."""
    await asyncio.sleep(60)  # Wait long enough for sync to finish and enqueue
    try:
        from backend.services.settings_store import load_config
        from backend.services.blog_service import (
            get_blog_backup_manager,
            _is_blog_supported,
        )

        settings = await load_config()
        if not settings.get("blogs_full_backup") or not settings.get("is_configured"):
            return

        # If auto-sync is enabled, sync flow handles blog enqueue (Step 3).
        # This startup hook is only for the case where auto-sync is OFF
        # but blogs_full_backup is ON.
        if settings.get("auto_sync_enabled"):
            return

        from pysaka.credentials import get_token_manager
        from pysaka import Group
        from backend.services import session_store
        from backend.services.auto_sync_scheduler import selected_services

        manager = get_blog_backup_manager()
        tm = await asyncio.to_thread(session_store.open_store, get_token_manager)
        selected = await selected_services()
        services = []
        for g in Group:
            if g.value not in selected or not _is_blog_supported(g.value):
                continue
            try:
                stored = await session_store.aload(g.value, tm=tm)
            except Exception as e:
                # Not known to be signed out: only this group waits for the next start.
                logger.warning(
                    "blog_backup_resume_skipped",
                    service=g.value,
                    reason="unreadable",
                    error_type=type(e).__name__,
                )
                continue
            if stored:
                services.append(g.value)
        if services:
            # start() skips services already running (e.g. frontend toggle)
            manager.start(services)
            logger.info("Blog backup auto-resumed on startup", services=services)
    except Exception as e:
        logger.warning("blog_backup_auto_resume_failed", error_type=type(e).__name__)


def _docs_urls(frozen: bool) -> dict[str, str | None]:
    """FastAPI's /docs, /redoc and /openapi.json only in source runs.

    The docs pages load floating-version CDN scripts into the app's privileged
    origin, and the schema maps every route (security audit 2026-11-13).
    """
    if frozen:
        return {"docs_url": None, "redoc_url": None, "openapi_url": None}
    return {"docs_url": "/docs", "redoc_url": "/redoc", "openapi_url": "/openapi.json"}


def _docs_csp_overrides(docs: dict[str, str | None]) -> dict[str, str]:
    """CSP overrides for the docs pages ``docs`` enables (none when frozen).

    FastAPI's /docs and /redoc load CDN scripts with inline setup, which
    ``APP_CSP`` refuses; in source runs those pages keep only ``DOCS_CSP``.
    """
    paths = [p for p in (docs["docs_url"], docs["redoc_url"]) if p]
    if docs["docs_url"]:
        paths.append(f"{docs['docs_url']}/oauth2-redirect")
    return {path: DOCS_CSP for path in paths}


_docs = _docs_urls(frozen=bool(getattr(sys, "frozen", False)))
app = AppWithSecurityHeaders(
    title="SakaDesk",
    lifespan=lifespan,
    docs_url=_docs["docs_url"],
    redoc_url=_docs["redoc_url"],
    openapi_url=_docs["openapi_url"],
    # CSP, framing, sniffing and embedding headers on every response, including
    # the guards' 400/401/403 and Starlette's own 500 page.
    csp_overrides=_docs_csp_overrides(_docs),
)

# Coded AI errors → {"detail", "code"} so the UI can localize the message.
from backend.api.errors import (  # noqa: E402
    CodedHTTPException,
    coded_http_exception_handler,
    unhandled_request_handler,
)

app.add_exception_handler(CodedHTTPException, coded_http_exception_handler)
# Anything no route handled: a log line and a coded 500.
app.add_exception_handler(Exception, unhandled_request_handler)


def _is_own_origin(origin: str, host: str) -> bool:
    """True only when Origin is exactly ``http(s)://<this request's Host>``.

    TrustedHostMiddleware has already limited Host to loopback names, so an
    exact match means the page came from this server. A page on any other
    loopback port does not match (security audit 2026-11-13).
    """
    try:
        parsed = urlparse(origin)
    except ValueError:
        return False
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return False
    return parsed.netloc.lower() == host.lower()


@app.middleware("http")
async def api_guard(request: Request, call_next):
    """Who may call /api (SEC-2 + security audit 2026-11-13).

    1. A request that carries an Origin must come from this server's own
       origin (CSRF, other loopback ports, ``Origin: null``).
    2. Every request must carry the per-launch token in the X-SakaDesk-Token
       header, or for GET/HEAD (and only when the header is absent) the
       HttpOnly cookie set by /api/session/bootstrap, which holds the derived
       ``api_auth.cookie_value()``: the token is refused as the cookie and the
       cookie value as the header. Processes and pages without either get 401.
       A cookie-authorised request whose Sec-Fetch-Site is neither
       same-origin nor none (an absent header is allowed) is also refused.
    Under pytest only (SAKADESK_TEST_CLIENT=1), TestClient's Host: testserver
    skips step 2. Reject logs go through ``log_throttle.reject_logs`` so an
    unauthenticated caller cannot flood debug.log.
    """
    path = request.scope.get("path", "")
    if path.startswith("/api/"):
        host = request.headers.get("host", "")
        origin = request.headers.get("origin")
        if origin is not None and not _is_own_origin(origin, host):
            log_throttle.reject_logs.log(
                logger.info,
                "api_request_rejected",
                reason="origin",
                method=request.method,
            )
            return JSONResponse(
                status_code=403, content={"detail": "Cross-origin request rejected"}
            )
        is_test_client = (
            api_auth.test_client_mode() and host.split(":", 1)[0] == "testserver"
        )
        if not is_test_client:
            token = request.headers.get(api_auth.TOKEN_HEADER, "")
            if token:
                authorized = api_auth.token_ok(token)
            elif request.method in ("GET", "HEAD"):
                cookie = request.cookies.get(api_auth.TOKEN_COOKIE, "")
                fetch_site = request.headers.get("sec-fetch-site")
                if (
                    cookie
                    and fetch_site is not None
                    and fetch_site not in ("same-origin", "none")
                ):
                    log_throttle.reject_logs.log(
                        logger.info,
                        "api_request_rejected",
                        reason="fetch_site",
                        method=request.method,
                    )
                    return JSONResponse(
                        status_code=401, content={"detail": "Unauthorized"}
                    )
                authorized = api_auth.cookie_ok(cookie)
            else:
                authorized = False
            if not authorized:
                log_throttle.reject_logs.log(
                    logger.info,
                    "api_request_rejected",
                    reason="token",
                    method=request.method,
                )
                return JSONResponse(status_code=401, content={"detail": "Unauthorized"})
    return await call_next(request)


# Restrict Host to loopback names (defeats DNS rebinding). TestClient's
# "testserver" is accepted only under pytest (SAKADESK_TEST_CLIENT=1): the
# single-label name could otherwise be rebound (security audit 2026-11-13).
_ALLOWED_HOSTS = ["127.0.0.1", "localhost"]
if api_auth.test_client_mode():
    _ALLOWED_HOSTS.append("testserver")


class _LoggingTrustedHostMiddleware(TrustedHostMiddleware):
    """TrustedHostMiddleware that leaves a breadcrumb (code only, never the Host).

    The breadcrumb shares the guard's rate-limited ``api_request_rejected`` budget.
    """

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] in ("http", "websocket") and not self.allow_any:
            host = Headers(scope=scope).get("host", "").split(":")[0]
            if host not in self.allowed_hosts:
                log_throttle.reject_logs.log(
                    logger.info, "api_request_rejected", reason="host"
                )
        await super().__call__(scope, receive, send)


app.add_middleware(_LoggingTrustedHostMiddleware, allowed_hosts=_ALLOWED_HOSTS)

# API JSON must never enter the browser HTTP cache (cache-lock stalls on polls).
app.add_middleware(ApiNoStoreMiddleware)

app.include_router(auth.router, prefix="/api/auth", tags=["auth"])
app.include_router(session.router)
app.include_router(sync.router, prefix="/api/sync", tags=["sync"])
app.include_router(content.router, prefix="/api/content", tags=["content"])
app.include_router(media.router, prefix="/api/media", tags=["media"])
app.include_router(settings.router)
app.include_router(diagnostics.router)
app.include_router(profile.router)
app.include_router(report.router)
app.include_router(usage_notes_api.router)
app.include_router(version.router)
app.include_router(favorites.router)
app.include_router(chat_features.router)
app.include_router(account.router)
app.include_router(client_log.router)
app.include_router(archive.router)
app.include_router(ui_state.router)
app.include_router(window_api.router)
app.include_router(app_api.router)
app.include_router(call_popup.router)
app.include_router(blogs.router, prefix="/api/blogs", tags=["blogs"])
app.include_router(search.router, prefix="/api/search", tags=["search"])
app.include_router(read_states.router, prefix="/api/read-states", tags=["read-states"])
app.include_router(
    transcription.router, prefix="/api/transcription", tags=["transcription"]
)
app.include_router(translation.router, prefix="/api/translation", tags=["translation"])
app.include_router(app_state_api.router, prefix="/api/app-state", tags=["app-state"])
app.include_router(memories.router)


@app.get("/health")
async def health(nonce: str | None = None):
    """Liveness for desktop.py. With a nonce, also proves this is SakaDesk's
    backend: only the process holding the launch token can compute the proof."""
    if nonce is not None:
        if api_auth.valid_nonce(nonce):
            return {"status": "ok", "proof": api_auth.health_proof(nonce)}
        log_throttle.reject_logs.log(logger.info, "health_nonce_rejected")
    return {"status": "ok"}


# Exact types for the SPA's own files. On Windows ``mimetypes`` lets the registry
# override its defaults (some setups map .js to text/plain); with nosniff a script
# or stylesheet served with another type is refused and the window stays blank.
_STATIC_TYPES = {
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".css": "text/css",
    ".html": "text/html",
    ".png": "image/png",
    ".woff2": "font/woff2",
}


def _pin_static_types() -> None:
    """Register ``_STATIC_TYPES`` with ``mimetypes`` (``add_type`` reads the registry first)."""
    for ext, media_type in _STATIC_TYPES.items():
        mimetypes.add_type(media_type, ext)


_pin_static_types()


# Serve Frontend (Production Mode)
def _frontend_dist_dir() -> Path:
    """The built SPA next to the code: ``<repo>/frontend/dist`` in source runs,
    ``<_MEIPASS>/frontend/dist`` when frozen (``tooling/build_windows.spec``).

    Never the working directory: a ``frontend/dist`` planted there would be
    served with the app's authority (security audit 2026-11-13).
    """
    return Path(__file__).resolve().parent.parent / "frontend" / "dist"


frontend_dist = _frontend_dist_dir()

if frontend_dist.exists():
    app.mount("/assets", StaticFiles(directory=frontend_dist / "assets"), name="assets")

    # index.html must never be cached — it references hashed asset filenames
    # that change on every build. A cached index.html would keep pointing at
    # an old (missing or stale) bundle after an upgrade. Hashed /assets/*.js
    # files are safe to cache because their name changes when content changes.
    _NO_CACHE_HEADERS = {
        "Cache-Control": "no-cache, no-store, must-revalidate",
        "Pragma": "no-cache",
        "Expires": "0",
    }

    # Resolve once so containment checks compare against the real dist root.
    _frontend_dist_resolved = frontend_dist.resolve()

    @app.get("/{full_path:path}")
    async def serve_spa(full_path: str):
        # SEC-1: Starlette does NOT collapse ".." in a :path segment, so
        # frontend_dist / full_path can escape the dist dir (e.g.
        # "../../pyproject.toml"). Resolve the joined path and require it to stay
        # within the resolved dist root before serving. On any escape, bad
        # characters, or non-file, fall through to index.html.
        if "\x00" not in full_path:
            candidate = (frontend_dist / full_path).resolve()
            if (
                candidate.is_relative_to(_frontend_dist_resolved)
                and candidate.is_file()
            ):
                return FileResponse(candidate)
        return FileResponse(frontend_dist / "index.html", headers=_NO_CACHE_HEADERS)
else:
    logger.warning(
        "Frontend build not found. Run 'npm run build' in frontend directory."
    )
