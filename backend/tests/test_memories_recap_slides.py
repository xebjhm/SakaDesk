"""The recap's slide builders (``recap_slides``).

Every text here is synthetic Japanese written for these tests; ``%%%`` stands
for the fan's name. The member directory and paths are made up.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from datetime import date, datetime, timedelta, timezone


from backend.services.memories import heart
from backend.services.memories import recap_slides as rs
from backend.services.memories.facts import Fact
from backend.services.memories.lexicon import GREETING_BITS
from backend.services.memories.recap_period import Period
from backend.services.memories.recap_photos import FaceInfo, Photo
from backend.services.memories.recap_text import Letter, Line, Phrase, YearText

JST = timezone(timedelta(hours=9))
SERVICE = "svc-test"
MEMBER = "77 テスト 星子"
PATH = "svc-test/messages/2 テスト/77 テスト 星子"
MEDIA = "/api/content/media/svc-test/"


# --- factory ----------------------------------------------------------------


def fact(
    i: int,
    day: date,
    hour: int = 12,
    minute: int = 0,
    *,
    type_: str = "text",
    fav: bool = False,
    greet: Iterable[str] = (),
    media: str | None = None,
    duration: float | None = None,
    caption: int | None = None,
    score: int | None = None,
) -> Fact:
    ts = datetime(day.year, day.month, day.day, hour, minute, tzinfo=JST)
    mask = 0
    for g in greet:
        mask |= GREETING_BITS[g]
    return Fact(
        id=i,
        ts=ts.astimezone(timezone.utc),
        jst_date=day,
        hour=hour,
        minute=minute,
        type=type_,
        is_promo=False,
        has_nickname=False,
        greeting_mask=mask,
        chars=0,
        importance=None,
        photo_score=score,
        burst_id=None,
        caption_id=caption,
        favorited=fav,
        media_file=media,
        duration_s=duration,
    )


def line(
    text: str,
    day: date,
    i: int,
    *,
    score: float = 6.0,
    tags: Iterable[str] = ("you",),
    fav: bool = False,
) -> Line:
    return Line(
        text=text,
        date=day,
        key=(MEMBER, i),
        score=score,
        tags=frozenset(tags),
        sig=heart.sig_key(text),
        favorited=fav,
    )


def pic(
    i: int,
    day: date,
    *,
    score: int = 100,
    w: int | None = 1200,
    h: int | None = 800,
    fav: bool = False,
    faces: FaceInfo | None = None,
    hour: int = 12,
) -> Photo:
    return Photo(
        key=(MEMBER, i),
        date=day,
        ts=datetime(day.year, day.month, day.day, hour, tzinfo=JST).astimezone(
            timezone.utc
        ),
        media_file=f"m/p{i}.jpg",
        favorited=fav,
        photo_score=score,
        w=w,
        h=h,
        faces=faces,
    )


def pic_json(p: Photo) -> dict:
    """The expected ``photo_json`` of a face-less test photo."""
    return {
        "message_id": p.key[1],
        "member_path": PATH,
        "media_url": MEDIA + p.media_file,
        "date": p.date.isoformat(),
        "w": p.w,
        "h": p.h,
        "face": None,
        "is_her": None,
        "favorited": p.favorited,
    }


def sent_json(ln: Line) -> dict:
    return {
        "text": ln.text,
        "date": ln.date.isoformat(),
        "message_id": ln.key[1],
        "member_path": PATH,
        "favorited": ln.favorited,
    }


def inputs(
    facts: Sequence[Fact] = (),
    texts: Mapping[int, str] | None = None,
    *,
    yt: YearText | None = None,
    photos: Sequence[Photo] = (),
    birthday: date | None = None,
    quiet: Iterable[date] = (),
    nick: int = 0,
    start: date | None = None,
    end: date | None = None,
    ended: bool = False,
    off: Iterable[date] = (),
    year: int = 2026,
) -> rs.SlideInputs:
    items = tuple(
        sorted(((MEMBER, f) for f in facts), key=lambda it: (it[1].ts, it[1].id))
    )
    days = {f.jst_date for _, f in items}
    start = start or (min(days) if days else date(year, 1, 1))
    end = end or (max(days) if days else date(year, 1, 1))
    off_set = frozenset(off)
    period = Period(
        start=start,
        end=end,
        ended=ended,
        off=off_set,
        off_by_rule={},
        days_subscribed=(end - start).days + 1 - len(off_set),
        days_with_messages=len(days),
        messages=len(items),
    )
    table = dict(texts or {})
    return rs.SlideInputs(
        service=SERVICE,
        year=year,
        period=period,
        items=items,
        texts=lambda member_dir, mid: table.get(mid, ""),
        year_text=yt or YearText(),
        photos=tuple(photos),
        paths={MEMBER: PATH},
        birthday=birthday,
        quiet_days=frozenset(quiet),
        nickname_messages=nick,
    )


# --- photo_json / line_json / Reserved ----------------------------------------


def test_photo_json_with_size_and_her_box() -> None:
    faces = FaceInfo(
        count=2,
        main_box=(1.0, 2.0, 3.0, 4.0),
        main_score=0.9,
        main_inside=True,
        her=0.5,
        her_box=(10.0, 20.0, 30.0, 40.0),
    )
    p = pic(5, date(2026, 3, 4), fav=True, faces=faces)
    assert rs.photo_json(inputs(), p) == {
        "message_id": 5,
        "member_path": PATH,
        "media_url": MEDIA + "m/p5.jpg",
        "date": "2026-03-04",
        "w": 1200,
        "h": 800,
        "face": {"x": 10.0, "y": 20.0, "w": 30.0, "h": 40.0},
        "is_her": True,
        "favorited": True,
    }


def test_photo_json_main_box_and_unknown_or_other_identity() -> None:
    unknown = FaceInfo(1, (1.0, 2.0, 3.0, 4.0), 0.9, True, None, None)
    other = FaceInfo(1, (1.0, 2.0, 3.0, 4.0), 0.9, True, 0.1, None)
    a = rs.photo_json(inputs(), pic(1, date(2026, 3, 4), faces=unknown))
    b = rs.photo_json(inputs(), pic(1, date(2026, 3, 4), faces=other))
    assert a["face"] == {"x": 1.0, "y": 2.0, "w": 3.0, "h": 4.0}
    assert a["is_her"] is None
    assert b["is_her"] is False
    none = FaceInfo(0, (0.0, 0.0, 0.0, 0.0), 0.0, False, None, None)
    assert rs.photo_json(inputs(), pic(1, date(2026, 3, 4), faces=none))["face"] is None


def test_photo_json_without_size_or_faces() -> None:
    p = pic(9, date(2026, 7, 1), w=None, h=None)
    assert rs.photo_json(inputs(), p) == pic_json(p)
    assert rs.photo_json(inputs(), p)["w"] is None


def test_line_json() -> None:
    ln = line("%%%、いつもありがとう🌸", date(2026, 2, 3), 12, fav=True)
    assert rs.line_json(inputs(), ln) == {
        "text": "%%%、いつもありがとう🌸",
        "date": "2026-02-03",
        "message_id": 12,
        "member_path": PATH,
        "favorited": True,
    }


def test_reserved_takes_near_duplicates_only() -> None:
    r = rs.Reserved()
    r.take("%%%と一緒に見た夕焼けを忘れないよ🌇")
    assert r.taken("%%%と一緒に見た夕焼けを忘れないね")
    assert not r.taken("明日は雨が降るから傘を持ってね☔")
    r.take("ね！")  # no bigram: equal keys still count
    assert r.taken("ね!!")
    assert not r.taken("よ")


# --- cover ---------------------------------------------------------------------


def test_cover_with_film_in_month_order() -> None:
    inp = inputs()
    c = pic(1, date(2026, 5, 1))
    m3, m1 = pic(2, date(2026, 3, 2)), pic(3, date(2026, 1, 9))
    assert rs.slide_cover(inp, c, {3: m3, 1: m1}) == {
        "photo": pic_json(c),
        "video": None,
        "film": [
            {"month": 1, "photo": pic_json(m1)},
            {"month": 3, "photo": pic_json(m3)},
        ],
    }
    assert rs.slide_cover(inp, None, {}) == {"photo": None, "video": None, "film": []}


# --- first_words ----------------------------------------------------------------


def test_first_words_skips_a_leading_picture() -> None:
    d = date(2026, 1, 2)
    inp = inputs(
        [
            fact(1, d, 7, 5, type_="picture", media="m/a.jpg"),
            fact(2, d, 7, 6),
            fact(3, d, 7, 7),
        ],
        {1: "写真だけ📷", 2: "  \n ", 3: "あけましておめでとう%%%🎍\n今年もよろしくね"},
    )
    assert rs.slide_first_words(inp) == {
        "text": "あけましておめでとう%%%🎍\n今年もよろしくね",
        "date": "2026-01-02",
        "time": "7:07",
        "new_year": True,
    }


def test_first_words_not_new_year_on_jan_4_and_clipped() -> None:
    long = "\n".join(["今日はね、ずっと楽しみにしてた日なんだ🌸"] * 6)
    inp = inputs([fact(1, date(2026, 1, 4), 21, 30)], {1: long})
    out = rs.slide_first_words(inp)
    assert out is not None
    assert out["new_year"] is False
    assert out["time"] == "21:30"
    assert out["text"].endswith("…")
    assert out["text"].count("\n") == 3


def test_first_words_none_for_a_media_only_room() -> None:
    inp = inputs([fact(1, date(2026, 3, 1), type_="picture", media="m/a.jpg")])
    assert rs.slide_first_words(inp) is None


# --- her_day -------------------------------------------------------------------


def test_her_day_full() -> None:
    d1, d2, d3 = date(2026, 3, 2), date(2026, 3, 3), date(2026, 3, 4)
    yt = YearText(
        phrases=[Phrase("おはよう%%%☀️", 40, 8, "おはよう%%%")],
        mata_ashita_days=31,
    )
    facts = [
        fact(1, d1, 8, 10, greet=["ohayo"]),
        fact(2, d1, 9, 0, greet=["ohayo"]),
        fact(3, d1, 21, 0, greet=["oyasumi"]),
        fact(4, d2, 2, 0),  # counts on d1 at 26:00
        fact(5, d2, 9, 0, greet=["ohayo"]),
        fact(6, d2, 22, 30, greet=["oyasumi", "ohayo"]),
        fact(7, d3, 3, 0),  # counts on d2 at 27:00
        fact(8, d3, 3, 30),
    ]
    hours = [0] * 24
    for h in (8, 9, 21, 2, 9, 22, 3, 3):
        hours[h] += 1
    out = rs.slide_her_day(inputs(facts, yt=yt))
    assert out == {
        "hours": hours,
        # 3 and 9 both hold two; 9 comes first in her day (from 05:00)
        "peak_hour": 9,
        # d1: 490 .. 1560, d2: 540 .. 1650 (d3 03:00, 03:30 count on d2)
        "first_median_min": 515,
        "last_median_min": 1605,
        "ohayo_days": 2,
        "oyasumi_days": 2,
        "mata_ashita_days": 31,
        "phrases": [{"text": "おはよう%%%☀️", "count": 40, "hour": 8}],
    }


def test_her_day_without_items() -> None:
    out = rs.slide_her_day(inputs())
    assert out["hours"] == [0] * 24
    assert out["first_median_min"] is None
    assert out["last_median_min"] is None
    assert out["phrases"] == []


# --- year_map -------------------------------------------------------------------


def _map_case(**kw: object) -> rs.SlideInputs:
    texts = {
        1: "はじめまして%%%！🌸",
        2: "今日はたくさん話そうね",
        3: "ねえねえ聞いて🎶",
        4: "今日もありがとう%%%😊",
        5: "まだ起きてる？🌙\n眠れないなぁ\nもう寝るね",
        6: "おやすみ💤",
        7: "誕生日のお祝いありがとう🎂",
        8: "長い手紙を書いたよ✉️",
        9: "日付が変わっちゃった",
    }
    facts = [
        fact(1, date(2026, 3, 1), 10),
        fact(2, date(2026, 3, 15), 12),
        fact(3, date(2026, 3, 15), 13),
        fact(4, date(2026, 3, 15), 14),
        fact(5, date(2026, 4, 2), 3, 10),
        fact(6, date(2026, 4, 20), 1, 0),
        fact(7, date(2026, 4, 8), 20, fav=True),
        fact(8, date(2026, 5, 5), 21),
        fact(9, date(2026, 5, 20), 0, 20),  # 0:20 is not "late"
    ]
    yt = YearText(
        day_best={
            date(2026, 3, 15): line("今日もありがとう%%%😊", date(2026, 3, 15), 4),
            date(2026, 4, 8): line("誕生日のお祝いありがとう🎂", date(2026, 4, 8), 7),
        },
        letter=Letter(
            key=(MEMBER, 8),
            date=date(2026, 5, 5),
            chars=320,
            text="長い手紙を書いたよ✉️",
            highlights=(),
            favorited=False,
            heart=9.0,
            score=12.0,
        ),
    )
    args: dict = {
        "yt": yt,
        "birthday": date(2026, 4, 8),
        "quiet": [date(2026, 2, 10), date(2026, 4, 28), date(2026, 4, 25)],
        "start": date(2026, 3, 1),
        "ended": True,
        "off": [date(2026, 4, 11), date(2026, 4, 10)],
    }
    args.update(kw)
    return inputs(facts, texts, **args)


def test_year_map_full() -> None:
    out = rs.slide_year_map(_map_case(), date(2026, 5, 5))
    assert out == {
        "month_from": 3,
        "month_to": 5,
        "counts": {
            "2026-03-01": 1,
            "2026-03-15": 3,
            "2026-04-02": 1,
            "2026-04-08": 1,
            "2026-04-20": 1,
            "2026-05-05": 1,
            "2026-05-20": 1,
        },
        "quartiles": [1, 1, 1],
        "off": ["2026-04-10", "2026-04-11"],
        "star_days": ["2026-04-08"],
        "pins": [
            {
                "date": "2026-03-15",
                "kind": "top_day",
                "quote": "今日もありがとう%%%😊",
                "n": 3,
            },
            {
                "date": "2026-04-02",
                "kind": "latest",
                "quote": "まだ起きてる？🌙\n眠れないなぁ…",
                "time": "3:10",
            },
            {
                "date": "2026-04-08",
                "kind": "birthday",
                "quote": "誕生日のお祝いありがとう🎂",
            },
            {"date": "2026-04-25", "kind": "quiet", "quote": None},
            {"date": "2026-05-05", "kind": "letter", "quote": None, "chars": 320},
        ],
    }


def test_year_map_quartiles_follow_sorted_daily_counts() -> None:
    days = [date(2026, 6, d) for d in (1, 2, 3, 4)]
    facts = []
    i = 0
    for day, n in zip(days, (1, 5, 1, 2)):
        for k in range(n):
            i += 1
            facts.append(fact(i, day, 10 + k))
    out = rs.slide_year_map(inputs(facts), None)
    assert out["quartiles"] == [1, 2, 5]
    assert rs.slide_year_map(inputs(), None)["quartiles"] == [0, 0, 0]


def test_year_map_one_pin_per_date_and_first_when_few() -> None:
    # birthday on the top day: pinned once as top_day; no letter, nothing late
    d = date(2026, 6, 6)
    facts = [fact(1, date(2026, 6, 1)), fact(2, d), fact(3, d)]
    out = rs.slide_year_map(inputs(facts, birthday=d), None)
    assert out["month_to"] == 12  # not ended
    assert out["month_from"] == 6
    assert out["pins"] == [
        {"date": "2026-06-01", "kind": "first", "quote": None},
        {"date": "2026-06-06", "kind": "top_day", "quote": None, "n": 2},
    ]


def test_year_map_birthday_needs_a_message() -> None:
    facts = [
        fact(1, date(2026, 6, 1)),
        fact(2, date(2026, 6, 1)),
        fact(3, date(2026, 6, 1), 3, 0, type_="picture", media="m/a.jpg"),
    ]  # a late picture without text is not the latest message
    out = rs.slide_year_map(inputs(facts, birthday=date(2026, 6, 9)), None)
    assert [p["kind"] for p in out["pins"]] == ["top_day"]


def _many(n: int) -> list[Fact]:
    start = date(2026, 1, 1)
    return [fact(i + 1, start + timedelta(days=i // 10), 10 + i % 10) for i in range(n)]


def test_year_map_thousandth_from_a_thousand() -> None:
    out = rs.slide_year_map(inputs(_many(1000)), None)
    assert out["pins"] == [
        {"date": "2026-01-01", "kind": "top_day", "quote": None, "n": 10},
        {"date": "2026-04-10", "kind": "thousandth", "quote": None},
    ]
    below = rs.slide_year_map(inputs(_many(999)), None)
    assert [p["kind"] for p in below["pins"]] == ["top_day"]


def test_year_map_no_thousandth_with_four_pins() -> None:
    out = rs.slide_year_map(_map_case(), None)  # four pins without the letter
    assert len(out["pins"]) == 4
    facts = _many(1000)
    base = _map_case()
    inp = inputs(
        facts,
        birthday=date(2026, 2, 1),
        quiet=[date(2026, 3, 3)],
        yt=base.year_text,
    )
    kinds = [p["kind"] for p in rs.slide_year_map(inp, date(2026, 1, 20))["pins"]]
    assert "thousandth" not in kinds
    assert kinds == ["top_day", "letter", "birthday", "quiet"]
