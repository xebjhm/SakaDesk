"""The one place the backend reads, saves and deletes a stored service session.

Every caller goes through :func:`load`, :func:`save`, :func:`delete` and
:func:`delete_confirmed` (``backend/tests/test_session_store_guard.py`` fails
on a direct use of the token manager's ``load_session`` / ``save_session`` /
``delete_session``, or of a ``_strict`` one, outside this module). The module
makes the app correct whatever the OS credential store returns right after a
save:

- **Serialised.** One process-wide :class:`threading.Lock` is held around each
  store call (a load, a save with its read-back, a delete). It is never held
  across an ``await``: :func:`load`, :func:`save`, :func:`delete` and
  :func:`delete_confirmed` are synchronous. Other users of the same credential
  store (the translation API key) take it through :func:`credential_lock`.
- **Off the event loop.** The lock and the store can both block, so a caller
  on the event loop never calls them there: it reads with :func:`aload` and
  runs a save or delete (with what must follow it) through
  :func:`finish_off_loop`, both in a worker thread. Callers already in a
  worker thread call the synchronous functions.
- **Remembers what this process saved.** After a save the module keeps its
  own deep copy of that session per service, with the time of the save. A
  delete, or a load that finds nothing stored, forgets it (but for an
  unwritten or an unconfirmed session, see below); a load that finds a newer
  session replaces it.
- **Tells "nothing stored" from "could not be read".** pysaka's
  ``load_session`` answers ``None`` for both, so after a ``None`` the strict
  read is asked why. A store that cannot be reached says nothing about the
  sign-in: ``credential_store_unavailable`` (warning), nothing is forgotten,
  and the remembered session is returned, or without one the error is raised.
  An entry that is there but damaged counts as no session:
  ``credential_store_unreadable`` (warning). Both are throttled like the
  write lines below (``count``). :func:`open_store` gives the same answer when
  pysaka's token manager cannot even be made:
  ``credential_store_not_opened`` (warning), one throttle for the whole store,
  and ``credential_store_opened_again`` (info) once it can be made again. That
  throttle has its own small lock, not the store lock.
- **Verifies after writing.** Inside the same lock hold the saved session is
  read back. A different access token logs ``credential_readback`` (warning)
  and the session is saved once more and read back again (``attempt`` 2,
  logged at info when it matches, at error when it still differs). When it
  still differs the remembered session is the truth for this run. A clean
  first read-back logs at debug. Only the first write of a save may raise,
  and only some logins' (see below; then nothing new is remembered); a
  failing retry write, or a failing write-back during a stale correction, is
  logged and the remembered session is kept and used. A session the store
  accepted, of which no read-back of its save showed the same token, is
  remembered as *unconfirmed*: nobody knows whether it was stored. It stays so
  until a :func:`load` reads the same token from the store
  (``credential_store_confirmed``, info: from then on it is a saved session
  like any other), a later save of that service (the write-back of a stale
  read is one) is read back as written, another stored session is adopted, or
  it is forgotten. A :func:`load` that finds nothing stored does not forget
  it: the store has not shown it since that save, so its saying nothing is
  not taken for a sign-out. The session stays remembered, a copy of it is
  returned and nothing is written (``credential_store_missing_kept``,
  warning, ``reason`` ``not_confirmed``, throttled like the write lines
  below, ``count``). The cost: a sign-out made by another program while the
  session is unconfirmed is not noticed during this run, and the next renewal
  of the kept session is saved like any other: once the store takes it, the
  store holds a sign-in again, over that sign-out. In every other case
  :func:`load` treats it like any other session saved here, and a
  :func:`delete` forgets it; :func:`not_stored_reason` reports it.
- **Keeps a renewed session the store refused.** The service has already
  replaced the old session, so a failing first write does not raise:
  ``credential_save_kept_in_memory`` (warning, throttled like the write lines
  below), and the new session is remembered as
  *unwritten*. Until a write of it succeeds, every :func:`load` that reads
  nothing, one of the tokens it replaced or an older one tries the write
  again and returns the remembered session. A read that raises returns it too
  (``credential_read_failed``). It lives in memory only: when the app quits
  before a write succeeded, that sign-in is gone. A :func:`delete` that
  leaves an entry in the store keeps it too: that entry is one it replaced.
  A ``login`` is kept like this only while the store cannot be reached at all;
  a store that can be read but refuses the write raises, so that the sign-in
  reports the failure. :func:`is_unwritten` says whether the session
  remembered for a service is unwritten.
- **Keeps a removed service removed.** After :func:`mark_removed` a save that
  is not a ``login`` is refused (``credential_save_refused``, info, ``reason``
  ``removed``), so a renewal that ends late cannot bring the sign-in back. A
  login that was stored lifts the mark, and so does a load that finds a
  session (another program signed in).
- **Quiet while a write keeps failing.** Each renewal and each stale read
  still tries the write (it is the only way the session gets stored), but
  ``credential_save_kept_in_memory``, ``credential_retry_write_failed``,
  ``credential_writeback_failed`` and
  ``credential_store_stale`` are each logged at most once per service and
  event per :data:`WRITE_FAILURE_LOG_INTERVAL_S` (``failures`` for the three
  write lines, ``count`` for the stale line: the occurrences since that
  event's last line, this one included). The first occurrence of each event
  is always logged, and so is the first write of that service's session
  that succeeds after failures: ``credential_write_recovered`` (info,
  ``failures``: how many came before), which also starts every event of
  that service afresh. No held-back stale read is lost from the log: when
  no stale read of the service follows within the interval, the first
  credential-store call of that service (a load, a save or a delete) after
  it ends with one ``credential_store_stale`` (warning, ``reason``
  ``held``, ``count``: the stale reads held back), and a recovery that
  starts the events afresh logs that line first. The held line does not
  restart the interval (the next stale read still gets its own line with
  its details), so the stale event writes at most two lines per interval.
  There is no timer. The interval runs on ``_clock`` (monotonic; tests
  replace it).
- **Corrects a stale read.** :func:`load` compares the read with the
  remembered session (see :func:`load`). A read whose expiry is earlier than
  the remembered one, or that is the token this process's last save replaced
  (whatever its expiry), is stale: ``credential_store_stale`` (warning,
  throttled as above), the remembered session is written back once and a
  copy of it is returned. Any
  other token that expires at the same time or later is adopted
  (``credential_store_adopted``): memory never shadows a newer store.
- **Returns copies.** A caller mutating the dict it got (pysaka's ``Client``
  updates its cookie dict in place) never changes what is remembered.

Breadcrumbs carry no secret: ``service``, ``attempt``, ``match``, expiry
timestamps (``saved_exp``, ``read_exp``, ``remembered_exp``),
``seconds_since_save`` (since this process saved the remembered session) or
``seconds_since_adopt`` (since it adopted a newer stored one instead),
``has_cookies``, ``reason``, ``error_type``, ``failures``, fingerprints
(``fp_saved``, ``fp_read``: the first 8 hex characters of SHA-256 over the
access token) and ``read_is``: ``previous`` (the token this process held for
that service before its last save), ``other_service`` (a token this process
saved for another service, or held for it before that save) or ``unknown``.
Never a token, a cookie or their length.

``tm`` is pysaka's ``TokenManager``; callers pass the one they got from
``get_token_manager()`` (``None`` asks for it here).
"""

