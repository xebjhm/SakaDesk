"""The background preparation of the season's year recap (design 2026-12-23 §1, §2, §5).

``backend/services/memories/recap_prep.py``. The pass's steps are fakes here
(the shelf, the overview, the member builds, the poster), except in the
archive tests at the end, which run the real builders on a synthetic archive.
Member names and folders are made up; time is frozen through ``_now``.
"""

from __future__ import annotations

import asyncio
import gc
import warnings
from datetime import date, datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
import pytest_asyncio
import time_machine
from structlog.testing import capture_logs

from backend.services import app_state
from backend.services.memories import index as mi
from backend.services.memories import people, recap, recap_personal, recap_prep
from backend.services.memories.recap import PrepOutcome
from backend.services.memories.selection import JST

SERVICE = "hinatazaka46"
OTHER_SERVICE = "sakurazaka46"
DEC = datetime(2026, 12, 10, 3, 0, tzinfo=timezone.utc)  # Dec 10 12:00 JST
JUL = datetime(2026, 7, 5, 3, 0, tzinfo=timezone.utc)

STORED = PrepOutcome("stored", "miss", {})
HIT = PrepOutcome("stored", "hit", {})
PENDING = PrepOutcome("faces_pending", "faces_partial", {})
FAILED = PrepOutcome("failed_read", "texts_unreadable", None)
FACES_FAILED = PrepOutcome("served_unstored", "faces_failed", {})
UNCACHEABLE = PrepOutcome("served_unstored", "uncacheable", {})
SHORT = PrepOutcome("not_eligible", "short", {})


def jst(y, mo, d, h=12, mi_=0):
    return datetime(y, mo, d, h, mi_, tzinfo=JST).astimezone(timezone.utc)


class World:
    """The fakes' state: what each step answers and what was called."""

    def __init__(self, tmp_path: Path) -> None:
        self.tmp_path = tmp_path
        self.now = DEC
        self.years: list[int] = [2025, 2026]
        self.years_whole = True
        self.members = [
            {"member_path": "x/A", "member_id": "A", "tier": "full"},
            {"member_path": "x/B", "member_id": "B", "tier": "standard"},
            {"member_path": "x/C", "member_id": "C", "tier": "short"},
        ]
        self.overview_whole = True
        self.poster_whole = True
        self.poster_offered = True
        self.outcomes: dict[str, list[PrepOutcome]] = {}
        self.stored: set[str] = set()
        self.builds: list[str] = []  # member builds that were not a cache hit
        self.calls: list[Any] = []
        self.busy_at: dict[int, str] = {}  # checkpoint number -> busy reason
        self.checks = 0
        self.worker_jobs: dict[str, int] = {}
        self.face_rows = 0  # the face worker's stored-row count
        self.gate: asyncio.Event | None = None  # held at member A when set
        self.entered: asyncio.Event = asyncio.Event()
        self.raise_for: set[str] = set()
        self.gate_service = SERVICE

    def busy(self) -> str | None:
        n = self.checks
        self.checks += 1
        return self.busy_at.get(n)


@pytest.fixture
def world(tmp_path, monkeypatch):
    recap_prep._reset_for_tests()
    w = World(tmp_path)
    for s in (SERVICE, OTHER_SERVICE):
        (tmp_path / s).mkdir()

    async def years(sdd, *, now):
        w.calls.append("years")
        return list(w.years), w.years_whole

    async def listed(sdd):
        w.calls.append("listing")
        return [SimpleNamespace(member_ids=[r["member_id"]]) for r in w.members], True

    async def overview(service, sdd, year, *, now, states=None, subs=None, listing):
        w.calls.append("overview")
        return {"year": year, "members": list(w.members)}, w.overview_whole

    def resolve(sdd, member_path, summaries):
        mid = member_path.split("/")[-1]
        return SimpleNamespace(member_ids=[mid], member_dirs=[mid], name_norm=mid)

    async def build(service, sdd, summary, year, *, now):
        mid = summary.member_ids[0]
        w.calls.append(("member", mid))
        if w.gate is not None and mid == "A" and service == w.gate_service:
            w.entered.set()
            await w.gate.wait()
        if mid in w.raise_for:
            raise ValueError("invented")
        queue = w.outcomes.get(mid)
        if queue:
            out = queue.pop(0)
        elif (service, mid) in w.stored:
            return HIT
        else:
            out = STORED
        w.builds.append(mid)
        if out.code == "stored":
            w.stored.add((service, mid))
        return out

    async def poster(service, sdd, year, *, now):
        w.calls.append("poster")
        return {"offered": w.poster_offered}, w.poster_whole

    monkeypatch.setattr(recap_prep, "_now", lambda: w.now)
    monkeypatch.setattr(recap_prep, "_is_busy", w.busy)
    monkeypatch.setattr(
        recap_prep,
        "_worker_jobs",
        lambda service_dir: w.worker_jobs.get(service_dir, 0),
    )
    monkeypatch.setattr(recap_prep, "_faces_stored", lambda: w.face_rows)
    monkeypatch.setattr(people, "service_data_dir", lambda s, base=None: tmp_path / s)
    monkeypatch.setattr(mi, "list_members_checked", listed)
    monkeypatch.setattr(people, "person_in_listing", resolve)
    monkeypatch.setattr(recap, "recap_years_checked", years)
    monkeypatch.setattr(recap, "members_overview_checked", overview)
    monkeypatch.setattr(recap, "prep_member_recap", build)
    monkeypatch.setattr(recap_personal, "personal_poster_checked", poster)
    yield w
    recap_prep._reset_for_tests()


def events(logs, name):
    return [e for e in logs if e["event"] == name]


def sdir(w, service=SERVICE) -> str:
    return str(w.tmp_path / service)


# --- the season --------------------------------------------------------------


@pytest.mark.parametrize(
    ("day", "year"),
    [
        (date(2026, 11, 23), None),
        (date(2026, 11, 24), None),  # the feed's head start only
        (date(2026, 11, 30), None),
        (date(2026, 12, 1), 2026),
        (date(2026, 12, 31), 2026),
        (date(2027, 1, 1), 2026),
        (date(2027, 1, 31), 2026),
        (date(2027, 2, 1), None),
    ],
)
def test_the_pass_season_is_december_and_january(day, year):
    assert recap_prep.prep_season_year(day) == year


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "when",
    [
        jst(2026, 11, 23),
        jst(2026, 11, 24),
        jst(2026, 11, 30, 23, 59),
        jst(2027, 2, 1, 0, 0),
    ],
)
async def test_out_of_season_nothing_is_built(world, when):
    world.now = when
    with capture_logs() as logs:
        assert await recap_prep.run_pass(SERVICE) is False
    assert world.calls == []
    assert events(logs, "prep.skip") == [
        {
            "event": "prep.skip",
            "service": SERVICE,
            "reason": "out_of_season",
            "log_level": "info",
        }
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("when", "year"),
    [(jst(2026, 12, 1, 0, 0), 2026), (jst(2027, 1, 31, 23, 59), 2026)],
)
async def test_the_season_edges_prepare_the_season_year(world, when, year):
    world.now = when
    assert await recap_prep.run_pass(SERVICE) is True
    assert recap_prep.prepared(SERVICE, year, now=when)


# --- the pass ----------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_pass_runs_shelf_overview_members_poster_in_order(world):
    with capture_logs() as logs:
        assert await recap_prep.run_pass(SERVICE) is True
    # Only the recap tiers are built, one at a time, through the background mode.
    assert world.calls == [
        "years",
        "listing",
        "overview",
        ("member", "A"),
        ("member", "B"),
        "poster",
    ]
    assert [e["reason"] for e in events(logs, "prep.member_built")] == ["miss", "miss"]
    (done,) = events(logs, "prep.done")
    assert isinstance(done.pop("elapsed_ms"), int)
    assert done == {
        "event": "prep.done",
        "service": SERVICE,
        "year": 2026,
        "members": 2,
        "built": 2,
        "current": 0,
        "waiting": 0,
        "failed": 0,
        "prepared": True,
        "log_level": "info",
    }
    assert recap_prep.prepared(SERVICE, 2026)


@pytest.mark.asyncio
async def test_members_are_built_one_at_a_time(world, monkeypatch):
    running = 0
    peak = 0

    async def build(service, sdd, summary, year, *, now):
        nonlocal running, peak
        running += 1
        peak = max(peak, running)
        await asyncio.sleep(0)
        running -= 1
        return STORED

    monkeypatch.setattr(recap, "prep_member_recap", build)
    await recap_prep.run_pass(SERVICE)
    assert peak == 1


@pytest.mark.asyncio
async def test_a_year_not_on_the_shelf_stops_quietly(world):
    world.years = [2025]
    with capture_logs() as logs:
        assert await recap_prep.run_pass(SERVICE) is False
    assert world.calls == ["years"]
    assert [e["reason"] for e in events(logs, "prep.skip")] == ["year_not_on_shelf"]
    assert not recap_prep.prepared(SERVICE, 2026)


@pytest.mark.asyncio
async def test_a_service_without_an_archive_is_skipped(world):
    (world.tmp_path / SERVICE).rmdir()
    with capture_logs() as logs:
        assert await recap_prep.run_pass(SERVICE) is False
    assert world.calls == []
    assert [e["reason"] for e in events(logs, "prep.skip")] == ["no_archive"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("checkpoint", "calls"),
    [
        (0, []),
        (1, ["years"]),
        (2, ["years", "listing", "overview"]),
        (3, ["years", "listing", "overview", ("member", "A")]),
        (4, ["years", "listing", "overview", ("member", "A"), ("member", "B")]),
    ],
)
async def test_busy_at_each_checkpoint_stops_and_the_next_pass_resumes(
    world, checkpoint, calls
):
    world.busy_at = {checkpoint: "sync"}
    with capture_logs() as logs:
        assert await recap_prep.run_pass(SERVICE) is False
    assert world.calls == calls
    (y,) = events(logs, "prep.yield")
    assert y["reason"] == "sync" and y["service"] == SERVICE
    assert not events(logs, "prep.done")
    assert not recap_prep.prepared(SERVICE, 2026)
    built_before = list(world.builds)
    world.calls.clear()
    with capture_logs() as logs:
        assert await recap_prep.run_pass(SERVICE) is True
    # Members stored by the stopped pass cost a cache hit, not a build, and
    # write no line of their own (counted in prep.done's ``current``).
    assert world.builds == built_before + [
        m for m in ("A", "B") if m not in built_before
    ]
    reasons = {e["member_id"]: e["reason"] for e in events(logs, "prep.member_built")}
    assert reasons == {m: "miss" for m in "AB" if m not in built_before}
    (done,) = events(logs, "prep.done")
    assert (done["built"], done["current"]) == (2, len(built_before))


@pytest.mark.asyncio
async def test_the_face_workers_own_budget_never_stops_the_pass(world):
    world.busy_at = {0: "budget_full", 2: "budget_full"}
    assert await recap_prep.run_pass(SERVICE) is True


