"""回憶扭蛋 gacha (``backend/services/memories/gacha.py``)."""

from __future__ import annotations

import asyncio
import contextlib
import json
import random
import threading
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone

import pytest
from structlog.testing import capture_logs

from backend.services import app_state
from backend.services.memories import gacha, people
from backend.services.memories import index as mi
from backend.services.memories import oshi as oshi_mod
from backend.services.memories import user_store as us
from backend.services.memories.cards import MessageKey
from backend.services.memories.view_cache import contains_text
from backend.tests.memories_archive import msg, write_room, write_side_inputs
from backend.tests.test_memories_cards import fact

SERVICE = "hinatazaka46"
SVC_NAME = "日向坂46"
ROOM_A = "messages/34 空野 ひかり/58 空野 ひかり"
ROOM_B = "messages/35 海辺 しずく/60 海辺 しずく"
R = "room"
NOW = datetime(2026, 11, 10, 3, 0, tzinfo=timezone.utc)  # JST 2026-11-10 12:00
TODAY = date(2026, 11, 10)
PROMO = "詳細はコチラ https://example.jp/live"
SECRET_TEXT = "ないしょの言葉🌙"
SALT = "00c0ffee12345678"


def media(i, ts, type_="picture", *, room=ROOM_A, **extra):
    ext = {"picture": "jpg", "video": "mp4", "voice": "m4a"}[type_]
    path = f"{room}/{type_}/{i}.{ext}".replace("/", "\\")
    return msg(i, ts, type_, media_file=path, **extra)


@pytest.fixture(autouse=True)
def no_oshi(monkeypatch):
    async def fake(service):
        return set()

    monkeypatch.setattr(oshi_mod, "oshi_names", fake)


@pytest.fixture
def svc(tmp_path, monkeypatch):
    mi.set_db_path(tmp_path / "idx.db")
    app_state.set_db_path(tmp_path / "app.db")
    app_state.init_db()
    app_state.set_prefs({us.SALT_PREF: SALT})  # deterministic draws
    out = tmp_path / "out"
    sdir = out / SVC_NAME
    monkeypatch.setattr(people, "output_dir", lambda: out)
    write_room(
        sdir,
        "34 空野 ひかり",
        "58 空野 ひかり",
        [
            msg(1, "2024-05-01T03:00:00Z", content=SECRET_TEXT),
            msg(2, "2024-05-02T03:00:00Z", content=PROMO),
            media(3, "2024-05-03T03:00:00Z", "voice", media_duration=12.0),
            media(4, "2024-05-04T03:00:00Z", "picture"),
            msg(5, "2024-05-04T15:02:00Z", content="日付が変わったね"),  # 00:02 JST
        ],
    )
    write_room(
        sdir,
        "35 海辺 しずく",
        "60 海辺 しずく",
        [msg(10, "2025-01-01T03:00:00Z", content="あけおめ", fav=True)],
    )
    return sdir


def keys(pool):
    return {(c.room, c.fact.id): (c.rarity, c.reason) for c in pool}


# --- classify ---------------------------------------------------------------------------


def classify(f, *, bday=None, anniv=frozenset(), last=None, room=R):
    return gacha.classify(
        f, birthday_md=bday, anniversaries=anniv, last_key=last, room=room
    )


def test_classify_every_reason():
    assert classify(fact(1, "2024-01-01 00:00")) == ("sr", "midnight")
    assert classify(fact(1, "2024-01-01 00:05:59")) == ("sr", "midnight")
    assert classify(fact(1, "2024-01-01 00:06")) == ("n", "message")
    assert classify(fact(1, "2024-05-01 12:00"), bday=(5, 1)) == ("sr", "birthday")
    anniv = frozenset({date(2025, 7, 24), date(2026, 7, 24)})
    assert classify(fact(1, "2025-07-24 12:00"), anniv=anniv) == (
        "sr",
        "sub_anniversary",
    )
    assert classify(fact(1, "2026-07-24 12:00"), anniv=anniv) == (
        "sr",
        "sub_anniversary",
    )
    last = MessageKey(R, 7)
    assert classify(fact(7, "2024-01-01 12:00"), last=last) == ("sr", "last_message")
    assert classify(fact(7, "2024-01-01 12:00"), last=last, room="other") == (
        "n",
        "message",
    )
    assert classify(fact(1, "2024-01-01 12:00", nick=True)) == ("r", "nickname")
    fav = replace(fact(1, "2024-01-01 12:00"), favorited=True)
    assert classify(fav) == ("r", "favorite")
    assert classify(fact(1, "2024-01-01 12:00", "voice")) == ("r", "voice")
    assert classify(fact(1, "2024-01-01 12:00", "picture")) == ("n", "photo")
    assert classify(fact(1, "2024-01-01 12:00", "video")) == ("n", "photo")
    assert classify(fact(1, "2024-01-01 12:00")) == ("n", "message")


