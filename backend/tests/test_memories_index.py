import json
from pathlib import Path

import pytest
from structlog.testing import capture_logs

from backend.services.memories import index as mi
from backend.tests.memories_archive import unplugged


def write_member(root, msgs):
    d = root / "messages" / "34 空野 ひかり" / "58 空野 ひかり"
    d.mkdir(parents=True)
    (d / "messages.json").write_text(
        json.dumps(
            {"member": {"id": "58", "name": "空野 ひかり"}, "messages": msgs},
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    return d


def facts_of(root, d):
    """Fact rows of one room folder, by message id (reads the cache as is)."""
    from backend.services.memories import facts as mf

    return {f.id: f for f in mf.facts_in_range(root, d)}


def msg(i, ts, type_="text", content=""):
    return {
        "id": i,
        "timestamp": ts,
        "type": type_,
        "content": content,
        "is_favorite": False,
    }


@pytest.mark.asyncio
async def test_builds_and_caches(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    d = write_member(
        tmp_path,
        [
            msg(1, "2026-09-14T03:00:00Z", content="おはよう☀️"),  # JST 12:00
            msg(
                2, "2026-09-14T12:30:00Z", content="%%%ちゃん、おやすみ🌙"
            ),  # JST 21:30
            msg(3, "2026-09-14T12:31:00Z", "picture"),
            msg(4, "2026-09-14T12:33:00Z", "picture"),
            msg(5, "2026-09-14T12:36:00Z", "picture"),
            msg(6, "2026-09-15T12:00:00Z", content="詳細はコチラ https://x.jp"),
        ],
    )
    idx = await mi.get_member_index(tmp_path, d)
    assert idx.hour_hist[21] == 4 and idx.nickname_count == 1
    assert idx.first_nickname_id == 2 and idx.bursts == [[3, 4, 5]]
    assert facts_of(tmp_path, d)[3].caption_id == 2 and 6 in idx.promo_ids
    assert idx.greeting_counts["oyasumi"] == 1
    again = await mi.get_member_index(tmp_path, d)  # cache hit
    assert again.data_hash == idx.data_hash
    assert again == idx


@pytest.mark.asyncio
async def test_rebuilds_when_messages_change(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    d = write_member(tmp_path, [msg(1, "2026-09-14T03:00:00Z", content="a")])
    first = await mi.get_member_index(tmp_path, d)
    (d / "messages.json").write_text(
        json.dumps(
            {
                "member": {"id": "58", "name": "空野 ひかり"},
                "messages": [
                    msg(1, "2026-09-14T03:00:00Z", content="a"),
                    msg(2, "2026-09-15T03:00:00Z", content="b"),
                ],
            }
        ),
        encoding="utf-8",
    )
    second = await mi.get_member_index(tmp_path, d)
    assert second.data_hash != first.data_hash and sum(second.hour_hist) == 2


@pytest.mark.asyncio
async def test_corrupt_messages_returns_empty_index(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    d = tmp_path / "messages" / "1 x" / "2 x"
    d.mkdir(parents=True)
    (d / "messages.json").write_text("{bad", encoding="utf-8")
    idx = await mi.get_member_index(tmp_path, d)
    assert sum(idx.hour_hist) == 0


@pytest.mark.asyncio
async def test_missing_messages_returns_empty_index(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    d = tmp_path / "messages" / "1 x" / "2 x"
    d.mkdir(parents=True)
    idx = await mi.get_member_index(tmp_path, d)
    assert idx.member_id == "2" and sum(idx.hour_hist) == 0


@pytest.mark.asyncio
async def test_profile_inputs_birthday_subscription_graduated(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    d = write_member(tmp_path, [msg(1, "2026-09-14T03:00:00Z", content="a")])
    (tmp_path / "memories").mkdir()
    (tmp_path / "memories" / "member_profiles.json").write_text(
        json.dumps(
            {
                "updated_at": "2026-11-01T00:00:00+00:00",
                "birthdays": {"空野ひかり": "2002-09-10"},
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    (tmp_path / "memories" / "subscriptions.json").write_text(
        json.dumps({"groups": {"34": {"earliest_start": "2020-03-01"}}}),
        encoding="utf-8",
    )
    (tmp_path / "sync_metadata.json").write_text(
        json.dumps({"server_groups": {"34": {"state": "closed"}}}), encoding="utf-8"
    )
    idx = await mi.get_member_index(tmp_path, d)
    assert idx.birthday == "2002-09-10"
    assert idx.subscription_start == "2020-03-01"
    assert idx.graduated is True
    assert idx.name_norm == "空野ひかり" and idx.member_id == "58"
    assert idx.member_dir == "messages/34 空野 ひかり/58 空野 ひかり"


@pytest.mark.asyncio
async def test_profile_change_invalidates_cache(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    d = write_member(tmp_path, [msg(1, "2026-09-14T03:00:00Z", content="a")])
    first = await mi.get_member_index(tmp_path, d)
    assert first.graduated is False and first.birthday is None
    (tmp_path / "sync_metadata.json").write_text(
        json.dumps({"server_groups": {"34": {"state": "closed"}}}), encoding="utf-8"
    )
    second = await mi.get_member_index(tmp_path, d)
    assert second.graduated is True and second.data_hash != first.data_hash


@pytest.mark.asyncio
async def test_importance_special_repeated_and_scores(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    rows = [msg(i, f"2026-03-0{i}T03:00:00Z", content="了解です") for i in range(1, 4)]
    rows.append(msg(10, "2026-12-31T03:00:00Z", content="今年もありがとう"))
    rows.append(msg(11, "2026-06-01T10:00:00Z", content="ふつう"))
    rows.append(msg(12, "2026-06-01T10:01:00Z", "picture"))
    d = write_member(tmp_path, rows)
    idx = await mi.get_member_index(tmp_path, d)
    f = facts_of(tmp_path, d)
    assert f[1].importance == 4 - 300  # repeated 3x in the same year
    assert f[10].importance == 8 + 100 + 150  # emotion word + 12/31 special
    assert f[12].caption_id == 11 and f[12].photo_score >= 150
    assert idx.counts_by_year[2026]["text"] == 5
    assert idx.first_ts["picture"] == "2026-06-01T10:01:00Z"


@pytest.mark.asyncio
async def test_favorited_read_from_messages(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    fav = msg(1, "2026-09-14T03:00:00Z", content="a")
    fav["is_favorite"] = True
    d = write_member(tmp_path, [fav, msg(2, "2026-09-14T03:01:00Z", content="a")])
    await mi.get_member_index(tmp_path, d)
    f = facts_of(tmp_path, d)
    assert f[1].importance == f[2].importance + 300


@pytest.mark.asyncio
async def test_build_all_counts_only_stale(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    d = write_member(tmp_path, [msg(1, "2026-09-14T03:00:00Z", content="a")])
    assert await mi.build_all(tmp_path) == 1
    assert await mi.build_all(tmp_path) == 0
    (d / "messages.json").write_text(
        json.dumps({"messages": [msg(1, "2026-09-14T03:00:00Z", content="abc")]}),
        encoding="utf-8",
    )
    assert await mi.build_all(tmp_path) == 1


@pytest.mark.asyncio
async def test_connections_are_closed(tmp_path, monkeypatch):
    import sqlite3

    opened: list = []
    real_connect = sqlite3.connect

    class Tracked:
        def __init__(self, conn):
            self.conn = conn
            self.closed = False

        def close(self):
            self.closed = True
            self.conn.close()

        def __getattr__(self, name):
            return getattr(self.conn, name)

        def __enter__(self):
            return self.conn.__enter__()

        def __exit__(self, *a):
            return self.conn.__exit__(*a)

    def tracking(*a, **kw):
        t = Tracked(real_connect(*a, **kw))
        opened.append(t)
        return t

    monkeypatch.setattr(mi.sqlite3, "connect", tracking)
    mi.set_db_path(tmp_path / "idx.db")
    d = write_member(tmp_path, [msg(1, "2026-09-14T03:00:00Z", content="a")])
    await mi.get_member_index(tmp_path, d)  # miss: read + write
    await mi.get_member_index(tmp_path, d)  # hit: read
    assert len(opened) == 3 and all(t.closed for t in opened)


@pytest.mark.asyncio
async def test_media_own_text_is_its_caption(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    d = write_member(
        tmp_path,
        [
            msg(1, "2026-06-01T03:00:00Z", content="近くのテキスト"),
            # Own caption wins over the text 1 min away.
            msg(2, "2026-06-01T03:01:00Z", "picture", content="%%%ちゃんおやすみ🌙"),
            # Own promo caption -> promo photo, even with a normal text nearby.
            msg(
                3, "2026-06-01T03:02:00Z", "video", content="詳細はコチラ https://x.jp"
            ),
            # No own text -> paired with the nearest text.
            msg(4, "2026-07-01T03:00:00Z", "picture"),
            msg(5, "2026-07-01T03:01:00Z", content="ふつう"),
        ],
    )
    idx = await mi.get_member_index(tmp_path, d)
    f = facts_of(tmp_path, d)
    assert f[2].caption_id == 2 and f[4].caption_id == 5
    assert 3 in idx.promo_ids and f[3].photo_score is None and f[3].caption_id is None
    # Captions are her words: importance, nickname and greetings count them.
    caption = "%%%ちゃんおやすみ🌙"
    assert f[2].importance == len(caption) + 80
    assert idx.nickname_count == 1 and idx.first_nickname_id == 2
    assert idx.greeting_counts == {"oyasumi": 1}
    assert f[2].photo_score == 150 + 80  # caption + caption bonus word
    assert f[3].importance is None


@pytest.mark.asyncio
async def test_greeting_counts_are_multi_label(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    d = write_member(
        tmp_path,
        [
            msg(1, "2026-06-01T12:00:00Z", content="おやすみ、%%%大好きだよ"),
            msg(2, "2026-06-02T12:00:00Z", content="好きな食べ物はカレー"),
        ],
    )
    idx = await mi.get_member_index(tmp_path, d)
    assert idx.greeting_counts == {"oyasumi": 1, "daisuki": 1, "daisuki_you": 1}


@pytest.mark.asyncio
async def test_repeat_penalty_counts_sentences(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    rows = [
        msg(1, "2026-03-01T12:00:00Z", content="今日もお疲れさま！おやすみ"),
        msg(2, "2026-03-02T12:00:00Z", content="雨だった。おやすみ"),
        msg(3, "2026-03-03T12:00:00Z", content="ライブ楽しかった！おやすみ"),
        msg(4, "2026-03-04T12:00:00Z", content="今日もお疲れさま！"),
        msg(5, "2026-03-05T12:00:00Z", content="今日もお疲れさま"),
        # Same sentence in another year does not count toward 2026.
        msg(6, "2027-03-05T12:00:00Z", content="今日もお疲れさま"),
    ]
    d = write_member(tmp_path, rows)
    await mi.get_member_index(tmp_path, d)
    # Every message differs, but its sentences repeat >= 3 times in 2026.
    f = facts_of(tmp_path, d)
    assert f[1].importance == len("今日もお疲れさま！おやすみ") - 300
    assert f[5].importance == len("今日もお疲れさま") - 300
    assert f[6].importance == len("今日もお疲れさま")


def test_index_version_tracks_lexicon(monkeypatch):
    before = mi._lexicon_fingerprint()
    assert mi.INDEX_VERSION.endswith(before)
    monkeypatch.setattr(mi.lexicon, "EMOTION_WORDS", ("ありがとう",))
    assert mi._lexicon_fingerprint() != before


def _room(service_dir, group, member, msgs=None):
    d = service_dir / "messages" / group / member
    d.mkdir(parents=True)
    (d / "messages.json").write_text(
        json.dumps({"member": {}, "messages": msgs or []}, ensure_ascii=False),
        encoding="utf-8",
    )
    return d


def _hinata(tmp_path):
    svc = tmp_path / "日向坂46"
    solo = _room(svc, "34 空野 ひかり", "58 空野 ひかり")
    old_room = _room(svc, "40 雲井 つばさ", "64 雲井 つばさ")
    new_room = _room(svc, "94 雲井 つばさ", "64 雲井 つばさ")
    grad = _room(svc, "20 月丘 みのり", "22 月丘 みのり")
    communal = _room(svc, "43 日向坂46", "0 日向坂46")
    in_communal = _room(svc, "43 日向坂46", "22 月丘 みのり")
    event_a = _room(svc, "70 新参者 四期生", "120 森川 つむぎ")
    event_b = _room(svc, "70 新参者 四期生", "124 小鳥遊 真琴")
    (svc / "sync_metadata.json").write_text(
        json.dumps(
            {
                "server_groups": {
                    g: {"state": "closed"} for g in ("40", "20", "43", "70")
                }
            }
        ),
        encoding="utf-8",
    )
    (svc / "memories").mkdir()
    (svc / "memories" / "subscriptions.json").write_text(
        json.dumps(
            {
                "groups": {
                    "40": {"earliest_start": "2021-05-01"},
                    "94": {"earliest_start": "2024-01-10"},
                }
            }
        ),
        encoding="utf-8",
    )
    return svc, dict(
        solo=solo,
        old_room=old_room,
        new_room=new_room,
        grad=grad,
        communal=communal,
        in_communal=in_communal,
        event_a=event_a,
        event_b=event_b,
    )


@pytest.mark.asyncio
async def test_graduated_only_for_closed_solo_rooms(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    svc, r = _hinata(tmp_path)
    got = {k: await mi.get_member_index(svc, d) for k, d in r.items()}
    assert got["grad"].graduated is True and got["grad"].is_group_chat is False
    # Closed old room, but an open 1:1 room holds the same name.
    assert got["old_room"].graduated is False
    assert got["new_room"].graduated is False
    assert got["solo"].graduated is False
    # Closed communal / event rooms never mark anyone graduated.
    for k in ("communal", "in_communal", "event_a", "event_b"):
        assert got[k].is_group_chat is True and got[k].graduated is False, k
    assert got["communal"].group_id == "43" and got["event_a"].group_id == "70"


@pytest.mark.asyncio
async def test_list_members_merges_rooms_and_skips_communal(tmp_path):
    svc, _ = _hinata(tmp_path)
    members = await mi.list_members(svc)
    by_name = {m.name_norm: m for m in members}
    assert set(by_name) == {
        "空野ひかり",
        "雲井つばさ",
        "月丘みのり",
    }  # no 日向坂46 / 4期生
    kumoi = by_name["雲井つばさ"]
    assert kumoi.member_dirs == (
        "messages/40 雲井 つばさ/64 雲井 つばさ",
        "messages/94 雲井 つばさ/64 雲井 つばさ",
    )
    assert kumoi.group_ids == ("40", "94") and kumoi.member_ids == ("64", "64")
    assert kumoi.subscription_start == "2021-05-01"  # earliest across rooms
    assert kumoi.graduated is False and kumoi.name == "雲井 つばさ"
    mino = by_name["月丘みのり"]
    assert mino.graduated is True
    assert mino.member_dirs == ("messages/20 月丘 みのり/22 月丘 みのり",)


@pytest.mark.asyncio
async def test_list_members_empty_service(tmp_path):
    assert await mi.list_members(tmp_path) == []


@pytest.mark.asyncio
async def test_list_members_checked_says_whether_the_room_listing_was_whole(
    tmp_path, monkeypatch
):
    svc, _ = _hinata(tmp_path / "out")
    members, whole = await mi.list_members_checked(svc)
    assert whole is True and len(members) == 3
    # the archive away (an unplugged drive: no folder above it exists):
    # empty, and not whole
    with unplugged(svc.parent), capture_logs() as logs:
        assert await mi.list_members_checked(svc) == ([], False)
    (ev,) = [e for e in logs if e["event"] == "memory_members_listed"]
    assert ev["whole"] is False
    # a listing that failed part way: what it read, and not whole
    real = mi._scan_rooms

    def partial(service_data_dir, *, fresh=True):
        rooms, _ = real(service_data_dir, fresh=fresh)
        return rooms[:1], "failed"

    monkeypatch.setattr(mi, "_scan_rooms", partial)
    with capture_logs() as logs:
        members, whole = await mi.list_members_checked(svc)
    assert whole is False and len(members) == 1
    reasons = [e["reason"] for e in logs if e["event"] == "memory_members_listed"]
    assert reasons and set(reasons) == {"scan_failed"}


@pytest.mark.asyncio
async def test_a_missing_folder_with_unreadable_stored_rows_is_not_whole(
    tmp_path, monkeypatch
):
    """The stored rows could not be read, so nothing says the service never
    had rooms: an archive that is away is then away, not empty."""
    mi.set_db_path(tmp_path / "idx.db")
    svc, _ = _hinata(tmp_path / "out")
    monkeypatch.setattr(mi, "_stored_welcome_dates", lambda *a, **kw: None)
    with unplugged(svc.parent), capture_logs() as logs:
        assert await mi.list_members_checked(svc) == ([], False)
    (ev,) = [e for e in logs if e["event"] == "memory_members_listed"]
    assert (ev["whole"], ev["reason"]) == (False, "messages_away")


@pytest.mark.asyncio
async def test_a_listing_read_again_after_it_settled_is_whole_only_if_both_were(
    tmp_path, monkeypatch
):
    svc, _ = _hinata(tmp_path)  # a fresh index: the listing settles, then reads again
    real = mi._scan_rooms

    def again_fails(service_data_dir, *, fresh=True):
        rooms, scan = real(service_data_dir, fresh=fresh)
        return rooms, scan if fresh else "failed"

    monkeypatch.setattr(mi, "_scan_rooms", again_fails)
    with capture_logs() as logs:
        members, whole = await mi.list_members_checked(svc)
    assert any(e["event"] == "memory_members_settled" for e in logs)
    assert whole is False and len(members) == 3


@pytest.mark.asyncio
async def test_build_all_prunes_removed_rooms(tmp_path):
    import shutil
    import sqlite3

    mi.set_db_path(tmp_path / "idx.db")
    svc, rooms = _hinata(tmp_path)
    for d in rooms.values():
        (d / "messages.json").write_text(
            json.dumps({"messages": [msg(1, "2026-09-14T03:00:00Z", content="a")]}),
            encoding="utf-8",
        )
    assert await mi.build_all(svc) == len(rooms)
    shutil.rmtree(rooms["grad"])

    def counts():
        with sqlite3.connect(tmp_path / "idx.db") as c:
            return (
                c.execute("SELECT COUNT(*) FROM member_index").fetchone()[0],
                c.execute("SELECT COUNT(*) FROM message_facts").fetchone()[0],
            )

    assert counts() == (len(rooms), len(rooms))
    await mi.build_all(svc)
    assert counts() == (len(rooms) - 1, len(rooms) - 1)


@pytest.mark.asyncio
async def test_build_all_does_not_prune_when_messages_dir_missing(tmp_path):
    import shutil

    mi.set_db_path(tmp_path / "idx.db")
    d = write_member(tmp_path, [msg(1, "2026-09-14T03:00:00Z", content="a")])
    await mi.build_all(tmp_path)
    moved = tmp_path / "moved"
    shutil.move(str(tmp_path / "messages"), moved)
    await mi.build_all(tmp_path)  # drive "unplugged"
    shutil.move(str(moved), tmp_path / "messages")
    assert await mi.build_all(tmp_path) == 0  # cache row survived
    assert d.exists()


@pytest.mark.asyncio
async def test_build_all_stops_on_shutdown(tmp_path):
    from structlog.testing import capture_logs

    from backend.services import shutdown_state

    mi.set_db_path(tmp_path / "idx.db")
    svc, _ = _hinata(tmp_path)
    shutdown_state.begin_shutdown()
    try:
        with capture_logs() as logs:
            assert await mi.build_all(svc) == 0
    finally:
        shutdown_state.reset_for_tests()
    (ev,) = [e for e in logs if e["event"] == "memory_index_build_all_stopped"]
    assert ev["reason"] == "shutdown" and ev["remaining"] == 8


@pytest.mark.asyncio
async def test_build_all_logs_birthday_match(tmp_path):
    from structlog.testing import capture_logs

    mi.set_db_path(tmp_path / "idx.db")
    svc, _ = _hinata(tmp_path)
    (svc / "memories" / "member_profiles.json").write_text(
        json.dumps({"birthdays": {"空野ひかり": "2002-09-10"}}, ensure_ascii=False),
        encoding="utf-8",
    )
    with capture_logs() as logs:
        await mi.build_all(svc)
    (ev,) = [e for e in logs if e["event"] == "memory_index_birthdays"]
    assert ev["matched"] == 1 and ev["members"] == 3  # 1:1 people only
    assert "空野" not in str(logs)


@pytest.mark.asyncio
async def test_get_member_index_single_flight(tmp_path, monkeypatch):
    import asyncio

    mi.set_db_path(tmp_path / "idx.db")
    d = write_member(tmp_path, [msg(1, "2026-09-14T03:00:00Z", content="a")])
    builds = 0
    real = mi._build

    def counting(*a, **kw):
        nonlocal builds
        builds += 1
        return real(*a, **kw)

    monkeypatch.setattr(mi, "_build", counting)
    results = await asyncio.gather(
        *(mi.get_member_index(tmp_path, d) for _ in range(5))
    )
    assert builds == 1 and len({r.data_hash for r in results}) == 1


@pytest.mark.asyncio
async def test_single_member_reads_reuse_recent_room_scan(tmp_path, monkeypatch):
    mi.set_db_path(tmp_path / "idx.db")
    d = write_member(tmp_path, [msg(1, "2026-09-14T03:00:00Z", content="a")])
    scans = []
    real = mi._scan_rooms

    def counting(sdir, *, fresh=True):
        scans.append(fresh)
        return real(sdir, fresh=fresh)

    monkeypatch.setattr(mi, "_scan_rooms", counting)
    mi._rooms_cache.clear()
    await mi.get_member_index(tmp_path, d)
    await mi.get_member_index(tmp_path, d)
    assert scans == [False, False] and str(tmp_path) in mi._rooms_cache
    await mi.build_all(tmp_path)
    assert scans[-1] is True  # build_all never trusts the cached scan
    # Expired entries are rescanned.
    mi._rooms_cache[str(tmp_path)] = (0.0, ())
    idx = await mi.get_member_index(tmp_path, d)
    assert idx.member_id == "58"


@pytest.mark.asyncio
async def test_official_account_folder_does_not_make_room_a_group(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    svc = tmp_path / "櫻坂46"
    own = _room(svc, "79 花園 美紀", "134 花園 美紀")
    official = _room(svc, "79 花園 美紀", "33 櫻坂46")
    a = await mi.get_member_index(svc, own)
    b = await mi.get_member_index(svc, official)
    assert a.is_group_chat is False and a.member_id == "134"
    assert b.is_group_chat is True  # official account, never a member
    (m,) = await mi.list_members(svc)
    assert m.name_norm == "花園美紀"
    assert m.member_dirs == ("messages/79 花園 美紀/134 花園 美紀",)


def test_real_group_room_still_counts_members(tmp_path):
    svc = tmp_path / "日向坂46"
    _room(svc, "70 新参者 四期生", "120 森川 つむぎ")
    _room(svc, "70 新参者 四期生", "124 小鳥遊 真琴")
    _room(svc, "70 新参者 四期生", "43 日向坂46")  # official: not counted
    inputs = mi._load_inputs(svc)
    assert inputs.room_sizes == {"70": 2}


@pytest.mark.asyncio
async def test_old_secondary_indexes_are_dropped(tmp_path):
    import sqlite3

    db = tmp_path / "idx.db"
    mi.set_db_path(db)
    with sqlite3.connect(db) as c:
        c.executescript(mi._SCHEMA)
        c.execute(
            "CREATE INDEX message_facts_by_date ON message_facts(service_dir, jst_date)"
        )
        c.execute(
            "CREATE INDEX message_facts_by_type ON message_facts(service_dir, type)"
        )
    mi._connect().close()
    with sqlite3.connect(db) as c:
        names = {r[0] for r in c.execute("SELECT name FROM sqlite_master")}
    assert not names & {"message_facts_by_date", "message_facts_by_type"}


@pytest.mark.asyncio
async def test_failed_cache_write_marks_index_stale(tmp_path, monkeypatch):
    mi.set_db_path(tmp_path / "idx.db")
    d = write_member(tmp_path, [msg(1, "2026-09-14T03:00:00Z", content="a")])
    monkeypatch.setattr(mi, "_cache_put", lambda *a, **k: False)
    idx = await mi.get_member_index(tmp_path, d)
    assert idx.cache_stale is True and idx.data_hash
    assert "cache_stale" not in idx.to_json()


def _rewrite(d, msgs):
    (d / "messages.json").write_text(
        json.dumps(
            {"member": {"id": "58", "name": "空野 ひかり"}, "messages": msgs},
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )


@pytest.mark.asyncio
async def test_reads_serve_stored_row_while_sync_writes(tmp_path, monkeypatch):
    """D18: each sync write changes the hash; reads in that window must not
    rebuild the room every time. build_all after the sync rebuilds it once."""
    mi.set_db_path(tmp_path / "idx.db")
    d = write_member(tmp_path, [msg(1, "2026-09-14T03:00:00Z", content="a")])
    first = await mi.get_member_index(tmp_path, d)
    builds = 0
    real = mi._build

    def counting(*a, **kw):
        nonlocal builds
        builds += 1
        return real(*a, **kw)

    monkeypatch.setattr(mi, "_build", counting)
    from structlog.testing import capture_logs

    with mi.sync_writing(tmp_path), capture_logs() as logs:
        for n in range(2, 5):  # three sync writes, a read after each
            _rewrite(
                d,
                [msg(i, f"2026-09-{13 + i}T03:00:00Z", content="b") for i in range(n)],
            )
            served = await mi.get_member_index(tmp_path, d)
            assert served.data_hash == first.data_hash
        assert builds == 0
        assert [
            e["reason"] for e in logs if e["event"] == "memory_index_stale_served"
        ] == ["sync_writing"] * 3
        assert await mi.build_all(tmp_path) == 1  # build_all never serves stale
    assert builds == 1 and not mi.is_sync_writing(tmp_path)
    fresh = await mi.get_member_index(tmp_path, d)
    assert fresh.data_hash != first.data_hash and builds == 1


@pytest.mark.asyncio
async def test_room_without_row_is_built_even_while_sync_writes(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    d = write_member(tmp_path, [msg(1, "2026-09-14T03:00:00Z", content="a")])
    with mi.sync_writing(tmp_path):
        idx = await mi.get_member_index(tmp_path, d)
    assert sum(idx.hour_hist) == 1


@pytest.mark.asyncio
async def test_stale_rows_only_served_for_the_written_service(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    d = write_member(tmp_path, [msg(1, "2026-09-14T03:00:00Z", content="a")])
    first = await mi.get_member_index(tmp_path, d)
    _rewrite(d, [msg(1, "2026-09-14T03:00:00Z"), msg(2, "2026-09-15T03:00:00Z")])
    with mi.sync_writing(tmp_path / "other"):
        again = await mi.get_member_index(tmp_path, d)
    assert again.data_hash != first.data_hash


def test_sync_writing_nests():
    from pathlib import Path

    p = Path("svc")
    with mi.sync_writing(p):
        with mi.sync_writing(p):
            pass
        assert mi.is_sync_writing(p)
    assert not mi.is_sync_writing(p)


def test_fact_reads_take_the_process_wide_row_lock(tmp_path):
    """D4: concurrent row reads in worker threads hit CPython's GIL convoy
    (sqlite3 drops the GIL per row); they must run one at a time."""
    import asyncio
    import threading

    from backend.services.memories import facts as mf

    mi.set_db_path(tmp_path / "idx.db")
    d = write_member(tmp_path, [msg(1, "2026-09-14T03:00:00Z", content="a")])
    asyncio.run(mi.get_member_index(tmp_path, d))
    done = threading.Event()

    def read():
        mf.facts_in_range(tmp_path, d)
        done.set()

    with mi.row_reads():
        t = threading.Thread(target=read)
        t.start()
        assert not done.wait(0.2)  # blocked behind the held lock
    t.join(5)
    assert done.is_set()


# --- M4: media rows for the thumbnail pre-generation worker ------------------------------


def _media_msg(i, ts, type_, media_file, fav=False):
    m = msg(i, ts, type_)
    m["media_file"] = media_file
    m["is_favorite"] = fav
    return m


@pytest.mark.asyncio
async def test_media_rows_are_media_with_files_starred_then_newest(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    d = write_member(
        tmp_path,
        [
            _media_msg(1, "2026-09-14T03:00:00Z", "picture", "a\\picture\\1.jpg"),
            _media_msg(2, "2026-09-15T03:00:00Z", "video", "a/video/2.mp4"),
            _media_msg(3, "2026-09-13T03:00:00Z", "picture", "a/picture/3.jpg", True),
            msg(4, "2026-09-16T03:00:00Z", "picture"),  # no media file
            _media_msg(5, "2026-09-17T03:00:00Z", "voice", "a/voice/5.m4a"),
        ],
    )
    await mi.get_member_index(tmp_path, d)
    rows = mi.media_rows(tmp_path)
    assert [(r.media_file, r.type, r.favorited) for r in rows] == [
        ("a/picture/3.jpg", "picture", True),
        ("a/video/2.mp4", "video", False),
        ("a\\picture\\1.jpg", "picture", False),
    ]
    assert rows[0].member_dir == "messages/34 空野 ひかり/58 空野 ひかり"
    assert rows[1].ts_utc.startswith("2026-09-15")
    assert mi.media_rows(tmp_path / "other") == []


def test_media_rows_never_raise(tmp_path, monkeypatch):
    import sqlite3

    from structlog.testing import capture_logs

    def boom():
        raise sqlite3.OperationalError("locked")

    monkeypatch.setattr(mi, "_connect", boom)
    with capture_logs() as logs:
        assert mi.media_rows(tmp_path) == []
    assert logs[-1] == {
        "event": "memory_index_media_rows_failed",
        "error_type": "OperationalError",
        "log_level": "warning",
    }


def test_any_refresh_pending(tmp_path):
    assert mi.any_refresh_pending() is False
    with mi.sync_writing(tmp_path):
        assert mi.any_refresh_pending() is True
    mi.begin_refresh(tmp_path)
    assert mi.any_refresh_pending() is True
    mi.end_refresh(tmp_path)
    assert mi.any_refresh_pending() is False


# --- data_hashes: one cheap freshness check per request (D-M3) ------------------------


def _second_room(root, msgs):
    d = root / "messages" / "35 海辺 しずく" / "60 海辺 しずく"
    d.mkdir(parents=True)
    (d / "messages.json").write_text(
        json.dumps({"member": {}, "messages": msgs}, ensure_ascii=False),
        encoding="utf-8",
    )
    return d


@pytest.mark.asyncio
async def test_data_hashes_equal_the_member_index_hashes_with_one_check(
    tmp_path, monkeypatch
):
    from structlog.testing import capture_logs

    mi.set_db_path(tmp_path / "idx.db")
    a = write_member(tmp_path, [msg(1, "2026-09-14T03:00:00Z", "picture")])
    b = _second_room(tmp_path, [msg(2, "2026-09-15T03:00:00Z", "picture")])
    await mi.build_all(tmp_path)
    expected = [
        (await mi.get_member_index(tmp_path, a)).data_hash,
        (await mi.get_member_index(tmp_path, b)).data_hash,
    ]
    payload_reads: list[int] = []
    real = mi._cache_get

    def counting(*args, **kwargs):
        payload_reads.append(1)
        return real(*args, **kwargs)

    monkeypatch.setattr(mi, "_cache_get", counting)
    with capture_logs() as logs:
        got = await mi.data_hashes(tmp_path, [a, b])
    assert got == expected
    assert payload_reads == []  # a warm hit reads no index payload
    assert [e for e in logs if e["event"] == "memory_index_hit"] == []
    (summary,) = [e for e in logs if e["event"] == "memory_index_hashes"]
    assert (summary["rooms"], summary["fresh"], summary["fallback"]) == (2, 2, 0)


@pytest.mark.asyncio
async def test_data_hashes_see_new_data_and_build_unbuilt_rooms(tmp_path):
    from structlog.testing import capture_logs

    mi.set_db_path(tmp_path / "idx.db")
    a = write_member(tmp_path, [msg(1, "2026-09-14T03:00:00Z", "picture")])
    (first,) = await mi.data_hashes(tmp_path, [a])  # never built: built now
    assert first == (await mi.get_member_index(tmp_path, a)).data_hash
    path = a / "messages.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    data["messages"].append(msg(2, "2026-09-16T03:00:00Z", "picture"))
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    with capture_logs() as logs:
        (second,) = await mi.data_hashes(tmp_path, [a])  # a sync wrote it
    assert second != first
    assert second == (await mi.get_member_index(tmp_path, a)).data_hash
    assert 2 in facts_of(tmp_path, a)  # rebuilt: the new photo is indexed
    (summary,) = [e for e in logs if e["event"] == "memory_index_hashes"]
    assert (summary["fresh"], summary["fallback"]) == (0, 1)


@pytest.mark.asyncio
async def test_data_hashes_serve_the_stored_row_while_a_sync_writes(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    a = write_member(tmp_path, [msg(1, "2026-09-14T03:00:00Z", "picture")])
    (stored,) = await mi.data_hashes(tmp_path, [a])
    path = a / "messages.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    data["messages"].append(msg(2, "2026-09-16T03:00:00Z", "picture"))
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    with mi.sync_writing(tmp_path):
        assert await mi.data_hashes(tmp_path, [a]) == [stored]  # as get_member_index
    assert await mi.data_hashes(tmp_path, [a]) != [stored]


@pytest.mark.asyncio
async def test_data_hashes_fall_back_per_room_on_errors(tmp_path, monkeypatch):
    from structlog.testing import capture_logs

    mi.set_db_path(tmp_path / "idx.db")
    a = write_member(tmp_path, [msg(1, "2026-09-14T03:00:00Z", "picture")])
    gone = tmp_path / "messages" / "36 文字" / "61 文字"  # no messages.json
    await mi.build_all(tmp_path)
    expected = (await mi.get_member_index(tmp_path, a)).data_hash
    assert await mi.data_hashes(tmp_path, []) == []

    def broken():
        raise mi.sqlite3.OperationalError("locked")

    monkeypatch.setattr(mi, "_connect", broken)
    with capture_logs() as logs:
        fresh = mi._fresh_hashes_sync(tmp_path, [a, gone])
    assert fresh == [None, None]
    (failed,) = [e for e in logs if e["event"] == "memory_index_hashes_failed"]
    assert failed["error_type"] == "OperationalError"
    monkeypatch.undo()
    mi.set_db_path(tmp_path / "idx.db")
    assert mi._fresh_hashes_sync(tmp_path, [a, gone]) == [expected, None]


def test_an_unexpected_room_error_falls_back_instead_of_failing(tmp_path, monkeypatch):
    """Review M5: _get_sync caught every per-room error; the batched check must too."""
    from structlog.testing import capture_logs

    mi.set_db_path(tmp_path / "idx.db")
    a = write_member(tmp_path, [msg(1, "2026-09-14T03:00:00Z", "picture")])
    b = _second_room(tmp_path, [msg(2, "2026-09-15T03:00:00Z", "picture")])
    import asyncio

    asyncio.run(mi.build_all(tmp_path))
    good = mi._fresh_hashes_sync(tmp_path, [a, b])
    real = mi._identity

    def flaky(sdir, d, inputs):
        if d == a:
            raise RuntimeError("unexpected")
        return real(sdir, d, inputs)

    monkeypatch.setattr(mi, "_identity", flaky)
    with capture_logs() as logs:
        assert mi._fresh_hashes_sync(tmp_path, [a, b]) == [None, good[1]]
    (failed,) = [e for e in logs if e["event"] == "memory_index_hashes_failed"]
    assert (failed["error_type"], failed["scope"]) == ("RuntimeError", "room")

    def broken_inputs(*a, **k):
        raise RuntimeError("inputs")

    monkeypatch.setattr(mi, "_load_inputs", broken_inputs)
    with capture_logs() as logs:
        assert mi._fresh_hashes_sync(tmp_path, [a, b]) == [None, None]
    assert [e["scope"] for e in logs if e["event"] == "memory_index_hashes_failed"] == [
        "inputs"
    ]


@pytest.mark.asyncio
async def test_a_group_folder_gone_mid_scan_of_a_fresh_index_is_not_whole(
    tmp_path, monkeypatch
):
    """Only the absence of ``messages/`` itself is "missing": a group folder
    that vanishes during the scan is a failed scan, even with no stored row."""
    mi.set_db_path(tmp_path / "idx.db")
    svc, _ = _hinata(tmp_path)
    root = svc / "messages"
    real = mi.os.scandir

    def group_gone(path):
        if Path(path) != root:
            raise FileNotFoundError(path)
        return real(path)

    monkeypatch.setattr(mi.os, "scandir", group_gone)
    with capture_logs() as logs:
        members, whole = await mi.list_members_checked(svc)
    assert (members, whole) == ([], False)
    (ev,) = [e for e in logs if e["event"] == "memory_members_listed"]
    assert ev["reason"] == "scan_failed"
    assert not [e for e in logs if e["event"] == "memory_index_no_messages_dir"]
    assert [e["error_type"] for e in logs if e["event"] == "memory_index_scan_failed"]


@pytest.mark.asyncio
async def test_a_skipped_prune_says_which_scan_state_skipped_it(tmp_path, monkeypatch):
    """``scan_failed`` means the same on every line: another error than a
    missing ``messages`` folder, which has its own code."""
    mi.set_db_path(tmp_path / "idx.db")
    svc, _ = _hinata(tmp_path)
    await mi.build_all(svc)
    (svc / "messages").rename(svc / "messages.away")
    with capture_logs() as logs:
        await mi.build_all(svc)
    (svc / "messages.away").rename(svc / "messages")
    real = mi.os.scandir
    root = svc / "messages"

    def group_gone(path):
        if Path(path) != root:
            raise PermissionError(path)
        return real(path)

    monkeypatch.setattr(mi.os, "scandir", group_gone)
    with capture_logs() as failed_logs:
        await mi.build_all(svc)
    skipped = [
        e["reason"]
        for e in (*logs, *failed_logs)
        if e["event"] == "memory_index_prune_skipped"
    ]
    assert skipped == ["no_messages_dir", "scan_failed"]


@pytest.mark.asyncio
async def test_an_empty_service_lists_at_debug_and_an_away_one_at_info(
    tmp_path, monkeypatch
):
    """Nothing archived is the healthy steady state of an unused service: its
    two lines are debug. A folder away or a failed scan keeps its level."""
    mi.set_db_path(tmp_path / "idx.db")
    empty = tmp_path / "empty"
    empty.mkdir()
    with capture_logs() as logs:
        assert await mi.list_members_checked(empty) == ([], True)
    levels = {
        e["event"]: e["log_level"]
        for e in logs
        if e["event"] in ("memory_index_no_messages_dir", "memory_members_listed")
    }
    assert levels == {
        "memory_index_no_messages_dir": "debug",
        "memory_members_listed": "debug",
    }
    svc, _ = _hinata(tmp_path / "out")
    await mi.build_all(svc)
    with unplugged(svc.parent), capture_logs() as logs:
        await mi.list_members_checked(svc)
    (away,) = [e for e in logs if e["event"] == "memory_members_listed"]
    assert (away["reason"], away["log_level"]) == ("messages_away", "info")
    real = mi._scan_rooms
    monkeypatch.setattr(
        mi, "_scan_rooms", lambda d, *, fresh=True: (real(d, fresh=fresh)[0], "failed")
    )
    with capture_logs() as logs:
        await mi.list_members_checked(svc)
    (failed,) = [e for e in logs if e["event"] == "memory_members_listed"]
    assert (failed["reason"], failed["log_level"]) == ("scan_failed", "info")


def test_a_gap_room_whose_file_cannot_be_hashed_leaves_a_breadcrumb(
    tmp_path, monkeypatch
):
    """A room with no stored row and no welcome date is no gap when its file
    cannot be stat'ed (the build would fail the same way): that skip is
    logged with its code and count."""
    mi.set_db_path(tmp_path / "idx.db")
    svc, _ = _hinata(tmp_path / "out")
    real = mi._data_hash

    def unreadable(path, ident):
        if ident.member_dir.endswith("58 空野 ひかり"):
            raise PermissionError(13, "denied")
        return real(path, ident)

    monkeypatch.setattr(mi, "_data_hash", unreadable)
    with capture_logs() as logs:
        _, gaps, whole = mi._list_members_with_gaps(svc)
    assert whole is True
    assert not [g for g in gaps if g.member_dir.name == "58 空野 ひかり"]
    (skip,) = [e for e in logs if e["event"] == "memory_members_gap_skipped"]
    assert (skip["reason"], skip["rooms"], skip["error_type"], skip["log_level"]) == (
        "file_unreadable",
        1,
        "PermissionError",
        "debug",
    )
