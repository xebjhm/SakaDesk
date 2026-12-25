"""
Version Check API for SakaDesk.
Checks GitHub releases for updates with caching to respect rate limits.
Also provides in-place upgrade functionality for Windows.
"""

import asyncio
import os
import re

import httpx
import structlog
from datetime import datetime, timezone, timedelta
from typing import Optional
from fastapi import APIRouter
from pydantic import BaseModel

from backend.services.upgrade_service import (
    GITHUB_REPO,
    INSTALLER_UNAVAILABLE,
    UpdateFetchFailed,
    UpdateNotVerified,
    get_installer_info,
    download_installer,
    launch_installer,
    cleanup_upgrade_files,
    clear_handover,
    finished_download_versions,
    is_disk_full,
    is_upgrade_supported,
    read_handover,
    record_handover,
)
from backend.services.shutdown_state import is_shutting_down

from backend.version import APP_VERSION

logger = structlog.get_logger(__name__)

router = APIRouter(prefix="/api/version", tags=["version"])

# GitHub API settings (GITHUB_REPO imported from upgrade_service)
GITHUB_API_URL = f"https://api.github.com/repos/{GITHUB_REPO}/releases/latest"

# Cache settings
CACHE_DURATION = timedelta(hours=1)
ERROR_CACHE_DURATION = timedelta(minutes=5)

# In-memory cache
_cache: dict = {
    "last_check": None,
    "latest_version": None,
    "release_url": None,
    "release_notes": None,
    "error": None,
}


class VersionInfo(BaseModel):
    """Current and latest version information.

    ``error`` is a code (``no_release``, ``rate_limited``, ``github_error``,
    ``timeout``, ``offline``, ``check_failed``) when the check failed. ``error`` and
    ``latest_version`` both null: GitHub answered, but named no usable version.
    """

    current_version: str
    latest_version: Optional[str] = None
    update_available: bool = False
    release_url: Optional[str] = None
    release_notes: Optional[str] = None
    last_checked: Optional[str] = None
    error: Optional[str] = None
    upgrade_supported: bool = False


class UpgradeNotice(BaseModel):
    """Something about an earlier update that the UI says once."""

    code: str  # install_unfinished
    version: str  # the version that update was for


class UpgradeStatus(BaseModel):
    """Status of an ongoing upgrade operation."""

    state: str  # idle, downloading, ready, launching, error
    progress: float = 0.0  # 0-100 for download progress
    error_code: Optional[str] = None  # one of the codes below, in state "error"
    version: Optional[str] = None
    notice: Optional[UpgradeNotice] = None


# Failures reach the UI as codes only, never as a sentence or an exception text;
# the UI has the wording (frontend core/upgrade/upgradeStore.ts,
# ``upgradeErrorKey``). A start can also be refused with one of the version
# check's codes (see ``VersionInfo``). Details go to the log.

# The release or the installer could not be verified against the signed
# manifest (Plan E).
NOT_VERIFIED = "not_verified"
# INSTALLER_UNAVAILABLE and the other codes of UpdateFetchFailed come from
# upgrade_service. This one is for every other failure to get the installer
# ready: a file that is not the published one, or a folder or file that cannot
# be written.
PREPARE_FAILED = "prepare_failed"
NO_SPACE = "no_space"
INSTALLER_MISSING = "installer_missing"
LAUNCH_FAILED = "launch_failed"

# /upgrade/start refused because a download is already running. Not a failure:
# the UI attaches to the running download instead of showing an error.
ALREADY_DOWNLOADING = "already_downloading"

# The notice after an update that Setup did not finish.
INSTALL_UNFINISHED = "install_unfinished"


def _fresh_upgrade_state() -> dict:
    """The idle upgrade state."""
    return {
        "state": "idle",
        "progress": 0.0,
        "error_code": None,
        "version": None,
        "installer_path": None,
        "installer_sha256": None,
    }


# Upgrade state tracking
_upgrade_state: dict = _fresh_upgrade_state()

