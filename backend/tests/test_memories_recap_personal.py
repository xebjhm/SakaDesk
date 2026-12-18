"""The personal year poster's rules (spec 2026-12-18 recap posters §4.2-§4.3)."""

from __future__ import annotations

import json
from datetime import date, datetime, timezone
from unittest.mock import patch
from zoneinfo import ZoneInfo

import pytest
import time_machine
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

from backend.main import app
from backend.services import app_state
from backend.services.memories import cards as cards_mod
from backend.services.memories import index as mi
from backend.services.memories import oshi as oshi_mod
from backend.services.memories import people, recap
from backend.services.memories import recap_personal as rp
from backend.services.memories.cards import Card, CardYear, MessageKey
from backend.tests.test_memories_recap import (
    FINAL,
    PARTIAL,
    SERVICE,
    SVC_NAME,
    m,
    write_room,
    write_subs,
)
from backend.tests.test_memories_recap import HIKARI as HIKARI_ROOM
from backend.tests.test_memories_recap import SHIZUKU as SHIZUKU_ROOM

JST = ZoneInfo("Asia/Tokyo")
HIKARI = rp.Member("58", "空野 ひかり", False)
SHIZUKU = rp.Member("64", "海辺 しずく", False)
MINORI = rp.Member("66", "月丘 みのり", False)
KEY = MessageKey("room", 1)


def at(day: str, hour: int = 21, minute: int = 0) -> datetime:
    y, m, d = (int(x) for x in day.split("-"))
    return datetime(y, m, d, hour, minute, tzinfo=JST)


def card(key: str, day: str, earned: bool = True) -> Card:
    return Card(key, "numbers", earned, date=date.fromisoformat(day), message=KEY)


def inputs(
    members=(HIKARI,),
    cards=None,
    starts=None,
    letters=(),
    first=None,
    oyasumi=0,
    year=2026,
    phase="final",
) -> rp.PersonalInputs:
    return rp.PersonalInputs(
        year=year,
        phase=phase,
        members=tuple(members),
        cards=cards or {},
        starts=starts or {},
        letters=tuple(letters),
        first_message=first,
        oyasumi=oyasumi,
    )


def keyed(entries) -> list[tuple[str, int | None, str, tuple[str, ...]]]:
    return [(e.key, e.n, e.day.isoformat(), e.member_ids) for e in entries]


def letter(
    member: rp.Member, day: str, chars: int = 40, hour: int = 22
) -> rp.FanLetter:
    return rp.FanLetter(member.member_id, at(day, hour), chars)


# --- §4.2 each kind and its weight --------------------------------------------------

KIND_CASES = [
    ("first.message", "began", "began", None, 90),
    ("anniv.y1", "anniv", "anniv.years", 1, 85),
    ("anniv.y3", "anniv", "anniv.years", 3, 85),
    ("anniv.y6", "anniv", "anniv.years", 6, 85),
    ("anniv.d1000", "anniv", "anniv.days", 1000, 85),
    ("anniv.d500", "anniv", "anniv.days", 500, 80),
    ("anniv.d100", "anniv", "anniv.days", 100, 70),
    ("you.letter.1", "letter_first", "letter_first", 1, 80),
    ("you.letter.50", "letter_n", "letter_n", 50, 75),
    ("you.letter.10", "letter_n", "letter_n", 10, 65),
    ("count.voice_hour", "voice_hour", "voice_hour", None, 60),
    ("count.messages.10000", "count", "count.messages", 10000, 60),
    ("count.messages.5000", "count", "count.messages", 5000, 60),
    ("count.nicknames.100", "count", "count.nicknames", 100, 55),
    ("count.pictures.1000", "count", "count.pictures", 1000, 50),
    ("count.messages.1000", "count", "count.messages", 1000, 45),
    ("moment.oyasumi.100", "moment", "moment.oyasumi", 100, 40),
    ("moment.daisuki.100", "moment", "moment.daisuki", 100, 40),
]


@pytest.mark.parametrize(("card_key", "kind", "key", "n", "weight"), KIND_CASES)
def test_each_card_becomes_its_event_with_its_weight(card_key, kind, key, n, weight):
    events = rp.collect_events(inputs(cards={"58": [card(card_key, "2026-05-10")]}))
    assert events == [rp.Event(kind, key, n, date(2026, 5, 10), "58", weight)]


@pytest.mark.parametrize(
    "card_key",
    [
        "count.messages.100",
        "count.pictures.100",
        "moment.oyasumi.1",
        "record.longest",
        "special.newyear",
    ],
)
def test_cards_the_poster_does_not_use_give_nothing(card_key):
    assert rp.collect_events(inputs(cards={"58": [card(card_key, "2026-05-10")]})) == []


