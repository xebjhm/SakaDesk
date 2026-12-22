"""When the face worker is fed (spec §6.5 a–b)."""

from __future__ import annotations

import asyncio
import gc
import sqlite3
import warnings
from datetime import date, datetime, timezone
from types import SimpleNamespace

import pytest
from structlog.testing import capture_logs

from backend.services.memories.faces import feed
from backend.services.memories.faces.worker import P_BACKGROUND, P_OSHI, FaceJob
from backend.services.memories.selection import JST

DEC = datetime(2026, 12, 5, 3, 0, tzinfo=timezone.utc)
JUL = datetime(2026, 7, 5, 3, 0, tzinfo=timezone.utc)
OSHI, OTHER, SHORT = "月島ねね", "星野あおい", "雲井みかん"


class Recorder:
    def __init__(self, ok=True):
        self.ok = ok
        self.calls: list[tuple[int, list[str]]] = []
        self.model_id = "fake-model:1"

    def available(self):
        return self.ok

    def enqueue(self, jobs, priority):
        self.calls.append((priority, [j.member_dir for j in jobs]))
        return len(jobs)


def person(name):
    return SimpleNamespace(name_norm=name, member_dirs=[name], member_ids=[name])


@pytest.fixture
def world(monkeypatch, tmp_path):
    rec = Recorder()
    rec.pending_calls = []  # (member_dir, model) per pending_jobs call
    rec.fact_reads = []  # (member_dir, start, end) per get_person_facts call
    rec.fresh = set()  # member dirs whose files are all analysed already
    rec.broken = set()  # member dirs whose face-store read raises
    rec.facts_broken = set()  # member dirs whose facts read raises
    rec.facts_failed = set()  # member dirs whose fact query fails (noted, no rows)
    rec.jobs_broken = set()  # member dirs whose job list raises
    rec.hashes = {}  # member dir -> index hash (default "h1")
    rec.hash_reads = 0  # data_hashes calls (one per pass)
    for name in (OSHI, OTHER, SHORT):
        (tmp_path / f"{name}.jpg").write_bytes(b"x")
    monkeypatch.setattr(feed.face_worker, "active", lambda: rec)
    monkeypatch.setattr(feed.people, "service_data_dir", lambda service: tmp_path)
    monkeypatch.setattr(feed.people, "person_key", lambda s: s.name_norm)

    async def members(sdd):
        return [person(OTHER), person(OSHI), person(SHORT)]

    async def oshi(service):
        return {OSHI}

    async def facts(sdd, s, start=None, end=None, *, health=None):
        rec.fact_reads.append((s.name_norm, start, end))
        if s.name_norm in rec.facts_broken:
            raise sqlite3.OperationalError("invented")
        if s.name_norm in rec.facts_failed:
            health.note(feed.mf.FACTS_READ_FAILED)
            return []
        return [s.name_norm]

    async def hashes(sdd, member_dirs):
        rec.hash_reads += 1
        return [rec.hashes.get(d.name, "h1") for d in member_dirs]

    def jobs_for(sdd, s, tagged, y, now):
        if s.name_norm in rec.jobs_broken:
            raise ValueError("invented")
        name = s.name_norm
        return [FaceJob("photo", str(sdd), name, f"{name}.jpg", sdd / f"{name}.jpg")]

    def pending(jobs, model):
        md = jobs[0].member_dir
        rec.pending_calls.append((md, model))
        if md in rec.broken:
            raise sqlite3.OperationalError("database is locked")
        return [] if md in rec.fresh else list(jobs)

    monkeypatch.setattr(feed.mi, "list_members", members)
    monkeypatch.setattr(feed.mi, "data_hashes", hashes)
    monkeypatch.setattr(feed.oshi_mod, "oshi_names", oshi)
    monkeypatch.setattr(feed.mf, "get_person_facts", facts)
    monkeypatch.setattr(
        feed.ri,
        "window_items",
        lambda tagged, y, now: tagged
        * (0 if not tagged or tagged[0] == SHORT else 200),
    )
    monkeypatch.setattr(feed.ri, "face_jobs_for", jobs_for)
    monkeypatch.setattr(feed.ri, "pending_jobs", pending)
    return rec


