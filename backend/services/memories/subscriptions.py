"""Archive of the subscription starts per member group.

Stored at ``<service_data_dir>/memories/subscriptions.json`` as
``{"groups": {"<gid>": {"earliest_start": "YYYY-MM-DD", "last_checked":
"YYYY-MM-DD", "inactive_seen": "YYYY-MM-DD", "streaks": [{"start",
"seen_from", "seen_to", "start_observed"}]}}}`` (all dates ``YYYY-MM-DD``;
``start_observed`` is written ``true`` or left out).
The API only reports the *current* streak start, so the earliest value ever
seen is kept: a later streak (after a lapse) never moves it forward.
``streaks`` records every streak the app saw *while the server reported the
subscription active*: ``start`` is the streak start the API reported,
``seen_from`` / ``seen_to`` the first and last day the app saw it so. The
API keeps answering with the old streak's start after a subscription ended,
so a sighting is recorded only for a group whose ``server_groups``
``is_active`` is explicitly ``True`` (``subscription_state.active_states``).
``inactive_seen`` is the latest day a check found the group explicitly not
active (``is_active`` ``False``; an unknown state records nothing). The last
entry is *closed* when ``inactive_seen`` is later than its ``seen_to``: the
app saw the subscription stop after it, so it is never extended again. An
active sighting on day ``D`` with the API's start ``S``:

- last entry open and ``S <= start``: its ``seen_to`` becomes ``D``;
- last entry open and ``S > start``: a new entry with ``start = S``;
- no entry, or the last one closed: a new entry whose ``start`` is ``S``
  when ``S`` is later than ``inactive_seen`` (or the group was never seen
  inactive), else ``D`` (the API's start is the old streak's). Such an entry
  is stored with ``start_observed: true``: its ``start`` is only the first day
  the app saw the group active again, not a start the service reported. It
  keeps the mark while it is extended; an entry opened with a real API start
  has none (absent means false, so old files read as before). A marked start
  still proves ``[start, seen_to]`` and still bounds the recorded rule, but
  ``recap_period.build_period`` never hands it to the evidence rule. A
  stored ``start_observed`` that is not a boolean (a damaged file) reads as
  ``true``, the side that can never claim a break, and ``false`` reads as
  absent. The readers repair it on every load and the file keeps the stored
  value: a write copies an entry as stored and touches only the last one,
  so the readers' rule is the one place that decides it, and the damaged
  value stays in the file for diagnosis.

So ``[start, seen_to]`` of an entry holds no day the app saw not active, and
proves the days subscribed. Files written before ``streaks`` existed have
none, files without ``inactive_seen`` count as never seen inactive; both are
upgraded on the next check, with no migration. A malformed ``inactive_seen``
is treated as absent (``subscription_inactive_seen_dropped``) and not
written back.

The history cannot be fetched again, so a failed read never erases it: an
``OSError`` skips the update without writing, a corrupt file (not UTF-8, not
JSON or a wrong shape) is kept as ``subscriptions.corrupt.json`` before a
fresh file is started, and every write goes through a flushed and fsynced
temporary file. For the readers an ``OSError`` reads as no groups and is
reported with the value (:func:`read_groups`), so each consumer counts it
where its own read health lives (:data:`UNREADABLE`) and nothing built from
it is stored; :func:`load_subscription_starts` counts it in the view build
running (``facts.note_failed_read``). A missing file is no failed read: it
reads as no groups. A failed read logs ``subscription_starts_unreadable``
(warning) each time, except inside :func:`read_warning_scope`: there only
the scope's first failed read warns and the others are counted in one debug
``subscription_starts_unreadable_repeats`` (``count``) when the scope ends.
A scope is opened around each Memories HTTP request (a router dependency in
``backend.api.memories``), each notify tick
(``notify_scheduler.MemoriesNotifyScheduler.tick``) and each face-feed pass
of one service (``faces.feed.feed_service``).
Logs carry codes, counts and exception class names only.
"""

import asyncio
import contextlib
import contextvars
import json
import threading
import os
import tempfile
from collections.abc import Iterator, Mapping
from datetime import date
from pathlib import Path
from typing import Any, TypedDict

import structlog

from pysaka import RateLimitedError, RefreshFailedError, SessionExpiredError

logger = structlog.get_logger(__name__)

_FILE_NAME = "subscriptions.json"
# the failed-read code a reader's OSError is counted with
UNREADABLE = "subscriptions_unreadable"


