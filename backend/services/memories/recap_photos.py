"""Photo model, quality score and picks of the year recap (spec 6.3, 6.5).

Functions on plain data: no model, no network, no randomness. All are pure
except ``image_size``, which reads an image file's header and logs when it
cannot. Face data (``Photo.faces``) is optional; without it a photo's
``quality`` is its ``photo_score`` alone (``base_score`` still adds the
favourite term), with it the full face-aware formula applies.

Tie-break for every scored pick and ordering in this module (``_rank``;
``face_pool`` and ``pick_video`` order the same way on their own scores):
the higher score first, then the newer ``ts``, then the higher ``key``
(``(member_dir, id)`` compared as a tuple). ``face_pool`` returns its
photos in time order.

Brightness floor (``_floor``, applied by each pick to its own candidates
after that pick's exclusions): a photo whose stored luma says near-black
(mean below ``LUMA_MEAN_MIN``) or near-blank (standard deviation below
``LUMA_STD_MIN``) is *dim*. A pick takes, in this order: the candidates
that are "her" and not dim, else those that are not dim, else those that
are "her", else every candidate (the first and third steps only where the
pick prefers "her" photos); so a pick is ``None`` only when no candidate is
left, and when no candidate is bright the floor changes nothing. A photo
without a store row is never dim.

Text overlap: ``text_overlap`` is the share of her face the closing
sentence would cover when the hero fills the 1280 x 800 stage (the
frontend's ``w >= 1.15 h``), on the better of the two text sides, over the
part of her face that lies on the stage; the face box is clipped to the
picture first, as it is served and drawn.

Video pick: ``pick_video`` takes the best candidate whose §6.4 score is at
least ``VIDEO_MIN_SCORE``.
"""

import struct
from collections import defaultdict
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import date, datetime
from pathlib import Path

import structlog
from PIL import Image

logger = structlog.get_logger(__name__)

Key = tuple[str, int]
Box = tuple[float, float, float, float]  # x, y, w, h in image pixels

HER = 0.30
HER_SURE = 0.45
POOL_MIN_HER = 6

LUMA_MEAN_MIN = 40.0  # 0–255 on the detection image: below is near-black (a night sky)
LUMA_STD_MIN = 18.0  # below is near-blank (a plain wall, a flat graphic)
VIDEO_MIN_SCORE = 0.3
STAGE_W, STAGE_H = 1280, 800
TEXT_SIDES = ((0.34, (0.64, 1.0)), (0.66, (0.0, 0.36)))  # (face aim, text zone)
FACE_HALF = 0.68  # half extent of the face band, as a share of the face width
SIDE_MARGIN = 0.05  # the second side must be this much better to win
_EXIF_ORIENTATION = 0x0112
_QUARTER_TURNS = (5, 6, 7, 8)
HERO_FILL_RATIO = 1.15  # the closing slide fills the stage from w >= 1.15 h

_PHOTO_SCORE_CAP = 400
_POOL_BEST_PER_MONTH = 10
_POOL_SPREAD_PER_MONTH = 20


@dataclass(frozen=True)
class FaceInfo:
    """Counted faces of one photo, from the face store (``None`` without a row).

    ``main_box`` / ``her_box`` are in pixels of the oriented image.
    ``her_min`` / ``her_sure`` are the thresholds of the identity mode
    (centred 0.30 / 0.45, raw 0.60 / none, ``faces.identity``).
    ``luma_mean`` / ``luma_std`` are the brightness and detail of the
    detection image (0–255).
    """

    count: int  # counted faces
    main_box: Box  # the largest counted face
    main_score: float
    main_inside: bool  # fully inside the frame
    her: float | None  # similarity of her face, None when identity is unknown
    her_box: Box | None
    her_min: float = HER
    her_sure: float | None = HER_SURE
    luma_mean: float | None = None
    luma_std: float | None = None


@dataclass(frozen=True)
class Photo:
    """One photo of the member's year; ``ts`` is aware UTC, ``date`` the JST date."""

    key: Key
    date: date
    ts: datetime
    media_file: str
    favorited: bool
    photo_score: int
    w: int | None
    h: int | None
    faces: FaceInfo | None = None


