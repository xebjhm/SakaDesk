"""Year recap: tiers, titles, overview, years, cache and the v8 composition.

``backend/services/memories/recap.py`` (window, tiers, phase, cache, overview,
years) and ``recap_inputs.py`` (the archive half of the composition). Every
text here is synthetic Japanese written for these tests (``%%%`` stands for the
fan's name); member names and folders are made up.
"""

from __future__ import annotations

import asyncio
import contextlib
import dataclasses
import itertools
import json
import sqlite3
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
import pytest_asyncio
import time_machine
from PIL import Image
from structlog.testing import capture_logs

from backend.services import app_state
from backend.services.memories import facts as mf
from backend.services.memories import heart, people, user_store
from backend.services.memories import index as mi
from backend.services.memories import oshi as oshi_mod
from backend.services.memories import recap, recap_inputs, recap_lexicon
from backend.services.memories import recap_inputs as ri
from backend.services.memories import recap_slides
from backend.services.memories.faces import identity as face_identity
from backend.services.memories.faces import store as face_store
from backend.services.memories.faces import worker as face_worker
from backend.services.memories.faces.detector import VideoFrame
from backend.services.memories.recap_period import Period
from backend.tests import memories_archive as arch
from backend.tests.contract_fixture import CONTRACT_DIR, check_contract
from backend.tests.faces_fakes import (
    FakeEngine,
    face_at,
    photo_result,
    unit_vec,
    video_result,
)

JST = ZoneInfo("Asia/Tokyo")
SERVICE = "hinatazaka46"
SVC_NAME = "日向坂46"
HIKARI = ("34 空野 ひかり", "58 空野 ひかり")
SHIZUKU = ("40 海辺 しずく", "64 海辺 しずく")
TSUMUGI = ("50 森川 つむぎ", "70 森川 つむぎ")
AKARI = ("60 雲井 あかり", "80 雲井 あかり")
MIZUKI = ("66 星野 みずき", "86 星野 みずき")
PARTIAL = datetime(2026, 12, 10, 12, 0, tzinfo=JST)
FINAL = datetime(2027, 1, 2, 9, 0, tzinfo=JST)


# --- fixture helpers ----------------------------------------------------------


def utc(jst: str) -> str:
    """``YYYY-MM-DD HH:MM[:SS]`` in JST -> archive UTC timestamp."""
    fmt = "%Y-%m-%d %H:%M:%S" if jst.count(":") == 2 else "%Y-%m-%d %H:%M"
    local = datetime.strptime(jst, fmt).replace(tzinfo=JST)
    return local.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def m(i, jst, content="", fav=False, type_="text", **extra):
    return arch.msg(i, utc(jst), type_, content, fav, **extra)


def media_path(room, folder, name):
    # pysaka on Windows writes backslashes; the builder must normalise them.
    return f"messages\\{room[0]}\\{room[1]}\\{folder}\\{name}"


def pic(i, jst, room=HIKARI, fav=False):
    return m(
        i,
        jst,
        fav=fav,
        type_="picture",
        media_file=media_path(room, "picture", f"{i}.jpg"),
    )


def voice(i, jst, seconds, room=HIKARI, fav=False):
    return m(
        i,
        jst,
        fav=fav,
        type_="voice",
        media_file=media_path(room, "voice", f"{i}.m4a"),
        media_duration=seconds,
    )


def write_room(svc, room, msgs, letters=None):
    return arch.write_room(svc, room[0], room[1], msgs, letters=letters)


def write_images(svc, room, sizes):
    """Real JPEG headers for the pictures ``{id: (w, h)}`` of ``room``."""
    folder = svc / "messages" / room[0] / room[1] / "picture"
    folder.mkdir(parents=True, exist_ok=True)
    for i, (w, h) in sizes.items():
        Image.new("RGB", (w, h), (200, 180, 160)).save(folder / f"{i}.jpg")


def write_subs(svc, starts=None, streaks=None):
    arch.write_side_inputs(svc, sub_starts=starts, streaks=streaks)


CHATTER_TOPICS = (
    "レッスン",
    "撮影",
    "リハーサル",
    "お散歩",
    "読書",
    "料理",
    "カフェ",
    "ストレッチ",
)
CHATTER_MARKS = ("😊", "🌸", "✨", "🍰", "🎵", "🌙", "☕", "🐱")


def chatter(k: int) -> str:
    return f"今日は{CHATTER_TOPICS[k % 8]}の日だったよ{CHATTER_MARKS[(k // 8) % 8]}"


def every(step, first, last, start_id, hour=21, skip=(), text=chatter):
    """One message every ``step`` days from ``first`` to ``last`` (JST dates)."""
    rows, d, k = [], first, 0
    while d <= last:
        if d not in skip:
            rows.append(
                m(start_id + k, f"{d.isoformat()} {hour:02d}:{k % 60:02d}", text(k))
            )
            k += 1
        d += timedelta(days=step)
    return rows


WELCOME = "%%%さん、登録ありがとう！これからよろしくね🌱"
NEW_YEAR = "あけましておめでとう🎍%%%、今年もよろしくね！"
HABIT = "今日もいちにち頑張ろうね☀️"
BEST = "%%%がいてくれたから、わたしは最後まで頑張れたよ💐"
LETTER = (
    "%%%へ。今年も一年、本当にありがとう。春に不安で泣いた夜も、%%%がくれた言葉に救われて、"
    "また頑張れたよ。正直に言うと、ステージに立つのが怖い日もあったけど、%%%がそばにいてくれると"
    "思うと勇気が出たの。これからもずっと一緒に歩いていこうね。わたしは%%%を幸せにしたいし、"
    "もっと笑顔にしたいって思ってる。寒くなるから体調に気をつけてね。大好きだよ💌"
)
LETTER_SENTENCE = "%%%へ。"  # the first sentence heart.sentence_spans makes of LETTER
QUESTIONS = (
    "%%%は今日なに食べた？🍙",
    "%%%は週末なにしてた？",
    "%%%は昨日ちゃんと寝れた？😴",
    "%%%はいちごとチョコどっち派？🍓",
    "%%%は今日どんな一日だった？",
    "%%%は配信みてくれた？📺",
    "%%%はお昼ごはん何にした？",
    "%%%は明日なにする予定？",
    "%%%は元気にしてる？",
    "%%%は朝ちゃんと起きれた？⏰",
    "%%%は好きな季節ある？🍁",
    "%%%は最近なに読んだ？📖",
)
REMINDERS = (
    "%%%、明日は雨だから傘を持って行ってね☔",
    "%%%も折りたたみ傘を忘れないでね☂️",
    "%%%、夕方から雨だよ、傘を持ってね🌂",
    "%%%、今夜は冷えるから暖かくしてね🧣",
    "%%%も風邪ひかないように温かくしてね",
    "%%%、寒いからあったかくして寝てね⛄",
    "%%%、暑いから水分しっかりとってね🥤",
    "%%%も熱中症に気をつけてね🌻",
    "%%%、こまめに水分補給してね💧",
)
GIFT_A = "%%%にだけ見せちゃう📸"
GIFT_B = "%%%に見せたかった夕焼け🌅"
STAR_TEXTS = (
    "%%%と話せる時間がいちばん好き🫶",
    "%%%のおかげで今日も笑えたよ😊",
    "%%%、いつも見つけてくれてありがとう🌟",
)
PHOTO_IDS = (3500, 3501, 3502, 3503, 3504, 3505, 3506, 3507, 3508, 3509)


def full_rows(room=HIKARI):
    """A full-tier year: a habit, a best line, a letter, questions, reminders,
    two gift photos, six long voices, six ★ and photos in five months."""
    rows = [m(1, "2026-01-01 00:00:07", NEW_YEAR)]
    rows += every(2, date(2026, 1, 2), date(2026, 12, 8), 1000)
    rows += [m(2000 + j, f"2026-{2 + j:02d}-03 07:30", HABIT) for j in range(6)]
    rows.append(m(3000, "2026-06-01 22:00", BEST, fav=True))
    rows.append(m(3001, "2026-09-15 23:00", LETTER))
    rows += [
        m(3100 + j, f"2026-{1 + j:02d}-05 20:00", q) for j, q in enumerate(QUESTIONS)
    ]
    rows += [
        m(3200 + j, f"2026-{3 + 2 * (j // 2):02d}-{13 + j:02d} 19:00", t)
        for j, t in enumerate(REMINDERS)
    ]
    rows += [
        pic(3300, "2026-05-05 18:00", room),
        m(3301, "2026-05-05 18:01", GIFT_A),
        pic(3302, "2026-08-08 18:00", room),
        m(3303, "2026-08-08 18:01", GIFT_B),
    ]
    rows += [
        voice(3400 + j, f"2026-{3 + j:02d}-20 23:30", 65.0, room) for j in range(6)
    ]
    rows += [
        m(3600 + j, f"2026-{4 + 2 * j:02d}-25 21:30", t, fav=True)
        for j, t in enumerate(STAR_TEXTS)
    ]
    months = (2, 2, 3, 3, 4, 4, 7, 7, 10, 10)
    rows += [
        pic(pid, f"2026-{mon:02d}-{6 + k:02d} 12:00", room, fav=k in (0, 2, 6, 8))
        for k, (pid, mon) in enumerate(zip(PHOTO_IDS, months))
    ]
    return rows


FULL_TEXTS = (
    NEW_YEAR,
    HABIT,
    BEST,
    LETTER,
    *QUESTIONS,
    *REMINDERS,
    GIFT_A,
    GIFT_B,
    *STAR_TEXTS,
    *(chatter(k) for k in range(64)),
)
IMAGE_SIZES = {
    3300: (40, 30),
    3302: (30, 40),
    **{pid: (40, 30) for pid in PHOTO_IDS[:8]},
}


