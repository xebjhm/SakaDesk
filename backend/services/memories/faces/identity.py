"""Is it her, and where is her face (spec §6.2, §6.4). Numpy only.

- **Background** (:func:`background`): ``μ`` = the mean embedding of the
  counted photo faces in the store's rows of the current output folder (the
  caller reads only those: ``store.embeddings`` with ``parent``). A
  **room** is one ``(service_dir, member_dir)`` key of the store: one
  member's 1:1 chat folder in one service; her own rooms (all her chat
  folders in this service) count as one room. A room's faces are the
  finite rows of it that entered ``μ``. **Centred mode** when at least
  :data:`CENTRED_MIN_ROOMS` rooms hold at least :data:`CENTRED_MIN_FACES`
  counted faces each: embeddings become ``normalise(e − μ)``; "her" at
  similarity ≥ :data:`HER_CENTRED`, "clearly her" ≥ :data:`HER_SURE_CENTRED`.
  **Raw mode** otherwise (``μ`` would be mostly her own face): no
  centring, "her" ≥ :data:`HER_RAW`, no "clearly her".
- **Her reference** (:func:`identity_for`, :func:`reference`): built only
  from the faces of her pool's photos that show exactly one counted face.
  No reference is built from group photos: it can settle on a companion who
  recurs in them. Pairwise similarities are thresholded at their 0.6
  quantile; the seed is the face with most neighbours above it; then the
  mean of its neighbours, then five rounds keeping the faces above the 0.3
  quantile of similarity to the mean. Fewer than :data:`REF_MIN_SOLO` such
  photos, or fewer than :data:`REF_MIN_FACES` counted faces in the pool in
  all: identity unknown (``ref`` is ``None``). The limit that remains: one
  recurring other person who is alone in many of her one-face photos pulls
  the reference towards that person. Alone in nearly as many of them as
  she is, that person already passes partly as her; alone in as many, the
  two cannot be told apart and the cluster that comes first in the order
  of the rows is taken.
- **Per photo** (:func:`face_info`): ``her`` = similarity of the largest
  counted face; when any face reaches the mode's threshold, that face is the
  **her-box** and ``her`` = the best similarity. "Fully inside" allows
  :data:`INSIDE_TOLERANCE` of the image on each side.
- **Per video** (:func:`video_verdict`): the largest face of each sampled
  frame, the frames taken in ascending time. With at least
  :data:`VOTE_MIN_FRAMES` face frames of which at least :data:`VOTE_SHARE`
  are her, every face frame counts as her. ``run`` = the longest unbroken
  stretch of her frames: two her frames belong to one run only when the
  later is at most :data:`RUN_GAP_S` after the earlier, and a run lasts from
  its first frame to its last plus one :data:`FRAME_STEP_S`. ``score = 0``
  below :data:`RUN_MIN_S`, else ``min(run, 6) / 6 × (0.5 + 0.5 × share of
  her frames among all sampled frames) × size × (0.7 + 0.3 × share of
  single-face frames in the run)``. Size is 1.0 when the face's mean share
  of the frame over the run is within 4–35 %, 0.6 below 4 % or from 35 to
  50 %, 0.3 above. ``focus`` = the mean face centre of the run in fractions
  of the frame.
- **Not a number.** An embedding that is not finite (a damaged row) never
  reaches a mean, a quantile or a score: :func:`background` and
  :func:`identity_for` drop such rows and leave one warning
  ``faces.identity_skipped`` (``where`` and a row count, nothing else); a
  face whose embedding gives no finite similarity is "not her" (similarity
  −1.0, so it is never a her-box); a reference that is not finite means
  identity unknown.
- **Ties and order.** Nothing here reads a clock or a random number, and
  nothing writes into its inputs. Means and quantiles run in float64 over
  the rows in the order given, so the same pool gives the same answer on
  every run on one machine (matrix products may differ in the last bits on
  another CPU). A tie goes to the lowest index: the seed of the reference,
  the largest face of a photo (equal areas) and her best face (equal
  similarities) are the first such face, and of two equally long runs of her
  frames the earlier one wins. Frames are put in ascending ``t`` first (a
  stable sort).
"""

