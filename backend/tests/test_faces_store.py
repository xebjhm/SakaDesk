"""Derived face tables in memories_index.db (spec §6.5)."""

from __future__ import annotations

import contextlib

import numpy as np
import pytest
from structlog.testing import capture_logs

from backend.services.memories import index as mi
from backend.services.memories.faces import store
from backend.services.memories.faces.detector import VideoFrame
from backend.tests.faces_fakes import face_at, photo_result, unit_vec, video_result

M = "fake-model:1"


@pytest.fixture(autouse=True)
def db(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    store._reset_for_tests()
    yield
    store._reset_for_tests()


def test_pack_round_trip():
    faces = [
        face_at(1, 2, 30, 40, emb=unit_vec(1), score=0.8),
        face_at(5, 6, 7, 8, emb=unit_vec(2)),
    ]
    blob = store.pack_faces(faces)
    assert len(blob) == 2 * store.FACE_FLOATS * 4
    back = store.unpack_faces(blob)
    assert [f.box for f in back] == [(1.0, 2.0, 30.0, 40.0), (5.0, 6.0, 7.0, 8.0)]
    assert back[0].score == pytest.approx(0.8)
    assert np.allclose(back[1].emb, unit_vec(2))
    assert store.pack_faces([]) == b"" and store.unpack_faces(b"") == ()
    frames = [
        VideoFrame(0.0, 0, None),
        VideoFrame(0.5, 2, face_at(9, 9, 20, 20, emb=unit_vec(3))),
    ]
    got = store.unpack_frames(store.pack_frames(frames))
    assert got[0].face is None and got[0].n == 0 and got[0].t == 0.0
    assert got[1].n == 2 and got[1].face.box == (9.0, 9.0, 20.0, 20.0)
    assert store.unpack_frames(store.pack_frames([])) == ()


def test_stamp(tmp_path):
    p = tmp_path / "a.jpg"
    assert store.stamp(p) is None
    p.write_bytes(b"abc")
    size, mtime = store.stamp(p)
    assert size == 3 and mtime > 0


def test_put_fresh_rows_and_generation():
    g0 = store.generation()
    res = photo_result(
        w=40, h=30, faces=[face_at(10, 5, 16, 16, emb=unit_vec(1))], luma=(90.5, 33.25)
    )
    store.put_photo("svc", "room", "room/1.jpg", (3, 7), M, res)
    store.put_photo("svc", "room", "room/2.jpg", (4, 8), M, None)  # unreadable
    assert store.generation() == g0 + 2
    assert store.fresh("photo", "svc", "room", "room/1.jpg", (3, 7), M)
    assert not store.fresh(
        "photo", "svc", "room", "room/1.jpg", (3, 9), M
    )  # file changed
    assert not store.fresh("photo", "svc", "room", "room/1.jpg", (3, 7), "other")
    assert not store.fresh("video", "svc", "room", "room/1.jpg", (3, 7), M)
    rows = store.photo_rows(
        "svc",
        M,
        {
            ("room", "room/1.jpg"): (3, 7),
            ("room", "room/2.jpg"): (4, 8),
            ("room", "room/3.jpg"): (1, 1),
        },
    )
    one = rows[("room", "room/1.jpg")]
    assert (one.w, one.h, one.luma_mean, one.luma_std) == (40, 30, 90.5, 33.25)
    assert one.readable and one.faces[0].box == (10.0, 5.0, 16.0, 16.0)
    two = rows[("room", "room/2.jpg")]
    assert not two.readable and two.faces == () and two.luma_mean is None
    assert ("room", "room/3.jpg") not in rows
    assert (
        store.photo_rows("svc", M, {("room", "room/1.jpg"): (3, 8)}) == {}
    )  # stale stamp


def test_video_rows():
    frames = [VideoFrame(0.0, 1, face_at(1, 1, 50, 50, emb=unit_vec(4)))]
    store.put_video(
        "svc", "room", "room/v.mp4", (10, 20), M, video_result(frames, fps=29.97)
    )
    store.put_video("svc", "room", "room/bad.mp4", (11, 21), M, None)
    rows = store.video_rows(
        "svc", M, {("room", "room/v.mp4"): (10, 20), ("room", "room/bad.mp4"): (11, 21)}
    )
    v = rows[("room", "room/v.mp4")]
    assert v.readable and (v.w, v.h, v.fps) == (400, 400, 29.97) and v.frames[0].n == 1
    assert not rows[("room", "room/bad.mp4")].readable


def test_embeddings_per_room_and_memo():
    emb, rooms = store.embeddings(M)
    assert emb.shape == (0, 128) and rooms == {}
    two = photo_result(
        faces=[
            face_at(0, 0, 9, 9, emb=unit_vec(1)),
            face_at(0, 0, 9, 9, emb=unit_vec(2)),
        ]
    )
    store.put_photo("svc", "a", "a/1.jpg", (1, 1), M, two)
    store.put_photo(
        "svc",
        "b",
        "b/1.jpg",
        (1, 1),
        M,
        photo_result(faces=[face_at(0, 0, 9, 9, emb=unit_vec(3))]),
    )
    store.put_photo("svc", "c", "c/1.jpg", (1, 1), "old-model", two)
    emb, rooms = store.embeddings(M)
    assert emb.shape == (3, 128)
    assert rooms == {("svc", "a"): 2, ("svc", "b"): 1}
    assert store.embeddings(M)[0] is emb  # memoised until the next write
    store.put_photo("svc", "b", "b/2.jpg", (1, 1), M, None)
    assert store.embeddings(M)[0] is not emb


def _raw(sql: str, args: tuple = ()) -> None:
    import sqlite3

    c = sqlite3.connect(mi._path())
    with c:
        c.execute(sql, args)
    c.close()


def test_embeddings_are_read_only():
    store.put_photo(
        "svc",
        "a",
        "a/1.jpg",
        (1, 1),
        M,
        photo_result(faces=[face_at(0, 0, 9, 9, emb=unit_vec(1))]),
    )
    emb, rooms = store.embeddings(M)
    assert not emb.flags.writeable
    with pytest.raises(ValueError):
        emb[:] = 0
    with pytest.raises(TypeError):
        rooms[("svc", "x")] = 1  # type: ignore[index]
    assert store.embeddings(M)[0] is emb and np.allclose(emb[0], unit_vec(1))


def test_embeddings_stable_order_with_interleaved_rooms():
    for i, room in enumerate(["b", "a", "b", "a"]):
        f = photo_result(faces=[face_at(0, 0, 9, 9, emb=unit_vec(10 + i))])
        store.put_photo("svc", room, f"{room}/{i}.jpg", (1, 1), M, f)
    emb, rooms = store.embeddings(M)
    assert list(rooms) == [("svc", "a"), ("svc", "b")]
    # room a (files 1, 3) first, then room b (files 0, 2), each by file name
    want = [unit_vec(11), unit_vec(13), unit_vec(10), unit_vec(12)]
    assert np.allclose(emb, np.stack(want))


def _put_two_photos():
    for name, seed in (("good", 1), ("bad", 2)):
        store.put_photo(
            "svc",
            "r",
            f"r/{name}.jpg",
            (1, 1),
            M,
            photo_result(faces=[face_at(0, 0, 9, 9, emb=unit_vec(seed))]),
        )


def test_malformed_photo_row_heals_and_never_fails_a_read():
    from structlog.testing import capture_logs

    _put_two_photos()
    _raw(
        "UPDATE photo_faces SET faces = substr(faces, 1, 100) WHERE media_file = 'r/bad.jpg'"
    )
    wanted = {("r", "r/good.jpg"): (1, 1), ("r", "r/bad.jpg"): (1, 1)}
    assert not store.fresh("photo", "svc", "r", "r/bad.jpg", (1, 1), M)
    assert store.fresh("photo", "svc", "r", "r/good.jpg", (1, 1), M)
    with capture_logs() as logs:
        rows = store.photo_rows("svc", M, wanted)
    assert list(rows) == [("r", "r/good.jpg")]
    assert logs == [
        {
            "event": "faces.store_skipped",
            "kind": "photo",
            "rows": 1,
            "log_level": "warning",
        }
    ]
    with capture_logs() as logs:
        emb, rooms = store.embeddings(M)
    assert emb.shape == (1, 128) and rooms == {("svc", "r"): 1}
    assert logs == [
        {
            "event": "faces.store_skipped",
            "kind": "photo",
            "rows": 1,
            "log_level": "warning",
        }
    ]
    with capture_logs() as logs:
        store.photo_rows("svc", M, {("r", "r/good.jpg"): (1, 1)})
    assert logs == []
    store.put_photo(
        "svc",
        "r",
        "r/bad.jpg",
        (1, 1),
        M,
        photo_result(faces=[face_at(0, 0, 9, 9, emb=unit_vec(2))]),
    )
    assert store.fresh("photo", "svc", "r", "r/bad.jpg", (1, 1), M)
    assert len(store.photo_rows("svc", M, wanted)) == 2


def test_malformed_video_row_heals_and_never_fails_a_read():
    from structlog.testing import capture_logs

    fr = [VideoFrame(0.0, 1, face_at(1, 1, 50, 50, emb=unit_vec(4)))]
    store.put_video("svc", "r", "r/good.mp4", (1, 1), M, video_result(fr))
    store.put_video("svc", "r", "r/bad.mp4", (1, 1), M, video_result(fr))
    _raw(
        'UPDATE video_faces SET "rows" = substr("rows", 1, 7) WHERE media_file = ?',
        ("r/bad.mp4",),
    )
    wanted = {("r", "r/good.mp4"): (1, 1), ("r", "r/bad.mp4"): (1, 1)}
    assert not store.fresh("video", "svc", "r", "r/bad.mp4", (1, 1), M)
    assert store.fresh("video", "svc", "r", "r/good.mp4", (1, 1), M)
    with capture_logs() as logs:
        rows = store.video_rows("svc", M, wanted)
    assert list(rows) == [("r", "r/good.mp4")]
    assert logs == [
        {
            "event": "faces.store_skipped",
            "kind": "video",
            "rows": 1,
            "log_level": "warning",
        }
    ]
    store.put_video("svc", "r", "r/bad.mp4", (1, 1), M, video_result(fr))
    assert len(store.video_rows("svc", M, wanted)) == 2


@pytest.mark.parametrize("fps", [float("nan"), float("inf"), -5.0, 0.0])
def test_put_video_stores_zero_for_a_bad_frame_rate(fps):
    store.put_video(
        "svc",
        "r",
        "r/v.mp4",
        (1, 1),
        M,
        video_result([VideoFrame(0.0, 0, None)], fps=fps),
    )
    rows = store.video_rows("svc", M, {("r", "r/v.mp4"): (1, 1)})
    assert rows[("r", "r/v.mp4")].fps == 0.0


def test_generations_of_two_new_databases_differ(tmp_path):
    g1 = store.generation()
    mi.set_db_path(tmp_path / "other.db")
    g2 = store.generation()
    assert g1 != g2 and g1 > 0 and g2 > 0
    assert store.generation() == g2  # stable until a write


def test_video_rows_stale_stamp_and_other_model():
    store.put_video(
        "svc", "r", "r/v.mp4", (1, 2), M, video_result([VideoFrame(0.0, 0, None)])
    )
    assert store.video_rows("svc", M, {("r", "r/v.mp4"): (1, 3)}) == {}
    assert store.video_rows("svc", "other", {("r", "r/v.mp4"): (1, 2)}) == {}
    assert len(store.video_rows("svc", M, {("r", "r/v.mp4"): (1, 2)})) == 1


def test_re_put_replaces_the_row():
    one = photo_result(w=10, h=10, faces=[face_at(0, 0, 9, 9, emb=unit_vec(1))])
    two = photo_result(w=20, h=20, faces=[])
    store.put_photo("svc", "r", "r/1.jpg", (1, 1), M, one)
    store.put_photo("svc", "r", "r/1.jpg", (2, 2), M, two)
    assert store.photo_rows("svc", M, {("r", "r/1.jpg"): (1, 1)}) == {}
    row = store.photo_rows("svc", M, {("r", "r/1.jpg"): (2, 2)})[("r", "r/1.jpg")]
    assert (row.w, row.faces) == (20, ())
    import sqlite3

    c = sqlite3.connect(mi._path())
    assert c.execute("SELECT count(*) FROM photo_faces").fetchone()[0] == 1
    c.close()


def test_memo_is_per_model_and_sees_another_connection():
    import sqlite3

    f = photo_result(faces=[face_at(0, 0, 9, 9, emb=unit_vec(1))])
    store.put_photo("svc", "a", "a/1.jpg", (1, 1), M, f)
    store.put_photo("svc", "a", "a/2.jpg", (1, 1), "old-model", f)
    emb_m = store.embeddings(M)[0]
    emb_o = store.embeddings("old-model")[0]
    assert emb_m is not emb_o
    assert store.embeddings(M)[0] is emb_m and store.embeddings("old-model")[0] is emb_o
    c = sqlite3.connect(mi._path())
    with c:
        c.execute(
            "INSERT INTO photo_faces(service_dir, member_dir, media_file, size, mtime_ns, model,"
            " w, h, n, luma_mean, luma_std, faces) VALUES ('svc','a','a/3.jpg',1,1,?,1,1,1,NULL,NULL,?)",
            (M, store.pack_faces(f.faces)),
        )
        store._bump(c)
    c.close()
    assert store.embeddings(M)[0].shape == (2, 128)


def test_frame_time_is_rounded_to_hundredths():
    got = store.unpack_frames(store.pack_frames([VideoFrame(1.23456, 0, None)]))
    assert got[0].t == 1.23


def test_embeddings_read_only_the_current_output_folder(tmp_path):
    """With ``parent``, rows under another output folder are not read (spec §6.2)."""
    f = photo_result(faces=[face_at(0, 0, 9, 9, emb=unit_vec(1))])
    now = str(tmp_path / "出力" / "日向坂46")
    other_service = str(tmp_path / "出力" / "櫻坂46")
    moved = str(tmp_path / "前の出力" / "日向坂46")
    store.put_photo(now, "a", "a/1.jpg", (1, 1), M, f)
    store.put_photo(other_service, "b", "b/1.jpg", (1, 1), M, f)
    store.put_photo(moved, "a", "a/1.jpg", (1, 1), M, f)
    every, _ = store.embeddings(M)
    emb, rooms = store.embeddings(M, parent=str(tmp_path / "出力"))
    assert every.shape == (3, 128) and emb.shape == (2, 128)
    assert rooms == {(other_service, "b"): 1, (now, "a"): 1}
    # memoised per filter: each answer stays the same object until a write
    assert store.embeddings(M, parent=str(tmp_path / "出力"))[0] is emb
    assert store.embeddings(M)[0] is every
    store.put_photo(now, "a", "a/2.jpg", (1, 1), M, f)
    assert store.embeddings(M, parent=str(tmp_path / "出力"))[0].shape == (3, 128)


def test_rows_under_another_output_folder_leave_one_count(tmp_path):
    f = photo_result(faces=[face_at(0, 0, 9, 9, emb=unit_vec(1))])
    now = str(tmp_path / "出力" / "日向坂46")
    moved = str(tmp_path / "前の出力" / "日向坂46")
    store.put_photo(now, "a", "a/1.jpg", (1, 1), M, f)
    for i in range(3):
        store.put_photo(moved, "a", f"a/{i}.jpg", (1, 1), M, f)
    with capture_logs() as logs:
        store.embeddings(M, parent=str(tmp_path / "出力"))
        store.embeddings(M, parent=str(tmp_path / "出力"))  # memo hit: no second line
    assert [e for e in logs if e["event"] == "faces.store_other_folder"] == [
        {"event": "faces.store_other_folder", "rows": 3, "log_level": "info"}
    ]


def test_no_line_when_every_row_is_under_the_current_output_folder(tmp_path):
    f = photo_result(faces=[face_at(0, 0, 9, 9, emb=unit_vec(1))])
    store.put_photo(str(tmp_path / "出力" / "日向坂46"), "a", "a/1.jpg", (1, 1), M, f)
    with capture_logs() as logs:
        store.embeddings(M, parent=str(tmp_path / "出力"))
        store.embeddings(M)  # no filter: nothing is left out
    assert not any(e["event"] == "faces.store_other_folder" for e in logs)


def test_readers_return_rows_in_file_order_whatever_order_sqlite_scans(monkeypatch):
    """The reference depends on row order: the readers state it (``ORDER BY``)."""
    real = store._connect

    def reversed_scans():
        c = real()
        c.execute("PRAGMA reverse_unordered_selects=ON")
        return c

    monkeypatch.setattr(store, "_connect", reversed_scans)
    wanted = {}
    for i, room in enumerate(["b", "a", "b", "a"]):
        f = photo_result(faces=[face_at(0, 0, 9, 9, emb=unit_vec(10 + i))])
        store.put_photo("svc", room, f"{room}/{i}.jpg", (1, 1), M, f)
        store.put_video("svc", room, f"{room}/{i}.mp4", (1, 1), M, None)
        wanted[(room, f"{room}/{i}.jpg")] = (1, 1)
    file_order = [
        ("a", "a/1.jpg"),
        ("a", "a/3.jpg"),
        ("b", "b/0.jpg"),
        ("b", "b/2.jpg"),
    ]
    assert list(store.photo_rows("svc", M, wanted)) == file_order
    videos = {(r, f.replace(".jpg", ".mp4")): s for (r, f), s in wanted.items()}
    assert list(store.video_rows("svc", M, videos)) == [
        (r, f.replace(".jpg", ".mp4")) for r, f in file_order
    ]
    emb, rooms = store.embeddings(M)
    assert list(rooms) == [("svc", "a"), ("svc", "b")]
    want = [unit_vec(11), unit_vec(13), unit_vec(10), unit_vec(12)]
    assert np.allclose(emb, np.stack(want))


def test_bulk_reads_take_the_row_read_lock(monkeypatch):
    """The index's GIL-convoy guard only works when every bulk reader takes it."""
    held = []
    real = mi.row_reads

    @contextlib.contextmanager
    def spy():
        with real():
            held.append(True)
            yield

    monkeypatch.setattr(mi, "row_reads", spy)
    f = photo_result(faces=[face_at(0, 0, 9, 9, emb=unit_vec(1))])
    store.put_photo("svc", "a", "a/1.jpg", (1, 1), M, f)
    store.photo_rows("svc", M, {("a", "a/1.jpg"): (1, 1)})
    store.video_rows("svc", M, {("a", "a/1.mp4"): (1, 1)})
    store.embeddings(M)
    assert len(held) == 3
