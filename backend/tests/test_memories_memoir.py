"""Memoir member list and header (``backend/services/memories/memoir.py``)."""

from __future__ import annotations

import asyncio
import contextlib
import dataclasses
import json
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path

import pytest
import time_machine
from structlog.testing import capture_logs

from backend.services.memories import binder, memoir
from backend.services.memories import cards as c
from backend.services.memories import facts as mf
from backend.services.memories import index as mi
from backend.services.memories import oshi as oshi_mod
from backend.tests.memories_archive import msg, write_room, write_side_inputs

SERVICE = "hinatazaka46"
SVC_NAME = "日向坂46"
SORA_ROOM = "messages/34 空野 ひかり/58 空野 ひかり"
OLD_ROOM = "messages/40 雲井 つばさ/64 雲井 つばさ"
NEW_ROOM = "messages/94 雲井 つばさ/64 雲井 つばさ"
NOW = datetime(2026, 11, 10, 3, 0, tzinfo=timezone.utc)
NAMES = ("空野", "ひかり", "雲井", "つばさ")

ICONS = [
    {
        "kind": "thumbnail",
        "file": "thumbnail/a.jpg",
        "first_seen": "2025-01-01T00:00:00Z",
    },
    {
        "kind": "thumbnail",
        "file": "thumbnail/b.jpg",
        "first_seen": "2025-12-01T00:00:00Z",
    },
]


@pytest.fixture
def oshi(monkeypatch):
    """The fan's oshi names (``name_norm``); tests add to it."""
    names: set[str] = set()

    async def fake_oshi(service):
        return set(names)

    monkeypatch.setattr(oshi_mod, "oshi_names", fake_oshi)
    return names


@pytest.fixture
def svc(tmp_path, oshi):
    mi.set_db_path(tmp_path / "idx.db")
    sdir = tmp_path / "out" / SVC_NAME
    write_room(
        sdir,
        "34 空野 ひかり",
        "58 空野 ひかり",
        [
            msg(1, "2026-11-02T03:00:00Z", content="%%%ちゃん、おはよう☀️"),
            msg(2, "2026-11-03T03:00:00Z", content="今日も%%%に会えて嬉しい"),
            msg(
                3,
                "2026-11-04T03:00:00Z",
                "voice",
                media_duration=12.5,
                media_file="messages/34 空野 ひかり/58 空野 ひかり/voice/3.m4a",
            ),
            msg(
                4,
                "2026-11-05T03:00:00Z",
                "voice",
                media_duration=30.25,
                media_file="messages/34 空野 ひかり/58 空野 ひかり/voice/4.m4a",
            ),
        ],
    )
    write_room(
        sdir,
        "40 雲井 つばさ",
        "64 雲井 つばさ",
        [msg(1, "2024-07-24T03:00:00Z", content="はじめまして！")],
    )
    write_room(
        sdir,
        "94 雲井 つばさ",
        "64 雲井 つばさ",
        [msg(1, "2025-12-02T03:00:00Z", content="新しいお部屋だよ")],
        avatars=ICONS,
    )
    write_side_inputs(sdir, sub_starts={"34": "2026-11-01"})
    return sdir


async def person(sdir, name_norm):
    return next(s for s in await mi.list_members(sdir) if s.name_norm == name_norm)


# --- member list ------------------------------------------------------------------


@pytest.mark.asyncio
async def test_members_default_order_and_fields(svc):
    payload = await memoir.list_memoir_members(SERVICE, svc, now=NOW)
    rows = payload["members"]
    assert [r["name"] for r in rows] == ["空野 ひかり", "雲井 つばさ"]
    kumoi = rows[1]
    assert kumoi["member_path"] == f"{SVC_NAME}/{NEW_ROOM}"  # newest room
    assert kumoi["member_paths"] == [
        f"{SVC_NAME}/{OLD_ROOM}",
        f"{SVC_NAME}/{NEW_ROOM}",
    ]
    assert kumoi["member_id"] == "64"
    assert kumoi["avatar_url"].endswith("/profile_images/thumbnail/b.jpg")
    assert kumoi["oshi"] is False and kumoi["graduated"] is False
    assert rows[0]["avatar_url"] is None  # no archived icon