from __future__ import annotations

import asyncio
import contextlib
import copy
import hashlib
import threading
import time
from dataclasses import dataclass
from typing import Any, Callable, Dict, Iterator, Optional, TypeVar, cast

import structlog
from pysaka import parse_jwt_expiry
from pysaka.credentials import CredentialStoreError, TokenManager, get_token_manager

logger = structlog.get_logger(__name__)

_T = TypeVar("_T")

_LOCK = threading.Lock()
"""Held around every credential-store call of the process (see module doc)."""

WRITE_FAILURE_LOG_INTERVAL_S = 600.0
"""At most one line per service and throttled event in this many seconds."""

_clock: Callable[[], float] = time.monotonic
"""The clock of the failed-write interval (tests replace it)."""


@dataclass
class _Throttle:
    unlogged: int  # occurrences since the event's last logged line
    logged_at: float  # _clock() of that line


# failed writes since the last successful write, per service
_write_failures: Dict[str, int] = {}
# per (service, event): when its last line was logged and what came since
_throttles: Dict[tuple[str, str], _Throttle] = {}

# The failed opens of the store (``open_store``); ``None``: none since the last
# success. Changed only under ``_OPEN_LOCK``, which is never held across
# ``get_manager()`` or a store call and is independent of ``_LOCK``, so
# ``open_store`` never waits for a store call another thread is making.
_OPEN_LOCK = threading.Lock()
_not_opened: Optional[_Throttle] = None


