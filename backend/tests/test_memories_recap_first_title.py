"""The overview's ``first`` title ("the one who's been with you longest").

It goes by her together days N, the number her memoir header shows
(``recap_inputs.together_of``): a member who was away for a while is not
titled over one who stayed the whole time. Members, folders and texts are
made up for these tests.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone

import pytest
import time_machine
from structlog.testing import capture_logs

from backend.services import app_state
from backend.services.memories import facts as mf
from backend.services.memories import index as mi
from backend.services.memories import memoir
from backend.services.memories import oshi as oshi_mod
from backend.services.memories import recap
from backend.services.memories import recap_inputs as ri
from backend.services.memories import subscription_state
from backend.tests.test_memories_recap import (
    HIKARI,
    SERVICE,
    SHIZUKU,
    SVC_NAME,
    TSUMUGI,
    m,
    write_room,
    write_subs,
)

NOW = datetime(2026, 12, 10, 12, 0, tzinfo=timezone(timedelta(hours=9)))
TEXT = (
    "今日もレッスンがんばったよ"  # the same words for everyone: no other title decides
)


def daily(first: date, last: date, start_id: int = 1) -> list[dict]:
    """One message at noon JST every day from ``first`` to ``last``."""
    rows, d, i = [], first, start_id
    while d <= last:
        rows.append(m(i, f"{d.isoformat()} 12:00", TEXT))
        d += timedelta(days=1)
        i += 1
    return rows


@pytest.fixture
def svc(tmp_path, monkeypatch):
    mi.set_db_path(tmp_path / "idx.db")
    app_state.set_db_path(tmp_path / "app.db")
    app_state.init_db()

    async def no_oshi(service):
        return set()

    monkeypatch.setattr(oshi_mod, "oshi_names", no_oshi)
    s = tmp_path / SVC_NAME
    s.mkdir()
    return s


async def overview(svc) -> dict[str, str | None]:
    with time_machine.travel(NOW, tick=False):
        o = await recap.build_members_overview(
            SERVICE, svc, 2026, now=datetime.now(timezone.utc)
        )
    return {x["name"]: x["title_key"] for x in o["members"]}


async def header_days(svc, name_norm) -> int | None:
    s = next(x for x in await mi.list_members(svc) if x.name_norm == name_norm)
    header = await memoir.memoir_header(
        SERVICE, svc, s, now=NOW.astimezone(timezone.utc)
    )
    return header["chips"]["subscription_days"]


def away_and_back(svc):
    """空野 ひかり since 2023-04-01, away from 2023-07 to 2025-03-09;
    海辺 しずく unbroken since 2024-01-15."""
    write_room(
        svc,
        HIKARI,
        daily(date(2023, 4, 1), date(2023, 6, 30))
        + daily(date(2025, 3, 10), date(2026, 12, 10), start_id=5000),
    )
    write_room(svc, SHIZUKU, daily(date(2024, 1, 15), date(2026, 12, 10)))
    write_subs(svc, {"34": "2023-04-01", "40": "2024-01-15"})


@pytest.mark.asyncio
async def test_a_member_who_stayed_holds_first_over_one_who_was_away(svc):
    away_and_back(svc)
    hikari = await header_days(svc, "空野ひかり")
    shizuku = await header_days(svc, "海辺しずく")
    assert hikari is not None and shizuku is not None and shizuku > hikari
    titles = await overview(svc)
    assert titles["海辺 しずく"] == "recap.titles.first"
    assert titles["空野 ひかり"] != "recap.titles.first"


@pytest.mark.asyncio
async def test_without_a_break_the_earliest_start_holds_first(svc):
    write_room(svc, HIKARI, daily(date(2023, 4, 1), date(2026, 12, 10)))
    write_room(svc, SHIZUKU, daily(date(2024, 1, 15), date(2026, 12, 10)))
    write_subs(svc, {"34": "2023-04-01", "40": "2024-01-15"})
    titles = await overview(svc)
    assert titles["空野 ひかり"] == "recap.titles.first"
    assert titles["海辺 しずく"] != "recap.titles.first"


def test_equal_days_go_to_the_earlier_start_and_more_days_lead():
    early = recap.first_metric(400, date(2023, 4, 1))
    late = recap.first_metric(400, date(2024, 1, 15))
    assert early is not None and late is not None and early > late
    more = recap.first_metric(401, date(2024, 1, 15))
    assert more is not None and more > early  # N leads, the start only breaks ties
    base = {t: None for t in recap.TITLE_ORDER}
    metrics = {"b": {**base, "first": late}, "a": {**base, "first": early}}
    # the star order puts "b" first: the earlier start still wins the tie of N
    assert recap.assign_titles(metrics, ["b", "a"]) == {"b": None, "a": "first"}


def test_a_hidden_chip_has_no_first_metric():
    assert recap.first_metric(None, date(2024, 1, 15)) is None  # until unknown
    assert recap.first_metric(0, date(2024, 1, 15)) is None  # N of 0: chip hidden
    assert recap.first_metric(300, None) is None  # no start


@pytest.mark.asyncio
async def test_a_member_without_a_start_is_never_titled_first(svc):
    write_room(svc, HIKARI, daily(date(2025, 6, 1), date(2026, 12, 10)))
    write_room(svc, TSUMUGI, daily(date(2024, 1, 15), date(2026, 12, 10)))
    write_subs(svc, {"34": "2025-06-01"})  # 森川 つむぎ has no start at all
    assert await header_days(svc, "森川つむぎ") is None
    with capture_logs() as logs:
        titles = await overview(svc)
    assert titles["森川 つむぎ"] != "recap.titles.first"
    assert titles["空野 ひかり"] == "recap.titles.first"
    assert [
        {k: v for k, v in e.items() if k not in ("event", "timestamp")}
        for e in logs
        if e["event"] == "recap.title_first"
    ] == [
        {
            "year": 2026,
            "with_days": 1,
            "without_days": 1,
            "top_days_shared": False,
            "decided_by": "days",
            "withheld": False,
            "log_level": "debug",
        }
    ]


@pytest.mark.asyncio
async def test_the_header_and_the_title_read_one_number(svc):
    away_and_back(svc)
    shown = await header_days(svc, "空野ひかり")
    s = next(x for x in await mi.list_members(svc) if x.name_norm == "空野ひかり")
    tagged = await mf.get_person_facts(svc, s)
    states = subscription_state.server_states(svc, view="recap")
    stats = recap._member_stats(
        s, tagged, 2026, NOW, states, ri.load_subscriptions(svc)
    )
    assert shown is not None and stats.together == shown
    assert stats.metrics["first"] == recap.first_metric(shown, date(2023, 4, 1))


@pytest.mark.asyncio
async def test_the_overview_is_built_again_when_subscriptions_change(svc):
    away_and_back(svc)
    assert (await overview(svc))["海辺 しずく"] == "recap.titles.first"
    # the app saw ひかり subscribed the whole time she was quiet: now she leads
    write_subs(
        svc,
        {"34": "2023-04-01", "40": "2024-01-15"},
        streaks={
            "34": [
                {
                    "start": "2023-04-01",
                    "seen_from": "2023-04-01",
                    "seen_to": "2026-12-10",
                }
            ]
        },
    )
    with capture_logs() as logs:
        titles = await overview(svc)
    outcomes = [e["outcome"] for e in logs if e["event"] == "recap.overview_cache"]
    assert outcomes == ["miss"]
    assert titles["空野 ひかり"] == "recap.titles.first"


# --- a listed member outside the titled tiers can withhold ``first`` -------------


def _seen(start: str) -> list[dict]:
    """A streak the app saw active from ``start`` to today."""
    return [{"start": start, "seen_from": start, "seen_to": "2026-12-10"}]


def two_titled(svc, tsumugi_start: str | None, tsumugi_since: date) -> None:
    """空野 ひかり (since 2024-06-01) and 海辺 しずく (since 2025-01-01) write
    every day; 森川 つむぎ wrote every day from ``tsumugi_since`` to the end of
    2025 and only five times in 2026 (tier ``none``), and the app saw her
    subscription active the whole time from ``tsumugi_start``."""
    write_room(svc, HIKARI, daily(date(2024, 6, 1), date(2026, 12, 10)))
    write_room(svc, SHIZUKU, daily(date(2025, 1, 1), date(2026, 12, 10)))
    write_room(
        svc,
        TSUMUGI,
        daily(tsumugi_since, date(2025, 12, 31))
        + daily(date(2026, 1, 1), date(2026, 1, 5), start_id=9000),
    )
    starts = {"34": "2024-06-01", "40": "2025-01-01"}
    streaks = {"34": _seen("2024-06-01"), "40": _seen("2025-01-01")}
    if tsumugi_start is not None:
        starts["50"] = tsumugi_start
        streaks["50"] = _seen(tsumugi_start)
    write_subs(svc, starts, streaks=streaks)


async def overview_rows(svc) -> tuple[dict[str, str | None], dict[str, str], dict]:
    """Titles by name, tiers by name and the ``recap.title_first`` breadcrumb."""
    with capture_logs() as logs:
        with time_machine.travel(NOW, tick=False):
            o = await recap.build_members_overview(
                SERVICE, svc, 2026, now=datetime.now(timezone.utc)
            )
    (crumb,) = [e for e in logs if e["event"] == "recap.title_first"]
    return (
        {x["name"]: x["title_key"] for x in o["members"]},
        {x["name"]: x["tier"] for x in o["members"]},
        crumb,
    )


@pytest.mark.asyncio
async def test_a_quiet_member_with_more_days_withholds_first(svc):
    two_titled(svc, "2023-04-01", date(2023, 4, 1))
    tsumugi = await header_days(svc, "森川つむぎ")
    hikari = await header_days(svc, "空野ひかり")
    assert tsumugi is not None and hikari is not None and tsumugi > hikari
    titles, tiers, crumb = await overview_rows(svc)
    assert tiers["森川 つむぎ"] == "none" and titles["森川 つむぎ"] is None
    assert "recap.titles.first" not in titles.values()
    # the other titles are given as if ``first`` did not exist
    assert titles["空野 ひかり"] == "recap.titles.longest"
    assert crumb["withheld"] is True


@pytest.mark.asyncio
async def test_a_quiet_member_with_fewer_days_changes_nothing(svc):
    two_titled(svc, "2025-06-01", date(2025, 6, 1))
    titles, tiers, crumb = await overview_rows(svc)
    assert tiers["森川 つむぎ"] == "none" and titles["森川 つむぎ"] is None
    assert titles["空野 ひかり"] == "recap.titles.first"
    assert titles["海辺 しずく"] == "recap.titles.longest"
    assert crumb["withheld"] is False


@pytest.mark.asyncio
async def test_an_equal_quiet_member_does_not_withhold_first(svc):
    two_titled(svc, "2024-06-01", date(2024, 6, 1))
    assert await header_days(svc, "森川つむぎ") == await header_days(svc, "空野ひかり")
    titles, _, crumb = await overview_rows(svc)
    assert titles["空野 ひかり"] == "recap.titles.first"
    assert titles["森川 つむぎ"] is None
    assert crumb["withheld"] is False


@pytest.mark.asyncio
async def test_a_quiet_member_without_a_start_does_not_withhold_first(svc):
    two_titled(svc, None, date(2023, 4, 1))
    assert await header_days(svc, "森川つむぎ") is None
    titles, tiers, crumb = await overview_rows(svc)
    assert tiers["森川 つむぎ"] == "none"
    assert titles["空野 ひかり"] == "recap.titles.first"
    assert crumb["withheld"] is False


def test_equal_days_withhold_first_only_for_a_quiet_member_who_started_earlier():
    """Of equal together days the earlier start leads (``first_metric``): a
    quiet member with the earlier start withholds ``first``, one with the
    later start does not."""
    titled = [recap.first_metric(400, date(2024, 6, 1))]
    earlier = recap.first_metric(400, date(2024, 4, 3))
    later = recap.first_metric(400, date(2024, 8, 1))
    assert recap.first_withheld(titled, [earlier]) is True
    assert recap.first_withheld(titled, [later]) is False
    assert recap.first_withheld(titled, [later, None]) is False


def test_nothing_is_withheld_without_a_titled_metric():
    quiet = [recap.first_metric(900, date(2023, 4, 1))]
    assert recap.first_withheld([], quiet) is False
    assert recap.first_withheld([None, None], quiet) is False


# --- the ``recap.title_first`` breadcrumb says what decided ----------------------

D1, D2 = date(2023, 4, 1), date(2024, 1, 15)


@pytest.mark.parametrize(
    ("rows", "holder", "withheld", "expected"),
    [
        # more days decide
        ([("a", 500, D2), ("b", 400, D1)], "a", False, (False, "days")),
        # the largest N is shared: the earlier start decides
        ([("a", 400, D1), ("b", 400, D2)], "a", False, (True, "start")),
        # the same N and the same start: the star order decides
        ([("a", 400, D1), ("b", 400, D1)], "b", False, (True, "order")),
        # a shared N below the top does not count as shared
        ([("a", 500, D1), ("b", 400, D1), ("c", 400, D2)], "a", False, (False, "days")),
        # a co-leader without a start has no metric: days alone decided
        ([("a", 400, D1), ("b", 400, None)], "a", False, (True, "days")),
        # no title
        ([("a", 400, D1)], None, False, (False, "none")),
        ([], None, False, (False, "none")),
        # withheld
        ([("a", 400, D1), ("b", 400, D2)], None, True, (True, "none")),
    ],
)
def test_first_decision_names_what_decided(rows, holder, withheld, expected):
    assert recap.first_decision(rows, holder, withheld) == expected


@pytest.mark.asyncio
async def test_the_breadcrumb_says_the_start_decided_a_shared_lead(svc):
    """Two members who wrote every day of the same stretch, subscribed on
    different days before it: the same N, the earlier start holds ``first``."""
    write_room(svc, HIKARI, daily(date(2025, 1, 1), date(2026, 12, 10)))
    write_room(svc, SHIZUKU, daily(date(2025, 1, 1), date(2026, 12, 10)))
    write_subs(svc, {"34": "2024-12-01", "40": "2024-12-20"})
    hikari = await header_days(svc, "空野ひかり")
    shizuku = await header_days(svc, "海辺しずく")
    assert hikari is not None and hikari == shizuku
    titles, _, crumb = await overview_rows(svc)
    assert titles["空野 ひかり"] == "recap.titles.first"
    assert crumb["top_days_shared"] is True and crumb["decided_by"] == "start"
    assert "tie_break" not in crumb


# --- a past year's ``first`` stops at that year (2026-12-20) ----------------------


async def overview_of(svc, year: int) -> tuple[dict[str, str | None], dict]:
    """Titles by name and the ``recap.title_first`` breadcrumb of ``year``."""
    with capture_logs() as logs:
        with time_machine.travel(NOW, tick=False):
            o = await recap.build_members_overview(
                SERVICE, svc, year, now=datetime.now(timezone.utc)
            )
    (crumb,) = [e for e in logs if e["event"] == "recap.title_first"]
    return {x["name"]: x["title_key"] for x in o["members"]}, crumb


def away_after_2025(svc) -> None:
    """空野 ひかり since 2023-04-01, every day to the end of 2025, then away
    until 2026-12-01; 海辺 しずく every day since 2024-01-15. By the end of
    2025 ひかり has more days; by today しずく has."""
    write_room(
        svc,
        HIKARI,
        daily(date(2023, 4, 1), date(2025, 12, 31))
        + daily(date(2026, 12, 1), date(2026, 12, 10), start_id=5000),
    )
    write_room(svc, SHIZUKU, daily(date(2024, 1, 15), date(2026, 12, 10)))
    write_subs(svc, {"34": "2023-04-01", "40": "2024-01-15"})


@pytest.mark.asyncio
async def test_a_past_year_gives_first_by_the_days_up_to_its_end(svc):
    away_after_2025(svc)
    # today's numbers (the header): しずく has been with the fan longer
    hikari = await header_days(svc, "空野ひかり")
    shizuku = await header_days(svc, "海辺しずく")
    assert hikari is not None and shizuku is not None and shizuku > hikari
    titles_2025, crumb_2025 = await overview_of(svc, 2025)
    assert titles_2025["空野 ひかり"] == "recap.titles.first"
    assert titles_2025["海辺 しずく"] != "recap.titles.first"
    assert crumb_2025["decided_by"] == "days"
    # the current year follows today's numbers
    titles_2026, _ = await overview_of(svc, 2026)
    assert titles_2026["海辺 しずく"] == "recap.titles.first"
    assert titles_2026["空野 ひかり"] != "recap.titles.first"


@pytest.mark.asyncio
async def test_a_past_years_member_stats_count_to_the_years_last_day(svc):
    away_after_2025(svc)
    s = next(x for x in await mi.list_members(svc) if x.name_norm == "海辺しずく")
    tagged = await mf.get_person_facts(svc, s)
    states = subscription_state.server_states(svc, view="recap")
    subs = ri.load_subscriptions(svc)
    past = recap._member_stats(s, tagged, 2025, NOW, states, subs)
    now = recap._member_stats(s, tagged, 2026, NOW, states, subs)
    # 2024-01-15 .. 2025-12-31 and 2024-01-15 .. 2026-12-10, every day
    assert past.together == (date(2025, 12, 31) - date(2024, 1, 15)).days + 1
    assert now.together == (date(2026, 12, 10) - date(2024, 1, 15)).days + 1
    assert now.together == await header_days(svc, "海辺しずく")


@pytest.mark.asyncio
async def test_a_member_who_started_after_the_year_has_no_first_metric(svc):
    write_room(svc, HIKARI, daily(date(2025, 1, 1), date(2026, 12, 10)))
    # 海辺 しずく wrote in 2025 before her stored start (2026-02-01)
    write_room(svc, SHIZUKU, daily(date(2025, 6, 1), date(2026, 12, 10)))
    write_subs(svc, {"34": "2025-01-01", "40": "2026-02-01"})
    s = next(x for x in await mi.list_members(svc) if x.name_norm == "海辺しずく")
    tagged = await mf.get_person_facts(svc, s)
    states = subscription_state.server_states(svc, view="recap")
    st = recap._member_stats(s, tagged, 2025, NOW, states, ri.load_subscriptions(svc))
    assert st.together is None and st.metrics["first"] is None


@pytest.mark.asyncio
async def test_the_withheld_rule_of_a_past_year_uses_the_bounded_days(svc):
    """2025: 空野 ひかり (since 2024-06-01) is titled; 森川 つむぎ wrote every
    day from 2023-04-01 to the end of 2024 and five times in January 2025
    (tier ``none`` that year). By the end of 2025 つむぎ has more days than
    ひかり, so ``first`` is withheld from the 2025 recap, even though ひかり
    has more days by today."""
    write_room(svc, HIKARI, daily(date(2024, 6, 1), date(2026, 12, 10)))
    write_room(svc, SHIZUKU, daily(date(2025, 1, 1), date(2026, 12, 10)))
    write_room(
        svc,
        TSUMUGI,
        daily(date(2023, 4, 1), date(2024, 12, 31))
        + daily(date(2025, 1, 1), date(2025, 1, 5), start_id=9000),
    )
    write_subs(svc, {"34": "2024-06-01", "40": "2025-01-01", "50": "2023-04-01"})
    titles, crumb = await overview_of(svc, 2025)
    assert titles["森川 つむぎ"] is None
    assert "recap.titles.first" not in titles.values()
    assert crumb["withheld"] is True and crumb["decided_by"] == "none"
