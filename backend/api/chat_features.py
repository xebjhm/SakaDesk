"""
Chat Features API for SakaDesk.

Provides endpoints for:
- Sent letters (live API and local archive)
- Subscription streak
- Message dates for calendar
"""

import asyncio
import json
import structlog
import aiohttp
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from typing import List, Optional, Dict

from pysaka import Client
from pysaka.credentials import get_token_manager
from backend.api.errors import CodedHTTPException, service_failure
from backend.services import session_store
from backend.services.auth_service import renew_through_gate
from backend.services.platform import (
    is_test_mode,
    get_settings_path,
    get_session_dir,
    get_default_output_dir,
)
from backend.services.message_visibility import visible_messages
from backend.services.service_utils import (
    get_all_services,
    get_service_display_name,
    get_service_enum,
    validate_service,
)
from backend.services.letters_local import LocalLetter, read_local_letters

router = APIRouter(prefix="/api/chat", tags=["chat"])
logger = structlog.get_logger(__name__)


class Letter(BaseModel):
    id: int
    content: str
    created_at: str
    updated_at: str
    image: Optional[str] = None
    thumbnail: Optional[str] = None


class LettersResponse(BaseModel):
    letters: List[Letter]
    total: int


class StreakResponse(BaseModel):
    days: int
    is_active: bool
    start_date: Optional[str] = None


class DateCount(BaseModel):
    date: str
    count: int


class MessageDatesResponse(BaseModel):
    dates: List[DateCount]
    total_dates: int


class LocalLettersResponse(BaseModel):
    letters: List[LocalLetter]


def _local_date(timestamp: str) -> Optional[str]:
    """Bucket an ISO message timestamp by LOCAL calendar date (YYYY-MM-DD).

    SD-FE-CORE-02 (Theme C): message bubbles render local time
    (``new Date(ts).getFullYear()/getMonth()/getDate()``), and the calendar
    aligns its dots/jumps to that same local date. The stored timestamps are UTC
    (``...Z``), so bucketing by the raw ``timestamp[:10]`` prefix put dots on the
    wrong day near midnight for any user not on UTC. Convert to the machine's
    local timezone (same zone as the webview) before slicing the date.

    Falls back to the raw ``YYYY-MM-DD`` prefix if the timestamp can't be parsed,
    so a malformed value still buckets somewhere rather than being dropped.
    """
    if not timestamp:
        return None
    try:
        # ``fromisoformat`` accepts "+00:00" in all supported versions; normalize
        # a trailing "Z" for the same behavior on 3.10.
        normalized = timestamp.replace("Z", "+00:00")
        dt = datetime.fromisoformat(normalized)
        if dt.tzinfo is not None:
            # astimezone() with no argument converts to the local timezone.
            dt = dt.astimezone()
        return dt.strftime("%Y-%m-%d")
    except (ValueError, TypeError):
        return timestamp[:10] or None


def _get_output_dir() -> Path:
    """Get configured output directory (a transient read failure keeps the last value)."""
    from backend.services.path_resolver import output_dir_from_settings

    return output_dir_from_settings(get_settings_path(), get_default_output_dir())


async def _get_client_and_session(service: str):
    """Get pysaka client and aiohttp session with auth for given service.

    Raises ``CodedHTTPException``: 503 ``test_mode``, 400 ``unknown_service``,
    401 ``not_signed_in``, 500 ``failed`` when the client cannot be built or the
    stored sign-in cannot be read (a sign-in kept in memory is used instead).
    """
    if is_test_mode():
        logger.info("chat_client_skipped", code="test_mode")
        raise CodedHTTPException(503, "test_mode", "test_mode")

    # Validate service
    try:
        validate_service(service)
    except ValueError:
        # The id came from the request, so it is not logged.
        logger.warning("chat_client_skipped", code="unknown_service")
        raise CodedHTTPException(400, "unknown_service", "Unknown service") from None

    group = get_service_enum(service)
    session = None
    try:
        tm = session_store.open_store(get_token_manager)
        token_data = await session_store.aload(group.value, tm=tm)

        if not token_data or not token_data.get("access_token"):
            logger.warning("chat_client_skipped", service=service, code="not_signed_in")
            raise CodedHTTPException(401, "not_signed_in", "not_signed_in")

        connector = aiohttp.TCPConnector(limit=5)
        session = aiohttp.ClientSession(connector=connector)

        client = Client(
            group=group,
            access_token=token_data.get("access_token"),
            refresh_token=token_data.get("refresh_token"),
            cookies=token_data.get("cookies"),
            app_id=token_data.get("x-talk-app-id"),
            user_agent=token_data.get("user-agent"),
            auth_dir=str(get_session_dir()),
        )

        return renew_through_gate(client, service), session

    except HTTPException:
        if session:
            await session.close()
        raise
    except Exception as e:
        if session:
            await session.close()
        logger.error("chat_client_failed", service=service, error_type=type(e).__name__)
        raise CodedHTTPException(500, "failed", "failed") from None


