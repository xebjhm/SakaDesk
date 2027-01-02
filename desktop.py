import multiprocessing
from sys import argv as _argv

multiprocessing.freeze_support()


def _run_updater_self_check(argv: list[str]) -> None:
    """Exit 0 / 1 after checking the update signature verifier, if asked to.

    Does nothing unless ``--self-check-updater`` is in ``argv``. With the flag,
    runs ``release_signing.self_check()`` and ends the process (``os._exit``) with
    code 0 when it passes and 1 on any exception. The Windows build runs the
    frozen app this way (tooling/windows/build_windows.py). The call sits right
    after ``freeze_support()``, before the pywebview and backend imports and
    before ``main()``: no window, tray, single-instance mutex, socket, server,
    logging or network is touched. Writes nothing to stdout or stderr (a
    windowed executable has none): the exit code is the result.
    """
    if "--self-check-updater" not in argv:
        return
    import os

    try:
        from backend.services import release_signing

        release_signing.self_check()
    except Exception:
        os._exit(1)
    os._exit(0)


def _run_faces_self_check(argv: list[str]) -> None:
    """Exit 0 / 1 after checking the bundled face stack, if asked to.

    Does nothing unless ``--self-check-faces`` is in ``argv``. With the flag,
    runs ``faces.selfcheck.run()`` (load the bundled models, detect on a
    generated photo, write and read back a generated MP4, all in a temporary
    folder it removes) and ends the process (``os._exit``) with code 0 when it
    passes and 1 on any exception. The Windows build runs the frozen app this
    way (tooling/windows/build_windows.py). The call sits right after the
    updater check, before the pywebview and backend imports and before
    ``main()``: no window, tray, single-instance mutex, socket, server, log
    file, network or user data is touched. The exit code is the result.
    Before exiting 1 it writes one line to stderr when there is one (a
    windowed executable may have none): ``faces self-check failed:
    stage=<stage> reason=<code>`` (:func:`_faces_check_failure`), codes only.
    """
    if "--self-check-faces" not in argv:
        return
    import os
    import sys

    try:
        from backend.services.memories.faces import selfcheck

        selfcheck.run()
    except Exception as exc:
        stage, reason = _faces_check_failure(exc)
        if sys.stderr is not None:
            sys.stderr.write(
                f"faces self-check failed: stage={stage} reason={reason}\n"
            )
            sys.stderr.flush()
        os._exit(1)
    os._exit(0)


def _faces_check_failure(exc: Exception) -> tuple[str, str]:
    """``(stage, reason)`` of a failed face self-check: a ``SelfCheckFailed``
    gives its ``stage`` (``photo`` / ``embed`` / ``writer`` / ``video``) and
    ``check_failed``; a ``FacesUnavailable`` stage ``load`` and its
    ``reason``; anything else stage ``run`` and the exception's class name.

    The classes are matched themselves, taken from ``sys.modules``: nothing
    is imported here, and an exception raised before their module was
    imported cannot be one of them.
    """
    import sys

    selfcheck = sys.modules.get("backend.services.memories.faces.selfcheck")
    detector = sys.modules.get("backend.services.memories.faces.detector")
    if selfcheck is not None and isinstance(exc, selfcheck.SelfCheckFailed):
        return exc.stage, "check_failed"
    if detector is not None and isinstance(exc, detector.FacesUnavailable):
        return "load", exc.reason
    return "run", type(exc).__name__


_run_updater_self_check(_argv)
_run_faces_self_check(_argv)

# Only these light imports may come before the hooks.
from backend.services.desktop_runtime import install_excepthooks  # noqa: E402
from backend.services.platform import get_logs_dir  # noqa: E402

# Run as the app (not imported): an import below that fails reaches crash.log
# through sys.excepthook. main() installs the hooks again, which changes nothing.
if __name__ == "__main__":
    install_excepthooks(get_logs_dir)

import webview  # noqa: E402

webview.settings["ALLOW_DOWNLOADS"] = True
# New-window requests open in the browser, never in a SakaDesk window. nav_guard
# replaces pywebview's handler (and filters schemes); this keeps that behaviour
# should the guard not install.
webview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] = True
import asyncio  # noqa: E402
import threading  # noqa: E402
import uvicorn  # noqa: E402
import os  # noqa: E402
import sys  # noqa: E402
import socket  # noqa: E402
import traceback  # noqa: E402
import time  # noqa: E402
import json  # noqa: E402
import hmac  # noqa: E402
import secrets  # noqa: E402
import urllib.error  # noqa: E402
import urllib.request  # noqa: E402
import ctypes  # noqa: E402
import platform  # noqa: E402
from dataclasses import asdict  # noqa: E402
from pathlib import Path  # noqa: E402
from typing import Any, Callable, Optional  # noqa: E402

# Explicit imports to ensure PyInstaller finds them. The backend app itself is
# imported by _load_backend, inside main()'s crash handler.
from backend.services.platform import get_app_data_dir  # noqa: E402
from backend.services import api_auth  # noqa: E402
from backend.services import window_geometry  # noqa: E402
from backend.services import desktop_bridge  # noqa: E402
from backend.services import app_control  # noqa: E402
from backend.services import session_alert  # noqa: E402
from backend.services.app_identity import (  # noqa: E402
    ensure_start_menu_shortcut,
    set_process_aumid,
)
from backend.services import settings_store  # noqa: E402
from backend.services import autostart  # noqa: E402
import host_js  # noqa: E402
from backend.services.i18n import get_strings, resolve_ui_language  # noqa: E402
from backend.services.notification_planner import UiState  # noqa: E402
from backend.services.tray_tooltip import refresh_tray_tooltip  # noqa: E402
from backend.services.ui_state import set_ui_state  # noqa: E402
from tray import TrayController  # noqa: E402
from call_popup_window import CallPopupWindow  # noqa: E402
from window_chrome import make_title_bar_handler  # noqa: E402
from window_diagnostics import attach_window_diagnostics  # noqa: E402
from window_placement import WindowPlacement, attach_window_placement  # noqa: E402
from window_fullscreen import apply_fullscreen  # noqa: E402
from window_zoom import apply_ui_zoom, make_ui_zoom_loader  # noqa: E402
import nav_guard  # noqa: E402
from backend.services.desktop_runtime import (  # noqa: E402
    GRACEFUL_SHUTDOWN_TIMEOUT_S,
    SERVER_JOIN_TIMEOUT_S,
    UPDATE_INSTALL_S,
    LifespanErrorRecorder,
    error_fields,
    harden_frozen_windows,
    record_crash,
    route_uvicorn_errors,
    running_shutdown_steps,
    update_is_installing,
    watch_webview2,
)

# Setup logging
import structlog  # noqa: E402

# Setup logging (structlog is configured by backend.main, which _load_backend
# imports; nothing here logs before that unless that import fails)
logger = structlog.get_logger()

# The backend's ASGI app; set by _load_backend.
app: Any = None

# Constants
HOST = "127.0.0.1"
# SD-AUX-01: must stay comfortably LARGER than the data-dir lock timeout awaited
# inside lifespan startup (DATA_LOCK_TIMEOUT_S in backend/main.py): uvicorn does
# not accept /health until lifespan startup completes, so when something else
# still holds that lock a healthy start takes that long. A reopened SakaDesk
# normally does not meet it: it waits for the closing one first (see
# _claim_instance).
SERVER_STARTUP_TIMEOUT = 30  # seconds; > backend data-lock acquire timeout (10s)

# How long the server keeps an idle HTTP connection open. It must outlast
# Chromium's own idle-socket lifetime (300 s), so the browser always closes an
# idle connection first. With uvicorn's 5 s default, the server closed idle
# connections just as the 5 s progress poll reused them. On Windows the browser
# was then left with a half-open socket: the poll it had just sent was never
# answered until Chromium's TCP keep-alive gave up 495 s later, and the stuck
# request blocked other requests to the same URL.
KEEP_ALIVE_TIMEOUT_S = 600

# Global reference so cleanup can signal graceful shutdown
_uvicorn_server: uvicorn.Server | None = None

# True once the app is quitting. Set by the tray's Quit item, by the page's
# quit (POST /api/app/quit, which runs the same handler), by the
# session-end guard (Windows shutdown, logoff, installer close) and by main()
# right after the GUI loop returns. Read by the closing handler (lets the
# window close), the toast-click handlers (open chat, memories, login: they
# touch no window), the call popup (same) and the tray-hint guard (sends no
# hint).
_quitting = False

# How long the one-time tray hint waits before sending, so the session-end guard
# (which runs synchronously on the GUI thread right after the closing handler) has
# had its chance to flag a Windows shutdown / Task Manager / installer close.
TRAY_HINT_GUARD_DELAY_S = 0.5


def _mark_quitting() -> None:
    """Remember that the app is quitting.

    Called by the tray's Quit item, the page's quit (``POST /api/app/quit``),
    the session-end guard and main() after the GUI loop returns. The closing handler, the toast-click handlers, the call
    popup and the tray-hint guard read the flag (see ``_quitting``).
    """
    global _quitting
    _quitting = True