def _rank(p: Photo, score: float) -> tuple[float, datetime, Key]:
    """Sort key shared by every pick: score, then newer ``ts``, then higher key."""
    return (score, p.ts, p.key)


def _has_face(p: Photo) -> bool:
    return p.faces is not None and p.faces.count >= 1


def is_her(p: Photo) -> bool:
    """A photo with a counted face that the identity says is hers."""
    f = p.faces
    return f is not None and f.her is not None and f.her >= f.her_min


def _is_portrait(p: Photo) -> bool:
    return p.w is not None and p.h is not None and p.h > p.w


def _fills_stage(p: Photo) -> bool:
    """True when ``p``'s known size fills the stage: ``w >= HERO_FILL_RATIO * h``.

    ``False`` when the size is unknown, although the frontend draws such a
    photo as a landscape (``objpos.ts``).
    """
    return p.w is not None and p.h is not None and p.w >= HERO_FILL_RATIO * p.h


def is_dim(p: Photo) -> bool:
    """Near-black or near-blank by the stored luma; ``False`` when unknown."""
    f = p.faces
    if f is None or f.luma_mean is None or f.luma_std is None:
        return False
    return f.luma_mean < LUMA_MEAN_MIN or f.luma_std < LUMA_STD_MIN


def lit(photos: Sequence[Photo]) -> list[Photo]:
    """``photos`` without the dim ones, unless every one is dim (then all of them)."""
    keep = [p for p in photos if not is_dim(p)]
    return keep if keep else list(photos)


def image_size(path: Path) -> tuple[int, int] | None:
    """Width and height as the picture is displayed, or ``None`` when unreadable.

    The header size with width and height swapped when the EXIF orientation
    is 5 to 8 (a quarter turn), the coordinate system of the face boxes.
    """
    try:
        with Image.open(path) as img:
            w, h = img.size
            if img.getexif().get(_EXIF_ORIENTATION) in _QUARTER_TURNS:
                w, h = h, w
            return w, h
    except (
        OSError,
        ValueError,
        SyntaxError,
        struct.error,
        Image.DecompressionBombError,
    ) as exc:
        logger.info("recap_photo_size_unreadable", error=type(exc).__name__)
        return None


def quality(p: Photo) -> float:
    """The ``q`` of spec 6.3."""
    own = min(p.photo_score, _PHOTO_SCORE_CAP) / _PHOTO_SCORE_CAP
    f = p.faces
    if f is None or f.count < 1:
        return own
    q = 10.0 + (4 if f.count == 1 else 1 if f.count == 2 else -2)
    if p.w and p.h:
        r = f.main_box[2] * f.main_box[3] / (p.w * p.h)
        q += (
            0
            if r < 0.025
            else 1
            if r < 0.04
            else 3
            if r <= 0.30
            else 1
            if r <= 0.45
            else -3
        )
        short = min(p.w, p.h)
        q += 1 if short >= 700 else -3 if short < 480 else 0
    q += 1 if f.main_inside else -2
    q += 4 * (f.main_score - 0.75)
    return q + own


def base_score(p: Photo) -> float:
    """The ``base`` of spec 6.3: quality, identity and favourite terms (mode-aware)."""
    f = p.faces
    her = f.her if f is not None else None
    if f is None or not _has_face(p) or her is None:
        identity = 0
    elif f.her_sure is not None and her >= f.her_sure:
        identity = 3
    elif her >= f.her_min:
        identity = 0
    else:
        identity = -9
    mine = f is not None and (her is None or her >= f.her_min)
    if p.favorited and _has_face(p) and mine:
        favourite = 20
    elif p.favorited:
        favourite = 3
    else:
        favourite = 0
    return quality(p) + identity + favourite


def _her_room(photos: Sequence[Photo]) -> bool:
    """True when at least ``POOL_MIN_HER`` of ``photos`` are "her"."""
    return sum(1 for p in photos if is_her(p)) >= POOL_MIN_HER