@router.get("/letters/{group_id}", response_model=LettersResponse)
async def get_letters(group_id: int, service: str, count: int = 200):
    """
    Fetch user's sent letters to a member.

    Uses pysaka.Client.get_letters() to fetch from the official API. A failure
    answers ``{"detail", "code"}`` with a code of :func:`service_failure`.

    Args:
        group_id: The member's group ID.
        service: The service ID (e.g., 'hinatazaka46').
        count: Maximum number of letters to fetch.
    """
    client, session = await _get_client_and_session(service)

    try:
        letters_data = await client.get_letters(session, group_id, count=count)

        if letters_data:
            # Log shape only: values hold letter text, signed URLs and tokens.
            logger.debug(
                "letters_api_response",
                count=len(letters_data),
                first_item_keys=(
                    sorted(letters_data[0]) if isinstance(letters_data[0], dict) else []
                ),
            )

        letters = []
        for letter in letters_data:
            # API uses 'text' for content and 'file' for image
            content = letter.get("text") or letter.get("content") or ""
            image = letter.get("file") or letter.get("image")

            letters.append(
                Letter(
                    id=letter.get("id", 0),
                    content=content,
                    created_at=letter.get("created_at", ""),
                    updated_at=letter.get("updated_at", ""),
                    image=image,
                    thumbnail=letter.get("thumbnail"),
                )
            )

        return LettersResponse(letters=letters, total=len(letters))

    except HTTPException:
        raise
    except Exception as e:
        status, code = service_failure(e)
        logger.error(
            "letters_fetch_failed",
            service=service,
            group_id=group_id,
            code=code,
            status=getattr(e, "status_code", None),
            error_type=type(e).__name__,
        )
        raise CodedHTTPException(status, code, code) from None
    finally:
        await session.close()


@router.get("/letters_local", response_model=LocalLettersResponse)
async def get_letters_local(service: str, path: str):
    """The user's sent letters to one member, from the local archive only.

    ``path`` is ``<service>/<rest>`` with ``/`` separators (``<service>`` a
    service id or its display-name folder), resolved through
    ``content.resolve_service_path_or_http``: 400 for control characters, 403
    for a rooted path or one that leaves the service folder or cannot be
    resolved, 404 when it names no service folder, and 400 (``wrong_service``)
    when it lies in another service's folder. A missing or unreadable
    ``letters.json`` gives an empty list.
    Logs one ``letters_local`` breadcrumb per request: outcome and counts,
    never letter text, names or paths. It is a warning for an ``invalid`` file
    or when any letter image failed the containment or filesystem check.
    """
    from backend.api.content import get_output_dir, resolve_service_path_or_http

    try:
        display_name = get_service_display_name(service)
    except ValueError:
        logger.warning("letters_local", outcome="bad_service")
        raise HTTPException(status_code=400, detail="Invalid service")
    output_dir = get_output_dir()
    try:
        # The same rule as every other client path: "<service>/<rest>" with "/"
        # separators, resolved strictly inside a service folder.
        member_dir = resolve_service_path_or_http(
            output_dir, path, route="letters_local"
        )
    except HTTPException as e:
        logger.warning(
            "letters_local", outcome="rejected", service=service, status=e.status_code
        )
        raise
    except (RuntimeError, OSError):
        # A filesystem error while resolving: the error text carries the path,
        # so it is dropped and only the status is logged.
        logger.warning("letters_local", outcome="rejected", service=service, status=403)
        raise HTTPException(status_code=403, detail="Access denied") from None
    try:
        # The parts below THIS service's folder, from the resolved path.
        parts = list(
            member_dir.relative_to((output_dir / display_name).resolve()).parts
        )
    except (ValueError, OSError, RuntimeError):
        parts = []
    if not parts:
        logger.warning("letters_local", outcome="wrong_service", service=service)
        raise HTTPException(status_code=400, detail="Path is not in this service")
    outcome, letters, skipped, bad_images, error_type = await asyncio.to_thread(
        read_local_letters, output_dir, member_dir, service, parts
    )
    log = logger.warning if outcome == "invalid" or bad_images > 0 else logger.info
    log(
        "letters_local",
        outcome=outcome,
        service=service,
        count=len(letters),
        skipped=skipped,
        bad_images=bad_images,
        error_type=error_type,
    )
    return LocalLettersResponse(letters=letters)