@pytest.fixture
def svc(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    app_state.set_db_path(tmp_path / "app.db")
    app_state.init_db()
    s = tmp_path / SVC_NAME
    s.mkdir()
    return s


@pytest.fixture
def full(svc):
    write_room(svc, HIKARI, full_rows())
    write_images(svc, HIKARI, IMAGE_SIZES)
    write_subs(svc, {"34": "2024-07-24"})
    return svc


async def summary_of(svc, name_norm):
    members = await mi.list_members(svc)
    return next(s for s in members if s.name_norm == name_norm)


async def build(svc, name_norm, when, year=2026):
    with time_machine.travel(when, tick=False):
        summary = await summary_of(svc, name_norm)
        return await recap.build_member_recap(
            SERVICE, svc, summary, year, now=datetime.now(timezone.utc)
        )


def slides_of(payload):
    return {s["key"]: s["data"] for s in payload["slides"]}


# --- pure rules -----------------------------------------------------------------


@pytest.mark.parametrize(
    ("count", "tier"),
    [
        (150, "full"),
        (149, "standard"),
        (30, "standard"),
        (29, "short"),
        (10, "short"),
        (9, "none"),
        (0, "none"),
    ],
)
def test_tier_thresholds(count, tier):
    assert recap.tier_for(count) == tier


@pytest.mark.parametrize(
    ("when", "phase"),
    [
        (PARTIAL, "partial"),
        (datetime(2026, 12, 25, 0, 0, tzinfo=JST), "partial"),
        (datetime(2026, 12, 31, 23, 59, 59, tzinfo=JST), "partial"),
        (datetime(2027, 1, 1, 0, 0, tzinfo=JST), "final"),
        (FINAL, "final"),
    ],
)
def test_phase_flags(when, phase):
    with time_machine.travel(when, tick=False):
        assert recap.phase_flags(2026, datetime.now(timezone.utc)) == phase


def _metrics(**vals):
    base = dict.fromkeys(recap.TITLE_ORDER, 0)
    base["first"] = None
    base.update(vals)
    return base


def _leaders(metrics, title):
    vals = {
        k: v[title]
        for k, v in metrics.items()
        if v[title] is not None and (title == "first" or v[title] > 0)
    }
    top = max(vals.values(), default=None)
    return {k for k, v in vals.items() if v == top}


def _max_matching(metrics):
    """Brute force: the most members that can each hold a distinct led title."""
    import itertools

    members = list(metrics)
    for r in range(len(members), 0, -1):
        for group in itertools.combinations(members, r):
            for perm in itertools.permutations(recap.TITLE_ORDER, r):
                if all(k in _leaders(metrics, t) for k, t in zip(group, perm)):
                    return r
    return 0


def _check_titles(metrics, order):
    titles = recap.assign_titles(metrics, order)
    assigned = {k: t for k, t in titles.items() if t}
    assert len(set(assigned.values())) == len(assigned)
    for k, t in assigned.items():
        assert k in _leaders(metrics, t), (k, t)
    for t in recap.TITLE_ORDER:
        leaders = _leaders(metrics, t)
        if leaders and t not in assigned.values():
            assert leaders <= set(assigned), t
    assert len(assigned) == _max_matching(metrics)
    shuffled = dict(reversed(list(metrics.items())))
    assert recap.assign_titles(shuffled, order) == titles
    return titles


def test_titles_go_only_to_the_true_leader():
    metrics = {"a": _metrics(morning=9, nickname=9), "b": _metrics(nickname=8)}
    assert _check_titles(metrics, ["a", "b"]) == {"a": "morning", "b": None}


def test_titles_maximise_titled_members_by_star_order():
    metrics = {"a": _metrics(morning=5, night=3), "b": _metrics(morning=5)}
    assert _check_titles(metrics, ["a", "b"]) == {"a": "night", "b": "morning"}
    metrics = {"c": _metrics(voice=2), "d": _metrics(voice=2)}
    assert _check_titles(metrics, ["d", "c"]) == {"d": "voice", "c": None}
    assert _check_titles(metrics, ["c", "d"]) == {"c": "voice", "d": None}


def test_titles_never_for_zero_and_no_streak_title():
    metrics = {"a": _metrics(longest=10), "b": _metrics(voice=0)}
    assert _check_titles(metrics, ["a", "b"]) == {"a": "longest", "b": None}
    assert "steady" not in recap.TITLE_ORDER


def test_titles_log_counts_only():
    metrics = {"a": _metrics(morning=1), "b": _metrics()}
    with capture_logs() as logs:
        recap.assign_titles(metrics, ["a", "b"])
    crumb = next(e for e in logs if e["event"] == "recap.titles")
    assert {k: crumb[k] for k in ("members", "leaders", "titled")} == {
        "members": 2,
        "leaders": 1,
        "titled": 1,
    }
    assert set(crumb) <= {"event", "log_level", "members", "leaders", "titled"}


def test_titles_properties_on_random_rosters():
    import random

    rng = random.Random(20261110)
    for _ in range(300):
        n = rng.randint(1, 5)
        metrics = {}
        for i in range(n):
            vals = {t: rng.choice([0, 0, 1, 2, 3]) for t in recap.TITLE_ORDER}
            vals["first"] = rng.choice([None, -3, -2])
            metrics[f"m{i}"] = vals
        _check_titles(metrics, list(metrics))


# --- composition (payload v8) ---------------------------------------------------

PAYLOAD_KEYS = {
    "year",
    "phase",
    "tier",
    "version",
    "member",
    "period",
    "faces",
    "slides",
    "poster",
}
FULL_SLIDES = [
    "cover",
    "first_words",
    "her_day",
    "year_map",
    "months",
    "you",
    "reminders",
    "for_you",
    "voice",
    "letter",
    "stars",
    "sentence",
]


@pytest.mark.asyncio
async def test_full_member_payload_v8(full):
    p = await build(full, "空野ひかり", PARTIAL)
    assert set(p) == PAYLOAD_KEYS
    assert p["version"] == recap.PAYLOAD_VERSION == 8
    assert not hasattr(recap, "RECAP_VERSION")
    assert (p["year"], p["phase"], p["tier"]) == (2026, "partial", "full")
    assert p["faces"] == "unavailable"
    assert p["member"] == {
        "id": "58",
        "name": "空野 ひかり",
        "avatar_url": None,
        "graduated": False,
    }
    period = p["period"]
    assert set(period) == {
        "start",
        "end",
        "ended",
        "open_to",
        "days_subscribed",
        "days_with_messages",
        "messages",
    }
    assert period["start"] == "2026-01-01" and period["end"] == "2026-12-08"
    assert period["ended"] is False
    keys = [s["key"] for s in p["slides"]]
    assert keys == [k for k in recap_slides.SLIDE_KEYS if k in keys]
    assert keys == FULL_SLIDES
    assert set(p["poster"]) == {
        "sentences",
        "photos",
        "weekly",
        "chosen",
        "facts",
        "phrase",
        "styles",
        "counts",
    }
    assert p["poster"]["styles"] == [
        "sentence",
        "title_page",
        "year_map",
        "twelve_months",
    ]
    assert 2 <= len(p["poster"]["facts"]) <= 3
    assert p["poster"]["facts"][-1]["key"] in {
        "messages",
        "photos",
        "stars",
        "letters",
        "oyasumi",
        "voice",
    }
    assert p["poster"]["counts"]["messages"] == p["period"]["messages"]
    s = slides_of(p)
    assert s["first_words"]["text"] == NEW_YEAR and s["first_words"]["new_year"]
    assert s["sentence"]["mode"] == "sentence"
    assert s["sentence"]["sentence"]["text"] in (BEST, *STAR_TEXTS)
    assert s["sentence"]["sentence"]["favorited"] is True
    assert s["letter"]["mode"] == "letter"
    assert s["voice"]["count"] == 6
    assert len(s["for_you"]["items"]) == 2
    member_path = f"{SVC_NAME}/messages/{HIKARI[0]}/{HIKARI[1]}"
    assert s["sentence"]["sentence"]["member_path"] == member_path
    # sizes come from the file headers; a missing file reads as unknown
    photos = {ph["message_id"]: ph for ph in p["poster"]["photos"]}
    assert photos, "the poster has photos"
    for mid, ph in photos.items():
        expected = IMAGE_SIZES.get(mid)
        assert (ph["w"], ph["h"]) == (expected if expected else (None, None))
    blob = json.dumps(p, ensure_ascii=False)
    assert "\\" not in blob and str(full) not in blob


@pytest.mark.asyncio
async def test_final_phase(full):
    p = await build(full, "空野ひかり", FINAL)
    assert p["phase"] == "final" and p["tier"] == "full"
    assert p["period"]["end"] == "2026-12-08"


@pytest.mark.asyncio
async def test_window_is_not_cut_by_a_later_subscription_start(svc):
    write_room(svc, HIKARI, full_rows())
    write_subs(svc, {"34": "2026-04-01"})  # stored later than her first message
    p = await build(svc, "空野ひかり", PARTIAL)
    assert p["tier"] == "full"
    assert p["period"]["start"] == "2026-01-01"
    assert slides_of(p)["first_words"]["date"] == "2026-01-01"


@pytest.mark.asyncio
async def test_a_streak_hole_is_off_and_not_subscribed(svc):
    write_room(svc, HIKARI, full_rows())
    write_subs(svc, {"34": "2025-01-01"})
    base = await build(svc, "空野ひかり", PARTIAL)
    write_subs(
        svc,
        {"34": "2025-01-01"},
        streaks={
            "34": [
                {
                    "start": "2025-01-01",
                    "seen_from": "2026-01-01",
                    "seen_to": "2026-06-30",
                },
                {
                    "start": "2026-07-20",
                    "seen_from": "2026-07-20",
                    "seen_to": "2026-12-10",
                },
            ]
        },
    )
    p = await build(svc, "空野ひかり", PARTIAL)
    off = set(slides_of(p)["year_map"]["off"])
    hole = {(date(2026, 7, 1) + timedelta(days=k)).isoformat() for k in range(19)}
    counts = slides_of(p)["year_map"]["counts"]
    assert {d for d in hole if d not in counts} <= off
    assert off, "the recorded hole is not subscribed"
    assert p["period"]["days_subscribed"] == base["period"]["days_subscribed"] - len(
        off - set(slides_of(base)["year_map"]["off"])
    )
    assert p["period"]["days_subscribed"] < base["period"]["days_subscribed"]


QUIET_DAY = date(2026, 3, 20)
SAFE = "地震大丈夫だった？%%%も無事でいてね🙏"
CALM = "昨日はゆっくりできたよ🍵"


def daily_until_june(after_quiet):
    """Every day of Jan 1 - Jun 30 at 20:00 except ``QUIET_DAY``; the next
    day's message is ``after_quiet``."""
    rows, d, k = [], date(2026, 1, 1), 0
    while d <= date(2026, 6, 30):
        if d != QUIET_DAY:
            text = after_quiet if d == QUIET_DAY + timedelta(days=1) else chatter(k)
            rows.append(m(1 + k, f"{d.isoformat()} 20:00", text))
            k += 1
        d += timedelta(days=1)
    rows += [
        m(500 + j, f"2026-{1 + j % 6:02d}-{2 + j:02d} 08:00", q)
        for j, q in enumerate(QUESTIONS)
    ]
    rows += [
        m(600 + j, f"2026-{1 + j % 6:02d}-{14 + j:02d} 09:00", r)
        for j, r in enumerate(REMINDERS)
    ]
    rows += [
        m(700, "2026-05-15 23:00", LETTER),
        m(701, "2026-06-01 22:00", BEST, fav=True),
    ]
    return rows


def write_quiet_service(svc, safe_flags):
    for room, safe in zip((HIKARI, SHIZUKU, TSUMUGI), safe_flags):
        write_room(svc, room, daily_until_june(SAFE if safe else CALM))
    # a short member: never eligible, never counted
    write_room(
        svc, AKARI, [m(k, f"2026-02-{1 + k:02d} 20:00", chatter(k)) for k in range(12)]
    )


@pytest.mark.asyncio
async def test_collective_quiet_day_is_pinned(svc):
    write_quiet_service(svc, (True, True, True))
    with capture_logs() as logs:
        p = await build(svc, "空野ひかり", PARTIAL)
    pins = slides_of(p)["year_map"]["pins"]
    assert {
        "date": QUIET_DAY.isoformat(),
        "kind": "quiet",
        "quote": None,
        "message_id": None,
        "member_path": None,
    } in pins
    [crumb] = [e for e in logs if e["event"] == "recap.quiet_days"]
    assert (crumb["members"], crumb["eligible"], crumb["days"]) == (4, 3, 1)
    assert isinstance(crumb["ms"], int)


@pytest.mark.asyncio
async def test_two_of_three_is_not_a_collective_quiet_day(svc):
    write_quiet_service(svc, (True, True, False))
    p = await build(svc, "空野ひかり", PARTIAL)
    assert all(pin["kind"] != "quiet" for pin in slides_of(p)["year_map"]["pins"])


@pytest.mark.asyncio
async def test_quiet_days_scan_is_shared_between_members(svc, monkeypatch):
    write_quiet_service(svc, (True, True, True))
    reads = _count_fact_reads(monkeypatch)
    await build(svc, "空野ひかり", PARTIAL)
    n = reads["n"]
    with capture_logs() as logs:
        await build(svc, "海辺しずく", PARTIAL)
    assert reads["n"] == n + 1  # only her own facts
    assert any(e["event"] == "recap.quiet_days" and e["outcome"] == "hit" for e in logs)


def standard_rows(n=60, room=HIKARI):
    rows = [m(1, "2026-01-02 08:00", NEW_YEAR)]
    rows += [
        m(10 + j, f"2026-{1 + j:02d}-05 20:00", q) for j, q in enumerate(QUESTIONS)
    ]
    rows += [
        m(30 + j, f"2026-{3 + j:02d}-13 19:00", t) for j, t in enumerate(REMINDERS)
    ]
    rows.append(m(40, "2026-06-01 22:00", BEST, fav=True))
    rows += every(5, date(2026, 1, 4), date(2026, 12, 1), 100)[: n - len(rows)]
    return rows


@pytest.mark.asyncio
async def test_standard_tier_builds(svc):
    write_room(svc, HIKARI, standard_rows())
    p = await build(svc, "空野ひかり", PARTIAL)
    assert p["tier"] == "standard"
    assert p["period"]["messages"] == 60
    keys = [s["key"] for s in p["slides"]]
    assert keys[0] == "cover" and len(keys) - 1 >= recap_slides.MIN_SLIDES


@pytest.mark.asyncio
async def test_short_tier_has_no_slides(svc):
    write_room(
        svc, HIKARI, [m(k, f"2026-03-{1 + k:02d} 20:00", chatter(k)) for k in range(12)]
    )
    p = await build(svc, "空野ひかり", PARTIAL)
    assert p["tier"] == "short" and p["slides"] == [] and p["poster"] is None
    assert p["period"]["messages"] == 12


@pytest.mark.asyncio
async def test_tier_none_has_no_slides(svc):
    write_room(
        svc, HIKARI, [m(k, f"2025-03-{1 + k:02d} 20:00", chatter(k)) for k in range(3)]
    )
    p = await build(svc, "空野ひかり", PARTIAL)
    assert p["tier"] == "none" and p["period"] is None
    assert p["slides"] == [] and p["poster"] is None


@pytest.mark.asyncio
async def test_thin_standard_member_under_the_floor(svc):
    rows = [m(k, f"2026-04-{1 + k % 28:02d} 12:{k:02d}", "はい") for k in range(35)]
    write_room(svc, HIKARI, rows)
    with capture_logs() as logs:
        p = await build(svc, "空野ひかり", PARTIAL)
    assert p["tier"] == "standard" and p["period"] is not None
    assert p["slides"] == [] and p["poster"] is None
    assert any(e["event"] == "recap.slide_floor" for e in logs)


@pytest.mark.asyncio
async def test_promo_and_welcome_stay_out_of_the_slides(svc):
    rows = [
        m(1, "2026-01-01 00:04", WELCOME),
        *standard_rows(),
        m(900, "2026-05-01 12:00", "詳細はコチラ https://example.jp"),
    ]
    rows[1] = m(2, "2026-01-02 08:00", NEW_YEAR)
    write_room(svc, HIKARI, rows)
    write_subs(svc, {"34": "2026-01-01"})
    p = await build(svc, "空野ひかり", PARTIAL)
    assert p["tier"] == "standard"
    first = slides_of(p)["first_words"]
    assert first["text"] == NEW_YEAR  # never the welcome
    blob = json.dumps(p, ensure_ascii=False)
    assert "登録ありがとう" not in blob and "コチラ" not in blob


@pytest.mark.asyncio
async def test_person_split_across_two_rooms_is_one_recap(svc):
    old = ("33 空野 ひかり", "58 空野 ひかり")
    write_room(svc, old, full_rows(old)[:80])
    write_room(svc, HIKARI, full_rows()[80:])
    p = await build(svc, "空野ひかり", PARTIAL)
    assert p["tier"] == "full"
    paths = {ph["member_path"] for ph in p["poster"]["photos"]}
    paths |= {x["member_path"] for x in [slides_of(p)["sentence"]["sentence"]]}
    assert paths <= {
        f"{SVC_NAME}/messages/{old[0]}/{old[1]}",
        f"{SVC_NAME}/messages/{HIKARI[0]}/{HIKARI[1]}",
    }
    assert slides_of(p)["first_words"]["text"] == NEW_YEAR


# --- logs and cache --------------------------------------------------------------


@pytest.mark.asyncio
async def test_logs_carry_counts_only(full):
    with capture_logs() as logs:
        await build(full, "空野ひかり", PARTIAL)
    events = {e["event"] for e in logs}
    assert {"recap.select", "recap.build", "recap.cache", "recap.built"} <= events
    [b] = [e for e in logs if e["event"] == "recap.build"]
    for k in (
        "period_days",
        "off_days",
        "off_recorded",
        "off_evidence",
        "off_inferred",
        "sentences",
        "candidates",
        "qa_skipped",
        "text_ms",
        "photos",
        "sizes_unreadable",
    ):
        assert isinstance(b[k], int), k
    assert b["tier"] == "full" and b["slides"] == len(FULL_SLIDES)
    assert b["photos"] >= 10 and b["sizes_unreadable"] == b["photos"] - len(IMAGE_SIZES)
    blob = json.dumps(logs, ensure_ascii=False, default=str)
    for text in FULL_TEXTS:
        assert text not in blob, text
    for frag in ("%%%", "空野", "ひかり", "messages/", "messages\\", str(full)):
        assert frag not in blob, frag


@pytest.mark.asyncio
async def test_payload_is_cached_per_day(full):
    first = await build(full, "空野ひかり", PARTIAL)
    with capture_logs() as logs:
        again = await build(full, "空野ひかり", PARTIAL)
    assert again == first
    assert [e["outcome"] for e in logs if e["event"] == "recap.cache"] == ["hit"]
    with capture_logs() as logs:
        await build(full, "空野ひかり", datetime(2026, 12, 11, 12, 0, tzinfo=JST))
    assert [e["outcome"] for e in logs if e["event"] == "recap.cache"] == ["miss"]


@pytest.mark.asyncio
async def test_subscriptions_change_misses_the_cache(full):
    await build(full, "空野ひかり", PARTIAL)
    write_subs(full, {"34": "2024-07-25"})
    with capture_logs() as logs:
        await build(full, "空野ひかり", PARTIAL)
    assert [e["outcome"] for e in logs if e["event"] == "recap.cache"] == ["miss"]


@pytest.mark.asyncio
async def test_lexicon_change_misses_the_cache(full, monkeypatch):
    await build(full, "空野ひかり", PARTIAL)
    monkeypatch.setattr(recap_lexicon, "fingerprint", lambda: "another-lexicon")
    with capture_logs() as logs:
        await build(full, "空野ひかり", PARTIAL)
    assert [e["outcome"] for e in logs if e["event"] == "recap.cache"] == ["miss"]


@pytest.mark.asyncio
async def test_broken_recap_cache_rows_are_rebuilt(full):
    first = await build(full, "空野ひかり", PARTIAL)
    with contextlib.closing(mi._connect()) as c, c:
        c.execute("UPDATE recap_cache SET payload = '{broken'")
        c.execute(
            "CREATE TRIGGER no_cache BEFORE INSERT ON recap_cache "
            "BEGIN SELECT RAISE(ABORT, 'read-only'); END"
        )
    with capture_logs() as logs:
        again = await build(full, "空野ひかり", PARTIAL)
    assert again == first
    events = {e["event"]: e for e in logs}
    assert events["recap.cache_read_failed"]["error_type"] == "JSONDecodeError"
    assert events["recap.cache_write_failed"]["error_type"] == "IntegrityError"


@pytest.mark.asyncio
@pytest.mark.parametrize("name", ["PAYLOAD_VERSION", "RULES_VERSION"])
async def test_both_versions_are_part_of_the_cache_key(full, monkeypatch, name):
    monkeypatch.setattr(recap, name, getattr(recap, name) + 100)
    await build(full, "空野ひかり", PARTIAL)
    monkeypatch.undo()
    with capture_logs() as logs:
        await build(full, "空野ひかり", PARTIAL)
    assert [e["outcome"] for e in logs if e["event"] == "recap.cache"] == ["miss"]


@pytest.mark.asyncio
async def test_letters_change_the_cache_key_and_transcriptions_do_not(full):
    await build(full, "空野ひかり", PARTIAL)
    room = full / "messages" / HIKARI[0] / HIKARI[1]
    (room / "transcriptions.json").write_text("{}", encoding="utf-8")
    with capture_logs() as logs:
        await build(full, "空野ひかり", PARTIAL)
    assert [e["outcome"] for e in logs if e["event"] == "recap.cache"] == ["hit"]
    (room / "letters.json").write_text('{"letters": []}', encoding="utf-8")
    with capture_logs() as logs:
        await build(full, "空野ひかり", PARTIAL)
    assert [e["outcome"] for e in logs if e["event"] == "recap.cache"] == ["miss"]


LETTERS = [
    {"id": 1, "text": "いつもありがとう", "created_at": "2026-03-14T03:00:00Z"},
    {"id": 2, "text": "おつかれさまでした", "created_at": "2026-11-02T03:00:00Z"},
    {"id": 3, "text": "あけましておめでとう", "created_at": "2025-12-31T14:59:00Z"},
]


@pytest.mark.asyncio
async def test_an_invalid_letters_file_still_gives_a_recap_without_the_fact(svc):
    write_room(svc, HIKARI, full_rows())
    write_images(svc, HIKARI, IMAGE_SIZES)
    write_subs(svc, {"34": "2024-07-24"})
    room = svc / "messages" / HIKARI[0] / HIKARI[1]
    (room / "letters.json").write_text("{", encoding="utf-8")
    with capture_logs() as logs:
        p = await build(svc, "空野ひかり", PARTIAL)
    assert p["tier"] == "full" and p["poster"] is not None
    assert "letters" not in [f["key"] for f in p["poster"]["facts"]]
    skips = [
        e for e in logs if e["event"] == "memories_skip" and e.get("view") == "letters"
    ]
    assert skips and all(e["reason"] == "invalid" for e in skips)


@pytest.mark.asyncio
async def test_the_letters_fact_counts_the_fans_letters_in_the_period(svc):
    rows = full_rows()
    write_room(svc, HIKARI, rows, letters=LETTERS)
    write_images(svc, HIKARI, IMAGE_SIZES)
    write_subs(svc, {"34": "2024-07-24"})
    p = await build(svc, "空野ひかり", PARTIAL)
    facts = {f["key"]: f for f in p["poster"]["facts"]}
    keys = [f["key"] for f in p["poster"]["facts"]]
    # letters comes before stars, photos and messages; 2025-12-31 14:59 UTC is 2025-12-31 23:59 JST
    assert "letters" in keys and facts["letters"]["n"] == 2


@pytest.mark.asyncio
async def test_recap_without_a_room_index_hash_is_not_cached(full, monkeypatch):
    real = mi.get_member_index

    async def no_hash(service_data_dir, member_dir):
        return dataclasses.replace(
            await real(service_data_dir, member_dir), data_hash=""
        )

    monkeypatch.setattr(mi, "get_member_index", no_hash)
    with capture_logs() as logs:
        await build(full, "空野ひかり", PARTIAL)
        await build(full, "空野ひかり", PARTIAL)
    outcomes = [e["outcome"] for e in logs if e["event"] == "recap.cache"]
    assert outcomes == ["uncacheable", "uncacheable"]


# --- recap_inputs ------------------------------------------------------------------


def _period(start, end, off=()):
    span = (end - start).days + 1
    return Period(
        start=start,
        end=end,
        ended=False,
        off=frozenset(off),
        off_by_rule={},
        days_subscribed=span - len(off),
        days_with_messages=0,
        messages=0,
    )


def _fact(i, day, chars=10, welcome=False, promo=False, **kw):
    ts = datetime(day.year, day.month, day.day, 20, tzinfo=JST).astimezone(timezone.utc)
    base = dict(
        id=i,
        ts=ts,
        jst_date=day,
        hour=20,
        minute=0,
        type="text",
        is_promo=promo,
        has_nickname=False,
        greeting_mask=0,
        chars=chars,
        importance=None,
        photo_score=None,
        burst_id=None,
        caption_id=None,
        favorited=False,
        media_file=None,
        duration_s=None,
        is_welcome=welcome,
    )
    base.update(kw)
    return mf.Fact(**base)


def test_quiet_days_of_rules():
    d0 = date(2026, 3, 1)
    days = {d0 + timedelta(days=k): 1 for k in range(10) if k not in (3, 6)}
    own = [
        ("r", _fact(k, d0 + timedelta(days=k))) for k in range(10) if k not in (3, 6)
    ]
    own.append(("r", _fact(99, d0 + timedelta(days=9), chars=0)))
    texts = {4: "台風すごかったね🌀", 7: "昨日は寝てたよ😴"}
    loads = []

    def load(member_dir, ids):
        loads.append((member_dir, sorted(ids)))
        return {i: texts.get(i, "") for i in ids}

    period = _period(d0, d0 + timedelta(days=9))
    assert recap_inputs.quiet_days_of(period, days, own, load) == {
        d0 + timedelta(days=3)
    }
    assert loads == [("r", [4, 7])]  # only the candidates' texts
    # a day whose next text is more than two days later does not count
    sparse = [i for i in own if i[1].id not in (4, 5)]
    sparse_days = {f.jst_date: 1 for _, f in sparse}
    assert recap_inputs.quiet_days_of(period, sparse_days, sparse, load) == set()
    # more than six missing days: not considered
    thin = {d0: 1, d0 + timedelta(days=9): 1}
    assert recap_inputs.quiet_days_of(period, thin, own[:1], load) is None


def test_streak_inputs_and_period(svc):
    write_subs(
        svc,
        {"34": "2025-02-01", "99": "2020-01-01", "35": "bad"},
        streaks={
            "34": [
                {
                    "start": "2026-07-20",
                    "seen_from": "2026-07-20",
                    "seen_to": "2026-12-01",
                }
            ]
        },
    )
    summary = mi.MemberSummary(
        name_norm="空野ひかり",
        name="空野 ひかり",
        member_dirs=("messages/34 空野 ひかり/58 空野 ひかり",),
        member_ids=("58",),
        group_ids=("34", "35"),
        subscription_start="nope",
        birthday=None,
        graduated=False,
    )
    si = recap_inputs.streak_inputs(recap_inputs.load_subscriptions(svc), summary)
    assert si.subscription_start is None
    assert si.known_starts == (date(2025, 2, 1), date(2026, 7, 20))
    assert [s.start for s in si.streaks] == [date(2026, 7, 20)]
    assert recap_inputs.member_period(2026, PARTIAL, {}, si, standing=None) is None


def test_window_and_own_items():
    d = date(2026, 5, 1)
    tagged = [
        ("r", _fact(1, d, welcome=True)),
        ("r", _fact(2, d, promo=True)),
        ("r", _fact(3, d)),
        ("r", _fact(4, date(2025, 12, 31))),
        ("r", _fact(5, date(2026, 12, 20))),
    ]
    window = recap_inputs.window_items(tagged, 2026, PARTIAL)
    assert [f.id for _, f in window] == [1, 3]
    assert [f.id for _, f in recap_inputs.own_items(window)] == [3]
    assert recap_inputs.message_days(recap_inputs.own_items(window)) == {d: 1}


def _inputs(svc, items, birthday=None, texts=None):
    summary = mi.MemberSummary(
        name_norm="空野ひかり",
        name="空野 ひかり",
        member_dirs=("r",),
        member_ids=("58",),
        group_ids=("34",),
        subscription_start=None,
        birthday=birthday,
        graduated=False,
    )
    return recap_inputs.build_inputs(
        service=SERVICE,
        service_data_dir=svc,
        summary=summary,
        year=2026,
        period=_period(date(2026, 1, 1), date(2026, 12, 31)),
        own=items,
        quiet_days=frozenset(),
        load=lambda rel, ids: {i: (texts or {}).get(i, "") for i in ids},
    )


def test_build_inputs_photos_and_birthday(svc):
    d = date(2026, 5, 1)
    items = [
        (
            "r",
            _fact(
                1, d, chars=0, type="picture", media_file="pics\\1.jpg", caption_id=2
            ),
        ),
        ("r", _fact(2, d, chars=8)),
        ("r", _fact(3, d, chars=0, type="picture", media_file="../outside.jpg")),
        ("r", _fact(4, d, chars=0, type="picture")),  # no media file
    ]
    (svc / "pics").mkdir()
    Image.new("RGB", (12, 9)).save(svc / "pics" / "1.jpg")
    inp, stats = _inputs(svc, items, "2004-02-29", {2: GIFT_A})
    assert inp.birthday == date(2026, 2, 28)  # Feb 29 in a common year
    sizes = {p.key[1]: (p.w, p.h) for p in inp.photos}
    assert sizes == {1: (12, 9), 3: (None, None)}
    assert (stats.photos, stats.sizes_unreadable) == (2, 1)
    assert inp.texts("r", 2) == GIFT_A and inp.texts("r", 77) == ""
    assert inp.texts("elsewhere", 2) == ""
    inp, _ = _inputs(svc, items, "2004-03-10")
    assert inp.birthday == date(2026, 3, 10)
    inp, _ = _inputs(svc, items, "garbage")
    assert inp.birthday is None


def test_gift_photo_joins_the_pool_outside_the_face_pool(svc, monkeypatch):
    d = date(2026, 5, 1)
    items = [
        ("r", _fact(1, d, chars=0, type="picture", media_file="p/1.jpg", caption_id=2)),
        ("r", _fact(2, d, chars=8)),
        ("r", _fact(3, d, chars=0, type="picture", media_file="p/3.jpg", caption_id=4)),
        ("r", _fact(4, d, chars=8)),
    ]
    monkeypatch.setattr(recap_inputs, "face_pool", lambda photos: [])
    inp, _ = _inputs(svc, items, None, {2: GIFT_A, 4: CALM})
    assert [p.key[1] for p in inp.photos] == [1]


# --- overview -------------------------------------------------------------------


def _no_oshi(monkeypatch):
    async def no_oshi(service):
        return set()

    monkeypatch.setattr(oshi_mod, "oshi_names", no_oshi)


@pytest.mark.asyncio
async def test_members_overview(full, monkeypatch):
    svc = full
    write_room(
        svc,
        SHIZUKU,
        [m(k, f"2026-01-{1 + k:02d} 06:00", f"おはよう{k}☀️") for k in range(1, 13)],
    )
    write_room(svc, TSUMUGI, [m(1, "2026-02-01 20:00", "ひとこと🌱")])

    async def fake_oshi(service):
        assert service == SERVICE
        return {"空野ひかり"}

    monkeypatch.setattr(oshi_mod, "oshi_names", fake_oshi)
    with time_machine.travel(PARTIAL, tick=False):
        o = await recap.build_members_overview(
            SERVICE, svc, 2026, now=datetime.now(timezone.utc)
        )
    assert set(o) == {"year", "phase", "members", "opening"}
    assert o["year"] == 2026 and o["phase"] == "partial"
    by_name = {x["name"]: x for x in o["members"]}
    hikari = by_name["空野 ひかり"]
    assert hikari["member_path"] == f"{SVC_NAME}/messages/{HIKARI[0]}/{HIKARI[1]}"
    assert hikari["member_id"] == "58" and hikari["oshi"] is True
    assert hikari["tier"] == "full"
    assert by_name["海辺 しずく"]["tier"] == "short"
    assert by_name["海辺 しずく"]["oshi"] is False
    assert by_name["森川 つむぎ"]["tier"] == "none"
    assert by_name["森川 つむぎ"]["title_key"] is None
    titles = [x["title_key"] for x in o["members"] if x["title_key"]]
    assert len(titles) == len(set(titles)) == 2
    assert all(t.startswith("recap.titles.") for t in titles)
    assert by_name["海辺 しずく"]["title_key"] == "recap.titles.morning"
    assert o["opening"]["star_order"][0] == "58"
    assert o["opening"]["first_message"] == {
        "member_id": "58",
        "ts": "2025-12-31T15:00:07Z",
    }
    for x in o["members"]:
        assert set(x) == {
            "member_path",
            "member_id",
            "name",
            "tier",
            "oshi",
            "title_key",
        }


@pytest.mark.asyncio
async def test_members_overview_is_cached(full, monkeypatch):
    _no_oshi(monkeypatch)
    reads = _count_fact_reads(monkeypatch)
    with time_machine.travel(PARTIAL, tick=False):
        now = datetime.now(timezone.utc)
        first = await recap.build_members_overview(SERVICE, full, 2026, now=now)
        n = reads["n"]
        first["members"].clear()  # callers may mutate their copy
        again = await recap.build_members_overview(SERVICE, full, 2026, now=now)
        assert reads["n"] == n
        assert again["members"]
        await recap.build_members_overview(SERVICE, full, 2025, now=now)
        assert reads["n"] > n  # another year is another key


@pytest.mark.asyncio
async def test_night_title_counts_nights_not_messages(svc, monkeypatch):
    _no_oshi(monkeypatch)
    write_room(
        svc,
        HIKARI,
        [m(k, f"2026-03-01 22:{k:02d}", f"夜{k}🌙") for k in range(5)]
        + [
            m(10 + k, f"2026-04-{1 + 2 * k:02d} 12:00", "とても長いお話📚" * 5)
            for k in range(7)
        ],
    )
    write_room(
        svc,
        SHIZUKU,
        [m(k, f"2026-05-{1 + 2 * k:02d} 22:00", "夜🌙") for k in range(3)]
        + [m(10 + k, f"2026-06-{1 + 2 * k:02d} 12:00", "昼🌞") for k in range(9)],
    )
    with time_machine.travel(PARTIAL, tick=False):
        o = await recap.build_members_overview(
            SERVICE, svc, 2026, now=datetime.now(timezone.utc)
        )
    by_name = {x["name"]: x["title_key"] for x in o["members"]}
    assert by_name["海辺 しずく"] == "recap.titles.night"
    assert by_name["空野 ひかり"] == "recap.titles.longest"


# --- years shelf ------------------------------------------------------------------


@pytest.mark.asyncio
async def test_recap_years_lists_years_with_a_recap(full):
    svc = full
    # 12 messages in 2024 after the room's subscription start: a short year
    # has no recap (the quiet-member card only), so it stays off the shelf.
    write_room(
        svc,
        SHIZUKU,
        [m(k, f"2024-02-{1 + k:02d} 20:00", f"話{k}🌷") for k in range(1, 13)],
    )
    # 30 messages in 2023, all before the stored subscription start: the
    # window is not cut by it, so 2023 is a standard year on the shelf.
    write_room(
        svc,
        TSUMUGI,
        [
            m(k, f"2023-{1 + k // 28:02d}-{1 + k % 28:02d} 20:00", f"話{k}🌷")
            for k in range(30)
        ],
    )
    # 9 messages in 2022: below the short tier.
    write_room(
        svc,
        AKARI,
        [m(k, f"2022-03-{1 + k:02d} 20:00", f"話{k}🌷") for k in range(1, 10)],
    )
    write_subs(svc, {"34": "2024-07-24", "40": "2024-01-10", "50": "2024-03-01"})
    with time_machine.travel(PARTIAL, tick=False), capture_logs() as logs:
        years = await recap.recap_years(svc, now=datetime.now(timezone.utc))
    assert years == [2023, 2026]
    crumb = next(e for e in logs if e["event"] == "recap.years")
    assert crumb["count"] == 2


@pytest.mark.asyncio
async def test_recap_years_ignores_messages_after_now(full):
    with time_machine.travel(datetime(2026, 1, 10, 12, 0, tzinfo=JST), tick=False):
        assert await recap.recap_years(full, now=datetime.now(timezone.utc)) == []


@pytest.mark.asyncio
async def test_recap_years_empty_service(svc):
    with time_machine.travel(PARTIAL, tick=False):
        assert await recap.recap_years(svc, now=datetime.now(timezone.utc)) == []


@pytest.mark.asyncio
async def test_recap_years_does_not_count_promo(svc):
    rows = [m(k, f"2024-03-{1 + k:02d} 20:00", f"話{k}🌷") for k in range(9)]
    rows += [
        m(50 + k, f"2024-04-{1 + k:02d} 20:00", "詳細はコチラ https://x.jp")
        for k in range(5)
    ]
    write_room(svc, HIKARI, rows)
    with time_machine.travel(PARTIAL, tick=False):
        assert await recap.recap_years(svc, now=datetime.now(timezone.utc)) == []


def _count_fact_reads(monkeypatch):
    reads = {"n": 0}
    real = mf.get_person_facts

    async def counting(service_data_dir, summary, **kw):
        reads["n"] += 1
        return await real(service_data_dir, summary, **kw)

    monkeypatch.setattr(mf, "get_person_facts", counting)
    return reads


@pytest.mark.asyncio
async def test_recap_years_is_cached_until_the_data_or_day_changes(full, monkeypatch):
    reads = _count_fact_reads(monkeypatch)
    with time_machine.travel(PARTIAL, tick=False):
        first = await recap.recap_years(full, now=datetime.now(timezone.utc))
        n = reads["n"]
        assert n > 0
        with capture_logs() as logs:
            again = await recap.recap_years(full, now=datetime.now(timezone.utc))
        assert again == first and reads["n"] == n
        assert any(e.get("outcome") == "hit" for e in logs)
        write_room(
            full,
            SHIZUKU,
            [m(k, f"2026-02-{1 + k:02d} 20:00", f"話{k}🌷") for k in range(1, 13)],
        )
        await recap.recap_years(full, now=datetime.now(timezone.utc))
        assert reads["n"] > n
    n = reads["n"]
    with time_machine.travel(datetime(2026, 12, 11, 12, 0, tzinfo=JST), tick=False):
        await recap.recap_years(full, now=datetime.now(timezone.utc))
    assert reads["n"] > n


@pytest.mark.asyncio
async def test_scans_without_a_room_index_are_not_cached(full, monkeypatch):
    # a second room whose messages cannot be read: her index has no hash
    room = write_room(full, SHIZUKU, [m(1, "2026-02-01 20:00", "話🌷")])
    (room / "messages.json").write_text("{", encoding="utf-8")
    reads = _count_fact_reads(monkeypatch)
    with time_machine.travel(PARTIAL, tick=False):
        now = datetime.now(timezone.utc)
        with capture_logs() as logs:
            await recap.recap_years(full, now=now)
            n = reads["n"]
            await recap.recap_years(full, now=now)
    assert reads["n"] == 2 * n
    outcomes = [e["outcome"] for e in logs if e["event"] == "recap.years"]
    assert outcomes == ["uncacheable", "uncacheable"]


def test_scan_cache_keeps_the_most_recently_used(monkeypatch):
    from collections import OrderedDict

    monkeypatch.setattr(recap, "_scan_cache", OrderedDict())
    for k in range(recap._SCAN_CACHE_MAX):
        recap._scan_put(f"k{k}", k)
    assert recap._scan_get("k0") == 0
    recap._scan_put("new", "x")
    assert len(recap._scan_cache) == recap._SCAN_CACHE_MAX
    assert recap._scan_get("k1") is None
    assert recap._scan_get("k0") == 0 and recap._scan_get("new") == "x"
    recap._scan_put(None, "ignored")
    assert recap._scan_get(None) is None


@pytest.mark.asyncio
async def test_person_facts_sort_runs_off_the_event_loop(full, monkeypatch):
    import threading

    threads = []
    real = mf._sorted_tagged

    def spy(tagged):
        threads.append(threading.current_thread() is threading.main_thread())
        return real(tagged)

    monkeypatch.setattr(mf, "_sorted_tagged", spy)
    summary = await summary_of(full, "空野ひかり")
    tagged = await mf.get_person_facts(full, summary)
    assert threads == [False]
    assert tagged == sorted(tagged, key=lambda t: (t[1].ts, t[1].id, t[0]))


# --- cross-layer contract -----------------------------------------------------------


def test_letter_sentence_constant_is_a_sentence_of_letter():
    sens = [
        s.strip() for s, _ in heart.sentence_spans(heart.normalise_newlines(LETTER))
    ]
    assert LETTER_SENTENCE in sens


CONTRACT = CONTRACT_DIR / "recap_v8.json"
PHRASE = "今日もおつかれさまでした🌙"


def phrase_rows():
    """Standard tier without a strong sentence: the sentence falls back to her phrase."""
    rows = [m(1, "2026-01-02 08:00", "今年もよろしくお願いします")]
    rows += [
        m(10 + k, f"2026-{1 + k // 4:02d}-{3 + 5 * (k % 4):02d} 22:00", PHRASE)
        for k in range(36)
    ]
    rows += [pic(100 + k, f"2026-{2 + k:02d}-09 12:00") for k in range(4)]
    return rows


def notes_rows():
    """Full tier without a letter: short notes to the fan instead."""
    notes = (
        "%%%、いつもそばにいてくれてありがとう🌷",
        "%%%に会えて本当に嬉しかったよ🎀",
        "%%%のおかげで頑張れる気がする✨",
        "%%%がいるから毎日楽しいよ🎈",
        "%%%、応援してくれて本当にありがとう🍀",
        "%%%の言葉にいつも救われてるよ🕊️",
        "%%%と出会えて幸せだなって思う🌼",
        "%%%がいてくれて心強いよ🌈",
        "%%%に会えて幸せ✨",
        "%%%がいて心強い🌈",
        "%%%に届けたい歌がまだまだあるよ🎶",
        "%%%、ずっと一緒にいてね🫧",
    )
    rows = [m(1, "2026-01-01 00:00:09", NEW_YEAR)]
    rows += every(2, date(2026, 1, 2), date(2026, 11, 30), 1000)
    rows += [
        m(3000 + j, f"2026-{1 + j % 11:02d}-{15 + j // 11:02d} 22:30", t)
        for j, t in enumerate(notes)
    ]
    rows += [pic(3500 + k, f"2026-{2 + 2 * k:02d}-16 12:00") for k in range(5)]
    return rows


# A re-subscriber (lapsed May 11-31, recorded streaks) who writes きみ until
# April and あなた from June: shift mode, a hatched hole, a thousandth message.
SHIFT_START, SHIFT_END = date(2026, 2, 1), date(2026, 12, 8)
SHIFT_HOLE = (date(2026, 5, 11), date(2026, 5, 31))
SHIFT_QUIET = date(2026, 7, 28)
SHIFT_STREAKS = [
    {"start": "2026-02-01", "seen_from": "2026-02-01", "seen_to": "2026-05-10"},
    {"start": "2026-06-01", "seen_from": "2026-06-01", "seen_to": "2026-12-08"},
]
KIMI_LINES = (
    "きみと散歩するのが楽しみ🐾",
    "料理を作ったらきみに食べてほしい",
    "きみの好きな本を読み始めたよ📚",
    "映画館できみを思い出した🎬",
    "旅行の写真をきみに見せたい",
    "きみの毎日が楽しいものでありますように",
    "きみと同じ空を見てる気がする",
    "きみに会える日が待ち遠しいな",
    "きみの声が聞けたら元気が出るのに",
    "きみが笑ってくれるとうれしい😊",
)
ANATA_LINES = (
    "あなたと海に行きたいな🌊",
    "山登りはあなたも好き？ううん、きっと好き",
    "街の灯りがあなたみたいに優しい",
    "あなたの毎日が穏やかでありますように",
    "あなたに届けたい歌がたくさんある🎶",
    "あなたと見た夕焼けを覚えてる🌇",
    "あなたがいるから頑張れるよ",
    "あなたの好きな季節はもうすぐだね🍂",
    "あなたに会えて本当によかった💐",
    "あなたの笑顔を思い浮かべてる",
    "あなたと過ごす時間が宝物です",
    "あなたにも見せたい景色がある🏞️",
)
KIMI_ASKS = (
    "きみは今日なに食べた？🍙",
    "きみはお昼ごはん何にした？",
    "きみは夜ご飯なに食べた？",
    "きみは昨日ちゃんと寝れた？😴",
    "きみは朝ちゃんと起きれた？⏰",
)
ANATA_ASKS = (
    "あなたはランチどこで食べた？",
    "あなたは今日ちゃんと寝れそう？",
    "あなたは週末なにしてた？",
    "あなたは明日なにする予定？",
    "あなたは最近なに読んだ？📖",
    "あなたは元気にしてる？",
)
SHIFT_STARRED = (
    "新しいカフェで季節のケーキを食べたよ🍰",
    "今日は雲がとってもきれいだった☁️",
    "レッスンで新しい振りを覚えたよ💃",
)
SHIFT_LETTER = "\n\n".join(
    [
        "%%%へ🌸",
        "今年はいろんなことがあって、春から夏にかけては毎日がとても忙しくて、"
        "朝早くからレッスンに通って夜遅くまで練習をして、帰り道に見上げた月がきれいで、"
        "また明日も頑張ろうって思える日がたくさんありました。" * 2,
        "秋になってからは少しずつ気持ちに余裕ができて、好きな本を読んだり、"
        "新しいお店を探したりする時間も増えて、季節の移り変わりを感じながら"
        "毎日を過ごしていました。" * 2,
        "冬が近づいてきて、寒い日が続くようになったけれど、温かい飲み物を片手に"
        "今年一年のことを思い返していると、本当にたくさんの思い出があったなって"
        "しみじみ感じています。" * 2,
        "季節がめぐるたびに、あなたと過ごした日々を思い出して胸が温かくなるの。"
        "あなたが見つけてくれて、わたしは本当に救われたよ。"
        "あなたが応援してくれたから、毎日が本当に幸せで、心からありがとうって思っています🫶",
    ]
)


def shift_rows():
    """Full tier, 1,000+ messages: shift, recorded hole, quiet day, letter."""
    rows: list[dict] = []
    k = 0
    d = SHIFT_START
    hole = {SHIFT_HOLE[0] + timedelta(days=i) for i in range(21)}
    while d <= SHIFT_END:
        if d not in hole and d != SHIFT_QUIET:
            day = d.isoformat()
            rows += [
                m(10000 + 4 * k, f"{day} 07:10", f"おはよう☀️{chatter(k)}"),
                m(10001 + 4 * k, f"{day} 13:00", chatter(k + 3)),
                m(10002 + 4 * k, f"{day} 19:00", chatter(k + 5)),
                m(10003 + 4 * k, f"{day} 23:40", "おやすみ🌙またあした"),
            ]
            k += 1
        d += timedelta(days=1)
    rows.append(
        m(9000, "2026-07-29 06:00", "地震があったけど大丈夫だった？無事でいてね")
    )
    rows += [
        m(9100 + j, f"2026-{2 + j % 3:02d}-{10 + j:02d} 20:30", t)
        for j, t in enumerate(KIMI_LINES)
    ]
    rows += [
        m(9200 + j, f"2026-{6 + j % 6:02d}-{10 + j:02d} 20:30", t)
        for j, t in enumerate(ANATA_LINES)
    ]
    rows += [
        m(9300 + j, f"2026-{2 + j % 3:02d}-{3 + j:02d} 18:30", t)
        for j, t in enumerate(KIMI_ASKS)
    ]
    rows += [
        m(9400 + j, f"2026-{6 + j:02d}-04 18:30", t) for j, t in enumerate(ANATA_ASKS)
    ]
    rows += [
        m(9500, "2026-03-03 21:00", "%%%ー！"),
        m(9501, "2026-09-09 21:00", "ねぇ%%%"),
        m(9502, "2026-10-20 22:00", SHIFT_LETTER),
    ]
    rows += [
        m(9600 + j, f"2026-08-08 1{j}:20", f"夏祭りの準備{j + 1}日目だよ🏮")
        for j in range(5)
    ]
    rows.append(
        m(9610, "2026-08-08 20:45", "浴衣で花火を見たよ、夜空がとってもきれいだった🎆")
    )
    rows += [
        m(9700 + j, f"2026-{4 + 3 * j:02d}-21 16:00", t, fav=True)
        for j, t in enumerate(SHIFT_STARRED)
    ]
    rows += [
        voice(
            9800 + j,
            # May's call before the recorded hole (May 11 - 31), not inside it
            f"2026-{2 + j:02d}-{(25, 25, 25, 8, 25)[j]:02d} "
            f"{(12, 23, 12, 23, 12)[j]}:00",
            70.0,
            fav=j == 2,
        )
        for j in range(5)
    ]
    rows += [
        pic(
            9900 + j,
            f"2026-{(2, 3, 4, 6, 7, 9, 10, 11)[j]:02d}-12 12:00",
            fav=j in (1, 4),
        )
        for j in range(8)
    ]
    return rows


SHIFT_IMAGES = {9900 + j: (30, 40) for j in range(8)}  # portrait only


def pronoun_rows():
    """Standard tier: きみ only, and notes that name the fan instead."""
    rows = [m(1, "2026-01-03 09:00", "今年もたくさんお話ししようね🎍")]
    rows += [  # five messages: the floor for stating a pronoun
        m(20 + j, f"2026-{2 + 2 * j:02d}-08 20:00", t)
        for j, t in enumerate(KIMI_LINES[:5])
    ]
    rows += [
        m(30, "2026-03-15 21:00", "%%%に会えて幸せな一年でした✨"),
        m(31, "2026-06-15 21:00", "%%%がいてくれて心強いよ🌈"),
        m(32, "2026-09-15 21:00", "%%%のおかげで毎日笑顔🌻"),
    ]
    rows += every(9, date(2026, 1, 5), date(2026, 11, 30), 100)[:30]
    rows += [pic(200 + j, f"2026-{2 + 2 * j:02d}-11 12:00") for j in range(5)]
    return rows


def two_forms_rows():
    """Standard tier: きみ and あなた all year, a birthday, notes, the name alone.

    Her first words are the name alone, and so is every other name-only
    message: the name-only example has nothing left to show.
    """
    rows = [m(2, "2026-01-02 08:00", "%%%ー！")]
    rows += [m(1, "2026-01-03 09:00", "今年もたくさんお話ししようね🎍")]
    rows += [
        m(20 + j, f"2026-{1 + j:02d}-08 20:00", t) for j, t in enumerate(KIMI_LINES)
    ]
    rows += [
        m(40 + j, f"2026-{1 + j:02d}-18 20:00", t)
        for j, t in enumerate(ANATA_LINES[:6])
    ]
    rows += [
        m(60, "2026-02-02 21:00", "%%%ー！"),
        m(61, "2026-04-04 21:00", "%%%〜！"),
        m(62, "2026-06-06 21:00", "%%%に会えて幸せな一年でした✨"),
        m(63, "2026-04-15 12:00", "今日は誕生日！ケーキでお祝いしてもらったよ🎂"),
        m(64, "2026-04-15 20:00", "誕生日を一緒にお祝いしてくれてうれしい🎉"),
        m(65, "2026-09-03 03:15", "眠れなくて星を数えてたよ🌌"),
    ]
    rows += every(9, date(2026, 1, 5), date(2026, 11, 30), 100)[:30]
    rows += [pic(200 + j, f"2026-{2 + 2 * j:02d}-11 12:00") for j in range(5)]
    return rows


CONTRACT_VARIANTS = {
    # every variant the frontend wave needs a real example of (brief 4.8)
    "you:nickname",
    "you:two",
    "you:shift",
    "you:pronoun",
    "asks:two_topics",
    "only_name",
    "only_name:text_null",
    "bubble:form",
    "bubble:ask",
    "bubble:note",
    "year_map:off_and_month_from",
    "pin:top_day",
    "pin:birthday",
    "pin:letter",
    "pin:latest",
    "pin:quiet",
    "pin:thousandth",
    "pin:first",
    "pins:two_quotes",
    "stars:texts",
    "voice:star",
    "voice:longest",
    "voice:night",
    "voice:night_null",
    "her_day:greetings",
    "her_day:greetings_null",
    "letter:emoji_before_highlight",
    "letter:elided",
    "months:photo_null",
    "months:line_null",
    "hero:landscape",
    "hero:portrait",
    "cover:photo_null",
    "cover:final_open",
    "poster:year_map_only",
    "poster:every_style",
    "poster:facts_with_letters",
    "tier:short",
    "tier:none",
}


def contract_variants(recaps: dict) -> set[str]:
    """The variants of ``CONTRACT_VARIANTS`` that the cases carry."""
    out: set[str] = set()
    quotes = 0
    for rec in recaps.values():
        if not rec["slides"] and rec["tier"] in ("short", "none"):
            out.add("tier:" + rec["tier"])
        sl = slides_of(rec)
        po = rec["poster"]
        if sl and po is not None and po["styles"] == ["year_map"]:
            out.add("poster:year_map_only")
        if po is not None and po["styles"] == [
            "sentence",
            "title_page",
            "year_map",
            "twelve_months",
        ]:
            out.add("poster:every_style")
        if po is not None and any(f["key"] == "letters" for f in po["facts"]):
            out.add("poster:facts_with_letters")
        if sl and rec["phase"] == "final" and not rec["period"]["ended"]:
            out.add("cover:final_open")
        if "cover" in sl and sl["cover"]["photo"] is None:
            out.add("cover:photo_null")
        if you := sl.get("you"):
            out.add("you:" + you["mode"])
            if you["asks"] and len(you["asks"]["topics"]) >= 2:
                out.add("asks:two_topics")
            if you["only_name"]:
                out.add("only_name")
                if you["only_name"]["text"] is None:
                    out.add("only_name:text_null")
            out |= {"bubble:" + b["kind"] for b in you["bubbles"]}
        if ym := sl.get("year_map"):
            if ym["off"] and ym["month_from"] > 1:
                out.add("year_map:off_and_month_from")
            out |= {"pin:" + p["kind"] for p in ym["pins"]}
            quotes += sum(1 for p in ym["pins"] if p["quote"] is not None)
        if (st := sl.get("stars")) and st["texts"]:
            out.add("stars:texts")
        if v := sl.get("voice"):
            out.add("voice:" + v["pick"]["why"])
            out.add("voice:night" + ("_null" if v["night_count"] is None else ""))
        if hd := sl.get("her_day"):
            greet = (hd["ohayo_days"], hd["oyasumi_days"], hd["mata_ashita_days"])
            if all(g is not None for g in greet):
                out.add("her_day:greetings")
            if all(g is None for g in greet):
                out.add("her_day:greetings_null")
        if (lt := sl.get("letter")) and lt["mode"] == "letter":
            units = lt["text"].encode("utf-16-le")
            for a, _ in lt["highlights"]:
                before = units[: 2 * a].decode("utf-16-le")
                if any(ord(c) > 0xFFFF for c in before):
                    out.add("letter:emoji_before_highlight")
            if "（中略）" in lt["text"]:
                out.add("letter:elided")
        if mo := sl.get("months"):
            out |= {"months:photo_null" for c in mo["cells"] if c["photo"] is None}
            out |= {"months:line_null" for c in mo["cells"] if c["line"] is None}
        if se := sl.get("sentence"):
            w, h = se["photo"]["w"], se["photo"]["h"]
            if w and h and w != h:
                out.add("hero:landscape" if w > h else "hero:portrait")
    if quotes >= 2:
        out.add("pins:two_quotes")
    return out


@pytest.mark.asyncio
async def test_contract_fixture_for_the_frontend(tmp_path, monkeypatch, request):
    """Real v8 payloads for the frontend's next wave (``recap_v8.json``).

    The JSON is committed. When the payload changes, this test fails and leaves
    the file alone; regenerate it with ``SAKADESK_UPDATE_CONTRACT=1`` (see
    ``backend/tests/contract_fixture.py``), review the diff and commit it.
    """

    async def oshi(service):
        return {"空野ひかり"}

    monkeypatch.setattr(oshi_mod, "oshi_names", oshi)
    mi.set_db_path(tmp_path / "idx.db")
    app_state.set_db_path(tmp_path / "app.db")
    app_state.init_db()

    def service(name):
        d = tmp_path / name / SVC_NAME
        d.mkdir(parents=True)
        return d

    full_svc = service("full")
    write_room(full_svc, HIKARI, full_rows(), letters=LETTERS)
    write_images(full_svc, HIKARI, IMAGE_SIZES)
    write_subs(full_svc, {"34": "2024-07-24"})
    write_room(
        full_svc,
        SHIZUKU,
        [m(k, f"2026-01-{1 + k:02d} 06:00", f"おはよう{k}☀️") for k in range(1, 13)],
    )
    standard = service("standard")
    write_room(standard, HIKARI, standard_rows())
    final_open = service("final_open")  # final phase, still writing at year end
    write_room(
        final_open,
        HIKARI,
        [*standard_rows(), m(990, "2026-12-20 20:00", chatter(3))],
    )
    phrase = service("phrase")
    write_room(phrase, HIKARI, phrase_rows())
    notes = service("notes")
    write_room(notes, HIKARI, notes_rows())
    shift = service("shift")
    write_room(shift, HIKARI, shift_rows())
    write_images(shift, HIKARI, SHIFT_IMAGES)
    write_subs(shift, {"34": "2026-02-01"}, {"34": SHIFT_STREAKS})
    # a second member silent on the same day: a quiet day needs two members
    quiet = date(2026, 7, 28)
    write_room(
        shift,
        SHIZUKU,
        [
            *every(1, date(2026, 1, 1), date(2026, 12, 1), 50000, 20, skip={quiet}),
            m(59000, "2026-07-29 07:00", "台風で大変だったね、みんな無事でいてね"),
        ],
    )
    two = service("two")
    write_room(two, HIKARI, two_forms_rows())
    write_images(two, HIKARI, {200 + j: (40, 30) for j in range(5)})
    arch.write_side_inputs(two, birthdays={"空野ひかり": "2004-04-15"})
    pronoun = service("pronoun")
    write_room(pronoun, HIKARI, pronoun_rows())
    write_images(pronoun, HIKARI, {200 + j: (40, 30) for j in range(5)})
    short = service("short")
    write_room(
        short,
        HIKARI,
        [m(k, f"2026-03-{1 + k:02d} 20:00", chatter(k)) for k in range(12)],
    )
    none = service("none")
    write_room(
        none, HIKARI, [m(k, f"2026-03-{1 + k:02d} 20:00", chatter(k)) for k in range(3)]
    )
    faces_svc = service("faces")
    write_room(faces_svc, HIKARI, [*full_rows(), starred_video()])
    write_images(faces_svc, HIKARI, IMAGE_SIZES)
    write_subs(faces_svc, {"34": "2024-07-24"})
    write_video(faces_svc)

    full_partial = await build(full_svc, "空野ひかり", PARTIAL)
    # Then the fan let every subscription lapse (reach.period_ended: the final
    # recaps end, as a cover's "until" needs), except for final_open: the
    # server states it active, so its quiet tail after Dec 20 stays open
    # (quiet_still_running, a final case decided by the server's state).
    for d in tmp_path.glob(f"*/{SVC_NAME}"):
        on = d == final_open
        (d / "sync_metadata.json").write_text(
            json.dumps({"server_groups": {"34": {"is_active": on}}}),
            encoding="utf-8",
        )
    recaps = {
        "full_partial": full_partial,
        "full_final": await build(full_svc, "空野ひかり", FINAL),
        "standard": await build(standard, "空野ひかり", FINAL),
        "final_open": await build(final_open, "空野ひかり", FINAL),
        "phrase_fallback": await build(phrase, "空野ひかり", FINAL),
        "notes_mode": await build(notes, "空野ひかり", FINAL),
        "shift_resubscribed": await build(shift, "空野ひかり", FINAL),
        "two_forms": await build(two, "空野ひかり", FINAL),
        "pronoun_notes": await build(pronoun, "空野ひかり", FINAL),
        "tier_short": await build(short, "空野ひかり", FINAL),
        "tier_none": await build(none, "空野ひかり", FINAL),
    }
    person = people.person_key(await summary_of(full_svc, "空野ひかり"))
    hero = slides_of(recaps["full_final"])["sentence"]["photo"]
    other = next(i for i in PHOTO_IDS if i != hero["message_id"])
    user_store.set_recap_choice(
        SERVICE,
        person,
        2026,
        photo=(hero["member_path"], other),
        sentence=(hero["member_path"], 3001, LETTER_SENTENCE),
        now=datetime(2026, 12, 20, tzinfo=timezone.utc),
    )
    recaps["full_chosen"] = await build(full_svc, "空野ひかり", FINAL)
    user_store.clear_recap_choice(SERVICE, person, 2026)
    assert recaps["full_chosen"]["poster"]["chosen"] == {
        "sentence": True,
        "photo": True,
    }
    engine = faces_engine(videos={"4000.mp4": video_result(her_run())})
    start_faces(EngineFactory(engine))
    try:
        recaps["faces_ready"] = await build(faces_svc, "空野ひかり", FINAL)
    finally:
        await stop_faces()
    assert recaps["faces_ready"]["faces"] == "ready"
    assert slides_of(recaps["faces_ready"])["cover"]["video"] is not None
    assert all(
        r["faces"] == "unavailable" for k, r in recaps.items() if k != "faces_ready"
    )
    assert recaps["standard"]["tier"] == "standard"
    assert slides_of(recaps["phrase_fallback"])["sentence"]["mode"] == "phrase"
    assert slides_of(recaps["notes_mode"])["letter"]["mode"] == "notes"
    assert recaps["tier_none"]["slides"] == []
    assert CONTRACT_VARIANTS - contract_variants(recaps) == set()
    with time_machine.travel(PARTIAL, tick=False):
        now = datetime.now(timezone.utc)
        overview = await recap.build_members_overview(SERVICE, full_svc, 2026, now=now)
        years = {"years": await recap.recap_years(full_svc, now=now)}
    doc = {"member_recaps": recaps, "overview": overview, "years": years}
    text = json.dumps(doc, ensure_ascii=False, indent=1, sort_keys=True) + "\n"
    assert str(tmp_path) not in text
    assert len(text.encode("utf-8")) < 500_000
    check_contract(CONTRACT, text, request.node.nodeid)


# --- one tier window everywhere (fix round 1) ------------------------------------


@pytest.mark.asyncio
async def test_tier_is_the_same_in_the_recap_overview_and_years(svc, monkeypatch):
    _no_oshi(monkeypatch)
    # 40 messages in Jan-Mar 2026; the stored start is later than all of them
    write_room(
        svc,
        HIKARI,
        [
            m(k, f"2026-{1 + k // 14:02d}-{1 + k % 14:02d} 20:00", chatter(k))
            for k in range(40)
        ],
    )
    # 12 messages in 2025, all before her stored start
    write_room(
        svc,
        SHIZUKU,
        [m(k, f"2025-05-{1 + k:02d} 20:00", f"話{k}🌷") for k in range(12)],
    )
    write_subs(svc, {"34": "2026-06-01", "40": "2026-01-01"})
    p = await build(svc, "空野ひかり", PARTIAL)
    with time_machine.travel(PARTIAL, tick=False):
        now = datetime.now(timezone.utc)
        o26 = await recap.build_members_overview(SERVICE, svc, 2026, now=now)
        o25 = await recap.build_members_overview(SERVICE, svc, 2025, now=now)
        years = await recap.recap_years(svc, now=now)
    tiers26 = {x["name"]: x["tier"] for x in o26["members"]}
    tiers25 = {x["name"]: x["tier"] for x in o25["members"]}
    assert p["tier"] == tiers26["空野 ひかり"] == "standard"
    assert tiers25 == {"海辺 しずく": "short"}  # counted although before her start
    assert years == [2026]  # a year of only short members has no recap


def test_facts_window_edges():
    def at(i, jst):
        ts = datetime.strptime(jst, "%Y-%m-%d %H:%M").replace(tzinfo=JST)
        return (
            "r",
            _fact(
                i,
                ts.date(),
                ts=ts.astimezone(timezone.utc),
                hour=ts.hour,
                minute=ts.minute,
            ),
        )

    tagged = [
        at(1, "2026-01-01 00:00"),
        at(2, "2026-12-31 23:59"),
        at(3, "2027-01-01 00:10"),
    ]
    window = recap_inputs.window_items(tagged, 2026, FINAL)
    assert [f.id for _, f in window] == [1, 2]
    assert [f.id for _, f in recap_inputs.window_items(tagged, 2027, FINAL)] == [3]


@pytest.mark.asyncio
async def test_short_member_reads_no_texts_and_no_image_sizes(svc, monkeypatch):
    rows = [m(k, f"2026-03-{1 + k:02d} 20:00", chatter(k)) for k in range(11)]
    rows.append(pic(50, "2026-03-20 12:00"))
    write_room(svc, HIKARI, rows)
    write_images(svc, HIKARI, {50: (40, 30)})
    calls = {"texts": 0, "sizes": 0}
    real_texts, real_size = mf.load_texts, recap_inputs.image_size

    def texts(*a, **k):
        calls["texts"] += 1
        return real_texts(*a, **k)

    def size(*a, **k):
        calls["sizes"] += 1
        return real_size(*a, **k)

    monkeypatch.setattr(mf, "load_texts", texts)
    monkeypatch.setattr(recap_inputs, "image_size", size)
    p = await build(svc, "空野ひかり", PARTIAL)
    assert p["tier"] == "short" and p["slides"] == []
    assert calls == {"texts": 0, "sizes": 0}


@pytest.mark.parametrize(
    ("rooms", "expected"),
    [
        (((HIKARI, True),), set()),  # one eligible: her own day off is not shared
        (((HIKARI, True), (SHIZUKU, True)), {QUIET_DAY}),  # two: both needed
        (((HIKARI, True), (SHIZUKU, False)), set()),
    ],
)
@pytest.mark.asyncio
async def test_quiet_day_threshold_follows_the_eligible_count(svc, rooms, expected):
    for room, safe in rooms:
        write_room(svc, room, daily_until_june(SAFE if safe else CALM))
    write_room(
        svc, AKARI, [m(k, f"2026-02-{1 + k:02d} 20:00", chatter(k)) for k in range(12)]
    )
    with time_machine.travel(PARTIAL, tick=False), capture_logs() as logs:
        days = await recap._quiet_days(svc, 2026, datetime.now(timezone.utc))
    assert days == expected
    [crumb] = [e for e in logs if e["event"] == "recap.quiet_days"]
    assert crumb["eligible"] == len(rooms)


# --- quiet-day scan: texts only for candidate days, one scan at a time ----------


@pytest.mark.asyncio
async def test_quiet_scan_reads_texts_only_for_days_that_can_reach_the_threshold(
    svc, monkeypatch
):
    # Two eligible members (threshold 2): HIKARI misses QUIET_DAY, SHIZUKU
    # misses the day before it, so no day can reach two members.
    write_room(svc, HIKARI, daily_until_june(SAFE))
    other = [
        r
        for r in daily_until_june(CALM)
        if not r["timestamp"].startswith(
            utc(f"{QUIET_DAY - timedelta(days=1)} 20:00")[:10]
        )
    ]
    other.append(m(900, f"{QUIET_DAY} 20:00", chatter(1)))  # she posted that day
    write_room(svc, SHIZUKU, other)
    calls = []
    real = mf.load_texts

    def texts(*a, **k):
        calls.append(a)
        return real(*a, **k)

    monkeypatch.setattr(mf, "load_texts", texts)
    with time_machine.travel(PARTIAL, tick=False):
        days = await recap._quiet_days(svc, 2026, datetime.now(timezone.utc))
    assert days == frozenset() and calls == []


@pytest.mark.asyncio
async def test_concurrent_quiet_scans_run_once(svc):
    write_room(svc, HIKARI, daily_until_june(SAFE))
    write_room(svc, SHIZUKU, daily_until_june(SAFE))
    with time_machine.travel(PARTIAL, tick=False), capture_logs() as logs:
        now = datetime.now(timezone.utc)
        a, b = await asyncio.gather(
            recap._quiet_days(svc, 2026, now), recap._quiet_days(svc, 2026, now)
        )
    assert a == b == {QUIET_DAY}
    outcomes = sorted(e["outcome"] for e in logs if e["event"] == "recap.quiet_days")
    assert outcomes == ["hit", "miss"]


@pytest.mark.asyncio
async def test_a_day_two_of_five_members_share_is_neither_read_nor_returned(
    svc, monkeypatch
):
    rooms = (HIKARI, SHIZUKU, TSUMUGI, AKARI, MIZUKI)
    for j, room in enumerate(rooms):
        rows = daily_until_june(SAFE)
        if j >= 2:  # three members posted on the quiet day
            rows.append(m(900 + j, f"{QUIET_DAY} 20:00", chatter(j)))
        write_room(svc, room, rows)
    calls = []
    real = mf.load_texts

    def texts(*a, **k):
        calls.append(a)
        return real(*a, **k)

    monkeypatch.setattr(mf, "load_texts", texts)
    with time_machine.travel(PARTIAL, tick=False), capture_logs() as logs:
        days = await recap._quiet_days(svc, 2026, datetime.now(timezone.utc))
    assert days == frozenset() and calls == []
    [crumb] = [e for e in logs if e["event"] == "recap.quiet_days"]
    assert crumb["eligible"] == 5 and crumb["candidate_days"] == 0


@pytest.mark.parametrize(
    "after", ["悲しい訃報が届きました", "昨日は更新を自粛していました"]
)
def test_a_quiet_day_is_confirmed_by_mourning_or_restraint(after):
    d0 = date(2026, 3, 1)
    days = {d0 + timedelta(days=k): 1 for k in range(10) if k != 3}
    own = [("r", _fact(k, d0 + timedelta(days=k))) for k in range(10) if k != 3]

    def load(member_dir, ids):
        return {i: after if i == 4 else "" for i in ids}

    period = _period(d0, d0 + timedelta(days=9))
    assert recap_inputs.quiet_days_of(period, days, own, load) == {
        d0 + timedelta(days=3)
    }


# --- faces (R3) ----------------------------------------------------------------

HER_DIR = unit_vec(100)
OTHER_DIR = unit_vec(200)
STRANGER = PHOTO_IDS[0]  # a ★ picture whose only face is someone else
VIDEO_ID = 4000
SHORT_ROWS = [m(k, f"2026-03-{1 + k:02d} 20:00", chatter(k)) for k in range(12)]


def her_face(seed):
    return face_at(10, 5, 16, 16, emb=unit_vec(seed, near=HER_DIR, noise=0.04))


def faces_engine(**extra) -> FakeEngine:
    photos = {
        f"{pid}.jpg": photo_result(w=w, h=h, faces=[her_face(pid)])
        for pid, (w, h) in IMAGE_SIZES.items()
    }
    other = face_at(10, 5, 16, 16, emb=unit_vec(7, near=OTHER_DIR, noise=0.04))
    photos[f"{STRANGER}.jpg"] = photo_result(w=40, h=30, faces=[other])
    return FakeEngine(photos=photos, **extra)


def starred_video():
    return m(
        VIDEO_ID,
        "2026-11-03 20:00",
        fav=True,
        type_="video",
        media_file=media_path(HIKARI, "video", f"{VIDEO_ID}.mp4"),
    )


def write_video(svc):
    folder = svc / "messages" / HIKARI[0] / HIKARI[1] / "video"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"{VIDEO_ID}.mp4").write_bytes(b"invented clip bytes")


