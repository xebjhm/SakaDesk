"""
Bug Report API for SakaDesk.
Collects diagnostics with smart log filtering and redaction, and builds the report
a person previews before it leaves the app.
"""

import asyncio
import importlib.metadata
import json
import os
import platform
import re
import sqlite3
import sys
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from collections.abc import Callable, Sequence
from typing import Any, Literal, Optional, Union
from urllib.parse import urlencode, quote

import structlog
from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel

from backend.api.errors import CodedHTTPException
from backend.api.progress import progress_manager
from backend.services import (
    diagnostics_facts,
    log_excerpt,
    report_payload,
    report_sender,
    settings_store,
)
from backend.services.log_excerpt import Scrubber
from backend.services.memories import index as memory_index
from backend.services.path_resolver import output_dir_value
from backend.services.platform import (
    get_default_output_dir,
    get_logs_dir,
    get_settings_path,
)
from backend.services.settings_store import read_settings_file
from pysaka.credentials import TokenManager, get_token_manager
from backend.services import session_store
from pysaka import Group, get_jwt_remaining_seconds

from backend.version import APP_VERSION

router = APIRouter(prefix="/api/report", tags=["report"])
logger = structlog.get_logger(__name__)


def _get_pysaka_version() -> str:
    """The installed SDK's version from its package metadata, else ``"unknown"``.

    A packaged build has the metadata only if the build bundled it.
    """
    try:
        return importlib.metadata.version("pysaka")
    except Exception as e:
        logger.warning("report_sdk_version_read_failed", error_type=type(e).__name__)
        return "unknown"


PYSAKA_VERSION = _get_pysaka_version()


class ReportContext(BaseModel):
    """Context passed from frontend about current view."""

    category: str  # sync_data, playback, login, other
    member_path: Optional[str] = None
    message_id: Optional[int] = None
    current_screen: Optional[str] = None
    error_message: Optional[str] = None  # For crash reports


class ReportResponse(BaseModel):
    """Response with diagnostics and GitHub URL."""

    diagnostics: dict
    github_url: str


def _get_username() -> str:
    """Get current system username for redaction."""
    try:
        return os.getlogin()
    except Exception:
        try:
            return os.environ.get("USER", os.environ.get("USERNAME", ""))
        except Exception:
            return ""


# Between path parts: a run of up to 8 backslashes (raw, repr()-escaped by
# structlog's ConsoleRenderer, doubled again inside str(OSError), then JSON-escaped)
# or of yen signs (half or full width: what a Japanese keyboard types for a
# backslash), or a run of up to 8 "/". The bound keeps every match attempt short,
# so a long run of separators costs linear time instead of quadratic.
_SEP = r"(?:[\\¥￥]{1,8}|/{1,8})"
# A match ends where its last part ends: anywhere the next character cannot
# continue a name (any punctuation, including CJK, a separator, whitespace or
# the end of the text), so "hina" never cuts into "hinata" or "hina_2". Japanese
# puts a particle straight after a path, so it also ends before any hiragana
# letter ("aliceのDocuments/x"; a longer folder name such as "aliceの写真" is
# then cut too: too much is redacted, never too little), and before a run of
# letters that starts with another non-ASCII one ("alice无法打开"), unless a
# separator follows that run directly: then it is read as a longer folder name
# ("hina日本/x") and stays.
_END = r"(?:(?![\w-])|(?=[ぁ-ゖ])|(?=[^\x00-\x7f]\w*(?![\w\\/¥￥])))"
# A character written as an escape: faulthandler writes every non-ASCII character of a
# path that way into crash.log, and so do ascii() and JSON.
_ESCAPED_CHAR = r"\\{1,8}(?:x[0-9a-f]{2}|u[0-9a-f]{4}|U[0-9a-f]{8})"
# A Windows 8.3 short name: up to six name characters (each may be escaped), "~" and a
# number, and an optional extension of up to three characters ("JOHNSM~1",
# "JOHNDO~1.SMI").
_SHORT_NAME = (
    rf"(?:[^\\/:*?\"<>|\s~]|{_ESCAPED_CHAR}){{1,6}}~[0-9]{{1,6}}"
    r"(?:\.[^\\/:*?\"<>|\s.]{1,3})?"
)


def _escapes(code: int) -> list[str]:
    """Patterns for the escapes of one non-ASCII character, without the backslashes
    in front."""
    if code > 0xFFFF:
        high, low = divmod(code - 0x10000, 0x400)
        pair = rf"u{0xD800 + high:04x}\\{{1,8}}u{0xDC00 + low:04x}"
        return [f"U{code:08x}", pair]
    return [f"u{code:04x}", *([f"x{code:02x}"] if code <= 0xFF else [])]


def _literal_regex(text: str) -> str:
    """A pattern for ``text`` itself, with each non-ASCII character also as an escape.

    The escapes are ``\\xe9``, ``\\u5c71`` and ``\\U0001f33b``, and the surrogate pair
    JSON writes for the last one, each after 1 to 8 backslashes. Those of the
    character's lower and upper case match too: ignoring case does not make
    ``\\xe9`` match ``\\xc9``.
    """
    parts = []
    for char in text:
        if char.isascii():
            parts.append(re.escape(char))
            continue
        cases = {char, char.lower(), char.upper()}
        escapes = [
            escape
            for case in sorted(cases)
            if len(case) == 1 and not case.isascii()
            for escape in _escapes(ord(case))
        ]
        parts.append(rf"(?:{char}|\\{{1,8}}(?:{'|'.join(escapes)}))")
    return "".join(parts)


def _path_regex(path_text: str) -> Optional[str]:
    """A pattern for ``path_text`` that accepts any separator form (:data:`_SEP`)
    and escaped non-ASCII characters (:func:`_literal_regex`).

    ``None`` when the path names no folder: empty, a bare root (``/``, ``C:\\``)
    or a drive alone (``C:``) must never become a pattern that matches
    everywhere (security audit 2026-11-13).
    """
    parts = [p for p in re.split(r"[\\/]+", path_text) if p]
    if not parts or (len(parts) == 1 and parts[0].endswith(":")):
        return None
    body = _SEP.join(_literal_regex(p) for p in parts)
    if path_text[:1] in ("/", "\\"):
        body = _SEP + body
    return body + _END


def _home_text() -> str:
    """The current user's home folder as text; ``""`` when it cannot be found."""
    try:
        return str(Path.home())
    except (RuntimeError, KeyError, OSError):
        return ""


