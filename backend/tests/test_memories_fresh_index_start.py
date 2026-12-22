"""A fresh memory index never stores a view built from a later start.

``index.list_members`` takes a person's first day from the cached welcome
dates of her indexed rooms, else from the stored subscription start (the
current streak's). On a fresh index no room is indexed yet: the listing
builds a room with no stored row first, so the first memoir header already
starts on the welcome day. It builds only there: not while a sync writes
the service, not when the stored rows cannot be read, never twice for the
same data, and a settled index costs one listing. A view built while her
start is still the stored one is served and not stored. Members, folders
and texts are made up.
"""

from __future__ import annotations

import contextlib
import json
import sqlite3
from collections import Counter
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


# --- the listing builds only what it can settle, once ------------------------------


def _count(logs, event: str) -> int:
    return sum(e["event"] == event for e in logs)


@pytest.mark.asyncio
async def test_while_a_sync_writes_the_listing_builds_nothing(svc):
    with mi.sync_writing(svc):
        for _ in range(2):
            with capture_logs() as logs:
                (s,) = await mi.list_members(svc)
            assert s.subscription_start == LATER_START  # not settled yet
            assert _count(logs, "memory_index_built") == 0
            assert _count(logs, "memory_members_settled") == 0
            assert _count(logs, "memory_members_listed") == 1
    (s,) = await mi.list_members(svc)
    assert s.subscription_start == WELCOME_DAY  # settled once the sync ended


@pytest.mark.asyncio
async def test_a_header_built_before_her_start_settles_is_not_stored(svc):
    with mi.sync_writing(svc):
        (s,) = await mi.list_members(svc)
        assert s.subscription_start == LATER_START
        with capture_logs() as logs:
            await memoir.memoir_header(SERVICE, svc, s, now=NOW)
    views = [
        (e["outcome"], e.get("reason"))
        for e in logs
        if e["event"] == "memories_view_cache"
    ]
    assert views == [("transient", "start_unsettled")]
    assert _stored_headers() == []
    first, logs = await _header(svc)
    assert [e["outcome"] for e in logs if e["event"] == "memories_view_cache"] == [
        "miss"
    ]
    second, logs = await _header(svc)
    assert [e["outcome"] for e in logs if e["event"] == "memories_view_cache"] == [
        "hit"
    ]
    assert first == second


@pytest.mark.asyncio
async def test_a_room_whose_build_fails_is_tried_once(svc):
    room = svc / "messages" / ROOM[0] / ROOM[1]
    (room / "messages.json").write_text("{not json", encoding="utf-8")
    with capture_logs() as logs:
        for _ in range(2):
            (s,) = await mi.list_members(svc)
            assert s.subscription_start == LATER_START
    assert _count(logs, "memory_index_failed") == 1
    assert _count(logs, "memory_members_settled") == 0
    assert _count(logs, "memory_members_listed") == 2
    # new data (a sync wrote her room again): one more try
    arch.write_room(svc, *ROOM, ROWS)
    (s,) = await mi.list_members(svc)
    assert s.subscription_start == WELCOME_DAY


@pytest.mark.asyncio
async def test_an_unreadable_index_database_builds_nothing(svc, monkeypatch):
    await mi.list_members(svc)  # settled: her room is indexed

    def broken():
        raise sqlite3.OperationalError("disk I/O error")

    monkeypatch.setattr(mi, "_connect", broken)
    with capture_logs() as logs:
        for _ in range(2):
            await mi.list_members(svc)
    assert _count(logs, "memory_index_built") == 0
    assert _count(logs, "memory_members_settled") == 0
    assert _count(logs, "memory_members_listed") == 2


@pytest.mark.asyncio
async def test_a_settled_index_costs_one_listing(svc, monkeypatch):
    # a second person whose room is indexed but has no welcome message
    arch.write_room(
        svc,
        "91 海辺 しずく",
        "150 海辺 しずく",
        [m(1, "2025-11-03 09:00", "おはよう"), m(2, "2025-11-04 09:00", "またね")],
    )
    arch.write_side_inputs(svc, sub_starts={"90": LATER_START, "91": "2025-11-03"})
    await mi.list_members(svc)
    listed = await mi.list_members(svc)
    assert [s.subscription_start for s in listed] == [WELCOME_DAY, "2025-11-03"]
    loads: Counter[str] = Counter()
    for name in ("_load_inputs", "_scan_rooms", "load_birthdays"):
        real = getattr(mi, name)

        def counted(*a, _real=real, _name=name, **k):
            loads[_name] += 1
            return _real(*a, **k)

        monkeypatch.setattr(mi, name, counted)
    real_starts = mi.load_subscription_starts

    def starts(*a, **k):
        loads["subscriptions.json"] += 1
        return real_starts(*a, **k)

    monkeypatch.setattr(mi, "load_subscription_starts", starts)
    with capture_logs() as logs:
        for _ in range(2):
            await mi.list_members(svc)
    assert dict(loads) == {
        "_load_inputs": 2,
        "_scan_rooms": 2,
        "load_birthdays": 2,
        "subscriptions.json": 2,
    }
    # each listing logs only the profiles note and the listing line
    assert [e["event"] for e in logs] == [
        "member_profiles_missing",
        "memory_members_listed",
    ] * 2


