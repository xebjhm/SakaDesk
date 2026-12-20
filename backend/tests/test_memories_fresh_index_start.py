"""A fresh memory index never stores a view built from a later start.

``index.list_members`` takes a person's first day from the cached welcome
dates of her indexed rooms, else from the stored subscription start (the
current streak's). On a fresh index no room is indexed yet, so the first
listing used to carry the later stored start, and the first memoir header
was built and stored from it. The listing indexes a room it would take the
stored start for first, so the first answer already starts on the welcome
day. Members, folders and texts are made up.
"""

from __future__ import annotations

import contextlib
import json
from dataclasses import replace
from datetime import datetime, timezone

import pytest
from structlog.testing import capture_logs

from backend.services import app_state
from backend.services.memories import index as mi
from backend.services.memories import memoir
from backend.services.memories import oshi as oshi_mod
from backend.tests import memories_archive as arch
from backend.tests.test_memories_welcome import WELCOME, m

SERVICE = "hinatazaka46"
SVC_NAME = "日向坂46"
ROOM = ("90 空野 ひかり", "142 空野 ひかり")
WELCOME_DAY = "2025-11-01"
LATER_START = "2026-03-01"  # the current streak's start, after a break
NOW = datetime(2026, 6, 1, 3, 0, tzinfo=timezone.utc)

ROWS = [
    m(1, "2025-11-01 00:04:32", WELCOME),
    m(2, "2025-11-01 08:54", "これからたくさんお話ししようね"),
    *(
        m(10 + d, f"2025-11-{d:02d} 12:00", "今日はレッスンでした")
        for d in range(2, 31)
    ),
    m(100, "2026-03-02 12:00", "また会えたね、うれしい"),
    m(101, "2026-05-30 12:00", "もうすぐ夏だね"),
]


@pytest.fixture
def svc(tmp_path, monkeypatch):
    mi.set_db_path(tmp_path / "idx.db")
    app_state.set_db_path(tmp_path / "app.db")
    app_state.init_db()

    async def no_oshi(service):
        return set()

    monkeypatch.setattr(oshi_mod, "oshi_names", no_oshi)
    s = tmp_path / SVC_NAME
    s.mkdir()
    arch.write_room(s, *ROOM, ROWS)
    arch.write_side_inputs(s, sub_starts={"90": LATER_START})
    return s


def _stored_headers() -> list[dict]:
    with contextlib.closing(mi._connect()) as c:
        rows = c.execute(
            "SELECT payload FROM memories_view_cache WHERE view='memoir_header'"
        ).fetchall()
    return [json.loads(p) for (p,) in rows]


async def _header(sdir) -> tuple[dict, list]:
    (s,) = await mi.list_members(sdir)
    with capture_logs() as logs:
        out = await memoir.memoir_header(SERVICE, sdir, s, now=NOW)
    return out, logs


@pytest.mark.asyncio
async def test_the_first_listing_of_a_fresh_index_starts_on_the_welcome_day(svc):
    (s,) = await mi.list_members(svc)
    assert s.subscription_start == WELCOME_DAY


@pytest.mark.asyncio
async def test_the_first_header_of_a_fresh_index_is_not_stored_from_a_later_start(
    svc,
):
    first, _ = await _header(svc)
    stored = _stored_headers()
    second, logs = await _header(svc)
    assert [e["outcome"] for e in logs if e["event"] == "memories_view_cache"] == [
        "hit"
    ]
    assert first == second
    assert stored and all(p == stored[0] for p in stored)
    # the header of the later stored start counts other days: it was never built
    (s,) = await mi.list_members(svc)
    later = await memoir.memoir_header(
        SERVICE, svc, replace(s, subscription_start=LATER_START), now=NOW
    )
    days = first["chips"]["subscription_days"]
    assert days and days != later["chips"]["subscription_days"]


@pytest.mark.asyncio
async def test_a_listing_of_indexed_rooms_builds_nothing(svc):
    await mi.list_members(svc)
    with capture_logs() as logs:
        (s,) = await mi.list_members(svc)
    assert s.subscription_start == WELCOME_DAY
    assert not [e for e in logs if e["event"] == "memory_members_settled"]
