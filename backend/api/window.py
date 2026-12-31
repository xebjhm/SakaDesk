"""Main-window requests from the page.

``POST /api/window/fullscreen`` asks the desktop layer to put the main window
in or out of full screen (the video player's full-screen button; WebView2
refuses the page's own ``requestFullscreen``). The answer says whether a
window took the request: ``applied`` is ``false`` when the backend runs
without the desktop window (a browser during development), and the page then
uses the browser's own full screen.
"""

import structlog
from fastapi import APIRouter
from pydantic import BaseModel, StrictBool

from backend.services import desktop_bridge

router = APIRouter(prefix="/api/window", tags=["window"])
logger = structlog.get_logger(__name__)


class FullscreenRequest(BaseModel):
    on: StrictBool


class FullscreenResponse(BaseModel):
    applied: bool


@router.post("/fullscreen")
async def post_fullscreen(body: FullscreenRequest) -> FullscreenResponse:
    """Queue the main window into or out of full screen."""
    return FullscreenResponse(applied=desktop_bridge.set_fullscreen(body.on))