def _redact_path(text: str, username: str, home: Optional[str] = None) -> str:
    """Redact the user's home folder and their login name in profile paths.

    ``home`` defaults to :func:`_home_text`: it also covers a profile on another
    drive or one whose folder name is not the login name. The login name is
    matched under ``X:\\Users\\`` (any drive letter), ``/home/`` and
    ``/Users/``. A Windows 8.3 short profile folder (``X:\\Users\\JOHNSM~1``,
    found e.g. in ``%TEMP%``) is matched whatever its letters, since it is cut
    from the folder name, not the login name. Every separator form matches
    (:data:`_SEP`), in any letter case, with non-ASCII characters as they are or
    escaped (:func:`_literal_regex`); each match becomes ``/[REDACTED]``.

    The home folder goes first when a login pattern matches inside it, which
    would cut it short. Otherwise the login goes first: a home folder ``はな``
    must not cut the login ``はなこ`` and leave its last letter.
    """
    home_text = _home_text() if home is None else home
    home_pattern = _path_regex(home_text)
    patterns = [home_pattern] if home_pattern else []
    patterns.append(rf"[A-Za-z]:{_SEP}Users{_SEP}{_SHORT_NAME}{_END}")
    if username:
        user = _literal_regex(username)
        logins = [
            rf"[A-Za-z]:{_SEP}Users{_SEP}{user}{_END}",
            rf"{_SEP}home{_SEP}{user}{_END}",
            rf"{_SEP}Users{_SEP}{user}{_END}",
        ]
        if any(re.search(p, home_text, re.IGNORECASE) for p in logins):
            patterns = [*patterns, *logins]
        else:
            patterns = [*logins, *patterns]
    result = text
    for pattern in patterns:
        result = re.sub(pattern, "/[REDACTED]", result, flags=re.IGNORECASE)
    return result


Nicknames = Union[str, Sequence[str], None]
"""One nickname, several (one per service plus the legacy key), or none."""

OutputDirs = Union[str, Sequence[str], None]
"""One archive folder, several (the current one and earlier ones), or none."""


def _nickname_list(nicknames: Nicknames) -> list[str]:
    """Non-empty distinct nicknames, longest first (a nickname that is a
    substring of another must not leave part of the longer one behind)."""
    items = [nicknames] if isinstance(nicknames, str) else list(nicknames or ())
    unique = {n for n in items if isinstance(n, str) and n}
    return sorted(unique, key=lambda n: (-len(n), n))


def _redact_nickname(text: str, nicknames: Nicknames) -> str:
    """Redact every user nickname from text, longest first, in one pass.

    One regex alternation, so a shorter nickname never matches inside a longer
    one already redacted, nor inside the ``[REDACTED]`` placeholder. Matched
    in any letter case (``Hina`` for ``hina``; no effect on CJK), and with its
    non-ASCII characters escaped (:func:`_literal_regex`).
    """
    names = _nickname_list(nicknames)
    if not names:
        return text
    pattern = "|".join(_literal_regex(n) for n in names)
    return re.sub(pattern, "[REDACTED]", text, flags=re.IGNORECASE)


# Patterns for token-like / bearer / JWT / long secret strings. Ordered so the
# more specific patterns run first. Kept module-level so they compile once.
_SECRET_PATTERNS = [
    # JWT (header.payload.signature) — matches even when only base64url chars
    re.compile(r"eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+"),
    # Authorization: Bearer <token>
    re.compile(r"[Bb]earer\s+\S+"),
    # Provider API keys: Google (AIza + 35), OpenAI-style (sk-...) and Groq
    # (gsk_...); the long base64 rule below misses a 39-character Gemini key.
    re.compile(r"AIza[0-9A-Za-z_-]{35}"),
    re.compile(r"\bsk-[A-Za-z0-9_-]{20,}"),
    re.compile(r"\bgsk_[A-Za-z0-9]{20,}"),
    # Long hex secrets (>= 32 hex chars, e.g. API keys / hashes)
    re.compile(r"\b[0-9a-fA-F]{32,}\b"),
    # Long base64/base64url secrets (>= 40 chars)
    re.compile(r"\b[A-Za-z0-9_/+-]{40,}={0,2}\b"),
]


def _scrub_secrets(text: str) -> str:
    """Scrub token-like / bearer / JWT / long secret strings from log text.

    Applied on top of path/nickname redaction so leaked credentials never reach
    the diagnostics or bug-report output. Preserves surrounding context.
    """
    result = text
    for pattern in _SECRET_PATTERNS:
        result = pattern.sub("[REDACTED_SECRET]", result)
    return result


def scrub_log_line(
    line: str,
    username: str,
    nickname: Nicknames,
    output_dir: OutputDirs = None,
    *,
    home: Optional[str] = None,
) -> str:
    """Full redaction for a single emitted log line, in a fixed order.

    1. the output dirs, current and earlier (``[REDACTED_DIR]``), 2. the home folder
    (``home``, default ``Path.home()``) and the username in user profile paths
    (``/[REDACTED]``), 3. the nicknames, 4. secrets. Every path is matched in
    any separator form, so ``repr()``-escaped Windows paths from structlog's
    ConsoleRenderer are redacted too (security audit 2026-11-13). Paths come
    first: a nickname that overlaps the username or a folder of the output dir
    (``hin`` / ``hina``) must not rewrite part of the path before the path
    patterns see it, which left ``C:\\Users\\[REDACTED]a`` or the whole
    custom dir behind. The output dir goes before the username, so a data dir
    under the user profile is replaced whole. Shared by the report and
    diagnostics endpoints (SEC-5).
    """
    text = _redact_output_dir(line, output_dir)
    text = _redact_path(text, username, home)
    text = _redact_nickname(text, nickname)
    return _scrub_secrets(text)


def _redact_output_dir(text: str, output_dir: OutputDirs) -> str:
    """Redact the user-chosen data/output directories from free text.

    An output dir can live outside C:\\Users (e.g. D:\\SakaData), so _redact_path
    won't catch it — but sync errors embed it. Each is redacted in every separator
    form, including ``repr()``-escaped ones (:func:`_path_regex`), in one pass
    with the longest first, so a folder inside another one goes whole.
    """
    dirs = [output_dir] if isinstance(output_dir, str) else list(output_dir or ())
    patterns = {p for p in map(_path_regex, dirs) if p is not None}
    if not patterns:
        return text
    pattern = "|".join(sorted(patterns, key=lambda p: (-len(p), p)))
    return re.sub(pattern, "[REDACTED_DIR]", text, flags=re.IGNORECASE)


