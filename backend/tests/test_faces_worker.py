"""The face worker (spec §6.5) with a fake engine: priorities, pause, failures, wait.

Threads: every worker gets an ``engine_factory`` (never the real models),
every wait has a timeout, and the ``db`` fixture fails a test that leaves a
``faces`` thread alive. The waits are shrunk (``WAIT_POLL_S``,
``IDLE_WAIT_S``, ``poll_s``, ``idle_unload_s``) so no test sleeps for long.
"""

from __future__ import annotations

import asyncio
import sqlite3
import threading
from pathlib import Path

import pytest
from structlog.testing import capture_logs

from backend.services import low_priority, media_pregen, shutdown_state
from backend.services.memories import index as mi
from backend.services.memories.faces import detector, store
from backend.services.memories.faces import worker as fw
from backend.services.memories.faces.detector import MODEL_ID, VideoFrame
from backend.services.memories.faces.worker import (
    P_BACKGROUND,
    P_OSHI,
    P_PICK,
    P_RECAP,
    FaceJob,
    FaceWorker,
)
from backend.services.platform import get_app_data_dir
from backend.tests.faces_fakes import (
    FakeEngine,
    face_at,
    photo_result,
    unit_vec,
    video_result,
)


@pytest.fixture(autouse=True)
def db(tmp_path, monkeypatch):
    mi.set_db_path(tmp_path / "idx.db")
    store._reset_for_tests()
    fw._reset_for_tests()
    monkeypatch.setattr(fw, "WAIT_POLL_S", 0.002)
    yield
    fw._reset_for_tests()
    shutdown_state.reset_for_tests()
    alive = [t for t in threading.enumerate() if t.name == "faces"]
    for t in alive:
        t.join(5.0)
    assert not [t for t in alive if t.is_alive()], "a faces thread outlived its test"


def jobs(tmp_path, names, kind="photo"):
    out = []
    for n in names:
        p = tmp_path / n
        p.write_bytes(b"x")
        out.append(FaceJob(kind, "svc", "room", f"room/{n}", p))
    return out


def make(engine, busy=lambda: None, **kw) -> FaceWorker:
    return FaceWorker(engine_factory=lambda: engine, is_busy=busy, poll_s=0.01, **kw)


async def until(pred, timeout: float = 5.0) -> bool:
    """Poll ``pred`` every few milliseconds; ``False`` after ``timeout``."""
    for _ in range(int(timeout / 0.005)):
        if pred():
            return True
        await asyncio.sleep(0.005)
    return bool(pred())


def logged(logs, event, **fields) -> bool:
    return any(
        e["event"] == event and all(e.get(k) == v for k, v in fields.items())
        for e in list(logs)
    )


def is_fresh(job: FaceJob, model: str) -> bool:
    st = store.stamp(job.path)
    assert st is not None
    return store.fresh(
        job.kind, job.service_dir, job.member_dir, job.media_file, st, model
    )


def test_queue_keeps_the_better_priority_and_never_doubles(tmp_path):
    w = make(FakeEngine())
    (a,) = jobs(tmp_path, ["a.jpg"])
    assert w.enqueue([a], P_BACKGROUND) == 1
    assert w.enqueue([a], P_BACKGROUND) == 0
    assert w.enqueue([a], P_OSHI) == 1
    assert w.snapshot()["pending"] == 1 and w.pending([a]) == 1


@pytest.mark.asyncio
async def test_priority_order_then_first_queued(tmp_path, monkeypatch):
    entered: list[bool] = []
    monkeypatch.setattr(
        low_priority, "enter_background_mode", lambda: entered.append(True)
    )
    eng = FakeEngine()
    w = make(eng)
    a, b, c, d = jobs(tmp_path, ["a.jpg", "b.jpg", "c.jpg", "d.jpg"])
    w.enqueue([a, b], P_BACKGROUND)
    w.enqueue([c], P_RECAP)
    w.enqueue([d], P_PICK)
    with capture_logs() as logs:
        w.start()
        assert await w.wait_for([a, b, c, d], 5.0)
        assert await until(lambda: logged(logs, "faces.batch"))
        await w.stop()
    assert eng.seen == ["d.jpg", "c.jpg", "a.jpg", "b.jpg"] and eng.loads == 1
    assert entered == [True]
    (batch,) = [e for e in logs if e["event"] == "faces.batch"]
    assert batch["done"] == 4 and "seconds" in batch
    assert not w.available() and w.enqueue([a], P_PICK) == 0