def _path(service_data_dir: Path) -> Path:
    return service_data_dir / "memories" / _FILE_NAME


def file_stat(service_data_dir: Path) -> str:
    """``size:mtime_ns`` of ``subscriptions.json``, ``-`` when it cannot be stat'ed.

    Blocking. Every cache hash over what this file holds folds it in (the
    recap, the binder, the memoir header, the personal poster). A missing
    file is the quiet ``-``; any other ``OSError`` gives ``-`` too and logs
    ``recap.stat_failed`` (``error_type``), the line of the recap's own
    cache-key stats (``recap._stat``), whichever cache asked.
    """
    try:
        st = _path(service_data_dir).stat()
    except FileNotFoundError:
        return "-"
    except OSError as e:
        logger.warning("recap.stat_failed", error_type=type(e).__name__)
        return "-"
    return f"{st.st_size}:{st.st_mtime_ns}"


_CORRUPT_NAME = "subscriptions.corrupt.json"
_corrupt_logged = False  # readers log a corrupt file once per process


class _WarnScope:
    """Failed reads seen in one :func:`read_warning_scope` (shared by the
    worker threads the scope's tasks start)."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.warned = False
        self.repeats = 0


_warn_scope: contextvars.ContextVar[_WarnScope | None] = contextvars.ContextVar(
    "subscriptions_warn_scope", default=None
)


@contextlib.contextmanager
def read_warning_scope() -> Iterator[None]:
    """Warn about an unreadable file once in this context.

    Opened around a Memories request, a notify tick and a face-feed pass (see
    the module docstring).

    Tasks and ``asyncio.to_thread`` calls started inside share it. A scope
    closed from another context cannot reset its token: that is a debug
    ``subscriptions_warn_scope_reset_skipped``. On exit
    the suppressed failed reads are logged as one debug
    ``subscription_starts_unreadable_repeats`` (``count``), if any.
    """
    scope = _WarnScope()
    token = _warn_scope.set(scope)
    try:
        yield
    finally:
        try:
            _warn_scope.reset(token)
        except ValueError:  # closed from another context (shutdown)
            logger.debug("subscriptions_warn_scope_reset_skipped")
        if scope.repeats:
            logger.debug("subscription_starts_unreadable_repeats", count=scope.repeats)


def _first_failure_in_scope() -> bool:
    """Whether this failed read should warn (always outside a scope)."""
    scope = _warn_scope.get()
    if scope is None:
        return True
    with scope.lock:
        if scope.warned:
            scope.repeats += 1
            return False
        scope.warned = True
        return True


class _Unreadable(Exception):
    """The file exists but could not be read (an ``OSError``)."""


class _Corrupt(Exception):
    """The file is not UTF-8, holds no JSON or not ``{"groups": {...}}``."""


def _read_strict(path: Path) -> dict[str, Any]:
    """The stored groups; ``{}`` when the file is missing.

    Raises ``_Unreadable`` on an ``OSError`` and ``_Corrupt`` on bytes that
    are not UTF-8, unreadable JSON or a wrong top-level shape (the cause is
    chained).
    """
    try:
        raw = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return {}
    except OSError as e:
        raise _Unreadable from e
    except UnicodeDecodeError as e:
        raise _Corrupt from e
    try:
        data = json.loads(raw)
    except ValueError as e:
        raise _Corrupt from e
    groups = data.get("groups") if isinstance(data, dict) else None
    if not isinstance(groups, dict):
        raise _Corrupt
    return groups


def _cause(e: Exception) -> str:
    return type(e.__cause__).__name__ if e.__cause__ is not None else "shape"


def _read_groups(path: Path) -> tuple[dict[str, Any], bool]:
    """The stored groups for the readers and whether the read failed.

    ``({}, True)`` on an ``OSError`` (logged as the module docstring says:
    once per :func:`read_warning_scope`), ``({}, False)`` for a
    missing or corrupt file (a corrupt one is logged once per process); the
    file is never moved.
    """
    global _corrupt_logged
    try:
        return _read_strict(path), False
    except _Unreadable as e:
        if _first_failure_in_scope():
            logger.warning(
                "subscription_starts_unreadable",
                reason="os_error",
                error_type=_cause(e),
            )
        return {}, True
    except _Corrupt as e:
        if not _corrupt_logged:
            _corrupt_logged = True
            logger.warning(
                "subscription_starts_corrupt",
                action="read_as_empty",
                error_type=_cause(e),
            )
    return {}, False


def read_groups(service_data_dir: Path) -> tuple[dict[str, Any], bool]:
    """One read of the file: ``(groups, unreadable)`` (:func:`_read_groups`).

    Blocking. ``unreadable`` is ``True`` only for an ``OSError`` other than a
    missing file; the caller counts it (:data:`UNREADABLE`).
    """
    return _read_groups(_path(service_data_dir))


def _note_in_build(unreadable: bool) -> None:
    """Count a failed read in the view build running, if any (:data:`UNREADABLE`)."""
    if unreadable:
        # facts imports index, which imports this module: imported here
        from backend.services.memories import facts

        facts.note_failed_read(UNREADABLE)


def _write_atomic(path: Path, payload: dict) -> None:
    """Write ``payload`` to a temporary file, flush and fsync it, then replace."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".subscriptions.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def _groups_for_update(path: Path) -> dict[str, Any] | None:
    """The stored groups before an update, or ``None`` when nothing may be written.

    Missing file: ``{}``. An ``OSError`` on read: ``None`` (the history the
    API cannot give back must not be overwritten). A corrupt file is moved
    aside to ``subscriptions.corrupt.json`` (replacing an older one) and the
    update starts fresh; ``None`` when it cannot be moved.
    """
    try:
        return _read_strict(path)
    except _Unreadable as e:
        logger.warning(
            "subscription_starts_unreadable",
            reason="os_error",
            action="not_written",
            error_type=_cause(e),
        )
        return None
    except _Corrupt as e:
        cause = _cause(e)
    try:
        os.replace(path, path.with_name(_CORRUPT_NAME))
    except OSError as e:
        logger.warning(
            "subscription_starts_corrupt",
            action="move_failed",
            error_type=type(e).__name__,
        )
        return None
    logger.warning(
        "subscription_starts_corrupt", action="moved_aside", error_type=cause
    )
    return {}