def _redact_member_path(value: str) -> str:
    """Keep only the leading group/service segment of a member_path.

    `member_path` is e.g. "hinatazaka46/messages/34"; the member/message id is
    behavioral PII that must never reach a public GitHub issue. We keep the
    service segment (low sensitivity, high debug value) and drop the rest.
    """
    segments = [s for s in value.replace("\\", "/").split("/") if s]
    if not segments:
        return "[REDACTED]"
    if len(segments) == 1:
        return segments[0]
    return f"{segments[0]}/[REDACTED]"


def _redact_diagnostics(
    obj, username: str, nickname: Nicknames, output_dir: OutputDirs = None
):
    """Recursively scrub an entire diagnostics structure before it leaves the app.

    The diagnostics dict is embedded in the *public* GitHub-issue URL body and
    returned whole to the caller; previously only `logs` were scrubbed, leaking
    `member_path`, `sync_state.last_error` paths, etc. (Theme J / SD-FE-GAP-A-01).
    Every string gets path + nickname + secret + output-dir scrubbing; the special
    `member_path` key is additionally reduced to its group/service segment.
    """
    if isinstance(obj, dict):
        return {
            k: _redact_member_path(v)
            if k == "member_path" and isinstance(v, str)
            else _redact_diagnostics(v, username, nickname, output_dir)
            for k, v in obj.items()
        }
    if isinstance(obj, list):
        return [_redact_diagnostics(v, username, nickname, output_dir) for v in obj]
    if isinstance(obj, str):
        return scrub_log_line(obj, username, nickname, output_dir)
    return obj


def _get_output_dir() -> Optional[str]:
    """Read the configured sync output dir (for redaction of custom data paths).

    The saved text as is. When the saved value is unset, empty, blank or not a
    string, sync uses the default folder, so that folder's path is returned:
    logs name it and must be redacted too. None when settings cannot be read.
    """
    try:
        data = read_settings_file(get_settings_path())
        if isinstance(data, dict):
            raw = data.get("output_dir")
            if isinstance(raw, str) and raw.strip():
                return raw
            return str(get_default_output_dir())
    except Exception as e:
        # Do NOT fail silently: if the output dir can't be read, custom-data-dir
        # redaction is skipped and a path outside C:\Users could reach the public
        # bug report. Log so the gap is visible (member-path reduction + username
        # scrub still run). (Review follow-up to WP-11.)
        # The error type only: the error text can carry the settings path.
        logger.warning(
            "report_output_dir_read_failed_redaction_partial",
            error_type=type(e).__name__,
        )
    return None


_ABSOLUTE = re.compile(r"[\\/]|[A-Za-z]:[\\/]")
_LAST_PART = re.compile(r"[\\/]+[^\\/]+[\\/]*$")


def _indexed_output_dirs_strict() -> list[str]:
    """Every archive folder the Memories index has rows for, earlier ones included.

    The settings keep only the current folder. ``member_index`` keys its rows by
    the service folder (``<output dir>/<service>``) and keeps them when the
    output dir changes, so its parents are the folders this app has indexed. A
    folder that was never indexed, or whose rows went with a deleted index file,
    is not known. ``[]`` without an index; it is never created here. Raises
    ``OSError`` or ``sqlite3.Error`` when the index cannot be read. Blocking.
    """
    path = memory_index._path()
    if not path.is_file():
        return []
    with closing(sqlite3.connect(path, timeout=5)) as c:
        rows = c.execute("SELECT DISTINCT service_dir FROM member_index").fetchall()
    dirs = {
        _LAST_PART.sub("", service_dir)
        for (service_dir,) in rows
        if isinstance(service_dir, str) and _ABSOLUTE.match(service_dir)
    }
    logger.debug("report_indexed_output_dirs", count=len(dirs))
    return sorted(d for d in dirs if d)


def _indexed_output_dirs() -> list[str]:
    """:func:`_indexed_output_dirs_strict`, but ``[]`` and a warning in the log
    (``report_former_dirs_read_failed_redaction_partial``) when the index cannot be
    read. Blocking."""
    try:
        return _indexed_output_dirs_strict()
    except (OSError, sqlite3.Error) as e:
        # Not silent: an earlier folder then stays in the log lines.
        logger.warning(
            "report_former_dirs_read_failed_redaction_partial",
            error_type=type(e).__name__,
        )
        return []


def _known_output_dirs() -> list[str]:
    """Every archive folder to redact: the configured one and the indexed ones."""
    current = _get_output_dir()
    return [*([current] if current else []), *_indexed_output_dirs()]


def _get_smart_logs(
    log_path: Path,
    username: str,
    nickname: Nicknames,
    output_dir: OutputDirs = None,
) -> dict:
    """
    Smart log filtering:
    1. Errors/warnings from dedicated error.log (or fall back to debug.log)
    2. Last 30 lines of debug.log for recent context
    3. Deduplicated, capped at 150 lines
    """
    errors = []
    recent = []

    if not log_path.exists():
        return {"errors": [], "recent": ["No log file found"]}

    try:
        # Recent context from debug.log
        with open(log_path, "r", encoding="utf-8", errors="ignore") as f:
            all_lines = f.readlines()

        for line in all_lines[-30:]:
            recent.append(scrub_log_line(line.strip(), username, nickname, output_dir))

        # Errors/warnings: prefer error.log (pre-filtered, smaller)
        error_log = log_path.parent / "error.log"
        error_lines = []
        if error_log.exists():
            with open(error_log, "r", encoding="utf-8", errors="ignore") as f:
                error_lines = f.readlines()
        else:
            error_lines = all_lines

        def _is_error_or_warning(line: str) -> bool:
            ll = line.lower()
            return "[error" in ll or "[warning" in ll

        for line in error_lines:
            if _is_error_or_warning(line):
                errors.append(
                    scrub_log_line(line.strip(), username, nickname, output_dir)
                )

        # Deduplicate (errors that appear in recent don't need to be in both)
        recent_set = set(recent)
        errors = [e for e in errors if e not in recent_set]

        # Cap total at 150
        if len(errors) + len(recent) > 150:
            errors = errors[-(150 - len(recent)) :]

    except Exception as e:
        logger.warning("report_logs_read_failed", error_type=type(e).__name__)
        return {"errors": [], "recent": [f"Error reading logs: {e}"]}

    return {"errors": errors, "recent": recent}


