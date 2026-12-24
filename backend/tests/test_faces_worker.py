"""The face worker (spec §6.5) with a fake engine: priorities, pause, failures, wait.

Threads: every worker gets an ``engine_factory`` (never the real models),
every wait has a timeout, and the ``db`` fixture fails a test that leaves a
``faces`` thread alive. The waits are shrunk (``WAIT_POLL_S``,
``IDLE_WAIT_S``, ``poll_s``, ``idle_unload_s``) so no test sleeps for long.
"""

from __future__ import annotations

import asyncio
import math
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
    assert w.enqueue([a], P_BACKGROUND) == 0  # a worse priority never demotes it
    nxt = w._next()
    assert nxt is not None and nxt[0] == P_OSHI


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
    w.enqueue([d], P_RECAP)
    with capture_logs() as logs:
        w.start()
        assert await w.wait_for([a, b, c, d], 5.0)
        assert await until(lambda: logged(logs, "faces.batch"))
        await w.stop()
    assert eng.seen == ["d.jpg", "c.jpg", "a.jpg", "b.jpg"] and eng.loads == 1
    assert entered == [True]
    (batch,) = [e for e in logs if e["event"] == "faces.batch"]
    assert batch["done"] == 4 and "seconds" in batch
    assert not w.available() and w.enqueue([a], P_RECAP) == 0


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
        assert await until(lambda: w.snapshot()["state"] == "paused")
        assert w.snapshot()["paused_reason"] == "sync"
        assert not await w.wait_for([bg], 0.02)
        w.enqueue([urgent], P_RECAP)
        assert await w.wait_for([urgent], 5.0)
        assert eng.seen == ["u.jpg"]
        busy["reason"] = None
        assert await w.wait_for([bg], 5.0)
        await w.stop()
    pauses = [e for e in logs if e["event"] == "faces.pause"]
    # M9: the urgent job is a preemption inside one pause, not a resume + new pause
    assert [(e["state"], e["reason"]) for e in pauses] == [
        ("paused", "sync"),
        ("preempted", "sync"),
        ("resumed", "sync"),
    ]
    assert pauses[2]["paused_ms"] >= pauses[1]["paused_ms"]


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
    w2.enqueue(k, P_RECAP)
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
    assert logged(logs, "faces.item_missing", stage="before", log_level="info")
    assert snap["store_failed"] == snap["failed_before"] == snap["cancelled"] == 0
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
    assert set(ev) <= {"event", "log_level", "state", "idle_s", "forgotten"}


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
    assert w.model_id == "fake-model:1" and w.enqueue([b], P_RECAP) == 0
    (ev,) = [e for e in logs if e["event"] == "faces.unavailable"]
    assert ev["reason"] == "model_hash" and ev["dropped"] == 2
    await w.stop()


@pytest.mark.asyncio
async def test_a_long_pause_also_drops_the_models(tmp_path):
    busy: dict[str, str | None] = {"reason": None}
    eng = GatedEngine()
    w = make(eng, busy=lambda: busy["reason"], idle_unload_s=0.02)
    a, b = jobs(tmp_path, ["a.jpg", "b.jpg"])
    with capture_logs() as logs:
        w.enqueue([a], P_RECAP)
        w.start()
        assert await asyncio.to_thread(eng.entered.wait, 5.0)
        # b is queued and the sync starts before a ends: the queue never runs dry
        busy["reason"] = "sync"
        w.enqueue([b], P_BACKGROUND)
        eng.release.set()
        assert await w.wait_for([a], 5.0)
        assert await until(lambda: logged(logs, "faces.state", state="idle_unloaded"))
        snap = w.snapshot()
        assert (snap["state"], snap["paused_reason"]) == ("paused", "sync")
        busy["reason"] = None
        assert await w.wait_for([b], 5.0)
        await w.stop()
    assert eng.loads == 2
    events = [(e["event"], e.get("state")) for e in logs]
    paused = events.index(("faces.pause", "paused"))
    assert (
        events.index(("faces.state", "idle_unloaded")) > paused
    )  # dropped in the pause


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
        assert await until(lambda: w.pending([a, b, c]) == 0)
        # a job whose row could not be stored is not settled (m1)
        assert await w.wait_for([a, b, c], 5.0) is False
        snap = w.snapshot()
        assert (snap["store_failed"], snap["failed"], snap["done"]) == (2, 0, 1)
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
    with capture_logs() as logs:
        w.enqueue([boom], P_RECAP)
        assert await w.wait_for([boom], 5.0)
    assert logged(logs, "faces.item_failed_before", kind="photo", log_level="info")
    assert eng.seen == ["boom.jpg"]
    snap = w.snapshot()
    assert (snap["failed"], snap["failed_before"], snap["skipped"]) == (1, 1, 0)
    boom.path.write_bytes(b"changed")  # a changed file is tried again
    w.enqueue([boom], P_RECAP)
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
    with capture_logs() as logs:
        w.enqueue([v], P_RECAP)
        w.start()
        assert await w.wait_for([v], 5.0)
    snap = w.snapshot()
    assert (snap["missing"], snap["unreadable"]) == (1, 0)
    assert logged(logs, "faces.item_missing", stage="during", log_level="info")
    assert not store.fresh("photo", "svc", "room", "room/v.jpg", st, eng.model_id)
    await w.stop()


