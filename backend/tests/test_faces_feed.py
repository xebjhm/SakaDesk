"""When the face worker is fed (spec §6.5 a–c)."""

from __future__ import annotations

import asyncio
import sqlite3
from datetime import date, datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from structlog.testing import capture_logs

from backend.services.memories.faces import feed
from backend.services.memories.faces.worker import P_BACKGROUND, P_OSHI, P_PICK, FaceJob

DEC = datetime(2026, 12, 5, 3, 0, tzinfo=timezone.utc)
JUL = datetime(2026, 7, 5, 3, 0, tzinfo=timezone.utc)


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
    rec.fresh = set()  # member dirs whose files are all analysed already
    rec.broken = set()  # member dirs whose store read raises
    monkeypatch.setattr(feed.face_worker, "active", lambda: rec)
    monkeypatch.setattr(feed.people, "service_data_dir", lambda service: tmp_path)
    monkeypatch.setattr(feed.people, "person_key", lambda s: s.name_norm)

    async def members(sdd):
        return [person("星野あおい"), person("月島ねね"), person("雲井みかん")]

    async def oshi(service):
        return {"月島ねね"}

    async def facts(sdd, s):
        return [s.name_norm]

    def pending(jobs, model):
        md = jobs[0].member_dir
        rec.pending_calls.append((md, model))
        if md in rec.broken:
            raise sqlite3.OperationalError("database is locked")
        return [] if md in rec.fresh else list(jobs)

    monkeypatch.setattr(feed.mi, "list_members", members)
    monkeypatch.setattr(feed.oshi_mod, "oshi_names", oshi)
    monkeypatch.setattr(feed.mf, "get_person_facts", facts)
    monkeypatch.setattr(
        feed.ri,
        "window_items",
        lambda tagged, y, now: tagged * (0 if tagged[0] == "雲井みかん" else 200),
    )
    monkeypatch.setattr(
        feed.ri,
        "face_jobs_for",
        lambda sdd, s, tagged, y, now: [
            FaceJob(
                "photo", str(sdd), s.name_norm, f"{s.name_norm}/1.jpg", sdd / "1.jpg"
            )
        ],
    )
    monkeypatch.setattr(feed.ri, "pending_jobs", pending)
    return rec


def feed_events(logs):
    return [e for e in logs if e["event"] == "faces.feed"]


def test_season_year():
    assert feed.season_year(date(2026, 12, 1)) == 2026
    assert feed.season_year(date(2027, 1, 31)) == 2026
    assert feed.season_year(date(2026, 11, 30)) is None
    assert feed.season_year(date(2027, 2, 1)) is None


@pytest.mark.asyncio
async def test_oshi_first_and_only_recap_tiers(world):
    with capture_logs() as logs:
        assert await feed.feed_service("hinatazaka46", now=DEC) == 2
    assert world.calls == [(P_OSHI, ["月島ねね"]), (P_BACKGROUND, ["星野あおい"])]
    # Only the recap-tier members' lists are filtered, with the worker's model.
    assert world.pending_calls == [
        ("月島ねね", "fake-model:1"),
        ("星野あおい", "fake-model:1"),
    ]
    (ev,) = feed_events(logs)
    assert ev == {
        "event": "faces.feed",
        "service": "hinatazaka46",
        "year": 2026,
        "members": 2,
        "pool": 2,
        "jobs": 2,
        "store_failed": 0,
        "outcome": "queued",
        "log_level": "info",
    }


@pytest.mark.asyncio
async def test_the_season_is_read_in_jst(world):
    # 2026-11-30 16:00 UTC is already Dec 1 in Japan.
    late_nov = datetime(2026, 11, 30, 16, 0, tzinfo=timezone.utc)
    assert await feed.feed_service("hinatazaka46", now=late_nov) == 2


@pytest.mark.asyncio
async def test_an_analysed_archive_queues_nothing(world):
    world.fresh = {"月島ねね", "星野あおい"}
    with capture_logs() as logs:
        assert await feed.feed_service("hinatazaka46", now=DEC) == 0
    assert world.calls == []  # nothing to do: the worker is not even asked
    (ev,) = feed_events(logs)
    assert (ev["members"], ev["pool"], ev["jobs"], ev["outcome"]) == (2, 2, 0, "queued")


