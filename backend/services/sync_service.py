import asyncio
import contextlib
import json
import tempfile
import threading
import time
import uuid
import aiohttp
import aiofiles
from collections import defaultdict
from pathlib import Path
from datetime import datetime, timezone, timedelta
from typing import Any, Awaitable, Callable, Dict, NamedTuple, Optional
from zoneinfo import ZoneInfo
from pysaka import (
    ApiError,
    Client,
    Group,
    MediaCursorTracker,
    MediaRun,
    RateLimitedError,
    RefreshFailedError,
    SessionExpiredError,
    StorageFullError,
    SyncManager,
)
from pysaka.credentials import get_token_manager
from pysaka.media import get_audio_metadata
from pysaka.utils import media_file_is_present
from backend.api.progress import SyncProgress, progress_manager
from backend.services import desktop_bridge, media_pregen, refresh_gate, session_store
from backend.services.auth_service import renew_through_gate
from backend.services.background_tasks import track_background_task
from backend.services import first_sync
from backend.services.call_popup import (
    PendingCall,
    QuietProbe,
    divert_gate,
    get_call_popup_controller,
    log_gate_skip,
    make_call_divert,
    select_call_candidate,
)
from backend.services.platform import (
    get_session_dir,
    is_test_mode,
    get_default_output_dir,
)
from backend.services.new_message_collector import NewMessageCollector
from backend.services.path_resolver import output_dir_value
from backend.services.nickname import nickname_for
from backend.services.output_dir_policy import free_space_log_fields
from backend.services.notification_planner import find_avatar, plan_toasts
from backend.services.notification_service import send_planned
from backend.services.chat_kind import is_member_dir
from backend.services.safe_paths import is_int_id, is_within
from backend.services.memories.index import build_all as build_memory_index
from backend.services.memories import index as memory_index
from backend.services.memories.album import warm_album
from backend.services.memories.index import sync_writing as memory_index_sync_writing
from backend.services.memories.member_profiles import refresh_member_profiles
from backend.services.memories.notify_scheduler import request_card_check
from backend.services.memories import subscription_state
from backend.services.memories.subscriptions import archive_subscription_starts
from backend.services.i18n import get_strings, resolve_ui_language
from backend.services.quiet_state import query_quiet_state
from backend.services.ui_state import get_ui_state
from backend.services.shutdown_state import is_shutting_down
from backend.services.sync_coordinator import (
    MediaConnectionLost,
    error_origin,
    failure_code,
)
from backend.services.service_utils import (
    get_service_enum,
    get_service_display_name,
    validate_service,
    _replace_with_retry,
    atomic_write_json,
)
import structlog

logger = structlog.get_logger(__name__)


# Initial (cursor-less) sync fetches a member's FULL history by default.
# 0 means unlimited: the whole group timeline is already downloaded to filter
# per member, so no client-side cap is applied and nothing is discarded. A
# positive value still caps the first sync to the newest N messages per member
# (see the guard in start_sync); callers may pass one explicitly.
DEFAULT_INITIAL_MESSAGE_LIMIT = 0

# Minimum seconds between two timeline requests while a sync contains a room's
# one-time history scan (pysaka Client.timeline_min_interval). Only the timeline
# endpoint was ever rate limited (HTTP 429, after ~35 requests a minute / ~170
# in five); 20 a minute (100 in five) is what incremental syncs have always run
# at without a 429. Incremental-only syncs are not paced.
SCAN_TIMELINE_INTERVAL = 3.0

# Overlap of a room's incremental fetch window: it starts this many seconds
# before the oldest member cursor, for messages that become visible a little
# after a newer one was already fetched.
SYNC_OVERLAP_SECONDS = 300

# Files probed per messages.json write when lost length / mute data is filled in
# (SyncService._fill_media_metadata).
METADATA_FILL_BATCH = 50


# Media files per download call of a sync. After each chunk what it learned is
# saved and the cursors its files held move on.
MEDIA_CHUNK_SIZE = 50

# A chunk of at least this many files in which every one failed, none of them held
# for a 403, may mean that the connection is gone: the API is then asked once
# (ConnectionProbe). Fewer can be the files' own failures.
MEDIA_LOST_CHUNK_MIN = 10

# Seconds that question may take before it counts as unanswered.
CONNECTION_PROBE_TIMEOUT = 10.0


# Per-service file (next to sync_state.json) naming the members whose messages
# may not be in the search index yet; absent when there is none.
SEARCH_PENDING_FILE = "search_pending.json"

# (group_id, member_id)
_MemberKey = tuple[int, int]


class _IndexPending(NamedTuple):
    """One member of ``search_pending.json``.

    ``full_scan``: rows may lie below her newest indexed one (recovered
    history), so the indexer must compare every id. ``mark``: the run that
    wrote the entry; an index job clears only entries that still carry its own.
    """

    group: dict[str, Any]
    member: dict[str, Any]
    full_scan: bool
    mark: str


class ConnectionProbe:
    """One run's answer to "is the connection still there?".

    ``ask`` returns True when it is. Once it has, ``answered_up`` stays set and
    the run does not ask again: its failed downloads are then the files' own.

    The run's question (``SyncService._connection_is_up``) has
    ``CONNECTION_PROBE_TIMEOUT`` seconds, a token renewal after a 401 included,
    so a slow renewal reads as a lost connection (rare; the next run resumes).
    A sign-in refused during it counts as "the connection is there".
    """

    def __init__(self, ask: Callable[[], Awaitable[bool]]) -> None:
        self._ask = ask
        self.answered_up = False

    async def is_up(self) -> bool:
        up = await self._ask()
        if up:
            self.answered_up = True
        return up


def _count_member_dirs(group_dir: Path) -> int:
    """Number of member folders in a group folder (``chat_kind.is_member_dir``,
    the same rule as the content API); 0 when the folder cannot be listed."""
    try:
        return sum(1 for d in group_dir.iterdir() if is_member_dir(d))
    except OSError:
        return 0


def _compute_group_since_ts(missing_timestamps: list) -> Optional[str]:
    """Earliest cursor to re-fetch a group's timeline from: None (full history)
    if any missing item lacks a timestamp, else min(ts) minus a 5-min overlap."""
    if any(not ts for ts in missing_timestamps):
        return None
    earliest = min(missing_timestamps)
    try:
        dt = datetime.fromisoformat(earliest.replace("Z", "+00:00")) - timedelta(
            seconds=SYNC_OVERLAP_SECONDS
        )
        return dt.isoformat().replace("+00:00", "Z")
    except (ValueError, TypeError):
        return None


def _extra_author_cursors(
    manager: SyncManager, group_id: int, listed: set[int]
) -> tuple[list[str], list[str]]:
    """``(all, held)``: the cursors of a room's stored authors who are not in
    ``listed`` (its API member list): graduated members, the official account.

    ``held`` are those that media still missing holds back (the entry has a
    ``media_hold_release_ts``). Read from ``manager.sync_state``
    (``<group>_<author>`` entries), so they are known before the room is
    fetched. An author without a cursor is left out.
    """
    cursors: list[str] = []
    held: list[str] = []
    for key, entry in list(manager.sync_state.items()):
        room, _, author = key.partition("_")
        if room != str(group_id) or not (author.isascii() and author.isdecimal()):
            continue
        if int(author) in listed:
            continue
        cursor = manager.get_last_ts(group_id, int(author))
        if cursor is not None:
            cursors.append(cursor)
            if (entry or {}).get("media_hold_release_ts") is not None:
                held.append(cursor)
    return cursors, held


def _unprotected_media(
    manager: SyncManager, items: list[dict[str, Any]], listed: set[_MemberKey]
) -> list[dict[str, Any]]:
    """The files of ``items`` that are missing and that nothing but the owed list
    brings back: no ordinary read of the room asks for them again.

    Those of an author outside ``listed`` (the rooms' API member lists) without a
    cursor hold: pysaka writes none when the file belongs to her newest message,
    and the room's window then follows the other members. An author without a
    stored entry or cursor has nothing that reaches back to it either.
    A file older than her cursor is left out: reading its message again would not
    queue it. So is an item without a ``state_key`` (past messages, letter cards:
    their own flags stay unset). Looks at the disk for the files it returns only.
    """
    found: list[dict[str, Any]] = []
    for item in items:
        state_key, timestamp = item.get("state_key"), item.get("timestamp")
        if not isinstance(state_key, str) or not isinstance(timestamp, str):
            continue
        room, _, author = state_key.partition("_")
        if not all(part.isascii() and part.isdecimal() for part in (room, author)):
            continue
        if (int(room), int(author)) in listed:
            continue
        entry = manager.sync_state.get(state_key)
        if entry is None:
            entry = {}
        if not isinstance(entry, dict) or entry.get("media_hold_release_ts"):
            continue
        cursor = entry.get("last_sync_ts")
        if isinstance(cursor, str) and timestamp < cursor:
            continue
        if not media_file_is_present(item["path"]):
            found.append(item)
    return found


def _room_of(item: dict[str, Any]) -> int:
    """The room of an item that :func:`_unprotected_media` returned."""
    return int(item["state_key"].partition("_")[0])


