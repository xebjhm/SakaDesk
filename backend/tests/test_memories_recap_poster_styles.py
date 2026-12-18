"""The member poster's styles, facts and line (posters spec §3, ``recap_slides``).

Invented data only, built with the factory of ``test_memories_recap_slides``.
"""

from __future__ import annotations

from dataclasses import replace
from datetime import date

import pytest
from structlog.testing import capture_logs

from backend.services.memories import heart
from backend.services.memories import recap_slides as rs
from backend.services.memories.recap_text import Phrase, YearText
from backend.tests.test_memories_recap_slides import THE_LINE, fact, inputs, pic

VOICE_OK = {"count": 5, "minutes": 5}
HER_DAY_OK = {"oyasumi_days": 10}


def msgs(n: int, *, first: int = 1000, **kw) -> list:
    """``n`` of her messages spread over 2026 (ids from ``first``)."""
    return [
        fact(first + k, date(2026, 1 + k % 12, 1 + (k // 12) % 28), **kw)
        for k in range(n)
    ]


def keys(inp, voice=None, her_day=None) -> list[str]:
    return [f["key"] for f in rs.poster_facts(inp, voice=voice, her_day=her_day)]


def test_the_first_three_facts_that_meet_their_floor_in_order() -> None:
    inp = replace(inputs(msgs(40), nick=30), letter_days=(date(2026, 2, 1),))
    assert rs.poster_facts(inp, voice=VOICE_OK, her_day=HER_DAY_OK) == [
        {"key": "nickname", "n": 30},
        {"key": "voice", "n": 5, "m": 5},
        {"key": "oyasumi", "n": 10},
    ]


def test_the_order_of_every_fact_and_messages_last() -> None:
    items = msgs(12, type_="picture", media="m/p.jpg") + msgs(5, first=2000, fav=True)
    inp = replace(inputs(items), letter_days=(date(2026, 3, 1),))
    # nickname, voice, oyasumi below their floors: letters, stars, photos are the three
    assert keys(inp) == ["letters", "stars", "photos"]
    assert keys(replace(inp, letter_days=())) == ["stars", "photos", "messages"]


def test_nickname_floor_is_thirty() -> None:
    assert "nickname" not in keys(inputs(msgs(3), nick=29))
    assert keys(inputs(msgs(3), nick=30)) == ["nickname", "messages"]


@pytest.mark.parametrize(
    ("voice", "shown"),
    [
        (None, False),
        ({"count": 4, "minutes": 9}, False),
        ({"count": 5, "minutes": 4}, False),
        ({"count": 5, "minutes": 5}, True),
    ],
)
def test_voice_floor_is_five_calls_and_five_minutes(voice, shown) -> None:
    assert ("voice" in keys(inputs(msgs(3)), voice=voice)) is shown


@pytest.mark.parametrize(
    ("her_day", "shown"),
    [
        (None, False),
        ({"oyasumi_days": None}, False),
        ({"oyasumi_days": 9}, False),
        ({"oyasumi_days": 10}, True),
    ],
)
def test_oyasumi_floor_is_ten_days(her_day, shown) -> None:
    assert ("oyasumi" in keys(inputs(msgs(3)), her_day=her_day)) is shown


def test_letters_count_only_inside_the_period() -> None:
    base = inputs(msgs(3), start=date(2026, 1, 1), end=date(2026, 6, 30))
    outside = replace(base, letter_days=(date(2025, 12, 31), date(2026, 7, 1)))
    assert "letters" not in keys(outside)
    inside = replace(
        base, letter_days=(date(2026, 1, 1), date(2026, 6, 30), date(2026, 7, 1))
    )
    assert rs.poster_facts(inside, voice=None, her_day=None)[0] == {
        "key": "letters",
        "n": 2,
    }


def test_stars_floor_is_five() -> None:
    assert "stars" not in keys(inputs(msgs(4, fav=True)))
    assert rs.poster_facts(inputs(msgs(5, fav=True)), voice=None, her_day=None)[0] == {
        "key": "stars",
        "n": 5,
    }


def test_photos_floor_is_twelve() -> None:
    assert "photos" not in keys(inputs(msgs(11, type_="picture", media="m/p.jpg")))
    got = rs.poster_facts(
        inputs(msgs(12, type_="picture", media="m/p.jpg")), voice=None, her_day=None
    )
    assert got[0] == {"key": "photos", "n": 12}


def test_messages_is_always_a_fact() -> None:
    assert rs.poster_facts(inputs(msgs(3)), voice=None, her_day=None) == [
        {"key": "messages", "n": 3}
    ]


def phrase(text: str) -> Phrase:
    return Phrase(text=text, count=40, hour=21, sig=heart.sig_key(text))


@pytest.mark.parametrize(
    ("text", "served"),
    [
        ("おやすみなさい", True),
        ("あ" * 26, True),
        ("あ" * 27, False),
        ("a" * 47, True),  # 47 x 0.55 = 25.85 columns
        ("%%%" + "あ" * 22, True),  # the placeholder counts 4
        ("%%%" + "あ" * 23, False),
    ],
)
def test_phrase_is_her_top_phrase_within_26_columns(text, served) -> None:
    inp = inputs(yt=YearText(top_phrase=phrase(text), phrase_ranking=[phrase(text)]))
    assert rs.poster_phrase(inp) == (text if served else None)


def test_no_phrase_without_a_top_phrase() -> None:
    assert rs.poster_phrase(inputs()) is None


def test_styles_in_picker_order_each_by_its_rule() -> None:
    every = dict(sentence=True, photos=1, facts=2, year_map=True, months=6)
    assert rs.poster_styles(**every) == list(rs.POSTER_STYLES)
    assert rs.poster_styles(**{**every, "sentence": False}) == [
        "title_page",
        "year_map",
        "twelve_months",
    ]
    assert "title_page" not in rs.poster_styles(**{**every, "facts": 1})
    assert "title_page" not in rs.poster_styles(**{**every, "photos": 0})
    assert "year_map" not in rs.poster_styles(**{**every, "year_map": False})
    assert "twelve_months" not in rs.poster_styles(**{**every, "months": 5})
    assert (
        rs.poster_styles(sentence=False, photos=0, facts=3, year_map=False, months=0)
        == []
    )


YEAR_MAP = {"month_from": 1, "month_to": 12, "pins": []}


def test_a_poster_without_sentence_or_photo_is_a_year_map() -> None:
    inp = inputs(msgs(20))
    built = {
        "sentence": None,
        "voice": None,
        "her_day": {"oyasumi_days": None},
        "year_map": YEAR_MAP,
    }
    with capture_logs() as logs:
        out = rs.poster_block(inp, None, None, None, built=built, months={})
    assert out is not None
    assert out["styles"] == ["year_map"]
    assert out["sentences"] == [] and out["photos"] == []
    assert out["facts"] == [{"key": "messages", "n": 20}]
    assert out["phrase"] is None
    assert out["counts"] == {"messages": 20, "photos": 0}
    assert out["chosen"] == {"sentence": False, "photo": False}
    assert len(out["weekly"]) == 53
    line = next(e for e in logs if e["event"] == "recap.poster_styles")
    assert line == {
        "event": "recap.poster_styles",
        "log_level": "info",
        "sentence": False,
        "title_page": False,
        "year_map": True,
        "twelve_months": False,
        "facts": 1,
    }


def test_no_poster_without_a_style() -> None:
    built = {"sentence": None, "voice": None, "her_day": None, "year_map": None}
    with capture_logs() as logs:
        assert (
            rs.poster_block(inputs(msgs(3)), None, None, None, built=built, months={})
            is None
        )
    skipped = [e for e in logs if e["event"] == "recap.slide_skipped"]
    assert [(e["slide"], e["reason"]) for e in skipped] == [("poster", "no_style")]


def test_every_style_with_a_sentence_photos_facts_and_six_months() -> None:
    photos = [pic(k, date(2026, k, 5)) for k in range(1, 8)]
    items = msgs(12, type_="picture", media="m/p.jpg") + msgs(5, first=2000, fav=True)
    inp = inputs(items, yt=YearText(sentences=[THE_LINE]), photos=photos)
    pick = rs.the_sentence(inp, rs.Reserved())
    months = {p.date.month: p for p in photos}
    built = {
        "sentence": {"mode": "sentence"},
        "voice": None,
        "her_day": None,
        "year_map": YEAR_MAP,
    }
    out = rs.poster_block(
        inp, pick, photos[0], THE_LINE.date, built=built, months=months
    )
    assert out is not None
    assert out["styles"] == ["sentence", "title_page", "year_map", "twelve_months"]
    assert out["sentences"][0]["text"] == THE_LINE.text
    assert out["photos"][0]["message_id"] == photos[0].key[1]
    assert [f["key"] for f in out["facts"]] == ["stars", "photos", "messages"]
    assert out["counts"] == {"messages": 17, "photos": 12}


def test_photos_without_a_sentence_slide_serve_no_sentences() -> None:
    photos = [pic(1, date(2026, 5, 5))]
    inp = inputs(
        msgs(12, type_="picture", media="m/p.jpg"),
        yt=YearText(sentences=[THE_LINE]),
        photos=photos,
    )
    pick = rs.the_sentence(inp, rs.Reserved())
    built = {"sentence": None, "voice": None, "her_day": None, "year_map": YEAR_MAP}
    out = rs.poster_block(
        inp, pick, photos[0], THE_LINE.date, built=built, months={5: photos[0]}
    )
    assert out is not None
    assert out["styles"] == ["title_page", "year_map"]
    assert out["sentences"] == []
    assert len(out["photos"]) == 1
