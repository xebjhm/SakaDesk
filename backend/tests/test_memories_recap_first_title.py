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
            "tie_break": False,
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