@pytest.mark.asyncio
async def test_a_busy_check_that_raises_counts_as_not_busy(world, monkeypatch):
    def boom():
        raise RuntimeError("invented")

    monkeypatch.setattr(recap_prep, "_is_busy", boom)
    with capture_logs() as logs:
        assert await recap_prep.run_pass(SERVICE) is True
    assert {
        "event": "prep.busy_check_failed",
        "error_type": "RuntimeError",
        "log_level": "warning",
    } in logs


@pytest.mark.asyncio
async def test_one_member_that_raises_never_stops_the_others(world):
    world.raise_for = {"A"}
    with capture_logs() as logs:
        assert await recap_prep.run_pass(SERVICE) is False
    assert ("member", "B") in world.calls and "poster" in world.calls
    (f,) = events(logs, "prep.member_failed")
    assert f["reason"] == "build_error" and f["error_type"] == "ValueError"
    assert not recap_prep.prepared(SERVICE, 2026)


@pytest.mark.asyncio
async def test_a_member_the_listing_misses_is_a_failed_member(world, monkeypatch):
    """Resolved from the pass's whole listing: a lookup that raises, and a
    member the listing does not hold, are failed members."""
    from backend.services.archive_urls import ArchiveReadError

    def resolve(sdd, member_path, summaries):
        if member_path.endswith("A"):
            raise ArchiveReadError("outside")
        if member_path.endswith("B"):
            return None
        raise AssertionError(member_path)

    monkeypatch.setattr(people, "person_in_listing", resolve)
    with capture_logs() as logs:
        assert await recap_prep.run_pass(SERVICE) is False
    failed = events(logs, "prep.member_failed")
    assert [e["reason"] for e in failed] == ["resolve_error", "member_not_found"]
    assert failed[0]["error_type"] == "ArchiveReadError"


# --- "prepared" ----------------------------------------------------------------


@pytest.mark.asyncio
async def test_prepared_after_a_clean_pass_and_not_after_a_failed_read(world):
    world.outcomes = {"B": [FAILED]}
    with capture_logs() as logs:
        assert await recap_prep.run_pass(SERVICE) is False
    (f,) = events(logs, "prep.member_failed")
    assert f["reason"] == "texts_unreadable" and f["member_id"] == "B"
    assert not recap_prep.prepared(SERVICE, 2026)
    assert await recap_prep.run_pass(SERVICE) is True  # the read heals
    assert recap_prep.prepared(SERVICE, 2026)


@pytest.mark.asyncio
async def test_faces_pending_waits_while_the_worker_has_jobs(world):
    world.outcomes = {"A": [PENDING]}
    world.worker_jobs[sdir(world)] = 3
    with capture_logs() as logs:
        assert await recap_prep.run_pass(SERVICE) is False
    (wait,) = events(logs, "prep.member_wait")
    assert wait["reason"] == "faces_pending" and wait["member_id"] == "A"
    (done,) = events(logs, "prep.done")
    assert done["waiting"] == 1 and done["prepared"] is False
    assert not recap_prep.prepared(SERVICE, 2026)
    # The worker ran out of jobs for the service: she counts as built.
    world.worker_jobs[sdir(world)] = 0
    assert recap_prep.prepared(SERVICE, 2026)


@pytest.mark.asyncio
async def test_faces_pending_with_no_jobs_left_is_prepared(world):
    world.outcomes = {"A": [PENDING]}
    world.worker_jobs[sdir(world, OTHER_SERVICE)] = 5  # another service's jobs
    assert await recap_prep.run_pass(SERVICE) is True
    assert recap_prep.prepared(SERVICE, 2026)


@pytest.mark.asyncio
async def test_a_face_step_that_failed_for_good_counts_as_built(world):
    world.outcomes = {"A": [FACES_FAILED], "B": [SHORT]}
    with capture_logs() as logs:
        assert await recap_prep.run_pass(SERVICE) is True
    assert [e["reason"] for e in events(logs, "prep.member_built")] == [
        "faces_failed",
        "short",
    ]


@pytest.mark.asyncio
async def test_a_row_that_was_not_stored_is_not_prepared(world):
    world.outcomes = {"A": [UNCACHEABLE]}
    with capture_logs() as logs:
        assert await recap_prep.run_pass(SERVICE) is False
    assert [e["reason"] for e in events(logs, "prep.member_failed")] == ["uncacheable"]


@pytest.mark.asyncio
async def test_an_overview_or_poster_not_whole_is_not_prepared(world):
    world.overview_whole = False
    with capture_logs() as logs:
        assert await recap_prep.run_pass(SERVICE) is False
    assert world.calls == ["years", "listing", "overview"]
    assert [e["reason"] for e in events(logs, "prep.skip")] == ["overview_incomplete"]
    world.overview_whole = True
    world.poster_whole = False
    assert await recap_prep.run_pass(SERVICE) is False
    assert not recap_prep.prepared(SERVICE, 2026)
    world.poster_whole = True
    world.poster_offered = False  # whole, and legitimately absent
    assert await recap_prep.run_pass(SERVICE) is True


@pytest.mark.asyncio
async def test_a_shelf_not_whole_is_not_prepared(world):
    world.years_whole = False
    with capture_logs() as logs:
        assert await recap_prep.run_pass(SERVICE) is False
    assert world.calls == ["years"]
    assert [e["reason"] for e in events(logs, "prep.skip")] == ["years_incomplete"]


@pytest.mark.asyncio
async def test_prepared_is_per_jst_day_and_per_service(world):
    world.now = jst(2026, 12, 10, 23, 59)
    assert await recap_prep.run_pass(SERVICE) is True
    assert recap_prep.prepared(SERVICE, 2026, now=jst(2026, 12, 10, 23, 59))
    assert not recap_prep.prepared(OTHER_SERVICE, 2026, now=world.now)
    assert not recap_prep.prepared(SERVICE, 2025, now=world.now)
    midnight = jst(2026, 12, 11, 0, 0)
    assert not recap_prep.prepared(SERVICE, 2026, now=midnight)
    world.now = midnight
    assert await recap_prep.run_pass(SERVICE) is True
    assert recap_prep.prepared(SERVICE, 2026, now=midnight)


@pytest.mark.asyncio
async def test_prepared_reads_the_clock_when_no_now_is_given(world):
    world.now = jst(2026, 12, 10, 23, 59)
    await recap_prep.run_pass(SERVICE)
    assert recap_prep.prepared(SERVICE, 2026)
    world.now = jst(2026, 12, 11, 0, 0)
    assert not recap_prep.prepared(SERVICE, 2026)


def test_prepared_is_false_for_an_unknown_service():
    recap_prep._reset_for_tests()
    assert recap_prep.prepared("nope", 2026, now=DEC) is False


@pytest.mark.asyncio
async def test_a_stopped_pass_keeps_the_days_earlier_answer(world):
    assert await recap_prep.run_pass(SERVICE) is True
    world.checks = 0
    world.busy_at = {2: "foreground"}
    assert await recap_prep.run_pass(SERVICE) is False
    # The stopped pass did not end: the day's last pass that ended still holds.
    assert recap_prep.prepared(SERVICE, 2026)


# --- on_prepared -------------------------------------------------------------------


@pytest.mark.asyncio
async def test_on_prepared_fires_once_per_pass_that_ends_prepared(world):
    seen: list[tuple[str, int]] = []
    remove = recap_prep.on_prepared(lambda s, y: seen.append((s, y)))
    await recap_prep.run_pass(SERVICE)
    assert seen == [(SERVICE, 2026)]
    world.outcomes = {"A": [FAILED]}
    await recap_prep.run_pass(SERVICE)
    assert seen == [(SERVICE, 2026)]
    await recap_prep.run_pass(SERVICE)
    assert seen == [(SERVICE, 2026), (SERVICE, 2026)]
    remove()
    await recap_prep.run_pass(SERVICE)
    assert len(seen) == 2


@pytest.mark.asyncio
async def test_a_listener_that_raises_never_fails_the_pass(world):
    seen: list[str] = []

    def boom(s, y):
        raise RuntimeError("invented")

    recap_prep.on_prepared(boom)
    recap_prep.on_prepared(lambda s, y: seen.append(s))
    with capture_logs() as logs:
        assert await recap_prep.run_pass(SERVICE) is True
    assert seen == [SERVICE]
    assert {
        "event": "prep.listener_failed",
        "service": SERVICE,
        "error_type": "RuntimeError",
        "log_level": "warning",
    } in logs


# --- requests ----------------------------------------------------------------------


@pytest_asyncio.fixture
async def started(world, monkeypatch):
    """The service started, its wakes held (the start-up sleep never ends)."""
    forever = asyncio.Event()

    async def sleep(seconds):
        await forever.wait()

    monkeypatch.setattr(recap_prep, "_sleep", sleep)
    recap_prep.start([SERVICE, OTHER_SERVICE])
    yield world
    await recap_prep.stop()


async def settle():
    for _ in range(20):
        await asyncio.sleep(0)
    await asyncio.gather(*list(recap_prep._tasks), return_exceptions=True)


@pytest.mark.asyncio
async def test_requests_during_a_pass_give_exactly_one_more_pass(started):
    w = started
    w.gate = asyncio.Event()
    with capture_logs() as logs:
        recap_prep.request_safely(SERVICE, source="sync")
        await asyncio.wait_for(w.entered.wait(), 5)
        for source in ("sync", "faces_drained", "midnight"):
            recap_prep.request_safely(SERVICE, source=source)
        w.gate.set()
        await settle()
    assert w.calls.count("years") == 2
    wakes = events(logs, "prep.wake")
    assert [(e["source"], e["outcome"]) for e in wakes] == [
        ("sync", "scheduled"),
        ("sync", "coalesced"),
        ("faces_drained", "coalesced"),
        ("midnight", "coalesced"),
    ]
    assert len(events(logs, "prep.done")) == 2


@pytest.mark.asyncio
async def test_a_stopped_pass_is_owed_to_the_next_wake_of_any_service(started):
    w = started
    w.busy_at = {0: "sync"}
    recap_prep.request_safely(SERVICE, source="sync")
    await settle()
    assert not recap_prep.prepared(SERVICE, 2026)
    with capture_logs() as logs:
        recap_prep.request_safely(OTHER_SERVICE, source="sync")
        await settle()
    assert recap_prep.prepared(SERVICE, 2026)
    assert recap_prep.prepared(OTHER_SERVICE, 2026)
    assert {
        "event": "prep.wake",
        "service": SERVICE,
        "source": "owed",
        "outcome": "scheduled",
        "log_level": "info",
    } in logs


def test_a_request_before_the_start_does_nothing(world):
    with capture_logs() as logs:
        recap_prep.request_safely(SERVICE, source="sync")
    assert world.calls == []
    assert [e["reason"] for e in events(logs, "prep.skip")] == ["not_started"]


