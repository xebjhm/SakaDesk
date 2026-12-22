"""The listings' freshness checks cost a fixed number of worker hops.

A cache hit of the recap overview and of the memoir list checks every room's
index hash before it reads the cached answer. Each check of all rooms is one
worker hop (``index.data_hashes``), whatever the number of rooms or people,
and gives the hashes a check per room or per person gives. Hops are counted,
not named. Members and texts are made up.
"""

from __future__ import annotations

import asyncio
import hashlib
from datetime import datetime, timezone

import pytest
from structlog.testing import capture_logs

from backend.services import app_state
from backend.services.memories import binder, cards, memoir, people, recap
from backend.services.memories import index as mi
from backend.services.memories import oshi as oshi_mod
from backend.services.memories import subscription_state as subs_state
from backend.services.memories.selection import JST
from backend.tests.memories_archive import msg, write_room, write_side_inputs

SERVICE = "hinatazaka46"
SVC_NAME = "日向坂46"
NOW = datetime(2026, 11, 10, 3, 0, tzinfo=timezone.utc)
ROOMS = (
    ("34 空野 ひかり", "58 空野 ひかり"),
    ("40 雲井 つばさ", "64 雲井 つばさ"),
    ("41 海辺 しずく", "65 海辺 しずく"),
    ("42 月丘 みのり", "66 月丘 みのり"),
)


@pytest.fixture
def svc(tmp_path, monkeypatch):
    mi.set_db_path(tmp_path / "idx.db")
    app_state.set_db_path(tmp_path / "app.db")
    app_state.init_db()
    monkeypatch.setattr(recap, "_scan_cache", type(recap._scan_cache)())
    sdir = tmp_path / "out" / SVC_NAME

    async def no_oshi(service):
        return set()

    monkeypatch.setattr(oshi_mod, "oshi_names", no_oshi)
    return service(sdir, ROOMS)


def service(sdir, rooms):
    """An archive of ``rooms``, one message each."""
    for n, (group, member) in enumerate(rooms):
        write_room(
            sdir,
            group,
            member,
            [msg(10 * n + 1, f"2026-11-0{n + 1}T03:00:00Z", content="おはよう")],
        )
    write_side_inputs(sdir)
    return sdir


@pytest.fixture
def two_rooms(svc):
    """A second service beside ``svc`` with half its rooms."""
    return service(svc.parent / "two" / SVC_NAME, ROOMS[:2])


@pytest.fixture
def hops(monkeypatch):
    """The functions handed to ``asyncio.to_thread`` from here on, by name."""
    seen: list[str] = []
    real = asyncio.to_thread

    async def counting(func, /, *args, **kwargs):
        seen.append(getattr(func, "__name__", type(func).__name__))
        return await real(func, *args, **kwargs)

    monkeypatch.setattr(asyncio, "to_thread", counting)
    return seen


@pytest.fixture
def index_reads(monkeypatch):
    """The rooms read through ``index.get_member_index`` from here on."""
    seen: list[str] = []
    real = mi.get_member_index

    async def spy(service_data_dir, member_dir):
        seen.append(member_dir.name)
        return await real(service_data_dir, member_dir)

    monkeypatch.setattr(mi, "get_member_index", spy)
    return seen


def rewrite(sdir, group, member, rows):
    write_room(sdir, group, member, rows)


async def key_by_room(sdir, summaries, now, *extra):
    """The scan key spelled out: one ``get_member_index`` per room, in order."""
    parts = [str(recap.PAYLOAD_VERSION), str(recap.RULES_VERSION), "overview"]
    parts += [str(sdir), now.astimezone(recap.JST).date().isoformat()]
    parts += [str(x) for x in extra]
    for s in sorted(summaries, key=people.person_key):
        parts.append(repr(s))
        for rel in s.member_dirs:
            parts += [rel, (await mi.get_member_index(sdir, sdir / rel)).data_hash]
    return hashlib.sha256("|".join(parts).encode("utf-8")).hexdigest()


