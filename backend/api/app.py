"""Requests about the app itself.

``POST /api/app/quit`` runs the same quit as the tray's Quit item, for a
screen that has no menu. It answers 202 ``{"status": "quitting"}`` while the
quit runs on a worker thread, or 503 with code ``quit_unavailable`` when the
backend runs without the desktop app (a browser during development).
"""

import structlog
from fastapi import APIRouter
from pydantic import BaseModel

from backend.api.errors import CodedHTTPException
from backend.services import app_control

router = APIRouter(prefix="/api/app", tags=["app"])
logger = structlog.get_logger(__name__)


class QuitResponse(BaseModel):
    status: str


@router.post("/quit", status_code=202)
async def post_quit() -> QuitResponse:
    """Ask the desktop app to quit."""
    logger.info("app_quit_requested", origin="api")
    if not app_control.request_quit():
        raise CodedHTTPException(503, "quit_unavailable", "Quit is not available.")
    return QuitResponse(status="quitting")