# Set at start-up when the last update did not finish, until the UI has shown it.
_upgrade_notice: Optional[UpgradeNotice] = None

# The running download task and its generation. Each /upgrade/start that
# launches a download, and each /upgrade/cancel, bumps the generation; a
# download only writes ``_upgrade_state`` while its generation is still
# current, so a cancelled or superseded download can never report "ready" or
# "error" over a newer attempt.
_download_task: Optional["asyncio.Task[None]"] = None
_upgrade_generation = 0

# How long /upgrade/cancel waits for a cancelled download to close its file.
_CANCEL_WAIT_SECONDS = 5.0


def _parse_version(version_str: str) -> tuple:
    """Parse a version string into a comparable ``(major, minor, patch, rank)``.

    XREPO-10 / SD-BE-API-21: the build tooling explicitly allows suffixed
    versions (e.g. ``0.3.3-hotfix1``, ``v0.4.0-rc1``, ``0.3.2.dev0``). The old
    parser did ``int(p)`` over the dotted parts and collapsed the WHOLE version
    to ``(0, 0, 0)`` on any non-numeric component, so a suffixed release was
    silently never offered (``_is_newer`` -> False) and a suffixed *current*
    version saw every release as an upgrade forever.

    This parses the leading numeric component of each of the first three
    dot-separated fields (so ``0.4.0rc1`` -> patch 0) and appends a
    ``release_rank``: ``1`` for a final release, ``0`` when a pre-release
    suffix is present (``-``, or a PEP 440 ``a``/``b``/``rc``/``.dev`` marker).
    That ranks a pre-release BELOW the same ``X.Y.Z`` final release while
    keeping plain numeric ordering (``0.3.10`` > ``0.3.9``) correct. A tag with
    no leading digits at all is unparseable -> ``(0, 0, 0, 0)`` (never newer)
    and is logged rather than silently swallowed.
    """
    # Remove a leading 'v'/'V' prefix if present.
    v = version_str.lstrip("vV").strip()

    # A pre-release marker anywhere (hyphen, or PEP 440 a/b/rc/dev separators)
    # ranks the version below the same X.Y.Z final release.
    is_prerelease = bool(re.search(r"(-|\.dev|[abc]\d|rc\d)", v, re.IGNORECASE))

    parts = v.split(".")
    nums = []
    for part in parts[:3]:
        m = re.match(r"\d+", part)
        if m is None:
            break
        nums.append(int(m.group()))

    if not nums:
        # No leading numeric component at all — not a usable version.
        logger.warning("Could not parse version string", version=version_str)
        return (0, 0, 0, 0)

    # Pad missing components (e.g. "1" -> (1, 0, 0), "1.2" -> (1, 2, 0)).
    while len(nums) < 3:
        nums.append(0)

    return (nums[0], nums[1], nums[2], 0 if is_prerelease else 1)


def _is_newer(latest: str, current: str) -> bool:
    """Check if latest version is newer than current."""
    return _parse_version(latest) > _parse_version(current)


def settle_previous_upgrade() -> None:
    """Start-up: see how the last update ended, and tidy the upgrade folder. Blocking.

    The version still being the one that was handed to Setup means that the
    update did not finish: the UI is given a notice, and the record stays until
    the UI has shown it. Any other version ends the matter.

    A finished download of a newer version is kept, so that the next
    ``/upgrade/start`` need not fetch it again (it is checked against the signed
    manifest first). Everything else in the folder is removed.
    """
    global _upgrade_notice

    _upgrade_notice = None
    handover = read_handover()
    if handover is not None:
        if handover.from_version == APP_VERSION:
            logger.warning(
                "upgrade_handover_unfinished",
                version=APP_VERSION,
                to_version=handover.to_version,
            )
            _upgrade_notice = UpgradeNotice(
                code=INSTALL_UNFINISHED, version=handover.to_version
            )
        else:
            logger.info(
                "upgrade_handover_finished",
                version=APP_VERSION,
                to_version=handover.to_version,
            )
            clear_handover()

    newer = [v for v in finished_download_versions() if _is_newer(v, APP_VERSION)]
    cleanup_upgrade_files(max(newer, key=_parse_version, default=None))