@pytest.mark.asyncio
async def test_members_put_oshi_first(svc, oshi):
    oshi.add("雲井つばさ")
    rows = (await memoir.list_memoir_members(SERVICE, svc, now=NOW))["members"]
    assert [r["name"] for r in rows] == ["雲井 つばさ", "空野 ひかり"]
    assert [r["oshi"] for r in rows] == [True, False]


@pytest.mark.asyncio
async def test_members_progress_matches_the_binder(svc):
    rows = (await memoir.list_memoir_members(SERVICE, svc, now=NOW))["members"]
    for row, name_norm in zip(rows, ("空野ひかり", "雲井つばさ")):
        s = await person(svc, name_norm)
        earned, total = c.progress_summary(
            await binder.evaluate_person(SERVICE, svc, s, now=NOW)
        )
        assert row["progress"] == {"earned": earned, "total": total}
        assert earned >= 1  # first message at least


@pytest.mark.asyncio
async def test_members_are_cached_until_oshi_or_day_changes(svc, oshi):
    def outcomes(logs):
        return [
            e["outcome"]
            for e in logs
            if e["event"] == "memories_view_cache" and e["view"] == "memoir_members"
        ]

    with capture_logs() as logs:
        first = await memoir.list_memoir_members(SERVICE, svc, now=NOW)
        again = await memoir.list_memoir_members(SERVICE, svc, now=NOW)
        oshi.add("雲井つばさ")
        await memoir.list_memoir_members(SERVICE, svc, now=NOW)
        await memoir.list_memoir_members(
            SERVICE, svc, now=datetime(2026, 11, 11, 3, tzinfo=timezone.utc)
        )
    assert first == again
    assert outcomes(logs) == ["miss", "hit", "miss", "miss"]
    listed = next(e for e in logs if e["event"] == "memories_memoir_members")
    assert listed["count"] == 2 and listed["oshi"] == 0
    for e in logs:
        assert not any(n in str(v) for v in e.values() for n in NAMES), e


@pytest.mark.asyncio
async def test_members_of_an_empty_service(tmp_path, oshi):
    mi.set_db_path(tmp_path / "idx.db")
    sdir = tmp_path / "out" / SVC_NAME
    sdir.mkdir(parents=True)
    assert await memoir.list_memoir_members(SERVICE, sdir, now=NOW) == {"members": []}


def _view_outcomes(logs, view):
    return [
        e["outcome"]
        for e in logs
        if e["event"] == "memories_view_cache" and e["view"] == view
    ]


@pytest.mark.asyncio
async def test_a_change_in_one_room_reevaluates_only_that_person(svc, monkeypatch):
    evaluated: list[str] = []
    real = binder._evaluate

    async def counting(service, sdir, summary, now, lapsed, subs=None):
        evaluated.append(summary.name_norm)
        return await real(service, sdir, summary, now, lapsed, subs)

    monkeypatch.setattr(binder, "_evaluate", counting)
    await memoir.list_memoir_members(SERVICE, svc, now=NOW)
    assert sorted(evaluated) == ["空野ひかり", "雲井つばさ"]
    evaluated.clear()
    write_room(  # a sync adds one message to her newest room
        svc,
        "94 雲井 つばさ",
        "64 雲井 つばさ",
        [
            msg(1, "2025-12-02T03:00:00Z", content="新しいお部屋だよ"),
            msg(2, "2026-11-09T03:00:00Z", content="また明日"),
        ],
    )
    with capture_logs() as logs:
        rows = (await memoir.list_memoir_members(SERVICE, svc, now=NOW))["members"]
    assert evaluated == ["雲井つばさ"]
    assert _view_outcomes(logs, "memoir_members") == ["miss"]
    assert sorted(_view_outcomes(logs, "binder")) == ["hit", "miss"]
    assert [r["name"] for r in rows] == ["空野 ひかり", "雲井 つばさ"]


