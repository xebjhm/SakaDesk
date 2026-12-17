"""Photo model, quality score and picks of the year recap (spec 6.3, 6.5)."""

import json
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest
import structlog.testing
from PIL import Image

from backend.services.memories import recap_photos as rp
from backend.services.memories.recap_photos import FaceInfo, Photo

MEMBER = "member-x"
D = date(2026, 5, 10)


def photo(
    i: int,
    day: date,
    *,
    fav: bool = False,
    score: int = 100,
    w: int | None = 1200,
    h: int | None = 800,
    faces: FaceInfo | None = None,
    hour: int = 0,
) -> Photo:
    ts = datetime(day.year, day.month, day.day, 3, 0, tzinfo=timezone.utc) + timedelta(
        hours=hour
    )
    return Photo(
        key=(MEMBER, i),
        date=day,
        ts=ts,
        media_file=f"p{i}.jpg",
        favorited=fav,
        photo_score=score,
        w=w,
        h=h,
        faces=faces,
    )


def face(
    *,
    count: int = 1,
    box: tuple[float, float] = (316.0, 316.0),
    main_score: float = 0.75,
    inside: bool = True,
    her: float | None = None,
) -> FaceInfo:
    return FaceInfo(
        count=count,
        main_box=(0.0, 0.0, box[0], box[1]),
        main_score=main_score,
        main_inside=inside,
        her=her,
        her_box=None,
    )


def shot(
    *,
    w: int | None = 1000,
    h: int | None = 1000,
    fav: bool = False,
    **face_kw: object,
) -> Photo:
    """A photo with one counted face (r about 10 % by default), photo_score 0."""
    return photo(1, D, score=0, fav=fav, w=w, h=h, faces=face(**face_kw))  # type: ignore[arg-type]


def hers(i: int, day: date, **kw: object) -> Photo:
    return photo(i, day, faces=face(her=0.5), **kw)  # type: ignore[arg-type]


# --- quality ---------------------------------------------------------------


def test_quality_without_face_uses_photo_score() -> None:
    assert rp.quality(photo(1, D, score=200)) == 0.5
    assert rp.quality(photo(1, D, score=900)) == 1.0
    assert rp.quality(photo(1, D, score=200, faces=face(count=0))) == 0.5


@pytest.mark.parametrize(("count", "bonus"), [(1, 4), (2, 1), (3, -2), (7, -2)])
def test_quality_face_count_terms(count: int, bonus: int) -> None:
    # 10 + count + size(10 %: +3) + inside +1 + 0 + short side 1000: +1
    assert rp.quality(shot(count=count)) == pytest.approx(10 + bonus + 3 + 1 + 1)


@pytest.mark.parametrize(
    ("box", "bonus"),
    [
        ((150.0, 150.0), 0),  # 2.25 %
        ((250.0, 100.0), 1),  # exactly 2.5 %
        ((195.0, 200.0), 1),  # 3.9 %
        ((200.0, 200.0), 3),  # exactly 4 %
        ((500.0, 600.0), 3),  # exactly 30 %
        ((500.0, 602.0), 1),  # 30.1 %
        ((500.0, 900.0), 1),  # exactly 45 %
        ((500.0, 920.0), -3),  # 46 %
    ],
)
def test_quality_size_terms(box: tuple[float, float], bonus: int) -> None:
    assert rp.quality(shot(box=box)) == pytest.approx(10 + 4 + bonus + 1 + 1)


def test_quality_inside_and_main_score_terms() -> None:
    assert rp.quality(shot(inside=False)) == pytest.approx(10 + 4 + 3 - 2 + 1)
    assert rp.quality(shot(main_score=0.95)) == pytest.approx(10 + 4 + 3 + 1 + 0.8 + 1)
    assert rp.quality(shot(main_score=0.65)) == pytest.approx(10 + 4 + 3 + 1 - 0.4 + 1)


@pytest.mark.parametrize(
    ("w", "h", "box", "expected"),
    [
        # 10 + 4 (one face) + size + 1 (inside) + short side; main_score 0.75, photo_score 0
        (1000, 500, (200.0, 100.0), 18),  # r = 4 %: +3; short 500: 0
        (700, 900, (252.0, 250.0), 19),  # r = 10 %: +3; short 700: +1
        (479, 900, (170.0, 100.0), 13),  # r = 3.94 %: +1; short 479: -3
        (480, 900, (170.0, 100.0), 16),  # r = 3.93 %: +1; short 480: 0
    ],
)
def test_quality_short_side_terms(
    w: int, h: int, box: tuple[float, float], expected: float
) -> None:
    assert rp.quality(shot(w=w, h=h, box=box)) == pytest.approx(expected)


def test_quality_unknown_size_drops_size_and_short_side_terms() -> None:
    for w, h in ((None, 800), (1200, None), (0, 800), (1200, 0), (None, None)):
        got = rp.quality(photo(1, D, score=400, w=w, h=h, faces=face()))
        assert got == pytest.approx(10 + 4 + 1 + 1)


