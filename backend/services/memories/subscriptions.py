"""Archive of the subscription starts per member group.

Stored at ``<service_data_dir>/memories/subscriptions.json`` as
``{"groups": {"<gid>": {"earliest_start": "YYYY-MM-DD", "last_checked":
"YYYY-MM-DD", "streaks": [{"start", "seen_from", "seen_to"}]}}}`` (all dates
``YYYY-MM-DD``).
The API only reports the *current* streak start, so the earliest value ever
seen is kept: a later streak (after a lapse) never moves it forward.
``streaks`` records every streak the app saw *while the server reported the
subscription active*: ``start`` is the streak start the API reported,
``seen_from`` / ``seen_to`` the first and last day the app saw it so. A new
``start`` opens a new entry. The API keeps answering with the old streak's
start after a subscription ended, so a sighting is recorded only for a group
whose ``server_groups`` ``is_active`` is explicitly ``True``
(``subscription_state.active_states``); then ``[start, seen_to]`` proves the
days subscribed. Files written before ``streaks`` existed have none; they are
upgraded on the next sighting.

The history cannot be fetched again, so a failed read never erases it: an
``OSError`` skips the update without writing, a corrupt file (not UTF-8, not
JSON or a wrong shape) is kept as ``subscriptions.corrupt.json`` before a
fresh file is started, and every write goes through a flushed and fsynced
temporary file. Logs carry codes,
counts and exception class names only.
"""

import asyncio
import json
import os
import tempfile
from collections.abc import Mapping
from datetime import date
from pathlib import Path
from typing import Any

import structlog

from pysaka import RateLimitedError, RefreshFailedError, SessionExpiredError

logger = structlog.get_logger(__name__)

_FILE_NAME = "subscriptions.json"


def _path(service_data_dir: Path) -> Path:
    return service_data_dir / "memories" / _FILE_NAME


_CORRUPT_NAME = "subscriptions.corrupt.json"
_corrupt_logged = False  # readers log a corrupt file once per process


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


def _read_groups(path: Path) -> dict[str, Any]:
    """The stored groups for the readers: ``{}`` on any failure, never moved.

    An ``OSError`` is logged each time; a corrupt file once per process.
    """
    global _corrupt_logged
    try:
        return _read_strict(path)
    except _Unreadable as e:
        logger.warning(
            "subscription_starts_unreadable", reason="os_error", error_type=_cause(e)
        )
    except _Corrupt as e:
        if not _corrupt_logged:
            _corrupt_logged = True
            logger.warning(
                "subscription_starts_corrupt",
                action="read_as_empty",
                error_type=_cause(e),
            )
    return {}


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


def load_subscription_starts(service_data_dir: Path) -> dict[str, str]:
    """Return ``{group_id: earliest_start}`` for every archived group."""
    out: dict[str, str] = {}
    for gid, entry in _read_groups(_path(service_data_dir)).items():
        start = entry.get("earliest_start") if isinstance(entry, dict) else None
        if isinstance(start, str):
            out[str(gid)] = start
    return out


def _valid_streak(raw: Any) -> dict[str, str] | None:
    """A well-formed ``{start, seen_from, seen_to}`` entry, else ``None``."""
    if not isinstance(raw, dict):
        return None
    out: dict[str, str] = {}
    for key in ("start", "seen_from", "seen_to"):
        value = raw.get(key)
        if not isinstance(value, str):
            return None
        try:
            out[key] = date.fromisoformat(value).isoformat()
        except ValueError:
            return None
    return out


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


def load_streaks(service_data_dir: Path) -> dict[str, list[dict[str, str]]]:
    """Return ``{group_id: [{start, seen_from, seen_to}, ...]}`` sorted by start.

    A missing or unreadable file gives ``{}``; malformed entries are dropped
    (one ``subscription_streaks_dropped`` event per group, with the count) and
    groups left without a valid entry are omitted. Dates are normalised to
    ``YYYY-MM-DD``.
    """
    out: dict[str, list[dict[str, str]]] = {}
    for gid, entry in _read_groups(_path(service_data_dir)).items():
        stored = _stored_streaks(entry, str(gid))
        rows = [r for r in map(_valid_streak, stored) if r]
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
    start for a group whose state is ``True``, the group's last ``streaks``
    entry with that ``start`` gets ``seen_to = today``; otherwise a new entry
    is appended. For a group stated not active, or with no stated state, no
    sighting is recorded (one ``subscription_sighting_skipped``, ``group_id``,
    reason ``not_active`` / ``unknown``): its ``earliest_start`` and
    ``last_checked`` are still recorded, its streaks carried over unchanged.
    The stored ``streaks`` are carried over on every path.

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

    def mark(key: str, earliest: Any, streaks: list[Any]) -> None:
        new: dict[str, Any] = {"last_checked": today_s}
        if isinstance(earliest, str):
            new["earliest_start"] = earliest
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
            mark(key, previous, streaks)
            continue
        checked += 1
        start = _parse_start(streak)
        if start is None:
            logger.info("subscription_start_missing", group_id=gid)
            mark(key, previous, streaks)
            continue
        earliest = min(start, previous) if isinstance(previous, str) else start
        if earliest != previous:
            updated += 1
        state = active.get(key)
        if state is not True:
            # Only a stated active subscription proves the day. Unreleased dev
            # builds may have written one such false sighting; no release did.
            logger.info(
                "subscription_sighting_skipped",
                group_id=gid,
                reason="unknown" if state is None else "not_active",
            )
            mark(key, earliest, streaks)
            continue
        last = streaks[-1] if streaks else None
        if isinstance(last, dict) and last.get("start") == start:
            repaired = {**last, "seen_to": today_s}
            if _valid_streak(repaired) is None:
                logger.info("subscription_streak_repaired", group_id=gid)
                repaired["seen_from"] = today_s
            streaks[-1] = repaired
        else:
            streaks.append({"start": start, "seen_from": today_s, "seen_to": today_s})
            streaks_added += 1
        mark(key, earliest, streaks)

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
