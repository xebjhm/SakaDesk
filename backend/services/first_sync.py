"""Whether a service's first sync is complete: the marker and the status.

The marker lives in ``<output_dir>/<service display name>/sync_metadata.json``,
so it belongs to the archive, not to the app settings. This module alone
decides the status of a service.

Settings keys, none with a default (absent means "never decided"):
``GATE_KEY`` (1 once the archive in the output folder has been recognised, see
:func:`recognise_existing_installs` and :func:`recognise_saved_folder`) and
``ROOT_SEEN_KEY`` (an output folder that a sync has made or used, or that was
there when its archive was recognised at a start-up, before a status or a sync,
or at a folder save). ``UNSETTLED_KEY`` lists the services whose files the
recognition could not read or mark; only those are looked at again.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
from collections.abc import AsyncIterator, Awaitable, Callable, Iterable, Mapping
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal, Optional

import structlog

from backend.services import settings_store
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
# Rooms the latest counted run of an unfinished first sync left out:
# {"gids": [int], "runs": int}. A run that read no room adds "empty_runs" (such
# runs in a row) and "empty_at" (its time).
LEFT_OUT_KEY = "first_sync_left_out"
# How many rooms the latest full run left out, once the marker is set.
OPENED_WITH_KEY = "first_sync_left_out_rooms"

# Settings keys (see the module docstring).
GATE_KEY = "first_sync_gate"
ROOT_SEEN_KEY = "output_root_seen"
UNSETTLED_KEY = "first_sync_unsettled"

_METADATA_FILE = "sync_metadata.json"
_STATE_FILE = "sync_state.json"
# Runs in a row with the same rooms left out after which the marker is set.
_RUNS_BEFORE_OPENING = 2
# The same for runs that read no room at all (a maintenance page, an outage):
# this many, each at least this long after the one counted before.
ALL_FAILED_RUNS_TO_OPEN = 3
ALL_FAILED_MIN_GAP_SECONDS = 600
# One recognition (check, stamp, save the keys), metadata save of a sync or read
# for a status at a time: no write goes over what another has just written, and
# no status reads a file while it is being replaced (on Windows that fails).
# Not reentrant: nothing that holds it may ask for a status.
_recognition_lock = asyncio.Lock()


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


def metadata_unreadable(path: Path, service: str) -> bool:
    """True when the metadata file at ``path`` is there and cannot be read.

    Blocking.
    """
    return not _read_object(path, service)[1]


def mark_unreadable_archive(
    metadata: dict[str, Any], now_iso: str, *, service: str
) -> None:
    """Set the marker for an archive whose stored metadata could not be read.

    A damaged file belongs to an archive that was there before, and the save
    replaces it: without the marker an established service would read
    ``pending``. Edits ``metadata`` in place.
    """
    if _is_marked(metadata):
        return
    metadata[MARKER_KEY] = now_iso
    logger.info("first_sync_marked", service=service, reason="metadata_unreadable")


def _keep_marker(metadata: dict[str, Any], path: Path, service: str) -> None:
    if _is_marked(metadata):
        return
    stored, _ = _read_object(path, service)
    if stored is None:
        # No file, or one that cannot be read at this instant (warned above).
        logger.debug("first_sync_marker_not_checked", service=service)
        return
    if not _is_marked(stored):
        return
    metadata[MARKER_KEY] = stored[MARKER_KEY]
    _close_left_out(metadata)
    logger.info("first_sync_marker_kept", service=service)


@contextlib.asynccontextmanager
async def keeping_marker(
    metadata: dict[str, Any], path: Path, service: str
) -> AsyncIterator[None]:
    """Around a save of ``metadata`` to ``path``: a marker on disk survives it.

    A recognition may stamp the file between a sync's load and its save. When
    ``metadata`` has no marker and the file has one, it is copied into
    ``metadata``, and a ``LEFT_OUT_KEY`` record there becomes
    ``OPENED_WITH_KEY``; a file that cannot be read changes nothing. No
    recognition runs until the block ends.
    """
    async with _recognition_lock:
        await asyncio.to_thread(_keep_marker, metadata, path, service)
        yield


def is_marked(metadata: dict[str, Any]) -> bool:
    """True when ``metadata`` has the marker."""
    return _is_marked(metadata)


def _close_left_out(metadata: dict[str, Any]) -> None:
    """For a marker set elsewhere than :func:`record_run`: the rooms a run left
    out become those the service opened with. No ``LEFT_OUT_KEY`` stays."""
    left_out = metadata.pop(LEFT_OUT_KEY, None)
    if isinstance(left_out, dict) and isinstance(left_out.get("gids"), list):
        metadata[OPENED_WITH_KEY] = len(left_out["gids"])


def _folder_gone(output_dir: Path, root_seen: Optional[str]) -> bool:
    """True when ``output_dir`` is the recorded folder and it is gone. Blocking."""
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

    ``root_seen`` is the recorded folder (``ROOT_SEEN_KEY``): when it is this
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


def _seconds_between(earlier: Any, later: str) -> Optional[float]:
    """Seconds from ``earlier`` to ``later``; None when either is not a time
    with a zone, or ``earlier`` is the later one (the clock was set back)."""
    try:
        gap = datetime.fromisoformat(later) - datetime.fromisoformat(earlier)
    except (TypeError, ValueError):
        return None
    seconds = gap.total_seconds()
    return seconds if seconds >= 0 else None


def record_run(
    metadata: dict[str, Any],
    left_out_gids: set[int],
    now_iso: str,
    *,
    service: Optional[str] = None,
    no_room_read: bool = False,
) -> bool:
    """Note a counted run; True when the marker is set after it.

    Edits ``metadata`` in place. With no room left out the marker is set (an
    earlier value is kept). With rooms left out and no marker yet, the marker is
    set once a second run in a row leaves out no room the run before did not.
    A run with ``no_room_read`` follows a stricter rule, whatever came before
    it: the marker is set at the ``ALL_FAILED_RUNS_TO_OPEN``-th such run in a
    row, and one within ``ALL_FAILED_MIN_GAP_SECONDS`` of the one before changes
    nothing (``first_sync_run_not_counted reason=too_soon``).
    With the marker set, ``OPENED_WITH_KEY`` holds how many rooms this run left
    out (absent when none) and there is no ``LEFT_OUT_KEY``; the marker is
    never unset.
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
        metadata.pop(LEFT_OUT_KEY, None)
        metadata[OPENED_WITH_KEY] = len(left_out_gids)
        logger.info(
            "first_sync_left_out_after_marked",
            service=service,
            rooms=len(left_out_gids),
        )
        return True

    runs = empty_runs = 1
    previous = metadata.get(LEFT_OUT_KEY)
    if isinstance(previous, dict):
        gap = None
        if no_room_read:
            gap = _seconds_between(previous.get("empty_at"), now_iso)
            if gap is not None and gap < ALL_FAILED_MIN_GAP_SECONDS:
                logger.info(
                    "first_sync_run_not_counted",
                    service=service,
                    rooms=len(left_out_gids),
                    reason="too_soon",
                )
                return False
        gids, count = previous.get("gids"), previous.get("runs")
        if (
            isinstance(gids, list)
            and type(count) is int
            and all(gid in gids for gid in left_out_gids)
        ):
            runs = count + 1
            empty = previous.get("empty_runs")
            if gap is not None and type(empty) is int:
                empty_runs = empty + 1
    record: dict[str, Any] = {"gids": sorted(left_out_gids), "runs": runs}
    if no_room_read:
        record |= {"empty_runs": empty_runs, "empty_at": now_iso}
    metadata[LEFT_OUT_KEY] = record
    logger.info(
        "first_sync_left_out_run",
        service=service,
        rooms=len(left_out_gids),
        runs=empty_runs if no_room_read else runs,
        no_room_read=no_room_read,
    )
    if no_room_read:
        if empty_runs < ALL_FAILED_RUNS_TO_OPEN:
            return False
    elif runs < _RUNS_BEFORE_OPENING:
        return False
    metadata.pop(LEFT_OUT_KEY, None)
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