def _throttled(service: str, event: str) -> int | None:
    """Count one ``event`` of ``service``; the count to log, or ``None`` when a
    line of that event was logged less than :data:`WRITE_FAILURE_LOG_INTERVAL_S`
    ago (caller holds ``_LOCK``)."""
    now = _clock()
    entry = _throttles.get((service, event))
    if entry is None:
        entry = _Throttle(unlogged=0, logged_at=now)
        _throttles[(service, event)] = entry
        due = True
    else:
        due = now - entry.logged_at >= WRITE_FAILURE_LOG_INTERVAL_S
    entry.unlogged += 1
    if not due:
        return None
    count = entry.unlogged
    entry.unlogged = 0
    entry.logged_at = now
    return count


_STALE = "credential_store_stale"


def _log_held_stale(service: str, *, due_only: bool = True) -> None:
    """Log the stale reads of ``service`` held back since its last
    ``credential_store_stale`` detail line, as one line (``reason``
    ``held``), once that line is :data:`WRITE_FAILURE_LOG_INTERVAL_S` old, or
    at once when not ``due_only``. It zeroes the count and leaves the time of
    the detail line alone, so the next stale read still gets its own line
    (caller holds ``_LOCK``)."""
    entry = _throttles.get((service, _STALE))
    if entry is None or entry.unlogged == 0:
        return
    now = _clock()
    if due_only and now - entry.logged_at < WRITE_FAILURE_LOG_INTERVAL_S:
        return
    logger.warning(_STALE, service=service, reason="held", count=entry.unlogged)
    entry.unlogged = 0


@contextlib.contextmanager
def _ending_with_held_stale(service: str) -> Iterator[None]:
    """End a credential-store call of ``service`` with its due held-back stale
    line (:func:`_log_held_stale`), also when the call raises (caller holds
    ``_LOCK``)."""
    try:
        yield
    finally:
        _log_held_stale(service)


def _note_write_failed(event: str, service: str, error: Exception) -> None:
    """Count a failed write of ``service`` and log ``event`` when it is due
    (:func:`_throttled`; caller holds ``_LOCK``)."""
    _write_failures[service] = _write_failures.get(service, 0) + 1
    failures = _throttled(service, event)
    if failures is not None:
        logger.warning(
            event,
            service=service,
            error_type=type(error).__name__,
            failures=failures,
        )


def _note_write_ok(service: str) -> None:
    """End a failed-write streak of ``service`` with one line and start every
    throttled event of it afresh (caller holds ``_LOCK``)."""
    failures = _write_failures.pop(service, None)
    if failures is not None:
        logger.info("credential_write_recovered", service=service, failures=failures)
        _log_held_stale(service, due_only=False)
        for key in [k for k in _throttles if k[0] == service]:
            del _throttles[key]


@dataclass
class _Remembered:
    session: Dict[str, Any]
    saved_at: float  # time.monotonic() of the save, or of adopting a newer read
    adopted: bool = False  # True: remembered from a newer read, not saved here
    unwritten: bool = False  # True: the store refused it, only memory holds it
    # while unwritten: fingerprints of the tokens it replaced
    replaced: frozenset[str] = frozenset()
    # True: the store accepted it, and no read since that save showed it as written
    unconfirmed: bool = False


_remembered: Dict[str, _Remembered] = {}
# Services the user removed in this run (``mark_removed``).
_removed: set[str] = set()
# Fingerprint of the access token this process last held per service (read
# or saved), and the one it held before its last save. Fingerprints only:
# they feed ``read_is`` and are never logged as a map.
_held_fp: Dict[str, Optional[str]] = {}
_previous_fp: Dict[str, Optional[str]] = {}


def _fingerprint(token: Any) -> Optional[str]:
    if not isinstance(token, str) or not token:
        return None
    return hashlib.sha256(token.encode("utf-8")).hexdigest()[:8]


def _token(session: Any) -> Any:
    return session.get("access_token") if isinstance(session, dict) else None


def _expiry(token: Any) -> Optional[int]:
    if not isinstance(token, str) or not token:
        return None
    return parse_jwt_expiry(token)


def _copy(session: Any) -> Optional[Dict[str, Any]]:
    """A deep copy of a session dict; anything else is passed through unchanged."""
    return cast(
        Optional[Dict[str, Any]],
        copy.deepcopy(session) if isinstance(session, dict) else session,
    )


