"""Whether the fan's subscription to a member is still running, per the server.

``sync_metadata.json`` ``server_groups[gid].is_active`` is written by every
sync from the group's subscription state (``active`` / ``cancelled`` = still
readable); the chat uses the same flag to mark rooms the fan can no longer
read. The hub countdown, the anniversary notifications, the binder's
anniversary cards, the memoir header and the personal poster all decide "has
her subscription ended" here, from the server's flag and not from a silence.
The one exception is a past year's recap period: its ``ended``
(``reach.period_ended``, which the recap and the personal poster read) falls
back to the silence rule when the server's state cannot settle that year.

:func:`active_states` is the one per-group reading of that flag: ``True`` /
``False`` when the server stated it, no entry otherwise. :func:`server_states`
reads the file once and derives from it both the lapsed groups (soft: unknown
counts as subscribed; :func:`lapsed_groups`) and the groups stated active
(strict: only ``True``). The subscription archive's sightings
(``subscriptions.archive_subscription_starts``) and the recap's past-year
decision (``reach.period_ended``, through ``reach.Standing.known_active``)
read the strict side.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

import structlog

from backend.services.memories import index as mi

logger = structlog.get_logger(__name__)

SYNC_METADATA = "sync_metadata.json"


def active_states(server_groups: object) -> dict[str, bool]:
    """``{group_id: is_active}`` for every ``server_groups`` entry with a boolean flag.

    ``server_groups`` is ``sync_metadata.json``'s mapping (or the sync's copy
    in memory). An entry that is not a mapping, or whose ``is_active`` is not
    a boolean, is left out: its state is unknown.
    """
    if not isinstance(server_groups, dict):
        return {}
    return {
        str(gid): entry["is_active"]
        for gid, entry in server_groups.items()
        if isinstance(entry, dict) and isinstance(entry.get("is_active"), bool)
    }


@dataclass(frozen=True)
class ServerStates:
    """The server's subscription state per group, from one read of the file.

    ``lapsed``: open groups stated no longer active (``is_active`` ``False``,
    not ``closed``). ``active``: groups stated active (``is_active``
    ``True``). A group in neither is unknown.
    """

    lapsed: frozenset[str] = frozenset()
    active: frozenset[str] = frozenset()


NO_STATES = ServerStates()


def server_states(sdir: Path, *, view: str) -> ServerStates:
    """:class:`ServerStates` from ``sync_metadata.json``. Blocking.

    A missing file gives nothing; an unreadable one is logged
    (``memories_skip``, ``view``, ``reason=sync_metadata_unreadable``,
    ``error_type``) and gives nothing, as does a ``server_groups`` that is
    not a mapping (``reason=server_groups_malformed``, ``count``: its items,
    1 for a scalar).
    """
    try:
        meta = json.loads((sdir / SYNC_METADATA).read_text(encoding="utf-8"))
        groups = meta.get("server_groups") or {}
        if not isinstance(groups, dict):
            logger.warning(
                "memories_skip",
                view=view,
                reason="server_groups_malformed",
                count=len(groups) if isinstance(groups, list) else 1,
            )
            return NO_STATES
        states = active_states(groups)
        return ServerStates(
            lapsed=frozenset(
                gid
                for gid, active in states.items()
                if active is False and groups[gid].get("state") != "closed"
            ),
            active=frozenset(gid for gid, active in states.items() if active),
        )
    except FileNotFoundError:
        return NO_STATES
    except (OSError, ValueError, AttributeError, TypeError) as e:
        logger.warning(
            "memories_skip",
            view=view,
            reason="sync_metadata_unreadable",
            error_type=type(e).__name__,
        )
        return NO_STATES


def lapsed_groups(sdir: Path, *, view: str) -> frozenset[str]:
    """Open groups whose subscription the server reports as no longer active. Blocking.

    :func:`server_states`' ``lapsed``: a group without an entry counts as
    active, like the chat.
    """
    return server_states(sdir, view=view).lapsed


def still_subscribed(summary: mi.MemberSummary, lapsed: frozenset[str]) -> bool:
    """False when every one of her rooms' groups has a lapsed subscription."""
    return not summary.group_ids or any(g not in lapsed for g in summary.group_ids)


def known_active(summary: mi.MemberSummary, active: frozenset[str]) -> bool:
    """True when the server states one of her rooms' groups active (no soft default)."""
    return any(g in active for g in summary.group_ids)


__all__ = [
    "NO_STATES",
    "SYNC_METADATA",
    "ServerStates",
    "active_states",
    "known_active",
    "lapsed_groups",
    "server_states",
    "still_subscribed",
]
