"""
In-place Upgrade Service for SakaDesk.

Handles downloading new versions and triggering the upgrade process on Windows.
The upgrade flow:
1. Look up the release and download its signed manifest
   (``SakaDesk-<version>-manifest.json``); it must be signed by a release key
   the app trusts and name exactly this version's installer
   (:mod:`backend.services.release_signing`), else :class:`UpdateNotVerified`
2. Download the installer from its pinned release URL into a private ``.part``
   file, every request (redirects included) over HTTPS on GitHub's release
   hosts; check its size and SHA-256 against the signed manifest (and
   GitHub's digest when present), then rename it to the installer name
3. Right before launch, hash the installer again through a handle that keeps
   writers, renames and deletes out, and start it with that handle inherited
   so it stays open until Setup's loader exits (retrying while Windows
   reports the file in use) with /SILENT /SUPPRESSMSGBOXES /NORESTART
   /LOG=<logs>/installer.log; the app then exits, Setup waits for it to exit,
   installs, and relaunches it

Right before the launch the caller leaves a small record of the attempt
(:func:`record_handover`); the next start compares it with the running version,
so an update that Setup did not finish is noticed.
"""

import asyncio
import contextlib
import errno
import hashlib
import json
import os
import sys
import uuid

import structlog
import subprocess
from collections.abc import Iterator
from pathlib import Path
from typing import BinaryIO, Optional, cast
from urllib.parse import urlparse
from dataclasses import dataclass
from datetime import datetime, timezone

import httpx

from backend.services.platform import is_windows, get_app_data_dir, get_logs_dir
from backend.services import release_signing

logger = structlog.get_logger(__name__)

# GitHub release asset pattern
GITHUB_REPO = "xebjhm/SakaDesk"

# Maximum installer size (500 MB) — abort download if exceeded
MAX_INSTALLER_SIZE = release_signing.MAX_INSTALLER_BYTES

# Windows ERROR_SHARING_VIOLATION: the file is open in another process (or in
# a handle of ours that has not closed yet). Launching retries on it.
_ERROR_SHARING_VIOLATION = 32
LAUNCH_ATTEMPTS = 5
LAUNCH_RETRY_DELAY_SECONDS = 1.0

# Windows ERROR_HANDLE_DISK_FULL and ERROR_DISK_FULL.
_DISK_FULL_WINERRORS = frozenset({39, 112})

# The record of the last hand-over to Setup, in the app data dir. It is kept
# outside the "upgrade" folder, which is cleaned at every start.
_HANDOVER_FILE = "upgrade_handover.json"

# Every updater request, redirects included, must stay on these hosts over
# HTTPS on the default port (SEC-4; hardening #61). No wildcard: a
# *.githubusercontent.com rule also admitted raw, gist and user-content hosts.
_ALLOWED_DOWNLOAD_HOSTS = frozenset(
    {
        "github.com",
        "objects.githubusercontent.com",
        "release-assets.githubusercontent.com",
    }
)
MAX_REDIRECTS = 5


class UpdateNotVerified(Exception):
    """The release has no manifest the app can trust, or the installer changed.

    ``reason`` is a log code. While looking the release up: ``manifest_missing``,
    ``manifest_too_large``, ``manifest_redirect_refused`` or a
    ``release_signing.ManifestRefused`` reason (the manifest is not signed by a
    trusted key for exactly this version's installer). Right before launch:
    ``hash_mismatch`` (the installer on disk is not the signed file).
    """

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


# Codes of UpdateFetchFailed; each names what the user can be told.
OFFLINE = "offline"  # GitHub could not be reached to look the update up
DOWNLOAD_FAILED = "download_failed"  # the connection broke during the download
INSTALLER_UNAVAILABLE = "installer_unavailable"  # GitHub answered, but without it


class UpdateFetchFailed(Exception):
    """The update could not be fetched, for a reason worth telling apart.

    ``code`` is ``OFFLINE``, ``DOWNLOAD_FAILED`` or ``INSTALLER_UNAVAILABLE``.
    """

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


class _HopRefused(Exception):
    """An updater request left the allowed hosts; ``host_class`` is a log code."""

    def __init__(self, host_class: str) -> None:
        super().__init__(host_class)
        self.host_class = host_class


