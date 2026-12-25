"""Search through the code the app runs: the worker functions fill the index and
``SearchService.search`` reads it (audit 2026-12-25, SRCH-1 2 3 4 6 11 12 13 14 17).

``test_search_service_core.py`` builds its index with the older ``_sync``
methods, which the app never calls. Here ``pykakasi`` is a fake that folds
katakana to hiragana, and the worker functions run in this process.
"""

import json
import os
import pickle
import sqlite3
import sys
import threading
import time
from collections.abc import Callable
from concurrent.futures import Executor, ThreadPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock

import pytest
from structlog.testing import capture_logs

from backend.services import search_service as ss
from backend.services import app_state, shutdown_state

SERVICE = "hinatazaka46"
DISPLAY = "日向坂46"
ROOM = "1 空野 ひかり"
MEMBER = "58 空野 ひかり"


def _hira(text: str) -> str:
    return "".join(
        chr(ord(c) - 0x60) if 0x30A1 <= ord(c) <= 0x30F6 else c for c in text
    )


def _fake_kakasi() -> MagicMock:
    kakasi = MagicMock()
    kakasi.convert.side_effect = lambda text: [{"orig": text, "hira": _hira(text)}]
    return kakasi


def _write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


def _write_room(out: Path, room: str, member: str, texts: dict[int, str]) -> None:
    _write_json(
        out / DISPLAY / "messages" / room / member / "messages.json",
        {
            "messages": [
                {"id": i, "content": text, "timestamp": f"2026-01-{i:02d}T10:00:00Z"}
                for i, text in texts.items()
            ]
        },
    )


def _write_blogs(out: Path, posts: dict[str, tuple[str, str]]) -> None:
    blogs = out / DISPLAY / "blogs"
    entries = []
    for blog_id, (title, html) in posts.items():
        entries.append(
            {
                "id": blog_id,
                "title": title,
                "published_at": "2026-01-01T12:00:00+09:00",
                "url": "https://example.com/b",
            }
        )
        _write_json(
            blogs / "空野 ひかり" / f"20260101_{blog_id}" / "blog.json",
            {"meta": {"title": title}, "content": {"html": html}},
        )
    _write_json(
        blogs / "index.json",
        {"members": {"58": {"name": "空野 ひかり", "blogs": entries}}},
    )


@pytest.fixture()
def out(tmp_path: Path, monkeypatch) -> Path:
    folder = tmp_path / "output"
    folder.mkdir()
    monkeypatch.setattr(ss, "get_output_dir", lambda: folder)
    return folder


@pytest.fixture()
def svc(tmp_path: Path, monkeypatch):
    shutdown_state.reset_for_tests()
    module = MagicMock()
    module.kakasi.side_effect = _fake_kakasi
    monkeypatch.setitem(sys.modules, "pykakasi", module)
    service = ss.SearchService(tmp_path / "search" / "search_index.db")
    service._kakasi = _fake_kakasi()
    yield service
    service._write_executor.shutdown(wait=True)
    service._read_executor.shutdown(wait=True)
    service._build_executor.shutdown(wait=False)
    shutdown_state.reset_for_tests()


def _build(svc: ss.SearchService, out: Path) -> None:
    ss._build_full_index_process_stats(str(svc._db_path), str(out))


def _index_room(svc: ss.SearchService, out: Path, group: dict, member: dict) -> int:
    svc._db_path.parent.mkdir(parents=True, exist_ok=True)
    return ss._index_members_process_stats(
        str(svc._db_path), str(out), json.dumps([[group, member]]), SERVICE
    )[0]


def _names(svc: ss.SearchService) -> set[tuple[str, str]]:
    conn = sqlite3.connect(str(svc._db_path))
    try:
        return set(conn.execute("SELECT group_name, member_name FROM search_messages"))
    finally:
        conn.close()


# ── SRCH-1: the unread filter with several words ─────────────────────


@pytest.mark.asyncio
@pytest.mark.parametrize("exact_only", [False, True])
@pytest.mark.parametrize("content_type", ["messages", "all"])
@pytest.mark.parametrize(
    "query",
    [
        "ありがとう",  # one word, FTS
        "ライブ ありがとう",  # several words, FTS
        "ライブ ありがとう 楽しかった",
        "ライブ あり",  # a short word: LIKE
    ],
)
async def test_the_unread_filter_works_for_one_word_and_for_several(
    svc, out, query, content_type, exact_only
):
    _write_room(
        out,
        ROOM,
        MEMBER,
        {
            1: "今日のライブ楽しかった、ありがとう🎉",
            2: "おやすみなさい",
            3: "明日のライブも楽しかったら、ありがとう",
        },
    )
    _build(svc, out)
    await svc.upsert_read_state(SERVICE, 1, 58, 2, 2, [])

    found = {}
    for exclude_unread in (True, False):
        answer = await svc.search(
            query,
            exclude_unread=exclude_unread,
            exact_only=exact_only,
            content_type=content_type,
        )
        found[exclude_unread] = {r["message_id"] for r in answer["results"]}
        assert answer["total_count"] == len(answer["results"])

    assert found == {True: {1}, False: {1, 3}}