@pytest.mark.asyncio
async def test_a_file_whose_stat_fails_is_its_own_case_not_missing(
    tmp_path, monkeypatch
):
    """A ``stat`` that raises anything but "not found" (a locked file) is
    ``faces.item_failed`` ``stage="stat"`` with ``error_type``, counted
    ``store_failed`` (tried again later), never ``faces.item_missing``."""
    eng = FakeEngine(photos={"locked.jpg": None})
    w = make(eng)
    (j,) = jobs(tmp_path, ["locked.jpg"])
    real = Path.stat

    def locked(self, *args, **kwargs):
        if self.name == "locked.jpg":
            raise PermissionError("invented")
        return real(self, *args, **kwargs)

    monkeypatch.setattr(Path, "stat", locked)
    try:
        with capture_logs() as logs:
            w.enqueue([j], P_RECAP)
            w.start()
            assert await w.wait_for([j], 5.0) is False  # store_failed: not settled
        snap = w.snapshot()
    finally:
        await w.stop()
    assert (snap["store_failed"], snap["missing"]) == (1, 0)
    assert logged(logs, "faces.item_failed", stage="stat", error_type="PermissionError")
    assert not [e for e in logs if e["event"] == "faces.item_missing"]


def test_read_stamp_tells_a_missing_file_from_a_failed_stat(tmp_path, monkeypatch):
    present = tmp_path / "a.jpg"
    present.write_bytes(b"x")
    assert store.read_stamp(present) == (store.stamp(present), None)
    assert store.read_stamp(tmp_path / "gone.jpg") == (None, None)
    assert store.read_stamp(present / "below") == (None, None)  # not a directory
    real = Path.stat

    def locked(self, *args, **kwargs):
        if self.name == "a.jpg":
            raise PermissionError("invented")
        return real(self, *args, **kwargs)

    monkeypatch.setattr(Path, "stat", locked)
    assert store.read_stamp(present) == (None, "PermissionError")
    assert store.stamp(present) is None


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
    assert fw.clear_leftover_copies(d) == (2, 0)
    assert sorted(p.name for p in d.iterdir()) == ["link.mp4", "sub"]
    assert (d / "sub" / "keep.mp4").exists() and outside.exists()
    assert fw.clear_leftover_copies(tmp_path / "absent") == (0, 0)
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    (elsewhere / "own.mp4").write_bytes(b"x")
    linked = tmp_path / "linked_tmp"
    linked.symlink_to(elsewhere, target_is_directory=True)
    assert fw.clear_leftover_copies(linked) == (0, 0)
    assert (elsewhere / "own.mp4").exists()


def test_clearing_leftovers_ignores_errors(tmp_path, monkeypatch):
    d = tmp_path / "faces_tmp"
    d.mkdir()
    (d / "clip.mp4").write_bytes(b"x")

    def refuse(path):
        raise PermissionError("invented")

    monkeypatch.setattr(fw.os, "unlink", refuse)
    assert fw.clear_leftover_copies(d) == (0, 1)


def test_a_temp_folder_that_cannot_be_listed_is_logged(tmp_path, monkeypatch):
    d = tmp_path / "faces_tmp"
    d.mkdir()

    def refuse(path):
        raise PermissionError("invented")

    with capture_logs() as logs:
        assert fw.clear_leftover_copies(tmp_path / "absent") == (0, 0)  # quiet
        monkeypatch.setattr(fw.os, "scandir", refuse)
        assert fw.clear_leftover_copies(d) == (0, 0)
    assert [
        (e["event"], e["error_type"], e["log_level"])
        for e in logs
        if e["event"] == "faces.tmp_unlistable"
    ] == [("faces.tmp_unlistable", "PermissionError", "warning")]


@pytest.mark.asyncio
async def test_the_thread_clears_leftover_copies_once_at_start(tmp_path):
    d = get_app_data_dir() / detector.TMP_DIR
    d.mkdir(parents=True, exist_ok=True)
    (d / "clip-left.mp4").write_bytes(b"x")
    w = make(FakeEngine())
    with capture_logs() as logs:
        w.start()
        assert await until(
            lambda: logged(logs, "faces.tmp_cleared", removed=1, failed=0)
        )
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
    assert w.enqueue(jobs(tmp_path, ["a.jpg"]), P_RECAP) == 0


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
    # prompt: well before the gate's own 5 s timeout could end the analysis
    assert await until(lambda: w.snapshot()["state"] == "stopped", timeout=1.0)
    assert await asyncio.wait_for(waiter, 1.0) is False  # wait_for sees it at once
    assert not w.available() and w.enqueue(a, P_RECAP) == 0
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
    assert w.enqueue([a], P_RECAP) == 1
    w.start()
    assert await w.wait_for([a, x], 5.0)
    assert eng.seen == ["a.jpg", "x.jpg"]
    assert w.snapshot()["queued"] == 3 and w.snapshot()["done"] == 2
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