def her_run():
    """Eight frames, one every 0.5 s, of her face centred at (0.5, 0.375)."""
    return [
        VideoFrame(
            k * 0.5,
            1,
            face_at(
                150, 100, 100, 100, emb=unit_vec(600 + k, near=HER_DIR, noise=0.04)
            ),
        )
        for k in range(8)
    ]


@pytest.fixture(autouse=True)
def _fast_face_polls(monkeypatch):
    """No real waiting: the worker's wait polls and the recap's budget shrink."""
    monkeypatch.setattr(face_worker, "WAIT_POLL_S", 0.005)
    monkeypatch.setattr(recap, "FACE_WAIT_S", 5.0)
    yield
    face_worker._reset_for_tests()
    face_store._reset_for_tests()


class EngineFactory:
    """An engine factory carrying ``model_id``, as ``OpenCVEngine`` does in production."""

    def __init__(self, engine: FakeEngine) -> None:
        self.engine = engine
        self.model_id = engine.model_id

    def __call__(self) -> FakeEngine:
        return self.engine


def start_faces(engine_factory, busy=None):
    face_store._reset_for_tests()
    return face_worker.start(
        engine_factory=engine_factory, is_busy=lambda: busy, poll_s=0.01
    )


async def stop_faces():
    w = face_worker.active()
    await face_worker.stop()
    face_worker._reset_for_tests()
    if w is not None and w.thread is not None:
        w.thread.join(1.0)
        assert not w.thread.is_alive()


