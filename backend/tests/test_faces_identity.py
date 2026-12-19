"""Identity maths on synthetic embeddings (spec §6.2, §6.4)."""

from __future__ import annotations

import numpy as np
import pytest
import structlog.testing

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


def test_identity_modes_and_thresholds_are_the_spec_ones():
    ident = known_raw()
    assert (ident.mode, ident.her_min, ident.her_sure) == ("raw", idn.HER_RAW, None)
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


# ---------------------------------------------------------------- helpers

CENTRED = idn.Background(np.zeros(128), True, 60, 3)  # mu = 0: projection = unit


def at_sim(ref: np.ndarray, s: float, seed: int = 1) -> np.ndarray:
    """A float32 unit vector whose similarity to ``ref`` is ``s`` (to ~1e-7)."""
    o = np.random.default_rng(seed).normal(size=ref.shape[0])
    o = o - float(o @ ref) * ref
    o /= np.linalg.norm(o)
    return (s * ref + np.sqrt(1 - s * s) * o).astype(np.float32)


def solo_rows(n: int, start: int = 0) -> list[PhotoRow]:
    return [row([sf(emb=her(start + i))], name=f"s{start + i}.jpg") for i in range(n)]


def group_rows(sizes: list[int], seed: int = 600) -> list[PhotoRow]:
    out = []
    for k, size in enumerate(sizes):
        faces = [sf(emb=unit_vec(seed + 10 * k + j)) for j in range(size)]
        out.append(row(faces, name=f"g{k}.jpg"))
    return out


def ref_pool(nh: int, noh: float, no: int, noo: float, base: int) -> np.ndarray:
    e = [unit_vec(base + i, near=HER_DIR, noise=noh) for i in range(nh)]
    e += [unit_vec(base + 50 + i, near=OTHER_DIR, noise=noo) for i in range(no)]
    return idn.project(np.stack(e), RAW)


def old_reference(E: np.ndarray) -> np.ndarray:
    """The reference as it was computed before the review (same maths, inline)."""
    S = E @ E.T
    off = S[~np.eye(len(E), dtype=bool)]
    thr = np.quantile(off, 0.6)
    seed = int(np.argmax((S >= thr).sum(axis=1)))
    ref = idn.unit(E[S[seed] >= thr].mean(axis=0))
    for _ in range(5):
        sims = E @ ref
        ref = idn.unit(E[sims >= np.quantile(sims, 0.3)].mean(axis=0))
    return ref


# ------------------------------------------------- I-2: solo photos only


def test_the_reference_comes_from_one_face_photos_only():
    # four solo photos and many group faces: unknown, whoever the groups show
    four = idn.identity_for(solo_rows(4) + group_rows([3, 3, 3, 3]), RAW)
    assert not four.known and four.faces == 16
    # five solo photos: known, and the group faces play no part in the reference
    a = idn.identity_for(solo_rows(5) + group_rows([3, 3, 3, 3], seed=600), RAW)
    b = idn.identity_for(solo_rows(5) + group_rows([3, 3, 3, 3], seed=900), RAW)
    assert a.known and a.faces == 17 and float(a.ref @ HER_DIR) > 0.95
    assert np.array_equal(a.ref, b.ref)
    solo_only = idn.identity_for(solo_rows(5), RAW)  # ten faces are needed in all
    assert not solo_only.known and solo_only.faces == 5


def test_a_room_with_enough_solo_photos_keeps_the_reference_it_had():
    rows = solo_rows(7) + group_rows([2, 3])
    ident = idn.identity_for(rows, RAW)
    solo = np.stack([r.faces[0].emb for r in rows if len(r.faces) == 1])
    assert np.array_equal(ident.ref, old_reference(idn.project(solo, RAW)))


