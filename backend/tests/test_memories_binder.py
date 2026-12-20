"""Photocard binder service (``backend/services/memories/binder.py``)."""

from __future__ import annotations

import contextlib
import dataclasses
import json
import sqlite3
import threading
from datetime import date, datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
from structlog.testing import capture_logs

from backend.services.memories import binder
from backend.services.memories import cards as c
from backend.services.memories import facts as mf
from backend.services.memories import index as mi
from backend.services.memories import people
from backend.services.memories import view_cache as vc
from backend.tests.test_memories_cards import fact, inputs
from backend.tests.memories_archive import (
    msg,
    write_avatars,
    write_room,
    write_side_inputs,
)

SERVICE = "hinatazaka46"
SVC_NAME = "日向坂46"
OLD_ROOM = "messages/40 雲井 つばさ/64 雲井 つばさ"
NEW_ROOM = "messages/94 雲井 つばさ/64 雲井 つばさ"
SORA_ROOM = "messages/34 空野 ひかり/58 空野 ひかり"
NOW = datetime(2026, 11, 10, 3, 0, tzinfo=timezone.utc)

XMAS = "メリークリスマス🎄"
LONG = "本当にありがとう、大好きだよ。夢に向かって一緒に頑張ろうね、感謝しかない"
FIRST = "はじめまして！よろしくね"
NAMES = ("雲井", "つばさ", "空野", "ひかり")

AVATARS = [
    {
        "kind": "thumbnail",
        "file": "thumbnail/a.jpg",
        "first_seen": "2025-01-01T00:00:00Z",
    },
    {
        "kind": "thumbnail",
        "file": "thumbnail/b.jpg",
        "first_seen": "2025-12-01T03:00:00Z",
    },
]


def letter(i, created):
    return {"id": i, "text": f"手紙{i}💌", "created_at": created}