@pytest.mark.asyncio
async def test_models_load_only_with_the_first_job(tmp_path):
    eng = FakeEngine()
    w = make(eng)
    w.start()
    await asyncio.sleep(0.02)
    assert eng.loads == 0 and w.snapshot()["state"] == "idle"
    j = jobs(tmp_path, ["late.jpg"])
    w.enqueue(j, P_RECAP)
    assert await w.wait_for(j, 5.0) and eng.loads == 1
    await w.stop()


@pytest.mark.asyncio
async def test_background_jobs_wait_for_sync_but_a_recap_does_not(tmp_path):
    busy: dict[str, str | None] = {"reason": "sync"}
    eng = FakeEngine()
    w = make(eng, busy=lambda: busy["reason"])
    bg, urgent = jobs(tmp_path, ["bg.jpg", "u.jpg"])
    with capture_logs() as logs:
        w.enqueue([bg], P_BACKGROUND)
        w.start()
        assert not await w.wait_for([bg], 0.05)
        assert w.snapshot()["state"] == "paused"
        assert w.snapshot()["paused_reason"] == "sync"
        w.enqueue([urgent], P_RECAP)
        assert await w.wait_for([urgent], 5.0)
        assert eng.seen == ["u.jpg"]
        busy["reason"] = None
        assert await w.wait_for([bg], 5.0)
        await w.stop()
    states = [(e["state"], e["reason"]) for e in logs if e["event"] == "faces.pause"]
    assert ("paused", "sync") in states and ("resumed", "sync") in states


@pytest.mark.asyncio
async def test_budget_full_never_pauses_and_shutdown_pauses_everything(tmp_path):
    w = make(FakeEngine(), busy=lambda: "budget_full")
    j = jobs(tmp_path, ["a.jpg"])
    w.enqueue(j, P_BACKGROUND)
    w.start()
    assert await w.wait_for(j, 5.0)
    await w.stop()
    eng2 = FakeEngine()
    w2 = make(eng2, busy=lambda: "shutdown")
    k = jobs(tmp_path, ["b.jpg"])
    w2.enqueue(k, P_PICK)
    w2.start()
    assert not await w2.wait_for(k, 0.05)
    assert eng2.loads == 0  # a job that must wait never loads the models
    await w2.stop()


@pytest.mark.asyncio
async def test_a_busy_check_that_raises_does_not_stop_the_worker(tmp_path):
    def broken():
        raise RuntimeError("invented")

    w = make(FakeEngine(), busy=broken)
    j = jobs(tmp_path, ["a.jpg"])
    with capture_logs() as logs:
        w.enqueue(j, P_BACKGROUND)
        w.start()
        assert await w.wait_for(j, 5.0)
        await w.stop()
    assert any(e["event"] == "faces.busy_check_failed" for e in logs)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("engine", "reason"),
    [(FakeEngine(fail_load="model_missing"), "model_missing"), (None, "load_failed")],
)
async def test_a_failed_load_makes_the_worker_unavailable(tmp_path, engine, reason):
    def factory():
        if engine is None:
            raise OSError("invented")
        return engine

    w = FaceWorker(engine_factory=factory, is_busy=lambda: None, poll_s=0.01)
    j = jobs(tmp_path, ["a.jpg"])
    with capture_logs() as logs:
        w.enqueue(j, P_RECAP)
        w.start()
        assert not await w.wait_for(j, 5.0)
    assert not w.available() and w.enqueue(j, P_RECAP) == 0
    assert w.snapshot()["state"] == "unavailable"
    (ev,) = [e for e in logs if e["event"] == "faces.unavailable"]
    assert ev["reason"] == reason and ev["dropped"] == 1
    await w.stop()
    assert w.snapshot()["state"] == "stopped"


