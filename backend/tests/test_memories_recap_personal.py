"""The personal year poster's rules (spec 2026-12-18 recap posters §4.2-§4.3)."""

from __future__ import annotations

import dataclasses
import json
from datetime import date, datetime, timedelta, timezone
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
from backend.services.memories import subscription_state
from backend.services.memories.cards import Card, CardYear, MessageKey
from backend.services.memories.recap_period import Streak, build_period
from backend.tests.contract_fixture import CONTRACT_DIR, check_contract
from backend.tests.memories_facts import daily, tag_facts
from backend.tests.test_memories_recap import (
    FINAL,
    PARTIAL,
    SERVICE,
    SVC_NAME,
    fail_facts,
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


def reach(
    days,
    *,
    year=2026,
    today=date(2027, 1, 2),
    start=None,
    streaks=(),
    graduated=False,
    last_own=None,
) -> rp.Reach:
    """Her reach from the recap's own period rule over her message ``days``."""
    counts = {date.fromisoformat(d) if isinstance(d, str) else d: 1 for d in days}
    period = build_period(
        year,
        today,
        counts,
        subscription_start=start,
        streaks=streaks,
        known_starts=[s.start for s in streaks],
    )
    return rp.Reach(
        period,
        min(today, date(year, 12, 31)),
        graduated,
        last_own if last_own is not None else max(counts, default=None),
    )


def decided(r: rp.Reach, ended: bool) -> rp.Reach:
    """``r`` with its period's ``ended`` as the shared decision gave it."""
    assert r.period is not None
    return dataclasses.replace(r, period=dataclasses.replace(r.period, ended=ended))


def all_year(year=2026) -> rp.Reach:
    """Subscribed every day of the year, still receiving (a message every day)."""
    first = date(year, 1, 1)
    return reach(
        [first + timedelta(days=i) for i in range(365)],
        year=year,
        today=date(year + 1, 1, 2),
    )


def inputs(
    members=(HIKARI,),
    cards=None,
    starts=None,
    letters=(),
    first=None,
    oyasumi=0,
    year=2026,
    phase="final",
    reaches=None,
) -> rp.PersonalInputs:
    members = tuple(members)
    return rp.PersonalInputs(
        year=year,
        phase=phase,
        members=members,
        cards=cards or {},
        starts=starts or {},
        letters=tuple(letters),
        first_message=first,
        oyasumi=oyasumi,
        reach=reaches
        if reaches is not None
        else {mm.member_id: all_year(year) for mm in members},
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


# --- an anniversary needs the fan still receiving her messages (§4.2) -----------------


def every(first: str, last: str, step: int = 2) -> list[date]:
    """A message every ``step`` days from ``first`` to ``last`` (JST dates)."""
    a, b = date.fromisoformat(first), date.fromisoformat(last)
    return [a + timedelta(days=i) for i in range(0, (b - a).days + 1, step)]


def anniv_on(day: str, member_reach: rp.Reach) -> rp.PersonalInputs:
    return inputs(
        cards={"58": [card("anniv.y2", day), card("anniv.d500", day)]},
        reaches={"58": member_reach},
    )


def test_an_anniversary_after_the_subscription_lapsed_is_dropped():
    # she wrote every other day until March, then nothing: the period ended in March
    lapsed = reach(every("2026-01-01", "2026-03-31"))
    inp = anniv_on("2026-07-24", lapsed)
    assert rp.collect_events(inp) == []
    assert rp.unreached_anniversaries(inp) == {"anniv_unsubscribed": 2}


def test_an_anniversary_after_a_graduation_is_dropped():
    # the period is still open (her last message is ten days before the year's end),
    # so only her graduation bounds the date: after her last own message
    days = every("2026-01-01", "2026-12-21")
    late = "2026-12-25"
    graduated = anniv_on(late, reach(days, graduated=True))
    staying = anniv_on(late, reach(days))
    assert rp.collect_events(graduated) == []
    assert rp.unreached_anniversaries(graduated) == {"anniv_after_graduation": 2}
    assert [e.kind for e in rp.collect_events(staying)] == ["anniv", "anniv"]
    assert rp.unreached_anniversaries(staying) == {}


def test_a_quiet_but_subscribed_stretch_keeps_the_anniversary():
    # a month without a message around the date, proven subscribed by a recorded streak
    days = [d for d in every("2026-01-01", "2026-12-31") if d.month != 7]
    proven = Streak(date(2025, 1, 1), date(2025, 1, 1), date(2026, 12, 31))
    inp = anniv_on("2026-07-24", reach(days, start=date(2025, 1, 1), streaks=[proven]))
    assert [e.day for e in rp.collect_events(inp)] == [date(2026, 7, 24)] * 2
    assert rp.unreached_anniversaries(inp) == {}


def test_left_and_joined_again_keeps_the_stretches_and_drops_the_gap():
    days = every("2026-01-01", "2026-04-30") + every("2026-09-01", "2026-12-31")
    streaks = [
        Streak(date(2025, 1, 1), date(2025, 1, 1), date(2026, 4, 30)),
        Streak(date(2026, 9, 1), date(2026, 9, 1), date(2026, 12, 31)),
    ]
    back = reach(days, start=date(2025, 1, 1), streaks=streaks)
    in_gap = anniv_on("2026-06-15", back)
    after = anniv_on("2026-10-10", back)
    assert rp.collect_events(in_gap) == []
    assert rp.unreached_anniversaries(in_gap) == {"anniv_unsubscribed": 2}
    assert [e.day for e in rp.collect_events(after)] == [date(2026, 10, 10)] * 2


def test_the_bound_applies_to_anniversaries_only():
    lapsed = reach(every("2026-01-01", "2026-03-31"))
    inp = inputs(
        cards={"58": [card("count.voice_hour", "2026-07-24")]}, reaches={"58": lapsed}
    )
    assert [e.kind for e in rp.collect_events(inp)] == ["voice_hour"]


def test_a_member_without_a_reach_has_no_anniversary():
    inp = inputs(cards={"58": [card("anniv.y2", "2026-07-24")]}, reaches={})
    assert rp.collect_events(inp) == []
    assert rp.unreached_anniversaries(inp) == {"anniv_no_period": 1}


# --- the poster reads the decided "ended" (reach.period_ended) ------------------------


def test_this_year_subscribed_now_keeps_an_anniversary_in_a_long_silence():
    today = date(2026, 7, 30)
    # her last message is 2026-03-31: by silence alone the period has ended
    silent = reach(every("2026-01-01", "2026-03-31"), today=today)
    assert silent.period is not None and silent.period.ended
    inp = anniv_on("2026-07-24", silent)
    assert rp.collect_events(inp) == []  # the silence rule alone: dropped
    running = anniv_on("2026-07-24", decided(silent, False))
    assert [e.day for e in rp.collect_events(running)] == [date(2026, 7, 24)] * 2
    assert rp.unreached_anniversaries(running) == {}


def test_this_year_ended_per_the_server_drops_the_days_after_her_last_message():
    today = date(2026, 7, 30)
    # she wrote until 2026-07-25: five days ago, the period has not ended by silence
    recent = reach(every("2026-01-01", "2026-07-25", step=1), today=today)
    assert recent.period is not None and not recent.period.ended
    assert [e.kind for e in rp.collect_events(anniv_on("2026-07-27", recent))] == [
        "anniv",
        "anniv",
    ]
    ended = anniv_on("2026-07-27", decided(recent, True))
    assert rp.collect_events(ended) == []
    assert rp.unreached_anniversaries(ended) == {"anniv_unsubscribed": 2}


def test_a_reach_without_a_message_has_no_period():
    s = mi.MemberSummary("x", "x", ("r",), ("58",), ("34",), None, None, False)
    subs = rp.ri.Subscriptions({}, {}, unreadable=False)
    now = datetime(2026, 7, 30, 3, 0, tzinfo=timezone.utc)
    r = rp._reach(subs, s, [], 2026, now, subscription_state.NO_STATES)
    assert r.period is None and r.last_own is None


def test_every_poster_anniversary_is_an_earned_card_of_the_binder():
    """One fixture through both views: the poster keeps a subset of the binder."""
    start = date(2025, 1, 1)  # 2026 holds y1 (01-01) and d500 (05-15)
    left, back, today = date(2026, 4, 30), date(2026, 7, 1), date(2026, 7, 30)
    facts = daily(start, (left - start).days + 1) + daily(back, 29, 5000)
    streaks = [Streak(start, start, left), Streak(back, back, date(2026, 7, 29))]
    cards = cards_mod.evaluate(
        cards_mod.CardInputs(
            facts=tag_facts(facts, "room"),
            today=today,
            subscription_start=start,
            birthday=None,
            graduated=False,
            letters=(),
            avatar_changes=(),
        )
    )
    earned = {c.date: c.key for c in cards if c.shelf == "anniversary" and c.earned}
    # a running subscription: the binder earns both, the gap does not count
    assert earned[date(2026, 1, 1)] == "anniv.y1"
    assert earned[date(2026, 5, 15)] == "anniv.d500"
    days = sorted({f.jst_date for f in facts if f.jst_date.year == 2026})
    r = reach(days, today=today, start=start, streaks=streaks)
    inp = inputs(cards={"58": cards}, reaches={"58": decided(r, False)})
    poster = [e for e in rp.collect_events(inp) if e.kind == "anniv"]
    assert all(earned.get(e.day) is not None for e in poster)  # a subset
    # the recorded not-subscribed May leaves d500 off the poster only
    assert [(e.key, e.n, e.day) for e in poster] == [
        ("anniv.years", 1, date(2026, 1, 1))
    ]
    assert rp.unreached_anniversaries(inp) == {"anniv_unsubscribed": 1}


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
        reach=dict(reversed(list(forward.reach.items()))),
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
HIKARI_SPARSE = [
    m(1, "2025-11-02 21:00", "こんばんは"),
    m(2, "2026-01-01 00:30", "あけましておめでとう"),
    m(3, "2026-08-01 21:00", "おやすみ"),
]
# a message on each anniversary's day: the fan was receiving her messages then
HIKARI_ROWS = [*HIKARI_SPARSE, m(4, "2026-07-24 21:00", "おつかれさま")]
SHIZUKU_ROWS = [
    m(11, "2026-03-02 20:00", "はじめまして"),
    m(13, "2026-06-08 20:00", "ありがとう"),
    m(12, "2026-07-01 20:00", "またね"),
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
    write_room(svc, SHIZUKU_ROOM, SHIZUKU_ROWS)
    write_subs(svc, {"34": "2024-07-24", "40": "2026-03-01"})
    return svc


def checked(fake):
    """``fake`` (an overview builder) as ``recap.members_overview_checked``."""

    async def run(*a, **k):
        return await fake(*a, **k), True

    return run


async def personal(svc, when):
    with time_machine.travel(when, tick=False):
        payload, _ = await rp.personal_poster_checked(
            SERVICE, svc, 2026, now=datetime.now(timezone.utc)
        )
        return payload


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
    write_room(
        two, SHIZUKU_ROOM, [*SHIZUKU_ROWS, m(14, "2026-12-20 20:00", "おめでとう")]
    )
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
        [*HIKARI_ROWS, m(6, "2026-09-01 21:00", "%%%ひみつ%%%")],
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
async def test_an_ended_subscription_misses_the_cache(two):
    await personal(two, FINAL)
    (two / "sync_metadata.json").write_text(
        json.dumps({"server_groups": {"34": {"is_active": False}}}), encoding="utf-8"
    )
    with capture_logs() as logs:
        await personal(two, FINAL)
    assert [e["outcome"] for e in logs if e["event"] == "recap.personal"] == ["miss"]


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


# --- cross-layer contract -------------------------------------------------------------

PERSONAL_CONTRACT = CONTRACT_DIR / "personal_v1.json"


@pytest.mark.asyncio
async def test_personal_contract_fixture_for_the_frontend(two, tmp_path, request):
    """Real personal poster payloads for the frontend's contract test (``personal_v1.json``).

    The JSON is committed and read by ``recap/contract.test.ts``. When the
    payload changes, this test fails and leaves the file alone; regenerate it
    with ``SAKADESK_UPDATE_CONTRACT=1`` (see ``backend/tests/contract_fixture.py``),
    review the diff and commit it.
    """
    posters = {
        "two_partial": await personal(two, PARTIAL),
        "two_final": await personal(two, FINAL),
    }
    # Both started on the same day, and しずく wrote on the shared anniversary:
    # one merged entry carries the counted_from note.
    write_subs(two, {"34": "2024-07-24", "40": "2024-07-24"})
    write_room(
        two, SHIZUKU_ROOM, [*SHIZUKU_ROWS, m(15, "2026-07-24 20:00", "おめでとう🎉")]
    )
    posters["two_merged"] = await personal(two, FINAL)
    single = tmp_path / "single" / SVC_NAME
    single.mkdir(parents=True)
    # twenty short letters, ten of them in June: a month-only letter_month entry
    short_text = "ありがとう🌸"  # invented; checked absent below
    short_letters = [
        {
            "id": 100 + i,
            "text": short_text,
            "created_at": f"2026-{6 if i < 10 else 9:02d}-{1 + i % 10:02d}T12:00:00Z",
        }
        for i in range(20)
    ]
    write_room(
        single,
        HIKARI_ROOM,
        HIKARI_ROWS,
        letters=[
            {"id": 7, "text": LONG_LETTER, "created_at": "2026-05-05T13:00:00Z"},
            *short_letters,
        ],
    )
    write_subs(single, {"34": "2024-07-24"})
    posters["single"] = await personal(single, FINAL)
    few = tmp_path / "few" / SVC_NAME
    few.mkdir(parents=True)
    write_room(few, HIKARI_ROOM, [m(1, "2026-08-01 21:00", "おやすみ")])
    posters["not_offered"] = await personal(few, FINAL)

    assert posters["two_partial"]["phase"] == "partial"
    assert posters["two_final"]["offered"] and posters["two_final"]["people"] == 2
    assert any(
        e["note"] == {"key": "counted_from", "date": "2024-07-24"}
        for e in posters["two_merged"]["entries"]
    )
    assert posters["single"]["single"] == {"member_id": "58", "name": "空野 ひかり"}
    assert any(
        e["month_only"] and e["members"] == [] for e in posters["single"]["entries"]
    )
    assert posters["not_offered"]["offered"] is False
    assert posters["not_offered"]["entries"] == []
    text = json.dumps(posters, ensure_ascii=False, indent=1, sort_keys=True) + "\n"
    assert str(tmp_path) not in text
    # no letter text in the payload: neither the long letter nor the short ones
    for letter_text in (LONG_LETTER, "ゆき", short_text, "ありがとう"):
        assert letter_text not in text
    check_contract(PERSONAL_CONTRACT, text, request.node.nodeid)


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


@pytest.mark.asyncio
async def test_an_anniversary_after_her_messages_stopped_is_left_out_and_logged(two):
    # without the July message her year reads as lapsed from January to August
    write_room(
        two,
        HIKARI_ROOM,
        HIKARI_SPARSE,
        letters=[{"id": 7, "text": LONG_LETTER, "created_at": "2026-05-05T13:00:00Z"}],
    )
    with capture_logs() as logs:
        payload = await personal(two, FINAL)
    assert "anniv.years" not in {e["key"] for e in payload["entries"]}
    skips = [e for e in logs if e["event"] == "memories_skip"]
    assert [(e["view"], e["reason"], e["count"]) for e in skips] == [
        ("personal", "anniv_unsubscribed", 1)
    ]
    assert all(
        set(e) <= {"event", "log_level", "view", "reason", "count"} for e in skips
    )


@pytest.mark.asyncio
async def test_a_graduated_members_anniversary_after_her_last_message_is_left_out(
    two, monkeypatch
):
    real = mi.list_members_checked

    async def graduated(sdir):
        listed, whole = await real(sdir)
        return [
            dataclasses.replace(s, graduated=True) if s.member_ids[0] == "58" else s
            for s in listed
        ], whole

    monkeypatch.setattr(mi, "list_members_checked", graduated)
    write_room(
        two,
        HIKARI_ROOM,
        [*HIKARI_SPARSE[:2], m(5, "2026-07-20 21:00", "ありがとう")],
    )
    with capture_logs() as logs:
        payload = await personal(two, FINAL)
    assert "anniv.years" not in {e["key"] for e in payload["entries"]}
    assert ("personal", "anniv_after_graduation", 1) in [
        (e["view"], e["reason"], e["count"])
        for e in logs
        if e["event"] == "memories_skip"
    ]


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

    async def fake(service, sdir, year, *, now, states=None, subs=None, listing=None):
        return _overview_with(
            [
                row("58", "空野 ひかり"),
                row("58", "空野 ひかり"),
                row("999", "雲井 つばさ"),
            ]
        )

    monkeypatch.setattr(recap, "members_overview_checked", checked(fake))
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
        outcome, letters, a, b, error_type = real(*args, **kwargs)
        naive = [
            lt.model_copy(
                update={"created_at": "2026-06-06T13:00:00", "id": lt.id + 100}
            )
            for lt in letters
        ]
        return outcome, [*letters, *naive], a, b, error_type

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

    async def fake(service, sdir, year, *, now, states=None, subs=None, listing=None):
        return _overview_with(
            [
                row("58", "空野 ひかり"),
                row("58", "空野 ひかり"),
                row("58", "空野 ひかり"),
                row("998", "雲井 つばさ"),
                row("999", "森川 つむぎ"),
            ]
        )

    monkeypatch.setattr(recap, "members_overview_checked", checked(fake))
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


@pytest.mark.asyncio
async def test_this_year_the_poster_keeps_an_anniversary_after_her_last_message(two):
    """End to end: the current year, quiet since Aug 1, decided from the archive."""
    write_subs(two, {"34": "2024-09-15", "40": "2026-03-01"})
    y2 = (cards_mod.anniversary_date(date(2024, 9, 15), 2).isoformat(), "anniv.years")
    assert y2[0] == "2026-09-15"  # after her last message, 2026-08-01
    running = await personal(two, PARTIAL)  # no stated state: still subscribed
    assert y2 in {(e["date"], e["key"]) for e in running["entries"]}
    (two / "sync_metadata.json").write_text(
        json.dumps({"server_groups": {"34": {"is_active": False}}}), encoding="utf-8"
    )
    with capture_logs() as logs:
        ended = await personal(two, PARTIAL)
    assert y2 not in {(e["date"], e["key"]) for e in ended["entries"]}
    assert any(
        e["event"] == "memories_skip" and e.get("reason") == "anniv_unsubscribed"
        for e in logs
    )


# --- a read that failed is never remembered ------------------------------------------


def _outcomes(logs):
    return [e["outcome"] for e in logs if e["event"] == "recap.personal"]


@pytest.mark.asyncio
async def test_a_failed_overview_read_is_never_remembered(two, monkeypatch):
    with monkeypatch.context() as mp:
        fail_facts(mp, rooms=[SHIZUKU_ROOM])
        with capture_logs() as logs:
            bad = await personal(two, FINAL)
    assert bad["people"] == 1  # one damaged room does not block the others
    assert _outcomes(logs) == ["uncacheable"]
    with capture_logs() as logs:
        again = await personal(two, FINAL)
    assert again["people"] == 2
    assert _outcomes(logs) == ["miss"]


@pytest.mark.asyncio
async def test_a_failed_person_read_is_never_remembered(two, monkeypatch):
    now = FINAL.astimezone(timezone.utc)
    healthy = await recap.build_members_overview(SERVICE, two, 2026, now=now)

    async def overview(*a, **k):
        return healthy, True  # the overview read every room

    with monkeypatch.context() as mp:
        mp.setattr(recap, "members_overview_checked", overview)
        fail_facts(mp, rooms=[SHIZUKU_ROOM])
        with capture_logs() as logs:
            bad = await personal(two, FINAL)
    assert _outcomes(logs) == ["uncacheable"]
    assert [
        (e["reason"], e["rooms"], e["scan"])
        for e in logs
        if e["event"] == "recap.read_incomplete"
    ] == [("facts_read_failed", 1, "personal")]
    with capture_logs() as logs:
        again = await personal(two, FINAL)
    assert _outcomes(logs) == ["miss"]
    assert again != bad  # her cards are back


# --- Japan's date: 00:00-08:59 JST is the day before on the UTC calendar -------------


@pytest.mark.asyncio
async def test_an_anniversary_enters_the_poster_from_midnight_in_japan(two):
    y2 = cards_mod.anniversary_date(date(2024, 7, 24), 2)  # ひかり's second year
    after_midnight = datetime(y2.year, y2.month, y2.day, 0, 30, tzinfo=JST)
    assert after_midnight.astimezone(timezone.utc).date() < y2
    payload = await personal(two, after_midnight)
    assert (y2.isoformat(), "anniv.years") in {
        (e["date"], e["key"]) for e in payload["entries"]
    }


@pytest.mark.asyncio
async def test_the_last_sighting_leaves_the_poster_as_it_was(two, monkeypatch):
    """The card keeps y2 earned up to the last sighting; the poster's own per-day
    check still leaves it out, so the poster is the one 0.5.0 drew."""
    from backend.services.memories import binder

    write_subs(
        two,
        {"34": "2024-09-15", "40": "2026-03-01"},
        streaks={
            "34": [
                {
                    "start": "2024-09-15",
                    "seen_from": "2026-01-05",
                    "seen_to": "2026-09-20",
                }
            ]
        },
    )
    (two / "sync_metadata.json").write_text(
        json.dumps({"server_groups": {"34": {"is_active": False}}}), encoding="utf-8"
    )
    y2 = ("2026-09-15", "anniv.years")  # after her last message, 2026-08-01
    with capture_logs() as logs:
        sighted = await personal(two, PARTIAL)
    assert y2 not in {(e["date"], e["key"]) for e in sighted["entries"]}
    assert [
        (e["view"], e["decided_by"]) for e in logs if e["event"] == "memories_reach"
    ] == [("personal", "sighting")]
    real = binder.person_ended

    def without_sighting(summary, tagged, lapsed, *, streaks):
        return real(summary, tagged, lapsed, streaks=())

    monkeypatch.setattr(binder, "person_ended", without_sighting)
    recap._scan_cache.clear()
    as_before = await personal(two, PARTIAL)
    assert sighted == as_before


@pytest.mark.asyncio
async def test_an_unreadable_letters_file_is_served_but_not_cached(two, monkeypatch):
    """A letters file that could not be read (0.5.1 L1) leaves the poster
    unstored: the next open reads it again."""
    from backend.services import letters_local
    from backend.services.archive_urls import ArchiveReadError

    real = letters_local.read_archive_json

    def locked(output_dir, path):
        if path.name == "letters.json":
            raise ArchiveReadError("unreadable", error_type="PermissionError")
        return real(output_dir, path)

    monkeypatch.setattr(letters_local, "read_archive_json", locked)
    with capture_logs() as logs:
        await personal(two, FINAL)
        await personal(two, FINAL)
    outcomes = [e["outcome"] for e in logs if e["event"] == "recap.personal"]
    assert outcomes == ["uncacheable", "uncacheable"]
    incomplete = [e for e in logs if e["event"] == "recap.read_incomplete"]
    assert {e["reason"] for e in incomplete} == {"letters_unreadable"}