# Kept alive for the whole process so the mutex persists until the process exits.
_instance_mutex_handle: int | None = None
# NAME-SYNC: keep identical to MyAppMutex in tooling/windows/setup.iss. build.ps1
# runs tooling/windows/check_mutex_sync.py as a preflight and fails on drift.
INSTANCE_MUTEX_NAME = "SakaDeskInstanceMutex"


# Win32 error / message constants used by the single-instance guard.
_ERROR_ALREADY_EXISTS = 183
_SW_RESTORE = 9  # un-minimize (also un-maximizes a maximized window)
_SW_SHOW = 5  # show in its current size state

# How long a second launch waits for a SakaDesk that is closing, and how often
# it looks. Longer than SERVER_JOIN_TIMEOUT_S plus one worker process that has
# to be killed (5 s), and longer than Setup's own wait (PrepareToInstall in
# tooling/windows/setup.iss, about 30 s): once it is over, Setup has given up, so
# a notice that stays open cannot hold files Setup is replacing. The interval is
# shorter than the half second Setup allows between the mutex and the files.
INSTANCE_WAIT_S = 35.0
INSTANCE_POLL_S = 0.25

# Microsoft's page for the WebView2 runtime, which SakaDesk's window needs.
WEBVIEW2_URL = "https://developer.microsoft.com/microsoft-edge/webview2/"

# Last resort for the native notices, used only when backend/i18n/<lang>/desktop.json
# itself cannot be read (a damaged or half-replaced install), which is when a
# start-up crash is likely: a window without words helps nobody. Everything else
# takes its text from the catalogue. Must equal backend/i18n/en/desktop.json
# (tests/test_desktop_start.py compares them).
_NOTICE_FALLBACK = {
    "still_closing": (
        "SakaDesk is not ready yet. Please wait a moment, then open it again."
    ),
    "notice_title": "SakaDesk notice",
    "crash": (
        "SakaDesk ran into a problem and had to stop. Please open it again. "
        "If this keeps happening, the log folder has the details."
    ),
    "open_logs": "Open log folder",
    "webview2_missing": (
        "SakaDesk needs Microsoft Edge WebView2 to show its window, and this PC "
        "does not have it yet. Install it from Microsoft's page, then open "
        "SakaDesk again."
    ),
    "webview2_get": "Open Microsoft's page",
    "close": "Close",
}


def _acquire_instance_mutex(*, on_failure: bool = True) -> bool:
    """Create a named mutex the Windows installer waits on (``MyAppMutex``).

    Windows keeps the mutex alive until every handle is closed — i.e. until this
    process fully terminates (``os._exit`` closes all handles). The installer
    waits for the mutex to disappear before replacing files in ``_internal``, so
    it never tries to overwrite a still-loaded DLL (e.g. ``libffi-8.dll``) while
    the app is mid-shutdown. Child workers are killed before ``os._exit`` (see
    ``main``), so the mutex releasing means the whole process tree is gone.

    SD-AUX-01: the same mutex now also serves as the single-instance guard.
    ``CreateMutexW`` succeeds even when the named mutex already exists (returning
    a handle to it) but sets ``GetLastError()==ERROR_ALREADY_EXISTS``; checking
    that lets a second launch step back cleanly instead of racing the running
    instance for the data lock.

    Returns ``True`` if this process is the first/only instance (or on
    non-Windows), ``False`` if another instance already holds the mutex, and
    ``on_failure`` when Windows could not be asked: by default ``True``, so the
    app still starts; a caller that knows of another instance passes ``False``.
    When another instance has it, this process holds a handle too, which keeps the
    name alive: call ``_release_instance_mutex`` before trying again.
    """
    global _instance_mutex_handle
    if platform.system() != "Windows":
        return True
    try:
        # Session-local name — app and installer run as the same user/session.
        kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
        _instance_mutex_handle = kernel32.CreateMutexW(None, False, INSTANCE_MUTEX_NAME)
        if not _instance_mutex_handle:
            # NULL handle: CreateMutexW failed (does not raise). The installer's
            # wait-for-exit protection is then absent — surface it.
            logger.warning("CreateMutexW returned NULL; instance mutex not held")
            return on_failure
        last_error: int = kernel32.GetLastError()
        return last_error != _ERROR_ALREADY_EXISTS
    except Exception as e:
        logger.warning("instance_mutex_failed", error_type=type(e).__name__)
        return on_failure


def _release_instance_mutex() -> None:
    """Close this process's handle to the instance mutex, if any. Never raises."""
    global _instance_mutex_handle
    handle, _instance_mutex_handle = _instance_mutex_handle, None
    if not handle:
        return
    try:
        ctypes.windll.kernel32.CloseHandle(handle)  # type: ignore[attr-defined]
    except Exception as e:
        logger.warning("instance_mutex_release_failed", error_type=type(e).__name__)


def _claim_instance() -> bool:
    """Whether this process may start: True once it is the only SakaDesk.

    When another SakaDesk has a window (also one hidden in the tray), that window
    is brought forward and the answer is False. When it has none, it is closing
    (or has only just started): this waits up to ``INSTANCE_WAIT_S`` for it to
    end, or for its window to appear. After that it tells the user that SakaDesk
    is not ready yet and returns False. Logs which of these happened.

    While Setup replaces this version (``update_is_installing``), a process of it
    would block Setup or hold its files, even one that only shows a notice. So with
    no other SakaDesk left, this leaves at once and without a word (False); Setup
    opens the new version, which this does not stop. When the other one outlasts
    Setup's wait, the update is off and the rules above apply: this starts, or shows
    the notice.
    """
    if _acquire_instance_mutex():
        if update_is_installing(UPDATE_INSTALL_S):
            _release_instance_mutex()
            logger.info("instance_left_to_setup", waited_s=0)
            return False
        return True
    logger.info("instance_already_running")
    if _focus_existing_window():
        logger.info("instance_window_focused")
        return False
    began = time.monotonic()
    while time.monotonic() - began < INSTANCE_WAIT_S:
        # Our own handle would keep the mutex alive after the other process ends.
        _release_instance_mutex()
        time.sleep(INSTANCE_POLL_S)
        if _acquire_instance_mutex(on_failure=False):
            waited_s = round(time.monotonic() - began, 1)
            if update_is_installing():
                _release_instance_mutex()
                logger.info("instance_left_to_setup", waited_s=waited_s)
                return False
            logger.info("instance_wait_finished", waited_s=waited_s)
            return True
        if _focus_existing_window():
            logger.info("instance_window_focused")
            return False
    _release_instance_mutex()
    logger.warning("instance_wait_timed_out", limit_s=INSTANCE_WAIT_S)
    strings = _notice_strings()
    # Not titled "SakaDesk": this process is not the running app, so neither a later
    # launch nor Setup may find this window by that title.
    _show_notice(
        "still_closing",
        strings["still_closing"],
        close=strings["close"],
        title=strings["notice_title"],
    )
    return False


def _native_hwnd(window) -> int | None:
    """The pywebview window's own HWND (WinForms ``window.native.Handle``), or None.

    Never raises: any failure (no native form yet, a cross-thread access
    error) returns None so the caller falls back to finding the window by
    title, and is logged as ``window_native_handle_unavailable`` (error type
    only). A missing handle (``None``) is not an error and is not logged.
    """
    try:
        handle = window.native.Handle
        if handle is None:
            return None
        to_int = getattr(handle, "ToInt64", None)  # pythonnet IntPtr
        return int(to_int()) if to_int is not None else int(handle)
    except Exception as e:
        logger.warning("window_native_handle_unavailable", error_type=type(e).__name__)
        return None


def _configure_user32(user32) -> None:
    """Declare the HWND/BOOL signatures of the user32 calls ``_focus_window`` makes.

    Without them ctypes passes the handle as a 32-bit int and returns an int,
    which truncates 64-bit handles. Windows only (``wintypes`` is not used
    elsewhere); ``FindWindowW`` is left at its defaults.
    """
    from ctypes import wintypes

    user32.IsIconic.argtypes = [wintypes.HWND]
    user32.IsIconic.restype = wintypes.BOOL
    user32.IsWindowVisible.argtypes = [wintypes.HWND]
    user32.IsWindowVisible.restype = wintypes.BOOL
    user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    user32.ShowWindow.restype = wintypes.BOOL
    user32.SetForegroundWindow.argtypes = [wintypes.HWND]
    user32.SetForegroundWindow.restype = wintypes.BOOL


