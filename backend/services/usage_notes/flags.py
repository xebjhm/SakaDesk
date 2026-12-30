"""What happened this week, noted in memory from anywhere in the app.

:func:`use`, :func:`problem` and :func:`sync_completed` never raise and never touch the
disk: they add to a small set that :func:`drain` writes in a worker thread, woken through
the listener the scheduler sets. While the notes are off, or without a receiver address,
a call ends after one or two comparisons. What is noted after the scheduler has stopped
is lost with the process.

``store`` tells this module through :func:`store_says` what its file holds. Until its
first read, and while the file cannot be opened, that is not known: flags then wait in
memory and are dropped if the notes turn out to be off.

Imports no other service at load time, so any module can call it.
"""

from __future__ import annotations

import threading
from collections.abc import Callable, Collection
from datetime import date, datetime, timezone
from typing import Optional

import structlog

from backend.services import usage_notes
from backend.services.usage_notes.schema import week_of

logger = structlog.get_logger(__name__)

Flag = tuple[str, str, str]
"""``(week, "features" | "problems", value)``."""

_lock = threading.Lock()
# Held for a whole drain, so that a second one ends after the first.
_drain_lock = threading.Lock()
# Counts how often the notes were found or turned off. A flag noted before that must not
# be written after they are turned on again.
_offs = 0
_waiting: set[Flag] = set()
_sync_day: Optional[date] = None
_listener: Optional[Callable[[], None]] = None

# What the file held at its last read or write; ``None``: not known.
_on: Optional[bool] = None
_noted: Collection[Flag] = frozenset()
_wants_sync_day: Optional[bool] = None


def use(feature: str) -> None:
    """A feature was used."""
    _note("features", feature)


def problem(code: str) -> None:
    """A problem happened."""
    _note("problems", code)


def sync_completed() -> None:
    """A sync completed: its day is kept, once, for the invitation (also while off)."""
    global _sync_day
    if usage_notes.RECEIVER_URL is None or _wants_sync_day is False:
        return
    with _lock:
        if _sync_day is not None:
            return
        _sync_day = datetime.now(timezone.utc).date()
    _wake()


def _note(field: str, value: str) -> None:
    if usage_notes.RECEIVER_URL is None or _on is False:
        return
    flag = (week_of(datetime.now(timezone.utc)), field, value)
    if flag in _noted:
        return
    with _lock:
        if _on is False or flag in _waiting:
            return
        _waiting.add(flag)
    _wake()


def _wake() -> None:
    listener = _listener
    if listener is None:
        return
    try:
        listener()
    except Exception as e:  # e.g. its event loop has closed
        logger.debug("usage_flags_wake_failed", error_type=type(e).__name__)


def set_listener(listener: Optional[Callable[[], None]]) -> None:
    """Who is told, from the calling thread, that something waits for :func:`drain`."""
    global _listener
    _listener = listener


def store_says(
    on: Optional[bool], noted: Collection[Flag], wants_sync_day: Optional[bool]
) -> None:
    """Called by ``store`` after each read and write of its file; ``None``: not known.

    Off drops the flags that wait.
    """
    global _on, _noted, _wants_sync_day, _offs
    with _lock:
        _on, _noted, _wants_sync_day = on, noted, wants_sync_day
        if on is False:
            _waiting.clear()
            _offs += 1


def drop() -> None:
    """Forget the flags not written yet: the user has just turned the notes off."""
    global _offs
    with _lock:
        _waiting.clear()
        _offs += 1


def drain() -> None:
    """Write what waits. Blocking; never raises.

    What could not be written waits for the next call. A flag is dropped when the notes
    are off or were turned off since, when the file is damaged, which counts as off, and
    in a run that records nothing.
    """
    with _drain_lock:
        _drain()


def _drain() -> None:
    global _sync_day
    with _lock:
        flags, day, offs = set(_waiting), _sync_day, _offs
        _waiting.clear()
        _sync_day = None
    if usage_notes.RECEIVER_URL is None or not (flags or day):
        return
    from backend.services.usage_notes import note

    try:
        if not note.may_record():
            store_says(on=False, noted=frozenset(), wants_sync_day=False)
            return
        note.keep_flags(flags, day, lambda: _offs == offs)
    except Exception as e:
        with _lock:
            if _offs == offs:
                _waiting.update(flags)
            _sync_day = _sync_day or day
        logger.warning("usage_flags_not_written", error_type=type(e).__name__)


def reset_for_tests() -> None:
    """Test-only: forget everything this module holds."""
    global _sync_day, _listener, _on, _noted, _wants_sync_day
    with _lock:
        _waiting.clear()
        _sync_day = None
    _listener = None
    _on, _noted, _wants_sync_day = None, frozenset(), None
