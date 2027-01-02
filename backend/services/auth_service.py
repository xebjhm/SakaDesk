"""
Authentication Service for SakaDesk

Uses pysaka's TokenManager for credential storage (same as CLI).
This ensures consistent behavior across CLI and GUI:
- Windows: Windows Credential Manager (WCM)
- Linux: Plaintext fallback (development only)
"""

import asyncio
import collections
import contextlib
import importlib
import os
import shutil
import sqlite3
import sys
import threading
import time
import structlog
from pathlib import Path
from typing import Any, Callable, Dict, Mapping, Optional, cast
from urllib.parse import urlsplit
import aiohttp
from pysaka import (
    ApiError,
    BrowserAuth,
    Group,
    Client,
    RateLimitedError,
    RefreshFailedError,
    SessionExpiredError,
    is_jwt_expired,
    parse_jwt_expiry,
    get_jwt_remaining_seconds,
)
from pysaka.credentials import CredentialStoreError, TokenManager, get_token_manager

from backend.services import refresh_gate, session_alert, session_store, settings_store
from backend.services.background_tasks import track_background_task
from backend.services.log_throttle import LogThrottle
from backend.services.platform import get_session_dir, is_dev_mode, is_test_mode
from backend.services.service_utils import (
    get_all_services,
    get_service_config,
    get_service_enum,
    validate_service,
)
from backend.services.usage_notes import flags as usage_flags

logger = structlog.get_logger(__name__)

# Budget, per event name, for the lines that repeat while the credential store
# cannot be reached: ``auth_status_unverified``, and ``session_renew_error`` when
# its error is a ``CredentialStoreError``. Eight lines let two rounds over four
# services through; then nothing until the ten-minute window ends, and the next
# line is preceded by the ``log_throttled`` count of the lines left out. The
# budget is shared by all services, so when only some of them fail at first, a
# later one may get no line of these two events in that window: its first
# failed read is still named by ``session_store``'s own per-service line.
_store_outage_logs = LogThrottle(limit=8, window_s=600.0)

_GEO_PROVIDERS: tuple[tuple[str, Callable[[dict[str, Any]], Optional[str]]], ...] = (
    (
        "https://ipwho.is/",
        lambda d: d.get("country_code") if d.get("success", True) else None,
    ),
)
"""Geo-IP lookups for the region notice, HTTPS only: a cleartext answer could be
changed on the way (report-hardening #32, audit 2026-11-13)."""

# How long the status path (``get_status``, which the app's loading screen waits
# on) waits for an in-line renewal. A slower renewal keeps running in the
# background and saves its result; this status call answers outcome ``error``.
STATUS_RENEW_TIMEOUT_SECONDS = 20.0

# The longest wait a rate-limited renewal's ``retry_after`` can ask for (the most
# pysaka itself holds refreshes back after a 429).
RATE_LIMIT_MAX_WAIT_SECONDS = 900.0

# How long ``cancel_login`` waits for a cancelled browser login to unwind (its
# browser closing) before it answers anyway; the login keeps unwinding.
LOGIN_CANCEL_WAIT_SECONDS = 10.0

# How many login attempt ids ``cancel_login`` remembers (finished ones, and
# cancels that arrived before their login registered).
_ATTEMPT_MEMORY = 32
# The session cache's "no entry" marker (a cached ``None`` is a stored answer).
_MISSING = object()


# The text of a renewal that could not be done just now. pysaka's own form for a
# failed request: it says nothing about signing in again.
_PASSING_FAILURE = "Network error: ApiError"


class LoginCancelledError(Exception):
    """A login whose attempt was cancelled before it opened a browser."""


class ChromeNotFoundError(Exception):
    """The sign-in could not open its window: Google Chrome is not installed."""


def _is_chrome_missing(error: Exception) -> bool:
    """Whether ``error`` is Playwright's "Chromium distribution 'chrome' is not
    found". Playwright has no own error type for it; the text is never logged."""
    text = str(error)
    return "distribution 'chrome'" in text and "not found" in text


# Why a browser login did not finish: pysaka's reason as the login route's code.
# Any other reason, or none, is ``LOGIN_FAILED_CODE``.
_LOGIN_FAILURE_CODES = {
    "closed": "login_closed",
    "timeout": "login_timeout",
    "offline": "login_offline",
}
LOGIN_FAILED_CODE = "login_failed"

_CHROME_APP_PATHS_KEY = (
    r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe"
)


def chrome_installed() -> Optional[bool]:
    """Whether Google Chrome, which the sign-in opens, is installed.

    Windows: ``chrome.exe`` under ``Google\\Chrome\\Application`` in Program
    Files (either one) or the local app data folder, or named by the App Paths
    registry entry. Other systems: ``google-chrome`` or ``google-chrome-stable``
    on the PATH. ``None`` when the check itself failed (unknown). Never raises.
    Logs ``chrome_check`` (``result``: present, missing or unknown; with
    ``error_type`` when unknown).
    """
    try:
        if sys.platform == "win32":
            found = _chrome_on_windows()
        else:
            found = bool(
                shutil.which("google-chrome") or shutil.which("google-chrome-stable")
            )
    except Exception as e:
        logger.warning("chrome_check", result="unknown", error_type=type(e).__name__)
        return None
    logger.info("chrome_check", result="present" if found else "missing")
    return found


def _chrome_on_windows() -> bool:
    """The Windows half of ``chrome_installed``; errors propagate to it."""
    for variable in ("PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"):
        base = os.environ.get(variable)
        if (
            base
            and Path(base, "Google", "Chrome", "Application", "chrome.exe").is_file()
        ):
            return True
    winreg = importlib.import_module("winreg")  # Windows only
    for hive in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
        try:
            with winreg.OpenKey(hive, _CHROME_APP_PATHS_KEY) as key:
                value, _type = winreg.QueryValueEx(key, "")  # the default value
        except FileNotFoundError:
            continue
        # An empty value would read as the current folder: not a file.
        if Path(str(value).strip('"')).is_file():
            return True
    return False


def _region_is_blocked(country_code: Optional[str]) -> bool:
    """Yodel's web service is Japan-only. A known non-JP country is blocked; an
    unknown country (the geo-IP lookup failed) is NOT blocked — we fail open so a
    lookup failure never produces a false warning."""
    if not country_code:
        return False
    return country_code.upper() != "JP"


def _open_store() -> TokenManager:
    """pysaka's token manager, or a stand-in that reads as "cannot be reached"
    when it cannot be made (``session_store.open_store``)."""
    return session_store.open_store(get_token_manager)


def _note_renew_failure(service: str, error: Optional[Exception] = None) -> None:
    """Start the retry cooldown after a renewal that failed with ``error``.

    After a ``RateLimitedError`` that asks for a longer wait than the usual one,
    the cooldown ends when its ``retry_after`` (at most
    ``RATE_LIMIT_MAX_WAIT_SECONDS``) is over: pysaka sends no refresh before
    then. Logs ``session_renew_rate_limited`` (service, ``wait_s``) in that case.
    """
    asked = error.retry_after if isinstance(error, RateLimitedError) else None
    wait = min(asked or 0.0, RATE_LIMIT_MAX_WAIT_SECONDS)
    extra = wait - session_alert.RENEW_RETRY_SECONDS
    if extra <= 0:
        session_alert.note_renew_failure(service)
        return
    logger.info("session_renew_rate_limited", service=service, wait_s=round(wait))
    # The cooldown has a fixed length, so a longer one starts later.
    session_alert.note_renew_failure(service, now=time.monotonic() + extra)


