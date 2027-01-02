# backend/api/auth.py
import asyncio

import structlog
from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel
from typing import Optional, Dict, Any
from backend.services.auth_service import (
    AuthService,
    ChromeNotFoundError,
    LoginCancelledError,
    chrome_installed,
)
from backend.api.errors import CodedHTTPException
from backend.services import session_store
from backend.services.shutdown_state import is_shutting_down
from backend.services.service_utils import get_service_enum, validate_service

logger = structlog.get_logger(__name__)

router = APIRouter()
auth_service = AuthService()

# The frontend's id for one login attempt (letters, digits, - and _).
ATTEMPT_PATTERN = r"^[A-Za-z0-9_-]{1,64}$"


class ServiceAuthStatus(BaseModel):
    authenticated: bool
    expires_at: Optional[str] = None
    display_name: Optional[str] = None
    token_expired: Optional[bool] = None


class AllServicesStatus(BaseModel):
    services: Dict[str, Any]


class RefreshResult(BaseModel):
    refreshed: bool
    remaining_seconds: float
    status: str


@router.get("/status", response_model=AllServicesStatus)
async def get_status():
    """Get authentication status for all services."""
    return await auth_service.get_status()


@router.get("/browser")
async def browser():
    """Whether the sign-in can open its browser: ``{"chrome": true | false | null}``.

    ``null`` when it could not be checked (``chrome_installed``).
    """
    # Looks at the disk and the registry: off the event loop.
    return {"chrome": await asyncio.to_thread(chrome_installed)}


@router.post("/login")
async def login(
    service: str = Query(..., description="Service to login to"),
    attempt: Optional[str] = Query(
        None, pattern=ATTEMPT_PATTERN, description="The frontend's id for this login"
    ),
):
    """Login to a specific service via browser OAuth.

    Answers 200 ``{"status": "ok", "service": ..., "stored": ...}`` once the
    sign-in was saved or kept in memory. ``stored`` is what
    ``session_store.not_stored_reason`` says when this asks. It is true when
    the session remembered for the service is one the credential store showed
    back: the sign-in, read back as written at its save, or taken by the store
    without being shown back and then shown by a read since (or a session
    another program stored since, read from the store). It is false when the
    store did not take the sign-in, which no later read changes, or took it
    and has not shown it back as written: the session is then remembered, a
    read that finds nothing stored does not forget it, and whether a later run
    finds it is not known.
    It is also false when nothing is remembered any more (a sign-out came in
    between, or a read found nothing stored for a sign-in the store had shown
    back): nothing is known to be stored then. Each false answer logs
    ``login_answered_not_stored`` (warning; ``service``: the id the store
    keeps the session under, ``reason``: what ``not_stored_reason`` said).
    400 for an unknown service, 401
    ``{"detail": "Login failed", "code": ...}`` when the login failed (``code``:
    ``login_closed``, ``login_timeout``, ``login_offline`` or, for anything else,
    also when a store that can be read refused the credentials,
    ``login_failed``), 503
    ``{"detail": "chrome_not_found"}`` when Google Chrome is not installed, and 409
    ``{"detail": "login_cancelled"}`` when ``POST /login/cancel`` stopped it
    (also when the cancel for ``attempt`` arrived first: no browser opens).
    Any other cancellation (shutdown, a newer login superseding this one)
    propagates unchanged, also when it lands together with the user's cancel.
    """
    try:
        validate_service(service)
    except ValueError:
        raise HTTPException(status_code=400, detail=f"Invalid service: {service}")

    try:
        success = await auth_service.login_with_browser(service, attempt)
    except LoginCancelledError:
        raise HTTPException(status_code=409, detail="login_cancelled")
    except ChromeNotFoundError:
        raise HTTPException(status_code=503, detail="chrome_not_found")
    except asyncio.CancelledError:
        users_cancel = auth_service.consume_login_cancel(service)
        task = asyncio.current_task()
        # Only the user's cancel was requested (exactly one cancel pending, not
        # shutting down): undo it and answer. Otherwise it propagates.
        if (
            not users_cancel
            or task is None
            or task.cancelling() != 1
            or is_shutting_down()
        ):
            raise
        task.uncancel()
        raise HTTPException(status_code=409, detail="login_cancelled")
    if not success:
        raise CodedHTTPException(
            401, auth_service.consume_login_failure(service), "Login failed"
        )
    # The read takes the store lock, which can block: off the event loop.
    group = get_service_enum(service).value
    reason = await asyncio.to_thread(session_store.not_stored_reason, group)
    if reason is not None:
        # The login logged what it found; the sign-in may have gone since.
        logger.warning("login_answered_not_stored", service=group, reason=reason)
    return {"status": "ok", "service": service, "stored": reason is None}


@router.post("/login/cancel")
async def cancel_login(
    service: str = Query(..., description="Service to cancel"),
    attempt: Optional[str] = Query(
        None, pattern=ATTEMPT_PATTERN, description="The login attempt to cancel"
    ),
):
    """Cancel the browser login of a service (the login dialog's Cancel).

    Returns ``{"cancelled": bool}``: true when a login was stopped, or when
    ``attempt`` has not reached the backend yet and will refuse to start (its
    own ``POST /login`` then answers 409); false when none was in flight for
    the service, including a login that already finished (it may have saved
    its credentials, so the caller re-checks the auth status). 400 for an
    unknown service.
    """
    try:
        validate_service(service)
    except ValueError:
        raise HTTPException(status_code=400, detail=f"Invalid service: {service}")
    return {"cancelled": await auth_service.cancel_login(service, attempt)}


@router.get("/geo-availability")
async def geo_availability(service: str = Query(..., description="Service to check")):
    """Whether a region-restricted service (Yodel is Japan-only on the web) is
    reachable from this connection. The frontend uses this to warn before a Yodel
    login from outside Japan. Non-restricted services always return available."""
    try:
        validate_service(service)
    except ValueError:
        raise HTTPException(status_code=400, detail=f"Invalid service: {service}")
    return await auth_service.check_geo_availability(service)


@router.post("/logout")
async def logout(service: str = Query(..., description="Service to logout from")):
    """Logout from a specific service."""
    try:
        validate_service(service)
    except ValueError:
        raise HTTPException(status_code=400, detail=f"Invalid service: {service}")

    await auth_service.logout(service)
    return {"status": "ok", "service": service}


@router.post("/remove")
async def remove_service(
    service: str = Query(..., description="Service to remove from the app"),
):
    """Stop a service's sync and delete its stored sign-in (the rail's Remove).

    Backed-up files stay. 400 for an unknown service; 500
    ``{"detail": "sign_in_not_removed"}`` when the sign-in is still stored.
    """
    try:
        validate_service(service)
    except ValueError:
        raise HTTPException(status_code=400, detail=f"Invalid service: {service}")

    if not await auth_service.remove_service(service):
        raise HTTPException(status_code=500, detail="sign_in_not_removed")
    return {"status": "ok", "service": service}


@router.post("/refresh-if-needed", response_model=RefreshResult)
async def refresh_if_needed(
    service: str = Query(..., description="Service to refresh"),
):
    """Proactively refresh token if it's close to expiring for a specific service."""
    try:
        validate_service(service)
    except ValueError:
        raise HTTPException(status_code=400, detail=f"Invalid service: {service}")

    result = await auth_service.refresh_if_needed(service, threshold_minutes=10)
    return result