@pytest.mark.asyncio
async def test_outcomes_are_counted_and_stored(tmp_path):
    one = photo_result(w=40, h=30, faces=[face_at(1, 2, 30, 20, emb=unit_vec(1))])
    clip = video_result([VideoFrame(0.0, 1, face_at(1, 1, 50, 50, emb=unit_vec(2)))])
    eng = FakeEngine(
        photos={"face.jpg": one, "bad.jpg": None},
        videos={"v.mp4": clip},
        raise_on={"boom.jpg"},
    )
    w = make(eng)
    face, bad, boom = jobs(tmp_path, ["face.jpg", "bad.jpg", "boom.jpg"])
    (vid,) = jobs(tmp_path, ["v.mp4"], kind="video")
    gone = FaceJob("photo", "svc", "room", "room/gone.jpg", tmp_path / "gone.jpg")
    every = [face, bad, boom, vid, gone]
    with capture_logs() as logs:
        w.enqueue(every, P_RECAP)
        w.start()
        assert await w.wait_for(every, 5.0)
    snap = w.snapshot()
    assert (snap["done"], snap["unreadable"], snap["failed"], snap["missing"]) == (
        2,
        1,
        1,
        1,
    )
    assert logged(logs, "faces.item_failed", stage="analyse", error_type="RuntimeError")
    wanted = {
        ("room", "room/face.jpg"): store.stamp(face.path),
        ("room", "room/bad.jpg"): store.stamp(bad.path),
    }
    rows = store.photo_rows("svc", eng.model_id, wanted)
    assert rows[("room", "room/face.jpg")].faces[0].box == (1.0, 2.0, 30.0, 20.0)
    assert not rows[("room", "room/bad.jpg")].readable
    assert store.video_rows(
        "svc", eng.model_id, {("room", "room/v.mp4"): store.stamp(vid.path)}
    )
    assert not is_fresh(boom, eng.model_id)  # a failure stores nothing
    w.enqueue([face, bad], P_RECAP)
    assert await w.wait_for([face, bad], 5.0)
    assert w.snapshot()["skipped"] == 2
    await w.stop()
    assert w.snapshot()["state"] == "stopped"


@pytest.mark.asyncio
async def test_module_api(tmp_path):
    assert fw.active() is None
    a = fw.start(engine_factory=FakeEngine, is_busy=lambda: None, poll_s=0.01)
    assert fw.start() is a and fw.active() is a and a.model_id
    await fw.stop()
    assert fw.active() is None
    await fw.stop()  # no worker: a no-op


def test_the_default_busy_check_is_media_pregens(monkeypatch):
    monkeypatch.setattr(media_pregen, "default_is_busy", lambda: "sync")
    assert fw._default_is_busy() == "sync"


# --- idle unload (controller amendment 3) ---------------------------------------


@pytest.mark.asyncio
async def test_an_idle_worker_drops_the_models_and_loads_them_again(tmp_path):
    eng = FakeEngine()
    built: list[int] = []

    def factory():
        built.append(1)
        return eng

    w = FaceWorker(
        engine_factory=factory, is_busy=lambda: None, poll_s=0.01, idle_unload_s=0.02
    )
    a, b = jobs(tmp_path, ["a.jpg", "b.jpg"])
    with capture_logs() as logs:
        w.enqueue([a], P_RECAP)
        w.start()
        assert await w.wait_for([a], 5.0)
        assert await until(lambda: logged(logs, "faces.state", state="idle_unloaded"))
        assert w.snapshot()["state"] == "idle"
        assert w.available() and w.model_id == "fake-model:1"
        w.enqueue([b], P_BACKGROUND)
        assert await w.wait_for([b], 5.0)
        assert w.snapshot()["state"] == "running" and w.snapshot()["done"] == 2
        await w.stop()
    assert eng.loads == 2 and len(built) == 2 and eng.seen == ["a.jpg", "b.jpg"]
    (ev,) = [e for e in logs if e.get("state") == "idle_unloaded"]
    assert set(ev) <= {"event", "log_level", "state", "idle_s"}