# ── SRCH-6: a failed query is not an empty answer ────────────────────


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("content_type", "table"),
    [
        ("messages", "search_fts"),
        ("blogs", "search_blogs_fts"),
        ("all", "search_fts"),
        ("all", "search_blogs_fts"),
    ],
)
async def test_a_failed_query_is_raised_and_logged_without_its_text(
    svc, out, content_type, table
):
    _write_room(out, ROOM, MEMBER, {1: "こんにちは🌸"})
    _write_blogs(out, {"b1": ("日記", "<p>こんにちは</p>")})
    _build(svc, out)
    assert (await svc.search("こんにちは", content_type=content_type))["results"]

    conn = sqlite3.connect(str(svc._db_path))
    conn.execute(f"DROP TABLE {table}")
    conn.commit()
    conn.close()

    with capture_logs() as logs, pytest.raises(ss.SearchQueryError):
        await svc.search("こんにちは", content_type=content_type)
    (entry,) = [e for e in logs if e["event"] == "search_query_failed"]
    assert entry["error_type"] == "OperationalError"
    assert "こんにちは" not in json.dumps(logs, ensure_ascii=False, default=str)


# ── SRCH-3: an interrupted rebuild is not a complete index ───────────


@pytest.mark.asyncio
async def test_an_interrupted_rebuild_is_picked_up_by_the_next_search(
    svc, out, monkeypatch
):
    _write_room(out, ROOM, MEMBER, {1: "こんにちは🌸"})
    _build(svc, out)
    assert svc._needs_build() is False

    with monkeypatch.context() as m:
        m.setattr(
            ss, "get_service_identifier", MagicMock(side_effect=RuntimeError("cut"))
        )
        with pytest.raises(RuntimeError):
            _build(svc, out)

    assert svc._needs_build() is True
    with monkeypatch.context() as m:
        build = AsyncMock(return_value=0)
        m.setattr(svc, "build_full_index", build)
        await svc.search("こんにちは")
        build.assert_awaited_once()

    _build(svc, out)
    assert svc._needs_build() is False
    assert (await svc.search("こんにちは"))["total_count"] == 1


# ── SRCH-4: rooms are found by their folder on disk ──────────────────


def test_a_room_name_with_forbidden_characters_is_indexed_by_an_update(svc, out):
    _write_room(out, "7 春組_夏組_", "58 ひかり_★", {1: "こんにちは🌸"})

    count = _index_room(
        svc, out, {"id": 7, "name": "春組/夏組?"}, {"id": 58, "name": "ひかり:★"}
    )

    assert count == 1
    # The folder's names, as a full build stores them: click paths use them.
    assert _names(svc) == {("春組_夏組_", "ひかり_★")}


def test_an_update_after_a_rename_renames_the_older_rows(svc, out):
    messages = out / DISPLAY / "messages"
    _write_room(out, "1 春の部屋", "58 ひかり", {1: "こんにちは"})
    _index_room(svc, out, {"id": 1, "name": "春の部屋"}, {"id": 58, "name": "ひかり"})
    (messages / "1 春の部屋").rename(messages / "1 夏の部屋")
    (messages / "1 夏の部屋" / "58 ひかり").rename(
        messages / "1 夏の部屋" / "58 ひかり🌻"
    )

    # Nothing new to index, as on most syncs.
    count = _index_room(
        svc, out, {"id": 1, "name": "夏の部屋"}, {"id": 58, "name": "ひかり🌻"}
    )

    assert count == 0
    assert _names(svc) == {("夏の部屋", "ひかり🌻")}


@pytest.mark.asyncio
async def test_a_result_of_a_renamed_room_carries_its_current_folder(svc, out):
    messages = out / DISPLAY / "messages"
    _write_room(out, "1 春の部屋", "58 ひかり", {1: "こんにちは🌸"})
    # A room whose id starts with the same digit must not be taken for it.
    _write_room(out, "12 別の部屋", "58 ひかり", {2: "おやすみ"})
    _build(svc, out)
    (messages / "1 春の部屋").rename(messages / "1 夏の部屋")

    (result,) = (await svc.search("こんにちは"))["results"]

    folder = (
        messages
        / f"{result['group_id']} {result['group_name']}"
        / f"{result['member_id']} {result['member_name']}"
    )
    assert (folder / "messages.json").is_file()


@pytest.mark.asyncio
async def test_a_result_whose_folder_is_gone_keeps_its_indexed_names(svc, out):
    messages = out / DISPLAY / "messages"
    _write_room(out, ROOM, MEMBER, {1: "こんにちは🌸"})
    _build(svc, out)
    messages.rename(messages.with_name("moved"))

    with capture_logs() as logs:
        (result,) = (await svc.search("こんにちは"))["results"]

    assert (result["group_name"], result["member_name"]) == ("空野 ひかり",) * 2
    (entry,) = [e for e in logs if e["event"] == "search_result_folder_missing"]
    assert entry["count"] == 1


# ── SRCH-2: blog search splits and matches words as message search ───

_POSTS = {
    "both": (
        "日記🌸",
        "<p>今日はライブでした。</p><p>最高の Music をありがとう</p>",
    ),
    "title": ("ライブのこと", "<p>みんなありがとう</p>"),
    "one": ("お休み", "<p>ライブの前日です</p>"),
}


@pytest.mark.asyncio
@pytest.mark.parametrize("exact_only", [False, True])
@pytest.mark.parametrize(
    ("query", "expected"),
    [
        ("music", {"both"}),  # an English word, as typed
        ("ライブ ありがとう", {"both", "title"}),  # apart, and across title and body
        ("ライブ music", {"both"}),
        ("ライブ あり", {"both", "title"}),  # a short word: LIKE
        ("ライブ", {"both", "title", "one"}),
        ("music おやすみ", set()),
    ],
)
async def test_blog_search_wants_every_word_anywhere_in_the_post(
    svc, out, query, expected, exact_only
):
    _write_blogs(out, _POSTS)
    _build(svc, out)

    for content_type in ("blogs", "all"):
        answer = await svc.search(
            query, content_type=content_type, exact_only=exact_only
        )
        assert {r["blog_id"] for r in answer["results"]} == expected
        assert answer["total_count"] == len(expected)