def _focus_window(hwnd: int | None = None, *, user32=None) -> bool:
    """Bring the SakaDesk window to the foreground (best-effort, never raises).

    Uses ``hwnd`` when given, else ``FindWindowW(None, "SakaDesk")`` (pywebview's
    window title). A minimized window is restored (``SW_RESTORE``); any other
    window, and a window hidden to the tray, is shown (``SW_SHOW``) so a
    maximized window stays maximized; a window that is both hidden and
    minimized is restored. ``user32`` is injectable for tests; without it this
    is a no-op off Windows.
    Logs ``window_focus`` (``minimized``, ``visible``, ``source``,
    ``foreground`` = the ``SetForegroundWindow`` result), ``window_focus_skipped`` or
    ``window_focus_failed`` (error type only). Returns whether there is such a
    window, also when bringing it forward failed.
    """
    if user32 is None and platform.system() != "Windows":
        return False
    try:
        if user32 is None:
            user32 = ctypes.windll.user32  # type: ignore[attr-defined]
            _configure_user32(user32)
        source = "native"
        if not hwnd:
            source = "find_window"
            hwnd = user32.FindWindowW(None, "SakaDesk")
        if not hwnd:
            logger.debug("window_focus_skipped", reason="no_window")
            return False
        visible = bool(user32.IsWindowVisible(hwnd))
        minimized = bool(user32.IsIconic(hwnd))
        # A hidden window needs SW_SHOW to appear at all; SW_RESTORE would
        # un-maximize a visible maximized one, so it is only for minimized.
        user32.ShowWindow(hwnd, _SW_RESTORE if minimized else _SW_SHOW)
        foreground = bool(user32.SetForegroundWindow(hwnd))
        logger.debug(
            "window_focus",
            minimized=minimized,
            visible=visible,
            source=source,
            foreground=foreground,
        )
    except Exception as e:
        logger.warning("window_focus_failed", error_type=type(e).__name__)
    return bool(hwnd)


def _focus_existing_window() -> bool:
    """Bring the already-running SakaDesk window to the foreground (best-effort).

    Called when the single-instance guard (SD-AUX-01) detects a second launch,
    so a re-click of the taskbar/desktop icon focuses the live window. Finds the
    window by pywebview's title ("SakaDesk"); returns whether there is one.
    """
    return _focus_window(None)


def make_open_chat_handler(
    window, focus_fn, is_quitting: Callable[[], bool] = lambda: False
):
    """Build the toast-click handler that brings ``window`` forward on a chat.

    In production ``desktop_bridge`` runs the handler on a daemon thread it
    starts for the click; the click waits at most ``CLICK_TIMEOUT_S``. It shows the window (never
    ``window.restore()``, which would un-maximize it), calls
    ``focus_fn(hwnd)`` with the window's own handle (or None), then asks the
    frontend to navigate via ``window.__sakadeskOpenChat``. The payload is the
    target's fields plus ``message_id`` (an int, the message to scroll to)
    when one is given. The script returns whether that function existed: it
    logs ``notify_open_chat`` (service, is_group_chat, has_target,
    ``delivered=True``) or ``notify_open_chat_failed`` with
    ``reason=not_ready`` (frontend not mounted yet) or ``error_type`` (plus
    ``js_error``, the page error's name or ``other``, when the page script threw).
    It never raises. Names and paths are never logged. The payload reaches the
    page percent-encoded (``host_js.js_value``), so no value can break out of
    the script, and the call needs no ``eval`` (``host_js``).
    While the app is quitting (``is_quitting()``) it logs ``reason=quitting``
    and touches no window: the WebView may already be torn down.
    """

    def handler(target, message_id: int | None = None) -> None:
        if is_quitting():
            logger.info(
                "notify_open_chat_failed", service=target.service, reason="quitting"
            )
            return
        try:
            window.show()
            focus_fn(_native_hwnd(window))
            fields = asdict(target)
            if message_id is not None:
                fields["message_id"] = message_id
            delivered = host_js.run(
                window,
                "window.__sakadeskOpenChat ? (window.__sakadeskOpenChat("
                + host_js.js_value(fields)
                + "), true) : false",
            )
            if delivered is True:
                logger.info(
                    "notify_open_chat",
                    service=target.service,
                    is_group_chat=target.is_group_chat,
                    has_target=message_id is not None,
                    delivered=True,
                )
            else:
                logger.warning(
                    "notify_open_chat_failed",
                    service=target.service,
                    reason="not_ready",
                )
        except Exception as e:
            logger.warning(
                "notify_open_chat_failed",
                service=getattr(target, "service", None),
                error_type=type(e).__name__,
                **host_js.error_fields(e),
            )

    return handler


def make_open_login_handler(
    window, focus_fn, is_quitting: Callable[[], bool] = lambda: False
):
    """Build the "log in again" toast-click handler: show ``window``, open the login.

    Like :func:`make_open_chat_handler`: shows the window (never ``restore()``),
    calls ``focus_fn(hwnd)``, then asks the frontend to open that service's
    login dialog via ``window.__sakadeskOpenLogin(service)``, which returns
    whether it did. Logs ``notify_open_login`` (``service``, ``delivered=True``)
    or ``notify_open_login_failed`` with ``reason=not_ready`` (frontend not
    mounted, or an unknown service) or ``error_type`` (plus ``js_error`` when the
    page script threw). It never raises. The
    payload reaches the page percent-encoded (``host_js.js_value``), so no value
    can break out of the script, and the call needs no ``eval`` (``host_js``).
    While the app is quitting (``is_quitting()``) it logs ``reason=quitting``
    and touches no window: the WebView may already be torn down.
    """

    def handler(service: str) -> None:
        if is_quitting():
            logger.info("notify_open_login_failed", service=service, reason="quitting")
            return
        try:
            window.show()
            focus_fn(_native_hwnd(window))
            delivered = host_js.run(
                window,
                "window.__sakadeskOpenLogin ? window.__sakadeskOpenLogin("
                + host_js.js_value(service)
                + ") === true : false",
            )
            if delivered is True:
                logger.info("notify_open_login", service=service, delivered=True)
            else:
                logger.warning(
                    "notify_open_login_failed", service=service, reason="not_ready"
                )
        except Exception as e:
            logger.warning(
                "notify_open_login_failed",
                service=service,
                error_type=type(e).__name__,
                **host_js.error_fields(e),
            )

    return handler


_MEMORIES_TARGETS = {"onThisDay": "on_this_day", "memoir": "memoir", "recap": "recap"}


def _memories_target(route: object) -> str:
    """The snake_case log code of ``route``'s page, else ``unknown``."""
    page = route.get("page") if isinstance(route, dict) else None
    return (
        _MEMORIES_TARGETS.get(page, "unknown") if isinstance(page, str) else "unknown"
    )


def make_open_memories_handler(
    window, focus_fn, is_quitting: Callable[[], bool] = lambda: False
):
    """Build the Memories toast-click handler: show ``window``, open Memories.

    Like :func:`make_open_login_handler`: shows the window (never
    ``restore()``), calls ``focus_fn(hwnd)``, then asks the frontend to open
    Memories via ``window.__sakadeskOpenMemories({"service", "route"})``,
    which returns whether it navigated. The payload reaches the page
    percent-encoded (``host_js.js_value``), so no value can break out of the
    script, and the call needs no ``eval`` (``host_js``). Logs
    ``notify_open_memories`` (``service``, ``target`` = page code,
    ``delivered=True``) or ``notify_open_memories_failed`` with
    ``reason=refused`` (the frontend answered false: a malformed link, an
    unknown group or onboarding; its own breadcrumb has the exact code),
    ``reason=not_ready`` (the bridge is not mounted yet) or ``error_type``
    (plus ``js_error`` when the page script threw). Never logs the route;
    never raises.
    While the app is quitting (``is_quitting()``) it logs ``reason=quitting``
    and touches no window: the WebView may already be torn down.
    """

    def handler(service: str, route: dict) -> None:
        target = _memories_target(route)
        if is_quitting():
            logger.info(
                "notify_open_memories_failed",
                service=service,
                target=target,
                reason="quitting",
            )
            return
        try:
            window.show()
            focus_fn(_native_hwnd(window))
            delivered = host_js.run(
                window,
                "window.__sakadeskOpenMemories ? window.__sakadeskOpenMemories("
                + host_js.js_value({"service": service, "route": route})
                + ") === true : null",
            )
            if delivered is True:
                logger.info(
                    "notify_open_memories",
                    service=service,
                    target=target,
                    delivered=True,
                )
            else:
                logger.warning(
                    "notify_open_memories_failed",
                    service=service,
                    target=target,
                    reason="refused" if delivered is False else "not_ready",
                )
        except Exception as e:
            logger.warning(
                "notify_open_memories_failed",
                service=service,
                target=target,
                error_type=type(e).__name__,
                **host_js.error_fields(e),
            )

    return handler


def parse_background(argv: list[str]) -> bool:
    """True when ``--background`` is among the command-line arguments.

    ``argv[0]`` (the program) is ignored. Autostart launches SakaDesk with it
    so the app starts hidden in the tray.
    """
    return "--background" in argv[1:]