@pytest.mark.asyncio
async def test_an_overview_built_before_her_start_settles_is_not_stored(svc):
    from backend.services.memories import recap

    async def overview() -> tuple[bool, list]:
        with capture_logs() as logs:
            _, whole = await recap.members_overview_checked(SERVICE, svc, 2026, now=NOW)
        return whole, logs

    with mi.sync_writing(svc):
        whole, logs = await overview()
    assert not whole
    assert [e["reason"] for e in logs if e["event"] == "recap.read_incomplete"] == [
        "start_unsettled"
    ]
    whole, logs = await overview()
    assert whole
    assert [e["outcome"] for e in logs if e["event"] == "recap.overview_cache"] == [
        "miss"
    ]
    _, logs = await overview()
    assert [e["outcome"] for e in logs if e["event"] == "recap.overview_cache"] == [
        "hit"
    ]


# --- a room with a stored row that cannot be built now ---------------------------

SECOND = ("92 空野 ひかり", "143 空野 ひかり")


def _second_room(sdir) -> None:
    arch.write_room(
        sdir,
        *SECOND,
        [
            m(200, "2026-01-10 00:04:32", WELCOME),
            m(201, "2026-01-11 09:00", "おはよう"),
            m(202, "2026-05-29 09:00", "またね"),
        ],
    )
    arch.write_side_inputs(sdir, sub_starts={"90": LATER_START, "92": "2026-01-10"})


@pytest.mark.asyncio
async def test_a_stored_room_that_cannot_be_built_now_leaves_her_start_settled(svc):
    """Her earliest welcome is in a room whose file became unreadable: the
    listing and the facts check both take that room's stored welcome date, so
    views are stored and the overview is whole."""
    from backend.services.memories import recap

    _second_room(svc)
    for group, room in (ROOM, SECOND):
        await mi.get_member_index(svc, svc / "messages" / group / room)
    await _header(svc)  # stored while both rooms read
    (svc / "messages" / ROOM[0] / ROOM[1] / "messages.json").write_text(
        "{not json", encoding="utf-8"
    )
    outcomes = []
    for _ in range(3):
        _, logs = await _header(svc)
        outcomes += [
            (e["outcome"], e.get("reason"))
            for e in logs
            if e["event"] == "memories_view_cache"
        ]
    assert ("transient", "start_unsettled") not in outcomes
    assert outcomes[-1] == ("hit", None)
    (s,) = await mi.list_members(svc)
    assert s.subscription_start == WELCOME_DAY
    with capture_logs() as logs:
        _, whole = await recap.members_overview_checked(SERVICE, svc, 2026, now=NOW)
    assert whole, [e for e in logs if e["event"] == "recap.read_incomplete"]


def test_a_stored_room_that_cannot_be_built_now_keeps_the_recap_routes_up(svc):
    import time_machine
    from unittest.mock import patch

    from fastapi.testclient import TestClient

    from backend.main import app

    async def prepare():
        _second_room(svc)
        for group, room in (ROOM, SECOND):
            await mi.get_member_index(svc, svc / "messages" / group / room)

    import asyncio

    asyncio.run(prepare())
    (svc / "messages" / ROOM[0] / ROOM[1] / "messages.json").write_text(
        "{not json", encoding="utf-8"
    )
    client = TestClient(app)
    with (
        patch("backend.api.memories.get_output_dir", return_value=svc.parent),
        time_machine.travel(NOW, tick=False),
    ):
        codes = {
            route: client.get(f"/api/memories/{SERVICE}/{route}").status_code
            for route in ("recap/years", "recap/2026/members", "recap/2026/personal")
        }
    assert codes == dict.fromkeys(codes, 200)


# --- two listings at once, and the unsettled line --------------------------------