@pytest.mark.asyncio
async def test_a_failed_reload_turns_faces_off_without_retrying(tmp_path):
    eng = FakeEngine()
    w = make(eng, idle_unload_s=0.02)
    a, b, c = jobs(tmp_path, ["a.jpg", "b.jpg", "c.jpg"])
    with capture_logs() as logs:
        w.enqueue([a], P_RECAP)
        w.start()
        assert await w.wait_for([a], 5.0)
        assert await until(lambda: logged(logs, "faces.state", state="idle_unloaded"))
        eng.fail_load = "model_hash"
        w.enqueue([b, c], P_RECAP)
        assert not await w.wait_for([b, c], 5.0)
        assert await asyncio.to_thread(w.thread.join, 5.0) is None  # type: ignore[union-attr]
        assert not w.thread.is_alive()  # type: ignore[union-attr]
    assert eng.loads == 2  # no retry
    assert not w.available() and w.snapshot()["state"] == "unavailable"
    assert w.model_id == "fake-model:1" and w.enqueue([b], P_PICK) == 0
    (ev,) = [e for e in logs if e["event"] == "faces.unavailable"]
    assert ev["reason"] == "model_hash" and ev["dropped"] == 2
    await w.stop()


@pytest.mark.asyncio
async def test_a_long_pause_also_drops_the_models(tmp_path):
    busy: dict[str, str | None] = {"reason": None}
    eng = FakeEngine()
    w = make(eng, busy=lambda: busy["reason"], idle_unload_s=0.02)
    a, b = jobs(tmp_path, ["a.jpg", "b.jpg"])
    with capture_logs() as logs:
        w.enqueue([a], P_RECAP)
        w.start()
        assert await w.wait_for([a], 5.0)
        busy["reason"] = "sync"
        w.enqueue([b], P_BACKGROUND)
        assert await until(lambda: logged(logs, "faces.state", state="idle_unloaded"))
        snap = w.snapshot()
        assert (snap["state"], snap["paused_reason"]) == ("paused", "sync")
        busy["reason"] = None
        assert await w.wait_for([b], 5.0)
        await w.stop()
    assert eng.loads == 2


def test_model_id_needs_no_loaded_engine():
    assert FaceWorker(engine_factory=FakeEngine).model_id == "fake-model:1"
    assert FaceWorker(engine_factory=lambda: FakeEngine()).model_id == MODEL_ID


# --- failures of one job ---------------------------------------------------------


@pytest.mark.asyncio
async def test_a_store_error_fails_one_job_and_may_be_tried_again(
    tmp_path, monkeypatch
):
    real_put, real_fresh = store.put_photo, store.fresh
    broken = {"put": True, "fresh": True}

    def put_photo(service_dir, member_dir, media_file, *rest):
        if broken["put"] and media_file.endswith("a.jpg"):
            raise sqlite3.OperationalError("database is locked")
        return real_put(service_dir, member_dir, media_file, *rest)

    def fresh(kind, service_dir, member_dir, media_file, *rest):
        if broken["fresh"] and media_file.endswith("c.jpg"):
            raise sqlite3.DatabaseError("invented damage")
        return real_fresh(kind, service_dir, member_dir, media_file, *rest)

    monkeypatch.setattr(store, "put_photo", put_photo)
    monkeypatch.setattr(store, "fresh", fresh)
    eng = FakeEngine()
    w = make(eng)
    a, b, c = jobs(tmp_path, ["a.jpg", "b.jpg", "c.jpg"])
    with capture_logs() as logs:
        w.enqueue([a, b, c], P_RECAP)
        w.start()
        assert await w.wait_for([a, b, c], 5.0)
        snap = w.snapshot()
        assert (snap["failed"], snap["done"]) == (2, 1)
        assert not is_fresh(a, eng.model_id) and is_fresh(b, eng.model_id)
        broken.update(put=False, fresh=False)
        w.enqueue([a, c], P_RECAP)  # a store error is not remembered
        assert await w.wait_for([a, c], 5.0)
        assert w.snapshot()["done"] == 3 and is_fresh(a, eng.model_id)
        await w.stop()
    fails = [e for e in logs if e["event"] == "faces.item_failed"]
    assert {(e["stage"], e["error_type"]) for e in fails} == {
        ("store", "OperationalError"),
        ("store", "DatabaseError"),
    }
    for e in fails:
        assert set(e) <= {"event", "log_level", "kind", "stage", "error_type"}