def renew_through_gate(client: Client, service: str) -> Client:
    """Make ``client`` renew through ``AuthService.renew_for_client``; return it.

    pysaka calls ``client.refresh_access_token`` itself (see
    ``AuthService.renew_for_client`` for when) and keeps the result in memory
    only, so every client that talks to a service must be passed through here.
    Never bind a client that is used while its caller holds ``refresh_gate``
    (the gate is not reentrant).
    """

    async def refresh_access_token(session: aiohttp.ClientSession) -> bool:
        from backend.api.auth import auth_service  # local: it imports this module

        return await auth_service.renew_for_client(service, client)

    client.refresh_access_token = refresh_access_token  # type: ignore[method-assign]
    return client


class AuthService:
    def __init__(self):
        self._session_dir = get_session_dir()
        self._browser_lock = asyncio.Lock()
        # The in-progress browser-login task, so a newer login can supersede it.
        self._active_login_task: Optional["asyncio.Task[Any]"] = None
        # The service of ``_active_login_task`` (an id), so a cancel for one
        # service never stops another's login.
        self._active_login_service: Optional[str] = None
        # Services whose login the user cancelled (``cancel_login``) and that are
        # still unwinding. ``POST /login`` reads it (``consume_login_cancel``) to
        # answer 409 instead of propagating the cancellation; a cancellation
        # without a marker (shutdown, a superseding login) still propagates.
        self._cancelled: set[str] = set()
        # Services signed in to in this run (``_unselected``).
        self._signed_in: set[str] = set()
        # The frontend's id for the active login (``attempt``), when it sent one.
        self._active_login_attempt: Optional[str] = None
        # Attempts that already finished, so a late cancel answers False (the
        # login may have succeeded) instead of waiting for a login that is over.
        self._finished_attempts: "collections.deque[str]" = collections.deque(
            maxlen=_ATTEMPT_MEMORY
        )
        # Cancels that arrived before their login registered (still in transit,
        # or behind an older login's supersede): the login refuses to start.
        self._pending_cancels: "collections.deque[tuple[str, str]]" = collections.deque(
            maxlen=_ATTEMPT_MEMORY
        )
        # Why each service's last browser login returned False, as a code, until
        # the login route reads it (``consume_login_failure``).
        self._login_failures: Dict[str, str] = {}
        # SD-BE-API-04: in-process cache of the loaded session per service.
        # The OS keyring read (Windows Credential Manager) costs hundreds of ms
        # and GET /api/auth/status is polled by the frontend for EVERY service on
        # every call. Cache the loaded session so a poll is one WCM read per
        # service at most, and invalidate on save/delete/refresh so the next
        # read goes to the store. Every store read goes through
        # ``session_store.load``, which returns the session this process saved
        # when the store answers with an older one, so a read right after a
        # save caches the saved session. Keyed by Group.value. A None value is
        # a real cache entry meaning "no session"; a missing key means "unknown".
        self._session_cache: Dict[str, Optional[Dict[str, Any]]] = {}
        # Bumped by every invalidate (per service, and all at once for a full
        # clear), so a store read that started before an invalidate never
        # fills the cache after it (see _load_session_cached).
        self._cache_generation: Dict[str, int] = {}
        self._cache_epoch = 0
        # Guards the compare-and-fill against a concurrent invalidate. Held
        # only around dict operations: never across a store read or an await.
        self._cache_lock = threading.Lock()

    def _get_group(self, service: str) -> Group:
        """Convert service string to Group enum."""
        return get_service_enum(service)

    def _load_session_cached(self, group_value: str) -> Optional[Dict[str, Any]]:
        """Load a service's session, using the in-process cache when warm.

        On a cache miss this performs the (potentially slow) keyring read
        through ``session_store.load`` (serialised, stale reads corrected) and
        stores the result. Callers on the event loop must run this via
        ``asyncio.to_thread`` (see SD-BE-API-04) so the read never blocks the
        loop; the cache makes the common (warm) case a pure dict lookup.

        The read is stored only when no invalidate happened while it ran (a
        save in another thread invalidates after writing), so a read from
        before a save never fills the cache with the older session; it is
        returned either way. A store that cannot be reached raises
        (``session_store.load``) and caches nothing.
        """
        # one lookup: an invalidate in another thread may pop the entry at any time
        cached = self._session_cache.get(group_value, _MISSING)
        if cached is not _MISSING:
            return cast(Optional[Dict[str, Any]], cached)
        with self._cache_lock:
            before = (self._cache_epoch, self._cache_generation.get(group_value, 0))
        session = session_store.load(group_value, tm=_open_store())
        with self._cache_lock:
            after = (self._cache_epoch, self._cache_generation.get(group_value, 0))
            filled = before == after
            if filled:
                self._session_cache[group_value] = session
        if not filled:
            logger.debug(
                "auth_cache_fill_skipped", service=group_value, reason="invalidated"
            )
        return session

    def _invalidate_session_cache(self, group_value: Optional[str] = None) -> None:
        """Drop cached session(s) so the next read reflects a save/delete/refresh.

        Pass a Group.value to invalidate one service, or None to clear all.
        Bumps the generation so a read already in flight does not refill it.
        """
        with self._cache_lock:
            if group_value is None:
                self._cache_epoch += 1
                self._session_cache.clear()
            else:
                self._cache_generation[group_value] = (
                    self._cache_generation.get(group_value, 0) + 1
                )
                self._session_cache.pop(group_value, None)

    def _reload_session_fresh(self, group_value: str) -> Optional[Dict[str, Any]]:
        """Drop the cache entry and re-read the stored session (blocking keyring read).

        Run via ``asyncio.to_thread`` when called from the event loop.
        """
        self._invalidate_session_cache(group_value)
        return self._load_session_cached(group_value)

    def invalidate_session(self, service: str) -> None:
        """Drop the cached session of ``service`` after another component changed it.

        ``SyncService`` saves refreshed tokens and deletes expired sessions through
        ``session_store`` itself; calling this afterwards makes the next
        :meth:`get_status` re-read the store, so the auto-sync scheduler's
        authentication gate reflects the stored session. Logs ``auth_cache_invalidated``
        (service). An unknown service id is logged as ``auth_cache_invalidate_skipped``
        and ignored.
        """
        try:
            group = self._get_group(service)
        except ValueError:
            logger.warning(
                "auth_cache_invalidate_skipped",
                service=service,
                reason="unknown_service",
            )
            return
        self._invalidate_session_cache(group.value)
        logger.info("auth_cache_invalidated", service=service)

    def _is_token_expired(self, token: str) -> bool:
        """Check if JWT token is expired. Uses shared pysaka utility."""
        expired = is_jwt_expired(token)
        remaining = get_jwt_remaining_seconds(token)
        exp_timestamp = parse_jwt_expiry(token)

        if remaining is not None:
            logger.debug(
                "Token expiry check",
                expired=expired,
                remaining_seconds=remaining,
                exp_timestamp=exp_timestamp,
            )
        else:
            logger.warning("Token does not have expected JWT structure")

        return cast(bool, expired)

    def _get_token_expiry_timestamp(self, token: str) -> Optional[int]:
        """Extract expiry timestamp from JWT token. Uses shared pysaka utility."""
        return cast(Optional[int], parse_jwt_expiry(token))

    def _get_service_auth_status(self, service: str) -> dict:
        """Get authentication status for a single service.

        A credential store that cannot be reached, now or since the start, is not
        "signed out": it reads ``token_expired`` without a token, which
        :meth:`_settle` retries, and ``store_unavailable``, so the app keeps the
        ways to sign in open when it lasts. Each such read logs
        ``auth_status_unverified`` (warning) through ``_store_outage_logs``: at
        most 8 lines per 10 minutes for all services together, then one
        ``log_throttled`` count before the next line.
        """
        try:
            group = self._get_group(service)
            token_data = self._load_session_cached(group.value)

            if token_data:
                token = token_data.get("access_token")
                cookies = token_data.get("cookies", {})
                cookie_keys = list(cookies.keys()) if cookies else []

                logger.debug(
                    "Loaded session from TokenManager",
                    service=service,
                    has_token=bool(token),
                    has_cookies=bool(cookies),
                    cookie_keys=cookie_keys,
                )

                if token:
                    expires_at = self._get_token_expiry_timestamp(token)
                    if self._is_token_expired(token):
                        logger.warning(
                            "Token is expired, returning token_expired status",
                            service=service,
                        )
                        return {
                            "authenticated": False,
                            "token_expired": True,
                            "expires_at": expires_at,
                            "message": "Token expired. Please re-login.",
                        }
                    logger.info(
                        "Auth status check: authenticated and token valid",
                        service=service,
                        expires_at=expires_at,
                    )
                    return {
                        "authenticated": True,
                        "expires_at": expires_at,
                        "app_id": token_data.get("x-talk-app-id"),
                        "storage_type": "secure"
                        if not is_dev_mode()
                        else "development",
                    }
            else:
                logger.debug("No token data found in TokenManager", service=service)
        except CredentialStoreError as e:
            _store_outage_logs.log(
                logger.warning,
                "auth_status_unverified",
                service=service,
                reason=e.reason,
                error_type=e.error_type,
            )
            return {
                "authenticated": False,
                "token_expired": True,
                "store_unavailable": True,
            }
        except Exception as e:
            logger.error(
                "Failed to check auth status",
                service=service,
                error_type=type(e).__name__,
                exc_info=True,
            )

        return {"authenticated": False}

    async def get_status(self, service: Optional[str] = None):
        """
        Check authentication status.

        Args:
            service: If provided, return status for that service only.
                     If None, return status for all services.

        Returns:
            If service is provided: dict with 'authenticated' key for that service.
            If service is None: dict with 'services' key containing status for all services.

        A service that is not on the rail (:meth:`_unselected`) reads
        ``{"authenticated": False}``: its stored session is neither read nor
        renewed, so nothing syncs or renews it in the background.
        """
        logger.debug("Checking authentication status", service=service)

        # Test mode: always return authenticated with test config
        if is_test_mode():
            from backend.fixtures.test_data import TEST_AUTH_CONFIG

            if service:
                validate_service(service)
                return {
                    "authenticated": True,
                    "app_id": TEST_AUTH_CONFIG.get("x-talk-app-id"),
                    "storage_type": "test_mode",
                }
            return {
                "services": {
                    s: {
                        "authenticated": True,
                        "app_id": TEST_AUTH_CONFIG.get("x-talk-app-id"),
                        "storage_type": "test_mode",
                    }
                    for s in get_all_services()
                }
            }

        unselected = await self._unselected()
        if service:
            validate_service(service)
            if self._get_group(service).value in unselected:
                logger.debug("auth_status_not_selected", service=service)
                return {"authenticated": False}
            # SD-BE-API-04: the keyring read happens inside _get_service_auth_status
            # (via _load_session_cached). Offload it so a cold read never blocks
            # the event loop; a warm cache hit returns almost immediately.
            status = await asyncio.to_thread(self._get_service_auth_status, service)
            return await self._settle(service, status)

        # Return status for all services. One thread hop reads them all (each may
        # be a WCM round-trip on a cold cache), keeping the polled endpoint off
        # the event loop.
        def _all_status() -> Dict[str, Any]:
            return {
                s: self._get_service_auth_status(s)
                for s in get_all_services()
                if s not in unselected
            }

        if unselected:
            logger.debug("auth_status_not_selected", services=sorted(unselected))
        statuses = await asyncio.to_thread(_all_status)
        # Settle concurrently: each renewal is bounded by
        # STATUS_RENEW_TIMEOUT_SECONDS, so the loading screen waits for the
        # slowest one rather than the sum.
        names = list(statuses)
        settled = await asyncio.gather(*(self._settle(s, statuses[s]) for s in names))
        by_service: Dict[str, Any] = dict(zip(names, settled))
        return {
            "services": {
                s: by_service.get(s, {"authenticated": False})
                for s in get_all_services()
            }
        }

    async def stored_sign_ins(self) -> list[str]:
        """The services with a stored session, whatever its state.

        Nothing is renewed and the network is not used: an expired or a dead
        session still counts, and so does a service that is not on the rail. A
        store that cannot be read counts as none for that service (one
        ``stored_sign_in_unread``). Empty in test mode. Never raises.
        """
        if is_test_mode():
            return []

        def read() -> list[str]:
            found: list[str] = []
            for service in get_all_services():
                try:
                    session = self._load_session_cached(self._get_group(service).value)
                except Exception as e:
                    logger.warning(
                        "stored_sign_in_unread",
                        service=service,
                        error_type=type(e).__name__,
                    )
                    continue
                if session:
                    found.append(service)
            return found

        found = await asyncio.to_thread(read)
        logger.info("stored_sign_ins_read", services=len(found))
        return found

    async def _unselected(self) -> frozenset[str]:
        """The services the user does not have on the rail.

        Empty when the selection cannot be read, and while nothing is selected:
        the first-launch picker comes after the first status read and needs the
        real one. A service signed in to in this run counts as selected, because
        the frontend may save its selection later than that.
        """
        from backend.services.memories.notify_scheduler import read_selected_services

        selected = await read_selected_services()
        if not selected:
            return frozenset()
        return frozenset(get_all_services()) - selected - self._signed_in

    async def _renew_and_report(
        self, service: str, rejected_token: Optional[str] = None
    ) -> str:
        """``renew_expired`` plus the ``session_alert`` report its outcome calls for.

        ``dead`` / ``no_cookies`` report ``expired``; ``refresh_failed`` reports
        ``refresh_failed`` (a mark on the second strike). Runs to completion
        even when the call that started it stopped waiting. ``rejected_token``
        is passed on to ``renew_expired``.
        """
        if rejected_token is None:
            outcome = await self.renew_expired(service)
        else:
            outcome = await self.renew_expired(service, rejected_token)
        if outcome in ("dead", "no_cookies"):
            await session_alert.report(service, "expired")
        elif outcome == "refresh_failed":
            await session_alert.report(service, "refresh_failed")
        return outcome

    async def _renew_for_status(self, service: str) -> str:
        """Wait at most ``STATUS_RENEW_TIMEOUT_SECONDS`` for a renewal.

        The renewal runs as a tracked background task (``_renew_and_report``)
        and is awaited through ``asyncio.shield``: the timeout only stops this
        status call from waiting. The renewal itself keeps running inside the
        gate and saves (or reports) its result, because cancelling a refresh
        after the server rotated the session cookie would lose the new cookie
        and kill the session. On timeout the 60 s retry cooldown starts (so
        polls do not pile up behind the busy gate meanwhile; a success clears
        it), ``session_renew`` (outcome ``timeout``) is logged and ``error`` is
        returned for this call.
        """
        task = track_background_task(
            self._renew_and_report(service), name="session_renew_status"
        )
        try:
            return await asyncio.wait_for(
                asyncio.shield(task), STATUS_RENEW_TIMEOUT_SECONDS
            )
        except TimeoutError:
            session_alert.note_renew_failure(service)
            logger.info(
                "session_renew",
                service=service,
                outcome="timeout",
                timeout_s=STATUS_RENEW_TIMEOUT_SECONDS,
                renewal="continues_in_background",
            )
            return "error"

    async def _settle(self, service: str, status: dict) -> dict:
        """Renew an expired token, then report the live status (spec B1 §1).

        Adds ``session_expired: True`` only for a dead session. ``token_expired``
        without ``session_expired`` means "not renewed this time, will retry"
        (outcome ``error``, ``skipped``, a timeout, or a first
        ``refresh_failed`` strike). A marked service reads ``session_expired``
        unless its slow retry (``refresh_failed`` marks only, see
        ``session_alert.MARKED_RETRY_SECONDS``) is due and refreshes for real
        (outcome ``ok``).

        After outcome ``ok`` / ``not_expired`` the status is read again (the
        renewal left a fresh store read, or none, in the cache: a save
        invalidates it). ``session_store.load`` returns the
        renewed session even when the credential store still answers with the
        earlier one, so a renewal reports authenticated. Only a renewed token
        that itself reads expired (clock skew) starts the retry cooldown and
        logs ``session_renew_still_expired`` (``expires_at``).
        """
        marked = session_alert.needs_login(service)
        if marked and not session_alert.may_renew(service):
            return {**status, "authenticated": False, "session_expired": True}
        if not marked and not status.get("token_expired"):
            return status
        outcome = await self._renew_for_status(service)
        if outcome in ("ok", "not_expired") and not session_alert.needs_login(service):
            fresh = await asyncio.to_thread(self._get_service_auth_status, service)
            if fresh.get("token_expired"):
                # Renewed (or found renewed) yet the token itself reads expired
                # (e.g. clock skew; a stale store read is already corrected by
                # session_store): back off so the next poll does not refresh
                # again at once.
                session_alert.note_renew_failure(service)
                logger.warning(
                    "session_renew_still_expired",
                    service=service,
                    expires_at=fresh.get("expires_at"),
                )
            return fresh
        # _renew_and_report already fed session_alert: dead / no_cookies always
        # mark; otherwise a mark (second strike, or a retry that failed) means a
        # dead session for now.
        if outcome in ("dead", "no_cookies") or session_alert.needs_login(service):
            return {**status, "authenticated": False, "session_expired": True}
        return status

    def _load_token_for_renewal(self, service: str) -> tuple[Optional[dict], bool]:
        """Fresh (uncached) stored session and whether its token is expired."""
        group = self._get_group(service)
        self._invalidate_session_cache(group.value)
        data = self._load_session_cached(group.value)
        token = (data or {}).get("access_token")
        if not token:
            return data, False
        return data, self._is_token_expired(token)

    def _save_refreshed(self, service: str, client: Client) -> float:
        """Persist the credentials ``client`` just refreshed; return remaining seconds.

        Saves through ``session_store.save`` (read back and saved once more on a
        mismatch, then remembered for this run). When the credential store
        refuses the write, the new session is kept in memory, used, and written
        by a later read or renewal: the service has already replaced the old
        one. A successful refresh always sets ``access_token`` (pysaka raises
        rather than returning success without one), so narrow ``str | None``
        to ``str`` here.
        """
        group = self._get_group(service)
        new_token = cast(str, client.access_token)
        session_store.save(
            group.value,
            new_token,
            client.refresh_token,  # persist any refresh_token returned; parity with sync_service
            client.cookies,
            tm=_open_store(),
        )
        refresh_gate.note_saved()
        # SD-BE-API-04: refresh rotated the stored token; invalidate the cache so
        # status reads pick up the new (longer-lived) one.
        self._invalidate_session_cache(group.value)
        return self._get_token_remaining_seconds(new_token)

    async def renew_expired(
        self, service: str, rejected_token: Optional[str] = None
    ) -> str:
        """Renew ``service``'s expired token with its session cookie, single-flight.

        ``rejected_token`` is a token the server just answered 401 to: while it
        is still the stored one it is renewed even if its own expiry has not
        passed; once another caller stored a different one, only that token's
        expiry counts. With it, the cooldown and a ``refresh_failed`` mark block
        a renewal only, not a caller that finds a newer stored token: they are
        applied after waiting at the gate and reading the store. An ``expired``
        mark always blocks.

        Returns ``ok`` (renewed and saved), ``not_expired`` (another caller renewed
        it while we waited, or the stored token is not expired), ``no_cookies``,
        ``dead`` (SessionExpiredError), ``refresh_failed`` (RefreshFailedError,
        a ``False`` refresh, or a refused token that has not expired and has no
        cookie to renew it with), ``error`` (anything else, e.g. pysaka's
        ``ApiError`` while the service cannot be reached, a credential store that
        cannot be reached, or a gate timeout; after a ``RateLimitedError`` the
        cooldown lasts as long as it asks, ``_note_renew_failure``) or
        ``skipped`` (``session_alert.renew_block_reason``: an
        ``expired`` mark, a ``refresh_failed`` mark before its slow retry, or the
        retry cooldown; checked before and again right after acquiring the gate,
        so a caller that waited behind a failed refresh does not refresh again).
        Only ``ok`` (a real refresh) calls ``session_alert.clear``, removing a
        ``refresh_failed`` mark and its tray alert. ``not_expired`` resets
        strikes and cooldown for an unmarked service; a marked service keeps its
        mark (no network proof) and waits for its next slow retry. Logs
        ``session_renew`` (with ``reason`` when skipped, ``after_wait`` when the
        re-check skipped, ``mark_kept`` for an unproven marked retry) and
        ``session_renew_retry`` when a marked service is retried; never raises.
        Outcome ``error`` also logs ``session_renew_error`` (warning,
        ``error_type``): every time, except for a ``CredentialStoreError``,
        which goes through ``_store_outage_logs`` (at most 8 lines per 10 minutes
        for all services together, then one ``log_throttled`` count before the
        next such line).
        Cancellation propagates (a running refresh and save get a bounded time to
        finish first, ``refresh_gate.finish_on_cancel``).
        """

        failure: Optional[Exception] = None

        def blocked(reason: Optional[str]) -> bool:
            return reason is not None and (
                rejected_token is None or reason == "marked_expired"
            )

        reason = session_alert.renew_block_reason(service)
        if blocked(reason):
            logger.info(
                "session_renew", service=service, outcome="skipped", reason=reason
            )
            return "skipped"
        if reason is None and session_alert.needs_login(service):
            logger.info(
                "session_renew_retry",
                service=service,
                kind=session_alert.mark_kind(service),
            )
        try:
            async with refresh_gate.hold(service):
                # Another caller may have failed while we waited at the gate.
                reason = session_alert.renew_block_reason(service)
                data: Optional[dict] = None
                due = expired = False
                if not blocked(reason):
                    data, expired = await asyncio.to_thread(
                        self._load_token_for_renewal, service
                    )
                    rejected = (
                        rejected_token is not None
                        and (data or {}).get("access_token") == rejected_token
                    )
                    due = bool(data) and (expired or rejected)
                if blocked(reason) or (due and reason is not None):
                    logger.info(
                        "session_renew",
                        service=service,
                        outcome="skipped",
                        reason=reason,
                        after_wait=True,
                    )
                    return "skipped"
                if not data or not due:
                    outcome = "not_expired"
                elif not data.get("cookies"):
                    # Refused although not expired: other requests may still
                    # accept the token, so this alone does not end the session.
                    outcome = "no_cookies" if expired else "refresh_failed"
                else:
                    refreshed, _ = await self._refresh_and_save(service, data)
                    outcome = "ok" if refreshed else "refresh_failed"
        except SessionExpiredError:
            outcome = "dead"
        except RefreshFailedError:
            outcome = "refresh_failed"
        except Exception as e:
            error_type = type(e).__name__
            if isinstance(e, CredentialStoreError):
                _store_outage_logs.log(
                    logger.warning,
                    "session_renew_error",
                    service=service,
                    error_type=error_type,
                )
            else:
                logger.warning(
                    "session_renew_error", service=service, error_type=error_type
                )
            failure = e
            outcome = "error"
        if outcome == "ok":
            await session_alert.clear(service)
        elif outcome == "not_expired" and session_alert.needs_login(service):
            # No refresh ran, so nothing proves the session alive: keep the
            # mark and wait for the next slow retry (when this was one).
            if reason is None:
                session_alert.note_renew_failure(service)
            logger.info(
                "session_renew", service=service, outcome=outcome, mark_kept=True
            )
            return outcome
        elif outcome == "not_expired":
            session_alert.report_success(service)
        elif outcome in ("refresh_failed", "error"):
            _note_renew_failure(service, failure)
        logger.info("session_renew", service=service, outcome=outcome)
        return outcome

    async def renew_for_client(self, service: str, client: Client) -> bool:
        """Renew ``service`` for ``client``, whose token the server refused.

        pysaka asks for this on a 401 only. Any other refusal (e.g. 403 or 404)
        never comes here.

        Goes through ``_renew_and_report`` (gate, save, ``session_alert``), then
        gives ``client`` the stored token and cookies: the ones just renewed, or
        the ones another caller renewed while ``client`` held older ones. The
        renewal runs as a tracked task awaited through ``asyncio.shield``, so
        cancelling this call never cuts it off after the server rotated the
        cookie.

        Returns True when ``client`` may repeat its request. Otherwise raises
        what pysaka's own refresh raises: ``SessionExpiredError`` for a dead
        session (or an ``expired`` mark); ``RefreshFailedError`` for a refused
        renewal (or a ``refresh_failed`` mark) and when no session is stored any
        more; ``ApiError`` when nothing was learned about the session (the
        service could not be reached, the cooldown, a store that cannot be
        read), so a sync ends as a passing failure and no strike is counted.
        Logs ``session_renew_client`` (``service``, ``outcome``, and
        ``adopted``: whether ``client`` got a different token).
        """
        rejected = client.access_token
        outcome = await asyncio.shield(
            track_background_task(
                self._renew_and_report(service, rejected), name="session_renew_client"
            )
        )
        if outcome in ("ok", "not_expired"):
            try:
                stored = await session_store.aload(
                    self._get_group(service).value, tm=_open_store()
                )
            except Exception as e:
                logger.warning(
                    "session_renew_client",
                    service=service,
                    outcome="store_unreadable",
                    adopted=False,
                    error_type=type(e).__name__,
                )
                raise ApiError(_PASSING_FAILURE) from e
            token = (stored or {}).get("access_token")
            if stored and token:
                client.cookies = stored.get("cookies")
                client.refresh_token = stored.get("refresh_token")
                await client.update_token(token)
                logger.info(
                    "session_renew_client",
                    service=service,
                    outcome=outcome,
                    adopted=token != rejected,
                )
                return True
            outcome = "no_session"  # e.g. logged out meanwhile
        logger.warning(
            "session_renew_client", service=service, outcome=outcome, adopted=False
        )
        # The texts are pysaka's: some routes pass them on as their ``error``.
        if (
            outcome in ("dead", "no_cookies")
            or session_alert.mark_kind(service) == "expired"
        ):
            raise SessionExpiredError(
                "Your session has been invalidated. "
                "This usually happens when you log in from another browser."
            )
        if outcome in ("error", "skipped") and not session_alert.needs_login(service):
            raise ApiError(_PASSING_FAILURE)
        raise RefreshFailedError(
            "All token refresh attempts failed unexpectedly. "
            "Please log in again to continue using the service."
        )

    async def _refresh_and_save(
        self, service: str, data: Mapping[str, Any]
    ) -> tuple[bool, float]:
        """Refresh the stored session ``data`` and save the result.

        The caller holds ``refresh_gate``. A cancellation waits a bounded time
        for both steps (``refresh_gate.finish_on_cancel``). Uses pysaka's web
        profile (session cookie, then the headless browser). Returns whether it
        refreshed and the new token's remaining seconds (0 when it did not);
        what the refresh or the save raises propagates.
        """
        return await refresh_gate.finish_on_cancel(
            service, self._refresh_then_save(service, data)
        )

    async def _refresh_then_save(
        self, service: str, data: Mapping[str, Any]
    ) -> tuple[bool, float]:
        """The two steps of ``_refresh_and_save``; call that instead."""
        client = Client(
            group=self._get_group(service),
            access_token=data["access_token"],
            cookies=data.get("cookies"),
            auth_dir=self._session_dir,
        )
        async with aiohttp.ClientSession() as session:
            refreshed = await client.refresh_access_token(session)
        if not refreshed:
            return False, 0.0
        return True, await self._save_refreshed_uncancellable(service, client)

    async def _save_refreshed_uncancellable(
        self, service: str, client: Client
    ) -> float:
        """Run ``_save_refreshed`` in a thread and finish it even when cancelled.

        The refresh already rotated the session cookie, so the save must land
        before the caller's ``refresh_gate`` opens; a cancellation (status-path
        timeout) waits for the save, then propagates, unless the save raised:
        then its error does (``session_store.finish_off_loop`` with
        ``error_survives_cancel``).
        """
        return await session_store.finish_off_loop(
            self._save_refreshed, service, client, error_survives_cancel=True
        )

    async def login_with_browser(self, service: str, attempt: Optional[str] = None):
        """
        Launch browser for OAuth login.

        Args:
            service: The service to log in to (e.g., 'hinatazaka46').
            attempt: The frontend's id for this login, so a cancel that arrives
                before the login registers is not lost.

        Returns True once the sign-in was saved: stored (written and read back
        as written), or kept in memory because the credential store cannot be
        reached or never showed it back as written
        (``session_store.not_stored_reason`` tells which, and whether it is
        still remembered when asked). The
        cached nickname, maybe of another account, is then forgotten. False
        when the browser flow returned nothing or failed, also when a store
        that can be read refused the credentials; ``consume_login_failure``
        then says why. A cancellation (``cancel_login``, a newer
        login superseding this one, or shutdown) re-raises ``CancelledError``;
        the caller tells the user's Cancel apart with ``consume_login_cancel``.
        Once the save of the credentials starts the login can no longer be
        cancelled by the user (a shutdown cancel waits for the save).

        Raises:
            LoginCancelledError: ``attempt`` was cancelled before the login
                registered; no browser was opened.
            ChromeNotFoundError: Google Chrome is not installed, so no window
                could be opened.
        """
        validate_service(service)
        group = self._get_group(service)
        self._refuse_if_cancelled_early(service, attempt)

        # Supersede any in-progress browser login (e.g. the user switched
        # services, or a previous window was abandoned). Cancelling closes the
        # old browser and releases the lock, instead of silently queueing behind
        # it — which previously deadlocked until the 5-minute login timeout.
        await self._supersede_active_login(service)

        async with self._browser_lock:
            # A cancel may have arrived while this waited for the supersede or
            # the lock; once registered below, a cancel finds this task.
            self._refuse_if_cancelled_early(service, attempt)
            self._active_login_task = asyncio.current_task()
            self._active_login_service = service
            self._active_login_attempt = attempt
            # pysaka's reason for a login that does not finish. A list of this
            # call's own, so another login cannot overwrite it, and ``append``
            # is safe from whichever thread or loop calls back.
            reasons: list[str] = []
            try:
                logger.info(
                    "Starting browser login",
                    service=service,
                    has_session_dir=bool(self._session_dir),
                )

                creds = await BrowserAuth.login(
                    group=group,
                    headless=False,
                    user_data_dir=str(self._session_dir),
                    channel="chrome",
                    on_failure=reasons.append,
                )

                if creds:
                    # The browser flow stays outside the gate; only the save is
                    # held, so a renewal in flight can never write its older
                    # rotated credentials over this fresh login.
                    async with refresh_gate.hold(service):
                        # Saving a single-session token: from here a Cancel
                        # must not undo the login, so it is no longer the
                        # active one while the save runs in a worker thread
                        # (a shutdown cancel waits for the save).
                        self._clear_active_login(finished=attempt)
                        await session_store.finish_off_loop(
                            self._save_credentials, service, creds
                        )
                    logger.info("Login successful", service=service)
                    self._signed_in.add(group.value)
                    await self._forget_nickname(group.value)
                    await session_alert.clear(service)
                    return True

                code = _LOGIN_FAILURE_CODES.get(
                    reasons[0] if reasons else "", LOGIN_FAILED_CODE
                )
                logger.warning("browser_login_failed", service=service, code=code)
                self._login_failures[service] = code
                return False

            except asyncio.CancelledError:
                logger.info(
                    "browser_login_cancelled",
                    service=service,
                    reason="user" if service in self._cancelled else "superseded",
                )
                raise
            except Exception as e:
                if _is_chrome_missing(e):
                    logger.warning(
                        "browser_login_failed", service=service, code="chrome_not_found"
                    )
                    raise ChromeNotFoundError() from None
                logger.error(
                    "Login error",
                    service=service,
                    code=LOGIN_FAILED_CODE,
                    error_type=type(e).__name__,
                )
                self._login_failures[service] = LOGIN_FAILED_CODE
                return False
            finally:
                if self._active_login_task is asyncio.current_task():
                    self._clear_active_login(finished=attempt)

    def consume_login_failure(self, service: str) -> str:
        """Why the last ``login_with_browser`` of ``service`` returned False, and
        forget it: ``login_closed``, ``login_timeout``, ``login_offline`` or
        ``login_failed`` (anything else, also when nothing was noted). Call it
        right after that False, before awaiting anything else."""
        return self._login_failures.pop(service, LOGIN_FAILED_CODE)

    def _clear_active_login(self, finished: Optional[str] = None) -> None:
        self._active_login_task = None
        self._active_login_service = None
        self._active_login_attempt = None
        if finished is not None:
            self._finished_attempts.append(finished)

    def _refuse_if_cancelled_early(self, service: str, attempt: Optional[str]) -> None:
        """Raise ``LoginCancelledError`` when ``attempt`` has a pending cancel."""
        if attempt is None or (service, attempt) not in self._pending_cancels:
            return
        self._pending_cancels.remove((service, attempt))
        self._finished_attempts.append(attempt)
        logger.info("browser_login_cancelled", service=service, reason="early")
        raise LoginCancelledError()

    async def _cancel_and_wait(
        self, task: "asyncio.Task[Any]", timeout: Optional[float] = None
    ) -> bool:
        """Cancel ``task`` and wait for it to unwind (its browser closes, the
        lock is released). Returns False when ``timeout`` ran out first; the
        task keeps unwinding."""
        task.cancel()
        done, _ = await asyncio.wait({task}, timeout=timeout)
        if task in done and not task.cancelled():
            # Retrieve the result so an exception is never reported unretrieved.
            with contextlib.suppress(Exception):
                task.exception()
        return task in done

    async def cancel_login(self, service: str, attempt: Optional[str] = None) -> bool:
        """Cancel the browser login of ``service`` (the dialog's Cancel).

        - The active login of ``service`` (and of ``attempt``, when both carry
          one): cancels it and waits up to ``LOGIN_CANCEL_WAIT_SECONDS`` for it
          to unwind (its browser closes, ``_browser_lock`` is released). While
          it unwinds, ``service`` carries the marker ``consume_login_cancel``
          reads. A wait that runs out is logged ``login_cancel_timeout`` and
          still answers True; the marker stays until the login is done.
        - An ``attempt`` that has not registered yet and has not finished: the
          cancel is kept, and that login refuses to start (no browser opens).
        - Otherwise (no login, another service's, or one that finished, which
          may have saved its credentials): nothing happens.

        Returns True when a login was cancelled (or will refuse to start), False
        otherwise. Logs ``login_cancel`` (service, outcome ``cancelled`` |
        ``pending`` | ``none``).

        Raises:
            ValueError: ``service`` is not a known service.
        """
        validate_service(service)
        task = self._active_login_task
        active = (
            task is not None
            and not task.done()
            and self._active_login_service == service
            and (attempt is None or self._active_login_attempt in (None, attempt))
        )
        if not active or task is None:
            if attempt is not None and attempt not in self._finished_attempts:
                self._pending_cancels.append((service, attempt))
                logger.info("login_cancel", service=service, outcome="pending")
                return True
            logger.info("login_cancel", service=service, outcome="none")
            return False
        self._cancelled.add(service)
        logger.info("login_cancel", service=service, outcome="cancelled")

        def drop_marker(_task: "asyncio.Task[Any]") -> None:
            self._cancelled.discard(service)

        try:
            finished = await self._cancel_and_wait(task, LOGIN_CANCEL_WAIT_SECONDS)
        except asyncio.CancelledError:
            # This request itself was cancelled (shutdown): the login still
            # unwinds and drops the marker when done.
            task.add_done_callback(drop_marker)
            raise
        if finished:
            self._cancelled.discard(service)
        else:
            logger.warning(
                "login_cancel_timeout",
                service=service,
                wait_s=LOGIN_CANCEL_WAIT_SECONDS,
            )
            task.add_done_callback(drop_marker)
        return True

    def consume_login_cancel(self, service: str) -> bool:
        """True once if ``cancel_login`` is unwinding ``service``'s login.

        ``POST /login`` calls this when ``login_with_browser`` raised
        ``CancelledError``: True means the user cancelled (answer 409), False
        means another cancellation (shutdown, a superseding login) that must
        propagate. The marker is removed, so it is read at most once.
        """
        if service in self._cancelled:
            self._cancelled.discard(service)
            return True
        return False

    async def _supersede_active_login(self, new_service: str) -> None:
        """Cancel any in-progress browser login so a newer one can take over."""
        task = self._active_login_task
        if task is not None and not task.done():
            logger.info(
                "Superseding in-progress browser login", new_service=new_service
            )
            # Wait for it to unwind (closing its browser, releasing the lock).
            await self._cancel_and_wait(task)

    def _save_credentials(self, service: str, creds: Mapping[str, Any]):
        """Save a sign-in through ``session_store`` (pysaka's TokenManager).

        While the store cannot be reached the sign-in is kept for this run. A
        store that can be read but refuses the write raises. After the save it
        asks ``session_store.not_stored_reason`` once. For ``None`` it logs
        ``Credentials saved to TokenManager``: the store showed the sign-in
        back as written (at its save, or to a read since) and it is still
        remembered (or a session another program stored since was read from
        the store). Any other answer logs
        ``login_not_stored`` (warning, ``service``, ``reason``):
        ``not_written`` when the store did not take it, ``not_confirmed`` when
        it took it and never showed it back as written, ``not_held`` when
        nothing is remembered any more, as after a sign-out in between. With
        the first two reasons the sign-in is remembered at that moment, and a
        read that finds nothing stored does not forget it
        (``session_store.load``); with ``not_held`` it is not.
        """
        group = self._get_group(service)
        try:
            # Pass missing keys through as None (partial/cleared creds).
            session_store.save(
                group.value,
                creds.get("access_token"),
                creds.get("refresh_token"),
                creds.get("cookies"),
                tm=_open_store(),
                login=True,
            )
            # SD-BE-API-04: freshly-saved credentials must invalidate the cache
            # so the next status read reflects them instead of the stale entry.
            self._invalidate_session_cache(group.value)
            reason = session_store.not_stored_reason(group.value)
            if reason is None:
                logger.info("Credentials saved to TokenManager", service=service)
            else:
                # Not shown back by the store, or gone again: not known to be stored.
                logger.warning("login_not_stored", service=service, reason=reason)
                if reason == "not_written":
                    usage_flags.problem("sign_in_not_kept")
        except Exception as e:
            logger.error(
                "Failed to save credentials",
                service=service,
                error_type=type(e).__name__,
            )
            usage_flags.problem("sign_in_not_kept")
            raise

    def _delete_session(self, service: str, group: Group) -> None:
        """Delete the stored session (``session_store.delete``) and its cached status.

        Never raises. The store does not confirm this delete, so the log line
        says that it was asked for (``credential_delete_requested``), not done.
        """
        try:
            session_store.delete(group.value, tm=_open_store())
            # SD-BE-API-04: drop the cached session so a subsequent status read
            # does not report the logged-out service as still authenticated.
            self._invalidate_session_cache(group.value)
            logger.info("credential_delete_requested", service=service)
        except Exception as e:
            logger.error(
                "Failed to clear credentials",
                service=service,
                error_type=type(e).__name__,
            )

    async def logout(self, service: str):
        """
        Clear credentials for a specific service and forget its needs-login mark.

        Holds the service's ``refresh_gate`` while deleting, so a renewal that
        already holds it (and saves inside it) finishes first and its session
        is then deleted. If the gate stays busy past ``GATE_WAIT_SECONDS`` the
        session is deleted anyway (``logout_gate_timeout``). Pending memories
        exports are dropped too (``logout_exports_cleared``, ``count``): they
        hold the previous session's content (security audit 2026-11-13).

        Args:
            service: The service to log out of (e.g., 'hinatazaka46').
        """
        validate_service(service)
        group = self._get_group(service)

        try:
            async with refresh_gate.hold(group.value):
                await session_store.finish_off_loop(
                    self._delete_session, service, group
                )
        except TimeoutError:
            logger.warning("logout_gate_timeout", service=service)
            await session_store.finish_off_loop(self._delete_session, service, group)
        await self._after_sign_out(service)

    async def _forget_nickname(self, service: str) -> None:
        """Drop the cached nickname of ``service``: a new sign-in may be another
        account. ``api/profile.py`` fetches it again. Never raises; logs
        ``profile_nickname_cleared`` or ``profile_nickname_clear_failed``."""

        def drop(config: dict) -> None:
            (config.get("user_nicknames") or {}).pop(service, None)

        try:
            config = await settings_store.load_config()
            if service not in (config.get("user_nicknames") or {}):
                return
            await settings_store.update_config(drop)
        except Exception as e:
            logger.warning(
                "profile_nickname_clear_failed",
                service=service,
                error_type=type(e).__name__,
            )
            return
        logger.info("profile_nickname_cleared", service=service)

    async def _after_sign_out(self, service: str) -> None:
        """Drop the needs-login mark of ``service`` and the pending memories exports."""
        # A logged-out service must not keep reporting session_expired.
        await session_alert.clear(service)

        from backend.services.memories import exports

        held = len(exports.store)
        exports.store.clear()
        logger.info("logout_exports_cleared", count=held)

    async def remove_service(self, service: str) -> bool:
        """Stop ``service`` and delete its stored sign-in ("Remove service").

        Cancels its browser login and its running or queued sync, then deletes
        the stored session inside the service's ``refresh_gate``
        (``session_store.delete_confirmed``). Once the credential store confirms
        that nothing is stored, no renewal may write the sign-in back until the
        next login (``session_store.mark_removed``), a sync or blog backup that
        started meanwhile is stopped, and what the sign-in browser keeps for it
        is cleared (:meth:`_clear_browser_sign_in`), and so is its cached
        nickname. Backed-up files are not touched.

        Returns False when that could not be confirmed: a renewal kept the gate
        past ``GATE_WAIT_SECONDS`` (nothing was deleted), the sign-in is still
        stored, or the store could not say. The service then stays as it was,
        except that its sync was cancelled, and removing it can be tried again.
        Logs ``service_remove`` (service, outcome ``removed`` |
        ``renewal_running`` | ``still_stored`` | ``unverified`` | ``test_mode``).

        Raises:
            ValueError: ``service`` is not a known service.
        """
        validate_service(service)
        if is_test_mode():
            logger.info("service_remove", service=service, outcome="test_mode")
            return True
        from backend.services.blog_service import get_blog_backup_manager
        from backend.services.sync_coordinator import get_coordinator

        service = self._get_group(service).value  # as every job and list spells it
        await self.cancel_login(service)
        await get_coordinator().cancel_service(service)
        try:
            async with refresh_gate.hold(service):
                outcome = await session_store.finish_off_loop(
                    self._delete_for_removal, service
                )
        except TimeoutError:
            outcome = "renewal_running"
        if outcome != "removed":
            logger.warning("service_remove", service=service, outcome=outcome)
            return False
        self._signed_in.discard(service)
        await self._forget_nickname(service)
        await self._after_sign_out(service)
        await get_coordinator().cancel_service(service)
        # Last: a sync that was still running may have started one.
        get_blog_backup_manager().stop([service])
        await self._clear_browser_sign_in(service)
        logger.info("service_remove", service=service, outcome=outcome)
        return True

    def _delete_for_removal(self, service: str) -> str:
        """Delete the session and, once the store confirms it is gone, refuse
        later renewals. Blocking; the caller holds the service's gate. Returns
        the outcome (see :meth:`remove_service`); a failure logs
        ``service_remove_failed`` (service, ``reason``, ``error_type``)."""
        reason: Optional[str] = None
        try:
            session_store.delete_confirmed(service, tm=_open_store())
        except Exception as e:
            error_type: Optional[str] = type(e).__name__
            if isinstance(e, CredentialStoreError):
                reason, error_type = e.reason, e.error_type
            logger.warning(
                "service_remove_failed",
                service=service,
                reason=reason,
                error_type=error_type,
            )
            return "still_stored" if reason == "not_deleted" else "unverified"
        finally:
            self._invalidate_session_cache(service)
        session_store.mark_removed(service)
        return "removed"

    async def _clear_browser_sign_in(self, service: str) -> None:
        """Clear what the shared sign-in browser profile keeps for ``service``.

        Every service signs in through one profile, and the others still renew
        through it, so only the cookies of ``service``'s own sites go. The
        profile is never emptied: another service may still need it although its
        stored entry is missing or cannot be read just now. Best effort, never
        raises: the stored session is already deleted. Logs
        ``sign_in_profile_clear`` (service, outcome ``cookies`` |
        ``no_profile`` | ``skipped`` | ``failed``).
        """
        if self._browser_lock.locked():
            # Another service's sign-in window is using the profile.
            logger.info(
                "sign_in_profile_clear",
                service=service,
                outcome="skipped",
                reason="login_open",
            )
            return
        async with self._browser_lock:
            try:
                outcome = await session_store.finish_off_loop(
                    self._clear_profile_files, service
                )
            except Exception as e:
                logger.warning(
                    "sign_in_profile_clear",
                    service=service,
                    outcome="failed",
                    error_type=type(e).__name__,
                )
                return
        logger.info("sign_in_profile_clear", service=service, outcome=outcome)

    def _clear_profile_files(self, service: str) -> str:
        """The blocking part of :meth:`_clear_browser_sign_in`; returns its outcome."""
        profile = Path(self._session_dir)
        config = get_service_config(service)
        hosts = {
            host
            for key in ("auth_url", "api_base")
            if (host := urlsplit(str(config[key])).hostname)
        }
        names = sorted(hosts | {f".{host}" for host in hosts})
        # Chrome keeps the cookies under Network; older profiles beside it.
        found = False
        for relative in ("Default/Network/Cookies", "Default/Cookies"):
            database = profile / relative
            if not database.is_file():
                continue
            found = True
            with contextlib.closing(sqlite3.connect(database, timeout=2)) as c, c:
                c.executemany(
                    "DELETE FROM cookies WHERE host_key = ?", [(n,) for n in names]
                )
        return "cookies" if found else "no_profile"

    def _get_token_remaining_seconds(self, token: str) -> float:
        """Get seconds remaining until token expires. Uses shared pysaka utility."""
        remaining = get_jwt_remaining_seconds(token)
        if remaining is None:
            return -1  # Assume expired if can't parse
        return float(remaining)

    async def refresh_if_needed(
        self, service: str, threshold_minutes: int = 10
    ) -> dict:
        """
        Check token expiry and refresh if within threshold.

        Called by frontend polling to proactively refresh tokens before expiry.

        Args:
            service: The service to check/refresh (e.g., 'hinatazaka46').
            threshold_minutes: Refresh if token expires within this many minutes.

        Returns:
            dict with 'refreshed' (bool), 'remaining_seconds' (float) and 'status':
            ``valid``, ``refreshed``, ``no_token`` (nothing stored, or a damaged
            entry; not a store that cannot be reached), ``refresh_failed`` (the refresh
            returned False), ``skipped`` (``session_alert.renew_block_reason``
            blocks a refresh: marked, or inside the retry cooldown), ``error``
            (an exception; logged by type only) or ``test_mode``.

        Failures feed ``session_alert`` like ``renew_expired`` does:
        ``SessionExpiredError`` reports ``expired``; ``RefreshFailedError`` or a
        ``False`` refresh starts the cooldown and reports ``refresh_failed``; any
        other error starts the cooldown (``_note_renew_failure``). A refresh that
        worked calls ``session_alert.clear``.

        The check and the refresh run as a tracked task awaited through
        ``asyncio.shield`` (``_refresh_when_due``), like the renewal after a
        401: cancelling this call (the app quits) leaves them running, and the
        shutdown drain waits for them.
        """
        validate_service(service)

        logger.debug(
            "refresh_if_needed called",
            service=service,
            threshold_minutes=threshold_minutes,
        )

        if is_test_mode():
            return {
                "refreshed": False,
                "remaining_seconds": 3600,
                "status": "test_mode",
            }

        return cast(
            Dict[Any, Any],
            await asyncio.shield(
                track_background_task(
                    self._refresh_when_due(service, threshold_minutes),
                    name="session_renew_timer",
                )
            ),
        )

    async def _refresh_when_due(self, service: str, threshold_minutes: int) -> dict:
        """The body of ``refresh_if_needed`` (same result), inside the gate."""
        group = self._get_group(service)
        try:
            async with refresh_gate.hold(service):
                # Re-read inside the gate: a waiter must see a token another
                # caller just renewed, not a stale cached one.
                token_data = await asyncio.to_thread(
                    self._reload_session_fresh, group.value
                )

                if not token_data or not token_data.get("access_token"):
                    logger.warning("No token found for refresh check", service=service)
                    return {
                        "refreshed": False,
                        "remaining_seconds": 0,
                        "status": "no_token",
                    }

                token = token_data["access_token"]
                remaining_seconds = self._get_token_remaining_seconds(token)
                threshold_seconds = threshold_minutes * 60

                logger.debug(
                    "Token status",
                    service=service,
                    remaining_seconds=round(remaining_seconds),
                    threshold_seconds=threshold_seconds,
                )

                # If token is still valid and not within threshold, no refresh needed
                if remaining_seconds > threshold_seconds:
                    logger.debug(
                        "Token still valid, no refresh needed", service=service
                    )
                    return {
                        "refreshed": False,
                        "remaining_seconds": remaining_seconds,
                        "status": "valid",
                    }

                # Token is expired or within threshold - attempt refresh, unless
                # the service is marked or inside its retry cooldown.
                reason = session_alert.renew_block_reason(service)
                if reason is not None:
                    logger.info(
                        "session_renew",
                        service=service,
                        outcome="skipped",
                        reason=reason,
                        path="refresh_if_needed",
                    )
                    return {
                        "refreshed": False,
                        "remaining_seconds": remaining_seconds,
                        "status": "skipped",
                    }
                logger.info(
                    "Token expiring soon, attempting refresh",
                    service=service,
                    remaining_seconds=round(remaining_seconds),
                )

                refresh_success, new_remaining = await self._refresh_and_save(
                    service, token_data
                )

                if refresh_success:
                    await session_alert.clear(service)
                    logger.info(
                        "Token refreshed successfully via API",
                        service=service,
                        new_remaining_seconds=round(new_remaining),
                    )
                    return {
                        "refreshed": True,
                        "remaining_seconds": new_remaining,
                        "status": "refreshed",
                    }
                else:
                    logger.warning(
                        "API-based refresh failed, session may require re-login",
                        service=service,
                    )
                    session_alert.note_renew_failure(service)
                    await session_alert.report(service, "refresh_failed")
                    return {
                        "refreshed": False,
                        "remaining_seconds": remaining_seconds,
                        "status": "refresh_failed",
                    }

        except SessionExpiredError:
            logger.warning(
                "refresh_if_needed error",
                service=service,
                error_type="SessionExpiredError",
            )
            await session_alert.report(service, "expired")
        except RefreshFailedError:
            logger.warning(
                "refresh_if_needed error",
                service=service,
                error_type="RefreshFailedError",
            )
            session_alert.note_renew_failure(service)
            await session_alert.report(service, "refresh_failed")
        except Exception as e:
            logger.error(
                "refresh_if_needed error", service=service, error_type=type(e).__name__
            )
            _note_renew_failure(service, e)
        return {"refreshed": False, "remaining_seconds": 0, "status": "error"}

    def get_config(self, service: str) -> dict:
        """
        Get the current config for a specific service (for sync service).

        Args:
            service: The service to get config for (e.g., 'hinatazaka46').
        """
        validate_service(service)
        group = self._get_group(service)

        if is_test_mode():
            from backend.fixtures.test_data import TEST_AUTH_CONFIG

            return cast(Dict[Any, Any], TEST_AUTH_CONFIG)

        try:
            token_data = session_store.load(group.value, tm=_open_store())
            return cast(Dict[Any, Any], token_data or {})
        except Exception as e:
            logger.error(
                "Failed to load config", service=service, error_type=type(e).__name__
            )
            return {}

    async def check_geo_availability(self, service: str) -> dict:
        """Whether a region-restricted service is usable from here. Yodel's web
        service is Japan-only; Yodel's endpoints don't hard-block by IP in a way
        we can probe, so we detect the user's country via geo-IP (the desktop
        backend runs locally, so the lookup reflects the user's own IP) and warn
        when it is not Japan.

        Returns ``{"service", "restricted", "available", "blocked", "country"}``.
        Only Yodel is region-locked — every other service returns available with
        no network call.
        """
        validate_service(service)
        if service != Group.YODEL.value:
            return {
                "service": service,
                "restricted": False,
                "available": True,
                "blocked": False,
                "country": None,
            }

        country = await self._lookup_country()
        blocked = _region_is_blocked(country)
        logger.info("yodel.geo_check", country=country, blocked=blocked)
        return {
            "service": service,
            "restricted": True,
            "available": not blocked,
            "blocked": blocked,
            "country": country,
        }

    async def _lookup_country(self) -> Optional[str]:
        """Best-effort ISO country code for this machine's public IP, via a free
        no-key HTTPS geo-IP service. None if the lookup fails, so the caller
        fails open."""
        timeout = aiohttp.ClientTimeout(total=6)
        for url, extract in _GEO_PROVIDERS:
            try:
                async with aiohttp.ClientSession(timeout=timeout) as session:
                    async with session.get(url) as resp:
                        if resp.status != 200:
                            continue
                        data = await resp.json(content_type=None)
                        code = extract(data)
                        if code:
                            return str(code).upper()
            except Exception as e:
                logger.debug("geoip_lookup_failed", error_type=type(e).__name__)
        return None