@pytest.mark.asyncio
async def test_member_evaluations_run_with_bounded_concurrency(
    tmp_path, oshi, monkeypatch
):
    mi.set_db_path(tmp_path / "idx.db")
    sdir = tmp_path / "out" / SVC_NAME
    for k in range(6):
        write_room(
            sdir,
            f"{10 + k} メンバー{k}",
            f"{60 + k} メンバー{k}",
            [msg(1, "2025-01-01T03:00:00Z", content="こんにちは")],
        )
    active = peak = 0

    async def slow(
        service, sdir, summary, *, now, data_hash=None, lapsed=None, subs=None
    ):
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        await asyncio.sleep(0.01)
        active -= 1
        return {"progress": {"earned": 1, "total": 2}, "shelves": []}

    monkeypatch.setattr(binder, "binder_payload", slow)
    rows = (await memoir.list_memoir_members(SERVICE, sdir, now=NOW))["members"]
    assert len(rows) == 6
    assert all(r["progress"] == {"earned": 1, "total": 2} for r in rows)
    assert peak == memoir.EVAL_CONCURRENCY == 4


@pytest.mark.asyncio
async def test_a_failing_row_cancels_the_other_rows(svc, monkeypatch):
    cancelled = []

    async def payload(
        service, sdir, summary, *, now, data_hash=None, lapsed=None, subs=None
    ):
        if summary.name_norm == "空野ひかり":
            raise RuntimeError("boom")
        try:
            await asyncio.sleep(10)
        except asyncio.CancelledError:
            cancelled.append(summary.name_norm)
            raise
        return {}  # pragma: no cover - always cancelled

    monkeypatch.setattr(binder, "binder_payload", payload)
    with pytest.raises(RuntimeError, match="boom"):
        await memoir.list_memoir_members(SERVICE, svc, now=NOW)
    await asyncio.sleep(0)  # let the cancellation land
    assert cancelled == ["雲井つばさ"]


# --- header -----------------------------------------------------------------------


@pytest.mark.asyncio
async def test_header_chips(svc):
    s = await person(svc, "空野ひかり")
    with time_machine.travel(NOW, tick=False):
        now = datetime.now(timezone.utc)
        header = await memoir.memoir_header(SERVICE, svc, s, now=now)
    assert header["member_path"] == f"{SVC_NAME}/{SORA_ROOM}"
    assert header["name"] == "空野 ひかり" and header["graduated"] is False
    assert header["avatar_url"] is None
    assert header["chips"] == {
        "subscription_days": 10,  # 2026-11-01 .. 2026-11-10 inclusive
        "nickname_count": 2,
        "voice_seconds": 42.75,
    }


@pytest.mark.asyncio
async def test_header_chips_are_null_without_data(svc):
    s = await person(svc, "雲井つばさ")
    with capture_logs() as logs:
        header = await memoir.memoir_header(SERVICE, svc, s, now=NOW)
    assert header["chips"] == {
        "subscription_days": None,
        "nickname_count": None,
        "voice_seconds": None,
    }
    assert header["member_path"] == f"{SVC_NAME}/{NEW_ROOM}"
    assert header["avatar_url"].endswith("/thumbnail/b.jpg")
    hidden = next(e for e in logs if e["event"] == "memories_memoir_header")
    assert hidden["hidden"] == 3 and hidden["person"] == "64"


@pytest.mark.asyncio
async def test_header_hides_a_start_after_today(svc):
    s = await person(svc, "空野ひかり")
    before = datetime(2026, 10, 30, 3, tzinfo=timezone.utc)
    header = await memoir.memoir_header(SERVICE, svc, s, now=before)
    assert header["chips"]["subscription_days"] is None  # never 0 or negative
    first_day = datetime(2026, 10, 31, 15, 30, tzinfo=timezone.utc)  # 11-01 JST
    header = await memoir.memoir_header(SERVICE, svc, s, now=first_day)
    # her first message of the year comes on 11-02: until then the year has
    # no period and no day counts (the documented standstill)
    assert header["chips"]["subscription_days"] is None
    second_day = datetime(2026, 11, 2, 3, 30, tzinfo=timezone.utc)  # 11-02 JST
    header = await memoir.memoir_header(SERVICE, svc, s, now=second_day)
    assert header["chips"]["subscription_days"] == 2  # 11-01 counts again