def test_only_earned_cards_dated_in_the_year_count():
    cards = {
        "58": [
            card("anniv.y2", "2026-07-24", earned=False),
            card("anniv.y1", "2025-07-24"),
            card("count.voice_hour", "2027-01-01"),
        ]
    }
    assert rp.collect_events(inputs(cards=cards)) == []


def test_birthday_reads_the_stack_of_the_year():
    stack = Card(
        "special.birthday",
        "special",
        True,
        date=date(2027, 3, 3),
        years=(
            CardYear(2025, date(2025, 3, 3), KEY),
            CardYear(2026, date(2026, 3, 3), KEY),
            CardYear(2027, date(2027, 3, 3), KEY),
        ),
    )
    events = rp.collect_events(inputs(cards={"58": [stack]}))
    assert events == [
        rp.Event("birthday", "birthday", None, date(2026, 3, 3), "58", 50)
    ]


def test_first_of_year_before_one_in_the_morning_of_new_years_day_is_newyear():
    first = rp.FirstMessage("58", at("2026-01-01", 0, 59))
    assert [e.key for e in rp.collect_events(inputs(first=first))] == [
        "first_of_year.newyear"
    ]


@pytest.mark.parametrize(
    "when", [at("2026-01-01", 1, 0), at("2026-01-02", 0, 10), at("2026-02-14", 9)]
)
def test_first_of_year_otherwise_is_plain(when):
    first = rp.FirstMessage("58", when)
    assert [e.key for e in rp.collect_events(inputs(first=first))] == [
        "first_of_year.plain"
    ]


def test_first_of_year_is_read_in_jst():
    # 2025-12-31 15:30 UTC is 2026-01-01 00:30 JST.
    first = rp.FirstMessage("58", datetime.fromisoformat("2025-12-31T15:30:00+00:00"))
    events = rp.collect_events(inputs(first=first))
    assert [(e.key, e.day) for e in events] == [
        ("first_of_year.newyear", date(2026, 1, 1))
    ]


def test_the_longest_letter_needs_two_hundred_characters():
    short = rp.collect_events(inputs(letters=[letter(HIKARI, "2026-04-01", 199)]))
    assert short == []
    ok = rp.collect_events(
        inputs(
            letters=[
                letter(HIKARI, "2026-04-01", 199),
                letter(HIKARI, "2026-06-02", 200),
            ]
        )
    )
    assert ok == [
        rp.Event("letter_longest", "letter_longest", 200, date(2026, 6, 2), "58", 70)
    ]


def test_the_longest_letter_tie_goes_to_the_earlier_letter():
    letters = [letter(SHIZUKU, "2026-08-01", 300), letter(HIKARI, "2026-03-01", 300)]
    events = rp.collect_events(inputs(members=(HIKARI, SHIZUKU), letters=letters))
    assert [(e.member_id, e.day) for e in events] == [("58", date(2026, 3, 1))]


def test_letters_of_another_year_never_count():
    assert rp.collect_events(inputs(letters=[letter(HIKARI, "2025-12-31", 900)])) == []


def _letters_in(month: int, count: int, member=HIKARI) -> list[rp.FanLetter]:
    return [
        letter(member, f"2026-{month:02d}-{1 + i % 28:02d}", 30) for i in range(count)
    ]


def test_letter_month_needs_ten_in_the_month_and_twenty_in_the_year():
    assert (
        rp.collect_events(inputs(letters=_letters_in(5, 10) + _letters_in(6, 9))) == []
    )
    events = rp.collect_events(inputs(letters=_letters_in(5, 10) + _letters_in(6, 10)))
    # Ties between months go to the earlier month; the entry has no member.
    assert events == [
        rp.Event("letter_month", "letter_month", 10, date(2026, 5, 1), None, 60)
    ]


def test_letter_month_takes_the_fans_busiest_month():
    events = rp.collect_events(inputs(letters=_letters_in(5, 10) + _letters_in(9, 12)))
    assert [(e.n, e.day) for e in events] == [(12, date(2026, 9, 1))]


# --- §4.3 step 1: merging -----------------------------------------------------------


def test_one_member_keeps_her_name():
    events = rp.collect_events(inputs(cards={"58": [card("anniv.y1", "2026-07-24")]}))
    entries = rp.merge_events(events, inputs())
    assert keyed(entries) == [("anniv.years", 1, "2026-07-24", ("58",))]


