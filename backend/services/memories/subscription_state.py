"""Whether the fan's subscription to a member is still running, per the server.

``sync_metadata.json`` ``server_groups[gid].is_active`` is written by every
sync from the group's subscription state (``active`` / ``cancelled`` = still
readable); the chat uses the same flag to mark rooms the fan can no longer
read. The hub countdown, the anniversary notifications, the binder's
anniversary cards, the memoir header and the personal poster all decide "has
her subscription ended" here, never from a silence.
"""

from __future__ import annotations

import json
from pathlib import Path

import structlog

from backend.services.memories import index as mi

logger = structlog.get_logger(__name__)

SYNC_METADATA = "sync_metadata.json"


def lapsed_groups(sdir: Path, *, view: str) -> frozenset[str]:
    """Open groups whose subscription the server reports as no longer active. Blocking.

    A group without an entry counts as active, like the chat. A missing file
    gives nothing; an unreadable one is logged (``memories_skip``, ``view``,
    ``reason=sync_metadata_unreadable``, ``error_type``) and gives nothing.
    """
    try:
        meta = json.loads((sdir / SYNC_METADATA).read_text(encoding="utf-8"))
        groups = meta.get("server_groups") or {}
        return frozenset(
            str(gid)
            for gid, entry in groups.items()
            if isinstance(entry, dict)
            and entry.get("state") != "closed"
            and entry.get("is_active") is False
        )
    except FileNotFoundError:
        return frozenset()
    except (OSError, ValueError, AttributeError, TypeError) as e:
        logger.warning(
            "memories_skip",
            view=view,
            reason="sync_metadata_unreadable",
            error_type=type(e).__name__,
        )
        return frozenset()


def still_subscribed(summary: mi.MemberSummary, lapsed: frozenset[str]) -> bool:
    """False when every one of her rooms' groups has a lapsed subscription."""
    return not summary.group_ids or any(g not in lapsed for g in summary.group_ids)


__all__ = ["SYNC_METADATA", "lapsed_groups", "still_subscribed"]