async def _fetch_latest_release(force: bool = False) -> dict:
    """Fetch latest release from GitHub API.

    force=True skips the cache (used by the manual "Check for updates" action so
    it always does a live fetch). Automatic startup/hourly checks leave it False
    to respect GitHub's unauthenticated rate limit.
    """
    global _cache

    now = datetime.now(timezone.utc)

    # Check cache first — use shorter TTL for errors so transient failures retry
    # sooner. A forced (manual) check bypasses the cache entirely.
    if not force and _cache["last_check"]:
        cache_age = now - _cache["last_check"]
        ttl = ERROR_CACHE_DURATION if _cache["error"] else CACHE_DURATION
        if cache_age < ttl:
            return _cache

    # Fetch from GitHub
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.get(
                GITHUB_API_URL,
                headers={
                    "Accept": "application/vnd.github.v3+json",
                    "User-Agent": f"SakaDesk/{APP_VERSION}",
                },
            )

            if response.status_code == 200:
                data = response.json()
                if not isinstance(data, dict):
                    logger.warning("version_check_unexpected_body", reason="not_object")
                    data = {}
                tag = data.get("tag_name")
                body = data.get("body")
                html_url = data.get("html_url")
                # Hardening #64: null notes or tag must not break the check.
                # A tag that is only "v" has no version either.
                latest = tag.lstrip("v") if isinstance(tag, str) else None
                if not latest:
                    latest = None
                    logger.warning("version_check_unexpected_body", reason="no_tag")
                _cache["latest_version"] = latest
                _cache["release_url"] = html_url if isinstance(html_url, str) else None
                _cache["release_notes"] = body[:500] if isinstance(body, str) else ""
                _cache["error"] = None
            elif response.status_code == 404:
                logger.warning("version_check_failed", status=404)
                _cache["error"] = "no_release"
            elif response.status_code == 403:
                logger.warning("version_check_failed", status=403)
                _cache["error"] = "rate_limited"
            else:
                logger.warning("version_check_failed", status=response.status_code)
                _cache["error"] = "github_error"

    except httpx.TimeoutException:
        logger.warning("version_check_failed", reason="timeout")
        _cache["error"] = "timeout"
    except httpx.TransportError as e:
        logger.warning("version_check_failed", error_type=type(e).__name__)
        _cache["error"] = "offline"
    except Exception as e:
        logger.warning("version_check_failed", error_type=type(e).__name__)
        _cache["error"] = "check_failed"

    _cache["last_check"] = now
    return _cache


@router.get("", response_model=VersionInfo)
async def check_version(force: bool = False):
    """Check for updates from GitHub releases.

    force=true bypasses the 1-hour cache — the manual "Check for updates" button
    uses it so a user-initiated check is always live, while the automatic
    startup/hourly checks stay cached.

    A failed check answers 200 with a code in ``error``. ``latest_version`` and
    ``update_available`` then still describe the last release that was seen, so
    a failure does not hide an update that is already known.
    """
    cache = await _fetch_latest_release(force=force)

    update_available = False
    if cache["latest_version"]:
        update_available = _is_newer(cache["latest_version"], APP_VERSION)

    return VersionInfo(
        current_version=APP_VERSION,
        latest_version=cache["latest_version"],
        update_available=update_available,
        release_url=cache["release_url"],
        release_notes=cache["release_notes"],
        last_checked=cache["last_check"].isoformat() if cache["last_check"] else None,
        error=cache["error"],
        upgrade_supported=is_upgrade_supported(),
    )


@router.get("/current")
async def get_current_version():
    """Get current app version without checking for updates."""
    return {"version": APP_VERSION}


