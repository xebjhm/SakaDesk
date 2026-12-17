"""Photo model, quality score and picks of the year recap (spec 6.3, 6.5).

Functions on plain data: no model, no network, no randomness. All are pure
except ``image_size``, which reads an image file's header and logs when it
cannot. Face data (``Photo.faces``) is optional; without it a photo is scored on its
``photo_score`` alone, with it the full face-aware formula applies.

Tie-break for every pick and every ordering in this module (``_rank``): the
higher score first, then the newer ``ts``, then the higher ``key``
(``(member_dir, id)`` compared as a tuple).
"""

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


def _is_her(p: Photo) -> bool:
    f = p.faces
    return f is not None and f.her is not None and f.her >= f.her_min


def _is_landscape(p: Photo) -> bool:
    return p.w is not None and p.h is not None and p.w > p.h


def _is_portrait(p: Photo) -> bool:
    return p.w is not None and p.h is not None and p.h > p.w


def image_size(path: Path) -> tuple[int, int] | None:
    """Width and height from the image header, or ``None`` when unreadable."""
    try:
        with Image.open(path) as img:
            return img.size
    except (OSError, ValueError, Image.DecompressionBombError) as exc:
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


def pick_pool(photos: Sequence[Photo]) -> list[Photo]:
    """The "her" photos when at least ``POOL_MIN_HER`` exist, otherwise all."""
    mine = [p for p in photos if _is_her(p)]
    return mine if len(mine) >= POOL_MIN_HER else list(photos)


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
    """Hero score: base + nearness (+ 1.5 - 10 * overlap when landscape)."""
    s = base_score(p) + nearness(p, sentence_day)
    if _is_landscape(p):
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
    """The sentence's photo: base, landscape bonus less text overlap, nearness."""
    pool = pick_pool(photos)
    return max(
        pool,
        key=lambda p: _rank(p, _hero_score(p, sentence_day, text_overlap)),
        default=None,
    )


def pick_cover(photos: Sequence[Photo], hero: Photo | None) -> Photo | None:
    """The cover: the pool minus the hero; portrait, single face, other day."""
    rest = [p for p in pick_pool(photos) if hero is None or p.key != hero.key]
    return max(rest, key=lambda p: _rank(p, _cover_score(p, hero)), default=None)


def month_best(photos: Sequence[Photo]) -> dict[int, Photo]:
    """Per month of ``Photo.date`` the best base; "her" photos first when any."""
    by_month: dict[int, list[Photo]] = defaultdict(list)
    for p in photos:
        by_month[p.date.month].append(p)
    out: dict[int, Photo] = {}
    for month, items in by_month.items():
        candidates = [p for p in items if _is_her(p)] or items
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
    ``pick_pool(photos)`` (the fan may choose a photo outside the pool). The
    rest come from ``pick_pool(photos)``.
    """
    out: list[Photo] = []
    taken: set[date] = set()
    if hero is not None:
        out.append(hero)
        taken.add(hero.date)
    ordered = sorted(
        pick_pool(photos),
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