def test_two_members_on_one_day_merge_in_member_id_order():
    both = inputs(
        members=(SHIZUKU, HIKARI),
        cards={
            "64": [card("count.voice_hour", "2026-05-01")],
            "58": [card("count.voice_hour", "2026-05-01")],
        },
    )
    entries = rp.merge_events(rp.collect_events(both), both)
    assert keyed(entries) == [("voice_hour", None, "2026-05-01", ("58", "64"))]


def test_member_ids_sort_as_numbers():
    nine = rp.Member("9", "月丘 みのり", False)
    both = inputs(
        members=(HIKARI, nine),
        cards={
            "58": [card("count.voice_hour", "2026-05-01")],
            "9": [card("count.voice_hour", "2026-05-01")],
        },
    )
    assert rp.merge_events(rp.collect_events(both), both)[0].member_ids == ("9", "58")


def test_three_or_more_members_merge_into_one_entry():
    trio = inputs(
        members=(HIKARI, SHIZUKU, MINORI),
        cards={mid: [card("anniv.y1", "2026-07-24")] for mid in ("58", "64", "66")},
        starts={
            "58": date(2025, 7, 24),
            "64": date(2025, 7, 24),
            "66": date(2025, 7, 24),
        },
    )
    entries = rp.merge_events(rp.collect_events(trio), trio)
    assert keyed(entries) == [("anniv.years", 1, "2026-07-24", ("58", "64", "66"))]
    assert entries[0].note == {"key": "counted_from", "date": "2025-07-24"}


def test_different_kinds_keys_or_numbers_never_merge():
    both = inputs(
        members=(HIKARI, SHIZUKU),
        cards={
            "58": [
                card("anniv.y1", "2026-07-24"),
                card("count.messages.5000", "2026-07-24"),
            ],
            "64": [
                card("anniv.y2", "2026-07-24"),
                card("count.messages.10000", "2026-07-24"),
            ],
        },
    )
    entries = rp.merge_events(rp.collect_events(both), both)
    assert len(entries) == 4 and all(len(e.member_ids) == 1 for e in entries)


def test_a_leap_day_start_merges_without_the_counted_from_note():
    # Feb 29 becomes Feb 28 in a common year: both second anniversaries land on 2026-02-28.
    pair = inputs(
        members=(HIKARI, SHIZUKU),
        cards={
            "58": [card("anniv.y2", "2026-02-28")],
            "64": [card("anniv.y2", "2026-02-28")],
        },
        starts={"58": date(2024, 2, 29), "64": date(2024, 2, 28)},
    )
    entries = rp.merge_events(rp.collect_events(pair), pair)
    assert keyed(entries) == [("anniv.years", 2, "2026-02-28", ("58", "64"))]
    assert entries[0].note is None


def test_a_merged_anniversary_with_an_unknown_start_has_no_note():
    pair = inputs(
        members=(HIKARI, SHIZUKU),
        cards={
            "58": [card("anniv.d100", "2026-06-08")],
            "64": [card("anniv.d100", "2026-06-08")],
        },
        starts={"58": date(2026, 3, 1), "64": None},
    )
    assert rp.merge_events(rp.collect_events(pair), pair)[0].note is None


def test_a_single_anniversary_has_no_counted_from_note():
    one = inputs(
        cards={"58": [card("anniv.y1", "2026-07-24")]}, starts={"58": date(2025, 7, 24)}
    )
    assert rp.merge_events(rp.collect_events(one), one)[0].note is None


@pytest.mark.parametrize(
    ("kind_note", "events"),
    [
        (
            "letter_longest",
            [
                rp.Event(
                    "letter_longest", "letter_longest", 250, date(2026, 6, 2), "58", 70
                )
            ],
        ),
        (
            "letter_month",
            [rp.Event("letter_month", "letter_month", 12, date(2026, 9, 1), None, 60)],
        ),
        (
            "birthday",
            [rp.Event("birthday", "birthday", None, date(2026, 3, 3), "58", 50)],
        ),
    ],
)
def test_the_fixed_notes(kind_note, events):
    assert rp.merge_events(events, inputs())[0].note == {"key": kind_note}


def test_letter_month_is_drawn_month_only():
    events = [rp.Event("letter_month", "letter_month", 12, date(2026, 9, 1), None, 60)]
    entry = rp.merge_events(events, inputs())[0]
    assert entry.month_only and entry.member_ids == ()


def test_the_oshi_bonus_goes_to_her_alone():
    oshi = rp.Member("64", "海辺 しずく", True)
    solo = inputs(
        members=(HIKARI, oshi),
        cards={"64": [card("count.pictures.1000", "2026-04-04")]},
    )
    assert (
        rp.merge_events(rp.collect_events(solo), solo)[0].weight == 50 + rp.OSHI_BONUS
    )
    pair = inputs(
        members=(HIKARI, oshi),
        cards={
            "58": [card("count.pictures.1000", "2026-04-04")],
            "64": [card("count.pictures.1000", "2026-04-04")],
        },
    )
    assert rp.merge_events(rp.collect_events(pair), pair)[0].weight == 50