def lapse(sdir, *groups):
    """The server reports these groups' subscriptions as no longer active."""
    (sdir / "sync_metadata.json").write_text(
        json.dumps({"server_groups": {g: {"is_active": False} for g in groups}}),
        encoding="utf-8",
    )


@pytest.mark.asyncio
async def test_an_unreadable_sync_metadata_logs_once_per_request(svc):
    (svc / "sync_metadata.json").write_text("{not json", encoding="utf-8")
    with capture_logs() as logs:
        payload = await memoir.list_memoir_members(SERVICE, svc, now=NOW)
    assert len(payload["members"]) == 2  # unreadable counts as running
    unreadable = [
        e
        for e in logs
        if e.get("reason") == "sync_metadata_unreadable" and e.get("view") == "binder"
    ]
    assert len(unreadable) == 1


@pytest.mark.asyncio
async def test_header_days_stop_at_her_last_message_once_ended(svc):
    s = await person(svc, "空野ひかり")
    lapse(svc, "34")
    header = await memoir.memoir_header(SERVICE, svc, s, now=NOW)
    # her last own message is 11-05 (JST): 2026-11-01 .. 2026-11-05 inclusive
    assert header["chips"]["subscription_days"] == 5


@pytest.mark.asyncio
async def test_header_days_stop_at_a_graduated_members_last_message(svc):
    s = dataclasses.replace(await person(svc, "空野ひかり"), graduated=True)
    header = await memoir.memoir_header(SERVICE, svc, s, now=NOW)
    assert header["chips"]["subscription_days"] == 5


@pytest.mark.asyncio
async def test_header_cache_follows_the_subscription_state(svc):
    s = await person(svc, "空野ひかり")
    with capture_logs() as logs:
        running = await memoir.memoir_header(SERVICE, svc, s, now=NOW)
        lapse(svc, "34")
        ended = await memoir.memoir_header(SERVICE, svc, s, now=NOW)
    assert running["chips"]["subscription_days"] == 10
    assert ended["chips"]["subscription_days"] == 5
    assert _view_outcomes(logs, "memoir_header") == ["miss", "miss"]
    assert memoir.HEADER_VERSION == 3


@pytest.mark.asyncio
async def test_header_chips_are_cached_and_aggregated_off_the_loop(svc, monkeypatch):
    s = await person(svc, "空野ひかり")
    loop_thread = threading.get_ident()
    threads: list[int] = []
    real = memoir.aggregate

    def spy(facts):
        threads.append(threading.get_ident())
        return real(facts)

    monkeypatch.setattr(memoir, "aggregate", spy)
    tomorrow = datetime(2026, 11, 11, 3, tzinfo=timezone.utc)
    with capture_logs() as logs:
        first = await memoir.memoir_header(SERVICE, svc, s, now=NOW)
        again = await memoir.memoir_header(SERVICE, svc, s, now=NOW)
        later = await memoir.memoir_header(SERVICE, svc, s, now=tomorrow)
    assert first == again
    assert later["chips"]["subscription_days"] == 11
    assert _view_outcomes(logs, "memoir_header") == ["miss", "hit", "miss"]
    assert len(threads) == 2 and loop_thread not in threads


# --- a view built from a failed read is never stored ------------------------------


def _views(logs):
    return [
        (e["view"], e["outcome"], e.get("reason"))
        for e in logs
        if e["event"] == "memories_view_cache"
    ]


def _fail_room(monkeypatch, room_name):
    real = mf.facts_in_range

    def query(sdir, mdir, *a, **k):
        if Path(mdir).name == room_name:
            raise sqlite3.OperationalError("disk I/O error")
        return real(sdir, mdir, *a, **k)

    monkeypatch.setattr(mf, "facts_in_range", query)