def test_her_alone_too_rarely_is_unknown_not_the_companion():
    """Her in 12 of the 20 faces (60 %), but alone in only four photos."""
    companion = [unit_vec(700 + i, near=OTHER_DIR, noise=0.04) for i in range(8)]
    rows = solo_rows(4)  # her alone four times, one short of REF_MIN_SOLO
    rows += [  # then eight pairs of her and the companion
        row([sf(emb=companion[i]), sf(emb=her(40 + i))], name=f"d{i}.jpg")
        for i in range(8)
    ]
    ident = idn.identity_for(rows, RAW)
    assert ident.faces == 20 and not ident.known
    info = idn.face_info(rows[5], ident)
    assert info.her is None and info.her_box is None


@pytest.mark.parametrize("a_first", [True, False])
def test_two_people_alone_equally_often_the_earlier_cluster_wins(a_first):
    a = [unit_vec(i, near=HER_DIR, noise=0.04) for i in range(6)]
    b = [unit_vec(50 + i, near=OTHER_DIR, noise=0.04) for i in range(6)]
    order = [*a, *b] if a_first else [*b, *a]
    rows = [row([sf(emb=f)], name=f"{i}.jpg") for i, f in enumerate(order)]
    ident = idn.identity_for(rows, RAW)
    first = HER_DIR if a_first else OTHER_DIR
    second = OTHER_DIR if a_first else HER_DIR
    assert float(ident.ref @ first) > 0.9 and float(ident.ref @ second) < 0.35


@pytest.mark.parametrize(
    ("solo", "groups", "known"),
    [
        (5, [2, 2], False),  # 9 faces: one short of REF_MIN_FACES
        (5, [2, 3], True),  # exactly 10 faces
        (4, [3, 3, 3], False),  # plenty of faces, one solo photo short
        (5, [3, 3, 3], True),  # exactly REF_MIN_SOLO
    ],
)
def test_reference_minimums(solo, groups, known):
    assert idn.identity_for(solo_rows(solo) + group_rows(groups), RAW).known is known


# ------------------------------------------- I-3: every threshold, both sides


def _photo(info):
    from datetime import date, datetime, timezone

    from backend.services.memories.recap_photos import Photo

    when = datetime(2026, 1, 1, tzinfo=timezone.utc)
    return Photo(
        ("room", 1), date(2026, 1, 1), when, "p.jpg", False, 0, 1000, 800, info
    )


def _identity_term(ident, s):
    from backend.services.memories.recap_photos import base_score, quality

    info = idn.face_info(row([sf(emb=at_sim(HER_DIR, s))]), ident)
    p = _photo(info)
    return info, base_score(p) - quality(p)


@pytest.mark.parametrize(
    ("centred", "s", "box", "term"),
    [
        (False, 0.599, False, -9),
        (False, 0.601, True, 0),
        (False, 0.99, True, 0),  # raw mode has no "clearly her"
        (True, 0.299, False, -9),
        (True, 0.301, True, 0),
        (True, 0.449, True, 0),
        (True, 0.451, True, 3),
    ],
)
def test_her_thresholds_at_their_boundaries(centred, s, box, term):
    bg = CENTRED if centred else RAW
    ident = idn.Identity(bg, HER_DIR.astype(np.float64), 13)
    info, got = _identity_term(ident, s)
    assert (info.her_box is not None) is box and got == term
    assert info.her == pytest.approx(s, abs=1e-6)


@pytest.mark.parametrize(
    ("per_room", "centred"),
    [
        ({"a": 20, "b": 20}, False),  # two full rooms
        ({"a": 20, "b": 20, "c": 20}, True),  # three
        ({"a": 20, "b": 20, "c": 19}, False),  # the third one face short
    ],
)
def test_centred_mode_boundaries(per_room, centred):
    emb = np.stack([unit_vec(i) for i in range(60)])
    assert idn.background(emb, per_room).centred is centred


@pytest.mark.parametrize(
    ("name", "values", "args"),
    [
        ("REF_SEED_QUANTILE", (0.5, 0.7), (6, 0.04, 6, 0.04, 300)),
        ("REF_KEEP_QUANTILE", (0.2, 0.4), (6, 0.04, 3, 0.04, 0)),
        ("REF_ROUNDS", (0, 4), (10, 0.12, 10, 0.04, 700)),
    ],
)
def test_reference_constants_each_change_the_reference(name, values, args, monkeypatch):
    E = ref_pool(*args)
    base = idn.reference(E)
    for v in values:
        with monkeypatch.context() as m:
            m.setattr(idn, name, v)
            assert not np.array_equal(idn.reference(E), base), (name, v)


