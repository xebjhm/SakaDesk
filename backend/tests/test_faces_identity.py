"""Identity maths on synthetic embeddings (spec §6.2, §6.4)."""

from __future__ import annotations

import numpy as np
import pytest

from backend.services.memories.faces import identity as idn
from backend.services.memories.faces.store import (
    PhotoRow,
    StoredFace,
    StoredFrame,
    VideoRow,
)
from backend.services.memories.recap_photos import HER, HER_SURE
from backend.tests.faces_fakes import unit_vec

HER_DIR = unit_vec(100)
OTHER_DIR = unit_vec(200)


def sf(x=0.0, y=0.0, w=100.0, h=100.0, *, emb, score=0.9) -> StoredFace:
    return StoredFace((x, y, w, h), score, emb)


def her(seed: int) -> np.ndarray:
    return unit_vec(seed, near=HER_DIR, noise=0.04)


def row(faces, w=1000, h=800, luma=(110.0, 40.0), name="p.jpg") -> PhotoRow:
    return PhotoRow("room", name, w, h, luma[0], luma[1], tuple(faces))


RAW = idn.Background(None, False, 0, 0)


def known_raw(n_solo=12) -> idn.Identity:
    rows = [row([sf(emb=her(i))], name=f"{i}.jpg") for i in range(n_solo)]
    return idn.identity_for(rows, RAW)


def test_background_switches_to_centred_at_three_full_rooms():
    emb = np.stack([unit_vec(i) for i in range(60)])
    two = idn.background(emb, {"a": 20, "b": 20, "c": 19})
    assert not two.centred and two.rooms == 2 and two.faces == 60
    three = idn.background(emb, {"a": 20, "b": 20, "c": 20})
    assert three.centred and np.allclose(three.mu, emb.mean(axis=0))
    empty = idn.background(np.zeros((0, 128), np.float32), {})
    assert empty.mu is None and not empty.centred


def test_project_centres_only_in_centred_mode():
    e = np.stack([unit_vec(1), unit_vec(2)])
    assert np.allclose(idn.project(e, RAW), e)
    bg = idn.Background(e.mean(axis=0), True, 2, 3)
    p = idn.project(e, bg)
    assert np.allclose(np.linalg.norm(p, axis=1), 1.0)
    assert np.allclose(p[0], -p[1])  # two vectors around their mean


def test_reference_is_the_dense_cluster():
    E = np.stack([her(i) for i in range(12)] + [unit_vec(300 + i) for i in range(4)])
    ref = idn.reference(E)
    assert float(ref @ HER_DIR) > 0.95


def test_identity_needs_ten_faces_and_prefers_solo_photos():
    few = idn.identity_for([row([sf(emb=her(i))]) for i in range(9)], RAW)
    assert not few.known and few.faces == 9 and few.mode == "raw"
    # five solo photos of her, plus group photos dominated by someone else
    rows = [row([sf(emb=her(i))]) for i in range(5)]
    rows += [
        row(
            [sf(emb=unit_vec(400 + i, near=OTHER_DIR, noise=0.04)), sf(emb=her(50 + i))]
        )
        for i in range(4)
    ]
    ident = idn.identity_for(rows, RAW)
    assert ident.known and ident.faces == 13
    assert float(ident.ref @ HER_DIR) > 0.95
    assert (ident.her_min, ident.her_sure) == (idn.HER_RAW, None)
    centred = idn.Identity(idn.Background(np.zeros(128), True, 60, 3), ident.ref, 13)
    assert (centred.mode, centred.her_min, centred.her_sure) == (
        "centred",
        idn.HER_CENTRED,
        idn.HER_SURE_CENTRED,
    )
    assert (idn.HER_CENTRED, idn.HER_SURE_CENTRED) == (HER, HER_SURE)


def test_face_info_her_box_follows_her_not_the_largest_face():
    ident = known_raw()
    other_big = sf(0, 0, 400, 400, emb=unit_vec(7, near=OTHER_DIR, noise=0.04))
    her_small = sf(600, 100, 150, 150, emb=her(77))
    info = idn.face_info(row([other_big, her_small]), ident)
    assert info.count == 2 and info.main_box == (0.0, 0.0, 400.0, 400.0)
    assert info.her_box == (600.0, 100.0, 150.0, 150.0)
    assert (
        info.her > idn.HER_RAW and info.her_min == idn.HER_RAW and info.her_sure is None
    )
    assert (info.luma_mean, info.luma_std) == (110.0, 40.0)


def test_face_info_without_her_unknown_none_and_unreadable():
    ident = known_raw()
    stranger = idn.face_info(
        row([sf(emb=unit_vec(8, near=OTHER_DIR, noise=0.04))]), ident
    )
    assert (
        stranger.her is not None
        and stranger.her < idn.HER_RAW
        and stranger.her_box is None
    )
    unknown = idn.face_info(row([sf(emb=her(9))]), idn.Identity(RAW, None, 3))
    assert unknown.her is None and unknown.count == 1
    empty = idn.face_info(row([], luma=(12.0, 3.0)), ident)
    assert empty.count == 0 and empty.her is None and empty.luma_mean == 12.0
    assert idn.face_info(PhotoRow("room", "x", 0, 0, None, None, ()), ident) is None