@router.get("/upgrade/status", response_model=UpgradeStatus)
async def get_upgrade_status():
    """Get the current status of an ongoing upgrade operation."""
    return UpgradeStatus(
        state=_upgrade_state["state"],
        progress=_upgrade_state["progress"],
        error_code=_upgrade_state["error_code"],
        version=_upgrade_state["version"],
        notice=_upgrade_notice,
    )


@router.post("/upgrade/notice/seen")
async def upgrade_notice_seen():
    """The UI has shown the notice: it is not given again, now or at the next start."""
    global _upgrade_notice

    if _upgrade_notice is None:
        logger.info("upgrade_notice_seen_skipped", reason="no_notice")
        return {"success": True}
    logger.info("upgrade_notice_seen", code=_upgrade_notice.code)
    _upgrade_notice = None
    await asyncio.to_thread(clear_handover)
    return {"success": True}


@router.post("/upgrade/start")
async def start_upgrade():
    """
    Start the upgrade process.

    This will:
    1. Fetch the download URL for the latest version
    2. Download the installer in the background (or take the finished download
       that is still on disk)
    3. Return immediately with status "downloading"

    Poll /upgrade/status to check progress. A refused start answers
    ``success: false`` with an ``error_code``; ``already_downloading`` means
    that a download is already running.
    """
    global _upgrade_state, _download_task, _upgrade_generation

    # C1c: refuse to spawn a NEW writer once shutdown has begun -- the download
    # runs as a background task (``_download_task``) that streams the installer into
    # get_app_data_dir()/"upgrade" (inside the lock-protected data dir). If
    # started after this point it would still be running (and writing) after
    # quiesce_writers()/data_lock.release(), escaping the barrier entirely.
    # Mirrors the same guard on /api/sync/start and /api/sync/verify.
    if is_shutting_down():
        logger.info("upgrade_start_skipped", reason="shutting_down")
        return {"success": False, "error_code": "shutting_down"}

    if not is_upgrade_supported():
        logger.info("upgrade_start_skipped", reason="unsupported_platform")
        return {"success": False, "error_code": "unsupported_platform"}

    if _upgrade_state["state"] == "downloading":
        logger.info("upgrade_start_skipped", reason="already_downloading")
        return {"success": False, "error_code": ALREADY_DOWNLOADING}

    # SD-BE-API-06: claim the "downloading" state SYNCHRONOUSLY, before the first
    # await. The version fetch below awaits a network call (up to 10s); without
    # claiming the state first, two rapid POSTs (double-click / UI retry) both
    # pass the guard above and both schedule a download into the same installer
    # path. We record the state the request started from so we can roll back to
    # exactly that on any early-return error (never clobber a state a concurrent
    # request may have advanced past "downloading").
    _prev_state = dict(_upgrade_state)
    # A cancel during the version fetch below bumps the generation; the start
    # then gives up instead of launching a download nobody is waiting for.
    claimed_generation = _upgrade_generation
    _upgrade_state = {**_fresh_upgrade_state(), "state": "downloading"}

    def _rollback(error_code: str, reason: str) -> dict:
        global _upgrade_state
        logger.info("upgrade_start_skipped", reason=reason)
        # Only roll back if we still own the "downloading" claim we set above --
        # a concurrent cancel/install may have moved the state on.
        if _upgrade_state["state"] == "downloading":
            _upgrade_state = _prev_state
        return {"success": False, "error_code": error_code}

    # Get the latest version. A cached failure, or an answer that named no
    # version, is not reused: "Try again" must reach GitHub.
    if _cache["error"] or (_cache["last_check"] and not _cache["latest_version"]):
        logger.info(
            "upgrade_start_refetch",
            reason="cached_error" if _cache["error"] else "cached_no_version",
        )
        cache = await _fetch_latest_release(force=True)
    else:
        cache = await _fetch_latest_release()
    if _upgrade_generation != claimed_generation:
        logger.info("upgrade_start_skipped", reason="cancelled_during_fetch")
        return {"success": False, "error_code": "cancelled"}
    if cache["error"] or not cache["latest_version"]:
        return _rollback(
            cache["error"] or "no_version",
            "fetch_error" if cache["error"] else "no_version",
        )

    version = cache["latest_version"]

    if not _is_newer(version, APP_VERSION):
        return _rollback("up_to_date", "up_to_date")

    # Commit the resolved version into the download state.
    _upgrade_state["version"] = version

    # Start the download as a tracked task so /upgrade/cancel can stop it.
    _upgrade_generation += 1
    generation = _upgrade_generation
    _download_task = asyncio.create_task(
        _download_and_prepare_upgrade(version, generation)
    )
    logger.info("upgrade_download_started", generation=generation)

    return {"success": True, "version": version}