@pytest.mark.asyncio
async def test_a_request_that_cannot_be_scheduled_never_raises(started, monkeypatch):
    def boom(coro, *, name):
        coro.close()
        raise RuntimeError("no loop")

    monkeypatch.setattr(recap_prep, "track_background_task", boom)
    with capture_logs() as logs:
        recap_prep.request_safely(SERVICE, source="sync")
    assert {
        "event": "prep.failed",
        "stage": "request",
        "service": SERVICE,
        "error_type": "RuntimeError",
        "log_level": "warning",
    } in logs
    assert SERVICE not in recap_prep._running  # the next request can run


@pytest.mark.asyncio
async def test_a_pass_that_raises_is_contained(started, monkeypatch):
    async def boom(sdd, *, now):
        raise OSError("invented")

    monkeypatch.setattr(recap, "recap_years_checked", boom)
    with capture_logs() as logs:
        recap_prep.request_safely(SERVICE, source="sync")
        await settle()
    assert {
        "event": "prep.failed",
        "stage": "pass",
        "service": SERVICE,
        "error_type": "OSError",
        "log_level": "warning",
    } in logs
    assert SERVICE not in recap_prep._running


@pytest.mark.asyncio
async def test_shutdown_during_a_pass_ends_it_without_a_half_result(started):
    w = started
    w.gate = asyncio.Event()  # member A never finishes
    recap_prep.request_safely(SERVICE, source="sync")
    await asyncio.wait_for(w.entered.wait(), 5)
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        with capture_logs() as logs:
            await recap_prep.stop()
        gc.collect()
    assert not recap_prep._tasks
    assert "poster" not in w.calls
    assert not events(logs, "prep.done")
    assert not recap_prep.prepared(SERVICE, 2026)
    assert not [c for c in caught if "destroyed" in str(c.message)]
    # Stopped: later requests do nothing.
    with capture_logs() as logs:
        recap_prep.request_safely(SERVICE, source="sync")
    assert [e["reason"] for e in events(logs, "prep.skip")] == ["not_started"]


# --- archive tests: the real builders ------------------------------------------

WHEN = datetime(2026, 12, 10, 12, 0, tzinfo=JST)


@pytest.fixture
def archive(tmp_path, monkeypatch):
    from backend.tests import test_memories_recap as tr

    recap_prep._reset_for_tests()
    mi.set_db_path(tmp_path / "idx.db")
    app_state.set_db_path(tmp_path / "app.db")
    app_state.init_db()
    svc = tmp_path / tr.SVC_NAME
    svc.mkdir()
    tr.write_room(svc, tr.HIKARI, tr.full_rows())
    tr.write_images(svc, tr.HIKARI, tr.IMAGE_SIZES)
    tr.write_subs(svc, {"34": "2024-07-24"})
    tr._no_oshi(monkeypatch)
    monkeypatch.setattr(people, "service_data_dir", lambda s, base=None: svc)
    monkeypatch.setattr(recap_prep, "_is_busy", lambda: None)
    monkeypatch.setattr(recap_prep, "_worker_jobs", lambda service_dir: 0)
    monkeypatch.setattr(recap_prep, "_now", lambda: WHEN.astimezone(timezone.utc))
    yield svc
    recap_prep._reset_for_tests()


@pytest.mark.asyncio
async def test_the_pass_stores_the_row_the_page_reads(archive):
    from backend.tests import test_memories_recap as tr

    with time_machine.travel(WHEN, tick=False):
        with capture_logs() as logs:
            assert await recap_prep.run_pass(SERVICE) is True
    builds = events(logs, "recap.prep_build")
    assert [(e["outcome"], e["reason"]) for e in builds] == [("stored", "miss")]
    (done,) = events(logs, "prep.done")
    assert (done["members"], done["built"], done["prepared"]) == (1, 1, True)
    # The page's call is now a cache hit on that row.
    with capture_logs() as logs:
        await tr.build(archive, "空野ひかり", WHEN)
    assert [e["outcome"] for e in events(logs, "recap.cache")] == ["hit"]
    # The next pass costs a cache hit, not a build.
    with time_machine.travel(WHEN, tick=False):
        with capture_logs() as logs:
            assert await recap_prep.run_pass(SERVICE) is True
    assert [e["reason"] for e in events(logs, "recap.prep_build")] == ["hit"]


@pytest.mark.asyncio
async def test_a_failed_read_in_the_archive_is_not_prepared(archive, monkeypatch):
    from backend.services.memories import facts as mf

    real_facts = mf.get_person_facts
    real_build = recap.prep_member_recap
    armed = {"on": True, "member": False}

    async def flaky(*a, health=None, **kw):
        out = await real_facts(*a, health=health, **kw)
        if armed["on"] and armed["member"] and health is not None:
            health.note(mf.FACTS_READ_FAILED)
        return out

    async def build(*a, **kw):
        armed["member"] = True
        try:
            return await real_build(*a, **kw)
        finally:
            armed["member"] = False

    monkeypatch.setattr(mf, "get_person_facts", flaky)
    monkeypatch.setattr(recap, "prep_member_recap", build)
    with time_machine.travel(WHEN, tick=False):
        with capture_logs() as logs:
            assert await recap_prep.run_pass(SERVICE) is False
    (f,) = events(logs, "prep.member_failed")
    assert f["reason"] == mf.FACTS_READ_FAILED
    assert not recap_prep.prepared(SERVICE, 2026)
    armed["on"] = False
    with time_machine.travel(WHEN, tick=False):
        assert await recap_prep.run_pass(SERVICE) is True
    assert recap_prep.prepared(SERVICE, 2026)


# --- wakes -------------------------------------------------------------------------


class Sleeps:
    """``recap_prep._sleep``: each call runs the next step, then the last one holds."""

    def __init__(self, steps):
        self.steps = list(steps)
        self.waits: list[float] = []
        self.held = asyncio.Event()

    async def __call__(self, seconds):
        self.waits.append(seconds)
        if self.steps:
            self.steps.pop(0)()
            return
        self.held.set()
        await asyncio.Event().wait()


@pytest_asyncio.fixture
async def wakes(world, monkeypatch):
    passes: list[str] = []
    asked: list[str] = []

    async def fake_pass(service):
        passes.append(service)
        return True

    async def oshi_services():
        return [OTHER_SERVICE]

    from backend.services.memories.faces import feed

    monkeypatch.setattr(recap_prep, "run_pass", fake_pass)
    monkeypatch.setattr(recap_prep, "_oshi_services", oshi_services)
    monkeypatch.setattr(feed, "request_service_safely", asked.append)
    yield SimpleNamespace(world=world, passes=passes, asked=asked)
    await recap_prep.stop()


@pytest.mark.asyncio
async def test_startup_wakes_every_service_oshi_first_after_its_delay(
    wakes, monkeypatch
):
    sleeps = Sleeps([lambda: None])
    monkeypatch.setattr(recap_prep, "_sleep", sleeps)
    with capture_logs() as logs:
        recap_prep.start([SERVICE, OTHER_SERVICE])
        await asyncio.wait_for(sleeps.held.wait(), 5)
    assert sleeps.waits[0] == recap_prep.STARTUP_DELAY_S == 90.0
    assert wakes.passes == [OTHER_SERVICE, SERVICE]
    assert [(e["service"], e["source"]) for e in events(logs, "prep.wake")] == [
        (OTHER_SERVICE, "startup"),
        (SERVICE, "startup"),
    ]
    assert wakes.asked == []  # the feed has its own start-up wake


@pytest.mark.asyncio
async def test_midnight_feeds_and_wakes_every_service_once_per_day(wakes, monkeypatch):
    w = wakes.world
    w.now = jst(2026, 12, 10, 23, 0)

    def at(when):
        def step():
            w.now = when

        return step

    sleeps = Sleeps(
        [lambda: None, at(jst(2026, 12, 10, 23, 30)), at(jst(2026, 12, 11, 0, 0))]
    )
    monkeypatch.setattr(recap_prep, "_sleep", sleeps)
    with capture_logs() as logs:
        recap_prep.start([SERVICE, OTHER_SERVICE])
        await asyncio.wait_for(sleeps.held.wait(), 5)
    # 60 min, then 30 min to midnight: never more than MAX_SLEEP_S at a time.
    assert sleeps.waits[1:3] == [recap_prep.MAX_SLEEP_S, recap_prep.MAX_SLEEP_S]
    assert sleeps.waits[3] == recap_prep.MAX_SLEEP_S  # a whole day ahead again
    assert wakes.passes == [OTHER_SERVICE, SERVICE, OTHER_SERVICE, SERVICE]
    assert wakes.asked == [OTHER_SERVICE, SERVICE]  # once, at midnight
    assert [e["source"] for e in events(logs, "prep.wake")] == [
        "startup",
        "startup",
        "midnight",
        "midnight",
    ]


def test_the_wait_ends_at_jst_midnight_and_is_bounded():
    assert recap_prep._until_midnight(jst(2026, 12, 10, 23, 59)) == 60.0
    assert recap_prep._until_midnight(jst(2026, 12, 10, 12, 0)) == 900.0
    late = datetime(2026, 12, 10, 23, 59, 59, 900000, tzinfo=JST)
    assert recap_prep._until_midnight(late.astimezone(timezone.utc)) == 1.0


@pytest.mark.asyncio
async def test_a_midnight_feed_that_cannot_be_imported_still_wakes(wakes, monkeypatch):
    import sys

    import backend.services.memories.faces as faces_pkg

    w = wakes.world
    w.now = jst(2026, 12, 10, 23, 59)
    monkeypatch.delattr(faces_pkg, "feed", raising=False)
    monkeypatch.setitem(sys.modules, "backend.services.memories.faces.feed", None)

    def midnight():
        w.now = jst(2026, 12, 11, 0, 0)

    sleeps = Sleeps([lambda: None, midnight])
    monkeypatch.setattr(recap_prep, "_sleep", sleeps)
    with capture_logs() as logs:
        recap_prep.start([SERVICE])
        await asyncio.wait_for(sleeps.held.wait(), 5)
    assert wakes.passes == [SERVICE, SERVICE]
    assert {
        "event": "prep.failed",
        "stage": "feed",
        "service": None,
        "error_type": "ModuleNotFoundError",
        "log_level": "warning",
    } in logs


@pytest.mark.asyncio
async def test_the_face_worker_running_dry_wakes_every_service(started):
    """I-2: the drained wake names no folder; every service in season gets a
    pass, one after another, sorted."""
    import threading

    from backend.services.memories.faces import worker as face_worker

    w = started
    assert face_worker._drained_listener is recap_prep._on_drained
    with capture_logs() as logs:
        t = threading.Thread(target=recap_prep._on_drained)
        t.start()
        t.join(5)
        assert await until(
            lambda: recap_prep.prepared(SERVICE, 2026)
            and recap_prep.prepared(OTHER_SERVICE, 2026)
        )
        await settle()
    assert w.calls.count("years") == 2
    wakes = [
        (e["service"], e["source"], e["outcome"]) for e in events(logs, "prep.wake")
    ]
    assert wakes == [
        (SERVICE, "faces_drained", "scheduled"),
        (OTHER_SERVICE, "faces_drained", "scheduled"),
    ]


