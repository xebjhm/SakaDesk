"""Synthetic facts for the Memories rule tests (a helper module, not a conftest).

- ``fact`` -- one ``facts.Fact`` at a JST time, with the defaults the card
  rules expect;
- ``tag_facts`` -- facts as ``(room, fact)`` pairs in archive order;
- ``daily`` -- one text a day for ``n`` days.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone

from backend.services.memories.facts import Fact
from backend.services.memories.lexicon import GREETING_BITS
from backend.services.memories.selection import JST


def fact(
    i: int,
    when: str,
    type_: str = "text",
    *,
    promo: bool = False,
    nick: bool = False,
    greet: tuple[str, ...] = (),
    chars: int = 10,
    importance: int | None = -1,
    duration: float | None = None,
) -> Fact:
    """A fact at JST ``when`` (``YYYY-MM-DD HH:MM[:SS]``).

    ``importance`` -1 means the default: 10 for non-promo text, else ``None``.
    """
    fmt = "%Y-%m-%d %H:%M:%S" if when.count(":") == 2 else "%Y-%m-%d %H:%M"
    local = datetime.strptime(when, fmt).replace(tzinfo=JST)
    if importance == -1:
        importance = 10 if type_ == "text" and not promo else None
    mask = 0
    for g in greet:
        mask |= GREETING_BITS[g]
    return Fact(
        id=i,
        ts=local.astimezone(timezone.utc),
        jst_date=local.date(),
        hour=local.hour,
        minute=local.minute,
        type=type_,
        is_promo=promo,
        has_nickname=nick,
        greeting_mask=mask,
        chars=chars,
        importance=importance,
        photo_score=None,
        burst_id=None,
        caption_id=None,
        favorited=False,
        media_file=None,
        duration_s=duration,
    )


def tag_facts(facts, room: str):
    """``(room, fact)`` pairs sorted by ``(ts, id)``, as ``get_person_facts`` gives."""
    return [(room, f) for f in sorted(facts, key=lambda f: (f.ts, f.id))]


def daily(start: date, n: int, first_id: int = 1, hour: int = 12):
    """One text a day for ``n`` days from ``start``."""
    return [
        fact(first_id + k, f"{start + timedelta(days=k)} {hour:02d}:00")
        for k in range(n)
    ]