def test_classify_first_match_order():
    # A midnight voice is SR/midnight, not R/voice.
    assert classify(fact(1, "2024-01-01 00:01", "voice")) == ("sr", "midnight")
    # Midnight beats birthday; birthday beats a nickname.
    assert classify(fact(1, "2024-05-01 00:01"), bday=(5, 1)) == ("sr", "midnight")
    assert classify(fact(1, "2024-05-01 12:00", nick=True), bday=(5, 1)) == (
        "sr",
        "birthday",
    )
    # Nickname beats favourite beats voice.
    f = replace(fact(1, "2024-01-01 12:00", "voice", nick=True), favorited=True)
    assert classify(f) == ("r", "nickname")
    assert classify(replace(f, has_nickname=False)) == ("r", "favorite")


def test_classify_feb29_birthday():
    assert classify(fact(1, "2024-02-29 12:00"), bday=(2, 29)) == ("sr", "birthday")
    assert classify(fact(1, "2025-02-28 12:00"), bday=(2, 29)) == ("sr", "birthday")
    assert classify(fact(1, "2024-02-28 12:00"), bday=(2, 29)) == ("n", "message")


def test_classify_promo_is_never_sr():
    last = MessageKey(R, 7)
    promo = fact(7, "2024-01-01 00:01", promo=True)
    assert classify(promo, last=last, bday=(1, 1))[0] != "sr"


# --- draw -------------------------------------------------------------------------------


def cand(i, rarity="n", score=0, room=R):
    return gacha.Candidate(room, fact(i, "2024-01-01 12:00"), rarity, "message", score)


def test_draw_is_deterministic_and_order_free():
    pool = [cand(i, ("sr", "r", "n")[i % 3]) for i in range(50)]
    assert gacha.draw(pool, 12345) == gacha.draw(pool, 12345)
    assert gacha.draw(list(reversed(pool)), 12345) == gacha.draw(pool, 12345)
    assert len({gacha.draw(pool, s) for s in range(20)}) > 1


def test_draw_empty_pool():
    assert gacha.draw([], 1) is None


def _seed_rolling(predicate):
    return next(s for s in range(10_000) if predicate(random.Random(s).random()))


def test_draw_tier_falls_down_when_empty():
    seed = _seed_rolling(lambda x: x < 0.03)  # rolls SR
    pool = [cand(1, "r"), cand(2, "n")]
    with capture_logs() as logs:
        got = gacha.draw(pool, seed)
    assert got is not None and got.rarity == "r"
    assert any(
        e.get("event") == "memories_select"
        and e.get("view") == "gacha"
        and e.get("fallback") == "tier_empty"
        for e in logs
    )
    # SR and R empty: falls to N.
    assert gacha.draw([cand(2, "n")], seed).rarity == "n"


@pytest.mark.parametrize(
    ("lo", "hi", "tier"),
    [(0.0, 0.06, "sr"), (0.06, 0.30, "r"), (0.30, 1.0, "n")],
)
def test_draw_rolls_n70_r24_sr6(lo, hi, tier):
    """A full pool returns the rolled tier: SR below 0.06, R to 0.30, N above."""
    pool = [cand(1, "sr"), cand(2, "r"), cand(3, "n")]
    near_lo = _seed_rolling(lambda x: lo <= x < lo + 0.01)
    near_hi = _seed_rolling(lambda x: hi - 0.01 <= x < hi)
    assert gacha.draw(pool, near_lo).rarity == tier
    assert gacha.draw(pool, near_hi).rarity == tier