def _read_is(service: str, read_fp: Optional[str]) -> str:
    """Name what a differing read equals: ``previous``, ``other_service``, ``unknown``."""
    if read_fp is None:
        return "unknown"
    if read_fp == _previous_fp.get(service):
        return "previous"
    for other, entry in _remembered.items():
        if other != service and _fingerprint(_token(entry.session)) == read_fp:
            return "other_service"
    for other, prev in _previous_fp.items():
        if other != service and prev == read_fp:
            return "other_service"
    return "unknown"


def _note_held(service: str, session: Any) -> None:
    _held_fp[service] = _fingerprint(_token(session))


def _forget(service: str) -> None:
    _remembered.pop(service, None)
    _held_fp.pop(service, None)
    _previous_fp.pop(service, None)


def _keep_unwritten(service: str, session: Dict[str, Any]) -> None:
    """Remember a session the store refused to write (caller holds ``_LOCK``).

    The token held before it, and those an earlier unwritten session replaced,
    are kept as fingerprints: the store may still answer with any of them.
    """
    fp = _fingerprint(_token(session))
    entry = _remembered.get(service)
    replaced = set(entry.replaced) if entry is not None and entry.unwritten else set()
    held_before = _held_fp.get(service)
    if held_before != fp:
        _previous_fp[service] = held_before
        if held_before is not None:
            replaced.add(held_before)
    _remembered[service] = _Remembered(
        copy.deepcopy(session),
        time.monotonic(),
        unwritten=True,
        replaced=frozenset(replaced),
    )
    _held_fp[service] = fp


def _readback_locked(tm: TokenManager, service: str) -> Any:
    """One read-back after a save; a raising store reads back as nothing.

    The save itself succeeded, so a read-back error never fails it: it logs
    ``credential_readback_failed`` (``reason``: the error type) and counts as
    a mismatch.
    """
    try:
        return tm.load_session(service)
    except Exception as e:
        logger.warning(
            "credential_readback_failed",
            service=service,
            reason=type(e).__name__,
        )
        return None


def _save_verified_locked(
    tm: TokenManager, service: str, session: Dict[str, Any]
) -> None:
    """Save ``session``, remember it, read it back (and save once more on a mismatch).

    The caller holds ``_LOCK``. When the first write raises, the error
    propagates: nothing was stored and memory is unchanged (it is updated
    only after that write returned). When the retry write after a
    mismatched read-back raises, it logs ``credential_retry_write_failed``
    (warning, ``service``, ``error_type``, ``failures``; throttled, see the
    module doc) and returns normally. A read-back
    that still differs after the retry is logged at error level. In both
    cases the remembered session stays the truth for this run, and it is left
    unconfirmed: it is remembered as that from the first write on, until a
    read-back of this save shows the same token (after this call a
    :func:`load` that reads the same token ends it too).
    """
    token = session.get("access_token")
    saved_fp = _fingerprint(token)
    saved_exp = _expiry(token)

    def write() -> None:
        # ``access_token`` is typed str but pysaka stores None as given
        # (partial or cleared login credentials).
        tm.save_session(
            service,
            cast(str, token),
            session.get("refresh_token"),
            session.get("cookies"),
        )

    write()
    _note_write_ok(service)
    held_before = _held_fp.get(service)
    if held_before != saved_fp:
        _previous_fp[service] = held_before
    entry = _Remembered(copy.deepcopy(session), time.monotonic(), unconfirmed=True)
    _remembered[service] = entry
    _held_fp[service] = saved_fp

    for attempt in (1, 2):
        read = _readback_locked(tm, service)
        read_token = _token(read)
        match = read_token == token
        if match:
            entry.unconfirmed = False
        fields: Dict[str, Any] = {
            "service": service,
            "attempt": attempt,
            "match": match,
            "saved_exp": saved_exp,
            "fp_saved": saved_fp,
        }
        if not match:
            read_fp = _fingerprint(read_token)
            fields.update(
                read_exp=_expiry(read_token),
                fp_read=read_fp,
                has_cookies=bool(isinstance(read, dict) and read.get("cookies")),
                read_is=_read_is(service, read_fp),
            )
        if match and attempt == 1:
            logger.debug("credential_readback", **fields)
            return
        if match:
            logger.info("credential_readback", **fields)
            return
        if attempt == 1:
            logger.warning("credential_readback", **fields)
            try:
                write()
            except Exception as e:
                _note_write_failed("credential_retry_write_failed", service, e)
                return
            _note_write_ok(service)
        else:
            logger.error("credential_readback", **fields)