def feed_events(logs):
    return [e for e in logs if e["event"] == "faces.feed"]


def counts(ev):
    keys = ("members", "unchanged", "pool", "jobs", "store_failed", "failed")
    return {k: ev[k] for k in keys} | {"outcome": ev["outcome"]}


@pytest.mark.parametrize(
    ("day", "year"),
    [
        (date(2026, 11, 23), None),
        (date(2026, 11, 24), 2026),  # the head start: seven days before Dec 1
        (date(2026, 11, 30), 2026),
        (date(2026, 12, 1), 2026),
        (date(2027, 1, 31), 2026),
        (date(2027, 2, 1), None),
        (date(2026, 7, 5), None),
    ],
)
def test_the_feed_season_starts_seven_days_before_december(day, year):
    assert feed.FEED_HEAD_START_DAYS == 7
    assert feed.feed_season_year(day) == year


@pytest.mark.parametrize("day", [date(2026, 11, 24), date(2026, 11, 30)])
def test_the_head_start_moves_the_feed_only(day):
    from backend.services.memories import recap_prep

    assert feed.feed_season_year(day) == 2026
    assert recap_prep.prep_season_year(day) is None  # the pass keeps December 1


@pytest.mark.asyncio
async def test_the_feed_works_in_its_head_start(world):
    nov24 = datetime(2026, 11, 24, 0, 0, tzinfo=JST).astimezone(timezone.utc)
    nov23 = datetime(2026, 11, 23, 23, 59, tzinfo=JST).astimezone(timezone.utc)
    with capture_logs() as logs:
        assert await feed.feed_service("hinatazaka46", now=nov23) == 0
        assert await feed.feed_service("hinatazaka46", now=nov24) == 2
    evs = feed_events(logs)
    assert evs[0]["outcome"] == "off_season"
    assert evs[1]["outcome"] == "queued" and evs[1]["year"] == 2026


@pytest.mark.asyncio
async def test_the_startup_feed_runs_in_the_head_start(monkeypatch):
    order = []

    async def fake_feed(service, *, now, year=None):
        order.append(service)
        return 1

    async def no_oshi():
        return []

    monkeypatch.setattr(feed, "feed_service", fake_feed)
    monkeypatch.setattr(feed, "_oshi_services", no_oshi)
    monkeypatch.setattr(
        feed,
        "_now",
        lambda: datetime(2026, 11, 24, 9, 0, tzinfo=JST).astimezone(timezone.utc),
    )
    assert await feed.feed_at_startup(["hinatazaka46"], delay_s=0) == 1
    assert order == ["hinatazaka46"]


@pytest.mark.asyncio
async def test_oshi_first_and_only_recap_tiers(world):
    with capture_logs() as logs:
        assert await feed.feed_service("hinatazaka46", now=DEC) == 2
    assert world.calls == [(P_OSHI, [OSHI]), (P_BACKGROUND, [OTHER])]
    # Only the recap-tier members' lists are filtered, with the worker's model.
    assert world.pending_calls == [(OSHI, "fake-model:1"), (OTHER, "fake-model:1")]
    (ev,) = feed_events(logs)
    ms = ev.pop("ms")
    assert isinstance(ms, int) and ms >= 0
    assert ev == {
        "event": "faces.feed",
        "service": "hinatazaka46",
        "year": 2026,
        "members": 2,
        "unchanged": 0,
        "pool": 2,
        "jobs": 2,
        "store_failed": 0,
        "read_failed": 0,
        "failed": 0,
        "outcome": "queued",
        "log_level": "info",
    }


@pytest.mark.asyncio
async def test_facts_are_read_for_the_recap_year_only(world):
    await feed.feed_service("hinatazaka46", now=DEC)
    year = (date(2026, 1, 1), date(2026, 12, 31))  # JST days, as window_items
    assert world.fact_reads == [(n, *year) for n in (OSHI, OTHER, SHORT)]


@pytest.mark.asyncio
async def test_the_season_is_read_in_jst(world):
    # 2026-11-30 16:00 UTC is already Dec 1 in Japan.
    late_nov = datetime(2026, 11, 30, 16, 0, tzinfo=timezone.utc)
    assert await feed.feed_service("hinatazaka46", now=late_nov) == 2