def make_open_window_handler(window, focus_fn):
    """Build the tray's Open handler: show ``window`` and bring it forward.

    Runs on pystray's thread (or whichever thread calls
    ``desktop_bridge.open_window``). It shows the window (works on a window
    hidden to the tray; never ``restore()``, which would un-maximize it), then
    calls ``focus_fn(hwnd)`` with the window's own handle (or None). The
    frontend reports focus through ui-state on its own. Exceptions propagate to
    the caller, which logs them.
    """

    def handler() -> None:
        window.show()
        focus_fn(_native_hwnd(window))
        logger.info("window_shown")

    return handler


def make_quit_handler(*, mark_quitting, stop_tray, destroy_popup, destroy_window):
    """Build the Quit handler of the tray and of ``POST /api/app/quit``.

    Runs ``mark_quitting``, ``stop_tray``, ``destroy_popup`` and
    ``destroy_window`` in that order. The popup is destroyed before the main
    window because pywebview exits only when no window is left, so a hidden
    popup would keep the process (and its single-instance mutex) alive. A
    callback that raises does not skip the later ones: the failure is logged as
    ``quit_step_failed`` (``step``, ``error_type``) and the next step runs.
    """
    steps = (
        ("mark_quitting", mark_quitting),
        ("stop_tray", stop_tray),
        ("destroy_popup", destroy_popup),
        ("destroy_window", destroy_window),
    )

    def handler() -> None:
        for step, fn in steps:
            try:
                fn()
            except Exception as e:
                logger.warning(
                    "quit_step_failed", step=step, error_type=type(e).__name__
                )

    return handler


def make_popup_preloader(ensure, read_settings):
    """Build the main window's ``loaded`` handler that creates the call popup.

    The first ``loaded`` event (it fires for a window started hidden with
    ``--background`` too) runs ``ensure()`` once, when the ``call_popup_enabled``
    setting is on (default on; a missing key counts as on). Later ``loaded``
    events (page reloads) are ignored, and so are positional arguments (pywebview
    may pass the window). A once-flag under a lock keeps two threads from
    creating it twice. Logs ``call_popup_window action=preload_skipped`` with
    ``reason`` ``disabled`` or ``settings_unreadable`` (``error_type``) and never
    raises: ``ensure()`` reports its own failures.
    """
    lock = threading.Lock()
    done = False

    def handler(*_args) -> None:
        nonlocal done
        with lock:
            if done:
                return
            done = True
        try:
            enabled = read_settings().get("call_popup_enabled", True)
        except Exception as e:
            logger.warning(
                "call_popup_window",
                action="preload_skipped",
                reason="settings_unreadable",
                error_type=type(e).__name__,
            )
            return
        if not enabled:
            logger.info(
                "call_popup_window", action="preload_skipped", reason="disabled"
            )
            return
        ensure()

    return handler


def make_closing_handler(
    *,
    is_quitting,
    tray_available,
    get_settings,
    hide_fn,
    reset_ui_state,
    notify_hint,
    save_geometry,
):
    """Build pywebview's ``closing`` handler; returning ``False`` cancels the close.

    Runs on pywebview's GUI thread, so it never waits on async work. It always
    saves the window geometry first. The window then closes (the app exits,
    handler returns ``True``) when Quit was chosen (``is_quitting()``), the tray
    is not running (``tray_available()`` is false: a hidden window could never
    be reopened), ``close_to_tray`` is off, the settings cannot be read, or
    ``hide_fn()`` fails. Otherwise the window is hidden, ``reset_ui_state()``
    marks it unfocused with no open chat (so toasts are not suppressed), and the
    one-time "still running" hint is queued. The handler returns ``False``.

    The hint is queued when ``tray_hint_shown`` is false and no hint is already
    pending: a "pending" flag, set here synchronously, makes two quick closes
    queue one hint. ``notify_hint(on_done)`` must schedule the toast without
    waiting and call ``on_done()`` once it has finished (any outcome), which
    clears the flag; the flag is only about the in-flight attempt. Persisting
    ``tray_hint_shown`` is the toast coroutine's job, after the toast was
    really sent (see :func:`_show_tray_hint`), so a failed send is retried on a
    later close. The toast coroutine also waits briefly and skips itself when
    the session-end guard marked the app as quitting meanwhile, because that
    guard runs only after this handler.

    Logs ``window_close`` with ``action`` (``hidden``/``quit``), ``reason`` for
    a quit, and for a hide ``hint`` (``queued``/``pending``/``skipped``). It
    never raises.
    """
    pending_lock = threading.Lock()
    hint_pending = False

    def release_hint() -> None:
        nonlocal hint_pending
        with pending_lock:
            hint_pending = False

    def handler() -> bool:
        nonlocal hint_pending
        try:
            save_geometry()
        except Exception as e:
            logger.warning("window_close_save_failed", error_type=type(e).__name__)

        def quit_with(reason: str) -> bool:
            logger.info("window_close", action="quit", reason=reason)
            return True

        if is_quitting():
            return quit_with("quitting")
        if not tray_available():
            return quit_with("no_tray")
        try:
            settings = get_settings()
        except Exception as e:
            logger.warning("window_close_settings_failed", error_type=type(e).__name__)
            return quit_with("settings_unreadable")
        if not settings.get("close_to_tray", True):
            return quit_with("close_to_tray_off")
        try:
            hide_fn()
        except Exception as e:
            logger.warning("window_close_hide_failed", error_type=type(e).__name__)
            return quit_with("hide_failed")

        hint = "skipped"
        try:
            reset_ui_state()
            if not settings.get("tray_hint_shown"):
                with pending_lock:
                    already_pending = hint_pending
                    hint_pending = True
                if already_pending:
                    hint = "pending"
                else:
                    try:
                        notify_hint(release_hint)
                    except Exception:
                        release_hint()
                        raise
                    hint = "queued"
        except Exception as e:
            logger.warning("window_close_hint_failed", error_type=type(e).__name__)
        logger.info("window_close", action="hidden", hint=hint)
        return False

    return handler


def _load_session_end_reasons():
    """The ``CloseReason`` values meaning the session, not the user, is closing.

    Imported lazily: ``System.Windows.Forms`` exists only on Windows (pythonnet).
    """
    from System.Windows.Forms import CloseReason  # type: ignore[import-not-found]

    return (CloseReason.WindowsShutDown, CloseReason.TaskManagerClosing)


def make_session_end_guard(*, mark_quitting, stop_tray, load_reasons=None):
    """Build a native ``FormClosing`` handler that lets a session end through.

    The ``closing`` hook cannot tell the user pressing X from Windows
    shutting down, so close-to-tray would cancel a shutdown, logoff or an
    installer's Restart Manager close ("SakaDesk is preventing shutdown").
    This guard is subscribed to the form's own ``FormClosing`` after pywebview's
    handler, so it runs after it and sees the ``Cancel`` pywebview set. When
    ``args.CloseReason`` is ``WindowsShutDown`` or ``TaskManagerClosing`` it
    calls ``mark_quitting()`` and ``stop_tray()`` (the same state as the Quit
    item), sets ``args.Cancel = False`` and logs ``window_close`` with
    ``action=quit`` and ``reason=session_end``. Any other reason is left
    untouched. ``load_reasons()`` returns the session-end values (the lazy
    ``System.Windows.Forms`` import by default). It never raises; a failure
    logs ``session_end_guard_failed`` (``error_type``).
    """
    reasons_loader = (
        load_reasons if load_reasons is not None else _load_session_end_reasons
    )

    def guard(_sender, args) -> None:
        try:
            if args.CloseReason not in reasons_loader():
                return
            args.Cancel = False
            logger.info("window_close", action="quit", reason="session_end")
            mark_quitting()
            stop_tray()
        except Exception as e:
            logger.warning("session_end_guard_failed", error_type=type(e).__name__)

    return guard


def attach_session_end_guard(window, guard) -> bool:
    """Subscribe ``guard`` to ``window.native.FormClosing``; return success.

    Call it from ``window.events.before_show``: by then pywebview's BrowserForm
    exists (``window.native``) and has already subscribed its own handler, so
    ``guard`` runs after it. Logs ``session_end_guard`` (``attached``, and a
    ``reason`` when not). Never raises; a failure logs ``error_type``.
    """
    native = getattr(window, "native", None)
    if native is None:
        logger.warning("session_end_guard", attached=False, reason="no_native")
        return False
    try:
        native.FormClosing += guard
    except Exception as e:
        logger.warning(
            "session_end_guard",
            attached=False,
            reason="attach_failed",
            error_type=type(e).__name__,
        )
        return False
    logger.info("session_end_guard", attached=True)
    return True