@pytest.mark.asyncio
async def test_a_member_list_over_a_failed_binder_is_never_stored(svc, monkeypatch):
    whole = await memoir.list_memoir_members(SERVICE, svc, now=NOW)
    vc_rows = _cache_rows()
    _clear_cache()
    with monkeypatch.context() as mp:
        _fail_room(mp, "58 空野 ひかり")
        with capture_logs() as logs:
            bad = await memoir.list_memoir_members(SERVICE, svc, now=NOW)
    assert bad["members"][0]["progress"] != whole["members"][0]["progress"]
    got = _views(logs)
    assert ("memoir_members", "transient", "facts_read_failed") in got
    assert ("binder", "transient", "facts_read_failed") in got
    assert ("binder", "miss", None) in got  # her healthy neighbour is stored
    assert {v for v, o, _ in got if o == "miss"} == {"binder"}
    with capture_logs() as logs:
        good = await memoir.list_memoir_members(SERVICE, svc, now=NOW)
        await memoir.list_memoir_members(SERVICE, svc, now=NOW)
    assert good == whole and _cache_rows() == vc_rows
    assert _views(logs)[-1] == ("memoir_members", "hit", None)


@pytest.mark.asyncio
async def test_a_header_built_from_a_failed_fact_read_is_never_stored(svc, monkeypatch):
    s = await person(svc, "空野ひかり")
    with monkeypatch.context() as mp:
        _fail_room(mp, "58 空野 ひかり")
        with capture_logs() as logs:
            bad = await memoir.memoir_header(SERVICE, svc, s, now=NOW)
    assert bad["chips"]["nickname_count"] is None
    assert _views(logs) == [("memoir_header", "transient", "facts_read_failed")]
    with capture_logs() as logs:
        good = await memoir.memoir_header(SERVICE, svc, s, now=NOW)
        await memoir.memoir_header(SERVICE, svc, s, now=NOW)
    assert good["chips"]["nickname_count"] == 2
    assert _views(logs) == [
        ("memoir_header", "miss", None),
        ("memoir_header", "hit", None),
    ]


def _cache_rows():
    with contextlib.closing(mi._connect()) as conn:
        return sorted(
            conn.execute("SELECT view, key, data_hash FROM memories_view_cache")
        )


def _clear_cache():
    with contextlib.closing(mi._connect()) as conn, conn:
        conn.execute("DELETE FROM memories_view_cache")


# --- "together for N days" leaves out the days without a subscription -------------

GAP_NOW = datetime(2026, 11, 10, 3, 0, tzinfo=timezone.utc)  # 2026-11-10 JST


def _daily_msgs(first, last, start_id=1):
    from datetime import timedelta

    out, d, i = [], first, start_id
    while d <= last:
        out.append(msg(i, f"{d.isoformat()}T03:00:00Z", content="おはよう"))
        d += timedelta(days=1)
        i += 1
    return out


@pytest.fixture
def gap(tmp_path, oshi):
    """空野 ひかり since 2026-01-01, daily, but nothing in May 2026."""
    from datetime import date

    mi.set_db_path(tmp_path / "idx.db")
    sdir = tmp_path / "out" / SVC_NAME
    rows = _daily_msgs(date(2026, 1, 1), date(2026, 4, 30))
    rows += _daily_msgs(date(2026, 6, 1), date(2026, 11, 10), start_id=500)
    write_room(sdir, "34 空野 ひかり", "58 空野 ひかり", rows)
    write_side_inputs(sdir, sub_starts={"34": "2026-01-01"})
    return sdir


@pytest.mark.asyncio
async def test_header_days_leave_out_an_inferred_break(gap):
    s = await person(gap, "空野ひかり")
    with capture_logs() as logs:
        header = await memoir.memoir_header(SERVICE, gap, s, now=GAP_NOW)
    # 2026-01-01 .. 2026-11-10 is 314 days; May (31 days) was not subscribed
    assert header["chips"]["subscription_days"] == 283
    days = [e for e in logs if e["event"] == "memories_memoir_days"]
    assert days == [
        {
            "event": "memories_memoir_days",
            "log_level": "debug",
            "person": "58",
            "calendar": 314,
            "days": 283,
            "left_out": {"off": 31},
            "off_by_rule": {"inferred": 31},
            "tail_off_by_rule": {},
            "proven_extra": 0,
        }
    ]


