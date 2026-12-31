"""The three requests to the receiver. No retry, no redirect, nothing kept in between.

Every request passes :func:`blocked_reason` first. Log lines hold a status code or an
error type, never a note or a number.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import Sequence
from typing import Literal, Optional

import httpx
import structlog

from backend.services import usage_notes
from backend.services.shutdown_state import is_shutting_down

logger = structlog.get_logger(__name__)

LIMIT_S = 10.0
FORGET_MAX_IDS = 32
JSON_TYPE = "application/json"
"""Exactly this: the receiver answers 415 to anything else."""

Outcome = Literal["sent", "refused", "later", "blocked", "unsure"]


class Blocked(Exception):
    """This run or this moment must not send; the text is a reason code."""


def blocked_reason() -> Optional[str]:
    """Why nothing may be sent now, or ``None``."""
    reason = usage_notes.run_blocked_reason()
    if reason is None and is_shutting_down():
        return "shutting_down"
    return reason


async def _request(
    method: str, path: str, body: Optional[bytes] = None
) -> httpx.Response:
    """One request within :data:`LIMIT_S` overall, with a client of its own."""
    reason = blocked_reason()
    base = usage_notes.RECEIVER_URL
    if reason is not None or base is None:
        raise Blocked(reason or "no_address")
    headers = {"User-Agent": "SakaDesk"}
    if body is not None:
        headers["Content-Type"] = JSON_TYPE
    async with asyncio.timeout(LIMIT_S):
        async with httpx.AsyncClient(timeout=LIMIT_S, follow_redirects=False) as client:
            return await client.request(
                method, base.rstrip("/") + path, content=body, headers=headers
            )


async def send_note(body: str) -> Outcome:
    """Send the text as it is.

    ``sent``: 204, stored now or before. Not stored: ``refused`` (400 or 413, which the
    same bytes would get again), ``later`` (415, 429, or no connection was made) and
    ``blocked`` (no request was made). ``unsure``: every other answer, 503 among them,
    or none; the receiver may have the note or store it yet.
    """
    status: Optional[int] = None
    error_type: Optional[str] = None
    outcome: Outcome = "unsure"
    try:
        status = (await _request("POST", "/v1/notes", body.encode("utf-8"))).status_code
    except Blocked as e:
        logger.info("usage_note_skipped", reason=str(e))
        return "blocked"
    except (httpx.ConnectError, httpx.ConnectTimeout) as e:
        outcome, error_type = "later", type(e).__name__
    except Exception as e:
        error_type = type(e).__name__
    if status == 204:
        logger.info("usage_note_sent")
        return "sent"
    if status in (400, 413):
        outcome = "refused"
    elif status in (415, 429):
        outcome = "later"
    logger.warning(
        "usage_note_failed", outcome=outcome, status=status, error_type=error_type
    )
    return outcome


async def forget(ids: Sequence[str]) -> bool:
    """Ask the receiver to delete at most :data:`FORGET_MAX_IDS` numbers; whether it has."""
    body = json.dumps({"ids": list(ids)}, separators=(",", ":")).encode("utf-8")
    status: Optional[int] = None
    error_type: Optional[str] = None
    try:
        status = (await _request("POST", "/v1/forget", body)).status_code
    except Blocked as e:
        logger.info("usage_forget_skipped", reason=str(e))
        return False
    except Exception as e:
        error_type = type(e).__name__
    if status == 204:
        logger.info("usage_forget_done", count=len(ids))
        return True
    logger.warning("usage_forget_failed", status=status, error_type=error_type)
    return False


async def accepts_notes(schema_version: int) -> Optional[bool]:
    """Whether the receiver takes notes of this schema now; ``None`` without a clear
    answer."""
    try:
        response = await _request("GET", "/v1/state")
        answer = response.json() if response.status_code == 200 else None
    except Blocked as e:
        logger.info("usage_state_skipped", reason=str(e))
        return None
    except Exception as e:
        logger.info("usage_state_unknown", error_type=type(e).__name__)
        return None
    if (
        not isinstance(answer, dict)
        or type(answer.get("schema")) is not int
        or not isinstance(answer.get("open"), bool)
    ):
        logger.info("usage_state_unknown", status=response.status_code)
        return None
    same_schema = bool(answer["schema"] == schema_version)
    accepts = same_schema and bool(answer["open"])
    logger.info("usage_state_read", accepts=accepts, same_schema=same_schema)
    return accepts