# --- §4.3 steps 2-4: picking, caps, order ----------------------------------------------


def entry(
    key: str,
    day: str,
    weight: int,
    *ids: str,
    kind: str | None = None,
    n: int | None = None,
) -> rp.Entry:
    kind = kind or key.split(".")[0]
    return rp.Entry(
        kind,
        key,
        n,
        date.fromisoformat(day),
        kind == "letter_month",
        tuple(ids),
        weight,
        None,
    )


# One filler per kind in turn, so the kind cap (three) never decides a test that is about another cap.
KINDS = (
    "began",
    "anniv",
    "count",
    "moment",
    "letter_n",
    "voice_hour",
    "birthday",
    "letter_first",
    "letter_longest",
)


def filler(i: int, day: str, weight: int, *ids: str) -> rp.Entry:
    kind = KINDS[i % len(KINDS)]
    return entry(kind, day, weight, *ids, kind=kind)


def test_first_of_year_is_always_picked_first():
    first = entry("first_of_year.plain", "2026-01-03", 0, "58", kind="first_of_year")
    many = [filler(m, f"2026-{m:02d}-10", 90, str(100 + m)) for m in range(2, 13)]
    picked = rp.pick_events([*many, first], people=2)
    assert picked[0] == first and len(picked) == rp.CAP_TOTAL


def test_at_most_nine():
    many = [
        filler(i, f"2026-{1 + i // 2:02d}-{1 + i:02d}", 90, str(i)) for i in range(20)
    ]
    assert len(rp.pick_events(many, people=2)) == 9


def test_at_most_two_per_calendar_month():
    may = [entry("began", f"2026-05-{d:02d}", 90 - d, str(d)) for d in (1, 2, 3, 4)]
    assert [e.day.day for e in rp.pick_events(may, people=2)] == [1, 2]


def test_at_most_three_per_kind():
    counts = [
        entry("count.messages", f"2026-{m:02d}-01", 60, str(m), kind="count", n=5000)
        for m in range(1, 7)
    ]
    assert len(rp.pick_events(counts, people=2)) == 3


def test_at_most_two_per_member_alone_once_there_are_three_people():
    hers = [filler(m, f"2026-{m:02d}-01", 90 - m, "58") for m in range(1, 6)]
    assert len(rp.pick_events(hers, people=3)) == 2
    assert len(rp.pick_events(hers, people=2)) == 5


def test_the_member_cap_ignores_merged_entries():
    hers = [entry("began", f"2026-{m:02d}-01", 90 - m, "58") for m in range(1, 3)]
    merged = [
        entry("count.messages", "2026-08-01", 60, "58", "64", kind="count", n=5000)
    ]
    assert len(rp.pick_events(hers + merged, people=3)) == 3


def test_ties_go_to_the_earlier_date_then_the_lower_member_id():
    a = entry("began", "2026-06-01", 90, "64")
    b = entry("began", "2026-05-01", 90, "70")
    c = entry("began", "2026-05-01", 90, "58")
    # Same weight: the earlier date first, then the lower member id; drawn by date.
    order = sorted([a, b, c], key=rp._pick_key)
    assert [e.member_ids for e in order] == [("58",), ("70",), ("64",)]
    assert [e.member_ids for e in rp.pick_events([a, b, c], people=2)] == [
        ("58",),
        ("70",),
        ("64",),
    ]


def test_ties_decide_which_entry_a_cap_keeps():
    # Three entries of one month and one weight: the month cap keeps the two that sort first.
    x = entry("began", "2026-05-20", 90, "58")
    y = entry("began", "2026-05-03", 90, "70")
    z = entry("began", "2026-05-03", 90, "64")
    assert [e.member_ids for e in rp.pick_events([x, y, z], people=2)] == [
        ("64",),
        ("70",),
    ]


def test_an_entry_without_a_member_wins_a_full_tie():
    month = entry("letter_month", "2026-05-01", 60, kind="letter_month", n=12)
    hers = entry("voice_hour", "2026-05-01", 60, "58")
    assert sorted([hers, month], key=rp._pick_key)[0] is month


def test_the_poster_is_ordered_by_date():
    heavy = entry("began", "2026-11-01", 90, "58")
    light = entry("moment.oyasumi", "2026-02-01", 40, "64", kind="moment", n=100)
    assert [e.day.month for e in rp.pick_events([heavy, light], people=2)] == [2, 11]