@pytest_asyncio.fixture
async def faces_on():
    w = start_faces(EngineFactory(faces_engine()))
    assert w.model_id == "fake-model:1"  # the first token already names the model
    yield w
    await stop_faces()


def every_photo(payload):
    out = []
    for s in payload["slides"]:
        d = s["data"]
        out += [d["photo"]] if s["key"] == "cover" and d["photo"] else []
        out += [c["photo"] for c in d.get("film", [])]
        out += [c["photo"] for c in d.get("cells", []) if c.get("photo")]
    out += (payload["poster"] or {}).get("photos", [])
    return out


@pytest.mark.asyncio
async def test_faces_ready_fill_face_boxes_and_keep_a_stranger_out(full, faces_on):
    with capture_logs() as logs:
        p = await build(full, "空野ひかり", FINAL)
    assert p["faces"] == "ready"
    picked = every_photo(p)
    assert picked and all(ph["message_id"] != STRANGER for ph in picked)
    her = [ph for ph in picked if ph["is_her"]]
    assert her and her[0]["face"] == {"x": 0.25, "y": 0.1667, "w": 0.4, "h": 0.5333}
    stars = slides_of(p)["stars"]["photos"]
    stranger = next(ph for ph in stars if ph["message_id"] == STRANGER)
    assert stranger["is_her"] is False  # a ★ tile is the fan's own pick: shown, marked
    (built,) = [e for e in logs if e["event"] == "recap.build"]
    assert {
        "faces": "ready",
        "faces_missing": 0,
        "identity": "raw",
        "her_photos": 9,
        "not_her_photos": 1,
        "dim_photos": 0,
        "videos_scored": 0,
    }.items() <= built.items()
    (ident,) = [e for e in logs if e["event"] == "recap.identity"]
    assert {k: ident[k] for k in ("mode", "faces", "her", "not_her")} == {
        "mode": "raw",
        "faces": 10,
        "her": 9,
        "not_her": 1,
    }
    (wait,) = [e for e in logs if e["event"] == "recap.faces_wait"]
    # the two pool pictures without a file are never queued
    assert wait["ready"] is True and (wait["pool"], wait["jobs"]) == (12, 10)
    assert set(wait) == {
        "event",
        "log_level",
        "member_id",
        "year",
        "pool",
        "jobs",
        "ready",
        "waited_ms",
    }