async def _show_tray_hint(
    mark_hint_shown=None, *, delay: float | None = None, is_quitting=None
) -> None:
    """Show the one-time "still running in the tray" toast. Never raises.

    The closing handler queues this before the session-end guard has run (the
    guard is subscribed after pywebview's handler), so a Task Manager "End task",
    a Windows shutdown or an installer's Restart Manager close would otherwise get
    the hint while the app is exiting. It therefore first waits ``delay`` seconds
    (default :data:`TRAY_HINT_GUARD_DELAY_S`) and then checks ``is_quitting()``
    (default: the module's ``_quitting`` flag, set by the guard and the Quit
    item). If the app is quitting it sends nothing, persists nothing (so the
    user still gets the hint at a real close) and logs ``tray_hint`` with
    ``shown=False`` and ``reason=quitting``.

    Runs on the server loop (``send_simple`` needs it). The text follows the
    UI language and is never logged. Only when ``send_simple`` returns True is
    ``tray_hint_shown`` persisted (``mark_hint_shown``, default
    ``settings_store.mark_tray_hint_shown``, off the loop thread); a failed
    send leaves it unset so a later close retries. Logs ``tray_hint`` with
    ``shown`` and, when shown, ``persisted``.
    """
    quitting_fn = is_quitting if is_quitting is not None else (lambda: _quitting)
    mark_fn = (
        mark_hint_shown
        if mark_hint_shown is not None
        else settings_store.mark_tray_hint_shown
    )
    try:
        await asyncio.sleep(TRAY_HINT_GUARD_DELAY_S if delay is None else delay)
        if quitting_fn():
            logger.info("tray_hint", shown=False, reason="quitting")
            return
        from backend.services.notification_service import send_simple
        from backend.services.settings_store import load_config

        config = await load_config()
        language = await asyncio.to_thread(resolve_ui_language, config)
        strings = get_strings("tray", language)
        shown = bool(
            await send_simple(
                strings["still_running_title"], strings["still_running_body"]
            )
        )
        if shown:
            persisted = bool(await asyncio.to_thread(mark_fn))
            logger.info("tray_hint", shown=True, persisted=persisted)
        else:
            logger.info("tray_hint", shown=False)
    except Exception as e:
        logger.warning("tray_hint_failed", error_type=type(e).__name__)


def _notify_tray_hint(on_done=None) -> None:
    """Queue the hint toast on the server loop without waiting for it.

    ``on_done()`` is called when the toast coroutine finishes (or is cancelled),
    or at once when it could not be scheduled (no server loop).
    """
    future = desktop_bridge.run_on_server_loop(_show_tray_hint())
    if on_done is None:
        return
    if future is None:
        on_done()
    else:
        future.add_done_callback(lambda _f: on_done())


async def _default_is_authenticated(service: str) -> bool:
    from backend.api.auth import auth_service

    status = await auth_service.get_status(service)
    return bool(status.get("authenticated"))


async def sync_all_authenticated(
    services, is_authenticated=_default_is_authenticated, launch=None
) -> None:
    """Start a sync (origin ``tray``) for each authenticated service. Never raises.

    Services are enqueued in the fixed sync order (乃木坂46, 櫻坂46, 日向坂46,
    Yodel) and run one at a time by the sync coordinator. Logs
    ``tray_sync_now`` (``services`` = how many were authenticated, ``started``
    = how many were started or queued; the rest were already running or
    queued, refused for shutdown, or failed).
    A failing service is logged (``tray_sync_now_failed``, service and error
    type) and does not stop the others.
    """
    from backend.services.sync_coordinator import order_services
    from backend.services.sync_launcher import LAUNCH_ACCEPTED, launch_sync

    launch_fn = launch if launch is not None else launch_sync
    authenticated = 0
    started = 0
    for service in order_services(services):
        try:
            if not await is_authenticated(service):
                continue
            authenticated += 1
            result = await launch_fn(
                service,
                include_inactive=True,
                force_resync=False,
                origin="tray",
            )
            if result in LAUNCH_ACCEPTED:
                started += 1
        except Exception as e:
            logger.warning(
                "tray_sync_now_failed", service=service, error_type=type(e).__name__
            )
    logger.info("tray_sync_now", services=authenticated, started=started)


async def _tray_sync_now() -> None:
    from backend.services.service_utils import get_all_services

    await sync_all_authenticated(get_all_services())


def _request_tray_sync() -> None:
    """The tray's Sync now: run ``_tray_sync_now`` on the server loop (no wait)."""
    desktop_bridge.run_on_server_loop(_tray_sync_now())


def request_initial_tooltip(run=None, refresh=None) -> bool:
    """Ask the server loop for one tooltip refresh; return whether it was queued.

    Without it the tooltip would read "SakaDesk" until the first sync ends or
    the first read-state write. Logs ``tray_tooltip_initial`` (``scheduled``).
    The loop is registered by the lifespan before ``/health`` answers and
    ``main`` only gets here after ``wait_for_server``, so it exists in
    practice; if not, the next sync or read-state write refreshes the tooltip
    anyway (and ``server_loop_unavailable`` is logged by the bridge).
    """
    run_fn = run if run is not None else desktop_bridge.run_on_server_loop
    refresh_fn = refresh if refresh is not None else refresh_tray_tooltip
    scheduled = run_fn(refresh_fn()) is not None
    logger.info("tray_tooltip_initial", scheduled=scheduled)
    return scheduled


def _reconcile_autostart() -> None:
    """Make the Windows Run entry match the ``autostart`` setting. Never raises."""
    try:
        enabled = bool(settings_store.read_config_sync().get("autostart"))
        autostart.reconcile(
            enabled,
            frozen=bool(getattr(sys, "frozen", False)),
            exe=Path(sys.executable),
        )
    except Exception as e:
        logger.warning("autostart", action="failed", error_type=type(e).__name__)


def _native_strings(section: str) -> dict[str, str]:
    """The ``section`` strings in the UI language (English if it cannot be read,
    logged as ``<section>_language_failed``)."""
    try:
        language = resolve_ui_language(settings_store.read_config_sync())
    except Exception as e:
        logger.warning(f"{section}_language_failed", error_type=type(e).__name__)
        language = None
    return get_strings(section, language)


def _tray_strings() -> dict[str, str]:
    """The tray menu strings in the UI language."""
    return _native_strings("tray")


def _notice_strings() -> dict[str, str]:
    """The texts of the native notices in the UI language, never empty.

    A text the catalogue cannot give (``get_strings`` reads it as ``""``) comes from
    ``_NOTICE_FALLBACK``; that is logged as ``notice_text_missing``.
    """
    strings = _native_strings("desktop")
    missing = [key for key in _NOTICE_FALLBACK if not strings[key]]
    if missing:
        logger.error("notice_text_missing", keys=missing)
    return {key: strings[key] or text for key, text in _NOTICE_FALLBACK.items()}


def _register_app_identity() -> None:
    """Register the Start Menu shortcut + AUMID so Windows shows toast banners.

    Frozen builds set the process AUMID and ensure the per-user Start Menu
    shortcut; dev runs only log ``skipped_dev``. Never raises or blocks startup.
    """
    try:
        frozen = bool(getattr(sys, "frozen", False))
        if frozen:
            set_process_aumid()
            programs_dir = (
                Path(os.environ["APPDATA"])
                / "Microsoft"
                / "Windows"
                / "Start Menu"
                / "Programs"
            )
        else:
            programs_dir = Path()
        ensure_start_menu_shortcut(
            frozen=frozen, exe=Path(sys.executable), programs_dir=programs_dir
        )
    except Exception as e:
        logger.warning("app_identity", action="failed", error_type=type(e).__name__)


def _kill_children(children: list) -> None:
    """Terminate, then kill, a list of multiprocessing.Process objects.

    Never raises. A child that outlives ``terminate`` or ``kill`` is logged
    (pid and process name): it keeps app files open, so an upgrade can fail.
    """
    for child in children:
        try:
            if child.is_alive():
                child.terminate()
                child.join(timeout=3)
                if child.is_alive():
                    logger.warning(
                        "child_alive_after_terminate", pid=child.pid, name=child.name
                    )
                    child.kill()
                    child.join(timeout=2)
                    if child.is_alive():
                        logger.error(
                            "child_alive_after_kill", pid=child.pid, name=child.name
                        )
        except Exception as e:
            logger.warning(
                "child_terminate_failed",
                pid=getattr(child, "pid", None),
                error_type=type(e).__name__,
            )


def _shutdown_search_fallback() -> None:
    """Stop the search service in case the lifespan ended early. Never raises.

    Only for a server thread that has ended: a second teardown beside one still
    running there would wait on the same executors without a limit.
    """
    try:
        from backend.services.search_service import shutdown_search_service

        shutdown_search_service()
    except Exception as e:
        logger.warning("shutdown_search_failed", error_type=type(e).__name__)