def test_inside_tolerance():
    ident = idn.Identity(RAW, None, 0)
    assert idn.face_info(
        row([sf(-15, 0, 100, 100, emb=her(1))]), ident
    ).main_inside  # 1.5 % out
    assert not idn.face_info(row([sf(-30, 0, 100, 100, emb=her(1))]), ident).main_inside


def frames(flags, *, n=1, box=(150.0, 100.0, 100.0, 100.0), stranger_at=()):
    out = []
    for i, has in enumerate(flags):
        if not has:
            out.append(StoredFrame(i * 0.5, 0, None))
            continue
        emb = (
            unit_vec(500 + i, near=OTHER_DIR, noise=0.04)
            if i in stranger_at
            else her(500 + i)
        )
        out.append(StoredFrame(i * 0.5, n, StoredFace(box, 0.9, emb)))
    return tuple(out)


def vrow(fr, w=400, h=400) -> VideoRow:
    return VideoRow("room", "v.mp4", w, h, 30.0, fr)


def test_video_score_formula():
    v = idn.video_verdict(vrow(frames([True] * 8)), known_raw())
    # run 4 s, share 1, face 6.25 % of the frame (size 1.0), single faces
    assert v.score == pytest.approx(4 / 6, abs=1e-4)
    assert (v.start, v.end, v.focus, v.frames, v.her_frames) == (
        0.0,
        4.0,
        (0.5, 0.375),
        8,
        8,
    )


def test_video_vote_counts_every_face_frame_when_35_percent_are_her():
    fr = frames([True] * 6, stranger_at={1, 3, 5})  # three of six are her
    v = idn.video_verdict(vrow(fr), known_raw())
    assert v.voted and v.her_frames == 6 and v.end - v.start == 3.0
    lone = frames(
        [True, True, False, False, False], stranger_at={1}
    )  # two face frames: no vote
    w = idn.video_verdict(vrow(lone), known_raw())
    assert not w.voted and w.score == 0.0  # 0.5 s run


def test_video_size_and_solo_factors_and_caps():
    big = frames(
        [True] * 20, n=2, box=(0.0, 0.0, 300.0, 300.0)
    )  # 56 % of the frame, two faces
    v = idn.video_verdict(vrow(big), known_raw())
    assert v.score == pytest.approx(
        1.0 * 1.0 * 0.3 * 0.7, abs=1e-4
    )  # run capped at 6 s
    assert v.end - v.start == pytest.approx(6.0)
    mid = frames([True] * 8, box=(0.0, 0.0, 250.0, 250.0))  # 39 %
    assert idn.video_verdict(vrow(mid), known_raw()).score == pytest.approx(
        4 / 6 * 0.6, abs=1e-4
    )


def test_video_without_identity_or_frames_is_none():
    assert (
        idn.video_verdict(vrow(frames([True] * 8)), idn.Identity(RAW, None, 0)) is None
    )
    assert idn.video_verdict(vrow(()), known_raw()) is None


def test_frame_step_matches_the_detector():
    from backend.services.memories.faces import detector

    assert idn.FRAME_STEP_S == 1 / detector.VIDEO_PER_SECOND


def test_sims_refuses_an_unknown_identity():
    with pytest.raises(ValueError, match="identity unknown"):
        idn.Identity(RAW, None, 0).sims([sf(emb=her(1))])


def test_ties_go_to_the_lowest_index_and_the_earliest_run():
    ident = known_raw()
    same = her(3)
    # equal areas: the first face is "main"; equal similarities: the first is her
    info = idn.face_info(
        row([sf(0, 0, 100, 100, emb=same), sf(500, 0, 100, 100, emb=same)]), ident
    )
    assert info.main_box == (0.0, 0.0, 100.0, 100.0)
    assert info.her_box == (0.0, 0.0, 100.0, 100.0)
    # two equally long runs of her frames: the earlier one is kept
    fr = frames([True, True, True, True, False, True, True, True, True])
    v = idn.video_verdict(vrow(fr), known_raw())
    assert (v.start, v.end) == (0.0, 2.0)


def test_inputs_are_never_written_and_results_repeat():
    emb = np.stack([unit_vec(i) for i in range(60)])
    emb.setflags(write=False)
    first = idn.background(emb, {"a": 20, "b": 20, "c": 20})
    again = idn.background(emb, {"a": 20, "b": 20, "c": 20})
    assert first.mu.dtype == np.float64 and np.array_equal(first.mu, again.mu)
    rows = [row([sf(emb=her(i))], name=f"{i}.jpg") for i in range(12)]
    a = idn.identity_for(rows, first)
    b = idn.identity_for(rows, again)
    assert np.array_equal(a.ref, b.ref)
    E = idn.project(np.stack([her(i) for i in range(12)]), RAW)
    before = E.copy()
    idn.reference(E)
    assert np.array_equal(E, before)