# --- fixes after review ------------------------------------------------------------


def test_a_stale_entry_never_jumps_the_queue(tmp_path):
    """I2 / race 4, without a thread: validity is the entry's seq, not its priority."""
    w = make(FakeEngine())
    a, x = jobs(tmp_path, ["a.jpg", "x.jpg"])
    w.enqueue([a], P_BACKGROUND)
    w.enqueue([a], P_OSHI)  # the background entry is now stale
    nxt = w._next()
    assert nxt is not None and nxt[2] is a and nxt[0] == P_OSHI
    w._finish(a.key, nxt[1])
    w.enqueue([x], P_BACKGROUND)
    w.enqueue([a], P_BACKGROUND)
    nxt = w._next()
    assert nxt is not None and nxt[2] is x


class StepClock:
    """A loop clock that jumps ``step`` seconds on every reading."""

    def __init__(self, real, step: float) -> None:
        self.real, self.step, self.jumps = real, step, 0.0

    def __call__(self) -> float:
        self.jumps += self.step
        return self.real() + self.jumps


@pytest.mark.asyncio
async def test_wait_for_stops_at_its_deadline_on_the_loop_clock(tmp_path, monkeypatch):
    """I1: polls counted are not enough; a slow loop must not stretch the budget."""
    w = make(FakeEngine())
    j = jobs(tmp_path, ["a.jpg"])
    w.enqueue(j, P_BACKGROUND)  # never started: stays pending
    checks: list[int] = []
    real = w._settled

    def counted(js):
        checks.append(1)
        return real(js)

    monkeypatch.setattr(w, "_settled", counted)
    loop = asyncio.get_running_loop()
    monkeypatch.setattr(loop, "time", StepClock(loop.time, 0.4))
    assert await w.wait_for(j, 1.0) is False
    assert len(checks) <= 3  # the poll count alone allows 500 checks here


@pytest.mark.asyncio
async def test_wait_for_takes_odd_timeouts(tmp_path):
    w = make(FakeEngine())
    j = jobs(tmp_path, ["a.jpg"])
    w.enqueue(j, P_RECAP)
    assert await w.wait_for(j, -1.0) is False
    assert await w.wait_for(j, math.nan) is False
    w.start()
    assert await asyncio.wait_for(w.wait_for(j, math.inf), 5.0) is True
    await w.stop()


@pytest.mark.asyncio
async def test_stop_during_the_load_runs_nothing_and_stays_stopped(tmp_path):
    """M1 + race 5: no analysis after a stop, and the load's end never revives it."""
    eng = GatedEngine()
    eng.gate_load = True
    w = make(eng)
    a = jobs(tmp_path, ["a.jpg"])
    w.enqueue(a, P_RECAP)
    w.start()
    assert await asyncio.to_thread(eng.entered.wait, 5.0)
    with capture_logs() as logs:
        stopping = asyncio.create_task(w.stop())
        assert await until(lambda: w.snapshot()["state"] == "stopped")
        eng.release.set()
        await asyncio.wait_for(stopping, 5.0)
    assert not w.thread.is_alive()  # type: ignore[union-attr]
    assert eng.loads == 1 and eng.seen == []
    states = [e["state"] for e in logs if e["event"] == "faces.state"]
    assert states == ["stopped"]  # the load's end never set "running" after it
    assert w.snapshot()["state"] == "stopped" and not w.available()


@pytest.mark.asyncio
async def test_a_stop_before_the_analysis_cancels_it(tmp_path, monkeypatch):
    """M1: stop seen before the database read and again before the analysis."""
    eng = FakeEngine()
    armed = threading.Event()

    def busy():
        if armed.is_set():
            w._stop.set()  # stop() arrives right after the pause check
        return None

    w = make(eng, busy=busy)
    a, b, c = jobs(tmp_path, ["a.jpg", "b.jpg", "c.jpg"])
    w.enqueue([a], P_RECAP)
    w.start()
    assert await w.wait_for([a], 5.0)
    armed.set()
    with capture_logs() as logs:
        w.enqueue([b], P_RECAP)
        assert await until(lambda: w.snapshot()["cancelled"] == 1)
    assert eng.seen == ["a.jpg"] and not is_fresh(b, eng.model_id)
    assert logged(logs, "faces.item_cancelled", kind="photo", log_level="info")
    await w.stop()

    eng2 = FakeEngine()
    w2 = make(eng2)
    real_fresh = store.fresh

    def fresh_then_stop(*args):
        answer = real_fresh(*args)
        w2._stop.set()  # stop() arrives during the database read
        return answer

    monkeypatch.setattr(store, "fresh", fresh_then_stop)
    w2.enqueue([c], P_RECAP)
    w2.start()
    assert await until(lambda: w2.snapshot()["cancelled"] == 1)
    assert eng2.seen == [] and eng2.loads == 1
    await w2.stop()