@pytest.mark.asyncio
async def test_a_member_the_feed_analysed_needs_no_recap_job(
    full, faces_on, monkeypatch
):
    """The seam: the feed and the recap agree on job keys and freshness."""
    from backend.services.memories.faces import feed

    async def no_oshi(service):
        return set()

    monkeypatch.setattr(feed.people, "service_data_dir", lambda service: full)
    monkeypatch.setattr(feed.oshi_mod, "oshi_names", no_oshi)
    with time_machine.travel(FINAL, tick=False):
        queued = await feed.feed_service(SERVICE, now=FINAL, year=2026)
    assert queued == 10
    assert await until_drained(faces_on)
    with capture_logs() as logs:
        p = await build(full, "空野ひかり", FINAL)
    (wait,) = [e for e in logs if e["event"] == "recap.faces_wait"]
    assert (wait["pool"], wait["jobs"], wait["ready"]) == (12, 0, True)
    assert p["faces"] == "ready"


async def until_drained(w, timeout: float = 5.0) -> bool:
    for _ in range(int(timeout / 0.005)):
        snap = w.snapshot()
        if snap["pending"] == 0 and snap["done"] >= snap["queued"]:
            return True
        await asyncio.sleep(0.005)
    return False


@pytest.mark.asyncio
async def test_ready_faces_are_cached_until_the_store_changes(full, faces_on):
    await build(full, "空野ひかり", FINAL)
    with capture_logs() as logs:
        await build(full, "空野ひかり", FINAL)
    assert {"event": "recap.cache", "outcome": "hit"}.items() <= next(
        e for e in logs if e["event"] == "recap.cache"
    ).items()
    await asyncio.to_thread(
        face_store.put_photo,
        "elsewhere",
        "room",
        "room/x.jpg",
        (1, 1),
        faces_on.model_id,
        None,
    )
    with capture_logs() as logs:
        await build(full, "空野ひかり", FINAL)
    assert next(e for e in logs if e["event"] == "recap.cache")["outcome"] == "miss"


@pytest.mark.asyncio
async def test_a_paused_worker_gives_a_partial_uncached_payload_within_the_budget(
    full, monkeypatch
):
    monkeypatch.setattr(recap, "FACE_WAIT_S", 0.3)
    start_faces(faces_engine, busy="shutdown")
    try:
        started = time.perf_counter()
        with capture_logs() as logs:
            p = await build(full, "空野ひかり", FINAL)
        assert time.perf_counter() - started < 5.0
        assert p["faces"] == "partial"
        assert any(
            e["event"] == "recap.cache_skipped" and e["reason"] == "faces_partial"
            for e in logs
        )
        (wait,) = [e for e in logs if e["event"] == "recap.faces_wait"]
        assert wait["ready"] is False and (wait["pool"], wait["jobs"]) == (12, 10)
        (built,) = [e for e in logs if e["event"] == "recap.build"]
        assert built["faces_missing"] == 10  # files without a fresh row
        with capture_logs() as logs:
            await build(full, "空野ひかり", FINAL)
        assert [e["outcome"] for e in logs if e["event"] == "recap.cache"] == ["miss"]
    finally:
        await stop_faces()


@pytest.mark.asyncio
@pytest.mark.parametrize("wait_s, given", [(5.0, 3.5), (1.0, 0.0)])
async def test_the_budget_counts_from_the_request_start(
    full, monkeypatch, wait_s, given
):
    """A stepping clock: 1.5 s pass between the request's start and the wait."""
    monkeypatch.setattr(recap, "FACE_WAIT_S", wait_s)
    ticks = itertools.chain([100.0], itertools.repeat(101.5))
    monkeypatch.setattr(recap, "_clock", lambda: next(ticks))
    start_faces(EngineFactory(faces_engine()), busy="shutdown")
    seen = []

    async def spy(self, jobs, timeout_s):
        seen.append(timeout_s)
        return False

    monkeypatch.setattr(face_worker.FaceWorker, "wait_for", spy)
    try:
        p = await build(full, "空野ひかり", FINAL)
    finally:
        await stop_faces()
    assert p["faces"] == "partial"
    assert seen == [given]


@pytest.mark.asyncio
async def test_unavailable_faces_fall_back_to_the_quality_picks(full):
    plain = await build(full, "空野ひかり", FINAL)
    start_faces(lambda: FakeEngine(fail_load="model_missing"))
    try:
        with capture_logs() as logs:
            off = await build(full, "空野ひかり", PARTIAL)
            again = await build(full, "空野ひかり", FINAL)
    finally:
        await stop_faces()
    assert off["faces"] == again["faces"] == "unavailable"
    assert [s["key"] for s in again["slides"]] == [s["key"] for s in plain["slides"]]
    assert every_photo(again) == every_photo(plain)
    assert any(e["event"] == "faces.unavailable" for e in logs)
    idents = [e for e in logs if e["event"] == "recap.identity"]
    assert idents and all(e["mode"] == "off" for e in idents)


@pytest.mark.asyncio
async def test_a_starred_video_of_her_becomes_the_cover_video(svc):
    write_room(svc, HIKARI, [*full_rows(), starred_video()])
    write_images(svc, HIKARI, IMAGE_SIZES)
    write_subs(svc, {"34": "2024-07-24"})
    write_video(svc)
    engine = faces_engine(videos={f"{VIDEO_ID}.mp4": video_result(her_run())})
    start_faces(lambda: engine)
    try:
        with capture_logs() as logs:
            p = await build(svc, "空野ひかり", FINAL)
    finally:
        await stop_faces()
    video = slides_of(p)["cover"]["video"]
    assert video["start"] == 0.0 and video["end"] == 4.0
    assert video["focus"] == {"x": 0.5, "y": 0.375}
    assert video["media_url"].endswith(f"{VIDEO_ID}.mp4")
    (wait,) = [e for e in logs if e["event"] == "recap.faces_wait"]
    assert (wait["pool"], wait["jobs"]) == (13, 11)
    (built,) = [e for e in logs if e["event"] == "recap.build"]
    assert built["videos_scored"] == 1


@pytest.mark.asyncio
async def test_without_a_known_identity_there_is_no_cover_video(svc):
    """No one-face photo: picks by quality only, and no cover video (§6.4)."""
    write_room(svc, HIKARI, [*full_rows(), starred_video()])
    write_images(svc, HIKARI, IMAGE_SIZES)
    write_subs(svc, {"34": "2024-07-24"})
    write_video(svc)
    engine = FakeEngine(
        photos={f"{pid}.jpg": photo_result(w=40, h=30) for pid in IMAGE_SIZES},
        videos={f"{VIDEO_ID}.mp4": video_result(her_run())},
    )
    start_faces(lambda: engine)
    try:
        with capture_logs() as logs:
            p = await build(svc, "空野ひかり", FINAL)
    finally:
        await stop_faces()
    assert p["faces"] == "ready"
    assert slides_of(p)["cover"]["video"] is None
    assert all(ph["is_her"] is None and ph["face"] is None for ph in every_photo(p))
    (ident,) = [e for e in logs if e["event"] == "recap.identity"]
    assert ident["mode"] == "unknown" and ident["faces"] == 0


def _pool(svc):
    async def go():
        summary = await summary_of(svc, "空野ひかり")
        return await mf.get_person_facts(svc, summary)

    tagged = asyncio.run(go())
    own = ri.own_items(ri.window_items(tagged, 2026, FINAL))
    items = ri.period_items(own, _period(date(2026, 1, 1), date(2026, 12, 31)))
    return items, ri.pool_photos(items, lambda rel, mid: "")


def test_attach_faces_off_reads_nothing(full, monkeypatch):
    items, photos = _pool(full)

    def boom(*a, **k):
        raise AssertionError("read")

    for name in ("stamp", "photo_rows", "video_rows", "embeddings", "generation"):
        monkeypatch.setattr(face_store, name, boom)
    fd = ri.attach_faces(full, photos, ri.pool_videos(items), None)
    assert fd == ri.FaceData("unavailable", tuple(photos), (), 0, "off", 0, 0, 0, 0)


def test_a_pool_file_outside_the_service_is_never_read(full, monkeypatch):
    items, photos = _pool(full)
    outside = dataclasses.replace(photos[0], media_file="..\\外の写真🌸.jpg")
    fact = dataclasses.replace(
        items[0][1], type="video", favorited=True, media_file="C:/動画.mp4"
    )
    stamped = []
    real = face_store.stamp
    monkeypatch.setattr(
        face_store, "stamp", lambda path: stamped.append(path) or real(path)
    )
    face_store._reset_for_tests()
    fd = ri.attach_faces(full, [outside], [(items[0][0], fact)], "fake-model:1")
    assert stamped == [] and fd.photos == (outside,) and fd.videos == ()
    assert fd.state == "ready" and fd.missing == 0 and fd.identity == "unknown"


def test_a_broken_face_store_means_no_faces_for_this_build(full, monkeypatch):
    items, photos = _pool(full)

    def locked(*a, **k):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(face_store, "photo_rows", locked)
    with capture_logs() as logs:
        fd = ri.attach_faces(full, photos, ri.pool_videos(items), "fake-model:1")
    assert fd == ri.FaceData(
        "unavailable", tuple(photos), (), 0, "off", 0, 0, 0, 0, True
    )
    assert logs == [
        {
            "event": "recap.faces_failed",
            "stage": "read",
            "error_type": "OperationalError",
            "log_level": "warning",
        }
    ]


@pytest.mark.asyncio
async def test_a_broken_face_store_never_fails_the_recap_and_is_not_cached(
    full, faces_on, monkeypatch
):
    real = face_store.embeddings

    def locked(*a, **k):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(face_store, "embeddings", locked)
    with capture_logs() as logs:
        p = await build(full, "空野ひかり", FINAL)
    assert p["faces"] == "unavailable" and p["slides"]
    assert [e["stage"] for e in logs if e["event"] == "recap.faces_failed"] == ["read"]
    assert any(
        e["event"] == "recap.cache_skipped" and e["reason"] == "faces_failed"
        for e in logs
    )
    monkeypatch.setattr(face_store, "embeddings", real)
    with capture_logs() as logs:
        again = await build(full, "空野ひかり", FINAL)
    assert next(e for e in logs if e["event"] == "recap.cache")["outcome"] == "miss"
    assert again["faces"] == "ready"


@pytest.mark.asyncio
async def test_an_unreadable_store_generation_skips_faces_and_the_cache(
    full, faces_on, monkeypatch
):
    def broken():
        raise sqlite3.DatabaseError("file is not a database")

    monkeypatch.setattr(face_store, "generation", broken)
    with capture_logs() as logs:
        p = await build(full, "空野ひかり", FINAL)
    assert p["faces"] == "unavailable" and p["slides"]
    assert [e for e in logs if e["event"] == "recap.faces_failed"] == [
        {
            "event": "recap.faces_failed",
            "stage": "token",
            "error_type": "DatabaseError",
            "log_level": "warning",
        }
    ]
    assert not any(e["event"] == "recap.faces_wait" for e in logs)
    assert any(
        e["event"] == "recap.cache_skipped" and e["reason"] == "faces_failed"
        for e in logs
    )


@pytest.mark.asyncio
async def test_a_store_failing_after_the_wait_builds_without_faces(
    full, faces_on, monkeypatch
):
    real_token, real_gen = recap._faces_token, face_store.generation
    calls = []

    def generation():
        if len(calls) >= 2:  # the token read after the wait
            raise sqlite3.OperationalError("database is locked")
        return real_gen()

    def token(model):
        calls.append(model)
        return real_token(model)

    monkeypatch.setattr(face_store, "generation", generation)
    monkeypatch.setattr(recap, "_faces_token", token)
    with capture_logs() as logs:
        p = await build(full, "空野ひかり", FINAL)
    assert p["faces"] == "unavailable" and p["slides"] and len(calls) == 2
    assert [e["stage"] for e in logs if e["event"] == "recap.faces_failed"] == ["token"]
    (ident,) = [e for e in logs if e["event"] == "recap.identity"]
    assert ident["mode"] == "off"
    assert any(
        e["event"] == "recap.cache_skipped" and e["reason"] == "faces_failed"
        for e in logs
    )


@pytest.mark.asyncio
async def test_a_quiet_card_is_ready_when_faces_are_on(svc, faces_on):
    write_room(svc, HIKARI, SHORT_ROWS)
    with capture_logs() as logs:
        p = await build(svc, "空野ひかり", FINAL)
    assert p["tier"] == "short" and p["slides"] == []
    assert p["faces"] == "ready"
    assert not any(e["event"] in ("recap.faces_wait", "recap.identity") for e in logs)
    with capture_logs() as logs:
        await build(svc, "空野ひかり", FINAL)
    assert next(e for e in logs if e["event"] == "recap.cache")["outcome"] == "hit"


