"""The recap's slide builders (``recap_slides``).

Every text here is synthetic Japanese written for these tests; ``%%%`` stands
for the fan's name. The member directory and paths are made up.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone

from structlog.testing import capture_logs

from backend.services.memories import heart
from backend.services.memories import recap_slides as rs
from backend.services.memories import recap_slides_fan as rsf
from backend.services.memories import recap_slides_year as rs_year
from backend.services.memories.facts import Fact
from backend.services.memories.lexicon import GREETING_BITS
from backend.services.memories.recap_period import Period
from backend.services.memories.recap_photos import FaceInfo, Photo, Video
from backend.services.memories.recap_text import (
    Letter,
    Line,
    OnlyName,
    Phrase,
    YearText,
)

JST = timezone(timedelta(hours=9))
SERVICE = "svc-test"
MEMBER = "77 テスト 星子"
PATH = "svc-test/messages/2 テスト/77 テスト 星子"
NO_REF: dict = {"message_id": None, "member_path": None}


def ref(message_id: int) -> dict:
    """The message a shown piece names (``recap_slides_base.ref_json``)."""
    return {"message_id": message_id, "member_path": PATH}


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
        "face": {"x": 0.0083, "y": 0.025, "w": 0.025, "h": 0.05},
        "is_her": True,
        "favorited": True,
    }


def test_photo_json_main_box_and_unknown_or_other_identity() -> None:
    unknown = FaceInfo(1, (1.0, 2.0, 3.0, 4.0), 0.9, True, None, None)
    other = FaceInfo(1, (1.0, 2.0, 3.0, 4.0), 0.9, True, 0.1, None)
    a = rs.photo_json(inputs(), pic(1, date(2026, 3, 4), faces=unknown))
    b = rs.photo_json(inputs(), pic(1, date(2026, 3, 4), faces=other))
    assert a["face"] == {"x": 0.0008, "y": 0.0025, "w": 0.0025, "h": 0.005}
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


def test_a_short_reserved_line_takes_only_an_equal_key() -> None:
    r = rs.Reserved()
    r.take("おはよ☀")  # key of 3 characters
    assert not r.taken("おはよう、今日も一日がんばろうね")  # merely contains it
    assert r.taken("おはよ！！")  # the same key
    r.take("%%%と一緒に見た夕焼けを忘れないよ🌇")
    assert r.taken("一緒に見た夕焼けを忘れないね")  # two long near-duplicates
    # a short tested text is taken only by an equal key
    assert not r.taken("夕焼け")
    r.take_all("夕焼けきれい\nまたね")
    assert not r.taken("またねって言うのが寂しいな")
    assert r.taken("またね〜")


def test_a_short_caption_sentence_does_not_empty_the_months() -> None:
    facts, texts, pool = _gift_case()
    inp = inputs(facts, texts, photos=pool)
    reserved = rs.Reserved()
    shown = rs.slide_for_you(inp, reserved)
    assert shown is not None
    assert any(it["caption"].endswith("またね") for it in shown["items"])
    lines = {
        3: "また明日もここで話そうね🌙",
        4: "明日もまた頑張ろうって思えたよ",
        5: "また会える日を楽しみにしてるね",
        6: "見たね、あの大きな虹🌈",
    }
    yt = YearText(
        month_lines={m: [line(t, date(2026, m, 2), 700 + m)] for m, t in lines.items()}
    )
    out = rs.slide_months(inputs(facts, texts, yt=yt), {}, reserved)
    assert out is not None
    assert [c["line"]["text"] for c in out["cells"] if c["line"]] == list(
        lines.values()
    )


def test_reserved_takes_variants_and_equal_keys_only() -> None:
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
    assert rs.slide_first_words(inp, rs.Reserved()) == {
        "text": "あけましておめでとう%%%🎍\n今年もよろしくね",
        "date": "2026-01-02",
        "time": "07:07",
        "new_year": True,
        "count_from": 1,  # the last of the three: only itself
        **ref(3),
    }


def test_first_words_not_new_year_on_jan_4_and_clipped() -> None:
    long = "\n".join(["今日はね、ずっと楽しみにしてた日なんだ🌸"] * 6)
    inp = inputs([fact(1, date(2026, 1, 4), 21, 30)], {1: long})
    out = rs.slide_first_words(inp, rs.Reserved())
    assert out is not None
    assert out["new_year"] is False
    assert out["time"] == "21:30"
    assert out["text"].endswith("…")
    assert out["text"].count("\n") == 3


def test_first_words_none_for_a_media_only_room() -> None:
    inp = inputs([fact(1, date(2026, 3, 1), type_="picture", media="m/a.jpg")])
    assert rs.slide_first_words(inp, rs.Reserved()) is None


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
        "ohayo_days": None,  # 2 days: below 10
        "oyasumi_days": None,
        "mata_ashita_days": 31,
        "phrases": [{"text": "おはよう%%%☀️", "count": 40, "hour": 8}],
    }


def test_her_day_without_items() -> None:
    out = rs.slide_her_day(inputs())
    assert out["hours"] == [0] * 24
    assert out["first_median_min"] is None
    assert out["last_median_min"] is None
    assert out["phrases"] == []


def test_her_day_starts_at_five_sharp() -> None:
    """04:59:59 JST belongs to the day before; 05:00:00 opens the new day."""
    d1, d2 = date(2026, 3, 2), date(2026, 3, 3)
    late = replace(
        fact(1, d2, 4, 59),
        ts=datetime(2026, 3, 3, 4, 59, 59, tzinfo=JST).astimezone(timezone.utc),
    )
    early = fact(2, d2, 5, 0)
    out = rs.slide_her_day(inputs([late, early]))
    # d1: 04:59 of d2 counts as 28:59 (1739); d2: 05:00 is minute 300.
    # Each day has one message, so first and last medians are both
    # median(300, 1739) = 1019.5, rounded half to even = 1020.
    assert out["first_median_min"] == 1020
    assert out["last_median_min"] == 1020
    # 05:00 counted on the day before would give d1 = [1739, 1740].
    assert rs_year._day_minutes(((MEMBER, late), (MEMBER, early))) == {
        d1: [1739],
        d2: [300],
    }


# --- year_map -------------------------------------------------------------------


def _map_case(**kw: object) -> rs.SlideInputs:
    texts = {
        1: "はじめまして%%%！🌸",
        2: "今日はたくさん話そうね",
        3: "ねえねえ聞いて🎶",
        4: "今日もありがとう%%%😊",
        5: "まだ起きてる？🌙\n眠れないなぁ\nもう寝るね",
        6: "おやすみ💤",
        7: "誕生日を一緒に過ごせて嬉しい🎂",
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
            date(2026, 4, 8): line(
                "誕生日を一緒に過ごせて嬉しい🎂", date(2026, 4, 8), 7
            ),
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
    out = rs.slide_year_map(_map_case(), date(2026, 5, 5), rs.Reserved())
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
                **ref(4),
            },
            {
                "date": "2026-04-02",
                "kind": "latest",
                "quote": "まだ起きてる？🌙 眠れないなぁ…",
                "time": "03:10",
                **ref(5),
            },
            {
                "date": "2026-04-08",
                "kind": "birthday",
                "quote": "誕生日を一緒に過ごせて嬉しい🎂",
                **ref(7),
            },
            {"date": "2026-04-25", "kind": "quiet", "quote": None, **NO_REF},
            {
                "date": "2026-05-05",
                "kind": "letter",
                "quote": None,
                "chars": 11,
                **ref(8),
            },
        ],
    }


def test_year_map_quote_shown_elsewhere_is_dropped() -> None:
    reserved = rs.Reserved()
    reserved.take("今日もありがとう%%%😊")
    out = rs.slide_year_map(_map_case(), None, reserved)
    quotes = {p["kind"]: p["quote"] for p in out["pins"]}
    assert quotes["top_day"] is None
    assert quotes["birthday"] == "誕生日を一緒に過ごせて嬉しい🎂"
    assert reserved.taken("誕生日を一緒に過ごせて嬉しい🎂")
    assert reserved.taken("まだ起きてる？🌙 眠れないなぁ…")


def test_year_map_quartiles_follow_sorted_daily_counts() -> None:
    days = [date(2026, 6, d) for d in (1, 2, 3, 4)]
    facts = []
    i = 0
    for day, n in zip(days, (1, 5, 1, 2)):
        for k in range(n):
            i += 1
            facts.append(fact(i, day, 10 + k))
    out = rs.slide_year_map(inputs(facts), None, rs.Reserved())
    assert out["quartiles"] == [1, 2, 5]
    assert rs.slide_year_map(inputs(), None, rs.Reserved())["quartiles"] == [0, 0, 0]


def test_year_map_one_pin_per_date_and_first_when_few() -> None:
    # birthday on the top day: pinned once as top_day; no letter, nothing late
    d = date(2026, 6, 6)
    facts = [fact(1, date(2026, 6, 1)), fact(2, d), fact(3, d)]
    out = rs.slide_year_map(inputs(facts, birthday=d), None, rs.Reserved())
    assert out["month_to"] == 12  # not ended
    assert out["month_from"] == 6
    assert out["pins"] == [
        {"date": "2026-06-01", "kind": "first", "quote": None, **ref(1)},
        # a day without a best line names no message
        {"date": "2026-06-06", "kind": "top_day", "quote": None, "n": 2, **NO_REF},
    ]


def test_year_map_birthday_needs_a_message() -> None:
    facts = [
        fact(1, date(2026, 6, 1)),
        fact(2, date(2026, 6, 1)),
        fact(3, date(2026, 6, 1), 3, 0, type_="picture", media="m/a.jpg"),
    ]  # a late picture without text is not the latest message
    out = rs.slide_year_map(
        inputs(facts, birthday=date(2026, 6, 9)), None, rs.Reserved()
    )
    assert [p["kind"] for p in out["pins"]] == ["top_day"]


def _many(n: int) -> list[Fact]:
    start = date(2026, 1, 1)
    return [fact(i + 1, start + timedelta(days=i // 10), 10 + i % 10) for i in range(n)]


def test_year_map_thousandth_from_a_thousand() -> None:
    out = rs.slide_year_map(inputs(_many(1000)), None, rs.Reserved())
    assert out["pins"] == [
        {"date": "2026-01-01", "kind": "top_day", "quote": None, "n": 10, **NO_REF},
        # the thousandth message itself, not the day's best line
        {"date": "2026-04-10", "kind": "thousandth", "quote": None, **ref(1000)},
    ]
    below = rs.slide_year_map(inputs(_many(999)), None, rs.Reserved())
    assert [p["kind"] for p in below["pins"]] == ["top_day"]


def test_year_map_no_thousandth_with_four_pins() -> None:
    out = rs.slide_year_map(
        _map_case(), None, rs.Reserved()
    )  # four pins without the letter
    assert len(out["pins"]) == 4
    facts = _many(1000)
    base = _map_case()
    inp = inputs(
        facts,
        birthday=date(2026, 2, 1),
        quiet=[date(2026, 4, 20)],  # a day she was silent too
        yt=base.year_text,
        end=date(2026, 5, 1),
    )
    kinds = [
        p["kind"]
        for p in rs.slide_year_map(inp, date(2026, 1, 20), rs.Reserved())["pins"]
    ]
    assert "thousandth" not in kinds
    assert kinds == ["top_day", "letter", "birthday", "quiet"]


def test_year_map_quiet_pin_only_where_she_was_silent_too() -> None:
    quiet = date(2026, 4, 25)
    silent = rs.slide_year_map(_map_case(), None, rs.Reserved())
    assert {
        "date": "2026-04-25",
        "kind": "quiet",
        "quote": None,
        **NO_REF,
    } in silent["pins"]
    # She posted that day: no quiet pin for her (the next quiet day is pinned).
    posted = _map_case()
    posted = replace(
        posted,
        items=(*posted.items, (MEMBER, fact(20, quiet, 9))),
        quiet_days=frozenset({quiet}),
    )
    kinds = [p["kind"] for p in rs.slide_year_map(posted, None, rs.Reserved())["pins"]]
    assert "quiet" not in kinds
    # The day was not subscribed for her: no quiet pin either.
    off = _map_case(off=[quiet], quiet=[quiet])
    kinds = [p["kind"] for p in rs.slide_year_map(off, None, rs.Reserved())["pins"]]
    assert "quiet" not in kinds
    # The first qualifying day by date is taken.
    later = _map_case(quiet=[date(2026, 3, 15), date(2026, 4, 28), date(2026, 4, 25)])
    pins = rs.slide_year_map(later, None, rs.Reserved())["pins"]
    assert [p["date"] for p in pins if p["kind"] == "quiet"] == ["2026-04-25"]


# --- months ------------------------------------------------------------------------

LONG31 = "楽しかった" * 6 + "！"  # 31 display columns
EXACT30 = "楽しかった" * 6  # 30 display columns


def _months_case() -> tuple[rs.SlideInputs, dict[int, Photo], dict[int, list[Line]]]:
    lines = {
        1: [line("一月も%%%と一緒にいられて嬉しい⛄", date(2026, 1, 8), 11)],
        2: [line("チョコを作ったよ%%%に届けたいな🍫", date(2026, 2, 14), 12)],
        3: [
            line(LONG31, date(2026, 3, 3), 13),
            line(EXACT30, date(2026, 3, 9), 14),
        ],
        4: [line("桜を見たら%%%のこと思い出した🌸", date(2026, 4, 4), 15)],
    }
    photos = {m: pic(100 + m, date(2026, m, 10)) for m in (1, 2, 3, 5, 6)}
    inp = inputs(
        [fact(1, date(2026, 1, 5)), fact(2, date(2026, 7, 20))],
        yt=YearText(month_lines=lines),
        ended=True,
    )
    return inp, photos, lines


def test_months_shown_with_photos_and_lines() -> None:
    inp, photos, lines = _months_case()
    reserved = rs.Reserved()
    out = rs.slide_months(inp, photos, reserved)
    assert out == {
        "cells": [
            {"month": 1, "photo": pic_json(photos[1]), "line": sent_json(lines[1][0])},
            {"month": 2, "photo": pic_json(photos[2]), "line": sent_json(lines[2][0])},
            # the 31-column line is skipped, the 30-column one fits
            {"month": 3, "photo": pic_json(photos[3]), "line": sent_json(lines[3][1])},
            {"month": 4, "photo": None, "line": sent_json(lines[4][0])},
            {"month": 5, "photo": pic_json(photos[5]), "line": None},
            {"month": 6, "photo": pic_json(photos[6]), "line": None},
        ]
    }  # month 7 has neither and is dropped
    assert reserved.taken(lines[2][0].text)


def test_months_replace_a_reserved_line_with_the_next() -> None:
    inp, photos, lines = _months_case()
    lines[1].append(line("雪の日も%%%を想ってた❄️", date(2026, 1, 20), 16))
    reserved = rs.Reserved()
    reserved.take("一月も%%%と一緒にいられて嬉しいね")
    out = rs.slide_months(inp, photos, reserved)
    assert out is not None
    assert out["cells"][0]["line"] == sent_json(lines[1][1])


def test_months_hidden_with_three_cells_or_two_lines() -> None:
    _, photos, lines = _months_case()
    reserved = rs.Reserved()
    inp3 = inputs(
        [fact(1, date(2026, 1, 5)), fact(2, date(2026, 3, 20))],
        yt=YearText(month_lines=lines),
        ended=True,
    )
    two_photos = {m: photos[m] for m in (1, 2)}
    assert rs.slide_months(inp3, two_photos, reserved) is None  # cells 1, 2, 3
    assert not reserved.taken(lines[1][0].text)  # a hidden slide reserves nothing
    two_lines = YearText(month_lines={1: lines[1], 2: lines[2]})
    inp2 = inputs(
        [fact(1, date(2026, 1, 5))], yt=two_lines, ended=True, end=date(2026, 6, 30)
    )
    assert rs.slide_months(inp2, photos, reserved) is None  # five cells, two lines


# --- you --------------------------------------------------------------------------------


# Nine uses of きみ in nine messages: above the floor of five messages.
KIMI_MONTHS = {"きみ": Counter({3: 9})}


def test_you_nickname_mode() -> None:
    n1 = line("%%%ちゃんに会えて嬉しかった🌸", date(2026, 3, 1), 21)
    n2 = line("いつも応援ありがとうね✨", date(2026, 3, 1), 22)  # same day as n1
    n3 = line("明日も一緒にがんばろうね", date(2026, 4, 2), 23)
    c1 = line("%%%ちゃん今日もお疲れさま🍵", date(2026, 5, 3), 24, score=7)
    c2 = line("%%%ちゃん大好きだよ💕", date(2026, 6, 3), 25, tags=("all",))
    yt = YearText(
        notes=[n1, n2, n3],
        candidates=[n1, n2, n3, c1, c2],
        name_forms=Counter({"%%%ちゃん": 20, "%%%": 4}),
        you_sentences=12,
    )
    reserved = rs.Reserved()
    out = rs.slide_you(inputs([fact(1, date(2026, 3, 1))], yt=yt, nick=40), reserved)
    assert out == {
        "mode": "nickname",
        "forms": ["%%%ちゃん"],
        "form_counts": [20],
        "nickname_count": 40,
        "you_sentences": 12,
        "asks": None,
        "only_name": None,
        "bubbles": [
            {
                "text": n1.text,
                "date": "2026-03-01",
                "kind": "form",
                "form": "%%%ちゃん",
                **ref(21),
            },
            {
                "text": n3.text,
                "date": "2026-04-02",
                "kind": "note",
                "form": None,
                **ref(23),
            },
            {
                "text": c1.text,
                "date": "2026-05-03",
                "kind": "form",
                "form": "%%%ちゃん",
                **ref(24),
            },
        ],
    }
    assert reserved.taken(c1.text)


def test_you_skips_reserved_and_needs_two_bubbles() -> None:
    n1 = line("きみに会えて嬉しかった🌸", date(2026, 3, 1), 21)
    n2 = line("きみの笑顔が見たいな😊", date(2026, 3, 8), 22)
    yt = YearText(
        notes=[n1, n2], pronouns=Counter({"きみ": 9}), pronoun_months=KIMI_MONTHS
    )
    reserved = rs.Reserved()
    reserved.take(n2.text)
    assert rs.slide_you(inputs(yt=yt), reserved) is None
    assert not reserved.taken(n1.text)  # a hidden slide reserves nothing
    no_address = YearText(notes=[n1, n2])
    assert rs.slide_you(inputs(yt=no_address), rs.Reserved()) is None


def test_you_needs_a_form_at_the_floor_of_five_messages() -> None:
    # Invented lines. 4 messages with きみ: under the floor, no form, no slide; 5 makes the slide.
    c1 = line("きみの毎日が楽しいものでありますように", date(2026, 8, 1), 31)
    c2 = line("きみに会えてほんとうにうれしかった", date(2026, 9, 1), 32)

    def year(messages: int) -> YearText:
        return YearText(
            candidates=[c1, c2],
            pronouns=Counter({"きみ": messages}),
            pronoun_months={"きみ": Counter({3: messages})},
            you_sentences=30,
        )

    assert rs.slide_you(inputs(yt=year(4)), rs.Reserved()) is None
    assert rs.slide_you(inputs(yt=year(5)), rs.Reserved()) is not None


def test_you_pronoun_mode_folds_kanji_and_retries_at_forty() -> None:
    wide = "君と見た花火がずっと忘れられないくらい綺麗で本当に幸せだった🎆"
    c1 = line(wide, date(2026, 8, 1), 31)
    c2 = line("きみの毎日が楽しいものでありますように", date(2026, 9, 1), 32)
    yt = YearText(
        candidates=[c1, c2],
        pronouns=Counter({"きみ": 9}),
        pronoun_months=KIMI_MONTHS,
        you_sentences=30,
    )
    assert 26 < heart.display_cols(wide) <= 40
    out = rs.slide_you(inputs(yt=yt, nick=2), rs.Reserved())
    assert out is not None
    assert out["mode"] == "pronoun"
    assert out["forms"] == ["きみ"]
    assert "shift_month" not in out
    assert out["bubbles"] == [
        {
            "text": wide,
            "date": "2026-08-01",
            "kind": "form",
            "form": "きみ",
            **ref(31),
        },
        {
            "text": c2.text,
            "date": "2026-09-01",
            "kind": "form",
            "form": "きみ",
            **ref(32),
        },
    ]


KIMI = [
    "きみと散歩するのが楽しみ",
    "料理を作ったらきみに食べてほしい",
    "きみの好きな本を読み始めたよ",
    "映画館できみを思い出した",
    "旅行の写真をきみに見せたい",
]
ANATA = ["あなたと海に行きたいな", "山登りはあなたも好き", "街の灯りがあなたみたい"]


def test_you_two_forms_split_in_proportion() -> None:
    kimi = [line(t, date(2026, 3, 1 + k), 40 + k) for k, t in enumerate(KIMI)]
    anata = [line(t, date(2026, 5, 1 + k), 50 + k) for k, t in enumerate(ANATA)]
    yt = YearText(
        candidates=[*kimi, *anata],
        pronouns=Counter({"きみ": 10, "あなた": 5}),
        pronoun_months={"きみ": Counter({3: 10}), "あなた": Counter({3: 5})},
    )
    out = rs.slide_you(inputs(yt=yt), rs.Reserved())
    assert out is not None
    assert out["mode"] == "two"
    assert out["forms"] == ["きみ", "あなた"]
    assert out["form_counts"] == [10, 5]
    assert Counter(b["form"] for b in out["bubbles"]) == {"きみ": 4, "あなた": 2}
    assert {b["kind"] for b in out["bubbles"]} == {"form"}
    dates = [b["date"] for b in out["bubbles"]]
    assert dates == sorted(dates) and len(set(dates)) == len(dates)


def test_you_shift_keeps_each_form_on_its_side() -> None:
    early = [line(KIMI[k], date(2026, 3, 1 + k), 60 + k) for k in range(2)]
    wrong_kimi = line(KIMI[2], date(2026, 7, 9), 70)
    wrong_anata = line(ANATA[0], date(2026, 4, 9), 71)
    late = [line(ANATA[1 + k], date(2026, 6, 1 + k), 80 + k) for k in range(2)]
    yt = YearText(
        candidates=[wrong_kimi, wrong_anata, *early, *late],
        pronouns=Counter({"きみ": 20, "あなた": 20}),
        pronoun_months={
            "きみ": Counter({3: 10, 4: 5}),
            "あなた": Counter({6: 12, 7: 8}),
        },
    )
    out = rs.slide_you(inputs(yt=yt), rs.Reserved())
    assert out is not None
    assert out["mode"] == "shift"
    assert out["shift_month"] == 6
    assert out["forms"] == ["きみ", "あなた"]
    assert out["form_counts"] == [20, 20]
    assert [(b["form"], b["date"]) for b in out["bubbles"]] == [
        ("きみ", "2026-03-01"),
        ("きみ", "2026-03-02"),
        ("あなた", "2026-06-01"),
        ("あなた", "2026-06-02"),
    ]


QUESTIONS = {
    "eat": [
        "今日は何を食べたの？",
        "お昼ごはん食べた？",
        "夜ご飯はなに？",
        "ランチどこで食べた？",
        "夕飯はもう決まった？",
    ],
    "day": ["今日はどんな一日だった？", "元気にしてる？", "調子はどう？"],
}
QUESTION_DATES = {
    "eat": [date(2026, m, 10) for m in (1, 3, 6, 9, 12)],
    "day": [date(2026, m, 5) for m in (2, 7, 11)],
}


def _asks_yt(total: int, topics: Mapping[str, int]) -> YearText:
    examples = {
        t: [
            line(f"%%%、{q}", d, 200 + 10 * i + k, tags=("you", "ask"))
            for k, (q, d) in enumerate(zip(QUESTIONS[t], QUESTION_DATES[t]))
        ]
        for i, t in enumerate(topics)
    }
    return YearText(
        ask_total=total,
        ask_topics=Counter(topics),
        ask_examples=examples,
        pronouns=Counter({"きみ": 9}),
        pronoun_months=KIMI_MONTHS,
    )


def test_you_asks_spread_over_the_year() -> None:
    out = rs.slide_you(inputs(yt=_asks_yt(12, {"eat": 5, "day": 3})), rs.Reserved())
    assert out is not None
    assert out["asks"] == {
        "n": 12,
        "topics": [{"key": "eat", "n": 5}, {"key": "day", "n": 3}],
    }
    # two each: examples 2 and 4 of five eat questions, 1 and 3 of three day ones
    assert [(b["date"], b["text"], b["kind"]) for b in out["bubbles"]] == [
        ("2026-02-05", "%%%、今日はどんな一日だった？", "ask"),
        ("2026-03-10", "%%%、お昼ごはん食べた？", "ask"),
        ("2026-09-10", "%%%、ランチどこで食べた？", "ask"),
        ("2026-11-05", "%%%、調子はどう？", "ask"),
    ]


def test_you_asks_need_ten_questions_and_pills_two_topics() -> None:
    few = rs.slide_you(inputs(yt=_asks_yt(9, {"eat": 5, "day": 3})), rs.Reserved())
    assert few is None  # no asks and nothing else: below two bubbles
    one = rs.slide_you(inputs(yt=_asks_yt(12, {"eat": 5})), rs.Reserved())
    assert one is not None
    assert one["asks"] == {"n": 12, "topics": []}
    assert [b["date"] for b in one["bubbles"]] == [
        "2026-01-10",
        "2026-03-10",
        "2026-09-10",
        "2026-12-10",
    ]
    short = rs.slide_you(inputs(yt=_asks_yt(12, {"day": 3})), rs.Reserved())
    assert short is not None  # fewer examples than slots: all three
    assert [b["date"] for b in short["bubbles"]] == [
        "2026-02-05",
        "2026-07-05",
        "2026-11-05",
    ]


def test_you_asks_topics_top_four() -> None:
    yt = _asks_yt(20, {"eat": 5, "day": 3})
    yt.ask_topics = Counter({"eat": 5, "day": 3, "doing": 4, "sleep": 3, "watch": 3})
    out = rs.slide_you(inputs(yt=yt), rs.Reserved())
    assert out is not None
    assert out["asks"]["topics"] == [
        {"key": "eat", "n": 5},
        {"key": "doing", "n": 4},
        {"key": "day", "n": 3},
        {"key": "sleep", "n": 3},
    ]


def test_you_asks_retry_at_forty() -> None:
    long_qs = [
        "%%%は今日のお昼ごはんに何を食べたのか教えてほしいな？",
        "%%%の晩ごはんはもう決まったのかな、すごく気になるよ？",
    ]
    examples = [
        line(q, date(2026, 4 + k, 1), 600 + k, tags=("you", "ask"))
        for k, q in enumerate(long_qs)
    ]
    assert all(26 < heart.display_cols(q) <= 40 for q in long_qs)
    yt = YearText(
        ask_total=12,
        ask_topics=Counter({"eat": 4}),
        ask_examples={"eat": examples},
        pronouns=Counter({"きみ": 9}),
        pronoun_months=KIMI_MONTHS,
    )
    out = rs.slide_you(inputs(yt=yt), rs.Reserved())
    assert out is not None
    assert [b["kind"] for b in out["bubbles"]] == ["ask", "ask"]


def test_you_only_name_needs_two() -> None:
    n1 = line("きみに会えて嬉しかった🌸", date(2026, 3, 1), 21)
    n2 = line("きみの笑顔が見たいな😊", date(2026, 3, 8), 22)
    a = OnlyName((MEMBER, 301), date(2026, 2, 2), 22, 0, "%%%〜！")
    b = OnlyName((MEMBER, 302), date(2026, 2, 9), 22, 0, "%%%ちゃーん")
    yt = YearText(
        notes=[n1, n2],
        pronouns=Counter({"きみ": 9}),
        pronoun_months=KIMI_MONTHS,
        only_name=[a],
    )
    out = rs.slide_you(inputs(yt=yt), rs.Reserved())
    assert out is not None and out["only_name"] is None
    yt.only_name.append(b)
    out = rs.slide_you(inputs(yt=yt), rs.Reserved())
    assert out is not None
    assert out["only_name"] == {
        "n": 2,
        "text": "%%%〜！",
        "date": "2026-02-02",
        **ref(301),
    }


# --- reminders ---------------------------------------------------------------------------


def _care_yt() -> tuple[YearText, dict[str, list[Line]]]:
    ex = {
        "umbrella": [
            line("明日は雨だから傘を持ってね☔", date(2026, 6, 1), 401, score=7),
            line("折りたたみ傘を忘れないでね🌂", date(2026, 6, 20), 402, score=6),
        ],
        "water": [line("水分をしっかりとってね💧", date(2026, 7, 1), 403)],
        "warm": [line("暖かくして寝てね🧣", date(2026, 12, 1), 404)],
        "sleep": [line("今日は早く寝てね🌙", date(2026, 9, 1), 405)],
    }
    yt = YearText(
        care_counts=Counter({"umbrella": 5, "water": 4, "warm": 3, "sleep": 3}),
        care_examples=ex,
    )
    return yt, ex


def test_reminders_four_cards() -> None:
    yt, ex = _care_yt()
    reserved = rs.Reserved()
    out = rs.slide_reminders(inputs(yt=yt), reserved)
    assert out == {
        "cards": [
            {
                "topic": "umbrella",
                "n": 5,
                "text": ex["umbrella"][0].text,
                "date": "2026-06-01",
                **ref(401),
            },
            {
                "topic": "water",
                "n": 4,
                "text": ex["water"][0].text,
                "date": "2026-07-01",
                **ref(403),
            },
            {
                "topic": "warm",
                "n": 3,
                "text": ex["warm"][0].text,
                "date": "2026-12-01",
                **ref(404),
            },
            {
                "topic": "sleep",
                "n": 3,
                "text": ex["sleep"][0].text,
                "date": "2026-09-01",
                **ref(405),
            },
        ]
    }
    assert reserved.taken(ex["sleep"][0].text)


def test_reminders_take_the_next_example_or_drop_the_topic() -> None:
    yt, ex = _care_yt()
    reserved = rs.Reserved()
    reserved.take(ex["umbrella"][0].text)
    reserved.take(ex["water"][0].text)
    out = rs.slide_reminders(inputs(yt=yt), reserved)
    assert out is not None
    assert [(c["topic"], c["text"]) for c in out["cards"]] == [
        ("umbrella", ex["umbrella"][1].text),
        ("warm", ex["warm"][0].text),
        ("sleep", ex["sleep"][0].text),
    ]
    under = rs.Reserved()
    for ln in (ex["umbrella"][0], ex["water"][0], ex["warm"][0]):
        under.take(ln.text)
    assert rs.slide_reminders(inputs(yt=yt), under) is None
    assert not under.taken(ex["sleep"][0].text)


def test_reminders_none_below_three_topics() -> None:
    yt, _ = _care_yt()
    yt.care_counts = Counter({"umbrella": 5, "water": 4})
    assert rs.slide_reminders(inputs(yt=yt), rs.Reserved()) is None


# --- for_you -----------------------------------------------------------------------------


def _gift_case() -> tuple[list[Fact], dict[int, str], list[Photo]]:
    def picture(
        i: int,
        day: date,
        hour: int = 12,
        *,
        caption: int | None = None,
        score: int | None = None,
    ) -> Fact:
        return fact(
            i,
            day,
            hour,
            type_="picture",
            media=f"m/g{i}.jpg",
            caption=caption,
            score=score,
        )

    facts = [
        picture(1, date(2026, 3, 5), caption=101),
        picture(2, date(2026, 3, 20), caption=102),
        picture(3, date(2026, 4, 2), 10, caption=103, score=40),
        picture(4, date(2026, 4, 2), 11, caption=104),
        picture(5, date(2026, 5, 9), caption=105),
        picture(6, date(2026, 6, 1)),
        fact(7, date(2026, 6, 2), type_="picture", media=None, caption=107),
        fact(8, date(2026, 6, 3), caption=108),  # not a picture
        picture(9, date(2026, 7, 1), caption=109),
        picture(10, date(2026, 8, 1), caption=110),
    ]
    texts = {
        101: "%%%にだけ見せちゃう📸",
        102: "%%%に送るね🌸",
        103: "%%%に送るね🌷\n\n\nまたね",
        104: "%%%に送るね🌷\n\n\nまたね",  # same day, same caption: counted once
        105: "いつか%%%に見せたいな",  # hedged
        107: "%%%へのプレゼントだよ🎁",  # no media file
        108: "%%%へのプレゼントだよ🎁",
        109: "%%%へのプレゼントだよ🎁",
        110: "%%%に送るね🍀",
    }
    pool = [pic(1, date(2026, 3, 5), score=40), pic(2, date(2026, 3, 20), score=400)]
    pool = [replace(p, media_file=f"m/g{p.key[1]}.jpg") for p in pool]
    return facts, texts, pool


def test_for_you_strong_first_one_per_month() -> None:
    facts, texts, pool = _gift_case()
    out = rs.slide_for_you(inputs(facts, texts, photos=pool), rs.Reserved())
    # pictures 3 and 9 are not in the pool: built from their facts, without size
    g3 = Photo(
        (MEMBER, 3), date(2026, 4, 2), facts[2].ts, "m/g3.jpg", False, 40, None, None
    )
    g9 = Photo(
        (MEMBER, 9), date(2026, 7, 1), facts[8].ts, "m/g9.jpg", False, 0, None, None
    )
    # ranked: 1 (strong), 9 (strong), 2 (medium, March taken), 3 (medium) -> cap
    assert out == {
        "items": [
            {
                "photo": pic_json(pool[0]),
                "caption": "%%%にだけ見せちゃう📸",
                "date": "2026-03-05",
            },
            {
                "photo": pic_json(g3),
                "caption": "%%%に送るね🌷\nまたね",
                "date": "2026-04-02",
            },
            {
                "photo": pic_json(g9),
                "caption": "%%%へのプレゼントだよ🎁",
                "date": "2026-07-01",
            },
        ],
        "total": 5,
    }


def test_for_you_needs_two() -> None:
    facts, texts, pool = _gift_case()
    assert (
        rs.slide_for_you(inputs(facts[:2], texts, photos=pool), rs.Reserved()) is None
    )


# --- voice ---------------------------------------------------------------------------------


def voice(i: int, day: date, hour: int, seconds: float, *, fav: bool = False) -> Fact:
    return fact(
        i, day, hour, type_="voice", media=f"m/v{i}.m4a", duration=seconds, fav=fav
    )


def test_voice_star_pick_beats_the_longest() -> None:
    facts = [
        voice(1, date(2026, 2, 1), 22, 60),
        voice(2, date(2026, 3, 1), 23, 90),
        voice(3, date(2026, 4, 1), 1, 50, fav=True),
        voice(4, date(2026, 5, 1), 12, 60, fav=True),
        voice(5, date(2026, 6, 1), 12, 60),
        fact(6, date(2026, 6, 2), 23, type_="voice", duration=900),  # no media file
    ]
    assert rs.slide_voice(inputs(facts)) == {
        "count": 5,
        "minutes": 5,  # 320 seconds
        "night_count": 3,
        "longest": {"date": "2026-03-01", "time": "23:00", "seconds": 90},
        "pick": {
            "message_id": 4,
            "member_path": PATH,
            "media_url": MEDIA + "m/v4.m4a",
            "date": "2026-05-01",
            "time": "12:00",
            "seconds": 60,
            "why": "star",
        },
    }


def test_voice_longest_pick_and_night_hidden_under_three() -> None:
    facts = [voice(i, date(2026, 2, i), 22 if i < 3 else 12, 61) for i in range(1, 6)]
    out = rs.slide_voice(inputs(facts))
    assert out is not None
    assert out["night_count"] is None  # two at night: below three
    assert out["pick"]["why"] == "longest"
    assert out["pick"]["message_id"] == 1  # equal lengths: the earliest


def test_voice_minutes_round_half_up() -> None:
    a = [voice(i, date(2026, 2, i), 12, 102) for i in range(1, 6)]  # 510 s
    b = [voice(i, date(2026, 2, i), 12, 114) for i in range(1, 6)]  # 570 s
    out_a, out_b = rs.slide_voice(inputs(a)), rs.slide_voice(inputs(b))
    assert out_a is not None and out_a["minutes"] == 9
    assert out_b is not None and out_b["minutes"] == 10


def test_voice_thresholds() -> None:
    four = [voice(i, date(2026, 2, i), 12, 120) for i in range(1, 5)]
    assert rs.slide_voice(inputs(four)) is None
    short = [voice(i, date(2026, 2, i), 12, 48) for i in range(1, 6)]  # 4 minutes
    assert rs.slide_voice(inputs(short)) is None


# --- letter ---------------------------------------------------------------------------------


def _letter(text: str, day: date, *, fav: bool = True) -> Letter:
    return Letter(
        key=(MEMBER, 900),
        date=day,
        chars=len(text),
        text=text,
        highlights=((0, 6),),
        favorited=fav,
        heart=12.0,
        score=20.0,
    )


LETTER_TEXT = "%%%へ。\n\nいつも本当にありがとう🌸\n\nこれからもよろしくね"


def test_letter_mode_with_a_nearby_photo_that_is_not_the_hero() -> None:
    d = date(2026, 5, 15)
    hero = pic(1, d, score=400)
    near = pic(2, date(2026, 5, 20), score=100)
    better_far = pic(3, date(2026, 6, 1), score=400)  # 17 days away
    weak_near = pic(4, date(2026, 5, 6), score=50)
    yt = YearText(letter=_letter(LETTER_TEXT, d))
    inp = inputs(yt=yt, photos=[hero, near, better_far, weak_near])
    out = rs.slide_letter(inp, rs.Reserved(), hero, {5: hero}, better_far)
    assert out == {
        "mode": "letter",
        "text": LETTER_TEXT,
        "date": "2026-05-15",
        "chars": 24,  # typed characters; the placeholder and breaks count 0
        "highlights": [[0, 6]],
        "favorited": True,
        "photo": pic_json(near),
        **ref(900),
    }


def test_letter_photo_falls_back_to_month_then_cover() -> None:
    d = date(2026, 5, 15)
    hero = pic(1, d)
    month = pic(5, date(2026, 5, 30))  # 15 days away
    cover = pic(6, date(2026, 1, 1))
    inp = inputs(yt=YearText(letter=_letter(LETTER_TEXT, d)), photos=[hero])
    a = rs.slide_letter(inp, rs.Reserved(), hero, {5: month}, cover)
    b = rs.slide_letter(inp, rs.Reserved(), hero, {}, cover)
    c = rs.slide_letter(inp, rs.Reserved(), hero, {}, None)
    assert a is not None and a["photo"] == pic_json(month)
    assert b is not None and b["photo"] == pic_json(cover)
    assert c is not None and c["photo"] is None
    # never the hero: a month best that is the hero falls to the cover, a hero
    # cover to nothing
    d_ = rs.slide_letter(inp, rs.Reserved(), hero, {5: hero}, cover)
    e_ = rs.slide_letter(inp, rs.Reserved(), hero, {5: hero}, hero)
    assert d_ is not None and d_["photo"] == pic_json(cover)
    assert e_ is not None and e_["photo"] is None


def test_letter_photo_prefers_a_face_then_nearness() -> None:
    d = date(2026, 5, 15)
    face = FaceInfo(1, (0.0, 0.0, 300.0, 300.0), 0.9, True, None, None)
    no_face = FaceInfo(0, (0.0, 0.0, 0.0, 0.0), 0.0, False, None, None)
    best_plain = pic(1, date(2026, 5, 15), score=400, faces=no_face)
    with_face = pic(2, date(2026, 5, 24), score=0, faces=face)
    yt = YearText(letter=_letter(LETTER_TEXT, d))
    out = rs.slide_letter(
        inputs(yt=yt, photos=[best_plain, with_face]), rs.Reserved(), None, {}, None
    )
    assert out is not None and out["photo"]["message_id"] == 2
    # without faces: base + nearness; a nearer photo beats a slightly better one
    same_day = pic(3, d, score=100)  # 0.25 + 3
    far = pic(4, date(2026, 5, 25), score=300)  # 0.75 + 1
    out = rs.slide_letter(
        inputs(yt=yt, photos=[same_day, far]), rs.Reserved(), None, {}, None
    )
    assert out is not None and out["photo"]["message_id"] == 3


def test_letter_drops_a_highlight_shown_elsewhere() -> None:
    text = "%%%へ。\n\n" + THE_LINE.text + "\n\nまたあした会おうね"
    a = text.index(THE_LINE.text)
    b = text.index("またあした")
    spans = ((a, a + len(THE_LINE.text)), (b, len(text)))
    letter = replace(_letter(text, date(2026, 9, 1)), highlights=spans)
    reserved = rs.Reserved()
    reserved.take(THE_LINE.text)
    out = rs.slide_letter(inputs(yt=YearText(letter=letter)), reserved, None, {}, None)
    assert out is not None
    assert out["text"] == text  # the letter itself is shown whole
    # UTF-16 units: the 🌸 of the first sentence (outside the BMP) shifts it
    assert out["highlights"] == [[b + 1, len(text) + 1]]


def test_letter_is_shortened_to_the_limit() -> None:
    para = "今日は朝からずっと%%%のことを考えていました" * 8
    text = "\n\n".join(["%%%へ🌸", para, para, para, para, "またね"])
    assert heart.display_cols(text) > rs.LETTER_LIMIT_COLS
    yt = YearText(letter=_letter(text, date(2026, 5, 15)))
    out = rs.slide_letter(inputs(yt=yt), rs.Reserved(), None, {}, None)
    assert out is not None
    assert "（中略）" in out["text"]
    assert heart.display_cols(out["text"]) <= rs.LETTER_LIMIT_COLS
    assert out["chars"] == len(text.replace("%%%", "").replace("\n", ""))
    assert "（中略）" not in text  # counted on the whole letter, not the shown text
    assert out["highlights"] == [[0, 7]]  # "%%%へ🌸" and the break: 🌸 is two units


def test_letter_notes_mode_three_lines_from_different_days() -> None:
    a = line("%%%の毎日が笑顔でありますように✨", date(2026, 3, 1), 1, score=9)
    b = line("いつも隣にいてくれてありがとう、きみ", date(2026, 3, 1), 2, score=8)
    c = line("%%%" * 10 + "大好き", date(2026, 4, 2), 3, score=8)  # 43 cols
    d = line("ずっときみの味方でいるから安心してね", date(2026, 5, 3), 4, score=7)
    e = line("%%%と過ごす時間が宝物です", date(2026, 6, 4), 5, score=7)
    f = line("これからもあなたと一緒に歩いていこうね", date(2026, 7, 5), 6, score=6)
    g = line("%%%に届けたい景色がたくさんある", date(2026, 8, 6), 7, score=6)
    assert heart.display_cols(c.text) > 40
    reserved = rs.Reserved()
    reserved.take(e.text)
    yt = YearText(notes=[a, b, c, d, e, f, g])
    out = rs.slide_letter(inputs(yt=yt), reserved, None, {}, None)
    assert out == {
        "mode": "notes",
        "notes": [
            {"text": a.text, "date": "2026-03-01", **ref(1)},
            {"text": d.text, "date": "2026-05-03", **ref(4)},
            {"text": f.text, "date": "2026-07-05", **ref(6)},
        ],
    }
    assert reserved.taken(f.text)
    assert not reserved.taken(g.text)


def test_letter_notes_need_two() -> None:
    a = line("%%%の毎日が笑顔でありますように✨", date(2026, 3, 1), 1)
    yt = YearText(notes=[a])
    reserved = rs.Reserved()
    assert rs.slide_letter(inputs(yt=yt), reserved, None, {}, None) is None
    assert not reserved.taken(a.text)


# --- stars ---------------------------------------------------------------------------------


def test_stars_tiles_photos_first_then_texts() -> None:
    d1, d2 = date(2026, 3, 1), date(2026, 4, 1)
    facts = [
        fact(1, d1, 9, type_="picture", media="m/p1.jpg", fav=True),
        fact(2, d1, 10, type_="picture", media="m/p2.jpg", fav=True),
        fact(3, d2, 9, type_="picture", media="m/p3.jpg", fav=True),
        fact(4, d2, 11, fav=True),
        fact(5, d2, 12, fav=True),
        fact(6, d2, 13, type_="voice", media="m/v6.m4a", fav=True),
        fact(7, d2, 14),  # not starred
    ]
    long = "\n".join(["ね、聞いて🎵", "今日のライブ最高だった", "ありがとう", "またね"])
    texts = {4: "★をつけてくれてうれしい💕", 5: long}
    pool = [
        pic(1, d1, score=400, fav=True, hour=9),
        pic(2, d1, score=100, fav=True, hour=10),
        pic(3, d2, score=200, fav=True, hour=9),
    ]
    out = rs.slide_stars(inputs(facts, texts, photos=pool), rs.Reserved())
    assert out == {
        "total": 6,
        "by_type": {"picture": 3, "text": 2, "voice": 1},
        "photos": [pic_json(pool[0]), pic_json(pool[1]), pic_json(pool[2])],
        "texts": [
            {"text": "★をつけてくれてうれしい💕", "date": "2026-04-01", **ref(4)},
            {
                "text": "ね、聞いて🎵\n今日のライブ最高だった\nありがとう…",
                "date": "2026-04-01",
                **ref(5),
            },
        ],
    }


def test_stars_cap_at_six_one_per_day_first() -> None:
    days = [date(2026, 3, 1 + k) for k in range(5)]
    facts = [
        fact(k + 1, d, 9, type_="picture", media=f"m/p{k + 1}.jpg", fav=True)
        for k, d in enumerate(days)
    ]
    facts += [
        fact(10, days[0], 10, type_="picture", media="m/p10.jpg", fav=True, score=400),
        fact(11, days[0], 11, type_="picture", media="m/p11.jpg", fav=True, score=399),
        fact(12, days[1], 12, fav=True),
    ]
    out = rs.slide_stars(inputs(facts, {12: "ありがとう🌟"}), rs.Reserved())
    assert out is not None
    assert out["total"] == 8
    # five days first (p10 is the best of day 1), then p11; no room for the text
    assert [p["message_id"] for p in out["photos"]] == [10, 11, 2, 3, 4, 5]
    assert out["texts"] == []


def test_stars_skip_a_text_shown_elsewhere() -> None:
    facts = [fact(i, date(2026, 3, i), fav=True) for i in range(1, 6)]
    texts = {
        1: THE_LINE.text,
        2: "雨の日も楽しかった☔",
        3: "新しい靴を買ったよ👟",
        4: "おいしいケーキ🍰",
        5: "またあしたね🌙",
    }
    reserved = rs.Reserved()
    reserved.take(THE_LINE.text)
    out = rs.slide_stars(inputs(facts, texts), reserved)
    assert out is not None
    assert out["total"] == 5 and out["by_type"] == {"text": 5}
    assert [t["text"] for t in out["texts"]] == [texts[i] for i in (2, 3, 4, 5)]
    assert reserved.taken(texts[3])


def test_stars_hidden_below_five_or_three_tiles() -> None:
    four = [fact(i, date(2026, 3, i), fav=True) for i in range(1, 5)]
    texts = {i: f"メッセージ{i}🌸" for i in range(1, 6)}
    assert rs.slide_stars(inputs(four, texts), rs.Reserved()) is None
    voices = [voice(i, date(2026, 3, i), 12, 30, fav=True) for i in range(1, 6)]
    assert rs.slide_stars(inputs(voices), rs.Reserved()) is None


# --- sentence ---------------------------------------------------------------------------------

THE_LINE = line("%%%に出会えて本当によかったと思う🌸", date(2026, 5, 5), 500, score=8)
PHRASE = Phrase("おやすみ%%%🌙", 30, 23, "おやすみ%%%")


def test_sentence_mode() -> None:
    hero = pic(1, date(2026, 5, 5))
    inp = inputs(yt=YearText(sentences=[THE_LINE]))
    assert rs.slide_sentence(inp, rs.the_sentence(inp, rs.Reserved()), hero) == {
        "mode": "sentence",
        "sentence": sent_json(THE_LINE),
        "photo": pic_json(hero),
        "chosen_by_fan": False,
    }
    assert rs.slide_sentence(inp, rs.the_sentence(inp, rs.Reserved()), None) is None


def test_sentence_phrase_mode_below_six() -> None:
    weak = replace(THE_LINE, score=5.5)
    hero = pic(1, date(2026, 5, 5))
    inp = inputs(
        yt=YearText(sentences=[weak], top_phrase=PHRASE, phrase_ranking=[PHRASE])
    )
    assert rs.slide_sentence(inp, rs.the_sentence(inp, rs.Reserved()), hero) == {
        "mode": "phrase",
        "sentence": {
            "text": "おやすみ%%%🌙",
            "date": None,
            "message_id": None,
            "member_path": None,
            "favorited": False,
        },
        "phrase_count": 30,
        "photo": pic_json(hero),
        "chosen_by_fan": False,
    }
    no_pick = inputs(yt=YearText(sentences=[weak]))
    assert (
        rs.slide_sentence(no_pick, rs.the_sentence(no_pick, rs.Reserved()), hero)
        is None
    )


# --- poster ---------------------------------------------------------------------------------


POSTER_BUILT = {
    "sentence": {"mode": "sentence"},
    "voice": None,
    "her_day": None,
    "year_map": {"month_from": 1, "month_to": 12, "pins": []},
}


def test_poster_weekly_sentences_and_photos_hero_first() -> None:
    facts = [
        fact(1, date(2026, 1, 1)),
        fact(2, date(2026, 1, 7)),
        fact(3, date(2026, 1, 8)),
        fact(4, date(2026, 12, 31)),
    ]
    alt = line("きみの笑顔が見たいな😊", date(2026, 6, 6), 501, score=7)
    hero = pic(1, date(2026, 5, 5), score=10)
    pool = [pic(2, date(2026, 5, 6), score=400), hero, pic(3, date(2026, 5, 6))]
    inp = inputs(facts, yt=YearText(sentences=[THE_LINE, alt]), photos=pool)
    out = rs.poster_block(
        inp,
        rs.the_sentence(inp, rs.Reserved()),
        hero,
        THE_LINE.date,
        built=POSTER_BUILT,
        months={5: hero},
    )
    assert out is not None
    assert out["sentences"] == [sent_json(THE_LINE), sent_json(alt)]
    assert out["photos"] == [pic_json(hero), pic_json(pool[0])]  # one per date
    assert len(out["weekly"]) == 53
    assert out["weekly"][0] == 2 and out["weekly"][1] == 1 and out["weekly"][52] == 1
    assert sum(out["weekly"]) == len(facts)
    assert out["styles"] == ["sentence", "year_map"]


def test_poster_phrase_first_and_the_styles_without_sentence_or_photo() -> None:
    weak = replace(THE_LINE, score=5.5)
    hero = pic(1, date(2026, 5, 5))
    inp = inputs(
        yt=YearText(sentences=[weak], top_phrase=PHRASE, phrase_ranking=[PHRASE]),
        photos=[hero],
    )
    out = rs.poster_block(
        inp,
        rs.the_sentence(inp, rs.Reserved()),
        hero,
        None,
        built=POSTER_BUILT,
        months={5: hero},
    )
    assert out is not None
    assert [s["text"] for s in out["sentences"]] == [PHRASE.text, weak.text]
    no_pick = rs.poster_block(
        inputs(photos=[hero]), None, hero, None, built=POSTER_BUILT, months={}
    )
    assert no_pick is not None and no_pick["styles"] == ["year_map"]
    no_photo = inputs(yt=YearText(sentences=[THE_LINE]))
    pick = rs.the_sentence(no_photo, rs.Reserved())
    shown = rs.poster_block(
        no_photo,
        pick,
        None,
        THE_LINE.date,
        built={**POSTER_BUILT, "sentence": None},
        months={},
    )
    assert shown is not None and shown["photos"] == [] and shown["sentences"] == []


# --- build_slides: composition and one line, one place -----------------------------------


FULL_LETTER = "%%%へ。\n\n" + THE_LINE.text + "\n\nまたあした会おうね"
FULL_SPANS = (
    (
        FULL_LETTER.index(THE_LINE.text),
        FULL_LETTER.index(THE_LINE.text) + len(THE_LINE.text),
    ),
    (FULL_LETTER.index("またあした"), len(FULL_LETTER)),
)


def _full_case() -> rs.SlideInputs:
    n_a = line("%%%の毎日が笑顔でありますように✨", date(2026, 3, 3), 501, score=9)
    n_b = line("いつも隣にいてくれてありがとう、きみ", date(2026, 4, 4), 502, score=8)
    n_c = line("%%%がいるから明日もがんばれる", date(2026, 6, 6), 503, score=8)
    n_d = line("ずっときみの味方でいるから安心してね", date(2026, 7, 7), 504, score=7)
    n_e = line("%%%と過ごす時間が宝物です", date(2026, 8, 8), 505, score=7)
    n_g = line("%%%に届けたい景色がたくさんある", date(2026, 10, 10), 507, score=6)
    # the best note repeats the sentence; a month line repeats a note
    notes = [replace(THE_LINE, key=(MEMBER, 510)), n_a, n_b, n_c, n_d, n_e, n_g]
    month_lines = {
        3: [
            replace(n_a, key=(MEMBER, 511)),
            line("三月の風が気持ちよかった🌸", date(2026, 3, 9), 512),
        ],
        4: [line("桜並木を歩いてきたよ", date(2026, 4, 9), 513)],
        5: [line("新しい衣装が届いたの👗", date(2026, 5, 9), 514)],
        6: [line("雨の音を聴きながら眠った☔", date(2026, 6, 9), 515)],
    }
    care = {
        "umbrella": [line("明日は雨だから傘を持ってね☔", date(2026, 6, 1), 520)],
        "water": [line("水分をしっかりとってね💧", date(2026, 7, 1), 521)],
        "warm": [line("暖かくして寝てね🧣", date(2026, 11, 1), 522)],
    }
    yt = YearText(
        you_sentences=40,
        sentences=[THE_LINE],
        notes=notes,
        candidates=[THE_LINE, *notes[1:]],
        month_lines=month_lines,
        name_forms=Counter({"%%%": 30}),
        care_counts=Counter({"umbrella": 4, "water": 4, "warm": 3}),
        care_examples=care,
        letter=replace(_letter(FULL_LETTER, date(2026, 9, 1)), highlights=FULL_SPANS),
        day_best={THE_LINE.date: THE_LINE},
    )
    facts = [fact(1, date(2026, 3, 1), 8)]
    facts += [fact(500, THE_LINE.date, 12, fav=True), fact(551, THE_LINE.date, 13)]
    facts += [voice(10 + k, date(2026, 3 + k, 2), 21, 70) for k in range(5)]
    facts += [
        fact(
            20 + k,
            date(2026, 3 + k, 3),
            9,
            type_="picture",
            media=f"m/p{20 + k}.jpg",
            fav=True,
        )
        for k in range(4)
    ]
    facts += [fact(30, date(2026, 11, 3), 22, fav=True)]
    texts = {
        1: "今年もよろしくね🌸",
        30: "★をつけてくれて嬉しい🌟",
        500: THE_LINE.text,
        551: "今日はいい日だった",
    }
    photos = [pic(20 + k, date(2026, 3 + k, 3), fav=True, hour=9) for k in range(4)]
    photos.append(pic(40, date(2026, 5, 5), fav=True))
    return inputs(facts, texts, yt=yt, photos=photos, nick=40, ended=False)


def _her_texts(slides: list[dict]) -> dict[str, set[str]]:
    """Every line of hers shown, with the slides that show it."""
    seen: dict[str, set[str]] = {}

    def add(text: str, key: str) -> None:
        seen.setdefault(heart.sig_key(text), set()).add(key)

    for s in slides:
        data = s["data"]
        if s["key"] == "first_words":
            add(data["text"], "first_words")
        if s["key"] == "for_you":
            for it in data["items"]:
                add(it["caption"], "for_you")
        if s["key"] == "you":
            for b in data["bubbles"]:
                add(b["text"], "you")
        if s["key"] == "months":
            for c in data["cells"]:
                if c["line"]:
                    add(c["line"]["text"], "months")
        if s["key"] == "reminders":
            for c in data["cards"]:
                add(c["text"], "reminders")
        if s["key"] == "letter" and data["mode"] == "notes":
            for n in data["notes"]:
                add(n["text"], "letter")
        if s["key"] == "letter" and data["mode"] == "letter":
            for a, b in data["highlights"]:
                add(data["text"][a:b], "letter")
        if s["key"] == "year_map":
            for p in data["pins"]:
                if p["quote"]:
                    add(p["quote"], "year_map")
        if s["key"] == "stars":
            for t in data["texts"]:
                add(t["text"], "stars")
        if s["key"] == "sentence":
            add(data["sentence"]["text"], "sentence")
    return seen


def test_build_slides_order_and_one_line_one_place() -> None:
    slides, poster = rs.build_slides(_full_case())
    keys = [s["key"] for s in slides]
    assert keys == [
        "cover",
        "first_words",
        "her_day",
        "year_map",
        "months",
        "you",
        "reminders",
        "voice",
        "letter",
        "stars",
        "sentence",
    ]
    assert keys == [k for k in rs.SLIDE_KEYS if k in keys]
    shown = _her_texts(slides)
    assert all(len(where) == 1 for where in shown.values()), shown
    assert shown[heart.sig_key(THE_LINE.text)] == {"sentence"}
    by_key = {s["key"]: s["data"] for s in slides}
    assert THE_LINE.text not in [b["text"] for b in by_key["you"]["bubbles"]]
    month_texts = [c["line"]["text"] for c in by_key["months"]["cells"] if c["line"]]
    assert month_texts[0] == "三月の風が気持ちよかった🌸"  # the note's twin is skipped
    assert by_key["sentence"]["photo"]["message_id"] == 40  # on the sentence's day
    assert any(p["kind"] == "letter" for p in by_key["year_map"]["pins"])
    top = next(p for p in by_key["year_map"]["pins"] if p["kind"] == "top_day")
    assert (top["date"], top["kind"], top["quote"]) == ("2026-05-05", "top_day", None)
    assert [t["text"] for t in by_key["stars"]["texts"]] == ["★をつけてくれて嬉しい🌟"]
    assert by_key["stars"]["total"] == 6
    a, b = FULL_SPANS[1]  # after THE_LINE's 🌸: one UTF-16 unit later
    assert by_key["letter"]["highlights"] == [[a + 1, b + 1]]
    assert poster is not None
    assert poster["photos"][0]["message_id"] == 40


def test_build_slides_floor() -> None:
    facts = [fact(1, date(2026, 3, 1), type_="picture", media="m/a.jpg")]
    with capture_logs() as logs:
        assert rs.build_slides(inputs(facts)) == ([], None)
    assert {"event": "recap.slide_floor", "count": 2, "log_level": "info"} in logs


def test_logs_never_carry_her_text_names_or_paths() -> None:
    inp = _full_case()
    asks = _asks_yt(12, {"eat": 5, "day": 3})
    with capture_logs() as logs:
        rs.build_slides(inp)
        rs.slide_you(inputs(yt=asks), rs.Reserved())
    yt = inp.year_text
    texts = [ln.text for ln in yt.notes] + [THE_LINE.text, FULL_LETTER, MEMBER, PATH]
    texts += [ln.text for lines in yt.month_lines.values() for ln in lines]
    texts += [ln.text for lines in yt.care_examples.values() for ln in lines]
    texts += [ln.text for lines in asks.ask_examples.values() for ln in lines]
    texts += ["今年もよろしくね🌸", "★をつけてくれて嬉しい🌟", "今日はいい日だった"]
    assert logs
    for event in logs:
        for value in event.values():
            for t in texts:
                assert t not in str(value)


# --- §5.4: first words and gift captions are shown and reserve ---------------------


def _with_text(inp: rs.SlideInputs, mid: int, text: str) -> rs.SlideInputs:
    table = {k: inp.texts(MEMBER, k) for k in (1, 30, 500, 551)}
    table[mid] = text
    return replace(inp, texts=lambda member_dir, i: table.get(i, ""))


def test_first_words_reserves_its_text_and_each_sentence() -> None:
    d = date(2026, 1, 2)
    text = "あけましておめでとう%%%🎍\n今年も一緒にたくさん笑おうね🌸"
    reserved = rs.Reserved()
    reserved.take(text)  # already reserved: still shown, unchanged
    out = rs.slide_first_words(inputs([fact(1, d, 7, 7)], {1: text}), reserved)
    assert out is not None and out["text"] == text
    fresh = rs.Reserved()
    rs.slide_first_words(inputs([fact(1, d, 7, 7)], {1: text}), fresh)
    assert fresh.taken("今年も一緒にたくさん笑おうね🌸")
    assert fresh.taken("あけましておめでとう%%%🎍")


def test_first_words_twin_month_line_gives_way() -> None:
    inp = _with_text(_full_case(), 1, "三月の風が気持ちよかった🌸")
    slides, _ = rs.build_slides(inp)
    by_key = {s["key"]: s["data"] for s in slides}
    assert by_key["first_words"]["text"] == "三月の風が気持ちよかった🌸"
    march = next(c for c in by_key["months"]["cells"] if c["month"] == 3)
    assert march["line"] is None and march["photo"] is not None
    shown = _her_texts(slides)
    assert all(len(where) == 1 for where in shown.values()), shown


def test_first_words_twin_bubble_note_and_pin_give_way() -> None:
    n_a = "%%%の毎日が笑顔でありますように✨"
    inp = _with_text(_full_case(), 1, n_a)
    slides, _ = rs.build_slides(inp)
    by_key = {s["key"]: s["data"] for s in slides}
    assert n_a not in [b["text"] for b in by_key["you"]["bubbles"]]
    assert len(by_key["you"]["bubbles"]) >= 2
    shown = _her_texts(slides)
    assert shown[heart.sig_key(n_a)] == {"first_words"}
    assert all(len(where) == 1 for where in shown.values()), shown
    # a note: the notes take the next ones
    d = date(2026, 1, 2)
    notes = [
        line(n_a, date(2026, 3, 3), 501, score=9),
        line("いつも隣にいてくれてありがとう、きみ", date(2026, 4, 4), 502),
        line("%%%と過ごす時間が宝物です", date(2026, 8, 8), 505),
    ]
    reserved = rs.Reserved()
    rs.slide_first_words(inputs([fact(1, d)], {1: n_a}), reserved)
    out = rs.slide_letter(inputs(yt=YearText(notes=notes)), reserved, None, {}, None)
    assert out is not None
    assert [n["text"] for n in out["notes"]] == [ln.text for ln in notes[1:]]
    # a pin quote: the top day's best line
    yt = replace(inp.year_text, sentences=[])
    first = "%%%に出会えて本当によかったと思う🌸"
    slides, _ = rs.build_slides(replace(_with_text(inp, 1, first), year_text=yt))
    top = next(
        p
        for s in slides
        if s["key"] == "year_map"
        for p in s["data"]["pins"]
        if p["kind"] == "top_day"
    )
    assert top["quote"] is None


ALT = line("きみの笑顔が見たいな😊", date(2026, 6, 6), 506, score=7)
PHRASE_2 = Phrase("今日もおつかれさま🍵", 12, 21, "今日もおつかれさま")


def _closing(slides: list[dict]) -> str:
    return next(s for s in slides if s["key"] == "sentence")["data"]["sentence"]["text"]


def test_first_words_equal_to_the_top_sentence_move_the_closing_line() -> None:
    inp = _with_text(_full_case(), 1, THE_LINE.text)
    yt = replace(inp.year_text, sentences=[THE_LINE, ALT])
    with capture_logs() as logs:
        slides, poster = rs.build_slides(replace(inp, year_text=yt))
    by_key = {s["key"]: s["data"] for s in slides}
    assert by_key["first_words"]["text"] == THE_LINE.text  # a fact is kept
    assert _closing(slides) == ALT.text
    assert poster is not None
    assert [x["text"] for x in poster["sentences"]] == [ALT.text, THE_LINE.text]
    drops = _events(logs, "recap.reserved_drop")
    assert ("sentence", "sentence", 500) in [
        (e["slide"], e["item"], e["message_id"]) for e in drops
    ]


def _phrase_case(first: str, ranking: list[Phrase]) -> rs.SlideInputs:
    inp = _with_text(_full_case(), 1, first)
    yt = replace(
        inp.year_text,
        sentences=[replace(THE_LINE, score=5.5)],
        top_phrase=ranking[0],
        phrase_ranking=ranking,
        phrases=list(ranking),
    )
    return replace(inp, year_text=yt)


def test_first_words_equal_to_the_top_phrase_close_on_the_next_phrase() -> None:
    slides, _ = rs.build_slides(_phrase_case(PHRASE.text, [PHRASE, PHRASE_2]))
    by_key = {s["key"]: s["data"] for s in slides}
    assert by_key["first_words"]["text"] == PHRASE.text
    assert by_key["sentence"]["mode"] == "phrase"
    assert _closing(slides) == PHRASE_2.text
    assert by_key["sentence"]["phrase_count"] == PHRASE_2.count


def test_the_only_phrase_still_closes_when_first_words_show_it() -> None:
    with capture_logs() as logs:
        slides, _ = rs.build_slides(_phrase_case(PHRASE.text, [PHRASE]))
    assert _closing(slides) == PHRASE.text
    assert [
        e["rule"] for e in _events(logs, "recap.select") if e["slide"] == "sentence"
    ] == ["phrase_repeat", "phrase"]


def test_the_sentence_is_none_without_a_sentence_or_a_phrase() -> None:
    inp = inputs(yt=YearText(sentences=[replace(ALT, score=5)]))
    assert rs.the_sentence(inp, rs.Reserved()) is None  # scores too low


def test_a_gift_caption_equal_to_the_best_sentence_keeps_the_gift() -> None:
    facts, texts, pool = _gift_case()
    best = line(texts[109], date(2026, 7, 1), 109, score=9)
    inp = inputs(facts, texts, yt=YearText(sentences=[best, ALT]), photos=pool)
    reserved = rs.Reserved()
    gifts = rs.slide_for_you(inp, reserved)
    assert gifts is not None
    assert best.text in [it["caption"] for it in gifts["items"]]
    pick = rs.the_sentence(inp, reserved)
    assert pick is not None and pick.text == ALT.text


def test_a_gift_whose_caption_is_the_first_words_gives_way_in_its_month() -> None:
    facts, texts, pool = _gift_case()
    texts[102] = "特別に%%%へ届けるね💐"
    inp = inputs(facts, texts, photos=pool)
    reserved = rs.Reserved()
    reserved.take_all("%%%にだけ見せちゃう📸")  # her first words
    with capture_logs() as logs:
        out = rs.slide_for_you(inp, reserved)
    assert out is not None
    march = [it for it in out["items"] if it["date"].startswith("2026-03")]
    assert [it["caption"] for it in march] == ["特別に%%%へ届けるね💐"]
    assert out["total"] == rs.slide_for_you(inp, rs.Reserved())["total"]
    [drop] = _events(logs, "recap.reserved_drop")
    assert (drop["slide"], drop["item"], drop["message_id"]) == (
        "for_you",
        "caption",
        1,
    )


def test_shown_gift_captions_reserve_and_later_slides_give_way() -> None:
    facts, texts, pool = _gift_case()
    texts[102] = "特別に%%%へ届けるね💐"  # medium; March goes to picture 1
    inp = inputs(facts, texts, photos=pool)
    fresh = rs.Reserved()
    rs.slide_for_you(inp, fresh)
    assert fresh.taken("%%%へのプレゼントだよ🎁")
    assert fresh.taken("またね！")  # each sentence of a shown caption (same key)
    assert not fresh.taken("また明日もここで話そうね🌙")  # short: exact key only
    assert not fresh.taken("特別に%%%へ届けるね💐")  # never shown: not reserved
    # a month line equal to a shown caption gives way to the next one
    yt = YearText(
        month_lines={
            m: [
                line("%%%へのプレゼントだよ🎁", date(2026, m, 1), 600 + m),
                line(other, date(2026, m, 2), 700 + m),
            ]
            for m, other in (
                (3, "桜並木を歩いてきたよ🌸"),
                (4, "新しい衣装が届いたの👗"),
                (5, "雨の音を聴きながら眠った☔"),
                (6, "海辺で貝殻を拾ったよ🐚"),
            )
        }
    )
    months = rs.slide_months(inputs(facts, texts, yt=yt), {}, fresh)
    assert months is not None
    assert all("プレゼント" not in c["line"]["text"] for c in months["cells"])
    # nothing is reserved when the slide is not shown
    none = rs.Reserved()
    assert rs.slide_for_you(inputs(facts[:2], texts, photos=pool), none) is None
    assert not none.taken("%%%にだけ見せちゃう📸")


def test_phrase_mode_keeps_the_phrase_on_her_day_too() -> None:
    inp = _full_case()
    weak = replace(THE_LINE, score=5.5)
    yt = replace(
        inp.year_text,
        sentences=[weak],
        top_phrase=PHRASE,
        phrase_ranking=[PHRASE],
        phrases=[PHRASE],
    )
    slides, _ = rs.build_slides(replace(inp, year_text=yt))
    by_key = {s["key"]: s["data"] for s in slides}
    assert by_key["sentence"]["sentence"]["text"] == PHRASE.text
    assert [p["text"] for p in by_key["her_day"]["phrases"]] == [PHRASE.text]


# --- §9 contract details -------------------------------------------------------------


def test_letter_highlights_are_utf16_units_sorted_and_chars_skip_the_name() -> None:
    first = "%%%へ🌸 今日は🎀たくさん話せて嬉しかった"
    second = "%%%に出会えて本当によかった💐"
    text = first + "\n\n" + "春の思い出🌷🌷" + "\n\n" + second
    a = text.index(second)
    spans = ((a, a + len(second)), (3, 4))  # out of order on purpose
    letter = replace(_letter(text, date(2026, 9, 1)), highlights=spans)
    out = rs.slide_letter(
        inputs(yt=YearText(letter=letter)), rs.Reserved(), None, {}, None
    )
    assert out is not None
    raw = out["text"].encode("utf-16-le")
    got = [raw[2 * x : 2 * y].decode("utf-16-le") for x, y in out["highlights"]]
    assert got == ["へ", second]
    assert out["chars"] == len(text) - 6 - 5  # two names, four breaks, a space
    full_width = replace(letter, text=text.replace("%%%", "％％％"))
    out = rs.slide_letter(
        inputs(yt=YearText(letter=full_width)), rs.Reserved(), None, {}, None
    )
    assert out is not None and out["chars"] == len(text) - 6 - 5


def test_first_words_count_from_is_inclusive_of_the_population() -> None:
    d = date(2026, 3, 1)
    facts = [
        fact(1, d, 8, type_="picture", media="m/a.jpg"),
        fact(2, d, 9),
        fact(3, d, 10),
        fact(4, date(2026, 3, 2), 9),
    ]
    inp = inputs(facts, {2: "おはよう%%%☀️", 3: "いい天気🌞"})
    out = rs.slide_first_words(inp, rs.Reserved())
    assert out is not None and out["count_from"] == 3
    assert inp.period.messages == 4


def test_her_day_greetings_from_their_thresholds() -> None:
    days = [date(2026, 3, 1) + timedelta(days=k) for k in range(10)]
    facts = [fact(k + 1, d, 8, greet=["ohayo", "oyasumi"]) for k, d in enumerate(days)]
    out = rs.slide_her_day(inputs(facts, yt=YearText(mata_ashita_days=29)))
    assert (out["ohayo_days"], out["oyasumi_days"]) == (10, 10)
    assert out["mata_ashita_days"] is None
    out = rs.slide_her_day(inputs(facts[:9], yt=YearText(mata_ashita_days=30)))
    assert (out["ohayo_days"], out["oyasumi_days"]) == (None, None)
    assert out["mata_ashita_days"] == 30


def test_you_ask_bubbles_carry_no_form() -> None:
    qs = [
        line(t, date(2026, 2, 1 + k), 900 + k, tags=("you", "ask"))
        for k, t in enumerate(
            ["%%%は今日なに食べた？", "%%%はお昼なに食べた？", "%%%は夜ご飯なに？"]
        )
    ]
    yt = YearText(
        ask_total=12,
        ask_topics=Counter({"eat": 3}),
        ask_examples={"eat": qs},
        name_forms=Counter({"%%%": 30}),
        you_sentences=30,
    )
    out = rs.slide_you(inputs(yt=yt, nick=30), rs.Reserved())
    assert out is not None
    assert {(b["kind"], b["form"]) for b in out["bubbles"]} == {("ask", None)}


# --- breadcrumbs for decisions (owner rule: every decision leaves a trace) ---------


def _events(logs: list[dict], name: str) -> list[dict]:
    return [e for e in logs if e["event"] == name]


def test_reserved_drops_leave_a_breadcrumb() -> None:
    with capture_logs() as logs:
        slides, _ = rs.build_slides(_full_case())
    drops = _events(logs, "recap.reserved_drop")
    kinds = {(e["slide"], e["item"]) for e in drops}
    # the top day's quote and the first letter highlight repeat THE_LINE
    assert ("year_map", "top_day") in kinds
    assert ("letter", "highlight") in kinds
    assert all(
        set(e) <= {"event", "log_level", "slide", "item", "message_id"} for e in drops
    )
    reserved = rs.Reserved()
    reserved.take("★をつけてくれて嬉しい🌟")
    with capture_logs() as logs:
        rs.slide_stars(_full_case(), reserved)
    [star] = _events(logs, "recap.reserved_drop")
    assert (star["slide"], star["item"], star["message_id"]) == ("stars", "text", 30)


def test_the_address_mode_is_logged() -> None:
    early = [line(KIMI[k], date(2026, 3, 1 + k), 60 + k) for k in range(2)]
    late = [line(ANATA[1 + k], date(2026, 6, 1 + k), 80 + k) for k in range(2)]
    yt = YearText(
        candidates=[*early, *late],
        pronouns=Counter({"きみ": 20, "あなた": 20}),
        pronoun_months={
            "きみ": Counter({3: 10, 4: 5}),
            "あなた": Counter({6: 12, 7: 8}),
        },
    )
    with capture_logs() as logs:
        rs.slide_you(inputs(yt=yt), rs.Reserved())
    [crumb] = _events(logs, "recap.address")
    assert (crumb["mode"], crumb["forms"], crumb["shift_month"]) == ("shift", 2, 6)


def test_the_letter_photo_rule_is_logged() -> None:
    d = date(2026, 5, 15)
    face = FaceInfo(1, (0.0, 0.0, 300.0, 300.0), 0.9, True, None, None)
    yt = YearText(letter=_letter(LETTER_TEXT, d))
    cases = [
        ([pic(2, d, faces=face)], {}, None, "near_face"),
        ([pic(2, d)], {}, None, "near"),
        ([], {5: pic(5, date(2026, 5, 30))}, None, "month_best"),
        ([], {}, pic(6, date(2026, 1, 1)), "cover"),
        ([], {}, None, "none"),
    ]
    for photos, months, cover, rule in cases:
        with capture_logs() as logs:
            rs.slide_letter(
                inputs(yt=yt, photos=photos), rs.Reserved(), None, months, cover
            )
        [crumb] = _events(logs, "recap.select")[-1:]
        assert (crumb["slide"], crumb["rule"]) == ("letter_photo", rule)


def test_a_cover_without_a_photo_and_placeholder_scores_are_not_logged() -> None:
    with capture_logs() as logs:
        rs.slide_cover(inputs(), None, {})
        rs.slide_cover(inputs(), pic(1, date(2026, 3, 1)), {})
    crumbs = _events(logs, "recap.select")
    assert [(e["slide"], e["rule"]) for e in crumbs] == [
        ("cover", "no_photo"),
        ("cover_video", "none"),
        ("cover", "cover"),
        ("cover_video", "none"),
    ]
    assert all("score" not in e for e in crumbs)


def test_the_name_only_example_is_not_one_shown_already() -> None:
    n1 = line("きみに会えて嬉しかった🌸", date(2026, 3, 1), 21)
    n2 = line("きみの笑顔が見たいな😊", date(2026, 3, 8), 22)
    a = OnlyName((MEMBER, 301), date(2026, 2, 2), 22, 0, "%%%〜！")
    b = OnlyName((MEMBER, 302), date(2026, 2, 9), 22, 0, "%%%ちゃーん")
    yt = YearText(
        notes=[n1, n2],
        pronouns=Counter({"きみ": 9}),
        pronoun_months=KIMI_MONTHS,
        only_name=[a, b],
    )
    reserved = rs.Reserved()
    reserved.take_all("%%%〜！")  # her first words
    with capture_logs() as logs:
        out = rs.slide_you(inputs(yt=yt), reserved)
    assert out is not None
    assert out["only_name"] == {
        "n": 2,
        "text": "%%%ちゃーん",
        "date": "2026-02-09",
        **ref(302),
    }
    drops = [
        (e["slide"], e["item"], e["message_id"])
        for e in _events(logs, "recap.reserved_drop")
    ]
    assert drops == [("you", "only_name", 301)]
    both = rs.Reserved()  # every name-only message is shown already
    both.take("%%%〜！")
    both.take("%%%ちゃーん")
    out = rs.slide_you(inputs(yt=yt), both)
    assert out is not None
    assert out["only_name"] == {"n": 2, "text": None, "date": None, **NO_REF}


def test_a_month_whose_first_four_lines_are_shown_keeps_its_fifth() -> None:
    from backend.services.memories import recap_text as rt
    from backend.tests.test_memories_recap_text import TO_YOU, tm

    msgs = [tm(i, "2026-05-01", t) for i, t in enumerate(TO_YOU[:6])]
    msgs += [
        tm(100 + m, f"2026-{m:02d}-02", t)
        for m, t in zip((3, 4, 6), TO_YOU[8:11], strict=True)
    ]
    yt = rt.analyse_year(msgs)
    yt.month_lines = {  # into this module's room
        m: [replace(ln, key=(MEMBER, ln.key[1])) for ln in lines]
        for m, lines in yt.month_lines.items()
    }
    assert len(yt.month_lines[5]) >= 5
    reserved = rs.Reserved()
    for ln in yt.month_lines[5][:4]:
        reserved.take(ln.text)  # shown by earlier slides
    out = rs.slide_months(inputs(yt=yt), {}, reserved)
    assert out is not None
    may = next(c for c in out["cells"] if c["month"] == 5)
    assert may["line"] is not None
    assert may["line"]["text"] == yt.month_lines[5][4].text


def test_own_chars_counts_what_she_typed() -> None:
    from backend.services.memories.recap_slides_base import own_chars

    assert own_chars("待ってるね…") == 6  # an ellipsis is one character
    assert own_chars("%%%へ\n\nまたね") == 4  # no name, no line breaks
    assert own_chars("％％％ さん\u3000元気？\tうん") == 7  # no spaces or tabs
    assert own_chars("ｱｲｳ🌸") == 4  # no NFKC expansion either


def _rules(logs: list[dict]) -> list[str]:
    return [
        e["rule"] for e in _events(logs, "recap.select") if e["slide"] == "sentence"
    ]


def test_a_shown_sentence_closes_rather_than_nothing() -> None:
    reserved = rs.Reserved()
    reserved.take(THE_LINE.text)  # her first words
    inp = inputs(yt=YearText(sentences=[THE_LINE, replace(ALT, score=5)]))
    with capture_logs() as logs:
        pick = rs.the_sentence(inp, reserved)
    assert pick is not None and pick.mode == "sentence" and pick.line == THE_LINE
    assert _rules(logs) == ["sentence_repeat"]


def test_a_free_phrase_beats_a_shown_sentence() -> None:
    reserved = rs.Reserved()
    reserved.take(THE_LINE.text)
    yt = YearText(sentences=[THE_LINE], top_phrase=PHRASE, phrase_ranking=[PHRASE])
    pick = rs.the_sentence(inputs(yt=yt), reserved)
    assert pick is not None and pick.mode == "phrase" and pick.text == PHRASE.text


def test_a_shown_sentence_beats_a_shown_phrase() -> None:
    reserved = rs.Reserved()
    reserved.take(THE_LINE.text)
    reserved.take(PHRASE.text)
    yt = YearText(sentences=[THE_LINE], top_phrase=PHRASE, phrase_ranking=[PHRASE])
    with capture_logs() as logs:
        pick = rs.the_sentence(inputs(yt=yt), reserved)
    assert pick is not None and pick.mode == "sentence" and pick.line == THE_LINE
    assert _rules(logs) == ["sentence_repeat"]


# --- §5.4: a line is a repeat when most of *it* was shown ---------------------------


def test_a_gift_caption_holding_a_stock_sentence_of_her_first_words_is_kept() -> None:
    facts, texts, pool = _gift_case()
    texts[101] = "%%%にだけ見せちゃう浴衣姿だよ📸 今年もよろしくね"
    inp = inputs([facts[0], facts[2]], texts, photos=pool)  # two gifts: Mar, Apr
    reserved = rs.Reserved()
    reserved.take_all("あけましておめでとう🎍\n今年もよろしくね")  # her first words
    out = rs.slide_for_you(inp, reserved)
    assert out is not None  # both gifts kept, so the slide is shown
    assert [it["caption"] for it in out["items"]] == [
        texts[101],
        "%%%に送るね🌷\nまたね",
    ]


def test_the_best_sentence_closes_although_her_first_words_hold_its_stock_word() -> (
    None
):
    best = line(
        "今年もよろしくね、%%%に出会えて本当によかったと思う🌸",
        date(2026, 5, 5),
        500,
        score=9,
    )
    second = line(
        "おつかれさま、%%%がいるから明日もがんばれるよ", date(2026, 6, 6), 501, score=8
    )
    third = line(
        "ありがとう、%%%と過ごす時間が私の宝物です", date(2026, 7, 7), 502, score=7
    )
    reserved = rs.Reserved()
    reserved.take_all(
        "今年もよろしくね！おつかれさま！ありがとう！"
    )  # three stock sentences
    pick = rs.the_sentence(
        inputs(yt=YearText(sentences=[best, second, third])), reserved
    )
    assert pick is not None and pick.line == best


def test_short_first_words_do_not_take_a_longer_line_ending_the_same() -> None:
    r = rs.Reserved()
    r.take_all("いつもありがとう")  # a key of 8 characters
    assert not r.taken("%%%が応援してくれるから頑張れる、いつもありがとう")


def test_identical_variant_and_fragment_lines_are_still_taken() -> None:
    r = rs.Reserved()
    r.take("%%%と一緒に見た夕焼けを忘れないよ🌇")
    assert r.taken("%%%と一緒に見た夕焼けを忘れないよ🌇")  # identical
    assert r.taken("%%%と一緒に見た夕焼けを忘れないね")  # a variant
    assert r.taken("一緒に見た夕焼け")  # a shorter fragment, both keys >= 6


def test_a_bare_name_sentence_in_first_words_keeps_the_name_only_example() -> None:
    n1 = line("きみに会えて嬉しかった🌸", date(2026, 3, 1), 21)
    n2 = line("きみの笑顔が見たいな😊", date(2026, 3, 8), 22)
    a = OnlyName((MEMBER, 301), date(2026, 2, 2), 22, 0, "%%%〜！")
    b = OnlyName((MEMBER, 302), date(2026, 2, 9), 22, 0, "%%%ー！")
    yt = YearText(
        notes=[n1, n2],
        pronouns=Counter({"きみ": 9}),
        pronoun_months=KIMI_MONTHS,
        only_name=[a, b],
    )
    reserved = rs.Reserved()
    reserved.take_all("%%%！\nあけましておめでとう🎍")  # the name is one sentence
    out = rs.slide_you(inputs(yt=yt), reserved)
    assert out is not None
    assert out["only_name"] == {
        "n": 2,
        "text": "%%%〜！",
        "date": "2026-02-02",
        **ref(301),
    }
    whole = rs.Reserved()
    whole.take_all("%%%〜！！")  # first words that are nothing but the name
    out = rs.slide_you(inputs(yt=yt), whole)
    assert out is not None
    assert out["only_name"] == {"n": 2, "text": None, "date": None, **NO_REF}


def test_a_month_without_a_line_says_why() -> None:
    inp, photos, lines = _months_case()
    lines[5] = [line(LONG31, date(2026, 5, 3), 17)]  # too wide
    lines[6] = [
        line("桜を見たら%%%のこと思い出したよ🌸", date(2026, 6, 4), 18),  # month 4's
        line(LONG31, date(2026, 6, 5), 19),
    ]
    reserved = rs.Reserved()
    reserved.take("チョコを作ったよ%%%に届けたいな🍫")  # shown earlier
    with capture_logs() as logs:
        rs.slide_months(inp, photos, reserved)
    crumbs = [
        {k: e[k] for k in ("month", "candidates", "too_wide", "taken")}
        for e in _events(logs, "recap.month_line")
    ]
    assert crumbs == [
        {"month": 2, "candidates": 1, "too_wide": 0, "taken": 1},
        {"month": 5, "candidates": 1, "too_wide": 1, "taken": 0},
        {"month": 6, "candidates": 2, "too_wide": 1, "taken": 1},
        {"month": 7, "candidates": 0, "too_wide": 0, "taken": 0},
    ]
    assert all(
        set(e) <= {"event", "log_level", "month", "candidates", "too_wide", "taken"}
        for e in _events(logs, "recap.month_line")
    )


# --- §5.4: a text of several lines that holds a shown line whole is a repeat -------


def _stars_with(first: str, reserved: rs.Reserved) -> list[str]:
    facts = [fact(i, date(2026, 3, i), fav=True) for i in range(1, 6)]
    texts = {
        1: first,
        2: "雨の日も楽しかった☔",
        3: "新しい靴を買ったよ👟",
        4: "おいしいケーキ🍰",
        5: "またあしたね🌙",
    }
    out = rs.slide_stars(inputs(facts, texts), reserved)
    assert out is not None
    return [t["text"] for t in out["texts"]]


def test_a_star_tile_holding_the_sentence_of_the_year_is_dropped() -> None:
    reserved = rs.Reserved()
    reserved.take(THE_LINE.text)  # the closing line
    text = "今日は朝から撮影でした📷\n" + THE_LINE.text + "\nまた明日ね、おやすみなさい"
    with capture_logs() as logs:
        shown = _stars_with(text, reserved)
    assert all(THE_LINE.text not in t for t in shown)
    assert ("stars", "text", 1) in [
        (e["slide"], e["item"], e["message_id"])
        for e in _events(logs, "recap.reserved_drop")
    ]


def test_a_long_starred_first_message_is_not_shown_twice() -> None:
    rest = [
        "冬休みは家族で温泉に行ってきたよ",
        "雪景色がとってもきれいだったなぁ",
        "新しい振り付けを覚えるのに必死です",
        "春になったらお花見にも行きたいな",
        "最近はパン作りにはまっているの",
        "次のイベントで会えるのを楽しみにしてる",
        "風邪をひかないように暖かくしてね",
        "今日も一日おつかれさまでした",
    ]
    text = "あけましておめでとう🎍\n今年も%%%とたくさんお話ししたいな\n" + "\n".join(
        rest
    )
    facts = [fact(i, date(2026, 1, i), fav=True) for i in range(1, 6)]
    texts = {
        1: text,
        2: "雨の日も楽しかった☔",
        3: "新しい靴を買ったよ👟",
        4: "おいしいケーキ🍰",
        5: "またあしたね🌙",
    }
    inp = inputs(facts, texts)
    reserved = rs.Reserved()
    assert rs.slide_first_words(inp, reserved) is not None
    out = rs.slide_stars(inp, reserved)
    assert out is not None
    assert all("今年も%%%とたくさん" not in t["text"] for t in out["texts"])


def test_a_late_night_quote_holding_a_shown_line_is_dropped() -> None:
    late = "まだ起きてる？今日は朝からずっとダンスの練習をしていたよ🌙\n眠れない夜だね"
    inp = _map_case()
    inp = replace(
        inp,
        texts=lambda member_dir, i: late
        if i == 5
        else _map_case().texts(member_dir, i),
    )
    reserved = rs.Reserved()
    reserved.take("眠れない夜だね")  # a picked line shown earlier
    out = rs.slide_year_map(inp, None, reserved)
    assert out is not None
    latest = next(p for p in out["pins"] if p["kind"] == "latest")
    assert latest["quote"] is None
    fresh = rs.slide_year_map(inp, None, rs.Reserved())
    assert fresh is not None
    assert next(p for p in fresh["pins"] if p["kind"] == "latest")["quote"]


def test_a_star_tile_holding_a_stock_sentence_of_her_first_words_still_shows() -> None:
    reserved = rs.Reserved()
    reserved.take_all("あけましておめでとう🎍\n今年もよろしくお願いします")
    text = "ライブに来てくれてありがとう🎤\n今年もよろしくお願いします\nまたね"
    assert _stars_with(text, reserved)[0] == text


# --- a habit is a count, not a picked line ---------------------------------------


def _stars_in_phrase_mode(star: str) -> tuple[str, list[str]]:
    inp = _with_text(_phrase_case("今年もよろしくね🎍", [PHRASE_2]), 30, star)
    slides, _ = rs.build_slides(inp)
    by_key = {s["key"]: s["data"] for s in slides}
    return _closing(slides), [t["text"] for t in by_key["stars"]["texts"]]


def test_a_star_text_ending_with_her_habit_phrase_still_shows() -> None:
    star = "ライブに来てくれて本当にありがとう\n今日もおつかれさま🍵"
    closing, texts = _stars_in_phrase_mode(star)
    assert closing == PHRASE_2.text  # phrase mode
    assert texts == [star]


def test_a_star_text_that_is_only_her_habit_phrase_is_a_repeat() -> None:
    closing, texts = _stars_in_phrase_mode("今日もおつかれさま🍵！")
    assert closing == PHRASE_2.text
    assert texts == []


def test_letter_notes_leave_out_lines_whose_only_you_is_kun() -> None:
    kun = line("君の笑顔が見たいな🌸", date(2026, 3, 1), 1, score=9)
    a = line("きみの笑顔が一番好き🌷", date(2026, 4, 2), 2, score=8)
    both = line("君ときみの歌を聴いてね🎧", date(2026, 5, 3), 3, score=7)
    quoted = line("「きみと夏」を聴いてね🎧", date(2026, 6, 4), 4, score=7)
    b = line("あなたの毎日が楽しくありますように", date(2026, 7, 5), 5, score=6)
    reserved = rs.Reserved()
    with capture_logs() as logs:
        out = rs.slide_letter(
            inputs(yt=YearText(notes=[kun, a, both, quoted, b])),
            reserved,
            None,
            {},
            None,
        )
    assert out is not None
    assert [n["text"] for n in out["notes"]] == [a.text, both.text, b.text]
    dropped = [e for e in logs if e["event"] == "recap.note_skipped"]
    assert [(e["reason"], e["message_id"]) for e in dropped] == [
        ("note_kun_only", 1),
        ("note_no_you", 4),
    ]
    assert not reserved.taken(kun.text)


def test_letter_notes_of_kun_only_lines_are_too_few() -> None:
    notes = [
        line("君の笑顔が見たいな🌸", date(2026, 3, 1), 1),
        line("君に届けたい歌があるの🎤", date(2026, 4, 2), 2),
        line("君がいるから頑張れる💪", date(2026, 5, 3), 3),
    ]
    with capture_logs() as logs:
        out = rs.slide_letter(
            inputs(yt=YearText(notes=notes)), rs.Reserved(), None, {}, None
        )
    assert out is None
    assert {
        "event": "recap.slide_skipped",
        "slide": "letter",
        "reason": "too_few_notes",
        "log_level": "info",
    } in logs


def test_a_bubble_form_is_found_with_the_pronoun_patterns() -> None:
    from backend.services.memories import recap_slides_fan as fan

    forms = ["きみ", "あなた"]
    # Invented lines: きみ inside another word, or 君 after a name, is no form.
    assert fan._form_of("最近この曲が好きみたい", forms) is None
    assert fan._form_of("山田君と話したよ", forms) is None
    assert fan._form_of("がんばるきみを見てるよ", forms) == "きみ"
    assert fan._form_of("そんな君に会いたい", forms) == "きみ"
    assert fan._form_of("あなたに会いたい", forms) == "あなた"
    assert fan._form_of("%%%さん、おはよう", ["%%%さん"]) == "%%%さん"


def test_photo_json_face_needs_a_size_and_follows_the_mode() -> None:
    raw = FaceInfo(
        1, (10.0, 20.0, 30.0, 40.0), 0.9, True, 0.5, None, her_min=0.60, her_sure=None
    )
    j = rs.photo_json(inputs(), pic(5, date(2026, 3, 4), w=None, h=None, faces=raw))
    assert j["face"] is None and j["is_her"] is False


def test_cover_plays_the_best_video() -> None:
    v = Video(
        (MEMBER, 70),
        date(2026, 5, 1),
        datetime(2026, 5, 1, 3, tzinfo=timezone.utc),
        "m/v70.mp4",
        0.62,
        1.5,
        6.0,
        (0.4, 0.3),
    )
    low = replace(v, key=(MEMBER, 71), score=0.2)
    inp = replace(inputs(), videos=(v, low))
    with capture_logs() as logs:
        data = rs.slide_cover(inp, None, {})
    assert data["video"] == {
        "media_url": MEDIA + "m/v70.mp4",
        "start": 1.5,
        "end": 6.0,
        "focus": {"x": 0.4, "y": 0.3},
        **ref(70),
    }
    assert {
        "event": "recap.select",
        "slide": "cover_video",
        "rule": "video",
        "score": 0.62,
        "message_id": 70,
        "log_level": "info",
    } in logs
    only_low = replace(inputs(), videos=(low,))
    with capture_logs() as logs:
        assert rs.slide_cover(only_low, None, {})["video"] is None
    assert any(
        e["slide"] == "cover_video" and e["rule"] == "none"
        for e in logs
        if e["event"] == "recap.select"
    )


def test_cover_video_numbers_are_rounded_like_the_face_box() -> None:
    v = Video(
        (MEMBER, 72),
        date(2026, 6, 1),
        datetime(2026, 6, 1, 3, tzinfo=timezone.utc),
        "m/動画72🎬.mp4",
        0.5,
        0.1 + 0.2,
        2.123456789,
        (1 / 3, 2 / 3),
    )
    data = rs.slide_cover(replace(inputs(), videos=(v,)), None, {})
    assert data["video"]["start"] == 0.3 and data["video"]["end"] == 2.1235
    assert data["video"]["focus"] == {"x": 0.3333, "y": 0.6667}


def test_letter_photo_skips_a_dim_neighbour() -> None:
    dark = pic(
        1,
        date(2026, 9, 15),
        faces=FaceInfo(
            0, (0.0, 0.0, 0.0, 0.0), 0.0, False, None, None, luma_mean=8.0, luma_std=3.0
        ),
    )
    ok = pic(2, date(2026, 9, 20))
    photo_, rule = rsf.letter_photo(
        inputs(photos=[dark, ok]), date(2026, 9, 15), None, {}, None
    )
    assert photo_ == ok and rule == "near"


def test_photo_json_face_is_clipped_to_the_picture() -> None:
    def face_of(box: tuple[float, float, float, float]):
        fi = FaceInfo(1, box, 0.9, True, None, None)
        return rs.photo_json(
            inputs(), pic(1, date(2026, 3, 4), w=1000, h=500, faces=fi)
        )["face"]

    assert face_of((-100.0, 0.0, 300.0, 100.0)) == {
        "x": 0.0,
        "y": 0.0,
        "w": 0.2,
        "h": 0.2,
    }
    assert face_of((900.0, 0.0, 300.0, 100.0)) == {
        "x": 0.9,
        "y": 0.0,
        "w": 0.1,
        "h": 0.2,
    }
    assert face_of((0.0, -50.0, 100.0, 100.0)) == {
        "x": 0.0,
        "y": 0.0,
        "w": 0.1,
        "h": 0.1,
    }
    assert face_of((0.0, 450.0, 100.0, 200.0)) == {
        "x": 0.0,
        "y": 0.9,
        "w": 0.1,
        "h": 0.1,
    }
    assert face_of((1000.0, 0.0, 50.0, 50.0)) is None  # wholly outside
    assert face_of((-80.0, 0.0, 80.0, 50.0)) is None


def _dim() -> FaceInfo:
    return FaceInfo(
        0, (0.0, 0.0, 0.0, 0.0), 0.0, False, None, None, luma_mean=8.0, luma_std=3.0
    )


def _bright() -> FaceInfo:
    return FaceInfo(
        0, (0.0, 0.0, 0.0, 0.0), 0.0, False, None, None, luma_mean=120.0, luma_std=40.0
    )


def _cover_id(inp: rs.SlideInputs) -> int | None:
    slides, _ = rs.build_slides(inp)
    cover = next(s["data"]["photo"] for s in slides if s["key"] == "cover")
    return None if cover is None else cover["message_id"]


def test_the_cover_is_the_dim_photo_when_the_hero_took_the_only_bright_one() -> None:
    base = _full_case()
    photos = (
        pic(1, date(2026, 5, 5), faces=_dim()),
        pic(2, date(2026, 5, 6), faces=_bright()),
    )
    assert _cover_id(replace(base, photos=photos)) == 1


def test_the_cover_is_the_bright_photo_that_is_left() -> None:
    base = _full_case()
    her = FaceInfo(1, (10.0, 10.0, 100.0, 100.0), 0.9, True, 0.5, None)
    hers = [
        pic(
            i,
            date(2026, 5, 1 + i),
            faces=replace(her, luma_mean=5.0, luma_std=2.0),
        )
        for i in range(1, 6)
    ]
    bright_her = pic(
        6, date(2026, 5, 8), faces=replace(her, luma_mean=90.0, luma_std=40.0)
    )
    other = pic(
        9,
        date(2026, 5, 9),
        faces=FaceInfo(
            1,
            (10.0, 10.0, 100.0, 100.0),
            0.9,
            True,
            0.1,
            None,
            luma_mean=90.0,
            luma_std=40.0,
        ),
    )
    inp = replace(base, photos=(*hers, bright_her, other))
    assert _cover_id(inp) == 9


def test_the_floor_leaves_one_breadcrumb_with_counts_and_booleans() -> None:
    base = _full_case()
    photos = (
        pic(1, date(2026, 9, 2), faces=_dim()),
        pic(2, date(2026, 9, 3), faces=_bright()),
        pic(3, date(2026, 5, 5)),
    )
    with capture_logs() as logs:
        rs.build_slides(replace(base, photos=photos))
    [crumb] = [e for e in logs if e.get("slide") == "photos"]
    assert crumb == {
        "event": "recap.select",
        "slide": "photos",
        "rule": "dim",
        "photos": 3,
        "dim": 1,
        "hero_dim": False,
        "cover_dim": False,
        "letter_dim": False,
        "log_level": "info",
    }
    with capture_logs() as logs:  # no luma value anywhere: no line
        rs.build_slides(replace(base, photos=(pic(3, date(2026, 5, 5)),)))
    assert not [e for e in logs if e.get("slide") == "photos"]
    with capture_logs() as logs:  # no picks at all: None
        rs.build_slides(replace(base, photos=(pic(1, date(2026, 9, 2), faces=_dim()),)))
    [crumb] = [e for e in logs if e.get("slide") == "photos"]
    assert crumb["hero_dim"] is True and crumb["cover_dim"] is None


def test_two_form_quotas_round_each_form_and_may_exceed_what_is_left():
    """``_quotas`` as its docstring says: one form takes ``left``; two forms
    get ``round(left * n / total)`` each, at least 1, not capped together."""
    from backend.services.memories.recap_slides_fan import _quotas
    from backend.services.memories.recap_text import Address

    one = Address("pronoun", ("あなた",), None, (9,))
    assert _quotas(one, 4) == {"あなた": 4}
    two = Address("two", ("ゆき", "あなた"), None, (5, 5))
    assert _quotas(two, 3) == {"ゆき": 2, "あなた": 2}  # 4 in all for 3 left
    floor = Address("shift", ("ゆき", "きみ"), 7, (99, 1))
    assert _quotas(floor, 2) == {"ゆき": 2, "きみ": 1}


def test_poster_sentences_and_weeks_are_public_names():
    from backend.services.memories import recap_slides

    assert {"POSTER_SENTENCES", "WEEKS"} <= set(recap_slides.__all__)
    assert (recap_slides.POSTER_SENTENCES, recap_slides.WEEKS) == (8, 53)