@pytest.mark.asyncio
async def test_blog_results_mark_each_word_and_count_as_exact(svc, out):
    _write_blogs(out, {"both": _POSTS["both"]})
    _build(svc, out)

    for content_type in ("blogs", "all"):
        (result,) = (await svc.search("ライブ music", content_type=content_type))[
            "results"
        ]
        assert "<mark>ライブ</mark>" in result["snippet"]
        assert "<mark>Music</mark>" in result["snippet"]
        assert result["match_type"] == "exact"


@pytest.mark.asyncio
async def test_a_reading_still_finds_a_katakana_word_in_a_blog(svc, out):
    _write_blogs(out, {"one": _POSTS["one"]})
    _build(svc, out)
    answer = await svc.search("らいぶ", content_type="blogs")
    assert [r["match_type"] for r in answer["results"]] == ["reading"]


# ── SRCH-11: a dead worker pool is replaced ──────────────────────────


class _DeadPool(Executor):
    """A process pool whose worker died: every submit is refused."""

    def submit(self, fn, /, *args, **kwargs):
        raise BrokenProcessPool("dead")


def _pools(monkeypatch, *pools: Executor) -> list[Executor]:
    """Hand out *pools* in order instead of real process pools; the rest is returned."""
    left = list(pools)
    monkeypatch.setattr(ss, "ProcessPoolExecutor", lambda **_kwargs: left.pop(0))
    return left


@pytest.mark.asyncio
async def test_a_dead_build_pool_is_replaced_and_the_job_repeated(
    svc, out, monkeypatch
):
    _write_room(out, ROOM, MEMBER, {1: "こんにちは🌸"})
    svc._build_executor.shutdown(wait=False)
    svc._build_executor = _DeadPool()
    left = _pools(monkeypatch, ThreadPoolExecutor(max_workers=1))

    with capture_logs() as logs:
        assert await svc.build_full_index() == 1

    assert left == []
    assert [e for e in logs if e["event"] == "search_build_pool_replaced"]
    # The new pool stays in use.
    group, member = {"id": 1, "name": "空野 ひかり"}, {"id": 58, "name": "空野 ひかり"}
    assert await svc.index_members([(group, member)], SERVICE) == 0
    assert await svc.index_blogs_for_service(SERVICE) == 0


@pytest.mark.asyncio
async def test_a_job_that_breaks_the_new_pool_too_is_not_repeated_again(
    svc, out, monkeypatch
):
    svc._build_executor.shutdown(wait=False)
    svc._build_executor = _DeadPool()
    left = _pools(monkeypatch, _DeadPool(), _DeadPool())

    with pytest.raises(BrokenProcessPool):
        await svc.index_blogs_for_service(SERVICE)

    assert len(left) == 1


@pytest.mark.asyncio
async def test_a_dead_pool_is_not_replaced_during_shutdown(svc, out, monkeypatch):
    svc._build_executor.shutdown(wait=False)
    svc._build_executor = _DeadPool()
    left = _pools(monkeypatch, _DeadPool())
    shutdown_state.begin_shutdown()

    with pytest.raises(BrokenProcessPool):
        await svc.index_blogs_for_service(SERVICE)

    assert len(left) == 1


# ── SRCH-12: shutdown ends a running build worker ────────────────────


def test_shutdown_ends_a_worker_that_is_running_a_job(tmp_path, monkeypatch):
    """A real worker process: a mocked pool keeps its ``_processes`` after
    ``shutdown()``, which the real one does not."""
    service = ss.SearchService(tmp_path / "search_index.db")
    monkeypatch.setattr(ss, "_search_service", service)
    pool = service._build_executor
    assert pool.submit(os.getpid).result(timeout=60) != os.getpid()
    (worker,) = pool._processes.values()
    try:
        job = pool.submit(time.sleep, 600)
        pause = threading.Event()
        for _ in range(500):
            if job.running():
                break
            pause.wait(0.01)
        assert job.running() and worker.is_alive()

        ss.shutdown_search_service()

        assert not worker.is_alive()
        assert ss._search_service is None
    finally:
        worker.kill()
        worker.join(timeout=5)


# ── Round 2: a full build that fails is not started again at once ────


@pytest.fixture()
def threaded(svc):
    """The service with a thread in place of the build worker process."""
    svc._build_executor.shutdown(wait=False)
    svc._build_executor = ThreadPoolExecutor(max_workers=1)
    return svc


async def _build_end(svc: ss.SearchService) -> None:
    """Wait for the build that a finished ``search`` or update has started."""
    async with svc._build_lock:
        pass


def _failing_build(monkeypatch, error: Callable[[], Exception]) -> list[int]:
    """Make every full build fail with *error*; the list grows by one per build."""
    runs: list[int] = []

    def worker(*_args):
        runs.append(1)
        raise error()

    monkeypatch.setattr(ss, "_build_full_index_process_stats", worker)
    return runs


def _unfinished_index(svc: ss.SearchService, out: Path) -> tuple[dict, dict]:
    """An index with one room but no completed full build; returns that room."""
    _write_room(out, ROOM, MEMBER, {1: "こんにちは🌸"})
    group, member = {"id": 1, "name": "空野 ひかり"}, {"id": 58, "name": "空野 ひかり"}
    _index_room(svc, out, group, member)
    return group, member


