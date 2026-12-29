"""The personal poster and its nested overview read one room listing (RM-1).

The poster's scan key is made from its own listing; the overview it builds
on a miss must be built from that same listing, or a room that comes or goes
between two listings gives a poster stored under a key that does not match
what it holds.
"""

from __future__ import annotations

import shutil
from datetime import datetime, timezone

import pytest
import time_machine
from structlog.testing import capture_logs

from backend.services.memories import index as mi
from backend.services.memories import recap
from backend.services.memories import recap_personal as rp
from backend.tests.test_memories_recap import FINAL, SERVICE
from backend.tests.test_memories_recap import SHIZUKU as SHIZUKU_ROOM
from backend.tests.test_memories_recap_personal import two  # noqa: F401 (fixture)

SHIZUKU_ID = "64"


def _count_listings(monkeypatch, after=None):
    """Count ``mi.list_members_checked`` calls; run ``after(n, listing)`` on each."""
    real = mi.list_members_checked
    calls: list[int] = []

    async def counted(sdir):
        calls.append(1)
        out = await real(sdir)
        return after(len(calls), out) if after else out

    monkeypatch.setattr(mi, "list_members_checked", counted)
    return calls


async def _poster(svc):
    with time_machine.travel(FINAL, tick=False):
        return await rp.personal_poster_checked(
            SERVICE, svc, 2026, now=datetime.now(timezone.utc)
        )


async def _overview(svc, **kw):
    with time_machine.travel(FINAL, tick=False):
        return await recap.members_overview_checked(
            SERVICE, svc, 2026, now=datetime.now(timezone.utc), **kw
        )


def _events(logs, name):
    return [e for e in logs if e["event"] == name]


@pytest.mark.asyncio
async def test_the_posters_miss_lists_the_rooms_once(two, monkeypatch):  # noqa: F811
    calls = _count_listings(monkeypatch)
    with capture_logs() as logs:
        payload, whole = await _poster(two)
    assert whole and payload["people"] == 2
    assert [e["outcome"] for e in _events(logs, "recap.personal")] == ["miss"]
    assert len(calls) == 1


@pytest.mark.asyncio
async def test_a_room_that_leaves_after_the_posters_listing_is_never_stored_short(
    two,  # noqa: F811
    monkeypatch,
):
    def leave(n, out):
        if n == 1:  # her folder goes right after the poster listed her
            shutil.rmtree(two / "messages" / SHIZUKU_ROOM[0])
        return out

    _count_listings(monkeypatch, after=leave)
    with capture_logs() as logs:
        payload, whole = await _poster(two)
    # either she is in the poster, or her read failed and nothing is stored
    assert payload["people"] == 2 or not whole
    outcomes = [e["outcome"] for e in _events(logs, "recap.personal")]
    assert outcomes == (["miss"] if whole else ["uncacheable"])


@pytest.mark.asyncio
async def test_a_room_that_comes_after_the_posters_listing_is_not_an_unknown_member(
    two,  # noqa: F811
    monkeypatch,
):
    def hide_first(n, out):
        summaries, listed = out
        if n == 1:  # her folder was not there yet when the poster listed
            summaries = [s for s in summaries if s.member_ids[0] != SHIZUKU_ID]
        return summaries, listed

    _count_listings(monkeypatch, after=hide_first)
    with capture_logs() as logs:
        payload, whole = await _poster(two)
    assert whole and payload["people"] == 1
    assert not [e for e in _events(logs, "memories_skip") if e["view"] == "personal"]


@pytest.mark.asyncio
async def test_the_overview_lists_for_itself_only_without_a_listing(
    two,  # noqa: F811
    monkeypatch,
):
    listing = await mi.list_members_checked(two)
    calls = _count_listings(monkeypatch)
    with capture_logs() as logs:
        given, given_whole = await _overview(two, listing=listing)
    assert calls == []
    assert [e["listing"] for e in _events(logs, "recap.overview_cache")] == ["caller"]
    with capture_logs() as logs:
        own, own_whole = await _overview(two)
    assert len(calls) == 1
    # an equal listing makes the same key: the route's call reads the stored one
    assert [
        (e["outcome"], e["listing"]) for e in _events(logs, "recap.overview_cache")
    ] == [("hit", "own")]
    assert given_whole and own_whole and own == given


@pytest.mark.asyncio
async def test_the_poster_and_the_route_share_one_stored_overview(
    two,  # noqa: F811
    monkeypatch,
):
    calls = _count_listings(monkeypatch)
    with capture_logs() as logs:
        await _poster(two)
        _, whole = await _overview(two)
    assert whole
    assert [
        (e["outcome"], e["listing"]) for e in _events(logs, "recap.overview_cache")
    ] == [("miss", "caller"), ("hit", "own")]
    assert len(calls) == 2  # one for the poster, one for the route