@pytest.mark.asyncio
async def test_a_service_requested_after_the_start_joins_the_midnight_wake(
    wakes, monkeypatch
):
    """A group added while the app runs; its request comes out of season."""
    w = wakes.world
    w.now = jst(2026, 11, 30, 23, 59)

    def midnight():
        recap_prep.request_safely(OTHER_SERVICE, source="sync")
        recap_prep.request_safely(OTHER_SERVICE, source="sync")
        w.now = jst(2026, 12, 1, 0, 0)

    sleeps = Sleeps([lambda: None, midnight])
    monkeypatch.setattr(recap_prep, "_sleep", sleeps)
    recap_prep.start([SERVICE])
    await asyncio.wait_for(sleeps.held.wait(), 5)
    assert wakes.passes == [OTHER_SERVICE, SERVICE]  # once each, at midnight
    assert wakes.asked == [OTHER_SERVICE, SERVICE]
    assert recap_prep._services == [OTHER_SERVICE, SERVICE]  # the sync order


@pytest.mark.asyncio
async def test_a_service_requested_after_the_start_joins_the_drained_wake(
    world, monkeypatch
):
    monkeypatch.setattr(recap_prep, "_sleep", Sleeps([]))
    recap_prep.start([SERVICE])
    try:
        recap_prep.request_safely(OTHER_SERVICE, source="sync")
        await settle()
        with capture_logs() as logs:
            recap_prep._drained()
            await settle()
    finally:
        await recap_prep.stop()
    assert [
        (e["service"], e["source"], e["outcome"]) for e in events(logs, "prep.wake")
    ] == [
        (SERVICE, "faces_drained", "scheduled"),
        (OTHER_SERVICE, "faces_drained", "scheduled"),
    ]


@pytest.mark.asyncio
async def test_a_service_requested_before_the_start_joins_nothing(wakes, monkeypatch):
    w = wakes.world
    w.now = jst(2026, 12, 10, 23, 59)
    recap_prep.request_safely(OTHER_SERVICE, source="sync")
    assert recap_prep._services == []

    def midnight():
        w.now = jst(2026, 12, 11, 0, 0)

    sleeps = Sleeps([lambda: None, midnight])
    monkeypatch.setattr(recap_prep, "_sleep", sleeps)
    recap_prep.start([SERVICE])
    await asyncio.wait_for(sleeps.held.wait(), 5)
    assert wakes.passes == [SERVICE, SERVICE]  # at the start and at midnight
    assert wakes.asked == [SERVICE]


@pytest.mark.asyncio
async def test_the_worker_hook_never_raises(world, monkeypatch):
    from backend.services.memories.faces import worker as face_worker

    recap_prep._on_drained()  # not started: nothing
    recap_prep._drained()  # the hop landed after a stop: nothing
    loop = asyncio.new_event_loop()
    loop.close()
    monkeypatch.setattr(recap_prep, "_loop", loop)
    recap_prep._on_drained()  # a closed loop: nothing
    monkeypatch.setattr(recap_prep, "_loop", None)
    assert world.calls == []
    assert face_worker._drained_listener is None


@pytest.mark.asyncio
async def test_a_drained_run_that_cannot_start_leaves_the_services_owed(
    started, monkeypatch
):
    def boom(coro, *, name):
        coro.close()
        raise RuntimeError("no loop")

    monkeypatch.setattr(recap_prep, "track_background_task", boom)
    with capture_logs() as logs:
        recap_prep._drained()
    assert {
        "event": "prep.failed",
        "stage": "drained",
        "service": None,
        "error_type": "RuntimeError",
        "log_level": "warning",
    } in logs
    assert recap_prep._owed == {SERVICE, OTHER_SERVICE}
    assert not recap_prep._drained_due
    assert started.calls == []


@pytest.mark.asyncio
async def test_stop_clears_the_worker_hook(world, monkeypatch):
    from backend.services.memories.faces import worker as face_worker

    monkeypatch.setattr(recap_prep, "_sleep", Sleeps([]))
    recap_prep.start([SERVICE])
    assert face_worker._drained_listener is recap_prep._on_drained
    await recap_prep.stop()
    assert face_worker._drained_listener is None
    assert recap_prep._wake_task is None


# --- the app's lifespan --------------------------------------------------------------


@pytest.fixture
def lifespan_fakes(monkeypatch):
    from backend.services import auto_sync_scheduler, media_pregen, shutdown_state
    from backend.services.memories import notify_scheduler

    class Fake:
        def __init__(self, services):
            pass

        def start(self):
            pass

        async def stop(self):
            pass

    recap_prep._reset_for_tests()
    monkeypatch.setattr(auto_sync_scheduler, "AutoSyncScheduler", Fake)
    monkeypatch.setattr(notify_scheduler, "MemoriesNotifyScheduler", Fake)
    monkeypatch.setattr(media_pregen, "start", lambda services: None)

    async def no_face_worker(services):
        return None

    import backend.main as m

    monkeypatch.setattr(m, "_start_face_worker", no_face_worker)
    yield m
    shutdown_state.reset_for_tests()
    recap_prep._reset_for_tests()


def test_under_pytest_the_preparation_is_never_started(lifespan_fakes):
    from fastapi.testclient import TestClient

    with capture_logs() as logs:
        with TestClient(lifespan_fakes.app):
            assert recap_prep._loop is None
    assert {
        "event": "recap_prep_skipped",
        "reason": "env",
        "log_level": "info",
    } in logs


def test_started_with_the_app_and_stopped_before_the_writers(
    lifespan_fakes, monkeypatch
):
    from fastapi.testclient import TestClient

    from backend.services import auto_sync_scheduler

    m = lifespan_fakes
    monkeypatch.setattr(auto_sync_scheduler, "scheduler_allowed_in_env", lambda: True)
    order: list[str] = []
    real_stop = recap_prep.stop
    real_quiesce = m.quiesce_writers

    async def stop():
        order.append("prep_stop")
        await real_stop()

    async def quiesce():
        order.append("quiesce")
        await real_quiesce()

    monkeypatch.setattr(recap_prep, "stop", stop)
    monkeypatch.setattr(m, "quiesce_writers", quiesce)
    with TestClient(m.app):
        assert recap_prep._loop is not None
        assert recap_prep._wake_task is not None
    assert order == ["prep_stop", "quiesce"]
    assert recap_prep._loop is None and recap_prep._wake_task is None


# --- fix round 1: answers that new data makes stale ------------------------------


@pytest.mark.asyncio
async def test_a_sync_request_whose_pass_yields_leaves_prepared_false(started):
    """I-1: an answer of today never survives a request that follows new data."""
    w = started
    assert await recap_prep.run_pass(SERVICE) is True
    assert recap_prep.prepared(SERVICE, 2026)
    w.checks = 0
    w.busy_at = {0: "sync"}  # the sync's own pass stops at once
    with capture_logs() as logs:
        recap_prep.request_safely(SERVICE, source="sync")
        assert not recap_prep.prepared(SERVICE, 2026)  # dropped at the request
        await settle()
    assert not recap_prep.prepared(SERVICE, 2026)
    assert {
        "event": "prep.forget",
        "service": SERVICE,
        "reason": "sync",
        "answers": 1,
        "log_level": "info",
    } in logs
    assert events(logs, "prep.yield")


@pytest.mark.asyncio
async def test_a_faces_drained_request_drops_the_answer_too(started):
    w = started
    assert await recap_prep.run_pass(SERVICE) is True
    w.checks = 0
    w.busy_at = {0: "foreground"}
    recap_prep.request_safely(SERVICE, source="faces_drained")
    await settle()
    assert not recap_prep.prepared(SERVICE, 2026)


@pytest.mark.asyncio
@pytest.mark.parametrize("source", ["owed", "startup", "midnight"])
async def test_wakes_without_new_data_keep_the_answer(started, source):
    w = started
    assert await recap_prep.run_pass(SERVICE) is True
    w.checks = 0
    w.busy_at = {0: "foreground"}
    with capture_logs() as logs:
        recap_prep.request_safely(SERVICE, source=source)
        await settle()
    assert recap_prep.prepared(SERVICE, 2026)
    assert not events(logs, "prep.forget")


@pytest.mark.asyncio
async def test_a_sync_request_drops_only_its_own_service(started):
    w = started
    assert await recap_prep.run_pass(SERVICE) is True
    assert await recap_prep.run_pass(OTHER_SERVICE) is True
    w.checks = 0
    w.busy_at = {0: "sync"}
    recap_prep.request_safely(SERVICE, source="sync")
    await settle()
    assert not recap_prep.prepared(SERVICE, 2026)
    assert recap_prep.prepared(OTHER_SERVICE, 2026)


@pytest.mark.asyncio
async def test_a_pass_that_raises_leaves_prepared_false(started, monkeypatch):
    assert await recap_prep.run_pass(SERVICE) is True

    async def boom(sdd, *, now):
        raise OSError("invented")

    monkeypatch.setattr(recap, "recap_years_checked", boom)
    with capture_logs() as logs:
        recap_prep.request_safely(SERVICE, source="owed")  # no new data: kept so far
        await settle()
    assert not recap_prep.prepared(SERVICE, 2026)
    assert {
        "event": "prep.forget",
        "service": SERVICE,
        "reason": "pass_failed",
        "answers": 1,
        "log_level": "info",
    } in logs


@pytest.mark.asyncio
async def test_a_pass_that_read_before_new_data_records_nothing(started):
    """A sync request during a pass: that pass's answer is of older data."""
    w = started
    w.gate = asyncio.Event()
    with capture_logs() as logs:
        recap_prep.request_safely(SERVICE, source="midnight")
        await asyncio.wait_for(w.entered.wait(), 5)
        recap_prep.request_safely(SERVICE, source="sync")  # coalesced
        seen: list[bool] = []
        recap_prep.on_prepared(lambda s, y: seen.append(recap_prep.prepared(s, y)))
        w.gate.set()
        await settle()
    dones = events(logs, "prep.done")
    assert [d["prepared"] for d in dones] == [False, True]
    assert {
        "event": "prep.skip",
        "service": SERVICE,
        "reason": "data_changed",
        "log_level": "info",
    } in logs
    assert seen == [True]  # only the pass that read the new data told
    assert recap_prep.prepared(SERVICE, 2026)


# --- fix round 1: midnight --------------------------------------------------------