def test_draw_tier_falls_up_when_lower_tiers_empty():
    seed = _seed_rolling(lambda x: x >= 0.3)  # rolls N
    assert gacha.draw([cand(1, "sr")], seed).rarity == "sr"
    assert gacha.draw([cand(1, "sr"), cand(2, "r")], seed).rarity == "r"


def test_draw_weighting_prefers_high_scores():
    pool = [cand(1, "n", score=2000), cand(2, "n", score=0)]
    wins = {1: 0, 2: 0}
    for s in range(2000):
        wins[gacha.draw(pool, s).fact.id] += 1
    assert wins[1] > wins[2] * 3
    # A negative or missing score still has weight 1.
    assert gacha.weight(-50) == 1 and gacha.weight(None) == 1
    assert gacha.weight(10_000) == 10


def test_tier_odds_constants():
    assert gacha.TIER_ODDS == (("sr", 0.06), ("r", 0.24), ("n", 0.70))
    assert (gacha.MAX_PULLS, gacha.HISTORY_LIMIT, gacha.RECENT_DAYS) == (3, 60, 30)
    assert gacha.MIN_POOL_AFTER_RECENT == 10


def test_seed_for_is_stable_and_salted():
    a = gacha.seed_for("0123456789abcdef", SERVICE, TODAY, 0)
    assert a == gacha.seed_for("0123456789abcdef", SERVICE, TODAY, 0)
    assert a != gacha.seed_for("0123456789abcdef", SERVICE, TODAY, 1)
    assert a != gacha.seed_for("fedcba9876543210", SERVICE, TODAY, 0)
    assert a != gacha.seed_for("0123456789abcdef", SERVICE, TODAY + timedelta(1), 0)


def test_score_of():
    assert gacha.score_of(fact(1, "2024-01-01 12:00", importance=300)) == 300
    assert gacha.score_of(fact(1, "2024-01-01 12:00", importance=None)) == 0
    assert (
        gacha.score_of(replace(fact(1, "2024-01-01 12:00", "picture"), photo_score=55))
        == 55
    )
    assert gacha.score_of(fact(1, "2024-01-01 12:00", "picture")) == 0
    assert gacha.score_of(fact(1, "2024-01-01 12:00", "voice", duration=20.5)) == 120.5
    assert gacha.score_of(fact(1, "2024-01-01 12:00", "voice")) == 100


def ids_of(cands):
    return sorted(c.fact.id for c in cands)


def test_exclude_recent_always_drops_todays_pulls():
    pool = [cand(i) for i in range(5)]  # far below the 10-item floor
    assert ids_of(gacha.exclude_recent(pool, {(R, 0), (R, 1)}, [])) == [2, 3, 4]
    # The window cannot cut a pool already at or under 10.
    assert ids_of(gacha.exclude_recent(pool, {(R, 0)}, [(R, 2)])) == [1, 2, 3, 4]
    # Only when today's pulls are the whole pool may one repeat.
    with capture_logs() as logs:
        assert gacha.exclude_recent([cand(0)], {(R, 0)}, []) == [cand(0)]
    assert logs == [
        {
            "event": "memories_select",
            "log_level": "info",
            "view": "gacha",
            "fallback": "today_repeat",
            "count": 1,
        }
    ]


def test_exclude_recent_trims_the_window_oldest_first():
    pool = [cand(i) for i in range(14)]
    window = [(R, 5), (R, 6), (R, 5), (R, 7), (R, 99), (R, 8)]  # newest first
    # 14 - today's 1 = 13 -> room for 3 window exclusions: the newest 5, 6, 7.
    with capture_logs() as logs:
        kept = gacha.exclude_recent(pool, {(R, 0)}, window)
    assert ids_of(kept) == [1, 2, 3, 4, 8, 9, 10, 11, 12, 13]
    assert logs[-1] == {
        "event": "memories_select",
        "log_level": "info",
        "view": "gacha",
        "fallback": "window_trimmed",
        "count": 13,
        "excluded": 3,
        "repeatable": 1,
    }
    # A window that fits is excluded whole, without a log.
    with capture_logs() as logs:
        kept = gacha.exclude_recent(pool, set(), [(R, 5), (R, 6)])
    assert ids_of(kept) == [0, 1, 2, 3, 4, 7, 8, 9, 10, 11, 12, 13] and logs == []