def read_stored_sessions(
    get_manager: Callable[[], TokenManager], event: str
) -> tuple[dict[str, dict[str, Any]], list[str]]:
    """The stored sessions by service, and the services that could not be read.

    A service that cannot be read is not "not signed in", and it never hides
    the others. ``event`` is logged once (warning, ``error_type``) when any
    could not be read. Blocking; also used by the diagnostics panel.
    """
    sessions: dict[str, dict[str, Any]] = {}
    unreadable: list[str] = []
    error_type: Optional[str] = None
    tm = session_store.open_store(get_manager)
    for group in Group:
        try:
            session = session_store.load(group.value, tm=tm)
        except Exception as e:
            unreadable.append(group.value)
            error_type = getattr(e, "error_type", None) or type(e).__name__
            continue
        if session and session.get("access_token"):
            sessions[group.value] = session
    if unreadable:
        logger.warning(event, error_type=error_type)
    return sessions, unreadable


def _get_token_expiry() -> dict:
    """Get token expiry info without exposing the token. Uses shared pysaka utility.

    ``groups_configured`` lists every service with a stored access token, in
    :func:`read_stored_sessions` order, and ``has_token`` is true when there is
    one. ``token_expires_in`` is taken from the first of those tokens whose
    expiry can be read (``expired`` or ``<h>h <m>m``), else ``None``.
    ``groups_unreadable`` lists the services whose sign-in could not be read;
    ``token_expires_in`` is ``unreadable`` when there are any and no token is
    stored. A failure of the whole lookup returns the signed-out values with
    both lists empty.
    """
    none: dict[str, Any] = {
        "has_token": False,
        "token_expires_in": None,
        "groups_configured": [],
        "groups_unreadable": [],
    }
    try:
        sessions, unreadable = read_stored_sessions(
            get_token_manager, "report_auth_read_failed"
        )
        expires_in = "unreadable" if unreadable and not sessions else None
        for session in sessions.values():
            remaining = get_jwt_remaining_seconds(session["access_token"])
            if remaining is None:
                continue
            hours, mins = remaining // 3600, (remaining % 3600) // 60
            expires_in = "expired" if remaining < 0 else f"{hours}h {mins}m"
            break
        return {
            "has_token": bool(sessions),
            "token_expires_in": expires_in,
            "groups_configured": list(sessions),
            "groups_unreadable": unreadable,
        }
    except Exception as e:
        logger.warning("report_auth_read_failed", error_type=type(e).__name__)
        return none


def _last_sync_errors() -> dict[str, str]:
    """``service -> error code`` of each service whose tracker shows a failed sync.

    A service that is missing here did not necessarily sync well. The progress
    trackers live in memory and show one job at a time: a failure is forgotten at
    an app restart and as soon as another job of the service (a retry, Verify &
    Fix) is queued or cancelled. A cancelled sync and a failed Verify & Fix are
    not failures here. ``unknown`` stands for an error without a code; the
    error's text is never used.
    """
    return {
        service: str(status["error_code"] or "unknown")
        for service, status in progress_manager.get_all_status().items()
        if status["state"] == "error"
        and status["error_code"] != "cancelled"
        and status["job_kind"] != "verify"
    }


def _sync_error_summary() -> Optional[str]:
    """:func:`_last_sync_errors` as ``service:code`` joined by commas, or ``None``."""
    errors = sorted(_last_sync_errors().items())
    return ", ".join(f"{service}:{code}" for service, code in errors) or None


def _get_sync_state() -> dict:
    """The newest ``last_sync`` of the metadata files, and ``last_error``.

    ``last_error`` is not read from those files (sync writes none there): it is
    the failures known now (:func:`_sync_error_summary`), whether or not an
    archive exists yet. ``None`` is not proof that the last sync worked.
    """
    run_error = _sync_error_summary()
    try:
        settings = read_settings_file(get_settings_path())
        if isinstance(settings, dict):
            # The resolver sync uses: an empty saved value is the default folder
            output_dir = output_dir_value(
                settings.get("output_dir"), get_default_output_dir()
            )
            # Check per-service metadata files
            latest_sync = None
            output_path = Path(output_dir)
            if not output_path.exists():  # normal before the first sync
                logger.info("report_sync_state_skipped", reason="no_archive_folder")
                return {"last_sync": None, "last_error": run_error}

            for service_dir in output_path.iterdir():
                if not service_dir.is_dir():
                    continue
                metadata_path = service_dir / "sync_metadata.json"
                if metadata_path.exists():
                    try:
                        with open(metadata_path, "r", encoding="utf-8") as mf:
                            metadata = json.load(mf)
                            utc_sync = metadata.get("last_sync")
                            if utc_sync:
                                if latest_sync is None or utc_sync > latest_sync:
                                    latest_sync = utc_sync
                    except Exception as e:
                        logger.warning(
                            "report_sync_metadata_read_failed",
                            error_type=type(e).__name__,
                        )

            return {
                "last_sync": latest_sync,
                "last_error": run_error,
            }
    except Exception as e:
        logger.warning("report_sync_state_read_failed", error_type=type(e).__name__)
    return {"last_sync": None, "last_error": run_error}


def _get_nicknames() -> Optional[list[str]]:
    """Every cached user nickname to redact, longest first; ``None`` if unknown.

    ``api/profile.py`` caches one nickname per service under
    ``user_nicknames`` (a dict); an older build stored a single
    ``user_nickname`` string. Both are collected; empty and non-string values
    are skipped. Read with ``settings_store.read_settings_file`` (locked,
    retried, last good value on a transient failure). ``None`` means the
    settings could not be read and no last good value exists: the callers
    then fail closed (:func:`_withhold_free_text`), never send unredacted logs.
    An absent settings file gives ``[]``: no nickname was ever saved, as on a
    first run, or the file was set aside as damaged and the nicknames in it are
    not known.
    """
    try:
        data = read_settings_file(get_settings_path())
    except Exception as e:
        logger.warning("report_nickname_read_failed", error_type=type(e).__name__)
        return None
    if not isinstance(data, dict):
        return []
    found: list[Any] = []
    per_service = data.get("user_nicknames")
    if isinstance(per_service, dict):
        found.extend(per_service.values())
    found.append(data.get("user_nickname"))
    names = _nickname_list(found)
    logger.debug("report_nicknames", count=len(names))
    return names