def _wait_for_shutdown(thread: threading.Thread) -> bool:
    """Wait for the server thread, which runs the lifespan's shutdown steps.

    Returns whether it ended within SERVER_JOIN_TIMEOUT_S (the sum of the
    limits below it, see ``desktop_runtime``). Logs ``shutdown_finished``, or
    ``shutdown_timed_out`` with the limit, the names of the steps and the number
    of requests still running.
    """
    began = time.monotonic()
    thread.join(timeout=SERVER_JOIN_TIMEOUT_S)
    if not thread.is_alive():
        logger.info("shutdown_finished", elapsed_s=round(time.monotonic() - began, 1))
        return True
    requests = 0
    if _uvicorn_server is not None:
        requests = len(_uvicorn_server.server_state.tasks)
    logger.error(
        "shutdown_timed_out",
        limit_s=SERVER_JOIN_TIMEOUT_S,
        steps=running_shutdown_steps(),
        requests=requests,
    )
    return False


def _stop_server_and_exit(server_thread: threading.Thread) -> None:
    """End the process once the GUI is done; does not return.

    Asks uvicorn to stop, waits for the lifespan's shutdown steps, ends the
    child processes and closes the log files.
    """
    # Snapshot child processes NOW, before any shutdown logic can
    # clear the tracking set.  Python's ProcessPoolExecutor management
    # thread removes workers from multiprocessing._children when it
    # joins them during shutdown(). Capturing first ensures we can
    # still kill them even after the reference is gone.
    children_snapshot = list(multiprocessing.active_children())

    # Signal uvicorn to shut down gracefully so it releases the socket, then
    # wait for the lifespan's shutdown steps.
    if _uvicorn_server is not None:
        _uvicorn_server.should_exit = True
    if _wait_for_shutdown(server_thread):
        _shutdown_search_fallback()

    import logging

    # Also the fallback for a shutdown that did not finish in time.
    _kill_children(children_snapshot)

    for handler in logging.root.handlers[:]:
        try:
            handler.flush()
            handler.close()
        except Exception:
            pass  # The log itself failed to close: nowhere to record it

    # Force-exit to kill any lingering threads (e.g. asyncio loops,
    # background tasks). On Windows, daemon threads aren't reliably
    # terminated by normal exit and can keep the process alive.
    os._exit(0)


def _bind_option() -> int:
    """Socket option for the backend listener.

    Windows: SO_EXCLUSIVEADDRUSE, so no other socket — including one of another
    Windows account — can bind SakaDesk's address and answer the window in its
    place (security audit 2026-11-13). Elsewhere SO_REUSEADDR: Linux and macOS
    never let a second socket take over an active listener.
    """
    return getattr(socket, "SO_EXCLUSIVEADDRUSE", socket.SO_REUSEADDR)


def _app_url(port: int, query: str = "") -> str:
    """URL of a SakaDesk window, with the launch token in the fragment.

    The fragment never reaches the server, the logs or a command line. The page
    moves it into sessionStorage and strips it on load
    (frontend/src/core/api/launchAuth.ts). Never log this URL.

    Accepted risk (security audit 2026-11-13): WebView2 keeps its history
    database in the user's profile and may record this first URL, fragment
    included. The token is per launch, so a recorded value is dead once the app
    exits.
    """
    return f"http://{HOST}:{port}/{query}#t={api_auth.LAUNCH_TOKEN}"


def _install_navigation_guard(
    port: int,
    *,
    is_windows: bool | None = None,
    install: Callable[..., bool] = nav_guard.install,
) -> bool:
    """Keep the main window and the call popup on the app origin (``nav_guard``).

    Windows only (pywebview's EdgeChromium backend); call before
    ``webview.start()``. Elsewhere logs ``nav_guard`` with ``installed=False``
    and ``reason="platform"``. Returns whether the guard is in place.
    """
    if is_windows is None:
        is_windows = platform.system() == "Windows"
    if not is_windows:
        logger.info("nav_guard", installed=False, reason="platform")
        return False
    return install(host=HOST, port=port)


def create_server_socket() -> tuple[int, socket.socket]:
    """Create a bound, listening server socket on a free port the system picks.

    The port differs between launches. Nothing depends on it: the app's state
    lives in the backend's app-state store, not in the page's localStorage. On
    Windows the socket is bound with SO_EXCLUSIVEADDRUSE (see _bind_option).

    Returns (port, socket) — bound AND listening, so no other socket can win the
    address between bind and uvicorn's start.
    """
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.setsockopt(socket.SOL_SOCKET, _bind_option(), 1)
        sock.bind((HOST, 0))
        sock.listen(128)
    except OSError:
        sock.close()
        logger.error("server_port_allocate_failed")
        raise  # startup cannot continue without a socket
    logger.info("server_port_allocated")
    return sock.getsockname()[1], sock


def wait_for_server(
    host: str,
    port: int,
    timeout: float = SERVER_STARTUP_TIMEOUT,
    *,
    stopped: Callable[[], bool] | None = None,
) -> bool:
    """Wait until SakaDesk's own backend answers on the port.

    Polls /health with a fresh nonce and accepts only a response carrying
    ``api_auth.health_proof(nonce)``, HMAC(launch token, "health:" + nonce):
    /health proves the ASGI app is loaded (no 404 flash on second launch), and
    the proof proves the answering process is this backend and not a squatter
    on the port (security audit 2026-11-13).
    Any answer that is not a valid proof (wrong or missing proof, non-JSON or
    non-object body, HTTP error status) logs ``server_identity_mismatch`` once and
    polling continues; connection refusals and timeouts retry silently. Returns
    False when ``timeout`` elapses, or as soon as ``stopped()`` is true (the
    server thread has ended, so nothing will ever answer).
    """
    nonce = secrets.token_urlsafe(24)
    expected = api_auth.health_proof(nonce)
    url = f"http://{host}:{port}/health?nonce={nonce}"
    warned = False
    start = time.time()
    while time.time() - start < timeout:
        if stopped is not None and stopped():
            return False
        answered = False  # something replied, but not with a valid proof
        try:
            with urllib.request.urlopen(url, timeout=1) as resp:
                answered = True
                body = json.loads(resp.read().decode("utf-8"))
                if resp.status == 200 and isinstance(body, dict):
                    if hmac.compare_digest(str(body.get("proof", "")), expected):
                        return True
        except urllib.error.HTTPError:
            answered = True  # an HTTP error status is an answer, not "not up yet"
        except ValueError:
            answered = True  # non-JSON / undecodable body
        except Exception:
            answered = False  # refused / timeout: retry silently
        if answered and not warned:
            logger.warning("server_identity_mismatch")
            warned = True
        time.sleep(0.1)
    return False


def build_server_config(asgi_app: Callable[..., Any]) -> uvicorn.Config:
    """uvicorn settings for the local backend.

    ``timeout_keep_alive`` is KEEP_ALIVE_TIMEOUT_S rather than uvicorn's
    5 s default: the browser always closes an idle connection before the
    server does, so the server never closes one the browser is reusing.
    ``timeout_graceful_shutdown`` is GRACEFUL_SHUTDOWN_TIMEOUT_S rather than
    no limit, so a long request cannot keep the shutdown hooks from running.
    ``log_config=None`` leaves out uvicorn's own handlers, which write to a
    stderr the packaged app does not have; its errors go to the app's log
    (``route_uvicorn_errors``). ``log_level`` keeps request lines out.
    """
    config = uvicorn.Config(
        asgi_app,
        log_config=None,
        log_level="error",
        timeout_keep_alive=KEEP_ALIVE_TIMEOUT_S,
        timeout_graceful_shutdown=GRACEFUL_SHUTDOWN_TIMEOUT_S,
    )
    route_uvicorn_errors()
    return config


def start_server(sock: socket.socket) -> None:
    """Start uvicorn with a pre-bound, listening socket.

    By passing our own pre-bound, already-listening socket (see
    create_server_socket), uvicorn serves on exactly the address we claimed.

    Returns when the server has ended. Never raises an ``Exception``: this is
    the server thread's target, where nothing would see it. A server that
    ended before it was ready logs ``server_start_failed``; one that failed
    later (while running or in the lifespan's shutdown) logs
    ``server_run_failed``. Both carry ``error_fields`` of the cause.
    """
    global _uvicorn_server
    recorder = LifespanErrorRecorder(app)
    started = False
    error: BaseException | None = None
    try:
        config = build_server_config(recorder)
        logger.info(
            "server_config",
            keep_alive_s=config.timeout_keep_alive,
            graceful_shutdown_s=config.timeout_graceful_shutdown,
        )
        server = _uvicorn_server = uvicorn.Server(config)
        try:
            server.run(sockets=[sock])
        finally:
            started = bool(server.started)
        error = recorder.error
    except Exception as e:
        error = e
    if not started:
        logger.error("server_start_failed", **error_fields(error))
    elif error is not None:
        logger.error("server_run_failed", **error_fields(error))


def _require_server(port: int, thread: threading.Thread) -> None:
    """Wait until the backend answers; raise ``RuntimeError`` when it does not.

    Gives up at once when ``thread`` (running ``start_server``, which logs the
    cause) has ended. ``server_wait_failed`` says which case it was:
    ``server_stopped`` or ``timeout``. The error text (the same for both) goes
    to ``crash.log``.
    """
    if wait_for_server(HOST, port, stopped=lambda: not thread.is_alive()):
        return
    reason = "timeout" if thread.is_alive() else "server_stopped"
    logger.error("server_wait_failed", reason=reason)
    raise RuntimeError(
        f"Server failed to start on port {port} within {SERVER_STARTUP_TIMEOUT}s"
    )