@pytest.mark.asyncio
async def test_an_analysed_archive_queues_nothing(world):
    world.fresh = {OSHI, OTHER}
    with capture_logs() as logs:
        assert await feed.feed_service("hinatazaka46", now=DEC) == 0
    assert world.calls == []  # nothing to do: the worker is not even asked
    (ev,) = feed_events(logs)
    assert (ev["members"], ev["pool"], ev["jobs"], ev["outcome"]) == (2, 2, 0, "queued")


@pytest.mark.asyncio
async def test_a_store_error_skips_one_member_only(world):
    world.broken = {OSHI}
    with capture_logs() as logs:
        assert await feed.feed_service("hinatazaka46", now=DEC) == 1
    assert world.calls == [(P_BACKGROUND, [OTHER])]
    (ev,) = feed_events(logs)
    assert (ev["members"], ev["pool"], ev["jobs"], ev["store_failed"]) == (1, 1, 1, 1)
    assert [e for e in logs if e["event"] == "faces.feed_store_failed"] == [
        {
            "event": "faces.feed_store_failed",
            "service": "hinatazaka46",
            "error_type": "OperationalError",
            "log_level": "warning",
        }
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("step", ["jobs_broken", "facts_broken"])
async def test_one_member_failing_never_stops_the_others(world, step):
    getattr(world, step).add(OSHI)  # the favourite member, fed first
    with capture_logs() as logs:
        assert await feed.feed_service("hinatazaka46", now=DEC) == 1
    assert world.calls == [(P_BACKGROUND, [OTHER])]
    (ev,) = feed_events(logs)
    assert counts(ev) == {
        "members": 1,
        "unchanged": 0,
        "pool": 1,
        "jobs": 1,
        "store_failed": 0,
        "failed": 1,
        "outcome": "queued",
    }
    error = "ValueError" if step == "jobs_broken" else "OperationalError"
    assert [e for e in logs if e["event"] == "faces.feed_member_failed"] == [
        {
            "event": "faces.feed_member_failed",
            "service": "hinatazaka46",
            "error_type": error,
            "log_level": "warning",
        }
    ]


@pytest.mark.asyncio
async def test_a_worker_turned_off_mid_feed_stops_the_feed(world):
    def enqueue_then_stop(jobs, priority):
        world.calls.append((priority, [j.member_dir for j in jobs]))
        world.ok = False
        return len(jobs)

    world.enqueue = enqueue_then_stop
    with capture_logs() as logs:
        assert await feed.feed_service("hinatazaka46", now=DEC) == 1
    assert world.calls == [(P_OSHI, [OSHI])]
    (ev,) = feed_events(logs)
    assert (ev["members"], ev["jobs"], ev["outcome"]) == (1, 1, "stopped")


@pytest.mark.asyncio
async def test_nothing_is_fed_off_season_or_without_a_worker(world, monkeypatch):
    with capture_logs() as logs:
        assert await feed.feed_service("hinatazaka46", now=JUL) == 0
        # an explicit year
        assert await feed.feed_service("hinatazaka46", now=JUL, year=2025) == 2
        world.ok = False
        assert await feed.feed_service("hinatazaka46", now=DEC) == 0
        monkeypatch.setattr(feed.face_worker, "active", lambda: None)
        assert await feed.feed_service("hinatazaka46", now=DEC) == 0
    outcomes = [e["outcome"] for e in feed_events(logs)]
    assert outcomes == ["off_season", "queued", "off", "off"]


@pytest.mark.asyncio
async def test_off_and_off_season_are_info_once_per_service(world, monkeypatch):
    with capture_logs() as logs:
        for _ in range(2):
            await feed.feed_service("hinatazaka46", now=JUL)
        await feed.feed_service("sakurazaka46", now=JUL)
        monkeypatch.setattr(feed.face_worker, "active", lambda: None)
        for _ in range(2):
            await feed.feed_service("hinatazaka46", now=DEC)
    assert [
        (e["service"], e["outcome"], e["log_level"]) for e in feed_events(logs)
    ] == [
        ("hinatazaka46", "off_season", "info"),
        ("hinatazaka46", "off_season", "debug"),
        ("sakurazaka46", "off_season", "info"),
        ("hinatazaka46", "off", "info"),
        ("hinatazaka46", "off", "debug"),
    ]


# --- the memo of unchanged members -------------------------------------------------


@pytest.mark.asyncio
async def test_a_second_pass_with_nothing_changed_reads_no_facts(world):
    await feed.feed_service("hinatazaka46", now=DEC)
    reads, calls = len(world.fact_reads), len(world.calls)
    with capture_logs() as logs:
        assert await feed.feed_service("hinatazaka46", now=DEC) == 0
    assert len(world.fact_reads) == reads and len(world.calls) == calls
    assert world.hash_reads == 2  # one batched index-hash read per pass
    (ev,) = feed_events(logs)
    # The short-tier member is remembered too: her facts are not read again.
    assert (ev["members"], ev["unchanged"], ev["jobs"]) == (0, 3, 0)


@pytest.mark.asyncio
async def test_a_changed_index_hash_reads_that_member_again(world):
    await feed.feed_service("hinatazaka46", now=DEC)
    world.fact_reads.clear()
    world.hashes[OTHER] = "h2"
    await feed.feed_service("hinatazaka46", now=DEC)
    assert [r[0] for r in world.fact_reads] == [OTHER]


@pytest.mark.asyncio
async def test_another_year_or_model_reads_every_member_again(world):
    await feed.feed_service("hinatazaka46", now=DEC)
    world.fact_reads.clear()
    await feed.feed_service("hinatazaka46", now=DEC, year=2025)
    assert len(world.fact_reads) == 3
    world.fact_reads.clear()
    world.model_id = "fake-model:2"
    await feed.feed_service("hinatazaka46", now=DEC)
    assert len(world.fact_reads) == 3


@pytest.mark.asyncio
async def test_a_missing_pool_file_is_not_remembered(world, tmp_path):
    (tmp_path / f"{OSHI}.jpg").unlink()
    await feed.feed_service("hinatazaka46", now=DEC)
    world.fact_reads.clear()
    await feed.feed_service("hinatazaka46", now=DEC)
    assert [r[0] for r in world.fact_reads] == [OSHI]  # a file that arrives later


@pytest.mark.asyncio
@pytest.mark.parametrize("step", ["jobs_broken", "broken"])
async def test_a_failed_member_is_not_remembered(world, step):
    getattr(world, step).add(OSHI)
    await feed.feed_service("hinatazaka46", now=DEC)
    getattr(world, step).clear()
    world.fact_reads.clear()
    assert await feed.feed_service("hinatazaka46", now=DEC) == 1
    assert [r[0] for r in world.fact_reads] == [OSHI]


@pytest.mark.asyncio
async def test_a_failed_fact_query_is_not_remembered_as_fed(world):
    """Her fact query failed: no rows, so no recap tier, but she is not
    remembered and the pass counts her in ``read_failed``."""
    world.facts_failed.add(OSHI)
    with capture_logs() as logs:
        assert await feed.feed_service("hinatazaka46", now=DEC) == 1
    (ev,) = feed_events(logs)
    assert (ev["members"], ev["read_failed"], ev["failed"]) == (1, 1, 0)
    world.facts_failed.clear()
    world.fact_reads.clear()
    assert await feed.feed_service("hinatazaka46", now=DEC) == 1
    assert [r[0] for r in world.fact_reads] == [OSHI]


@pytest.mark.asyncio
async def test_a_pass_cut_short_by_the_worker_is_not_remembered(world):
    def enqueue_then_stop(jobs, priority):
        world.ok = False
        return len(jobs)

    world.enqueue = enqueue_then_stop
    await feed.feed_service("hinatazaka46", now=DEC)
    del world.enqueue
    world.ok = True
    world.fact_reads.clear()
    assert await feed.feed_service("hinatazaka46", now=DEC) == 2
    assert [r[0] for r in world.fact_reads] == [OSHI, OTHER, SHORT]


@pytest.mark.asyncio
async def test_an_unreadable_index_is_not_remembered(world):
    world.hashes[OTHER] = ""  # the empty index of a failed build
    await feed.feed_service("hinatazaka46", now=DEC)
    world.fact_reads.clear()
    await feed.feed_service("hinatazaka46", now=DEC)
    assert [r[0] for r in world.fact_reads] == [OTHER]


def test_reset_for_tests_clears_the_module_state():
    feed._running.add("a")
    feed._again.add("a")
    feed._memo[("a", 1, "b")] = ("m", "s", ())
    feed._told.add(("a", "off"))
    feed._reset_for_tests()
    assert not (feed._running or feed._again or feed._memo or feed._told)


# --- scheduling ----------------------------------------------------------------------


@pytest.mark.asyncio
async def test_request_service_safely_schedules_and_swallows(world, monkeypatch):
    scheduled = []
    monkeypatch.setattr(
        feed,
        "track_background_task",
        lambda coro, name: scheduled.append(name) or coro.close(),
    )
    feed.request_service_safely("hinatazaka46")
    assert scheduled == ["faces_feed"]

    def boom(coro, name):  # does not close it: the caller must
        raise RuntimeError("invented")

    monkeypatch.setattr(feed, "track_background_task", boom)
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        with capture_logs() as logs:
            feed.request_service_safely("hinatazaka46")
        gc.collect()
    assert not [w for w in caught if "never awaited" in str(w.message)]
    assert logs == [
        {
            "event": "faces.feed_failed",
            "service": "hinatazaka46",
            "error_type": "RuntimeError",
            "log_level": "warning",
        }
    ]


@pytest.mark.asyncio
async def test_request_service_safely_runs_a_feed(world, monkeypatch):
    monkeypatch.setattr(feed, "_now", lambda: DEC)
    tasks = []
    real = feed.track_background_task
    monkeypatch.setattr(
        feed,
        "track_background_task",
        lambda coro, name: tasks.append(real(coro, name=name)),
    )
    feed.request_service_safely("hinatazaka46")
    assert await tasks[0] == 2
    assert world.calls == [(P_OSHI, ["月島ねね"]), (P_BACKGROUND, ["星野あおい"])]


@pytest.mark.asyncio
async def test_feed_service_failures_are_logged_not_raised(world, monkeypatch):
    async def broken(sdd):
        raise OSError("invented")

    # in the season, or the feed stops at off_season before the code under test
    monkeypatch.setattr(feed, "_now", lambda: DEC)
    monkeypatch.setattr(feed.mi, "list_members", broken)
    with capture_logs() as logs:
        assert await feed._feed_logged("hinatazaka46") == 0
    assert logs[-1] == {
        "event": "faces.feed_failed",
        "service": "hinatazaka46",
        "error_type": "OSError",
        "log_level": "warning",
    }


@pytest.mark.asyncio
async def test_overlapping_requests_coalesce_into_one_more_pass(monkeypatch):
    gate = asyncio.Event()
    runs: list[str] = []

    async def slow_feed(service, *, now, year=None):
        runs.append(service)
        if len(runs) == 1:
            await gate.wait()
        return 1

    monkeypatch.setattr(feed, "feed_service", slow_feed)
    first = asyncio.create_task(feed._feed_guarded("hinatazaka46"))
    await asyncio.sleep(0)
    assert runs == ["hinatazaka46"]
    with capture_logs() as logs:
        # Two more syncs end while the first feed runs: one more pass, not two.
        assert await feed._feed_guarded("hinatazaka46") == 0
        assert await feed._feed_guarded("hinatazaka46") == 0
    assert [e["outcome"] for e in feed_events(logs)] == ["coalesced", "coalesced"]
    # Another service is not held back.
    assert await feed._feed_guarded("sakurazaka46") == 1
    gate.set()
    assert await first == 2  # the first pass and the one coalesced pass
    assert runs == ["hinatazaka46", "sakurazaka46", "hinatazaka46"]
    assert feed._running == set() and feed._again == set()


@pytest.mark.asyncio
async def test_the_guard_is_released_when_a_feed_is_cancelled(monkeypatch):
    async def hang(service, *, now, year=None):
        await asyncio.Event().wait()

    monkeypatch.setattr(feed, "feed_service", hang)
    task = asyncio.create_task(feed._feed_guarded("hinatazaka46"))
    await asyncio.sleep(0)
    await feed._feed_guarded("hinatazaka46")  # coalesced
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert feed._running == set() and feed._again == set()


@pytest.mark.asyncio
async def test_startup_feeds_oshi_services_first_in_season(world, monkeypatch):
    order = []

    async def fake_feed(service, *, now, year=None):
        order.append(service)
        return 1

    async def oshi_services():
        return ["sakurazaka46"]

    monkeypatch.setattr(feed, "feed_service", fake_feed)
    monkeypatch.setattr(feed, "_oshi_services", oshi_services)
    monkeypatch.setattr(feed, "_now", lambda: DEC)
    with capture_logs() as logs:
        assert (
            await feed.feed_at_startup(["hinatazaka46", "sakurazaka46"], delay_s=0) == 2
        )
        assert order == ["sakurazaka46", "hinatazaka46"]
        monkeypatch.setattr(feed, "_now", lambda: JUL)
        assert await feed.feed_at_startup(["hinatazaka46"], delay_s=0) == 0
    assert order == ["sakurazaka46", "hinatazaka46"]
    assert [e for e in logs if e["event"] == "faces.feed_startup"] == [
        {
            "event": "faces.feed_startup",
            "outcome": "done",
            "services": 2,
            "jobs": 2,
            "log_level": "info",
        },
        {"event": "faces.feed_startup", "outcome": "off_season", "log_level": "info"},
    ]


@pytest.mark.asyncio
async def test_startup_feeds_every_service_when_the_oshi_cannot_be_read(
    monkeypatch,
):
    order = []

    async def fake_feed(service, *, now, year=None):
        order.append(service)
        return 1

    async def broken():
        raise OSError("invented")

    monkeypatch.setattr(feed, "feed_service", fake_feed)
    monkeypatch.setattr(feed, "_oshi_services", broken)
    monkeypatch.setattr(feed, "_now", lambda: DEC)
    with capture_logs() as logs:
        assert (
            await feed.feed_at_startup(["hinatazaka46", "sakurazaka46"], delay_s=0) == 2
        )
    assert order == ["hinatazaka46", "sakurazaka46"]
    assert {
        "event": "faces.feed_failed",
        "stage": "oshi_services",
        "error_type": "OSError",
        "log_level": "warning",
    } in logs


@pytest.mark.asyncio
async def test_a_changed_subscriptions_file_reads_every_member_again(world, tmp_path):
    """The memo key folds the stat of ``subscriptions.json`` (streaks, starts)."""
    await feed.feed_service("hinatazaka46", now=DEC)
    world.fact_reads.clear()
    subs = tmp_path / "memories" / "subscriptions.json"
    subs.parent.mkdir(parents=True, exist_ok=True)
    subs.write_text("{}", encoding="utf-8")
    await feed.feed_service("hinatazaka46", now=DEC)
    assert len(world.fact_reads) == 3
    world.fact_reads.clear()
    await feed.feed_service("hinatazaka46", now=DEC)
    assert world.fact_reads == []  # unchanged since: remembered again


@pytest.mark.asyncio
async def test_startup_waits_its_delay_before_feeding(monkeypatch):
    loop = asyncio.get_running_loop()
    started = loop.time()
    fed_after: list[float] = []

    async def no_oshi():
        return []

    async def fake_feed(service, *, now, year=None):
        fed_after.append(loop.time() - started)
        return 0

    monkeypatch.setattr(feed, "_now", lambda: DEC)
    monkeypatch.setattr(feed, "_oshi_services", no_oshi)
    monkeypatch.setattr(feed, "feed_service", fake_feed)
    assert await feed.feed_at_startup(["hinatazaka46"], delay_s=0.004) == 0
    assert len(fed_after) == 1 and fed_after[0] >= 0.004
    assert feed.STARTUP_DELAY_S == 60.0


@pytest.mark.asyncio
async def test_oshi_services_come_from_the_settings(monkeypatch):
    from backend.services import media_pregen

    async def fake():
        return ["sakurazaka46"]

    monkeypatch.setattr(media_pregen, "default_oshi_services", fake)
    assert await feed._oshi_services() == ["sakurazaka46"]


def test_default_clock_is_aware_utc():
    assert feed._now().tzinfo is timezone.utc