@router.get("/streak/{group_id}", response_model=StreakResponse)
async def get_streak(group_id: int, service: str):
    """
    Fetch subscription streak for a member.

    Uses pysaka.Client.get_subscription_streak() to fetch consecutive days.
    ``days`` is the first of the answer's ``current`` and ``consecutive_day``
    that is a number above 0. It is 0 when neither is above 0 but at least one is
    a number, or when the service knows no streak for this room (404). A failure
    is never 0 days: it answers ``{"detail", "code"}`` with a code of
    :func:`service_failure`, or 502 ``unreadable`` when neither value is a number
    (missing, null, text or a boolean; also for an empty answer).

    Args:
        group_id: The member's group ID.
        service: The service ID (e.g., 'hinatazaka46').
    """
    client, session = await _get_client_and_session(service)

    try:
        streak_data = await client.get_subscription_streak(session, group_id)

        # The shape only, never the values of the answer.
        logger.debug(
            "streak_api_response",
            service=service,
            group_id=group_id,
            keys=sorted(streak_data) if isinstance(streak_data, dict) else [],
        )

        if streak_data is None:
            logger.info("streak_none", service=service, group_id=group_id)
            return StreakResponse(days=0, is_active=False)

        # API uses 'current' for consecutive days and 'current_start_at_date' for start date
        answer = streak_data if isinstance(streak_data, dict) else {}
        counts = [
            value
            for value in (answer.get("current"), answer.get("consecutive_day"))
            if isinstance(value, (int, float)) and not isinstance(value, bool)
        ]
        if not counts:
            logger.warning(
                "streak_fetch_failed",
                service=service,
                group_id=group_id,
                code="unreadable",
            )
            raise CodedHTTPException(502, "unreadable", "unreadable")

        # Which field a service fills is not known, so a 0 never hides the other's count.
        days = next((count for count in counts if count > 0), 0)

        # If days > 0, user is actively subscribed
        is_active = days > 0

        return StreakResponse(
            days=int(days),
            is_active=is_active,
            start_date=answer.get("current_start_at_date") or answer.get("start_date"),
        )

    except HTTPException:
        raise
    except Exception as e:
        status, code = service_failure(e)
        logger.error(
            "streak_fetch_failed",
            service=service,
            group_id=group_id,
            code=code,
            status=getattr(e, "status_code", None),
            error_type=type(e).__name__,
        )
        raise CodedHTTPException(status, code, code) from None
    finally:
        await session.close()


def _count_message_dates(full_path: Path) -> Optional[Dict[str, int]]:
    """Shown messages per local date under ``full_path``; ``None`` when it is missing.

    ``full_path`` is a member folder (holds ``messages.json``) or a group folder
    (its member folders do). Withdrawn messages are not counted
    (``message_visibility``). A file that cannot be read or is not an archive
    file raises. Blocking: run it in a worker thread.
    """
    if not full_path.exists():
        return None
    msg_file = full_path / "messages.json"
    if msg_file.exists():
        files = [msg_file]
    else:
        files = [
            d / "messages.json"
            for d in full_path.iterdir()
            if d.is_dir() and (d / "messages.json").exists()
        ]
    counts: Dict[str, int] = defaultdict(int)
    for path in files:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        for msg in visible_messages(data.get("messages", [])):
            # Bucket by LOCAL date to match the message bubbles / calendar
            # (SD-FE-CORE-02), not the raw UTC prefix.
            date_str = _local_date(msg.get("timestamp", ""))
            if date_str:
                counts[date_str] += 1
    return counts


