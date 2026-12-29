"""An archive that is away against one that is gone (``index`` listing rules).

From ``messages/`` the check walks up to the nearest folder that exists.
Away: no folder above it exists at all (an unplugged drive: ``D:\\`` is not
there; faked on Linux by ``memories_archive.unplug``), or one on the way up
raises an ``OSError`` other than "not found". The listing is not whole for as
long as that lasts, when the index holds rows of the service.
Gone: the nearest existing folder can be listed and the path below it
(``messages/``, the service folder or the output root itself) is simply not
there. The listing is whole and empty: the empty state, never "cannot be
read" for good.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

import pytest
from structlog.testing import capture_logs

from backend.services.memories import index as mi
from backend.tests.memories_archive import unplug, unplugged


def _room(svc: Path, group: str, member: str) -> Path:
    d = svc / "messages" / group / member
    d.mkdir(parents=True)
    (d / "messages.json").write_text(
        json.dumps({"member": {}, "messages": []}, ensure_ascii=False),
        encoding="utf-8",
    )
    return d


@pytest.fixture
def archive(tmp_path):
    """``<tmp>/out/日向坂46`` with two 1:1 rooms; the index outside ``out``."""
    mi.set_db_path(tmp_path / "idx.db")
    svc = tmp_path / "out" / "日向坂46"
    _room(svc, "34 空野 ひかり", "58 空野 ひかり")
    _room(svc, "40 海辺 しずく", "64 海辺 しずく")
    return svc


async def _indexed(svc: Path) -> None:
    """Store a row for every room (the index knows they were there)."""
    await mi.build_all(svc)


def _listed(logs):
    return [e for e in logs if e["event"] == "memory_members_listed"]


@pytest.mark.asyncio
async def test_a_deleted_output_root_with_rows_is_gone(archive):
    """The output folder itself deleted or moved: the folder above it can be
    listed, so the archive left the disk (whole, empty), not away for good."""
    await _indexed(archive)
    root = archive.parent
    root.rename(root.with_name("out.old"))
    with capture_logs() as logs:
        assert await mi.list_members_checked(archive) == ([], True)
    (ev,) = _listed(logs)
    assert (ev["whole"], ev["reason"], ev["log_level"]) == (
        True,
        "messages_gone",
        "info",
    )
    assert await mi.archive_unlisted(archive) is None


@pytest.mark.asyncio
async def test_a_deleted_output_root_and_its_parent_are_gone(archive):
    """The walk goes past every missing level to the nearest existing one."""
    await _indexed(archive)
    top = archive.parent.parent / "deep"
    top.mkdir()
    deep = top / "er" / "out" / "日向坂46"
    archive.parent.rename(top / "out.elsewhere")
    assert await mi.list_members_checked(deep) == ([], True)
    top.rename(top.with_name("deep.old"))
    assert mi._scan_rooms(deep)[1] == mi._SCAN_GONE


@pytest.mark.asyncio
async def test_an_unplugged_drive_with_rows_is_away_and_not_whole(archive):
    """No folder above ``messages/`` exists at all: away, not whole."""
    await _indexed(archive)
    with unplugged(archive.parent), capture_logs() as logs:
        assert await mi.list_members_checked(archive) == ([], False)
        assert await mi.archive_unlisted(archive) == "messages_away"
    (ev,) = _listed(logs)
    assert (ev["whole"], ev["reason"], ev["log_level"]) == (
        False,
        "messages_away",
        "info",
    )


@pytest.mark.asyncio
async def test_an_unplugged_drive_stays_away(archive):
    """For as long as it lasts: no time limit."""
    await _indexed(archive)
    with unplugged(archive.parent):
        for _ in range(3):
            assert await mi.list_members_checked(archive) == ([], False)


@pytest.mark.asyncio
async def test_an_unplugged_drive_with_nothing_indexed_is_no_archive(archive):
    with unplugged(archive.parent), capture_logs() as logs:
        assert await mi.list_members_checked(archive) == ([], True)
    (ev,) = _listed(logs)
    assert ev["reason"] == "no_archive"


@pytest.mark.asyncio
async def test_messages_gone_with_rows_is_a_whole_empty_listing(archive):
    await _indexed(archive)
    (archive / "messages").rename(archive / "messages.old")
    with capture_logs() as logs:
        assert await mi.list_members_checked(archive) == ([], True)
    (ev,) = _listed(logs)
    assert (ev["whole"], ev["reason"], ev["log_level"]) == (
        True,
        "messages_gone",
        "info",
    )


@pytest.mark.asyncio
async def test_a_service_folder_gone_under_a_listable_root_is_gone(archive):
    await _indexed(archive)
    archive.rename(archive.with_name("日向坂46.old"))
    with capture_logs() as logs:
        assert await mi.list_members_checked(archive) == ([], True)
    (ev,) = _listed(logs)
    assert (ev["whole"], ev["reason"]) == (True, "messages_gone")


@pytest.mark.asyncio
async def test_messages_gone_without_rows_is_no_archive(archive):
    (archive / "messages").rename(archive / "messages.old")
    with capture_logs() as logs:
        assert await mi.list_members_checked(archive) == ([], True)
    (ev,) = _listed(logs)
    assert (ev["whole"], ev["reason"], ev["log_level"]) == (
        True,
        "no_archive",
        "debug",
    )


@pytest.mark.asyncio
async def test_messages_gone_with_unreadable_rows_is_still_gone(archive, monkeypatch):
    """The disk says the folder is not there; the index is not needed for it."""
    (archive / "messages").rename(archive / "messages.old")
    monkeypatch.setattr(mi, "_stored_welcome_dates", lambda *a, **kw: None)
    with capture_logs() as logs:
        assert await mi.list_members_checked(archive) == ([], True)
    (ev,) = _listed(logs)
    assert ev["reason"] == "messages_gone"


@pytest.mark.asyncio
async def test_messages_gone_is_logged_at_info_once_per_change_of_state(archive):
    await _indexed(archive)
    (archive / "messages").rename(archive / "messages.old")
    with capture_logs() as logs:
        for _ in range(3):
            await mi.list_members_checked(archive)
    levels = [(e["reason"], e["log_level"]) for e in _listed(logs)]
    assert levels == [
        ("messages_gone", "info"),
        ("messages_gone", "debug"),
        ("messages_gone", "debug"),
    ]
    # back, then gone again: a new change of state, a new info line
    (archive / "messages.old").rename(archive / "messages")
    await mi.list_members_checked(archive)
    (archive / "messages").rename(archive / "messages.old")
    with capture_logs() as logs:
        await mi.list_members_checked(archive)
    assert [(e["reason"], e["log_level"]) for e in _listed(logs)] == [
        ("messages_gone", "info")
    ]


@pytest.mark.parametrize("where", ["service", "root", "above"])
@pytest.mark.asyncio
async def test_another_os_error_on_the_way_up_is_away(archive, monkeypatch, where):
    """``messages/`` not found, and the nearest folder above it that is not
    "not found" raises another ``OSError`` (a share that cannot be reached):
    away, not gone."""
    await _indexed(archive)
    (archive / "messages").rename(archive / "messages.old")
    if where in ("root", "above"):
        archive.rename(archive.with_name("日向坂46.old"))
    if where == "above":
        archive.parent.rename(archive.parent.with_name("out.old"))
    blocked = {
        "service": archive,
        "root": archive.parent,
        "above": archive.parent.parent,
    }[where]
    real = mi.os.scandir

    def unreachable(path):
        if Path(path) == blocked:
            raise PermissionError(path)
        return real(path)

    monkeypatch.setattr(mi.os, "scandir", unreachable)
    with capture_logs() as logs:
        assert await mi.list_members_checked(archive) == ([], False)
    (ev,) = _listed(logs)
    assert ev["reason"] == "messages_away"


@pytest.mark.asyncio
async def test_the_listing_recovers_when_the_folder_comes_back(archive, monkeypatch):
    await _indexed(archive)
    (archive / "messages").rename(archive / "messages.old")
    assert await mi.list_members_checked(archive) == ([], True)
    (archive / "messages.old").rename(archive / "messages")
    members, whole = await mi.list_members_checked(archive)
    assert whole is True and len(members) == 2
    # and from away
    plug_in = unplug(archive.parent, monkeypatch)
    assert await mi.list_members_checked(archive) == ([], False)
    plug_in()
    members, whole = await mi.list_members_checked(archive)
    assert whole is True and len(members) == 2


@pytest.mark.asyncio
async def test_a_gone_archive_keeps_its_rows(archive):
    """No prune on a gone folder: the pages need no rebuild when it is back."""
    import sqlite3

    await _indexed(archive)
    (archive / "messages").rename(archive / "messages.old")
    with capture_logs() as logs:
        await mi.build_all(archive)
    (skipped,) = [e for e in logs if e["event"] == "memory_index_prune_skipped"]
    assert skipped["reason"] == "no_messages_dir"
    with sqlite3.connect(mi._path()) as c:
        assert c.execute("SELECT COUNT(*) FROM member_index").fetchone()[0] == 2
    (archive / "messages.old").rename(archive / "messages")
    assert await mi.build_all(archive) == 0  # nothing to rebuild


@pytest.mark.parametrize("missing", [1, 2, 3])
def test_the_check_opens_each_folder_up_to_the_nearest_one_once(
    archive, monkeypatch, missing
):
    """Deciding gone or away opens folders only, each once, from ``messages/``
    up to the nearest one that exists: no entry read, no second scan."""
    levels = [archive / "messages", archive, archive.parent]
    for level in levels[:missing]:
        level.rename(level.with_name(level.name + ".old"))
    opened: list[str] = []
    real = mi.os.scandir

    def counting(path):
        opened.append(os.fspath(path))
        return real(path)

    monkeypatch.setattr(mi.os, "scandir", counting)
    _, scan = mi._scan_rooms(archive)
    assert scan == mi._SCAN_GONE
    assert (
        opened
        == [os.fspath(p) for p in [*levels, archive.parent.parent]][: missing + 1]
    )


def test_a_healthy_archive_makes_no_check(archive, monkeypatch):
    """Nothing new on the healthy path: the check never runs."""
    calls: list[Path] = []
    real = mi._listable
    monkeypatch.setattr(mi, "_listable", lambda p: calls.append(p) or real(p))
    assert mi._scan_rooms(archive)[1] == mi._SCAN_OK
    assert calls == []


# --- a room folder whose messages.json is missing at listing time ---------------------


@pytest.mark.asyncio
async def test_a_room_folder_without_its_file_is_listed_while_the_index_holds_it(
    archive,
):
    """Her folder is there and the index holds her rows: a room that cannot
    be read just now, not "not a room" (which lists one short)."""
    await _indexed(archive)
    room = archive / "messages" / "40 海辺 しずく" / "64 海辺 しずく"
    (room / "messages.json").rename(room / "messages.json.tmp")
    with capture_logs() as logs:
        members, whole = await mi.list_members_checked(archive)
    assert whole is True
    assert sorted(m.name_norm for m in members) == ["海辺しずく", "空野ひかり"]
    (kept,) = [e for e in logs if e["event"] == "memory_index_bare_rooms"]
    assert kept["rooms"] == 1
    idx = await mi.get_member_index(archive, room)
    assert idx.out_of_reach is True and idx.data_hash == ""


@pytest.mark.asyncio
async def test_a_room_folder_without_its_file_or_rows_is_left_out(archive):
    """No stored row: a folder a sync has not filled yet, as before."""
    room = archive / "messages" / "50 森川 つむぎ" / "70 森川 つむぎ"
    room.mkdir(parents=True)
    members, whole = await mi.list_members_checked(archive)
    assert whole is True
    assert "森川つむぎ" not in {m.name_norm for m in members}


@pytest.mark.asyncio
async def test_a_bare_room_folder_with_unreadable_rows_makes_the_scan_failed(
    archive, monkeypatch
):
    await _indexed(archive)
    room = archive / "messages" / "40 海辺 しずく" / "64 海辺 しずく"
    (room / "messages.json").unlink()
    monkeypatch.setattr(mi, "_stored_rooms", lambda service_dir: None)
    with capture_logs() as logs:
        _, scan = mi._scan_rooms(archive)
    assert scan == mi._SCAN_FAILED
    (ev,) = [e for e in logs if e["event"] == "memory_index_bare_rooms_unknown"]
    assert ev["rooms"] == 1


@pytest.mark.asyncio
async def test_a_bare_room_keeps_its_rows_through_build_all(archive):
    import sqlite3

    await _indexed(archive)
    room = archive / "messages" / "40 海辺 しずく" / "64 海辺 しずく"
    (room / "messages.json").rename(room / "messages.json.tmp")
    await mi.build_all(archive)
    with sqlite3.connect(mi._path()) as c:
        assert c.execute("SELECT COUNT(*) FROM member_index").fetchone()[0] == 2


# --- the prune of build_all (R-2) ------------------------------------------------------


def _stored(svc: Path) -> set[str]:
    import sqlite3

    with sqlite3.connect(mi._path()) as c:
        return {
            r[0]
            for r in c.execute(
                "SELECT member_dir FROM member_index WHERE service_dir=?", (str(svc),)
            )
        }


@pytest.mark.asyncio
async def test_build_all_does_not_prune_a_room_that_is_on_disk_again(
    archive, monkeypatch
):
    """The pass's listing missed a room that is back by the end of the pass:
    its rows stay (a read in that gap would otherwise find a current index
    and no facts, and store a short answer under the full key)."""
    await _indexed(archive)
    before = _stored(archive)
    real = mi._scan_rooms
    missed = "64 海辺 しずく"

    def missing_one(service_data_dir, *, fresh=True):
        rooms, scan = real(service_data_dir, fresh=fresh)
        kept = tuple((g, tuple(m for m in ms if m.name != missed)) for g, ms in rooms)
        return tuple((g, ms) for g, ms in kept if ms), scan

    monkeypatch.setattr(mi, "_scan_rooms", missing_one)
    with capture_logs() as logs:
        await mi.build_all(archive)
    assert _stored(archive) == before
    (kept,) = [e for e in logs if e["event"] == "memory_index_prune_kept"]
    assert kept["rooms"] == 1
    (done,) = [e for e in logs if e["event"] == "memory_index_build_all"]
    assert done["pruned"] == 0


@pytest.mark.asyncio
async def test_build_all_still_prunes_a_room_that_left_the_disk(archive):
    import shutil

    await _indexed(archive)
    shutil.rmtree(archive / "messages" / "40 海辺 しずく")
    with capture_logs() as logs:
        await mi.build_all(archive)
    assert _stored(archive) == {"messages/34 空野 ひかり/58 空野 ひかり"}
    assert not [e for e in logs if e["event"] == "memory_index_prune_kept"]


def _no_index_folder():
    raise mi.IndexFolderUnavailable(20, "not a directory")


def test_bare_rooms_with_no_index_folder_make_the_scan_failed(archive, monkeypatch):
    """The stored rows cannot be asked: the scan fails, it never raises."""
    room = archive / "messages" / "40 海辺 しずく" / "64 海辺 しずく"
    (room / "messages.json").unlink()
    monkeypatch.setattr(mi, "_connect", _no_index_folder)
    _, scan = mi._scan_rooms(archive)
    assert scan == mi._SCAN_FAILED


def test_the_service_wide_check_with_no_index_folder_reads_away(archive, monkeypatch):
    monkeypatch.setattr(mi, "_connect", _no_index_folder)
    with unplugged(archive.parent):
        assert mi._archive_unlisted_sync(archive) == "messages_away"