@pytest.mark.asyncio
async def test_an_analysis_failure_is_not_retried_in_the_same_run(tmp_path):
    eng = FakeEngine(raise_on={"boom.jpg"})
    w = make(eng)
    (boom,) = jobs(tmp_path, ["boom.jpg"])
    w.enqueue([boom], P_RECAP)
    w.start()
    assert await w.wait_for([boom], 5.0)
    w.enqueue([boom], P_PICK)
    assert await w.wait_for([boom], 5.0)
    assert eng.seen == ["boom.jpg"]
    assert (w.snapshot()["failed"], w.snapshot()["skipped"]) == (1, 1)
    boom.path.write_bytes(b"changed")  # a changed file is tried again
    w.enqueue([boom], P_PICK)
    assert await w.wait_for([boom], 5.0)
    assert eng.seen == ["boom.jpg", "boom.jpg"] and w.snapshot()["failed"] == 2
    await w.stop()


class VanishingEngine(FakeEngine):
    """Deletes the file while 'analysing' it, as if the user removed it meanwhile."""

    def analyse_photo(self, path: Path):
        path.unlink()
        return super().analyse_photo(path)


@pytest.mark.asyncio
async def test_a_file_that_vanishes_during_analysis_is_missing_not_unreadable(tmp_path):
    eng = VanishingEngine(photos={"v.jpg": None})
    w = make(eng)
    (v,) = jobs(tmp_path, ["v.jpg"])
    st = store.stamp(v.path)
    assert st is not None
    w.enqueue([v], P_RECAP)
    w.start()
    assert await w.wait_for([v], 5.0)
    snap = w.snapshot()
    assert (snap["missing"], snap["unreadable"]) == (1, 0)
    assert not store.fresh("photo", "svc", "room", "room/v.jpg", st, eng.model_id)
    await w.stop()


@pytest.mark.asyncio
async def test_wait_for_never_mistakes_dropped_jobs_for_done(tmp_path):
    """Found by a parallel run: unavailable between a state and a queue check."""
    w = make(FakeEngine())
    j = jobs(tmp_path, ["a.jpg"])
    w.enqueue(j, P_RECAP)
    real = w.available

    def flips() -> bool:  # the face thread turns faces off right after this answer
        ok = real()
        w._unavailable("model_missing", None)
        return ok

    w.available = flips  # type: ignore[method-assign]
    assert await w.wait_for(j, 0.05) is False  # the two-call form answered True
    w._unavailable("model_missing", None)
    assert w.pending(j) == 0 and await w.wait_for(j, 0.05) is False


class CrashingFactory:
    class Boom(BaseException):
        pass

    def __call__(self):
        raise self.Boom()


@pytest.mark.asyncio
async def test_a_crash_of_the_thread_turns_faces_off(tmp_path):
    w = FaceWorker(engine_factory=CrashingFactory(), is_busy=lambda: None, poll_s=0.01)
    j = jobs(tmp_path, ["a.jpg"])
    with capture_logs() as logs:
        w.enqueue(j, P_RECAP)
        w.start()
        assert not await w.wait_for(j, 5.0)
    assert w.snapshot()["state"] == "unavailable"
    assert logged(logs, "faces.unavailable", reason="crashed", error_type="Boom")
    await w.stop()


# --- leftover video copies --------------------------------------------------------


def test_clearing_leftovers_removes_only_regular_files(tmp_path):
    d = tmp_path / "faces_tmp"
    d.mkdir()
    (d / "clip-1.mp4").write_bytes(b"x")
    (d / "clip-2.mov").write_bytes(b"x")
    (d / "sub").mkdir()
    (d / "sub" / "keep.mp4").write_bytes(b"x")
    outside = tmp_path / "outside.mp4"
    outside.write_bytes(b"x")
    (d / "link.mp4").symlink_to(outside)
    assert fw.clear_leftover_copies(d) == 2
    assert sorted(p.name for p in d.iterdir()) == ["link.mp4", "sub"]
    assert (d / "sub" / "keep.mp4").exists() and outside.exists()
    assert fw.clear_leftover_copies(tmp_path / "absent") == 0
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    (elsewhere / "own.mp4").write_bytes(b"x")
    linked = tmp_path / "linked_tmp"
    linked.symlink_to(elsewhere, target_is_directory=True)
    assert fw.clear_leftover_copies(linked) == 0
    assert (elsewhere / "own.mp4").exists()