from __future__ import annotations

from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

import numpy as np
import structlog

from backend.services.memories.faces.store import PhotoRow, StoredFace, VideoRow
from backend.services.memories.recap_photos import FaceInfo

logger = structlog.get_logger(__name__)

HER_CENTRED = 0.30
HER_SURE_CENTRED = 0.45
HER_RAW = 0.60
CENTRED_MIN_ROOMS = 3
CENTRED_MIN_FACES = 20
REF_MIN_FACES = 10
REF_MIN_SOLO = 5
REF_SEED_QUANTILE = 0.6
REF_KEEP_QUANTILE = 0.3
REF_ROUNDS = 5
INSIDE_TOLERANCE = 0.02
FRAME_STEP_S = 0.5
RUN_GAP_S = 0.75  # 1.5 steps: the longest gap inside one run of her frames
VOTE_MIN_FRAMES = 3
VOTE_SHARE = 0.35
RUN_MIN_S = 2.0
RUN_MAX_S = 6.0
SIZE_GOOD = (0.04, 0.35)
SIZE_OK_MAX = 0.50


def unit(E: np.ndarray) -> np.ndarray:
    """Rows (or one vector) scaled to unit length; zero rows stay zero."""
    n = np.linalg.norm(E, axis=-1, keepdims=True)
    return E / np.where(n > 0, n, 1.0)


@dataclass(frozen=True)
class Background:
    """The background: ``mu`` (None without a face) and the mode.

    Built from the store's rows of the current output folder only (the
    caller reads ``store.embeddings`` with ``parent``), not store-wide.
    """

    mu: np.ndarray | None  # mean embedding of the finite counted photo faces
    centred: bool  # centred mode (True) or raw mode (False)
    faces: int  # finite counted photo faces behind ``mu``
    rooms: int  # rooms with at least CENTRED_MIN_FACES finite faces (hers as one)


_OWN = object()  # the one room her own rooms count as


def _skipped(where: str, rows: int) -> None:
    logger.warning("faces.identity_skipped", where=where, rows=rows)


def background(
    emb: np.ndarray,
    per_room: Mapping[Any, int],
    own: Collection[Any] = frozenset(),
) -> Background:
    """``μ`` and the mode from the counted photo faces (``emb``) and the per-room counts.

    ``per_room`` gives each room's number of rows of ``emb`` in row order
    (each room's rows contiguous, as ``store.embeddings`` returns them); rows
    after the last room belong to no room. Rows that are not finite are
    dropped (one ``faces.identity_skipped`` warning with their count) and do
    not count for their room. The rooms in ``own`` (hers) count as one room.
    Centred mode needs ``CENTRED_MIN_ROOMS`` rooms holding at least
    ``CENTRED_MIN_FACES`` finite faces each.
    """
    emb = np.asarray(emb, dtype=np.float64)
    good = np.isfinite(emb).all(axis=1) if len(emb) else np.zeros(0, dtype=bool)
    counts: dict[Any, int] = {}
    start = 0
    for key, n in per_room.items():
        merged = _OWN if key in own else key
        counts[merged] = counts.get(merged, 0) + int(good[start : start + n].sum())
        start += n
    rooms = sum(1 for n in counts.values() if n >= CENTRED_MIN_FACES)
    if not good.all():
        _skipped("background", int((~good).sum()))
        emb = emb[good]
    if len(emb) == 0:
        return Background(None, False, 0, rooms)
    return Background(emb.mean(axis=0), rooms >= CENTRED_MIN_ROOMS, len(emb), rooms)


def project(E: np.ndarray, bg: Background) -> np.ndarray:
    """Rows of ``E`` as unit float64 vectors, centred on ``μ`` in centred mode."""
    E2 = np.atleast_2d(np.asarray(E, dtype=np.float64))
    if bg.centred and bg.mu is not None:
        return unit(E2 - bg.mu)
    return unit(E2)