@pytest.mark.asyncio
async def test_two_listings_at_once_over_a_fresh_room_give_the_same_start(
    svc, monkeypatch
):
    """The second listing finds the room while the first one builds it: it
    waits for that build, does not repeat it, and lists again too."""
    import asyncio
    import threading

    building = threading.Event()
    release = threading.Event()
    listed = threading.Event()
    real_get, real_list = mi._get_sync, mi._list_members_with_gaps
    builds: list[int] = []
    listings: list[int] = []

    def held_get(*a, **k):
        builds.append(1)
        building.set()
        release.wait(5)
        return real_get(*a, **k)

    def counted_list(*a, **k):
        out = real_list(*a, **k)
        listings.append(1)
        if len(listings) == 2:
            listed.set()
        return out

    monkeypatch.setattr(mi, "_get_sync", held_get)
    monkeypatch.setattr(mi, "_list_members_with_gaps", counted_list)
    first = asyncio.ensure_future(mi.list_members(svc))
    assert await asyncio.to_thread(building.wait, 5)
    second = asyncio.ensure_future(mi.list_members(svc))
    assert await asyncio.to_thread(listed.wait, 5)  # it listed during the build
    release.set()
    (a,), (b,) = await asyncio.wait_for(asyncio.gather(first, second), 10)
    assert a.subscription_start == b.subscription_start == WELCOME_DAY
    assert len(builds) == 1


@pytest.mark.asyncio
async def test_the_unsettled_line_counts_the_gap_rooms_of_a_listing_that_settles_none(
    svc, monkeypatch
):
    # settles: the settled line only
    with capture_logs() as logs:
        await mi.list_members(svc)
    assert _count(logs, "memory_members_unsettled") == 0
    assert [e["rooms"] for e in logs if e["event"] == "memory_members_settled"] == [1]
    # a settled index: neither line
    with capture_logs() as logs:
        await mi.list_members(svc)
    assert not [
        e
        for e in logs
        if e["event"].startswith("memory_members_")
        and e["event"] != "memory_members_listed"
    ]
    # a second person whose fresh room cannot be built: one line, her one room
    other = "91 海辺 しずく", "150 海辺 しずく"
    arch.write_room(svc, *other, ROWS[:2])
    arch.write_side_inputs(svc, sub_starts={"90": LATER_START, "91": "2025-11-03"})
    (svc / "messages" / other[0] / other[1] / "messages.json").write_text(
        "{not json", encoding="utf-8"
    )
    with capture_logs() as logs:
        listed = await mi.list_members(svc)
    assert [e["rooms"] for e in logs if e["event"] == "memory_members_unsettled"] == [1]
    assert _count(logs, "memory_members_settled") == 0
    assert [s.subscription_start for s in listed] == [WELCOME_DAY, "2025-11-03"]
    # the room tried once is not a gap again for the same data: no line
    with capture_logs() as logs:
        await mi.list_members(svc)
    assert _count(logs, "memory_members_unsettled") == 0
    # while a sync writes, nothing is tried and nothing is logged
    monkeypatch.setattr(mi, "is_sync_writing", lambda sdir: True)
    (svc / "messages" / other[0] / other[1] / "messages.json").write_text(
        "{still not json", encoding="utf-8"
    )
    with capture_logs() as logs:
        await mi.list_members(svc)
    assert _count(logs, "memory_members_unsettled") == 0


@pytest.mark.asyncio
async def test_a_failed_stored_read_in_the_check_gives_no_mark(svc, monkeypatch):
    """The damaged room gives no index and the read of its stored date fails:
    nothing is known against the listed start, so there is no mark and the
    header is stored."""
    _second_room(svc)
    for group, room in (ROOM, SECOND):
        await mi.get_member_index(svc, svc / "messages" / group / room)
    (svc / "messages" / ROOM[0] / ROOM[1] / "messages.json").write_text(
        "{not json", encoding="utf-8"
    )
    monkeypatch.setattr(mi, "stored_welcome_dates", lambda sdir, dirs: None)
    outcomes, lines = [], 0
    for _ in range(2):
        _, logs = await _header(svc)
        outcomes += [e["outcome"] for e in logs if e["event"] == "memories_view_cache"]
        lines += _count(logs, "memory_facts_start_unsettled")
    assert lines == 0
    assert outcomes == ["miss", "hit"]


# --- the recap routes while her start settles ------------------------------------


@contextlib.contextmanager
def _client(svc):
    """A test client over ``svc`` at ``NOW``; logs of its requests captured."""
    import time_machine
    from unittest.mock import patch

    from fastapi.testclient import TestClient

    from backend.main import app

    with (
        patch("backend.api.memories.get_output_dir", return_value=svc.parent),
        time_machine.travel(NOW, tick=False),
    ):
        yield TestClient(app)


def _years_outcomes(logs) -> list[str]:
    return [e["outcome"] for e in logs if e["event"] == "recap.years"]


def _rejects(logs) -> list[tuple[str, str]]:
    return [(e["reason"], e["op"]) for e in logs if e["event"] == "memories.api.reject"]


def test_the_years_are_served_while_her_start_settles_and_not_stored(svc):
    """The year list reads no start: a start that is not settled yet is
    served, and not stored, so the next request reads again."""
    with mi.sync_writing(svc), _client(svc) as client:
        answers, outcomes, rejects = [], [], []
        for _ in range(3):
            with capture_logs() as logs:
                r = client.get(f"/api/memories/{SERVICE}/recap/years")
            answers.append((r.status_code, r.json()))
            outcomes += _years_outcomes(logs)
            rejects += _rejects(logs)
    assert answers == [(200, {"years": [2025]})] * 3
    assert outcomes == ["unsettled", "miss", "hit"]
    assert rejects == []