def test_clearing_leftovers_ignores_errors(tmp_path, monkeypatch):
    d = tmp_path / "faces_tmp"
    d.mkdir()
    (d / "clip.mp4").write_bytes(b"x")

    def refuse(path):
        raise PermissionError("invented")

    monkeypatch.setattr(fw.os, "unlink", refuse)
    assert fw.clear_leftover_copies(d) == 0


@pytest.mark.asyncio
async def test_the_thread_clears_leftover_copies_once_at_start(tmp_path):
    d = get_app_data_dir() / detector.TMP_DIR
    d.mkdir(parents=True, exist_ok=True)
    (d / "clip-left.mp4").write_bytes(b"x")
    w = make(FakeEngine())
    with capture_logs() as logs:
        w.start()
        assert await until(lambda: logged(logs, "faces.tmp_cleared", removed=1))
        await w.stop()
    assert not (d / "clip-left.mp4").exists()
    w2 = make(FakeEngine())
    with capture_logs() as logs:
        w2.start()
        assert await until(lambda: w2.snapshot()["state"] == "idle")
        await asyncio.sleep(0.01)
        await w2.stop()
    assert not logged(logs, "faces.tmp_cleared")  # nothing left: no breadcrumb


# --- concurrency -----------------------------------------------------------------


@pytest.mark.asyncio
async def test_stop_before_start_and_start_after_stop(tmp_path):
    w = make(FakeEngine())
    await w.stop()
    assert w.snapshot()["state"] == "stopped" and not w.available()
    w.start()
    assert w.thread is None
    assert w.enqueue(jobs(tmp_path, ["a.jpg"]), P_PICK) == 0


@pytest.mark.asyncio
async def test_start_twice_starts_one_thread():
    made: list[threading.Thread] = []

    def factory(**kw):
        t = threading.Thread(**kw)
        made.append(t)
        return t

    w = FaceWorker(
        engine_factory=FakeEngine, is_busy=lambda: None, thread_factory=factory
    )
    w.start()
    w.start()
    assert len(made) == 1 and w.thread is made[0] and made[0].daemon
    await w.stop()
    assert not made[0].is_alive()


class GatedEngine(FakeEngine):
    """Blocks inside ``load`` or ``analyse_photo`` until the test lets it go."""

    def __init__(self, **kw) -> None:
        super().__init__(**kw)
        self.gate_load = False
        self.entered = threading.Event()
        self.release = threading.Event()

    def _gate(self) -> None:
        self.entered.set()
        assert self.release.wait(5.0)

    def load(self) -> None:
        if self.gate_load:
            self._gate()
        super().load()

    def analyse_photo(self, path: Path):
        if not self.gate_load:
            self._gate()
        return super().analyse_photo(path)


@pytest.mark.asyncio
async def test_stop_during_a_job_is_prompt_and_stores_nothing_after(tmp_path):
    eng = GatedEngine()
    w = make(eng)
    a = jobs(tmp_path, ["a.jpg"])
    w.enqueue(a, P_RECAP)
    w.start()
    assert await asyncio.to_thread(eng.entered.wait, 5.0)
    assert w.snapshot()["state"] == "running"
    waiter = asyncio.create_task(w.wait_for(a, 30.0))
    stopping = asyncio.create_task(w.stop())
    assert await until(lambda: w.snapshot()["state"] == "stopped")
    assert await asyncio.wait_for(waiter, 1.0) is False  # wait_for sees it at once
    assert not w.available() and w.enqueue(a, P_PICK) == 0
    eng.release.set()
    await asyncio.wait_for(stopping, 5.0)
    assert not w.thread.is_alive()  # type: ignore[union-attr]
    assert not is_fresh(a[0], eng.model_id)  # the result is dropped, not stored
    assert w.snapshot()["state"] == "stopped" and w.snapshot()["pending"] == 0