@pytest.mark.asyncio
async def test_a_pass_across_midnight_keeps_the_new_days_answers(started):
    """M-1: only answers older than the pass's day are dropped."""
    w = started
    w.now = jst(2026, 12, 31, 23, 59)
    w.gate = asyncio.Event()
    w.gate_service = SERVICE
    recap_prep.request_safely(SERVICE, source="midnight")
    await asyncio.wait_for(w.entered.wait(), 5)
    w.now = jst(2027, 1, 1, 0, 1)
    assert await recap_prep.run_pass(OTHER_SERVICE) is True
    w.gate.set()
    await settle()
    assert recap_prep.prepared(OTHER_SERVICE, 2026, now=jst(2027, 1, 1, 0, 2))
    assert recap_prep.prepared(SERVICE, 2026, now=jst(2026, 12, 31, 23, 59))
    # The next day's pass drops both older answers.
    w.now = jst(2027, 1, 2, 0, 1)
    assert await recap_prep.run_pass(OTHER_SERVICE) is True
    assert {k[2] for k in recap_prep._ended} == {date(2027, 1, 2)}


@pytest.mark.asyncio
async def test_startup_passes_across_midnight_still_get_the_midnight_wake(
    wakes, monkeypatch
):
    """M-2: the day is read before the start-up passes."""
    w = wakes.world
    w.now = jst(2026, 12, 10, 23, 58)

    async def slow_pass(service):
        wakes.passes.append(service)
        w.now = jst(2026, 12, 11, 0, 1)  # the start-up passes end after midnight
        return True

    monkeypatch.setattr(recap_prep, "run_pass", slow_pass)
    sleeps = Sleeps([lambda: None, lambda: None])
    monkeypatch.setattr(recap_prep, "_sleep", sleeps)
    with capture_logs() as logs:
        recap_prep.start([SERVICE, OTHER_SERVICE])
        await asyncio.wait_for(sleeps.held.wait(), 5)
    assert [e["source"] for e in events(logs, "prep.wake")] == [
        "startup",
        "startup",
        "midnight",
        "midnight",
    ]
    assert wakes.asked == [OTHER_SERVICE, SERVICE]


# --- fix round 1: quiet out of season ------------------------------------------------


@pytest.mark.asyncio
async def test_out_of_season_requests_are_quiet_and_start_nothing(started):
    """M-3: info once per service, then debug; no wake line, no task."""
    w = started
    w.now = JUL
    with capture_logs() as logs:
        for _ in range(3):
            recap_prep.request_safely(SERVICE, source="sync")
        recap_prep.request_safely(OTHER_SERVICE, source="sync")
    assert not recap_prep._tasks and not recap_prep._running
    assert not events(logs, "prep.wake")
    assert [(e["service"], e["log_level"]) for e in events(logs, "prep.skip")] == [
        (SERVICE, "info"),
        (SERVICE, "debug"),
        (SERVICE, "debug"),
        (OTHER_SERVICE, "info"),
    ]
    assert {e["reason"] for e in events(logs, "prep.skip")} == {"out_of_season"}
    assert w.calls == []


@pytest.mark.asyncio
async def test_out_of_season_midnight_wakes_are_quiet(wakes, monkeypatch):
    w = wakes.world
    w.now = jst(2026, 7, 5, 23, 59)

    def midnight():
        w.now = jst(2026, 7, 6, 0, 0)

    sleeps = Sleeps([lambda: None, midnight])
    monkeypatch.setattr(recap_prep, "_sleep", sleeps)
    with capture_logs() as logs:
        recap_prep.start([SERVICE])
        await asyncio.wait_for(sleeps.held.wait(), 5)
    assert wakes.passes == []
    assert not events(logs, "prep.wake")
    assert [e["log_level"] for e in events(logs, "prep.skip")] == ["info", "debug"]
    assert wakes.asked == [SERVICE]  # the feed decides its own season


# --- fix round 2: no answer while the service's data is being written -----------


@pytest.fixture
def no_refresh_marks():
    """No refresh or sync-writing mark before or after the test."""
    assert not mi.any_refresh_pending()
    yield
    mi._refreshers.clear()
    mi._sync_writers.clear()


@pytest.mark.asyncio
async def test_prepared_is_false_while_a_refresh_is_pending(world, no_refresh_marks):
    """I-2: from begin_refresh to end_refresh the answer is not given."""
    assert await recap_prep.run_pass(SERVICE) is True
    assert await recap_prep.run_pass(OTHER_SERVICE) is True
    svc_dir = Path(sdir(world))
    mi.begin_refresh(svc_dir)
    assert not recap_prep.prepared(SERVICE, 2026)
    assert recap_prep.prepared(OTHER_SERVICE, 2026)  # its own service only
    mi.end_refresh(svc_dir)
    assert recap_prep.prepared(SERVICE, 2026)  # no sync request came


@pytest.mark.asyncio
async def test_prepared_is_false_while_a_sync_writes(world, no_refresh_marks):
    assert await recap_prep.run_pass(SERVICE) is True
    with mi.sync_writing(Path(sdir(world))):
        assert not recap_prep.prepared(SERVICE, 2026)
    assert recap_prep.prepared(SERVICE, 2026)


@pytest.mark.asyncio
async def test_a_sync_request_during_the_refresh_keeps_it_false_after(
    started, no_refresh_marks
):
    w = started
    assert await recap_prep.run_pass(SERVICE) is True
    svc_dir = Path(sdir(w))
    mi.begin_refresh(svc_dir)
    w.checks = 0
    w.busy_at = {0: "refresh"}  # the sync's pass yields
    recap_prep.request_safely(SERVICE, source="sync")
    mi.end_refresh(svc_dir)
    await settle()
    assert not recap_prep.prepared(SERVICE, 2026)


# --- fix round 2: the pass under the listing states -------------------------------


@pytest.fixture
def listing(tmp_path, monkeypatch):
    """``<tmp>/out/日向坂46`` with two full rooms; the index outside ``out``;
    a true answer of today already given (so each test shows it is taken away)."""
    from backend.tests import test_memories_recap as tr

    recap_prep._reset_for_tests()
    mi.set_db_path(tmp_path / "idx.db")
    app_state.set_db_path(tmp_path / "app.db")
    app_state.init_db()
    svc = tmp_path / "out" / tr.SVC_NAME
    svc.mkdir(parents=True)
    tr.write_room(svc, tr.HIKARI, tr.full_rows())
    tr.write_room(svc, tr.SHIZUKU, tr.full_rows(tr.SHIZUKU))
    tr.write_subs(svc, {"34": "2024-07-24", "40": "2024-07-24"})
    tr._no_oshi(monkeypatch)
    monkeypatch.setattr(people, "service_data_dir", lambda s, base=None: svc)
    monkeypatch.setattr(recap_prep, "_is_busy", lambda: None)
    monkeypatch.setattr(recap_prep, "_worker_jobs", lambda service_dir: 0)
    monkeypatch.setattr(recap_prep, "_now", lambda: WHEN.astimezone(timezone.utc))
    recap_prep._ended[(SERVICE, 2026, WHEN.date())] = recap_prep._Ended(
        str(svc), True, 0, recap_prep._faces_stored()
    )
    assert recap_prep.prepared(SERVICE, 2026, now=WHEN.astimezone(timezone.utc))
    yield svc
    recap_prep._reset_for_tests()


async def contained_pass(logs_into: list) -> None:
    """One pass through the containment a wake uses (never raises)."""
    with time_machine.travel(WHEN, tick=False):
        with capture_logs() as logs:
            await recap_prep._pass_logged(SERVICE)
    logs_into.extend(logs)


def ended_as(logs) -> list[tuple[str, str]]:
    keep = ("prep.skip", "prep.forget", "prep.failed", "prep.done")
    return [
        (e["event"], str(e.get("reason", e.get("stage", e.get("prepared")))))
        for e in logs
        if e["event"] in keep
    ]


@pytest.mark.asyncio
async def test_an_archive_that_is_away_is_not_prepared(listing, monkeypatch):
    from backend.tests.memories_archive import unplug

    unplug(listing.parent, monkeypatch)
    logs: list = []
    await contained_pass(logs)
    assert ended_as(logs) == [
        ("prep.skip", "no_archive"),
        ("prep.forget", "no_archive"),
    ]
    assert not recap_prep.prepared(SERVICE, 2026)


@pytest.mark.asyncio
async def test_an_archive_that_is_gone_is_not_prepared(listing):
    import shutil

    shutil.rmtree(listing / "messages")  # the service folder lists; its rooms left
    logs: list = []
    await contained_pass(logs)
    assert ended_as(logs) == [("prep.skip", "year_not_on_shelf")]
    assert not recap_prep.prepared(SERVICE, 2026)


@pytest.mark.asyncio
async def test_a_room_held_out_keeps_the_service_unprepared(listing, monkeypatch):
    from backend.services.memories import facts as mf
    from backend.tests import test_memories_recap as tr

    clock = SimpleNamespace(now=1000.0)
    monkeypatch.setattr(mi, "_hold_clock", lambda: clock.now)
    real = mi._load_msgs

    def load(path: Path):
        if path.parent.name == tr.SHIZUKU[1]:
            raise PermissionError(13, "denied")
        return real(path)

    monkeypatch.setattr(mi, "_load_msgs", load)
    logs: list = []
    await contained_pass(logs)  # out of reach, not held yet
    clock.now += mi.HOLD_OUT_SPAN_S
    logs.clear()
    await contained_pass(logs)
    assert any(
        e["event"] == "memory_facts_unavailable" and e.get("held_out") for e in logs
    )  # she is held out now: the routes serve the lists without her
    assert ended_as(logs) == [("prep.skip", "years_incomplete")]
    assert any(
        e["event"] == "recap.read_incomplete" and e.get("reason") == mf.ROOM_HELD_OUT
        for e in logs
    )
    assert not recap_prep.prepared(SERVICE, 2026)


@pytest.mark.asyncio
async def test_an_index_folder_that_cannot_be_made_is_not_prepared(
    listing, monkeypatch
):
    blocker = listing.parent.parent / "not-a-folder"
    blocker.write_text("x", encoding="utf-8")
    monkeypatch.setattr(mi, "_db_path", None)
    monkeypatch.setenv(mi._DATA_DIR_ENV, str(blocker / "data"))
    logs: list = []
    await contained_pass(logs)
    # The listing itself cannot open the index: the pass raises, and its
    # containment logs it and drops the answer.
    (failed,) = [e for e in logs if e["event"] == "prep.failed"]
    assert (failed["stage"], failed["service"]) == ("pass", SERVICE)
    assert isinstance(failed["error_type"], str)
    assert ended_as(logs) == [("prep.failed", "pass"), ("prep.forget", "pass_failed")]
    assert not recap_prep.prepared(SERVICE, 2026)


# --- fix round 3: an owed pass comes back on its own -----------------------------


class RetrySleep:
    """``recap_prep._retry_sleep``: records each wait and returns on ``release()``."""

    def __init__(self):
        self.waits: list[float] = []
        self._go: asyncio.Queue[None] = asyncio.Queue()

    async def __call__(self, seconds):
        self.waits.append(seconds)
        await self._go.get()

    def release(self):
        self._go.put_nowait(None)