def _show_notice(
    name: str,
    text: str,
    *,
    close: str,
    action: tuple[str, Callable[[], Any]] | None = None,
    title: str = "SakaDesk",
) -> None:
    """Show ``text`` in a small native window until the user closes it.

    For moments without an app window. ``close`` labels the button that closes it;
    ``action`` is a second button, ``(label, callback)``, that leaves it open. By
    default the title is the app's, so a second launch finds this window and brings
    it forward; that is right only for the process that holds the instance mutex.
    Logs ``notice_shown`` or ``error_dialog_failed``, both with ``notice=name``.
    Never raises.
    """
    try:
        import tkinter as tk

        # One root window and no child window: closing it any way ends mainloop(),
        # so the process cannot stay behind invisibly (SD-AUX-02).
        root = tk.Tk()
        root.title(title)
        root.resizable(False, False)
        tk.Label(root, text=text, wraplength=420, justify=tk.LEFT).pack(
            padx=24, pady=(24, 16)
        )
        buttons = tk.Frame(root)
        buttons.pack(padx=24, pady=(0, 20), anchor=tk.E)
        tk.Button(buttons, text=close, command=root.destroy).pack(side=tk.RIGHT)
        if action is not None:
            label, run = action
            tk.Button(buttons, text=label, command=run).pack(side=tk.RIGHT, padx=(0, 8))
        logger.info("notice_shown", notice=name)
        root.mainloop()
    except Exception as e:
        logger.error("error_dialog_failed", notice=name, error_type=type(e).__name__)


def _open_logs_folder() -> None:
    """Open the log folder in the file manager (Windows only). Never raises."""
    start = getattr(os, "startfile", None)
    if start is None:
        logger.info("logs_folder_open_skipped", reason="platform")
        return
    try:
        start(str(get_logs_dir()))
        logger.info("logs_folder_opened")
    except Exception as e:
        logger.warning("logs_folder_open_failed", error_type=type(e).__name__)


def show_error_dialog() -> None:
    """Tell the user that SakaDesk had to stop, with a way to the log folder.

    Shows nothing of the error itself: ``record_crash`` has logged it. Never
    raises.
    """
    strings = _notice_strings()
    _show_notice(
        "crash",
        strings["crash"],
        close=strings["close"],
        action=(strings["open_logs"], _open_logs_folder),
    )


def _leave_without_webview2(
    stop_tray: Callable[[], None], server_thread: threading.Thread
) -> None:
    """Say that the WebView2 runtime is missing, then quit; does not return.

    pywebview would otherwise open its old MSHTML window, where the app's page
    stays blank. The second button opens Microsoft's download page in the
    default browser.
    """
    logger.error("start_stopped", reason="webview2_missing")
    _mark_quitting()
    desktop_bridge.set_call_popup_host(None)
    stop_tray()
    strings = _notice_strings()
    _show_notice(
        "webview2_missing",
        strings["webview2_missing"],
        close=strings["close"],
        action=(
            strings["webview2_get"],
            lambda: nav_guard.open_external(WEBVIEW2_URL),
        ),
    )
    _stop_server_and_exit(server_thread)


def _main_window_kwargs(
    saved: Optional[window_geometry.SavedPlacement], port: int, background: bool
) -> dict[str, Any]:
    """``webview.create_window`` arguments of the main window.

    On Windows the window is created at the LOGICAL first-open size with no
    position: WinForms DPI-scales ``create_window`` sizes, so the saved
    device-pixel bounds are applied in ``Form.Load`` by ``window_placement``
    (see ``window_geometry``). Elsewhere the saved bounds are passed as they
    are. ``min_size`` keeps the window at least ``window_geometry.MIN_LOGICAL``
    (960 x 640 CSS px) so no page collapses; pywebview's default minimum is
    200 x 100.
    """
    min_size = window_geometry.min_window_size()
    logger.info("window_min_size", width=min_size[0], height=min_size[1])
    width, height = window_geometry.first_open_size()
    x = y = None
    if saved is not None and platform.system() != "Windows":
        width, height, x, y = saved.width, saved.height, saved.x, saved.y
    return {
        "title": "SakaDesk",
        "url": _app_url(port),
        "width": width,
        "height": height,
        "x": x,
        "y": y,
        "resizable": True,
        "min_size": min_size,
        "background_color": "#F0F2F5",
        "hidden": background,
        # pywebview's default (False) injects an inline <style> the app CSP
        # (style-src 'self') refuses; index.css sets body user-select/cursor.
        "text_select": True,
    }


def _load_window_placement() -> Optional[window_geometry.SavedPlacement]:
    """The saved window placement from settings.json, or ``None``.

    Stored under the ``"window"`` key: the normal bounds in device pixels and
    ``maximized`` (see ``window_geometry.parse_saved_placement``). Migrates from
    the legacy ``window.json`` file on first run after upgrade.
    """
    settings_path = get_app_data_dir() / "settings.json"
    legacy_path = get_app_data_dir() / "window.json"

    # --- Try loading from settings.json ---
    data = None
    if settings_path.exists():
        try:
            # Locked, retried and last-good (settings_store.read_settings_file):
            # never a half-swapped file on Windows.
            settings = settings_store.read_settings_file(settings_path)
            data = settings.get("window") if isinstance(settings, dict) else None
        except Exception as e:
            logger.warning("window_geometry_read_failed", error_type=type(e).__name__)

    # --- Migrate from legacy window.json if no window key in settings ---
    # Copied as-is; parse_saved_placement rejects an absurd size and drops the
    # minimized position (SD-AUX-04); window_placement fits it to the monitors.
    if data is None and legacy_path.exists():
        try:
            data = json.loads(legacy_path.read_text(encoding="utf-8"))
            logger.info("Migrating window geometry from window.json to settings.json")
            # Keep window.json when settings.json was not written (it exists
            # but is unreadable), so a later launch can still migrate it.
            if _save_window_data_to_settings(data, settings_path):
                legacy_path.unlink(missing_ok=True)
            else:
                logger.info("window_migration_deferred", reason="settings_unwritten")
        except Exception as e:
            logger.warning("window_migration_failed", error_type=type(e).__name__)
            data = None

    return window_geometry.parse_saved_placement(data)


def _save_window_data_to_settings(window_data: dict, settings_path: Path) -> bool:
    """Write the window data dict into settings.json under the 'window' key.

    SD-AUX-03: goes through ``settings_store.update_raw_sync``, which writes
    atomically (tmp file + ``os.replace``) so a crash or force-close mid-write
    cannot leave a corrupt settings.json, and takes the same cross-thread lock
    as ``update_config`` / ``mark_tray_hint_shown`` so this GUI-thread save and
    a concurrent API settings update cannot overwrite each other. Returns
    whether the file was written: ``False`` when settings.json exists but is
    unreadable, which ``update_raw_sync`` leaves untouched rather than wipe.
    """
    return settings_store.update_raw_sync(settings_path, {"window": window_data})


def _save_window_geometry(data: dict) -> None:
    """Save the ``window`` dict (``window_geometry.to_saved_dict``) to settings.json."""
    try:
        if _save_window_data_to_settings(data, get_app_data_dir() / "settings.json"):
            logger.debug("Window geometry saved", geometry=data)
    except Exception as e:
        logger.warning("window_geometry_save_failed", error_type=type(e).__name__)


def _window_data_to_save(
    window: Any, placement: Optional[WindowPlacement]
) -> Optional[dict]:
    """The ``window`` dict to save on close, or ``None`` to keep the last one
    (the reason is logged where it is decided).

    ``placement`` (a ``window_placement.WindowPlacement``) gives the normal
    bounds and the maximized state. Without it (it could not attach, or not
    Windows) pywebview's ``window.x/y/width/height`` are saved as a normal
    window, except while minimized (the -32000 sentinel and a 160 x 28 size),
    which would overwrite a good placement with an unusable one
    (``window_geometry_save_skipped reason=minimized``).
    """
    if placement is not None:
        return placement.snapshot()
    x, y = int(window.x), int(window.y)
    if x <= -30000 or y <= -30000:
        logger.info("window_geometry_save_skipped", reason="minimized")
        return None
    rect = window_geometry.Rect(x, y, int(window.width), int(window.height))
    return window_geometry.to_saved_dict(rect, maximized=False)


def _load_backend() -> None:
    """Import the backend: configures logging and sets the module's ``app``.

    Called inside ``main``'s crash handler, so a backend that cannot be imported
    (a damaged install) reaches ``crash.log`` and the error dialog.
    """
    global app
    from backend.main import app as backend_app

    app = backend_app