def _is_allowed_download_url(url: str) -> bool:
    """True for ``https://<allowed host>/...`` on the default port, without user info."""
    try:
        parsed = urlparse(url)
        port = parsed.port
    except ValueError:
        return False
    return (
        parsed.scheme == "https"
        and (parsed.hostname or "") in _ALLOWED_DOWNLOAD_HOSTS
        and port in (None, 443)
        and parsed.username is None
        and parsed.password is None
    )


def _host_class(url: str) -> str:
    """A log code for where ``url`` points; never the host itself."""
    try:
        host = urlparse(url).hostname or ""
    except ValueError:
        return "unparsable"
    if host in _ALLOWED_DOWNLOAD_HOSTS:
        return "release_host"  # refused for its scheme, port or user info
    if host.endswith(".github.com") or host.endswith(".githubusercontent.com"):
        return "github_other"
    return "other"


async def _check_hop(request: httpx.Request) -> None:
    """httpx request hook: refuse any request, redirects included, off the allowed URLs."""
    url = str(request.url)
    if not _is_allowed_download_url(url):
        raise _HopRefused(_host_class(url))


def _download_client(timeout: float) -> httpx.AsyncClient:
    """An httpx client whose every request is checked by :func:`_check_hop`."""
    return httpx.AsyncClient(
        timeout=timeout,
        follow_redirects=True,
        max_redirects=MAX_REDIRECTS,
        event_hooks={"request": [_check_hop]},
        # The signed size and SHA-256 are of the raw bytes: never let a
        # transparent content decoding change what is checked.
        headers={"User-Agent": "SakaDesk-Updater", "Accept-Encoding": "identity"},
    )


def release_asset_url(version: str, name: str) -> str:
    """The only URL the updater accepts for release asset ``name`` of ``version``."""
    return f"https://github.com/{GITHUB_REPO}/releases/download/v{version}/{name}"


@dataclass
class InstallerInfo:
    """A downloadable installer that a signed manifest vouches for.

    ``size`` and ``sha256`` come from the signed manifest; ``digest`` is
    GitHub's ``"sha256:<hex>"`` for the asset (a cross-check, may be None).
    """

    url: str
    size: int
    digest: Optional[str]
    sha256: str


def _installer_asset_name(version: str) -> str:
    """The expected installer file name for ``version`` (one leading ``v`` is dropped).

    Matches Inno Setup OutputBaseFilename: SakaDesk-{version}-Setup. The only
    place the updater builds the name, via ``release_signing.installer_asset_name``.
    """
    bare = version[1:] if version.startswith("v") else version
    return release_signing.installer_asset_name(bare)


def _find_asset(assets: list, name: str, expected_url: str) -> Optional[dict]:
    """The asset named exactly ``name`` whose download URL is exactly ``expected_url``."""
    for asset in assets:
        if isinstance(asset, dict) and asset.get("name") == name:
            if asset.get("browser_download_url") == expected_url:
                return asset
            logger.warning("upgrade_asset_refused", reason="url_mismatch")
            return None
    return None


async def _fetch_small(url: str, limit: int) -> Optional[bytes]:
    """GET ``url`` (every hop checked) and return its body if at most ``limit`` bytes.

    Returns None on a non-200 status or an unusable answer (worth retrying).

    Raises:
        UpdateFetchFailed: GitHub could not be reached (``OFFLINE``).
        UpdateNotVerified: the body is larger than ``limit``
            (``manifest_too_large``) or a hop left the allowed hosts
            (``manifest_redirect_refused``); both are logged first.
    """
    try:
        async with _download_client(30.0) as client:
            async with client.stream("GET", url) as response:
                if response.status_code != 200:
                    logger.error(
                        "upgrade_manifest_download_failed", status=response.status_code
                    )
                    return None
                body = bytearray()
                async for chunk in response.aiter_bytes():
                    body.extend(chunk)
                    if len(body) > limit:
                        logger.error(
                            "upgrade_manifest_download_failed", reason="too_large"
                        )
                        raise UpdateNotVerified("manifest_too_large")
                return bytes(body)
    except _HopRefused as e:
        logger.error(
            "upgrade_manifest_download_failed",
            reason="redirect",
            host_class=e.host_class,
        )
        raise UpdateNotVerified("manifest_redirect_refused") from None
    except (httpx.HTTPError, httpx.StreamError) as e:
        logger.error("upgrade_manifest_download_failed", error_type=type(e).__name__)
        if isinstance(e, httpx.TransportError):
            raise UpdateFetchFailed(OFFLINE) from None
    return None


