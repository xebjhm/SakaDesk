"""
Profile API for SakaDesk
Handles user profile information like nickname.
"""

import structlog
import aiohttp
from fastapi import APIRouter
from pydantic import BaseModel
from typing import Optional

from pysaka import Client
from pysaka.credentials import get_token_manager
from backend.api.errors import service_failure
from backend.services import session_store

from backend.services.auth_service import renew_through_gate
from backend.services.platform import get_session_dir
from backend.services.service_utils import get_service_enum, validate_service
from backend.services.settings_store import (
    load_config as _store_load,
    update_config as _store_update,
)

logger = structlog.get_logger(__name__)

router = APIRouter(prefix="/api/profile", tags=["profile"])


class ProfileResponse(BaseModel):
    """The nickname, or ``error``: a stable code, never a sentence.

    ``unknown_service``, ``not_signed_in``, ``no_name`` (the service answered
    without a nickname) or a code of ``errors.service_failure``.
    """

    nickname: Optional[str] = None
    error: Optional[str] = None


async def _fetch_nickname(service: str) -> ProfileResponse:
    """Ask the service for the nickname and store the answer in the settings.

    The stored nickname changes only after a good answer: a name replaces it, a
    profile whose ``name`` is empty clears it. After a failure, or an answer
    without a ``name``, it stays as it was.
    """
    try:
        tm = session_store.open_store(get_token_manager)
        group = get_service_enum(service)
        session_data = await session_store.aload(group.value, tm=tm)

        if not session_data or not session_data.get("access_token"):
            logger.warning(
                "profile_fetch_skipped", service=service, code="not_signed_in"
            )
            return ProfileResponse(error="not_signed_in")

        client = Client(
            group=group,
            access_token=session_data["access_token"],
            refresh_token=session_data.get("refresh_token"),
            cookies=session_data.get("cookies"),
            auth_dir=str(get_session_dir()),
        )
        renew_through_gate(client, service)

        async with aiohttp.ClientSession() as session:
            profile = await client.get_profile(session)

        # API returns 'name' field, not 'nickname'
        if profile and profile.get("name"):
            nickname = profile["name"]

            # Cache in settings (per-service) via atomic update
            def _cache_nickname(cfg: dict) -> None:
                if "user_nicknames" not in cfg:
                    cfg["user_nicknames"] = {}
                cfg["user_nicknames"][service] = nickname

            await _store_update(_cache_nickname)
            # Privacy: the nickname is the fan's own PII — log the
            # service code and the outcome only, never the value.
            logger.info("profile_nickname_cached", service=service)
            return ProfileResponse(nickname=nickname)

        # The raw profile payload can carry PII; log only its keys.
        logger.warning(
            "profile_nickname_missing",
            service=service,
            keys=sorted(profile.keys()) if isinstance(profile, dict) else [],
        )
        if isinstance(profile, dict) and "name" in profile:

            def _clear_nickname(cfg: dict) -> None:
                (cfg.get("user_nicknames") or {}).pop(service, None)

            await _store_update(_clear_nickname)
            logger.info("profile_nickname_cleared", service=service)
        return ProfileResponse(error="no_name")

    except Exception as e:
        _, code = service_failure(e)
        logger.error(
            "profile_fetch_failed",
            service=service,
            code=code,
            status=getattr(e, "status_code", None),
            error_type=type(e).__name__,
        )
        return ProfileResponse(error=code)


def _known_service(service: str) -> bool:
    """Whether ``service`` is a service id; an unknown one leaves a breadcrumb."""
    try:
        validate_service(service)
    except ValueError:
        # The id came from the request, so it is not logged.
        logger.warning("profile_fetch_skipped", code="unknown_service")
        return False
    return True


@router.get("", response_model=ProfileResponse)
async def get_profile(service: str):
    """
    Get the user's profile (nickname) for a specific service.

    First checks if nickname is cached in settings.
    If not, fetches from the API and caches it. A failure answers 200 with a
    code in ``error``.

    Args:
        service: The service to get profile for (e.g., 'hinatazaka46').
    """
    if not _known_service(service):
        return ProfileResponse(error="unknown_service")

    config = await _store_load()

    # Return cached nickname if available (per-service)
    user_nicknames = config.get("user_nicknames", {})
    cached_nickname = user_nicknames.get(service)
    if cached_nickname:
        return ProfileResponse(nickname=cached_nickname)

    return await _fetch_nickname(service)


@router.post("/refresh", response_model=ProfileResponse)
async def refresh_profile(service: str):
    """
    Ask the API for the user's profile again, whatever is cached.

    The cached nickname is replaced (or cleared) only after a good answer; a
    failure answers 200 with a code in ``error`` and keeps it.

    Args:
        service: The service to refresh profile for (e.g., 'hinatazaka46').
    """
    if not _known_service(service):
        return ProfileResponse(error="unknown_service")
    return await _fetch_nickname(service)