WITHHELD_LOGS = {"errors": [], "recent": [], "withheld": "nicknames_unavailable"}


def _withhold_free_text(diagnostics: dict) -> None:
    """Fail closed when the nicknames are unknown: drop the logs and free text.

    Log lines, the error message and the user's own report text are where a
    nickname would appear; with no nickname list they cannot be redacted, so
    they are not sent at all.
    """
    report_text = diagnostics.get("report_text")
    if isinstance(report_text, dict):
        for key in report_text:
            report_text[key] = None
    diagnostics["logs"] = dict(WITHHELD_LOGS)
    context = diagnostics.get("context")
    if isinstance(context, dict):
        for key in ("error_message", "current_screen"):
            if key in context:
                context[key] = None
    logger.warning("report_logs_withheld", reason="nicknames_unavailable")


MAX_GITHUB_URL_LENGTH = 8000
"""Longest ``github_url`` returned. The desktop shell refuses a URL over 8192
characters (``nav_guard.MAX_URL_LENGTH``), which would silently drop the report
page, so the percent-encoded URL is kept below that with some margin."""

_URL_EXCLUDED_KEYS = ("logs", "report_text")
"""Top-level diagnostics keys left out of the URL body: the logs and the
user's full text (the URL carries that text itself, possibly cut)."""

_TRUNCATION_MARK = "\u2026"
_URL_TEXT_KEYS = ("error_message", "current_screen")
"""Free-text keys of ``diagnostics["context"]`` that are also trimmed when the URL is too long."""


def _clip(text: Any, limit: int) -> Any:
    """``text`` cut to ``limit`` characters plus an ellipsis; other values and short text as is."""
    if isinstance(text, str) and len(text) > limit:
        return text[:limit] + _TRUNCATION_MARK
    return text


def _render_github_url(
    category: str, what_doing: str, what_wrong: str, diagnostics: dict
) -> str:
    """The untrimmed GitHub new-issue URL (see :func:`_build_github_url`).

    The body still ends by saying that the diagnostics were copied to the clipboard.
    No frontend code calls this route or makes that copy any more.
    """
    category_labels = {
        "sync_data": "Sync / Data",
        "playback": "Playback",
        "login": "Login",
        "other": "Other",
    }

    title = f"[Bug] {category_labels.get(category, 'Other')}: {what_wrong[:50]}"

    # Compact diagnostics — exclude logs to keep URL short
    compact_diag = {k: v for k, v in diagnostics.items() if k not in _URL_EXCLUDED_KEYS}
    diag_json = json.dumps(compact_diag, indent=2)

    body = f"""## Bug Report

**Category:** {category_labels.get(category, "Other")}
**What I was doing:** {what_doing}
**What went wrong:** {what_wrong}

---

<details>
<summary>System Info (click to expand)</summary>

```json
{diag_json}
```

</details>

<details>
<summary>Full Diagnostics (paste from clipboard)</summary>

> Full diagnostics (including logs) were copied to your clipboard.
> **Paste here** with Ctrl+V / Cmd+V, replacing this text.

```json
PASTE_HERE
```

</details>
"""

    params = urlencode({"title": title, "body": body}, quote_via=quote)
    return f"https://github.com/xebjhm/SakaDesk/issues/new?{params}"


def _build_github_url(
    category: str, what_doing: str, what_wrong: str, diagnostics: dict
) -> str:
    """Build GitHub issue URL with pre-filled content, at most
    ``MAX_GITHUB_URL_LENGTH`` characters.

    Redacts nothing: the URL is public, so every argument must already be redacted.

    Only includes compact system info in the URL to avoid GitHub's URL length limit.
    The ``logs`` and ``report_text`` diagnostics are excluded — they're too large
    for URL encoding. When the percent-encoded
    URL is still too long (CJK text encodes to 9 characters per character), the
    user-written text is cut, all of it to the same length, found by bisection:
    ``what_doing``, ``what_wrong`` and the ``context`` fields ``error_message`` and
    ``current_screen``, each cut text ending in an ellipsis. The full text stays in
    the ``report_text`` diagnostics (returned to the caller, scrubbed like the rest
    of the diagnostics). A cut logs ``report_url_truncated`` with the URL length before
    and after and the characters kept per field, never the text.
    If the fixed part alone is over the limit, every cut text is reduced to the
    ellipsis alone (the URL is then returned over the limit) and the cut is
    logged as above with ``kept_chars`` 0.
    """
    url = _render_github_url(category, what_doing, what_wrong, diagnostics)
    if len(url) <= MAX_GITHUB_URL_LENGTH:
        return url

    def render(keep: int) -> str:
        context = diagnostics.get("context")
        trimmed = diagnostics
        if isinstance(context, dict):
            trimmed = {
                **diagnostics,
                "context": {
                    k: _clip(v, keep) if k in _URL_TEXT_KEYS else v
                    for k, v in context.items()
                },
            }
        return _render_github_url(
            category, _clip(what_doing, keep), _clip(what_wrong, keep), trimmed
        )

    context = diagnostics.get("context")
    context_lengths = [
        len(v)
        for k, v in (context.items() if isinstance(context, dict) else ())
        if k in _URL_TEXT_KEYS and isinstance(v, str)
    ]
    low, high = 0, max(len(what_doing), len(what_wrong), *context_lengths, 1)
    if len(render(0)) > MAX_GITHUB_URL_LENGTH:
        low = high = 0
    while low < high:
        mid = (low + high + 1) // 2
        if len(render(mid)) <= MAX_GITHUB_URL_LENGTH:
            low = mid
        else:
            high = mid - 1
    trimmed_url = render(low)
    logger.info(
        "report_url_truncated",
        length_before=len(url),
        length_after=len(trimmed_url),
        kept_chars=low,
    )
    return trimmed_url


@router.post("", response_model=ReportResponse)
async def generate_report(
    context: ReportContext, what_doing: str = "", what_wrong: str = ""
):
    """Generate bug report diagnostics and GitHub URL.

    The gathering reads settings (under the cross-thread settings lock), the
    token store and the logs, so it runs in a worker thread, off the loop.
    """
    return await asyncio.to_thread(_generate_report, context, what_doing, what_wrong)