@pytest.mark.asyncio
async def test_a_failure_is_forgotten_at_the_idle_unload(tmp_path):
    """M4: one more try per idle cycle, never sooner."""
    eng = FakeEngine(raise_on={"boom.jpg"})
    w = make(eng, idle_unload_s=0.02)
    (boom,) = jobs(tmp_path, ["boom.jpg"])
    with capture_logs() as logs:
        w.enqueue([boom], P_RECAP)
        w.start()
        assert await w.wait_for([boom], 5.0)
        assert await until(lambda: logged(logs, "faces.state", state="idle_unloaded"))
        w.enqueue([boom], P_RECAP)
        assert await w.wait_for([boom], 5.0)
        await w.stop()
    assert eng.seen == ["boom.jpg", "boom.jpg"] and w.snapshot()["failed"] == 2
    assert logged(logs, "faces.state", state="idle_unloaded", forgotten=1)


@pytest.mark.asyncio
async def test_a_file_queued_again_during_its_analysis_gets_another_pass(tmp_path):
    """M5: whatever the priority; the extra pass is cheap when nothing changed."""
    eng = GatedEngine()
    w = make(eng)
    a, b = jobs(tmp_path, ["a.jpg", "b.jpg"])
    w.enqueue([a], P_RECAP)
    w.start()
    assert await asyncio.to_thread(eng.entered.wait, 5.0)
    assert w.enqueue([a], P_RECAP) == 1  # same priority
    assert w.enqueue([a], P_BACKGROUND) == 0  # already queued again
    eng.release.set()
    assert await w.wait_for([a], 5.0)
    snap = w.snapshot()
    assert eng.seen == ["a.jpg"] and (snap["done"], snap["skipped"]) == (1, 1)
    eng.release.clear()
    eng.entered.clear()
    w.enqueue([b], P_RECAP)
    assert await asyncio.to_thread(eng.entered.wait, 5.0)
    b.path.write_bytes(b"changed meanwhile")
    assert w.enqueue([b], P_BACKGROUND) == 1  # worse priority
    eng.release.set()
    assert await w.wait_for([b], 5.0)
    assert eng.seen == ["a.jpg", "b.jpg", "b.jpg"]  # the change is analysed
    await w.stop()


@pytest.mark.asyncio
async def test_a_broken_cleanup_never_turns_faces_off(tmp_path, monkeypatch):
    """M6."""

    def broken():
        raise PermissionError("invented")

    monkeypatch.setattr(fw, "get_app_data_dir", broken)
    w = make(FakeEngine())
    j = jobs(tmp_path, ["a.jpg"])
    with capture_logs() as logs:
        w.enqueue(j, P_RECAP)
        w.start()
        assert await w.wait_for(j, 5.0)
        await w.stop()
    assert logged(logs, "faces.tmp_clear_failed", error_type="PermissionError")
    assert not logged(logs, "faces.unavailable")


@pytest.mark.asyncio
async def test_the_thread_reports_copies_it_could_not_remove(tmp_path, monkeypatch):
    """M7."""
    d = get_app_data_dir() / detector.TMP_DIR
    d.mkdir(parents=True, exist_ok=True)
    (d / "clip-locked.mp4").write_bytes(b"x")

    def refuse(path):
        raise PermissionError("invented")

    monkeypatch.setattr(fw.os, "unlink", refuse)
    w = make(FakeEngine())
    with capture_logs() as logs:
        w.start()
        assert await until(
            lambda: logged(logs, "faces.tmp_cleared", removed=0, failed=1)
        )
        await w.stop()
    monkeypatch.undo()
    (d / "clip-locked.mp4").unlink()


@pytest.mark.asyncio
async def test_stop_twice_logs_once():
    """M8."""
    w = make(FakeEngine())
    w.start()
    with capture_logs() as logs:
        await w.stop()
        await w.stop()
    assert len([e for e in logs if e.get("state") == "stopped"]) == 1
    w._pause("sync")  # a pause decided just before the stop never revives it
    assert (w.snapshot()["state"], w.snapshot()["paused_reason"]) == ("stopped", None)


@pytest.mark.asyncio
async def test_the_shutdown_flag_empties_the_queue(tmp_path):
    """M8: a worker ended by the app's shutdown shows nothing pending."""
    w = FaceWorker(engine_factory=FakeEngine, is_busy=lambda: "sync", poll_s=0.01)
    bg = jobs(tmp_path, ["bg.jpg"])
    w.enqueue(bg, P_BACKGROUND)
    w.start()
    assert await until(lambda: w.snapshot()["state"] == "paused")
    shutdown_state.begin_shutdown()
    await asyncio.to_thread(w.thread.join, 5.0)  # type: ignore[union-attr]
    snap = w.snapshot()
    assert (snap["state"], snap["pending"], snap["paused_reason"]) == (
        "stopped",
        0,
        None,
    )
    await w.stop()