# --- build_personal: the payload ------------------------------------------------------


def _year_of(members, **extra) -> rp.PersonalInputs:
    cards = {
        "58": [
            card("anniv.y2", "2026-07-24"),
            card("count.messages.5000", "2026-09-09"),
        ],
        "64": [card("first.message", "2026-03-02"), card("anniv.d100", "2026-06-08")],
    }
    return inputs(
        members=members,
        cards=cards,
        first=rp.FirstMessage("58", at("2026-01-01", 0, 30)),
        letters=[letter(HIKARI, "2026-05-05", 210)],
        oyasumi=120,
        **extra,
    )


def test_a_year_of_two_people():
    payload = rp.build_personal(_year_of((HIKARI, SHIZUKU)))
    assert (
        payload["offered"] is True
        and payload["people"] == 2
        and payload["single"] is None
    )
    assert [(e["date"], e["key"]) for e in payload["entries"]] == [
        ("2026-01-01", "first_of_year.newyear"),
        ("2026-03-02", "began"),
        ("2026-05-05", "letter_longest"),
        ("2026-06-08", "anniv.days"),
        ("2026-07-24", "anniv.years"),
        ("2026-09-09", "count.messages"),
    ]
    assert payload["entries"][0] == {
        "date": "2026-01-01",
        "month_only": False,
        "kind": "first_of_year",
        "key": "first_of_year.newyear",
        "n": None,
        "members": [{"member_id": "58", "name": "空野 ひかり"}],
        "note": None,
    }
    assert payload["footer"] == {"people": 2, "letters": 1, "oyasumi": 120}


def test_one_person_is_single():
    payload = rp.build_personal(
        inputs(
            members=(HIKARI,),
            cards={
                "58": [
                    card("anniv.y2", "2026-07-24"),
                    card("count.messages.5000", "2026-09-09"),
                    card("count.voice_hour", "2026-10-10"),
                ]
            },
            first=rp.FirstMessage("58", at("2026-01-04")),
        )
    )
    assert payload["single"] == {"member_id": "58", "name": "空野 ひかり"}
    assert payload["people"] == 1 and payload["offered"] is True
    assert len(payload["entries"]) == 4


def test_fewer_than_four_entries_are_not_offered():
    payload = rp.build_personal(
        inputs(
            cards={
                "58": [
                    card("anniv.y2", "2026-07-24"),
                    card("count.voice_hour", "2026-10-10"),
                ]
            },
            first=rp.FirstMessage("58", at("2026-01-04")),
        )
    )
    assert payload["offered"] is False and payload["entries"] == []
    assert payload["footer"] == {"people": 1, "letters": 0, "oyasumi": 0}


@pytest.mark.parametrize("phase", ["partial", "final"])
def test_the_phase_is_passed_through(phase):
    assert rp.build_personal(_year_of((HIKARI, SHIZUKU), phase=phase))["phase"] == phase


def test_letters_to_people_outside_the_year_never_count():
    stranger = rp.FanLetter("99", at("2026-04-04"), 900)
    payload = rp.build_personal(
        inputs(
            members=(HIKARI, SHIZUKU), letters=[stranger, letter(HIKARI, "2026-04-05")]
        )
    )
    assert payload["footer"]["letters"] == 1


def test_the_same_year_in_another_order_gives_the_same_poster():
    forward = _year_of((HIKARI, SHIZUKU))
    backward = rp.PersonalInputs(
        year=forward.year,
        phase=forward.phase,
        members=tuple(reversed(forward.members)),
        cards=dict(reversed(list(forward.cards.items()))),
        starts=forward.starts,
        letters=tuple(reversed(forward.letters)),
        first_message=forward.first_message,
        oyasumi=forward.oyasumi,
    )
    assert rp.build_personal(backward) == rp.build_personal(forward)


# --- fix round 1: gates and branches the first tests left open ----------------------


def test_letter_month_needs_ten_in_the_month_even_with_twenty_in_the_year():
    letters = _letters_in(3, 9) + _letters_in(4, 9) + _letters_in(5, 9)
    assert rp.collect_events(inputs(letters=letters)) == []


def test_a_birthday_stack_without_the_year_gives_nothing():
    stack = Card(
        "special.birthday",
        "special",
        True,
        date=date(2027, 3, 3),
        years=(
            CardYear(2025, date(2025, 3, 3), KEY),
            CardYear(2027, date(2027, 3, 3), KEY),
        ),
    )
    assert rp.collect_events(inputs(cards={"58": [stack]})) == []