@pytest.mark.asyncio
async def test_a_failed_build_is_not_repeated_by_searches_and_syncs(
    threaded, out, monkeypatch
):
    svc = threaded
    room = _unfinished_index(svc, out)
    runs = _failing_build(monkeypatch, lambda: OSError("/home/someone/secret"))

    with capture_logs() as logs:
        assert (await svc.search("こんにちは"))["is_building"] is True
        await _build_end(svc)
        # Part of the index is there, but it is not passed off as everything.
        for _ in range(2):
            with pytest.raises(ss.SearchQueryError):
                await svc.search("こんにちは")
        await svc.index_members([room], SERVICE)
        monkeypatch.setattr(svc, "_check_missing_services_sync", lambda: {"other"})
        await svc.get_members()

    assert len(runs) == 1
    skips = [e for e in logs if e["event"] == "search_build_skipped"]
    assert [e["trigger"] for e in skips] == [
        "search",
        "search",
        "index_members",
        "unindexed_services",
    ]
    assert {e["reason"] for e in skips} == {"recent_failure"}
    assert all(e["retry_in_s"] > 0 for e in skips)
    (failure,) = [e for e in logs if e["event"] == "Full index build failed"]
    assert failure["error_type"] == "OSError"
    assert "secret" not in json.dumps(logs, ensure_ascii=False, default=str)

    # A first failure may be a passing one, so the pause is short.
    assert all(e["retry_in_s"] <= ss._BUILD_RETRY_FIRST_S for e in skips)
    svc._build_failed_at -= ss._BUILD_RETRY_FIRST_S
    assert (await svc.search("こんにちは"))["is_building"] is True
    await _build_end(svc)
    assert len(runs) == 2
    # From the second one in a row on it is long.
    svc._build_failed_at -= ss._BUILD_RETRY_FIRST_S
    with capture_logs() as logs, pytest.raises(ss.SearchQueryError):
        await svc.search("こんにちは")
    (skip,) = [e for e in logs if e["event"] == "search_build_skipped"]
    assert (skip["failures"], skip["retry_in_s"] > ss._BUILD_RETRY_FIRST_S) == (2, True)


@pytest.mark.asyncio
async def test_a_rebuild_the_user_asks_for_runs_after_a_failure(
    threaded, out, monkeypatch
):
    svc = threaded
    _unfinished_index(svc, out)
    with monkeypatch.context() as m:
        _failing_build(m, lambda: OSError("full"))
        await svc.search("こんにちは")
        await _build_end(svc)
        with pytest.raises(ss.SearchQueryError):
            await svc.search("こんにちは")

    await svc.rebuild()

    answer = await svc.search("こんにちは")
    assert answer["total_count"] == 1
    assert "is_building" not in answer
    assert svc._build_retry_in() == 0


@pytest.mark.asyncio
async def test_a_failed_build_that_left_the_index_whole_does_not_stop_search(
    threaded, out, monkeypatch
):
    svc = threaded
    _write_room(out, ROOM, MEMBER, {1: "こんにちは🌸"})
    _build(svc, out)
    _failing_build(monkeypatch, lambda: OSError("full"))
    with pytest.raises(OSError):
        await svc.build_full_index()

    assert (await svc.search("こんにちは"))["total_count"] == 1


@pytest.mark.asyncio
async def test_a_service_with_nothing_to_index_starts_one_build_only(
    threaded, out, monkeypatch
):
    svc = threaded
    _write_room(out, ROOM, MEMBER, {1: "こんにちは🌸"})
    (out / "櫻坂46" / "messages").mkdir(parents=True)
    _build(svc, out)
    build = AsyncMock(return_value=0)
    monkeypatch.setattr(svc, "build_full_index", build)

    with capture_logs() as logs:
        for _ in range(3):
            await svc.get_members()

    assert build.call_count == 1
    skips = [e for e in logs if e["event"] == "search_build_skipped"]
    assert [e["reason"] for e in skips] == ["already_tried"] * 2


@pytest.mark.asyncio
async def test_a_build_ended_by_shutdown_is_not_a_failure(threaded, out, monkeypatch):
    svc = threaded

    def cut() -> Exception:
        shutdown_state.begin_shutdown()
        return BrokenProcessPool("ended")

    _failing_build(monkeypatch, cut)
    with capture_logs() as logs, pytest.raises(BrokenProcessPool):
        await svc.build_full_index()

    events = [e["event"] for e in logs]
    assert "search_build_interrupted" in events
    assert "Full index build failed" not in events
    assert svc._build_retry_in() == 0


# ── Round 2: no worker appears once shutdown has listed them ─────────


@pytest.mark.asyncio
async def test_a_closed_service_submits_no_job(svc, out):
    svc._build_executor.shutdown(wait=False)
    svc._build_executor = MagicMock()
    svc._closed = True

    with pytest.raises(RuntimeError):
        await svc.index_blogs_for_service(SERVICE)

    svc._build_executor.submit.assert_not_called()


@pytest.mark.asyncio
async def test_a_dead_pool_is_not_replaced_once_closed(svc, out, monkeypatch):
    class ClosedMeanwhile(Executor):
        def submit(self, fn, /, *args, **kwargs):
            svc._closed = True
            raise BrokenProcessPool("dead")

    svc._build_executor.shutdown(wait=False)
    svc._build_executor = ClosedMeanwhile()
    left = _pools(monkeypatch, _DeadPool())

    with pytest.raises(BrokenProcessPool):
        await svc.index_blogs_for_service(SERVICE)

    assert len(left) == 1


# ── Round 2: smaller notes of the review ─────────────────────────────