async def until(pred, rounds: int = 200) -> bool:
    """Let the loop run (and the passes it scheduled end) until ``pred``."""
    for _ in range(rounds):
        if pred():
            return True
        await asyncio.sleep(0)
        if recap_prep._tasks:
            await asyncio.gather(*list(recap_prep._tasks), return_exceptions=True)
    return bool(pred())


@pytest_asyncio.fixture
async def retry(started, monkeypatch):
    sleeper = RetrySleep()
    monkeypatch.setattr(recap_prep, "_retry_sleep", sleeper)
    return SimpleNamespace(world=started, sleep=sleeper)


@pytest.mark.asyncio
async def test_a_pass_owed_to_a_blog_backup_runs_when_it_ends(retry):
    """(a) The rc33 sequence: the sync's pass yields to the blog backup; with
    no other wake, the pass runs within the bound once the backup ended."""
    w = retry.world
    assert await recap_prep.run_pass(SERVICE) is True
    w.checks = 0
    w.busy_at = {0: "blog_backup"}
    with capture_logs() as logs:
        recap_prep.request_safely(SERVICE, source="sync")
        await settle()
        assert not recap_prep.prepared(SERVICE, 2026)
        assert await until(lambda: retry.sleep.waits == [recap_prep.RETRY_AFTER_S])
        retry.sleep.release()  # the backup has ended by now: the check is clear
        assert await until(lambda: recap_prep.prepared(SERVICE, 2026))
        await settle()
    assert recap_prep.RETRY_AFTER_S == 30.0
    assert {
        "event": "prep.wake",
        "service": SERVICE,
        "source": "retry",
        "outcome": "scheduled",
        "log_level": "info",
    } in logs
    assert SERVICE not in recap_prep._owed


@pytest.mark.asyncio
async def test_a_retry_that_finds_the_app_busy_waits_quietly(retry):
    """(b) Still busy: no pass, still owed, retried again, nothing at info."""
    w = retry.world
    w.busy_at = {0: "foreground", 1: "foreground", 2: "foreground"}
    recap_prep.request_safely(SERVICE, source="sync")
    await settle()
    with capture_logs() as logs:
        for n in (1, 2):
            assert await until(lambda: len(retry.sleep.waits) == n)
            retry.sleep.release()  # checks 1 and 2: still busy
        assert await until(lambda: len(retry.sleep.waits) == 3)
        assert w.calls == [] and SERVICE in recap_prep._owed
        assert [e["log_level"] for e in logs] == ["debug", "debug"]
        assert {e["event"] for e in logs} == {"prep.retry_wait"}
        assert logs[0]["reason"] == "foreground" and logs[0]["owed"] == 1
        retry.sleep.release()  # check 3: clear
        assert await until(lambda: recap_prep.prepared(SERVICE, 2026))
    # Never faster than the bound (a fourth wait: the timer looks once more).
    assert len(retry.sleep.waits) >= 3
    assert set(retry.sleep.waits) == {recap_prep.RETRY_AFTER_S}


@pytest.mark.asyncio
async def test_two_owed_services_share_one_retry_timer(retry):
    """(c) Both owed passes run from one timer task."""
    w = retry.world
    # the other service's pass, then the owed first one it also requests
    w.busy_at = {0: "sync", 1: "sync", 2: "sync"}
    recap_prep.request_safely(SERVICE, source="sync")
    await settle()
    timer = recap_prep._retry_task
    assert timer is not None
    recap_prep.request_safely(OTHER_SERVICE, source="sync")
    await settle()
    assert recap_prep._retry_task is timer
    assert recap_prep._owed == {SERVICE, OTHER_SERVICE}
    assert await until(lambda: len(retry.sleep.waits) == 1)
    retry.sleep.release()
    assert await until(
        lambda: recap_prep.prepared(SERVICE, 2026)
        and recap_prep.prepared(OTHER_SERVICE, 2026)
    )
    await settle()
    assert recap_prep._retry_task is timer  # one timer for both, all along
    assert set(retry.sleep.waits) == {recap_prep.RETRY_AFTER_S}
    # Nothing owed: the timer ends after its next look, and none is left alive.
    assert await until(lambda: len(retry.sleep.waits) == 2)
    retry.sleep.release()
    assert await until(lambda: recap_prep._retry_task is None)
    assert timer.done()


@pytest.mark.asyncio
async def test_stop_ends_the_retry_timer_and_nothing_runs_after(retry):
    """(d) stop()."""
    w = retry.world
    w.busy_at = {0: "sync"}
    recap_prep.request_safely(SERVICE, source="sync")
    await settle()
    assert await until(lambda: len(retry.sleep.waits) == 1)
    timer = recap_prep._retry_task
    await recap_prep.stop()
    assert timer is not None and timer.done()
    assert recap_prep._retry_task is None
    retry.sleep.release()
    await settle()
    assert w.calls == []


@pytest.mark.asyncio
async def test_shutdown_is_never_retried(retry):
    """(d) A pass that yields to shutdown arms no timer; a timer that finds
    shutdown ends without a pass."""
    w = retry.world
    w.busy_at = {0: "shutdown"}
    recap_prep.request_safely(SERVICE, source="sync")
    await settle()
    assert recap_prep._retry_task is None
    w.checks = 0
    # the other service's pass, the owed first one, then the timer's look
    w.busy_at = {0: "sync", 1: "sync", 2: "shutdown"}
    recap_prep.request_safely(OTHER_SERVICE, source="sync")
    await settle()
    timer = recap_prep._retry_task
    assert timer is not None
    assert await until(lambda: len(retry.sleep.waits) == 1)
    retry.sleep.release()
    assert await until(lambda: timer.done())
    assert recap_prep._retry_task is None
    assert w.calls == []


@pytest.mark.asyncio
async def test_a_retry_drops_no_answer_that_stands(retry):
    """(e) A retry brings no new data: other years' and services' answers stay."""
    w = retry.world
    assert await recap_prep.run_pass(OTHER_SERVICE) is True
    today = DEC.astimezone(JST).date()
    recap_prep._ended[(SERVICE, 2025, today)] = recap_prep._Ended(
        sdir(w), True, 0, w.face_rows
    )
    w.checks = 0
    w.busy_at = {0: "foreground"}
    recap_prep.request_safely(SERVICE, source="owed")  # no new data either
    await settle()
    with capture_logs() as logs:
        assert await until(lambda: len(retry.sleep.waits) == 1)
        retry.sleep.release()
        assert await until(lambda: recap_prep.prepared(SERVICE, 2026))
        await settle()
    assert not events(logs, "prep.forget")
    assert "retry" not in recap_prep.FRESH_DATA_SOURCES
    assert recap_prep.prepared(SERVICE, 2025)
    assert recap_prep.prepared(OTHER_SERVICE, 2026)


@pytest.mark.asyncio
async def test_out_of_season_an_owed_pass_is_not_retried(retry):
    w = retry.world
    w.busy_at = {0: "sync"}
    recap_prep.request_safely(SERVICE, source="sync")
    await settle()
    assert await until(lambda: len(retry.sleep.waits) == 1)
    w.now = jst(2027, 2, 1, 0, 0)  # the season ended meanwhile
    retry.sleep.release()
    assert await until(lambda: recap_prep._retry_task is None)
    assert w.calls == [] and not recap_prep._owed


def test_a_pass_run_before_the_start_arms_no_timer(world):
    world.busy_at = {0: "sync"}
    asyncio.run(recap_prep.run_pass(SERVICE))
    assert SERVICE in recap_prep._owed
    assert recap_prep._retry_task is None


@pytest.mark.asyncio
async def test_an_owed_pass_whose_archive_is_away_is_retried_once(retry):
    """I-3: a retried pass that returns at the ``no_archive`` gate is no longer
    owed, so the timer ends; the archive coming back is the other wakes' job."""
    import shutil

    w = retry.world
    w.busy_at = {0: "foreground"}
    recap_prep.request_safely(SERVICE, source="sync")
    await settle()
    assert SERVICE in recap_prep._owed
    timer = recap_prep._retry_task
    assert timer is not None
    shutil.rmtree(w.tmp_path / SERVICE)  # the drive went to sleep meanwhile
    with capture_logs() as logs:
        assert await until(lambda: len(retry.sleep.waits) == 1)
        retry.sleep.release()  # the look is clear: one retry pass
        assert await until(lambda: len(retry.sleep.waits) == 2)
        assert SERVICE not in recap_prep._owed
        retry.sleep.release()  # its next look finds nothing owed: it ends
        assert await until(lambda: timer.done())
        for _ in range(20):  # however long the clock runs: no further look
            retry.sleep.release()
            await settle()
            await until(lambda: False, rounds=5)
    assert recap_prep._retry_task is None
    assert SERVICE not in recap_prep._owed
    assert retry.sleep.waits == [recap_prep.RETRY_AFTER_S] * 2
    assert [e["source"] for e in events(logs, "prep.wake")] == ["retry"]
    assert [e["reason"] for e in events(logs, "prep.skip")] == ["no_archive"]
    assert w.calls == []


@pytest.mark.asyncio
async def test_a_retried_pass_that_yields_again_is_retried_one_bound_later(retry):
    """M-8: still owed after its retry yields; the same timer runs it at the
    next look, never sooner."""
    w = retry.world
    # the sync's pass yields; the look is clear; the retried pass yields again;
    # the next look is clear and the pass runs
    w.busy_at = {0: "foreground", 2: "foreground"}
    recap_prep.request_safely(SERVICE, source="sync")
    await settle()
    timer = recap_prep._retry_task
    assert timer is not None
    with capture_logs() as logs:
        assert await until(lambda: len(retry.sleep.waits) == 1)
        retry.sleep.release()  # first look: clear; the retried pass yields
        assert await until(lambda: len(retry.sleep.waits) == 2)
        await settle()
        assert SERVICE in recap_prep._owed
        assert recap_prep._retry_task is timer and not timer.done()
        assert not recap_prep.prepared(SERVICE, 2026) and w.calls == []
        assert len(events(logs, "prep.wake")) == 1  # nothing before the bound
        retry.sleep.release()  # second look, one bound later: the pass runs
        assert await until(lambda: recap_prep.prepared(SERVICE, 2026))
        await settle()
    assert recap_prep._retry_task in (timer, None)  # one timer task throughout
    assert [e["source"] for e in events(logs, "prep.wake")] == ["retry", "retry"]
    assert [e["reason"] for e in events(logs, "prep.yield")] == ["foreground"]
    assert set(retry.sleep.waits) == {recap_prep.RETRY_AFTER_S}
    assert SERVICE not in recap_prep._owed