@pytest.mark.asyncio
async def test_header_days_are_rebuilt_when_the_subscription_history_changes(gap):
    s = await person(gap, "空野ひかり")
    with capture_logs() as logs:
        before = await memoir.memoir_header(SERVICE, gap, s, now=GAP_NOW)
        # the app saw the subscription active from Jan 1 to today: May is proven
        write_side_inputs(
            gap,
            sub_starts={"34": "2026-01-01"},
            streaks={
                "34": [
                    {
                        "start": "2026-01-01",
                        "seen_from": "2026-01-01",
                        "seen_to": "2026-11-10",
                    }
                ]
            },
        )
        s = await person(gap, "空野ひかり")
        after = await memoir.memoir_header(SERVICE, gap, s, now=GAP_NOW)
    assert before["chips"]["subscription_days"] == 283
    assert after["chips"]["subscription_days"] == 314  # May is proven subscribed
    assert _view_outcomes(logs, "memoir_header") == ["miss", "miss"]


@pytest.mark.asyncio
async def test_header_days_stand_still_in_january_until_her_first_message(gap):
    from datetime import date

    write_side_inputs(gap, sub_starts={"34": "2027-01-01"})
    s = await person(gap, "空野ひかり")
    assert binder.subscription_start(s) == date(2027, 1, 1)
    jan3 = datetime(2027, 1, 3, 3, 0, tzinfo=timezone.utc)
    header = await memoir.memoir_header(SERVICE, gap, s, now=jan3)
    assert header["chips"]["subscription_days"] is None  # N is 0: no 2027 message yet


@pytest.mark.asyncio
async def test_header_days_are_hidden_without_a_parsable_start(gap):
    s = dataclasses.replace(
        await person(gap, "空野ひかり"), subscription_start="2026-13-01"
    )
    header = await memoir.memoir_header(SERVICE, gap, s, now=GAP_NOW)
    assert header["chips"]["subscription_days"] is None


@pytest.mark.asyncio
async def test_header_days_are_hidden_when_the_last_day_is_unknown(tmp_path, oshi):
    mi.set_db_path(tmp_path / "idx.db")
    sdir = tmp_path / "out" / SVC_NAME
    # no own message of hers and no sighting: the last day is unknown
    write_room(sdir, "34 空野 ひかり", "58 空野 ひかり", [])
    write_side_inputs(sdir, sub_starts={"34": "2026-11-01"})
    lapse(sdir, "34")
    s = await person(sdir, "空野ひかり")
    header = await memoir.memoir_header(SERVICE, sdir, s, now=GAP_NOW)
    assert header["chips"]["subscription_days"] is None


@pytest.fixture
def short_gap(tmp_path, oshi):
    """空野 ひかり since 2026-01-01, daily, but nothing on May 1..3 (too short to infer)."""
    from datetime import date

    mi.set_db_path(tmp_path / "idx.db")
    sdir = tmp_path / "out" / SVC_NAME
    rows = _daily_msgs(date(2026, 1, 1), date(2026, 4, 30))
    rows += _daily_msgs(date(2026, 5, 4), date(2026, 11, 10), start_id=500)
    write_room(sdir, "34 空野 ひかり", "58 空野 ひかり", rows)
    write_side_inputs(sdir, sub_starts={"34": "2026-01-01"})
    return sdir


def _streak(start, seen_from, seen_to):
    return {"start": start, "seen_from": seen_from, "seen_to": seen_to}


async def _days(sdir):
    s = await person(sdir, "空野ひかり")
    with capture_logs() as logs:
        header = await memoir.memoir_header(SERVICE, sdir, s, now=GAP_NOW)
    (line,) = [e for e in logs if e["event"] == "memories_memoir_days"]
    return header["chips"]["subscription_days"], line["left_out"]


@pytest.mark.asyncio
async def test_header_days_without_a_break_equal_the_calendar(short_gap):
    assert await _days(short_gap) == (314, {})  # three quiet days are her silence