def main() -> None:
    # First, so nothing that goes wrong from here on is lost.
    install_excepthooks(get_logs_dir)
    try:
        _load_backend()
        # Logging is set up now: a crash.log that could not be opened is tried
        # again and, if still not, logged where it is kept.
        install_excepthooks(get_logs_dir)

        # Packaged-app hardening (frozen Windows only): keep child processes from
        # flashing a console window, and pin the silent token-refresh to the
        # user's installed browser so it never downloads Chromium at runtime.
        # No-op in dev. See backend.services.desktop_runtime.
        harden_frozen_windows()

        # Hold a named mutex so the upgrade installer can wait for this process
        # to fully exit before replacing files it still has loaded. It also acts
        # as the single-instance guard (SD-AUX-01): a second launch focuses the
        # running window, or waits for a closing instance, BEFORE it can race
        # that instance for the data lock.
        if not _claim_instance():
            os._exit(0)

        # Bound and listening before uvicorn starts, on a fresh port each launch
        port, sock = create_server_socket()

        # Start API server with the pre-bound socket
        t = threading.Thread(target=start_server, args=(sock,))
        t.daemon = True
        t.start()

        # Wait for server to be ready before creating window
        _require_server(port, t)

        # Start Menu shortcut + AUMID so toast banners show (frozen only).
        _register_app_identity()

        # Keep the Windows autostart entry in step with the setting (frozen only).
        _reconcile_autostart()

        # Autostart launches with --background: start hidden in the tray.
        background = parse_background(sys.argv)
        logger.info(
            "app_start",
            background=background,
            frozen=bool(getattr(sys, "frozen", False)),
        )

        # Saved window placement (device pixels; on Windows applied in Form.Load
        # by window_placement, see window_geometry).
        saved_placement = _load_window_placement()
        logger.info(
            "Window geometry loaded",
            saved=saved_placement._asdict() if saved_placement else None,
        )

        # Create window
        # background_color matches app's bg-[#F0F2F5] to prevent white
        # showing through Windows 11 rounded corners
        window = webview.create_window(
            **_main_window_kwargs(saved_placement, port, background)
        )

        # Windows 11: recolour the native title bar to the app surface, on
        # ``shown``/``loaded`` (the window exists by then; pywebview runs
        # ``before_show`` handlers on a worker thread that races ``Show()``).
        # The handler stops after the first success and never raises.
        _title_bar = make_title_bar_handler(window)
        window.events.shown += _title_bar
        window.events.loaded += _title_bar

        # The form exists at before_show, whose handlers run in order on one
        # worker thread that pywebview does not wait for. window_placement
        # (first, as Form.Load may fire meanwhile; it catches up a missed
        # Load) restores the saved bounds and reads them back on close.
        # N-R4-1: numeric breadcrumbs of the form's size state (window_geometry
        # phase=...). Log only: nothing changes the window. Neither raises.
        placement_ref: dict[str, Any] = {}
        if platform.system() == "Windows":
            window.events.before_show += lambda: placement_ref.update(
                placement=attach_window_placement(window, saved_placement)
            )
            window.events.before_show += lambda: attach_window_diagnostics(window)
            # Interface zoom (Settings): applied after each page load and on
            # every save; queued on the GUI thread, never raises.
            window.events.loaded += make_ui_zoom_loader(
                window, settings_store.read_config_sync
            )
            desktop_bridge.set_ui_zoom_handler(
                lambda percent: apply_ui_zoom(window, percent)
            )
            # Full screen for the video player (WebView2 refuses the page's
            # own request); queued on the GUI thread, never raises.
            desktop_bridge.set_fullscreen_handler(
                lambda on: apply_fullscreen(window, on)
            )

        def save_geometry():
            data = _window_data_to_save(window, placement_ref.get("placement"))
            if data is None:
                return
            logger.info("Window closing", geometry=data)
            _save_window_geometry(data)

        # Toast click -> show, focus and open that chat (runs on a daemon thread
        # started by desktop_bridge; the click waits at most CLICK_TIMEOUT_S).
        desktop_bridge.set_open_chat_handler(
            make_open_chat_handler(window, _focus_window, is_quitting=lambda: _quitting)
        )
        # "Log in again" toast click -> show, focus and open that login dialog.
        desktop_bridge.set_open_login_handler(
            make_open_login_handler(
                window, _focus_window, is_quitting=lambda: _quitting
            )
        )
        # Memories toast click -> show, focus and open Memories at the route.
        desktop_bridge.set_open_memories_handler(
            make_open_memories_handler(
                window, _focus_window, is_quitting=lambda: _quitting
            )
        )

        show_window = make_open_window_handler(window, _focus_window)

        # Background call popup (Windows only): one hidden window, created after
        # the main window first loads and reused for every call.
        popup: CallPopupWindow | None = None
        if platform.system() == "Windows":
            popup = CallPopupWindow(
                main_window=window,
                url=_app_url(port, "?view=call-popup"),
                is_quitting=lambda: _quitting,
            )
            desktop_bridge.set_call_popup_host(popup)
            window.events.loaded += make_popup_preloader(
                popup.ensure, settings_store.read_config_sync
            )
            # Whatever closes the main window also closes the popup, so
            # webview.start() can return and the process (and its mutex) exits.
            window.events.closed += popup.destroy_on_main_closed

        tray: TrayController  # made below; the quit handler stops it

        def destroy_popup() -> None:
            if popup is not None:
                popup.destroy()

        on_quit = make_quit_handler(
            mark_quitting=_mark_quitting,
            stop_tray=lambda: tray.stop(),
            destroy_popup=destroy_popup,
            destroy_window=window.destroy,
        )

        # System tray: Open / Sync now / Quit, and the unread tooltip.
        tray = TrayController(
            strings=_tray_strings,
            on_open=show_window,
            on_sync_now=_request_tray_sync,
            on_quit=on_quit,
        )
        tray.start()
        # A screen without the menu quits through the same handler.
        app_control.register_quit(on_quit)
        # A toast's "open the window" request works with or without the tray.
        desktop_bridge.set_open_window_handler(show_window)
        if tray.available:
            desktop_bridge.set_tray_tooltip_handler(tray.set_tooltip)
            desktop_bridge.set_tray_alert_handler(tray.set_alert)
            tray.set_alert(bool(session_alert.needs_login_services()))
            request_initial_tooltip()

        # X hides to the tray (or quits: see make_closing_handler).
        window.events.closing += make_closing_handler(
            is_quitting=lambda: _quitting,
            tray_available=lambda: tray.available,
            get_settings=settings_store.read_config_sync,
            hide_fn=window.hide,
            reset_ui_state=lambda: set_ui_state(UiState(None, None, None, False)),
            notify_hint=_notify_tray_hint,
            save_geometry=save_geometry,
        )
        if tray.available:
            # Windows shutdown, logoff and installer closes must not be
            # cancelled by close-to-tray. Subscribed once pywebview's own
            # FormClosing handler exists, so it runs after it.
            guard = make_session_end_guard(
                mark_quitting=_mark_quitting, stop_tray=tray.stop
            )
            window.events.before_show += lambda: attach_session_end_guard(window, guard)

        def reveal_without_tray() -> None:
            # A hidden window with no tray icon could never be reopened.
            logger.warning("background_start_without_tray")
            window.show()

        # Both windows stay on the app origin; other web links open in the browser.
        _install_navigation_guard(port)
        # Hooks the same native backend: WebView2 version, scale, failed processes.
        if platform.system() == "Windows":
            watch_webview2(nav_guard._load_edgechrome)

        # Checked here, not earlier: asking pywebview loads its WinForms backend,
        # which must not happen before the window sizes above are measured.
        if platform.system() == "Windows" and nav_guard.webview2_missing():
            _leave_without_webview2(tray.stop, t)

        # Start native GUI loop
        # private_mode=False + storage_path: keep one WebView2 profile, in the app
        # data dir. App state is not in it: the page's origin (port) is new at each
        # launch, so that state lives in the backend's app-state store.
        webview.start(
            reveal_without_tray if background and not tray.available else None,
            private_mode=False,
            storage_path=str(get_app_data_dir() / "webview"),
        )

        # Cleanup AFTER webview closes but BEFORE process exits. The window may
        # have closed without Quit (no tray, close_to_tray off, unreadable
        # settings), so mark quitting now: a late toast click must not reach a
        # destroyed window. Only the closing handler, the toast-click handlers, the
        # call popup and the tray-hint guard read the flag.
        _mark_quitting()
        desktop_bridge.set_call_popup_host(None)
        tray.stop()
        _stop_server_and_exit(t)

    except Exception as e:
        # Normal log (type and code locations) and crash.log (full traceback)
        record_crash(e, traceback.format_exc(), get_logs_dir)

        # Show dialog
        show_error_dialog()

        # Kill child processes even on crash path — sys.exit() does NOT
        # terminate them, and os._exit() only kills the current process.
        _kill_children(multiprocessing.active_children())
        os._exit(1)


if __name__ == "__main__":
    main()