@pytest.mark.asyncio
async def test_unreadable_revealed_ids_fail_the_unread_search(svc, out):
    _write_room(out, ROOM, MEMBER, {1: "こんにちは🌸"})
    _build(svc, out)
    conn = sqlite3.connect(str(svc._db_path))
    conn.execute("ALTER TABLE read_states DROP COLUMN revealed_ids")
    conn.commit()
    conn.close()

    with capture_logs() as logs, pytest.raises(ss.SearchQueryError):
        await svc.search("こんにちは", exclude_unread=True)

    (entry,) = [e for e in logs if e["event"] == "search_query_failed"]
    assert entry["stage"] == "revealed_ids"


def test_an_update_finds_a_folder_by_id_when_the_names_differ(svc, out):
    _write_room(out, "7 春の部屋", "58 ひかり", {1: "こんにちは🌸"})

    count = _index_room(
        svc, out, {"id": 7, "name": "夏の部屋"}, {"id": 58, "name": "ひかり🌻"}
    )

    assert count == 1
    assert _names(svc) == {("春の部屋", "ひかり")}


# ── SRCH-14: nothing slow on the event loop ──────────────────────────


@pytest.mark.asyncio
async def test_the_dictionary_is_loaded_off_the_event_loop(tmp_path, monkeypatch):
    threads: list[int] = []

    def load():
        threads.append(threading.get_ident())
        return _fake_kakasi()

    module = MagicMock()
    module.kakasi.side_effect = load
    monkeypatch.setitem(sys.modules, "pykakasi", module)
    monkeypatch.setattr(ss, "get_app_data_dir", lambda: tmp_path)
    monkeypatch.setattr(ss, "_search_service", None)
    service = ss.get_search_service()
    try:
        await service.get_status()  # queued behind the load
        assert len(threads) == 1
        assert threads[0] != threading.get_ident()
    finally:
        await ss.stop_search_service()


@pytest.mark.asyncio
async def test_the_index_check_runs_off_the_event_loop(threaded, out, monkeypatch):
    svc = threaded
    room = _unfinished_index(svc, out)
    threads: list[int] = []

    def check() -> bool:
        threads.append(threading.get_ident())
        return False

    monkeypatch.setattr(svc, "_needs_build", check)
    await svc.search("こんにちは")
    await svc.index_members([room], SERVICE)

    assert len(threads) == 2
    assert threading.get_ident() not in threads


# ── SRCH-17: what cannot be read is counted ──────────────────────────


@pytest.mark.asyncio
async def test_a_build_logs_what_it_could_not_read_and_still_completes(threaded, out):
    svc = threaded
    messages = out / DISPLAY / "messages"
    _write_room(out, ROOM, MEMBER, {1: "こんにちは🌸"})
    _write_room(out, "2 森野 あおい", "59 森野 あおい", {2: "おやすみ"})
    (messages / "2 森野 あおい" / "59 森野 あおい" / "messages.json").write_text(
        "{", encoding="utf-8"
    )
    _write_json(
        messages / "3 海野 なぎ" / "60 海野 なぎ" / "messages.json",
        {"messages": [{"content": "番号なし🍙"}, {"id": 3, "content": "おはよう"}]},
    )
    _write_blogs(out, {"b1": ("日記", "<p>一</p>"), "b2": ("日記", "<p>二</p>")})
    (out / DISPLAY / "blogs" / "空野 ひかり" / "20260101_b2" / "blog.json").write_text(
        "[]", encoding="utf-8"
    )

    with capture_logs() as logs:
        assert await svc.build_full_index() == 2

    (entry,) = [e for e in logs if e["event"] == "search_index_skipped"]
    assert entry["job"] == "full"
    assert entry["count"] == 3
    assert entry["reasons"] == {
        "messages_file:JSONDecodeError": 1,
        "message:bad_record": 1,
        "blog_file:not_an_object": 1,
    }
    rendered = json.dumps(logs, ensure_ascii=False, default=str)
    assert not any(text in rendered for text in ("森野", "海野", "番号", str(out)))
    # Counted only: one bad file must not rebuild the index again and again.
    assert svc._needs_build() is False


@pytest.mark.asyncio
async def test_an_update_logs_a_room_without_a_folder(threaded, out):
    svc = threaded
    room = _unfinished_index(svc, out)
    _build(svc, out)
    gone = ({"id": 9, "name": "春の部屋"}, {"id": 90, "name": "ひかり"})

    with capture_logs() as logs:
        await svc.index_members([room, gone], SERVICE)

    (entry,) = [e for e in logs if e["event"] == "search_index_skipped"]
    assert entry["reasons"] == {"room:folder_missing": 1}


@pytest.mark.asyncio
async def test_an_update_names_the_members_it_could_not_read(threaded, out):
    """The sync keeps these as owed; a member with no folder or file is not one."""
    svc = threaded
    rooms = {}
    for gid, name in enumerate(("よめる🌸", "こわれ", "かたち", "ファイルなし"), 1):
        _write_room(out, f"{gid} {name}", f"{gid}0 {name}", {gid: "こんにちは"})
        rooms[name] = ({"id": gid, "name": name}, {"id": gid * 10, "name": name})
    messages = out / DISPLAY / "messages"
    (messages / "2 こわれ" / "20 こわれ" / "messages.json").write_text(
        "{", encoding="utf-8"
    )
    _write_json(messages / "3 かたち" / "30 かたち" / "messages.json", {"messages": {}})
    (messages / "4 ファイルなし" / "40 ファイルなし" / "messages.json").unlink()
    gone = ({"id": 9, "name": "なし"}, {"id": 90, "name": "なし"})
    _build(svc, out)  # so that no full build starts
    _write_room(out, "1 よめる🌸", "10 よめる🌸", {1: "こんにちは", 5: "またね"})

    with capture_logs() as logs:
        indexed = await svc.index_members([*rooms.values(), gone], SERVICE)

    assert indexed == 1
    assert indexed.unread == {(2, 20), (3, 30)}
    (entry,) = [e for e in logs if e["event"] == "search_index_skipped"]
    assert entry["reasons"] == {
        "messages_file:JSONDecodeError": 1,
        "messages_file:not_a_list": 1,
        "room:file_missing": 1,
        "room:folder_missing": 1,
    }

    # Readable again: nothing is owed any more.
    _write_room(out, "2 こわれ", "20 こわれ", {2: "こんにちは"})
    indexed = await svc.index_members([rooms["こわれ"]], SERVICE)
    assert (indexed, indexed.unread) == (1, frozenset())