# --- follow-up after the re-review ----------------------------------------------------


@pytest.mark.asyncio
async def test_a_worse_re_enqueue_of_the_job_in_progress_keeps_it_urgent(tmp_path):
    """N1: a sync's feed never demotes the file a recap is waiting for."""
    eng = GatedEngine()
    w = make(eng, busy=lambda: "sync")
    a = jobs(tmp_path, ["a.jpg"])
    w.enqueue(a, P_RECAP)
    w.start()
    assert await asyncio.to_thread(eng.entered.wait, 5.0)
    assert w.enqueue(a, P_BACKGROUND) == 1  # the extra pass, at the better priority
    eng.release.set()
    assert await w.wait_for(a, 1.0)  # the sync never ended
    snap = w.snapshot()
    assert eng.seen == ["a.jpg"] and (snap["done"], snap["skipped"]) == (1, 1)
    await w.stop()


@pytest.mark.asyncio
async def test_one_preempted_line_per_preemption_and_a_dry_queue_ends_the_pause(
    tmp_path,
):
    """N2 + N3."""
    eng = FakeEngine()
    w = make(eng, busy=lambda: "sync")
    bg, u1, u2 = jobs(tmp_path, ["bg.jpg", "u1.jpg", "u2.jpg"])
    with capture_logs() as logs:
        w.enqueue([bg], P_BACKGROUND)
        w.start()
        assert await until(lambda: w.snapshot()["state"] == "paused")
        w.enqueue([u1, u2], P_RECAP)
        assert await w.wait_for([u1, u2], 5.0)
        assert await until(lambda: w.snapshot()["state"] == "paused")  # back on bg
        states = [e["state"] for e in list(logs) if e["event"] == "faces.pause"]
        assert states == ["paused", "preempted"]  # one line for both urgent jobs
        w.enqueue([bg], P_RECAP)  # nothing is left to hold back
        assert await w.wait_for([bg], 5.0)
        assert await until(lambda: logged(logs, "faces.pause", state="ended"))
        snap = w.snapshot()
        assert (snap["state"], snap["paused_reason"]) == ("running", None)
        await w.stop()
    pauses = [e for e in logs if e["event"] == "faces.pause"]
    assert [(e["state"], e["reason"]) for e in pauses] == [
        ("paused", "sync"),
        ("preempted", "sync"),
        ("preempted", "sync"),
        ("ended", "sync"),
    ]
    assert eng.seen == ["u1.jpg", "u2.jpg", "bg.jpg"]


# --- the wave review's fix round ---------------------------------------------------


@pytest.mark.asyncio
async def test_the_newest_urgent_batch_runs_first(tmp_path):
    """I2: the member the fan opened last is not stuck behind an earlier one."""
    eng = FakeEngine()
    w = make(eng)
    a1, a2, b1, b2 = jobs(tmp_path, ["a1.jpg", "a2.jpg", "b1.jpg", "b2.jpg"])
    w.enqueue([a1, a2], P_RECAP)
    w.enqueue([b1, b2], P_RECAP)
    w.start()
    assert await w.wait_for([a1, a2, b1, b2], 5.0)
    await w.stop()
    assert eng.seen == ["b1.jpg", "b2.jpg", "a1.jpg", "a2.jpg"]


@pytest.mark.asyncio
async def test_a_repeated_request_moves_its_pending_jobs_to_the_newest_batch(
    tmp_path,
):
    eng = GatedEngine()
    w = make(eng)
    a1, a2, b1, b2 = jobs(tmp_path, ["a1.jpg", "a2.jpg", "b1.jpg", "b2.jpg"])
    with capture_logs() as logs:
        w.enqueue([a1, a2], P_RECAP)
        w.enqueue([b1, b2], P_RECAP)
        w.start()
        assert await asyncio.to_thread(eng.entered.wait, 5.0)  # b1 in progress
        assert w.enqueue([a1, a2], P_RECAP) == 0  # moved, not added
        moved = w.snapshot()
        eng.release.set()
        assert await w.wait_for([a1, a2, b1, b2], 5.0)
        done = w.snapshot()
        await w.stop()
    assert eng.seen == ["b1.jpg", "a1.jpg", "a2.jpg", "b2.jpg"]
    assert (moved["pending"], moved["queued"]) == (4, 4)
    assert (done["done"], done["queued"], done["pending"]) == (4, 4, 0)
    assert logged(logs, "faces.queued", jobs=0, moved=2, priority=P_RECAP)


