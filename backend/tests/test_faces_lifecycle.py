"""The face worker's lifecycle in the app (spec §6.5): started at start-up, stopped at shutdown."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

import backend.main as m
from backend.services import background_tasks, media_pregen, sync_coordinator
from backend.services.memories.faces import feed
from backend.services.memories.faces import worker as face_worker
from backend.tests.faces_fakes import FakeEngine


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    """Restore the shutdown flag and the worker singleton; never start real schedulers."""
    from backend.services import auto_sync_scheduler, shutdown_state
    from backend.services.memories import notify_scheduler

    class Fake:
        def __init__(self, services):
            pass

        def start(self):
            pass

        async def stop(self):
            pass

    monkeypatch.setattr(auto_sync_scheduler, "AutoSyncScheduler", Fake)
    monkeypatch.setattr(notify_scheduler, "MemoriesNotifyScheduler", Fake)
    monkeypatch.setattr(media_pregen, "start", lambda services: None)
    face_worker._reset_for_tests()
    yield
    # The conftest's _hermetic_face_worker stops a worker left behind.
    shutdown_state.reset_for_tests()


def allow(monkeypatch):
    from backend.services import auto_sync_scheduler

    monkeypatch.setattr(auto_sync_scheduler, "scheduler_allowed_in_env", lambda: True)


def fake_start(monkeypatch, seen):
    """``worker.start`` (a fake engine: see the conftest), recording the coordinator."""
    real = face_worker.start

    def start(**kwargs):
        seen.append(sync_coordinator._coordinator is not None)
        return real(**kwargs)

    monkeypatch.setattr(face_worker, "start", start)


def test_under_pytest_the_worker_is_never_started():
    with capture_logs() as logs:
        with TestClient(m.app):
            assert face_worker.active() is None
            stops = list(m._writer_stops)
    assert {
        "event": "faces_worker_skipped",
        "reason": "env",
        "log_level": "info",
    } in logs
    # Stopped after the thumbnail worker, before tracked tasks drain.
    i = stops.index(face_worker.stop)
    assert (
        stops.index(media_pregen.stop)
        < i
        < stops.index(background_tasks.drain_background_tasks)
    )


def test_started_at_startup_and_stopped_at_shutdown(monkeypatch):
    allow(monkeypatch)
    seen: list[bool] = []
    fake_start(monkeypatch, seen)
    fed: list[list[str]] = []

    async def startup_feed(services):
        fed.append(list(services))
        return 0

    monkeypatch.setattr(feed, "feed_at_startup", startup_feed)
    with capture_logs() as logs:
        with TestClient(m.app):
            w = face_worker.active()
            assert w is not None and w.available() and w.thread is not None
    assert seen == [True]  # the coordinator its busy check reads exists first
    assert fed and "hinatazaka46" in fed[0]
    assert face_worker.active() is None  # the shutdown hook ran
    assert not w.available() and not w.thread.is_alive()
    assert {
        "event": "faces.state",
        "state": "stopped",
        "abandoned": False,
        "log_level": "info",
    } in logs


@pytest.mark.asyncio
async def test_a_second_start_keeps_the_one_worker(monkeypatch):
    seen: list[bool] = []
    fake_start(monkeypatch, seen)
    fed: list[str] = []

    async def startup_feed(services):
        fed.append("x")
        return 0

    monkeypatch.setattr(feed, "feed_at_startup", startup_feed)
    await m._start_face_worker(["hinatazaka46"])
    first = face_worker.active()
    await m._start_face_worker(["hinatazaka46"])
    assert face_worker.active() is first
    await face_worker.stop()


def test_a_failed_start_leaves_faces_off_and_the_app_up(monkeypatch):
    allow(monkeypatch)

    def no_thread(**kwargs):
        raise RuntimeError("can't start new thread")

    fed: list[str] = []

    async def startup_feed(services):
        fed.append("x")
        return 0

    monkeypatch.setattr(face_worker, "start", no_thread)
    monkeypatch.setattr(feed, "feed_at_startup", startup_feed)
    with capture_logs() as logs:
        with TestClient(m.app) as client:
            assert client.get("/health").status_code == 200
            assert face_worker.active() is None
    assert fed == []
    (ev,) = [e for e in logs if e["event"] == "faces_worker_start_failed"]
    assert ev == {
        "event": "faces_worker_start_failed",
        "error_type": "RuntimeError",
        "log_level": "warning",
    }


@pytest.mark.asyncio
async def test_a_thread_that_cannot_start_clears_the_half_started_worker(monkeypatch):
    real = face_worker.start

    def broken_thread(**kwargs):
        raise RuntimeError("can't start new thread")

    monkeypatch.setattr(
        face_worker,
        "start",
        lambda: real(engine_factory=FakeEngine, thread_factory=broken_thread),
    )
    with capture_logs() as logs:
        await m._start_face_worker(["hinatazaka46"])
    assert face_worker.active() is None  # no worker that never runs stays active
    assert [
        e["error_type"] for e in logs if e["event"] == "faces_worker_start_failed"
    ] == ["RuntimeError"]


@pytest.mark.asyncio
async def test_a_failing_cleanup_after_a_failed_start_is_swallowed(monkeypatch):
    def boom(**kwargs):
        raise RuntimeError("invented")

    async def stop_boom():
        raise OSError("invented")

    monkeypatch.setattr(face_worker, "start", boom)
    monkeypatch.setattr(face_worker, "stop", stop_boom)
    await m._start_face_worker(["hinatazaka46"])  # does not raise


def test_a_failing_stop_never_blocks_the_rest_of_shutdown(monkeypatch):
    allow(monkeypatch)
    order: list[str] = []

    async def stop_boom():
        order.append("faces")
        raise RuntimeError("invented")

    async def drain(timeout: float = 5.0):
        order.append("drain")

    async def startup_feed(services):
        return 0

    monkeypatch.setattr(face_worker, "start", lambda: None)
    monkeypatch.setattr(face_worker, "stop", stop_boom)
    monkeypatch.setattr(background_tasks, "drain_background_tasks", drain)
    monkeypatch.setattr(feed, "feed_at_startup", startup_feed)
    with TestClient(m.app):
        pass
    assert order == ["faces", "drain"]