async def _download_and_prepare_upgrade(
    version: str, generation: Optional[int] = None
) -> None:
    """Background task to download and verify the installer.

    ``generation`` is the /upgrade/start generation this download belongs to.
    When a newer start or a cancel has moved the generation on, the result is
    dropped (and a downloaded installer is not reported "ready"). ``None``
    (direct calls) always writes the state. A failure ends in ``error`` with an
    ``error_code``.
    """
    global _upgrade_state

    def _current() -> bool:
        return generation is None or generation == _upgrade_generation

    try:
        # Get installer info (URL, size, SHA-256 digest)
        try:
            info = await get_installer_info(version)
        except UpdateNotVerified as e:
            if not _current():
                logger.info("upgrade_download_superseded", generation=generation)
                return
            logger.warning(
                "upgrade_download_failed", reason=NOT_VERIFIED, detail=e.reason
            )
            _upgrade_state["state"] = "error"
            _upgrade_state["error_code"] = NOT_VERIFIED
            return
        if not _current():
            logger.info("upgrade_download_superseded", generation=generation)
            return
        if not info:
            logger.warning("upgrade_download_failed", reason="installer_not_found")
            _upgrade_state["state"] = "error"
            _upgrade_state["error_code"] = INSTALLER_UNAVAILABLE
            return

        # Download with progress tracking
        def progress_callback(downloaded: int, total: int):
            if total > 0 and _current():
                _upgrade_state["progress"] = (downloaded / total) * 100

        installer_path = await download_installer(info, progress_callback)

        if not _current():
            logger.info(
                "upgrade_download_superseded",
                generation=generation,
                current=_upgrade_generation,
            )
            return

        if not installer_path:
            _upgrade_state["state"] = "error"
            logger.warning("upgrade_download_failed", reason=PREPARE_FAILED)
            _upgrade_state["error_code"] = PREPARE_FAILED
            return

        _upgrade_state["installer_path"] = installer_path
        _upgrade_state["installer_sha256"] = info.sha256
        _upgrade_state["state"] = "ready"
        _upgrade_state["progress"] = 100.0

        # File name only: the full path holds the Windows account name.
        logger.info("Upgrade ready", file_name=installer_path.name)

    except Exception as e:
        # Error type only: an OSError message carries the (user) file path.
        if isinstance(e, UpdateFetchFailed):
            error_code = e.code
        elif is_disk_full(e):
            error_code = NO_SPACE
        else:
            error_code = PREPARE_FAILED
        logger.error(
            "Upgrade preparation failed",
            error_type=type(e).__name__,
            error_code=error_code,
            generation=generation,
            current=_current(),
        )
        if _current():
            _upgrade_state["state"] = "error"
            _upgrade_state["error_code"] = error_code


