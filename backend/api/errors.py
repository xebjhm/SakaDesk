"""Coded HTTP errors for the AI endpoints and the routes that call a message service.

The frontend keys off a stable ``code`` to show a localized, actionable message,
so errors carry a machine code in addition to the (English, log-friendly)
``detail``. ``detail`` stays a plain string for backward compatibility.
``unhandled_request_handler`` answers, and logs, whatever no route handled.
"""

from typing import Tuple, cast

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse
import httpx
import structlog

from pysaka import (
    ApiError,
    RateLimitedError,
    RefreshFailedError,
    SessionExpiredError,
)

from backend.services.ai_errors import (
    ProviderError,
    is_key_rejection,
    is_outside_plan,
)
from backend.services.desktop_runtime import error_fields

logger = structlog.get_logger(__name__)


class CodedHTTPException(HTTPException):
    """HTTPException that also carries a stable ``code`` for the UI."""

    def __init__(self, status_code: int, code: str, detail: str):
        super().__init__(status_code=status_code, detail=detail)
        self.code = code


async def coded_http_exception_handler(
    request: Request, exc: Exception
) -> JSONResponse:
    """Serialize a CodedHTTPException as ``{"detail": ..., "code": ...}``."""
    coded = cast(CodedHTTPException, exc)
    return JSONResponse(
        status_code=coded.status_code,
        content={"detail": coded.detail, "code": coded.code},
    )


async def unhandled_request_handler(request: Request, exc: Exception) -> JSONResponse:
    """Log ``unhandled_request_error`` and answer 500 with ``code="internal"``.

    The line has the method, the route's template, never the path or query, and
    where the error was raised (``origin``, ``trace``) without its text. The
    template is ``unmatched`` when the request's scope has no route: none
    matched, a middleware failed before routing, or a plain mount served it.
    """
    # Imported here: the coordinator is a service this module does not need.
    from backend.services.sync_coordinator import error_origin

    route = getattr(request.scope.get("route"), "path", None)
    logger.error(
        "unhandled_request_error",
        method=request.method,
        route=route or "unmatched",
        origin=error_origin(exc),
        **error_fields(exc),
    )
    return JSONResponse(
        status_code=500,
        content={"detail": "Internal Server Error", "code": "internal"},
    )


def service_failure(e: Exception) -> Tuple[int, str]:
    """The HTTP status and stable code for a failed call to a message service.

    Shared by the streak, favourite and profile routes. Codes:
    ``not_signed_in`` (the sign-in is lost), ``rate_limited``, ``refused`` (any other 4xx),
    ``unavailable`` (5xx, no connection, no readable answer) and ``failed``
    (anything that did not come from the service). The text of ``e`` is never
    used: it can carry a path or a signed URL.
    """
    if isinstance(e, (SessionExpiredError, RefreshFailedError)):
        return 401, "not_signed_in"
    if isinstance(e, RateLimitedError):
        return 429, "rate_limited"
    if isinstance(e, ApiError):
        if e.status_code is not None and 400 <= e.status_code < 500:
            return 502, "refused"
        return 503, "unavailable"
    return 500, "failed"


def _is_daily_limit(response: httpx.Response) -> bool:
    """True when a 429 answer names a per-day quota.

    Gemini lists the exhausted quotas as ``error.details[].violations[].quotaId``
    (e.g. ``GenerateRequestsPerDayPerProjectPerModel-FreeTier``); Groq says
    "tokens per day" or "requests per day" in ``error.message``. Any other body
    reads as the short-term limit.
    """
    try:
        error = response.json()["error"]
        if " per day" in str(error.get("message", "")):
            return True
        details = error["details"]
        return any(
            "PerDay" in str(violation.get("quotaId", ""))
            for detail in details
            for violation in detail.get("violations", [])
        )
    except (ValueError, KeyError, TypeError, AttributeError):
        return False


def ai_provider_error(exc: Exception) -> CodedHTTPException:
    """Map an AI provider/transport exception to a coded HTTP error.

    Provider-agnostic and never leaks raw exception text to the client (details
    go to the logs); the ``code`` drives the localized message shown to the user.
    """
    # Semantic provider failures (safety block, truncation, empty/bad response).
    if isinstance(exc, ProviderError):
        # Not retryable → 422; the rest are 502 (upstream gave us something
        # unusable). Either way the code selects the user message.
        final = ("safety_blocked", "too_long", "file_too_large")
        status = 422 if exc.code in final else 502
        return CodedHTTPException(status, exc.code, str(exc) or exc.code)

    if isinstance(exc, httpx.HTTPStatusError):
        status = exc.response.status_code
        if is_outside_plan(exc.response):
            # Waiting does not help: the key's plan does not include the model.
            return CodedHTTPException(502, "model_not_found", "Model not in plan.")
        if status == 429 and _is_daily_limit(exc.response):
            return CodedHTTPException(429, "daily_limit", "Daily limit reached.")
        if status == 429:
            return CodedHTTPException(429, "rate_limit", "Rate limit reached.")
        if is_key_rejection(exc.response):
            return CodedHTTPException(401, "invalid_key", "API key rejected.")
        if status == 404:
            return CodedHTTPException(502, "model_not_found", "Model not found.")
        if status == 503:
            return CodedHTTPException(503, "unavailable", "Provider unavailable.")
        if status >= 500:
            return CodedHTTPException(
                502, "provider_error", f"Provider error ({status})."
            )
        # The provider refused the request itself (e.g. 400): not a fault on its
        # side, and waiting does not help, so it gets the general line.
        return CodedHTTPException(502, "unknown", f"Request refused ({status}).")

    if isinstance(exc, httpx.TimeoutException):
        return CodedHTTPException(504, "timeout", "Provider timed out.")
    # Not every TransportError: a LocalProtocolError means the request itself was
    # malformed (e.g. a line break in the key), which is not a connection problem.
    if isinstance(
        exc, (httpx.NetworkError, httpx.RemoteProtocolError, httpx.ProxyError)
    ):
        return CodedHTTPException(503, "network", "Cannot reach the provider.")

    return CodedHTTPException(500, "unknown", "Request failed.")
