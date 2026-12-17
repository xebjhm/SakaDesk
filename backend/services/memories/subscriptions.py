"""Archive of the subscription starts per member group.

Stored at ``<service_data_dir>/memories/subscriptions.json`` as
``{"groups": {"<gid>": {"earliest_start": "YYYY-MM-DD", "last_checked":
"YYYY-MM-DD", "streaks": [{"start", "seen_from", "seen_to"}]}}}`` (all dates
``YYYY-MM-DD``).
The API only reports the *current* streak start, so the earliest value ever
seen is kept: a later streak (after a lapse) never moves it forward.
``streaks`` records every streak the app saw: ``start`` is the streak start the
API reported, ``seen_from`` / ``seen_to`` the first and last day the app saw
it. A new ``start`` opens a new entry. Files written before ``streaks``
existed have none; they are upgraded on the next sighting.
"""

import json
import os
import tempfile
from datetime import date
from pathlib import Path
from typing import Any

import structlog

from pysaka import RateLimitedError, RefreshFailedError, SessionExpiredError

logger = structlog.get_logger(__name__)

_FILE_NAME = "subscriptions.json"


def _path(service_data_dir: Path) -> Path:
    return service_data_dir / "memories" / _FILE_NAME


def _read_groups(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        groups = data["groups"]
    except FileNotFoundError:
        return {}
    except (OSError, ValueError, KeyError, TypeError) as e:
        logger.warning("subscription_starts_unreadable", error_type=type(e).__name__)
        return {}
    return groups if isinstance(groups, dict) else {}


def _write_atomic(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".subscriptions.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False)
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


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
    today: date,
) -> int:
    """Record the earliest subscription start and the streak sightings per group.

    Returns the number of groups checked. When the API answers with a streak
    start, the group's last ``streaks`` entry with that ``start`` gets
    ``seen_to = today``; otherwise a new entry is appended. The stored
    ``streaks`` are carried over on every path.

    One attempt per group per ``today``: ``last_checked`` is recorded for
    successes, per-group failures and empty answers alike. Never raises:

    - ``RateLimitedError`` stops the loop (logged); the groups not reached
      keep their old ``last_checked`` and are retried on a later sync.
    - Auth errors (``SessionExpiredError`` / ``RefreshFailedError``) also stop
      the loop and are logged only: the sync surfaces auth failures elsewhere,
      and this best-effort step must not abort it.
    - Any other per-group failure is logged and that group is marked checked.
    """
    path = _path(service_data_dir)
    groups = _read_groups(path)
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
            _write_atomic(path, {"groups": groups})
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