@pytest.mark.asyncio
async def test_an_update_without_the_output_folder_owes_every_member(threaded, out):
    svc = threaded
    room = _unfinished_index(svc, out)
    _build(svc, out)
    out.rename(out.with_name("unplugged"))

    with capture_logs() as logs:
        indexed = await svc.index_members([room], SERVICE)

    assert (indexed, indexed.unread) == (0, {(1, 58)})
    (entry,) = [e for e in logs if e["event"] == "search_index_skipped"]
    assert entry["reasons"] == {"output_folder:missing": 1}


def test_the_skip_counts_survive_the_way_back_from_the_worker():
    sent = ss._index_stats(4, 2, {"room:file_missing": 1}, [(1, 58)])
    stats = pickle.loads(pickle.dumps(sent))
    assert stats == (4, 2)
    assert stats.skipped == {"room:file_missing": 1}
    assert stats.unread == [(1, 58)]


# ── SRCH-13: a damaged index file is replaced, once ──────────────────


async def _damage(svc: ss.SearchService) -> None:
    """Overwrite the index file with bytes that are no database."""
    svc._read_executor.submit(svc._close_read_conn_sync).result()
    svc._db_path.parent.mkdir(parents=True, exist_ok=True)
    for suffix in ("-wal", "-shm"):
        svc._db_path.with_name(svc._db_path.name + suffix).unlink(missing_ok=True)
    svc._db_path.write_bytes(b"x" * 4096)


@pytest.mark.asyncio
async def test_a_damaged_index_is_replaced_once_and_then_waits(threaded, out):
    svc = threaded
    _write_room(out, ROOM, MEMBER, {1: "こんにちは🌸"})
    await _damage(svc)

    with capture_logs() as logs:
        answer = await svc.search("こんにちは")
        assert (answer["results"], answer["is_building"]) == ([], True)
        await _build_end(svc)
        assert (await svc.search("こんにちは"))["total_count"] == 1
        assert [e for e in logs if e["event"] == "search_index_discarded"]

    # Damaged again at once (a bad disk): no loop of rebuilds.
    await _damage(svc)
    with capture_logs() as logs:
        for _ in range(2):
            with pytest.raises(ss.SearchQueryError):
                await svc.search("こんにちは")
    events = [e["event"] for e in logs]
    assert "search_build_started" not in events
    assert "search_build_skipped" in events

    # The pause of the failed build is over, but the last replacement is too recent.
    svc._build_failed_at -= ss._BUILD_RETRY_AFTER_S
    with pytest.raises(ss.SearchQueryError):
        await svc.search("こんにちは")
    svc._discarded_at -= ss._DISCARD_INTERVAL_S
    assert (await svc.search("こんにちは"))["is_building"] is True
    await _build_end(svc)
    assert (await svc.search("こんにちは"))["total_count"] == 1


@pytest.mark.asyncio
async def test_replacing_the_index_file_keeps_readable_read_states(threaded, out):
    svc = threaded
    _write_room(out, ROOM, MEMBER, {1: "こんにちは🌸"})
    await svc.upsert_read_state(SERVICE, 1, 58, 1, 1, [7])
    before = await svc.get_all_read_states()
    svc._damaged = True

    assert await svc.build_full_index() == 1

    assert before and await svc.get_all_read_states() == before
    assert svc._damaged is False


@pytest.mark.asyncio
async def test_status_still_answers_when_the_index_cannot_be_read(svc, out):
    await _damage(svc)
    status = await svc.get_status()
    assert (status["indexed_count"], status["is_building"]) == (0, False)


# ── Round 3: a replaced index never shows what may be unread ─────────


@pytest.fixture()
def app_reads(tmp_path, monkeypatch) -> Callable[..., None]:
    """An empty app_state database; call it to store a chat's read state in it."""
    monkeypatch.setattr(app_state, "_db_path", tmp_path / "app_state.db")
    app_state.init_db()

    def store(rel: str, last_read_id: int, revealed: tuple[int, ...] = ()) -> None:
        state = {"lastReadId": last_read_id, "revealedIds": list(revealed)}
        app_state.set_conversation(
            f"read_state_{DISPLAY}/messages/{rel}", {"value": json.dumps(state)}
        )

    return store


async def _shown(svc: ss.SearchService) -> set[int]:
    """The message ids that a search with "hide unread" shows."""
    answer = await svc.search("こんにちは", exclude_unread=True)
    return {r["message_id"] for r in answer["results"]}


def _three_rooms(out: Path) -> None:
    _write_room(
        out, ROOM, MEMBER, {1: "こんにちは🌸", 2: "こんにちは", 3: "こんにちは"}
    )
    _write_room(
        out, "2 みんなの部屋", "59 森野 あおい", {4: "こんにちは", 5: "こんにちは"}
    )
    _write_room(out, "3 海野 なぎ", "60 海野 なぎ", {6: "こんにちは"})