def stat_pair(path):
    try:
        st = path.stat()
    except OSError:
        return (-1, -1)
    return (st.st_mtime_ns, st.st_size)


async def binder_hash_by_parts(sdir, s, now, lapsed):
    """A binder hash spelled out: every part read for this person alone."""
    rooms = [
        (await mi.get_member_index(sdir, sdir / rel)).data_hash for rel in s.member_dirs
    ]
    side = []
    for rel in s.member_dirs:
        side.append(stat_pair(sdir / rel / "letters.json"))
        side.append(stat_pair(sdir / rel / "profile_images" / "index.json"))
    mtime_ns, size = stat_pair(sdir / "memories" / "subscriptions.json")
    parts = (
        cards.CARDS_VERSION,
        hashlib.sha256("|".join(rooms).encode("utf-8")).hexdigest()[:16],
        now.astimezone(JST).date().isoformat(),
        tuple(side),
        s.subscription_start,
        s.birthday,
        s.graduated,
        subs_state.still_subscribed(s, lapsed),
        f"{size}:{mtime_ns}" if size >= 0 else "-",
    )
    return hashlib.sha256(repr(parts).encode("utf-8")).hexdigest()[:16]


async def hit_hops(hops, call) -> int:
    """The worker hops of ``call()`` once its answer is cached."""
    await call()
    hops.clear()
    await call()
    return len(hops)


# --- the recap's scan key -----------------------------------------------------------


@pytest.mark.asyncio
async def test_a_scan_key_checks_every_room_in_one_hop(svc, hops, index_reads):
    summaries = await mi.list_members(svc)
    assert len(summaries) == len(ROOMS)
    await recap._scan_key("overview", svc, summaries, NOW)  # builds the rooms
    hops.clear()
    index_reads.clear()
    key = await recap._scan_key("overview", svc, summaries, NOW)
    assert key is not None
    assert len(hops) == 1
    assert index_reads == []


@pytest.mark.asyncio
async def test_a_scan_key_is_what_a_check_per_room_gives(svc):
    summaries = await mi.list_members(svc)
    key = await recap._scan_key("overview", svc, summaries, NOW, 2026, "x")
    assert key == await key_by_room(svc, summaries, NOW, 2026, "x")


@pytest.mark.asyncio
async def test_new_data_in_one_room_builds_that_room_and_changes_the_key(
    svc, index_reads
):
    summaries = await mi.list_members(svc)
    before = await recap._scan_key("overview", svc, summaries, NOW)
    group, member = ROOMS[1]
    rewrite(
        svc,
        group,
        member,
        [
            msg(11, "2026-11-02T03:00:00Z", content="おはよう"),
            msg(12, "2026-11-09T03:00:00Z", content="こんばんは、今日もありがとう"),
        ],
    )
    index_reads.clear()
    with capture_logs() as logs:
        after = await recap._scan_key("overview", svc, summaries, NOW)
    assert after is not None and after != before
    assert index_reads == [member]  # only the room that changed
    assert [e["event"] for e in logs if e["event"] == "memory_index_built"] == [
        "memory_index_built"
    ]
    assert after == await key_by_room(svc, summaries, NOW)


@pytest.mark.asyncio
async def test_a_room_whose_index_cannot_be_built_gives_no_key(svc):
    summaries = await mi.list_members(svc)
    group, member = ROOMS[2]
    (svc / "messages" / group / member / "messages.json").write_text(
        "{", encoding="utf-8"
    )
    assert await recap._scan_key("overview", svc, summaries, NOW) is None


@pytest.mark.asyncio
async def test_an_overview_hit_costs_the_same_hops_for_any_number_of_rooms(
    svc, two_rooms, hops, index_reads
):
    async def overview(sdir):
        return await recap.members_overview_checked(SERVICE, sdir, 2026, now=NOW)

    first, whole = await overview(svc)
    assert whole
    index_reads.clear()
    with capture_logs() as logs:
        again, _ = await overview(svc)
    assert [e["outcome"] for e in logs if e["event"] == "recap.overview_cache"] == [
        "hit"
    ]
    assert again == first
    assert index_reads == []
    four = await hit_hops(hops, lambda: overview(svc))
    assert four == await hit_hops(hops, lambda: overview(two_rooms))