@pytest.mark.parametrize("priority", [P_OSHI, P_BACKGROUND])
def test_feed_jobs_stay_first_in_first_out(tmp_path, priority):
    w = make(FakeEngine())
    x, y, r = jobs(tmp_path, ["x.jpg", "y.jpg", "r.jpg"])
    w.enqueue([x], priority)
    w.enqueue([y], priority)
    assert w.enqueue([x], priority) == 0  # asked again: no move, no new entry
    nxt = w._next()
    assert nxt is not None and nxt[2] is x
    w.enqueue([r], P_RECAP)  # an urgent job still goes before both
    nxt = w._next()
    assert nxt is not None and nxt[2] is r


@pytest.mark.asyncio
async def test_wait_for_is_not_settled_once_the_worker_is_stopping(tmp_path):
    w = make(FakeEngine())
    j = jobs(tmp_path, ["a.jpg"])
    assert await w.wait_for(j, 0.05) is True  # nothing pending
    w._stop.set()  # stop() has begun; the queue may not be cleared yet
    assert await w.wait_for(j, 0.05) is False
    w2 = make(FakeEngine())
    shutdown_state.begin_shutdown()
    assert await w2.wait_for(j, 0.05) is False


class RecordingCondition(threading.Condition):
    """Records ``(pending, state)`` of a worker each time its lock is released."""

    def __init__(self) -> None:
        super().__init__()
        self.worker: FaceWorker | None = None
        self.seen: list[tuple[int, str]] = []

    def __exit__(self, *exc):
        if self.worker is not None:
            self.seen.append((len(self.worker._pending), self.worker._state))
        return super().__exit__(*exc)


def test_the_end_of_the_thread_clears_the_queue_and_stops_in_one_step(tmp_path):
    """m1: no moment with the queue empty and the worker not yet stopped."""
    w = make(FakeEngine())
    cv = RecordingCondition()
    w._cv = cv
    w.enqueue(jobs(tmp_path, ["a.jpg"]), P_RECAP)
    cv.worker = w
    w._ended()
    assert cv.seen and all(state == "stopped" for _, state in cv.seen)
    assert w._pending == {}


@pytest.mark.asyncio
async def test_a_job_whose_result_could_not_be_stored_is_not_settled(
    tmp_path, monkeypatch
):
    real_put = store.put_photo
    broken = {"put": True}

    def put_photo(service_dir, member_dir, media_file, *rest):
        if broken["put"] and media_file.endswith("a.jpg"):
            raise sqlite3.OperationalError("database is locked")
        return real_put(service_dir, member_dir, media_file, *rest)

    monkeypatch.setattr(store, "put_photo", put_photo)
    w = make(FakeEngine())
    a, b = jobs(tmp_path, ["a.jpg", "b.jpg"])
    w.enqueue([a, b], P_RECAP)
    w.start()
    # the failure lands before the wait begins (the recap's quiet-days scan)
    assert await until(lambda: w.pending([a, b]) == 0)
    assert w.snapshot()["store_failed"] == 1
    assert await w.wait_for([a, b], 0.05) is False
    assert await w.wait_for([b], 0.05) is True  # b itself was stored
    broken["put"] = False
    w.enqueue([a], P_RECAP)  # queued again: it is waited for afresh
    assert await w.wait_for([a, b], 5.0) is True
    await w.stop()


@pytest.mark.asyncio
async def test_a_skipped_job_says_why(tmp_path):
    eng = FakeEngine()
    w = make(eng)
    a = jobs(tmp_path, ["a.jpg"])
    w.enqueue(a, P_RECAP)
    w.start()
    assert await w.wait_for(a, 5.0)
    with capture_logs() as logs:
        w.enqueue(a, P_RECAP)
        assert await w.wait_for(a, 5.0)
    await w.stop()
    assert logged(logs, "faces.item", outcome="skipped", reason="fresh_row")


@pytest.mark.asyncio
async def test_an_unavailable_engine_logs_the_cause_type(tmp_path):
    class Load(FakeEngine):
        def load(self) -> None:
            try:
                raise OSError("invented")
            except OSError as exc:
                raise detector.FacesUnavailable("model_unreadable") from exc

    w = make(Load())
    j = jobs(tmp_path, ["a.jpg"])
    with capture_logs() as logs:
        w.enqueue(j, P_RECAP)
        w.start()
        assert not await w.wait_for(j, 5.0)
    await w.stop()
    assert logged(
        logs, "faces.unavailable", reason="model_unreadable", error_type="OSError"
    )


def _put_failing_once(monkeypatch, name: str) -> None:
    """The first store write of ``name`` raises (a locked database), later ones work."""
    real_put = store.put_photo
    failed: list[str] = []

    def put_photo(service_dir, member_dir, media_file, *rest):
        if media_file.endswith(name) and not failed:
            failed.append(media_file)
            raise sqlite3.OperationalError("database is locked")
        return real_put(service_dir, member_dir, media_file, *rest)

    monkeypatch.setattr(store, "put_photo", put_photo)