def save(
    service: str,
    access_token: Optional[str],
    refresh_token: Optional[str] = None,
    cookies: Optional[Dict[Any, Any]] = None,
    *,
    tm: Optional[TokenManager] = None,
    login: bool = False,
) -> None:
    """Save ``service``'s session, verify it by reading it back, remember it.

    Logs ``credential_readback`` (see the module doc). When the store's first
    write raises, the session is remembered and written later (see the module
    doc). With ``login`` (new credentials from a sign-in) while the store can be
    reached, or without an access token, that error is raised instead; then
    nothing new is remembered. The
    read-back and the retry write never raise (a failing retry logs
    ``credential_retry_write_failed`` and keeps the remembered session).
    Refused for a removed service unless ``login`` (see the module doc). Ends
    with the held-back stale line when one is due, also when it raises (see the
    module doc).
    """
    manager = tm if tm is not None else get_token_manager()
    session = {
        "access_token": access_token,
        "refresh_token": refresh_token,
        "cookies": copy.deepcopy(cookies),
    }
    with _LOCK, _ending_with_held_stale(service):
        if service in _removed and not login:
            logger.info("credential_save_refused", service=service, reason="removed")
            return
        try:
            _save_verified_locked(manager, service, session)
        except Exception as e:
            if not access_token or (login and _can_be_reached(manager, service)):
                raise
            _keep_unwritten(service, session)
            _note_write_failed("credential_save_kept_in_memory", service, e)
        _removed.discard(service)


class _UnreachableStore:
    """Stands in for a token manager that could not be made: nothing is read,
    and the strict calls and every write say ``unavailable``."""

    def __init__(self, error_type: str) -> None:
        self._error_type = error_type

    def load_session(self, group: str) -> None:
        return None

    def _refuse(self, *_args: Any, **_kwargs: Any) -> Any:
        raise CredentialStoreError("unavailable", self._error_type)

    save_session = delete_session = _refuse
    load_session_strict = delete_session_strict = _refuse


def _note_not_opened() -> Optional[int]:
    """Count one failed open; the count to log, or ``None`` when a
    ``credential_store_not_opened`` line was logged less than
    :data:`WRITE_FAILURE_LOG_INTERVAL_S` ago. Takes ``_OPEN_LOCK``."""
    global _not_opened
    with _OPEN_LOCK:
        now = _clock()
        entry = _not_opened
        if entry is None:
            entry = _not_opened = _Throttle(unlogged=0, logged_at=now)
            due = True
        else:
            due = now - entry.logged_at >= WRITE_FAILURE_LOG_INTERVAL_S
        entry.unlogged += 1
        if not due:
            return None
        count = entry.unlogged
        entry.unlogged = 0
        entry.logged_at = now
        return count


def _note_opened() -> None:
    """End a streak of failed opens with ``credential_store_opened_again``.

    Without one it returns without taking ``_OPEN_LOCK``."""
    global _not_opened
    if _not_opened is None:
        return
    with _OPEN_LOCK:
        entry, _not_opened = _not_opened, None
    if entry is not None:
        logger.info("credential_store_opened_again", count=entry.unlogged)


def open_store(get_manager: Callable[[], TokenManager]) -> TokenManager:
    """``get_manager()``, or a stand-in for a store that cannot be reached.

    pysaka tests the OS store when it makes its manager and raises when that
    fails, e.g. right after the PC started. The next call tries again. A
    failure logs ``credential_store_not_opened`` (warning, ``error_type``,
    ``count``: the failed opens since the last such line, this one included):
    the first one at once, later ones at most once per
    :data:`WRITE_FAILURE_LOG_INTERVAL_S`. The first success after a failure
    logs ``credential_store_opened_again`` (info, ``count``: the failed opens
    no line has reported, 0 when there are none), and the next failure is
    logged at once again. A success with no failure before it logs nothing
    and takes no lock. Otherwise only ``_OPEN_LOCK`` is taken, never
    ``_LOCK``: the bookkeeping never waits for a store call another thread is
    making, and a caller may hold ``_LOCK``. ``get_manager()`` itself can
    still block (pysaka's test of the OS store).
    """
    try:
        manager = get_manager()
    except Exception as e:
        error_type = type(e).__name__
        count = _note_not_opened()
        if count is not None:
            logger.warning(
                "credential_store_not_opened", error_type=error_type, count=count
            )
        return cast(TokenManager, _UnreachableStore(error_type))
    _note_opened()
    return manager