def starts_of(groups: Mapping[str, Any]) -> dict[str, str]:
    """``{group_id: earliest_start}`` of the groups :func:`read_groups` gave."""
    out: dict[str, str] = {}
    for gid, entry in groups.items():
        start = entry.get("earliest_start") if isinstance(entry, dict) else None
        if isinstance(start, str):
            out[str(gid)] = start
    return out


def load_subscription_starts(service_data_dir: Path) -> dict[str, str]:
    """Return ``{group_id: earliest_start}`` for every archived group.

    An ``OSError`` reads as ``{}`` and counts in the view build running.
    """
    groups, unreadable = read_groups(service_data_dir)
    _note_in_build(unreadable)
    return starts_of(groups)


class _StreakDates(TypedDict):
    start: str
    seen_from: str
    seen_to: str


class StreakRow(_StreakDates, total=False):
    """A loaded streak entry: three ``YYYY-MM-DD`` dates, and
    ``start_observed: True`` only when the start is observed (never ``False``)."""

    start_observed: bool


def _valid_streak(raw: Any) -> StreakRow | None:
    """A well-formed ``{start, seen_from, seen_to}`` entry, else ``None``.

    ``start_observed: True`` is kept when the entry holds any value for it
    but ``False`` (:func:`_observed`); ``False`` reads as absent.
    """
    if not isinstance(raw, dict):
        return None
    dates: list[str] = []
    for key in ("start", "seen_from", "seen_to"):
        value = raw.get(key)
        if not isinstance(value, str):
            return None
        try:
            dates.append(date.fromisoformat(value).isoformat())
        except ValueError:
            return None
    out = StreakRow(start=dates[0], seen_from=dates[1], seen_to=dates[2])
    if _observed(raw):
        out["start_observed"] = True
    return out


def _observed(raw: dict[str, Any]) -> bool:
    """Whether the entry's start is only observed (``start_observed``).

    ``True`` for ``True`` and for a present value that is not a boolean (a
    damaged flag, :func:`_damaged_flag`): such a start is never read as one
    the service reported, so it can never be evidence of a break. ``False``
    for ``False`` and when absent.
    """
    return "start_observed" in raw and raw["start_observed"] is not False


def _damaged_flag(raw: Any) -> bool:
    """True for an entry whose ``start_observed`` is present and not a boolean."""
    return (
        isinstance(raw, dict)
        and "start_observed" in raw
        and not isinstance(raw["start_observed"], bool)
    )