def _floor(candidates: Sequence[Photo], her_first: bool) -> list[Photo]:
    """What a pick may choose from: bright "her", bright, "her", else all.

    The "her" steps apply only when ``her_first``. A pick calls this on its
    own candidates after its exclusions, so the result is empty only when
    ``candidates`` is.
    """
    if her_first:
        mine = [p for p in candidates if is_her(p) and not is_dim(p)]
        if mine:
            return mine
    bright = [p for p in candidates if not is_dim(p)]
    if bright:
        return bright
    if her_first:
        mine = [p for p in candidates if is_her(p)]
        if mine:
            return mine
    return list(candidates)


def pick_pool(photos: Sequence[Photo]) -> list[Photo]:
    """The room's candidates before any exclusion: ``_floor(photos, her_first)``.

    ``her_first`` holds when at least ``POOL_MIN_HER`` photos are "her".
    """
    return _floor(photos, _her_room(photos))


def nearness(p: Photo, day: date | None) -> float:
    """Same day 3, within 3 days 2, within 10 days 1, else 0."""
    if day is None:
        return 0
    n = abs((p.date - day).days)
    return 3 if n == 0 else 2 if n <= 3 else 1 if n <= 10 else 0


def _hero_score(
    p: Photo,
    sentence_day: date | None,
    text_overlap: Callable[[Photo], float] | None,
) -> float:
    """Hero score: base + nearness (+ 1.5 - 10 * overlap when it fills the stage)."""
    s = base_score(p) + nearness(p, sentence_day)
    if _fills_stage(p):
        s += 1.5 - 10 * (text_overlap(p) if text_overlap else 0.0)
    return s


def _cover_score(p: Photo, hero: Photo | None) -> float:
    """Cover score: base, +1.5 portrait, +1 one counted face, -2 on the hero's date."""
    s = base_score(p)
    if _is_portrait(p):
        s += 1.5
    if p.faces is not None and p.faces.count == 1:
        s += 1
    if hero is not None and p.date == hero.date:
        s -= 2
    return s


def pick_hero(
    photos: Sequence[Photo],
    sentence_day: date | None,
    *,
    text_overlap: Callable[[Photo], float] | None = None,
) -> Photo | None:
    """The sentence's photo: base, nearness, and when it fills the stage a
    bonus less text overlap."""
    pool = pick_pool(photos)
    return max(
        pool,
        key=lambda p: _rank(p, _hero_score(p, sentence_day, text_overlap)),
        default=None,
    )


def pick_cover(photos: Sequence[Photo], hero: Photo | None) -> Photo | None:
    """The cover: the room minus the hero, through the floor; portrait, single face, other day."""
    rest = [p for p in photos if hero is None or p.key != hero.key]
    rest = _floor(rest, _her_room(photos))
    return max(rest, key=lambda p: _rank(p, _cover_score(p, hero)), default=None)


def month_best(photos: Sequence[Photo]) -> dict[int, Photo]:
    """Per month of ``Photo.date`` the best base among ``_floor(photos of the month, True)``.

    That is bright "her" photos, else bright ones, else dim "her" ones, else all.
    """
    by_month: dict[int, list[Photo]] = defaultdict(list)
    for p in photos:
        by_month[p.date.month].append(p)
    out: dict[int, Photo] = {}
    for month, items in by_month.items():
        candidates = _floor(items, True)
        out[month] = max(candidates, key=lambda p: _rank(p, base_score(p)))
    return out


def poster_photos(
    photos: Sequence[Photo],
    hero: Photo | None,
    sentence_day: date | None,
    *,
    limit: int = 12,
) -> list[Photo]:
    """Poster candidates: the hero first, then by base and nearness, one per date.

    A given hero always comes first and takes its date, even when it is not in
    ``photos``. The fan's chosen photo never reaches this function: it is
    applied late (``recap_choice.apply``). The rest are the photos other than
    the hero and its date, through ``_floor``.
    """
    out: list[Photo] = []
    taken: set[date] = set()
    if hero is not None:
        out.append(hero)
        taken.add(hero.date)
    rest = [
        p for p in photos if hero is None or (p.key != hero.key and p.date != hero.date)
    ]
    ordered = sorted(
        _floor(rest, _her_room(photos)),
        key=lambda p: _rank(p, base_score(p) + nearness(p, sentence_day)),
        reverse=True,
    )
    for p in ordered:
        if len(out) >= limit:
            break
        if p.date in taken or (hero is not None and p.key == hero.key):
            continue
        out.append(p)
        taken.add(p.date)
    return out[:limit]