@pytest.mark.asyncio
async def test_a_store_error_skips_one_member_only(world):
    world.broken = {"月島ねね"}
    with capture_logs() as logs:
        assert await feed.feed_service("hinatazaka46", now=DEC) == 1
    assert world.calls == [(P_BACKGROUND, ["星野あおい"])]
    (ev,) = feed_events(logs)
    assert (ev["members"], ev["pool"], ev["jobs"], ev["store_failed"]) == (1, 1, 1, 1)


@pytest.mark.asyncio
async def test_a_worker_turned_off_mid_feed_stops_the_feed(world):
    def enqueue_then_stop(jobs, priority):
        world.calls.append((priority, [j.member_dir for j in jobs]))
        world.ok = False
        return len(jobs)

    world.enqueue = enqueue_then_stop
    with capture_logs() as logs:
        assert await feed.feed_service("hinatazaka46", now=DEC) == 1
    assert world.calls == [(P_OSHI, ["月島ねね"])]
    (ev,) = feed_events(logs)
    assert (ev["members"], ev["jobs"], ev["outcome"]) == (1, 1, "stopped")


@pytest.mark.asyncio
async def test_nothing_is_fed_off_season_or_without_a_worker(world, monkeypatch):
    with capture_logs() as logs:
        assert await feed.feed_service("hinatazaka46", now=JUL) == 0
        assert (
            await feed.feed_service("hinatazaka46", now=JUL, year=2025) == 2
        )  # an explicit year
        world.ok = False
        assert await feed.feed_service("hinatazaka46", now=DEC) == 0
        monkeypatch.setattr(feed.face_worker, "active", lambda: None)
        assert await feed.feed_service("hinatazaka46", now=DEC) == 0
    outcomes = [e["outcome"] for e in feed_events(logs)]
    assert outcomes == ["off_season", "queued", "off", "off"]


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

    def boom(coro, name):
        coro.close()
        raise RuntimeError("invented")

    monkeypatch.setattr(feed, "track_background_task", boom)
    with capture_logs() as logs:
        feed.request_service_safely("hinatazaka46")
    assert (
        logs[0]["event"] == "faces.feed_failed"
        and logs[0]["error_type"] == "RuntimeError"
    )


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

    monkeypatch.setattr(feed.mi, "list_members", broken)
    with capture_logs() as logs:
        assert await feed._feed_logged("hinatazaka46") == 0
    assert logs[-1]["event"] == "faces.feed_failed"
    assert logs[-1]["error_type"] == "OSError"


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
    assert await feed.feed_at_startup(["hinatazaka46", "sakurazaka46"], delay_s=0) == 2
    assert order == ["sakurazaka46", "hinatazaka46"]
    monkeypatch.setattr(feed, "_now", lambda: JUL)
    assert await feed.feed_at_startup(["hinatazaka46"], delay_s=0) == 0
    assert order == ["sakurazaka46", "hinatazaka46"]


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


def test_photo_job_and_request(world, tmp_path):
    job = feed.photo_job(tmp_path, "room", "messages\\a\\b\\picture\\1.jpg")
    assert job == FaceJob(
        "photo",
        str(tmp_path),
        "room",
        "messages/a/b/picture/1.jpg",
        tmp_path / "messages/a/b/picture/1.jpg",
    )
    assert feed.photo_job(tmp_path, "room", "..\\escape.jpg") is None
    assert feed.request_photo(job) and world.calls[-1] == (P_PICK, ["room"])
    world.ok = False
    assert not feed.request_photo(job)


def test_request_photo_without_a_worker(monkeypatch, tmp_path):
    monkeypatch.setattr(feed.face_worker, "active", lambda: None)
    job = feed.photo_job(tmp_path, "room", "a/1.jpg")
    assert isinstance(job, FaceJob) and isinstance(job.path, Path)
    assert feed.request_photo(job) is False