def _service_of(output_dir: Path, full_path: Path) -> Optional[str]:
    """The service id of the folder the resolved ``full_path`` is in (for a log line)."""
    root = output_dir.resolve()
    for service in get_all_services():
        if full_path.is_relative_to(root / get_service_display_name(service)):
            return service
    return None


@router.get("/message_dates/{member_path:path}", response_model=MessageDatesResponse)
async def get_message_dates(member_path: str):
    """
    Get dates that have messages for calendar highlighting.

    Returns a list of dates with the counts of shown messages for the given
    member path; 404 when it does not exist, 503 when a file cannot be read.
    """
    from backend.api.content import resolve_service_path_or_http

    output_dir = _get_output_dir()
    # API-I2: reject path traversal before touching disk (parallels the
    # content.py endpoints); only paths inside a service folder are read.
    full_path = resolve_service_path_or_http(
        output_dir, member_path, route="message_dates"
    )

    # The files are parsed in a worker thread: a large room must not hold up
    # the event loop.
    try:
        date_counts = await asyncio.to_thread(_count_message_dates, full_path)
    except (OSError, ValueError, AttributeError, TypeError) as e:
        # A part of the dates must not look like all of them. The type only:
        # the error's text can hold the path.
        logger.error(
            "message_dates_failed",
            service=_service_of(output_dir, full_path),
            error_type=type(e).__name__,
        )
        raise HTTPException(status_code=503, detail="An internal error occurred")
    if date_counts is None:
        raise HTTPException(status_code=404, detail="Path not found")

    # Convert to sorted list
    dates = [DateCount(date=d, count=c) for d, c in sorted(date_counts.items())]

    return MessageDatesResponse(dates=dates, total_dates=len(dates))


class MarkRoomReadRemoteRequest(BaseModel):
    service: str
    group_id: int = Field(gt=0)


@router.post("/mark-room-read-remote")
async def mark_room_read_remote(req: MarkRoomReadRemoteRequest):
    """Clear a room's unread on the OFFICIAL mobile app — opt-in 'sync read to phone'.

    Fire-and-forget: a no-op unless the ``sync_read_to_phone`` setting is on, and
    any error is swallowed so it never blocks opening a conversation. Triggered
    only when the user opens a room (background sync never calls this).
    """
    from backend.services.settings_store import load_config

    # Test mode must never fire a live mutation against the official app.
    if is_test_mode():
        return {"ok": True, "skipped": True}

    config = await load_config()
    if not config.get("sync_read_to_phone"):
        return {"ok": True, "skipped": True}

    # Resolve the service up front so a bad id surfaces as a 400 rather than being
    # swallowed into a success-shaped {"ok": false} by the catch-all below.
    try:
        group = get_service_enum(req.service)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

    try:
        token_data = await session_store.aload(
            group.value, tm=session_store.open_store(get_token_manager)
        )
        if not token_data or not token_data.get("access_token"):
            # Breadcrumb: the most common silent failure (opted into phone sync
            # but the session is missing/expired). The service rail's disconnect
            # badge is the user-facing surface for this; the log aids diagnostics.
            logger.warning(
                "mark_room_read_remote skipped: no valid session",
                service=req.service,
                group_id=req.group_id,
            )
            return {"ok": False}

        client = Client(
            group=group,
            access_token=token_data["access_token"],
            cookies=token_data.get("cookies"),
            auth_dir=str(get_session_dir()),
        )
        renew_through_gate(client, req.service)
        async with aiohttp.ClientSession() as session:
            ok = await client.mark_group_read(session, req.group_id)
        logger.info(
            "Marked room read on official app",
            service=req.service,
            group_id=req.group_id,
            ok=ok,
        )
        return {"ok": ok}
    except Exception as e:
        logger.warning(
            "mark_room_read_remote failed",
            service=req.service,
            group_id=req.group_id,
            error_type=type(e).__name__,
        )
        return {"ok": False}