def _generate_report(
    context: ReportContext, what_doing: str, what_wrong: str
) -> "ReportResponse":
    """Blocking body of :func:`generate_report`."""
    username = _get_username()
    nickname = _get_nicknames()

    # Base diagnostics
    diagnostics = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "category": context.category,
        "system": {
            "os": platform.system(),
            "os_release": platform.release(),
            "python_version": sys.version.split()[0],
            "app_version": APP_VERSION,
            "pysaka_version": PYSAKA_VERSION,
        },
        "auth": _get_token_expiry(),
    }

    # Category-specific context
    if context.category == "sync_data":
        diagnostics["context"] = {
            "member_path": context.member_path,
            "sync_state": _get_sync_state(),
        }
    elif context.category == "playback":
        diagnostics["context"] = {
            "member_path": context.member_path,
            "message_id": context.message_id,
        }
    elif context.category == "login":
        # Auth info already in base
        pass
    else:  # other
        diagnostics["context"] = {
            "current_screen": context.current_screen,
            "error_message": context.error_message,
        }

    # The user's full text, for the caller (the URL may cut it)
    diagnostics["report_text"] = {"what_doing": what_doing, "what_wrong": what_wrong}

    # Smart logs
    log_path = get_logs_dir() / "debug.log"
    output_dir = _known_output_dirs()
    if nickname is None:  # settings unreadable: fail closed
        _withhold_free_text(diagnostics)
    else:
        diagnostics["logs"] = _get_smart_logs(log_path, username, nickname, output_dir)

    # Scrub the WHOLE payload (not just logs) before it becomes a public issue URL
    # body and is returned to the caller — member_path, sync errors, custom data paths.
    diagnostics = _redact_diagnostics(diagnostics, username, nickname or [], output_dir)

    # Build the public GitHub URL from redacted values only, the user's text
    # included (None when withheld: the URL then carries an empty text).
    report_text = diagnostics["report_text"]
    github_url = _build_github_url(
        context.category,
        report_text["what_doing"] or "",
        report_text["what_wrong"] or "",
        diagnostics,
    )

    return ReportResponse(diagnostics=diagnostics, github_url=github_url)


# --- The report a person writes and sees first (services report_payload, report_sender) ---

REPORT_RECEIVER_URL: Optional[str] = None
"""Where a report would be sent; ``None``: nothing can be sent from the app."""


async def _json_object(request: Request) -> Optional[dict[str, Any]]:
    """The request's JSON object; ``None`` for any other or unreadable body.

    The routes below take their body from here and not as a model: a body that
    does not fit a model is answered with a copy of what was typed.
    """
    try:
        body = await request.json()
    except (ValueError, RecursionError):  # not JSON, not UTF-8, nested too deep
        return None
    return body if isinstance(body, dict) else None


class PreviewResponse(BaseModel):
    """A kept report: ``body`` is its exact bytes as a string, ``text`` the same
    report in readable form.

    ``attachment`` says what became of the diagnostics: ``attached`` (they are in the
    body), ``none`` (not asked for) or ``unavailable`` (asked for, but they could not
    be gathered or scrubbed, so the body has none). ``omitted`` is how many error
    entries and trail lines were left out of the body to make it fit; characters cut
    from the crash text are not counted.

    ``attachment_cause`` is a code that says why it is ``unavailable``, else ``None``:
    a :class:`RedactionUnavailable` cause, ``gather_failed`` (the facts could not be
    gathered) or ``excerpt_failed`` (the logs could not be read or put together).
    """

    id: str
    body: str
    text: str
    can_send: bool
    github_url: str
    attachment: Literal["attached", "none", "unavailable"]
    attachment_cause: Optional[str]
    omitted: int


class RedactionUnavailable(report_payload.ReportRefused):
    """Text cannot be redacted, so it must not go further. Code
    ``redaction_unavailable``, status 503.

    ``cause`` is ``nicknames_unavailable``, ``settings_unusable``,
    ``user_folder_unknown``, ``former_dirs_unreadable`` or ``scrub_failed``.
    """

    def __init__(self, cause: str) -> None:
        super().__init__("redaction_unavailable", 503)
        self.cause = cause


def _redaction_unavailable(
    cause: str, error_type: Optional[str] = None, **fields: str
) -> RedactionUnavailable:
    """Log why the text cannot be redacted, with ``fields``; return the refusal to
    raise."""
    logger.warning(
        "report_redaction_unavailable", cause=cause, error_type=error_type, **fields
    )
    return RedactionUnavailable(cause)


def _lost_settings() -> Optional[str]:
    """Why the settings file cannot say what to redact, or ``None``. Blocking.

    ``set_aside``: a damaged file was set aside and the notice about it is still
    there. ``memory_only``: a damaged file could not be set aside, so what was saved
    since is not in it.
    """
    if settings_store.set_aside_notice_pending():
        return "set_aside"
    if settings_store.memory_only_settings(get_settings_path()) is not None:
        return "memory_only"
    return None


_MIN_BARE_LOGIN = 3
_MIN_BARE_LOGIN_NON_ASCII = 2


def _bare_login_regex(username: str) -> Optional[re.Pattern[str]]:
    """The login name as a whole word outside a path, in any letter case.

    A letter of any script, a digit, ``_`` or ``-`` next to it makes it part of a
    longer word, which does not match. ``None`` for a name so short that it would
    match ordinary words: under 3 characters, or under 2 when it has a non-ASCII one
    (most Japanese family names have two).
    """
    shortest = _MIN_BARE_LOGIN if username.isascii() else _MIN_BARE_LOGIN_NON_ASCII
    if len(username) < shortest:
        return None
    return re.compile(rf"(?<![\w-]){_literal_regex(username)}(?![\w-])", re.IGNORECASE)