@pytest.fixture
def svc(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    sdir = tmp_path / "out" / SVC_NAME
    write_room(
        sdir,
        "40 雲井 つばさ",
        "64 雲井 つばさ",
        [
            msg(1, "2024-07-24T03:00:00Z", content=FIRST),
            msg(2, "2024-12-24T11:00:00Z", content=XMAS),  # 12-24 20:00 JST
            msg(3, "2024-12-25T03:00:00Z", content=LONG),  # 12-25 12:00 JST
            msg(4, "2025-02-14T03:00:00Z", content="今日は寒いね"),
        ],
        letters=[letter(1, "2024-08-01T00:00:00Z")],
    )
    write_room(
        sdir,
        "94 雲井 つばさ",
        "64 雲井 つばさ",
        [
            msg(1, "2025-12-02T03:00:00Z", content="新しいアイコンだよ"),
            msg(
                2,
                "2025-12-03T03:00:00Z",
                "picture",
                media_file="messages\\94 雲井 つばさ\\64 雲井 つばさ\\picture\\2.jpg",
            ),
        ],
        avatars=AVATARS,
        letters=[letter(7, "2025-01-01T00:00:00Z")],
    )
    write_room(
        sdir,
        "34 空野 ひかり",
        "58 空野 ひかり",
        [msg(1, "2024-05-01T03:00:00Z", content="空野です")],
        letters=[letter(i, f"2024-0{i}-01T00:00:00Z") for i in range(1, 6)],
    )
    for name in ("a.jpg", "b.jpg"):  # distinct images: changes compare by hash
        thumbs = sdir / NEW_ROOM / "profile_images" / "thumbnail"
        (thumbs / name).write_bytes(f"icon-{name}".encode("utf-8"))
    write_side_inputs(sdir, sub_starts={"40": "2024-07-24"})
    return sdir


async def kumoi(sdir):
    return next(s for s in await mi.list_members(sdir) if len(s.member_dirs) == 2)


def cards_of(payload):
    return {
        card["key"]: card for shelf in payload["shelves"] for card in shelf["cards"]
    }


@pytest.mark.asyncio
async def test_two_rooms_give_one_binder(svc):
    s = await kumoi(svc)
    payload = await binder.build_binder(SERVICE, svc, s, now=NOW)
    k = cards_of(payload)
    first = k["first.message"]["face"]
    assert first["room"] == OLD_ROOM and first["id"] == 1 and first["text"] == FIRST
    assert first["member_path"] == f"{SVC_NAME}/{OLD_ROOM}"
    pic = k["first.picture"]["face"]
    assert pic["room"] == NEW_ROOM and pic["media_file"].endswith("picture/2.jpg")
    assert k["count.messages.100"]["progress"] == {"current": 6, "target": 100}
    assert payload["progress"]["total"] == sum(
        len(sh["cards"]) for sh in payload["shelves"]
    )
    assert [sh["key"] for sh in payload["shelves"]] == [
        key for key in c.SHELVES if key not in ("graduation",)
    ]
    assert k["anniv.y1"]["earned"] and k["anniv.y1"]["date"] == "2025-07-24"


@pytest.mark.asyncio
async def test_letters_count_only_from_her_rooms(svc):
    s = await kumoi(svc)
    k = cards_of(await binder.build_binder(SERVICE, svc, s, now=NOW))
    # the letter's own date, and where to read it (letters_local path + id)
    assert k["you.letter.1"]["letter"] == {
        "date": "2024-08-01",
        "member_path": f"{SVC_NAME}/{OLD_ROOM}",
        "id": 1,
    }
    assert k["you.letter.1"]["face"] is None and k["you.letter.1"]["refs"] == {}
    assert k["you.letter.10"]["progress"] == {"current": 2, "target": 10}


@pytest.mark.asyncio
async def test_christmas_keyword_hit_beats_higher_importance(svc):
    s = await kumoi(svc)
    k = cards_of(await binder.build_binder(SERVICE, svc, s, now=NOW))
    xmas = k["special.christmas"]
    assert xmas["face"]["id"] == 2 and xmas["face"]["text"] == XMAS
    assert xmas["years"] == [
        {"year": 2024, "date": "2024-12-24", "face": xmas["face"], "photo": None}
    ]
    # no Valentine word on 02-14: best of the day instead
    assert k["special.valentine"]["face"]["id"] == 4


@pytest.mark.asyncio
async def test_keyword_hits_read_only_keyword_days(svc, monkeypatch):
    s = await kumoi(svc)
    tagged = await binder.get_person_facts(svc, s)
    calls = []
    real = binder.load_texts

    def spy(sdir, mdir, ids):
        calls.append((mdir.relative_to(sdir).as_posix(), set(ids)))
        return real(sdir, mdir, ids)

    monkeypatch.setattr(binder, "load_texts", spy)
    hits = await binder.keyword_hits(svc, tagged)
    assert calls == [(OLD_ROOM, {2, 3, 4})]
    assert hits == {c.MessageKey(OLD_ROOM, 2): frozenset({"christmas"})}


@pytest.mark.asyncio
async def test_avatar_change_card(svc):
    s = await kumoi(svc)
    k = cards_of(await binder.build_binder(SERVICE, svc, s, now=NOW))
    change = k["change.avatar.2025-12-01"]
    assert change["face"]["room"] == NEW_ROOM and change["face"]["id"] == 1
    assert (
        change["refs"]["old_last"]["id"] == 4 and change["refs"]["new_first"]["id"] == 1
    )
    assert change["detail"]["messages"] == 2
    assert change["detail"]["old_url"].endswith("thumbnail/a.jpg")
    assert change["detail"]["new_url"].endswith("thumbnail/b.jpg")
    assert change["face"]["avatar_url"].endswith("thumbnail/b.jpg")


def icon(room, when, url, digest=None):
    return binder.IconEntry(room, when, url, digest)


T1 = datetime(2025, 1, 1, tzinfo=timezone.utc)
T2 = datetime(2025, 6, 1, tzinfo=timezone.utc)


def test_avatar_changes_skip_first_undated_and_repeats():
    entries = [
        icon("a", None, "/u0"),
        icon("a", None, "/u1"),  # undated: a baseline, never a change
        icon("a", T1, "/u1"),  # same image as before
        icon("a", T2, "/u2"),
    ]
    assert binder.avatar_changes(entries) == ([c.AvatarChange(T2, "/u1", "/u2")], 0)
    assert binder.avatar_changes([]) == ([], 0)


def thumb(file, seen):
    return {"kind": "thumbnail", "file": f"thumbnail/{file}", "first_seen": seen}


def set_avatars(sdir, room, entries, contents):
    """Write ``room``'s icon index, then give each file its own bytes."""
    write_avatars(sdir / room, entries)
    for name, data in contents.items():
        (sdir / room / "profile_images" / "thumbnail" / name).write_bytes(data)


def change_keys(payload):
    return sorted(k for k in cards_of(payload) if k.startswith("change."))


@pytest.mark.asyncio
async def test_room_move_with_the_same_icon_is_not_a_change(svc):
    # the new room's first archived icon is the old room's last icon
    set_avatars(
        svc,
        OLD_ROOM,
        [
            thumb("o1.jpg", "2024-07-01T00:00:00Z"),
            thumb("o2.jpg", "2025-03-01T03:00:00Z"),
        ],
        {"o1.jpg": b"icon-A", "o2.jpg": b"icon-S"},
    )
    set_avatars(
        svc,
        NEW_ROOM,
        [thumb("n1.jpg", "2025-12-01T03:00:00Z")],
        {"n1.jpg": b"icon-S"},
    )
    s = await kumoi(svc)
    payload = await binder.build_binder(SERVICE, svc, s, now=NOW)
    assert change_keys(payload) == ["change.avatar.2025-03-01"]
    change = cards_of(payload)["change.avatar.2025-03-01"]
    assert change["detail"]["old_url"].endswith("thumbnail/o1.jpg")
    assert change["detail"]["new_url"].endswith("thumbnail/o2.jpg")


@pytest.mark.asyncio
async def test_two_rooms_sharing_one_change_give_one_card(svc):
    # both rooms archive the same new icon on the same JST day, hours apart
    set_avatars(
        svc,
        OLD_ROOM,
        [
            thumb("o1.jpg", "2024-07-01T00:00:00Z"),
            thumb("o2.jpg", "2025-03-01T01:00:00Z"),
        ],
        {"o1.jpg": b"icon-A", "o2.jpg": b"icon-S"},
    )
    set_avatars(
        svc,
        NEW_ROOM,
        [
            thumb("n0.jpg", "2025-01-01T00:00:00Z"),
            thumb("n2.jpg", "2025-03-01T05:00:00Z"),
        ],
        {"n0.jpg": b"icon-B", "n2.jpg": b"icon-S"},
    )
    s = await kumoi(svc)
    with capture_logs() as logs:
        payload = await binder.build_binder(SERVICE, svc, s, now=NOW)
    assert change_keys(payload) == ["change.avatar.2025-03-01"]
    skip = next(e for e in logs if e.get("reason") == "avatar_same_image")
    assert skip["event"] == "memories_skip" and skip["count"] == 1
    assert skip["person"] == "64"


@pytest.mark.asyncio
async def test_two_rooms_sharing_one_change_on_different_days_give_one_card(svc):
    # the new room archives the same new icon four days after the old room
    set_avatars(
        svc,
        OLD_ROOM,
        [
            thumb("o1.jpg", "2024-07-01T00:00:00Z"),
            thumb("o2.jpg", "2025-03-01T01:00:00Z"),
        ],
        {"o1.jpg": b"icon-A", "o2.jpg": b"icon-S"},
    )
    set_avatars(
        svc,
        NEW_ROOM,
        [
            thumb("n0.jpg", "2025-01-01T00:00:00Z"),
            thumb("n2.jpg", "2025-03-05T05:00:00Z"),
        ],
        {"n0.jpg": b"icon-B", "n2.jpg": b"icon-S"},
    )
    s = await kumoi(svc)
    payload = await binder.build_binder(SERVICE, svc, s, now=NOW)
    assert change_keys(payload) == ["change.avatar.2025-03-01"]


def d(day, hour=0, minute=0, second=0):
    return datetime(2025, 3, day, hour, minute, second, tzinfo=timezone.utc)


def test_avatar_changes_dedupe_by_hash_across_days():
    # B archives A's change S late, after A already moved on to T
    entries = [
        icon("a", d(1), "/a/x", "X"),
        icon("b", d(1, 1), "/b/x", "X"),
        icon("a", d(2), "/a/s", "S"),
        icon("a", d(3), "/a/t", "T"),
        icon("b", d(9), "/b/s", "S"),
    ]
    changes, dropped = binder.avatar_changes(entries)
    assert [ch.new_url for ch in changes] == ["/a/s", "/a/t"]
    assert dropped == 1
    assert changes[0].old_url == "/b/x"  # her icon just before, in any room


def test_avatar_changes_room_returning_to_its_own_icon_is_a_change():
    entries = [
        icon("b", d(1), "/b/x", "X"),  # b's baseline shows X early
        icon("a", d(2), "/a/x", "X"),
        icon("a", d(3), "/a/y", "Y"),
        icon("a", d(4), "/a/x2", "X"),  # back to X: b showed X before a's Y
    ]
    changes, dropped = binder.avatar_changes(entries)
    assert [ch.new_url for ch in changes] == ["/a/y", "/a/x2"] and dropped == 0


def test_avatar_changes_without_hashes_use_the_minute_window():
    near = [
        icon("a", d(1), "/a/x"),
        icon("b", d(1, 0, 0, 5), "/b/x"),
        icon("a", d(2), "/a/s"),
        icon("b", d(2, 0, 0, 50), "/b/s"),  # within a minute of a's change
    ]
    changes, dropped = binder.avatar_changes(near)
    assert [ch.new_url for ch in changes] == ["/a/s"] and dropped == 1
    far = [*near[:3], icon("b", d(2, 0, 5), "/b/s")]
    assert len(binder.avatar_changes(far)[0]) == 2
    # an undated entry in another room never matches by time
    undated = [
        icon("a", None, "/a/x"),
        icon("b", None, "/b/x"),
        icon("a", d(2), "/a/s"),
    ]
    assert binder.avatar_changes(undated) == ([c.AvatarChange(d(2), "/b/x", "/a/s")], 0)


def test_avatar_digest_handles_foreign_and_missing_files(tmp_path):
    assert binder._avatar_digest(tmp_path, "r", "https://cdn.example.jp/x.jpg") is None
    url = "/api/content/media/x/r/profile_images/thumbnail/missing.jpg"
    assert binder._avatar_digest(tmp_path, "r", url) is None


def test_avatar_digest_refuses_a_symlink_out_of_the_icon_folder(tmp_path):
    outside = tmp_path / "outside.png"
    outside.write_bytes(b"secret")
    folder = tmp_path / "r" / "profile_images" / "thumbnail"
    folder.mkdir(parents=True)
    try:
        (folder / "link.png").symlink_to(outside)
    except (OSError, NotImplementedError):
        pytest.skip("symlinks unavailable")
    url = "/api/content/media/x/r/profile_images/thumbnail/link.png"
    assert binder._avatar_digest(tmp_path, "r", url) is None


def test_avatar_digest_is_memoised_per_file_stat(tmp_path, monkeypatch):
    path = tmp_path / "r" / "profile_images" / "thumbnail" / "a.jpg"
    path.parent.mkdir(parents=True)
    path.write_bytes(b"icon-1")
    url = "/api/content/media/x/r/profile_images/thumbnail/a.jpg"
    reads = []
    real = type(path).read_bytes

    def counting(self):
        reads.append(self.name)
        return real(self)

    monkeypatch.setattr(type(path), "read_bytes", counting)
    first = binder._avatar_digest(tmp_path, "r", url)
    assert binder._avatar_digest(tmp_path, "r", url) == first
    assert reads == ["a.jpg"]  # the second call hit the memo
    path.write_bytes(b"icon-22")  # new size: re-hashed
    second = binder._avatar_digest(tmp_path, "r", url)
    assert second != first and len(reads) == 2


def test_avatar_digest_memo_is_bounded(tmp_path, monkeypatch):
    monkeypatch.setattr(binder, "_DIGEST_CACHE_MAX", 1)
    monkeypatch.setattr(binder, "_digest_cache", type(binder._digest_cache)())
    thumbs = tmp_path / "r" / "profile_images" / "thumbnail"
    thumbs.mkdir(parents=True)
    for name in ("a.jpg", "b.jpg"):
        (thumbs / name).write_bytes(name.encode("utf-8"))
        url = f"/api/content/media/x/r/profile_images/thumbnail/{name}"
        assert binder._avatar_digest(tmp_path, "r", url) is not None
    assert len(binder._digest_cache) == 1


@pytest.mark.asyncio
async def test_unreadable_icon_file_logs_the_minute_rule_fallback(svc, monkeypatch):
    # listed files exist (the profile-image service drops missing ones), but a
    # read can still fail, e.g. an antivirus lock on Windows
    real = type(svc).read_bytes

    def locked(self):
        if self.name == "a.jpg":
            raise PermissionError("locked")
        return real(self)

    monkeypatch.setattr(type(svc), "read_bytes", locked)
    s = await kumoi(svc)
    with capture_logs() as logs:
        await binder.person_avatar_changes(svc, s)
    skip = next(e for e in logs if e.get("reason") == "avatar_hash_missing")
    assert skip["event"] == "memories_skip" and skip["view"] == "binder"
    assert skip["count"] == 1 and skip["person"] == "64"
    assert set(skip) == {"event", "log_level", "view", "reason", "count", "person"}


@pytest.mark.asyncio
async def test_readable_icons_log_no_hash_fallback(svc):
    s = await kumoi(svc)
    with capture_logs() as logs:
        await binder.person_avatar_changes(svc, s)
    assert not [e for e in logs if e.get("reason") == "avatar_hash_missing"]


@pytest.mark.asyncio
async def test_cache_holds_no_text_and_second_call_skips_facts(svc, monkeypatch):
    s = await kumoi(svc)
    calls = []
    real = binder.get_person_facts

    async def counting(sdir, summary):
        calls.append(1)
        return await real(sdir, summary)

    monkeypatch.setattr(binder, "get_person_facts", counting)
    first = await binder.build_binder(SERVICE, svc, s, now=NOW)
    with capture_logs() as logs:
        second = await binder.build_binder(SERVICE, svc, s, now=NOW)
    assert len(calls) == 1
    assert first == second
    assert [e["outcome"] for e in logs if e["event"] == "memories_view_cache"] == [
        "hit"
    ]
    with contextlib.closing(mi._connect()) as conn:
        (blob,) = conn.execute(
            "SELECT payload FROM memories_view_cache WHERE view='binder'"
        ).fetchone()
    stored = json.loads(blob)
    assert not vc.contains_text(stored)
    assert vc.contains_text(second)
    for word in (XMAS, LONG, FIRST, "手紙"):
        assert word not in blob


@pytest.mark.asyncio
async def test_cache_refreshes_on_a_new_day_and_new_letters(svc, monkeypatch):
    s = await kumoi(svc)
    calls = []
    real = binder.get_person_facts

    async def counting(sdir, summary):
        calls.append(1)
        return await real(sdir, summary)

    monkeypatch.setattr(binder, "get_person_facts", counting)
    await binder.build_binder(SERVICE, svc, s, now=NOW)
    await binder.build_binder(SERVICE, svc, s, now=NOW.replace(day=11))
    (svc / OLD_ROOM / "letters.json").write_text(
        json.dumps(
            {
                "letters": [
                    letter(1, "2024-08-01T00:00:00Z"),
                    letter(2, "2024-09-01T00:00:00Z"),
                ]
            }
        ),
        encoding="utf-8",
    )
    payload = await binder.build_binder(SERVICE, svc, s, now=NOW.replace(day=11))
    assert len(calls) == 3
    assert cards_of(payload)["you.letter.10"]["progress"]["current"] == 3


@pytest.mark.asyncio
async def test_cache_refreshes_when_the_rules_version_changes(svc, monkeypatch):
    s = await kumoi(svc)
    await binder.build_binder(SERVICE, svc, s, now=NOW)
    monkeypatch.setattr(c, "CARDS_VERSION", c.CARDS_VERSION + 1)
    with capture_logs() as logs:
        await binder.build_binder(SERVICE, svc, s, now=NOW)
    assert [e["outcome"] for e in logs if e["event"] == "memories_view_cache"] == [
        "miss"
    ]


@pytest.mark.asyncio
async def test_payload_is_built_off_the_event_loop(svc, monkeypatch):
    s = await kumoi(svc)
    loop_thread = threading.get_ident()
    threads = []
    real = binder._payload

    def spy(*args):
        threads.append(threading.get_ident())
        return real(*args)

    monkeypatch.setattr(binder, "_payload", spy)
    await binder.build_binder(SERVICE, svc, s, now=NOW)
    assert threads and threads[0] != loop_thread


@pytest.mark.asyncio
async def test_evaluate_person_logs_counts_and_fallbacks_without_text(svc):
    s = await kumoi(svc)
    with capture_logs() as logs:
        cards = await binder.evaluate_person(SERVICE, svc, s, now=NOW)
    ev = next(e for e in logs if e["event"] == "memories_cards")
    assert ev["person"] == "64"
    assert (ev["earned"], ev["total"]) == c.progress_summary(cards)
    assert ev["hidden"] >= 1  # no birthday, not graduated, ...
    selects = [e for e in logs if e["event"] == "memories_select"]
    assert {e["rule"]: e["fallback"] for e in selects}[
        "special.valentine"
    ] == "best_of_day"
    anniv = next(e for e in selects if e["rule"] == "anniv.d100")
    assert anniv["fallback"] == "nearest" and anniv["view"] == "binder"
    assert isinstance(anniv["score"], int)  # the nearest face's importance
    assert all(isinstance(e["message_id"], int) for e in selects)
    assert all("score" in e and e["person"] == "64" for e in selects)
    blob = repr(logs)
    for word in (XMAS, LONG, FIRST, "手紙", OLD_ROOM, *NAMES):
        assert word not in blob


@pytest.mark.asyncio
async def test_build_binder_logs_carry_no_text_or_names(svc):
    s = await kumoi(svc)
    with capture_logs() as logs:
        await binder.build_binder(SERVICE, svc, s, now=NOW)
        await binder.build_binder(SERVICE, svc, s, now=NOW)
    blob = repr(logs)
    for word in (XMAS, LONG, FIRST, "手紙", "空野です", *NAMES):
        assert word not in blob


@pytest.mark.asyncio
async def test_graduated_person_with_birthday(svc):
    write_side_inputs(svc, birthdays={"空野ひかり": "2002-05-01"}, closed_groups=["34"])
    sora = next(s for s in await mi.list_members(svc) if s.member_dirs == (SORA_ROOM,))
    k = cards_of(await binder.build_binder(SERVICE, svc, sora, now=NOW))
    assert sora.graduated
    assert k["grad.last"]["face"]["text"] == "空野です"
    assert [
        sh["key"]
        for sh in (await binder.build_binder(SERVICE, svc, sora, now=NOW))["shelves"]
    ][-1] == "graduation"
    assert k["special.birthday"]["face"]["id"] == 1
    assert k["special.birthday"]["foil"]


@pytest.mark.asyncio
async def test_bad_subscription_start_logs_once_per_person_per_jst_day(svc):
    import time_machine

    kumo = dataclasses.replace(await kumoi(svc), subscription_start="not-a-date")
    other = dataclasses.replace(kumo, member_dirs=("messages/x/1 other",))

    def bad(logs):
        return [e for e in logs if e.get("reason") == "bad_subscription_start"]

    # 2026-11-10 23:59 JST, then 2026-11-11 00:00 JST
    late = datetime(2026, 11, 10, 14, 59, tzinfo=timezone.utc)
    with capture_logs() as logs, time_machine.travel(late, tick=False) as t:
        binder.subscription_start(kumo)
        binder.subscription_start(kumo)
        # her data changes the same day: the card evaluation does not re-log
        await binder.evaluate_person(SERVICE, svc, kumo, now=NOW)
        assert len(bad(logs)) == 1
        binder.subscription_start(other)  # another person logs her own
        assert len(bad(logs)) == 2
        t.move_to(datetime(2026, 11, 10, 15, 0, tzinfo=timezone.utc))
        binder.subscription_start(kumo)  # a new JST day
        assert len(bad(logs)) == 3
    assert (
        binder.subscription_start(dataclasses.replace(kumo, subscription_start=None))
        is None
    )


@pytest.mark.asyncio
async def test_unparsable_subscription_start_hides_the_anniversary_shelf(svc):
    s = dataclasses.replace(await kumoi(svc), subscription_start="not-a-date")
    with capture_logs() as logs:
        cards = await binder.evaluate_person(SERVICE, svc, s, now=NOW)
    skip = next(e for e in logs if e["event"] == "memories_skip")
    assert skip["reason"] == "bad_subscription_start" and skip["person"] == "64"
    assert not [card for card in cards if card.shelf == "anniversary"]
    assert "special.sub_anniversary" not in c.earned_keys(cards)


def test_log_covers_older_year_fallbacks_and_faceless_cards():
    s = mi.MemberSummary("x", "x", (OLD_ROOM,), ("64",), ("40",), None, None, False)
    inp = inputs(
        [fact(1, "2024-05-01 10:00"), fact(2, "2025-05-01 00:05")], birthday="05-01"
    )
    cards = c.evaluate(inp)
    with capture_logs() as logs:
        binder._log(s, cards, 0, inp)
    year = next(e for e in logs if e.get("year") == 2024)
    assert year["event"] == "memories_select" and year["rule"] == "special.birthday"
    assert year["fallback"] == "best_of_day" and year["message_id"] == 1
    assert year["score"] == 10
    # an earned anniversary with no non-promo fact at all has no face
    inp = inputs([], subscription_start=date(2024, 1, 1))
    with capture_logs() as logs:
        binder._log(s, c.evaluate(inp), 0, inp)
    skips = {e["rule"] for e in logs if e["event"] == "memories_skip"}
    assert {"anniv.d100", "anniv.y1"} <= skips
    assert all(e["reason"] == "no_face" for e in logs if e["event"] == "memories_skip")


def server_groups(sdir, groups):
    """``sync_metadata.json`` with the server's subscription state per group."""
    (sdir / "sync_metadata.json").write_text(
        json.dumps({"server_groups": groups}), encoding="utf-8"
    )


@pytest.mark.asyncio
async def test_a_running_subscription_earns_through_her_silence(svc):
    s = await kumoi(svc)
    # her last message is 2025-12-03; nothing says the subscription ended
    k = cards_of(await binder.build_binder(SERVICE, svc, s, now=NOW))
    assert k["anniv.y2"]["earned"] and k["anniv.y2"]["date"] == "2026-07-24"
    # a group without an entry counts as active too
    server_groups(svc, {"40": {"is_active": False}})
    k = cards_of(await binder.build_binder(SERVICE, svc, s, now=NOW))
    assert k["anniv.y2"]["earned"]


@pytest.mark.asyncio
async def test_an_ended_subscription_stops_at_her_last_message(svc):
    s = await kumoi(svc)
    server_groups(svc, {"40": {"is_active": False}, "94": {"is_active": False}})
    with capture_logs() as logs:
        cards = {
            card.key: card
            for card in await binder.evaluate_person(SERVICE, svc, s, now=NOW)
        }
    assert cards["anniv.y1"].earned  # 2025-07-24, before 2025-12-03
    y2 = cards["anniv.y2"]
    assert not y2.earned and y2.unreached == ("anniv_unsubscribed", date(2026, 7, 24))
    # it can no longer be earned: no countdown on any unearned slot
    assert y2.progress is None
    anniv = [v for k, v in cards.items() if k.startswith("anniv.")]
    assert all(card.progress is None for card in anniv if not card.earned)
    skips = [
        e
        for e in logs
        if e["event"] == "memories_skip" and e["reason"].startswith("anniv_")
    ]
    # d500 (2025-12-05) and y2 passed after her last message
    assert skips == [
        {
            "event": "memories_skip",
            "log_level": "info",
            "view": "binder",
            "person": "64",
            "reason": "anniv_unsubscribed",
            "count": 2,
        }
    ]


@pytest.mark.asyncio
async def test_binder_hash_follows_the_subscription_state(svc):
    s = await kumoi(svc)
    running = await binder.binder_hash(svc, s, now=NOW)
    server_groups(svc, {"40": {"is_active": False}})  # one group still runs
    assert await binder.binder_hash(svc, s, now=NOW) == running
    server_groups(svc, {"40": {"is_active": False}, "94": {"is_active": False}})
    assert await binder.binder_hash(svc, s, now=NOW) != running
    assert c.CARDS_VERSION == 11  # binders that locked an earned card again expire


def test_score_prefers_importance_then_photo_score():
    assert binder._score(None) is None
    pic = dataclasses.replace(fact(1, "2024-01-01 10:00", "picture"), photo_score=7)
    assert binder._score(pic) == 7
    assert binder._score(fact(2, "2024-01-01 10:00", importance=3)) == 3


def test_payload_logs_unresolvable_faces(tmp_path):
    card = c.Card("first.message", "first", True, message=c.MessageKey("r", 99))
    with capture_logs() as logs:
        payload = binder._payload(
            SERVICE, tmp_path, [card], inputs(), people.AvatarTimeline((), None)
        )
    assert payload["shelves"][0]["cards"][0]["face"] is None
    skip = next(e for e in logs if e["event"] == "memories_skip")
    assert skip == {
        "event": "memories_skip",
        "log_level": "info",
        "view": "binder",
        "reason": "face_missing",
        "count": 1,
    }


def test_avatar_digest_memo_is_used_under_its_lock(tmp_path, monkeypatch):
    # icon_entries runs in worker threads: every memo access must hold the lock
    class Guarded(type(binder._digest_cache)):
        def get(self, key, default=None):
            assert binder._digest_lock.locked()
            return super().get(key, default)

        def __setitem__(self, key, value):
            assert binder._digest_lock.locked()
            super().__setitem__(key, value)

    monkeypatch.setattr(binder, "_digest_cache", Guarded())
    thumbs = tmp_path / "r" / "profile_images" / "thumbnail"
    thumbs.mkdir(parents=True)
    (thumbs / "a.jpg").write_bytes(b"icon")
    url = "/api/content/media/x/r/profile_images/thumbnail/a.jpg"
    first = binder._avatar_digest(tmp_path, "r", url)
    assert first is not None
    assert binder._avatar_digest(tmp_path, "r", url) == first


@pytest.mark.asyncio
async def test_binder_payload_is_the_cached_text_free_binder(svc):
    s = (await mi.list_members(svc))[0]
    with capture_logs() as logs:
        bare = await binder.binder_payload(SERVICE, svc, s, now=NOW)
        full = await binder.build_binder(SERVICE, svc, s, now=NOW)
    assert not vc.contains_text(bare)
    assert bare["progress"] == full["progress"]
    outcomes = [
        e["outcome"]
        for e in logs
        if e["event"] == "memories_view_cache" and e["view"] == "binder"
    ]
    assert outcomes == ["miss", "hit"]  # one cache serves both


@pytest.mark.asyncio
async def test_binder_payload_refuses_a_hash_without_its_lapsed_set(svc):
    """A hash keys the cache by one read of the lapsed set; building from a
    second read could disagree with it, so the pair is required together."""
    s = (await mi.list_members(svc))[0]
    lapsed = await binder.read_lapsed(svc)
    data_hash = await binder.binder_hash(svc, s, now=NOW, lapsed=lapsed)
    with pytest.raises(ValueError, match="data_hash needs the lapsed set"):
        await binder.binder_payload(SERVICE, svc, s, now=NOW, data_hash=data_hash)
    # Given together (as the memoir list and the month view pass them), it builds.
    payload = await binder.binder_payload(
        SERVICE, svc, s, now=NOW, data_hash=data_hash, lapsed=lapsed
    )
    assert not vc.contains_text(payload)


@pytest.mark.asyncio
async def test_postcard_photo_of_a_special_day_carries_its_caption(tmp_path):
    """A3: each stacked year and 加入紀念日 carry that day's best photo (CJK caption)."""
    mi.set_db_path(tmp_path / "idx.db")
    sdir = tmp_path / "out" / SVC_NAME
    pic = "messages\\40 雲井 つばさ\\64 雲井 つばさ\\picture\\{}.jpg"
    write_room(
        sdir,
        "40 雲井 つばさ",
        "64 雲井 つばさ",
        [
            msg(1, "2024-07-24T03:00:00Z", content=FIRST),
            msg(2, "2024-07-24T03:01:00Z", "picture", media_file=pic.format(2)),
            msg(3, "2024-12-24T11:00:00Z", content=XMAS),
            msg(4, "2024-12-24T11:01:00Z", "picture", media_file=pic.format(4)),
            msg(5, "2024-12-24T11:02:00Z", content="楽屋のおやつ🍪"),
            msg(6, "2025-12-25T03:00:00Z", "picture", media_file=pic.format(6)),
        ],
    )
    write_side_inputs(sdir, sub_starts={"40": "2024-07-24"})
    (s,) = await mi.list_members(sdir)
    k = cards_of(await binder.build_binder(SERVICE, sdir, s, now=NOW))
    xmas = k["special.christmas"]
    y2024, y2025 = xmas["years"]
    assert y2024["face"]["id"] == 3 and y2024["photo"]["id"] == 4
    assert y2024["photo"]["type"] == "picture" and y2024["photo"]["caption"]
    # 2025: the face is the picture itself, so there is no separate photo
    assert y2025["face"]["id"] == 6 and y2025["photo"] is None
    join = k["special.join_day"]
    assert join["face"]["id"] == 1 and join["refs"]["photo"]["id"] == 2


def test_avatar_digest_never_reads_outside_the_icon_folder(tmp_path):
    """An icon URL from the archive cannot point the hash at another file."""
    from backend.services import profile_images_service
    from backend.services.memories.binder import _avatar_digest

    sdir = tmp_path / "日向坂46"
    icons = sdir / "room" / profile_images_service.DIR_NAME
    icons.mkdir(parents=True)
    (icons / "a.jpg").write_bytes(b"icon")
    (tmp_path / "secret.png").write_bytes(b"secret")
    marker = f"/{profile_images_service.DIR_NAME}/"
    assert _avatar_digest(sdir, "room", f"x{marker}a.jpg") is not None
    for rel in ("../../../secret.png", "..%2F..%2F..%2Fsecret.png", "C:/secret.png"):
        assert _avatar_digest(sdir, "room", f"x{marker}{rel}") is None
    assert _avatar_digest(sdir, "../..", f"x{marker}secret.png") is None


# --- Japan's date: 00:00-08:59 JST is the day before on the UTC calendar -------------

JST = ZoneInfo("Asia/Tokyo")
Y1_AFTER_MIDNIGHT = datetime(2025, 7, 24, 0, 30, tzinfo=JST)  # 15:30 UTC, Jul 23


@pytest.mark.asyncio
async def test_an_anniversary_is_earned_from_midnight_in_japan(svc):
    s = await kumoi(svc)  # subscribed since 2024-07-24
    assert Y1_AFTER_MIDNIGHT.astimezone(timezone.utc).date() == date(2025, 7, 23)
    cards = {
        card.key: card
        for card in await binder.evaluate_person(SERVICE, svc, s, now=Y1_AFTER_MIDNIGHT)
    }
    assert cards["anniv.y1"].earned and cards["anniv.y1"].date == date(2025, 7, 24)


@pytest.mark.asyncio
async def test_the_binder_hash_turns_over_at_midnight_in_japan(svc):
    s = await kumoi(svc)
    before = datetime(2025, 7, 23, 23, 30, tzinfo=JST)  # 14:30 UTC, Jul 23
    morning = datetime(2025, 7, 24, 8, 30, tzinfo=JST)  # 23:30 UTC, Jul 23
    later = datetime(2025, 7, 24, 9, 30, tzinfo=JST)  # 00:30 UTC, Jul 24
    first = await binder.binder_hash(svc, s, now=before)
    after = await binder.binder_hash(svc, s, now=Y1_AFTER_MIDNIGHT)
    assert after != first
    assert await binder.binder_hash(svc, s, now=morning) == after
    assert await binder.binder_hash(svc, s, now=later) == after


# --- a binder built from a failed read is never stored ---------------------------


def _earned(payload):
    return sum(1 for card in cards_of(payload).values() if card["earned"])


def _binder_log(logs):
    return [
        (e["outcome"], e.get("reason"))
        for e in logs
        if e["event"] == "memories_view_cache" and e["view"] == "binder"
    ]


def _lock_binder_texts(monkeypatch):
    """Make ``messages.json`` unreadable while the binder loads her texts."""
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

    monkeypatch.setattr(binder, "load_texts", load)


@pytest.mark.asyncio
async def test_a_binder_built_from_a_failed_fact_read_is_never_stored(svc, monkeypatch):
    s = await kumoi(svc)
    whole = await binder.evaluate_person(SERVICE, svc, s, now=NOW)  # nothing stored
    with monkeypatch.context() as mp:
        mp.setattr(
            mf,
            "facts_in_range",
            lambda *a, **k: (_ for _ in ()).throw(sqlite3.OperationalError("io")),
        )
        with capture_logs() as logs:
            bad = await binder.build_binder(SERVICE, svc, s, now=NOW)
    assert _earned(bad) < c.progress_summary(whole)[0]
    assert _binder_log(logs) == [("transient", "facts_read_failed")]
    with capture_logs() as logs:
        good = await binder.build_binder(SERVICE, svc, s, now=NOW)
        again = await binder.build_binder(SERVICE, svc, s, now=NOW)
    assert _binder_log(logs) == [("miss", None), ("hit", None)]
    assert good == again
    assert _earned(good) == c.progress_summary(whole)[0]


@pytest.mark.asyncio
async def test_a_binder_built_from_unreadable_texts_is_never_stored(svc, monkeypatch):
    s = await kumoi(svc)
    for room in s.member_dirs:  # the index is built while the files are readable
        await mi.get_member_index(svc, svc / room)
    with monkeypatch.context() as mp:
        _lock_binder_texts(mp)
        with capture_logs() as logs:
            bad = await binder.build_binder(SERVICE, svc, s, now=NOW)
    assert cards_of(bad)["special.christmas"]["face"]["id"] != 2  # no keyword hit
    assert _binder_log(logs) == [("transient", "texts_unreadable")]
    with capture_logs() as logs:
        good = await binder.build_binder(SERVICE, svc, s, now=NOW)
        await binder.build_binder(SERVICE, svc, s, now=NOW)
    assert cards_of(good)["special.christmas"]["face"]["id"] == 2
    assert _binder_log(logs) == [("miss", None), ("hit", None)]


@pytest.mark.asyncio
async def test_a_binder_built_from_a_stale_index_is_never_stored(svc, monkeypatch):
    s = await kumoi(svc)
    await binder.build_binder(SERVICE, svc, s, now=NOW)
    write_room(  # a new message arrives in her newer room
        svc,
        "94 雲井 つばさ",
        "64 雲井 つばさ",
        [
            msg(1, "2025-12-02T03:00:00Z", content="新しいアイコンだよ"),
            msg(3, "2026-01-01T03:00:00Z", content="あけましておめでとう"),
        ],
        avatars=AVATARS,
    )
    with monkeypatch.context() as mp:
        mp.setattr(mi, "_cache_put", lambda *a, **k: False)  # the rows stay old
        with capture_logs() as logs:
            await binder.build_binder(SERVICE, svc, s, now=NOW)
    assert _binder_log(logs) == [("transient", "index_stale")]
    with capture_logs() as logs:
        await binder.build_binder(SERVICE, svc, s, now=NOW)
        await binder.build_binder(SERVICE, svc, s, now=NOW)
    assert _binder_log(logs) == [("miss", None), ("hit", None)]


# --- an earned anniversary card stays earned after the subscription ends ----------


def _sighted(sdir, seen_to):
    """Group 94's streak, seen active by the app up to ``seen_to``."""
    write_side_inputs(
        sdir,
        sub_starts={"40": "2024-07-24"},
        streaks={
            "94": [
                {"start": "2024-07-24", "seen_from": "2025-12-02", "seen_to": seen_to}
            ]
        },
    )


ENDED = {"40": {"is_active": False}, "94": {"is_active": False}}


@pytest.mark.asyncio
async def test_a_card_earned_while_subscribed_stays_earned_after_the_end(svc):
    _sighted(svc, "2026-08-01")
    s = await kumoi(svc)
    running = {
        c_.key: c_ for c_ in await binder.evaluate_person(SERVICE, svc, s, now=NOW)
    }
    assert running["anniv.y2"].earned  # 2026-07-24, after her last message 2025-12-03
    server_groups(svc, ENDED)
    with capture_logs() as logs:
        cards = {
            c_.key: c_ for c_ in await binder.evaluate_person(SERVICE, svc, s, now=NOW)
        }
    y2 = cards["anniv.y2"]
    assert y2.earned and y2.date == date(2026, 7, 24) and y2.unreached is None
    assert cards["anniv.d500"].earned
    decided = [e for e in logs if e["event"] == "memories_reach"]
    assert decided == [
        {
            "event": "memories_reach",
            "log_level": "debug",
            "view": "binder",
            "person": "64",
            "decided_by": "sighting",
        }
    ]


@pytest.mark.asyncio
async def test_a_slot_after_the_last_sighting_stays_locked_without_countdown(svc):
    _sighted(svc, "2026-01-31")
    server_groups(svc, ENDED)
    s = await kumoi(svc)
    cards = {
        c_.key: c_ for c_ in await binder.evaluate_person(SERVICE, svc, s, now=NOW)
    }
    assert cards["anniv.d500"].earned  # 2025-12-05: on or before the sighting
    y2 = cards["anniv.y2"]
    assert not y2.earned and y2.unreached == ("anniv_unsubscribed", date(2026, 7, 24))
    assert y2.progress is None
    anniv = [v for k, v in cards.items() if k.startswith("anniv.")]
    assert all(card.progress is None for card in anniv if not card.earned)


@pytest.mark.asyncio
async def test_a_sighting_after_today_never_passes_today(svc):
    _sighted(svc, "2027-12-31")  # a clock change wrote a future day
    server_groups(svc, ENDED)
    s = await kumoi(svc)
    cards = {
        c_.key: c_ for c_ in await binder.evaluate_person(SERVICE, svc, s, now=NOW)
    }
    assert cards["anniv.y2"].earned
    d1000 = cards["anniv.d1000"]  # 2027-04-19: after today
    assert not d1000.earned and d1000.unreached is None and d1000.progress is None


@pytest.mark.asyncio
async def test_a_graduated_member_ignores_the_sighting(svc):
    _sighted(svc, "2026-08-01")
    server_groups(svc, ENDED)
    s = dataclasses.replace(await kumoi(svc), graduated=True)
    cards = {
        c_.key: c_ for c_ in await binder.evaluate_person(SERVICE, svc, s, now=NOW)
    }
    y2 = cards["anniv.y2"]
    assert not y2.earned
    assert y2.unreached == ("anniv_after_graduation", date(2026, 7, 24))


@pytest.mark.asyncio
async def test_binder_hash_follows_the_subscription_history(svc):
    s = await kumoi(svc)
    before = await binder.binder_hash(svc, s, now=NOW)
    _sighted(svc, "2026-08-01")
    s = await kumoi(svc)
    assert await binder.binder_hash(svc, s, now=NOW) != before
    assert c.CARDS_VERSION == 11


@pytest.mark.asyncio
async def test_a_binder_built_over_an_unreadable_history_is_never_stored(
    svc, monkeypatch
):
    from backend.services.memories import subscriptions as subs_mod

    _sighted(svc, "2026-08-01")
    server_groups(svc, ENDED)
    s = await kumoi(svc)
    real = subs_mod._read_strict

    def unreadable(path):
        if path.name == "subscriptions.json":
            raise subs_mod._Unreadable from PermissionError()
        return real(path)

    with monkeypatch.context() as mp:
        mp.setattr(subs_mod, "_read_strict", unreadable)
        with capture_logs() as logs:
            bad = await binder.build_binder(SERVICE, svc, s, now=NOW)
    assert not cards_of(bad)["anniv.y2"]["earned"]  # the sighting could not be read
    assert [
        (e["outcome"], e.get("reason"))
        for e in logs
        if e["event"] == "memories_view_cache"
    ] == [("transient", "subscriptions_unreadable")]
    with capture_logs() as logs:
        good = await binder.build_binder(SERVICE, svc, s, now=NOW)
    assert cards_of(good)["anniv.y2"]["earned"]
    assert [e["outcome"] for e in logs if e["event"] == "memories_view_cache"] == [
        "miss"
    ]


@pytest.mark.asyncio
async def test_a_sighting_capped_at_today_logs_no_sighting(svc):
    _sighted(svc, "2027-12-31")  # after today: the day is today's cap
    server_groups(svc, ENDED)
    s = await kumoi(svc)
    with capture_logs() as logs:
        await binder.evaluate_person(SERVICE, svc, s, now=NOW)
    assert [e for e in logs if e["event"] == "memories_reach"] == []