@pytest.mark.asyncio
async def test_lost_read_states_come_back_from_the_app_and_the_rest_stays_hidden(
    threaded, out, app_reads
):
    svc = threaded
    _three_rooms(out)
    app_reads(f"{ROOM}/{MEMBER}", 1, (3,))
    app_reads("2 みんなの部屋", 4)  # a group chat: the room's own path
    await _damage(svc)

    with capture_logs() as logs:
        await svc.search("こんにちは", exclude_unread=True)
        await _build_end(svc)

    assert await _shown(svc) == {1, 3, 4}
    assert (await svc.search("こんにちは"))["total_count"] == 6
    (entry,) = [e for e in logs if e["event"] == "search_index_discarded"]
    assert (entry["read_states"], entry["read_states_complete"]) == (2, False)
    rendered = json.dumps(logs, ensure_ascii=False, default=str)
    assert "空野" not in rendered and "みんな" not in rendered

    # It holds after another build too, until the chat is saved again.
    await svc.build_full_index()
    assert await _shown(svc) == {1, 3, 4}
    await svc.upsert_read_state(SERVICE, 3, 60, 6, 1, [])
    assert await _shown(svc) == {1, 3, 4, 6}


@pytest.mark.asyncio
async def test_nothing_is_shown_as_read_when_no_read_state_can_be_found(
    threaded, out, monkeypatch
):
    svc = threaded
    _three_rooms(out)
    monkeypatch.setattr(
        app_state, "get_all_conversations", MagicMock(side_effect=OSError("locked"))
    )
    await _damage(svc)
    await svc.search("こんにちは")
    await _build_end(svc)

    assert await _shown(svc) == set()
    assert (await svc.search("こんにちは"))["total_count"] == 6


def _failing_read(monkeypatch, svc: ss.SearchService, code: int, after: int) -> None:
    """Make reading ``read_states`` out of the index file fail after *after* rows."""
    connect = sqlite3.connect

    class Conn:
        def __init__(self, conn):
            self._conn = conn

        def __getattr__(self, name):
            return getattr(self._conn, name)

        def execute(self, sql, *args):
            rows = self._conn.execute(sql, *args)
            return self._cut(rows) if ss._READ_STATE_COLUMNS in sql else rows

        def _cut(self, rows):
            yield from rows.fetchmany(after)
            error = sqlite3.OperationalError("simulated")
            error.sqlite_errorcode = code
            raise error

    def opened(path, *args, **kwargs):
        conn = connect(path, *args, **kwargs)
        return Conn(conn) if path == str(svc._db_path) else conn

    monkeypatch.setattr(ss.sqlite3, "connect", opened)


@pytest.mark.asyncio
@pytest.mark.parametrize("code", [sqlite3.SQLITE_BUSY, sqlite3.SQLITE_IOERR])
async def test_a_passing_error_leaves_the_damaged_file_and_its_read_states(
    threaded, out, app_reads, monkeypatch, code
):
    svc = threaded
    _three_rooms(out)
    _build(svc, out)
    await svc.upsert_read_state(SERVICE, 1, 58, 2, 2, [])
    before = await svc.get_all_read_states()
    svc._damaged = True

    with monkeypatch.context() as m:
        _failing_read(m, svc, code, after=0)
        with capture_logs() as logs, pytest.raises(sqlite3.OperationalError):
            await svc.build_full_index()

    assert [e for e in logs if e["event"] == "search_index_replace_postponed"]
    assert svc._damaged is True
    assert svc._discarded_at is None
    assert await svc.get_all_read_states() == before
    conn = sqlite3.connect(str(svc._db_path))
    try:
        assert conn.execute("SELECT COUNT(*) FROM search_messages").fetchone() == (6,)
    finally:
        conn.close()

    # The next attempt can read them, and nothing is lost.
    await svc.build_full_index()
    assert await svc.get_all_read_states() == before


@pytest.mark.asyncio
async def test_rows_read_before_the_damage_are_kept(
    threaded, out, app_reads, monkeypatch
):
    svc = threaded
    _three_rooms(out)
    _build(svc, out)
    await svc.upsert_read_state(SERVICE, 1, 58, 2, 2, [])
    await svc.upsert_read_state(SERVICE, 2, 59, 4, 1, [])
    svc._damaged = True

    with monkeypatch.context() as m:
        _failing_read(m, svc, sqlite3.SQLITE_CORRUPT, after=1)
        await svc.build_full_index()

    assert len(await svc.get_all_read_states()) == 1
    # One of the two rooms is still known; the others are hidden, not revealed.
    assert await _shown(svc) in ({1, 2}, {4})


@pytest.mark.asyncio
async def test_an_error_while_the_new_file_is_made_keeps_the_old_one(
    threaded, out, monkeypatch
):
    svc = threaded
    _three_rooms(out)
    await svc.upsert_read_state(SERVICE, 1, 58, 2, 2, [])
    before = await svc.get_all_read_states()
    svc._damaged = True

    with monkeypatch.context() as m:
        m.setattr(svc, "_open_conn", MagicMock(side_effect=OSError("disk full")))
        with pytest.raises(OSError):
            await svc.build_full_index()

    assert await svc.get_all_read_states() == before


@pytest.mark.asyncio
async def test_a_rebuild_keeps_the_read_states(threaded, out):
    svc = threaded
    _three_rooms(out)
    _build(svc, out)
    for group, member, last in ((1, 58, 1), (2, 59, 4), (3, 60, 0)):
        await svc.upsert_read_state(SERVICE, group, member, last, 1, [])

    await svc.rebuild()

    assert await _shown(svc) == {1, 4}


