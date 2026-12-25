"""Windows GUI hardening and failure breadcrumbs of the desktop app.

The hardening fixes two papercuts that exist only in the shipped, windowed
(``console=False``) build:

1. A GUI process with no console makes Windows allocate a brand-new console
   window for any console child started without an explicit no-window flag. The
   bundled Playwright Node driver is such a child, so its subprocess pops a black
   terminal. ``suppress_child_console_windows`` defaults every subprocess to
   ``CREATE_NO_WINDOW`` unless the caller already chose a console disposition
   (e.g. the upgrade helper's ``DETACHED_PROCESS``), which must be preserved.

2. pysaka's silent token refresh would otherwise launch a bundled Chromium that
   the installer does not ship, triggering a runtime download — which is what
   spawned the console window in (1) several times over. Pinning
   ``PYSAKA_BROWSER_CHANNEL`` makes the refresh reuse the user's installed
   Chrome/Edge (the same browser interactive login already requires), so nothing
   is ever downloaded. See ``pysaka.auth.BrowserAuth.refresh_token_headless``.

``harden_frozen_windows`` is a no-op unless running as the frozen Windows exe, so
dev runs and tests are unaffected.

The module also holds the shell's failure breadcrumbs, active in every run. The
windowed build has no stderr, so anything not sent to the app's own log is lost:

- ``error_fields`` describes an exception by type, code and code locations, never
  by its text (which can hold a path with the Windows user name).
- ``route_uvicorn_errors`` sends uvicorn's error log to the app's log.
- ``LifespanErrorRecorder`` keeps the exception that ended the app's lifespan.
- ``record_crash`` logs a crash and appends it to ``crash.log``.

And the time budget of a quit (``SERVER_JOIN_TIMEOUT_S`` and its parts), with
``run_shutdown_step``, which keeps each lifespan shutdown step inside it.

``update_is_installing`` tells a launch that Setup is replacing this version.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import sqlite3
import sys
from collections import deque
from collections.abc import Awaitable, Callable
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import structlog

logger = structlog.get_logger(__name__)

# --- The time budget of a quit, in seconds. From the end of the GUI loop:
#
#    2  GRACEFUL_SHUTDOWN_TIMEOUT_S  uvicorn lets running requests finish, then
#                                    cancels them
#  + 5  RENEWAL_WAIT_S               the lifespan waits for a session renewal: a
#                                    cancelled one needs about 4 s to save the
#                                    rotated cookie
#  + 10 STOP_STEPS_S                 all stop steps before the drain, together.
#                                    Most are instant; the slow ones allow
#                                    themselves 5 s each, so two of them fit
#  + 6  DRAIN_LIMIT_S                drain_background_tasks (5 s of its own)
#  + 1  SHUTDOWN_MARGIN_S            uvicorn's ticks, closing the event loop
#  = 24 SERVER_JOIN_TIMEOUT_S        main() waits this long for the server
#                                    thread, then ends the process
#
# These are limits, not waits: an idle app quits in well under a second. The
# installer waits 30 s for the process (tooling/windows/setup.iss), which must
# also cover killing a worker process that hangs (5 s).
GRACEFUL_SHUTDOWN_TIMEOUT_S = 2
RENEWAL_WAIT_S = 5
STOP_STEPS_S = 10
DRAIN_LIMIT_S = 6
SHUTDOWN_MARGIN_S = 1
SERVER_JOIN_TIMEOUT_S = 24

# How long after the hand-over an app that ends leaves the start to Setup. Covers
# the launch retries and Setup's wait for the app (about 30 s, setup.iss). When the
# app ends later than that, Setup has given up and will not open SakaDesk.
UPDATE_HANDOVER_FRESH_S = 45
# How long after the hand-over the old version does not start when no SakaDesk is
# running: Setup may be replacing its files. After an update that failed, this is
# also the longest time the old version stays closed.
UPDATE_INSTALL_S = 120

# Windows process-creation flags (winbase.h).
_CREATE_NO_WINDOW = 0x08000000
# Flags that already fix a child's console disposition — never override these
# (CREATE_NO_WINDOW is contradictory with DETACHED_PROCESS/CREATE_NEW_CONSOLE and
# would fail CreateProcess).
_CONSOLE_DISPOSITION_FLAGS = (
    0x00000008  # DETACHED_PROCESS
    | 0x00000010  # CREATE_NEW_CONSOLE
    | 0x08000000  # CREATE_NO_WINDOW
)

# System browser the packaged app pins its silent token-refresh to. Matches the
# channel interactive login already requires (see auth_service.login_with_browser),
# so a user who can log in can always refresh — with zero download.
_REFRESH_BROWSER_CHANNEL = "chrome"


def is_frozen_windows() -> bool:
    """True only when running as the packaged Windows exe.

    PyInstaller sets ``sys.frozen`` on the built exe; dev runs and tests do not,
    so all hardening below no-ops there.
    """
    return os.name == "nt" and bool(getattr(sys, "frozen", False))


def no_window_creationflags(creationflags: int) -> int:
    """Return ``creationflags`` with ``CREATE_NO_WINDOW`` added, unless the caller
    already chose a console disposition (which must be preserved)."""
    if creationflags & _CONSOLE_DISPOSITION_FLAGS:
        return creationflags
    return creationflags | _CREATE_NO_WINDOW


def pin_refresh_browser_channel() -> None:
    """Point pysaka's headless token refresh at the user's installed browser so
    it never downloads Chromium at runtime. Respects an existing override."""
    os.environ.setdefault("PYSAKA_BROWSER_CHANNEL", _REFRESH_BROWSER_CHANNEL)


def suppress_child_console_windows() -> None:
    """Default every child process to ``CREATE_NO_WINDOW`` so none flashes a
    console in the windowed app. Idempotent and preserves callers' explicit
    console flags.

    Playwright spawns its Node driver via ``asyncio`` subprocess, which on
    Windows goes through ``subprocess.Popen`` — so patching ``Popen.__init__``
    covers it. ``multiprocessing`` workers use a different path and already
    inherit the windowed exe's no-console state, so they are unaffected.
    """
    import subprocess

    if getattr(subprocess.Popen.__init__, "_saka_no_window", False):
        return  # already patched (idempotent)

    original_init = subprocess.Popen.__init__

    def _init(self, *args, **kwargs):  # type: ignore[no-untyped-def]
        kwargs["creationflags"] = no_window_creationflags(
            kwargs.get("creationflags", 0)
        )
        original_init(self, *args, **kwargs)

    _init._saka_no_window = True  # type: ignore[attr-defined]
    subprocess.Popen.__init__ = _init  # type: ignore[method-assign]


def harden_frozen_windows() -> None:
    """Apply all GUI hardening. No-op unless running as the frozen Windows exe."""
    if not is_frozen_windows():
        return
    pin_refresh_browser_channel()
    suppress_child_console_windows()


# Innermost frames kept in a ``trace`` field.
_TRACE_FRAMES = 6

# ``crash.log`` and its one older copy (``crash.log.1``) each stay below this.
CRASH_LOG_MAX_BYTES = 256 * 1024


def error_fields(exc: BaseException | None) -> dict[str, Any]:
    """Log fields that describe ``exc`` without its text.

    ``error_type``; ``error_code`` for an ``OSError`` (Windows error number, else
    errno) or a SQLite error (its ``SQLITE_*`` name); ``trace``, the innermost
    ``_TRACE_FRAMES`` frames as ``module:function:line``, outermost first. A
    code or trace that does not exist is left out. ``None`` (cause unknown)
    gives ``error_type=None`` only.
    """
    if exc is None:
        return {"error_type": None}
    fields: dict[str, Any] = {"error_type": type(exc).__name__}
    code: int | str | None = None
    if isinstance(exc, OSError):
        code = getattr(exc, "winerror", None) or exc.errno
    elif isinstance(exc, sqlite3.Error):
        code = getattr(exc, "sqlite_errorname", None)
    if code is not None:
        fields["error_code"] = code
    frames: deque[str] = deque(maxlen=_TRACE_FRAMES)
    tb = exc.__traceback__
    while tb is not None:
        module = tb.tb_frame.f_globals.get("__name__", "unknown")
        frames.append(f"{module}:{tb.tb_frame.f_code.co_name}:{tb.tb_lineno}")
        tb = tb.tb_next
    if frames:
        fields["trace"] = " > ".join(frames)
    return fields


class _UvicornErrorFilter(logging.Filter):
    """Replaces every ``uvicorn.error`` record with a ``uvicorn_error`` event.

    The event goes through the app's structlog logger, so it gets the app's
    redaction and handlers. It carries uvicorn's message template, the integer
    arguments (``counts``) and ``error_fields`` of the exception. Multi-line text
    is never copied: a multi-line message (Starlette passes a failed lifespan as a
    formatted traceback) becomes ``text_omitted``, and its error is the
    exception being handled at that moment. A ``CancelledError`` (a request cut
    off when the app quits) is logged at info level, anything else at error.
    """

    def filter(self, record: logging.LogRecord) -> bool:
        """Log the event and drop the original record."""
        text = record.msg.strip() if isinstance(record.msg, str) else ""
        plain = bool(text) and "\n" not in text
        exc: BaseException | None = None
        if isinstance(record.msg, BaseException):
            exc = record.msg
        elif record.exc_info:
            exc = record.exc_info[1]
        elif not plain:
            exc = sys.exc_info()[1]
        fields: dict[str, Any] = {}
        if exc is not None or not plain:
            fields = error_fields(exc)
        args = record.args if isinstance(record.args, tuple) else ()
        counts = [arg for arg in args if isinstance(arg, int)]
        if counts:
            fields["counts"] = counts
        log = logger.info if isinstance(exc, asyncio.CancelledError) else logger.error
        log(
            "uvicorn_error",
            uvicorn_message=text if plain else "text_omitted",
            **fields,
        )
        return False


def route_uvicorn_errors() -> None:
    """Send ``uvicorn.error`` records to the app's log. Idempotent.

    Which records exist at all is decided by the level uvicorn's config sets.
    The access log (``uvicorn.access``) is not touched.
    """
    uvicorn_logger = logging.getLogger("uvicorn.error")
    if any(isinstance(f, _UvicornErrorFilter) for f in uvicorn_logger.filters):
        return
    uvicorn_logger.addFilter(_UvicornErrorFilter())


class LifespanErrorRecorder:
    """ASGI wrapper that remembers the exception that ended the lifespan.

    uvicorn swallows it (``Server.run`` just returns), so whoever runs the
    server reads ``error`` afterwards. Requests pass through unchanged.
    """

    def __init__(self, app: Callable[..., Awaitable[None]]) -> None:
        self._app = app
        self.error: BaseException | None = None

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        """Run the app; keep and re-raise what a lifespan call raises."""
        if scope["type"] != "lifespan":
            await self._app(scope, receive, send)
            return
        try:
            await self._app(scope, receive, send)
        except BaseException as exc:
            self.error = exc
            raise


# Names of the shutdown steps that have not ended, in start order.
_running_steps: list[str] = []


def running_shutdown_steps() -> list[str]:
    """The shutdown steps still running, abandoned ones included. Any thread."""
    return list(_running_steps)


async def run_shutdown_step(
    name: str, step: Callable[[], Awaitable[Any]], limit_s: float | None
) -> bool:
    """Run ``step()`` for at most ``limit_s`` seconds (``None``: no limit).

    Returns True when it ended; what it raises propagates. At the limit it logs
    ``shutdown_step_timed_out`` and returns False. The step is not cancelled: it
    keeps running beside the next ones, and its end is logged as
    ``shutdown_step_ended_late``. With a limit of 0 or less the step is still
    started, so a worker is at least told to stop.
    """
    task = asyncio.ensure_future(step())
    _running_steps.append(name)
    task.add_done_callback(lambda _task: _running_steps.remove(name))
    limit = None if limit_s is None else max(0.0, limit_s)
    await asyncio.wait({task}, timeout=limit)
    if task.done():
        task.result()
        return True
    task.add_done_callback(lambda ended: _log_late_step(name, ended))
    logger.error("shutdown_step_timed_out", step=name, limit_s=round(limit or 0.0, 1))
    return False


def _log_late_step(name: str, task: asyncio.Future[Any]) -> None:
    """Log how an abandoned step ended (this also retrieves its exception)."""
    error = None if task.cancelled() else task.exception()
    logger.info(
        "shutdown_step_ended_late",
        step=name,
        cancelled=task.cancelled(),
        error_type=type(error).__name__ if error is not None else None,
    )


def append_crash_log(
    path: Path, text: str, *, max_bytes: int = CRASH_LOG_MAX_BYTES
) -> None:
    """Append ``text`` and a newline to ``path``, keeping earlier crashes.

    When the file would grow past ``max_bytes`` it first becomes
    ``<name>.1``, replacing the previous one. When that fails (another program
    holds the file) it logs ``crash_log_rotate_failed`` and appends anyway. A
    single entry longer than the limit keeps its end.
    """
    data = _utf8_tail(text + "\n", max_bytes)
    if path.exists() and path.stat().st_size + len(data) > max_bytes:
        try:
            path.replace(path.with_name(path.name + ".1"))
        except OSError as e:
            logger.warning("crash_log_rotate_failed", error_type=type(e).__name__)
    with path.open("ab") as f:
        f.write(data)


def _utf8_tail(text: str, max_bytes: int) -> bytes:
    """The last ``max_bytes`` of ``text`` in UTF-8, without a split character."""
    data = text.encode("utf-8", errors="replace")[-max_bytes:]
    return data.decode("utf-8", errors="ignore").encode("utf-8")


def record_crash(exc: BaseException, tb: str, logs_dir: Callable[[], Path]) -> None:
    """Log ``app_crashed`` and append the full traceback to ``crash.log``.

    The event carries ``error_fields`` only. The file, which stays on this
    PC, has the time (UTC), the error text and ``tb``; a huge error text keeps
    its first 2000 characters and a huge ``tb`` its end, so the time is always
    there. Never raises: a file that cannot be written logs
    ``crash_log_write_failed``.
    """
    logger.error("app_crashed", **error_fields(exc))
    try:
        now = datetime.now(timezone.utc).isoformat(timespec="seconds")
        header = f"[{now}] Error: {str(exc)[:2000]}"
        trace = _utf8_tail(tb, CRASH_LOG_MAX_BYTES // 2).decode("utf-8")
        append_crash_log(logs_dir() / "crash.log", f"{header}\n\n{trace}")
    except Exception as write_error:
        logger.error("crash_log_write_failed", error_type=type(write_error).__name__)


def update_is_installing(within_s: float = UPDATE_HANDOVER_FRESH_S) -> bool:
    """Whether this version handed an update to Setup moments ago. Never raises.

    Reads the record ``upgrade_service.record_handover`` writes right before Setup
    starts, and changes nothing. That record can stay after an update that did not
    finish (the next start shows a notice from it), so only one younger than
    ``within_s`` counts; one from the future (the clock was changed) does not. Nor
    does one left by another version: Setup opens the new version while the record
    is still there. Logs ``update_handover_checked`` with the ``outcome``.
    """
    from backend.services import upgrade_service
    from backend.version import APP_VERSION

    try:
        record = upgrade_service.get_app_data_dir() / upgrade_service._HANDOVER_FILE
        data = json.loads(record.read_text(encoding="utf-8"))
        written = datetime.fromisoformat(data["at"])
        from_version = data["from_version"]
        age = (datetime.now(timezone.utc) - written).total_seconds()
    except FileNotFoundError:
        logger.info("update_handover_checked", outcome="none")
        return False
    except Exception as e:
        logger.warning(
            "update_handover_checked",
            outcome="unreadable",
            error_type=type(e).__name__,
        )
        return False
    if not 0 <= age < within_s:
        outcome = "stale"
    elif from_version != APP_VERSION:
        outcome = "other_version"
    else:
        outcome = "installing"
    logger.info("update_handover_checked", outcome=outcome, age_s=round(age))
    return outcome == "installing"