def reference(E: np.ndarray) -> np.ndarray:
    """Her reference vector from unit rows ``E`` (the densest cluster; ties: lowest index)."""
    E = np.asarray(E, dtype=np.float64)
    S = E @ E.T
    off = S[~np.eye(len(E), dtype=bool)]
    thr = np.quantile(off, REF_SEED_QUANTILE, method="linear")
    seed = int(np.argmax((S >= thr).sum(axis=1)))
    ref = unit(E[S[seed] >= thr].mean(axis=0))
    for _ in range(REF_ROUNDS):
        sims = E @ ref
        keep = sims >= np.quantile(sims, REF_KEEP_QUANTILE, method="linear")
        ref = unit(E[keep].mean(axis=0))
    return ref


@dataclass(frozen=True)
class Identity:
    """Who "she" is for one room: the background and her reference vector."""

    bg: Background
    ref: np.ndarray | None  # unit vector, None when identity is unknown
    faces: int  # finite counted faces in her pool

    @property
    def mode(self) -> str:
        """``"centred"`` or ``"raw"``."""
        return "centred" if self.bg.centred else "raw"

    @property
    def known(self) -> bool:
        """Whether a reference exists."""
        return self.ref is not None

    @property
    def her_min(self) -> float:
        """Similarity from which a face is her, in this mode."""
        return HER_CENTRED if self.bg.centred else HER_RAW

    @property
    def her_sure(self) -> float | None:
        """Similarity from which a face is clearly her (``None`` in raw mode)."""
        return HER_SURE_CENTRED if self.bg.centred else None

    def sims(self, faces: Sequence[StoredFace]) -> np.ndarray:
        """Similarity of each face to her reference; −1.0 where it is not finite."""
        if self.ref is None:
            raise ValueError("identity unknown")
        with np.errstate(all="ignore"):
            raw: np.ndarray = (
                project(np.stack([f.emb for f in faces]), self.bg) @ self.ref
            )
        return np.where(np.isfinite(raw), raw, -1.0)


def identity_for(rows: Sequence[PhotoRow], bg: Background) -> Identity:
    """Her identity from the photos of her pool.

    The reference comes only from photos with exactly one counted face. It
    exists when there are at least ``REF_MIN_SOLO`` of them and at least
    ``REF_MIN_FACES`` counted faces in all. Faces whose embedding is not
    finite are dropped (one ``faces.identity_skipped`` warning with their
    count) and a photo with such a face is not a one-face photo.
    """
    total = 0
    dropped = 0
    solo: list[StoredFace] = []
    for r in rows:
        good = [f for f in r.faces if np.isfinite(f.emb).all()]
        total += len(good)
        dropped += len(r.faces) - len(good)
        if len(r.faces) == 1 and good:
            solo.append(good[0])
    if dropped:
        _skipped("reference", dropped)
    if total < REF_MIN_FACES or len(solo) < REF_MIN_SOLO:
        return Identity(bg, None, total)
    ref = reference(project(np.stack([f.emb for f in solo]), bg))
    if not np.isfinite(ref).all():
        return Identity(bg, None, total)
    return Identity(bg, ref, total)


def _area(f: StoredFace) -> float:
    return f.box[2] * f.box[3]


def _inside(box: tuple[float, float, float, float], w: int, h: int) -> bool:
    x, y, bw, bh = box
    t = INSIDE_TOLERANCE
    return (
        x >= -t * w and y >= -t * h and x + bw <= (1 + t) * w and y + bh <= (1 + t) * h
    )


def face_info(row: PhotoRow, ident: Identity) -> FaceInfo | None:
    """The photo's ``FaceInfo`` (``None`` for an unreadable file)."""
    if not row.readable:
        return None
    if not row.faces:
        return FaceInfo(
            0,
            (0.0, 0.0, 0.0, 0.0),
            0.0,
            False,
            None,
            None,
            ident.her_min,
            ident.her_sure,
            row.luma_mean,
            row.luma_std,
        )
    main_i = max(range(len(row.faces)), key=lambda i: _area(row.faces[i]))
    main = row.faces[main_i]
    her: float | None = None
    her_box = None
    if ident.known:
        sims = ident.sims(row.faces)
        best = int(np.argmax(sims))
        her = float(sims[main_i])
        if float(sims[best]) >= ident.her_min:
            her_box = row.faces[best].box
            her = max(her, float(sims[best]))
    return FaceInfo(
        len(row.faces),
        main.box,
        main.score,
        _inside(main.box, row.w, row.h),
        her,
        her_box,
        ident.her_min,
        ident.her_sure,
        row.luma_mean,
        row.luma_std,
    )


