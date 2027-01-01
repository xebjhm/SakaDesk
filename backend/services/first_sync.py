"""Whether a service's first sync is complete: the marker and the status.

The marker lives in ``<output_dir>/<service display name>/sync_metadata.json``,
so it belongs to the archive, not to the app settings. This module alone
decides the status of a service.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Literal, Optional

import structlog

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


def service_status(
    output_dir: Path, service: str, *, root_seen: Optional[str]
) -> FirstSyncStatus:
    """The first-sync status of ``service`` in ``output_dir``.

    ``root_seen`` is the output folder a sync has used before: when it is this
    folder and the folder is gone, the answer is ``folder_missing``. Blocking.
    """
    if root_seen == str(output_dir):
        try:
            exists = output_dir.exists()
        except OSError:
            exists = False
        if not exists:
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