# ── Round 3: more that must not end a build, or be forgotten ─────────


@pytest.mark.asyncio
async def test_values_that_cannot_be_stored_are_counted_and_left_out(threaded, out):
    svc = threaded
    _write_json(
        out / DISPLAY / "messages" / ROOM / MEMBER / "messages.json",
        {
            "messages": [
                {"id": 1, "content": {"text": "こんにちは"}},
                {"id": 2, "content": "こんにちは", "timestamp": ["2026"]},
                {"id": 3, "content": "こんにちは🌸"},
            ]
        },
    )
    _write_blogs(out, {"b1": ("日記", "<p>一</p>"), "b2": ("日記", "<p>二</p>")})
    _write_json(
        out / DISPLAY / "blogs" / "空野 ひかり" / "20260101_b2" / "blog.json",
        {"meta": {"title": ["日記"]}, "content": {"html": "<p>二</p>"}},
    )

    with capture_logs() as logs:
        assert await svc.build_full_index() == 1

    (entry,) = [e for e in logs if e["event"] == "search_index_skipped"]
    assert entry["reasons"] == {"message:bad_record": 2, "blog_file:bad_record": 1}


@pytest.mark.asyncio
async def test_a_folder_the_system_refuses_to_list_is_still_owed(
    threaded, out, monkeypatch
):
    svc = threaded
    _unfinished_index(svc, out)
    _build(svc, out)
    monkeypatch.setattr(
        ss, "find_folder_by_id", MagicMock(side_effect=PermissionError("no"))
    )
    # Renamed on the server, so the folder must be looked for by its id.
    renamed = ({"id": 1, "name": "春の部屋"}, {"id": 58, "name": "空野 ひかり"})

    with capture_logs() as logs:
        indexed = await svc.index_members([renamed], SERVICE)

    assert (indexed, indexed.unread) == (0, {(1, 58)})
    (entry,) = [e for e in logs if e["event"] == "search_index_skipped"]
    assert entry["reasons"] == {"room:PermissionError": 1}


# ── Round 4: the new file is whole, and the mark is passed on ────────


@pytest.mark.asyncio
@pytest.mark.parametrize("full_disk", [True, False])
async def test_a_new_file_whose_log_was_not_merged_replaces_nothing(
    threaded, out, monkeypatch, full_disk
):
    svc = threaded
    _three_rooms(out)
    _build(svc, out)
    await svc.upsert_read_state(SERVICE, 1, 58, 2, 2, [])
    before = await svc.get_all_read_states()
    svc._damaged = True
    connect = sqlite3.connect

    class NewFile:
        def __init__(self, conn):
            self._conn = conn

        def __getattr__(self, name):
            return getattr(self._conn, name)

        def execute(self, sql, *args):
            if "wal_checkpoint" not in sql:
                return self._conn.execute(sql, *args)
            if full_disk:
                error = sqlite3.OperationalError("simulated")
                error.sqlite_errorcode = sqlite3.SQLITE_FULL
                raise error
            return self._conn.execute("SELECT 0, 3, 1")  # one of three pages moved

    def opened(path, *args, **kwargs):
        conn = connect(path, *args, **kwargs)
        return NewFile(conn) if str(path).endswith(".new") else conn

    with monkeypatch.context() as m:
        m.setattr(ss.sqlite3, "connect", opened)
        with capture_logs() as logs, pytest.raises(sqlite3.OperationalError):
            await svc.build_full_index()

    (entry,) = [e for e in logs if e["event"] == "search_index_replace_postponed"]
    assert entry["reason"] == "log_not_merged"
    assert (svc._damaged, svc._discarded_at) == (True, None)
    assert 0 < svc._build_retry_in() <= ss._BUILD_RETRY_FIRST_S
    assert await svc.get_all_read_states() == before
    conn = sqlite3.connect(str(svc._db_path))
    try:
        assert conn.execute("SELECT COUNT(*) FROM search_messages").fetchone() == (6,)
    finally:
        conn.close()


@pytest.mark.parametrize("newer_first", [True, False])
def test_two_read_states_of_a_renamed_room_become_one(app_reads, newer_first):
    states = [
        ("1 春の部屋/58 ひかり", 9, (12,)),
        ("1 夏の部屋/58 ひかり🌻", 4, (6, 12)),
    ]
    for rel, last_read_id, revealed in states if newer_first else reversed(states):
        app_reads(rel, last_read_id, revealed)

    (row,) = ss._read_states_from_app_state()

    assert row[:4] == (SERVICE, 1, 58, 9)
    assert json.loads(row[5]) == [6, 12]


@pytest.mark.asyncio
async def test_a_second_replacement_passes_the_mark_on(threaded, out, app_reads):
    svc = threaded
    _three_rooms(out)
    app_reads(f"{ROOM}/{MEMBER}", 1)
    await _damage(svc)
    await svc.search("こんにちは")
    await _build_end(svc)
    # Only the search copy knows this one.
    await svc.upsert_read_state(SERVICE, 2, 59, 4, 1, [])
    assert await _shown(svc) == {1, 4}

    # This time every row can be read, but the file still lacks some.
    svc._damaged = True
    with capture_logs() as logs:
        await svc.build_full_index()

    (entry,) = [e for e in logs if e["event"] == "search_index_discarded"]
    assert (entry["read_states"], entry["read_states_complete"]) == (2, False)
    assert await _shown(svc) == {1, 4}
    conn = sqlite3.connect(str(svc._db_path))
    try:
        assert conn.execute(
            "SELECT 1 FROM search_meta WHERE key = ?", (ss._STATES_LOST_KEY,)
        ).fetchone()
    finally:
        conn.close()
