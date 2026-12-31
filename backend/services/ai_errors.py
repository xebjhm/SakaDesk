"""Typed AI-provider errors carrying a stable ``code`` for the UI.

Translation and transcription providers raise these instead of bare
``RuntimeError`` so the API layer can map them to a localized, actionable
message (the frontend keys off ``code``, not the English text).
"""

import re
from typing import Any, NoReturn

import httpx
import structlog

logger = structlog.get_logger(__name__)

# Gemini block reasons that do not say the content was the cause.
_UNEXPLAINED_BLOCKS = frozenset({"BLOCK_REASON_UNSPECIFIED", "OTHER"})


# "limit: 0" in a 429 message: the key's plan does not include the model.
_ZERO_LIMIT = re.compile(r"\blimit: 0\b(?!\.\d)")


def _error_of(response: httpx.Response) -> dict[str, Any]:
    """The ``error`` object of a Google error answer, or an empty dict."""
    try:
        error = response.json()["error"]
    except (ValueError, KeyError, TypeError):
        return {}
    return error if isinstance(error, dict) else {}


def _details_of(response: httpx.Response) -> list[dict[str, Any]]:
    details = _error_of(response).get("details")
    if not isinstance(details, list):
        return []
    return [d for d in details if isinstance(d, dict)]


def is_key_rejection(response: httpx.Response) -> bool:
    """True when the provider refused the API key.

    Gemini answers a wrong key with 400 and the reason ``API_KEY_INVALID``; the
    others use 401 or 403.
    """
    if response.status_code in (401, 403):
        return True
    return response.status_code == 400 and any(
        d.get("reason") == "API_KEY_INVALID" for d in _details_of(response)
    )


def is_outside_plan(response: httpx.Response) -> bool:
    """True for a 429 whose limit is 0: the key's plan does not include the model."""
    if response.status_code != 429:
        return False
    for detail in _details_of(response):
        violations = detail.get("violations")
        for violation in violations if isinstance(violations, list) else []:
            if isinstance(violation, dict) and str(violation.get("quotaValue")) == "0":
                return True
    return bool(_ZERO_LIMIT.search(str(_error_of(response).get("message", ""))))


def is_model_refusal(response: httpx.Response) -> bool:
    """True when another model may answer the same request.

    A 400 can also come from the content; then the other model fails as well.
    """
    if response.status_code == 404 or is_outside_plan(response):
        return True
    return response.status_code == 400 and not is_key_rejection(response)


class ProviderError(RuntimeError):
    """Base for semantic (non-transport) provider failures. ``code`` is stable."""

    code = "unknown"


class SafetyBlockedError(ProviderError):
    """The provider's safety filter blocked the content — not retryable."""

    code = "safety_blocked"


class IncompleteOutputError(ProviderError):
    """Output was truncated / cut off (e.g. MAX_TOKENS, RECITATION)."""

    code = "incomplete"


class TooLongError(ProviderError):
    """The text is more than the provider takes in one request."""

    code = "too_long"


class FileTooLargeError(ProviderError):
    """The recording is larger than the provider takes."""

    code = "file_too_large"


class EmptyOutputError(ProviderError):
    """The provider returned no usable candidates/content, or malformed data."""

    code = "bad_response"


def raise_no_candidates(data: dict[str, Any]) -> NoReturn:
    """Raise for a Gemini answer without candidates.

    A ``promptFeedback.blockReason`` is logged (``ai_prompt_blocked``). When it
    says that the content itself was refused, trying again cannot help:
    :class:`SafetyBlockedError`. Otherwise :class:`EmptyOutputError`.
    """
    feedback = data.get("promptFeedback")
    reason = feedback.get("blockReason") if isinstance(feedback, dict) else None
    if reason:
        logger.info("ai_prompt_blocked", reason=reason)
        if reason not in _UNEXPLAINED_BLOCKS:
            raise SafetyBlockedError("Gemini refused the content")
    raise EmptyOutputError("Gemini returned no candidates")