async def get_installer_info(version: str) -> Optional[InstallerInfo]:
    """
    Get the installer for ``version`` ("v0.2.0" or "0.2.0"), vouched for by its signed manifest.

    Returns:
        InstallerInfo with the pinned URL, the signed size and SHA-256 and
        GitHub's digest; None when the version is not a plain release
        version, the release or its installer cannot be found, or GitHub
        answers a request with a non-200 status (worth retrying later).

    Raises:
        UpdateFetchFailed: GitHub could not be reached (``OFFLINE``).
        UpdateNotVerified: the release has no manifest, the manifest is too
            large or its download was redirected off the allowed hosts, or the
            manifest is not signed by a trusted key for exactly this version's
            installer.
    """
    bare = version[1:] if version.startswith("v") else version
    if not release_signing.is_valid_version(bare):
        logger.warning("upgrade_release_refused", reason="version_invalid")
        return None
    installer_name = _installer_asset_name(bare)
    manifest_name = release_signing.manifest_asset_name(bare)
    api_url = f"https://api.github.com/repos/{GITHUB_REPO}/releases/tags/v{bare}"

    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            response = await client.get(
                api_url,
                headers={
                    "Accept": "application/vnd.github.v3+json",
                    "User-Agent": "SakaDesk-Updater",
                },
            )
        if response.status_code != 200:
            logger.error("upgrade_release_lookup_failed", status=response.status_code)
            return None
        data = response.json()
    except (httpx.HTTPError, ValueError) as e:
        logger.error("upgrade_release_lookup_failed", error_type=type(e).__name__)
        if isinstance(e, httpx.TransportError):
            raise UpdateFetchFailed(OFFLINE) from None
        return None

    assets = data.get("assets") if isinstance(data, dict) else None
    if not isinstance(assets, list):
        logger.error("upgrade_release_lookup_failed", reason="no_assets")
        return None
    installer = _find_asset(
        assets, installer_name, release_asset_url(bare, installer_name)
    )
    if installer is None:
        logger.error("upgrade_release_lookup_failed", reason="installer_missing")
        return None
    if (
        _find_asset(assets, manifest_name, release_asset_url(bare, manifest_name))
        is None
    ):
        logger.warning("upgrade_manifest_refused", reason="manifest_missing")
        raise UpdateNotVerified("manifest_missing")

    envelope = await _fetch_small(
        release_asset_url(bare, manifest_name), release_signing.MAX_ENVELOPE_BYTES
    )
    if envelope is None:
        return None
    try:
        manifest = release_signing.verify_update_manifest(envelope, version=bare)
    except release_signing.ManifestRefused as e:
        logger.warning("upgrade_manifest_refused", reason=e.reason)
        raise UpdateNotVerified(e.reason) from None

    digest = installer.get("digest")
    logger.info("upgrade_manifest_verified", size=manifest.size, key_id=manifest.key_id)
    return InstallerInfo(
        url=release_asset_url(bare, installer_name),
        size=manifest.size,
        digest=digest if isinstance(digest, str) else None,
        sha256=manifest.sha256,
    )