@dataclass(frozen=True)
class VideoVerdict:
    """The §6.4 verdict of one video."""

    score: float  # 0-1, rounded to 4 places; 0 when no run reaches RUN_MIN_S
    start: float  # seconds of the clip: first frame of the run (0.0 without one)
    end: float  # seconds of the clip: start + the run, at most RUN_MAX_S long
    focus: (
        tuple[float, float] | None
    )  # mean face centre of the run, fractions of the frame
    frames: int  # sampled frames
    her_frames: int  # frames counted as her (every face frame after a vote)
    voted: bool  # whether the vote counted every face frame as her


def _longest(times: Sequence[float], flags: Sequence[bool]) -> tuple[int, int]:
    """``(start, length)`` in frames of the longest run of true flags.

    Two frames are in one run only when the later is at most ``RUN_GAP_S``
    after the earlier. Of equal runs the earliest is returned.
    """
    best = (0, 0)
    cur: int | None = None
    for i in range(len(flags)):
        if cur is not None and (not flags[i] or times[i] - times[i - 1] > RUN_GAP_S):
            if i - cur > best[1]:
                best = (cur, i - cur)
            cur = None
        if flags[i] and cur is None:
            cur = i
    if cur is not None and len(flags) - cur > best[1]:
        best = (cur, len(flags) - cur)
    return best


def video_verdict(row: VideoRow, ident: Identity) -> VideoVerdict | None:
    """§6.4 verdict of one video; ``None`` without frames or without a known identity."""
    if not row.frames or not ident.known:
        return None
    frames = sorted(
        row.frames, key=lambda f: f.t
    )  # stable: equal times keep their order
    faced_idx = [i for i, f in enumerate(frames) if f.face is not None]
    her = [False] * len(frames)
    if faced_idx:
        sims = ident.sims([f.face for f in frames if f.face is not None])
        for i, s in zip(faced_idx, sims, strict=True):
            her[i] = float(s) >= ident.her_min
    voted = (
        len(faced_idx) >= VOTE_MIN_FRAMES and sum(her) / len(faced_idx) >= VOTE_SHARE
    )
    if voted:
        her = [f.face is not None for f in frames]
    a, n = _longest([f.t for f in frames], her)
    run_s = frames[a + n - 1].t - frames[a].t + FRAME_STEP_S if n else 0.0
    if run_s < RUN_MIN_S:
        return VideoVerdict(0.0, 0.0, 0.0, None, len(frames), sum(her), voted)
    run = [f.face for f in frames[a : a + n] if f.face is not None]
    area = max(row.w * row.h, 1)
    ratio = float(np.mean([b.box[2] * b.box[3] / area for b in run]))
    solo = float(np.mean([f.n == 1 for f in frames[a : a + n]]))
    size = (
        1.0
        if SIZE_GOOD[0] <= ratio <= SIZE_GOOD[1]
        else 0.6
        if ratio < SIZE_GOOD[0] or ratio <= SIZE_OK_MAX
        else 0.3
    )
    share = sum(her) / len(frames)
    length = min(run_s, RUN_MAX_S)
    score = length / RUN_MAX_S * (0.5 + 0.5 * share) * size * (0.7 + 0.3 * solo)
    fx = float(np.mean([(b.box[0] + b.box[2] / 2) / max(row.w, 1) for b in run]))
    fy = float(np.mean([(b.box[1] + b.box[3] / 2) / max(row.h, 1) for b in run]))
    start = frames[a].t
    return VideoVerdict(
        round(score, 4),
        start,
        round(start + length, 2),
        (round(fx, 4), round(fy, 4)),
        len(frames),
        sum(her),
        voted,
    )
