"""The slow-request breadcrumb (``backend/services/memories/request_timing.py``)."""

from __future__ import annotations

import asyncio
import contextvars
import threading
from datetime import datetime, timezone
from unittest.mock import patch

import pytest
import time_machine
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

from backend.main import app
from backend.services import app_state
from backend.services.memories import hub, memoir, request_timing
from backend.services.memories import index as mi
from backend.services.memories import oshi as oshi_mod
from backend.tests.memories_archive import msg, write_room, write_side_inputs

SERVICE = "hinatazaka46"
SVC_NAME = "日向坂46"
NOW = datetime(2026, 11, 10, 3, 0, tzinfo=timezone.utc)
EVENT = "memories.api.slow"
FIELDS = {
    "event",
    "log_level",
    "route",
    "total_ms",
    "phases",
    "hops",
    "queue_ms",
    "run_ms",
    "cpu_ms",
    "resume_ms",
    "connects",
    "connect_ms",
    "row_lock_ms",
    "room_lock_ms",
}

client = TestClient(app)


def slow_lines(logs):
    return [e for e in logs if e["event"] == EVENT]


def wait(seconds: float) -> None:
    """Block the calling thread (a worker's work, or a held event loop)."""
    threading.Event().wait(seconds)


@pytest.fixture
def every_request(monkeypatch):
    """Log the line for every request, however fast."""
    monkeypatch.setattr(request_timing, "SLOW_MS", 0)


@pytest.fixture
def svc(tmp_path, monkeypatch):
    mi.set_db_path(tmp_path / "idx.db")
    app_state.set_db_path(tmp_path / "app.db")
    app_state.init_db()
    sdir = tmp_path / "out" / SVC_NAME

    async def no_oshi(service):
        return set()

    monkeypatch.setattr(oshi_mod, "oshi_names", no_oshi)
    write_room(
        sdir,
        "34 空野 ひかり",
        "58 空野 ひかり",
        [msg(1, "2026-11-09T03:00:00Z", content="おはよう")],
    )
    write_room(
        sdir,
        "40 雲井 つばさ",
        "64 雲井 つばさ",
        [msg(2, "2026-11-09T04:00:00Z", content="こんにちは")],
    )
    write_side_inputs(sdir)
    return sdir


# --- the line ---------------------------------------------------------------------


def test_a_fast_request_logs_nothing():
    with capture_logs() as logs:
        with request_timing.request_probe("hub_route"):
            request_timing.phase("list")
    assert slow_lines(logs) == []


def test_a_request_at_the_threshold_logs_one_line(monkeypatch):
    monkeypatch.setattr(request_timing, "SLOW_MS", 30)
    with capture_logs() as logs:
        with request_timing.request_probe("hub_route"):
            wait(0.06)
        with request_timing.request_probe("memoir_members"):
            pass
    (line,) = slow_lines(logs)
    assert line["route"] == "hub_route" and line["total_ms"] >= 30
    assert line["log_level"] == "info"


def test_the_line_holds_codes_counts_and_milliseconds_only(every_request):
    with capture_logs() as logs:
        with request_timing.request_probe("recap_members"):
            request_timing.phase("list")
    (line,) = slow_lines(logs)
    assert set(line) == FIELDS
    assert line["route"] == "recap_members"
    assert list(line["phases"]) == ["start", "list"]
    numbers = [v for k, v in line.items() if k not in ("event", "log_level", "route")]
    numbers.remove(line["phases"])
    numbers += list(line["phases"].values())
    assert all(type(v) is int and v >= 0 for v in numbers)


def test_phases_split_the_total_in_the_order_they_ran(every_request):
    with capture_logs() as logs:
        with request_timing.request_probe("hub_route"):
            wait(0.02)
            request_timing.phase("list")
            wait(0.04)
            request_timing.phase("view")
            request_timing.phase("list")  # a name used twice adds up
            wait(0.02)
    (line,) = slow_lines(logs)
    phases = line["phases"]
    assert list(phases) == ["start", "list", "view"]
    assert phases["start"] >= 10 and phases["list"] >= 40
    assert phases["view"] < phases["list"]
    assert abs(sum(phases.values()) - line["total_ms"]) <= 3