@pytest.mark.parametrize(
    ("x", "inside"),
    [(-19.9, True), (-20.1, False), (919.9, True), (920.1, False)],
)
def test_inside_tolerance_boundaries_horizontally(x, inside):
    ident = idn.Identity(RAW, None, 0)
    info = idn.face_info(row([sf(x, 0, 100, 100, emb=her(1))]), ident)
    assert info.main_inside is inside


@pytest.mark.parametrize(
    ("y", "inside"),
    [(-15.9, True), (-16.1, False), (715.9, True), (716.1, False)],
)
def test_inside_tolerance_boundaries_vertically(y, inside):
    ident = idn.Identity(RAW, None, 0)  # 2 % of 800 = 16 px; the box is 100 high
    info = idn.face_info(row([sf(0, y, 100, 100, emb=her(1))]), ident)
    assert info.main_inside is inside


@pytest.mark.parametrize(
    ("n_faced", "n_her", "voted"),
    [
        (2, 1, False),  # one face frame short of VOTE_MIN_FRAMES (50 % her)
        (3, 2, True),  # exactly VOTE_MIN_FRAMES
        (20, 7, True),  # exactly VOTE_SHARE (35 %)
        (20, 6, False),  # 30 %
    ],
)
def test_vote_boundaries(n_faced, n_her, voted):
    fr = frames([True] * n_faced, stranger_at=set(range(n_her, n_faced)))
    v = idn.video_verdict(vrow(fr), known_raw())
    assert v.voted is voted
    assert v.her_frames == (n_faced if voted else n_her)


@pytest.mark.parametrize(("n", "expected"), [(3, 0.0), (4, 2 / 6)])
def test_run_min_boundary(n, expected):
    v = idn.video_verdict(vrow(frames([True] * n)), known_raw())
    assert v.score == pytest.approx(expected, abs=1e-4)


@pytest.mark.parametrize(("n", "seconds"), [(11, 5.5), (12, 6.0), (13, 6.0)])
def test_run_max_boundary(n, seconds):
    v = idn.video_verdict(vrow(frames([True] * n)), known_raw())
    assert v.end - v.start == pytest.approx(seconds)
    assert v.score == pytest.approx(seconds / 6, abs=1e-4)


@pytest.mark.parametrize(
    ("side", "size"),
    [(79, 0.6), (81, 1.0), (236, 1.0), (237, 0.6), (282, 0.6), (283, 0.3)],
)
def test_size_boundaries(side, size):
    # 400 x 400 frame: 4 % = 80 px, 35 % = 236.7 px, 50 % = 282.8 px (square sides)
    fr = frames([True] * 8, box=(0.0, 0.0, float(side), float(side)))
    v = idn.video_verdict(vrow(fr), known_raw())
    assert v.score == pytest.approx(4 / 6 * size, abs=1e-4)


# ------------------------------------------------ I-1: not a number


def _nan_face(seed=5) -> StoredFace:
    e = unit_vec(seed).copy()
    e[3] = np.nan
    return sf(emb=e)


def test_a_nan_row_in_the_background_is_dropped_and_logged():
    # room "a" has one row more, so it still holds 20 finite faces without it
    emb = np.stack([unit_vec(i) for i in range(61)]).astype(np.float32)
    emb[7, 0] = np.nan
    with structlog.testing.capture_logs() as logs:
        bg = idn.background(emb, {"a": 21, "b": 20, "c": 20})
    assert bg.centred and bg.faces == 60 and np.isfinite(bg.mu).all()
    assert np.allclose(bg.mu, np.delete(emb, 7, axis=0).mean(axis=0))
    assert logs == [
        {
            "event": "faces.identity_skipped",
            "log_level": "warning",
            "where": "background",
            "rows": 1,
        }
    ]
    emb[:] = np.inf
    gone = idn.background(emb, {})
    assert gone.mu is None and gone.faces == 0 and not gone.centred