def test_the_members_overview_still_refuses_while_her_start_settles(svc):
    with mi.sync_writing(svc), _client(svc) as client:
        codes = []
        for _ in range(2):
            with capture_logs() as logs:
                r = client.get(f"/api/memories/{SERVICE}/recap/2025/members")
            codes.append((r.status_code, _rejects(logs)))
    assert codes == [
        (503, [("read_incomplete", "members")]),
        (200, []),
    ]


def test_the_years_refuse_when_another_reason_comes_with_her_start(svc, monkeypatch):
    from backend.services.memories import facts as mf

    def query(*a, **k):
        raise sqlite3.OperationalError("disk I/O error")

    with mi.sync_writing(svc), _client(svc) as client:
        with monkeypatch.context() as mp:
            mp.setattr(mf, "facts_in_range", query)
            with capture_logs() as logs:
                r = client.get(f"/api/memories/{SERVICE}/recap/years")
    assert (r.status_code, r.json()) == (503, {"detail": "recap_unreadable"})
    reasons = sorted(e["reason"] for e in logs if e["event"] == "recap.read_incomplete")
    assert reasons == ["facts_read_failed", "start_unsettled"]
    assert _rejects(logs) == [("read_incomplete", "years")]
    assert _years_outcomes(logs) == ["uncacheable"]


@pytest.mark.asyncio
async def test_a_room_built_by_another_listing_after_the_row_read_gives_its_start(
    svc, monkeypatch
):
    """Another listing finishes her room's build between this listing's read of
    the stored rows and its check of the tried rooms: this listing reads that
    room's welcome date again and starts on the welcome day, with no second
    read of every row."""
    room = svc / "messages" / ROOM[0] / ROOM[1]
    real = mi._stored_welcome_dates
    reads: list[object] = []

    def other_listing_builds_meanwhile(service_dir, member_dirs=None):
        reads.append(member_dirs)
        out = real(service_dir, member_dirs)
        if len(reads) == 1:  # this listing's row read: then the other listing
            inputs = mi._load_inputs(svc)
            ident = mi._identity(svc, room, inputs)
            mi._get_sync(svc, room, inputs, allow_stale=True)
            data = mi._data_hash(room / "messages.json", ident)
            mi._remember_settle_tried(
                (str(mi._path()), str(svc), ident.member_dir, data)
            )
        return out

    monkeypatch.setattr(mi, "_stored_welcome_dates", other_listing_builds_meanwhile)
    with capture_logs() as logs:
        (s,) = await mi.list_members(svc)
    assert s.subscription_start == WELCOME_DAY
    assert reads == [None, [f"messages/{ROOM[0]}/{ROOM[1]}"]]  # one room read again
    (again,) = [e for e in logs if e["event"] == "memory_members_rechecked"]
    assert (again["rooms"], again["dated"]) == (1, 1)
    assert _count(logs, "memory_index_built") == 1  # built once, by the other one


@pytest.mark.asyncio
async def test_two_fresh_rooms_one_built_by_another_listing_give_the_earlier_start(
    svc, monkeypatch
):
    """Her two rooms have no row; the other listing builds the first one right
    after this listing's row read. Her other room is still built and the
    listing read again, so her start is the earlier welcome day of the two."""
    older = ("95 空野 ひかり", "142 空野 ひかり")
    arch.write_room(
        svc,
        *older,
        [m(1, "2025-06-01 00:04:32", WELCOME), m(2, "2025-06-02 09:00", "おはよう")],
    )
    room = svc / "messages" / ROOM[0] / ROOM[1]
    real = mi._stored_welcome_dates
    reads: list[object] = []

    def other_listing_builds_meanwhile(service_dir, member_dirs=None):
        reads.append(member_dirs)
        out = real(service_dir, member_dirs)
        if len(reads) == 1:
            inputs = mi._load_inputs(svc)
            ident = mi._identity(svc, room, inputs)
            mi._get_sync(svc, room, inputs, allow_stale=True)
            data = mi._data_hash(room / "messages.json", ident)
            mi._remember_settle_tried(
                (str(mi._path()), str(svc), ident.member_dir, data)
            )
        return out

    monkeypatch.setattr(mi, "_stored_welcome_dates", other_listing_builds_meanwhile)
    with capture_logs() as logs:
        (s,) = await mi.list_members(svc)
    assert len(s.member_dirs) == 2
    assert s.subscription_start == "2025-06-01"
    assert _count(logs, "memory_index_built") == 2  # each room once
    assert _count(logs, "memory_members_settled") == 1