def _stamp_service(
    output_dir: Path, service: str, now_iso: str, *, signed_in: bool = False
) -> Optional[bool]:
    """Write the marker for a service that synced before it existed.

    ``signed_in`` also counts a service with neither file: an older version
    wrote nothing for an account without rooms. True if written, False if
    there is nothing to write, None if a file could not be read or the marker
    could not be written.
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
        no_archive = signed_in and metadata is None and state is None
        if not no_archive and (state is None or not _has_scanned_room(state)):
            return False
    if metadata is None:
        # The sync expects "groups" in every metadata file it reads.
        metadata = {"groups": {}}
    metadata[MARKER_KEY] = now_iso
    _close_left_out(metadata)
    try:
        path.parent.mkdir(exist_ok=True)
        atomic_write_json(path, metadata)
    except (OSError, ValueError) as e:
        logger.warning(
            "first_sync_stamp_failed",
            service=service,
            error_type=type(e).__name__,
        )
        return None
    return True


def stamp_existing(
    output_dir: Path,
    now_iso: str,
    services: Optional[Iterable[str]] = None,
    *,
    signed_in: Iterable[str] = (),
) -> tuple[list[str], list[str]]:
    """Mark the services under ``output_dir`` that synced before the marker existed.

    A service counts when its metadata records a sync (``last_sync`` or
    ``last_partial_sync``) or its ``sync_state.json`` records a scanned room.
    A service in ``signed_in`` also counts when it has neither file (an older
    version wrote nothing for an account without rooms); only the start-up
    recognition of an older install passes any.
    Returns ``(stamped, skipped)``: the services stamped now, and those skipped
    because a file that exists could not be read or the marker could not be
    written. A service already marked, or with no sign of a sync, is in neither.
    ``services`` limits the look to those (default: every service). Blocking.
    """
    stamped: list[str] = []
    skipped: list[str] = []
    with_session = set(signed_in)
    for service in get_all_services() if services is None else services:
        written = _stamp_service(
            output_dir, service, now_iso, signed_in=service in with_session
        )
        if written is None:
            skipped.append(service)
        elif written:
            stamped.append(service)
    logger.info(
        "first_sync_existing_stamped",
        services=len(stamped),
        signed_in=len(with_session),
    )
    return stamped, skipped


def _output_dir(config: Mapping[str, Any]) -> Path:
    return output_dir_value(config.get("output_dir"), get_default_output_dir())


def _is_reachable(output_dir: Path) -> bool:
    try:
        return output_dir.is_dir()
    except OSError:
        return False


def _needs_folder_check(config: Mapping[str, Any]) -> bool:
    if not config.get("is_configured"):
        return False
    unrecognised = GATE_KEY not in config and bool(config.get("output_dir"))
    return unrecognised or bool(config.get(ROOT_SEEN_KEY))


def _is_folder_missing(config: Mapping[str, Any]) -> bool:
    """The rule of :func:`archive_folder_missing`. Blocking."""
    if not _needs_folder_check(config):
        return False
    output_dir = _output_dir(config)
    if GATE_KEY not in config and config.get("output_dir"):
        # A new setup gets the key at its first save, so this is an older or a
        # deferred install: its archive is away, not absent.
        return not _is_reachable(output_dir)
    return _folder_gone(output_dir, config.get(ROOT_SEEN_KEY))


async def archive_folder_missing(config: Mapping[str, Any]) -> bool:
    """True when ``config`` is configured and its output folder is missing.

    Missing: the recorded folder (``ROOT_SEEN_KEY``) is gone, or a saved folder
    that was never recognised (no ``GATE_KEY``) cannot be reached. Nothing that
    writes the archive may start then: it would make the folder again, empty.
    Touches the disk only in those two cases.
    """
    if not _needs_folder_check(config):
        return False
    return await asyncio.to_thread(_is_folder_missing, config)


async def saved_folder_missing() -> bool:
    """:func:`archive_folder_missing` of the saved settings, for another event loop.

    The blog backup thread cannot use ``load_config`` (its lock belongs to the
    server's loop). Settings that cannot be read give False. Never raises for
    an unreadable file.
    """

    def check() -> bool:
        path = settings_store.get_settings_path()
        config: Any = settings_store.memory_only_settings(path)
        if config is None:
            try:
                config = settings_store.read_settings_file(path)
            except (OSError, ValueError):
                return False
        return isinstance(config, dict) and _is_folder_missing(config)

    return await asyncio.to_thread(check)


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


def _unsettled(config: Mapping[str, Any]) -> list[str]:
    """The known services in ``UNSETTLED_KEY``."""
    value = config.get(UNSETTLED_KEY)
    if not isinstance(value, list):
        return []
    return [service for service in get_all_services() if service in value]


SignedIn = Callable[[], Awaitable[Iterable[str]]]


async def recognise_existing_installs(signed_in: Optional[SignedIn] = None) -> str:
    """Mark, once, the services that synced before the marker existed.

    Runs at start-up, and again through :func:`recognise_if_due`. ``signed_in``
    (the start-up passes it, nothing else does) gives the services with a
    stored sign-in: an older install's service with no archive files is marked
    too, so an account without rooms does not hold the app after an upgrade.
    It is awaited only when there is something to stamp. Returns and
    logs (``first_sync_gate_migration``, ``outcome``) one of: ``already``
    (``GATE_KEY`` present; services left unsettled are retried, see
    :func:`_retry_unsettled`), ``fresh`` (not configured; nothing is written,
    :func:`recognise_saved_folder` does it at the first folder save),
    ``deferred`` (the output folder cannot be reached, before or after
    stamping; the settings are not written and the next call tries again) or
    ``stamped`` (``GATE_KEY``, ``ROOT_SEEN_KEY`` and ``UNSETTLED_KEY`` are
    saved in one write; ``skipped`` counts the unsettled services).
    """
    outcome, _ = await _recognise(signed_in)
    return outcome


async def _recognise(signed_in: Optional[SignedIn] = None) -> tuple[str, list[str]]:
    """:func:`recognise_existing_installs`, with the services still unsettled."""
    async with _recognition_lock:
        config = await load_config()
        if GATE_KEY in config:
            before = _unsettled(config)
            left = await _retry_unsettled(config)
            return _migration_outcome("already", quiet=left == before), left
        if not config.get("is_configured"):
            return _migration_outcome("fresh"), []
        output_dir = _output_dir(config)
        if not await asyncio.to_thread(_is_reachable, output_dir):
            return _migration_outcome("deferred"), []
        with_session = list(await signed_in()) if signed_in else []
        skipped = await _stamp_then_mark(output_dir, with_session)
        if skipped is None:
            return _migration_outcome("deferred"), []
        return _migration_outcome("stamped", skipped=len(skipped)), skipped


async def _retry_unsettled(config: Mapping[str, Any]) -> list[str]:
    """Look again at the unsettled services only; return those still unsettled.

    One that can now be read is stamped if it synced before, and leaves the
    list either way. A settled service is never looked at again, so a first
    sync in progress stays ``pending``. Logs ``first_sync_unsettled_retry``
    (debug when the list did not change); the settings are written only when
    it changed.
    """
    unsettled = _unsettled(config)
    if not unsettled:
        return []
    output_dir = _output_dir(config)
    # An absent folder has no files, which would read as "nothing to stamp".
    if not await asyncio.to_thread(_is_reachable, output_dir):
        return unsettled
    now_iso = datetime.now(timezone.utc).isoformat()
    _, left = await asyncio.to_thread(stamp_existing, output_dir, now_iso, unsettled)
    log = logger.debug if left == unsettled else logger.info
    log(
        "first_sync_unsettled_retry",
        settled=len(unsettled) - len(left),
        left=len(left),
    )
    if left != unsettled:

        def save(saved: dict[str, Any]) -> None:
            if _output_dir(saved) != output_dir:
                return  # the folder was changed meanwhile
            if left:
                saved[UNSETTLED_KEY] = left
            else:
                saved.pop(UNSETTLED_KEY, None)

        await update_config(save)
    return left


async def recognise_if_due(config: Mapping[str, Any]) -> tuple[str, list[str]]:
    """Recognise again while ``config`` has no ``GATE_KEY`` or unsettled services.

    Called before a status is answered and before a sync starts. Returns the
    outcome of :func:`recognise_existing_installs` (``failed`` when it raised,
    with one ``first_sync_gate_migration_failed``) and the services that must
    not read ``pending``: the unsettled ones, or after a failure without the
    key all of them. Nothing is read when not due. Never raises.
    """
    if not config.get("is_configured"):
        return "fresh", []
    if GATE_KEY in config and not _unsettled(config):
        return "already", []
    try:
        return await _recognise()
    except Exception as e:
        logger.warning("first_sync_gate_migration_failed", error_type=type(e).__name__)
        if GATE_KEY in config:
            return "failed", _unsettled(config)
        return "failed", get_all_services()


async def recognise_saved_folder(config: Mapping[str, Any]) -> None:
    """The same for the folder just saved: the first save, or a change of folder.

    An archive already there (a reinstall, lost settings, another archive) is
    recognised. A folder that cannot be reached, before or after stamping, is
    ``deferred``: nothing is written. Never raises: the folder save has already
    happened, and it removed ``GATE_KEY`` for a changed folder, so a deferral
    or a failure here leaves the recognition due.
    """
    try:
        async with _recognition_lock:
            output_dir = _output_dir(config)
            skipped = None
            if await asyncio.to_thread(_is_reachable, output_dir):
                skipped = await _stamp_then_mark(output_dir)
    except Exception as e:
        logger.warning("first_sync_saved_folder_failed", error_type=type(e).__name__)
        return
    if skipped is None:
        logger.info("first_sync_saved_folder", outcome="deferred")
        return
    logger.info("first_sync_saved_folder", outcome="gate_set", skipped=len(skipped))


async def _stamp_then_mark(
    output_dir: Path, signed_in: Iterable[str] = ()
) -> Optional[list[str]]:
    """Stamp the archive in ``output_dir`` (reachable when called), save the keys.

    ``signed_in`` is passed on to :func:`stamp_existing`.

    Returns the skipped services, saved as ``UNSETTLED_KEY``, or None, with
    nothing saved, when the folder cannot be reached after stamping (a folder
    that vanished would read as "nothing to stamp"). Nothing is saved either
    if the output folder was changed meanwhile.
    """
    now_iso = datetime.now(timezone.utc).isoformat()
    with_session = list(signed_in)
    _, skipped = await asyncio.to_thread(
        lambda: stamp_existing(output_dir, now_iso, signed_in=with_session)
    )
    if not await asyncio.to_thread(_is_reachable, output_dir):
        return None

    def save(saved: dict[str, Any]) -> None:
        if _output_dir(saved) != output_dir:
            return
        saved[GATE_KEY] = 1
        saved[ROOT_SEEN_KEY] = str(output_dir)
        if skipped:
            saved[UNSETTLED_KEY] = skipped
        else:
            saved.pop(UNSETTLED_KEY, None)

    await update_config(save)
    return skipped


def _migration_outcome(outcome: str, *, quiet: bool = False, **counts: int) -> str:
    log = logger.debug if quiet else logger.info
    log("first_sync_gate_migration", outcome=outcome, **counts)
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
    configured: every status is ``pending`` and nothing is read from disk. A
    recognition that is due runs first. When it found the saved folder out of
    reach, that one reading makes every status ``folder_missing``; a service it
    has not settled is ``unknown`` rather than ``pending``. So is every service
    that would be ``pending`` while the saved folder has no ``GATE_KEY`` (a
    folder change in progress).
    """
    config = await load_config()
    configured = bool(config.get("is_configured"))
    outcome, unsettled = await recognise_if_due(config)
    away = False
    if configured:
        config = await load_config()
        away = (
            outcome == "deferred"
            and GATE_KEY not in config
            and bool(config.get("output_dir"))
        )
    if not configured or away or await archive_folder_missing(config):
        status = "folder_missing" if configured else "pending"
        services = {
            service: {"status": status, "left_out_rooms": 0}
            for service in get_all_services()
        }
    else:
        # A read during a sync's save would answer "unknown" for one poll.
        async with _recognition_lock:
            services = await asyncio.to_thread(
                _service_entries, _output_dir(config), config.get(ROOT_SEEN_KEY)
            )
        # A file may have become readable since the retry: not yet settled.
        held = {*unsettled, *_unsettled(config)}
        if GATE_KEY not in config and config.get("output_dir"):
            # A folder was saved and is not recognised yet.
            held = set(services)
            logger.debug("first_sync_status_held", reason="folder_unrecognised")
        for service in held:
            if services[service]["status"] == "pending":
                services[service]["status"] = "unknown"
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