def test_a_first_message_of_another_year_gives_nothing():
    first = rp.FirstMessage("58", at("2025-12-31", 23, 30))
    assert rp.collect_events(inputs(first=first)) == []


def test_a_first_message_from_someone_outside_the_year_gives_nothing():
    first = rp.FirstMessage("99", at("2026-01-01", 0, 30))
    assert rp.collect_events(inputs(first=first)) == []


def test_a_non_numeric_member_id_sorts_after_every_number():
    assert sorted(["x1", "64", "9", "\u00b2"], key=rp._id_key) == [
        "9",
        "64",
        "x1",
        "\u00b2",
    ]


def test_the_oshi_bonus_decides_which_entry_a_month_keeps():
    oshi = rp.Member("64", "海辺 しずく", True)
    cards = {
        "58": [
            card("first.message", "2026-05-02"),
            card("count.nicknames.100", "2026-05-03"),
        ],
        "64": [card("count.pictures.1000", "2026-05-04")],
    }
    plain = inputs(members=(HIKARI, SHIZUKU), cards=cards)
    fond = inputs(members=(HIKARI, oshi), cards=cards)

    def drawn(inp):
        picked = rp.pick_events(rp.merge_events(rp.collect_events(inp), inp), people=2)
        return [e.key for e in picked]

    assert drawn(plain) == ["began", "count.nicknames"]
    assert drawn(fond) == ["began", "count.pictures"]


def test_a_merged_anniversary_with_different_starts_has_no_note():
    pair = inputs(
        members=(HIKARI, SHIZUKU),
        cards={
            "58": [card("anniv.d100", "2026-06-08")],
            "64": [card("anniv.d100", "2026-06-08")],
        },
        starts={"58": date(2026, 2, 28), "64": date(2026, 3, 1)},
    )
    assert rp.merge_events(rp.collect_events(pair), pair)[0].note is None


def test_a_merged_anniversary_whose_starts_are_all_unknown_has_no_note():
    pair = inputs(
        members=(HIKARI, SHIZUKU),
        cards={
            "58": [card("anniv.d100", "2026-06-08")],
            "64": [card("anniv.d100", "2026-06-08")],
        },
        starts={"58": None},
    )
    assert rp.merge_events(rp.collect_events(pair), pair)[0].note is None


# --- the loader and the route (Task 2) -------------------------------------------------

LONG_LETTER = "ゆき" * 105  # 210 own characters, invented
HIKARI_ROWS = [
    m(1, "2025-11-02 21:00", "こんばんは"),
    m(2, "2026-01-01 00:30", "あけましておめでとう"),
    m(3, "2026-08-01 21:00", "おやすみ"),
]


@pytest.fixture
def two(tmp_path, monkeypatch):
    """Two people in 2026: ひかり (since 2024-07-24) and しずく (since 2026-03-01)."""

    async def no_oshi(service):
        return set()

    monkeypatch.setattr(oshi_mod, "oshi_names", no_oshi)
    mi.set_db_path(tmp_path / "idx.db")
    app_state.set_db_path(tmp_path / "app.db")
    app_state.init_db()
    svc = tmp_path / "out" / SVC_NAME
    svc.mkdir(parents=True)
    write_room(
        svc,
        HIKARI_ROOM,
        HIKARI_ROWS,
        letters=[{"id": 7, "text": LONG_LETTER, "created_at": "2026-05-05T13:00:00Z"}],
    )
    write_room(
        svc,
        SHIZUKU_ROOM,
        [
            m(11, "2026-03-02 20:00", "はじめまして"),
            m(12, "2026-07-01 20:00", "またね"),
        ],
    )
    write_subs(svc, {"34": "2024-07-24", "40": "2026-03-01"})
    return svc


async def personal(svc, when):
    with time_machine.travel(when, tick=False):
        return await rp.build_personal_poster(
            SERVICE, svc, 2026, now=datetime.now(timezone.utc)
        )


@pytest.mark.asyncio
async def test_the_loader_builds_the_year_from_the_archive(two):
    payload = await personal(two, FINAL)
    d100 = cards_mod.subscription_day_date(date(2026, 3, 1), 100).isoformat()
    y2 = cards_mod.anniversary_date(date(2024, 7, 24), 2).isoformat()
    got = [
        (e["date"], e["key"], [x["member_id"] for x in e["members"]])
        for e in payload["entries"]
    ]
    assert sorted(got) == sorted(
        [
            ("2026-01-01", "first_of_year.newyear", ["58"]),
            ("2026-03-02", "began", ["64"]),
            ("2026-05-05", "letter_first", ["58"]),
            ("2026-05-05", "letter_longest", ["58"]),
            (d100, "anniv.days", ["64"]),
            (y2, "anniv.years", ["58"]),
        ]
    )
    assert [e["date"] for e in payload["entries"]] == sorted(
        e["date"] for e in payload["entries"]
    )
    assert payload["people"] == 2 and payload["offered"] is True
    assert payload["footer"]["letters"] == 1
    assert payload["phase"] == "final"