@pytest.mark.asyncio
async def test_a_quiet_card_is_unavailable_when_faces_are_off(svc):
    write_room(svc, HIKARI, SHORT_ROWS)
    assert (await build(svc, "空野ひかり", FINAL))["faces"] == "unavailable"


def _face_jobs(svc):
    async def go():
        summary = await summary_of(svc, "空野ひかり")
        tagged = await mf.get_person_facts(svc, summary)
        return ri.face_jobs_for(svc, summary, tagged, 2026, FINAL)

    return asyncio.run(go())


def test_face_jobs_cover_the_pool_and_the_starred_videos(full):
    jobs = _face_jobs(full)
    assert {j.kind for j in jobs} == {"photo"} and len(jobs) == 12
    assert all(j.service_dir == str(full) and "\\" not in j.media_file for j in jobs)
    assert jobs[0].path == full / jobs[0].media_file


def test_face_jobs_without_a_period_are_empty(svc):
    write_room(svc, HIKARI, [m(1, "2025-03-01 20:00", chatter(1))])
    assert _face_jobs(svc) == []


def test_face_jobs_put_the_newest_six_starred_videos_last(svc):
    vids = [
        m(
            4100 + k,
            f"2026-{1 + k:02d}-02 20:00",
            fav=True,
            type_="video",
            media_file=media_path(HIKARI, "video", f"動画{k}🎬.mp4"),
        )
        for k in range(8)
    ]
    write_room(svc, HIKARI, [*full_rows(), *vids])
    jobs = _face_jobs(svc)
    videos = [j for j in jobs if j.kind == "video"]
    assert [j.kind for j in jobs[-6:]] == ["video"] * 6 and len(videos) == 6
    assert [j.media_file.rsplit("/", 1)[1] for j in videos] == [
        f"動画{k}🎬.mp4" for k in range(2, 8)
    ]


def test_faces_token_is_off_without_a_model():
    assert recap._faces_token(None) == "faces-off"


# --- faces: fixes after review ----------------------------------------------------


@pytest.mark.asyncio
async def test_a_store_write_during_the_build_makes_the_next_request_miss(
    full, faces_on, monkeypatch
):
    real = ri.attach_faces

    def attach_then_write(*a, **k):
        out = real(*a, **k)
        face_store.put_photo(
            "elsewhere", "room", "room/写真.jpg", (1, 1), faces_on.model_id, None
        )
        return out

    monkeypatch.setattr(ri, "attach_faces", attach_then_write)
    await build(full, "空野ひかり", FINAL)
    monkeypatch.setattr(ri, "attach_faces", real)
    with capture_logs() as logs:
        await build(full, "空野ひかり", FINAL)
    assert next(e for e in logs if e["event"] == "recap.cache")["outcome"] == "miss"


@pytest.mark.asyncio
async def test_a_file_the_worker_could_not_analyse_does_not_keep_the_recap_partial(
    full,
):
    engine = faces_engine(raise_on={f"{PHOTO_IDS[3]}.jpg"})
    start_faces(EngineFactory(engine))
    try:
        with capture_logs() as logs:
            p = await build(full, "空野ひかり", FINAL)
        assert p["faces"] == "ready"
        (built,) = [e for e in logs if e["event"] == "recap.build"]
        assert built["faces"] == "ready" and built["faces_missing"] == 1
        assert not any(e["event"] == "recap.cache_skipped" for e in logs)
        with capture_logs() as logs:
            again = await build(full, "空野ひかり", FINAL)
        assert next(e for e in logs if e["event"] == "recap.cache")["outcome"] == "hit"
        assert again["faces"] == "ready"
    finally:
        await stop_faces()


@pytest.mark.asyncio
async def test_a_fresh_pool_queues_nothing_and_does_not_wait(
    full, faces_on, monkeypatch
):
    await build(full, "空野ひかり", FINAL)
    # a new day: the cache misses, the store has every row
    queued = []
    real = face_worker.FaceWorker.enqueue
    monkeypatch.setattr(
        face_worker.FaceWorker,
        "enqueue",
        lambda self, jobs, priority: queued.append(len(jobs))
        or real(self, jobs, priority),
    )
    with capture_logs() as logs:
        p = await build(full, "空野ひかり", FINAL + timedelta(days=1))
    assert p["faces"] == "ready" and queued == []
    (wait,) = [e for e in logs if e["event"] == "recap.faces_wait"]
    assert (wait["pool"], wait["jobs"], wait["ready"], wait["waited_ms"]) == (
        12,
        0,
        True,
        0,
    )


def test_pending_jobs_drop_missing_files_and_fresh_rows(full, monkeypatch):
    jobs = _face_jobs(full)
    model = "fake-model:1"
    assert len(ri.pending_jobs(jobs, model)) == 10  # two pool files do not exist
    done = next(j for j in jobs if j.path.exists())
    face_store.put_photo(
        done.service_dir,
        done.member_dir,
        done.media_file,
        face_store.stamp(done.path),
        model,
        photo_result(w=40, h=30),
    )
    left = ri.pending_jobs(jobs, model)
    assert len(left) == 9 and done not in left
    assert len(ri.pending_jobs(jobs, "another-model:2")) == 10
    calls = {"photo_rows": 0, "video_rows": 0}
    for name in calls:
        real = getattr(face_store, name)

        def counting(*a, _name=name, _real=real, **k):
            calls[_name] += 1
            return _real(*a, **k)

        monkeypatch.setattr(face_store, name, counting)
    ri.pending_jobs(jobs, model)
    assert calls == {"photo_rows": 1, "video_rows": 0}  # one batched read per kind


def test_pending_jobs_keep_a_video_without_a_fresh_row(svc):
    write_room(svc, HIKARI, [*full_rows(), starred_video()])
    write_video(svc)
    jobs = _face_jobs(svc)
    (video,) = [j for j in ri.pending_jobs(jobs, "fake-model:1") if j.kind == "video"]
    face_store.put_video(
        video.service_dir,
        video.member_dir,
        video.media_file,
        face_store.stamp(video.path),
        "fake-model:1",
        video_result(her_run()),
    )
    assert not [j for j in ri.pending_jobs(jobs, "fake-model:1") if j.kind == "video"]


@pytest.mark.asyncio
async def test_a_store_error_while_listing_the_jobs_builds_without_faces(
    full, faces_on, monkeypatch
):
    def locked(*a, **k):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(face_store, "photo_rows", locked)
    with capture_logs() as logs:
        p = await build(full, "空野ひかり", FINAL)
    assert p["faces"] == "unavailable" and p["slides"]
    assert [
        (e["stage"], e["error_type"])
        for e in logs
        if e["event"] == "recap.faces_failed"
    ] == [("jobs", "OperationalError")]
    assert not any(e["event"] == "recap.faces_wait" for e in logs)
    assert any(
        e["event"] == "recap.cache_skipped" and e["reason"] == "faces_failed"
        for e in logs
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "target, stage",
    [
        ((face_store, "generation"), "token"),
        ((ri, "pending_jobs"), "jobs"),
        ((face_store, "embeddings"), "read"),
        ((face_identity, "identity_for"), "identity"),
    ],
)
async def test_an_unexpected_error_in_a_face_step_never_fails_the_recap(
    full, faces_on, monkeypatch, target, stage
):
    def boom(*a, **k):
        raise ValueError("invented failure")

    monkeypatch.setattr(*target, boom)
    with capture_logs() as logs:
        p = await build(full, "空野ひかり", FINAL)
    assert p["faces"] == "unavailable" and p["slides"]
    assert [
        {k: e[k] for k in ("stage", "error_type")}
        for e in logs
        if e["event"] == "recap.faces_failed"
    ] == [{"stage": stage, "error_type": "ValueError"}]
    assert any(
        e["event"] == "recap.cache_skipped" and e["reason"] == "faces_failed"
        for e in logs
    )
    with capture_logs() as logs:
        await build(full, "空野ひかり", FINAL)
    assert next(e for e in logs if e["event"] == "recap.cache")["outcome"] == "miss"


def test_a_failed_attach_is_marked_failed(full, monkeypatch):
    items, photos = _pool(full)
    monkeypatch.setattr(face_identity, "identity_for", lambda *a: 1 / 0)
    with capture_logs() as logs:
        fd = ri.attach_faces(full, photos, ri.pool_videos(items), "fake-model:1")
    assert fd.failed and fd.state == "unavailable" and fd.photos == tuple(photos)
    assert [e["stage"] for e in logs] == ["identity"]
    off = ri.attach_faces(full, photos, ri.pool_videos(items), None)
    assert not off.failed


def test_settled_jobs_make_a_pool_with_missing_rows_ready(full):
    items, photos = _pool(full)
    fd = ri.attach_faces(full, photos, ri.pool_videos(items), "fake-model:1")
    assert fd.state == "partial" and fd.missing == 10
    settled = ri.attach_faces(
        full, photos, ri.pool_videos(items), "fake-model:1", settled=True
    )
    assert settled.state == "ready" and settled.missing == 10


# --- faces: the wave review's fix round ----------------------------------------


def seed_room(service_dir, member_dir, n, near, seed0):
    """``n`` analysed one-face photos of one person under one store key."""
    for k in range(n):
        face_store.put_photo(
            str(service_dir),
            member_dir,
            f"{member_dir}/種{k}.jpg",
            (1, 1),
            "fake-model:1",
            photo_result(
                w=40,
                h=30,
                faces=[
                    face_at(
                        10, 5, 16, 16, emb=unit_vec(seed0 + k, near=near, noise=0.04)
                    )
                ],
            ),
        )


def identity_log(logs):
    (ident,) = [e for e in logs if e["event"] == "recap.identity"]
    return ident


@pytest.mark.asyncio
async def test_rows_under_an_earlier_output_folder_never_steer_the_mode(
    full, faces_on, tmp_path
):
    """One fan, one member, the output folder moved three times: still raw mode."""
    her_room = (await summary_of(full, "空野ひかり")).member_dirs[0]
    for k, old in enumerate(("前の出力1", "前の出力2", "前の出力3")):
        seed_room(tmp_path / old / SVC_NAME, her_room, 25, HER_DIR, 800 + 100 * k)
    with capture_logs() as logs:
        p = await build(full, "空野ひかり", FINAL)
    ident = identity_log(logs)
    assert (ident["mode"], ident["her"], ident["not_her"]) == ("raw", 9, 1)
    # only the current folder's ten analysed faces; her one room is short of 20
    assert (ident["bg_faces"], ident["bg_rooms"]) == (10, 0)
    assert sum(1 for ph in every_photo(p) if ph["is_her"]) >= 1


@pytest.mark.asyncio
async def test_her_own_rooms_alone_keep_raw_mode(full, faces_on):
    for k, room in enumerate(
        (("35 空野 ひかり", "59 空野 ひかり"), ("36 空野 ひかり", "60 空野 ひかり"))
    ):
        write_room(full, room, [m(9000 + k, "2026-04-01 20:00", chatter(k))])
    summary = await summary_of(full, "空野ひかり")
    assert len(summary.member_dirs) == 3
    for k, room in enumerate(summary.member_dirs):
        seed_room(full, room, 20, HER_DIR, 900 + 100 * k)
    with capture_logs() as logs:
        await build(full, "空野ひかり", FINAL)
    ident = identity_log(logs)
    assert (ident["mode"], ident["her"], ident["not_her"]) == ("raw", 9, 1)
    assert (ident["bg_faces"], ident["bg_rooms"]) == (70, 1)


@pytest.mark.asyncio
async def test_her_room_and_two_other_members_rooms_give_centred_mode(full, faces_on):
    her_room = (await summary_of(full, "空野ひかり")).member_dirs[0]
    seed_room(full, her_room, 20, HER_DIR, 900)
    seed_room(full, "40 海辺 しずく/64 海辺 しずく", 20, unit_vec(300), 1000)
    seed_room(full, "50 森川 つむぎ/70 森川 つむぎ", 20, unit_vec(400), 1100)
    with capture_logs() as logs:
        await build(full, "空野ひかり", FINAL)
    ident = identity_log(logs)
    assert (ident["mode"], ident["her"], ident["not_her"]) == ("centred", 9, 1)
    assert (ident["bg_faces"], ident["bg_rooms"]) == (70, 3)
    assert isinstance(ident["bg_faces"], int) and isinstance(ident["bg_rooms"], int)


@pytest.mark.asyncio
async def test_faces_that_cannot_be_imported_build_with_faces_off(full, monkeypatch):
    """numpy or the face store cannot be imported: faces off, as without models."""
    import sys

    import backend.services.memories.faces as faces_pkg

    plain = await build(full, "空野ひかり", PARTIAL - timedelta(days=1))
    monkeypatch.delattr(faces_pkg, "worker")
    monkeypatch.setitem(sys.modules, "backend.services.memories.faces.worker", None)
    with capture_logs() as logs:
        p = await build(full, "空野ひかり", PARTIAL)
    assert p["faces"] == "unavailable" and p["slides"]
    assert [
        (e["stage"], e["error_type"])
        for e in logs
        if e["event"] == "recap.faces_failed"
    ] == [("import", "ModuleNotFoundError")]
    assert identity_log(logs)["mode"] == "off"
    assert not any(e["event"] == "recap.faces_wait" for e in logs)
    with capture_logs() as logs:
        again = await build(full, "空野ひかり", PARTIAL)
    # Cached like any faces-off build; the import is still tried, and logged, first.
    assert next(e for e in logs if e["event"] == "recap.cache")["outcome"] == "hit"
    assert [e["stage"] for e in logs if e["event"] == "recap.faces_failed"] == [
        "import"
    ]
    assert not any(e["event"] == "recap.cache_skipped" for e in logs)
    assert again == p
    assert every_photo(again) == every_photo(plain)  # the quality-only picks


@pytest.mark.asyncio
async def test_a_build_cached_under_a_failed_face_import_misses_once_faces_work(
    full, faces_on, monkeypatch
):
    """The cached faces-off build is never served to a start whose faces work."""

    def boom():
        raise ImportError("numpy")

    with monkeypatch.context() as broken:
        broken.setattr(recap, "_face_worker", boom)
        with capture_logs() as logs:
            off = await build(full, "空野ひかり", PARTIAL)
            again = await build(full, "空野ひかり", PARTIAL)
    outcomes = [e["outcome"] for e in logs if e["event"] == "recap.cache"]
    assert outcomes == ["miss", "hit"]
    assert off["faces"] == "unavailable" and again == off
    with capture_logs() as logs:
        on = await build(full, "空野ひかり", PARTIAL)
    assert [e["outcome"] for e in logs if e["event"] == "recap.cache"] == ["miss"]
    assert on["faces"] != "unavailable"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "target, stage",
    [
        ((ri, "face_jobs_for"), "jobs"),
        ((face_worker.FaceWorker, "enqueue"), "jobs"),
        ((face_worker.FaceWorker, "wait_for"), "wait"),
    ],
)
async def test_a_failing_job_list_queue_or_wait_builds_without_faces(
    full, faces_on, monkeypatch, target, stage
):
    def boom(*a, **k):
        raise ValueError("invented failure")

    monkeypatch.setattr(*target, boom)
    with capture_logs() as logs:
        p = await build(full, "空野ひかり", FINAL)
    assert p["faces"] == "unavailable" and p["slides"]
    assert [
        (e["stage"], e["error_type"])
        for e in logs
        if e["event"] == "recap.faces_failed"
    ] == [(stage, "ValueError")]
    assert identity_log(logs)["mode"] == "off"
    assert not any(e["event"] == "recap.faces_wait" for e in logs)
    assert any(
        e["event"] == "recap.cache_skipped" and e["reason"] == "faces_failed"
        for e in logs
    )


@pytest.mark.asyncio
async def test_the_jobs_are_queued_before_the_quiet_days_scan(
    full, faces_on, monkeypatch
):
    order: list[str] = []
    real_enqueue = face_worker.FaceWorker.enqueue
    real_quiet = recap._quiet_days_checked

    def enqueue(self, jobs, priority):
        order.append(f"enqueue:{len(jobs)}")
        return real_enqueue(self, jobs, priority)

    async def quiet(*a):
        order.append("scan")
        return await real_quiet(*a)

    real_wait = face_worker.FaceWorker.wait_for

    async def wait_for(self, jobs, timeout_s):
        order.append("wait")
        return await real_wait(self, jobs, timeout_s)

    monkeypatch.setattr(face_worker.FaceWorker, "enqueue", enqueue)
    monkeypatch.setattr(face_worker.FaceWorker, "wait_for", wait_for)
    monkeypatch.setattr(recap, "_quiet_days_checked", quiet)
    p = await build(full, "空野ひかり", FINAL)
    assert p["faces"] == "ready"
    assert order == ["enqueue:10", "scan", "wait"]


# --- a read that failed is never remembered ----------------------------------------


def fail_facts(monkeypatch, rooms=None):
    """Make the fact query of ``rooms`` (all when ``None``) raise, as a locked DB would."""
    real = mf.facts_in_range
    names = None if rooms is None else {r[1] for r in rooms}

    def query(sdir, mdir, *a, **k):
        if names is None or Path(mdir).name in names:
            raise sqlite3.OperationalError("disk I/O error")
        return real(sdir, mdir, *a, **k)

    monkeypatch.setattr(mf, "facts_in_range", query)


def lock_texts(monkeypatch):
    """Make every ``messages.json`` unreadable while the recap loads her texts."""
    real_load = mf.load_texts
    real_read = Path.read_text

    def locked(self, *a, **k):
        if self.name == "messages.json":
            raise PermissionError(13, "locked")
        return real_read(self, *a, **k)

    def load(sdir, mdir, ids=None, **kw):
        with monkeypatch.context() as mp:
            mp.setattr(Path, "read_text", locked)
            return real_load(sdir, mdir, ids, **kw)

    monkeypatch.setattr(mf, "load_texts", load)


def incomplete(logs):
    return [
        {k: v for k, v in e.items() if k not in ("event", "log_level")}
        for e in logs
        if e["event"] == "recap.read_incomplete"
    ]


def cached_rows():
    with contextlib.closing(mi._connect()) as c:
        c.execute(recap._CACHE_SCHEMA)
        return c.execute("SELECT COUNT(*) FROM recap_cache").fetchone()[0]


def cache_outcomes(logs):
    return [e["outcome"] for e in logs if e["event"] == "recap.cache"]


@pytest.mark.asyncio
async def test_a_failed_facts_read_is_an_error_and_never_cached(full, monkeypatch):
    with monkeypatch.context() as mp:
        fail_facts(mp)
        with capture_logs() as logs, pytest.raises(recap.RecapUnreadable) as err:
            await build(full, "空野ひかり", PARTIAL)
    assert err.value.reason == "facts_read_failed"
    assert cached_rows() == 0
    assert incomplete(logs) == [
        {"reason": "facts_read_failed", "rooms": 1, "member_id": "58", "year": 2026}
    ]
    with capture_logs() as logs:
        again = await build(full, "空野ひかり", PARTIAL)
    assert cache_outcomes(logs) == ["miss"]  # the failure was not remembered
    assert again["tier"] == "full"
    assert [s["key"] for s in again["slides"]] == FULL_SLIDES
    assert incomplete(logs) == []