# --- the memoir list's hashes -------------------------------------------------------


@pytest.mark.asyncio
async def test_the_hashes_of_a_list_cost_three_hops(svc, hops, index_reads):
    summaries = await mi.list_members(svc)
    lapsed = await binder.read_lapsed(svc)
    await binder.binder_hashes(svc, summaries, now=NOW, lapsed=lapsed)
    hops.clear()
    index_reads.clear()
    hashes = await binder.binder_hashes(svc, summaries, now=NOW, lapsed=lapsed)
    assert len(hashes) == len(ROOMS)
    assert len(hops) == 3
    assert index_reads == []


@pytest.mark.asyncio
async def test_the_hashes_of_a_list_are_each_persons_binder_hash(svc):
    summaries = await mi.list_members(svc)
    lapsed = await binder.read_lapsed(svc)
    together = await binder.binder_hashes(svc, summaries, now=NOW, lapsed=lapsed)
    alone = [
        await binder.binder_hash(svc, s, now=NOW, lapsed=lapsed) for s in summaries
    ]
    assert together == alone
    assert await binder.binder_hashes(svc, [], now=NOW, lapsed=lapsed) == []


@pytest.mark.asyncio
async def test_a_binder_hash_is_the_hash_of_its_parts(svc):
    group, member = ROOMS[0]
    (svc / "messages" / group / member / "letters.json").write_text(
        "[]", encoding="utf-8"
    )
    write_side_inputs(
        svc,
        birthdays={"雲井つばさ": "2003-05-06"},
        sub_starts={"34": "2024-01-02", "41": "2025-03-04"},
    )
    summaries = await mi.list_members(svc)
    assert {s.birthday for s in summaries} == {None, "2003-05-06"}
    assert {s.subscription_start for s in summaries} >= {"2024-01-02", "2025-03-04"}
    lapsed = frozenset({"41"})
    spelled = [await binder_hash_by_parts(svc, s, NOW, lapsed) for s in summaries]
    assert len(set(spelled)) == len(summaries)
    assert await binder.binder_hashes(svc, summaries, now=NOW, lapsed=lapsed) == spelled
    alone = [
        await binder.binder_hash(svc, s, now=NOW, lapsed=lapsed) for s in summaries
    ]
    assert alone == spelled


@pytest.mark.asyncio
async def test_a_persons_hash_changes_with_her_letters_only(svc):
    summaries = await mi.list_members(svc)
    lapsed = await binder.read_lapsed(svc)
    before = await binder.binder_hashes(svc, summaries, now=NOW, lapsed=lapsed)
    group, member = ROOMS[0]
    (svc / "messages" / group / member / "letters.json").write_text(
        "[]", encoding="utf-8"
    )
    after = await binder.binder_hashes(svc, summaries, now=NOW, lapsed=lapsed)
    changed = [s.name_norm for s, a, b in zip(summaries, before, after) if a != b]
    assert changed == ["空野ひかり"]


@pytest.mark.asyncio
async def test_a_memoir_list_hit_costs_the_same_hops_for_any_number_of_people(
    svc, two_rooms, hops, index_reads
):
    async def members(sdir):
        return await memoir.list_memoir_members(SERVICE, sdir, now=NOW)

    first = await members(svc)
    assert len(first["members"]) == len(ROOMS)
    index_reads.clear()
    with capture_logs() as logs:
        again = await members(svc)
    hit = [e for e in logs if e["event"] == "memories_view_cache"]
    assert [(e["view"], e["outcome"]) for e in hit] == [("memoir_members", "hit")]
    assert again == first
    assert index_reads == []
    four = await hit_hops(hops, lambda: members(svc))
    assert four == await hit_hops(hops, lambda: members(two_rooms))