def _build_scrubber(*, strict: bool) -> Scrubber:
    """Read the private values once; return :func:`scrub_log_line` bound to them.

    Raises :class:`RedactionUnavailable` when

    * the nicknames cannot be read (``nicknames_unavailable``);
    * neither the login name nor the home folder can be read
      (``user_folder_unknown``);
    * any other step raises (``scrub_failed``). The returned function raises it too,
      when a line cannot be scrubbed.

    Goes on when only the login name or only the home folder cannot be read, without
    that value being matched and with ``report_redaction_partial`` in the log.

    What cannot be read beyond that depends on ``strict``. Without it, the default
    folder is matched in place of a configured archive folder that cannot be read
    (:func:`_get_output_dir`), and earlier archive folders that cannot be read are not
    matched (:func:`_indexed_output_dirs`). With it, it raises for

    * settings that are lost or unusable (``settings_unusable``, with a ``reason`` in
      the log): :func:`_lost_settings`, or ``unreadable`` when the settings file
      exists but is not a JSON object or its archive folder cannot be read;
    * earlier archive folders that cannot be read (``former_dirs_unreadable``);

    and the returned function also replaces the login name outside a path
    (:func:`_bare_login_regex`) with ``/[REDACTED]``.

    Blocking; the returned function is not.
    """
    nicknames = _get_nicknames()
    if nicknames is None:
        raise _redaction_unavailable("nicknames_unavailable")
    try:
        lost = _lost_settings() if strict else None
        if lost:
            raise _redaction_unavailable("settings_unusable", reason=lost)
        username, home = _get_username(), _home_text()
        if not username and not home:
            raise _redaction_unavailable("user_folder_unknown")
        if not username or not home:
            logger.warning(
                "report_redaction_partial",
                unreadable="home_folder" if username else "login_name",
            )
        current = _get_output_dir()
        if current is None:
            # None also stands for a settings file that does not exist yet.
            if strict and get_settings_path().exists():
                raise _redaction_unavailable("settings_unusable", reason="unreadable")
            current = str(get_default_output_dir())
        try:
            former = _indexed_output_dirs_strict() if strict else _indexed_output_dirs()
        except (OSError, sqlite3.Error) as e:
            raise _redaction_unavailable(
                "former_dirs_unreadable", type(e).__name__
            ) from None
        output_dirs = [current, *former]
        bare_login = _bare_login_regex(username) if strict else None
    except RedactionUnavailable:
        raise
    except Exception as e:
        raise _redaction_unavailable("scrub_failed", type(e).__name__) from None

    def scrub(line: str) -> str:
        try:
            text = scrub_log_line(line, username, nicknames, output_dirs, home=home)
            return bare_login.sub("/[REDACTED]", text) if bare_login else text
        except Exception as e:
            raise _redaction_unavailable("scrub_failed", type(e).__name__) from None

    return scrub


def attachment_scrubber() -> Scrubber:
    """The scrubber for log text that goes with a report, one line at a time.

    Removes the login name (in profile paths, and elsewhere as a whole word unless it
    is very short), the home folder, the nicknames, secrets and every known archive
    folder. Raises :class:`RedactionUnavailable` with one of five causes:

    * ``nicknames_unavailable``: the nicknames cannot be read;
    * ``settings_unusable``: a damaged settings file was set aside and the notice is
      still there, or could not be set aside; or the settings file exists but is not a
      JSON object, or the archive folder cannot be read from it;
    * ``user_folder_unknown``: neither the login name nor the home folder can be read;
    * ``former_dirs_unreadable``: the earlier archive folders cannot be read;
    * ``scrub_failed``: any other step failed; the returned function raises it too.

    When no settings file exists, none was ever saved: that is no refusal, and only
    then the default folder stands in for the configured one. One gap remains: once
    the notice about a set-aside file is dismissed, or ended by saving a folder, log
    lines older than the loss may still hold a nickname nobody knows any more.
    Blocking.
    """
    return _build_scrubber(strict=True)


def _scrub_report_text(text: str) -> str:
    """The person's text, scrubbed, or :class:`RedactionUnavailable`.

    Unredacted text never goes further; :func:`_build_scrubber` (not ``strict``) says
    what refuses it and what only leaves a warning. Archive folders that cannot be
    read only leave a warning: that is acceptable for text the person typed. The log
    text attached to the report goes through :func:`attachment_scrubber`, which refuses
    in that case. Blocking.
    """
    return _build_scrubber(strict=False)(text)


def _wants_attachment(fields: dict[str, Any]) -> bool:
    """Whether to gather facts for this unchecked input.

    Nothing is refused here: ``report_payload.check_draft`` decides what is valid and
    whether the report attaches anything.
    """
    attach = fields.get("attach")
    return attach is True or (attach is None and fields.get("kind") == "problem")


def _attachment_failed(step: str, error: Exception) -> None:
    """Log that the attachment could not be built, with the error's type only."""
    logger.warning(
        "report_attachment_failed", step=step, error_type=type(error).__name__
    )


async def _gather_facts() -> Optional[dict[str, Any]]:
    """The facts for the attachment; ``None``, with ``report_attachment_failed`` in
    the log, when gathering them raises."""
    try:
        return await diagnostics_facts.gather()
    except Exception as e:
        _attachment_failed("facts", e)
        return None


def _build_attachment(facts: dict[str, Any]) -> report_payload.Attachment | str:
    """``facts`` with the scrubbed log excerpt, or a code when there can be none.

    The code is the refusal's cause when the log text cannot be scrubbed
    (:func:`attachment_scrubber` or the function it returned refused, logged there),
    or ``excerpt_failed`` when anything else fails (``report_attachment_failed``).
    Blocking.
    """
    try:
        excerpt = log_excerpt.build_excerpt(get_logs_dir(), attachment_scrubber())
    except RedactionUnavailable as e:
        return e.cause
    except Exception as e:
        _attachment_failed("excerpt", e)
        return "excerpt_failed"
    return report_payload.Attachment(
        facts=facts, errors=excerpt.errors, trail=excerpt.trail, crash=excerpt.crash
    )