# --- base score ------------------------------------------------------------


def test_favourite_bonuses() -> None:
    assert rp.base_score(photo(1, D, score=0, fav=True)) == 3
    assert rp.base_score(photo(1, D, score=0)) == 0
    assert rp.base_score(photo(1, D, score=0, fav=True, faces=face(count=0))) == 3
    q = rp.quality(shot())
    assert rp.base_score(shot(fav=True)) == pytest.approx(q + 20)
    assert rp.base_score(shot(fav=True, her=0.31)) == pytest.approx(
        rp.quality(shot()) + 20
    )
    assert rp.base_score(shot(fav=True, her=0.10)) == pytest.approx(q - 9 + 3)


def test_favourite_bonus_at_the_identity_threshold() -> None:
    q = rp.quality(shot())
    assert rp.base_score(shot(fav=True, her=0.30)) == pytest.approx(q + 20)
    assert rp.base_score(shot(fav=True, her=0.29)) == pytest.approx(q - 9 + 3)


@pytest.mark.parametrize(
    ("her", "ident"), [(0.45, 3), (0.50, 3), (0.30, 0), (0.29, -9), (None, 0)]
)
def test_identity_term(her: float | None, ident: int) -> None:
    assert rp.base_score(shot(her=her)) == pytest.approx(rp.quality(shot()) + ident)


# --- pool and nearness -----------------------------------------------------


def test_pick_pool_switches_at_six_her_photos() -> None:
    other = [photo(100 + i, D) for i in range(3)]
    five = [hers(i, D) for i in range(5)]
    assert rp.pick_pool(five + other) == five + other
    six = [hers(i, D) for i in range(6)]
    assert rp.pick_pool(six + other) == six
    assert rp.pick_pool([]) == []


def test_her_needs_the_threshold_and_a_known_identity() -> None:
    six = [photo(i, D, faces=face(her=0.30)) for i in range(6)]
    odd = [photo(50, D, faces=face(her=0.29)), photo(51, D, faces=face(her=None))]
    assert rp.pick_pool(six + odd) == six


@pytest.mark.parametrize(
    ("delta", "value"),
    [(0, 3), (1, 2), (3, 2), (-3, 2), (4, 1), (10, 1), (-10, 1), (11, 0), (-30, 0)],
)
def test_nearness(delta: int, value: int) -> None:
    assert rp.nearness(photo(1, D + timedelta(days=delta)), D) == value


def test_nearness_without_day() -> None:
    assert rp.nearness(photo(1, D), None) == 0


# --- hero ------------------------------------------------------------------


def test_pick_hero_empty() -> None:
    assert rp.pick_hero([], None) is None


def test_pick_hero_prefers_sentence_day_and_landscape() -> None:
    far = photo(1, date(2026, 3, 1), score=0)
    near = photo(2, D, score=0)
    assert rp.pick_hero([far, near], D) == near
    land = photo(3, date(2026, 3, 2), w=1200, h=800)
    port = photo(4, date(2026, 3, 3), w=800, h=1200)
    assert rp.pick_hero([port, land], None) == land
    square = photo(5, date(2026, 3, 4), w=800, h=800)
    unknown = photo(6, date(2026, 3, 5), w=None, h=None)
    # neither is landscape: equal score, the newer one wins
    assert rp.pick_hero([square, unknown], None) == unknown


def test_pick_hero_subtracts_text_overlap_on_landscape_only() -> None:
    a = photo(1, date(2026, 3, 1))
    b = photo(2, date(2026, 3, 2), w=800, h=1200)
    assert rp.pick_hero([a, b], None) == a
    assert rp.pick_hero([a, b], None, text_overlap=lambda p: 0.5) == b
    assert rp.pick_hero([b], None, text_overlap=lambda p: 1.0) == b


def test_pick_hero_ties_newer_then_higher_key() -> None:
    a = photo(1, D)
    b = photo(2, D)
    assert rp.pick_hero([a, b], None) == b
    assert rp.pick_hero([b, a], None) == b
    newer = photo(1, D, hour=2)
    assert rp.pick_hero([b, newer], None) == newer


def test_pick_hero_searches_the_pool() -> None:
    six = [hers(i, date(2026, 2, i + 1), score=0) for i in range(6)]
    strong = photo(99, date(2026, 2, 20), fav=True, score=400)
    assert rp.pick_hero(six + [strong], None) in six


# --- cover -----------------------------------------------------------------


def test_pick_cover_none_cases() -> None:
    assert rp.pick_cover([], None) is None
    only = photo(1, D)
    assert rp.pick_cover([only], only) is None
    assert rp.pick_cover([only], None) == only