def test_window_keys_newest_first_and_bounded():
    def p(d, i, mid):
        return us.GachaPull(SERVICE, d, i, R, mid, "n", "message", NOW)

    pulls = [
        p(TODAY - timedelta(days=30), 0, 1),  # outside the window
        p(TODAY - timedelta(days=29), 0, 2),
        p(TODAY - timedelta(days=1), 0, 3),
        p(TODAY - timedelta(days=1), 1, 4),
        p(TODAY, 0, 5),  # today's are handled separately
    ]
    assert gacha.window_keys(pulls, TODAY) == [(R, 4), (R, 3), (R, 2)]


# --- pool -------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_build_pool_classifies_and_excludes_promo(svc):
    with capture_logs() as logs:
        pool = await gacha.build_pool(SERVICE, svc, today=TODAY)
    got = keys(pool)
    assert (ROOM_A, 2) not in got  # promo is never drawn
    assert got == {
        (ROOM_A, 1): ("n", "message"),
        (ROOM_A, 3): ("r", "voice"),
        (ROOM_A, 4): ("n", "photo"),
        (ROOM_A, 5): ("sr", "midnight"),
        (ROOM_B, 10): ("r", "favorite"),
    }
    summary = [e for e in logs if e.get("event") == "memories_gacha"]
    assert summary[-1] == {
        "event": "memories_gacha",
        "log_level": "info",
        "op": "pool",
        "count": 5,
        "sr": 1,
        "r": 2,
        "n": 2,
    }


@pytest.mark.asyncio
async def test_build_pool_is_cached_without_text(svc):
    await gacha.build_pool(SERVICE, svc, today=TODAY)
    with capture_logs() as logs:
        again = await gacha.build_pool(SERVICE, svc, today=TODAY)
    assert any(
        e.get("event") == "memories_view_cache" and e.get("outcome") == "hit"
        for e in logs
    )
    assert len(again) == 5 and all(c.fact is not None for c in again)
    with contextlib.closing(mi._connect()) as c:
        (blob,) = c.execute(
            "SELECT payload FROM memories_view_cache WHERE view='gacha_pool'"
        ).fetchone()
    assert not contains_text(json.loads(blob))
    assert SECRET_TEXT not in blob and "あけおめ" not in blob


@pytest.mark.asyncio
async def test_build_pool_sr_signals(tmp_path, monkeypatch):
    mi.set_db_path(tmp_path / "idx.db")
    out = tmp_path / "out"
    sdir = out / SVC_NAME
    monkeypatch.setattr(people, "output_dir", lambda: out)
    write_room(
        sdir,
        "34 空野 ひかり",
        "58 空野 ひかり",
        [
            msg(1, "2025-05-01T03:00:00Z", content="誕生日ありがとう"),  # birthday
            msg(2, "2025-07-24T03:00:00Z", content="一周年"),  # anniversary k=1
            msg(3, "2026-07-24T03:00:00Z", content="二周年"),  # anniversary k=2
            msg(4, "2026-08-01T03:00:00Z", content="最後です"),  # graduated: last
        ],
    )
    write_side_inputs(
        sdir,
        birthdays={"空野ひかり": "2002-05-01"},
        sub_starts={"34": "2024-07-24"},
        closed_groups=["34"],
    )
    got = keys(await gacha.build_pool(SERVICE, sdir, today=TODAY))
    assert got == {
        (ROOM_A, 1): ("sr", "birthday"),
        (ROOM_A, 2): ("sr", "sub_anniversary"),
        (ROOM_A, 3): ("sr", "sub_anniversary"),
        (ROOM_A, 4): ("sr", "last_message"),
    }