@pytest.mark.asyncio
async def test_a_retry_whose_owed_run_cannot_start_lives_on(retry, monkeypatch):
    """M-9 (3b), after M-3: the timer starts one task for all owed passes; one
    that cannot be started is contained, the services stay owed and the
    timer's next look starts it."""
    w = retry.world
    w.busy_at = {0: "sync", 1: "sync", 2: "sync"}
    recap_prep.request_safely(SERVICE, source="sync")
    await settle()
    recap_prep.request_safely(OTHER_SERVICE, source="sync")
    await settle()
    assert recap_prep._owed == {SERVICE, OTHER_SERVICE}
    timer = recap_prep._retry_task
    real = recap_prep.track_background_task

    def flaky(coro, *, name):
        if name == "recap_prep_owed":
            coro.close()
            raise RuntimeError("no loop")
        return real(coro, name=name)

    monkeypatch.setattr(recap_prep, "track_background_task", flaky)
    with capture_logs() as logs:
        assert await until(lambda: len(retry.sleep.waits) == 1)
        retry.sleep.release()
        assert await until(lambda: len(retry.sleep.waits) == 2)
    assert {
        "event": "prep.failed",
        "stage": "retry",
        "service": None,
        "error_type": "RuntimeError",
        "log_level": "warning",
    } in logs
    assert recap_prep._retry_task is timer and not timer.done()
    assert recap_prep._owed == {SERVICE, OTHER_SERVICE}
    assert not recap_prep._running
    monkeypatch.setattr(recap_prep, "track_background_task", real)
    retry.sleep.release()  # the next look starts the owed passes
    assert await until(
        lambda: recap_prep.prepared(SERVICE, 2026)
        and recap_prep.prepared(OTHER_SERVICE, 2026)
    )


# --- final review I-3 / M-2: a pass over unchanged data is cheap and quiet ------

# Lines a member costs in a pass, from the modules the pass may quieten.
_MEMBER_LINES = (
    "prep.member_built",
    "memory_members_listed",
    "memories_person_resolved",
    "memory_index_hit",
)


def _count_listings(monkeypatch) -> list[int]:
    real = mi.list_members_checked
    calls: list[int] = []

    async def counted(sdir):
        calls.append(1)
        return await real(sdir)

    monkeypatch.setattr(mi, "list_members_checked", counted)
    return calls


@pytest.mark.asyncio
async def test_a_pass_over_stored_rows_writes_no_line_per_member(listing):
    """Two members, both rows current: only the pinned recap module's two
    lines per member remain; the counts are in ``prep.done``."""
    logs: list = []
    await contained_pass(logs)  # builds and stores both rows
    logs.clear()
    await contained_pass(logs)  # over the stored rows
    per_member = [e for e in logs if e["event"] in _MEMBER_LINES]
    # per pass, none per member: the years shelf's own listing, the pass's
    # one listing (its overview's too) and the poster's own listing
    assert [e["event"] for e in per_member] == ["memory_members_listed"] * 3
    assert [e["event"] for e in logs if e.get("member_id") is not None] == [
        "recap.cache",
        "recap.prep_build",
    ] * 2
    (done,) = events(logs, "prep.done")
    assert (done["members"], done["built"], done["current"]) == (2, 2, 2)
    assert done["prepared"] is True


@pytest.mark.asyncio
async def test_a_member_that_is_built_keeps_her_lines(listing):
    logs: list = []
    await contained_pass(logs)  # nothing stored yet: both are built
    built = events(logs, "prep.member_built")
    assert [e["reason"] for e in built] == ["miss", "miss"]
    resolved = events(logs, "memories_person_resolved")
    assert [(e["found"], e["whole"], e["rooms"]) for e in resolved] == [
        (True, True, 1)
    ] * 2
    (done,) = events(logs, "prep.done")
    assert (done["built"], done["current"]) == (2, 0)


@pytest.mark.asyncio
async def test_the_page_keeps_its_own_lines_after_a_quiet_pass(listing):
    from backend.tests import test_memories_recap as tr

    logs: list = []
    await contained_pass(logs)
    await contained_pass(logs)
    with capture_logs() as page:
        await tr.build(listing, "空野ひかり", WHEN)
    assert [e["outcome"] for e in events(page, "recap.cache")] == ["hit"]
    assert events(page, "memory_index_hit")
    assert events(page, "memory_members_listed")


@pytest.mark.asyncio
async def test_the_pass_lists_the_rooms_once_for_all_its_members(listing, monkeypatch):
    logs: list = []
    await contained_pass(logs)
    calls = _count_listings(monkeypatch)
    await contained_pass(logs)
    # the years shelf's, the pass's (its overview's too) and the poster's own;
    # none per member (the shelf and the poster cannot take the pass's listing
    # without a change in the pinned recap modules)
    assert len(calls) == 3


@pytest.mark.asyncio
async def test_a_pass_whose_own_listing_is_not_whole_builds_no_member(
    listing, monkeypatch
):
    """M-2 (R-4): the years shelf and the poster list the rooms whole; only
    the pass's own listing, the one the overview is built over and every
    member is resolved from, is not. The overview is then not whole, no
    member step runs, and the answer is false."""
    from types import ModuleType

    real = mi.list_members_checked

    async def not_whole(sdir):
        summaries, _ = await real(sdir)
        return summaries, False

    own = ModuleType(mi.__name__)
    own.__dict__.update(vars(mi))
    own.list_members_checked = not_whole
    monkeypatch.setattr(recap_prep, "mi", own)  # the pass's own reference only
    logs: list = []
    await contained_pass(logs)
    assert ended_as(logs) == [("prep.skip", "overview_incomplete")]
    assert not events(logs, "recap.prep_build")  # no member was built
    assert not [e for e in logs if str(e["event"]).startswith("prep.member_")]
    assert not recap_prep.prepared(SERVICE, 2026, now=WHEN.astimezone(timezone.utc))


# --- final review M-3: owed passes run one at a time -----------------------------

THIRD_SERVICE = "nogizaka46"


def _overlap_probe(world, monkeypatch, services):
    """Record, at each member build, which of ``services`` are being built."""
    real = recap.prep_member_recap
    active: set[str] = set()
    seen: list[set[str]] = []

    async def build(service, *a, **kw):
        active.add(service)
        seen.append(active & set(services))
        try:
            for _ in range(3):
                await asyncio.sleep(0)  # give another pass room to run beside it
            return await real(service, *a, **kw)
        finally:
            active.discard(service)

    monkeypatch.setattr(recap, "prep_member_recap", build)
    return seen


@pytest.mark.asyncio
async def test_owed_passes_of_a_wake_run_one_after_another(started, monkeypatch):
    w = started
    (w.tmp_path / THIRD_SERVICE).mkdir()
    seen = _overlap_probe(w, monkeypatch, {SERVICE, OTHER_SERVICE})
    recap_prep._owed.update({SERVICE, OTHER_SERVICE})
    with capture_logs() as logs:
        recap_prep.request_safely(THIRD_SERVICE, source="sync")
        assert await until(
            lambda: recap_prep.prepared(SERVICE, 2026)
            and recap_prep.prepared(OTHER_SERVICE, 2026)
        )
    assert seen and max(len(s) for s in seen) == 1
    owed = [e["service"] for e in events(logs, "prep.wake") if e["source"] == "owed"]
    assert owed == [SERVICE, OTHER_SERVICE]


@pytest.mark.asyncio
async def test_owed_passes_of_a_retry_run_one_after_another(retry, monkeypatch):
    w = retry.world
    seen = _overlap_probe(w, monkeypatch, {SERVICE, OTHER_SERVICE})
    recap_prep._owed.update({SERVICE, OTHER_SERVICE})
    recap_prep._arm_retry()
    with capture_logs() as logs:
        assert await until(lambda: len(retry.sleep.waits) == 1)
        retry.sleep.release()
        assert await until(
            lambda: recap_prep.prepared(SERVICE, 2026)
            and recap_prep.prepared(OTHER_SERVICE, 2026)
        )
    assert seen and max(len(s) for s in seen) == 1
    retried = [
        e["service"] for e in events(logs, "prep.wake") if e["source"] == "retry"
    ]
    assert retried == [SERVICE, OTHER_SERVICE]


# --- final review minors ---------------------------------------------------------


@pytest.mark.asyncio
async def test_the_pass_reads_its_service_folder_off_the_loop(world, monkeypatch):
    """M-5: ``people.service_data_dir`` reads the settings file."""
    import threading

    threads: list[bool] = []
    real = people.service_data_dir

    def recorded(service, base=None):
        threads.append(threading.current_thread() is threading.main_thread())
        return real(service)

    monkeypatch.setattr(people, "service_data_dir", recorded)
    assert await recap_prep.run_pass(SERVICE) is True
    assert threads == [False]


@pytest.mark.asyncio
async def test_the_drained_wake_reads_no_settings_off_its_threads(started, monkeypatch):
    """M-5: the drained wake no longer looks a folder up; the settings file
    is read only by the passes, each in a worker thread, never on the loop
    or the face thread."""
    import threading

    w = started
    threads: list[str] = []
    real = people.service_data_dir

    def recorded(service, base=None):
        threads.append(threading.current_thread().name)
        return real(service)

    monkeypatch.setattr(people, "service_data_dir", recorded)
    t = threading.Thread(target=recap_prep._on_drained, name="face-thread")
    t.start()
    t.join(5)
    assert await until(lambda: w.calls.count("years") == 2)
    assert len(threads) == 2  # one per pass
    assert "face-thread" not in threads and "MainThread" not in threads


def test_faces_that_cannot_be_imported_are_told_once(tmp_path, monkeypatch):
    """M-6: polled on every notifier tick, so info once, then debug."""
    import sys

    recap_prep._reset_for_tests()

    from backend.services.memories import faces

    monkeypatch.setitem(sys.modules, "backend.services.memories.faces.worker", None)
    monkeypatch.delattr(faces, "worker", raising=False)
    with capture_logs() as logs:
        assert recap_prep._worker_jobs(str(tmp_path)) == 0
        assert recap_prep._worker_jobs(str(tmp_path)) == 0
        assert recap_prep._faces_stored() == 0  # no worker: no row ever stored
    recap_prep._reset_for_tests()
    lines = events(logs, "prep.faces_unavailable")
    assert [e["log_level"] for e in lines] == ["info", "debug", "debug"]
    assert lines[0]["error_type"] in ("ImportError", "ModuleNotFoundError")


def test_a_drained_wake_that_cannot_reach_the_loop_is_told_once(world, monkeypatch):
    """M-6: not started, or a closed loop: info the first time, then debug."""
    with capture_logs() as logs:
        recap_prep._on_drained()
        recap_prep._on_drained()
        loop = asyncio.new_event_loop()
        loop.close()
        monkeypatch.setattr(recap_prep, "_loop", loop)
        recap_prep._on_drained()
        recap_prep._on_drained()
    lines = [
        (e["reason"], e["log_level"]) for e in events(logs, "prep.drained_dropped")
    ]
    assert lines == [
        ("not_started", "info"),
        ("not_started", "debug"),
        ("loop_closed", "info"),
        ("loop_closed", "debug"),
    ]


# --- I-2: a face row voids every answer -------------------------------------------