async def download_installer(
    info: InstallerInfo, progress_callback=None
) -> Optional[Path]:
    """
    Download the installer and check it against the signed manifest.

    Args:
        info: InstallerInfo from get_installer_info (signed size and SHA-256)
        progress_callback: Optional callback(downloaded_bytes, total_bytes)

    Returns:
        Path to the checked installer, or None when the file is refused or
        cannot be written. Each failure is logged as
        ``installer_download_refused`` / ``installer_download_failed`` with a
        reason code, or ``Error downloading installer`` with the error type.
        An installer already on disk that matches the signed size and SHA-256
        is returned without a download.

    Raises:
        UpdateFetchFailed: the connection broke (``DOWNLOAD_FAILED``) or GitHub
            answered with a non-200 status (``INSTALLER_UNAVAILABLE``).
        OSError: the upgrade folder cannot be created, or the disk is full
            (:func:`is_disk_full`).
    """
    if not _is_allowed_download_url(info.url):
        logger.error(
            "installer_download_refused", reason="url", host_class=_host_class(info.url)
        )
        return None
    if not release_signing.is_sha256_hex(info.sha256) or info.size <= 0:
        logger.error("installer_download_refused", reason="no_signed_hash")
        return None

    # Create upgrade directory in app data (survives reboot better than system temp)
    upgrade_dir = cast(Path, get_app_data_dir() / "upgrade")
    upgrade_dir.mkdir(parents=True, exist_ok=True)

    # Use only the URL's basename (the URL itself is pinned by get_installer_info).
    raw_name = info.url.rsplit("/", 1)[-1]
    filename = Path(raw_name).name
    if not filename.lower().endswith(".exe") or ".." in filename:
        logger.error("installer_download_refused", reason="filename")
        return None
    installer_path = upgrade_dir / filename
    if await asyncio.to_thread(_is_finished_download, installer_path, info):
        logger.info("installer_download_skipped", reason="already_downloaded")
        return installer_path
    # Each download writes its own .part file, so two downloads can never
    # write the same file; only a fully verified download is renamed to the
    # installer name. The finally block removes the .part file on every
    # failure path, including cancellation.
    part_path = upgrade_dir / f"{filename}.{uuid.uuid4().hex[:8]}.part"

    try:
        return await _download_to(info, part_path, installer_path, progress_callback)
    finally:
        try:
            part_path.unlink(missing_ok=True)
        except OSError as e:
            logger.warning("installer_part_cleanup_failed", error_type=type(e).__name__)


def is_disk_full(error: BaseException) -> bool:
    """True when ``error`` says that the disk has no space left."""
    return isinstance(error, OSError) and (
        error.errno == errno.ENOSPC
        or getattr(error, "winerror", None) in _DISK_FULL_WINERRORS
    )


def _is_finished_download(path: Path, info: InstallerInfo) -> bool:
    """Whether ``path`` is the very file the signed manifest names. Blocking.

    A GitHub digest that contradicts the manifest is left to the download,
    which refuses it.
    """
    if info.digest is not None and info.digest != f"sha256:{info.sha256}":
        return False
    try:
        if not path.is_file():
            return False
        if path.stat().st_size != info.size:
            logger.info("installer_on_disk_not_used", reason="size_mismatch")
            return False
        with path.open("rb") as stream:
            actual, _size = release_signing.stream_digest(stream)
    except OSError as e:
        logger.warning(
            "installer_on_disk_not_used",
            reason="unreadable",
            error_type=type(e).__name__,
        )
        return False
    if actual != info.sha256:
        logger.warning("installer_on_disk_not_used", reason="hash_mismatch")
        return False
    return True


async def _download_to(
    info: InstallerInfo, part_path: Path, installer_path: Path, progress_callback
) -> Optional[Path]:
    """Stream ``info.url`` into ``part_path``, check it, rename it to ``installer_path``.

    Returns None when the file is refused or cannot be written. A broken
    connection and a non-200 answer (``UpdateFetchFailed``) and a full disk
    (``OSError``) are raised, so the caller can say so.
    """
    try:
        sha256 = hashlib.sha256()

        async with _download_client(300.0) as client:
            async with client.stream("GET", info.url) as response:
                if response.status_code != 200:
                    logger.error(
                        "installer_download_failed", status=response.status_code
                    )
                    raise UpdateFetchFailed(INSTALLER_UNAVAILABLE)

                total = int(response.headers.get("content-length", 0))
                downloaded = 0

                with open(part_path, "wb") as f:
                    async for chunk in response.aiter_bytes(chunk_size=8192):
                        f.write(chunk)
                        sha256.update(chunk)
                        downloaded += len(chunk)
                        if downloaded > MAX_INSTALLER_SIZE or downloaded > info.size:
                            logger.error(
                                "installer_download_refused", reason="too_large"
                            )
                            return None
                        if progress_callback:
                            progress_callback(downloaded, total)

        if total > 0 and downloaded != total:
            logger.error("installer_download_failed", reason="incomplete")
            raise UpdateFetchFailed(DOWNLOAD_FAILED)

        if downloaded != info.size:
            logger.error("installer_download_refused", reason="size_mismatch")
            return None

        actual_hex = sha256.hexdigest()
        if actual_hex != info.sha256:
            logger.error("installer_download_refused", reason="hash_mismatch")
            return None

        if info.digest is None:
            logger.info("installer_github_digest_absent")
        elif info.digest != f"sha256:{actual_hex}":
            logger.error("installer_download_refused", reason="github_digest_mismatch")
            return None

        logger.info("installer_verified", size=downloaded)
        if not await _replace_with_retry(part_path, installer_path):
            return None
        # File name only: the full path holds the Windows account name.
        logger.info("Installer downloaded", file_name=installer_path.name)
        return installer_path

    except _HopRefused as e:
        logger.error(
            "installer_download_refused", reason="redirect", host_class=e.host_class
        )
        return None
    except (httpx.HTTPError, httpx.StreamError, OSError, ValueError) as e:
        # Error type only: an OSError message carries the (user) file path.
        logger.error("Error downloading installer", error_type=type(e).__name__)
        # The caller's finally removes the partial .part file.
        if is_disk_full(e):
            raise
        if isinstance(e, httpx.TransportError):
            raise UpdateFetchFailed(DOWNLOAD_FAILED) from None
        return None