def _with_carried(
    queue: list[dict[str, Any]], carried: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """``queue`` and the ``carried`` items whose file was not queued again."""
    queued = {(i.get("state_key"), i.get("message_id")) for i in queue}
    return [
        *queue,
        *(i for i in carried if (i["state_key"], i.get("message_id")) not in queued),
    ]


def _rows_newer_than(
    messages: list[dict[str, Any]], member_id: int, cursor: Optional[str]
) -> int:
    """Number of ``member_id``'s rows in ``messages`` published after ``cursor``.

    Authors are read as pysaka reads them (a row without ``member_id`` is the
    room's, member 0) and ``published_at`` is compared as pysaka compares its
    cursor (ISO strings). No cursor means the member had nothing archived
    before, so nothing counts as new: 0.

    Known over-count, once: pysaka holds a cursor back at an older message
    whose media is still missing, so rows between that held cursor and the
    newest archived row were already on disk yet count as new here. It
    happens only on the scan sync (the cursor is recomputed after it).
    """
    if cursor is None:
        return 0
    # pysaka >= 0.4.6 (as the room-scan API this is used with).
    from pysaka.roster import author_id

    return sum(
        1
        for m in messages
        if author_id(m) == member_id and (m.get("published_at") or "") > cursor
    )


def _has_unsaved_rows(
    messages: list[dict[str, Any]], member_id: int, cursor: Optional[str]
) -> bool:
    """Whether ``messages``, as handed to ``sync_member``, hold a row it should store.

    Tells its two meanings of 0 apart: "she has no row" and "her rows could not
    be saved" (a failed write or folder rename; pysaka does not raise). Only
    rows pysaka would take count: hers, at or after ``cursor`` (inclusive, so a
    member with messages normally has one on every sync; None for no cursor or a
    room scan), with a usable id, and not an empty system entry.
    """
    from pysaka.net_policy import as_int_id
    from pysaka.roster import author_id
    from pysaka.utils import CANCELED_STATES

    return any(
        author_id(m) == member_id
        and (cursor is None or (m.get("published_at") or "") >= cursor)
        and as_int_id(m.get("id")) is not None
        and bool(
            m.get("text")
            or m.get("file")
            or m.get("thumbnail")
            or m.get("state") in CANCELED_STATES
        )
        for m in messages
    )


def _iso_cursor(dt: datetime) -> str:
    """``dt`` as an ISO string, UTC written as ``Z`` (as the fetch window)."""
    return dt.isoformat().replace("+00:00", "Z")


def _room_cursor_with_margin(
    messages: list[dict[str, Any]],
) -> Optional[tuple[str, str, bool]]:
    """``(newest, cursor, capped)`` for a listed member with no row in ``messages``.

    ``newest`` is the ``published_at`` of the room's newest row (highest id).
    ``cursor`` is the earlier of ``newest`` and the current UTC time, minus
    ``SYNC_OVERLAP_SECONDS``: the margin keeps a first message of hers
    published shortly before that row but visible only later at or after her
    cursor, and the clock cap means a row dated ahead of the clock can never
    put her cursor in the future (a lower cursor is always safe; a wrong clock
    only widens the window). ``capped`` is True when the clock was the earlier.
    pysaka stores ``published_at`` strings as cursors and compares them as
    strings, so ``cursor`` is written in ``newest``'s own form (its UTC offset,
    whole seconds). None when there is no row, or when the newest
    ``published_at`` is missing, not ISO, without a UTC offset, or not in the
    form ``_iso_cursor`` writes back (e.g. fractional seconds): without it
    there is no trustworthy room time (the clock only caps it).
    """
    if not messages:
        return None
    newest = max(messages, key=lambda m: m["id"]).get("published_at")
    if not isinstance(newest, str) or not newest:
        return None
    try:
        dt = datetime.fromisoformat(newest.replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None or _iso_cursor(dt) != newest:
        return None
    now = datetime.now(timezone.utc).replace(microsecond=0).astimezone(dt.tzinfo)
    capped = now < dt
    base = now if capped else dt
    return newest, _iso_cursor(base - timedelta(seconds=SYNC_OVERLAP_SECONDS)), capped


def _page_counter(
    progress: SyncProgress, check: Callable[[], None]
) -> Callable[..., None]:
    """A ``get_messages`` page callback for one room: ``check``, then count.

    The SDK calls it after every page with the room's running total; the
    difference since the last page goes to ``progress.add_read``, so a long
    room shows movement before it is done. ``check`` runs first and may raise.
    """
    seen = 0

    def on_page(_oldest: object = None, count: object = 0) -> None:
        nonlocal seen
        check()
        if isinstance(count, int) and count > seen:
            progress.add_read(count - seen)
            seen = count

    return on_page


def _int_id_rows(rows: Any, *, kind: str, service: str) -> list[dict[str, Any]]:
    """The rows whose ``id`` is a true ``int`` (security audit 2026-11-13).

    Group, member and message ids from the message API become folder and file
    names in the archive (pysaka's ``<id> <name>`` folders and
    ``<id>.<ext>`` files), so a row whose id is anything else (``"../x"``,
    ``1.0``, ``True``, missing) is dropped before pysaka sees it. Drops log
    one ``remote_id_rejected`` with ``service``, ``kind``, ``count`` and the
    type names (of the ``id`` for a dict row, of the row itself for a non-dict
    row), never a value. ``rows`` that is not a list counts as empty
    (``None`` silently, anything else logs ``remote_id_rejected`` with
    ``reason=not_list``).
    """
    if not isinstance(rows, list):
        if rows is not None:
            logger.warning(
                "remote_id_rejected", service=service, kind=kind, reason="not_list"
            )
        return []
    keep = [r for r in rows if isinstance(r, dict) and is_int_id(r.get("id"))]
    if len(keep) != len(rows):
        dropped = [
            r for r in rows if not (isinstance(r, dict) and is_int_id(r.get("id")))
        ]
        logger.warning(
            "remote_id_rejected",
            service=service,
            kind=kind,
            count=len(dropped),
            id_types=sorted(
                {
                    type(r.get("id") if isinstance(r, dict) else r).__name__
                    for r in dropped
                }
            ),
        )
    return keep


class SyncService:
    """
    Per-service sync orchestrator for SakaDesk.

    Manages the synchronization lifecycle: loading credentials, fetching messages,
    downloading media, and tracking sync state. Each instance handles one service
    (hinatazaka46, sakurazaka46, or nogizaka46).
    """

    def __init__(self, service: str = "hinatazaka46"):
        validate_service(service)
        self._service = service
        self.output_dir = get_default_output_dir()
        self.service_data_dir = (
            get_default_output_dir()
        )  # Will be updated in start_sync
        # True once a refresh gave a nickname: it is asked for once per session.
        self._profile_refreshed = False
        self.config_dir = Path(".")
        self.running = False
        # self.metadata_file will be resolved dynamically now based on configured output_dir
        self.metadata_file: Optional[Path] = None
        self.manager: Optional[SyncManager] = None
        # Concurrency ownership (SVC-C1): a reference to the currently running
        # sync asyncio.Task plus a monotonically increasing generation token.
        # cancel() calls task.cancel() and awaits its unwind; the run's finally
        # only clears self.running when it still owns the current generation, so a
        # stale (cancelled / superseded) run cannot clear a newer run's flag.
        self._task: Optional["asyncio.Task[Any]"] = None
        self._generation: int = 0
        # SVC-I2: repeating "rows missed" warnings already logged in this app
        # run, keyed by (group_id, member_id, reason, action); repeats are
        # logged at debug. Cleared only by a restart.
        self._rows_missed_warned: set[tuple[int, int, str, str]] = set()
        # Media files whose length could not be read by _fill_media_metadata in
        # this app run; not probed again before a restart.
        self._unprobeable_media: set[Path] = set()
        # Guards search_pending.json: a background index job of an earlier run
        # may clear its entries while the next run writes its own.
        self._index_pending_lock = threading.Lock()

    def _get_group(self) -> Group:
        """Get Group enum for this service."""
        return get_service_enum(self._service)

    def _resolve_service_paths(self, app_settings: dict) -> None:
        """Set output_dir / service_data_dir / metadata_file for this service.

        An unset or empty ``output_dir`` means the default folder
        (``path_resolver.output_dir_value``), never the process's working
        directory (security audit 2026-11-13).
        """
        self.output_dir = output_dir_value(
            app_settings.get("output_dir"), get_default_output_dir()
        )
        service_display = get_service_display_name(self._service)
        self.service_data_dir = self.output_dir / service_display
        self.metadata_file = self.service_data_dir / "sync_metadata.json"

    def _contained_media(
        self, items: list[dict[str, Any]], *, phase: str
    ) -> list[dict[str, Any]]:
        """The media items whose files stay inside this service's folder (security audit 2026-11-13).

        pysaka builds each item's ``path`` (and ``member_dir``) from remote
        ids, and its own fetches (past-message backfill, letters, a recovery
        re-fetch) bypass :func:`_int_id_rows`. An item is kept only if its
        ``path`` and, when present, its ``member_dir`` pass
        ``safe_paths.is_within(self.service_data_dir, ...)``; the rest are
        dropped with one ``media_item_rejected`` (``phase``, ``count``), never
        a path. Lexical only (no filesystem call), but each ``is_within`` costs
        tens of microseconds, so each distinct ``member_dir`` is checked once
        per call and async callers run the whole filter in a worker thread.
        """
        keep: list[dict[str, Any]] = []
        dir_ok: dict[Path, bool] = {}
        for item in items:
            if not isinstance(item, dict):
                continue
            path = item.get("path")
            member_dir = item.get("member_dir")
            if not isinstance(path, (str, Path)) or not is_within(
                self.service_data_dir, Path(path)
            ):
                continue
            if member_dir is not None:
                if not isinstance(member_dir, (str, Path)):
                    continue
                md = Path(member_dir)
                if md not in dir_ok:
                    dir_ok[md] = is_within(self.service_data_dir, md)
                if not dir_ok[md]:
                    continue
            keep.append(item)
        if len(keep) != len(items):
            logger.warning(
                "media_item_rejected",
                service=self._service,
                phase=phase,
                reason="outside_service_dir",
                count=len(items) - len(keep),
            )
        return keep

    async def load_config(self):
        """Load config: the stored session through ``session_store`` (WCM on Windows).

        ``{}`` when there is none or the read fails (``Config load error``,
        ``error_type`` only). A store that cannot be opened still gives a sign-in
        kept in memory (``session_store.open_store``)."""
        # Test mode uses fixtures
        if is_test_mode():
            from backend.fixtures.test_data import TEST_AUTH_CONFIG

            return TEST_AUTH_CONFIG

        try:
            token_data = await session_store.aload(
                self._service, tm=session_store.open_store(get_token_manager)
            )
            if token_data:
                return token_data
        except Exception as e:
            # the type only: a credential-store error's text can hold secrets
            logger.error("Config load error", error_type=type(e).__name__)
        return {}

    async def load_app_settings(self):
        """Load application settings via centralized store."""
        from backend.services.settings_store import load_config

        return await load_config()

    async def get_output_dir(self):
        """Resolve the effective output directory (``path_resolver.output_dir_value``)."""
        settings = await self.load_app_settings()
        return output_dir_value(settings.get("output_dir"), get_default_output_dir())

    async def load_metadata(self, metadata_file: Optional[Path] = None) -> Any:
        """Load sync metadata: ``metadata_file``, or this service's file in the
        output folder of the current settings. A run passes the file it saves to
        (``self.metadata_file``): the folder may be changed while it runs."""
        if metadata_file is None:
            output_dir = await self.get_output_dir()
            service_display = get_service_display_name(self._service)
            metadata_file = output_dir / service_display / "sync_metadata.json"

        if metadata_file.exists():
            try:
                async with aiofiles.open(metadata_file, "r", encoding="utf-8") as f:
                    data = json.loads(await f.read())
                    logger.debug(
                        "Sync metadata loaded",
                        last_sync=data.get("last_sync"),
                        group_count=len(data.get("groups", {})),
                    )
                    return data
            except Exception as e:
                logger.error(
                    "Failed to load sync metadata",
                    service=self._service,
                    error_type=type(e).__name__,
                )
        return {"groups": {}, "last_sync": None}

    async def save_metadata(self, metadata):
        """Save sync metadata to the per-service JSON file (atomic write).

        A first-sync marker stamped in the file since it was loaded is kept
        (``first_sync.keeping_marker``, which may add it to ``metadata``).
        """
        import os

        if self.metadata_file is None:
            raise RuntimeError("save_metadata called before start_sync")
        self.service_data_dir.mkdir(parents=True, exist_ok=True)
        async with first_sync.keeping_marker(
            metadata, self.metadata_file, self._service
        ):
            fd, tmp_path = tempfile.mkstemp(
                dir=str(self.metadata_file.parent), suffix=".tmp"
            )
            os.close(fd)
            try:
                async with aiofiles.open(tmp_path, "w", encoding="utf-8") as f:
                    await f.write(json.dumps(metadata, ensure_ascii=False, indent=2))
                # SD-BE-SVC-17: retry the final rename on transient Windows lock
                # errors (AV / Search indexer holding sync_metadata.json), matching
                # blog_service / settings_store — a momentary hold must not fail the
                # whole sync at its very last step and discard the metadata update.
                # Off the loop (the retries sleep), and finished even when this run
                # is cancelled: nothing writes after cancel() has returned.
                await session_store.finish_off_loop(
                    _replace_with_retry, tmp_path, str(self.metadata_file)
                )
            except BaseException:
                with contextlib.suppress(OSError):
                    os.unlink(tmp_path)
                raise

    async def _given_up_media(
        self, manager: SyncManager
    ) -> Optional[set[tuple[Any, Any, Any]]]:
        """The media files pysaka stopped asking for and that are still missing, as
        (group id, member id, message id).

        None when that is not known: ``sync_state.json`` could not be read, or
        reading the list failed. Never raises for either."""
        try:
            # An unreadable state looks empty, and empty is not "none given up".
            if manager.sync_state_problem == "unreadable":
                logger.warning(
                    "given_up_media_unknown",
                    service=self._service,
                    reason="sync_state_unreadable",
                )
                return None
            # Off the loop: it looks at the disk.
            files = await asyncio.to_thread(manager.given_up_media)
            return {
                (f.get("group_id"), f.get("member_id"), f.get("message_id"))
                for f in files
            }
        except Exception as e:
            logger.warning(
                "given_up_media_unknown",
                service=self._service,
                reason="count_failed",
                error_type=type(e).__name__,
            )
            return None

    def _set_given_up(
        self, metadata: dict[str, Any], files: Optional[set[tuple[Any, Any, Any]]]
    ) -> None:
        """Note how many ``files`` there are as ``given_up_files`` (shown by the
        member list).

        No key means none; None (not known) keeps the last known number."""
        if files is None:
            return  # logged by _given_up_media
        if files:
            metadata["given_up_files"] = len(files)
        else:
            metadata.pop("given_up_files", None)
        logger.info("given_up_media", service=self._service, count=len(files))

    async def _refresh_given_up(self, manager: SyncManager) -> None:
        """Count again at the end of Verify & fix, so the member list does not go
        on naming files that are here now. Never fails that run."""
        try:
            metadata = await self.load_metadata(self.metadata_file)
            if not metadata.get("given_up_files"):
                # Also when the stored file could not be read (logged there): it
                # is never written over.
                logger.info(
                    "given_up_media_recount_skipped",
                    service=self._service,
                    reason="nothing_noted",
                )
                return
            self._set_given_up(metadata, await self._given_up_media(manager))
            await self.save_metadata(metadata)
        except Exception as e:
            logger.warning(
                "given_up_media_not_saved",
                service=self._service,
                error_type=type(e).__name__,
            )

    def _default_over_file(self, metadata: dict[str, Any]) -> bool:
        """True when ``metadata`` is ``load_metadata``'s default although the
        stored file exists: it could not be read.

        The default has an explicit ``last_sync: None``; a save leaves the key
        out instead.
        """
        return (
            "last_sync" in metadata
            and metadata["last_sync"] is None
            and self.metadata_file is not None
            and self.metadata_file.exists()
        )

    async def _save_discovered_metadata(self, metadata: dict[str, Any]) -> bool:
        """Save what phase 1 learned (room state, unread counts, member entries)
        before the long phases, so a run that stops later does not lose it.

        Not the mark of a finished sync: ``last_sync`` is the time of the last
        sync that left nothing out. It keeps its value here, and the key is left
        out (never written as ``None``) when there is none. Skipped
        (``sync_metadata_early_save_skipped``) when the stored file exists but
        could not be read: only a completed sync may replace it. A failure is
        logged (``sync_metadata_early_save_failed``) and does not fail the
        sync, as the save at the end of the run writes everything again; except
        a full drive (``failure_code`` ``storage``), which is raised so the run
        ends before any timeline is fetched. True when it saved.
        """
        early = dict(metadata)
        try:
            if self._default_over_file(early):
                logger.warning(
                    "sync_metadata_early_save_skipped",
                    service=self._service,
                    reason="stored_unreadable",
                )
                return False
            if "last_sync" in early and early["last_sync"] is None:
                del early["last_sync"]  # no file yet: never written as None
            await self.save_metadata(early)
        except Exception as e:
            logger.warning(
                "sync_metadata_early_save_failed",
                service=self._service,
                error_type=type(e).__name__,
            )
            if failure_code(e) == "storage":
                raise
            return False
        logger.debug(
            "sync_metadata_saved_early",
            service=self._service,
            rooms=len(early.get("server_groups", {})),
        )
        return True

    def _run_counts(self, errors: list[BaseException], rooms: int) -> bool:
        """Whether a run that left ``rooms`` rooms out counts for the marker.

        Only when every failure behind them is the room's own (``failure_code``
        ``server_error`` or ``sync_failed``); otherwise logs
        ``first_sync_run_not_counted``.
        """
        other = {
            failure_code(e) if isinstance(e, Exception) else "cancelled" for e in errors
        } - {"server_error", "sync_failed"}
        if not other:
            return True
        logger.info(
            "first_sync_run_not_counted",
            service=self._service,
            rooms=rooms,
            reason=",".join(sorted(other)),
        )
        return False

    async def _record_failed_run(
        self,
        metadata: dict[str, Any],
        errors: list[BaseException],
        left_out_gids: set[int],
        *,
        saved_early: bool,
    ) -> None:
        """Count a run in which every room that was tried failed, for the marker.

        It counts under the rule of :meth:`_run_counts`, as a run that read no
        room (``first_sync.record_run``: several, well apart, are needed), so
        rooms that always fail do not keep the service ``pending`` for ever and
        a short outage does not open it. Nothing is saved when the early save was
        not made: the stored file may be one that could not be read. Never
        fails the run: its own error is the outcome.
        """
        if not self._run_counts(errors, len(left_out_gids)):
            return
        if not saved_early:
            logger.info(
                "first_sync_run_not_counted",
                service=self._service,
                rooms=len(left_out_gids),
                reason="metadata_not_saved",
            )
            return
        await self._save_stopped_run(
            metadata,
            left_out_gids,
            no_room_read=True,
            failed_event="first_sync_run_not_saved",
        )

    async def _mark_history_read(
        self, metadata: dict[str, Any], *, saved_early: bool
    ) -> None:
        """Set the first-sync marker for a run whose downloads were cut off after
        every room was read: the history is on disk, only files are missing.

        Nothing is done when the marker is there, or (``first_sync_not_marked``)
        when the early save was not made: the stored file may be one that could
        not be read. ``last_sync`` is not touched. Never fails the run: a save
        that fails only logs ``first_sync_mark_failed``.
        """
        if first_sync.is_marked(metadata):
            return
        if not saved_early:
            logger.info(
                "first_sync_not_marked",
                service=self._service,
                reason="metadata_not_saved",
            )
            return
        await self._save_stopped_run(
            metadata,
            set(),
            no_room_read=False,
            failed_event="first_sync_mark_failed",
        )

    async def _save_stopped_run(
        self,
        metadata: dict[str, Any],
        left_out_gids: set[int],
        *,
        no_room_read: bool,
        failed_event: str,
    ) -> None:
        """Record a run that ends with an error for the marker, and save.

        A failure only logs ``failed_event``: the run's own error is the outcome.
        """
        try:
            if metadata.get("last_sync") is None:
                metadata.pop("last_sync", None)  # never written as None
            first_sync.record_run(
                metadata,
                left_out_gids,
                datetime.now(timezone.utc).isoformat(),
                service=self._service,
                no_room_read=no_room_read,
            )
            await self.save_metadata(metadata)
        except Exception as e:
            logger.warning(
                failed_event,
                service=self._service,
                error_type=type(e).__name__,
            )

    async def _save_media_metadata(
        self, by_dir: dict[Path, dict[int, dict[str, Any]]]
    ) -> None:
        """Write what ``process_media_queue`` learned about the files it fetched
        (dimensions, length, mute flag) to each member's ``messages.json``.

        Called after every chunk: a file already on disk is not queued again, so
        data held only in memory would be lost when the run stops."""
        if self.manager is None:
            raise RuntimeError("SyncManager not initialized")
        for member_dir, meta in by_dir.items():
            await self.manager.update_message_metadata(
                member_dir / "messages.json", meta
            )

    async def _download_media(
        self,
        session: aiohttp.ClientSession,
        queue: list[dict[str, Any]],
        *,
        on_item: Callable[[bool], Awaitable[None]],
        media_run: MediaRun,
        tracker: Optional[MediaCursorTracker],
        connection_probe: Optional[ConnectionProbe] = None,
    ) -> None:
        """Download ``queue`` in chunks of ``MEDIA_CHUNK_SIZE``.

        After each chunk what it learned about its files is written to
        ``messages.json``, and only then ``tracker`` (None: no cursor is moved)
        settles the chunk: the next sync may not read those messages again.
        ``on_item`` is called once per file, ``media_run`` is given to every
        download call; settling the run is the caller's. Errors propagate
        (``StorageFullError`` from any of the three steps): later chunks are not
        started, earlier ones keep their data and cursors.

        A chunk of ``MEDIA_LOST_CHUNK_MIN`` or more files in which every file was
        reported failed, none of them held by ``media_run`` for a 403, makes
        ``connection_probe`` ask the API (None: never, and nothing is raised).
        Without an answer ``MediaConnectionLost`` is raised
        (``media_connection_lost``). With one, the downloads go on
        (``media_chunk_failed_connection_ok``) and the run does not ask again.
        A file already on disk is reported fetched, so it keeps the run going.
        A media host that is down while the API answers is not detected. A loss
        inside a chunk where some files landed, or in a last chunk under the
        minimum, raises nothing: the run ends as complete with files left out.
        """
        if self.manager is None:
            raise RuntimeError("SyncManager not initialized")
        failed = 0

        async def report(ok: bool) -> None:
            nonlocal failed
            if not ok:
                failed += 1
            await on_item(ok)

        for i in range(0, len(queue), MEDIA_CHUNK_SIZE):
            chunk = queue[i : i + MEDIA_CHUNK_SIZE]
            failed_before, held_before = failed, len(media_run.held)
            learned = await self.manager.process_media_queue(
                session, chunk, item_callback=report, run=media_run
            )
            # Now, not after the last chunk: a stop must not lose it.
            await self._save_media_metadata(learned)
            if tracker is not None:
                tracker.settle(chunk)  # on the loop: it changes the sync state
            if (
                connection_probe is not None
                and not connection_probe.answered_up
                and len(chunk) >= MEDIA_LOST_CHUNK_MIN
                and failed - failed_before == len(chunk)
                and len(media_run.held) <= held_before
            ):
                up = await connection_probe.is_up()
                processed = i + len(chunk)
                logger.warning(
                    "media_chunk_failed_connection_ok"
                    if up
                    else "media_connection_lost",
                    service=self._service,
                    chunk_items=len(chunk),
                    processed=processed,
                    remaining=len(queue) - processed,
                )
                if not up:
                    raise MediaConnectionLost()

    async def _connection_is_up(
        self, client: Client, session: aiohttp.ClientSession
    ) -> bool:
        """Whether the service's API answers: one profile read.

        Only a ``network`` failure (``failure_code``; also no answer within
        ``CONNECTION_PROBE_TIMEOUT``) says no. A refusal, a rate limit, a server
        error or a lost sign-in is an answer
        (``media_connection_probe_failed``).
        """
        try:
            await asyncio.wait_for(
                client.get_profile(session), CONNECTION_PROBE_TIMEOUT
            )
        except Exception as e:
            code = failure_code(e)
            logger.info(
                "media_connection_probe_failed",
                service=self._service,
                error_type=type(e).__name__,
                code=code,
            )
            return code != "network"
        return True

    async def _resume_owed_media(
        self,
        session: aiohttp.ClientSession,
        progress: SyncProgress,
        listed: set[_MemberKey],
        connection_probe: Optional[ConnectionProbe] = None,
    ) -> tuple[set[Path], list[dict[str, Any]]]:
        """Download what an earlier run still owed (``save_owed_media``), then
        remove that list, or cut it down to what only the list remembers.

        Returns the member folders of the files it asked for, and the files that
        are still missing and that no ordinary read would ask for again
        (:func:`_unprotected_media`; ``listed`` are the members of the rooms'
        API lists). The caller widens the windows of their rooms with them and
        keeps them in every list it saves.

        Call it before the run's first ``sync_member``: from then on a cursor may
        be held for other files, and the run's own saves replace the list. The
        ``resuming`` phase is shown only when there is a file to download, and its
        bar starts at the files that are already on disk. Expired and refused
        entries are not part of it, only of the log line (``owed_media_resumed``).

        Cursors move on only when the list is whole (``complete``); otherwise
        (``owed_media_tracker_skipped``) they stay held. A file that fails here,
        or whose link has expired, comes back with the history read when a held
        cursor, a listed member's cursor or an unset flag makes that read ask
        for it, so failures are only logged. The files without any of these are
        the ones returned (``owed_media_unprotected``): they replace the list,
        so a run killed before it read their room loses nothing. No room is
        marked as read and no backfill or letters flag is set here.

        A lost connection (``MediaConnectionLost``) never ends the run here: the
        downloads stop (``owed_media_resume_stopped``, ``reason=network``), the
        list stays as it was, and the same two results are returned, so the rooms
        are read as usual. Whatever else the download raises (a cancel, a full
        drive) propagates (``owed_media_resume_stopped``) and leaves the list as
        it was.
        """
        manager = self.manager
        if manager is None:
            raise RuntimeError("SyncManager not initialized")
        loaded = await asyncio.to_thread(manager.load_owed_media)
        # Not a dict: older mocks/managers. No file, or one that cannot be read
        # (logged by pysaka), has a total of 0; a save or phase 3's end replaces it.
        if not isinstance(loaded, dict) or not loaded["total"]:
            logger.debug(
                "owed_media_resume_skipped", service=self._service, reason="no_list"
            )
            return set(), []
        # The same security check as phase 3's queue.
        items = await asyncio.to_thread(
            self._contained_media, loaded["items"], phase="resume"
        )
        downloaded = failed = 0
        if items:
            tracker = None
            if loaded["complete"]:
                # Every file still owed, also those not downloaded here: a file
                # it does not know cannot hold a cursor.
                tracker = MediaCursorTracker(
                    manager, loaded["items"] + loaded["expired_items"]
                )
            else:
                logger.info(
                    "owed_media_tracker_skipped",
                    service=self._service,
                    reason="incomplete",
                )
            saved = loaded["saved"]
            progress.start_phase(
                "resuming",
                "Finishing Earlier Downloads",
                1,
                saved + len(items),
                "files",
            )
            progress.set_resumed(saved)
            progress.set_completed(saved)

            async def on_item(ok: bool) -> None:
                nonlocal downloaded, failed
                if ok:
                    downloaded += 1
                else:
                    failed += 1
                progress.set_completed(saved + downloaded + failed)

            try:
                # Its own MediaRun, never settled: a link of an earlier run may
                # answer 403 only because it is old, which must not count toward
                # giving the file up.
                await self._download_media(
                    session,
                    items,
                    on_item=on_item,
                    media_run=MediaRun(),
                    tracker=tracker,
                    connection_probe=connection_probe,
                )
            except MediaConnectionLost as e:
                # Reading the rooms tells whether the connection is really gone.
                # The list stays; the run's own saves replace it later.
                unprotected = _unprotected_media(
                    manager, loaded["items"] + loaded["expired_items"], listed
                )
                logger.warning(
                    "owed_media_resume_stopped",
                    service=self._service,
                    reason="network",
                    error_type=type(e).__name__,
                    items=len(items),
                    downloaded=downloaded,
                    failed=failed,
                    carried=len(unprotected),
                )
                return {
                    Path(i["member_dir"]) for i in items if i.get("member_dir")
                }, unprotected
            except BaseException as e:
                logger.warning(
                    "owed_media_resume_stopped",
                    service=self._service,
                    error_type=type(e).__name__,
                    items=len(items),
                    downloaded=downloaded,
                    failed=failed,
                )
                raise
        logger.info(
            "owed_media_resumed",
            service=self._service,
            total=loaded["total"],
            saved=loaded["saved"],
            expired=loaded["expired"],
            refused=loaded["refused"],
            complete=loaded["complete"],
            downloaded=downloaded,
            failed=failed,
        )
        unprotected = _unprotected_media(
            manager, loaded["items"] + loaded["expired_items"], listed
        )
        if unprotected:
            logger.info(
                "owed_media_unprotected",
                service=self._service,
                rooms=len({_room_of(i) for i in unprotected}),
                files=len(unprotected),
            )
            # A save that fails (logged) leaves the whole list: nothing is lost.
            await self._save_owed_media(unprotected)
        else:
            await session_store.finish_off_loop(manager.clear_owed_media)
        return {
            Path(i["member_dir"]) for i in items if i.get("member_dir")
        }, unprotected

    async def _owed_after_downloads(
        self,
        queue: list[dict[str, Any]],
        carried: list[dict[str, Any]],
        listed: set[_MemberKey],
        *,
        read: set[int],
        closed: set[int],
    ) -> list[dict[str, Any]]:
        """What stays in the owed list after phase 3: the missing files that no
        later read would ask for again (:func:`_unprotected_media`).

        Files pysaka has given up do not stay. A ``carried`` file that was not
        queued again stays only when its room was not read: a room in ``read``
        had its chance to queue it, and a ``closed`` one never will.
        The ``carried`` files that do not stay are counted by reason
        (``owed_media_dropped``): ``on_disk``, ``given_up``, ``cursor_held`` (queued
        again, and now her cursor waits for it), ``room_closed``, ``room_read``.
        """
        if self.manager is None:
            raise RuntimeError("SyncManager not initialized")

        def file_of(item: dict[str, Any]) -> tuple[Any, Any]:
            return item.get("state_key"), item.get("message_id")

        waiting = [i for i in carried if _room_of(i) not in read | closed]
        kept = _unprotected_media(self.manager, _with_carried(queue, waiting), listed)
        given_up: set[tuple[Any, Any]] = set()
        if kept or carried:
            given_up = {
                (f"{gid}_{mid}", message_id)
                for gid, mid, message_id in await self._given_up_media(self.manager)
                or ()
            }
        kept = [i for i in kept if file_of(i) not in given_up]

        staying = {file_of(i) for i in kept}
        queued = {file_of(i): i for i in queue}
        dropped = dict.fromkeys(
            ("on_disk", "given_up", "cursor_held", "room_closed", "room_read"), 0
        )
        for item in carried:
            file = file_of(item)
            if file in staying:
                continue
            # Queued again, its folder may have another name by now.
            if media_file_is_present(queued.get(file, item)["path"]):
                dropped["on_disk"] += 1
            elif file in given_up:
                dropped["given_up"] += 1
            elif file in queued:
                dropped["cursor_held"] += 1
            elif _room_of(item) in closed:
                dropped["room_closed"] += 1
            else:
                dropped["room_read"] += 1
        if any(dropped.values()):
            logger.info("owed_media_dropped", service=self._service, **dropped)
        return kept

    async def _save_owed_media(self, queue: list[dict[str, Any]]) -> bool:
        """Save ``queue`` as the list of media still owed, for the next run.

        It replaces the saved list, so ``queue`` must be the run's whole queue
        so far. In a worker thread, which a cancellation waits for: a save that
        landed later could overwrite a newer one. False when it was not saved
        (``owed_media_save_failed``); ``StorageFullError`` is raised.
        """
        if self.manager is None:
            raise RuntimeError("SyncManager not initialized")
        error_type = None
        try:
            # A copy: other rooms go on queueing while the thread reads it.
            saved = await session_store.finish_off_loop(
                self.manager.save_owed_media, list(queue)
            )
        except StorageFullError:
            raise
        except Exception as e:
            saved, error_type = False, type(e).__name__
        if saved is False:  # older mocks/managers may return None
            logger.warning(
                "owed_media_save_failed",
                service=self._service,
                items=len(queue),
                reason="error" if error_type else "write_failed",
                error_type=error_type,
            )
            return False
        return True

    async def _save_owed_media_on_stop(self, queue: list[dict[str, Any]]) -> None:
        """:meth:`_save_owed_media` for a run that is ending early: the files
        queued since the last save hold cursors and would be forgotten.

        Best-effort, a full drive included (``owed_media_save_failed``): the
        error that ended the run stays the outcome.
        """
        try:
            saved = await self._save_owed_media(queue)
        except StorageFullError:
            logger.warning(
                "owed_media_save_failed",
                service=self._service,
                items=len(queue),
                reason="storage",
                error_type="StorageFullError",
            )
            return
        if saved:
            logger.info(
                "owed_media_saved_on_stop", service=self._service, items=len(queue)
            )

    def _media_without_metadata(self, member_dir: Path) -> list[tuple[int, str, Path]]:
        """``(message id, type, path)`` of the member's voices and videos that are
        on disk while their row has no length (or, for a video, no mute flag).

        Blocking. Leaves out paths outside this service's folder and files that
        could not be probed earlier in this app run."""
        try:
            data = json.loads(
                (member_dir / "messages.json").read_text(encoding="utf-8")
            )
        except FileNotFoundError:
            return []
        rows = data.get("messages") if isinstance(data, dict) else None
        found: list[tuple[int, str, Path]] = []
        for row in rows if isinstance(rows, list) else []:
            if not isinstance(row, dict) or not is_int_id(row.get("id")):
                continue
            kind, media_file = row.get("type"), row.get("media_file")
            if kind not in ("voice", "video") or not isinstance(media_file, str):
                continue
            if row.get("media_duration") is not None and (
                kind == "voice" or row.get("is_muted") is not None
            ):
                continue
            path = self.service_data_dir / media_file
            if (
                path not in self._unprobeable_media
                and is_within(self.service_data_dir, path)
                and media_file_is_present(path)
            ):
                found.append((row["id"], kind, path))
        return found

    @staticmethod
    def _probe_media(items: list[tuple[int, str, Path]]) -> dict[int, dict[str, Any]]:
        """Length and mute flag by message id. Blocking. A file without a readable
        length is left out: its mute flag would be a guess."""
        out: dict[int, dict[str, Any]] = {}
        for message_id, kind, path in items:
            meta = get_audio_metadata(path, kind)
            if meta.get("duration") is None:
                continue
            out[message_id] = {"media_duration": meta["duration"]}
            if meta.get("is_muted") is not None:
                out[message_id]["is_muted"] = meta["is_muted"]
        return out

    async def _fill_media_metadata(
        self, member_dir: Path, on_write: Callable[[], None] | None = None
    ) -> int:
        """Fill in the length / mute data that an earlier stopped sync lost for
        files already on disk; returns the number of messages that have it on
        disk now.

        pysaka reads that data only when it downloads a file. File work runs in
        worker threads, ``METADATA_FILL_BATCH`` files per write. pysaka logs a
        failed write but does not report it, so the rows are read again at the
        end and only those that hold the data count; the others are logged
        (``media_metadata_fill_failed``, ``reason=not_written``). ``on_write``
        is called when ``messages.json`` changed, and when a cancellation
        or a full drive arrives after a write began. An error is logged and the
        data stays absent; only a cancellation and ``StorageFullError``
        propagate."""
        items: list[tuple[int, str, Path]] = []
        found: set[int] = set()
        try:
            items = await asyncio.to_thread(self._media_without_metadata, member_dir)
            if not items:
                return 0
            logger.info(
                "media_metadata_fill_started", service=self._service, count=len(items)
            )
            for i in range(0, len(items), METADATA_FILL_BATCH):
                batch = items[i : i + METADATA_FILL_BATCH]
                probed = await asyncio.to_thread(self._probe_media, batch)
                self._unprobeable_media.update(
                    path for message_id, _, path in batch if message_id not in probed
                )
                if probed:
                    found.update(probed)
                    await self._save_media_metadata({member_dir: probed})
        except (asyncio.CancelledError, StorageFullError):
            if found and on_write is not None:
                on_write()
            raise
        except Exception as e:
            logger.warning(
                "media_metadata_fill_failed",
                service=self._service,
                reason="error",
                error_type=type(e).__name__,
            )
        if not items:
            return 0
        filled = 0
        if found:
            try:
                left = await asyncio.to_thread(self._media_without_metadata, member_dir)
                filled = len(found - {message_id for message_id, _, _ in left})
            except asyncio.CancelledError:
                if on_write is not None:
                    on_write()
                raise
            except (OSError, ValueError) as e:
                # Unreadable, so nothing can be counted as written.
                logger.warning(
                    "media_metadata_fill_failed",
                    service=self._service,
                    reason="unreadable",
                    error_type=type(e).__name__,
                )
        if filled < len(found):
            logger.warning(
                "media_metadata_fill_failed",
                service=self._service,
                reason="not_written",
                count=len(found) - filled,
            )
        if filled and on_write is not None:
            on_write()
        logger.info(
            "media_metadata_filled",
            service=self._service,
            probed=len(items),
            filled=filled,
            not_written=len(found) - filled,
        )
        return filled

    def _read_index_pending(self, path: Path) -> dict[_MemberKey, _IndexPending] | None:
        """The entries of ``search_pending.json``; empty when there is no file.
        Blocking. ``None`` when the file exists but cannot be read, logged as
        ``search_pending_unreadable`` (``reason``: ``io_error`` / ``damaged``)."""
        try:
            rows = json.loads(path.read_text(encoding="utf-8"))
            return {
                (row["group"]["id"], row["member"]["id"]): _IndexPending(
                    row["group"], row["member"], bool(row["full_scan"]), row["mark"]
                )
                for row in rows
            }
        except FileNotFoundError:
            return {}
        except (OSError, ValueError, TypeError, KeyError) as e:
            logger.warning(
                "search_pending_unreadable",
                service=self._service,
                reason="io_error" if isinstance(e, OSError) else "damaged",
            )
            return None

    def _change_index_pending(
        self,
        path: Path,
        change: Callable[
            [dict[_MemberKey, _IndexPending]], dict[_MemberKey, _IndexPending]
        ],
    ) -> dict[_MemberKey, _IndexPending] | None:
        """Rewrite ``search_pending.json`` through ``change``; returns the entries
        from before, ``None`` when they could not be read. Blocking. An empty
        result removes the file, except one that could not be read: it stays,
        so the next run learns that entries were lost. A failed write is logged
        (``search_pending_save_failed``) and never raises."""
        with self._index_pending_lock:
            before = self._read_index_pending(path)
            after = change(before or {})
            if after == (before or {}):
                return before
            try:
                if after:
                    path.parent.mkdir(parents=True, exist_ok=True)
                    atomic_write_json(path, [e._asdict() for e in after.values()])
                else:
                    path.unlink(missing_ok=True)
            except Exception as e:
                logger.warning(
                    "search_pending_save_failed",
                    service=self._service,
                    count=len(after),
                    error_type=type(e).__name__,
                )
            return before

    @staticmethod
    def _pending_entries(
        members: dict[_MemberKey, tuple[dict[str, Any], dict[str, Any]]],
        full_scan: set[_MemberKey],
        mark: str,
    ) -> dict[_MemberKey, _IndexPending]:
        """Entries for ``members``, holding only the ids and names the indexer needs."""
        return {
            key: _IndexPending(
                {"id": group["id"], "name": group.get("name", "")},
                {"id": member["id"], "name": member.get("name", "")},
                key in full_scan,
                mark,
            )
            for key, (group, member) in members.items()
        }

    def _start_search_index(
        self,
        members: dict[_MemberKey, tuple[dict[str, Any], dict[str, Any]]],
        full_scan: list[_MemberKey],
        mark: str,
        *,
        keep: frozenset[_MemberKey] = frozenset(),
    ) -> None:
        """Index ``members`` in a tracked background task; never raises.

        Not awaited: the index worker can be busy for minutes with a build.
        Success clears the entries of ``mark`` from ``search_pending.json``
        except those in ``keep`` and those the search service could not read
        (``IndexedCount.unread``); after a failure (or when the app closes
        first) all stay. The next sync of this service indexes what stayed.
        """
        path = self.service_data_dir / SEARCH_PENDING_FILE
        try:
            from backend.services.search_service import get_search_service

            search_svc = get_search_service() if members else None

            async def run() -> None:
                unread: frozenset[_MemberKey] = frozenset()
                if search_svc is not None:
                    try:
                        indexed = await search_svc.index_members(
                            list(members.values()),
                            self._service,
                            full_member_scan=full_scan,
                        )
                    except Exception as e:
                        logger.warning(
                            "Search index update failed (non-fatal)",
                            service=self._service,
                            pending=len(members),
                            error_type=type(e).__name__,
                        )
                        return
                    unread = getattr(indexed, "unread", frozenset())
                    logger.info(
                        "Search index updated",
                        service=self._service,
                        indexed=indexed,
                        unread=len(unread),
                    )
                await session_store.finish_off_loop(
                    self._change_index_pending,
                    path,
                    lambda entries: {
                        key: entry
                        for key, entry in entries.items()
                        if entry.mark != mark or key in keep or key in unread
                    },
                )

            # SVC-M1: tracked, so it is not GC'd mid-run and its exceptions are
            # not lost.
            track_background_task(run(), name="sync_search_index")
        except Exception as e:
            logger.warning(
                "Search index update failed (non-fatal)",
                service=self._service,
                pending=len(members),
                error_type=type(e).__name__,
            )

    def _reset_message_cursor(self) -> None:
        """Delete only the per-member sync cursor (sync_state.json) so a force
        resync re-fetches every member from scratch. Deliberately KEEPS
        sync_metadata.json — it holds the phone->Windows server_unread_count (the
        read/unread cap) and group state, which the re-sync refreshes in place.
        Deleting it made a full resync appear to reset the read state."""
        import os

        state_file = self.service_data_dir / "sync_state.json"
        if state_file.exists():
            with contextlib.suppress(OSError):
                os.unlink(str(state_file))

    def _invalidate_auth_cache(self) -> None:
        """Tell AuthService that this service's stored session just changed.

        The sync saves refreshed tokens and deletes expired sessions through the
        TokenManager directly, which AuthService's in-process cache cannot see.
        Never raises; a failure is logged as ``auth_cache_invalidate_failed``.
        """
        try:
            from backend.api.auth import auth_service

            auth_service.invalidate_session(self._service)
        except Exception as exc:
            logger.warning(
                "auth_cache_invalidate_failed",
                service=self._service,
                error_type=type(exc).__name__,
            )

    def _forget_session(self) -> None:
        """Delete the stored session and drop AuthService's copy. Blocking:
        callers on the event loop run it through ``session_store.finish_off_loop``.

        A failed delete does not raise (``session_forget_failed``, ``error_type``
        only): the caller goes on to report the expired session, which holds
        whether or not the store let go of it."""
        try:
            session_store.delete(
                self._service, tm=session_store.open_store(get_token_manager)
            )
        except Exception as e:
            logger.warning(
                "session_forget_failed",
                service=self._service,
                error_type=type(e).__name__,
            )
        self._invalidate_auth_cache()

    def _store_refreshed(
        self,
        access_token: str,
        refresh_token: Optional[str],
        cookies: Optional[Dict[Any, Any]],
    ) -> None:
        """Save refreshed tokens and drop AuthService's copy. Blocking:
        callers on the event loop run it through ``session_store.finish_off_loop``."""
        session_store.save(
            self._service,
            access_token,
            refresh_token,
            cookies,
            tm=session_store.open_store(get_token_manager),
        )
        refresh_gate.note_saved()
        self._invalidate_auth_cache()

    async def _authenticated_client(self, session: aiohttp.ClientSession) -> Client:
        """Build an authenticated Client for this service, refreshing the token if
        needed. Verifies a failed refresh with a live get_groups call before giving
        up; deletes a truly-expired session and raises SessionExpiredError."""
        async with refresh_gate.hold(self._service):
            config = await self.load_config()
            token = config.get("access_token")
            if not token:
                raise Exception("Not authenticated")

            auth_dir = str(get_session_dir())
            client = Client(
                group=self._get_group(),
                access_token=token,
                cookies=config.get("cookies"),
                app_id=config.get("x-talk-app-id"),
                user_agent=config.get("user-agent"),
                auth_dir=auth_dir,
            )

            # Cancel-safe as a whole: a cookie the service has already replaced
            # must reach the store.
            await refresh_gate.finish_on_cancel(
                self._service, self._refresh_and_store(client, session, token)
            )

        # Only now that the gate is open: a 401 later in the run renews through it.
        return renew_through_gate(client, self._service)

    async def _refresh_and_store(
        self, client: Client, session: aiohttp.ClientSession, token: str
    ) -> None:
        """Refresh ``client`` when its ``token`` is about to expire and save the result.

        Part of :meth:`_authenticated_client`, which holds ``refresh_gate``. When
        the service cannot be asked (pysaka's ``ApiError``), a token that is
        still valid is used as it is; with an expired one the error propagates
        and the run ends as a passing failure. After a refresh that failed, one
        ``get_groups`` call checks the token: only ``SessionExpiredError``
        deletes the stored session, an ``ApiError`` ends the run and keeps it."""
        try:
            await client.refresh_if_needed(session, min_seconds_remaining=300)
        except (SessionExpiredError, RefreshFailedError) as refresh_err:
            logger.warning(
                "Token refresh failed - verifying token validity",
                error_type=type(refresh_err).__name__,
            )
            try:
                test_groups = await client.get_groups(session, include_inactive=False)
                logger.info(
                    "Token is still valid despite refresh failure - continuing",
                    groups_found=len(test_groups),
                )
            except ApiError as unavailable:
                # No answer about the session (refused, 5xx, 429): it is kept.
                logger.warning(
                    "sync_start_verification_unavailable",
                    service=self._service,
                    error_type=type(unavailable).__name__,
                    status_code=getattr(unavailable, "status_code", None),
                )
                raise
            except SessionExpiredError:
                logger.error("Token verification confirmed session is expired")
                await session_store.finish_off_loop(self._forget_session)
                raise
        except ApiError as unavailable:
            # The service could not be asked (network, 5xx, 429): that says
            # nothing about the session, so nothing is deleted or reported.
            remaining = client.get_token_expiry_seconds()
            token_valid = remaining is not None and remaining > 0
            logger.warning(
                "sync_start_renewal_unavailable",
                service=self._service,
                error_type=type(unavailable).__name__,
                token_valid=token_valid,
            )
            if not token_valid:
                raise

        if client.access_token != token:
            logger.info(
                "Tokens refreshed during auth check - saving to storage",
                extra={
                    "has_new_cookies": bool(client.cookies),
                    "cookie_count": len(client.cookies) if client.cookies else 0,
                    "cookie_keys": list(client.cookies.keys())
                    if client.cookies
                    else [],
                },
            )
            try:
                access_token = client.access_token
                if access_token is None:
                    logger.warning(
                        "No access token to persist after refresh; skipping save"
                    )
                else:
                    await session_store.finish_off_loop(
                        self._store_refreshed,
                        access_token,
                        client.refresh_token,
                        client.cookies,
                    )
                    logger.info("Refreshed tokens saved successfully to TokenManager")
            except Exception as e:
                # the type only (no text, no traceback): the error comes
                # from the credential store
                logger.error(
                    "Failed to save refreshed tokens", error_type=type(e).__name__
                )
        else:
            logger.debug("Token unchanged after refresh check, no save needed")

    async def start_sync(
        self,
        include_inactive: bool = True,
        force_resync: bool = False,
        initial_limit: int = DEFAULT_INITIAL_MESSAGE_LIMIT,
    ) -> bool:
        """
        Main sync function.
        - include_inactive: True to sync offline members too
        - force_resync: True to delete previous sync state and fetching fresh logic
        - initial_limit: On a member's initial (cursor-less) sync, keep only the
          newest N messages; 0 (the default) means unlimited — keep full history.
          Not applied in a room whose one-time history scan runs in this sync,
          nor to extra room authors (not in the room's member list): both
          always keep full history, or the scan could never complete.

        Returns True only when the sync completed (``progress.complete()``,
        including "no groups" and a run that left some rooms or files for the
        next sync), which proves the session works. Returns False
        when a sync was already running, configuration is incomplete, the used
        output folder is gone (error code ``folder_missing``), the room list
        holds no usable row (``server_error``), or a
        generic error was swallowed (reported through ``progress.error``).
        ``SessionExpiredError`` / ``RefreshFailedError`` / cancellation raise.

        A full output drive (``StorageFullError``, from any write) ends the run
        with error code ``storage`` (``sync_stopped``): no room is counted as
        left out, and neither ``last_sync``, ``last_partial_sync`` nor the
        first-sync marker moves. The exceptions are the two best-effort steps
        after those are saved, which only stop, so the run ends as it would
        have: the subscription starts (``subscription_starts_failed``) and the
        length / mute fill (``media_data_fill_stopped``).

        A connection that goes away during the downloads of phase 3
        (``MediaConnectionLost``, see :meth:`_download_media`) ends the run the
        same way with error code ``network`` (``sync_stopped``): the files still
        owed stay listed, no failed try is settled and ``last_sync`` does not
        move. The first-sync marker is set when no room was left out
        (:meth:`_mark_history_read`). While resuming it only ends those downloads.
        A media host that is down while the API answers is not detected. A loss
        inside a chunk where some files landed, or in a last chunk under
        ``MEDIA_LOST_CHUNK_MIN``, ends as "complete with files left out".

        An interrupted run keeps what it finished: a room read for the first
        time is marked as read in phase 2 (after phase 3 when an author outside
        its member list queued media), each member's cursor moves as her
        media lands, and the media still owed is saved (``save_owed_media``)
        after every room, before the downloads and when the run stops early.
        Once phase 3 has run to its end the list is removed, except for files
        that are still missing and that no later sync would ask for again
        (:func:`_unprotected_media`, ``owed_media_kept``).

        A run that finds such a list downloads those files first, between phases
        1 and 2 (``resuming``, see :meth:`_resume_owed_media`), so most rooms
        need only their newest messages. A run that stops in that phase leaves
        the list as it was. Files that fail there and are in that exception stay
        in the list until their room was read, from a window that reaches them.
        """
        if self.running:
            # The coordinator runs one job at a time, so this means a stale flag:
            # end the run visibly instead of leaving the tracker at "Starting".
            logger.warning(
                "sync_skipped", service=self._service, reason="already_running"
            )
            progress_manager.get(self._service).error(
                "Sync already running", code="already_running"
            )
            return False

        self.running = True
        # Claim ownership of this run (SVC-C1): bump the generation token and
        # register the running task so cancel() can target it and a stale run's
        # finally can detect it no longer owns self.running.
        self._generation += 1
        my_generation = self._generation
        self._task = asyncio.current_task()
        progress = progress_manager.get(self._service)
        # Rooms whose one-time history scan archived every author's messages
        # in phase 2, but with media that a later sync might not ask for again,
        # each with the reason: someone had a cursor before this run (older
        # files do not hold it: ``earlier_cursors``) or an extra author queued
        # media (``extra_author_media``). Marked scanned only after phase 3
        # (media) finishes, so a sync that stops before then scans them again
        # and those files are not stranded. Every other room is marked in
        # phase 2 (see _mark_scanned_rooms).
        scan_complete_gids: dict[int, Optional[str]] = {}
        # Every media file this run queued. Not what an earlier run still owed
        # (_resume_owed_media): while this is empty no stop replaces its list.
        media_queue: list[dict[str, Any]] = []
        # Whether the saved list of owed media needs nothing more from this
        # run: it holds the whole queue, or the downloads are over.
        owed_settled = False
        # Missing files of an earlier run that only the saved list remembers
        # (_resume_owed_media). In every save of this run, and while media_queue
        # is empty the saved list holds at least these (all of the old list when
        # the connection was lost while resuming).
        carried: list[dict[str, Any]] = []
        # S3 (spec 2026-11-10): media of past-message backfills and letter cards
        # is queued for phase 3 (pysaka media_queue) and their flags / cursors
        # are applied by finalize_deferred_media once phase 3 ran.
        deferred_media: list[int] = [0]
        deferred_finalized = False
        # Per-sync 429 circuit breaker: once any call of a room is rate limited,
        # rooms that have not fetched their timeline yet are deferred to the
        # next sync (no cursor moves, no scan mark) instead of piling on.
        rate_limited = asyncio.Event()
        deferred_gids: list[int] = []
        # Rooms this run could not read in full; the next sync tries them again.
        # With the files that failed, they decide whether the end may be called
        # complete and whether ``last_sync`` moves.
        left_out_gids: set[int] = set()
        # The failures behind them, for the first-sync marker (_run_counts).
        room_errors: list[BaseException] = []
        left_out: dict[str, int] | None = None
        # C3: a popup call reserved by _notify_new_messages; dispatched after
        # its voice downloads, or abandoned if the run stops first.
        pending_call: PendingCall | None = None
        call_dispatched = False
        call_abort_reason = "sync_failed"
        # Marks the service dir as being written while this run is in flight,
        # so Memories reads serve the stored index instead of rebuilding on
        # every messages.json write (closed in the finally below).
        index_writer = contextlib.ExitStack()
        # Whether the writing mark was opened, and whether the run completed
        # (its refresh then asks for the recap pass; see the finally below).
        writing = False
        completed = False
        # Set when phase 2 may start writing messages: the mark of this run's
        # entries in search_pending.json, until its index job was started.
        index_mark: str | None = None
        index_started = False
        # Where the run is, for sync_stopped.
        phase = "starting"

        try:
            # Load Configuration FIRST - needed for force_resync and all subsequent operations
            app_settings = await self.load_app_settings()
            if not app_settings.get("is_configured"):
                logger.warning(
                    "Sync skipped - configuration incomplete",
                    is_configured=app_settings.get("is_configured"),
                    has_output_dir=bool(app_settings.get("output_dir")),
                )
                progress.error("not_configured", code="not_configured")
                return False

            # Before anything below can make the folder again, empty. The tray
            # and queued jobs do not pass the API's guard.
            if await first_sync.archive_folder_missing(app_settings):
                logger.warning(
                    "sync_skipped",
                    service=self._service,
                    reason="folder_missing",
                    origin="start_sync",
                )
                progress.error("folder_missing", code="folder_missing")
                return False
            # An archive from before the marker is recognised before this run
            # records a sync of its own.
            await first_sync.recognise_if_due(app_settings)

            self._resolve_service_paths(app_settings)
            assert self.metadata_file is not None  # set by _resolve_service_paths
            logger.info(
                "sync_free_space",
                service=self._service,
                **await asyncio.to_thread(free_space_log_fields, self.output_dir),
            )
            # Read before this run writes anything: a damaged file is replaced
            # at the end, which then must set the first-sync marker.
            metadata_unreadable = await asyncio.to_thread(
                first_sync.metadata_unreadable, self.metadata_file, self._service
            )
            index_writer.enter_context(memory_index_sync_writing(self.service_data_dir))
            writing = True

            # Handle Force Resync: reset only the per-member message cursor so every
            # member is re-fetched from scratch. Do NOT delete sync_metadata.json —
            # it holds the phone->Windows server_unread_count (the read/unread cap)
            # and group state, which the re-sync refreshes in place. Deleting it made
            # a full resync un-mask messages the user had already read (the read
            # state appeared to reset).
            if force_resync:
                logger.info("Force Resync requested. Resetting message cursor...")
                self._reset_message_cursor()

            # Detect if fresh sync for THIS service (empty service dir or just metadata)
            existing_files = (
                list(self.service_data_dir.iterdir())
                if self.service_data_dir.exists()
                else []
            )
            existing_content = [
                f
                for f in existing_files
                # "account" is written by archive_account_profile early in every
                # sync, so a first sync that failed afterwards must stay fresh.
                if f.name
                not in [
                    "sync_metadata.json",
                    "sync_state.json",
                    SEARCH_PENDING_FILE,
                    "account",
                ]
            ]
            is_fresh = len(existing_content) == 0

            logger.info(
                "sync_start",
                service=self._service,
                is_fresh=is_fresh,
                connector_limit=20,
            )

            connector = aiohttp.TCPConnector(limit=20)
            async with aiohttp.ClientSession(connector=connector) as session:
                client = await self._authenticated_client(session)
                # Asked at most until it first answers, by all downloads of the run.
                connection = ConnectionProbe(
                    lambda: self._connection_is_up(client, session)
                )

                # Create fresh SyncManager each sync (don't cache stale client)
                # Use service_data_dir so sync_state.json is per-service
                self.manager = SyncManager(client, self.service_data_dir)

                sync_t0 = time.monotonic()
                phase = "scanning"
                progress.start_phase("scanning", "Scanning Groups", 1, 0, "group")
                # Honor the include_inactive flag (SVC-I9): True fetches both
                # online and offline members; False limits to active ones.
                raw_groups = await client.get_groups(
                    session, include_inactive=include_inactive
                )
                groups = _int_id_rows(raw_groups, kind="group", service=self._service)

                if not groups:
                    logger.info("No groups found!")
                    # An account without rooms: nothing to fetch, so the first
                    # sync is complete. Only a truly empty answer says that.
                    reason = None
                    if not (isinstance(raw_groups, list) and not raw_groups):
                        reason = "groups_answer_malformed"
                    else:
                        metadata = await self.load_metadata(self.metadata_file)
                        if metadata_unreadable or self._default_over_file(metadata):
                            reason = "metadata_unreadable"  # the file is left alone
                    if reason is not None:
                        logger.warning(
                            "first_sync_not_marked",
                            service=self._service,
                            reason=reason,
                        )
                        if reason == "groups_answer_malformed":
                            # Not a sync of nothing: the answer was not usable.
                            raise ApiError("No usable row in the room list")
                    else:
                        first_sync.record_run(
                            metadata,
                            set(),
                            datetime.now(timezone.utc).isoformat(),
                            service=self._service,
                        )
                        if metadata.get("last_sync") is None:
                            metadata.pop("last_sync", None)  # never written as None
                        # The save makes the folder, so it is recorded as used.
                        self.output_dir.mkdir(parents=True, exist_ok=True)
                        await first_sync.record_root_seen(
                            self.output_dir,
                            app_settings.get(first_sync.ROOT_SEEN_KEY),
                        )
                        await self.save_metadata(metadata)
                    progress.complete()
                    return True

                # pysaka 0.4.5: own nickname + avatar (for the chat's letter
                # bubbles). Personal fields are never stored by pysaka.
                try:
                    await self.manager.archive_account_profile(session)
                except (SessionExpiredError, RefreshFailedError, StorageFullError):
                    raise
                except Exception as e:
                    logger.warning(
                        "account_profile_failed", error_type=type(e).__name__
                    )

                progress.set_completed(len(groups))
                # Build task list
                tasks = []
                metadata = await self.load_metadata(self.metadata_file)

                phase = "discovering"
                progress.start_phase(
                    "discovering", "Discovering", 1, len(groups), "group"
                )

                # Build group-level server state (merge into existing, never delete)
                if "server_groups" not in metadata:
                    metadata["server_groups"] = {}
                for g in groups:
                    gid_str = str(g["id"])
                    sub = g.get("subscription", {})
                    sub_state = sub.get("state") if sub else None
                    metadata["server_groups"][gid_str] = {
                        "state": g.get("state", "open"),
                        "is_active": sub_state in ("active", "cancelled")
                        if g.get("state") != "closed"
                        else False,
                        # Server-side unread count (phone -> Windows signal). The API
                        # omits the field when zero, so a missing value means 0 here.
                        "unread_count": int(g.get("unread_count", 0)),
                    }

                rooms_read = 0
                for g in groups:
                    # S2: the discovering bar moves once per group handled
                    # (closed, failed or read), so it reaches its total.
                    progress.update(1)
                    # Skip closed groups — their timeline/members return 404
                    if g.get("state") == "closed":
                        continue

                    # Isolate per-group member-list failures (5xx/timeout raise
                    # ApiError) so one group cannot abort the whole sync before
                    # phase 2; its server_groups status above is still recorded.
                    # Auth failures propagate so the UI can prompt re-login.
                    try:
                        members = await client.get_members(session, g["id"])
                    except (
                        SessionExpiredError,
                        RefreshFailedError,
                        StorageFullError,
                    ):
                        raise
                    except Exception as e:
                        logger.error(
                            "group_members_failed",
                            group_id=g["id"],
                            error_type=type(e).__name__,
                            status_code=getattr(e, "status_code", None),
                        )
                        left_out_gids.add(g["id"])
                        room_errors.append(e)
                        continue
                    rooms_read += 1
                    members = _int_id_rows(
                        members, kind="member", service=self._service
                    )
                    for m in members:
                        tasks.append(
                            {
                                "group": g,
                                "member": m,
                            }
                        )

                        # Update per-member sync bookkeeping (no status flags)
                        key = f"{g['id']}_{m['id']}"
                        if key not in metadata["groups"]:
                            metadata["groups"][key] = {
                                "group_id": g["id"],
                                "group_name": g.get("name"),
                                "group_thumbnail": g.get("thumbnail"),
                                "member_id": m["id"],
                                "member_name": m.get("name"),
                                "last_message_id": None,
                                "thumbnail": m.get("thumbnail"),
                                "portrait": m.get("portrait"),
                            }
                        else:
                            metadata["groups"][key]["group_name"] = g.get("name")
                            metadata["groups"][key]["member_name"] = m.get("name")
                            metadata["groups"][key]["thumbnail"] = m.get("thumbnail")
                            metadata["groups"][key]["portrait"] = m.get("portrait")
                            metadata["groups"][key]["group_thumbnail"] = g.get(
                                "thumbnail"
                            )

                total_members = len(tasks)
                self.output_dir.mkdir(parents=True, exist_ok=True)
                await first_sync.record_root_seen(
                    self.output_dir, app_settings.get(first_sync.ROOT_SEEN_KEY)
                )

                closed_count = sum(1 for g in groups if g.get("state") == "closed")
                logger.info(
                    "phase1_complete",
                    elapsed=f"{time.monotonic() - sync_t0:.1f}s",
                    groups=len(groups),
                    closed_groups=closed_count,
                    active_groups=len(groups) - closed_count,
                    total_members=total_members,
                )

                saved_early = await self._save_discovered_metadata(metadata)

                # Not one open room answered: nothing can be synced, so this is
                # a failure, never a sync that completed with nothing to do.
                if room_errors and rooms_read == 0:
                    await self._record_failed_run(
                        metadata,
                        room_errors,
                        left_out_gids,
                        saved_early=saved_early,
                    )
                    raise RuntimeError(
                        "No room's member list could be read"
                    ) from room_errors[0]

                # What an earlier run still owed. Before the first sync_member,
                # and the cursors it releases narrow the windows of phase 2.
                phase = "resuming"
                listed = {(t["group"]["id"], t["member"]["id"]) for t in tasks}
                resumed_dirs, carried = await self._resume_owed_media(
                    session, progress, listed, connection_probe=connection
                )

                # Phase 2: Sync Members (Group-Level Timeline Fetch)
                # Instead of fetching the group timeline once per member (N API calls),
                # fetch once per group and distribute to all members (1 API call).
                phase2_t0 = time.monotonic()
                phase = "syncing"
                progress.start_phase(
                    "syncing", "Collecting Metadata", 2, total_members, "members"
                )

                if self.manager is None:
                    raise RuntimeError("SyncManager not initialized")

                # Group tasks by group_id for batch fetching
                tasks_by_group: dict[int, list[dict[str, Any]]] = defaultdict(list)
                for task in tasks:
                    tasks_by_group[task["group"]["id"]].append(task)

                # Members whose pre-subscription messages were recovered by
                # backfill, keyed by (group_id, member_id) -> (group, member).
                # Kept apart from the per-member "new" counts: old messages
                # must be searchable but never reported as new (notifications,
                # totals). Holding the dicts means members of a group that
                # failed later are still indexed.
                backfilled_members: dict[
                    tuple[int, int], tuple[dict[str, Any], dict[str, Any]]
                ] = {}
                # Members for whom sync_member wrote rows, and those whose rows
                # may be half written if the run is cancelled right now.
                written_members: dict[
                    _MemberKey, tuple[dict[str, Any], dict[str, Any]]
                ] = {}
                members_in_progress: dict[
                    _MemberKey, tuple[dict[str, Any], dict[str, Any]]
                ] = {}
                # What earlier runs wrote and could not index. When their list
                # is unreadable, every member of this run is owed instead.
                carried_index: dict[_MemberKey, _IndexPending] = {}
                owe_every_member = False

                def members_to_index() -> tuple[
                    dict[_MemberKey, tuple[dict[str, Any], dict[str, Any]]],
                    list[_MemberKey],
                ]:
                    # The members to index, and those among them whose rows may
                    # lie below their newest indexed one.
                    members = {
                        **{k: (e.group, e.member) for k, e in carried_index.items()},
                        **members_in_progress,
                        **backfilled_members,
                        **written_members,
                    }
                    full = dict.fromkeys(backfilled_members)
                    full.update(dict.fromkeys(members_in_progress))
                    full.update(
                        dict.fromkeys(
                            k for k, e in carried_index.items() if e.full_scan
                        )
                    )
                    return members, list(full)

                # Every API member of this sync by id: names for room authors
                # missing from a room's own member list (pysaka extra_room_members).
                name_hints = {t["member"]["id"]: t["member"] for t in tasks}
                # One-time room history scans re-read whole timelines; run them one
                # at a time (paced, see below) to stay under the API rate limit.
                scan_sem = asyncio.Semaphore(1)
                # S2: while a room holds scan_sem, the detail line shows that
                # room; member completions elsewhere only move the counter.
                scan_holder: list[Optional[int]] = [None]
                # pysaka 0.4.6: rooms whose history was never fully read are
                # re-read once from the start (ignoring cursors) so authors
                # missing from their member list and any gaps are archived.
                # A flag that cannot be read counts as "not scanned": a
                # redundant scan is safe, failing the whole sync is not.
                scan_gids: set[int] = set()
                for gid in tasks_by_group:
                    try:
                        scanned = self.manager.history_scanned(gid)
                    except Exception as e:
                        logger.warning(
                            "room_scan_flag_unreadable",
                            group_id=gid,
                            error_type=type(e).__name__,
                        )
                        scanned = False
                    if not scanned:
                        scan_gids.add(gid)
                # (group_id, member_id) -> rows of recovered history: every
                # author of a room scanned in this sync, and extra authors with
                # no cursor before it. Log diagnostics only (recovered_members /
                # recovered_rows_excluded); reported new-message totals come
                # from the collector below, to which scan calls contribute 0.
                reported_new: dict[tuple[int, int], int] = {}
                # Messages that were genuinely new on disk this run, fed by
                # pysaka's on_new_messages callback (incremental calls only).
                # It is the sole source of the new-message totals, and after
                # phase 2 _notify_new_messages plans and sends this run's
                # toasts from its entries().
                collector = NewMessageCollector(self._service)

                def note_rate_limited(gid: int, err: RateLimitedError) -> None:
                    # Trip the per-sync breaker; logged once per sync.
                    if not rate_limited.is_set():
                        rate_limited.set()
                        logger.warning(
                            "sync_rate_limited",
                            group_id=gid,
                            retry_after=err.retry_after,
                        )

                # The first full-drive error of phase 2. Rooms run concurrently;
                # cancelling them could return while pysaka's worker threads
                # still write, so each stops itself at its next checkpoint.
                disk_full: StorageFullError | None = None

                # Also the timeline fetches' per-page progress_callback.
                def stop_if_disk_full(*_page: object) -> None:
                    if disk_full is not None:
                        raise StorageFullError() from disk_full

                # Rooms finish side by side and every save replaces the list: one
                # at a time, each with the queue as it is at its turn, so an older
                # and shorter list never lands last.
                owed_lock = asyncio.Lock()
                # Rooms whose member loop finished after queueing media. The list
                # also stores each member's cursor hold, which sync_member sets
                # only after an await that follows the queueing: another room can
                # save her files with her old hold meanwhile, and the next run
                # would then take the whole list as incomplete.
                owed_rooms_done = 0
                # Queue length and owed_rooms_done at the last successful save.
                # Nothing leaves the queue in phase 2, so the same pair is the
                # same files with the same holds.
                owed_saved = (0, 0)

                async def save_owed_after_room() -> None:
                    nonlocal owed_saved
                    async with owed_lock:
                        # Nothing to add to the last save, or a full drive: the
                        # run is stopping and saves once more at its end. Taken
                        # before the save: a room that finishes during it counts
                        # as not saved.
                        current = (len(media_queue), owed_rooms_done)
                        if current == owed_saved or disk_full is not None:
                            return
                        if await self._save_owed_media(
                            _with_carried(media_queue, carried)
                        ):
                            owed_saved = current

                def defer_room(
                    gid: int, scan: bool, n_tasks: int
                ) -> list[tuple[dict[str, Any], int]]:
                    # Nothing fetched, so no cursor moves and no scan mark: the
                    # next sync retries the room (and its scan) from scratch.
                    deferred_gids.append(gid)
                    room_errors.append(RateLimitedError("room deferred"))
                    left_out_gids.add(gid)
                    # Count its members as handled so the member bar completes.
                    progress.update(n_tasks)
                    logger.warning(
                        "room_sync_deferred",
                        group_id=gid,
                        reason="rate_limited",
                        scan=scan,
                    )
                    return []

                def record_members_without_rows(
                    gid: int,
                    api_runs: list[tuple[dict[str, Any], Optional[str]]],
                    api_counts: dict[int, Any],
                    room_counts: list[Any],
                    all_messages: list[dict[str, Any]],
                    *,
                    full_fetch: bool,
                    scan: bool,
                ) -> None:
                    # SVC-I2, for listed members with no row in the room. Call
                    # only after the room's fetch returned and its member loop
                    # finished without raising. A fetch that returns rows is
                    # complete for its window (pysaka fails closed; only a
                    # failed or empty first page of an incremental fetch
                    # returns [], and [] never moves a cursor here).
                    #
                    # Rule A (full fetch only): an API member who had no
                    # cursor, for whom sync_member returned exactly 0 and left
                    # no cursor, and who authored no fetched row, gets as her
                    # cursor min(room's newest published_at, UTC now) minus the
                    # overlap, with last_message_id 0. The margin keeps a first
                    # post of hers published just before that row but visible
                    # only later; the clock cap keeps a row dated ahead of the
                    # clock from putting her cursor in the future.
                    #
                    # Rule B (every fetch): a member rule A recorded keeps
                    # last_message_id 0 until sync_member writes a row of hers
                    # (pysaka then stores the real max id; a message id of 0
                    # would read as "no message" here). While she has no
                    # row, her cursor would stay where rule A put it and the
                    # room's window (oldest cursor - overlap) would grow with
                    # everyone else's messages. The window starts at or before
                    # her cursor - overlap, so no row of hers in it means no
                    # visible message of hers at or after her cursor; her
                    # cursor moves forward to the same capped value as rule A
                    # (never backwards; compared as strings, as pysaka does).
                    #
                    # Healing: a no-row member (rule B) with a row of hers in
                    # the window that sync_member did not write (it returned
                    # 0) has her cursor cleared through update_sync_state, so
                    # the next sync fetches the room in full and sync_member
                    # writes every row of hers.
                    # "rows_before_cursor": every such row is older than her
                    # cursor and sync_member filtered by it (pysaka keeps rows
                    # at/after it), i.e. the row became visible after the fetch
                    # that set the cursor. "rows_not_written": a row it was
                    # handed was not written (pysaka returns 0 on a failed
                    # rename, write or other error; this code cannot tell
                    # which). In a history-scan room sync_member ignores the
                    # cursor and is handed every row of hers, so there it is
                    # always "rows_not_written". A cursor-less member with
                    # unwritten rows stays cursor-less, so the room stays on
                    # full fetch until the write succeeds; that warning repeats
                    # each sync, so only its first in an app run is a WARNING
                    # (repeats at debug). This includes a member whose only
                    # rows are ones pysaka skips as empty (it clears her cursor
                    # itself): slow, never lossy.
                    #
                    # Both rules write a message count of 0: true for a member
                    # with no row, but an entry hand-edited to id 0 next to
                    # stored messages would lose pysaka's count-mismatch check
                    # (pysaka has no public getter for the stored count).
                    # Nothing else is written for her: no metadata, no count.
                    if self.manager is None:
                        raise RuntimeError("SyncManager not initialized")
                    from pysaka.roster import author_id

                    # A result that is not an int, for any member run in the
                    # room (roster members and extra authors), means it did not
                    # run cleanly; the room fails below (its new-message sum),
                    # so touch no cursor in it.
                    not_run = sum(1 for c in room_counts if type(c) is not int) + sum(
                        1
                        for task, _ in api_runs
                        if task["member"]["id"] not in api_counts
                    )
                    if not_run:
                        logger.debug(
                            "room_members_without_messages_skipped",
                            group_id=gid,
                            reason="not_run",
                            members=not_run,
                        )
                        return
                    rows_by_author: dict[int, list[str]] = defaultdict(list)
                    for m in all_messages:
                        rows_by_author[author_id(m)].append(m.get("published_at") or "")
                    margin = _room_cursor_with_margin(all_messages)
                    for task, member_ts in api_runs:
                        member_id = task["member"]["id"]
                        count = api_counts[member_id]
                        mine = rows_by_author.get(member_id, [])
                        if member_ts is None:
                            # Rule A.
                            if not full_fetch:
                                continue
                            if self.manager.get_last_ts(gid, member_id) is not None:
                                continue  # sync_member recorded her cursor
                            event = "room_member_without_messages_unrecorded"
                            if count != 0:
                                reason = "written_without_cursor"
                            elif mine:
                                key = (
                                    gid,
                                    member_id,
                                    "rows_not_written",
                                    "stays_cursorless",
                                )
                                repeat = key in self._rows_missed_warned
                                self._rows_missed_warned.add(key)
                                (logger.debug if repeat else logger.warning)(
                                    "room_member_rows_missed",
                                    group_id=gid,
                                    member_id=member_id,
                                    reason="rows_not_written",
                                    rows=len(mine),
                                    oldest=min(mine),
                                    action="stays_cursorless",
                                    repeat=repeat,
                                )
                                continue
                            elif not all_messages:
                                reason = "empty_room"
                            elif margin is None:
                                reason = "no_timestamp"
                            else:
                                newest_ts, cursor, capped = margin
                                self.manager.update_sync_state(
                                    gid, member_id, 0, 0, last_ts=cursor
                                )
                                logger.info(
                                    "room_member_without_messages_recorded",
                                    group_id=gid,
                                    member_id=member_id,
                                    cursor=cursor,
                                    newest=newest_ts,
                                    full_rows=len(all_messages),
                                    **({"capped": "clock"} if capped else {}),
                                )
                                continue
                        else:
                            # Rule B and healing.
                            last_id = self.manager.get_last_id(gid, member_id)
                            if type(last_id) is not int or last_id != 0:
                                continue  # a member with messages
                            current = self.manager.get_last_ts(gid, member_id)
                            if current is None:
                                continue  # pysaka cleared it; rule A next sync
                            event = "room_member_without_messages_held"
                            if count != 0:
                                reason = "written_id_zero"
                            elif mine:
                                # Outside a scan sync_member filtered with
                                # member_ts; in a scan it was handed them all.
                                before = not scan and all(ts < member_ts for ts in mine)
                                self.manager.update_sync_state(
                                    gid, member_id, 0, 0, last_ts=None
                                )
                                logger.warning(
                                    "room_member_rows_missed",
                                    group_id=gid,
                                    member_id=member_id,
                                    reason=(
                                        "rows_before_cursor"
                                        if before
                                        else "rows_not_written"
                                    ),
                                    rows=len(mine),
                                    oldest=min(mine),
                                    cursor=member_ts,
                                    action="cursor_cleared",
                                )
                                continue
                            elif not all_messages:
                                reason = "empty_room"
                            elif margin is None:
                                reason = "no_timestamp"
                            else:
                                newest_ts, cursor, capped = margin
                                if cursor > current:
                                    self.manager.update_sync_state(
                                        gid, member_id, 0, 0, last_ts=cursor
                                    )
                                    logger.debug(
                                        "room_member_without_messages_advanced",
                                        group_id=gid,
                                        member_id=member_id,
                                        cursor=cursor,
                                        newest=newest_ts,
                                        **({"capped": "clock"} if capped else {}),
                                    )
                                # else: not later, the ordinary case; no line.
                                continue
                        logger.debug(
                            event,
                            group_id=gid,
                            member_id=member_id,
                            reason=reason,
                        )

                async def sync_group(
                    gid: int, group_tasks: list[dict[str, Any]]
                ) -> list[tuple[dict[str, Any], int]]:
                    # Deferral after a 429 applies only to rooms that have not
                    # started their timeline fetch. Rooms run concurrently, so
                    # in practice those are scan rooms still waiting on
                    # scan_sem; rooms already fetching finish, or fail on their
                    # own (pysaka fails timeline requests fast after a 429)
                    # before any cursor moves.
                    nonlocal disk_full
                    try:
                        room_results = await sync_room(gid, group_tasks)
                        # After the room's own work, so the thread hop never
                        # falls between two steps of a room.
                        await save_owed_after_room()
                        return room_results
                    except StorageFullError as e:
                        # members_in_progress keeps hers: rows may be written
                        # and the rest not, so they stay to be indexed.
                        disk_full = disk_full or e
                        raise
                    except Exception as e:
                        if isinstance(e, RateLimitedError):
                            note_rate_limited(gid, e)
                        # It ended by itself, so nothing is half written.
                        for key in [k for k in members_in_progress if k[0] == gid]:
                            del members_in_progress[key]
                        raise

                async def sync_room(
                    gid: int, group_tasks: list[dict[str, Any]]
                ) -> list[tuple[dict[str, Any], int]]:
                    nonlocal owed_rooms_done
                    if self.manager is None:
                        raise RuntimeError("SyncManager not initialized")

                    g_t0 = time.monotonic()
                    group = group_tasks[0]["group"]
                    g_name = group.get("name", "?")
                    scan = gid in scan_gids
                    stop_if_disk_full()
                    if rate_limited.is_set():
                        return defer_room(gid, scan, len(group_tasks))

                    # Find the oldest timestamp cursor across all members, and
                    # below across the room's extra authors whose cursor is held.
                    # Only consider SYNCED members; unsynced ones (last_ts=None)
                    # will naturally get all prefetched messages in sync_member
                    # (its filter passes everything when last_ts is None), and
                    # sync_member's own update_sync_state records the correct
                    # cursor after processing.
                    since_timestamps = [
                        self.manager.get_last_ts(gid, t["member"]["id"])
                        for t in group_tasks
                    ]
                    synced_ts = [s for s in since_timestamps if s is not None]
                    # The room's other authors are synced from the same rows, and
                    # pysaka works a cursor out from the rows it is handed: the
                    # window must not start after a cursor of theirs that missing
                    # media holds, or that media would never be asked for again.
                    # A cursor without a hold never lowers the window: a graduated
                    # member's stays at her last post, so every sync would read
                    # years of the room again. Her newest message can still miss
                    # its file without a hold; ``carried`` names those files.
                    extra_cursors, held_cursors = _extra_author_cursors(
                        self.manager, gid, {t["member"]["id"] for t in group_tasks}
                    )
                    none_count = len(since_timestamps) - len(synced_ts)

                    # SVC-I2: a group that mixes SYNCED (has cursor) and UNSYNCED
                    # (no cursor) members must be fetched in full. Using
                    # min(synced cursors) - overlap returns only recent messages,
                    # but the unsynced members need their COMPLETE history —
                    # sync_member records their cursor from what it writes, so
                    # anything not in this fetch is lost forever.
                    # sync_member records no cursor for a listed member with no
                    # row in the room (she posts elsewhere), which on its own
                    # would keep the room "mixed" and re-read in full on every
                    # sync. So after a full
                    # fetch whose member loop finished, such a member gets the
                    # room's newest published_at minus SYNC_OVERLAP_SECONDS as
                    # her cursor, and every later sync moves it forward the same
                    # way while she has no row, so the window follows the room
                    # (rules A and B in record_members_without_rows below); a
                    # fetch that returns is complete (pysaka fails closed).
                    if synced_ts and none_count == 0:
                        # Files of extra authors that only the owed list knows:
                        # the window must reach them, or nothing queues them.
                        owed = [i for i in carried if _room_of(i) == gid]
                        owed_ts = [i["timestamp"] for i in owed]
                        min_ts = min([*synced_ts, *held_cursors, *owed_ts])
                        earlier_authors = sum(
                            1 for ts in held_cursors if ts < min(synced_ts)
                        )
                        if earlier_authors and not scan:
                            logger.info(
                                "room_window_widened",
                                group_id=gid,
                                authors=earlier_authors,
                                reason="held_cursor",
                            )
                        if not scan and any(ts < min(synced_ts) for ts in owed_ts):
                            logger.info(
                                "room_window_widened",
                                group_id=gid,
                                authors=len({i["state_key"] for i in owed}),
                                reason="unprotected_media",
                            )
                        # Subtract overlap to catch boundary messages
                        try:
                            dt = datetime.fromisoformat(min_ts.replace("Z", "+00:00"))
                            min_since_ts: str | None = _iso_cursor(
                                dt - timedelta(seconds=SYNC_OVERLAP_SECONDS)
                            )
                        except (ValueError, TypeError):
                            min_since_ts = min_ts
                    else:
                        # Either a genuine first sync (all new) OR a mixed group
                        # with at least one unsynced member — full fetch so the
                        # unsynced members get complete history (SVC-I2).
                        min_since_ts = None
                    if scan:
                        min_since_ts = None

                    if none_count:
                        logger.debug(
                            "group_has_unsynced_members",
                            group_id=gid,
                            members=len(group_tasks),
                            unsynced_members=none_count,
                            full_fetch=min_since_ts is None,
                        )

                    # ONE API call for the entire group
                    if scan:
                        async with scan_sem:
                            # A sibling may have filled the drive or hit 429
                            # while this room waited.
                            stop_if_disk_full()
                            if rate_limited.is_set():
                                return defer_room(gid, scan, len(group_tasks))
                            logger.info(
                                "room_history_scan_started",
                                group_id=gid,
                            )
                            scan_holder[0] = gid
                            progress.set_detail_code("scanning_history")
                            progress.set_detail(g_name)
                            try:
                                # Paced by timeline_min_interval, not page_delay.
                                all_messages = await self.manager.client.get_messages(
                                    session,
                                    gid,
                                    since_ts=None,
                                    page_delay=0,
                                    progress_callback=_page_counter(
                                        progress, stop_if_disk_full
                                    ),
                                )
                            except StorageFullError:
                                raise  # a stop, not a failed fetch
                            except Exception as e:
                                # The room stays unmarked; the next sync scans
                                # it again. The group fails as a whole below.
                                logger.warning(
                                    "room_history_scan_fetch_failed",
                                    group_id=gid,
                                    error_type=type(e).__name__,
                                )
                                raise
                            finally:
                                scan_holder[0] = None
                                progress.set_detail_code(None)
                    else:
                        all_messages = await self.manager.client.get_messages(
                            session,
                            gid,
                            since_ts=min_since_ts,
                            progress_callback=_page_counter(
                                progress, stop_if_disk_full
                            ),
                        )
                    stop_if_disk_full()
                    all_messages = _int_id_rows(
                        all_messages, kind="message", service=self._service
                    )

                    # pysaka 0.4.6: room authors missing from the API member
                    # list (graduated members, the official account). Archived
                    # like members but never written to metadata["groups"].
                    try:
                        extra_members = await self.manager.extra_room_members(
                            session,
                            group,
                            [t["member"] for t in group_tasks],
                            all_messages,
                            name_hints,
                        )
                    except (
                        SessionExpiredError,
                        RefreshFailedError,
                        StorageFullError,
                    ):
                        raise
                    except Exception as e:
                        if isinstance(e, RateLimitedError):
                            note_rate_limited(gid, e)
                        # In a room being scanned it is safe to go on without
                        # extras: room_archive_complete then stays False, so
                        # the room is scanned again next sync. In a room
                        # already scanned, syncing the API members would move
                        # their cursors past messages of the extra authors and
                        # strand them; fail the whole room before any cursor
                        # moves so the next sync retries the same window.
                        logger.warning(
                            "room_extra_members_failed",
                            group_id=gid,
                            error_type=type(e).__name__,
                            already_scanned=not scan,
                            action="continue" if scan else "fail_room",
                        )
                        if not scan:
                            raise
                        extra_members = []
                        left_out_gids.add(gid)
                        room_errors.append(e)
                    extra_members = _int_id_rows(
                        extra_members, kind="member", service=self._service
                    )
                    if extra_members:
                        logger.info(
                            "room_extra_members_found",
                            group_id=gid,
                            member_ids=[m["id"] for m in extra_members],
                            count=len(extra_members),
                        )
                        progress.extend_total(len(extra_members))
                    run_list = list(zip(group_tasks, since_timestamps)) + [
                        (
                            {"group": group, "member": m},
                            self.manager.get_last_ts(gid, m["id"]),
                        )
                        for m in extra_members
                    ]
                    n_api = len(group_tasks)

                    # Process each member using pre-fetched data (in-memory filtering)
                    group_results: list[tuple[dict[str, Any], int]] = []
                    # API members' sync_member results, for SVC-I2 below.
                    api_counts: dict[int, Any] = {}
                    scan_new = 0
                    room_queued_media = extra_queued_media = False
                    for idx, (task, member_ts) in enumerate(run_list):
                        stop_if_disk_full()
                        is_extra = idx >= n_api
                        member_id = task["member"]["id"]
                        member_queue_start = len(media_queue)
                        member_prefetched = all_messages

                        # SVC-I9: bound the FIRST sync of a cursor-less member to
                        # the newest ``initial_limit`` messages. get_messages has
                        # no server-side count cap, so cap client-side here: slice
                        # this member's newest N messages out of the full timeline
                        # and hand only those to sync_member. sync_member records
                        # the cursor from the newest message it writes, so the
                        # cursor stays correct; older history beyond the cap is
                        # intentionally not fetched (the documented first-sync cap).
                        # Extra room authors and rooms being scanned bypass
                        # the cap: a capped scan could never be marked complete.
                        if (
                            not is_extra
                            and not scan
                            and member_ts is None
                            and initial_limit
                            and initial_limit > 0
                        ):
                            member_msgs = [
                                m
                                for m in all_messages
                                if m.get("member_id") == member_id
                            ]
                            if len(member_msgs) > initial_limit:
                                member_msgs.sort(
                                    key=lambda m: (m.get("published_at") or "", m["id"])
                                )
                                member_prefetched = member_msgs[-initial_limit:]

                        members_in_progress[(gid, member_id)] = (
                            task["group"],
                            task["member"],
                        )
                        if owe_every_member:
                            # Also the extra authors, unknown until now.
                            carried_index.update(
                                self._pending_entries(
                                    {(gid, member_id): (task["group"], task["member"])},
                                    {(gid, member_id)},
                                    run_mark,
                                )
                            )
                        # ignore_cursor only for scanned rooms; incremental
                        # calls keep their exact pre-scan arguments.
                        if scan:
                            count = await self.manager.sync_member(
                                session,
                                task["group"],
                                task["member"],
                                media_queue,
                                prefetched_messages=member_prefetched,
                                ignore_cursor=True,
                            )
                        else:
                            count = await self.manager.sync_member(
                                session,
                                task["group"],
                                task["member"],
                                media_queue,
                                prefetched_messages=member_prefetched,
                                on_new_messages=collector.on_new_messages,
                            )
                        # 0 is also what a failed write or folder rename returns:
                        # with a row to store, her messages are not on disk.
                        if (
                            type(count) is int
                            and count == 0
                            and _has_unsaved_rows(
                                member_prefetched,
                                member_id,
                                None if scan else member_ts,
                            )
                        ):
                            left_out_gids.add(gid)
                            logger.warning(
                                "member_messages_not_saved",
                                group_id=gid,
                                member_id=member_id,
                            )
                        # None (she did not run) must not raise here: the room
                        # fails below, after record_members_without_rows.
                        if type(count) is int and count > 0:
                            written_members[(gid, member_id)] = (
                                task["group"],
                                task["member"],
                            )
                        if not is_extra:
                            api_counts[member_id] = count
                        # A scanned room's counts and a first-seen extra author's
                        # counts are recovered history: searchable (full scan)
                        # but never reported as new. `new` below is a log
                        # diagnostic only: the author's rows newer than its
                        # cursor, capped by what sync_member wrote (0 without
                        # a cursor); it does not feed the reported totals.
                        if scan or (is_extra and member_ts is None):
                            new = (
                                min(
                                    count,
                                    _rows_newer_than(
                                        all_messages, member_id, member_ts
                                    ),
                                )
                                if scan
                                else 0
                            )
                            reported_new[(gid, member_id)] = new
                            scan_new += new
                            backfilled_members[(gid, member_id)] = (
                                task["group"],
                                task["member"],
                            )
                        # pysaka 0.4.5: once per member, merge the ~1-1.5 days
                        # before the first subscription (and their media). Free
                        # after the first success (flag in sync_state); only a
                        # lost session or a full drive ends the sync.
                        queued_before = len(media_queue)
                        stop_if_disk_full()
                        try:
                            backfilled = await self.manager.backfill_past_messages(
                                session,
                                task["group"],
                                task["member"],
                                media_queue=media_queue,
                            )
                            if type(backfilled) is int and backfilled > 0:
                                backfilled_members[(gid, member_id)] = (
                                    task["group"],
                                    task["member"],
                                )
                        except (
                            SessionExpiredError,
                            RefreshFailedError,
                            StorageFullError,
                        ):
                            raise
                        except Exception as e:
                            if isinstance(e, RateLimitedError):
                                note_rate_limited(gid, e)
                            left_out_gids.add(gid)
                            room_errors.append(e)
                            logger.warning(
                                "past_backfill_failed",
                                member_id=member_id,
                                error_type=type(e).__name__,
                            )
                        # pysaka 0.4.5: archive the account's sent letters to
                        # this member (shown inline in the chat later).
                        stop_if_disk_full()
                        try:
                            await self.manager.sync_letters(
                                session,
                                task["group"],
                                task["member"],
                                media_queue=media_queue,
                            )
                        except (
                            SessionExpiredError,
                            RefreshFailedError,
                            StorageFullError,
                        ):
                            raise
                        except Exception as e:
                            if isinstance(e, RateLimitedError):
                                note_rate_limited(gid, e)
                            left_out_gids.add(gid)
                            room_errors.append(e)
                            logger.warning(
                                "letters_sync_failed",
                                member_id=member_id,
                                error_type=type(e).__name__,
                            )
                        deferred_media[0] += len(media_queue) - queued_before
                        # Messages, past messages and letter cards alike. The
                        # queue is shared and only grows here, so a file of
                        # another room may count too (the mark is then only
                        # later than needed, or the owed list saved once more),
                        # but hers is never missed.
                        if len(media_queue) > member_queue_start:
                            room_queued_media = True
                            extra_queued_media = extra_queued_media or is_extra
                        members_in_progress.pop((gid, member_id), None)
                        m_name = task["member"]["name"]
                        if scan_holder[0] is None:
                            progress.update(
                                1, detail=f"{m_name} ({count:,})", detail_extra=""
                            )
                        else:
                            progress.update(1)
                        group_results.append((task, count))

                    if room_queued_media:
                        owed_rooms_done += 1

                    # The one-time scan counts as done only once every
                    # author's messages in the fetched timeline are on disk;
                    # otherwise the next sync scans again. A complete room is
                    # marked here only when the next sync asks for every queued
                    # file again whatever happens now: nobody in it had a cursor
                    # before, and only listed members queued media. They are
                    # synced every time, from a window that starts at or before
                    # their cursors. Otherwise it is marked after phase 3 (its
                    # media): rows older than an earlier cursor do not hold it,
                    # and an extra author is synced only when the window has
                    # rows of hers, while her newest message, her past messages
                    # and her letter cards leave no hold that would widen it.
                    if scan:
                        complete = await self.manager.room_archive_complete(
                            group, all_messages
                        )
                        first_read = not extra_cursors and all(
                            ts is None for _, ts in run_list
                        )
                        if complete and first_read and not extra_queued_media:
                            self._mark_scanned_rooms({gid: None}, when="after_history")
                        elif complete:
                            scan_complete_gids[gid] = (
                                "extra_author_media"
                                if first_read
                                else "earlier_cursors"
                            )
                        else:
                            # pysaka logs which author is incomplete and why.
                            logger.warning("room_history_scan_incomplete", group_id=gid)
                            left_out_gids.add(gid)
                        logger.info(
                            "room_history_scan_finished",
                            group_id=gid,
                            fetched_msgs=len(all_messages),
                            extra_members=len(extra_members),
                            elapsed=f"{time.monotonic() - g_t0:.1f}s",
                            complete=complete,
                            rows_newer_than_cursor=scan_new,
                        )

                    # SVC-I2: only after the room's member loop finished; a
                    # failure above raised first. Rule A needs a full fetch
                    # (plain or scan); rule B runs after every fetch.
                    record_members_without_rows(
                        gid,
                        list(zip(group_tasks, since_timestamps)),
                        api_counts,
                        [c for _, c in group_results],
                        all_messages,
                        full_fetch=min_since_ts is None,
                        scan=scan,
                    )

                    group_new = sum(c for _, c in group_results)
                    logger.debug(
                        "group_sync_done",
                        group_id=gid,
                        members=len(group_tasks),
                        fetched_msgs=len(all_messages),
                        new_msgs=group_new,
                        min_since_ts=min_since_ts,
                        history_scan=scan,
                        extra_members=len(extra_members),
                        elapsed=f"{time.monotonic() - g_t0:.1f}s",
                    )
                    return group_results

                # Groups run in parallel (1 API call each instead of N).
                # SVC-I3: return_exceptions=True so a single group's failure does
                # NOT propagate mid-flight and leave sibling coroutines writing
                # files while the session is torn down. gather awaits every group
                # (success or failure) before returning, so no writer is orphaned.
                group_ids = list(tasks_by_group.keys())
                # Pace every timeline request of a sync that scans (the client
                # is per service); reset however phase 2 ends.
                if scan_gids:
                    client.timeline_min_interval = SCAN_TIMELINE_INTERVAL
                    logger.info(
                        "sync_timeline_pacing",
                        scan_rooms=len(scan_gids),
                        interval=SCAN_TIMELINE_INTERVAL,
                    )
                # Before any message is written: every member of this run is
                # noted as "may be missing from search", so even a killed app
                # indexes her next time. Narrowed to the real list below.
                run_mark = uuid.uuid4().hex
                run_members = {
                    (t["group"]["id"], t["member"]["id"]): (t["group"], t["member"])
                    for t in tasks
                }
                run_entries = self._pending_entries(
                    run_members, set(run_members), run_mark
                )
                earlier = await session_store.finish_off_loop(
                    self._change_index_pending,
                    self.service_data_dir / SEARCH_PENDING_FILE,
                    lambda entries: {
                        **{k: e._replace(mark=run_mark) for k, e in entries.items()},
                        **run_entries,
                    },
                )
                if earlier is None:
                    owe_every_member = True
                    carried_index.update(run_entries)
                elif earlier:
                    carried_index.update(earlier)
                    logger.info(
                        "search_index_carried_over",
                        service=self._service,
                        count=len(earlier),
                    )
                index_mark = run_mark
                try:
                    all_group_results = await asyncio.gather(
                        *[sync_group(gid, tasks_by_group[gid]) for gid in group_ids],
                        return_exceptions=True,
                    )
                finally:
                    if scan_gids:
                        client.timeline_min_interval = 0.0

                # Aggregate per-group outcomes. Successful groups are kept even
                # when a sibling failed (partial success). An error that ends
                # the run (run_error) is raised only after the toasts and the
                # search index job: the written rows are not new to the next
                # run. A session-expiry error is one, so the api layer surfaces
                # the re-login sentinel (SVC-I1); others are logged per group.
                results = []
                run_error: Exception | None = None
                group_errors: list[tuple[int, BaseException]] = []
                for gid, res in zip(group_ids, all_group_results):
                    if isinstance(res, StorageFullError):
                        continue  # ends the run below; not a room left out
                    if isinstance(res, (SessionExpiredError, RefreshFailedError)):
                        run_error = run_error or res
                        continue
                    if isinstance(res, BaseException):
                        group_errors.append((gid, res))
                        left_out_gids.add(gid)
                        room_errors.append(res)
                        logger.error(
                            "group_sync_failed",
                            group_id=gid,
                            error_type=type(res).__name__,
                            status_code=getattr(res, "status_code", None),
                            origin=error_origin(res),
                        )
                        continue
                    results.extend(res)

                # Only fail the whole sync if EVERY group failed; a partial
                # failure still persists the groups that succeeded, and rooms
                # deferred by the 429 breaker are not failures.
                all_failed = bool(group_errors) and len(group_errors) == len(group_ids)
                if all_failed:
                    first_gid, first_err = group_errors[0]
                    run_error = RuntimeError(
                        f"All {len(group_errors)} group(s) failed to sync; "
                        f"first error (group {first_gid}): {first_err}"
                    )
                    run_error.__cause__ = first_err  # read by failure_code
                # Before a lost session: nothing more can be saved either way.
                if disk_full is not None:
                    run_error = disk_full

                # New-message totals come from the collector (messages that
                # were not on disk before), never from sync_member's return
                # value, which also counts re-fetched overlap.
                collected_counts = collector.counts()
                total_new_messages = sum(collected_counts.values())
                members_with_new = sum(1 for c in collected_counts.values() if c > 0)
                collector.log_summary()

                logger.info(
                    "phase2_complete",
                    new_messages=total_new_messages,
                    members_with_new=members_with_new,
                    elapsed=f"{time.monotonic() - phase2_t0:.1f}s",
                    groups=len(tasks_by_group),
                    failed_groups=len(group_errors),
                    deferred_groups=len(deferred_gids),
                    deferred_media_items=deferred_media[0],
                    total_members=total_members,
                    # Diagnostics, not reported counts: recovered history
                    # (scanned rooms, first-seen extra authors) is indexed for
                    # search and never reported as new.
                    recovered_members=len(reported_new),
                    recovered_rows_excluded=sum(
                        c - reported_new[k]
                        for t, c in results
                        if (k := (t["group"]["id"], t["member"]["id"])) in reported_new
                    ),
                )

                # Update Metadata from results (the cursor moves whenever
                # sync_member processed rows, new or not).
                for task, count in results:
                    if count > 0:
                        key = f"{task['group']['id']}_{task['member']['id']}"
                        last_id = self.manager.get_last_id(
                            task["group"]["id"], task["member"]["id"]
                        )
                        last_ts = self.manager.get_last_ts(
                            task["group"]["id"], task["member"]["id"]
                        )
                        if last_id or last_ts:
                            if key in metadata["groups"]:
                                metadata["groups"][key]["last_message_id"] = last_id
                                metadata["groups"][key]["last_sync_ts"] = last_ts

                # One toast per member / room with new messages (after Phase 2,
                # before media download). Never fails the sync.
                if total_new_messages > 0:
                    pending_call = await self._notify_new_messages(
                        collector, app_settings
                    )

                # Update search index in background (non-fatal, must not block
                # sync). Covers members with new messages, members whose
                # messages were recovered by backfill or by a room's one-time
                # history scan (those are searchable but deliberately not
                # counted as new above), and members an earlier run left out.
                to_index, full_scan = members_to_index()
                await session_store.finish_off_loop(
                    self._change_index_pending,
                    self.service_data_dir / SEARCH_PENDING_FILE,
                    lambda entries: {
                        **{k: e for k, e in entries.items() if e.mark != run_mark},
                        **self._pending_entries(to_index, set(full_scan), run_mark),
                    },
                )
                index_started = True
                if to_index:
                    self._start_search_index(to_index, full_scan, run_mark)

                if run_error is not None:
                    if all_failed:
                        await self._record_failed_run(
                            metadata,
                            room_errors,
                            left_out_gids,
                            saved_early=saved_early,
                        )
                    raise run_error

                # Phase 3: Media Download (Queued)
                phase = "downloading"
                phase3_t0 = time.monotonic()
                # Every item must stay inside this service's folder: pysaka
                # built its path from remote ids (security audit 2026-11-13).
                media_queue[:] = await asyncio.to_thread(
                    self._contained_media, media_queue, phase="sync"
                )
                # Before the first download: the list of a run that is killed
                # from here on names every file.
                if media_queue:
                    owed_settled = await self._save_owed_media(
                        _with_carried(media_queue, carried)
                    )
                # After the last sync_member, from the whole queue: a file it
                # does not know cannot hold a cursor.
                tracker = MediaCursorTracker(self.manager, media_queue)
                media_count = len(media_queue)
                # Members with media in this run, resumed files included; a run
                # that stopped during downloads left files of theirs without
                # length / mute data.
                media_dirs = resumed_dirs | {
                    Path(item["member_dir"])
                    for item in media_queue
                    if item.get("member_dir")
                }
                progress.start_phase(
                    "downloading", "Downloading Media", 3, media_count, "files"
                )

                # S2: every processed file moves the bar (failures too, counted
                # apart) so it always reaches 100 %; Verify & Fix repairs them.
                downloaded = [0]
                failed = [0]
                # Without downloads nothing can fail, so nothing to compare.
                given_up_before = (
                    await self._given_up_media(self.manager) if media_queue else None
                )

                # What this sync's downloads saw, for all calls below. New for each
                # sync; one that stops early drops it, so it counts nothing.
                media_run = MediaRun()

                async def on_item(ok: bool) -> None:
                    if ok:
                        downloaded[0] += 1
                    else:
                        failed[0] += 1
                        progress.add_failed()
                    done = downloaded[0] + failed[0]
                    progress.set_completed(done)

                to_download = media_queue
                if pending_call is not None:
                    # C3: download the diverted voice first, then ring. The
                    # rest of the queue is fetched after the popup is dispatched.
                    cand = pending_call.candidate
                    voice_items = [
                        item
                        for item in media_queue
                        if str(item.get("message_id")) == cand.message_id
                        and item.get("member_dir") == cand.member_dir
                    ]
                    voice_downloaded = 0
                    if voice_items:
                        to_download = [
                            i
                            for i in media_queue
                            if not any(i is v for v in voice_items)
                        ]
                        await self._download_media(
                            session,
                            voice_items,
                            on_item=on_item,
                            media_run=media_run,
                            tracker=tracker,
                            connection_probe=connection,
                        )
                        voice_downloaded = downloaded[0]
                    logger.info(
                        "call_popup_voice_first",
                        call_id=pending_call.call_id,
                        items=len(voice_items),
                        downloaded=voice_downloaded,
                    )
                    track_background_task(
                        get_call_popup_controller().dispatch(pending_call.call_id),
                        name="call_popup_dispatch",
                    )
                    call_dispatched = True

                if media_count:
                    logger.info("Downloading media files", media_count=media_count)

                    try:
                        await self._download_media(
                            session,
                            to_download,
                            on_item=on_item,
                            media_run=media_run,
                            tracker=tracker,
                            connection_probe=connection,
                        )
                    except MediaConnectionLost:
                        if not left_out_gids:
                            await self._mark_history_read(
                                metadata, saved_early=saved_early
                            )
                        raise

                    # Files answered with 403 count as a failed try only when this
                    # sync fetched another file. Before the given-up list is read
                    # below, and on the loop: it changes the sync state. pysaka
                    # logs the counts ("Media run settled").
                    try:
                        self.manager.settle_media_run(media_run)
                    except Exception as e:
                        # Not counted now: the next sync asks for the files again.
                        logger.warning(
                            "media_run_settle_failed",
                            service=self._service,
                            error_type=type(e).__name__,
                            origin=error_origin(e),
                        )
                    # Once more, everything: a file answered with 403 is given up
                    # only by the settle above, and holds its cursor until here.
                    tracker.settle(media_queue)

                else:
                    logger.info("No new media to download.")

                logger.info(
                    "phase3_complete",
                    elapsed=f"{time.monotonic() - phase3_t0:.1f}s",
                    media_count=media_count,
                    downloaded=downloaded[0],
                    failed=failed[0],
                )
                # Phase 3 ran to completion (single failed downloads do not
                # raise; Verify & Fix covers them): the media of the scanned
                # rooms not marked in phase 2 is fetched, so those scans can be
                # recorded. A file that failed still holds its cursor, or is
                # Verify & Fix's, and needs no list; the exceptions stay in it.
                phase = "saving"
                self._mark_scanned_rooms(scan_complete_gids, when="after_media")
                owed_settled = True
                kept = await self._owed_after_downloads(
                    media_queue,
                    carried,
                    listed,
                    read=set(tasks_by_group) - left_out_gids,
                    closed={g["id"] for g in groups if g.get("state") == "closed"},
                )
                if kept:
                    logger.info(
                        "owed_media_kept",
                        service=self._service,
                        rooms=len({_room_of(i) for i in kept}),
                        files=len(kept),
                    )
                    await self._save_owed_media(kept)
                else:
                    await session_store.finish_off_loop(self.manager.clear_owed_media)
                # S3: the deferred backfill / letter media went through phase 3;
                # pysaka now sets their flags and cursors where every file is on
                # disk (it logs each entry it leaves for the next sync).
                try:
                    report = self.manager.finalize_deferred_media()
                    deferred_finalized = True
                    logger.info(
                        "deferred_media_finalized",
                        items=deferred_media[0],
                        backfill_marked=report.get("backfill_marked"),
                        letters_marked=report.get("letters_marked"),
                        still_pending=report.get("still_pending"),
                        saved=report.get("saved"),
                    )
                except Exception as e:
                    # The flags stay unset: the next sync queues these again.
                    deferred_finalized = True  # reported here, not as "skipped"
                    logger.warning(
                        "deferred_media_finalize_failed",
                        items=deferred_media[0],
                        error_type=type(e).__name__,
                        origin=error_origin(e),
                    )

                # "Last synced" is the last sync that left nothing out. A run
                # that did keeps the older time and is noted apart
                # (``last_partial_sync``, shown by the member list), so it is
                # not shown as a full success. One case is not known here: past
                # messages or letters the SDK could not fetch (it logs that and
                # answers 0, the same as "nothing new"), so such a run counts
                # as full and they are asked for again at the next sync.
                now_iso = datetime.now(timezone.utc).isoformat()
                # A file given up in this run failed too, but no sync will ask for
                # it again: it is not left for the next one. Not known: it counts.
                given_up = await self._given_up_media(self.manager)
                files_left = failed[0]
                if given_up is not None and given_up_before is not None:
                    files_left = max(0, failed[0] - len(given_up - given_up_before))
                if left_out_gids or files_left:
                    left_out = {"rooms": len(left_out_gids), "files": files_left}
                    logger.warning(
                        "sync_left_out",
                        service=self._service,
                        group_ids=sorted(left_out_gids),
                        **left_out,
                    )
                    metadata["last_partial_sync"] = now_iso
                    if metadata.get("last_sync") is None:
                        metadata.pop("last_sync", None)  # never written as None
                else:
                    metadata.pop("last_partial_sync", None)
                    metadata["last_sync"] = now_iso
                # Files pysaka gave up on hold nothing back, so the sync is
                # complete; the member list still says how many there are.
                self._set_given_up(metadata, given_up)
                # The first-sync marker: rooms left out matter, files do not.
                if metadata_unreadable:
                    first_sync.mark_unreadable_archive(
                        metadata, now_iso, service=self._service
                    )
                # A run with a failure that is not a room's own (network,
                # disk, rate limit) says nothing about an unfinished first sync.
                if (
                    not left_out_gids
                    or first_sync.is_marked(metadata)
                    or self._run_counts(room_errors, len(left_out_gids))
                ):
                    first_sync.record_run(
                        metadata, left_out_gids, now_iso, service=self._service
                    )
                await self.save_metadata(metadata)

                # Best-effort, off the critical path (after notifications and
                # the metadata save): archive each group's earliest
                # subscription start and, for a group the server states
                # active, a streak sighting for Memories. Never fails the
                # sync: auth and rate-limit errors stop the archive and are
                # logged inside (the sync surfaces auth failures elsewhere),
                # anything else is logged as subscription_starts_failed.
                await self._archive_subscription_starts(
                    client,
                    session,
                    sorted({int(g) for g in tasks_by_group}),
                    subscription_state.active_states(metadata.get("server_groups")),
                )

                # Off the critical path too: the sync's own results are saved.
                # Best-effort here, a full drive included: the run is recorded.
                try:
                    for media_dir in sorted(media_dirs):
                        await self._fill_media_metadata(media_dir)
                except StorageFullError:
                    logger.warning(
                        "media_data_fill_stopped",
                        service=self._service,
                        reason="storage",
                    )

                logger.info(
                    "sync_complete",
                    total_elapsed=f"{time.monotonic() - sync_t0:.1f}s",
                    new_messages=total_new_messages,
                    members_with_new=members_with_new,
                    media_downloaded=downloaded[0],
                )

            # Cache user nickname so the frontend has it before rendering
            # messages.  First sync of the session uses refresh_profile to pick
            # up any nickname changes; subsequent syncs use get_profile (cached)
            # since users rarely change nicknames mid-session. A refresh that
            # gave no nickname is asked for again by the next sync.
            try:
                if not self._profile_refreshed:
                    from backend.api.profile import refresh_profile

                    # Failures are answered with a code, not raised.
                    refreshed = await refresh_profile(self._service)
                    self._profile_refreshed = bool(refreshed.nickname)
                    logger.info(
                        "sync_profile_refresh",
                        service=self._service,
                        outcome="ok" if self._profile_refreshed else refreshed.error,
                    )
                else:
                    from backend.api.profile import get_profile

                    await get_profile(self._service)
            except Exception as e:
                logger.warning(
                    "Profile nickname cache failed — user may see %%% placeholders",
                    service=self._service,
                    error_type=type(e).__name__,
                )

            # Auto-enqueue blog backup if enabled (runs in background after modal closes)
            try:
                from backend.services.settings_store import load_config

                blog_settings = await load_config()
                if blog_settings.get("blogs_full_backup"):
                    from backend.services.blog_service import get_blog_backup_manager

                    manager = get_blog_backup_manager()
                    manager.start([self._service])
                    logger.info(
                        "Blog backup auto-enqueued after sync", service=self._service
                    )
            except Exception as e:
                logger.warning(
                    "Blog backup auto-enqueue failed (non-fatal)",
                    service=self._service,
                    error_type=type(e).__name__,
                )

            if left_out is None:
                progress.complete()
            else:
                progress.complete(left_out=left_out)
            completed = True
            self._schedule_memories_refresh()
            return True

        except asyncio.CancelledError:
            # Cooperative cancellation via cancel() (SVC-C1). Report the cancel
            # and re-raise so the task unwinds cleanly and the awaiting cancel()
            # sees it complete.
            call_abort_reason = "cancelled"
            logger.warning("Sync cancelled", service=self._service)
            self._defer_scan_marks(list(scan_complete_gids), "cancelled")
            self._log_deferred_skip(deferred_media[0], deferred_finalized, "cancelled")
            with contextlib.suppress(Exception):
                progress.error("CANCELLED")
            if media_queue and not owed_settled:
                await self._save_owed_media_on_stop(_with_carried(media_queue, carried))
            raise
        except (SessionExpiredError, RefreshFailedError) as e:
            # Surface the session-expiry sentinels so the api layer's
            # run_sync_task handler maps them to SESSION_EXPIRED/REFRESH_FAILED,
            # which the frontend keys on to open the re-login modal (SVC-I1).
            # A generic progress.error here would make those detail
            # strings unreachable, so re-raise instead.
            self._defer_scan_marks(list(scan_complete_gids), type(e).__name__)
            self._log_deferred_skip(
                deferred_media[0], deferred_finalized, type(e).__name__
            )
            if media_queue and not owed_settled:
                await self._save_owed_media_on_stop(_with_carried(media_queue, carried))
            raise
        except Exception as e:
            self._defer_scan_marks(list(scan_complete_gids), type(e).__name__)
            self._log_deferred_skip(
                deferred_media[0], deferred_finalized, type(e).__name__
            )
            logger.error(
                "Sync error",
                service=self._service,
                error_type=type(e).__name__,
                origin=error_origin(e),
            )
            code = failure_code(e)
            # Not every "network" failure: only one that cut the downloads off.
            if code == "storage" or isinstance(e, MediaConnectionLost):
                logger.error(
                    "sync_stopped",
                    service=self._service,
                    reason=code,
                    phase=phase,
                )
            progress.error(code, code=code)
            if media_queue and not owed_settled:
                await self._save_owed_media_on_stop(_with_carried(media_queue, carried))
            return False
        finally:
            index_writer.close()
            if writing and not completed:
                # Cancelled, session expired, any error: rooms may have been
                # written, so the recap's answer is dropped as after a sync.
                self._request_recap_prep_unless_shutdown()
            if index_mark is not None and not index_started:
                # Stopped inside phase 2 (never awaits). Without this job, or
                # when it fails, every member stays noted for the next sync.
                to_index, full_scan = members_to_index()
                if is_shutting_down():
                    logger.info(
                        "search_index_deferred",
                        service=self._service,
                        reason="shutdown",
                        count=len(to_index),
                    )
                else:
                    # A cancelled write may land after the job read the file.
                    self._start_search_index(
                        to_index,
                        full_scan,
                        index_mark,
                        keep=frozenset(members_in_progress),
                    )
            if pending_call is not None and not call_dispatched:
                # Never awaits: abandon spawns its fallback toast as a background
                # task. A failure is logged and must not skip the bookkeeping below.
                self._abandon_call(pending_call.call_id, call_abort_reason)
            if rate_limited.is_set():
                logger.warning(
                    "sync_rate_limit_summary",
                    deferred_rooms=len(deferred_gids),
                    group_ids=sorted(deferred_gids),
                )
            # Only the run that still owns the current generation may clear the
            # running flag / task reference. A stale run (cancelled, superseded
            # by a newer /start) must not clobber a newer run's bookkeeping.
            if self._generation == my_generation:
                self.running = False
                self._task = None

    async def _archive_subscription_starts(
        self,
        client: Any,
        session: Any,
        group_ids: list[int],
        active: dict[str, bool],
    ) -> None:
        """Run the Memories subscription archive; never raises.

        ``active`` is the server's stated subscription state per group, from
        the ``server_groups`` this sync has just saved: only a group stated
        active records a streak sighting.
        """
        try:
            await archive_subscription_starts(
                client,
                session,
                group_ids,
                self.service_data_dir,
                active=active,
                today=datetime.now(ZoneInfo("Asia/Tokyo")).date(),
            )
        except Exception as e:
            logger.warning("subscription_starts_failed", error_type=type(e).__name__)

    async def _refresh_memories(self) -> None:
        """Refresh member profiles, rebuild the memory index, warm the album, end
        the pending mark, then ask for a recap preparation pass.

        A built index also asks the thumbnail pre-generation worker for a
        pass over this service (``media_pregen.request_safely``; never
        raises, waits until this refresh ends), and the face worker for a feed
        of this service (``faces.feed.request_service_safely``; never raises,
        does nothing without a worker or outside the recap season). When the
        feed module cannot be imported (the face libraries are missing or
        broken), one ``faces.feed_failed`` (``service``, ``error_type``) is
        logged and the refresh goes on to warm the album. Last, after the
        pending mark has ended and whatever the refresh's outcome (a step that
        raised included), the recap preparation is asked for a pass of this
        service (:meth:`_request_recap_prep`; never raises): the sync changed
        the archive, so its earlier answer is dropped.

        Sequential on purpose: birthdays are part of each room's index hash,
        so building the index while the profile refresh is still running made
        every room rebuild a second time once the birthdays landed. A failed
        profile refresh is logged and the index is still built. Ends the
        pending mark set by :meth:`_schedule_memories_refresh`.
        """
        sdir = self.service_data_dir
        try:
            try:
                await refresh_member_profiles(self._service, sdir)
            except Exception as e:
                logger.warning(
                    "memories_member_profiles_failed",
                    service=self._service,
                    error_type=type(e).__name__,
                )
            await build_memory_index(sdir)
            # Pre-generate this service's thumbnails once the worker is idle.
            media_pregen.request_safely(self._service)
            # In the recap season, queue the recap members' pools for faces.
            try:
                from backend.services.memories.faces import feed as faces_feed
            except Exception as e:  # the face libraries cannot be imported
                logger.warning(
                    "faces.feed_failed",
                    service=self._service,
                    error_type=type(e).__name__,
                )
            else:
                faces_feed.request_service_safely(self._service)
            # Fill the album caches now, so the first album open is warm.
            await warm_album(self._service, sdir)
        finally:
            memory_index.end_refresh(sdir)
            # Whatever the refresh's outcome: the sync changed the archive.
            self._request_recap_prep()

    def _request_recap_prep(self) -> None:
        """Ask the recap preparation for a pass of this service; never raises.

        A ``sync`` request: it drops the service's earlier answer
        (``recap_prep.FRESH_DATA_SOURCES``). ``recap_prep.request_safely``
        never raises itself; a module that
        cannot be imported logs ``prep.failed`` (``stage="sync_hook"``,
        ``service``, ``error_type``).
        """
        try:
            from backend.services.memories import recap_prep

            recap_prep.request_safely(self._service, source="sync")
        except Exception as e:
            logger.warning(
                "prep.failed",
                stage="sync_hook",
                service=self._service,
                error_type=type(e).__name__,
            )

    def _request_recap_prep_unless_shutdown(self) -> None:
        """After a sync that opened its writing mark and did not complete, and
        after a Verify & Fix run that reached a repair step: ask
        the recap preparation for a pass (:meth:`_request_recap_prep`, which
        drops the answer), except during shutdown, when nothing may be
        scheduled (``recap_prep_request_skipped`` ``reason=shutdown``; the
        answer lives in process and ends with it). Never raises."""
        if is_shutting_down():
            logger.info(
                "recap_prep_request_skipped", service=self._service, reason="shutdown"
            )
            return
        self._request_recap_prep()

    def _schedule_memories_refresh(self) -> None:
        """Refresh member profiles and the memory index in the background.

        Scheduled as one tracked task (profiles first, then the index; see
        :meth:`_refresh_memories`) so it never blocks or fails the sync; it
        logs its own failures (``background_task.failed``). Then asks the
        Memories notifier for a foil card check of this service
        (``request_card_check``, a no-op when no notifier runs). When the
        refresh cannot be scheduled, the recap preparation is still asked for
        a pass (:meth:`_request_recap_prep`): the sync changed the archive.
        """
        try:
            # Pending from now (not from when the task first runs), so the hub
            # never sees a gap between the sync's end and the refresh.
            memory_index.begin_refresh(self.service_data_dir)
            try:
                track_background_task(
                    self._refresh_memories(),
                    name="memories_index",
                )
            except BaseException:
                memory_index.end_refresh(self.service_data_dir)
                raise
            # Foil card unlocks: checked once the index above has had time to build.
            request_card_check(self._service)
            logger.info("memories_refresh_scheduled", service=self._service)
        except Exception as e:
            logger.warning(
                "memories_refresh_schedule_failed",
                service=self._service,
                error_type=type(e).__name__,
            )
            self._request_recap_prep()

    async def _notify_new_messages(
        self, collector: NewMessageCollector, app_settings: dict[str, Any]
    ) -> PendingCall | None:
        """Plan and send one toast per member/room; divert the newest 1:1 voice to the popup.

        Returns the reserved popup call (or None). Logs ids, counts and error
        types only. A failure is logged as ``notify_failed`` and swallowed (a
        notification problem must never fail the sync); a call reserved before
        the failure is still returned so the sync dispatches or abandons it.
        """
        divert = None
        try:
            chats = collector.entries()
            if not chats:
                return None
            group_dirs = {c.group_id: c.member_dir.parent for c in chats}

            def member_count_for(gid: str) -> int:
                return _count_member_dirs(group_dirs[gid])

            ui = get_ui_state()
            controller = get_call_popup_controller()
            candidate = select_call_candidate(
                chats, service=self._service, member_count_for=member_count_for
            )
            probe = QuietProbe(query_quiet_state)
            gate_reason = divert_gate(
                candidate=candidate,
                enabled=bool(app_settings.get("call_popup_enabled", True)),
                host_available=desktop_bridge.call_popup_available(),
                ui_state=ui,
                busy=controller.busy,
                quiet=probe,
            )
            if gate_reason is not None:
                log_gate_skip(
                    service=self._service,
                    reason=gate_reason,
                    candidate=candidate,
                    quiet=probe.state,
                )
            divert = make_call_divert(candidate, gate_reason, controller)
            language = await asyncio.to_thread(resolve_ui_language, app_settings)
            plans, skips = plan_toasts(
                chats,
                service=self._service,
                service_display=get_service_display_name(self._service),
                output_service_dir=self.service_data_dir,
                ui_state=ui,
                enabled=bool(app_settings.get("notifications_enabled", True)),
                hide_content=bool(
                    app_settings.get("notifications_hide_content", False)
                ),
                strings=get_strings("notifications", language),
                avatar_for=find_avatar,
                # C3: the newest new 1:1 voice goes to the bottom-right call popup.
                divert=divert,
                member_count_for=member_count_for,
                nickname=nickname_for(app_settings, self._service),
            )
            for skip in skips:
                logger.info(
                    "notify_skip",
                    service=self._service,
                    reason=skip.reason,
                    group_id=skip.group_id,
                    member_id=skip.member_id,
                    count=skip.count,
                )
            sent = await send_planned(plans) if plans else 0
            logger.info(
                "notify_summary",
                service=self._service,
                planned=len(plans),
                sent=sent,
                skipped=len(skips),
            )
        except asyncio.CancelledError:
            # Cancelled while the toasts were being sent: the caller never gets
            # the reservation back, so release it here (reserve() runs inside
            # plan_toasts, before this await), then keep cancelling.
            if divert is not None and divert.pending is not None:
                self._abandon_call(divert.pending.call_id, "cancelled")
            raise
        except Exception as e:
            logger.warning(
                "notify_failed",
                service=self._service,
                error_type=type(e).__name__,
            )
        return divert.pending if divert is not None else None

    @staticmethod
    def _abandon_call(call_id: int, reason: str) -> None:
        """Release a reserved popup call; never raises (cleanup must not mask)."""
        try:
            get_call_popup_controller().abandon(call_id, reason=reason)
        except Exception as e:
            logger.warning(
                "call_popup_abandon_failed",
                call_id=call_id,
                reason=reason,
                error_type=type(e).__name__,
            )

    def _mark_scanned_rooms(self, gids: dict[int, Optional[str]], *, when: str) -> None:
        """Record the one-time history scan of each room in ``gids`` as done.

        ``when`` names the rule that applied (logged with each room as
        ``room_history_marked``): ``after_history``, right after the room's scan
        in phase 2, for a room in which nobody had a cursor before the run and no
        author outside its member list queued media; or ``after_media``, once
        phase 3 (media download) has finished, for every other room. The value of
        each room is why it had to wait, logged as ``reason``
        (``earlier_cursors`` or ``extra_author_media``; None: not logged).

        A room whose mark cannot be saved (an exception, or
        ``mark_history_scanned`` returning False) is logged and simply scanned
        again next sync; it never fails the sync. ``gids`` is emptied, so a
        later error in this run does not report these rooms as deferred.
        """
        if self.manager is None:
            raise RuntimeError("SyncManager not initialized")
        for gid, reason in gids.items():
            try:
                saved = self.manager.mark_history_scanned(gid)
            except Exception as e:
                logger.warning(
                    "room_history_scan_mark_failed",
                    group_id=gid,
                    error_type=type(e).__name__,
                )
                continue
            # False means sync_state.json could not be saved; only an explicit
            # False counts (older mocks/managers may return None).
            if saved is False:
                logger.warning("room_history_scan_mark_failed", group_id=gid)
                continue
            logger.info("room_history_scan_marked", group_id=gid)
            logger.info(
                "room_history_marked",
                group_id=gid,
                when=when,
                **({"reason": reason} if reason else {}),
            )
        gids.clear()

    @staticmethod
    def _log_deferred_skip(items: int, finalized: bool, reason: str) -> None:
        """Breadcrumb for deferred backfill / letter media whose flags were not
        finalized because the sync stopped first; the next sync fetches them
        again (pysaka's merge is idempotent)."""
        if items and not finalized:
            logger.info("deferred_media_finalize_skipped", items=items, reason=reason)

    @staticmethod
    def _defer_scan_marks(gids: list[int], reason: str) -> None:
        """Log rooms whose complete scan is left unmarked because the sync
        stopped before phase 3 finished; the next sync scans them again."""
        if gids:
            logger.warning(
                "room_history_scan_mark_deferred", group_ids=list(gids), reason=reason
            )

    async def cancel(self) -> bool:
        """Cancel the running sync and wait for it to truly unwind (SVC-C1).

        A real ``task.cancel()`` (rather than merely flipping ``running``)
        guarantees the background task stops writing ``messages.json`` /
        ``sync_metadata.json`` / ``sync_state.json`` before this returns, so a
        subsequent ``start_sync`` cannot launch a second concurrent sync over the
        same output directory. Returns True if a task was cancelled.
        """
        task = self._task
        if task is None or task.done():
            # Nothing owned a live task; make sure the flag is clear either way.
            self.running = False
            self._task = None
            return False

        # SD-BE-SVC-04: snapshot the generation we are cancelling. `await task`
        # yields to the event loop; a queued /start can run in that window and
        # take ownership (new generation, new _task). The force-clear below must
        # only fire when we still own that generation, or it would destroy the
        # newer run's bookkeeping and permit a second concurrent writer.
        my_generation = self._generation

        task.cancel()
        # Await the task's unwind so files are flushed/closed before we return.
        # Any error the run raised while unwinding is already reported via
        # progress inside start_sync/verify, so swallow it.
        # SD-BE-SVC-16: catch CancelledError narrowly — suppress only when the
        # AWAITED task was itself cancelled (expected), and re-raise if THIS
        # (the cancelling) task was cancelled at the await point, honoring
        # asyncio's cancellation contract instead of silently continuing.
        try:
            await task
        except asyncio.CancelledError:
            if not task.cancelled():
                raise
        except Exception:
            pass

        # The task's own finally clears running/_task when it still owns the
        # generation; force-clear here as a safety net for the caller, but only
        # if a newer run has not claimed ownership during the await (SD-BE-SVC-04).
        if self._generation == my_generation:
            self.running = False
            self._task = None
        return True

    async def stop(self) -> None:
        """Shutdown-barrier hook (SVC-S1): stop this service's writer and
        return only once it can no longer write.

        Thin alias over ``cancel()`` — idempotent (safe to call when nothing
        is running) and already awaits the running task's full unwind, which
        is exactly the "drained" guarantee the app-shutdown write barrier
        needs before releasing the data-dir lock.
        """
        await self.cancel()

    async def verify_and_fix_media(self) -> dict[str, Any]:
        """Scan every member's messages.json for missing media (absent/0-byte) and
        backfill it using fresh timeline URLs. One-click, per-service, idempotent.
        With the output folder missing it ends with error code
        ``folder_missing``.

        A run that reached a repair step (it may have written media and
        ``messages.json``) ends, whatever its end, like a sync that did not
        complete: :meth:`_request_recap_prep_unless_shutdown`. A run that
        reached no repair step (no gap, or no group's timeline fetched)
        leaves the recap preparation's answer alone. Filling in the length /
        mute data of files already on disk (:meth:`_fill_media_metadata`, for
        every member) is a repair step when it filled something."""
        totals: dict[str, Any] = {
            "members": 0,
            "checked": 0,
            "missing": 0,
            "repaired": 0,
            "failed": 0,
            "still_missing": 0,
            # Missing items dropped by the service-folder containment filter
            # (``_contained_media``): counted in ``checked`` but never in
            # missing, repaired, failed and still_missing, because nothing is done
            # about them.
            "rejected": 0,
            # Media-type messages with no recorded/downloadable media source
            # (e.g. media removed on the server). Reported so completeness is
            # never overclaimed as "all present" while these exist.
            "unresolved": 0,
            # Details of the unresolved items (member + timestamp + type) for the
            # results view, capped to keep the payload small.
            "unresolved_items": [],
        }
        if self.running:
            logger.warning(
                "verify_skipped", service=self._service, reason="already_running"
            )
            progress_manager.get(self._service).error(
                "Sync already running", code="already_running"
            )
            return totals
        self.running = True
        # SD-BE-SVC-02: claim ownership with the SAME machinery as start_sync so
        # /cancel can target this run with a real task.cancel() and serialize it
        # against a subsequent start_sync (exactly one writer per member dir at a
        # time). Without this, cancel() saw no _task, force-cleared running, and
        # a new sync could start writing concurrently with the still-running
        # verify. The /verify endpoint also assigns self._task to close the
        # schedule-delay gap; re-capture here for the direct-call path.
        self._generation += 1
        my_generation = self._generation
        self._task = asyncio.current_task()
        progress = progress_manager.get(self._service)
        # Set before the first media repair, and by a metadata fill that wrote
        # (also one cancelled halfway): media and messages.json may have changed
        # (see the finally below).
        repairing = False

        def note_repair() -> None:
            nonlocal repairing
            repairing = True

        try:
            app_settings = await self.load_app_settings()
            if not app_settings.get("is_configured"):
                logger.warning(
                    "Verify skipped - configuration incomplete",
                    is_configured=app_settings.get("is_configured"),
                    has_output_dir=bool(app_settings.get("output_dir")),
                )
                progress.error("not_configured", code="not_configured")
                return totals

            if await first_sync.archive_folder_missing(app_settings):
                logger.warning(
                    "verify_skipped", service=self._service, reason="folder_missing"
                )
                progress.error("folder_missing", code="folder_missing")
                return totals

            self._resolve_service_paths(app_settings)
            messages_root = self.service_data_dir / "messages"

            progress.reset()
            progress.start_phase("verifying", "Verifying", 1, 0, "members")

            if not messages_root.exists():
                progress.complete()
                progress.set_result(totals)
                return totals

            connector = aiohttp.TCPConnector(limit=20)
            async with aiohttp.ClientSession(connector=connector) as session:
                client = await self._authenticated_client(session)
                # Always build a fresh manager with the freshly-authenticated client — never
                # reuse a cached client whose token may have expired (mirrors start_sync).
                manager = SyncManager(client, self.service_data_dir)
                self.manager = manager

                # Phase 1: offline scan, group gaps by group id.
                gaps_by_group: dict[int, list[tuple[Path, list]]] = defaultdict(list)
                for group_dir in sorted(
                    p for p in messages_root.iterdir() if p.is_dir()
                ):
                    try:
                        gid = int(group_dir.name.split(" ", 1)[0])
                    except (ValueError, IndexError):
                        continue
                    for member_dir in sorted(
                        p for p in group_dir.iterdir() if p.is_dir()
                    ):
                        if not (member_dir / "messages.json").exists():
                            continue
                        totals["members"] += 1
                        scan = await asyncio.to_thread(
                            manager.scan_member_media, member_dir
                        )
                        totals["checked"] += scan["checked"]
                        scan_unresolved = scan.get("unresolved") or []
                        totals["unresolved"] += len(scan_unresolved)
                        # member_dir.name is "<id> <name>"; show just the name.
                        member_name = member_dir.name.split(" ", 1)[-1]
                        for u in scan_unresolved:
                            if len(totals["unresolved_items"]) < 200:
                                totals["unresolved_items"].append(
                                    {
                                        "member": member_name,
                                        "timestamp": u.get("timestamp"),
                                        "media_type": u.get("media_type"),
                                    }
                                )
                        # A stored media_file can name a path outside the
                        # service folder (security audit 2026-11-13).
                        missing = scan["missing"]
                        if missing:
                            contained = await asyncio.to_thread(
                                self._contained_media, missing, phase="verify"
                            )
                            totals["rejected"] += len(missing) - len(contained)
                            missing = contained
                        if missing:
                            totals["missing"] += len(missing)
                            gaps_by_group[gid].append((member_dir, missing))
                        await self._fill_media_metadata(member_dir, note_repair)
                        progress.update(1, detail=member_name)

                # Phase 2: per-group fresh timeline fetch + reconcile.
                if totals["missing"] == 0:
                    # The user may have put the files back.
                    await self._refresh_given_up(manager)
                    progress.complete()
                    progress.set_result(totals)
                    return totals

                progress.start_phase(
                    "repairing", "Repairing Media", 2, totals["missing"], "files"
                )
                done = 0
                rate_limited = False
                for gid, members in gaps_by_group.items():
                    timeline = None
                    if not rate_limited:
                        since_ts = _compute_group_since_ts(
                            [d["timestamp"] for _, miss in members for d in miss]
                        )
                        # One failing group must not abort the whole run: skip it
                        # (its gaps stay missing). Auth failures propagate so the
                        # UI can prompt re-login. Never log message text/URLs.
                        try:
                            timeline = _int_id_rows(
                                await manager.client.get_messages(
                                    session, gid, since_ts=since_ts
                                ),
                                kind="message",
                                service=self._service,
                            )
                        except (SessionExpiredError, RefreshFailedError):
                            raise
                        except RateLimitedError as e:
                            # Stop fetching: further groups would only be
                            # refused too.
                            rate_limited = True
                            logger.warning(
                                "verify_rate_limited",
                                group_id=gid,
                                retry_after=e.retry_after,
                            )
                        except Exception as e:
                            logger.warning(
                                "verify_group_fetch_failed",
                                group_id=gid,
                                error_type=type(e).__name__,
                            )
                    if timeline is None:
                        for _, missing in members:
                            totals["still_missing"] += len(missing)
                            done += len(missing)
                        progress.set_completed(done)
                        continue
                    for member_dir, missing in members:
                        base = done

                        async def _cb(c, t, _base=base):
                            progress.set_completed(_base + c)

                        repairing = True
                        report = await manager.reconcile_member_media(
                            session,
                            member_dir,
                            missing,
                            timeline,
                            progress_callback=_cb,
                        )
                        done += len(missing)
                        totals["repaired"] += report["repaired"]
                        totals["failed"] += report["failed"]
                        totals["still_missing"] += report["still_missing"]

            await self._refresh_given_up(manager)
            progress.complete()
            progress.set_result(totals)
            # Counts only: "unresolved_items" holds member names.
            logger.info(
                "verify_complete",
                service=self._service,
                **{k: v for k, v in totals.items() if k != "unresolved_items"},
            )
            return totals
        except asyncio.CancelledError:
            # SD-BE-SVC-02: cooperative cancellation via cancel(). Report and
            # re-raise so the task unwinds cleanly (stops writing media /
            # messages.json) and the awaiting cancel() sees it complete.
            logger.warning("Verify cancelled", service=self._service)
            with contextlib.suppress(Exception):
                progress.error("CANCELLED")
            if repairing:
                await self._refresh_given_up(manager)
            raise
        except Exception:
            # For example a lost session: files may have been repaired before.
            if repairing:
                await self._refresh_given_up(manager)
            raise
        finally:
            if repairing:
                # Whatever the end: repaired media and messages.json move the
                # recap's keys, so the answer is dropped as after a sync.
                self._request_recap_prep_unless_shutdown()
            # SD-BE-SVC-02: mirror start_sync — only the run that still owns the
            # current generation may clear running/_task, so a stale (cancelled /
            # superseded) verify cannot clobber a newer run's ownership.
            if self._generation == my_generation:
                self.running = False
                self._task = None
