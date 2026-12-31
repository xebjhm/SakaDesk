"""The Privacy tab's and the invitation's side of the app usage notes.

Refusals carry a ``code``: 409 ``unavailable`` (no receiver address is set or, for the
preview and turning on, this copy cannot make notes), 409 ``schema_changed`` (another
schema than the one shown), 503 ``unreadable`` (the notes file cannot be opened), 503
``not_saved`` (the change could not be written) and 400 ``invalid_request``.

The user's changes run one after the other in the order they arrive, each to its end
even when the page has given up on it, so the last one wins, unless
the app is closing: then one still waiting its turn is dropped.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from typing import Any, Literal, Optional
from weakref import WeakKeyDictionary

import structlog
from fastapi import APIRouter, Response
from pydantic import BaseModel, Field, StrictBool, StrictInt

from backend.api.errors import CodedHTTPException
from backend.services import usage_notes
from backend.services.background_tasks import track_background_task
from backend.services.usage_notes import flags, note, scheduler, schema, store

router = APIRouter(prefix="/api/usage-notes", tags=["usage-notes"])
logger = structlog.get_logger(__name__)

PAGE_PROBLEMS = frozenset({"page_crash"})
"""The problems the page may report; the backend sees the others itself."""


# One lock for each event loop, since a lock belongs to the loop it was waited on in.
_order: WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Lock] = WeakKeyDictionary()


class StatusResponse(BaseModel):
    available: bool
    on: bool
    invite: bool
    forget_waiting: bool
    unreadable: bool


class PreviewResponse(BaseModel):
    note: dict[str, Any]


class SentResponse(BaseModel):
    notes: list[dict[str, Any]]


class SwitchRequest(BaseModel):
    on: StrictBool
    # Named ``schema`` in the JSON: a pydantic model has an attribute of that name.
    shown_schema: Optional[StrictInt] = Field(default=None, alias="schema")


class InviteRequest(BaseModel):
    """``later`` is "Not now". It means that the invitation was answered: it is never
    shown again."""

    answer: Literal["later"]


class UseRequest(BaseModel):
    feature: Optional[str] = None
    problem: Optional[str] = None


def _refused(status: int, code: str) -> CodedHTTPException:
    logger.info("usage_notes_refused", reason=code)
    return CodedHTTPException(status, code, "Usage notes request refused")


async def _status() -> StatusResponse:
    return StatusResponse(**await asyncio.to_thread(note.status))


async def _one_by_one(
    step: Callable[[], Awaitable[None]],
) -> Optional[CodedHTTPException]:
    """Run ``step`` after those that came before; a refusal is returned, not raised."""
    async with _order.setdefault(asyncio.get_running_loop(), asyncio.Lock()):
        try:
            await step()
        except CodedHTTPException as e:
            return e
    return None


async def _in_order(step: Callable[[], Awaitable[None]]) -> None:
    """Run a whole change in its turn, to its end also when this request is cancelled.

    Call it before any ``await``: tasks start, and so take the lock, in the order they
    are made.
    """
    task = track_background_task(_one_by_one(step), name="usage_notes_change")
    refusal = await asyncio.shield(task)
    if refusal is not None:
        raise refusal


async def _changed(change: Callable[[], object]) -> None:
    """Run a user's change off the event loop, or refuse it with a code.

    An address is enough: turning off and deleting work also in a copy that cannot make
    notes itself.
    """
    if usage_notes.RECEIVER_URL is None:
        raise _refused(409, "unavailable")
    try:
        await asyncio.to_thread(change)
    except store.FileHeld:
        raise _refused(503, "unreadable") from None
    except OSError as e:
        logger.warning("usage_notes_not_saved", error_type=type(e).__name__)
        raise _refused(503, "not_saved") from None


@router.get("/status")
async def get_status() -> StatusResponse:
    """Whether the notes can be used here, are on, and what the page should show."""
    return await _status()


@router.get("/preview")
async def get_preview() -> PreviewResponse:
    """This week's note so far, as it would be sent; its ``id`` is ``null``."""
    if not await asyncio.to_thread(note.can_build):
        raise _refused(409, "unavailable")
    return PreviewResponse(note=await asyncio.to_thread(note.preview))


@router.post("/switch")
async def post_switch(body: SwitchRequest) -> StatusResponse:
    """Turn the notes on or off. Turning on needs ``schema``, the one of the note shown."""

    async def switch() -> None:
        if body.on:
            if not await asyncio.to_thread(note.available):
                raise _refused(409, "unavailable")
            if body.shown_schema is None:
                raise _refused(400, "invalid_request")
            if body.shown_schema != schema.load().version:
                raise _refused(409, "schema_changed")
        await _changed(lambda: note.switch(body.on))

    await _in_order(switch)
    return await _status()


@router.post("/delete")
async def post_delete() -> StatusResponse:
    """Turn off and delete. ``forget_waiting`` is true until the receiver has accepted
    every deletion once; the app goes on asking, also after a restart. A second request
    for a note that may still have been on its way does not show in the status."""
    await _in_order(lambda: _changed(note.delete_all))
    await scheduler.forget_soon()
    return await _status()


@router.get("/sent")
async def get_sent() -> SentResponse:
    """The notes the receiver may still have, newest first."""
    return SentResponse(notes=await asyncio.to_thread(note.sent_notes))


@router.post("/invite")
async def post_invite(body: InviteRequest) -> StatusResponse:
    """The invitation was answered with "Not now"; it does not come back."""
    await _in_order(lambda: _changed(note.decline_invite))
    return await _status()


@router.post("/use", status_code=204)
async def post_use(body: UseRequest) -> Response:
    """The page opened a feature or crashed. 204 for a known value, kept or not: nothing
    is while the notes are off or unavailable, and a switch is read from its setting."""
    if (body.feature is None) == (body.problem is None):
        raise _refused(400, "invalid_request")
    if not await asyncio.to_thread(note.can_build):
        return Response(status_code=204)
    if body.feature is not None:
        if body.feature not in schema.load().features:
            raise _refused(400, "invalid_request")
        if body.feature not in note.SWITCH_FEATURES:
            flags.use(body.feature)
    elif body.problem is not None:
        if body.problem not in PAGE_PROBLEMS:
            raise _refused(400, "invalid_request")
        flags.problem(body.problem)
    return Response(status_code=204)