async def _replace_with_retry(part_path: Path, installer_path: Path) -> bool:
    """Rename the verified ``.part`` file to the installer name.

    ``os.replace`` is atomic on the same volume and replaces an installer left
    by an earlier attempt. If that old file is still open (sharing violation,
    e.g. an antivirus scan), the rename is tried up to ``LAUNCH_ATTEMPTS`` times
    in total, ``LAUNCH_RETRY_DELAY_SECONDS`` apart. Returns False on failure.
    """
    for attempt in range(1, LAUNCH_ATTEMPTS + 1):
        try:
            os.replace(part_path, installer_path)
            return True
        except OSError as e:
            winerror = getattr(e, "winerror", None)
            if winerror == _ERROR_SHARING_VIOLATION and attempt < LAUNCH_ATTEMPTS:
                logger.warning(
                    "installer_replace_retry", attempt=attempt, reason="file_in_use"
                )
                await asyncio.sleep(LAUNCH_RETRY_DELAY_SECONDS)
                continue
            # Error type and code only: the message carries the user path.
            logger.error(
                "installer_replace_failed",
                error_type=type(e).__name__,
                winerror=winerror,
                attempt=attempt,
            )
            return False
    return False  # pragma: no cover - the loop always returns


# CreateFile arguments for _held_for_launch (winnt.h / fileapi.h values).
_GENERIC_READ = 0x80000000
_FILE_SHARE_READ = 0x00000001
_OPEN_EXISTING = 3


@contextlib.contextmanager
def _held_for_launch(path: Path) -> Iterator[BinaryIO]:
    """``path`` open for reading; on Windows nobody can change it while a handle is open.

    The Windows handle shares read access only: writers, renames and deletes
    fail with a sharing violation, while starting the installer (which opens
    it for reading and executing) still works. A child that inherits the handle
    keeps it open past the block. Elsewhere a plain read handle.
    """
    if sys.platform == "win32":
        import _winapi
        import msvcrt

        handle = _winapi.CreateFile(
            str(path),
            _GENERIC_READ,
            _FILE_SHARE_READ,
            _winapi.NULL,
            _OPEN_EXISTING,
            0,
            _winapi.NULL,
        )
        try:
            fd = msvcrt.open_osfhandle(handle, os.O_RDONLY)
        except OSError:
            _winapi.CloseHandle(handle)
            raise
        stream: BinaryIO = os.fdopen(fd, "rb")
    else:
        stream = open(path, "rb")
    with stream:
        yield stream