@pytest.mark.asyncio
async def test_a_face_row_of_another_service_voids_the_answer_until_its_pass(started):
    """I-2 (the former known-limit pin, turned round): every stored member
    row is keyed on one faces token for the whole face store, so a face row
    stored for the other service leaves this service not prepared, a pass
    is asked for it, and it is prepared again when that pass ends."""
    w = started
    assert await recap_prep.run_pass(SERVICE) is True
    assert await recap_prep.run_pass(OTHER_SERVICE) is True
    w.face_rows += 1  # the worker stored a row for the other service
    assert not recap_prep.prepared(SERVICE, 2026)  # at once, before any wake
    assert not recap_prep.prepared(OTHER_SERVICE, 2026)
    with capture_logs() as logs:
        recap_prep._drained()  # the face worker's queue ran dry
        assert await until(
            lambda: recap_prep.prepared(SERVICE, 2026)
            and recap_prep.prepared(OTHER_SERVICE, 2026)
        )
        await settle()
    forgets = [(e["service"], e["reason"]) for e in events(logs, "prep.forget")]
    assert forgets == [(SERVICE, "faces_drained"), (OTHER_SERVICE, "faces_drained")]
    wakes = [
        (e["service"], e["source"], e["outcome"]) for e in events(logs, "prep.wake")
    ]
    assert wakes == [
        (SERVICE, "faces_drained", "scheduled"),
        (OTHER_SERVICE, "faces_drained", "scheduled"),
    ]


@pytest.mark.asyncio
async def test_a_face_row_stored_during_a_pass_leaves_its_answer_false(started):
    """The epoch rule for face rows: a pass that read before a row of the
    other service was stored records an answer that is not true and tells no
    listener; the pass the drained wake asks for ends prepared."""
    w = started
    w.gate = asyncio.Event()
    told: list[str] = []
    recap_prep.on_prepared(lambda s, y: told.append(s))
    with capture_logs() as logs:
        recap_prep.request_safely(SERVICE, source="sync")
        await asyncio.wait_for(w.entered.wait(), 5)
        w.face_rows += 1  # stored for the other service while the pass reads
        w.gate.set()
        await settle()
    assert [d["prepared"] for d in events(logs, "prep.done")] == [False]
    assert not recap_prep.prepared(SERVICE, 2026)
    assert told == []
    recap_prep._drained()
    assert await until(lambda: recap_prep.prepared(SERVICE, 2026))
    await settle()
    assert SERVICE in told


@pytest.mark.asyncio
async def test_a_drained_wake_during_a_pass_runs_that_service_once_more(started):
    w = started
    w.gate = asyncio.Event()
    with capture_logs() as logs:
        recap_prep.request_safely(SERVICE, source="sync")
        await asyncio.wait_for(w.entered.wait(), 5)
        w.face_rows += 1
        recap_prep._drained()
        w.gate.set()
        assert await until(
            lambda: recap_prep.prepared(SERVICE, 2026)
            and recap_prep.prepared(OTHER_SERVICE, 2026)
        )
        await settle()
    mine = [(e["source"], e["outcome"]) for e in events(logs, "prep.wake")]
    assert mine == [
        ("sync", "scheduled"),
        ("faces_drained", "coalesced"),  # SERVICE: one more pass after this one
        ("faces_drained", "scheduled"),  # OTHER_SERVICE
    ]
    dones = [(d["service"], d["prepared"]) for d in events(logs, "prep.done")]
    assert sorted(dones) == sorted(
        [
            (SERVICE, False),  # read before the row: data_changed
            (SERVICE, True),
            (OTHER_SERVICE, True),
        ]
    )
    assert {
        "event": "prep.skip",
        "service": SERVICE,
        "reason": "data_changed",
        "log_level": "info",
    } in logs


@pytest.mark.asyncio
async def test_one_stretch_gives_each_service_one_pass_one_at_a_time(
    started, monkeypatch
):
    w = started
    seen = _overlap_probe(w, monkeypatch, {SERVICE, OTHER_SERVICE})
    w.face_rows += 1
    with capture_logs() as logs:
        recap_prep._drained()
        recap_prep._drained()  # the same services, still due: not run twice
        assert await until(
            lambda: recap_prep.prepared(SERVICE, 2026)
            and recap_prep.prepared(OTHER_SERVICE, 2026)
        )
        await settle()
    assert seen and max(len(s) for s in seen) == 1
    assert [d["service"] for d in events(logs, "prep.done")] == [
        SERVICE,
        OTHER_SERVICE,
    ]
    assert not recap_prep._drained_due and recap_prep._drained_task is None


@pytest.mark.asyncio
async def test_out_of_season_a_drained_wake_drops_and_runs_nothing(started):
    w = started
    assert await recap_prep.run_pass(SERVICE) is True
    w.now = JUL
    with capture_logs() as logs:
        recap_prep._drained()
        await settle()
    assert not events(logs, "prep.forget") and not events(logs, "prep.wake")
    assert w.calls.count("years") == 1


@pytest_asyncio.fixture
async def real_faces(started, monkeypatch):
    """A real face worker (fake engine, a temp index) whose drained wake
    reaches the started preparation; ``_faces_stored`` reads its count."""
    from backend.services.memories.faces import store
    from backend.services.memories.faces import worker as face_worker
    from backend.tests.faces_fakes import FakeEngine

    monkeypatch.setattr(mi, "_db_path", started.tmp_path / "idx.db")
    store._reset_for_tests()
    monkeypatch.setattr(recap_prep, "_faces_stored", face_worker.rows_stored)
    worker = face_worker.FaceWorker(
        engine_factory=FakeEngine, is_busy=lambda: None, poll_s=0.01
    )
    worker.start()
    yield worker
    await worker.stop()
    store._reset_for_tests()


def face_job(w, name: str, service: str = SERVICE, *, present: bool = True):
    from backend.services.memories.faces.worker import FaceJob

    path = w.tmp_path / service / name
    if present:
        path.write_bytes(b"x")
    return FaceJob("photo", sdir(w, service), "room", f"room/{name}", path)


async def within(pred, timeout: float = 5.0) -> bool:
    """Poll ``pred`` while the face thread works; ``False`` after ``timeout``."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while loop.time() < deadline:
        if pred():
            return True
        await asyncio.sleep(0.005)
    return bool(pred())


@pytest.mark.asyncio
async def test_a_face_row_stored_at_the_users_priority_voids_every_answer(
    started, real_faces, monkeypatch
):
    """I-2 through a real worker: a page's job (``P_RECAP``) stores a row;
    both services are not prepared from that moment (read while the job is
    still queued, before any wake), each gets a pass, both end prepared."""
    from backend.services.memories.faces.worker import P_RECAP

    w, worker = started, real_faces
    assert await recap_prep.run_pass(SERVICE) is True
    assert await recap_prep.run_pass(OTHER_SERVICE) is True
    at_write: list[tuple[bool, bool]] = []
    real_finish = worker._finish

    def finish(key, seq):  # on the face thread, after the write, before the wake
        at_write.append(
            (
                recap_prep.prepared(SERVICE, 2026),
                recap_prep.prepared(OTHER_SERVICE, 2026),
            )
        )
        real_finish(key, seq)

    monkeypatch.setattr(worker, "_finish", finish)
    job = face_job(w, "p.jpg", OTHER_SERVICE)
    with capture_logs() as logs:
        worker.enqueue([job], P_RECAP)
        assert await worker.wait_for([job], 5.0)
        assert await within(
            lambda: recap_prep.prepared(SERVICE, 2026)
            and recap_prep.prepared(OTHER_SERVICE, 2026)
        )
        await settle()
    assert at_write == [(False, False)]
    drained = [
        e["service"]
        for e in events(logs, "prep.wake")
        if e["source"] == "faces_drained"
    ]
    assert drained == [SERVICE, OTHER_SERVICE]


@pytest.mark.asyncio
async def test_a_stretch_that_stored_nothing_keeps_every_answer(started, real_faces):
    from backend.services.memories.faces.worker import P_BACKGROUND, P_RECAP

    w, worker = started, real_faces
    assert await recap_prep.run_pass(SERVICE) is True
    assert await recap_prep.run_pass(OTHER_SERVICE) is True
    gone = face_job(w, "gone.jpg", present=False)
    also = face_job(w, "also.jpg", OTHER_SERVICE, present=False)
    with capture_logs() as logs:
        worker.enqueue([gone], P_RECAP)
        worker.enqueue([also], P_BACKGROUND)
        assert await worker.wait_for([gone, also], 5.0)
        assert await within(lambda: worker.snapshot()["missing"] == 2)
        await settle()
    assert recap_prep.prepared(SERVICE, 2026)
    assert recap_prep.prepared(OTHER_SERVICE, 2026)
    assert not events(logs, "prep.wake") and not events(logs, "prep.forget")
    assert w.calls.count("years") == 2  # the two passes before the jobs


@pytest.mark.asyncio
async def test_a_pass_that_stored_nothing_leads_to_no_further_pass(
    started, real_faces, monkeypatch
):
    """Requirement 3: member A's build queues one face job each time. The
    first time it stores a row: one stretch, one pass per service. In those
    passes the row is fresh (``skipped``), the stretch stores nothing, and no
    further pass follows."""
    from backend.services.memories.faces import worker as face_worker
    from backend.services.memories.faces.worker import P_BACKGROUND

    w, worker = started, real_faces
    job = face_job(w, "a.jpg")
    fake_build = recap.prep_member_recap

    async def build(service, sdd, summary, year, *, now):
        if service == SERVICE and summary.member_ids[0] == "A":
            worker.enqueue([job], P_BACKGROUND)  # what the background mode does
        return await fake_build(service, sdd, summary, year, now=now)

    monkeypatch.setattr(recap, "prep_member_recap", build)
    before = face_worker.rows_stored()
    with capture_logs() as logs:
        recap_prep.request_safely(SERVICE, source="sync")
        assert await within(
            lambda: worker.snapshot()["skipped"] == 1
            and worker.snapshot()["pending"] == 0
            and recap_prep.prepared(SERVICE, 2026)
            and recap_prep.prepared(OTHER_SERVICE, 2026)
        )
        await settle()
        for _ in range(20):
            await asyncio.sleep(0.005)  # room for a wake that should not come
        await settle()
    assert face_worker.rows_stored() - before == 1
    assert (worker.snapshot()["done"], worker.snapshot()["skipped"]) == (1, 1)
    drained = sorted(
        e["service"]
        for e in events(logs, "prep.wake")
        if e["source"] == "faces_drained"
    )
    assert drained == [SERVICE, OTHER_SERVICE]  # one per service, never more
    per_service = [d["service"] for d in events(logs, "prep.done")]
    assert per_service.count(SERVICE) == 2  # the sync's pass and the stretch's
    assert per_service.count(OTHER_SERVICE) == 1
    assert recap_prep.prepared(SERVICE, 2026)
    assert recap_prep.prepared(OTHER_SERVICE, 2026)