@pytest.mark.asyncio
async def test_unreadable_texts_are_an_error_and_never_cached(full, monkeypatch):
    with monkeypatch.context() as mp:
        lock_texts(mp)
        with capture_logs() as logs, pytest.raises(recap.RecapUnreadable) as err:
            await build(full, "空野ひかり", PARTIAL)
    assert err.value.reason == "texts_unreadable"
    assert cached_rows() == 0
    assert incomplete(logs) == [
        {"reason": "texts_unreadable", "rooms": 1, "member_id": "58", "year": 2026}
    ]
    unreadable = [e for e in logs if e["event"] == "memory_texts_unreadable"]
    assert unreadable and {e["member_id"] for e in unreadable} == {"58"}
    with capture_logs() as logs:
        again = await build(full, "空野ひかり", PARTIAL)
    assert cache_outcomes(logs) == ["miss"]
    assert [s["key"] for s in again["slides"]] == FULL_SLIDES


@pytest.mark.asyncio
async def test_a_stale_index_is_shown_once_and_never_cached(svc, monkeypatch):
    rows = full_rows()
    write_room(svc, HIKARI, rows[:-40])
    write_subs(svc, {"34": "2024-07-24"})
    before = await build(svc, "空野ひかり", PARTIAL)
    write_room(svc, HIKARI, rows)  # 40 more messages arrive
    with monkeypatch.context() as mp:
        mp.setattr(mi, "_cache_put", lambda *a, **k: False)  # the rows stay old
        with capture_logs() as logs:
            stale = await build(svc, "空野ひかり", PARTIAL)
    assert stale["period"]["messages"] == before["period"]["messages"]
    assert [e for e in incomplete(logs) if "member_id" in e] == [
        # the quiet-days scan read her stale room too
        {
            "reason": "quiet_days_incomplete",
            "rooms": 1,
            "member_id": "58",
            "year": 2026,
        },
        {"reason": "index_stale", "rooms": 1, "member_id": "58", "year": 2026},
    ]
    with capture_logs() as logs:
        again = await build(svc, "空野ひかり", PARTIAL)
    assert cache_outcomes(logs) == ["miss"]  # not the stale build
    assert again["period"]["messages"] > stale["period"]["messages"]
    with capture_logs() as logs:
        assert await build(svc, "空野ひかり", PARTIAL) == again
    assert cache_outcomes(logs) == ["hit"]


@pytest.mark.asyncio
async def test_the_overview_never_remembers_a_failed_read(full, monkeypatch):
    now = PARTIAL.astimezone(timezone.utc)
    with monkeypatch.context() as mp:
        fail_facts(mp)
        with capture_logs() as logs:
            bad, whole = await recap.members_overview_checked(
                SERVICE, full, 2026, now=now
            )
    assert bad["members"] == [] and whole is False
    assert incomplete(logs) == [
        {"reason": "facts_read_failed", "rooms": 1, "scan": "overview", "year": 2026}
    ]
    # like the years, quiet-days and personal scans: a build not stored says so
    outcomes = [e["outcome"] for e in logs if e["event"] == "recap.overview_cache"]
    assert outcomes == ["uncacheable"]
    with capture_logs() as logs:
        again = await recap.build_members_overview(SERVICE, full, 2026, now=now)
    assert [m["member_id"] for m in again["members"]] == ["58"]
    outcomes = [e["outcome"] for e in logs if e["event"] == "recap.overview_cache"]
    assert outcomes == ["miss"]


@pytest.mark.asyncio
async def test_the_years_shelf_never_remembers_a_failed_read(full, monkeypatch):
    now = PARTIAL.astimezone(timezone.utc)
    with monkeypatch.context() as mp:
        fail_facts(mp)
        with capture_logs() as logs:
            assert await recap.recap_years_checked(full, now=now) == ([], False)
    assert incomplete(logs) == [
        {"reason": "facts_read_failed", "rooms": 1, "scan": "years"}
    ]
    assert [e["outcome"] for e in logs if e["event"] == "recap.years"] == [
        "uncacheable"
    ]
    with capture_logs() as logs:
        assert await recap.recap_years(full, now=now) == [2026]
    assert [e["outcome"] for e in logs if e["event"] == "recap.years"] == ["miss"]


@pytest.mark.asyncio
async def test_the_quiet_days_never_remember_a_failed_read(svc, monkeypatch):
    write_quiet_service(svc, (True, True, True))
    now = PARTIAL.astimezone(timezone.utc)
    with monkeypatch.context() as mp:
        fail_facts(mp, rooms=[SHIZUKU, TSUMUGI])
        with capture_logs() as logs:
            # one eligible member left: no collective quiet day
            assert await recap._quiet_days(svc, 2026, now) == frozenset()
    assert incomplete(logs) == [
        {"reason": "facts_read_failed", "rooms": 2, "scan": "quiet", "year": 2026}
    ]
    assert [e["outcome"] for e in logs if e["event"] == "recap.quiet_days"] == [
        "uncacheable"
    ]
    with capture_logs() as logs:
        assert await recap._quiet_days(svc, 2026, now) == frozenset({QUIET_DAY})
    assert [e["outcome"] for e in logs if e["event"] == "recap.quiet_days"] == ["miss"]


@pytest.mark.asyncio
async def test_the_quiet_days_never_remember_unreadable_texts(svc, monkeypatch):
    write_quiet_service(svc, (True, True, True))
    now = PARTIAL.astimezone(timezone.utc)
    with monkeypatch.context() as mp:
        lock_texts(mp)
        with capture_logs() as logs:
            assert await recap._quiet_days(svc, 2026, now) == frozenset()
    [crumb] = incomplete(logs)
    assert crumb["reason"] == "texts_unreadable" and crumb["scan"] == "quiet"
    assert await recap._quiet_days(svc, 2026, now) == frozenset({QUIET_DAY})


# --- Japan's date: 00:00-08:59 JST is the day before on the UTC calendar -------------

BEFORE_MIDNIGHT = datetime(2026, 12, 10, 23, 30, tzinfo=JST)  # 14:30 UTC, Dec 10
AFTER_MIDNIGHT = datetime(2026, 12, 11, 0, 30, tzinfo=JST)  # 15:30 UTC, Dec 10
BEFORE_NINE = datetime(2026, 12, 11, 8, 30, tzinfo=JST)  # 23:30 UTC, Dec 10
AFTER_NINE = datetime(2026, 12, 11, 9, 30, tzinfo=JST)  # 00:30 UTC, Dec 11


def test_the_clocks_straddle_the_utc_date():
    utc_day = [
        t.astimezone(timezone.utc).date().isoformat()
        for t in (BEFORE_MIDNIGHT, AFTER_MIDNIGHT, BEFORE_NINE, AFTER_NINE)
    ]
    assert utc_day == ["2026-12-10", "2026-12-10", "2026-12-10", "2026-12-11"]


@pytest.mark.asyncio
async def test_the_year_map_opens_today_from_midnight_in_japan(full):
    p = await build(full, "空野ひかり", AFTER_MIDNIGHT)
    assert p["period"]["open_to"] == "2026-12-11"


def test_member_period_reads_today_in_japan():
    days = {date(2026, 12, d): 1 for d in range(1, 12)}  # a message a day, Dec 1-11
    si = ri.StreakInputs(subscription_start=None, streaks=(), known_starts=())
    now = AFTER_MIDNIGHT.astimezone(timezone.utc)
    p = ri.member_period(2026, now, days, si, standing=None)
    assert p is not None and p.end == date(2026, 12, 11)


@pytest.mark.asyncio
async def test_the_recap_cache_turns_over_at_midnight_in_japan(full):
    await build(full, "空野ひかり", BEFORE_MIDNIGHT)
    outcomes = []
    for when in (AFTER_MIDNIGHT, BEFORE_NINE, AFTER_NINE):
        with capture_logs() as logs:
            await build(full, "空野ひかり", when)
        outcomes += cache_outcomes(logs)
    # a new JST day at 00:00, the same one until 23:59 (not at 09:00)
    assert outcomes == ["miss", "hit", "hit"]


@pytest.mark.asyncio
async def test_the_scan_cache_turns_over_at_midnight_in_japan(full):
    outcomes = []
    for when in (BEFORE_MIDNIGHT, AFTER_MIDNIGHT, BEFORE_NINE, AFTER_NINE):
        with capture_logs() as logs:
            await recap.recap_years(full, now=when.astimezone(timezone.utc))
        outcomes += [e["outcome"] for e in logs if e["event"] == "recap.years"]
    assert outcomes == ["miss", "miss", "hit", "hit"]


# --- her recap takes no quiet day from an incomplete quiet-days scan ----------------


def quiet_pins(payload):
    return [p for p in slides_of(payload)["year_map"]["pins"] if p["kind"] == "quiet"]


def quiet_skips(logs):
    return [e for e in incomplete(logs) if e.get("reason") == "quiet_days_incomplete"]


@pytest.mark.asyncio
async def test_an_incomplete_quiet_scan_invents_no_quiet_day(svc, monkeypatch):
    # two of three share the day: not collective, unless the third goes unread
    write_quiet_service(svc, (True, True, False))
    with monkeypatch.context() as mp:
        fail_facts(mp, rooms=[TSUMUGI])
        with capture_logs() as logs:
            bad = await build(svc, "空野ひかり", PARTIAL)
    assert quiet_pins(bad) == []
    assert cached_rows() == 0
    assert quiet_skips(logs) == [
        {
            "reason": "quiet_days_incomplete",
            "rooms": 1,
            "member_id": "58",
            "year": 2026,
        }
    ]
    with capture_logs() as logs:
        again = await build(svc, "空野ひかり", PARTIAL)
    assert quiet_pins(again) == [] and cache_outcomes(logs) == ["miss"]
    assert quiet_skips(logs) == [] and cached_rows() == 1


@pytest.mark.asyncio
async def test_an_incomplete_quiet_scan_is_not_stored_and_heals(svc, monkeypatch):
    write_quiet_service(svc, (True, True, True))
    with monkeypatch.context() as mp:
        fail_facts(mp, rooms=[SHIZUKU, TSUMUGI])
        with capture_logs() as logs:
            bad = await build(svc, "空野ひかり", PARTIAL)
    assert quiet_pins(bad) == [] and cached_rows() == 0
    assert [e["rooms"] for e in quiet_skips(logs)] == [2]
    with capture_logs() as logs:
        again = await build(svc, "空野ひかり", PARTIAL)
    assert cache_outcomes(logs) == ["miss"]
    assert quiet_pins(again) == [
        {
            "date": QUIET_DAY.isoformat(),
            "kind": "quiet",
            "quote": None,
            "message_id": None,
            "member_path": None,
        }
    ]
    with capture_logs() as logs:
        assert await build(svc, "空野ひかり", PARTIAL) == again
    assert cache_outcomes(logs) == ["hit"]


def test_a_failed_stat_in_the_cache_key_is_logged_with_its_cause(tmp_path, monkeypatch):
    """``recap._stat`` (0.5.1 L5): a missing file is the quiet ``-``; any
    other ``OSError`` is also ``-`` (the key stays as it is) and logs
    ``recap.stat_failed`` with ``error_type``."""
    from pathlib import Path

    from backend.services.memories import recap as rc

    present = tmp_path / "letters.json"
    present.write_text("{}", encoding="utf-8")
    real = Path.stat

    def locked(self, *args, **kwargs):
        if self.name == "letters.json":
            raise PermissionError("invented")
        return real(self, *args, **kwargs)

    with capture_logs() as logs:
        assert rc._stat(tmp_path / "gone.json") == "-"
        monkeypatch.setattr(Path, "stat", locked)
        assert rc._stat(present) == "-"
    assert [
        (e["error_type"], e["log_level"])
        for e in logs
        if e["event"] == "recap.stat_failed"
    ] == [("PermissionError", "warning")]


@pytest.mark.asyncio
async def test_a_member_recap_with_unreadable_letters_is_served_and_not_stored(
    full, monkeypatch
):
    """0.5.1 L1, the member-recap path (``_letter_days`` with the recap's
    health): a locked letters file is served, never stored; once it reads
    again the recap is stored."""
    from backend.services import letters_local
    from backend.services.archive_urls import ArchiveReadError

    write_room(full, HIKARI, full_rows(), letters=LETTERS)
    real = letters_local.read_archive_json

    def locked(output_dir, path):
        if path.name == "letters.json":
            raise ArchiveReadError("unreadable", error_type="PermissionError")
        return real(output_dir, path)

    with monkeypatch.context() as mp:
        mp.setattr(letters_local, "read_archive_json", locked)
        with capture_logs() as logs:
            served = await build(full, "空野ひかり", FINAL)
            await build(full, "空野ひかり", FINAL)
    assert served["slides"]  # served, no RecapUnreadable
    assert cache_outcomes(logs) == ["miss", "miss"]  # the first was not stored
    assert {e["reason"] for e in incomplete(logs)} == {"letters_unreadable"}
    with capture_logs() as logs:
        healed = await build(full, "空野ひかり", FINAL)
        assert await build(full, "空野ひかり", FINAL) == healed
    assert cache_outcomes(logs) == ["miss", "hit"]
    assert not incomplete(logs)


# --- a failed read in the face-job listing (0.5.1 M-BE B15) ----------------------


@pytest.mark.asyncio
async def test_a_failed_read_in_the_face_job_listing_is_counted(
    full, faces_on, monkeypatch
):
    """The listing reads the caption texts of the pool on its own. A failed
    read there logs ``recap.read_incomplete`` (``scan`` ``face_jobs``) and the
    answer's faces are ``partial``, never ``ready``: it is served, not stored,
    and the next request lists the jobs again."""
    real_jobs = ri.face_jobs_for
    real_loader = ri.room_loader
    listing = {"on": False}

    def jobs(*a, **k):
        listing["on"] = True
        try:
            return real_jobs(*a, **k)
        finally:
            listing["on"] = False

    def loader(sdir, health=None):
        if not listing["on"]:
            return real_loader(sdir, health)
        # every caption's room file reads as unreadable in the listing
        return real_loader(sdir / "no-such-service", health)

    with monkeypatch.context() as mp:
        mp.setattr(ri, "face_jobs_for", jobs)
        mp.setattr(ri, "room_loader", loader)
        with capture_logs() as logs:
            p = await build(full, "空野ひかり", FINAL)
    assert p["faces"] == "partial"
    # one request, one state: the build's breadcrumb says what the answer says
    assert [e["faces"] for e in logs if e["event"] == "recap.build"] == ["partial"]
    incomplete = [e for e in logs if e["event"] == "recap.read_incomplete"]
    assert [(e["reason"], e["scan"]) for e in incomplete] == [
        ("texts_unreadable", "face_jobs")
    ]
    assert [e["reason"] for e in logs if e["event"] == "recap.cache_skipped"] == [
        "faces_partial"
    ]
    with capture_logs() as logs:
        again = await build(full, "空野ひかり", FINAL)
    assert again["faces"] == "ready"
    assert next(e for e in logs if e["event"] == "recap.cache")["outcome"] == "miss"
    with capture_logs() as logs:
        await build(full, "空野ひかり", FINAL)
    assert next(e for e in logs if e["event"] == "recap.cache")["outcome"] == "hit"


@pytest.mark.asyncio
async def test_one_member_recap_build_loads_the_history_once(
    full, faces_on, monkeypatch
):
    """The face-job listing and the build read the one load of
    ``subscriptions.json`` their request made."""
    loads: list[str] = []
    real = ri.load_subscriptions

    def counted(sdir):
        loads.append(sdir.name)
        return real(sdir)

    monkeypatch.setattr(ri, "load_subscriptions", counted)
    p = await build(full, "空野ひかり", FINAL)
    assert p["faces"] == "ready"
    assert len(loads) == 1


@pytest.mark.asyncio
async def test_an_unreadable_history_warns_once_per_feed_pass(
    full, faces_on, monkeypatch
):
    from backend.services.memories import subscriptions as subs_mod
    from backend.services.memories.faces import feed

    async def no_oshi(service):
        return set()

    monkeypatch.setattr(feed.people, "service_data_dir", lambda service: full)
    monkeypatch.setattr(feed.oshi_mod, "oshi_names", no_oshi)
    real = subs_mod._read_strict

    def strict(path):
        if path.name == "subscriptions.json":
            raise subs_mod._Unreadable from PermissionError()
        return real(path)

    monkeypatch.setattr(subs_mod, "_read_strict", strict)
    for _ in range(2):
        with capture_logs() as logs:
            with time_machine.travel(FINAL, tick=False):
                await feed.feed_service(SERVICE, now=FINAL, year=2026)
        events = [e["event"] for e in logs]
        assert events.count("subscription_starts_unreadable") == 1
        assert events.count("subscription_starts_unreadable_repeats") == 1


# --- one build per member-year, and the background mode (B1) ---------------------


async def call(svc, summary, origin="page", year=2026):
    """One member-recap call as the page (``build_member_recap``) or the
    background pass (``prep_member_recap``) makes it; the caller holds the clock."""
    now = datetime.now(timezone.utc)
    if origin == "page":
        return await recap.build_member_recap(SERVICE, svc, summary, year, now=now)
    return await recap.prep_member_recap(SERVICE, svc, summary, year, now=now)


async def prep(svc, name_norm, when, year=2026):
    with time_machine.travel(when, tick=False):
        summary = await summary_of(svc, name_norm)
        return await call(svc, summary, "prep", year)


class Gate:
    """Counts the inner builds; holds the ``hold``-th one (1-based) until released.

    ``fail`` makes the held build raise it once released. ``joined`` is set
    when a caller starts to await a build in flight (``recap._join``), so the
    tests order the callers by events, not by sleeping.
    """

    def __init__(self, monkeypatch, hold=(1,), fail=None):
        self.calls: list[tuple[str, str]] = []
        self.entered = asyncio.Event()
        self.release = asyncio.Event()
        self.joined = asyncio.Event()
        real = recap._build_member
        real_join = recap._join

        async def gated(service, sdir, summary, year, **kw):
            self.calls.append((summary.name_norm, kw["origin"]))
            if len(self.calls) in hold:
                self.entered.set()
                await self.release.wait()
                if fail is not None:
                    raise fail
            return await real(service, sdir, summary, year, **kw)

        def join(flight):
            self.joined.set()
            return real_join(flight)

        monkeypatch.setattr(recap, "_build_member", gated)
        monkeypatch.setattr(recap, "_join", join)


def joined(logs):
    return [
        {k: e[k] for k in ("year", "origin", "flight")}
        for e in logs
        if e["event"] == "recap.build_joined"
    ]


def prep_logs(logs):
    return [e for e in logs if e["event"] == "recap.prep_build"]


@pytest.mark.asyncio
async def test_two_calls_for_one_member_year_build_once(svc, monkeypatch):
    write_room(svc, HIKARI, full_rows())
    write_images(svc, HIKARI, IMAGE_SIZES)
    write_room(svc, SHIZUKU, standard_rows(room=SHIZUKU))
    write_subs(svc, {"34": "2024-07-24"})
    gate = Gate(monkeypatch)
    with time_machine.travel(PARTIAL, tick=False), capture_logs() as logs:
        her = await summary_of(svc, "空野ひかり")
        other = await summary_of(svc, "海辺しずく")
        first = asyncio.create_task(call(svc, her))
        await gate.entered.wait()
        second = asyncio.create_task(call(svc, her))
        await gate.joined.wait()
        # another member is not held by her build in flight
        mine = await asyncio.wait_for(call(svc, other), 10)
        assert not first.done() and not second.done()
        gate.release.set()
        a, b = await asyncio.gather(first, second)
    assert a is b and a["tier"] == "full"
    assert mine["tier"] == "standard"
    assert gate.calls == [("空野ひかり", "page"), ("海辺しずく", "page")]
    assert joined(logs) == [{"year": 2026, "origin": "page", "flight": "page"}]
    (crumb,) = [e for e in logs if e["event"] == "recap.build_joined"]
    assert set(crumb) == {"event", "log_level", "member_id", "year", "origin", "flight"}
    assert recap._FLIGHTS == {}


