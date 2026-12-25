"""The lifespan's shutdown stays inside its time budget and lets a renewal end.

The numbers and their sum are in ``desktop_runtime`` (``SERVER_JOIN_TIMEOUT_S``);
``tests/test_desktop_failures.py`` checks that they add up.
"""

from __future__ import annotations

import asyncio
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

import backend.main as m
from backend.services import desktop_runtime as dr
from backend.services import refresh_gate, shutdown_state

SECRET_PATH = "C:\\Users\\さくら太郎🌸\\AppData"


@pytest.fixture(autouse=True)
def _restore_shutdown_state(monkeypatch):
    """No deadline or shutdown flag leaks into or out of a test."""
    monkeypatch.setattr(m, "_stop_deadline", None)
    yield
    shutdown_state.reset_for_tests()


def _by_event(logs, event):
    return [entry for entry in logs if entry["event"] == event]


def test_a_step_that_hangs_is_left_behind_and_named():
    async def scenario():
        release = asyncio.Event()
        ended = await dr.run_shutdown_step("blog.stop", release.wait, 0.01)
        running = dr.running_shutdown_steps()
        release.set()
        while dr.running_shutdown_steps():
            await asyncio.sleep(0)
        await asyncio.sleep(0)
        return ended, running

    with capture_logs() as logs:
        ended, running = asyncio.run(scenario())
    assert ended is False and running == ["blog.stop"]
    (entry,) = _by_event(logs, "shutdown_step_timed_out")
    assert entry["log_level"] == "error" and entry["step"] == "blog.stop"
    (late,) = _by_event(logs, "shutdown_step_ended_late")
    assert late["cancelled"] is False and late["error_type"] is None


def test_a_step_that_raises_still_raises():
    async def broken():
        raise RuntimeError("停止失敗")

    with pytest.raises(RuntimeError):
        asyncio.run(dr.run_shutdown_step("x.stop", broken, 5))
    assert dr.running_shutdown_steps() == []


def test_a_hung_writer_does_not_keep_the_others_or_the_drain_from_running(monkeypatch):
    """Out of time, later hooks are still told to stop and the drain has its own."""
    stopped: list[str] = []

    async def hangs():
        await asyncio.Event().wait()

    async def told_to_stop():
        stopped.append("search")

    async def drain_background_tasks():
        for _ in range(20):  # needs more than one turn of the loop
            await asyncio.sleep(0)
        stopped.append("drain")

    drain_background_tasks.__module__ = "backend.services.background_tasks"

    async def scenario():
        monkeypatch.setattr(
            m, "_stop_deadline", asyncio.get_running_loop().time() + 0.01
        )
        await m.quiesce_writers()

    monkeypatch.setattr(
        m, "_writer_stops", [hangs, told_to_stop, drain_background_tasks]
    )
    with capture_logs() as logs:
        asyncio.run(asyncio.wait_for(scenario(), timeout=10))
    assert stopped == ["search", "drain"]
    timed_out = [e["step"] for e in _by_event(logs, "shutdown_step_timed_out")]
    assert any(step.endswith(".hangs") for step in timed_out)
    assert m._DRAIN_HOOK not in timed_out


def test_the_drain_hook_is_recognised_by_its_name():
    from backend.services.background_tasks import drain_background_tasks

    assert m._step_name(drain_background_tasks) == m._DRAIN_HOOK


def test_outside_the_lifespan_shutdown_a_writer_has_no_limit(monkeypatch):
    """The in-app upgrade needs every writer to have ended, however long it takes."""
    limits: list[float | None] = []

    async def record(_name, _step, limit_s):
        limits.append(limit_s)
        return True

    async def stop():
        pass

    monkeypatch.setattr(m, "run_shutdown_step", record)
    monkeypatch.setattr(m, "_writer_stops", [stop])
    asyncio.run(m.quiesce_writers())
    assert limits == [None]


def test_the_shutdown_waits_for_a_renewal_in_flight():
    async def scenario():
        order: list[str] = []
        renewing, server_answered = asyncio.Event(), asyncio.Event()

        async def renewal():
            async with refresh_gate.hold("hinatazaka46"):
                renewing.set()
                await server_answered.wait()
                order.append("cookie_saved")

        task = asyncio.create_task(renewal())
        await renewing.wait()
        services = ["hinatazaka46", "sakurazaka46"]
        wait = asyncio.create_task(m._wait_for_renewals(services))
        wait.add_done_callback(lambda _t: order.append("shutdown_goes_on"))
        await asyncio.sleep(0)
        assert not wait.done()
        server_answered.set()
        await asyncio.gather(task, wait)
        await asyncio.sleep(0)
        return order

    with capture_logs() as logs:
        assert asyncio.run(scenario()) == ["cookie_saved", "shutdown_goes_on"]
    assert not _by_event(logs, "shutdown_renewal_wait_timed_out")


def test_a_renewal_that_hangs_does_not_block_the_shutdown(monkeypatch):
    monkeypatch.setattr(m, "RENEWAL_WAIT_S", 0.01)

    async def scenario():
        async with refresh_gate.hold("hinatazaka46"):
            await m._wait_for_renewals(["hinatazaka46", "sakurazaka46"])

    with capture_logs() as logs:
        asyncio.run(asyncio.wait_for(scenario(), timeout=10))
    (entry,) = _by_event(logs, "shutdown_renewal_wait_timed_out")
    assert entry["services"] == ["hinatazaka46"]


def test_the_lifespan_waits_for_renewals_before_it_stops_anything(monkeypatch):
    from backend.services import call_popup

    order: list[str] = []
    limits: list[float | None] = []

    async def renewals(services):
        assert shutdown_state.is_shutting_down()
        order.append("renewals")

    async def popup_shutdown(_self):
        order.append("popup")

    async def quiesce():
        limits.append(m._stop_time_left())
        order.append("quiesce")

    monkeypatch.setattr(m, "_wait_for_renewals", renewals)
    monkeypatch.setattr(m, "quiesce_writers", quiesce)
    monkeypatch.setattr(
        type(call_popup.get_call_popup_controller()), "shutdown", popup_shutdown
    )
    with TestClient(m.app):
        assert order == [] and m._stop_deadline is None
    assert order == ["renewals", "popup", "quiesce"]
    assert m._stop_deadline is None  # a later upgrade or start has no limit
    (limit,) = limits
    assert limit is not None and 0 < limit <= dr.STOP_STEPS_S


def test_a_data_lock_timeout_logs_no_path(monkeypatch):
    class HeldLock:
        def __init__(self) -> None:
            self.path = Path(SECRET_PATH)

        def acquire(self, timeout):
            return False

        def release(self):
            pass

    monkeypatch.setattr(m, "data_lock", HeldLock())
    monkeypatch.setattr(m, "get_app_data_dir", lambda: Path(SECRET_PATH))
    with capture_logs() as logs:
        with TestClient(m.app):
            pass
    (entry,) = _by_event(logs, "data_dir_lock_acquire_timed_out")
    assert entry["waited_s"] == m.DATA_LOCK_TIMEOUT_S
    assert "さくら太郎" not in str(entry)
