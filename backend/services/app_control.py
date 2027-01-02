"""Quit the app on request of the page (a screen that has no menu).

``desktop.py`` registers the handler its tray Quit item runs, so there is one
quit sequence. Without the desktop window (a browser during development)
nothing is registered and a request is refused.
"""

import threading
from typing import Callable, Optional

import structlog

logger = structlog.get_logger(__name__)

_lock = threading.Lock()
_handler: Optional[Callable[[], None]] = None
_requested = False


def register_quit(handler: Callable[[], None]) -> None:
    """Set the callable that quits the app; it has not been requested yet."""
    global _handler, _requested
    with _lock:
        _handler = handler
        _requested = False


def request_quit() -> bool:
    """Run the registered quit handler on a worker thread, without waiting.

    False when nothing is registered (logs ``app_quit_unavailable``) or the
    thread cannot be started (logs ``app_quit_failed``). While a quit is
    requested, a later request is also True, starts nothing and logs
    ``app_quit_skipped`` (``reason="already_requested"``). A failure clears
    the request, so the next one tries again.
    """
    global _requested
    with _lock:
        handler = _handler
        repeated = _requested
        _requested = handler is not None
    if handler is None:
        logger.info("app_quit_unavailable", reason="no_handler")
        return False
    if repeated:
        logger.info("app_quit_skipped", reason="already_requested")
        return True
    try:
        threading.Thread(
            target=_run, args=(handler,), name="app-quit", daemon=True
        ).start()
    except Exception as e:
        _fail(e)
        return False
    return True


def _run(handler: Callable[[], None]) -> None:
    """Run ``handler``; a failure is handled by ``_fail``."""
    try:
        handler()
    except Exception as e:
        _fail(e)


def _fail(error: Exception) -> None:
    """Clear the request and log ``app_quit_failed`` (``error_type``)."""
    global _requested
    with _lock:
        _requested = False
    logger.warning("app_quit_failed", error_type=type(error).__name__)


def _reset_for_tests() -> None:
    """Forget the registered handler and any request."""
    global _handler, _requested
    with _lock:
        _handler = None
        _requested = False
