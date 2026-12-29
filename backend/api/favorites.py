"""
Favorites API for SakaDesk.

Handles adding/removing messages from server-side favorites.
Also updates local messages.json for instant feedback.

FAVORITE-READ LIMITATION (revisit later):
    The message service exposes only WRITE endpoints for favorites —
    ``POST/DELETE /v2/messages/{id}/favorite`` — and NO list/read endpoint
    (confirmed against the protocol reference). So favorite *state* can only be
    read back through the timeline's per-message ``is_favorite`` field, which
    means reads are coupled to the sync window: a favorite toggled on another
    device for a message that falls outside the re-fetch window won't reflect
    here until a full re-sync. The local messages.json ``is_favorite`` written
    below is an instant-feedback cache, not an independent source of truth.
    TODO: capture the rooted Android app to learn how the official client reads
    favorite state (dedicated endpoint? push? full re-list?) and sync it that
    way instead of piggybacking on the timeline.
"""

import asyncio
import structlog
import aiohttp
from pathlib import Path
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from typing import Optional

from pysaka import Client
from pysaka.manager import SyncManager
from pysaka.credentials import get_token_manager
from backend.api.errors import CodedHTTPException, service_failure
from backend.services import session_store
from backend.services.auth_service import renew_through_gate
from backend.services.platform import (
    get_settings_path,
    get_session_dir,
    is_test_mode,
    get_default_output_dir,
)
from backend.services import app_state
from backend.services.messages_cache import get_messages_summary
from backend.services.service_utils import (
    get_service_enum,
    validate_service,
    get_service_display_name,
)

router = APIRouter(prefix="/api/favorites", tags=["favorites"])
logger = structlog.get_logger(__name__)


class FavoriteResponse(BaseModel):
    """The answer of both routes, also (with status 200) for a call that failed.

    On a failure ``success`` is false, ``is_favorite`` is the opposite of what was
    asked for, and ``error`` is a stable code, never a sentence: ``not_found``
    (the service does not know the message) or one of
    ``errors.service_failure``.
    """

    success: bool
    message_id: int
    is_favorite: bool
    error: Optional[str] = None


def _get_output_dir() -> Path:
    """Get configured output directory (a transient read failure keeps the last value)."""
    from backend.services.path_resolver import output_dir_from_settings

    return output_dir_from_settings(get_settings_path(), get_default_output_dir())


def _update_local_favorite(message_id: int, is_favorite: bool, service: str) -> bool:
    """
    Update is_favorite in this SERVICE's local messages.json files.

    message_id is only unique per (service, message_id): each service is an
    independent deployment with its own id sequence. Scanning every service and
    matching the first bare id could flip the wrong message on a cross-service
    collision (SD-BE-API-05), so we scope the search to this service's directory.

    Writes go through pysaka's ``SyncManager.update_message_fields_sync``, which is
    atomic and holds the same per-file lock as sync (SD-BE-API-02). Returns True if
    found and updated.

    Blocking I/O — call via ``asyncio.to_thread`` from async handlers.
    """
    output_dir = _get_output_dir()

    # Scope to this service's directory only (named by display name, e.g. 日向坂46).
    try:
        messages_dir = output_dir / get_service_display_name(service) / "messages"
    except ValueError:
        logger.warning(
            "favorite_local_not_found",
            message_id=message_id,
            reason="unknown_service",
        )
        return False
    if not messages_dir.exists():
        logger.warning(
            "favorite_local_not_found",
            service=service,
            message_id=message_id,
            reason="no_messages_dir",
        )
        return False

    for group_dir in messages_dir.iterdir():
        if not group_dir.is_dir():
            continue

        for member_dir in group_dir.iterdir():
            if not member_dir.is_dir():
                continue

            msg_file = member_dir / "messages.json"
            if not msg_file.exists():
                continue

            try:
                # Locate via the stat-keyed summary (no full parse unless the
                # file changed), then write through pysaka's per-file lock so a
                # sync writing the same file cannot drop either change.
                if not get_messages_summary(msg_file).has_id(message_id):
                    continue
                if SyncManager.update_message_fields_sync(
                    msg_file, message_id, {"is_favorite": is_favorite}
                ):
                    logger.info(
                        f"Updated local favorite: service={service}, "
                        f"msg={message_id}, is_favorite={is_favorite}"
                    )
                    return True
                return False

            except Exception as e:
                # never the path or the error's text: both can hold the
                # Windows user name and the member's folder name
                logger.warning(
                    "favorite_local_update_failed",
                    service=service,
                    message_id=message_id,
                    error_type=type(e).__name__,
                )
                continue

    logger.warning(f"Message {message_id} not found in {service} local files")
    return False


