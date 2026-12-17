"""Photo model, quality score and picks of the year recap (spec 6.3, 6.5)."""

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
    ("w", "h", "box", "short"),
    [
        (1000, 500, (200.0, 100.0), 0),  # short side 500, r = 4 %: +3 size
        (700, 900, (252.0, 250.0), 1),  # short side exactly 700
        (479, 900, (170.0, 100.0), -3),  # short side 479
        (480, 900, (170.0, 100.0), 0),  # short side exactly 480
    ],
)
def test_quality_short_side_terms(
    w: int, h: int, box: tuple[float, float], short: int
) -> None:
    r = box[0] * box[1] / (w * h)
    size = (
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
    assert rp.quality(shot(w=w, h=h, box=box)) == pytest.approx(
        10 + 4 + size + 1 + short
    )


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
    pair = photo(6, date(2026, 6, 4), faces=face(count=1, box=(100.0, 100.0)))
    pair = Photo(**{**pair.__dict__, "faces": face(count=2, box=(100.0, 100.0))})
    # the pair has quality +3 (4 vs 1); the single face adds only 1 more: equal else
    assert rp.base_score(single) > rp.base_score(pair)
    assert rp.pick_cover([hero, pair, single], hero) == single


def test_pick_cover_single_face_bonus_is_exactly_one() -> None:
    hero = photo(1, D)
    # count 1 -> quality +4 and cover +1; count 0 faces -> no face terms at all
    one = photo(2, date(2026, 6, 1), score=0, faces=face(count=1))
    none = photo(3, date(2026, 6, 2), score=0, faces=face(count=0))
    assert rp.pick_cover([hero, none, one], hero) == one
    assert rp.pick_cover([hero, none], hero) == none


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


def test_poster_photos_hero_date_is_taken_and_outsider_hero_is_ignored() -> None:
    hero = photo(1, D, score=0)
    twin = photo(2, D, score=900)
    other = photo(3, date(2026, 5, 11), score=0)
    assert rp.poster_photos([hero, twin, other], hero, None) == [hero, other]
    outsider = photo(30, date(2026, 9, 9))
    pool = [hers(i, date(2026, 2, i + 1)) for i in range(6)]
    assert outsider not in rp.poster_photos([*pool, outsider], outsider, None)
    assert rp.poster_photos(pool, outsider, None) == sorted(
        pool, key=lambda p: (rp.base_score(p), p.ts, p.key), reverse=True
    )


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