def _stored_streaks(entry: Any, group_id: str) -> list[Any]:
    """The stored ``streaks`` list; a value that is not a list is logged and dropped."""
    if not isinstance(entry, dict) or "streaks" not in entry:
        return []
    streaks = entry["streaks"]
    if isinstance(streaks, list):
        return list(streaks)
    logger.warning(
        "subscription_streaks_dropped", group_id=group_id, reason="not_a_list"
    )
    return []


def streaks_of(groups: Mapping[str, Any]) -> dict[str, list[StreakRow]]:
    """Return ``{group_id: [{start, seen_from, seen_to[, start_observed]}, ...]}`` by start.

    ``groups`` is what :func:`read_groups` gave; malformed entries are dropped
    (one ``subscription_streaks_dropped`` event per group, with the count) and
    groups left without a valid entry are omitted. Dates are normalised to
    ``YYYY-MM-DD``. A ``start_observed`` that is present but not a boolean
    reads as ``True`` (one ``subscription_start_observed_repaired`` warning
    per group and load, ``reason=not_a_boolean``, with the count); the file
    keeps the stored value (see the module docstring).
    """
    out: dict[str, list[StreakRow]] = {}
    for gid, entry in groups.items():
        stored = _stored_streaks(entry, str(gid))
        rows = [r for r in map(_valid_streak, stored) if r]
        damaged = sum(1 for r in stored if _damaged_flag(r) and _valid_streak(r))
        if damaged:
            logger.warning(
                "subscription_start_observed_repaired",
                group_id=str(gid),
                reason="not_a_boolean",
                count=damaged,
            )
        if len(rows) != len(stored):
            logger.warning(
                "subscription_streaks_dropped",
                group_id=str(gid),
                reason="malformed",
                count=len(stored) - len(rows),
            )
        if rows:
            out[str(gid)] = sorted(rows, key=lambda r: r["start"])
    return out


def _stored_inactive(entry: Any, group_id: str) -> str | None:
    """The stored ``inactive_seen`` day; a malformed value is logged and dropped."""
    if not isinstance(entry, dict) or "inactive_seen" not in entry:
        return None
    raw = entry["inactive_seen"]
    if isinstance(raw, str):
        try:
            return date.fromisoformat(raw).isoformat()
        except ValueError:
            pass
    logger.warning(
        "subscription_inactive_seen_dropped", group_id=group_id, reason="malformed"
    )
    return None


def _sighting(
    streaks: list[Any], start: str, today_s: str, inactive: str | None, gid: int
) -> bool:
    """Record an active sighting of ``start`` on ``today_s`` (the module rules).

    Returns True when a new entry was appended.
    """
    last = streaks[-1] if streaks else None
    last_start = _valid_day(last.get("start")) if isinstance(last, dict) else None
    if isinstance(last, dict) and last_start is not None:
        seen_to = _valid_day(last.get("seen_to"))
        # an unreadable seen_to cannot show the entry ran past the lapse
        closed = inactive is not None and (seen_to is None or inactive > seen_to)
        if not closed and start <= last_start:
            repaired = {**last, "seen_to": today_s}
            if _valid_streak(repaired) is None:
                logger.info("subscription_streak_repaired", group_id=gid)
                repaired["seen_from"] = today_s
            streaks[-1] = repaired
            return False
        if not closed:
            streaks.append({"start": start, "seen_from": today_s, "seen_to": today_s})
            return True
    if inactive is None or start > inactive:
        streaks.append({"start": start, "seen_from": today_s, "seen_to": today_s})
    else:  # the API's start is the old streak's: only the day itself is known
        streaks.append(
            {
                "start": today_s,
                "seen_from": today_s,
                "seen_to": today_s,
                "start_observed": True,
            }
        )
    return True


def _valid_day(raw: Any) -> str | None:
    if not isinstance(raw, str):
        return None
    try:
        return date.fromisoformat(raw).isoformat()
    except ValueError:
        return None


def _parse_start(streak: Any) -> str | None:
    if not isinstance(streak, dict):
        return None
    raw = streak.get("current_start_at_date")
    if not isinstance(raw, str):
        return None
    try:
        return date.fromisoformat(raw).isoformat()
    except ValueError:
        return None