@pytest.mark.asyncio
async def test_graduated_promo_last_fact_is_not_sr(tmp_path, monkeypatch):
    mi.set_db_path(tmp_path / "idx.db")
    out = tmp_path / "out"
    sdir = out / SVC_NAME
    monkeypatch.setattr(people, "output_dir", lambda: out)
    write_room(
        sdir,
        "34 空野 ひかり",
        "58 空野 ひかり",
        [
            msg(1, "2026-07-31T03:00:00Z", content="ありがとう"),
            msg(2, "2026-08-01T03:00:00Z", content=PROMO),  # her real last: promo
        ],
    )
    write_side_inputs(sdir, closed_groups=["34"])
    got = keys(await gacha.build_pool(SERVICE, sdir, today=TODAY))
    # 1 is not her last message, so it must not be labelled so.
    assert got == {(ROOM_A, 1): ("n", "message")}


# --- pull / state -----------------------------------------------------------------------


@pytest.mark.asyncio
async def test_three_pulls_then_none(svc):
    results = [
        await gacha.pull(SERVICE, svc, now=NOW + timedelta(minutes=i)) for i in range(3)
    ]
    assert [r["pulls_left"] for r in results] == [2, 1, 0]
    assert [r["pull"]["pull_index"] for r in results] == [0, 1, 2]
    with capture_logs() as logs:
        assert await gacha.pull(SERVICE, svc, now=NOW) is None
    assert any(
        e.get("outcome") == "no_pulls_left" and e.get("event") == "memories_gacha"
        for e in logs
    )


@pytest.mark.asyncio
async def test_pull_payload_and_logs(svc):
    with capture_logs() as logs:
        body = await gacha.pull(SERVICE, svc, now=NOW)
    p = body["pull"]
    assert set(p) == {
        "jst_date",
        "pull_index",
        "rarity",
        "reason",
        "pulled_at",
        "message",
    }
    assert p["jst_date"] == "2026-11-10"
    assert p["pulled_at"] == "2026-11-10T03:00:00Z"
    m = p["message"]
    assert m["member_path"].startswith(SVC_NAME + "/")
    if m["type"] == "text":
        assert m["text"]
    salt = us.gacha_salt()
    seed = gacha.seed_for(salt, SERVICE, TODAY, 0)
    blob = json.dumps(logs, ensure_ascii=False, default=str)
    assert salt not in blob and str(seed) not in blob
    for word in (SECRET_TEXT, "あけおめ", "日付が変わったね", "空野", "海辺", str(svc)):
        assert word not in blob
    summary = [
        e for e in logs if e.get("event") == "memories_gacha" and e.get("op") == "pull"
    ]
    assert summary[-1]["pull_index"] == 0
    assert summary[-1]["message_id"] == m["id"]
    assert {"rarity", "reason", "score"} <= set(summary[-1])
    assert salt not in json.dumps(body, ensure_ascii=False)


@pytest.mark.asyncio
async def test_same_draws_after_restart_at_every_index(svc, tmp_path):
    def history_rows():
        us.record_gacha_pull(
            SERVICE,
            TODAY - timedelta(days=3),
            room=ROOM_A,
            message_id=4,
            rarity="n",
            reason="photo",
            now=NOW,
            max_pulls=3,
        )

    def summary(body):
        p = body["pull"]
        m = p["message"]
        return (
            p["rarity"],
            p["reason"],
            p["jst_date"],
            p["pull_index"],
            m["room"],
            m["id"],
        )

    history_rows()  # a non-empty no-repeat window
    first = [await gacha.pull(SERVICE, svc, now=NOW) for _ in range(3)]
    salt = us.gacha_salt()
    # "Restart": a fresh app-state DB with the same persisted salt and history,
    # and a cold view cache.
    app_state.set_db_path(tmp_path / "app2.db")
    app_state.init_db()
    app_state.set_prefs({us.SALT_PREF: salt})
    history_rows()
    mi.set_db_path(tmp_path / "idx2.db")
    later = NOW + timedelta(hours=5)
    second = [await gacha.pull(SERVICE, svc, now=later) for _ in range(3)]
    assert [summary(b) for b in first] == [summary(b) for b in second]
    assert [summary(b)[3] for b in first] == [0, 1, 2]


