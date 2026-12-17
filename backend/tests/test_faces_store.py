"""Derived face tables in memories_index.db (spec §6.5)."""

from __future__ import annotations

import numpy as np
import pytest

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