def _can_be_reached(manager: TokenManager, service: str) -> bool:
    """Whether the store answers a read, whatever it holds (caller holds ``_LOCK``)."""
    try:
        manager.load_session_strict(service)
    except CredentialStoreError as e:
        return e.reason != "unavailable"
    except Exception:
        return True  # not known to be out of reach: the write's error is raised
    return True


def _write_back(manager: TokenManager, service: str) -> Optional[Dict[str, Any]]:
    """Write the remembered session once more and return a copy of it; a
    failing write is logged only (caller holds ``_LOCK``)."""
    try:
        _save_verified_locked(
            manager, service, copy.deepcopy(_remembered[service].session)
        )
    except Exception as e:
        _note_write_failed("credential_writeback_failed", service, e)
    return _copy(_remembered[service].session)


def _note_not_read(service: str, error: CredentialStoreError) -> None:
    """Log why a stored session could not be read (caller holds ``_LOCK``)."""
    event = (
        "credential_store_unreadable"
        if error.reason == "unreadable"
        else "credential_store_unavailable"
    )
    count = _throttled(service, event)
    if count is not None:
        logger.warning(event, service=service, error_type=error.error_type, count=count)


def load(
    service: str, *, tm: Optional[TokenManager] = None
) -> Optional[Dict[str, Any]]:
    """Read ``service``'s stored session and correct a stale read.

    With nothing remembered, or the same access token as remembered, the read
    is returned. Reading the same token ends *unconfirmed* for the remembered
    session: the store has shown it (``credential_store_confirmed``, info,
    ``service``). Otherwise:

    - nothing is stored, or the entry is damaged: ``None``, the remembered
      session is forgotten and never written back
      (``credential_store_missing``, info). Not so for an unwritten session
      (the store refused it, so it says nothing about it): the write is tried
      again and a copy of it is returned. Nor for an unconfirmed session (no
      read since its save showed it, see the module doc): it stays remembered
      and a copy of it is returned, without another write
      (``credential_store_missing_kept``, warning, ``reason``
      ``not_confirmed``, ``count``; throttled, see the module doc). So a
      sign-out made by another program while the session is unconfirmed is
      not noticed during this run (the whole cost: see the module doc);
    - the store cannot be reached: a copy of the remembered session is
      returned and stays remembered;
    - the read is the token this process's last save replaced (``read_is``
      ``previous``), or one an unwritten session replaced: it is stale
      whatever its expiry and is corrected like an earlier-expiring read
      (below);
    - an expiry on either side does not parse: no correction, the read is
      returned (``credential_store_differs``, debug, ``reason``
      ``unparseable_expiry``);
    - the read expires earlier than the remembered session: the read is stale
      (``credential_store_stale``, warning, ``count``; throttled, see the
      module doc); the remembered session is written
      back once (with its read-back) and a copy of it is returned. A write-back
      that raises logs ``credential_writeback_failed`` (warning, ``service``,
      ``error_type``, ``failures``; throttled, see the module doc) and the
      remembered copy is still returned;
    - any other token that expires at the same time or later (another
      program renewed it): the read is returned and remembered instead
      (``credential_store_adopted``, info).

    Always returns a copy. Raises ``CredentialStoreError`` when the store cannot
    be reached and nothing is remembered: the caller must not take that for
    signed out. Any other error raised by the store's read propagates
    and changes nothing remembered; with an unwritten session it is logged
    (``credential_read_failed``) and a copy of that session is returned. Like
    :func:`save` and :func:`delete` it ends with the held-back stale line when
    one is due (see the module doc).
    """
    manager = tm if tm is not None else get_token_manager()
    with _LOCK, _ending_with_held_stale(service):
        entry = _remembered.get(service)
        try:
            read = manager.load_session(service)
        except Exception as e:
            if entry is None or not entry.unwritten:
                raise
            logger.warning(
                "credential_read_failed", service=service, error_type=type(e).__name__
            )
            return _copy(entry.session)
        if not read and (entry is None or not entry.unwritten):
            # ``load_session`` first: it also moves an entry of the old layout.
            try:
                answer = manager.load_session_strict(service)
            except CredentialStoreError as e:
                _note_not_read(service, e)
                if e.reason != "unreadable":
                    if entry is None:
                        raise
                    return _copy(entry.session)
            else:
                if isinstance(answer, dict):  # the first read only failed in passing
                    read = answer
        if read:
            _removed.discard(service)
        if entry is None:
            _note_held(service, read)
            return _copy(read)
        remembered_token = _token(entry.session)
        read_token = _token(read)
        if read and read_token == remembered_token:
            if entry.unconfirmed:
                # The store shows it now: a saved session like any other from here.
                entry.unconfirmed = False
                logger.info("credential_store_confirmed", service=service)
            return _copy(read)
        since = round(time.monotonic() - entry.saved_at, 3)
        since_key = "seconds_since_adopt" if entry.adopted else "seconds_since_save"
        remembered_exp = _expiry(remembered_token)
        if not read and entry.unwritten:
            return _write_back(manager, service)
        if not read and entry.unconfirmed:
            # No read since its save showed this session: silence is no sign-out.
            count = _throttled(service, "credential_store_missing_kept")
            if count is not None:
                logger.warning(
                    "credential_store_missing_kept",
                    service=service,
                    reason="not_confirmed",
                    count=count,
                )
            return _copy(entry.session)
        if not read:
            logger.info(
                "credential_store_missing",
                service=service,
                remembered_exp=remembered_exp,
                **{since_key: since},
            )
            _forget(service)
            return None
        read_fp = _fingerprint(read_token)
        read_exp = _expiry(read_token)
        fields: Dict[str, Any] = {
            "service": service,
            "read_exp": read_exp,
            "remembered_exp": remembered_exp,
            since_key: since,
            "fp_saved": _fingerprint(remembered_token),
            "fp_read": read_fp,
            "has_cookies": bool(isinstance(read, dict) and read.get("cookies")),
        }
        read_is = _read_is(service, read_fp)
        replaced = read_is == "previous" or read_fp in entry.replaced
        if not replaced and (read_exp is None or remembered_exp is None):
            logger.debug(
                "credential_store_differs", reason="unparseable_expiry", **fields
            )
            _note_held(service, read)
            return _copy(read)
        if replaced or (
            read_exp is not None
            and remembered_exp is not None
            and read_exp < remembered_exp
        ):
            count = _throttled(service, _STALE)
            if count is not None:
                logger.warning(_STALE, read_is=read_is, count=count, **fields)
            return _write_back(manager, service)
        logger.info("credential_store_adopted", **fields)
        _remembered[service] = _Remembered(
            copy.deepcopy(read), time.monotonic(), adopted=True
        )
        _note_held(service, read)
        return _copy(read)