@pytest.mark.asyncio
async def test_the_loading_state_is_visible(tmp_path):
    eng = GatedEngine()
    eng.gate_load = True
    w = make(eng)
    a = jobs(tmp_path, ["a.jpg"])
    w.enqueue(a, P_RECAP)
    w.start()
    assert await asyncio.to_thread(eng.entered.wait, 5.0)
    assert w.snapshot()["state"] == "loading" and w.available()
    eng.release.set()
    assert await w.wait_for(a, 5.0)
    await w.stop()


@pytest.mark.asyncio
async def test_stop_wakes_a_paused_worker_and_a_waiting_caller(tmp_path):
    w = FaceWorker(engine_factory=FakeEngine, is_busy=lambda: "sync", poll_s=60.0)
    bg = jobs(tmp_path, ["bg.jpg"])
    w.enqueue(bg, P_BACKGROUND)
    w.start()
    assert await until(lambda: w.snapshot()["state"] == "paused")
    waiter = asyncio.create_task(w.wait_for(bg, 30.0))
    await asyncio.wait_for(w.stop(), 2.0)
    assert await asyncio.wait_for(waiter, 1.0) is False
    assert not w.thread.is_alive()  # type: ignore[union-attr]


@pytest.mark.asyncio
async def test_an_urgent_job_wakes_a_paused_worker(tmp_path):
    eng = FakeEngine()
    w = FaceWorker(engine_factory=lambda: eng, is_busy=lambda: "sync", poll_s=60.0)
    bg, urgent = jobs(tmp_path, ["bg.jpg", "u.jpg"])
    w.enqueue([bg], P_BACKGROUND)
    w.start()
    assert await until(lambda: w.snapshot()["state"] == "paused")
    w.enqueue([urgent], P_RECAP)
    assert await w.wait_for([urgent], 2.0)
    assert eng.seen == ["u.jpg"]
    await asyncio.wait_for(w.stop(), 2.0)


@pytest.mark.asyncio
async def test_stop_wakes_the_idle_wait(monkeypatch):
    monkeypatch.setattr(fw, "IDLE_WAIT_S", 60.0)
    w = make(FakeEngine())
    w.start()
    assert await until(lambda: w.snapshot()["state"] == "idle")
    await asyncio.sleep(0.01)
    await asyncio.wait_for(w.stop(), 2.0)
    assert not w.thread.is_alive()  # type: ignore[union-attr]


@pytest.mark.asyncio
async def test_a_better_priority_runs_the_file_once_at_that_priority(tmp_path):
    eng = FakeEngine()
    w = make(eng)
    a, x = jobs(tmp_path, ["a.jpg", "x.jpg"])
    w.enqueue([a], P_BACKGROUND)
    w.enqueue([x], P_OSHI)
    assert w.enqueue([a], P_PICK) == 1
    w.start()
    assert await w.wait_for([a, x], 5.0)
    assert eng.seen == ["a.jpg", "x.jpg"]
    assert w.snapshot()["queued"] == 3 and w.snapshot()["done"] == 2
    await w.stop()


@pytest.mark.asyncio
async def test_a_file_queued_again_later_keeps_its_new_place(tmp_path):
    eng = FakeEngine()
    w = make(eng)
    a, x = jobs(tmp_path, ["a.jpg", "x.jpg"])
    w.enqueue([a], P_BACKGROUND)
    w.enqueue([a], P_OSHI)  # leaves a stale background entry behind
    w.start()
    assert await w.wait_for([a], 5.0)
    a.path.write_bytes(b"changed")
    w.enqueue([x], P_BACKGROUND)
    w.enqueue([a], P_BACKGROUND)
    assert await w.wait_for([a, x], 5.0)
    assert eng.seen == ["a.jpg", "x.jpg", "a.jpg"]
    await w.stop()


@pytest.mark.asyncio
async def test_the_shutdown_flag_ends_the_thread(monkeypatch):
    monkeypatch.setattr(fw, "IDLE_WAIT_S", 0.01)
    w = make(FakeEngine())
    w.start()
    assert await until(lambda: w.snapshot()["state"] == "idle")
    shutdown_state.begin_shutdown()
    await asyncio.to_thread(w.thread.join, 5.0)  # type: ignore[union-attr]
    assert not w.thread.is_alive()  # type: ignore[union-attr]
    assert w.snapshot()["state"] == "stopped" and not w.available()
    await w.stop()
