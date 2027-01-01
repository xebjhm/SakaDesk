"""Tests for POST /api/app/quit and the quit handler registry."""

import threading

import pytest
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

from backend.main import app
from backend.services import app_control

client = TestClient(app)


@pytest.fixture(autouse=True)
def _reset_app_control():
    """No handler or request survives from one test to the next."""
    app_control._reset_for_tests()
    yield
    app_control._reset_for_tests()


def test_quit_runs_the_registered_handler_once():
    release = threading.Event()
    done = threading.Event()
    calls: list[bool] = []

    def handler() -> None:
        # Released only after both answers: run inside the request, this
        # would time out and record False.
        calls.append(release.wait(timeout=5))
        done.set()

    app_control.register_quit(handler)
    with capture_logs() as logs:
        first = client.post("/api/app/quit")
        second = client.post("/api/app/quit")
    release.set()

    assert done.wait(timeout=5)
    assert calls == [True]
    for res in (first, second):
        assert res.status_code == 202
        assert res.json() == {"status": "quitting"}
    requested = [e for e in logs if e["event"] == "app_quit_requested"]
    assert [e["origin"] for e in requested] == ["api", "api"]
    skipped = [e for e in logs if e["event"] == "app_quit_skipped"]
    assert [e["reason"] for e in skipped] == ["already_requested"]


def test_quit_without_a_handler_answers_503():
    with capture_logs() as logs:
        res = client.post("/api/app/quit")

    assert res.status_code == 503
    assert res.json()["code"] == "quit_unavailable"
    assert [e["event"] for e in logs if e["event"].startswith("app_quit")] == [
        "app_quit_requested",
        "app_quit_unavailable",
    ]


def test_a_failing_quit_handler_is_logged_and_can_be_retried():
    workers: list[threading.Thread] = []
    started = threading.Semaphore(0)

    def handler() -> None:
        workers.append(threading.current_thread())
        started.release()
        raise RuntimeError("boom")

    app_control.register_quit(handler)
    with capture_logs() as logs:
        for attempt in range(2):
            assert app_control.request_quit() is True
            assert started.acquire(timeout=5)
            workers[attempt].join(timeout=5)
            assert not workers[attempt].is_alive()

    assert len(workers) == 2
    failed = [e for e in logs if e["event"] == "app_quit_failed"]
    assert [e["error_type"] for e in failed] == ["RuntimeError", "RuntimeError"]


def test_a_foreign_origin_cannot_quit():
    ran = threading.Event()
    app_control.register_quit(ran.set)

    res = client.post("/api/app/quit", headers={"Origin": "http://evil.example"})

    assert res.status_code == 403
    assert not ran.wait(timeout=0.2)