def test_reports_outside_a_request_are_ignored():
    request_timing.phase("list")
    request_timing.connected(0.0)
    request_timing.lock_waited(request_timing.LOCK_ROW, 0.0)


def test_a_probe_closed_from_another_context_is_a_debug_line(every_request):
    scope = request_timing.request_probe("hub_route")
    contextvars.copy_context().run(scope.__enter__)
    with capture_logs() as logs:
        scope.__exit__(None, None, None)
    assert [e["event"] for e in logs] == ["memories_request_probe_reset_skipped", EVENT]
    assert logs[0]["log_level"] == "debug"


# --- worker hops --------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_hop_is_counted_with_its_run_time(every_request):
    request_timing.install(asyncio.get_running_loop())
    with capture_logs() as logs:
        with request_timing.request_probe("hub_route"):
            assert await asyncio.to_thread(lambda: wait(0.05) or "done") == "done"
            await asyncio.get_running_loop().run_in_executor(None, wait, 0.01)
    (line,) = slow_lines(logs)
    assert line["hops"] == 2
    assert line["run_ms"] >= 40
    assert line["cpu_ms"] < line["run_ms"]  # the threads waited, they did not compute


@pytest.mark.asyncio
async def test_the_wait_for_a_worker_thread_is_queue_time(every_request):
    loop = asyncio.get_running_loop()
    pool = request_timing.TimedExecutor(max_workers=1)
    try:
        busy = loop.run_in_executor(pool, wait, 0.06)  # outside a request
        with capture_logs() as logs:
            with request_timing.request_probe("hub_route"):
                await loop.run_in_executor(pool, wait, 0.0)
        await busy
    finally:
        pool.shutdown()
    (line,) = slow_lines(logs)
    assert line["hops"] == 1  # the call made outside the request is not counted
    assert line["queue_ms"] >= 30


@pytest.mark.asyncio
async def test_the_wait_for_the_event_loop_is_resume_time(every_request):
    loop = asyncio.get_running_loop()
    request_timing.install(loop)
    finished = threading.Event()
    with capture_logs() as logs:
        with request_timing.request_probe("hub_route"):
            hop = loop.run_in_executor(None, finished.set)
            finished.wait(5)
            wait(0.05)  # the loop is held while the finished call waits for it
            await hop
    (line,) = slow_lines(logs)
    assert line["hops"] == 1 and line["resume_ms"] >= 30


@pytest.mark.asyncio
async def test_a_timed_hop_hands_off_to_the_event_loop_once(every_request, monkeypatch):
    loop = asyncio.get_running_loop()
    request_timing.install(loop)
    handoffs = []
    real = loop.call_soon_threadsafe

    def counting(callback, *args, **kwargs):
        handoffs.append(callback)
        return real(callback, *args, **kwargs)

    monkeypatch.setattr(loop, "call_soon_threadsafe", counting)
    await asyncio.to_thread(wait, 0.0)  # outside a request: asyncio's own hand-off
    untimed = len(handoffs)
    handoffs.clear()
    with request_timing.request_probe("hub_route"):
        for _ in range(3):
            await asyncio.to_thread(wait, 0.0)
    assert untimed == 1 and len(handoffs) == 3


@pytest.mark.asyncio
async def test_the_hops_of_a_chain_add_up_to_the_time_since_its_first_hop(
    every_request,
):
    request_timing.install(asyncio.get_running_loop())
    with capture_logs() as logs:
        with request_timing.request_probe("hub_route"):
            request_timing.phase("chain")
            for _ in range(3):
                await asyncio.to_thread(wait, 0.02)
                wait(0.01)  # the request's own time on the loop before its next step
    (line,) = slow_lines(logs)
    hops = line["queue_ms"] + line["run_ms"] + line["resume_ms"]
    assert line["resume_ms"] >= 25
    assert abs(line["phases"]["chain"] - hops) <= 3


