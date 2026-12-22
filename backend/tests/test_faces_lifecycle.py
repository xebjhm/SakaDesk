"""The face worker's lifecycle in the app (spec §6.5): started at start-up, stopped at shutdown."""

from __future__ import annotations

import gc
import warnings

import pytest
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

import backend.main as m
from backend.services import background_tasks, media_pregen, sync_coordinator
from backend.services.memories.faces import feed
from backend.services.memories.faces import worker as face_worker
from backend.tests.faces_fakes import FakeEngine, stop_workers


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
    i = stops.index(m._stop_face_worker)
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
    # One "stopped" line: from the stop hook, or from the thread itself when
    # it saw the app's shutdown flag first (a race either way round).
    stopped = [
        e for e in logs if e["event"] == "faces.state" and e["state"] == "stopped"
    ]
    assert len(stopped) == 1 and stopped[0].get("abandoned", False) is False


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
        "stage": "start",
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
    with capture_logs() as logs:
        await m._start_face_worker(["hinatazaka46"])  # does not raise
    failed = [
        (e["stage"], e["error_type"], e["log_level"])
        for e in logs
        if e["event"] == "faces_worker_start_failed"
    ]
    assert failed == [
        ("start", "RuntimeError", "warning"),
        ("cleanup", "OSError", "warning"),
    ]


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
    with capture_logs() as logs:
        with TestClient(m.app):
            pass
    assert order == ["faces", "drain"]
    # The error log names this hook, not a bare "stop".
    (ev,) = [e for e in logs if e.get("hook") == "_stop_face_worker"]
    assert ev["log_level"] == "error"


@pytest.mark.asyncio
async def test_the_stop_hook_returns_quietly_when_the_faces_cannot_be_imported(
    monkeypatch,
):
    """numpy (or the face store) cannot be imported: no worker ran, nothing to stop."""
    import sys

    import backend.services.memories.faces as faces_pkg

    monkeypatch.delattr(faces_pkg, "worker")
    monkeypatch.setitem(sys.modules, "backend.services.memories.faces.worker", None)
    with capture_logs() as logs:
        await m._stop_face_worker()  # does not raise
    assert [
        (e["event"], e["reason"], e["error_type"], e["log_level"]) for e in logs
    ] == [("faces_worker_stop_skipped", "import_failed", "ModuleNotFoundError", "info")]


@pytest.mark.asyncio
async def test_a_failure_before_the_start_is_contained_too(monkeypatch):
    from backend.services import sync_coordinator as sc

    def broken():
        raise RuntimeError("invented")

    monkeypatch.setattr(sc, "get_coordinator", broken)
    with capture_logs() as logs:
        await m._start_face_worker(["hinatazaka46"])  # does not raise
    assert face_worker.active() is None
    assert [
        (e["stage"], e["error_type"])
        for e in logs
        if e["event"] == "faces_worker_start_failed"
    ] == [("start", "RuntimeError")]


@pytest.mark.asyncio
async def test_a_start_up_feed_that_cannot_be_scheduled_keeps_the_worker(
    monkeypatch,
):
    def boom(coro, *, name):  # does not close it: the caller must
        raise RuntimeError("invented")

    monkeypatch.setattr(background_tasks, "track_background_task", boom)
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        with capture_logs() as logs:
            await m._start_face_worker(["hinatazaka46"])
        gc.collect()
    assert not [w for w in caught if "never awaited" in str(w.message)]
    w = face_worker.active()
    assert w is not None and w.available()  # syncs and recaps still feed it
    assert [
        (e["stage"], e["error_type"])
        for e in logs
        if e["event"] == "faces_worker_start_failed"
    ] == [("feed", "RuntimeError")]
    await face_worker.stop()


def test_a_worker_whose_singleton_was_reset_is_still_stopped():
    """Proves the helper the root conftest's teardown calls (``stop_workers``).

    A worker whose singleton was reset by another fixture is still stopped
    and joined. That the conftest calls the helper is read in its code, not
    tested here.
    """
    w = face_worker.start()
    face_worker._reset_for_tests()  # what another fixture may do first
    assert w.thread is not None and w.thread.is_alive()
    stop_workers([w])
    assert not w.thread.is_alive() and not w.available()