@pytest.mark.asyncio
async def test_a_partial_year_holds_only_what_has_happened(two):
    # しずく's first anniversary falls on 2026-12-20: after PARTIAL (12-10), before FINAL (2027-01-02).
    write_subs(two, {"34": "2024-07-24", "40": "2025-12-20"})
    later = (
        cards_mod.anniversary_date(date(2025, 12, 20), 1).isoformat(),
        "anniv.years",
    )
    partial = await personal(two, PARTIAL)
    final = await personal(two, FINAL)
    assert partial["phase"] == "partial"
    assert all(e["date"] <= "2026-12-10" for e in partial["entries"])
    assert later not in {(e["date"], e["key"]) for e in partial["entries"]}
    assert later in {(e["date"], e["key"]) for e in final["entries"]}


@pytest.mark.asyncio
async def test_the_payload_carries_no_message_or_letter_text(two):
    write_room(
        two,
        HIKARI_ROOM,
        [*HIKARI_ROWS, m(4, "2026-09-01 21:00", "%%%ひみつ%%%")],
        letters=[
            {"id": 7, "text": LONG_LETTER + "%%%", "created_at": "2026-05-05T13:00:00Z"}
        ],
    )
    blob = repr(await personal(two, FINAL))
    assert "空野 ひかり" in blob
    assert "%%%" not in blob and "ひみつ" not in blob and "ゆき" not in blob


@pytest.mark.asyncio
async def test_the_loader_caches_and_logs_counts_only(two):
    with capture_logs() as logs:
        first = await personal(two, FINAL)
        again = await personal(two, FINAL)
    lines = [e for e in logs if e["event"] == "recap.personal"]
    assert [e["outcome"] for e in lines] == ["miss", "hit"]
    assert again == first
    for line in lines:
        assert set(line) <= {
            "event",
            "log_level",
            "outcome",
            "year",
            "people",
            "entries",
            "offered",
            "elapsed_ms",
        }
        assert line["people"] == 2 and line["entries"] == len(first["entries"])


@pytest.mark.asyncio
async def test_a_new_letter_misses_the_cache(two):
    await personal(two, FINAL)
    # Only letters.json changes: no index hash moves, so the letters token must.
    (two / "messages" / HIKARI_ROOM[0] / HIKARI_ROOM[1] / "letters.json").write_text(
        json.dumps(
            {
                "letters": [
                    {
                        "id": 7,
                        "text": LONG_LETTER,
                        "created_at": "2026-05-05T13:00:00Z",
                    },
                    {
                        "id": 8,
                        "text": "ありがとう",
                        "created_at": "2026-06-06T13:00:00Z",
                    },
                ]
            }
        ),
        encoding="utf-8",
    )
    with capture_logs() as logs:
        payload = await personal(two, FINAL)
    assert [e["outcome"] for e in logs if e["event"] == "recap.personal"] == ["miss"]
    assert payload["footer"]["letters"] == 2


@pytest.mark.asyncio
async def test_the_cached_payload_is_a_copy(two):
    first = await personal(two, FINAL)
    first["entries"].clear()
    assert (await personal(two, FINAL))["entries"]


def test_the_route_serves_the_payload_and_checks_the_year(two):
    client = TestClient(app)
    with patch("backend.api.memories.get_output_dir", return_value=two.parent):
        with time_machine.travel(FINAL, tick=False):
            ok = client.get(f"/api/memories/{SERVICE}/recap/2026/personal")
            low = client.get(f"/api/memories/{SERVICE}/recap/2019/personal")
            bad = client.get("/api/memories/nowhere/recap/2026/personal")
    assert ok.status_code == 200 and ok.json()["offered"] is True
    assert low.status_code == 400 and bad.status_code == 400


def test_the_route_accepts_any_spelling_of_the_service(two):
    client = TestClient(app)
    with patch("backend.api.memories.get_output_dir", return_value=two.parent):
        with time_machine.travel(FINAL, tick=False):
            upper = client.get(f"/api/memories/{SERVICE.upper()}/recap/2026/personal")
    assert upper.status_code == 200


# --- the loader's guarantees: aware datetimes, each member once -----------------------