@pytest.mark.asyncio
async def test_jst_day_boundary_resets_pulls(svc):
    late = datetime(2026, 11, 10, 14, 59, tzinfo=timezone.utc)  # JST 11-10 23:59
    for i in range(3):
        await gacha.pull(SERVICE, svc, now=late)
    assert (await gacha.gacha_state(SERVICE, svc, now=late))["pulls_left"] == 0
    assert await gacha.pull(SERVICE, svc, now=late) is None
    midnight = datetime(2026, 11, 10, 15, 0, tzinfo=timezone.utc)  # JST 11-11 00:00
    state = await gacha.gacha_state(SERVICE, svc, now=midnight)
    assert state["pulls_left"] == 3 and state["today"] == []
    assert len(state["history"]) == 3
    body = await gacha.pull(SERVICE, svc, now=midnight)
    assert body["pull"]["jst_date"] == "2026-11-11"


def test_racing_last_pull_records_one_row(svc, monkeypatch):
    for i in range(2):
        asyncio.run(gacha.pull(SERVICE, svc, now=NOW))
    real = us.record_gacha_pull
    barrier = threading.Barrier(2, timeout=10)

    def gated(*a, **kw):
        barrier.wait()  # both clicks have counted 2 pulls before either inserts
        return real(*a, **kw)

    monkeypatch.setattr(us, "record_gacha_pull", gated)
    results: list[object] = []

    def click():
        results.append(asyncio.run(gacha.pull(SERVICE, svc, now=NOW)))

    threads = [threading.Thread(target=click) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(r is None for r in results) == [False, True]
    assert len(us.gacha_pulls_on(SERVICE, TODAY)) == 3


def test_racing_middle_pulls_take_two_indexes_and_differ(svc, monkeypatch):
    asyncio.run(gacha.pull(SERVICE, svc, now=NOW))
    real = us.record_gacha_pull
    barrier = threading.Barrier(2, timeout=10)
    calls = 0
    lock = threading.Lock()

    def gated(*a, **kw):
        # The first two record calls are the two clicks' first draws: neither
        # click can retry before both reached the barrier. A click is not
        # known by its thread: a retry may run on another worker thread of
        # its loop's executor.
        nonlocal calls
        with lock:
            calls += 1
            first_draw = calls <= 2
        if first_draw:
            barrier.wait()  # both clicks drew for index 1 before either inserts
        return real(*a, **kw)

    monkeypatch.setattr(us, "record_gacha_pull", gated)
    results: list[dict] = []

    def click():
        results.append(asyncio.run(gacha.pull(SERVICE, svc, now=NOW)))

    threads = [threading.Thread(target=click) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    rows = us.gacha_pulls_on(SERVICE, TODAY)
    assert [p.pull_index for p in rows] == [0, 1, 2]
    assert len({(p.room, p.message_id) for p in rows}) == 3  # no duplicate card
    assert sorted(r["pull"]["pull_index"] for r in results) == [1, 2]
    # Each payload is the row recorded at its index (not a stale draw).
    for r in results:
        row = rows[r["pull"]["pull_index"]]
        assert r["pull"]["message"]["id"] == row.message_id


@pytest.mark.asyncio
async def test_pull_gives_up_when_the_store_keeps_refusing(svc, monkeypatch):
    async def refuse(*a, **kw):
        return None

    async def none_today(service, day):
        return []

    monkeypatch.setattr(us, "arecord_gacha_pull", refuse)
    monkeypatch.setattr(us, "agacha_pulls_on", none_today)
    with capture_logs() as logs:
        assert await gacha.pull(SERVICE, svc, now=NOW) is None
    assert [e["outcome"] for e in logs if e.get("op") == "pull"] == [
        "retry",
        "retry",
        "retry",
        "gave_up",
    ]


@pytest.mark.asyncio
async def test_recent_pulls_are_not_redrawn(tmp_path, monkeypatch):
    mi.set_db_path(tmp_path / "idx.db")
    app_state.set_db_path(tmp_path / "app.db")
    app_state.init_db()
    app_state.set_prefs({us.SALT_PREF: SALT})  # deterministic draws
    out = tmp_path / "out"
    sdir = out / SVC_NAME
    monkeypatch.setattr(people, "output_dir", lambda: out)
    write_room(
        sdir,
        "34 空野 ひかり",
        "58 空野 ひかり",
        [msg(i, f"2024-05-{i:02d}T03:00:00Z", content=f"文{i}") for i in range(1, 15)],
    )
    # 2 drawn within the window (29 days ago), 1 just outside it (30 days ago).
    for d, mid in ((TODAY - timedelta(days=29), 1), (TODAY - timedelta(days=1), 2)):
        us.record_gacha_pull(
            SERVICE,
            d,
            room=ROOM_A,
            message_id=mid,
            rarity="n",
            reason="message",
            now=NOW,
            max_pulls=3,
        )
    us.record_gacha_pull(
        SERVICE,
        TODAY - timedelta(days=30),
        room=ROOM_A,
        message_id=3,
        rarity="n",
        reason="message",
        now=NOW,
        max_pulls=3,
    )
    pool = await gacha.build_pool(SERVICE, sdir, today=TODAY)
    assert len(pool) == 14
    window = gacha.window_keys(us.gacha_history(SERVICE, limit=90), TODAY)
    assert window == [(ROOM_A, 2), (ROOM_A, 1)]
    drawn = []
    for i in range(3):
        drawn.append(
            (await gacha.pull(SERVICE, sdir, now=NOW))["pull"]["message"]["id"]
        )
    assert not {1, 2} & set(drawn)
    assert len(set(drawn)) == 3  # today's own pulls are recent too


@pytest.mark.asyncio
async def test_small_pool_keeps_todays_pulls_out(svc):
    # 5 items: the window cannot exclude anything, but today's pulls stay out.
    for d in range(1, 6):
        us.record_gacha_pull(
            SERVICE,
            TODAY - timedelta(days=d),
            room=ROOM_A,
            message_id=1,
            rarity="n",
            reason="message",
            now=NOW,
            max_pulls=3,
        )
    with capture_logs() as logs:
        bodies = [await gacha.pull(SERVICE, svc, now=NOW) for _ in range(3)]
    drawn = [(b["pull"]["message"]["room"], b["pull"]["message"]["id"]) for b in bodies]
    assert len(set(drawn)) == 3
    assert any(
        e.get("event") == "memories_select" and e.get("fallback") == "window_trimmed"
        for e in logs
    )


@pytest.mark.asyncio
async def test_state_history_texts_and_missing_pull(svc):
    us.record_gacha_pull(
        SERVICE,
        TODAY - timedelta(days=2),
        room=ROOM_A,
        message_id=999,
        rarity="r",
        reason="voice",
        now=NOW,
        max_pulls=3,
    )
    us.record_gacha_pull(
        SERVICE,
        TODAY - timedelta(days=1),
        room=ROOM_A,
        message_id=1,
        rarity="n",
        reason="message",
        now=NOW,
        max_pulls=3,
    )
    await gacha.pull(SERVICE, svc, now=NOW)
    with capture_logs() as logs:
        state = await gacha.gacha_state(SERVICE, svc, now=NOW)
    assert state["available"] is True
    assert state["max_pulls"] == 3 and state["pulls_left"] == 2
    assert [p["jst_date"] for p in state["history"]] == [
        "2026-11-10",
        "2026-11-09",
        "2026-11-08",
    ]
    assert [p["pull_index"] for p in state["today"]] == [0]
    assert state["today"][0] == state["history"][0]
    yesterday = state["history"][1]["message"]
    assert yesterday["text"] == SECRET_TEXT and yesterday["type"] == "text"
    gone = state["history"][2]
    assert gone["message"]["text"] is None and gone["message"]["type"] is None
    assert gone["message"]["id"] == 999 and gone["rarity"] == "r"
    assert any(
        e.get("event") == "memories_skip"
        and e.get("view") == "gacha"
        and e.get("reason") == "pull_missing"
        and e.get("count") == 1
        for e in logs
    )
    assert not any(e.get("reason") == "text_missing" for e in logs)
    salt = us.gacha_salt()
    assert salt not in json.dumps(state, ensure_ascii=False)
    assert "person_key" not in json.dumps(state) and str(svc) not in json.dumps(
        state, ensure_ascii=False
    )


@pytest.mark.asyncio
async def test_history_limit(svc, monkeypatch):
    monkeypatch.setattr(gacha, "HISTORY_LIMIT", 2)
    for d in range(1, 4):
        us.record_gacha_pull(
            SERVICE,
            TODAY - timedelta(days=d),
            room=ROOM_A,
            message_id=1,
            rarity="n",
            reason="message",
            now=NOW,
            max_pulls=3,
        )
    state = await gacha.gacha_state(SERVICE, svc, now=NOW)
    assert len(state["history"]) == 2


@pytest.mark.asyncio
async def test_empty_pool(tmp_path, monkeypatch):
    mi.set_db_path(tmp_path / "idx.db")
    app_state.set_db_path(tmp_path / "app.db")
    app_state.init_db()
    app_state.set_prefs({us.SALT_PREF: SALT})  # deterministic draws
    out = tmp_path / "out"
    sdir = out / SVC_NAME
    monkeypatch.setattr(people, "output_dir", lambda: out)
    write_room(
        sdir,
        "34 空野 ひかり",
        "58 空野 ひかり",
        [msg(1, "2024-05-01T03:00:00Z", content=PROMO)],
    )
    state = await gacha.gacha_state(SERVICE, sdir, now=NOW)
    assert state == {
        "available": False,
        "pulls_left": 3,
        "max_pulls": 3,
        "today": [],
        "history": [],
    }
    with capture_logs() as logs:
        body = await gacha.pull(SERVICE, sdir, now=NOW)
    assert body == {"pull": None, "pulls_left": 3}
    assert any(
        e.get("event") == "memories_gacha" and e.get("reason") == "empty_pool"
        for e in logs
    )
    assert us.gacha_pulls_on(SERVICE, TODAY) == []


# --- fix wave 1 -------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_pool_cache_survives_a_new_day_but_not_a_new_year(svc):
    await gacha.build_pool(SERVICE, svc, today=TODAY)

    async def outcomes(today):
        with capture_logs() as logs:
            await gacha.build_pool(SERVICE, svc, today=today)
        return [e["outcome"] for e in logs if e.get("event") == "memories_view_cache"]

    assert await outcomes(TODAY + timedelta(days=1)) == ["hit"]
    assert await outcomes(date(2027, 1, 1)) == ["miss"]


@pytest.mark.asyncio
async def test_state_reads_only_the_pulled_rooms(svc, monkeypatch):
    await gacha.build_pool(SERVICE, svc, today=TODAY)  # warm the pool cache
    us.record_gacha_pull(
        SERVICE,
        TODAY - timedelta(days=1),
        room=ROOM_A,
        message_id=1,
        rarity="n",
        reason="message",
        now=NOW,
        max_pulls=3,
    )
    from backend.services.memories import facts as facts_mod

    real = facts_mod.get_facts
    rooms: list[str] = []

    async def spy(sdir, member_dir, *a, **kw):
        rooms.append(member_dir.relative_to(sdir).as_posix())
        return await real(sdir, member_dir, *a, **kw)

    monkeypatch.setattr(facts_mod, "get_facts", spy)
    state = await gacha.gacha_state(SERVICE, svc, now=NOW)
    assert state["available"] is True
    assert state["history"][0]["message"]["text"] == SECRET_TEXT
    assert rooms == [ROOM_A]  # not ROOM_B, which has no pulls


@pytest.mark.asyncio
async def test_draw_and_pool_work_run_off_the_event_loop(svc, monkeypatch):
    from backend.services.memories import view_cache

    loop_thread = threading.get_ident()
    seen: dict[str, list[bool]] = {}

    def watch(module, name):
        real = getattr(module, name)

        def wrapper(*a, **kw):
            seen.setdefault(name, []).append(threading.get_ident() != loop_thread)
            return real(*a, **kw)

        monkeypatch.setattr(module, name, wrapper)

    for name in ("_classify_all", "_join", "_choose"):
        watch(gacha, name)
    watch(view_cache, "contains_text")
    await gacha.pull(SERVICE, svc, now=NOW)
    assert set(seen) == {"_classify_all", "_join", "_choose", "contains_text"}
    assert all(all(flags) for flags in seen.values()), seen