async def archive_subscription_starts(
    client: Any,
    session: Any,
    group_ids: list[int],
    service_data_dir: Path,
    *,
    active: Mapping[str, bool],
    today: date,
) -> int:
    """Record the earliest subscription start and the streak sightings per group.

    Returns the number of groups checked. ``active`` is the server's stated
    subscription state per group id (``subscription_state.active_states`` of
    the metadata the sync has just saved). When the API answers with a streak
    start for a group whose state is ``True``, the sighting extends the
    group's last open ``streaks`` entry or opens a new one (the module
    docstring's rules). For a group stated not active, or with no stated
    state, no sighting is recorded (one ``subscription_sighting_skipped``,
    ``group_id``, reason ``not_active`` / ``unknown``): its ``earliest_start``
    and ``last_checked`` are still recorded, its streaks carried over
    unchanged. A group stated not active gets ``inactive_seen = today`` on
    every path that marks it checked (which closes its last entry). The
    stored ``streaks`` and ``inactive_seen`` are carried over on every path.

    One attempt per group per ``today``: ``last_checked`` is recorded for
    successes, per-group failures and empty answers alike. Never raises:

    - ``RateLimitedError`` stops the loop (logged); the groups not reached
      keep their old ``last_checked`` and are retried on a later sync.
    - Auth errors (``SessionExpiredError`` / ``RefreshFailedError``) also stop
      the loop and are logged only: the sync surfaces auth failures elsewhere,
      and this best-effort step must not abort it.
    - Any other per-group failure is logged and that group is marked checked.

    The stored file is read first (``_groups_for_update``): when it cannot
    be read, nothing is asked or written and 0 is returned; a corrupt file is
    moved aside and the history starts fresh. The read (with its move aside)
    and the final write each run in one ``asyncio.to_thread`` call, off the
    event loop.
    """
    path = _path(service_data_dir)
    read = await asyncio.to_thread(_groups_for_update, path)
    if read is None:
        return 0
    groups = read
    today_s = today.isoformat()
    checked = updated = skipped = failed = streaks_added = 0

    def mark(key: str, earliest: Any, streaks: list[Any], inactive: str | None) -> None:
        new: dict[str, Any] = {"last_checked": today_s}
        if isinstance(earliest, str):
            new["earliest_start"] = earliest
        if active.get(key) is False:  # the server states it not active today
            inactive = today_s
        if inactive is not None:
            new["inactive_seen"] = inactive
        if streaks:
            new["streaks"] = streaks
        groups[key] = new

    for gid in group_ids:
        key = str(gid)
        entry = groups.get(key)
        if isinstance(entry, dict) and entry.get("last_checked") == today_s:
            skipped += 1
            continue
        previous = entry.get("earliest_start") if isinstance(entry, dict) else None
        streaks = _stored_streaks(entry, key)
        inactive = _stored_inactive(entry, key)
        try:
            streak = await client.get_subscription_streak(session, gid)
        except RateLimitedError:
            logger.warning(
                "subscription_start_stopped", reason="rate_limited", group_id=gid
            )
            break
        except (SessionExpiredError, RefreshFailedError) as e:
            logger.warning(
                "subscription_start_stopped",
                reason="auth",
                group_id=gid,
                error_type=type(e).__name__,
            )
            break
        except Exception as e:
            checked += 1
            failed += 1
            logger.warning(
                "subscription_start_failed",
                group_id=gid,
                error_type=type(e).__name__,
            )
            mark(key, previous, streaks, inactive)
            continue
        checked += 1
        start = _parse_start(streak)
        if start is None:
            logger.info("subscription_start_missing", group_id=gid)
            mark(key, previous, streaks, inactive)
            continue
        earliest = min(start, previous) if isinstance(previous, str) else start
        if earliest != previous:
            updated += 1
        state = active.get(key)
        if state is not True:
            # Only a stated active subscription proves the day.
            logger.info(
                "subscription_sighting_skipped",
                group_id=gid,
                reason="unknown" if state is None else "not_active",
            )
            mark(key, earliest, streaks, inactive)
            continue
        if _sighting(streaks, start, today_s, inactive, gid):
            streaks_added += 1
        mark(key, earliest, streaks, inactive)

    if skipped:
        logger.info("subscription_start_skipped", reason="checked_today", count=skipped)
    if checked:
        try:
            await asyncio.to_thread(_write_atomic, path, {"groups": groups})
        except OSError as e:
            logger.warning(
                "subscription_starts_write_failed", error_type=type(e).__name__
            )
            return checked
    logger.info(
        "subscription_starts_archived",
        checked=checked,
        updated=updated,
        failed=failed,
        streaks_added=streaks_added,
    )
    return checked