def _build_preview(
    fields: Optional[dict[str, Any]], facts: Optional[dict[str, Any]]
) -> PreviewResponse:
    """Check, scrub, attach, build once, keep; blocking body of :func:`preview_report`.

    ``facts`` are the gathered facts, ``None`` when there are none. The person's text
    is scrubbed first: when that is refused, no log is read. An attachment that was
    asked for but cannot be built is left out and does not stop the preview.
    """
    if fields is None:
        raise report_payload.ReportRefused("invalid_request")
    draft = report_payload.check_draft(
        *(
            fields.get(key)
            for key in ("kind", "area", "text", "contact", "locale", "attach")
        )
    )
    scrubbed_text = _scrub_report_text(draft.text)
    attached: Optional[report_payload.Attachment] = None
    cause: Optional[str] = None
    state: Literal["attached", "none", "unavailable"] = "none"
    if draft.attach:
        built = "gather_failed" if facts is None else _build_attachment(facts)
        if isinstance(built, str):
            state, cause = "unavailable", built
        else:
            state, attached = "attached", built
    body = report_payload.build_body(
        draft, scrubbed_text, APP_VERSION, PYSAKA_VERSION, attached
    )
    # What the body really holds: it may have been shortened to fit.
    shown = json.loads(body).get("diagnostics") or {
        "errors": [],
        "trail": [],
        "crash": "",
        "omitted": {"errors": 0, "trail": 0, "crash_chars": 0},
    }
    omitted = shown["omitted"]["errors"] + shown["omitted"]["trail"]
    text = report_payload.render_text(body)
    github = report_payload.build_github_url(body)
    preview_id, evicted = report_payload.previews.put(body)
    can_send = REPORT_RECEIVER_URL is not None
    logger.info(
        "report_preview_built",
        kind=draft.kind,
        area=draft.area,
        body_bytes=len(body),
        text_chars=len(draft.text),
        github_url_chars=len(github.url),
        github_text_chars=github.text_chars,
        evicted=evicted,
        can_send=can_send,
        attachment=state,
        attachment_cause=cause,
        error_entries=len(shown["errors"]),
        trail_lines=len(shown["trail"]),
        crash_chars=len(shown["crash"]),
        omitted=omitted,
        crash_chars_omitted=shown["omitted"]["crash_chars"],
    )
    return PreviewResponse(
        id=preview_id,
        body=body.decode("utf-8"),
        text=text,
        can_send=can_send,
        github_url=github.url,
        attachment=state,
        attachment_cause=cause,
        omitted=omitted,
    )


def _expire_preview(preview_id: str) -> None:
    """Timer callback: drop a preview that has reached its time limit."""
    if report_payload.previews.discard(preview_id):
        logger.info("report_preview_expired", at="timer", count=1)


@router.post("/preview", response_model=PreviewResponse)
async def preview_report(
    fields: Optional[dict[str, Any]] = Depends(_json_object),
) -> PreviewResponse:
    """Build the report once and keep its bytes; sends nothing.

    The body is a JSON object: ``kind``, ``area``, ``text`` and ``locale`` are
    strings, ``contact`` is a string, ``null`` or absent. ``attach`` is a boolean,
    ``null`` or absent: whether to attach the scrubbed diagnostics (facts about the PC
    and the sync, recent errors, the activity trail, the last crash); without a value,
    yes for a problem and no for an idea. Diagnostics that cannot be gathered or
    scrubbed are left out, and the answer is still 200 with ``attachment``
    ``unavailable`` and a code in ``attachment_cause``.

    The facts are gathered before the input is checked, and only when it asks for the
    diagnostics; the rest runs in a worker thread.

    A refusal keeps nothing and answers ``{"detail", "code"}``: 400 with
    ``invalid_request`` (not such an object), ``invalid_kind``, ``invalid_area``,
    ``invalid_locale``, ``text_required``, ``text_too_long`` or ``contact_too_long``;
    413 ``too_large``; 503 ``redaction_unavailable`` (the person's own text cannot be
    scrubbed).
    """
    wanted = fields is not None and _wants_attachment(fields)
    facts = await _gather_facts() if wanted else None
    try:
        preview = await asyncio.to_thread(_build_preview, fields, facts)
    except report_payload.ReportRefused as e:
        logger.info("report_preview_refused", reason=e.code)
        raise CodedHTTPException(e.status, e.code, "Report preview refused") from None
    # The bytes hold what the person wrote: drop them on time even when nothing
    # asks for a preview again.
    asyncio.get_running_loop().call_later(
        report_payload.PREVIEW_TTL_SECONDS, _expire_preview, preview.id
    )
    return preview


@router.get("/file/{preview_id}")
async def report_file(preview_id: str) -> Response:
    """The kept report as a ``.txt`` attachment; 404 when unknown or expired."""
    body = report_payload.previews.get(preview_id)
    if body is None:
        logger.info("report_preview_expired", at="file")
        raise CodedHTTPException(404, "expired", "Report preview not found")
    content = report_payload.render_text(body).encode("utf-8")
    logger.info("report_file_served", file_bytes=len(content))
    return Response(
        content=content,
        media_type="text/plain; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="sakadesk-report.txt"',
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


class SendResponse(BaseModel):
    """What happened; ``ref`` is present only with ``sent``."""

    outcome: Literal["sent", "later", "way_out", "expired"]
    ref: Optional[str] = None


_sending: dict[str, "asyncio.Task[report_sender.SendResult]"] = {}
"""The sends in flight by preview id. Used from the event loop only."""


async def _send_kept(
    url: str, preview_id: str, body: bytes
) -> report_sender.SendResult:
    """Send the kept bytes; a report that was sent is no longer kept."""
    result = await report_sender.send(url, body, APP_VERSION)
    if result.outcome == "sent":
        report_payload.previews.discard(preview_id)
    return result


@router.post("/send", response_model=SendResponse, response_model_exclude_none=True)
async def send_report(
    fields: Optional[dict[str, Any]] = Depends(_json_object),
) -> SendResponse:
    """Send the bytes ``/preview`` kept under the body's ``id``, never rebuilt.

    A body that is not a JSON object with a string ``id`` is refused with 400
    ``invalid_request``. The other answers are outcomes:
    ``sent`` drops the preview, so the same id then answers ``expired``; after
    ``later`` and ``way_out`` it stays until it expires. A call that comes while
    the same report is being sent makes no request and gets that send's answer.
    Without a receiving address the answer is ``way_out`` and no request is made.
    """
    preview_id = fields.get("id") if fields is not None else None
    if not isinstance(preview_id, str):
        logger.info("report_send_refused", reason="invalid_request")
        raise CodedHTTPException(400, "invalid_request", "Report send refused")
    if REPORT_RECEIVER_URL is None:
        result = report_sender.not_sent("way_out", error_type="no_receiver")
        return SendResponse(outcome=result.outcome)
    task = _sending.get(preview_id)
    if task is not None:
        logger.info("report_send_joined")
    else:
        body = report_payload.previews.get(preview_id)
        if body is None:
            logger.info("report_preview_expired", at="send")
            return SendResponse(outcome="expired")
        # No await between the look-up above and this entry: one task per id.
        task = asyncio.create_task(_send_kept(REPORT_RECEIVER_URL, preview_id, body))
        _sending[preview_id] = task
        task.add_done_callback(lambda _: _sending.pop(preview_id, None))
    # Shielded: one caller that goes away does not stop the send.
    result = await asyncio.shield(task)
    return SendResponse(outcome=result.outcome, ref=result.ref)