async def _quiesce_workers_before_exit() -> None:
    """Run the write barrier and kill index-worker children before a hard exit.

    SD-BE-SVC-01: ``/upgrade/install`` hard-exits the parent with ``os._exit(0)``,
    which bypasses the entire lifespan shutdown (write barrier, search-service
    teardown, ``data_lock.release``) AND desktop.py's ``_kill_children`` (that
    only runs after ``webview.start()`` returns). The idle ``ProcessPoolExecutor``
    index-build worker is left orphaned holding ``_internal`` DLLs open; because
    that worker does NOT hold ``SakaDeskInstanceMutex`` (only the parent does),
    the Inno installer sees the mutex released, proceeds, hits the orphan's
    locked DLLs, and the in-place upgrade rolls back.

    Mirror main.py's ordered barrier (begin_shutdown -> quiesce_writers ->
    release) here, then belt-and-suspenders terminate any remaining
    multiprocessing children so the installer never races a live worker. Imports
    are local: ``backend.main`` imports this module at load time, so importing it
    at module top would be circular.
    """
    import multiprocessing

    from backend.services.shutdown_state import begin_shutdown

    # 1. Refuse to spawn any NEW writer (read paths check this flag).
    begin_shutdown()

    # 2. Drain every registered data-dir writer -- this includes
    #    stop_search_service, which terminates+joins the ProcessPoolExecutor
    #    build worker (the process holding _internal DLLs open). Isolate failures
    #    so one hung hook can't skip the child-kill / lock release below.
    try:
        from backend.main import quiesce_writers, data_lock

        await quiesce_writers()
    except Exception as e:  # pragma: no cover - defensive
        # Error types only, here and below: an OSError message carries the
        # (user) file path.
        logger.error(
            "upgrade_exit_step_failed",
            step="quiesce_writers",
            error_type=type(e).__name__,
        )
        data_lock = None  # type: ignore[assignment]

    # 3. Belt-and-suspenders: terminate any multiprocessing children still
    #    alive (e.g. a worker not owned by the search executor). Joining them
    #    is what guarantees the installer won't hit a live process holding DLLs.
    try:
        for child in multiprocessing.active_children():
            try:
                child.terminate()
                child.join(timeout=3)
                if child.is_alive():
                    # Survived terminate+join — it may still hold _internal DLLs,
                    # which is exactly what makes the in-place upgrade roll back.
                    # Don't let that happen silently: log it and escalate to kill().
                    logger.error(
                        "child_alive_after_terminate_installer_may_fail",
                        pid=child.pid,
                        name=child.name,
                    )
                    try:
                        child.kill()
                        child.join(timeout=2)
                    except Exception as kill_err:
                        logger.error(
                            "child_kill_failed",
                            pid=child.pid,
                            error_type=type(kill_err).__name__,
                        )
            except Exception as e:
                logger.warning(
                    "child_terminate_failed",
                    pid=getattr(child, "pid", None),
                    error_type=type(e).__name__,
                )
    except Exception as e:  # pragma: no cover - defensive
        logger.error(
            "upgrade_exit_step_failed",
            step="terminate_children",
            error_type=type(e).__name__,
        )

    # 4. Release the data-dir lock so the incoming (installed) instance can
    #    acquire it immediately on relaunch.
    try:
        if data_lock is not None:
            data_lock.release()
    except Exception as e:  # pragma: no cover - defensive
        logger.error(
            "upgrade_exit_step_failed",
            step="release_data_lock",
            error_type=type(e).__name__,
        )