def _verify_and_start(
    installer_path: Path, expected_sha256: str, log_path: Path
) -> None:
    """Hash the installer under a held handle and start it, handing Setup that handle.

    The handle is inherited by the new process (the only handle it inherits),
    so it stays open, read-only with writers, renames and deletes refused,
    until Setup's loader exits: the loader re-opens its own exe by path and
    runs ``setup.tmp``, which reads the setup header and data from that path
    again. Our copy closes when this function returns.

    Raises UpdateNotVerified("hash_mismatch") (nothing started) or OSError.
    """
    with _held_for_launch(installer_path) as stream:
        actual, _size = release_signing.stream_digest(stream)
        if actual != expected_sha256:
            raise UpdateNotVerified("hash_mismatch")
        extra: dict = {}
        if sys.platform == "win32":
            import msvcrt

            handle = msvcrt.get_osfhandle(stream.fileno())
            os.set_handle_inheritable(handle, True)
            extra["startupinfo"] = subprocess.STARTUPINFO(
                lpAttributeList={"handle_list": [handle]}
            )
        subprocess.Popen(
            [
                str(installer_path),
                "/SILENT",
                "/SUPPRESSMSGBOXES",
                "/NORESTART",
                f"/LOG={log_path}",
            ],
            creationflags=subprocess.DETACHED_PROCESS  # type: ignore[attr-defined]
            | subprocess.CREATE_NEW_PROCESS_GROUP,  # type: ignore[attr-defined]
            close_fds=True,
            **extra,
        )


async def launch_installer(
    installer_path: Path,
    *,
    expected_sha256: str,
    attempts: int = LAUNCH_ATTEMPTS,
    retry_delay: float = LAUNCH_RETRY_DELAY_SECONDS,
) -> bool:
    """
    Check the installer once more and launch it, then prepare for app exit.

    The installer is hashed through :func:`_held_for_launch`, and Setup is
    started with that very handle inherited (and no other), so on Windows the
    file stays read-only and cannot be written, renamed or deleted until
    Setup's loader exits, covering the loader's own re-open by path and
    ``setup.tmp``'s reads of the setup data (hardening #62). The handle pins
    the file, not the path: a directory junction planted earlier on a parent
    folder could still be repointed before the process starts (same-user
    attacker; not addressed).

    The caller (``/upgrade/install``) exits the app right after this returns.
    Inno Setup handles the rest:
    - PrepareToInstall → waits for the app's instance mutex to clear before
      replacing files
    - /SILENT → shows a small progress dialog (not invisible like /VERYSILENT)
    - /LOG → writes ``installer.log`` to the app's logs directory (overwritten
      on each upgrade), so a failed upgrade leaves evidence behind
    - [Run] section → relaunches SakaDesk.exe after install

    When Windows reports the installer in use (sharing violation, e.g. an
    antivirus scan of the fresh file), the attempt is repeated up to
    ``attempts`` times in total, ``retry_delay`` seconds apart. Other errors
    fail at once.

    Args:
        installer_path: Path to the downloaded installer
        expected_sha256: The signed SHA-256 (hex) the installer must have
        attempts: Maximum launch attempts on a sharing violation
        retry_delay: Seconds to wait between attempts

    Returns:
        True if installer was launched successfully

    Raises:
        UpdateNotVerified: the installer is not the signed file (``hash_mismatch``);
            nothing was started.
    """
    if not is_windows():
        logger.error("In-place upgrade only supported on Windows")
        return False

    if not installer_path.exists():
        logger.error("Installer not found", file_name=installer_path.name)
        return False

    try:
        log_path = get_logs_dir() / "installer.log"
    except OSError as e:
        logger.error(
            "Failed to launch installer", error_type=type(e).__name__, step="logs_dir"
        )
        return False
    for attempt in range(1, attempts + 1):
        try:
            await asyncio.to_thread(
                _verify_and_start, installer_path, expected_sha256, log_path
            )
        except UpdateNotVerified:
            logger.error("installer_launch_refused", reason="hash_mismatch")
            raise
        except OSError as e:
            in_use = getattr(e, "winerror", None) == _ERROR_SHARING_VIOLATION
            if in_use and attempt < attempts:
                logger.warning(
                    "installer_launch_retry",
                    attempt=attempt,
                    attempts=attempts,
                    reason="file_in_use",
                )
                await asyncio.sleep(retry_delay)
                continue
            logger.error(
                "Failed to launch installer",
                error_type=type(e).__name__,
                winerror=getattr(e, "winerror", None),
                attempt=attempt,
            )
            return False
        except Exception as e:
            logger.error(
                "Failed to launch installer",
                error_type=type(e).__name__,
                attempt=attempt,
            )
            return False

        # File name only: the logs dir path holds the Windows account name.
        logger.info(
            "Installer launched successfully", log_file=log_path.name, attempt=attempt
        )
        return True
    return False  # pragma: no cover - the loop always returns