async def _save_local_favorite(
    service: str, message_id: int, is_favorite: bool
) -> None:
    """Write the star the service has just saved into the local archive.

    Best-effort: a failure is logged, never raised, because the service holds the
    new state and the answer must say so. The file scan runs in a worker thread.
    """
    try:
        await asyncio.to_thread(
            _update_local_favorite, message_id, is_favorite, service
        )
    except Exception as e:
        logger.warning(
            "favorite_local_update_failed",
            service=service,
            message_id=message_id,
            error_type=type(e).__name__,
        )


async def _record_favorite_log(
    service: str, message_id: int, is_favorite: bool
) -> None:
    """Write the favorite_log row. Best-effort: a failure is logged, never raised,
    so the server-side toggle the user already made still reports success."""
    try:
        await asyncio.to_thread(
            app_state.record_favorite, service, message_id, is_favorite
        )
    except Exception as e:
        logger.warning(
            "favorite_log_failed",
            service=service,
            message_id=message_id,
            is_favorite=is_favorite,
            error_type=type(e).__name__,
        )


async def _get_client_and_session(service: str):
    """Get pysaka client and aiohttp session with auth for given service.

    Raises ``CodedHTTPException``: 503 ``test_mode``, 400 ``unknown_service``,
    401 ``not_signed_in``, 500 ``failed`` when the client cannot be built or the
    stored sign-in cannot be read (a sign-in kept in memory is used instead).
    """
    if is_test_mode():
        logger.info("favorite_client_skipped", code="test_mode")
        raise CodedHTTPException(503, "test_mode", "test_mode")

    # Validate service
    try:
        validate_service(service)
    except ValueError:
        # The id came from the request, so it is not logged.
        logger.warning("favorite_client_skipped", code="unknown_service")
        raise CodedHTTPException(400, "unknown_service", "Unknown service") from None

    group = get_service_enum(service)

    try:
        tm = session_store.open_store(get_token_manager)
        token_data = await session_store.aload(group.value, tm=tm)

        if not token_data or not token_data.get("access_token"):
            logger.warning(
                "favorite_client_skipped", service=service, code="not_signed_in"
            )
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
        raise
    except Exception as e:
        logger.error(
            "favorite_client_failed", service=service, error_type=type(e).__name__
        )
        raise CodedHTTPException(500, "failed", "failed") from None


@router.post("/{message_id}", response_model=FavoriteResponse)
async def add_favorite(message_id: int, service: str):
    """
    Add a message to favorites (server-side).

    Args:
        message_id: The message ID to favorite.
        service: The service ID (e.g., 'hinatazaka46').
    """
    client, session = await _get_client_and_session(service)

    try:
        success = await client.add_favorite(session, message_id)
        if not success:
            # The service does not know the message (404).
            logger.warning(
                "favorite_add_failed",
                service=service,
                message_id=message_id,
                code="not_found",
            )
            return FavoriteResponse(
                success=False,
                message_id=message_id,
                is_favorite=False,
                error="not_found",
            )
    except Exception as e:
        _, code = service_failure(e)
        logger.error(
            "favorite_add_failed",
            service=service,
            message_id=message_id,
            code=code,
            status=getattr(e, "status_code", None),
            error_type=type(e).__name__,
        )
        return FavoriteResponse(
            success=False, message_id=message_id, is_favorite=False, error=code
        )
    else:
        await _save_local_favorite(service, message_id, True)
        await _record_favorite_log(service, message_id, True)
        return FavoriteResponse(success=True, message_id=message_id, is_favorite=True)
    finally:
        await session.close()


@router.delete("/{message_id}", response_model=FavoriteResponse)
async def remove_favorite(message_id: int, service: str):
    """
    Remove a message from favorites (server-side).

    Args:
        message_id: The message ID to unfavorite.
        service: The service ID (e.g., 'hinatazaka46').
    """
    client, session = await _get_client_and_session(service)

    try:
        success = await client.remove_favorite(session, message_id)
        if not success:
            # The service does not know the message (404).
            logger.warning(
                "favorite_remove_failed",
                service=service,
                message_id=message_id,
                code="not_found",
            )
            return FavoriteResponse(
                success=False,
                message_id=message_id,
                is_favorite=True,
                error="not_found",
            )
    except Exception as e:
        _, code = service_failure(e)
        logger.error(
            "favorite_remove_failed",
            service=service,
            message_id=message_id,
            code=code,
            status=getattr(e, "status_code", None),
            error_type=type(e).__name__,
        )
        return FavoriteResponse(
            success=False, message_id=message_id, is_favorite=True, error=code
        )
    else:
        await _save_local_favorite(service, message_id, False)
        await _record_favorite_log(service, message_id, False)
        return FavoriteResponse(success=True, message_id=message_id, is_favorite=False)
    finally:
        await session.close()
