"""Send a kept report to its receiver: one request, one outcome.

The bytes go out exactly as given. There is no second request: no retry, no
redirect followed, nothing sent later. Log lines carry the outcome with a status
code or an error type, never the report, the reference or the address.
"""

from __future__ import annotations

import asyncio
import re
from dataclasses import dataclass, field
from typing import Literal, Optional

import httpx
import structlog

logger = structlog.get_logger(__name__)

Outcome = Literal["sent", "later", "way_out"]

SEND_TIMEOUT_S = 10.0

_TRY_LATER = (429, 503)
_REFERENCE = re.compile(r"R-[A-Za-z0-9]{4,8}")


@dataclass(frozen=True)
class SendResult:
    """``ref`` is the receiver's reference; set only when ``outcome`` is ``sent``."""

    outcome: Outcome
    ref: Optional[str] = field(default=None, repr=False)


def not_sent(
    outcome: Literal["later", "way_out"],
    *,
    status: Optional[int] = None,
    error_type: Optional[str] = None,
) -> SendResult:
    """Log why the report did not go through; return the result to answer."""
    logger.warning(
        "report_not_sent", outcome=outcome, status=status, error_type=error_type
    )
    return SendResult(outcome)


def _reference(response: httpx.Response) -> Optional[str]:
    """``ref`` of a JSON object answer when it has the agreed form, else ``None``."""
    try:
        answer = response.json()
    except (ValueError, RecursionError):
        return None
    ref = answer.get("ref") if isinstance(answer, dict) else None
    return ref if isinstance(ref, str) and _REFERENCE.fullmatch(ref) else None


async def send(url: str, body: bytes, app_version: str) -> SendResult:
    """POST ``body`` to ``url`` once, within :data:`SEND_TIMEOUT_S` overall.

    ``sent``: 201 with a usable reference. ``later``: 429, 503, a time-out or a
    connection that failed. ``way_out``: everything else, a 201 without a usable
    reference included. Raises nothing but a cancellation.
    """
    headers = {
        "Content-Type": "application/json; charset=utf-8",
        "User-Agent": f"SakaDesk/{app_version}",
    }
    try:
        async with asyncio.timeout(SEND_TIMEOUT_S):
            async with httpx.AsyncClient(
                timeout=SEND_TIMEOUT_S, follow_redirects=False
            ) as client:
                response = await client.post(url, content=body, headers=headers)
    except (
        TimeoutError,
        httpx.TimeoutException,
        httpx.NetworkError,
        httpx.RemoteProtocolError,
        httpx.ProxyError,
    ) as e:
        return not_sent("later", error_type=type(e).__name__)
    except Exception as e:
        # An address or an answer httpx cannot use: trying again would not help.
        return not_sent("way_out", error_type=type(e).__name__)

    status = response.status_code
    if status in _TRY_LATER:
        return not_sent("later", status=status)
    if status != 201:
        return not_sent("way_out", status=status)
    ref = _reference(response)
    if ref is None:
        return not_sent("way_out", status=status, error_type="no_usable_ref")
    logger.info("report_sent", status=status)
    return SendResult("sent", ref)
