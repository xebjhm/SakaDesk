"""Typed AI-provider errors carrying a stable ``code`` for the UI.

Translation and transcription providers raise these instead of bare
``RuntimeError`` so the API layer can map them to a localized, actionable
message (the frontend keys off ``code``, not the English text).
"""

from typing import Any, NoReturn

import structlog

logger = structlog.get_logger(__name__)

# Gemini block reasons that do not say the content was the cause.
_UNEXPLAINED_BLOCKS = frozenset({"BLOCK_REASON_UNSPECIFIED", "OTHER"})


class ProviderError(RuntimeError):
    """Base for semantic (non-transport) provider failures. ``code`` is stable."""

    code = "unknown"


class SafetyBlockedError(ProviderError):
    """The provider's safety filter blocked the content — not retryable."""

    code = "safety_blocked"


class IncompleteOutputError(ProviderError):
    """Output was truncated / cut off (e.g. MAX_TOKENS, RECITATION)."""

    code = "incomplete"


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