@pytest.mark.asyncio
async def test_a_phase_mark_ends_the_resume_time_of_the_calls_before_it(
    every_request,
):
    request_timing.install(asyncio.get_running_loop())
    with capture_logs() as logs:
        with request_timing.request_probe("hub_route"):
            await asyncio.to_thread(wait, 0.0)
            request_timing.phase("after")
            wait(0.06)
    (line,) = slow_lines(logs)
    assert line["phases"]["after"] >= 50 and line["resume_ms"] < 30


@pytest.mark.asyncio
async def test_overlapping_hops_each_count_until_the_requests_next_step(
    every_request,
):
    request_timing.install(asyncio.get_running_loop())
    with capture_logs() as logs:
        with request_timing.request_probe("hub_route"):
            await asyncio.gather(
                asyncio.to_thread(wait, 0.01), asyncio.to_thread(wait, 0.08)
            )
    (line,) = slow_lines(logs)
    # the short call waited for the long one: that wait is in its resume time
    assert line["hops"] == 2 and line["resume_ms"] >= 40


@pytest.mark.asyncio
async def test_a_failing_hop_is_counted_and_its_error_kept(every_request):
    request_timing.install(asyncio.get_running_loop())

    def boom():
        raise KeyError("x")

    with capture_logs() as logs:
        with request_timing.request_probe("hub_route"):
            with pytest.raises(KeyError):
                await asyncio.to_thread(boom)
    (line,) = slow_lines(logs)
    assert line["hops"] == 1


@pytest.mark.asyncio
async def test_a_hop_after_the_request_ended_is_not_timed():
    loop = asyncio.get_running_loop()
    request_timing.install(loop)
    with request_timing.request_probe("hub_route"):
        inherited = contextvars.copy_context()  # what a background task keeps
        probe = request_timing._probe.get()
    assert probe is not None
    await inherited.run(loop.run_in_executor, None, wait, 0.0)
    inherited.run(request_timing.phase, "late")
    inherited.run(request_timing.connected, 0.0)
    assert probe.hops == 0 and probe.connects == 0 and "late" not in probe.phases


@pytest.mark.asyncio
async def test_install_keeps_one_timed_pool_per_loop():
    loop = asyncio.get_running_loop()
    with patch.object(loop, "set_default_executor") as setter:
        request_timing.install(loop)
        request_timing.install(loop)
    (call,) = setter.call_args_list
    pool = call.args[0]
    try:
        assert isinstance(pool, request_timing.TimedExecutor)
        assert pool._thread_name_prefix == "asyncio"
    finally:
        pool.shutdown()


# --- the index's reports ------------------------------------------------------------


def test_each_index_connection_is_reported(tmp_path, every_request):
    mi.set_db_path(tmp_path / "idx.db")
    with capture_logs() as logs:
        with request_timing.request_probe("hub_route"):
            mi._connect().close()
            mi._connect().close()
    (line,) = slow_lines(logs)
    assert line["connects"] == 2


def test_the_wait_for_the_row_read_lock_is_reported(every_request):
    held, release = threading.Event(), threading.Event()

    def holder():
        with mi.row_reads():
            held.set()
            release.wait(5)

    t = threading.Thread(target=holder)
    t.start()
    try:
        assert held.wait(5)
        threading.Timer(0.05, release.set).start()
        with capture_logs() as logs:
            with request_timing.request_probe("hub_route"):
                with mi.row_reads():
                    pass
    finally:
        release.set()
        t.join()
    (line,) = slow_lines(logs)
    assert line["row_lock_ms"] >= 30 and line["room_lock_ms"] == 0