def delete(service: str, *, tm: Optional[TokenManager] = None) -> None:
    """Delete ``service``'s stored session and forget what was remembered for it.

    Raises what the store's delete raises; the remembered session is
    forgotten either way, except one that only memory holds while the store
    still has an entry or cannot be read (``credential_delete_kept``, warning):
    that entry is one the session replaced, so nothing may fall back to it.
    Ends with the held-back stale line when one is due (see the module doc).
    """
    manager = tm if tm is not None else get_token_manager()
    with _LOCK, _ending_with_held_stale(service):
        try:
            manager.delete_session(service)
        finally:
            entry = _remembered.get(service)
            if (
                entry is not None
                and entry.unwritten
                and _still_stored(manager, service)
            ):
                logger.warning("credential_delete_kept", service=service)
            else:
                _forget(service)


def delete_confirmed(service: str, *, tm: Optional[TokenManager] = None) -> None:
    """Delete ``service``'s stored session; returning means nothing is stored.

    Raises ``CredentialStoreError`` when the entry is still there (``reason``
    ``not_deleted``) or that could not be confirmed (``unavailable``,
    ``unreadable``). Then what is remembered stays as it was; otherwise it is
    forgotten. Ends with the held-back stale line when one is due (see the
    module doc).
    """
    manager = tm if tm is not None else get_token_manager()
    with _LOCK, _ending_with_held_stale(service):
        manager.delete_session_strict(service)  # True or False: gone either way
        _forget(service)