@router.post("/upgrade/install")
async def install_upgrade():
    """
    Launch the installer directly.

    Inno Setup handles closing the running app (CloseApplications=yes)
    and relaunching after install ([Run] section).

    Call this only after /upgrade/status shows state="ready".

    The installer is hashed again against the signed SHA-256 right before it
    starts; a mismatch, or no signed hash, ends in ``error`` with
    ``error_code`` ``not_verified``. The attempt is recorded before the launch,
    so the next start can tell whether the update finished
    (:func:`settle_previous_upgrade`).
    """
    global _upgrade_state

    if _upgrade_state["state"] != "ready":
        logger.info("upgrade_install_refused", state=_upgrade_state["state"])
        return {"success": False, "error_code": "not_ready"}

    installer_path = _upgrade_state.get("installer_path")
    if not installer_path or not installer_path.exists():
        logger.warning("upgrade_install_refused", reason="installer_missing")
        return {"success": False, "error_code": INSTALLER_MISSING}

    expected = _upgrade_state.get("installer_sha256")
    if not expected:
        logger.warning("upgrade_install_refused", reason="no_signed_hash")
        _upgrade_state.update(state="error", error_code=NOT_VERIFIED)
        return {"success": False, "error_code": NOT_VERIFIED}

    # Claim "launching" before the (possibly retrying) launch, so a second
    # /upgrade/install during the retries cannot start a second installer.
    _upgrade_state["state"] = "launching"
    target_version = _upgrade_state["version"]
    if target_version:
        await asyncio.to_thread(record_handover, APP_VERSION, target_version)
    else:
        logger.warning("upgrade_handover_not_recorded", reason="no_version")
    try:
        success = await launch_installer(installer_path, expected_sha256=expected)
    except UpdateNotVerified:
        logger.warning("upgrade_install_failed", reason=NOT_VERIFIED)
        # Setup was not started: the user sees this failure now.
        await asyncio.to_thread(clear_handover)
        _upgrade_state.update(state="error", error_code=NOT_VERIFIED)
        return {"success": False, "error_code": NOT_VERIFIED}
    except Exception as e:
        logger.error("upgrade_install_failed", error_type=type(e).__name__)
        success = False

    if success:
        # Schedule hard app exit after a short delay so the response reaches
        # the frontend first. os._exit bypasses finalizers intentionally —
        # sys.exit can hang during async shutdown, and the installer is
        # already waiting to take over the process.
        #
        # SD-BE-SVC-01: run the write barrier + kill the index-worker children
        # BEFORE os._exit, so the installer never races an orphaned worker that
        # still holds _internal DLLs locked (which would roll back the upgrade).
        async def _delayed_exit():
            try:
                await asyncio.sleep(2)
                logger.info("Shutting down for upgrade...")
                await _quiesce_workers_before_exit()
            except Exception as e:
                logger.error(
                    "upgrade_exit_step_failed",
                    step="delayed_exit",
                    error_type=type(e).__name__,
                )
            finally:
                os._exit(0)

        asyncio.create_task(_delayed_exit())

        return {"success": True}
    else:
        logger.warning("upgrade_install_failed", reason=LAUNCH_FAILED)
        await asyncio.to_thread(clear_handover)
        _upgrade_state.update(state="error", error_code=LAUNCH_FAILED)
        return {"success": False, "error_code": LAUNCH_FAILED}


@router.post("/upgrade/cancel")
async def cancel_upgrade():
    """Cancel an ongoing upgrade: stop the download, then clean up files.

    The download task is cancelled and awaited (up to ``_CANCEL_WAIT_SECONDS``)
    so its installer file handle is closed before the upgrade directory is
    removed. After a timeout, cleanup proceeds anyway and may fail to remove
    the still-open ``.part`` file (the next app start retries the cleanup). Bumping the generation makes any download that is still finishing
    drop its result instead of reporting "ready".
    """
    global _upgrade_state, _download_task, _upgrade_generation

    _upgrade_generation += 1
    task = _download_task
    _download_task = None
    if task is not None and not task.done():
        task.cancel()
        try:
            await asyncio.wait_for(asyncio.shield(task), _CANCEL_WAIT_SECONDS)
        except asyncio.CancelledError:
            if not task.done():
                # This handler itself was cancelled (e.g. server shutdown):
                # do not swallow it or touch the data dir afterwards.
                raise
            logger.info("upgrade_download_cancelled")
        except asyncio.TimeoutError:
            logger.warning("upgrade_cancel_wait_timeout", seconds=_CANCEL_WAIT_SECONDS)
        except Exception as e:  # the task's own failure; it is gone either way
            logger.warning("upgrade_cancel_task_error", error_type=type(e).__name__)
    else:
        logger.info("upgrade_cancel_no_download")

    logger.info("upgrade_cancelled", from_state=_upgrade_state["state"])
    cleanup_upgrade_files()

    _upgrade_state = _fresh_upgrade_state()

    return {"success": True}
