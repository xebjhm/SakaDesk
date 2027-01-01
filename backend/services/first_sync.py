"""Whether a service's first sync is complete: the marker and the status.

The marker lives in ``<output_dir>/<service display name>/sync_metadata.json``,
so it belongs to the archive, not to the app settings. This module alone
decides the status of a service.

Two settings keys, neither with a default (absent means "never decided"):
``GATE_KEY`` (1 once installs that synced before the marker existed have been
recognised, at a start-up or at the first folder save) and ``ROOT_SEEN_KEY``
(the output folder a sync has used, or whose archive was recognised).
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import Mapping
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal, Optional

import structlog

from backend.services.path_resolver import output_dir_value
from backend.services.platform import get_default_output_dir
from backend.services.settings_store import load_config, update_config
from backend.services.service_utils import (
    atomic_write_json,
    get_all_services,
    get_service_display_name,
)

logger = structlog.get_logger(__name__)

FirstSyncStatus = Literal["complete", "pending", "unknown", "folder_missing"]

MARKER_KEY = "first_sync_completed_at"
# Rooms the latest unfinished first sync left out: {"gids": [int], "runs": int}.
LEFT_OUT_KEY = "first_sync_left_out"
# How many rooms the latest full run left out, once the marker is set.
OPENED_WITH_KEY = "first_sync_left_out_rooms"

# Settings keys (see the module docstring).
GATE_KEY = "first_sync_gate"
ROOT_SEEN_KEY = "output_root_seen"

_METADATA_FILE = "sync_metadata.json"
_STATE_FILE = "sync_state.json"
# Runs in a row with the same rooms left out after which the marker is set.
_RUNS_BEFORE_OPENING = 2


def _service_file(output_dir: Path, service: str, name: str) -> Path:
    return output_dir / get_service_display_name(service) / name


def _read_object(path: Path, service: str) -> tuple[Optional[dict[str, Any]], bool]:
    """``(data, readable)`` of a JSON object file.

    ``(None, True)`` when there is no file. ``(None, False)``, with one
    ``first_sync_metadata_unreadable``, when it cannot be read or is not a JSON
    object.
    """
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            raise ValueError("not_an_object")
    except (FileNotFoundError, NotADirectoryError):
        return None, True
    except (OSError, ValueError, RecursionError) as e:
        logger.warning(
            "first_sync_metadata_unreadable",
            service=service,
            error_type=type(e).__name__,
        )
        return None, False
    return data, True


def _is_marked(metadata: dict[str, Any]) -> bool:
    value = metadata.get(MARKER_KEY)
    return isinstance(value, str) and bool(value)


def _folder_gone(output_dir: Path, root_seen: Optional[str]) -> bool:
    """True when a sync has used ``output_dir`` before and it is gone. Blocking."""
    if root_seen != str(output_dir):
        return False
    try:
        return not output_dir.exists()
    except OSError:
        return True


def service_status(
    output_dir: Path, service: str, *, root_seen: Optional[str]
) -> FirstSyncStatus:
    """The first-sync status of ``service`` in ``output_dir``.

    ``root_seen`` is the output folder a sync has used before: when it is this
    folder and the folder is gone, the answer is ``folder_missing``. Blocking.
    """
    if _folder_gone(output_dir, root_seen):
        return "folder_missing"
    path = _service_file(output_dir, service, _METADATA_FILE)
    metadata, readable = _read_object(path, service)
    if not readable:
        return "unknown"
    if metadata is not None and _is_marked(metadata):
        return "complete"
    return "pending"


def left_out_rooms(output_dir: Path, service: str) -> int:
    """How many rooms the latest full run left out, for a service with the marker.

    0 when none or unknown. Blocking.
    """
    path = _service_file(output_dir, service, _METADATA_FILE)
    metadata, _ = _read_object(path, service)
    count = (metadata or {}).get(OPENED_WITH_KEY)
    return count if type(count) is int and count > 0 else 0


def record_run(
    metadata: dict[str, Any],
    left_out_gids: set[int],
    now_iso: str,
    *,
    service: Optional[str] = None,
) -> bool:
    """Note a run that went through all phases; True when the marker is set after it.

    Edits ``metadata`` in place. With no room left out the marker is set (an
    earlier value is kept). With rooms left out and no marker yet, the marker is
    set once a second run in a row leaves out no room the run before did not.
    With the marker set, ``OPENED_WITH_KEY`` holds how many rooms this run left
    out (absent when none); the marker is never unset.
    ``service`` only names the service in the log lines.
    """
    if not left_out_gids:
        metadata.pop(LEFT_OUT_KEY, None)
        metadata.pop(OPENED_WITH_KEY, None)
        if not _is_marked(metadata):
            metadata[MARKER_KEY] = now_iso
            logger.info("first_sync_marked", service=service, left_out_rooms=0)
        return True
    if _is_marked(metadata):
        metadata[OPENED_WITH_KEY] = len(left_out_gids)
        logger.info(
            "first_sync_left_out_after_marked",
            service=service,
            rooms=len(left_out_gids),
        )
        return True

    runs = 1
    previous = metadata.get(LEFT_OUT_KEY)
    if isinstance(previous, dict):
        gids, count = previous.get("gids"), previous.get("runs")
        if (
            isinstance(gids, list)
            and type(count) is int
            and all(gid in gids for gid in left_out_gids)
        ):
            runs = count + 1
    metadata[LEFT_OUT_KEY] = {"gids": sorted(left_out_gids), "runs": runs}
    logger.info(
        "first_sync_left_out_run",
        service=service,
        rooms=len(left_out_gids),
        runs=runs,
    )
    if runs < _RUNS_BEFORE_OPENING:
        return False
    metadata[MARKER_KEY] = now_iso
    metadata[OPENED_WITH_KEY] = len(left_out_gids)
    logger.info("first_sync_marked", service=service, left_out_rooms=len(left_out_gids))
    return True


def _has_scanned_room(state: dict[str, Any]) -> bool:
    return any(
        key.startswith("room_")
        and isinstance(entry, dict)
        and bool(entry.get("history_scanned_at"))
        for key, entry in state.items()
    )


def _stamp_service(output_dir: Path, service: str, now_iso: str) -> Optional[bool]:
    """Write the marker for a service that synced before it existed.

    True if written, False if there is nothing to write, None if a file could
    not be read or the marker could not be written.
    """
    path = _service_file(output_dir, service, _METADATA_FILE)
    metadata, readable = _read_object(path, service)
    if not readable:
        return None
    if metadata is not None and _is_marked(metadata):
        return False
    synced = metadata is not None and bool(
        metadata.get("last_sync") or metadata.get("last_partial_sync")
    )
    if not synced:
        state_path = _service_file(output_dir, service, _STATE_FILE)
        state, readable = _read_object(state_path, service)
        if not readable:
            return None
        if state is None or not _has_scanned_room(state):
            return False
    if metadata is None:
        # The sync expects "groups" in every metadata file it reads.
        metadata = {"groups": {}}
    metadata[MARKER_KEY] = now_iso
    try:
        atomic_write_json(path, metadata)
    except (OSError, ValueError) as e:
        logger.warning(
            "first_sync_stamp_failed",
            service=service,
            error_type=type(e).__name__,
        )
        return None
    return True


def stamp_existing(output_dir: Path, now_iso: str) -> tuple[list[str], list[str]]:
    """Mark the services under ``output_dir`` that synced before the marker existed.

    A service counts when its metadata records a sync (``last_sync`` or
    ``last_partial_sync``) or its ``sync_state.json`` records a scanned room.
    Returns ``(stamped, skipped)``: the services stamped now, and those skipped
    because a file that exists could not be read or the marker could not be
    written. A service already marked, or with no sign of a sync, is in neither.
    Blocking.
    """
    stamped: list[str] = []
    skipped: list[str] = []
    for service in get_all_services():
        written = _stamp_service(output_dir, service, now_iso)
        if written is None:
            skipped.append(service)
        elif written:
            stamped.append(service)
    logger.info("first_sync_existing_stamped", services=len(stamped))
    return stamped, skipped


def _output_dir(config: Mapping[str, Any]) -> Path:
    return output_dir_value(config.get("output_dir"), get_default_output_dir())


def _is_reachable(output_dir: Path) -> bool:
    try:
        return output_dir.is_dir()
    except OSError:
        return False


async def archive_folder_missing(config: Mapping[str, Any]) -> bool:
    """True when ``config`` is configured and its output folder, used before, is gone.

    No sync may start then: it would make the folder again, empty. Touches the
    disk only once a folder has been recorded.
    """
    root_seen = config.get(ROOT_SEEN_KEY)
    if not config.get("is_configured") or not root_seen:
        return False
    return await asyncio.to_thread(_folder_gone, _output_dir(config), root_seen)


async def record_root_seen(output_dir: Path, seen: Optional[str]) -> None:
    """Save ``output_dir`` as the folder a sync has used, unless ``seen`` is it.

    A save that fails logs ``output_root_seen_not_saved`` and never raises: the
    sync that asked goes on.
    """
    if seen == str(output_dir):
        return
    try:
        await update_config(
            lambda config: config.update({ROOT_SEEN_KEY: str(output_dir)})
        )
    except Exception as e:
        logger.warning("output_root_seen_not_saved", error_type=type(e).__name__)
        return
    logger.info("output_root_seen_saved")


async def recognise_existing_installs() -> str:
    """Once per install: mark the services that synced before the marker existed.

    Returns and logs (``first_sync_gate_migration``, ``outcome``) one of:
    ``already`` (``GATE_KEY`` present), ``fresh`` (not configured; nothing is
    written, :func:`recognise_first_setup` does it at the first folder save), ``deferred`` (the output
    folder cannot be reached, or a service was skipped: the key is not written
    and the next start tries again; ``skipped`` counts the services) or
    ``stamped`` (``GATE_KEY`` and ``ROOT_SEEN_KEY`` are saved in one write).
    """
    config = await load_config()
    if GATE_KEY in config:
        return _migration_outcome("already")
    if not config.get("is_configured"):
        return _migration_outcome("fresh")
    output_dir = _output_dir(config)
    if not await asyncio.to_thread(_is_reachable, output_dir):
        return _migration_outcome("deferred")
    skipped = await _stamp_then_mark(output_dir, reachable=True)
    if skipped:
        return _migration_outcome("deferred", skipped=skipped)
    return _migration_outcome("stamped")


async def recognise_first_setup(config: Mapping[str, Any]) -> None:
    """The same, at the save that first configured the app (``config``).

    An archive already in the chosen folder (a reinstall, lost settings) is
    recognised; a folder not made yet has nothing to stamp and gets
    ``GATE_KEY`` alone. With a service skipped, no key is written and the next
    start-up tries again. Never raises: the folder save has already happened.
    """
    try:
        output_dir = _output_dir(config)
        reachable = await asyncio.to_thread(_is_reachable, output_dir)
        skipped = await _stamp_then_mark(output_dir, reachable=reachable)
    except Exception as e:
        logger.warning("first_sync_first_setup_failed", error_type=type(e).__name__)
        return
    logger.info(
        "first_sync_first_setup",
        outcome="deferred" if skipped else "gate_set",
        skipped=skipped,
    )


async def _stamp_then_mark(output_dir: Path, *, reachable: bool) -> int:
    """Stamp the archive in a reachable ``output_dir``, then save the keys.

    Returns how many services were skipped; with any, no key is saved.
    ``ROOT_SEEN_KEY`` is saved (with ``GATE_KEY``, in one write) only for a
    reachable folder.
    """
    keys: dict[str, Any] = {GATE_KEY: 1}
    if reachable:
        now_iso = datetime.now(timezone.utc).isoformat()
        _, skipped = await asyncio.to_thread(stamp_existing, output_dir, now_iso)
        if skipped:
            return len(skipped)
        keys[ROOT_SEEN_KEY] = str(output_dir)
    await update_config(lambda saved: saved.update(keys))
    return 0


def _migration_outcome(outcome: str, **counts: int) -> str:
    logger.info("first_sync_gate_migration", outcome=outcome, **counts)
    return outcome


def _service_entries(
    output_dir: Path, root_seen: Optional[str]
) -> dict[str, dict[str, Any]]:
    entries: dict[str, dict[str, Any]] = {}
    for service in get_all_services():
        status = service_status(output_dir, service, root_seen=root_seen)
        left_out = left_out_rooms(output_dir, service) if status == "complete" else 0
        entries[service] = {"status": status, "left_out_rooms": left_out}
    return entries


async def first_status() -> dict[str, Any]:
    """``{"configured", "folder_missing", "services"}`` for every known service.

    ``services`` maps each service id to ``{"status", "left_out_rooms"}``. Not
    configured: every status is ``pending`` and nothing is read from disk.
    """
    config = await load_config()
    configured = bool(config.get("is_configured"))
    if configured:
        services = await asyncio.to_thread(
            _service_entries, _output_dir(config), config.get(ROOT_SEEN_KEY)
        )
    else:
        services = {
            service: {"status": "pending", "left_out_rooms": 0}
            for service in get_all_services()
        }
    folder_missing = any(
        entry["status"] == "folder_missing" for entry in services.values()
    )
    logger.debug(
        "first_sync_status", configured=configured, folder_missing=folder_missing
    )
    return {
        "configured": configured,
        "folder_missing": folder_missing,
        "services": services,
    }