def face_pool(photos: Sequence[Photo]) -> list[Photo]:
    """Photos to run face detection on (spec 6.5), ordered by ``(ts, key)``.

    Every favourite; per month of ``Photo.date`` the 10 best by
    ``(photo_score, ts, key)``, then of the month's remaining photos in time
    order all of them when there are at most 20, otherwise 20 spread evenly.
    """
    chosen: dict[Key, Photo] = {p.key: p for p in photos if p.favorited}
    by_month: dict[int, list[Photo]] = defaultdict(list)
    for p in photos:
        by_month[p.date.month].append(p)
    for items in by_month.values():
        best = sorted(items, key=lambda p: (p.photo_score, p.ts, p.key), reverse=True)
        best = best[:_POOL_BEST_PER_MONTH]
        best_keys = {p.key for p in best}
        rest = sorted(
            (p for p in items if p.key not in best_keys), key=lambda p: (p.ts, p.key)
        )
        n = len(rest)
        if n > _POOL_SPREAD_PER_MONTH:
            last = _POOL_SPREAD_PER_MONTH - 1
            rest = [
                rest[round(k * (n - 1) / last)] for k in range(_POOL_SPREAD_PER_MONTH)
            ]
        for p in (*best, *rest):
            chosen.setdefault(p.key, p)
    return sorted(chosen.values(), key=lambda p: (p.ts, p.key))


def _face_x(w: int, cx: float, s: float, aim: float) -> float:
    """Centre of the face on the stage (0..1) when aimed at ``aim`` and clamped to the photo."""
    over = w * s - STAGE_W
    off = min(max(cx * s - aim * STAGE_W, 0.0), over)
    return (cx * s - off) / STAGE_W


def text_overlap(p: Photo) -> float:
    """§6.3 hero: the share of her face (her box, else the main face) under the sentence.

    The hero is cover-fitted to the 1280 x 800 stage with the face aimed at
    34 % (text on the right, zone 64-100 %) or at 66 % (text on the left,
    zone 0-36 %). The face box is first clipped to the picture, as
    ``photo_json`` serves and the frontend draws it. The face band is
    ``FACE_HALF`` x its width on each side of its centre. The right side is
    kept unless the left one overlaps more than ``SIDE_MARGIN`` less. The
    band is clipped to the stage before the share is taken. 0 without face
    data or size, or when the box lies outside the picture.
    """
    f = p.faces
    if f is None or f.count < 1 or not p.w or not p.h:
        return 0.0
    box = f.her_box or f.main_box
    x0, x1 = max(box[0], 0.0), min(box[0] + box[2], float(p.w))
    y0, y1 = max(box[1], 0.0), min(box[1] + box[3], float(p.h))
    if x1 <= x0 or y1 <= y0:
        return 0.0
    cx = (x0 + x1) / 2
    s = max(STAGE_W / p.w, STAGE_H / p.h)
    half = (x1 - x0) * s / STAGE_W * FACE_HALF
    best: float | None = None
    for aim, (z0, z1) in TEXT_SIDES:
        c = _face_x(p.w, cx, s, aim)
        a, b = max(c - half, 0.0), min(c + half, 1.0)
        ov = max(0.0, min(b, z1) - max(a, z0)) / max(b - a, 1e-6)
        if best is None or ov < best - SIDE_MARGIN:
            best = ov
    return best if best is not None else 0.0


@dataclass(frozen=True)
class Video:
    """A ★ video of the period with its §6.4 verdict (``focus`` in fractions of the frame)."""

    key: Key
    date: date
    ts: datetime
    media_file: str
    score: float
    start: float
    end: float
    focus: tuple[float, float]


def pick_video(videos: Sequence[Video]) -> Video | None:
    """§6.4: the best video scoring at least ``VIDEO_MIN_SCORE`` (ties: newer, higher key)."""
    ok = [v for v in videos if v.score >= VIDEO_MIN_SCORE]
    return max(ok, key=lambda v: (v.score, v.ts, v.key), default=None)