@pytest.mark.asyncio
async def test_header_days_leave_out_a_recorded_break(short_gap):
    write_side_inputs(
        short_gap,
        sub_starts={"34": "2026-01-01"},
        streaks={
            "34": [
                _streak("2026-01-01", "2026-01-01", "2026-04-30"),
                _streak("2026-05-04", "2026-05-04", "2026-11-10"),
            ]
        },
    )
    assert await _days(short_gap) == (311, {"off": 3})


@pytest.mark.asyncio
async def test_header_days_leave_out_an_evidence_break(short_gap):
    write_side_inputs(
        short_gap,
        sub_starts={"34": "2026-01-01"},
        streaks={"34": [_streak("2026-05-04", "2026-06-01", "2026-11-10")]},
    )
    assert await _days(short_gap) == (311, {"off": 3})


@pytest.mark.asyncio
async def test_header_cache_follows_the_stated_active_state(gap):
    s = await person(gap, "空野ひかり")
    with capture_logs() as logs:
        await memoir.memoir_header(SERVICE, gap, s, now=GAP_NOW)
        (gap / "sync_metadata.json").write_text(
            json.dumps({"server_groups": {"34": {"is_active": True}}}), encoding="utf-8"
        )
        await memoir.memoir_header(SERVICE, gap, s, now=GAP_NOW)
    assert _view_outcomes(logs, "memoir_header") == ["miss", "miss"]


@pytest.mark.asyncio
async def test_a_header_built_over_an_unreadable_history_is_never_stored(
    gap, monkeypatch
):
    from backend.services.memories import subscriptions as subs_mod

    s = await person(gap, "空野ひかり")
    real = subs_mod._read_strict

    def unreadable(path):
        if path.name == "subscriptions.json":
            raise subs_mod._Unreadable from PermissionError()
        return real(path)

    with monkeypatch.context() as mp:
        mp.setattr(subs_mod, "_read_strict", unreadable)
        with capture_logs() as logs:
            await memoir.memoir_header(SERVICE, gap, s, now=GAP_NOW)
    assert _views(logs) == [("memoir_header", "transient", "subscriptions_unreadable")]
    with capture_logs() as logs:
        await memoir.memoir_header(SERVICE, gap, s, now=GAP_NOW)
    assert _views(logs) == [("memoir_header", "miss", None)]


# --- days the app saw the subscription active always count -----------------------


def _seen_34(sdir, start, seen_to):
    write_side_inputs(
        sdir,
        sub_starts={"34": "2026-11-01"},
        streaks={"34": [_streak(start, start, seen_to)]},
    )


@pytest.mark.asyncio
async def test_header_days_count_the_proven_days_after_her_last_message(svc):
    _seen_34(svc, "2026-11-01", "2026-11-08")
    lapse(svc, "34")
    s = await person(svc, "空野ひかり")
    with capture_logs() as logs:
        header = await memoir.memoir_header(SERVICE, svc, s, now=NOW)
    # her last own message is 11-05, the app saw the subscription until 11-08
    assert header["chips"]["subscription_days"] == 8
    (line,) = [e for e in logs if e["event"] == "memories_memoir_days"]
    assert (line["calendar"], line["days"], line["proven_extra"]) == (8, 8, 3)
    assert line["left_out"] == {}


@pytest.mark.asyncio
async def test_header_shows_the_first_day_when_it_is_proven(svc):
    _seen_34(svc, "2026-11-01", "2026-11-01")
    s = await person(svc, "空野ひかり")
    first_day = datetime(2026, 10, 31, 15, 30, tzinfo=timezone.utc)  # 11-01 JST
    header = await memoir.memoir_header(SERVICE, svc, s, now=first_day)
    assert header["chips"]["subscription_days"] == 1


def _together_skips(logs):
    return [
        e
        for e in logs
        if e["event"] == "memories_skip" and e.get("view") == "memoir_header"
    ]