@pytest.mark.asyncio
async def test_a_cancelled_first_caller_leaves_the_waiter_to_build(full, monkeypatch):
    gate = Gate(monkeypatch)
    with time_machine.travel(PARTIAL, tick=False), capture_logs() as logs:
        her = await summary_of(full, "空野ひかり")
        first = asyncio.create_task(call(full, her))
        await gate.entered.wait()
        second = asyncio.create_task(call(full, her))
        await gate.joined.wait()
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first
        p = await asyncio.wait_for(second, 10)
        assert recap._FLIGHTS == {}
        later = await call(full, her)  # the guard is free: a later call builds
    assert p["tier"] == "full" and later == p
    assert len(gate.calls) == 3
    retries = [e for e in logs if e["event"] == "recap.build_retry"]
    assert [(e["reason"], e["origin"]) for e in retries] == [
        ("owner_cancelled", "page")
    ]
    assert cache_outcomes(logs) == ["miss", "hit"]


@pytest.mark.asyncio
async def test_a_build_that_raises_fails_every_caller_and_frees_the_guard(
    full, monkeypatch
):
    gate = Gate(monkeypatch, fail=recap.RecapUnreadable(mf.FACTS_READ_FAILED))
    with time_machine.travel(PARTIAL, tick=False), capture_logs() as logs:
        her = await summary_of(full, "空野ひかり")
        first = asyncio.create_task(call(full, her))
        await gate.entered.wait()
        second = asyncio.create_task(call(full, her))
        await gate.joined.wait()
        gate.release.set()
        results = await asyncio.gather(first, second, return_exceptions=True)
        assert recap._FLIGHTS == {}
        again = await call(full, her)
    a, b = results
    assert isinstance(a, recap.RecapUnreadable) and a is b
    assert a.reason == "facts_read_failed"
    assert again["tier"] == "full" and len(gate.calls) == 2
    assert cached_rows() == 1
    assert joined(logs) == [{"year": 2026, "origin": "page", "flight": "page"}]


def spy_faces(monkeypatch):
    """Record each queue's priority and each wait's budget, then do the real thing."""
    seen: dict[str, list] = {"priority": [], "wait": []}
    real_enqueue = face_worker.FaceWorker.enqueue
    real_wait = face_worker.FaceWorker.wait_for

    def enqueue(self, jobs, priority):
        seen["priority"].append(priority)
        return real_enqueue(self, jobs, priority)

    async def wait_for(self, jobs, timeout_s):
        seen["wait"].append(timeout_s)
        return await real_wait(self, jobs, timeout_s)

    monkeypatch.setattr(face_worker.FaceWorker, "enqueue", enqueue)
    monkeypatch.setattr(face_worker.FaceWorker, "wait_for", wait_for)
    return seen


@pytest.mark.asyncio
async def test_the_background_mode_queues_at_background_priority_and_never_waits(
    full, monkeypatch
):
    # a sync runs: background jobs yield, the recap's own jobs do not
    start_faces(EngineFactory(faces_engine()), busy="sync")
    seen = spy_faces(monkeypatch)
    try:
        with capture_logs() as logs:
            out = await prep(full, "空野ひかり", FINAL)
        assert out.code == "faces_pending" and out.reason == "faces_partial"
        assert out.payload is not None and out.payload["faces"] == "partial"
        assert seen == {"priority": [face_worker.P_BACKGROUND], "wait": []}
        assert cached_rows() == 0
        (wait,) = [e for e in logs if e["event"] == "recap.faces_wait"]
        assert (wait["jobs"], wait["ready"], wait["waited_ms"]) == (10, False, 0)
        (crumb,) = prep_logs(logs)
        assert (
            crumb["outcome"] == "faces_pending" and crumb["reason"] == "faces_partial"
        )
        assert isinstance(crumb["elapsed_ms"], int)
        assert set(crumb) == {
            "event",
            "log_level",
            "member_id",
            "year",
            "outcome",
            "reason",
            "elapsed_ms",
        }
        # the page keeps its own priority and its bounded wait
        p = await build(full, "空野ひかり", FINAL)
        assert p["faces"] == "ready"
        assert seen["priority"] == [face_worker.P_BACKGROUND, face_worker.P_RECAP]
        assert seen["wait"] == [pytest.approx(recap.FACE_WAIT_S, abs=2.0)]
        assert cached_rows() == 1
    finally:
        await stop_faces()


@pytest.mark.asyncio
async def test_a_row_the_background_mode_stores_is_the_pages_cache_hit(full):
    with capture_logs() as logs:
        out = await prep(full, "空野ひかり", PARTIAL)
        again = await prep(full, "空野ひかり", PARTIAL)
    assert (out.code, out.reason) == ("stored", "miss")
    assert (again.code, again.reason) == ("stored", "hit")
    assert [e["outcome"] for e in prep_logs(logs)] == ["stored", "stored"]
    assert cached_rows() == 1
    with capture_logs() as logs:
        p = await build(full, "空野ひかり", PARTIAL)
    assert cache_outcomes(logs) == ["hit"] and p == out.payload


@pytest.mark.asyncio
async def test_a_background_build_with_faces_done_is_the_pages_cache_hit(
    full, faces_on
):
    """Nothing pending: the background build stores ready faces under the
    page's hash, and the page's next call is served that very row."""
    await build(full, "空野ひかり", FINAL)
    assert await until_drained(faces_on)
    out = await prep(full, "空野ひかり", FINAL + timedelta(days=1))
    assert (out.code, out.reason) == ("stored", "miss")
    assert out.payload is not None and out.payload["faces"] == "ready"
    with capture_logs() as logs:
        p = await build(full, "空野ひかり", FINAL + timedelta(days=1))
    assert cache_outcomes(logs) == ["hit"] and p == out.payload


@pytest.mark.asyncio
async def test_a_member_without_a_recap_is_not_eligible(svc):
    write_room(svc, HIKARI, SHORT_ROWS)
    out = await prep(svc, "空野ひかり", PARTIAL)
    assert (out.code, out.reason) == ("not_eligible", "short")
    assert out.payload is not None and out.payload["slides"] == []
    with capture_logs() as logs:
        again = await prep(svc, "空野ひかり", PARTIAL)
    assert (again.code, again.reason) == ("not_eligible", "short")  # a hit too
    assert cache_outcomes(logs) == ["hit"]


@pytest.mark.asyncio
async def test_a_failed_face_step_is_served_unstored(full, faces_on, monkeypatch):
    def boom(*a, **k):
        raise ValueError("invented failure")

    monkeypatch.setattr(face_worker.FaceWorker, "enqueue", boom)
    out = await prep(full, "空野ひかり", FINAL)
    assert (out.code, out.reason) == ("served_unstored", "faces_failed")
    assert out.payload is not None and out.payload["slides"]
    assert cached_rows() == 0


@pytest.mark.asyncio
async def test_an_unreadable_choice_row_is_served_unstored(full, monkeypatch):
    async def locked(*a, **k):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(user_store, "arecap_choice", locked)
    out = await prep(full, "空野ひかり", PARTIAL)
    assert (out.code, out.reason) == ("served_unstored", "choice_unreadable")
    assert cached_rows() == 0


@pytest.mark.asyncio
async def test_a_room_without_an_index_hash_is_served_unstored(full, monkeypatch):
    real = mi.get_member_index

    async def no_hash(service_data_dir, member_dir):
        return dataclasses.replace(
            await real(service_data_dir, member_dir), data_hash=""
        )

    monkeypatch.setattr(mi, "get_member_index", no_hash)
    out = await prep(full, "空野ひかり", PARTIAL)
    assert (out.code, out.reason) == ("served_unstored", "uncacheable")
    assert cached_rows() == 0


@pytest.mark.asyncio
async def test_a_failed_cache_write_is_never_called_stored(full):
    with contextlib.closing(mi._connect()) as c, c:
        c.execute(recap._CACHE_SCHEMA)
        c.execute(
            "CREATE TRIGGER no_cache BEFORE INSERT ON recap_cache "
            "BEGIN SELECT RAISE(ABORT, 'read-only'); END"
        )
    with capture_logs() as logs:
        out = await prep(full, "空野ひかり", PARTIAL)
    assert (out.code, out.reason) == ("served_unstored", "cache_write_failed")
    assert any(e["event"] == "recap.cache_write_failed" for e in logs)
    assert cached_rows() == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("how", ["facts", "texts"])
async def test_an_unreadable_member_is_a_failed_read(full, monkeypatch, how):
    (fail_facts if how == "facts" else lock_texts)(monkeypatch)
    with capture_logs() as logs:
        out = await prep(full, "空野ひかり", PARTIAL)
    reason = "facts_read_failed" if how == "facts" else "texts_unreadable"
    assert (out.code, out.reason, out.payload) == ("failed_read", reason, None)
    assert [(e["outcome"], e["reason"]) for e in prep_logs(logs)] == [
        ("failed_read", reason)
    ]
    assert cached_rows() == 0


@pytest.mark.asyncio
async def test_a_stale_index_is_a_failed_read(svc, monkeypatch):
    rows = full_rows()
    write_room(svc, HIKARI, rows[:-40])
    write_subs(svc, {"34": "2024-07-24"})
    await build(svc, "空野ひかり", PARTIAL)
    write_room(svc, HIKARI, rows)
    with contextlib.closing(mi._connect()) as c, c:
        c.execute("DELETE FROM recap_cache")
    monkeypatch.setattr(mi, "_cache_put", lambda *a, **k: False)
    out = await prep(svc, "空野ひかり", PARTIAL)
    assert (out.code, out.reason) == ("failed_read", "index_stale")
    assert out.payload is not None
    assert cached_rows() == 0


@pytest.mark.asyncio
async def test_an_incomplete_quiet_scan_is_a_failed_read(svc, monkeypatch):
    write_quiet_service(svc, (True, True, False))
    fail_facts(monkeypatch, rooms=[TSUMUGI])
    out = await prep(svc, "空野ひかり", PARTIAL)
    assert (out.code, out.reason) == ("failed_read", "quiet_days_incomplete")
    assert cached_rows() == 0


@pytest.mark.asyncio
async def test_an_unlisted_room_folder_in_the_quiet_scan_is_a_failed_read(
    svc, monkeypatch
):
    write_quiet_service(svc, (True, True, True))
    real = mi.list_members_checked

    async def unlisted(service_data_dir):
        summaries, _ = await real(service_data_dir)
        return summaries, False

    monkeypatch.setattr(mi, "list_members_checked", unlisted)
    with capture_logs() as logs:
        out = await prep(svc, "空野ひかり", PARTIAL)
    # her own reads were whole; the service-wide scan was not
    assert (out.code, out.reason) == ("failed_read", "quiet_days_incomplete")
    assert any(
        e["event"] == "recap.read_incomplete" and e["reason"] == "rooms_unlisted"
        for e in logs
    )
    assert cached_rows() == 0


@pytest.mark.asyncio
async def test_an_unsettled_start_is_a_failed_read(full, monkeypatch):
    async def unsettled(*a, **k):
        return True

    monkeypatch.setattr(mf, "_start_unsettled", unsettled)
    out = await prep(full, "空野ひかり", PARTIAL)
    assert (out.code, out.reason) == ("failed_read", "start_unsettled")
    assert cached_rows() == 0


@pytest.mark.asyncio
async def test_unreadable_letters_or_subscriptions_are_a_failed_read(full, monkeypatch):
    from backend.services import letters_local
    from backend.services.archive_urls import ArchiveReadError
    from backend.services.memories import subscriptions as subs_mod

    write_room(full, HIKARI, full_rows(), letters=LETTERS)
    real_letters = letters_local.read_archive_json

    def locked_letters(output_dir, path):
        if path.name == "letters.json":
            raise ArchiveReadError("unreadable", error_type="PermissionError")
        return real_letters(output_dir, path)

    with monkeypatch.context() as mp:
        mp.setattr(letters_local, "read_archive_json", locked_letters)
        out = await prep(full, "空野ひかり", PARTIAL)
    assert (out.code, out.reason) == ("failed_read", "letters_unreadable")
    real_subs = subs_mod._read_strict

    def locked_subs(path):
        if path.name == "subscriptions.json":
            raise subs_mod._Unreadable from PermissionError()
        return real_subs(path)

    with monkeypatch.context() as mp:
        mp.setattr(subs_mod, "_read_strict", locked_subs)
        out = await prep(full, "空野ひかり", FINAL)
    assert (out.code, out.reason) == ("failed_read", "subscriptions_unreadable")
    assert cached_rows() == 0


@pytest.mark.asyncio
async def test_a_failed_read_in_the_face_job_listing_is_a_failed_read(
    full, faces_on, monkeypatch
):
    real_jobs = ri.face_jobs_for
    real_loader = ri.room_loader
    listing = {"on": False}

    def jobs(*a, **k):
        listing["on"] = True
        try:
            return real_jobs(*a, **k)
        finally:
            listing["on"] = False

    def loader(sdir, health=None):
        if not listing["on"]:
            return real_loader(sdir, health)
        return real_loader(sdir / "no-such-service", health)

    monkeypatch.setattr(ri, "face_jobs_for", jobs)
    monkeypatch.setattr(ri, "room_loader", loader)
    out = await prep(full, "空野ひかり", FINAL)
    # not faces_pending: waiting for faces would not heal a read that failed
    assert (out.code, out.reason) == ("failed_read", "texts_unreadable")
    assert cached_rows() == 0


@pytest.mark.asyncio
async def test_a_page_call_joining_a_pending_background_build_builds_for_itself(
    full, monkeypatch
):
    start_faces(EngineFactory(faces_engine()), busy="sync")
    seen = spy_faces(monkeypatch)
    gate = Gate(monkeypatch)
    try:
        with time_machine.travel(FINAL, tick=False), capture_logs() as logs:
            her = await summary_of(full, "空野ひかり")
            background = asyncio.create_task(call(full, her, "prep"))
            await gate.entered.wait()
            page = asyncio.create_task(call(full, her, "page"))
            await gate.joined.wait()
            gate.release.set()
            out, p = await asyncio.gather(background, page)
    finally:
        await stop_faces()
    assert out.code == "faces_pending"
    assert p["faces"] == "ready" and p is not out.payload
    assert gate.calls == [("空野ひかり", "prep"), ("空野ひかり", "page")]
    assert seen["priority"] == [face_worker.P_BACKGROUND, face_worker.P_RECAP]
    assert len(seen["wait"]) == 1
    assert joined(logs) == [{"year": 2026, "origin": "page", "flight": "prep"}]
    retries = [e for e in logs if e["event"] == "recap.build_retry"]
    assert [(e["reason"], e["origin"]) for e in retries] == [("faces_pending", "page")]
    assert cached_rows() == 1 and recap._FLIGHTS == {}


@pytest.mark.asyncio
async def test_a_background_call_joining_a_page_build_takes_its_result(
    full, monkeypatch
):
    gate = Gate(monkeypatch)
    with time_machine.travel(PARTIAL, tick=False), capture_logs() as logs:
        her = await summary_of(full, "空野ひかり")
        page = asyncio.create_task(call(full, her, "page"))
        await gate.entered.wait()
        background = asyncio.create_task(call(full, her, "prep"))
        await gate.joined.wait()
        gate.release.set()
        p, out = await asyncio.gather(page, background)
    assert gate.calls == [("空野ひかり", "page")]
    assert (out.code, out.reason) == ("stored", "miss") and out.payload is p
    assert joined(logs) == [{"year": 2026, "origin": "prep", "flight": "page"}]


@pytest.mark.asyncio
async def test_a_page_call_joining_a_background_failed_read_with_jobs_left_waits(
    full, monkeypatch
):
    """The page builds for itself on what the background build skipped (its
    face wait), not on its code: here ``failed_read`` (letters unreadable)."""
    from backend.services import letters_local
    from backend.services.archive_urls import ArchiveReadError

    write_room(full, HIKARI, full_rows(), letters=LETTERS)
    real = letters_local.read_archive_json

    def locked(output_dir, path):
        if path.name == "letters.json":
            raise ArchiveReadError("unreadable", error_type="PermissionError")
        return real(output_dir, path)

    monkeypatch.setattr(letters_local, "read_archive_json", locked)
    start_faces(EngineFactory(faces_engine()), busy="sync")
    seen = spy_faces(monkeypatch)
    gate = Gate(monkeypatch)
    try:
        with time_machine.travel(FINAL, tick=False), capture_logs() as logs:
            her = await summary_of(full, "空野ひかり")
            background = asyncio.create_task(call(full, her, "prep"))
            await gate.entered.wait()
            page = asyncio.create_task(call(full, her, "page"))
            await gate.joined.wait()
            gate.release.set()
            out, p = await asyncio.gather(background, page)
    finally:
        await stop_faces()
    assert (out.code, out.reason) == ("failed_read", "letters_unreadable")
    assert out.payload is not None and out.payload["faces"] == "partial"
    assert p["faces"] == "ready"
    assert gate.calls == [("空野ひかり", "prep"), ("空野ひかり", "page")]
    assert seen["priority"] == [face_worker.P_BACKGROUND, face_worker.P_RECAP]
    assert len(seen["wait"]) == 1
    retries = [e for e in logs if e["event"] == "recap.build_retry"]
    assert [(e["reason"], e["origin"]) for e in retries] == [("faces_pending", "page")]
    assert cached_rows() == 0


@pytest.mark.asyncio
async def test_a_call_after_a_new_choice_never_joins_a_build_of_the_old_one(
    full, monkeypatch
):
    pick = PHOTO_IDS[3]
    gate = Gate(monkeypatch)
    with time_machine.travel(FINAL, tick=False):
        her = await summary_of(full, "空野ひかり")
        first = asyncio.create_task(call(full, her))
        await gate.entered.wait()
        room = people.chat_path(full, f"messages/{HIKARI[0]}/{HIKARI[1]}")
        user_store.set_recap_choice(
            SERVICE,
            people.person_key(her),
            2026,
            photo=(room, pick),
            sentence=None,
            now=datetime.now(timezone.utc),
        )
        second = asyncio.create_task(call(full, her))
        joined_one = asyncio.create_task(gate.joined.wait())
        done, _ = await asyncio.wait(
            {second, joined_one}, return_when=asyncio.FIRST_COMPLETED
        )
        assert second in done and not gate.joined.is_set()
        joined_one.cancel()
        gate.release.set()
        old = await first
    new = second.result()
    assert gate.calls == [("空野ひかり", "page"), ("空野ひかり", "page")]
    assert old["poster"]["chosen"]["photo"] is False
    assert new["poster"]["chosen"]["photo"] is True
    assert slides_of(new)["sentence"]["photo"]["message_id"] == pick


@pytest.mark.asyncio
async def test_a_cancelled_build_and_background_call_leave_breadcrumbs(
    full, monkeypatch
):
    gate = Gate(monkeypatch)
    with time_machine.travel(PARTIAL, tick=False), capture_logs() as logs:
        her = await summary_of(full, "空野ひかり")
        task = asyncio.create_task(call(full, her, "prep"))
        await gate.entered.wait()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    (owner,) = [e for e in logs if e["event"] == "recap.build_cancelled"]
    assert {k: owner[k] for k in ("member_id", "year", "origin", "error_type")} == {
        "member_id": "58",
        "year": 2026,
        "origin": "prep",
        "error_type": "CancelledError",
    }
    (crumb,) = [e for e in logs if e["event"] == "recap.prep_build_cancelled"]
    assert set(crumb) == {"event", "log_level", "member_id", "year", "elapsed_ms"}
    assert not prep_logs(logs) and recap._FLIGHTS == {}