class GateOn(GatedEngine):
    """Blocks only in the analysis of the photo named ``name``."""

    def __init__(self, name: str) -> None:
        super().__init__()
        self.name = name

    def analyse_photo(self, path: Path):
        if path.name == self.name:
            self._gate()
        return FakeEngine.analyse_photo(self, path)


@pytest.mark.asyncio
async def test_an_early_store_failure_does_not_cut_the_wait_for_the_others_short(
    tmp_path, monkeypatch
):
    _put_failing_once(monkeypatch, "a.jpg")
    eng = GateOn("b.jpg")
    w = make(eng)
    a, b = jobs(tmp_path, ["a.jpg", "b.jpg"])
    w.enqueue([a, b], P_RECAP)
    w.start()
    # a fails its store write; b is held in its analysis
    assert await asyncio.to_thread(eng.entered.wait, 5.0)
    assert w.snapshot()["store_failed"] == 1
    waiting = asyncio.ensure_future(w.wait_for([a, b], 5.0))
    await asyncio.sleep(0.05)
    assert not waiting.done()  # b is still pending: the wait goes on
    eng.release.set()
    assert await waiting is False  # then a's failed write decides
    assert is_fresh(b, eng.model_id)
    await w.stop()


@pytest.mark.asyncio
async def test_a_job_queued_again_during_a_failed_pass_is_waited_for_its_next(
    tmp_path, monkeypatch
):
    _put_failing_once(monkeypatch, "a.jpg")
    eng = GatedEngine()
    w = make(eng)
    a = jobs(tmp_path, ["a.jpg"])
    w.enqueue(a, P_RECAP)
    w.start()
    assert await asyncio.to_thread(eng.entered.wait, 5.0)
    assert w.enqueue(a, P_RECAP) == 1  # queued again while in progress
    waiting = asyncio.ensure_future(w.wait_for(a, 5.0))
    eng.release.set()  # first pass: store_failed; second pass: stored
    assert await waiting is True
    snap = w.snapshot()
    assert (snap["store_failed"], snap["done"]) == (1, 1)
    assert is_fresh(a[0], eng.model_id)
    await w.stop()


# --- the recap preparation's accessor --------------------------------------------


def test_pending_for_counts_one_service_folders_jobs(tmp_path):
    w = make(FakeEngine())
    a, b = jobs(tmp_path, ["a.jpg", "b.jpg"])
    (c,) = jobs(tmp_path, ["c.jpg"])
    other = FaceJob(c.kind, "other", c.member_dir, c.media_file, c.path)
    w.enqueue([a, b], P_BACKGROUND)
    w.enqueue([other], P_RECAP)
    assert (w.pending_for("svc"), w.pending_for("other"), w.pending_for("x")) == (
        2,
        1,
        0,
    )
    nxt = w._next()
    assert nxt is not None
    with w._cv:
        w._current = (nxt[2].key, nxt[1], nxt[0])
    assert w.pending_for(nxt[2].service_dir) >= 1  # the job in progress counts
    w._finish(nxt[2].key, nxt[1])
    assert w.pending_for("svc") + w.pending_for("other") == 2


@pytest.fixture
def drained(monkeypatch):
    heard: list[str] = []
    fw.set_drained_listener(lambda: heard.append("drained"))
    yield heard
    fw.set_drained_listener(None)


def _done(w: FaceWorker, job: FaceJob, wrote: bool = True) -> None:
    """Finish ``job`` as the thread does, without a thread."""
    seq = w._pending[job.key][1]
    w._finish(job.key, seq)
    w._note_drained(wrote)


def _elsewhere(job: FaceJob, service_dir: str) -> FaceJob:
    """``job``'s file as a job of another service folder."""
    return FaceJob(job.kind, service_dir, job.member_dir, job.media_file, job.path)


def test_the_drained_listener_hears_the_end_of_a_stretch_once(tmp_path, drained):
    """I-2: a stretch is the whole queue (every service folder, every
    priority); its end is told once, with no folder, when a job stored a row."""
    w = make(FakeEngine())
    a, b = jobs(tmp_path, ["a.jpg", "b.jpg"])
    (c,) = jobs(tmp_path, ["c.jpg"])
    other = _elsewhere(c, "other")
    w.enqueue([a, b], P_BACKGROUND)
    w.enqueue([other], P_RECAP)
    _done(w, a)
    assert drained == []  # b and the other folder's job are still queued
    _done(w, b, wrote=False)
    assert drained == []  # "svc" ran dry, but "other" still has a job
    _done(w, other, wrote=False)
    assert drained == ["drained"]  # once, when nothing is left (a wrote)
    assert w._stretch_wrote is False  # the next stretch starts afresh


def test_a_stretch_at_the_users_priority_that_stored_a_row_tells(tmp_path, drained):
    """I-2: a recap the fan opened stores rows that move the faces token of
    every service, so its stretch is a wake like any other."""
    w = make(FakeEngine())
    (d,) = jobs(tmp_path, ["d.jpg"])
    w.enqueue([d], P_RECAP)
    _done(w, d)
    assert drained == ["drained"]