@dataclass(frozen=True)
class Handover:
    """An update that was handed to Setup: the version it left and the one it aimed at."""

    from_version: str
    to_version: str


def record_handover(from_version: str, to_version: str) -> None:
    """Remember that Setup is about to be started for ``to_version``.

    Best effort: a record that cannot be written is logged and the update goes
    on (a failure of this update is then not noticed at the next start).
    """
    path = get_app_data_dir() / _HANDOVER_FILE
    part = path.with_name(f"{_HANDOVER_FILE}.tmp")
    record = {
        "from_version": from_version,
        "to_version": to_version,
        "at": datetime.now(timezone.utc).isoformat(),
    }
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        part.write_text(json.dumps(record), encoding="utf-8")
        os.replace(part, path)
    except OSError as e:
        logger.warning("upgrade_handover_record_failed", error_type=type(e).__name__)
        return
    logger.info(
        "upgrade_handover_recorded", from_version=from_version, to_version=to_version
    )


def read_handover() -> Optional[Handover]:
    """The recorded hand-over, or None when there is none.

    A record that is not usable is logged and removed: it only holds two
    version numbers, and nothing can be concluded from it.
    """
    path = get_app_data_dir() / _HANDOVER_FILE
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except OSError as e:
        logger.warning("upgrade_handover_unreadable", error_type=type(e).__name__)
        return None
    except ValueError as e:
        logger.warning("upgrade_handover_unreadable", error_type=type(e).__name__)
        clear_handover()
        return None
    from_version = data.get("from_version") if isinstance(data, dict) else None
    to_version = data.get("to_version") if isinstance(data, dict) else None
    if not isinstance(from_version, str) or not release_signing.is_valid_version(
        to_version
    ):
        logger.warning("upgrade_handover_unreadable", reason="bad_fields")
        clear_handover()
        return None
    return Handover(from_version=from_version, to_version=cast(str, to_version))


def clear_handover() -> None:
    """Forget the recorded hand-over (nothing to do when there is none)."""
    try:
        (get_app_data_dir() / _HANDOVER_FILE).unlink(missing_ok=True)
    except OSError as e:
        logger.warning("upgrade_handover_clear_failed", error_type=type(e).__name__)


def finished_download_versions() -> list[str]:
    """The versions whose installer is in the upgrade folder.

    Only a checked download ever gets the installer name (an unfinished one is
    a ``.part`` file), so the name is enough here; the content is checked again
    before it is used.
    """
    prefix, suffix = release_signing.installer_asset_name("|").split("|")
    versions = []
    try:
        for entry in (get_app_data_dir() / "upgrade").iterdir():
            if not (entry.name.startswith(prefix) and entry.name.endswith(suffix)):
                continue
            version = entry.name[len(prefix) : -len(suffix)]
            if release_signing.is_valid_version(version) and entry.is_file():
                versions.append(version)
    except FileNotFoundError:
        return []
    except OSError as e:
        logger.warning("upgrade_folder_unreadable", error_type=type(e).__name__)
        return []
    return versions


def cleanup_upgrade_files(keep_version: Optional[str] = None) -> None:
    """Remove the files of earlier upgrade attempts.

    With ``keep_version`` the installer of that version stays and everything
    else in the upgrade folder goes; without it the whole folder is removed.
    """
    import shutil

    upgrade_dir = get_app_data_dir() / "upgrade"
    if not upgrade_dir.exists():
        return
    try:
        if keep_version is None:
            shutil.rmtree(upgrade_dir)
            logger.info("Cleaned up upgrade directory")
            return
        kept_name = _installer_asset_name(keep_version)
        entries = [e for e in upgrade_dir.iterdir() if e.name != kept_name]
    except Exception as e:
        logger.warning(
            "Failed to clean up upgrade directory", error_type=type(e).__name__
        )
        return
    removed = 0
    for entry in entries:
        try:
            if entry.is_dir() and not entry.is_symlink():
                shutil.rmtree(entry)
            else:
                entry.unlink()
            removed += 1
        except OSError as e:
            logger.warning(
                "Failed to clean up upgrade directory", error_type=type(e).__name__
            )
    logger.info("upgrade_installer_kept", version=keep_version, removed=removed)


def is_upgrade_supported() -> bool:
    """Check if in-place upgrade is supported on this platform."""
    return cast(bool, is_windows())