@pytest.mark.asyncio
async def test_a_letter_without_an_aware_time_is_left_out(two):
    write_room(
        two,
        HIKARI_ROOM,
        HIKARI_ROWS,
        letters=[
            {"id": 7, "text": LONG_LETTER, "created_at": "2026-05-05T13:00:00Z"},
            {"id": 8, "text": LONG_LETTER, "created_at": "2026-06-06T13:00:00"},
            {"id": 9, "text": LONG_LETTER, "created_at": "not a time"},
        ],
    )
    payload = await personal(two, FINAL)
    assert payload["footer"]["letters"] == 1


@pytest.mark.asyncio
async def test_an_invalid_letters_file_gives_nothing_and_one_skip_line(two):
    (two / "messages" / HIKARI_ROOM[0] / HIKARI_ROOM[1] / "letters.json").write_text(
        "{", encoding="utf-8"
    )
    with capture_logs() as logs:
        payload = await personal(two, FINAL)
    skips = [e for e in logs if e["event"] == "memories_skip"]
    assert [(e["view"], e["reason"], e["count"]) for e in skips] == [
        ("letters", "invalid", 1)
    ]
    assert payload["footer"]["letters"] == 0


def _overview_with(rows):
    base = {"year": 2026, "phase": "final", "members": rows}
    return {
        **base,
        "opening": {"star_order": [], "first_message": None, "oyasumi_total": None},
    }


@pytest.mark.asyncio
async def test_a_member_the_index_does_not_know_or_a_repeated_one_is_skipped(
    two, monkeypatch
):
    def row(mid, name):
        return {
            "member_path": "x",
            "member_id": mid,
            "name": name,
            "tier": "full",
            "oshi": False,
            "title_key": None,
        }

    async def fake(service, sdir, year, *, now):
        return _overview_with(
            [
                row("58", "空野 ひかり"),
                row("58", "空野 ひかり"),
                row("999", "雲井 つばさ"),
            ]
        )

    monkeypatch.setattr(recap, "build_members_overview", fake)
    payload = await personal(two, FINAL)
    assert payload["people"] == 1
    assert payload["single"] == {"member_id": "58", "name": "空野 ひかり"}


@pytest.mark.asyncio
async def test_the_first_message_of_the_opening_reaches_the_rules(two):
    payload = await personal(two, FINAL)
    first = [e for e in payload["entries"] if e["kind"] == "first_of_year"]
    assert [(e["key"], e["date"]) for e in first] == [
        ("first_of_year.newyear", "2026-01-01")
    ]


@pytest.mark.asyncio
async def test_a_room_without_an_index_is_served_but_not_cached(two, monkeypatch):
    async def no_key(*args, **kwargs):
        return None

    monkeypatch.setattr(recap, "_scan_key", no_key)
    with capture_logs() as logs:
        await personal(two, FINAL)
        await personal(two, FINAL)
    outcomes = [e["outcome"] for e in logs if e["event"] == "recap.personal"]
    assert outcomes == ["uncacheable", "uncacheable"]


@pytest.mark.asyncio
async def test_the_loader_drops_a_letter_the_reader_let_through_without_an_aware_time(
    two, monkeypatch
):
    # The reader already skips these; the loader still never hands the rules a naive time.
    real = people.read_local_letters

    def lax(*args, **kwargs):
        outcome, letters, a, b = real(*args, **kwargs)
        naive = [
            lt.model_copy(
                update={"created_at": "2026-06-06T13:00:00", "id": lt.id + 100}
            )
            for lt in letters
        ]
        return outcome, [*letters, *naive], a, b

    monkeypatch.setattr(people, "read_local_letters", lax)
    payload = await personal(two, FINAL)
    assert payload["footer"]["letters"] == 1


@pytest.mark.asyncio
async def test_skipped_members_are_logged_once_per_reason_with_counts_only(
    two, monkeypatch
):
    def row(mid, name):
        return {
            "member_path": "x",
            "member_id": mid,
            "name": name,
            "tier": "full",
            "oshi": False,
            "title_key": None,
        }

    async def fake(service, sdir, year, *, now):
        return _overview_with(
            [
                row("58", "空野 ひかり"),
                row("58", "空野 ひかり"),
                row("58", "空野 ひかり"),
                row("998", "雲井 つばさ"),
                row("999", "森川 つむぎ"),
            ]
        )

    monkeypatch.setattr(recap, "build_members_overview", fake)
    with capture_logs() as logs:
        await personal(two, FINAL)
    skips = [e for e in logs if e["event"] == "memories_skip"]
    assert [(e["view"], e["reason"], e["count"]) for e in skips] == [
        ("personal", "repeated_member", 2),
        ("personal", "unknown_member", 2),
    ]
    assert all(
        set(e) <= {"event", "log_level", "view", "reason", "count"} for e in skips
    )