def test_a_nan_face_in_her_pool_is_dropped_and_logged():
    rows = solo_rows(12) + [row([_nan_face()], name="bad.jpg")]
    with structlog.testing.capture_logs() as logs:
        ident = idn.identity_for(rows, RAW)
    assert ident.known and ident.faces == 12 and np.isfinite(ident.ref).all()
    assert float(ident.ref @ HER_DIR) > 0.95
    assert logs == [
        {
            "event": "faces.identity_skipped",
            "log_level": "warning",
            "where": "reference",
            "rows": 1,
        }
    ]
    # a NaN face does not make the photo a solo photo
    pair = row([_nan_face(), sf(emb=her(90))])
    mixed = idn.identity_for(solo_rows(5) + [pair] * 5, RAW)
    assert mixed.faces == 10 and mixed.known
    assert not idn.identity_for(solo_rows(4) + [pair] * 5, RAW).known


def test_a_nan_face_is_never_her_and_never_scored_as_nan():
    from backend.services.memories.recap_photos import base_score

    ident = known_raw()
    big_bad = sf(0, 0, 400, 400, emb=_nan_face().emb)
    both = idn.face_info(row([big_bad, sf(600, 100, 150, 150, emb=her(77))]), ident)
    assert both.her_box == (600.0, 100.0, 150.0, 150.0) and np.isfinite(both.her)
    only = idn.face_info(row([_nan_face()]), ident)
    assert only.her_box is None and np.isfinite(only.her) and only.her < idn.HER_RAW
    assert np.isfinite(base_score(_photo(only)))
    assert list(ident.sims([_nan_face()])) == [-1.0]
    bad = tuple(StoredFrame(i * 0.5, 1, _nan_face()) for i in range(8))
    v = idn.video_verdict(vrow(bad), known_raw())
    assert not v.voted and v.her_frames == 0 and v.score == 0.0


def test_a_reference_that_is_not_finite_means_unknown(monkeypatch):
    monkeypatch.setattr(idn, "reference", lambda E: np.full(E.shape[1], np.nan))
    assert not idn.identity_for(solo_rows(12), RAW).known


# --------------------------------------- M-1 / M-2: a run is in seconds


def timed(times, *, n=1):
    box = (150.0, 100.0, 100.0, 100.0)
    return tuple(
        StoredFrame(t, n, StoredFace(box, 0.9, her(500 + i)))
        for i, t in enumerate(times)
    )


def test_a_gap_in_the_samples_breaks_the_run():
    v = idn.video_verdict(vrow(timed([0.0, 0.5, 3.0, 3.5])), known_raw())
    assert v.score == 0.0  # two runs of 1.0 s, not one of 2.0 s


def test_frames_out_of_order_give_the_same_verdict():
    ts = [i * 0.5 for i in range(8)]
    ordered = idn.video_verdict(vrow(timed(ts)), known_raw())
    shuffled = idn.video_verdict(vrow(timed(ts[::-1])), known_raw())
    assert (ordered.start, ordered.end) == (0.0, 4.0)
    assert ordered.score == pytest.approx(4 / 6, abs=1e-4)
    assert (shuffled.start, shuffled.end) == (ordered.start, ordered.end)


def test_a_25_fps_step_is_still_one_run_and_end_stays_in_the_clip():
    v = idn.video_verdict(vrow(timed([i * 0.48 for i in range(5)])), known_raw())
    # 1.92 s between the first and last frame, plus one step
    assert v.score > 0 and (v.start, v.end) == (0.0, 2.42)
    assert v.end <= 4 * 0.48 + idn.FRAME_STEP_S
    assert idn.RUN_GAP_S == 1.5 * idn.FRAME_STEP_S


# ------------------------------------------------ rooms of the mode decision


def test_her_own_rooms_count_as_one_room():
    emb = np.stack([unit_vec(i) for i in range(60)])
    rooms = {"her-1": 20, "her-2": 20, "her-3": 20}
    alone = idn.background(emb, rooms, own={"her-1", "her-2", "her-3"})
    assert not alone.centred and alone.rooms == 1 and alone.faces == 60
    with_others = {"her-1": 20, "other-1": 20, "other-2": 20}
    mixed = idn.background(emb, with_others, own={"her-1"})
    assert mixed.centred and mixed.rooms == 3