def test_pick_cover_avoids_hero_and_its_day_and_prefers_portrait() -> None:
    hero = photo(1, D)
    same_day = photo(2, D, w=800, h=1200)
    other_day = photo(3, date(2026, 6, 1))
    assert rp.pick_cover([hero, same_day, other_day], hero) == other_day
    portrait = photo(4, date(2026, 6, 2), w=800, h=1200)
    assert rp.pick_cover([hero, other_day, portrait], hero) == portrait


def test_pick_cover_prefers_a_single_face() -> None:
    hero = photo(1, D)
    single = photo(5, date(2026, 6, 3), faces=face(count=1, box=(100.0, 100.0)))
    pair = replace(single, key=(MEMBER, 6), faces=face(count=2, box=(100.0, 100.0)))
    # the pair has quality +3 (4 vs 1); the single face adds only 1 more: equal else
    assert rp.base_score(single) > rp.base_score(pair)
    assert rp.pick_cover([hero, pair, single], hero) == single


def test_pick_cover_searches_the_pool() -> None:
    six = [hers(i, date(2026, 2, i + 1)) for i in range(6)]
    outsider = photo(99, date(2026, 2, 20), fav=True, w=800, h=1200)
    assert rp.pick_cover(six + [outsider], six[0]) in six[1:]


# --- months ----------------------------------------------------------------


def test_month_best() -> None:
    assert rp.month_best([]) == {}
    a = photo(1, date(2026, 1, 5), score=400)
    b = photo(2, date(2026, 1, 6), score=100)
    feb = photo(3, date(2026, 2, 1), score=0, faces=face(her=0.1))
    mar_her = hers(4, date(2026, 3, 1))
    mar_other = photo(5, date(2026, 3, 2), fav=True, faces=face(box=(300.0, 300.0)))
    assert rp.month_best([a, b, feb, mar_her, mar_other]) == {1: a, 2: feb, 3: mar_her}


# --- poster ----------------------------------------------------------------


def test_poster_photos_hero_first_one_per_date_and_capped() -> None:
    assert rp.poster_photos([], None, None) == []
    days = [date(2026, 1, d) for d in range(1, 8)]
    ps = [photo(i, d, score=i * 10) for i, d in enumerate(days, start=1)]
    dup = photo(20, days[6], score=900)
    out = rp.poster_photos([*ps, dup], ps[0], None)
    assert out[0] == ps[0]
    assert out[1] == dup
    assert [p.date for p in out] == [days[0], *reversed(days[1:])]
    assert len(rp.poster_photos(ps, ps[0], None, limit=3)) == 3
    assert rp.poster_photos(ps, ps[0], None, limit=0) == []


def test_poster_photos_nearness_orders_the_rest() -> None:
    days = [date(2026, 1, d) for d in range(1, 8)] + [date(2026, 3, 1)]
    ps = [photo(i, d, score=0) for i, d in enumerate(days, start=1)]
    out = rp.poster_photos(ps, None, date(2026, 3, 1))
    assert out[0].date == date(2026, 3, 1)


def test_poster_photos_hero_date_is_taken() -> None:
    hero = photo(1, D, score=0)
    twin = photo(2, D, score=900)
    other = photo(3, date(2026, 5, 11), score=0)
    assert rp.poster_photos([hero, twin, other], hero, None) == [hero, other]


def test_poster_photos_hero_outside_the_pool_still_comes_first() -> None:
    pool = [hers(i, date(2026, 2, i + 1)) for i in range(6)]
    outsider = photo(30, date(2026, 2, 3))  # not "her"; shares a date with pool photo 2
    out = rp.poster_photos(pool, outsider, None)
    ranked = sorted(pool, key=lambda p: (rp.base_score(p), p.ts, p.key), reverse=True)
    assert out[0] == outsider
    assert out[1:] == [p for p in ranked if p.date != outsider.date]
    assert rp.poster_photos([*pool, outsider], outsider, None)[0] == outsider


# --- face pool -------------------------------------------------------------


def test_face_pool_empty() -> None:
    assert rp.face_pool([]) == []


def test_face_pool_caps_a_month_and_keeps_favourites() -> None:
    jan = [
        photo(i, date(2026, 1, 1) + timedelta(days=i % 28), score=i, hour=i)
        for i in range(1, 61)
    ]
    fav = photo(500, date(2026, 1, 2), fav=True, score=0, hour=70)
    feb = [photo(1000 + i, date(2026, 2, 1 + i), score=i) for i in range(15)]
    out = rp.face_pool([*jan, fav, *feb])
    assert [p.key for p in out] == [
        p.key for p in sorted(out, key=lambda p: (p.ts, p.key))
    ]
    assert len({p.key for p in out}) == len(out)
    best10 = sorted(jan, key=lambda p: (p.photo_score, p.ts), reverse=True)[:10]
    rest = sorted((p for p in [*jan, fav] if p not in best10), key=lambda p: p.ts)
    assert len(rest) == 51
    spread = [rest[round(k * 50 / 19)] for k in range(20)]
    expected_jan = {p.key for p in [*best10, *spread, fav]}
    assert {p.key for p in out if p.date.month == 1} == expected_jan
    assert len([p for p in out if p.date.month == 2]) == 15