@pytest.mark.asyncio
async def test_a_hidden_chip_without_a_start_leaves_a_trace(gap):
    s = dataclasses.replace(await person(gap, "空野ひかり"), subscription_start=None)
    with capture_logs() as logs:
        await memoir.memoir_header(SERVICE, gap, s, now=GAP_NOW)
    assert _together_skips(logs) == [
        {
            "event": "memories_skip",
            "log_level": "debug",
            "view": "memoir_header",
            "person": "58",
            "reason": "together_no_start",
        }
    ]
    assert not any(e["event"] == "memories_memoir_days" for e in logs)


@pytest.mark.asyncio
async def test_a_hidden_chip_without_a_last_day_leaves_a_trace(tmp_path, oshi):
    mi.set_db_path(tmp_path / "idx.db")
    sdir = tmp_path / "out" / SVC_NAME
    write_room(sdir, "34 空野 ひかり", "58 空野 ひかり", [])
    write_side_inputs(sdir, sub_starts={"34": "2026-11-01"})
    lapse(sdir, "34")
    s = await person(sdir, "空野ひかり")
    with capture_logs() as logs:
        await memoir.memoir_header(SERVICE, sdir, s, now=GAP_NOW)
    assert [e["reason"] for e in _together_skips(logs)] == ["together_until_unknown"]


@pytest.mark.asyncio
async def test_a_counted_chip_leaves_no_skip(gap):
    s = await person(gap, "空野ひかり")
    with capture_logs() as logs:
        await memoir.memoir_header(SERVICE, gap, s, now=GAP_NOW)
    assert _together_skips(logs) == []


@pytest.mark.asyncio
async def test_a_member_list_build_reads_the_subscription_history_once(
    svc, monkeypatch
):
    from backend.services.memories import subscriptions as subs_mod

    write_room(
        svc, "50 月丘 みのり", "70 月丘 みのり", [msg(1, "2026-01-05T03:00:00Z")]
    )
    reads = []
    real = subs_mod.streaks_of

    def counting(groups):
        reads.append(1)
        return real(groups)

    monkeypatch.setattr(subs_mod, "streaks_of", counting)
    with capture_logs() as logs:
        rows = (await memoir.list_memoir_members(SERVICE, svc, now=NOW))["members"]
    assert len(rows) == 3
    assert sorted(_view_outcomes(logs, "binder")) == ["miss", "miss", "miss"]
    assert len(reads) == 1


@pytest.mark.asyncio
async def test_memoir_and_personal_poster_read_one_period_helper(svc, monkeypatch):
    """The memoir's together days and the personal poster's reach take the
    decided period of a year from ``recap_inputs.year_period``, the one
    recipe, so the two can never drift. The header goes through
    ``memoir._chips``, the function that builds its chip, so the test fails
    when the header stops using the shared recipe."""
    from backend.services.memories import recap_inputs as ri
    from backend.services.memories import recap_personal, subscription_state

    real = ri.year_period
    calls: list[tuple[str, int]] = []

    def spy(summary, tagged, year, now, si, standing):
        calls.append((summary.name_norm, year))
        return real(summary, tagged, year, now, si, standing)

    monkeypatch.setattr(ri, "year_period", spy)
    s = await person(svc, "空野ひかり")
    tagged = await mf.get_person_facts(svc, s)
    states = subscription_state.server_states(svc, view=binder.VIEW)
    si = ri.streak_inputs(ri.load_subscriptions(svc), s)
    with time_machine.travel(NOW, tick=False):
        now = datetime.now(timezone.utc)
        start = binder.subscription_start(s)
        ended = binder.person_ended(s, tagged, states.lapsed, streaks=si.streaks)
        chips, together = memoir._chips(s, tagged, start, now, ended, states, si)
        header_years = [y for _, y in calls]
        reach = recap_personal._reach(
            ri.load_subscriptions(svc), s, tagged, 2026, now, states
        )
    assert header_years == list(range(start.year, 2027)) and 2026 in header_years
    assert together is not None and chips["subscription_days"] == together.days
    assert calls[len(header_years) :] == [("空野ひかり", 2026)]
    from backend.services.memories.reach import person_standing

    standing = person_standing(s, tagged, states)
    assert reach.period == real(s, tagged, 2026, now, si, standing)