def test_a_room_whose_rows_are_mostly_dropped_does_not_count():
    emb = np.stack([unit_vec(i) for i in range(60)]).astype(np.float32)
    emb[0:5, 0] = np.nan  # room "a" keeps 15 finite faces
    bg = idn.background(emb, {"a": 20, "b": 20, "c": 20})
    assert not bg.centred and bg.rooms == 2 and bg.faces == 55


def test_rows_after_the_last_room_belong_to_no_room():
    emb = np.stack([unit_vec(i) for i in range(70)])
    bg = idn.background(emb, {"a": 20, "b": 20, "c": 20})
    assert bg.centred and bg.rooms == 3 and bg.faces == 70
    short = idn.background(emb[:50], {"a": 20, "b": 20, "c": 20})
    assert not short.centred and short.rooms == 2 and short.faces == 50


# ------------------------------------------------ thresholds a test must catch


def timed_frames(times):
    """Her face in a frame at each of ``times`` (seconds)."""
    return tuple(
        StoredFrame(t, 1, StoredFace((150.0, 100.0, 100.0, 100.0), 0.9, her(500 + i)))
        for i, t in enumerate(times)
    )


def test_a_run_just_short_of_run_min_scores_nothing():
    # 1.45 s from the first frame to the last, plus one step: 1.95 s < RUN_MIN_S
    short = idn.video_verdict(vrow(timed_frames([0.0, 0.5, 1.0, 1.45])), known_raw())
    assert short.score == 0.0 and short.focus is None


def test_a_face_just_above_four_percent_is_a_good_size():
    # 80.5 px square in a 400 x 400 frame: 4.05 % of the frame, inside SIZE_GOOD
    fr = frames([True] * 8, box=(0.0, 0.0, 80.5, 80.5))
    v = idn.video_verdict(vrow(fr), known_raw())
    assert v.score == pytest.approx(4 / 6 * 1.0, abs=1e-4)


def test_a_vote_just_short_of_the_share_is_not_carried():
    # 10 of 29 face frames are her: 34.5 %, below VOTE_SHARE (35 %)
    fr = frames([True] * 29, stranger_at=set(range(10, 29)))
    v = idn.video_verdict(vrow(fr), known_raw())
    assert not v.voted and v.her_frames == 10


@pytest.mark.parametrize(("gap", "seconds"), [(0.75, 3.75), (0.76, 2.5)])
def test_run_gap_boundary(gap, seconds):
    """A gap of exactly RUN_GAP_S keeps one run; a longer one splits it."""
    times = [0.0, 0.5, 0.5 + gap, 1.0 + gap, 1.5 + gap, 2.0 + gap, 2.5 + gap]
    v = idn.video_verdict(vrow(timed_frames(times)), known_raw())
    assert v.end - v.start == pytest.approx(seconds)


def arc_pool(n: int, seed: int, power: float, span: float) -> np.ndarray:
    """Unit faces spread along an arc away from her: the kept set drifts slowly."""
    rng = np.random.default_rng(seed)
    a = HER_DIR.astype(np.float64)
    b = OTHER_DIR.astype(np.float64) - float(OTHER_DIR @ HER_DIR) * a
    b /= np.linalg.norm(b)
    t = rng.random(n) ** power * span
    return idn.project(np.cos(t)[:, None] * a + np.sin(t)[:, None] * b, RAW)


def test_ref_rounds_is_pinned_from_the_high_side_too(monkeypatch):
    E = arc_pool(200, 10, 0.7, 1.5)
    base = idn.reference(E)
    # The five rounds written out: any other count (6, 7, 8 …) fails here.
    assert np.array_equal(base, old_reference(E))
    # And the pool still moves after round five, so the line above can tell.
    monkeypatch.setattr(idn, "REF_ROUNDS", 6)
    assert not np.array_equal(idn.reference(E), base)