def test_a_drained_listener_that_raises_never_stops_the_worker(tmp_path):
    def boom():
        raise RuntimeError("invented")

    fw.set_drained_listener(boom)
    try:
        w = make(FakeEngine())
        (a,) = jobs(tmp_path, ["a.jpg"])
        w.enqueue([a], P_OSHI)
        with capture_logs() as logs:
            _done(w, a)
    finally:
        fw.set_drained_listener(None)
    assert {
        "event": "faces.drained_listener_failed",
        "error_type": "RuntimeError",
        "log_level": "warning",
    } in logs


@pytest.mark.asyncio
async def test_the_thread_tells_the_listener_once_its_jobs_end(tmp_path, drained):
    w = make(FakeEngine())
    a, b = jobs(tmp_path, ["a.jpg", "b.jpg"])
    other = _elsewhere(b, "other")
    w.enqueue([a], P_BACKGROUND)
    w.enqueue([other], P_RECAP)
    w.start()
    try:
        assert await w.wait_for([a, other], 5.0)
        assert await until(lambda: drained == ["drained"])
    finally:
        await w.stop()
    assert drained == ["drained"]  # one stretch over two folders: one call


def test_a_stretch_that_stored_nothing_wakes_nobody(tmp_path, drained):
    """A job that keeps failing is listed again by every build: no wake loop."""
    w = make(FakeEngine())
    a, b = jobs(tmp_path, ["a.jpg", "b.jpg"])
    w.enqueue([a], P_BACKGROUND)
    w.enqueue([b], P_RECAP)
    _done(w, b, wrote=False)
    _done(w, a, wrote=False)
    assert drained == []
    assert w._stretch_wrote is False  # the stretch is closed all the same
    w.enqueue([a], P_BACKGROUND)
    _done(w, a, wrote=True)
    assert drained == ["drained"]


@pytest.mark.asyncio
async def test_a_job_that_keeps_failing_never_tells_the_listener(tmp_path, drained):
    w = make(FakeEngine(raise_on={"a.jpg"}))
    (a,) = jobs(tmp_path, ["a.jpg"])
    w.start()
    try:
        for _ in range(3):  # queued again, as every background build would
            w.enqueue([a], P_BACKGROUND)
            await w.wait_for([a], 5.0)
            assert await until(lambda: w.snapshot()["pending"] == 0)
    finally:
        await w.stop()
    assert w.snapshot()["failed"] == 1 and w.snapshot()["failed_before"] == 2
    assert drained == []


def test_turning_unavailable_after_a_stored_row_tells_once(tmp_path, drained):
    """No job of that stretch will end, so its end is told at once."""
    w = make(FakeEngine())
    a, b = jobs(tmp_path, ["a.jpg", "b.jpg"])
    w.enqueue([a, b], P_BACKGROUND)
    _done(w, a)  # stored a row; b is still queued
    assert drained == []
    w._unavailable("crashed", "Boom")
    assert drained == ["drained"]
    w._unavailable("crashed", "Boom")
    assert drained == ["drained"]
    quiet = make(FakeEngine())
    quiet.enqueue([a], P_BACKGROUND)
    quiet._unavailable("load_failed", "OSError")  # nothing stored: no wake
    assert drained == ["drained"]


@pytest.mark.asyncio
async def test_every_stored_row_is_counted_as_it_is_stored(tmp_path, monkeypatch):
    """I-2: ``rows_stored`` moves by one per row written (``done`` or
    ``unreadable``), before the job leaves the queue, and with nothing else."""
    eng = FakeEngine(photos={"bad.jpg": None}, raise_on={"boom.jpg"})
    w = make(eng)
    face, bad, boom, locked = jobs(
        tmp_path, ["face.jpg", "bad.jpg", "boom.jpg", "locked.jpg"]
    )
    gone = FaceJob("photo", "svc", "room", "room/gone.jpg", tmp_path / "gone.jpg")
    _put_failing_once(monkeypatch, "locked.jpg")
    seen: list[int] = []
    real_finish = w._finish

    def finish(key, seq):
        seen.append(fw.rows_stored())  # the job is still queued here
        real_finish(key, seq)

    monkeypatch.setattr(w, "_finish", finish)
    before = fw.rows_stored()
    every = [face, bad, boom, gone, locked]
    w.enqueue(every, P_BACKGROUND)
    w.start()
    try:
        assert await until(lambda: w.pending(every) == 0)
        assert w.snapshot()["store_failed"] == 1
        assert fw.rows_stored() - before == 2  # done + unreadable
        assert [n - before for n in seen] == [1, 2, 2, 2, 2]  # queue order
        w.enqueue([face, bad], P_BACKGROUND)  # fresh rows: skipped
        assert await w.wait_for([face, bad], 5.0)
        assert fw.rows_stored() - before == 2
    finally:
        await w.stop()