@pytest.mark.asyncio
async def test_the_wait_for_a_rooms_build_lock_is_reported(svc, every_request):
    room = svc / "messages" / "34 空野 ひかり" / "58 空野 ひかり"
    await mi.get_member_index(svc, room)

    async def hold():
        async with mi._room_lock(svc, room):
            await asyncio.sleep(0.05)

    holder = asyncio.ensure_future(hold())
    await asyncio.sleep(0)  # the holder has the lock
    with capture_logs() as logs:
        with request_timing.request_probe("hub_route"):
            await mi.get_member_index(svc, room)
    await holder
    (line,) = slow_lines(logs)
    assert line["room_lock_ms"] >= 30 and line["row_lock_ms"] == 0


# --- the routes ---------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_hub_names_its_phases(svc, every_request):
    request_timing.install(asyncio.get_running_loop())
    with time_machine.travel(NOW, tick=True), capture_logs() as logs:
        with request_timing.request_probe("hub_route"):
            await hub.build_hub(SERVICE, svc, now=datetime.now(timezone.utc))
    (line,) = slow_lines(logs)
    assert list(line["phases"]) == [
        "start",
        "list",
        "hashes",
        "view",
        "today",
        "same_time",
        "extras",
    ]
    assert line["hops"] > 0 and line["connects"] > 0


@pytest.mark.asyncio
async def test_the_memoir_list_names_its_phases(svc, every_request):
    with time_machine.travel(NOW, tick=True), capture_logs() as logs:
        with request_timing.request_probe("memoir_members"):
            await memoir.list_memoir_members(
                SERVICE, svc, now=datetime.now(timezone.utc)
            )
    (line,) = slow_lines(logs)
    assert list(line["phases"]) == ["start", "list", "inputs", "hashes", "view"]


def test_a_memories_route_runs_in_a_probe_named_by_its_function(svc, every_request):
    with patch("backend.api.memories.get_output_dir", return_value=svc.parent):
        with time_machine.travel(NOW, tick=True), capture_logs() as logs:
            r = client.get(f"/api/memories/{SERVICE}/recap/2026/members")
    assert r.status_code == 200
    (line,) = slow_lines(logs)
    assert line["route"] == "recap_members"
    assert list(line["phases"]) == ["start", "list", "inputs", "key", "view"]
    assert line["connects"] > 0


def test_a_memories_route_below_the_threshold_logs_no_line(svc, monkeypatch):
    monkeypatch.setattr(request_timing, "SLOW_MS", 600_000)
    with patch("backend.api.memories.get_output_dir", return_value=svc.parent):
        with time_machine.travel(NOW, tick=True), capture_logs() as logs:
            r = client.get(f"/api/memories/{SERVICE}/memoir/members")
    assert r.status_code == 200
    assert slow_lines(logs) == []


# --- startup ------------------------------------------------------------------------


@pytest.fixture
def _reset_lifespan_state():
    from backend.services import desktop_bridge, shutdown_state

    yield
    desktop_bridge.set_server_loop(None)
    shutdown_state.reset_for_tests()


@pytest.mark.usefixtures("_reset_lifespan_state")
def test_the_app_installs_the_timed_pool_at_startup(monkeypatch):
    seen = []
    real = request_timing.install

    def spy(loop):
        real(loop)
        seen.append(isinstance(loop, asyncio.AbstractEventLoop))

    monkeypatch.setattr(request_timing, "install", spy)
    with TestClient(app) as started:
        assert started.get("/health").status_code == 200
    assert seen == [True]


@pytest.mark.usefixtures("_reset_lifespan_state")
def test_the_app_starts_when_the_timed_pool_cannot_be_installed(monkeypatch):
    def boom(loop):
        raise RuntimeError("no pool")

    monkeypatch.setattr(request_timing, "install", boom)
    with capture_logs() as logs:
        with TestClient(app) as started:
            assert started.get("/health").status_code == 200
    (e,) = [e for e in logs if e["event"] == "request_timing_install_failed"]
    assert e["error_type"] == "RuntimeError"