def _still_stored(manager: TokenManager, service: str) -> bool:
    """Whether the store holds an entry, or cannot say (caller holds ``_LOCK``)."""
    try:
        return bool(manager.load_session_strict(service))
    except Exception:
        return True


def mark_removed(service: str) -> None:
    """Refuse every save of ``service`` until the next login (see the module doc)."""
    with _LOCK:
        _removed.add(service)


def is_unwritten(service: str) -> bool:
    """Whether the session remembered for ``service`` is unwritten.

    Unwritten means the store refused its save (see the module doc) and no
    write has succeeded since: it stays so until a save or a write-back
    succeeds, another stored session is adopted instead (see :func:`load`) or
    it is forgotten. False when nothing is remembered. Reads memory only,
    never the store, but takes the store lock: a caller on the event loop
    runs it in a worker thread.
    """
    with _LOCK:
        entry = _remembered.get(service)
        return entry is not None and entry.unwritten


def not_stored_reason(service: str) -> Optional[str]:
    """Why no session of ``service`` counts as stored; ``None`` when one does.

    ``not_held``: nothing is remembered for it, so nothing is known to be
    stored. For a caller that asks right after it saved a sign-in
    (``login``), the session was forgotten in between: by a delete, or by a
    :func:`load` that found nothing stored for a session the store had shown
    back. The other answers are about the session that is remembered.
    ``not_written``: it is unwritten (:func:`is_unwritten`).
    ``not_confirmed``: the store accepted its save, but no read since showed
    the same token: no read-back of that save (the retry write may have
    raised) and no later :func:`load`. So whether it was stored is not known.
    ``None``: the store showed it (a read-back of its save, or a later
    :func:`load` that read the same token), or it was read from the store
    (adopted). A :func:`load` that finds nothing stored does not end
    ``not_confirmed``; one that reads the same token does, and so does a later
    save of the service that is read back as written (a renewal, or the
    write-back of a stale read). Reads memory only, never the store, but takes
    the store lock: a caller on the event loop runs it in a worker thread.
    """
    with _LOCK:
        entry = _remembered.get(service)
        if entry is None:
            return "not_held"
        if entry.unwritten:
            return "not_written"
        return "not_confirmed" if entry.unconfirmed else None


async def aload(
    service: str, *, tm: Optional[TokenManager] = None
) -> Optional[Dict[str, Any]]:
    """:func:`load` in a worker thread, for callers on the event loop."""
    return await asyncio.to_thread(load, service, tm=tm)


async def finish_off_loop(
    fn: Callable[..., _T], *args: Any, error_survives_cancel: bool = False
) -> _T:
    """Run the blocking ``fn(*args)`` (a save or delete and what must follow
    it) in a worker thread, for callers on the event loop.

    A store write cannot be taken back once started, so a cancellation of
    the caller waits for ``fn`` to finish, then propagates; a further
    cancellation during that wait does not end it, so the caller never
    returns while ``fn``'s future is pending. What ``fn`` raises propagates.
    When the caller is cancelled and ``fn`` raises (before or after the
    cancellation arrives), the cancellation propagates by default and the
    error of ``fn`` is retrieved and logged, its type only
    (``credential_off_loop_failed``, warning, ``error_type``,
    ``reason=caller_cancelled``); with ``error_survives_cancel`` the error
    of ``fn`` propagates instead (the renewal's save: its caller logs a
    failed save rather than a cancel).
    """
    job = asyncio.ensure_future(asyncio.to_thread(fn, *args))
    try:
        return await asyncio.shield(job)
    except asyncio.CancelledError:
        while not job.done():
            # shielded: a second cancellation must not cancel the job itself
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await asyncio.shield(job)
        error = None if job.cancelled() else job.exception()  # retrieved
        if error is not None:
            if error_survives_cancel:
                raise error
            logger.warning(
                "credential_off_loop_failed",
                error_type=type(error).__name__,
                reason="caller_cancelled",
            )
        raise


@contextlib.contextmanager
def credential_lock() -> Iterator[None]:
    """Hold the store lock around another credential-store call (never across an ``await``)."""
    with _LOCK:
        yield


def _reset_for_tests() -> None:
    """Forget everything remembered (test isolation)."""
    global _not_opened
    with _OPEN_LOCK:
        _not_opened = None
    with _LOCK:
        _remembered.clear()
        _removed.clear()
        _held_fp.clear()
        _previous_fp.clear()
        _write_failures.clear()
        _throttles.clear()