def test_face_pool_month_of_thirty_or_fewer_is_kept_whole() -> None:
    ps = [photo(i, date(2026, 4, 1 + i // 2), score=i) for i in range(30)]
    assert rp.face_pool(ps) == sorted(ps, key=lambda p: (p.ts, p.key))


# --- image size ------------------------------------------------------------


def test_image_size_real_png(tmp_path: Path) -> None:
    path = tmp_path / "a.png"
    Image.new("RGB", (3, 2)).save(path)
    assert rp.image_size(path) == (3, 2)


def test_image_size_unreadable_logs_error_class_only(tmp_path: Path) -> None:
    text = tmp_path / "secret-name.txt"
    text.write_text("not an image", encoding="utf-8")
    with structlog.testing.capture_logs() as logs:
        assert rp.image_size(text) is None
        assert rp.image_size(tmp_path / "missing-file.png") is None
    assert [e["event"] for e in logs] == ["recap_photo_size_unreadable"] * 2
    assert {e["error"] for e in logs} == {"UnidentifiedImageError", "FileNotFoundError"}
    assert "secret-name" not in repr(logs)
    assert "missing-file" not in repr(logs)


# --- exact hero / cover scores ---------------------------------------------
# Plain photos (faces=None): base = min(photo_score, 400) / 400, so 40 points = 0.1.


def plain(i: int, day: date, score: int = 0, *, w: int = 800, h: int = 800) -> Photo:
    return photo(i, day, score=score, w=w, h=h)


FAR = date(2026, 1, 1)  # more than 10 days from D


def test_hero_score_exact_terms() -> None:
    assert rp._hero_score(plain(1, FAR), None, None) == 0
    assert rp._hero_score(plain(1, FAR, w=1200, h=800), None, None) == 1.5
    assert rp._hero_score(
        plain(1, FAR, w=1200, h=800), None, lambda p: 0.1
    ) == pytest.approx(0.5)
    assert rp._hero_score(plain(1, FAR, w=800, h=1200), None, lambda p: 0.1) == 0
    assert rp._hero_score(plain(1, D), D, None) == 3
    assert rp._hero_score(plain(1, D + timedelta(days=3)), D, None) == 2
    assert rp._hero_score(plain(1, D + timedelta(days=10)), D, None) == 1
    assert rp._hero_score(plain(1, D + timedelta(days=11)), D, None) == 0


# photo_score caps base at 1.0, so bonuses above 1 are bracketed against rivals that
# carry other (separately pinned) terms: favourite +3, landscape +1.5, nearness.
NEAR1 = D + timedelta(days=10)  # nearness +1
NEAR2 = D + timedelta(days=3)  # nearness +2


def sc(x: float) -> int:
    """photo_score giving a plain photo the base ``x`` (0 <= x <= 1)."""
    return round(x * 400)


def test_pick_hero_landscape_bonus_is_one_and_a_half() -> None:
    land = plain(1, FAR, w=1200, h=800)  # 1.5
    # rival: nearness +1 and base 0.4 / 0.6 -> 1.4 / 1.6
    assert rp.pick_hero([land, plain(2, NEAR1, sc(0.4))], D) == land
    assert rp.pick_hero([land, plain(2, NEAR1, sc(0.6))], D) == plain(2, NEAR1, sc(0.6))


def test_pick_hero_overlap_factor_is_ten() -> None:
    land = plain(1, FAR, w=1200, h=800)  # 1.5 - 10 * 0.1 = 0.5
    f = lambda p: 0.1 if p.key == land.key else 0.0  # noqa: E731
    assert rp.pick_hero([land, plain(2, NEAR1, sc(0.4))], None, text_overlap=f) == land
    above = plain(2, NEAR1, sc(0.6))
    assert rp.pick_hero([land, above], None, text_overlap=f) == above


def test_pick_hero_nearness_three() -> None:
    target = photo(1, D, fav=True, score=0, w=800, h=800)  # 3 + 3 = 6
    below = photo(
        2, NEAR1, fav=True, score=sc(0.4), w=1200, h=800
    )  # 3 + 1 + 1.5 + 0.4 = 5.9
    above = photo(3, NEAR1, fav=True, score=sc(0.6), w=1200, h=800)  # 6.1
    assert rp.pick_hero([target, below], D) == target
    assert rp.pick_hero([target, above], D) == above


def test_pick_hero_nearness_two() -> None:
    target = photo(1, NEAR2, fav=True, score=0, w=800, h=800)  # 3 + 2 = 5
    below = photo(2, FAR, fav=True, score=sc(0.4), w=1200, h=800)  # 3 + 1.5 + 0.4 = 4.9
    above = photo(3, FAR, fav=True, score=sc(0.6), w=1200, h=800)  # 5.1
    assert rp.pick_hero([target, below], D) == target
    assert rp.pick_hero([target, above], D) == above


def test_pick_hero_nearness_one() -> None:
    target = photo(1, NEAR1, fav=True, score=0, w=800, h=800)  # 3 + 1 = 4
    below = photo(2, FAR, fav=True, w=1200, h=800, score=0)  # 3 + 1.5 - 10 * 0.06 = 3.9
    above = photo(3, FAR, fav=True, w=1200, h=800, score=0)  # 3 + 1.5 - 10 * 0.04 = 4.1
    assert rp.pick_hero([target, below], D, text_overlap=lambda p: 0.06) == target
    assert (
        rp.pick_hero(
            [target, above], D, text_overlap=lambda p: 0.04 if p == above else 0
        )
        == above
    )


def test_cover_score_exact_terms() -> None:
    hero = plain(9, D)
    assert rp._cover_score(plain(1, FAR), hero) == 0
    assert rp._cover_score(plain(1, FAR, w=800, h=1200), hero) == 1.5
    assert rp._cover_score(plain(1, D), hero) == -2
    assert rp._cover_score(plain(1, D), None) == 0
    one = photo(1, FAR, score=0, w=None, h=None, faces=face(count=1))
    two = replace(one, faces=face(count=2))
    # quality differs by (4 - 1) = 3; the single-face cover bonus adds exactly 1 more
    assert rp._cover_score(one, hero) - rp._cover_score(two, hero) == pytest.approx(4)


def test_pick_cover_portrait_bonus_is_one_and_a_half() -> None:
    hero = plain(9, D)
    port = plain(1, FAR, w=800, h=1200)  # 1.5
    # rival: favourite on the hero's day: 3 - 2 + 0.4 / 0.6 = 1.4 / 1.6
    below = photo(2, D, fav=True, score=sc(0.4), w=800, h=800)
    above = photo(3, D, fav=True, score=sc(0.6), w=800, h=800)
    assert rp.pick_cover([hero, port, below], hero) == port
    assert rp.pick_cover([hero, port, above], hero) == above


def test_pick_cover_same_day_penalty_is_two() -> None:
    hero = plain(9, D)
    target = photo(1, D, fav=True, score=0, w=800, h=800)  # 3 - 2 = 1.0
    below = plain(2, FAR, sc(0.95))  # 0.95: target wins only if the penalty is <= 2.05
    tie = plain(3, D + timedelta(days=20), sc(1.0))  # 1.0 and newer: wins a tie
    assert rp.pick_cover([hero, target, below], hero) == target
    # equal scores, the newer rival wins: a penalty below 2 would make the target win
    assert rp.pick_cover([hero, target, tie], hero) == tie


def test_raw_mode_uses_its_own_thresholds():
    raw = {"her_min": 0.60, "her_sure": None}
    hi = photo(1, D, faces=replace(face(her=0.7), **raw))
    mid = photo(2, D, faces=replace(face(her=0.5), **raw))
    assert rp.base_score(hi) == pytest.approx(rp.quality(hi))  # no "clearly her" bonus
    assert rp.base_score(mid) == pytest.approx(
        rp.quality(mid) - 9
    )  # 0.5 is not her here
    fav_mid = replace(mid, favorited=True)
    assert rp.base_score(fav_mid) == pytest.approx(rp.quality(mid) - 9 + 3)
    assert rp.pick_pool([hi] * 6 + [mid]) == [hi] * 6


# --- Task 5: brightness floor, text overlap, video pick ---------------------


def blank(mean: float, std: float) -> FaceInfo:
    return FaceInfo(
        0, (0.0, 0.0, 0.0, 0.0), 0.0, False, None, None, luma_mean=mean, luma_std=std
    )


def test_is_dim_rules():
    assert rp.is_dim(photo(1, D, faces=blank(20.0, 30.0)))  # near-black: a night sky
    assert rp.is_dim(photo(2, D, faces=blank(128.0, 5.0)))  # near-blank: a plain wall
    at_floor = blank(rp.LUMA_MEAN_MIN, rp.LUMA_STD_MIN)
    assert not rp.is_dim(photo(3, D, faces=at_floor))
    assert not rp.is_dim(photo(4, D))  # no store row: never dim


def test_a_dim_photo_is_never_picked_when_another_exists():
    night = photo(1, D, fav=True, score=400, faces=blank(15.0, 8.0))
    plain = photo(2, D + timedelta(days=1), score=50, faces=blank(110.0, 40.0))
    assert rp.pick_cover([night, plain], None) == plain
    assert rp.pick_hero([night, plain], D) == plain
    assert rp.month_best([night, plain])[D.month] == plain
    assert rp.poster_photos([night, plain], None, D) == [plain]
    assert rp.lit([night]) == [night]  # the only candidate stays
    assert rp.month_best([night])[D.month] == night


def test_dim_her_photos_give_way_to_bright_ones():
    hers = [
        photo(i, D, faces=replace(face(her=0.5), luma_mean=10.0, luma_std=5.0))
        for i in range(6)
    ]
    other = photo(9, D, faces=face(her=0.1))
    assert rp.pick_pool([*hers, other]) == [other]
    bright = replace(
        hers[0], faces=replace(hers[0].faces, luma_mean=90.0, luma_std=40.0)
    )
    assert rp.pick_pool([bright, *hers[1:], other]) == [bright]
    assert rp.month_best([*hers, other])[D.month] == other


def test_a_starred_faceless_photo_loses_to_a_counted_face_of_unknown_identity():
    toy = photo(1, D, fav=True, score=400, faces=blank(120.0, 45.0))
    person = photo(2, D, score=0, faces=face(her=None))
    assert rp.base_score(person) > rp.base_score(toy)
    assert rp.month_best([toy, person])[D.month] == person


def test_text_overlap_takes_the_side_away_from_her_face():
    left = photo(
        1,
        D,
        w=1600,
        h=900,
        faces=replace(face(), main_box=(200.0, 200.0, 200.0, 200.0)),
    )
    assert rp.text_overlap(left) == 0.0
    centre = photo(
        2,
        D,
        w=1600,
        h=900,
        faces=replace(face(), main_box=(500.0, 100.0, 600.0, 600.0)),
    )
    assert rp.text_overlap(centre) == pytest.approx(0.155, abs=0.002)
    hers = replace(
        centre, faces=replace(centre.faces, her_box=(200.0, 200.0, 200.0, 200.0))
    )
    assert rp.text_overlap(hers) == 0.0  # her box wins over the main face
    assert rp.text_overlap(photo(3, D)) == 0.0
    assert rp.text_overlap(photo(4, D, w=None, h=None, faces=face())) == 0.0
    # same face size on both: only the overlap tells them apart
    side = photo(
        1,
        D,
        w=1600,
        h=900,
        faces=replace(face(), main_box=(200.0, 200.0, 600.0, 600.0)),
    )
    assert rp.text_overlap(side) == 0.0
    assert rp.pick_hero([centre, side], None).key == (MEMBER, 2)  # higher key on a tie
    assert rp.pick_hero([centre, side], None, text_overlap=rp.text_overlap).key == (
        MEMBER,
        1,
    )


def test_pick_video_needs_the_floor_and_prefers_the_best():
    def v(i: int, score: float) -> rp.Video:
        day = D + timedelta(days=i)
        ts = datetime(day.year, day.month, day.day, 3, tzinfo=timezone.utc)
        return rp.Video((MEMBER, i), day, ts, f"v{i}.mp4", score, 1.0, 5.0, (0.5, 0.4))

    assert rp.pick_video([]) is None
    assert rp.pick_video([v(1, 0.29)]) is None
    assert rp.pick_video([v(1, 0.3), v(2, 0.8)]).key == (MEMBER, 2)
    assert rp.pick_video([v(1, 0.5), v(2, 0.5)]).key == (MEMBER, 2)  # newer on ties
    # same score and same ts: the higher key wins, in either input order
    a = v(1, 0.5)
    b = replace(a, key=(MEMBER, 7))
    assert rp.pick_video([a, b]).key == (MEMBER, 7)
    assert rp.pick_video([b, a]).key == (MEMBER, 7)


def test_the_hero_bonus_and_penalty_need_a_photo_that_fills_the_stage():
    over = replace(
        face(), main_box=(275.0, 100.0, 600.0, 600.0)
    )  # both text sides cover part of it

    def score(w: int | None, h: int | None) -> float:
        p = photo(1, D, w=w, h=h, faces=over)
        return rp._hero_score(p, D, rp.text_overlap)

    for w, h in ((1100, 1000), (1000, 1000)):
        p = photo(1, D, w=w, h=h, faces=over)
        assert rp._fills_stage(p) is False
        assert score(w, h) == rp.base_score(p) + rp.nearness(p, D)
    wide = photo(1, D, w=1150, h=1000, faces=over)
    assert rp._fills_stage(wide) is True
    assert rp.text_overlap(wide) > 0.0
    assert score(1150, 1000) == pytest.approx(
        rp.base_score(wide) + rp.nearness(wide, D) + 1.5 - 10 * rp.text_overlap(wide)
    )
    unknown = photo(1, D, w=None, h=None, faces=over)
    assert rp._fills_stage(unknown) is False
    assert score(None, None) == rp.base_score(unknown) + rp.nearness(unknown, D)


# --- Task 5 review fixes -----------------------------------------------------


def test_the_floor_has_both_sides_on_each_axis():
    assert rp.is_dim(photo(1, D, faces=blank(39.9, 30.0)))
    assert not rp.is_dim(photo(2, D, faces=blank(40.0, 30.0)))
    assert rp.is_dim(photo(3, D, faces=blank(100.0, 17.9)))
    assert not rp.is_dim(photo(4, D, faces=blank(100.0, 18.0)))


def test_the_video_floor_includes_exactly_the_minimum():
    day = D
    ts = datetime(day.year, day.month, day.day, 3, tzinfo=timezone.utc)

    def v(score: float) -> rp.Video:
        return rp.Video((MEMBER, 1), day, ts, "v.mp4", score, 0.0, 4.0, (0.5, 0.5))

    assert rp.pick_video([v(0.3)]) is not None
    assert rp.pick_video([v(0.2999)]) is None


def test_a_pick_is_none_only_when_no_photo_is_left():
    night = photo(1, D, faces=blank(10.0, 5.0))
    plain = photo(2, D + timedelta(days=1), faces=blank(110.0, 40.0))
    hero = rp.pick_hero([night, plain], None)
    assert hero == plain
    assert rp.pick_cover([night, plain], hero) == night  # scenario A
    # scenario B: five dim "her" photos, one bright, one bright of someone else
    dim_hers = [
        photo(i, D, faces=replace(face(her=0.5), luma_mean=10.0, luma_std=5.0))
        for i in range(1, 6)
    ]
    bright = photo(6, D, faces=replace(face(her=0.5), luma_mean=90.0, luma_std=40.0))
    other = photo(9, D + timedelta(days=2), faces=face(her=0.1))
    room = [*dim_hers, bright, other]
    hero = rp.pick_hero(room, None)
    assert hero == bright
    assert rp.pick_cover(room, hero) == other
    posters = rp.poster_photos(room, hero, None)
    assert posters[0] == bright and other in posters


def test_a_room_where_every_photo_is_dim_still_fills_every_pick():
    dim = [photo(i, D + timedelta(days=i), faces=blank(5.0, 3.0)) for i in range(1, 4)]
    hero = rp.pick_hero(dim, None)
    assert hero is not None
    cover = rp.pick_cover(dim, hero)
    assert cover is not None and cover != hero
    assert rp.poster_photos(dim, hero, None)[0] == hero
    assert len(rp.poster_photos(dim, hero, None)) == 3
    assert rp.month_best(dim)[D.month] in dim
    assert rp.lit(dim) == dim


def test_without_face_data_the_floor_changes_nothing():
    plain = [photo(i, D + timedelta(days=i), score=50 * i) for i in range(1, 8)]
    assert rp.lit(plain) == plain
    assert rp.pick_pool(plain) == plain
    assert rp.pick_cover(plain, plain[0]) == plain[-1]
    assert rp.month_best(plain)[D.month] == plain[-1]


def test_a_box_hanging_over_the_stage_is_measured_where_it_is_visible():
    # 2000 x 800: the face is cut by the left edge; the visible part is under the left zone
    cut = photo(
        1, D, w=2000, h=800, faces=replace(face(), main_box=(-100.0, 0.0, 200.0, 200.0))
    )
    assert rp.text_overlap(cut) == 0.0  # the right side shows no overlap at all
    # the same cut on the right edge: the left side wins and is clear
    right = photo(
        2, D, w=2000, h=800, faces=replace(face(), main_box=(1900.0, 0.0, 200.0, 200.0))
    )
    assert rp.text_overlap(right) == 0.0
    # both zones hold the whole visible band: the overlap is the zone's own share of the stage, not diluted by the part off it
    wide = photo(
        3,
        D,
        w=1280,
        h=800,
        faces=replace(face(), main_box=(-640.0, 0.0, 3000.0, 200.0)),
    )
    assert rp.text_overlap(wide) == pytest.approx(0.36, abs=0.001)


@pytest.mark.parametrize(
    "box",
    [
        (2000.0, 0.0, 100.0, 100.0),
        (0.0, 800.0, 100.0, 100.0),
        (-200.0, 0.0, 200.0, 50.0),
    ],
)
def test_a_box_outside_the_picture_overlaps_nothing(box):
    """Clipped to the picture it is empty: ``photo_json`` serves no box either."""
    p = photo(1, D, w=2000, h=800, faces=replace(face(), main_box=box))
    assert rp.text_overlap(p) == 0.0


def test_image_size_is_the_displayed_size(tmp_path: Path) -> None:
    def save(name: str, orientation: int | None) -> Path:
        path = tmp_path / name
        img = Image.new("RGB", (6, 4))
        if orientation is None:
            img.save(path, "JPEG")
        else:
            exif = Image.Exif()
            exif[0x0112] = orientation
            img.save(path, "JPEG", exif=exif)
        return path

    assert rp.image_size(save("none.jpg", None)) == (6, 4)
    assert rp.image_size(save("o1.jpg", 1)) == (6, 4)
    assert rp.image_size(save("o3.jpg", 3)) == (6, 4)  # turned, not swapped
    assert rp.image_size(save("o6.jpg", 6)) == (4, 6)
    assert rp.image_size(save("o8.jpg", 8)) == (4, 6)
    assert rp.image_size(save("o5.jpg", 5)) == (4, 6)


# --- Task 5, second review: nothing bright means no change --------------------


def _dim_her(i: int, day: date, **kw: object) -> Photo:
    f = FaceInfo(
        3,
        (0.0, 0.0, 20.0, 20.0),
        0.6,
        False,
        0.35,
        None,
        luma_mean=5.0,
        luma_std=2.0,
    )
    return photo(i, day, score=0, w=600, h=400, faces=f, **kw)  # type: ignore[arg-type]


def test_when_every_photo_is_dim_her_photos_still_come_first():
    hers = [_dim_her(i, D + timedelta(days=i)) for i in range(1, 7)]
    toy = photo(9, D, fav=True, score=400, faces=blank(5.0, 2.0))
    room = [*hers, toy]
    assert rp.base_score(toy) > rp.base_score(hers[0])  # the toy would win unfloored
    hero = rp.pick_hero(room, None)
    assert hero in hers
    assert rp.pick_cover(room, hero) in hers
    assert all(p in hers for p in rp.poster_photos(room, hero, None))
    assert rp.month_best(room)[D.month] in hers


def test_an_all_dim_month_with_one_her_photo_picks_her():
    hers = [_dim_her(i, date(2026, 6, i)) for i in range(1, 7)]
    toy = photo(9, D, fav=True, score=400, faces=blank(5.0, 2.0))
    month = rp.month_best([*hers, toy])
    assert month[D.month] == toy  # May has only the toy: nothing else to take
    assert month[6] in hers
    mixed = [_dim_her(1, D), photo(9, D, fav=True, score=400, faces=blank(5.0, 2.0))]
    assert rp.month_best(mixed)[D.month] == mixed[0]
    assert rp.pick_pool([*hers, toy]) == hers  # six "her" photos: the room prefers them


@pytest.mark.filterwarnings("ignore:Corrupt EXIF")
def test_image_size_survives_a_corrupt_exif_block(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import io
    import struct

    buf = io.BytesIO()
    Image.new("RGB", (6, 4)).save(buf, "JPEG")
    data = buf.getvalue()
    payload = b"Exif\x00\x00MM\x00*\x00\x00\x00\x08\x00\x05"
    seg = b"\xff\xe1" + struct.pack(">H", len(payload) + 2) + payload
    path = tmp_path / "bad-exif.jpg"
    path.write_bytes(data[:2] + seg + data[2:])
    assert rp.image_size(path) == (6, 4)  # Pillow skips the block: the header size

    def broken(self: Image.Image) -> None:
        raise struct.error("bad exif")

    monkeypatch.setattr(Image.Image, "getexif", broken)
    with structlog.testing.capture_logs() as logs:
        assert rp.image_size(path) is None
    assert logs[0]["error"] == "error"


SIDE_CASES = Path(__file__).parent / "fixtures" / "recap_text_side.json"


def test_text_overlap_matches_the_shared_side_cases(monkeypatch: pytest.MonkeyPatch):
    """The frontend's ``slides/kit/textSide.ts`` reads the same table (one rule, two ports)."""
    cases = json.loads(SIDE_CASES.read_text(encoding="utf-8"))
    assert len(cases) >= 8
    both = rp.TEXT_SIDES
    for c in cases:
        w, h, f = c["w"], c["h"], c["face"]
        faces = None
        if f is not None:
            # a box in pixels needs some size; unknown size gives 0 anyway
            pw, ph = w or 1000, h or 1000
            box = (f["x"] * pw, f["y"] * ph, f["w"] * pw, f["h"] * ph)
            if c.get("her_box"):  # her box wins over a decoy main face
                faces = replace(
                    face(count=3), main_box=(0.0, 0.0, 200.0, 200.0), her_box=box
                )
            else:
                faces = replace(face(), main_box=box)
        p = photo(1, D, w=w, h=h, faces=faces)
        assert rp.text_overlap(p) == pytest.approx(c["overlap"], abs=1e-4), c["name"]
        # The side: each side measured alone by the real function, then the keep-right rule.
        alone = []
        for one in both:
            monkeypatch.setattr(rp, "TEXT_SIDES", (one,))
            alone.append(rp.text_overlap(p))
        monkeypatch.setattr(rp, "TEXT_SIDES", both)
        side = "left" if alone[1] < alone[0] - rp.SIDE_MARGIN else "right"
        assert side == c["side"], c["name"]
        if "fills_stage" in c:
            assert rp._fills_stage(p) is c["fills_stage"], c["name"]
            if not c["fills_stage"]:  # no landscape bonus and no overlap penalty
                assert rp._hero_score(p, None, rp.text_overlap) == rp.base_score(p)
