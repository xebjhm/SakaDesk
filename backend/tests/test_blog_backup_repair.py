"""Blog backup: stopping it, histories cut short, photo gaps and damaged posts.

Every fetch is a stub, so no request leaves the process: the scraper is a fake
and ``fetch_official_image`` is replaced, or (Round 3) ``aiohttp.ClientSession`` is.
"""

from __future__ import annotations

import asyncio
import errno
import json
import os
import re
import ssl
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import aiohttp
import pytest
import time_machine
from fastapi.testclient import TestClient
from pysaka.blog import (
    MAX_PAGES_SAFETY_CAP,
    BlogDetailError,
    BlogGoneError,
    BlogListError,
    SkippedPost,
)
from structlog.testing import capture_logs

from backend.main import app
from backend.services import blog_service as bs
from backend.services.blog_service import BlogBackupManager, BlogService
from backend.services.remote_images import RemoteImageRefused

SERVICE = "hinatazaka46"
MEMBER = "空野 ひかり"
START = datetime.now(timezone.utc)
IMG = "https://cdn.hinatazaka46.com/files/{}.jpg"


def _at(hours: float):
    """The clock ``hours`` from now (it goes on running)."""
    return time_machine.travel(datetime.now(timezone.utc) + timedelta(hours=hours))


def _blog_row(blog_id: str, day: int = 1) -> dict:
    return {
        "id": blog_id,
        "title": f"春の日記🌸 {blog_id}",
        "published_at": f"2026-01-{day:02d}T10:00:00+09:00",
        "url": f"https://www.hinatazaka46.com/s/official/diary/detail/{blog_id}",
        "thumbnail": None,
    }


def _entry(blog_id: str, day: int = 1) -> SimpleNamespace:
    return SimpleNamespace(
        id=blog_id,
        title=f"散歩の話☀️ {blog_id}",
        published_at=datetime(2026, 1, day, 3, tzinfo=timezone.utc),
        url="https://www.hinatazaka46.com/x",
        images=[IMG.format(blog_id)],
    )


class FakeScraper:
    """Serves the post page of any id; ``fail`` maps an id to the error it raises."""

    def __init__(self, images=(), fail=None, on_detail=None):
        self.images = list(images)
        self.fail = fail or {}
        self.on_detail = on_detail
        self.details: list[str] = []

    async def get_blog_detail(self, blog_id, member_id=None):
        self.details.append(blog_id)
        if self.on_detail is not None:
            await self.on_detail(blog_id)
        if blog_id in self.fail:
            raise self.fail[blog_id]
        return SimpleNamespace(images=self.images, content="<p>おはよう🌤</p>")


class Images:
    """Stands in for ``fetch_official_image``: an error to raise per URL, else bytes."""

    def __init__(self, errors=None, on_fetch=None):
        self.errors = errors or {}
        self.on_fetch = on_fetch
        self.calls: list[str] = []

    async def __call__(self, _session, url):
        self.calls.append(url)
        if self.on_fetch is not None:
            await self.on_fetch(url)
        if url in self.errors:
            raise self.errors[url]
        return b"jpeg", "image/jpeg"


def _archive(tmp_path, monkeypatch, service):
    """A service whose blogs folder is under ``tmp_path``; ``write_index(rows)``
    stores its index, with ``member`` added to the member's row."""
    monkeypatch.setattr(bs, "get_output_dir", lambda: tmp_path)
    svc = BlogService()
    path = svc.get_blog_index_path(service)

    def write_index(rows, **member):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(
            json.dumps(
                {"members": {"58": {"name": MEMBER, "blogs": rows, **member}}},
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )

    def read_index():
        return json.loads(path.read_text(encoding="utf-8"))

    def folder(blog_id, day=1):
        return svc.get_blog_cache_path(service, MEMBER, blog_id, f"202601{day:02d}")

    return SimpleNamespace(
        service=service,
        svc=svc,
        index_path=path,
        stash_path=path.parent.parent / f".{path.parent.name}_index_keep.json",
        write_index=write_index,
        read_index=read_index,
        folder=folder,
    )


@pytest.fixture
def archive(tmp_path, monkeypatch):
    return _archive(tmp_path, monkeypatch, SERVICE)


@pytest.fixture
def nogizaka(tmp_path, monkeypatch):
    return _archive(tmp_path, monkeypatch, "nogizaka46")


def _stage2(archive, scraper, images=None, cancel_event=None) -> dict:
    with (
        patch.object(bs, "get_scraper", return_value=scraper),
        patch.object(bs, "fetch_official_image", images or Images()),
    ):
        return asyncio.run(
            archive.svc.download_blog_content(
                archive.service, cancel_event=cancel_event
            )
        )


def _stored(folder: Path) -> dict:
    return json.loads((folder / "blog.json").read_text(encoding="utf-8"))


# --- BLOG-2: stage 2, and stopping it -----------------------------------------


def test_stage_two_stores_posts_and_counts_each_outcome(archive):
    archive.write_index([_blog_row("1"), _blog_row("2"), _blog_row("3")])
    scraper = FakeScraper(
        images=[IMG.format("a")],
        fail={"2": BlogGoneError("gone"), "3": RuntimeError("C:\\Users\\someone")},
    )
    with capture_logs() as logs:
        stats = _stage2(archive, scraper)

    assert stats == {
        "total": 3,
        "downloaded": 1,
        "skipped": 0,
        "failed": 1,
        "removed": 1,
    }
    stored = _stored(archive.folder("1"))
    assert stored["content"]["html"] == "<p>おはよう🌤</p>"
    assert stored["images"][0]["local_path"] == "./images/img_0.jpg"
    assert (archive.folder("1") / "images" / "img_0.jpg").read_bytes() == b"jpeg"
    index = archive.read_index()
    assert index["last_download"] is not None
    removed = {b["id"]: b.get("removed") for b in index["members"]["58"]["blogs"]}
    assert removed == {"1": None, "2": None, "3": None}  # one 404 hides nothing
    assert index["members"]["58"]["blogs"][1]["gone_count"] == 1
    assert "someone" not in repr(logs)


def test_a_stop_mid_queue_fetches_no_queued_post(archive):
    archive.write_index([_blog_row(str(i)) for i in range(20)])
    cancel = threading.Event()

    async def stop_on_first(_blog_id):
        cancel.set()
        await asyncio.sleep(0)

    scraper = FakeScraper(on_detail=stop_on_first)
    stats = _stage2(archive, scraper, cancel_event=cancel)

    assert len(scraper.details) <= 5  # at most the posts already holding a slot
    assert stats["downloaded"] == 0
    assert "last_download" not in archive.read_index()  # a stopped run saves nothing


def test_a_stop_between_the_photos_leaves_no_half_post(archive):
    archive.write_index([_blog_row("1")])
    cancel = threading.Event()

    async def stop(_url):
        cancel.set()

    images = Images(on_fetch=stop)
    scraper = FakeScraper(images=[IMG.format(i) for i in range(40)])
    _stage2(archive, scraper, images, cancel_event=cancel)

    assert len(images.calls) < 40
    assert not (archive.folder("1") / "blog.json").exists()


def test_a_stopped_run_drains_before_clear_cache_and_before_the_next_run(monkeypatch):
    """``stop`` answers at once; the files are free only when the run has ended."""
    manager = BlogBackupManager()
    entered, release = threading.Event(), threading.Event()
    order: list[str] = []

    async def fake_sync(_self, service, *args, cancel_event=None, **kwargs):
        run = "second" if order else "first"
        order.append(f"{run} start")
        entered.set()
        while not release.is_set():
            await asyncio.sleep(0.005)
        order.append(f"{run} end")
        return {}

    monkeypatch.setattr(BlogService, "sync_full_backup", fake_sync)
    with patch("backend.services.search_service.get_search_service") as search:
        search.return_value.index_blogs_for_service = AsyncMock(return_value=0)
        try:
            assert manager.wait_drained(SERVICE, 0) is True  # never ran
            manager.start([SERVICE])
            assert entered.wait(timeout=5)
            manager.stop([SERVICE])
            assert not manager.is_running(SERVICE)
            assert manager.wait_drained(SERVICE, 0) is False  # still writing

            manager.start([SERVICE])
            release.set()
            assert manager.wait_drained(SERVICE, 5) is True
            assert order == ["first start", "first end", "second start", "second end"]
        finally:
            release.set()
            manager.shutdown()


def test_a_request_still_open_after_the_grace_is_abandoned(monkeypatch):
    monkeypatch.setattr(bs, "STOP_POLL_S", 0.005)
    monkeypatch.setattr(bs, "STOP_GRACE_S", 0.01)
    manager = BlogBackupManager()
    entered, unwound = threading.Event(), threading.Event()

    async def hanging_sync(_self, service, *args, cancel_event=None, **kwargs):
        entered.set()
        try:
            await asyncio.Event().wait()
        finally:
            unwound.set()

    monkeypatch.setattr(BlogService, "sync_full_backup", hanging_sync)
    try:
        manager.start([SERVICE])
        assert entered.wait(timeout=5)
        manager.stop([SERVICE])
        assert manager.wait_drained(SERVICE, 5) is True
        assert unwound.is_set()
    finally:
        manager.shutdown()


def test_clear_cache_refuses_while_a_stopped_run_still_writes(archive, monkeypatch):
    archive.write_index([_blog_row("1")])
    archive.folder("1").mkdir(parents=True)
    manager = BlogBackupManager()
    monkeypatch.setattr(manager, "wait_drained", lambda service, timeout: False)
    monkeypatch.setattr(bs, "get_blog_backup_manager", lambda: manager)
    with pytest.raises(RuntimeError, match="backup is running"):
        asyncio.run(archive.svc.clear_cache(SERVICE))
    assert archive.folder("1").is_dir()


# --- BLOG-3: a first scan that was cut short ----------------------------------


class ListScraper:
    """Serves list pages per member id; a value that is an error is raised after
    the entries before it. Records what each member was asked with."""

    def __init__(self, listing):
        self.listing = listing
        self.asked: dict[str, tuple] = {}
        self.given = 0

    async def get_members(self):
        return {mid: f"{MEMBER}{mid}" for mid in self.listing}

    async def get_blogs_metadata(
        self, member_id, since_date=None, max_pages=None, member_name=None
    ):
        self.asked[member_id] = (since_date, max_pages)
        for item in self.listing[member_id]:
            if isinstance(item, Exception):
                raise item
            self.given += 1
            yield item

    async def get_blog_detail_metadata(self, _blog_id):
        return None, None, None


def _stage1(archive, scraper) -> dict:
    with patch.object(bs, "get_scraper", return_value=scraper):
        return asyncio.run(archive.svc.sync_blog_metadata(SERVICE))


def _ids(index, member_id):
    return {b["id"] for b in index["members"][member_id]["blogs"]}


def test_a_history_cut_short_is_kept_and_read_to_the_end_after_the_pause(archive):
    cut = ListScraper(
        {"1": [_entry("9", 9), aiohttp.ClientError("x")], "2": [_entry("5", 5)]}
    )
    with capture_logs() as logs:
        _stage1(archive, cut)
    index = archive.read_index()
    assert _ids(index, "1") == {"9"}  # what was read is kept
    assert index["members"]["1"]["history_incomplete"] is True
    assert "history_incomplete" not in index["members"]["2"]
    assert any(e["event"] == "blog_history_incomplete" for e in logs)

    soon = ListScraper({"1": [_entry("10", 10)], "2": []})
    with _at(5):
        _stage1(archive, soon)
    assert soon.asked["1"][0] is not None  # new posts only, not page 1 to the end
    index = archive.read_index()
    assert _ids(index, "1") == {"9", "10"}
    assert index["members"]["1"]["history_incomplete"] is True

    again = ListScraper({"1": [_entry("9", 9), _entry("8", 8)], "2": []})
    with _at(7):
        _stage1(archive, again)
        assert again.asked["1"] == (None, MAX_PAGES_SAFETY_CAP)
        index = archive.read_index()
        assert _ids(index, "1") == {"8", "9", "10"}
        assert index["members"]["1"]["history_incomplete"] is False

        third = ListScraper({"1": [], "2": []})
        _stage1(archive, third)
        assert third.asked["1"][0] is not None  # incremental again


def test_a_member_whose_first_page_failed_is_asked_again_at_the_next_sync(archive):
    _stage1(archive, ListScraper({"1": [aiohttp.ClientError("x")], "2": [_entry("5")]}))
    soon = ListScraper({"1": [_entry("9")], "2": []})
    _stage1(archive, soon)
    assert soon.asked["1"] == (None, MAX_PAGES_SAFETY_CAP)
    assert _ids(archive.read_index(), "1") == {"9"}


def test_a_failed_whole_read_is_remembered_even_when_every_member_failed(archive):
    archive.write_index([_blog_row("9", 9)], history_incomplete=True)
    listing = {"58": [_entry("9", 9), aiohttp.ClientError("x")]}
    first = ListScraper(listing)
    result = _stage1(archive, first)
    assert result["sync_failed"] is True
    assert first.asked["58"][0] is None
    assert archive.read_index().get("last_sync") is None

    second = ListScraper(listing)
    _stage1(archive, second)
    assert second.asked["58"][0] is not None  # not from page 1 to the end again


def test_an_incremental_read_ends_at_a_run_of_stored_posts(archive, monkeypatch):
    """A list whose dates do not end the read must not be walked to its end."""
    monkeypatch.setattr(bs, "KNOWN_ROWS_STOP", 3)
    archive.write_index([_blog_row(str(i), 9) for i in range(10)])
    scraper = ListScraper(
        {"58": [_entry("new", 10), *[_entry(str(i), 9) for i in range(10)]]}
    )
    _stage1(archive, scraper)
    assert scraper.given == 4
    assert "new" in _ids(archive.read_index(), "58")


def test_a_member_whose_first_request_failed_gets_the_whole_scan_next_time(archive):
    # As older versions stored it: an empty row and no mark.
    path = archive.svc.get_blog_index_path(SERVICE)
    path.parent.mkdir(parents=True)
    members = {
        "1": {"name": MEMBER, "blogs": []},
        "2": {"name": MEMBER, "blogs": [_blog_row("5")]},
    }
    path.write_text(json.dumps({"members": members}), encoding="utf-8")
    scraper = ListScraper({"1": [_entry("7")], "2": []})
    _stage1(archive, scraper)
    assert scraper.asked["1"] == (None, MAX_PAGES_SAFETY_CAP)


def test_an_incremental_read_goes_on_until_the_newest_stored_post(archive):
    """Five pages could end above the cursor and leave the posts between unread."""
    archive.write_index([_blog_row("5", 5)])
    scraper = ListScraper({"58": [_entry("6", 6)]})
    _stage1(archive, scraper)
    since, pages = scraper.asked["58"]
    assert since == datetime.fromisoformat("2026-01-05T10:00:00+09:00")
    assert pages == MAX_PAGES_SAFETY_CAP


def test_a_failed_incremental_read_does_not_move_the_cursor(archive):
    archive.write_index([_blog_row("5", 5)])
    scraper = ListScraper(
        {"58": [_entry("9", 9), aiohttp.ClientError("x")], "59": [_entry("1")]}
    )
    _stage1(archive, scraper)
    assert _ids(archive.read_index(), "58") == {"5"}


# --- BLOG-14 ------------------------------------------------------------------


def test_a_scan_that_found_no_member_is_a_failed_sync(archive):
    archive.write_index([_blog_row("1")])
    with capture_logs() as logs:
        result = _stage1(archive, ListScraper({}))
    assert result["sync_failed"] is True
    assert "last_sync" not in archive.read_index()
    assert any(e["event"] == "blog_sync_no_members" for e in logs)


def test_an_empty_member_list_still_backs_up_the_posts_already_known(archive):
    archive.write_index([_blog_row("1")])
    scraper = FakeScraper()
    scraper.get_members = AsyncMock(return_value={})
    with (
        patch.object(bs, "get_scraper", return_value=scraper),
        patch.object(bs, "fetch_official_image", Images()),
    ):
        asyncio.run(archive.svc.sync_full_backup(SERVICE))
    assert scraper.details == ["1"]
    assert (archive.folder("1") / "blog.json").exists()


# --- BLOG-1: photos that failed -----------------------------------------------


@pytest.mark.parametrize(
    "error",
    [
        TimeoutError(),
        aiohttp.ClientConnectionError("x"),
        RemoteImageRefused("status", status=503),
        RemoteImageRefused("status", status=429),
    ],
)
def test_a_photo_lost_to_a_passing_failure_is_fetched_by_a_backup_a_day_later(
    archive, error
):
    archive.write_index([_blog_row("1")])
    urls = [IMG.format("a"), IMG.format("b")]
    scraper = FakeScraper(images=urls)
    _stage2(archive, scraper, Images({urls[1]: error}))
    assert _stored(archive.folder("1"))["images_pending"] == 1

    images = Images()
    with _at(23):
        assert _stage2(archive, scraper, images)["total"] == 0
    assert images.calls == []
    with _at(25):
        stats = _stage2(archive, scraper, images)
    assert images.calls == [urls[1]]  # only the missing photo
    assert scraper.details == ["1"]  # the post's page is not read again
    assert stats["downloaded"] == 1
    stored = _stored(archive.folder("1"))
    assert [i["local_path"] for i in stored["images"]] == [
        "./images/img_0.jpg",
        "./images/img_1.jpg",
    ]
    assert stored["images_pending"] == 0
    assert stored["meta"]["title"] == "春の日記🌸 1"
    with _at(50):
        assert _stage2(archive, scraper, images)["total"] == 0


def test_a_photo_that_never_comes_is_asked_for_five_times_in_all(archive):
    archive.write_index([_blog_row("1")])
    url = IMG.format("a")
    images = Images({url: TimeoutError()})
    scraper = FakeScraper(images=[url])
    for day in range(9):
        for hour in (0, 1):  # a second backup soon after asks for nothing
            with _at(day * 25 + hour):
                _stage2(archive, scraper, images)
    assert len(images.calls) == bs.PHOTO_MAX_TRIES == 5
    assert _stored(archive.folder("1"))["images_pending"] == 0


def _store_gaps(archive, count: int, **slot) -> Path:
    archive.write_index([_blog_row("1")])
    folder = archive.folder("1")
    folder.mkdir(parents=True)
    gaps = [
        {"original_url": IMG.format(i), "local_path": None, **slot}
        for i in range(count)
    ]
    post = {
        "meta": {"title": "春"},
        "content": {"html": "<p>春</p>"},
        "images": gaps,
        "images_pending": 0,
    }
    (folder / "blog.json").write_text(
        json.dumps(post, ensure_ascii=False), encoding="utf-8"
    )
    return folder


def _open(archive, images) -> dict:
    """Open post ``1`` and let the photo pass it may have started end."""

    async def run():
        content = await archive.svc.get_blog_content(SERVICE, "1")
        await asyncio.gather(*bs._photo_repairs.values())
        return content

    with patch.object(bs, "fetch_official_image", images):
        return asyncio.run(run())


def test_opening_a_post_asks_for_photos_the_backup_gave_up_on(archive):
    folder = _store_gaps(archive, 1, retry=True, tries=5, tried_at=START.isoformat())
    images = Images()
    assert _stage2(archive, FakeScraper(), images)["total"] == 0
    content = _open(archive, images)
    assert content["content"]["html"] == "<p>春</p>"
    assert images.calls == [IMG.format(0)]
    assert _stored(folder)["images"][0]["local_path"] == "./images/img_0.jpg"
    _open(archive, images)
    assert len(images.calls) == 1  # nothing is missing any more


def test_opening_a_post_leaves_refused_photos_alone(archive):
    images = Images()
    _store_gaps(archive, 2)
    _open(archive, images)
    assert images.calls == []


@pytest.mark.parametrize(
    "error",
    [
        RemoteImageRefused("status", status=404),
        RemoteImageRefused("status", status=403),
        RemoteImageRefused("host"),
        RemoteImageRefused("too_large"),
    ],
)
def test_a_refused_photo_is_not_asked_for_again(archive, error):
    archive.write_index([_blog_row("1")])
    url = IMG.format("a")
    scraper = FakeScraper(images=[url])
    _stage2(archive, scraper, Images({url: error}))
    assert _stored(archive.folder("1"))["images"] == [
        {"original_url": url, "local_path": None}
    ]
    images = Images()
    assert _stage2(archive, scraper, images)["total"] == 0
    assert images.calls == []


def test_a_gap_from_an_older_version_is_tried_once(archive):
    archive.write_index([_blog_row("1")])
    url = IMG.format("a")
    folder = archive.folder("1")
    folder.mkdir(parents=True)
    old = {
        "meta": {"title": "昔の日記"},
        "content": {"html": "<p>昔</p>"},
        "images": [{"original_url": url, "local_path": None}],
    }
    (folder / "blog.json").write_text(
        json.dumps(old, ensure_ascii=False), encoding="utf-8"
    )
    images = Images({url: RemoteImageRefused("status", status=404)})
    scraper = FakeScraper()
    assert _stage2(archive, scraper, images)["total"] == 1
    assert _stage2(archive, scraper, images)["total"] == 0
    assert images.calls == [url] and scraper.details == []
    assert _stored(folder)["content"] == old["content"]


# --- BLOG-9: a damaged blog.json ----------------------------------------------


def _damage(archive, raw: bytes = b'{"meta": {"ti') -> Path:
    archive.write_index([_blog_row("1")])
    folder = archive.folder("1")
    folder.mkdir(parents=True)
    (folder / "blog.json").write_bytes(raw)
    return folder


@pytest.mark.parametrize("raw", [b"", b'{"meta": {"ti', b"\x00" * 64, b"\xff\xfe\xff"])
def test_a_damaged_post_is_downloaded_again_by_the_backup(archive, raw):
    folder = _damage(archive, raw)
    assert _stage2(archive, FakeScraper())["downloaded"] == 1
    assert _stored(folder)["content"]["html"] == "<p>おはよう🌤</p>"


def test_a_rebuilt_post_keeps_a_photo_the_site_no_longer_has(archive):
    folder = _damage(archive)
    (folder / "images").mkdir()
    (folder / "images" / "img_0.jpg").write_bytes(b"kept")
    url = IMG.format("a")
    images = Images({url: RemoteImageRefused("status", status=404)})
    _stage2(archive, FakeScraper(images=[url]), images)
    assert _stored(folder)["images"] == [
        {"original_url": url, "local_path": "./images/img_0.jpg"}
    ]
    assert (folder / "images" / "img_0.jpg").read_bytes() == b"kept"


def test_a_post_that_cannot_be_reached_right_now_is_left_alone(archive, monkeypatch):
    """A locked file or a drive that went away says nothing about the post."""
    folder = _damage(archive, b"{}")
    real = Path.stat

    def locked(self, **kwargs):
        if self.name == "blog.json":
            raise PermissionError(13, "locked")
        return real(self, **kwargs)

    monkeypatch.setattr(Path, "stat", locked)
    assert bs._download_reason(folder, None, 0.0) == (None, None)
    monkeypatch.setattr(Path, "stat", real)
    monkeypatch.setattr(bs, "_read_blog_json", _raise_locked)
    assert bs._download_reason(folder, None, 0.0) == (None, None)


def _raise_locked(_path):
    raise PermissionError(13, "locked")


def test_a_stored_post_is_read_once_for_all_later_backups(archive, monkeypatch):
    archive.write_index([_blog_row("1"), _blog_row("2")])
    _stage2(archive, FakeScraper())
    reads, real = [], bs._read_blog_json
    monkeypatch.setattr(
        bs, "_read_blog_json", lambda path: (reads.append(path), real(path))[1]
    )
    _stage2(archive, FakeScraper())
    assert len(reads) == 2
    archive.svc = BlogService()  # nothing is kept in memory: as after a restart
    _stage2(archive, FakeScraper())
    assert len(reads) == 2

    (archive.folder("1") / "blog.json").write_bytes(b'{"meta')
    assert _stage2(archive, FakeScraper())["downloaded"] == 1  # a change is seen


def test_a_stop_ends_the_look_through_the_stored_posts(archive, monkeypatch):
    archive.write_index([_blog_row("1")])
    _stage2(archive, FakeScraper())
    monkeypatch.setattr(bs, "_read_blog_json", _raise_locked)
    looked = []
    monkeypatch.setattr(bs, "_download_reason", lambda *a: looked.append(a))
    stop = threading.Event()
    stop.set()
    index = archive.read_index()
    assert archive.svc.build_download_queue(SERVICE, index, cancel_event=stop) == []
    assert looked == []


# --- BLOG-5: one walk of a Nogizaka member's list ------------------------------


class NogizakaScraper:
    """Gives full posts from the list; ``get_blog_detail`` (a walk per post) must
    not be used. An error in ``listing`` is raised after the entries before it; a
    ``SkippedPost`` goes to the caller's ``skipped`` list."""

    def __init__(self, listing):
        self.listing = listing
        self.walks = 0
        self.given: list[str] = []

    async def get_blogs(self, _member_id, since_date=None, *, skipped=None):
        self.walks += 1
        for item in self.listing:
            if isinstance(item, Exception):
                raise item
            if isinstance(item, SkippedPost):
                skipped.append(item)
                continue
            self.given.append(item.id)
            yield item

    async def get_blog_detail(self, blog_id, member_id=None):
        raise AssertionError("one list walk per post")


def _full(blog_id: str, day: int) -> SimpleNamespace:
    entry = _entry(blog_id, day)
    entry.content = f"<p>{blog_id}🌙</p>"
    return entry


def test_a_nogizaka_members_posts_come_from_one_walk_of_her_list(nogizaka):
    nogizaka.write_index([_blog_row(str(d), d) for d in (20, 19, 18)])
    listing = [_full(str(d), d) for d in range(25, 0, -1)]
    scraper = NogizakaScraper(listing)
    stats = _stage2(nogizaka, scraper)
    assert (stats["downloaded"], stats["failed"]) == (3, 0)
    assert scraper.walks == 1
    assert scraper.given[-1] == "18"  # it ends with the last queued post
    assert _stored(nogizaka.folder("19", 19))["content"]["html"] == "<p>19🌙</p>"
    assert _stage2(nogizaka, scraper)["total"] == 0
    assert scraper.walks == 1


def test_a_nogizaka_post_her_list_does_not_give_is_not_looked_for_every_time(nogizaka):
    nogizaka.write_index([_blog_row("gone", 20)])
    scraper = NogizakaScraper([_full(str(d), d) for d in range(25, 0, -1)])
    assert _stage2(nogizaka, scraper)["failed"] == 1
    assert len(scraper.given) < 25  # it ends a day past the post's date
    row = nogizaka.read_index()["members"]["58"]["blogs"][0]
    assert "removed" not in row  # not listed is no proof that it is gone
    with _at(5):
        assert _stage2(nogizaka, scraper)["total"] == 0
    assert scraper.walks == 1
    for run in range(1, 9):
        with _at(run * 7):
            _stage2(nogizaka, scraper)
    assert scraper.walks == bs.POST_MAX_MISSES


def test_a_nogizaka_walk_cut_short_keeps_what_it_gave_and_waits(nogizaka):
    nogizaka.write_index([_blog_row("20", 20), _blog_row("5", 5)])
    cut = NogizakaScraper([_full("20", 20), aiohttp.ClientError("x")])
    stats = _stage2(nogizaka, cut)
    assert (stats["downloaded"], stats["failed"]) == (1, 1)
    rows = {b["id"]: b for b in nogizaka.read_index()["members"]["58"]["blogs"]}
    assert rows["5"]["list_misses"] == 0  # the walk never came to its date
    whole = NogizakaScraper([_full("20", 20), _full("5", 5)])
    with _at(1):
        assert _stage2(nogizaka, whole)["total"] == 0
    with _at(7):
        assert _stage2(nogizaka, whole)["downloaded"] == 1


def test_opening_a_damaged_post_fetches_it_again(archive, monkeypatch):
    folder = _damage(archive)
    monkeypatch.setattr(bs, "_queue_search_index", lambda service: None)
    with (
        patch.object(bs, "get_scraper", return_value=FakeScraper()),
        capture_logs() as logs,
    ):
        content = asyncio.run(archive.svc.get_blog_content(SERVICE, "1"))
    assert content["content"]["html"] == "<p>おはよう🌤</p>"
    assert _stored(folder)["meta"]["id"] == "1"
    assert any(e["event"] == "blog_json_damaged" for e in logs)


# --- BLOG-10: the member list offline -----------------------------------------


@pytest.mark.parametrize(
    "error", [aiohttp.ClientConnectionError("x"), TimeoutError(), OSError("x")]
)
def test_the_member_list_is_served_from_disk_when_the_site_is_unreachable(
    archive, error
):
    members = [{"id": "58", "name": MEMBER, "thumbnail": "58.jpg"}]
    scraper = SimpleNamespace(get_members_with_thumbnails=AsyncMock(side_effect=error))

    async def run():
        await archive.svc._save_members_cache(
            SERVICE, {"hash": "h", "members": members}
        )
        return await archive.svc.get_members_with_thumbnails(SERVICE)

    with patch.object(bs, "get_scraper", return_value=scraper):
        assert asyncio.run(run()) == members


def test_an_unreachable_site_without_a_copy_is_still_an_error(archive):
    scraper = SimpleNamespace(
        get_members_with_thumbnails=AsyncMock(
            side_effect=aiohttp.ClientConnectionError("x")
        )
    )
    with (
        patch.object(bs, "get_scraper", return_value=scraper),
        pytest.raises(aiohttp.ClientConnectionError),
    ):
        asyncio.run(archive.svc.get_members_with_thumbnails(SERVICE))


# --- BLOG-16: writes stay off the event loop ----------------------------------


def test_a_locked_file_is_retried_off_the_event_loop(tmp_path, monkeypatch):
    real, tries, slept_on = os.replace, [], []

    def locked_twice(src, dst):
        tries.append(1)
        if len(tries) < 3:
            raise PermissionError(13, "locked")
        real(src, dst)

    monkeypatch.setattr(bs.os, "replace", locked_twice)
    monkeypatch.setattr(
        bs.time, "sleep", lambda _s: slept_on.append(threading.get_ident())
    )
    asyncio.run(BlogService()._atomic_write(tmp_path / "日記.json", "春🌸"))
    assert (tmp_path / "日記.json").read_text(encoding="utf-8") == "春🌸"
    assert len(slept_on) == 2 and threading.get_ident() not in slept_on


def test_a_cancelled_write_ends_before_its_caller(tmp_path, monkeypatch):
    """An abandoned backup must not leave a thread writing into the archive."""
    started, release = threading.Event(), threading.Event()
    real = bs._write_file_atomic

    def slow(path, data):
        started.set()
        release.wait(timeout=5)
        real(path, data)

    monkeypatch.setattr(bs, "_write_file_atomic", slow)
    target = tmp_path / "a.json"

    async def run():
        task = asyncio.create_task(BlogService()._atomic_write(target, "x"))
        assert await asyncio.to_thread(started.wait, 5)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        # Only the caller is a task: the shutdown cancels every task of the loop.
        assert asyncio.all_tasks() == {asyncio.current_task(), task}
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert target.read_text(encoding="utf-8") == "x"

    asyncio.run(run())


def test_text_is_flushed_to_disk_and_photos_are_not(tmp_path, monkeypatch):
    flushed = []
    monkeypatch.setattr(bs.os, "fsync", flushed.append)
    bs._write_file_atomic(tmp_path / "img_0.jpg", b"jpeg")
    assert flushed == []
    bs._write_file_atomic(tmp_path / "blog.json", "春🌸")
    assert len(flushed) == 1


# --- BLOG-19: a clear that was cut off ----------------------------------------


def test_an_index_left_aside_by_a_crash_is_put_back(archive):
    archive.write_index([{**_blog_row("1"), "removed": True}])
    archive.index_path.replace(archive.stash_path)
    archive.index_path.parent.rmdir()
    index = asyncio.run(archive.svc.load_blog_index(SERVICE))
    assert _ids(index, "58") == {"1"}
    assert _ids(archive.read_index(), "58") == {"1"}
    assert not archive.stash_path.exists()


def test_an_index_left_aside_is_joined_with_the_one_written_since(archive):
    archive.write_index([{**_blog_row("1"), "removed": True}])
    archive.index_path.replace(archive.stash_path)
    archive.write_index([_blog_row("1"), _blog_row("2")])
    index = asyncio.run(archive.svc.load_blog_index(SERVICE))
    rows = {b["id"]: b.get("removed") for b in index["members"]["58"]["blogs"]}
    assert rows == {"1": True, "2": None}
    assert not archive.stash_path.exists()


def test_the_index_stays_readable_while_the_cache_is_cleared(archive, monkeypatch):
    archive.write_index([_blog_row("1")])
    archive.folder("1").mkdir(parents=True)
    seen, real = [], bs.shutil.rmtree

    def rmtree(path):
        seen.append(bs._load_index_shared(SERVICE, archive.index_path))
        seen.append(archive.stash_path.exists())
        real(path)

    monkeypatch.setattr(bs.shutil, "rmtree", rmtree)
    monkeypatch.setattr(bs, "get_blog_backup_manager", BlogBackupManager)
    asyncio.run(archive.svc.clear_cache(SERVICE))
    assert _ids(seen[0], "58") == {"1"}
    assert seen[1] is True  # a clear in progress is not taken for a crash
    assert not archive.folder("1").exists()
    assert _ids(archive.read_index(), "58") == {"1"}


# --- BLOG-13: the index is parsed once, off the event loop --------------------


def test_the_index_is_parsed_once_until_it_changes(archive, monkeypatch):
    archive.write_index([_blog_row("1")])
    parsed_on, real = [], bs._parse_index

    def parse(path):
        parsed_on.append(threading.get_ident())
        return real(path)

    monkeypatch.setattr(bs, "_parse_index", parse)

    async def run():
        for _ in range(5):  # as five photos of a post would
            index = await archive.svc.load_blog_index(SERVICE)
        assert len(parsed_on) == 1
        assert threading.get_ident() not in parsed_on
        new = {"members": {"58": {"name": MEMBER, "blogs": [_blog_row("2")]}}}
        await archive.svc.save_blog_index(SERVICE, new)
        assert _ids(index, "58") == {"1"}
        assert _ids(await archive.svc.load_blog_index(SERVICE), "58") == {"1", "2"}

    asyncio.run(run())


def test_a_sync_does_not_change_the_index_readers_hold(archive):
    archive.write_index([_blog_row("1", 1)])
    held = asyncio.run(archive.svc.load_blog_index(SERVICE))
    _stage1(archive, ListScraper({"58": [_entry("2", 2)]}))
    assert _ids(held, "58") == {"1"}
    assert _ids(archive.read_index(), "58") == {"1", "2"}


# --- BLOG-15: no exception text in the log ------------------------------------

SECRET = "C:\\Users\\someone\\blogs"


@pytest.mark.parametrize(
    "http,url,method",
    [
        ("get", "recent?service=hinatazaka46", "get_recent_posts"),
        (
            "get",
            "members-with-thumbnails?service=hinatazaka46",
            "get_members_with_thumbnails",
        ),
        ("get", "list?service=hinatazaka46&member_id=58", "get_blog_list"),
        ("get", "content?service=hinatazaka46&blog_id=1", "get_blog_content"),
        ("get", "cache-size?service=hinatazaka46", "get_cache_size"),
        ("get", "cache-stats?service=hinatazaka46", "get_cache_stats"),
        ("delete", "cache?service=hinatazaka46", "clear_cache"),
        ("post", "sync?service=hinatazaka46", "sync_blog_metadata"),
    ],
)
def test_a_failed_blog_route_logs_the_error_type_only(http, url, method):
    from backend.api import blogs

    with (
        patch.object(
            blogs.blog_service, method, AsyncMock(side_effect=OSError(SECRET))
        ),
        capture_logs() as logs,
    ):
        response = getattr(TestClient(app), http)(f"/api/blogs/{url}")
    assert response.status_code == 500
    (event,) = [e for e in logs if e.get("error_type") == "OSError"]
    assert " " not in event["event"]
    assert "someone" not in repr(logs)


@pytest.mark.parametrize("action", ["start", "stop"])
def test_a_failed_backup_route_logs_the_error_type_only(action):
    from backend.api import blogs

    with (
        patch.object(blogs, "get_blog_backup_manager", side_effect=OSError(SECRET)),
        capture_logs() as logs,
    ):
        response = TestClient(app).post(
            f"/api/blogs/backup/{action}?services={SERVICE}"
        )
    assert response.status_code == 500
    assert f"blog_backup_{action}_failed" in [e["event"] for e in logs]
    assert "someone" not in repr(logs)


def test_the_service_logs_error_types_only(archive, monkeypatch):
    async def run_backup():
        event = threading.Event()
        manager = BlogBackupManager()
        monkeypatch.setattr(
            BlogService, "sync_full_backup", AsyncMock(side_effect=OSError(SECRET))
        )
        await manager._run_backup(SERVICE, event)
        monkeypatch.setattr(BlogService, "sync_full_backup", AsyncMock(return_value={}))
        with patch(
            "backend.services.search_service.get_search_service",
            side_effect=OSError(SECRET),
        ):
            await manager._run_backup(SERVICE, event)

    archive.write_index([])
    archive.svc.get_members_cache_path(SERVICE).parent.mkdir(parents=True)
    archive.svc.get_members_cache_path(SERVICE).write_text("{}", encoding="utf-8")
    with (
        patch("backend.services.media_pregen.request"),
        patch.object(bs.aiofiles, "open", side_effect=OSError(SECRET)),
        patch.object(bs, "_load_index_shared", side_effect=OSError(SECRET)),
        capture_logs() as logs,
    ):
        asyncio.run(archive.svc.load_blog_index(SERVICE))
        asyncio.run(archive.svc._load_members_cache(SERVICE))
        asyncio.run(run_backup())
    assert {
        "blog_index_load_failed",
        "members_cache_load_failed",
        "blog_backup_failed",
        "blog_search_index_failed",
    } <= {e["event"] for e in logs}
    assert "someone" not in repr(logs)


# --- SRCH-5: posts cached by reading become searchable ------------------------


@pytest.fixture
def search(monkeypatch):
    """A stub search service, and no wait before indexing."""
    stub = SimpleNamespace(
        index_blogs_for_service=AsyncMock(return_value=1), build_full_index=AsyncMock()
    )
    monkeypatch.setattr(bs, "SEARCH_INDEX_DELAY_S", 0)
    monkeypatch.setattr(bs, "_search_index_waiting", {})
    monkeypatch.setattr(
        "backend.services.search_service.get_search_service", lambda: stub
    )
    return stub


async def _until_indexed(search) -> None:
    async with asyncio.timeout(5):
        while not search.index_blogs_for_service.await_count:
            await asyncio.sleep(0)


def test_a_post_cached_by_reading_is_indexed_for_search(archive, search):
    archive.write_index([_blog_row("1")])

    async def run():
        await archive.svc.get_blog_content(SERVICE, "1")
        await _until_indexed(search)
        await archive.svc.get_blog_content(SERVICE, "1")  # cached: nothing to index
        assert bs._search_index_waiting == {}

    with patch.object(bs, "get_scraper", return_value=FakeScraper()):
        asyncio.run(run())
    search.index_blogs_for_service.assert_awaited_once_with(SERVICE)
    search.build_full_index.assert_not_awaited()


def test_posts_opened_in_a_row_share_one_search_update(search):
    async def run():
        bs._queue_search_index(SERVICE)
        waiting = bs._search_index_waiting[SERVICE]
        bs._queue_search_index(SERVICE)
        assert bs._search_index_waiting[SERVICE] is waiting
        await waiting

    asyncio.run(run())
    search.index_blogs_for_service.assert_awaited_once_with(SERVICE)


def test_a_failed_search_update_is_logged_and_the_post_still_opens(monkeypatch):
    monkeypatch.setattr(bs, "SEARCH_INDEX_DELAY_S", 0)
    with (
        patch(
            "backend.services.search_service.get_search_service",
            side_effect=OSError(SECRET),
        ),
        capture_logs() as logs,
    ):
        asyncio.run(bs._index_blogs_for_search(SERVICE))
    assert {
        "event": "blog_search_index_failed",
        "service": SERVICE,
        "error_type": "OSError",
        "log_level": "warning",
    } in logs
    assert "someone" not in repr(logs)


def test_no_search_update_starts_during_shutdown(monkeypatch):
    monkeypatch.setattr(bs, "SEARCH_INDEX_DELAY_S", 0)
    monkeypatch.setattr(bs, "is_shutting_down", lambda: True)
    with patch("backend.services.search_service.get_search_service") as search:
        asyncio.run(bs._index_blogs_for_search(SERVICE))
    search.assert_not_called()


# --- Round 3: how many requests a site gets, counted at the client -------------
#
# These tests use pysaka's own scrapers on a stubbed ``aiohttp.ClientSession``,
# so every request of a run is counted where it would leave the app.

AT_ONCE = bs.REQUESTS_AT_ONCE


class Site:
    """The Hinatazaka site: ``posts`` maps a member id to her days, newest first.

    ``fail`` maps ``members``, ``list``, ``post`` or ``photo`` to an HTTP status,
    an exception, or a function of the request's key giving either (or ``None``).
    """

    PER_PAGE = 10

    def __init__(self, posts: dict[str, list[int]], fail=None):
        self.posts = posts
        self.fail = fail or {}
        self.calls: list[tuple[str, str]] = []
        self.open = 0
        self.most_open = 0

    def count(self, kind: str) -> int:
        return sum(1 for k, _ in self.calls if k == kind)

    def __call__(self, **_kwargs):  # aiohttp.ClientSession(connector=...)
        return self

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_exc):
        return False

    def get(self, url, params=None, **_kwargs):
        return _Request(self, *self._route(str(url), params or {}))

    def _route(self, url: str, params: dict) -> tuple[str, str]:
        if "/diary/member/list" in url:
            return "list", f"{params['ct']}/{params['page']}"
        if "/diary/member" in url:
            return "members", ""
        if match := re.search(r"/detail/(\w+)", url):
            return "post", match.group(1)
        return "photo", url

    def body(self, kind: str, key: str) -> str:
        if kind == "members":
            return "".join(
                f'<a href="/s/official/diary/member/list?ct={mid}">{_name(mid)}</a>'
                for mid in self.posts
            )
        if kind == "list":
            member, page = key.split("/")
            start = int(page) * self.PER_PAGE
            return "".join(
                '<div class="p-blog-article">'
                f'<a href="/s/official/diary/detail/{member}{day:03d}">続きを読む</a>'
                f'<div class="c-blog-article__title">日記🌸 {day}</div>'
                f'<div class="c-blog-article__date">{_day(day):%Y.%m.%d} 10:00</div>'
                '<img src="https://cdn.hinatazaka46.com/files/t.jpg"></div>'
                for day in self.posts[member][start : start + self.PER_PAGE]
            )
        if kind == "post":
            return (
                '<div class="c-blog-article__text"><p>おはよう🌤</p>'
                f'<img src="https://cdn.hinatazaka46.com/files/{key}.jpg"></div>'
            )
        return "jpeg"


class _Request:
    def __init__(self, site: Site, kind: str, key: str):
        self.site, self.kind, self.key = site, kind, key
        self.url = "https://www.hinatazaka46.com/x"
        self.headers = {"Content-Type": "image/jpeg"}
        self.content_length = None
        self.content = self

    async def __aenter__(self):
        site = self.site
        site.calls.append((self.kind, self.key))
        site.open += 1
        site.most_open = max(site.most_open, site.open)
        try:
            await asyncio.sleep(0)  # let the other requests of the run come up
            outcome = site.fail.get(self.kind)
            if callable(outcome) and not isinstance(outcome, type):
                outcome = outcome(self.key)
            if isinstance(outcome, Exception):
                raise outcome
        except BaseException:
            site.open -= 1
            raise
        self.status = outcome or 200
        return self

    async def __aexit__(self, *_exc):
        self.site.open -= 1
        return False

    async def read(self) -> bytes:
        if "body" in self.site.fail:  # the answer began and broke off
            raise self.site.fail["body"]
        return self.site.body(self.kind, self.key).encode("utf-8")

    async def text(self) -> str:
        return (await self.read()).decode("utf-8")

    async def iter_chunked(self, _size):
        yield await self.read()


def _name(member_id: str) -> str:
    return f"空野 ひかり{member_id}"


def _day(day: int) -> datetime:
    return datetime(2025, 1, 1) + timedelta(days=day)


def _stored_row(member: str, day: int) -> dict:
    row = _blog_row(f"{member}{day:03d}")
    row["published_at"] = f"{_day(day):%Y-%m-%d}T10:00:00+09:00"
    return row


@pytest.fixture
def site(archive, monkeypatch):
    """``site(posts, fail)`` puts a stub site in place; ``store`` writes the index."""
    import pysaka.blog.hinatazaka as hinatazaka

    monkeypatch.setattr(hinatazaka, "PAGE_DELAY", 0)

    def put(posts, fail=None) -> Site:
        stub = Site(posts, fail)
        monkeypatch.setattr(bs.aiohttp, "ClientSession", stub)
        return stub

    def store(posts, **member):
        archive.index_path.parent.mkdir(parents=True, exist_ok=True)
        rows = {
            mid: {
                "name": _name(mid),
                "blogs": [_stored_row(mid, d) for d in days],
                **member,
            }
            for mid, days in posts.items()
        }
        archive.index_path.write_text(
            json.dumps({"members": rows}, ensure_ascii=False), encoding="utf-8"
        )

    put.store = store
    return put


def _backup(archive) -> dict:
    return asyncio.run(BlogService().sync_full_backup(SERVICE))


def _visit(archive) -> dict:
    """What a visit to the feed starts."""
    return asyncio.run(BlogService().sync_blog_metadata(SERVICE))


def _restart() -> None:
    bs._stand_downs.clear()
    bs._guessed_stand_downs.clear()
    bs._list_check_holds.clear()
    bs._photo_repaired_at.clear()


def _stand_down(archive) -> dict:
    return archive.read_index()["stand_down"]


FORTY = {f"{i}": [9, 8] for i in range(10, 50)}


def test_count_a_sync_with_nothing_new(archive, site):
    site.store(FORTY)
    stub = site(FORTY)
    _visit(archive)
    assert len(stub.calls) == 41  # the member list, and one page each
    assert stub.most_open <= AT_ONCE


def test_count_a_first_backup_and_the_one_after_it(archive, site):
    posts = {"58": list(range(30, 0, -1))}
    stub = site(posts)
    _backup(archive)
    # 3 list pages and the empty one after them, 30 posts, 30 photos.
    assert [stub.count(k) for k in ("members", "list", "post", "photo")] == [
        1,
        4,
        30,
        30,
    ]
    again = site(posts)
    _backup(archive)
    assert (again.count("post"), again.count("photo")) == (0, 0)


def test_count_the_gaps_of_an_older_version(archive, site):
    """The first backup after the update: one request per empty slot, once."""
    site.store({"58": [3, 2, 1]})
    for day in (3, 2, 1):
        folder = archive.svc.get_blog_cache_path(
            SERVICE, _name("58"), f"58{day:03d}", f"{_day(day):%Y%m%d}"
        )
        folder.mkdir(parents=True)
        url = f"https://cdn.hinatazaka46.com/files/{day}.jpg"
        old = {
            "meta": {},
            "content": {"html": "<p>昔</p>"},
            "images": [{"original_url": url, "local_path": None}],
        }
        (folder / "blog.json").write_text(
            json.dumps(old, ensure_ascii=False), encoding="utf-8"
        )
    stub = site({"58": [3, 2, 1]}, {"photo": 404})
    _backup(archive)
    _backup(archive)
    assert (stub.count("photo"), stub.count("post")) == (3, 0)


@pytest.mark.parametrize("error", [500, TimeoutError()])
def test_count_photos_that_always_fail(archive, site, error):
    days = list(range(40, 0, -1))
    stub = site({"58": days}, {"photo": error})
    _backup(archive)
    most = bs.FAILURES_PER_RUN + AT_ONCE
    assert 1 <= stub.count("photo") <= most
    before = len(stub.calls)
    _backup(archive)
    assert len(stub.calls) == before  # stood down for an hour
    for run in range(1, 5):
        before = stub.count("photo")
        with _at(run * 25):
            _backup(archive)
        assert stub.count("photo") - before <= most


@pytest.mark.parametrize("status", [429, 503])
def test_count_photos_of_new_posts_after_a_push_back(archive, site, status):
    posts = {"58": list(range(30, 0, -1))}
    stub = site(posts, {"photo": status})
    _backup(archive)
    assert 1 <= stub.count("photo") <= AT_ONCE
    assert stub.count("post") < 30  # nor are the pages of the other posts
    stored = list(archive.index_path.parent.glob("*/*/blog.json"))
    assert len(stored) == stub.count("post")  # a page that came is kept
    for path in stored:
        (slot,) = json.loads(path.read_text(encoding="utf-8"))["images"]
        assert slot["retry"] is True and slot["tries"] in (0, 1)

    before = len(stub.calls)
    with _at(0.5):
        _backup(archive)
        _visit(archive)
    assert len(stub.calls) == before
    well = site(posts)
    with _at(26):
        _backup(archive)
    assert well.count("post") == 30 - len(stored)
    assert well.count("photo") == 30


@pytest.mark.parametrize("error", [500, TimeoutError(), aiohttp.ClientError("x")])
@pytest.mark.parametrize("members", [None, 500])
def test_count_post_pages_that_always_fail(archive, site, error, members):
    """With and without a member list: that one failing must not open the way."""
    posts = {"58": list(range(50, 0, -1))}
    site.store(posts)
    stub = site(posts, {"post": error, "members": members})
    _backup(archive)
    assert 1 <= stub.count("post") <= bs.FAILURES_IN_A_ROW + AT_ONCE
    before = len(stub.calls)
    for _ in range(3):
        _backup(archive)
    assert len(stub.calls) == before
    assert _stand_down(archive)["consecutive"] == 0
    failed = set(k for kind, k in stub.calls if kind == "post")
    with _at(1.1):
        _backup(archive)
    assert stub.count("post") <= 2 * (bs.FAILURES_IN_A_ROW + AT_ONCE)
    assert len(failed) >= bs.FAILURES_IN_A_ROW - 1  # the member list may be one


def test_count_one_post_that_always_fails(archive, site):
    """Too few failures to end a run, so the post itself has to wait."""
    posts = {"58": [3, 2, 1]}
    stub = site(posts, {"post": lambda key: 500 if key == "58002" else None})
    _backup(archive)
    _backup(archive)
    assert [k for kind, k in stub.calls if kind == "post"].count("58002") == 1
    with _at(1.5):
        _backup(archive)
    assert [k for kind, k in stub.calls if kind == "post"].count("58002") == 2


def test_count_a_site_that_answers_503_to_everything(archive, site):
    site.store({"58": list(range(50, 0, -1))})
    down = dict.fromkeys(("members", "list", "post", "photo"), 503)
    stub = site({"58": []}, down)
    for hour in range(48):
        with _at(hour + 0.01 * hour):
            _backup(archive)
    # At 0 h, after 1 h, 6 h more and 24 h more: one request each time.
    assert stub.calls == [("members", "")] * 4
    assert _stand_down(archive)["consecutive"] == 4


def test_count_a_history_whose_list_always_fails(archive, site):
    """Posts stored: the whole read waits 6 h, then a week every time."""
    days = list(range(30, 0, -1))
    site.store({"58": days[:10]}, history_incomplete=True)
    stub = site({"58": days}, {"list": lambda key: 500 if key == "58/2" else None})
    whole = []
    for hour in (0, 5, 7, 31, 100, 174, 176):
        before = stub.count("list")
        with _at(hour):
            _visit(archive)
        if stub.count("list") - before == 3:
            whole.append(hour)
    assert whole == [0, 7, 176]
    row = archive.read_index()["members"]["58"]
    assert row["history_incomplete"] is True
    assert len(row["blogs"]) == 20  # what could be read is there


def test_count_a_member_with_nothing_stored_whose_first_page_fails(archive, site):
    site.store({"57": [9, 8]})
    posts = {"57": [9, 8], "58": [9, 8]}
    stub = site(posts, {"list": lambda key: 500 if key == "58/0" else None})
    for _ in range(3):
        _visit(archive)
    assert [k for kind, k in stub.calls if kind == "list"].count("58/0") == 3
    site(posts)
    _visit(archive)
    assert _ids(archive.read_index(), "58") == {"58009", "58008"}


@pytest.mark.parametrize("answer", [503, 500, "empty"])
def test_an_empty_answer_keeps_the_history_mark(archive, site, answer):
    site.store({"58": [30, 29]}, history_incomplete=True)
    if answer == "empty":
        site({"58": []})
    else:
        site({"58": [30, 29, 1]}, {"list": answer})
    _visit(archive)
    assert archive.read_index()["members"]["58"]["history_incomplete"] is True
    site({"58": [30, 29, 1]})
    with _at(7):
        _visit(archive)
    row = archive.read_index()["members"]["58"]
    assert row["history_incomplete"] is False
    assert len(row["blogs"]) == 3


def test_a_history_whose_oldest_post_left_the_site_is_whole_the_second_time(
    archive, site
):
    site.store({"58": [30, 1]}, history_incomplete=True)
    site({"58": [30, 29]})
    marks = []
    for hour in (0, 7):
        with _at(hour):
            _visit(archive)
        marks.append(archive.read_index()["members"]["58"]["history_incomplete"])
    assert marks == [True, False]


def test_a_first_read_cut_by_a_bad_page_is_marked(archive, site):
    """The scraper ends the list there without a word; the gate saw the answer."""
    days = list(range(30, 0, -1))
    site({"57": [1], "58": days}, {"list": lambda k: 500 if k == "58/1" else None})
    _visit(archive)
    index = archive.read_index()
    assert index["members"]["58"]["history_incomplete"] is True
    assert "history_incomplete" not in index["members"]["57"]


def test_new_posts_above_a_page_that_failed_do_not_move_the_cursor(archive, site):
    site.store({"57": [1], "58": [5]})
    days = list(range(30, 0, -1))
    fail = {"list": lambda k: 500 if k == "58/1" else None}
    site({"57": [1], "58": days}, fail)
    _visit(archive)
    assert _ids(archive.read_index(), "58") == {"58005"}


def _store_opened(archive, count: int) -> Path:
    folder = _store_gaps(archive, count, retry=True, tries=1)
    _restart()
    return folder


def _open_on(archive) -> None:
    async def run():
        await archive.svc.get_blog_content(SERVICE, "1")
        await asyncio.gather(*bs._photo_repairs.values())

    asyncio.run(run())


def test_count_opening_a_post_with_missing_photos(archive, site):
    folder = _store_opened(archive, 12)
    stub = site({"58": []}, {"photo": 404})
    _open_on(archive)
    assert stub.count("photo") == 12
    assert stub.most_open <= bs.PHOTO_REPAIR_PARALLEL
    assert len(stub.calls) == 12
    assert all("retry" not in slot for slot in _stored(folder)["images"])


@pytest.mark.parametrize("error,most", [(429, 3), (503, 3), (500, 5 + 3)])
def test_count_opening_a_post_on_a_failing_site(archive, site, error, most):
    folder = _store_opened(archive, 12)
    stub = site({"58": []}, {"photo": error})
    _open_on(archive)
    first = stub.count("photo")
    assert 1 <= first <= most
    _open_on(archive)
    assert stub.count("photo") == first  # opened again soon after: nothing
    with _at(0.5):
        _open_on(archive)
    assert stub.count("photo") <= 2 * most
    assert "stand_down" not in archive.read_index()  # it starts none
    # and it does not use up the tries of the backups
    assert {slot["tries"] for slot in _stored(folder)["images"]} == {1}


def test_opening_a_post_is_let_out_during_a_stand_down_and_extends_nothing(
    archive, site
):
    site.store({"58": [2, 1]})
    site({"58": [2, 1]}, {"members": 429})
    _backup(archive)
    before = _stand_down(archive)
    stub = site({"58": [2, 1]}, {"photo": 429})
    asyncio.run(archive.svc.get_blog_content(SERVICE, "58002"))
    assert [kind for kind, _ in stub.calls] == ["post", "photo"]
    assert _stand_down(archive) == before


def test_the_stand_down_grows_survives_a_restart_and_is_reset(archive, site):
    posts = {"58": [2, 1]}
    site.store(posts)
    hours, now = [], 0.0
    with capture_logs() as logs:
        for _ in range(4):
            stub = site(posts, {"list": 429})
            with _at(now):
                _visit(archive)
            assert stub.count("list") == 1
            step = [e for e in logs if e["event"] == "blog_stand_down_started"][-1]
            hours.append(step["hours"])
            _restart()
            with _at(now + step["hours"] - 0.1):
                assert _visit(archive)["sync_failed"] is True
            assert stub.count("list") == 1
            now += step["hours"] + 0.1
    assert hours == [1, 6, 24, 24]
    started = [e for e in logs if e["event"] == "blog_stand_down_started"]
    assert [e["consecutive"] for e in started] == [1, 2, 3, 4]
    assert {(e["service"], e["status"]) for e in started} == {(SERVICE, 429)}
    skipped = [e for e in logs if e["event"] == "blog_requests_skipped"]
    assert "stand_down" in {e["reason"] for e in skipped}

    site(posts)
    with _at(now):
        _visit(archive)
    assert _stand_down(archive) == {"until": None, "consecutive": 0}


def test_an_unreadable_state_stands_down_for_an_hour(archive, site):
    archive.index_path.parent.mkdir(parents=True)
    archive.index_path.write_bytes(b'{"members": {')
    stub = site({"58": [2, 1]})
    with capture_logs() as logs:
        assert _backup(archive) == {"sync_failed": True}
    assert stub.calls == []
    (started,) = [e for e in logs if e["event"] == "blog_stand_down_started"]
    assert (started["reason"], started["hours"]) == ("state_unreadable", 1)
    (copy,) = archive.index_path.parent.glob("index.json.corrupt-*")
    assert copy.read_bytes() == b'{"members": {'  # moved, never written over
    with _at(1.5):
        _backup(archive)
    assert stub.calls != []


# --- Round 4 ------------------------------------------------------------------


def test_posts_that_always_fail_do_not_block_the_ones_behind_them(archive, site):
    """Five bad posts at the head of the queue, five good ones after them."""
    posts = {"58": list(range(10, 0, -1))}
    site.store(posts)
    bad = {f"58{day:03d}" for day in range(6, 11)}
    good = {f"58{day:03d}" for day in range(1, 6)}
    stub = site(posts, {"post": lambda key: 500 if key in bad else None})

    def stored() -> set[str]:
        found = archive.index_path.parent.glob("*/*/blog.json")
        return {path.parent.name.split("_")[-1] for path in found}

    with capture_logs() as logs:
        for hour in range(24):
            with _at(hour * 1.01):
                _backup(archive)
            if hour == 1:
                assert stored() == good
    asked = [key for kind, key in stub.calls if kind == "post"]
    # 1 h after the first failure, then 6 h, then 24 h: three times on a day.
    assert all(1 <= asked.count(key) <= 3 for key in bad)
    assert all(asked.count(key) == 1 for key in good)
    started = [e for e in logs if e["event"] == "blog_stand_down_started"]
    assert len(started) <= 3

    site(posts)
    with _at(48):
        _backup(archive)
    assert stored() == good | bad
    rows = archive.read_index()["members"]["58"]["blogs"]
    assert {row.get("failures", 0) for row in rows} == {0}


def test_a_nogizaka_post_that_failed_before_comes_after_the_others(nogizaka):
    failed = {**_blog_row("20", 20), "failures": 2, "failed_at": "2026-01-21T00:00:00Z"}
    rows = [failed, _blog_row("19", 19), _blog_row("18", 18)]
    nogizaka.write_index(rows)
    scraper = NogizakaScraper([_full(str(d), d) for d in range(25, 0, -1)])
    images = Images()
    with _at(24 * 365):  # its pause is over, whatever the date of the test run
        assert _stage2(nogizaka, scraper, images)["downloaded"] == 3
    assert images.calls == [IMG.format(i) for i in ("19", "18", "20")]
    assert scraper.walks == 1  # still one read of her list


_KEY = SimpleNamespace(host="www.hinatazaka46.com", port=443, ssl=True)


@pytest.mark.parametrize(
    "fail",
    [
        aiohttp.ClientConnectorDNSError(_KEY, OSError(-2, "no name")),
        aiohttp.ClientConnectorError(_KEY, OSError(errno.ECONNREFUSED, "refused")),
        aiohttp.ClientConnectorError(_KEY, OSError(errno.ENETUNREACH, "no route")),
    ],
)
def test_failures_that_reached_no_server_pause_for_five_minutes(archive, site, fail):
    posts = {"58": list(range(50, 0, -1))}
    site.store(posts)
    stub = site(posts, {"post": fail})
    with capture_logs() as logs:
        _backup(archive)
    (started,) = [e for e in logs if e["event"] == "blog_stand_down_started"]
    assert started["hours"] == 0.08
    assert stub.count("post") <= bs.FAILURES_IN_A_ROW + AT_ONCE
    before = len(stub.calls)
    with _at(0.05):
        _backup(archive)
    assert len(stub.calls) == before
    well = site(posts)
    with _at(0.1):
        _backup(archive)
    assert well.count("post") == 50  # being offline is not held against a post


@pytest.mark.parametrize(
    "fail",
    [
        {"post": TimeoutError()},
        {"post": aiohttp.ServerDisconnectedError()},
        {"post": aiohttp.ClientOSError(errno.ECONNRESET, "reset")},
        {
            "post": aiohttp.ClientConnectorError(
                _KEY, OSError(errno.ECONNRESET, "reset")
            )
        },
        {"post": aiohttp.ClientConnectorError(_KEY, OSError(errno.ETIMEDOUT, "slow"))},
        {"post": 500},
    ],
)
def test_failures_of_a_server_pause_for_an_hour(archive, site, fail):
    posts = {"58": list(range(50, 0, -1))}
    site.store(posts)
    site(posts, fail)
    with capture_logs() as logs:
        _backup(archive)
    (started,) = [e for e in logs if e["event"] == "blog_stand_down_started"]
    assert started["hours"] == 1


def test_an_answer_that_breaks_off_pauses_for_an_hour(archive, site):
    """The server had begun to answer."""
    posts = {str(i): [2, 1] for i in range(10, 20)}
    site.store(posts)
    stub = site(posts, {"body": aiohttp.ClientOSError(errno.ECONNRESET, "reset")})

    async def run():
        backup = await archive.svc._begin_run(SERVICE)
        for _ in range(bs.FAILURES_IN_A_ROW):
            with pytest.raises(aiohttp.ClientOSError):
                async with backup.session(stub).get("https://example.invalid/x"):
                    pass
        assert backup.ended

    with capture_logs() as logs:
        asyncio.run(run())
    (started,) = [e for e in logs if e["event"] == "blog_stand_down_started"]
    assert started["hours"] == 1


def _certificate_error() -> aiohttp.ClientConnectorCertificateError:
    return aiohttp.ClientConnectorCertificateError(
        _KEY, ssl.SSLCertVerificationError(1, "certificate has expired")
    )


def test_a_certificate_error_may_come_from_the_site():
    assert bs._never_reached(_certificate_error()) is False
    refused = aiohttp.ClientConnectorError(_KEY, OSError(errno.ECONNREFUSED, "refused"))
    assert bs._never_reached(refused) is True


def _photos_one_by_one(archive, stub, count: int) -> tuple[bs._BlogRun, list[dict]]:
    """Ask for ``count`` photos through the gate of one run, one after another."""

    async def fetch():
        run = await archive.svc._begin_run(SERVICE)
        slots = await archive.svc._download_images(
            run.session(stub, photos=True),
            [IMG.format(i) for i in range(count)],
            archive.folder("1") / "images",
            asyncio.Semaphore(1),
        )
        return run, slots

    return asyncio.run(fetch())


def test_a_photo_lost_to_a_certificate_error_is_a_gap_and_a_failure(archive, site):
    site.store({"58": [1]})
    stub = site({"58": [1]}, {"photo": _certificate_error()})
    with capture_logs() as logs:
        run, slots = _photos_one_by_one(archive, stub, bs.FAILURES_IN_A_ROW + 2)
    assert stub.count("photo") == bs.FAILURES_IN_A_ROW  # then the run is over
    assert run.ended
    assert all(bs._may_retry(slot) for slot in slots)
    assert [slot["tries"] for slot in slots] == [1] * bs.FAILURES_IN_A_ROW + [0, 0]
    (started,) = [e for e in logs if e["event"] == "blog_stand_down_started"]
    assert started["reason"] == "failures_ClientConnectorCertificateError"
    assert started["hours"] == 1  # five minutes when no server was reached
    assert _stand_down(archive)["kind"] == "errors"


def test_a_photo_with_a_malformed_url_is_final_and_no_failure(archive, site):
    site.store({"58": [1]})
    stub = site({"58": [1]}, {"photo": aiohttp.InvalidURL("x")})
    count = bs.FAILURES_IN_A_ROW + 2
    run, slots = _photos_one_by_one(archive, stub, count)
    assert stub.count("photo") == count
    assert (run.ended, run._failures) == (False, 0)
    assert slots == [
        {"original_url": IMG.format(i), "local_path": None} for i in range(count)
    ]


def test_a_stand_down_set_by_a_wrong_clock_ends_within_a_day(archive, site):
    site.store({"58": [2, 1]})
    index = archive.read_index()
    far = datetime.now(timezone.utc) + timedelta(days=400)
    index["stand_down"] = {"until": far.isoformat(), "consecutive": 1}
    archive.index_path.write_text(json.dumps(index), encoding="utf-8")
    stub = site({"58": [2, 1]})
    for hour in (0, 12):  # a restart does not begin the day anew
        _restart()
        with _at(hour):
            assert _visit(archive)["sync_failed"] is True
    assert stub.calls == []
    _restart()
    with _at(24.1):
        _visit(archive)
    assert stub.count("list") == 1

    # The clock is put right while the app runs.
    bs._stand_downs[str(archive.index_path)] = bs._StandDown(far, 1)
    _visit(archive)
    with _at(24.1):
        _visit(archive)
    assert stub.count("list") == 2


def test_an_undated_post_whose_page_is_gone_is_given_up(archive, site):
    waiting = {
        "id": "58777",
        "first_seen": datetime.now(timezone.utc).isoformat(),
        "attempts": 0,
        "title": "消えた日記🌸",
        "url": "",
        "thumbnail": None,
    }
    site.store({"58": [2, 1]}, pending_dates=[waiting])
    stub = site({"58": [2, 1]}, {"post": 404})
    for _ in range(8):
        _visit(archive)
    assert stub.count("post") == bs.PENDING_MAX_ATTEMPTS
    assert archive.read_index()["members"]["58"]["pending_dates"] == []


def test_failures_with_successes_between_them_end_the_run_at_twenty(archive, site):
    posts = {"58": list(range(90, 0, -1))}
    stub = site(posts, {"post": lambda key: 500 if int(key[-3:]) % 2 else None})
    with capture_logs() as logs:
        _backup(archive)
    failed = [e for e in logs if e["event"] == "blog_download_failed"]
    assert bs.FAILURES_IN_A_ROW <= len(failed) <= bs.FAILURES_PER_RUN + AT_ONCE
    assert stub.count("post") < 90
    assert _stand_down(archive)["until"] is not None


def test_a_stand_down_of_one_run_ends_another(archive, site):
    """A feed visit and a backup of the same service run side by side."""
    site.store({"58": [2, 1]})
    stub = site({"58": [2, 1]})

    async def run():
        visit = await archive.svc._begin_run(SERVICE)
        backup = await archive.svc._begin_run(SERVICE)
        opened = await archive.svc._begin_run(SERVICE, by_user=True)
        await visit.note_push_back(503)
        assert backup.ended and not opened.ended
        with pytest.raises(bs._RequestsEnded):
            async with backup.session(stub).get("https://example.invalid/x"):
                pass

    asyncio.run(run())
    assert stub.calls == []


def test_only_a_sync_or_backup_that_completes_resets_the_count(archive, site):
    posts = {"58": [2, 1]}
    site.store(posts)
    site(posts, {"list": 429})
    _visit(archive)
    with _at(1.1):
        site(posts)
        asyncio.run(archive.svc.get_blog_members(SERVICE))
        site(posts, {"members": 500})
        _visit(archive)
        assert _stand_down(archive)["consecutive"] == 1
        site(posts)
        _visit(archive)
        assert _stand_down(archive)["consecutive"] == 0


def test_a_stand_down_during_the_member_request_ends_the_sync(archive, site):
    """Another run is told to slow down between this one's start and its request."""
    site.store({"58": [2, 1]})
    stub = site({"58": [2, 1]})

    class Slow(Site):
        def __call__(self, **_kwargs):
            until = datetime.now(timezone.utc) + timedelta(hours=1)
            bs._stand_downs[str(archive.index_path)] = bs._StandDown(until, 1)
            return self

    slow = Slow({"58": [2, 1]})
    with patch.object(bs.aiohttp, "ClientSession", slow):
        assert _backup(archive) == {"sync_failed": True}
    assert slow.calls == [] and stub.calls == []


def test_the_member_lists_also_stop_during_a_stand_down(archive, site):
    site.store({"58": [2, 1]})
    site({"58": [2, 1]}, {"members": 429})
    _visit(archive)
    stub = site({"58": [2, 1]})

    async def run():
        assert await archive.svc.get_blog_members(SERVICE) == {"58": _name("58")}
        saved = {"hash": "h", "members": [{"id": "58", "name": _name("58")}]}
        await archive.svc._save_members_cache(SERVICE, saved)
        listed = await archive.svc.get_members_with_thumbnails(SERVICE)
        assert listed == saved["members"]

    asyncio.run(run())
    assert stub.calls == []


def test_clearing_the_cache_keeps_the_stand_down(archive, site, monkeypatch):
    site.store({"58": [2, 1]})
    site({"58": [2, 1]}, {"members": 429})
    _visit(archive)
    monkeypatch.setattr(bs, "get_blog_backup_manager", BlogBackupManager)
    before = _stand_down(archive)
    asyncio.run(archive.svc.clear_cache(SERVICE))
    assert _stand_down(archive) == before


def test_a_later_history_try_is_not_overwritten_by_an_older_one():
    later = {"history_tried_at": "2026-01-02T00:00:00+00:00", "history_failures": 2}
    older = {"history_tried_at": "2026-01-01T00:00:00+00:00", "history_failures": 1}
    merged = bs._merge_blog_index({"members": {"1": later}}, {"members": {"1": older}})
    assert merged["members"]["1"]["history_failures"] == 2
    merged = bs._merge_blog_index({"members": {"1": older}}, {"members": {"1": later}})
    assert merged["members"]["1"]["history_failures"] == 2


class NogizakaSite(Site):
    """The Nogizaka API: 32 full posts per list page, no page per post."""

    PER_PAGE = 32

    def _route(self, url, params):
        if "/list/member" in url:
            return "members", ""
        if "/list/blog" in url:
            return "list", f"{params['ct']}/{params['st'] // self.PER_PAGE}"
        return "photo", url

    def body(self, kind, key):
        if kind == "members":
            data = [
                {"code": mid, "name": _name(mid), "graduation": "NO"}
                for mid in self.posts
            ]
        elif kind == "list":
            member, page = key.split("/")
            start = int(page) * self.PER_PAGE
            data = [
                {
                    "code": f"{member}{day:03d}",
                    "title": f"日記🌙 {day}",
                    "text": "<p>こんばんは🌙</p>",
                    "date": f"{_day(day):%Y/%m/%d} 10:00:00",
                    "link": "https://www.nogizaka46.com/x",
                    "img": f"https://www.nogizaka46.com/images/{day}.jpg",
                }
                for day in self.posts[member][start : start + self.PER_PAGE]
            ]
        else:
            return "jpeg"
        return f"res({json.dumps({'data': data}, ensure_ascii=False)});"


def test_count_a_first_nogizaka_backup(nogizaka, monkeypatch):
    import pysaka.blog.nogizaka as scraper

    monkeypatch.setattr(scraper, "PAGE_DELAY", 0)
    monkeypatch.setattr(scraper, "FULL_CONTENT_PAGE_DELAY", 0)
    stub = NogizakaSite({"58": list(range(70, 0, -1))})
    monkeypatch.setattr(bs.aiohttp, "ClientSession", stub)
    asyncio.run(BlogService().sync_full_backup("nogizaka46"))
    # 3 pages for the index, the same 3 for the posts, and the photos.
    assert (stub.count("list"), stub.count("photo")) == (6, 70)
    assert len(list(nogizaka.index_path.parent.glob("*/*/blog.json"))) == 70


# --- Wave 2: an index that cannot be read (BLOG-8) ----------------------------


def _damage_index(archive) -> bytes:
    """Cut the stored index off in the middle, as a full disk would."""
    raw = archive.index_path.read_bytes()
    damaged = raw[: len(raw) // 2]
    archive.index_path.write_bytes(damaged)
    return damaged


def _copies(archive) -> list[Path]:
    return sorted(archive.index_path.parent.glob("index.json.corrupt-*"))


def test_a_damaged_index_is_kept_and_rebuilt_from_the_stored_posts(archive, site):
    posts = {"58": [3, 2, 1]}
    site(posts)
    _backup(archive)
    damaged = _damage_index(archive)

    index = asyncio.run(archive.svc.load_blog_index(SERVICE))

    (copy,) = _copies(archive)
    assert copy.read_bytes() == damaged
    (member_id,) = index["members"]
    assert member_id.startswith("restored-")  # no saved member list names her id
    row = index["members"][member_id]
    assert row["name"] == _name("58")
    assert _ids(index, member_id) == {"58003", "58002", "58001"}
    assert row["history_incomplete"] is True
    assert archive.read_index() == index

    # The next sync knows her id, reads her whole list and fetches nothing again.
    stub = site(posts)
    _backup(archive)
    after = archive.read_index()
    assert set(after["members"]) == {"58"}
    assert _ids(after, "58") == {"58003", "58002", "58001"}
    assert after["members"]["58"]["history_incomplete"] is False
    assert stub.count("post") == 0


def test_a_rebuilt_index_takes_the_ids_of_the_saved_member_list(archive, site):
    site({"58": [1]})
    _backup(archive)
    cache = archive.svc.get_members_cache_path(SERVICE)
    cache.parent.mkdir(parents=True, exist_ok=True)
    cache.write_text(
        json.dumps({"members": [{"id": "58", "name": _name("58")}]}), encoding="utf-8"
    )
    _damage_index(archive)
    index = asyncio.run(archive.svc.load_blog_index(SERVICE))
    assert _ids(index, "58") == {"58001"}


def test_saving_onto_a_damaged_index_keeps_its_copy_and_the_stored_posts(archive, site):
    site({"58": [2, 1]})
    _backup(archive)
    damaged = _damage_index(archive)
    new = {"members": {"58": {"name": _name("58"), "blogs": [_stored_row("58", 3)]}}}
    asyncio.run(archive.svc.save_blog_index(SERVICE, new))
    assert [c.read_bytes() for c in _copies(archive)] == [damaged]
    assert _ids(archive.read_index(), "58") == {"58003", "58002", "58001"}


def test_a_locked_index_is_neither_taken_for_empty_nor_written(
    archive, site, monkeypatch
):
    site.store({"58": [2, 1]})
    before = archive.index_path.read_bytes()
    stub = site({"58": [3, 2, 1]})

    def locked(_path):
        raise PermissionError(errno.EACCES, "in use")

    monkeypatch.setattr(bs.time, "sleep", lambda _s: None)
    monkeypatch.setattr(bs, "_parse_index", locked)
    assert _visit(archive)["sync_failed"] is True
    with pytest.raises(PermissionError):
        asyncio.run(archive.svc.save_blog_index(SERVICE, {"members": {}}))
    assert stub.calls == []
    assert archive.index_path.read_bytes() == before
    assert _copies(archive) == []


def test_a_damaged_index_that_cannot_be_moved_is_never_written(
    archive, site, monkeypatch
):
    site({"58": [1]})
    _backup(archive)
    damaged = _damage_index(archive)
    monkeypatch.setattr(bs, "set_aside", lambda path, *, kind: None)
    new = {"members": {"58": {"name": _name("58"), "blogs": [_stored_row("58", 3)]}}}
    asyncio.run(archive.svc.save_blog_index(SERVICE, new))
    index = asyncio.run(archive.svc.load_blog_index(SERVICE))
    assert _ids(index, "58") == {"58003", "58001"}  # this run goes on in memory
    assert archive.index_path.read_bytes() == damaged


def test_clearing_the_cache_keeps_a_damaged_index_and_what_it_listed(
    archive, site, monkeypatch
):
    site({"58": [2, 1]})
    _backup(archive)
    damaged = _damage_index(archive)
    monkeypatch.setattr(bs, "get_blog_backup_manager", BlogBackupManager)
    asyncio.run(archive.svc.clear_cache(SERVICE))
    assert [c.read_bytes() for c in _copies(archive)] == [damaged]
    (row,) = archive.read_index()["members"].values()
    assert {b["id"] for b in row["blogs"]} == {"58002", "58001"}
    assert list(archive.index_path.parent.glob("*/*/blog.json")) == []


# --- Wave 2: posts whose page is gone (BLOG-11) --------------------------------


def _row(archive, blog_id: str) -> dict:
    rows = archive.read_index()["members"][blog_id[:2]]["blogs"]
    return next(b for b in rows if b["id"] == blog_id)


def test_count_a_post_that_is_gone(archive, site):
    """Asked for at once, a day later and a week after that; then hidden."""
    posts = {"58": [2, 1]}
    stub = site(posts, {"post": lambda key: 404 if key == "58002" else None})
    asked = []
    for hour in (0, 23, 25, 190, 194, 800, 920):
        before = stub.calls.count(("post", "58002"))
        with _at(hour):
            _backup(archive)
        if stub.calls.count(("post", "58002")) > before:
            asked.append(hour)
        assert bool(_row(archive, "58002").get("removed")) is (hour in (194, 800))
    # Her list still names it: 30 days after it was hidden it is tried anew.
    assert asked == [0, 25, 194, 920]


def test_a_post_that_comes_back_starts_from_zero(archive, site):
    posts = {"58": [2, 1]}
    site(posts, {"post": lambda key: 404 if key == "58001" else None})
    _backup(archive)
    assert _row(archive, "58001")["gone_count"] == 1
    site(posts)
    with _at(25):
        _backup(archive)
    row = _row(archive, "58001")
    assert (row["gone_count"], row["removed"]) == (0, False)


def _hide(archive, member_id: str) -> None:
    """The flags as an earlier version left them: no count and no time."""
    index = archive.read_index()
    member = index["members"][member_id]
    member["blogs_removed"] = True
    for blog in member["blogs"]:
        blog["removed"] = True
    archive.index_path.write_text(
        json.dumps(index, ensure_ascii=False), encoding="utf-8"
    )


def test_a_hidden_member_is_looked_at_again_every_thirty_days(archive, site):
    site.store({"57": [1], "58": [2, 1]})
    _hide(archive, "58")
    listed = {"57": [1]}  # she has left, so no list names her posts

    def hers(stub):
        return [k for kind, k in stub.calls if kind == "post" and k.startswith("58")]

    stub = site(listed, {"post": lambda key: 404 if key.startswith("58") else None})
    for hour in (0, 1, 24 * 29):
        with _at(hour):
            _backup(archive)
    assert hers(stub) == ["58002"]  # one request, for her newest post
    assert archive.read_index()["members"]["58"]["blogs_removed"] is True

    stub = site(listed)
    with _at(24 * 31):
        _backup(archive)
    member = archive.read_index()["members"]["58"]
    assert member["blogs_removed"] is False
    assert all(not b["removed"] for b in member["blogs"])
    assert sorted(hers(stub)) == ["58001", "58002", "58002"]  # looked at, then stored


def test_one_backup_looks_at_five_hidden_members_at_most(archive, site):
    gone = {str(i): [1] for i in range(60, 68)}
    site.store({"57": [1], **gone})
    for member_id in gone:
        _hide(archive, member_id)
    stub = site({"57": [1]}, {"post": lambda key: 404 if key[0] == "6" else None})
    counts = []
    for _ in range(3):
        _backup(archive)
        counts.append(
            len([k for kind, k in stub.calls if kind == "post" and k[0] == "6"])
        )
    assert counts == [5, 8, 8]


def test_a_hidden_nogizaka_member_is_found_by_her_list(nogizaka, monkeypatch):
    nogizaka.write_index([{**_blog_row("58001"), "removed": True}], blogs_removed=True)
    stub = NogizakaSite({"58": [2, 1]})
    monkeypatch.setattr(bs.aiohttp, "ClientSession", stub)
    index = nogizaka.read_index()

    async def review():
        run = await nogizaka.svc._begin_run("nogizaka46")
        return await nogizaka.svc._review_hidden_members("nogizaka46", run, index, None)

    assert asyncio.run(review()) == 1
    assert stub.calls == [("list", "58/0")]
    assert index["members"]["58"]["blogs_removed"] is False


def test_the_later_answer_about_a_post_wins_the_merge():
    def index(**row):
        return {"members": {"1": {"name": MEMBER, "blogs": [{"id": "a", **row}]}}}

    gone = index(removed=True, gone_count=3, gone_at="2026-01-01T00:00:00+00:00")
    back = index(removed=False, gone_count=0, gone_at="2026-02-01T00:00:00+00:00")
    for pair in ((gone, back), (back, gone)):
        (row,) = bs._merge_blog_index(*pair)["members"]["1"]["blogs"]
        assert (row["removed"], row["gone_count"]) == (False, 0)
    # A stale copy without any answer does not undo one.
    (row,) = bs._merge_blog_index(gone, index())["members"]["1"]["blogs"]
    assert (row["removed"], row["gone_count"]) == (True, 3)


# --- Wave 2: automatic checks at most every 30 minutes (T1) -------------------


def _automatic(archive) -> dict:
    return asyncio.run(BlogService().sync_full_backup(SERVICE, automatic=True))


def test_automatic_checks_are_half_an_hour_apart_also_over_a_restart(archive, site):
    site.store({"58": [1]})
    stub = site({"58": [1]})
    assert "held" not in _automatic(archive)
    count = len(stub.calls)
    with _at(0.4):
        assert _automatic(archive) == {"held": True}
        bs._auto_checks.clear()
        assert _automatic(archive) == {"held": True}
    assert len(stub.calls) == count

    with _at(0.4):
        assert "held" not in _backup(archive)  # the user asked for this one
    with _at(0.6):
        assert "held" not in _automatic(archive)
    assert len(stub.calls) > count


def test_a_check_the_stand_down_stopped_does_not_hold_the_next_one(archive, site):
    site({"58": [1]}, {"members": 503})
    _visit(archive)
    assert _automatic(archive) == {"sync_failed": True}
    assert bs.AUTO_CHECK_KEY not in archive.read_index()


@pytest.mark.parametrize("by_user", [False, True])
def test_only_a_run_the_user_started_is_not_automatic(monkeypatch, by_user):
    seen: list[bool] = []

    async def fake_sync(_self, service, *args, automatic=False, **kwargs):
        seen.append(automatic)
        return {"held": True}

    monkeypatch.setattr(BlogService, "sync_full_backup", fake_sync)
    monkeypatch.setattr(
        BlogService, "load_blog_index", AsyncMock(return_value={"members": {}})
    )
    manager = BlogBackupManager()
    with (
        patch("backend.services.media_pregen.request"),
        patch("backend.services.search_service.get_search_service") as search,
    ):
        try:
            manager.start([SERVICE], by_user=by_user)
            assert manager.wait_drained(SERVICE, 5) is True
        finally:
            manager.shutdown()
        search.assert_not_called()  # nothing was read, nothing to index
    assert seen == [not by_user]
    assert manager._user_runs == set()


# --- Wave 2: the blog page learns that a site rests (T3) ----------------------


@pytest.mark.parametrize(
    "fail,kind",
    [
        (503, "busy"),
        (429, "busy"),
        (500, "errors"),
    ],
)
def test_the_blog_page_is_told_that_the_site_rests(archive, site, fail, kind):
    client = TestClient(app)
    site.store(FORTY)
    before = client.get(f"/api/blogs/recent?service={SERVICE}").json()
    assert (before["resting_until"], before["resting_kind"]) == (None, None)

    site(FORTY, {"list": fail})
    failed = client.post(f"/api/blogs/sync?service={SERVICE}")
    assert failed.status_code == 502
    assert failed.json()["detail"] == "Blog sync failed"

    _restart()  # it is stored, so it is known after a restart as well
    recent = client.get(f"/api/blogs/recent?service={SERVICE}").json()
    assert len(recent["posts"]) == 20
    for answer in (failed.json(), recent):
        assert answer["resting_kind"] == kind
        until = datetime.fromisoformat(answer["resting_until"])
        assert until.utcoffset() == timedelta(0)
        assert until > datetime.now(timezone.utc)
    with _at(1.5):
        assert asyncio.run(bs.resting_state(SERVICE)) == {
            "resting_until": None,
            "resting_kind": None,
        }


def test_a_rest_without_a_server_is_offline(archive):
    async def go_offline():
        run = await archive.svc._begin_run(SERVICE)
        for _ in range(bs.FAILURES_IN_A_ROW):
            await run.note_failure("ClientConnectorDNSError", reached=False)
        return await bs.resting_state(SERVICE)

    assert asyncio.run(go_offline())["resting_kind"] == "offline"


def test_a_rest_stored_by_an_earlier_version_has_a_kind(archive):
    archive.write_index([])
    index = archive.read_index()
    until = (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()
    index["stand_down"] = {"until": until, "consecutive": 1}
    archive.index_path.write_text(json.dumps(index), encoding="utf-8")
    state = asyncio.run(bs.resting_state(SERVICE))
    assert state == {"resting_until": until, "resting_kind": "errors"}


# --- Wave 2: the one-time check for older posts -------------------------------

ALL_DAYS = list(range(75, 0, -1))


@pytest.fixture
def five_pages(archive, site, monkeypatch):
    """A member of whom an earlier version stored five list pages of eight."""
    monkeypatch.setattr(bs, "LIST_CHECK_PAUSE_S", 0)
    site.store({"58": ALL_DAYS[:50]})
    site({"58": ALL_DAYS})
    _visit(archive)
    return archive


def _check(archive, cancel_event=None) -> None:
    asyncio.run(BlogService().check_lists(SERVICE, cancel_event))


def _lists(stub) -> list[str]:
    return [key for kind, key in stub.calls if kind == "list"]


def test_the_older_posts_are_found_once_one_request_at_a_time(five_pages, site):
    assert bs.lists_to_check(five_pages.read_index()) == ["58"]
    stub = site({"58": ALL_DAYS})
    _check(five_pages)
    index = five_pages.read_index()
    assert _ids(index, "58") == {f"58{day:03d}" for day in ALL_DAYS}
    # Eight pages and the empty one that ends the list; nothing else.
    pages = [("list", f"58/{page}") for page in range(9)]
    assert stub.calls == pages
    assert stub.most_open == 1

    # An empty page is believed when it is empty again hours later.
    _check(five_pages)
    assert stub.calls == pages
    with _at(7):
        _check(five_pages)
    assert stub.calls == [*pages, ("list", "58/8")]
    assert five_pages.read_index()["members"]["58"]["list_check"] == {"done": True}

    with _at(24 * 40):
        _check(five_pages)
        _visit(five_pages)
    assert bs.lists_to_check(five_pages.read_index()) == []
    assert len(_lists(stub)) == 11  # the visit's own page, no second check


def test_the_check_pauses_before_every_further_request(five_pages, site, monkeypatch):
    monkeypatch.setattr(bs, "LIST_CHECK_PAUSE_S", 5.0)
    pauses, real = [], asyncio.sleep

    async def sleep(seconds, *args):
        if seconds:
            pauses.append(seconds)
        await real(0)

    monkeypatch.setattr(bs.asyncio, "sleep", sleep)
    stub = site({"58": ALL_DAYS})
    _check(five_pages)
    assert pauses.count(5.0) == len(stub.calls) - 1


def test_a_stopped_check_goes_on_at_the_next_page(five_pages, site):
    cancel = threading.Event()

    def stop_at_page_three(key):
        if key == "58/3":
            cancel.set()

    site({"58": ALL_DAYS}, {"list": stop_at_page_three})
    _check(five_pages, cancel)
    assert five_pages.read_index()["members"]["58"]["list_check"]["page"] == 4

    stub = site({"58": ALL_DAYS})
    _check(five_pages)
    assert _lists(stub) == [f"58/{page}" for page in range(4, 9)]
    assert len(_ids(five_pages.read_index(), "58")) == 75


def test_a_page_that_fails_is_tried_again_hours_later(five_pages, site):
    fail = {"list": lambda key: 500 if key == "58/6" else None}
    stub = site({"58": ALL_DAYS}, fail)
    _check(five_pages)
    _check(five_pages)
    assert _lists(stub) == [f"58/{page}" for page in range(7)]
    assert len(_ids(five_pages.read_index(), "58")) == 60  # what it gave is kept

    stub = site({"58": ALL_DAYS})
    with _at(7):
        _check(five_pages)
    assert _lists(stub) == ["58/6", "58/7", "58/8"]
    assert len(_ids(five_pages.read_index(), "58")) == 75


def test_a_list_that_ends_too_early_is_not_believed_at_once(five_pages, site):
    short = {"58": ALL_DAYS[:20]}
    stub = site(short)
    _check(five_pages)
    assert bs.lists_to_check(five_pages.read_index()) == []  # it waits
    assert five_pages.read_index()["members"]["58"]["list_check"]["done"] is False
    with _at(7):
        _check(five_pages)
    assert _lists(stub) == ["58/0", "58/1", "58/2", "58/2"]
    index = five_pages.read_index()
    assert index["members"]["58"]["list_check"] == {"done": True}
    assert len(_ids(index, "58")) == 50  # nothing is taken away


def test_the_check_shows_posts_an_earlier_version_hid_after_one_404(five_pages, site):
    index = five_pages.read_index()
    row = next(b for b in index["members"]["58"]["blogs"] if b["id"] == "58040")
    row["removed"] = True
    five_pages.index_path.write_text(json.dumps(index), encoding="utf-8")
    site({"58": ALL_DAYS})
    _check(five_pages)
    row = _row(five_pages, "58040")
    assert (row["removed"], row["gone_count"]) == (False, 0)


def test_the_check_stops_with_the_stand_down(five_pages, site):
    """And after a push-back of its own it waits a day, however short the rest."""
    stub = site({"58": ALL_DAYS}, {"list": lambda k: 503 if k == "58/2" else None})
    _check(five_pages)
    _check(five_pages)
    for hours in (1.5, 23):
        with _at(hours):
            _check(five_pages)
            _restart()
            _check(five_pages)
    assert _lists(stub) == ["58/0", "58/1", "58/2"]
    stub = site({"58": ALL_DAYS})
    with _at(25):
        _check(five_pages)
    assert _lists(stub)[0] == "58/2"
    assert len(_ids(five_pages.read_index(), "58")) == 75


def _on_pause(monkeypatch, act) -> None:
    """Pauses of the check are over at once; ``await act(n)`` runs in the ``n``-th."""
    monkeypatch.setattr(bs, "LIST_CHECK_PAUSE_S", 5.0)
    real, count = asyncio.sleep, 0

    async def sleep(seconds, *args):
        nonlocal count
        if seconds == 5.0:
            count += 1
            await act(count)
        await real(0 if seconds == 5.0 else seconds)

    monkeypatch.setattr(bs.asyncio, "sleep", sleep)


def test_closing_the_app_in_a_pause_loses_no_page(five_pages, site, monkeypatch):
    waiting = threading.Event()
    closing = True

    async def wait_after_seven_pages(count):
        if closing and count == 7:
            waiting.set()
            await asyncio.Event().wait()

    _on_pause(monkeypatch, wait_after_seven_pages)
    stub = site({"58": ALL_DAYS})
    manager = BlogBackupManager()
    try:
        manager.start_list_check(SERVICE)
        assert waiting.wait(timeout=5)
    finally:
        manager.shutdown()
    assert _lists(stub) == [f"58/{page}" for page in range(7)]
    index = five_pages.read_index()
    assert index["members"]["58"]["list_check"]["page"] == 7
    assert len(_ids(index, "58")) == 70

    closing = False
    stub = site({"58": ALL_DAYS})
    _check(five_pages)
    assert _lists(stub) == ["58/7", "58/8"]


def test_a_stop_in_the_pause_lets_nothing_more_out(five_pages, site, monkeypatch):
    cancel = threading.Event()

    async def stop(_count):
        cancel.set()

    _on_pause(monkeypatch, stop)
    stub = site({"58": ALL_DAYS})
    _check(five_pages, cancel)
    assert _lists(stub) == ["58/0"]


@pytest.mark.parametrize("saves,pages", [(0, 0), (3, 3)])
def test_a_check_that_cannot_be_saved_does_not_go_on(
    five_pages, site, monkeypatch, saves, pages
):
    """The disk is full from the start, or fills up after two stored pages."""
    left, real = saves, bs._write_index_file

    def write(path, index):
        nonlocal left
        if left == 0:
            raise OSError(errno.ENOSPC, "full")
        left -= 1
        real(path, index)

    stub = site({"58": ALL_DAYS})
    with monkeypatch.context() as full:
        full.setattr(bs, "_write_index_file", write)
        for hours in (0, 1, 23, 25, 50):
            with _at(hours):
                _check(five_pages)
        _restart()  # not even a new start of the app sends anything
        _check(five_pages)
        assert len(_lists(stub)) == pages

    with _at(80):
        _check(five_pages)
    assert len(_ids(five_pages.read_index(), "58")) == 75


def test_an_automatic_check_that_could_not_be_stored_is_not_made(
    archive, site, monkeypatch
):
    site.store({"58": [1]})
    stub = site({"58": [2, 1]})

    def full(_path, _index):
        raise OSError(errno.ENOSPC, "full")

    monkeypatch.setattr(bs, "_write_index_file", full)
    assert _automatic(archive) == {"sync_failed": True}
    assert stub.calls == []


class PlainSite(Site):
    """Lists as Sakurazaka may give them: the day without a time, and no photo."""

    def body(self, kind, key):
        body = super().body(kind, key)
        if kind != "list":
            return body
        return re.sub(r"<img[^>]*>", "", body).replace(" 10:00</div>", "</div>")


def test_the_check_asks_for_no_page_of_a_post(five_pages, monkeypatch):
    stub = PlainSite({"58": ALL_DAYS})
    monkeypatch.setattr(bs.aiohttp, "ClientSession", stub)
    _check(five_pages)
    assert {kind for kind, _ in stub.calls} == {"list"}
    row = _row(five_pages, "58010")
    assert row["title"] == "日記🌸 10"
    assert row["published_at"] == f"{_day(10):%Y-%m-%d}T00:00:00+09:00"
    assert row["thumbnail"] is None

    _backup(five_pages)  # it fetches the page anyway, and the photo comes with it
    assert _row(five_pages, "58010")["thumbnail"] == IMG.format("58010")


def test_opening_a_post_completes_its_row(archive, site, monkeypatch):
    monkeypatch.setattr(bs, "_queue_search_index", lambda service: None)
    site.store({"58": [2, 1]})
    site({"58": [2, 1]})
    asyncio.run(archive.svc.get_blog_content(SERVICE, "58002"))
    row = _row(archive, "58002")
    assert row["thumbnail"] == IMG.format("58002")
    assert row["title"] == _stored_row("58", 2)["title"]
    assert _row(archive, "58001")["thumbnail"] is None


def test_a_page_gives_the_time_but_never_another_day():
    def details(stored, page, title="長い題名の全文🌸"):
        row = {"published_at": stored, "title": "長い題名", "thumbnail": "t.jpg"}
        row.update(bs._listed_marks(SERVICE, stored, "t.jpg"))
        found = bs._found_details(
            row, datetime.fromisoformat(page), title, IMG.format("a")
        )
        # A page that answered leaves nothing to ask for.
        assert found.pop("details_due", False) is False
        return found

    day = "2026-01-05T00:00:00+09:00"
    exact = "2026-01-05T21:05:00+09:00"
    assert details(day, exact) == {
        "published_at": exact,
        "date_only": False,
        "title": "長い題名の全文🌸",
    }
    assert details(day, day, title="") == {"published_at": day, "date_only": False}
    assert details(day, "2026-01-06T21:05:00+09:00", title="") == {}
    assert details("2026-01-05T10:00:00+09:00", exact) == {}  # nothing was missing


def test_a_locked_index_fails_a_sync_without_any_request(archive, site, monkeypatch):
    site.store({"58": [1]})
    site({"58": [1]})
    _visit(archive)  # the stand-down state is known from here on
    stub = site({"58": [2, 1]})

    def locked(_path):
        raise PermissionError(errno.EACCES, "in use")

    monkeypatch.setattr(bs.time, "sleep", lambda _s: None)
    monkeypatch.setattr(bs, "_parse_index", locked)
    bs._forget_index(archive.index_path)
    assert _visit(archive)["sync_failed_reason"] == "index_unreadable"
    assert stub.calls == []


def test_a_rest_hidden_by_a_lock_counts_once_the_index_opens(archive, monkeypatch):
    archive.write_index([])
    index = archive.read_index()
    until = (datetime.now(timezone.utc) + timedelta(hours=20)).isoformat()
    index["stand_down"] = {"until": until, "consecutive": 3, "kind": "busy"}
    archive.index_path.write_text(json.dumps(index), encoding="utf-8")

    def locked(_path):
        raise PermissionError(errno.EACCES, "in use")

    with monkeypatch.context() as lock:
        lock.setattr(bs.time, "sleep", lambda _s: None)
        lock.setattr(bs, "_parse_index", locked)
        state = asyncio.run(bs.resting_state(SERVICE))
        assert state["resting_kind"] == "errors"
    assert asyncio.run(bs.resting_state(SERVICE)) == {
        "resting_until": until,
        "resting_kind": "busy",
    }


def test_a_failing_site_says_nothing_about_a_hidden_member(archive, site):
    site.store({"57": [1], "58": [1], "59": [1]})
    _hide(archive, "58")
    _hide(archive, "59")
    stub = site({"57": [1]}, {"post": lambda key: 500 if key != "57001" else None})
    _backup(archive)
    asked = [key for kind, key in stub.calls if kind == "post" and key != "57001"]
    assert len(asked) == 1  # and the second member is not asked about either
    for member_id in ("58", "59"):
        assert "blogs_removed_at" not in archive.read_index()["members"][member_id]


def test_a_certificate_error_says_nothing_about_a_hidden_member(archive, site):
    site.store({"58": [1], "59": [1]})
    _hide(archive, "58")
    _hide(archive, "59")
    stub = site({}, {"post": _certificate_error()})
    asyncio.run(BlogService().download_blog_content(SERVICE))
    assert stub.count("post") == 1  # the second member is not asked about either
    for member in archive.read_index()["members"].values():
        assert member["blogs_removed"] is True
        assert "blogs_removed_at" not in member


def test_the_index_is_flushed_before_it_takes_its_name(archive, monkeypatch):
    order: list[str] = []
    fsync, replace = os.fsync, bs._replace_with_retry
    monkeypatch.setattr(
        bs.os, "fsync", lambda fd: (order.append("flush"), fsync(fd))[1]
    )
    monkeypatch.setattr(
        bs, "_replace_with_retry", lambda *a: (order.append("rename"), replace(*a))[1]
    )
    asyncio.run(archive.svc.save_blog_index(SERVICE, {"members": {}}))
    assert order == ["flush", "rename"]


def test_a_slow_sync_does_not_turn_the_check_back():
    def index(**check):
        return {"members": {"1": {"name": MEMBER, "blogs": [], "list_check": check}}}

    for ahead in (index(done=True), index(done=False, page=30)):
        behind = index(done=False, page=0)
        for pair in ((ahead, behind), (behind, ahead)):
            assert bs._merge_blog_index(*pair) == bs._merge_blog_index(ahead, ahead)


def test_a_first_read_to_the_end_needs_no_check(archive, site):
    site({"58": ALL_DAYS})
    _visit(archive)
    assert bs.lists_to_check(archive.read_index()) == []


def test_a_later_page_is_asked_for_in_each_sites_own_way():
    assert bs._from_page({"ct": "1", "page": 0}, 7) == {"ct": "1", "page": 7}
    assert bs._from_page({"ct": "1", "rw": 32, "st": 0}, 3)["st"] == 96
    with pytest.raises(ValueError):
        bs._from_page({"ct": "1"}, 1)


def test_the_check_runs_beside_the_backups_and_ends_with_the_app(monkeypatch):
    entered, stopped = threading.Event(), threading.Event()
    starts: list[str] = []

    async def fake_check(_self, service, cancel_event):
        starts.append(service)
        entered.set()
        while not cancel_event.is_set():
            await asyncio.sleep(0.005)
        stopped.set()

    monkeypatch.setattr(BlogService, "check_lists", fake_check)
    manager = BlogBackupManager()
    try:
        manager.start_list_check(SERVICE)
        assert entered.wait(timeout=5)
        manager.start_list_check(SERVICE)
        assert not manager.is_running(SERVICE)
        manager.stop([SERVICE])
        assert stopped.wait(timeout=5)
        assert starts == [SERVICE]

        over = threading.Event()
        over.set()
        manager.start_list_check("sakurazaka46", after=over)
    finally:
        manager.shutdown()
    assert starts == [SERVICE]


def test_a_visit_starts_the_check_after_the_page_has_its_posts(
    archive, site, monkeypatch
):
    monkeypatch.setattr("backend.api.blogs._feeds_shown", set())
    site.store({"58": ALL_DAYS[:50]})
    site({"58": ALL_DAYS})
    client = TestClient(app)
    with patch("backend.api.blogs.get_blog_backup_manager") as manager:
        start = manager.return_value.start_list_check
        assert client.post(f"/api/blogs/sync?service={SERVICE}").status_code == 200
        start.assert_not_called()
        assert client.get(f"/api/blogs/recent?service={SERVICE}").status_code == 200
        start.assert_not_called()
        assert client.post(f"/api/blogs/sync?service={SERVICE}").status_code == 200
        start.assert_called_once_with(SERVICE, by_visit=True)


def test_visits_start_the_check_once_until_the_app_ends(monkeypatch):
    starts: list[str] = []
    ended = threading.Event()

    async def fake_check(_self, service, _cancel_event):
        starts.append(service)
        ended.set()

    monkeypatch.setattr(BlogService, "check_lists", fake_check)
    manager = BlogBackupManager()

    def wait() -> None:
        assert ended.wait(timeout=5)
        ended.clear()
        for _ in range(500):
            if not manager._list_checks:
                return
            threading.Event().wait(0.01)
        raise AssertionError("the check did not end")

    try:
        manager.start_list_check(SERVICE, by_visit=True)
        wait()
        manager.start_list_check(SERVICE, by_visit=True)
        assert manager._list_checks == {}
        manager.start_list_check("sakurazaka46", by_visit=True)
        wait()
    finally:
        manager.shutdown()
    assert starts == [SERVICE, "sakurazaka46"]


class DatedSite(PlainSite):
    """Post pages that also have the time and the whole title."""

    def body(self, kind, key):
        body = super().body(kind, key)
        if kind != "post":
            return body
        return (
            f'<div class="c-blog-article__title">日記🌸 {int(key[2:])} の全文</div>'
            f'<div class="c-blog-article__date"><time>{_day(int(key[2:])):%Y.%m.%d}'
            f" 21:05</time></div>{body}"
        )


def _listed_row(day: int, **more) -> dict:
    """A row as the one-time check makes it from a list with the day only."""
    row = _stored_row("58", day)
    row["title"] = f"日記🌸 {day}…"
    row["published_at"] = f"{_day(day):%Y-%m-%d}T00:00:00+09:00"
    return {**row, "date_only": True, "details_due": True, **more}


def _full_row(day: int) -> dict:
    row = _stored_row("58", day)
    row["published_at"] = f"{_day(day):%Y-%m-%d}T21:05:00+09:00"
    return {**row, "thumbnail": IMG.format(row["id"])}


def _store_listed(archive, *rows) -> tuple[int, int]:
    check = {"done": False, "page": 1, "first": "x"}
    return bs._store_list_check(
        SERVICE, archive.index_path, "58", _name("58"), check, list(rows)
    )


def _save_rows(archive, *rows) -> None:
    index = {"members": {"58": {"name": _name("58"), "blogs": list(rows)}}}
    asyncio.run(archive.svc.save_blog_index(SERVICE, index))


def test_the_check_never_replaces_a_row_stored_meanwhile(archive, site):
    site.store({"58": [9]})
    _save_rows(archive, _full_row(3))  # stored after the check read the index
    assert _store_listed(archive, _listed_row(3), _listed_row(2)) == (1, 0)
    assert _row(archive, "58003") == _full_row(3)
    assert _row(archive, "58002")["date_only"] is True


def test_a_full_row_replaces_a_listed_one_and_stays(archive, site):
    site.store({"58": [9]})
    _store_listed(archive, _listed_row(3))
    _save_rows(archive, _full_row(3))
    for _ in range(2):
        row = _row(archive, "58003")
        assert {key: row[key] for key in _full_row(3)} == _full_row(3)
        assert row["date_only"] is False and row["details_due"] is False
        _save_rows(archive, _listed_row(3))  # a writer with an older copy


def test_the_check_leaves_the_newest_days_to_the_sync(archive, site):
    site.store({"58": [9]})
    rows = [_listed_row(10), _listed_row(9, id="58109"), _listed_row(8)]
    assert _store_listed(archive, *rows) == (1, 0)
    assert _ids(archive.read_index(), "58") == {"58009", "58008"}


def test_a_hidden_post_is_shown_again_with_what_is_known_now(archive, site):
    site.store({"58": [9, 3]})
    _hide(archive, "58")
    _save_rows(archive, {**_full_row(3), "removed": True})
    assert _store_listed(archive, _listed_row(3)) == (0, 1)
    row = _row(archive, "58003")
    assert row["removed"] is False
    assert {key: row[key] for key in _full_row(3)} == _full_row(3)


def test_a_sync_asks_the_page_of_a_listed_post_it_meets(archive, site, monkeypatch):
    archive.write_index([])
    _save_rows(archive, _listed_row(3), _listed_row(2))
    stub = DatedSite({"58": [3, 2]})
    monkeypatch.setattr(bs.aiohttp, "ClientSession", stub)
    _visit(archive)
    assert _row(archive, "58003")["published_at"].endswith("T21:05:00+09:00")
    assert _row(archive, "58003")["date_only"] is False
    asked = stub.count("post")
    _visit(archive)
    assert stub.count("post") == asked  # once is enough


def test_a_backup_gives_a_listed_post_its_exact_time(five_pages, monkeypatch):
    monkeypatch.setattr(bs.aiohttp, "ClientSession", DatedSite({"58": ALL_DAYS}))
    _check(five_pages)
    assert _row(five_pages, "58010")["date_only"] is True
    _backup(five_pages)
    row = _row(five_pages, "58010")
    assert row["published_at"] == f"{_day(10):%Y-%m-%d}T21:05:00+09:00"
    assert row["title"] == "日記🌸 10 の全文"
    assert row["thumbnail"] == IMG.format("58010")
    assert row["date_only"] is False and row["details_due"] is False


def test_a_stopped_backup_leaves_no_row_unfinished(archive, site, monkeypatch):
    site.store({"58": [9]})
    _store_listed(archive, _listed_row(3))
    monkeypatch.setattr(bs.aiohttp, "ClientSession", DatedSite({"58": [9, 3]}))
    stop = threading.Event()
    real = BlogService._store_blog_json

    async def store_then_stop(self, item, content):
        await real(self, item, content)
        if item.blog_id == "58003":
            stop.set()  # the post is stored, its row is not yet

    with monkeypatch.context() as stopping:
        stopping.setattr(BlogService, "_store_blog_json", store_then_stop)
        asyncio.run(BlogService().download_blog_content(SERVICE, cancel_event=stop))
    assert _row(archive, "58003")["date_only"] is True

    _restart()
    stub = DatedSite({"58": [9, 3]})
    monkeypatch.setattr(bs.aiohttp, "ClientSession", stub)
    with capture_logs() as logs:  # stopped at once: only what needs no request
        asyncio.run(BlogService().download_blog_content(SERVICE, cancel_event=stop))
    assert stub.calls == []
    row = _row(archive, "58003")
    assert row["published_at"] == f"{_day(3):%Y-%m-%d}T21:05:00+09:00"
    assert row["title"] == "日記🌸 3 の全文"
    assert row["thumbnail"] == IMG.format("58003")
    assert row["date_only"] is False and row["details_due"] is False
    done = [e for e in logs if e["event"] == "blog_rows_completed"]
    assert [e["count"] for e in done] == [1]


def test_a_day_without_a_time_is_marked_wherever_a_post_is_given(
    archive, site, monkeypatch
):
    monkeypatch.setattr(bs, "_queue_search_index", lambda service: None)
    site.store({"58": [9]})
    rows = [_listed_row(3, id=blog_id) for blog_id in ("9998", "10001", "9999")]
    _store_listed(archive, *rows)
    order = ["58009", "10001", "9999", "9998"]  # one day: the later id first

    listed = asyncio.run(archive.svc.get_blog_list(SERVICE, "58"))["blogs"]
    recent = asyncio.run(archive.svc.get_recent_posts(SERVICE))
    for posts in (listed, recent):
        assert [p["id"] for p in posts] == order
        assert [p["date_only"] for p in posts] == [False, True, True, True]
        assert posts[1]["published_at"][:10] == f"{_day(3):%Y-%m-%d}"

    site({"58": [9]})  # its post pages have no date
    for _ in range(2):  # fetched, then from the stored copy
        opened = asyncio.run(archive.svc.get_blog_content(SERVICE, "10001"))
        assert opened["meta"]["date_only"] is True


def test_opening_a_stored_post_completes_its_row(archive, site, monkeypatch):
    monkeypatch.setattr(bs, "_queue_search_index", lambda service: None)
    site.store({"58": [9]})
    _store_listed(archive, _listed_row(3))
    monkeypatch.setattr(bs.aiohttp, "ClientSession", DatedSite({"58": [9, 3]}))
    asyncio.run(archive.svc.get_blog_content(SERVICE, "58003"))
    assert _row(archive, "58003")["date_only"] is False

    index = archive.read_index()  # as if that row had not been saved
    index["members"]["58"]["blogs"] = [_stored_row("58", 9), _listed_row(3)]
    archive.index_path.write_text(
        json.dumps(index, ensure_ascii=False), encoding="utf-8"
    )
    bs._forget_index(archive.index_path)
    stub = site({"58": [9, 3]})
    opened = asyncio.run(archive.svc.get_blog_content(SERVICE, "58003"))
    assert stub.calls == []
    assert not opened["meta"].get("date_only")
    assert _row(archive, "58003")["published_at"].endswith("T21:05:00+09:00")


# --- Wave 2: failures as the new SDK reports them -----------------------------


def _list_error(reason: str) -> BlogListError:
    status = {"refused": 403, "unreadable": 200, "network": None}[reason]
    return BlogListError("English text", status, reason=reason)


@pytest.fixture
def finished(monkeypatch) -> list[bool]:
    """``completed`` of every run that was closed."""
    seen: list[bool] = []
    real = bs._BlogRun.finish

    async def finish(self, *, completed=True):
        seen.append(completed)
        await real(self, completed=completed)

    monkeypatch.setattr(bs._BlogRun, "finish", finish)
    return seen


@pytest.mark.parametrize("reason", ["refused", "unreadable"])
def test_a_member_list_that_fails_still_backs_up_the_posts_already_known(
    archive, finished, reason
):
    archive.write_index([_blog_row("1")])
    scraper = FakeScraper()
    scraper.get_members = AsyncMock(side_effect=_list_error(reason))
    with (
        patch.object(bs, "get_scraper", return_value=scraper),
        patch.object(bs, "fetch_official_image", Images()),
        capture_logs() as logs,
    ):
        asyncio.run(archive.svc.sync_full_backup(SERVICE))
    assert scraper.details == ["1"]
    assert (archive.folder("1") / "blog.json").exists()
    assert scraper.get_members.await_count == 1
    assert finished == [False]
    (failed,) = [e for e in logs if e["event"] == "blog_member_list_failed"]
    assert failed["reason"] == reason
    assert "English" not in repr(logs)


def test_a_member_list_answered_503_ends_the_sync_and_rests(archive, site, finished):
    site.store({"58": [2, 1]})
    stub = site({"58": [2, 1]}, {"members": 503})
    response = TestClient(app).post(f"/api/blogs/sync?service={SERVICE}")
    assert response.status_code == 502
    assert response.json()["resting_kind"] == "busy"
    assert _backup(archive) == {"sync_failed": True}
    assert stub.calls == [("members", "")]
    assert finished == [False, False]
    assert "last_sync" not in archive.read_index()


@pytest.mark.parametrize("error", [aiohttp.ClientError("x"), TimeoutError()])
def test_a_member_list_lost_to_the_network_ends_the_sync(
    archive, site, finished, error
):
    site.store({"58": [2, 1]})
    stub = site({"58": [2, 1]}, {"members": error})
    result = _visit(archive)
    assert result["sync_failed"] is True
    assert result["sync_failed_reason"] == "members_unreachable"
    assert _backup(archive) == {"sync_failed": True}
    assert stub.calls == [("members", "")] * 2  # no post is asked for
    assert finished == [False, False]
    assert _ids(archive.read_index(), "58") == {"58001", "58002"}


def _checks_started_by(monkeypatch, by_user: bool) -> list[str]:
    """Runs the manager's backup; the services whose list check it started."""
    started: list[str] = []
    monkeypatch.setattr(
        BlogBackupManager,
        "start_list_check",
        lambda _self, service, **_kwargs: started.append(service),
    )
    manager = BlogBackupManager()
    with (
        patch("backend.services.media_pregen.request"),
        patch("backend.services.search_service.get_search_service") as search,
    ):
        search.return_value.index_blogs_for_service = AsyncMock(return_value=0)
        try:
            manager.start([SERVICE], by_user=by_user)
            assert manager.wait_drained(SERVICE, 5) is True
        finally:
            manager.shutdown()
    return started


@pytest.mark.parametrize(
    "members,backed_up,started",
    [
        (None, 2, [SERVICE]),
        (500, 2, []),  # refused: the known posts are backed up, and no more
        (aiohttp.ClientError("x"), 0, []),
    ],
)
def test_a_list_check_follows_only_a_backup_that_read_the_member_list(
    archive, site, monkeypatch, members, backed_up, started
):
    site.store({"58": [2, 1]}, list_check={"done": False, "page": 0})
    stub = site({"58": [2, 1]}, {"members": members})
    assert _checks_started_by(monkeypatch, by_user=True) == started
    assert stub.count("post") == backed_up


def test_a_held_backup_starts_no_list_check(archive, site, monkeypatch):
    site.store({"58": [2, 1]}, list_check={"done": False, "page": 0})
    stub = site({"58": [2, 1]})
    _automatic(archive)
    assert bs.lists_to_check(archive.read_index()) == ["58"]
    before = len(stub.calls)
    assert _checks_started_by(monkeypatch, by_user=False) == []
    assert len(stub.calls) == before


@pytest.mark.parametrize("answer", [500, 503, aiohttp.ClientError("x"), TimeoutError()])
def test_the_members_come_from_the_index_when_the_site_fails(
    archive, site, finished, answer
):
    site.store({"58": [2, 1]})
    stub = site({"58": [2, 1]}, {"members": answer})
    assert asyncio.run(archive.svc.get_blog_members(SERVICE)) == {"58": _name("58")}
    assert stub.calls == [("members", "")]
    assert finished == [False]


@pytest.mark.parametrize(
    "answer,from_index",
    [(None, False), (503, True), (aiohttp.ClientError("x"), True)],
)
def test_the_member_read_says_whether_the_names_are_those_of_the_index(
    archive, site, answer, from_index
):
    site.store({"58": [2, 1], "59": [1]})
    site({"58": [2, 1]}, {"members": answer})  # the site lists one of the two
    names, given = asyncio.run(archive.svc.read_blog_members(SERVICE))
    assert given is from_index
    assert set(names) == ({"58", "59"} if from_index else {"58"})
    assert asyncio.run(archive.svc.read_blog_members("yodel")) == ({}, False)


def test_the_member_read_says_so_during_a_stand_down_too(archive, site):
    site.store({"58": [2, 1]})
    site({"58": [2, 1]}, {"members": 429})
    _visit(archive)
    stub = site({"58": [2, 1]})
    read = asyncio.run(archive.svc.read_blog_members(SERVICE))
    assert read == ({"58": _name("58")}, True)
    assert stub.calls == []


def test_a_nogizaka_post_left_out_of_her_list_is_no_miss(nogizaka):
    nogizaka.write_index([_blog_row(str(d), d) for d in (21, 20, 19, 18)])
    listing = [
        SkippedPost("22", "unreadable"),  # nobody waits for this one
        SkippedPost("21", "refused"),
        SkippedPost("20", "unreadable"),
        SkippedPost("19", "gone"),
        _full("18", 18),
        _full("17", 17),
    ]
    scraper = NogizakaScraper(listing)
    with capture_logs() as logs:
        stats = _stage2(nogizaka, scraper)
    assert (stats["downloaded"], stats["failed"], stats["removed"]) == (1, 2, 1)
    assert scraper.given == ["18"]  # nothing left to look for
    (left_out,) = [e for e in logs if e["event"] == "blog_list_posts_left_out"]
    assert (left_out["unreadable"], left_out["refused"], left_out["gone"]) == (2, 1, 1)
    rows = {b["id"]: b for b in nogizaka.read_index()["members"]["58"]["blogs"]}
    assert rows["19"]["gone_count"] == 1 and "removed" not in rows["19"]
    for blog_id in ("21", "20"):
        assert rows[blog_id]["failures"] == 1
        assert not rows[blog_id].get("list_misses")

    with _at(5):  # no sooner than any other walk
        assert _stage2(nogizaka, scraper)["total"] == 0
    whole = NogizakaScraper([_full(str(d), d) for d in (21, 20, 19)])
    with _at(7):
        assert _stage2(nogizaka, whole)["downloaded"] == 2  # the gone one waits a day


def test_a_nogizaka_list_that_cannot_be_read_is_not_walked_by_every_backup(nogizaka):
    nogizaka.write_index([_blog_row("20", 20)])
    scraper = NogizakaScraper([_list_error("unreadable")])
    with capture_logs() as logs:
        assert _stage2(nogizaka, scraper)["failed"] == 1
    (failed,) = [e for e in logs if e["event"] == "blog_list_read_failed"]
    assert failed["reason"] == "unreadable"
    with _at(5):
        assert _stage2(nogizaka, scraper)["total"] == 0
    assert scraper.walks == 1
    (row,) = nogizaka.read_index()["members"]["58"]["blogs"]
    assert row["list_misses"] == 0


def test_a_list_that_cannot_be_read_is_no_look_at_a_hidden_member(
    nogizaka, monkeypatch
):
    class ErrorAnswer(NogizakaSite):
        def body(self, kind, key):
            return 'res({"status": "error"});'

    nogizaka.write_index([{**_blog_row("58001"), "removed": True}], blogs_removed=True)
    stub = ErrorAnswer({"58": [1]})
    monkeypatch.setattr(bs.aiohttp, "ClientSession", stub)
    for hour, asked in ((0, 1), (1, 1), (23, 1), (25, 2)):
        with _at(hour):
            asyncio.run(BlogService().download_blog_content("nogizaka46"))
        assert stub.count("list") == asked
    member = nogizaka.read_index()["members"]["58"]
    assert member["blogs_removed"] is True
    assert "blogs_removed_at" not in member

    stub = NogizakaSite({"58": [1]})
    monkeypatch.setattr(bs.aiohttp, "ClientSession", stub)
    with _at(50):  # not thirty days later
        asyncio.run(BlogService().download_blog_content("nogizaka46"))
    assert nogizaka.read_index()["members"]["58"]["blogs_removed"] is False


def test_a_post_page_that_cannot_be_read_is_no_look_at_a_hidden_member(
    archive, site, monkeypatch
):
    class Maintenance(Site):
        def body(self, kind, key):
            return "<p>メンテナンス中です</p>"

    looked_at = (START - timedelta(days=40)).isoformat()
    site.store({"58": [1], "59": [1]}, blogs_removed_at=looked_at)
    _hide(archive, "58")
    _hide(archive, "59")
    stub = Maintenance({})
    monkeypatch.setattr(bs.aiohttp, "ClientSession", stub)
    # An unreadable page ends the looks of its backup; each member waits a day.
    for hour, asked, looks in ((0, 1, 1), (1, 2, 1), (23, 2, 0), (24.5, 3, 1)):
        with _at(hour), capture_logs() as logs:
            asyncio.run(BlogService().download_blog_content(SERVICE))
        assert len(stub.calls) == asked
        put_off = [e for e in logs if e["event"] == "blog_member_review_put_off"]
        assert [(e["reason"], e["status"]) for e in put_off] == [
            ("unreadable", 200)
        ] * looks
        reviewed = [e for e in logs if e["event"] == "blog_hidden_members_reviewed"]
        assert [e["count"] for e in reviewed] == [0] * looks
    first, second, third = [key for _kind, key in stub.calls]
    assert {first, second} == {"58001", "59001"} and third == first
    for member in archive.read_index()["members"].values():
        assert member["blogs_removed"] is True
        assert member["blogs_removed_at"] == looked_at

    site({"58": [1], "59": [1]})
    with _at(50):  # not thirty days later
        asyncio.run(BlogService().download_blog_content(SERVICE))
    for member in archive.read_index()["members"].values():
        assert member["blogs_removed"] is False


def test_a_post_page_that_cannot_be_read_says_try_later(archive, site, monkeypatch):
    class Maintenance(Site):
        def body(self, kind, key):
            return "<p>メンテナンス中です</p>"

    monkeypatch.setattr(bs, "_queue_search_index", lambda service: None)
    site.store({"58": [2, 1]})
    monkeypatch.setattr(bs.aiohttp, "ClientSession", Maintenance({"58": [2, 1]}))
    client = TestClient(app)
    url = f"/api/blogs/content?service={SERVICE}&blog_id="
    with capture_logs() as logs:
        response = client.get(f"{url}58002")
    assert response.status_code == 502
    assert response.json() == {"detail": "blog_try_later", "code": "blog_try_later"}
    (event,) = [e for e in logs if e["event"] == "blog_content_unreadable"]
    assert (event["reason"], event["status"]) == ("unreadable", 200)
    assert list(archive.index_path.parent.glob("*/*/blog.json")) == []
    assert client.get(f"{url}unknown").status_code == 404

    site({"58": [2, 1]})
    assert client.get(f"{url}58002").status_code == 200


def test_a_certificate_error_on_an_opened_post_is_a_logged_failure(archive, site):
    site.store({"58": [1]})
    stub = site({"58": [1]}, {"post": _certificate_error()})
    with capture_logs() as logs:
        response = TestClient(app).get(
            f"/api/blogs/content?service={SERVICE}&blog_id=58001"
        )
    assert stub.count("post") == 1
    assert response.status_code == 500  # not 404: the post is known
    assert response.json()["detail"] == "An internal error occurred"
    assert "certificate" not in response.text.lower()
    (event,) = [e for e in logs if e["event"] == "blog_content_failed"]
    assert event == {
        "event": "blog_content_failed",
        "service": SERVICE,
        "blog_id": "58001",
        "error_type": "ClientConnectorCertificateError",
        "log_level": "error",
    }
    assert "has expired" not in repr(logs)


def test_a_refused_post_page_also_says_try_later_without_its_text():
    from backend.api import blogs

    error = BlogDetailError("English text", 503, reason="refused")
    with patch.object(
        blogs.blog_service, "get_blog_content", AsyncMock(side_effect=error)
    ):
        response = TestClient(app).get(
            f"/api/blogs/content?service={SERVICE}&blog_id=1"
        )
    assert response.status_code == 502
    assert response.json()["code"] == "blog_try_later"
    assert "English" not in response.text


def test_an_undated_nogizaka_post_waits_and_costs_no_request(nogizaka, monkeypatch):
    class Undated(NogizakaSite):
        def body(self, kind, key):
            date = f'"{_day(2):%Y/%m/%d} 10:00:00"'
            return super().body(kind, key).replace(date, "null")

    stub = Undated({"58": [3, 2, 1]})
    monkeypatch.setattr(bs.aiohttp, "ClientSession", stub)
    asyncio.run(BlogService().sync_full_backup("nogizaka46"))
    assert stub.count("list") == 2  # one page for the index, one for the posts
    index = nogizaka.read_index()
    assert _ids(index, "58") == {"58003", "58001"}
    (waiting,) = index["members"]["58"]["pending_dates"]
    assert waiting["id"] == "58002"
    recent = asyncio.run(nogizaka.svc.get_recent_posts("nogizaka46"))
    assert [post["id"] for post in recent] == ["58003", "58001"]

    asyncio.run(BlogService().sync_blog_metadata("nogizaka46"))
    assert stub.count("list") == 3  # her page, and no search for the post

    dated = NogizakaSite({"58": [3, 2, 1]})
    monkeypatch.setattr(bs.aiohttp, "ClientSession", dated)
    index["members"]["58"]["blogs"] = [_stored_row("58", 1)]  # she is behind
    nogizaka.index_path.write_text(
        json.dumps(index, ensure_ascii=False), encoding="utf-8"
    )
    bs._forget_index(nogizaka.index_path)
    asyncio.run(BlogService().sync_blog_metadata("nogizaka46"))
    member = nogizaka.read_index()["members"]["58"]
    assert _ids({"members": {"58": member}}, "58") == {"58003", "58002", "58001"}
    assert member["pending_dates"] == []


class BrokenNogizakaSite(NogizakaSite):
    """``no_text``: days whose post has no readable text; ``bad_page``: a list page
    that answers 200 without a list; ``no_photo``: days without a main photo."""

    no_text: tuple = ()
    no_photo: tuple = ()
    bad_page = None

    def _route(self, url, params):
        # Without ``ct`` it is the whole group's list: here the same posts.
        return super()._route(url, {"ct": "58", **params})

    def body(self, kind, key):
        body = super().body(kind, key)
        if kind != "list":
            return body
        if key == self.bad_page:
            return 'res({"status": "error"});'
        rows = json.loads(body[len("res(") : -len(");")])["data"]
        for row in rows:
            day = int(row["code"][2:])
            if day in self.no_text:
                row["text"] = None
            if day in self.no_photo:
                row["img"] = None
                row["text"] += f'<img src="https://www.nogizaka46.com/text/{day}.jpg">'
        return f"res({json.dumps({'data': rows}, ensure_ascii=False)});"


@pytest.fixture
def nogizaka_site(nogizaka, monkeypatch):
    import pysaka.blog.nogizaka as scraper

    monkeypatch.setattr(scraper, "PAGE_DELAY", 0)
    monkeypatch.setattr(scraper, "FULL_CONTENT_PAGE_DELAY", 0)

    def put(days, **broken) -> BrokenNogizakaSite:
        stub = BrokenNogizakaSite({"58": days})
        vars(stub).update(broken)
        monkeypatch.setattr(bs.aiohttp, "ClientSession", stub)
        return stub

    return put


SEVENTY = list(range(70, 0, -1))


@pytest.mark.parametrize(
    "broken,pages",
    [
        ({"no_text": (5,)}, 3),  # her list names the post, on its third page
        ({"bad_page": "58/1"}, 2),  # the post is behind the second page
    ],
)
def test_count_walks_for_a_nogizaka_post_that_never_comes(
    nogizaka, nogizaka_site, broken, pages
):
    """6 hours, 24 hours, then 7 days apart."""
    nogizaka.write_index([_stored_row("58", 5)])
    stub = nogizaka_site(SEVENTY, **broken)
    walks = [
        *[(0, 1), (5, 1), (7, 2), (30, 2), (32, 3)],
        *[(199, 3), (201, 4), (368, 4), (370, 5)],
    ]
    for hour, count in walks:
        with _at(hour):
            asyncio.run(BlogService().download_blog_content("nogizaka46"))
        assert stub.count("list") == count * pages, hour
    (row,) = nogizaka.read_index()["members"]["58"]["blogs"]
    assert row["list_waits"] == 5 and not row.get("list_misses")

    nogizaka_site(SEVENTY)
    with _at(539):
        stats = asyncio.run(BlogService().download_blog_content("nogizaka46"))
    assert stats["downloaded"] == 1
    (row,) = nogizaka.read_index()["members"]["58"]["blogs"]
    assert row["list_waits"] == 0


def test_count_a_first_read_with_nogizaka_posts_that_have_no_main_photo(
    nogizaka, nogizaka_site
):
    stub = nogizaka_site(SEVENTY, no_photo=(70, 40, 5))
    asyncio.run(BlogService().sync_blog_metadata("nogizaka46"))
    assert stub.count("list") == 3  # her own list, and nothing per post
    without = ["58070", "58040", "58005"]
    assert [_row(nogizaka, blog_id)["thumbnail"] for blog_id in without] == [None] * 3

    async def search():  # what the sync asked for before, on top of these three
        scraper = bs.get_scraper(bs.get_service_enum("nogizaka46"), stub)
        for blog_id in without:
            await scraper.get_blog_detail_metadata(blog_id)

    asyncio.run(search())
    assert stub.count("list") == 3 + 5

    asyncio.run(BlogService().sync_blog_metadata("nogizaka46"))
    assert stub.count("list") == 8 + 1  # nor when a later sync meets them

    asyncio.run(BlogService().sync_full_backup("nogizaka46"))
    for day, blog_id in zip((70, 40, 5), without):
        row = _row(nogizaka, blog_id)
        assert row["thumbnail"] == f"https://www.nogizaka46.com/text/{day}.jpg"


def test_a_nogizaka_member_with_only_an_undated_post_owes_no_history(
    nogizaka, monkeypatch
):
    class Undated(NogizakaSite):
        def body(self, kind, key):
            date = f'"{_day(2):%Y/%m/%d} 10:00:00"'
            return super().body(kind, key).replace(date, "null")

    monkeypatch.setattr(bs.aiohttp, "ClientSession", Undated({"58": [2]}))
    asyncio.run(BlogService().sync_blog_metadata("nogizaka46"))
    member = nogizaka.read_index()["members"]["58"]
    assert "history_incomplete" not in member
    assert [p["id"] for p in member["pending_dates"]] == ["58002"]

    stub = Undated({"58": [3, 2]})
    monkeypatch.setattr(bs.aiohttp, "ClientSession", stub)
    asyncio.run(BlogService().sync_blog_metadata("nogizaka46"))  # at once
    assert _ids(nogizaka.read_index(), "58") == {"58003"}
    assert stub.count("list") == 1


# --- Wave 3: a list whose dates cannot be read --------------------------------


class ChangedDates(NogizakaSite):
    """A Nogizaka list whose dates are written in a way pysaka cannot read;
    ``kept``: the ids of the posts whose date is still written as before."""

    kept: tuple = ()

    def body(self, kind, key):
        body = super().body(kind, key)
        if kind != "list":
            return body
        rows = json.loads(body[len("res(") : -len(");")])["data"]
        for row in rows:
            if row["code"] not in self.kept:
                row["date"] = row["date"].replace("/", "-")
        return f"res({json.dumps({'data': rows}, ensure_ascii=False)});"


@pytest.fixture
def changed_dates(nogizaka, monkeypatch):
    """``changed_dates(posts, kept)`` puts such a site in place; ``store`` writes
    the index, with ``member`` added to each member's row."""
    import pysaka.blog.nogizaka as scraper

    monkeypatch.setattr(scraper, "PAGE_DELAY", 0)

    def put(posts, kept=()) -> ChangedDates:
        stub = ChangedDates(posts)
        stub.kept = kept
        monkeypatch.setattr(bs.aiohttp, "ClientSession", stub)
        return stub

    def store(posts, **member):
        nogizaka.index_path.parent.mkdir(parents=True, exist_ok=True)
        rows = {
            mid: {
                "name": _name(mid),
                "blogs": [_stored_row(mid, d) for d in days],
                **member,
            }
            for mid, days in posts.items()
        }
        nogizaka.index_path.write_text(
            json.dumps({"members": rows}, ensure_ascii=False), encoding="utf-8"
        )

    put.store = store
    return put


def _stopped_undated(logs) -> list[tuple]:
    """``members`` and ``rows`` of every ``blog_list_stopped_undated`` line."""
    return [
        (e["members"], e["rows"])
        for e in logs
        if e["event"] == "blog_list_stopped_undated"
    ]


def test_a_list_without_a_readable_date_costs_one_request_per_member_and_check(
    nogizaka, changed_dates
):
    """The first page of each list ends at a stored post, and the read with it."""
    posts = {"58": SEVENTY, "59": SEVENTY}
    changed_dates.store(posts)
    stub = changed_dates({**posts, "58": [71, *SEVENTY]})
    with capture_logs() as logs:
        asyncio.run(BlogService().sync_blog_metadata("nogizaka46"))
    assert stub.count("list") == 2  # not the 3 pages of each list
    assert _stopped_undated(logs) == [(2, 64)]  # one line for the run

    asyncio.run(BlogService().sync_blog_metadata("nogizaka46"))
    assert stub.count("list") == 4
    index = nogizaka.read_index()
    assert len(_ids(index, "58")) == len(_ids(index, "59")) == 70
    # Her new post waits for a date it can be stored with.
    assert [p["id"] for p in index["members"]["58"]["pending_dates"]] == ["58071"]


@pytest.mark.parametrize(
    "stored,kept",
    [
        (SEVENTY, "58070"),  # her newest post, the first row
        (SEVENTY[31:], "58039"),  # the last row of the page, 31 new posts above it
    ],
)
def test_one_readable_date_on_the_first_page_lets_the_read_go_on(
    nogizaka, changed_dates, stored, kept
):
    changed_dates.store({"58": stored})
    stub = changed_dates({"58": SEVENTY}, kept=(kept,))
    with capture_logs() as logs:
        asyncio.run(BlogService().sync_blog_metadata("nogizaka46"))
    assert stub.count("list") == 3  # to the end of her list
    assert _stopped_undated(logs) == []


def test_a_whole_read_is_never_cut_for_want_of_a_date(nogizaka, changed_dates):
    changed_dates.store({"58": SEVENTY}, history_incomplete=True)
    stub = changed_dates({"58": SEVENTY})
    with capture_logs() as logs:
        asyncio.run(BlogService().sync_blog_metadata("nogizaka46"))
    assert stub.count("list") == 3
    assert nogizaka.read_index()["members"]["58"]["history_incomplete"] is False
    assert _stopped_undated(logs) == []


class ChangedDays(DatedSite):
    """A Hinatazaka list whose days are written in a way pysaka cannot read; the
    page of a post has its date as before."""

    def body(self, kind, key):
        body = super().body(kind, key)
        if kind != "list":
            return body
        return re.sub(r"(\d{4})\.(\d\d)\.(\d\d)</div>", r"\1-\2-\3</div>", body)


def test_such_a_read_ends_at_a_stored_post_and_leaves_no_unread_post_above_it(
    archive, site, monkeypatch
):
    """The pages of her new posts date them, so the cursor moves past them all."""
    days = list(range(45, 0, -1))
    site.store({"58": days[40:]})
    stub = ChangedDays({"58": days})
    monkeypatch.setattr(bs.aiohttp, "ClientSession", stub)
    with capture_logs() as logs:
        _visit(archive)
    assert _ids(archive.read_index(), "58") == {f"58{day:03d}" for day in days}
    # 5 pages of 10 up to the first stored post, and a page for each new post.
    assert (stub.count("list"), stub.count("post")) == (5, 40)
    assert _stopped_undated(logs) == [(1, 41)]


# --- The list of posts is kept between runs -----------------------------------

TWELVE = [str(i) for i in range(1, 13)]


def _twelve() -> ListScraper:
    return ListScraper({mid: [_entry(f"{mid}00", 5)] for mid in TWELVE})


class HeldScraper(ListScraper):
    """``held`` members answer only once ``ready()`` is true."""

    def __init__(self, listing, held, ready):
        super().__init__(listing)
        self.held = held
        self.ready = ready

    async def get_blogs_metadata(
        self, member_id, since_date=None, max_pages=None, member_name=None
    ):
        if member_id in self.held:
            for _ in range(500):  # gives up after 5 s: the asserts then say why
                if self.ready():
                    break
                await asyncio.sleep(0.01)
        async for entry in super().get_blogs_metadata(
            member_id, since_date, max_pages, member_name
        ):
            yield entry


def _list_with_saves(
    archive, monkeypatch, after_save, cancel=None, scraper=None
) -> dict:
    """A list sync of twelve members; ``after_save(n)`` runs for the n-th save."""
    real = BlogService.save_blog_index
    count = 0

    async def save(self, service, index, *, merge=True):
        nonlocal count
        count += 1
        number = count
        after_save(number, index)
        await real(self, service, index, merge=merge)
        if cancel is not None:
            cancel.set()

    with monkeypatch.context() as patched:
        patched.setattr(BlogService, "save_blog_index", save)
        stub = scraper or _twelve()
        patched.setattr(bs, "get_scraper", lambda *_a: stub)
        return asyncio.run(archive.svc.sync_blog_metadata(SERVICE, cancel_event=cancel))


def test_list_is_saved_every_five_members(archive, monkeypatch):
    saved: list[set[str]] = []
    # The last two answer only after the second save, so ten had finished for it.
    scraper = HeldScraper(_twelve().listing, {"11", "12"}, lambda: len(saved) >= 2)
    _list_with_saves(
        archive,
        monkeypatch,
        lambda _n, index: saved.append(set(index["members"])),
        scraper=scraper,
    )
    assert saved == [set(TWELVE[:5]), set(TWELVE[:10]), set(TWELVE)]
    assert archive.read_index()["last_run_finished"] is True


def test_the_save_after_five_counts_finished_members_not_started_ones(
    archive, monkeypatch
):
    saved: list[set[str]] = []
    scraper = HeldScraper(_twelve().listing, {"1"}, lambda: bool(saved))
    _list_with_saves(
        archive,
        monkeypatch,
        lambda _n, index: saved.append(set(index["members"])),
        scraper=scraper,
    )
    assert saved[0] == set(TWELVE[1:6])
    assert saved[-1] == set(TWELVE)


def test_a_run_over_unchanged_members_saves_only_at_the_end(archive, monkeypatch):
    _stage1(archive, _twelve())
    saved: list[int] = []
    with capture_logs() as logs:
        _list_with_saves(archive, monkeypatch, lambda n, _i: saved.append(n))
    assert saved == [1]
    skipped = [e for e in logs if e["event"] == "blog_index_checkpoint_skipped"]
    assert [e["members"] for e in skipped] == [5, 10]


def test_members_listed_before_a_stop_are_read_incrementally_next_time(
    archive, monkeypatch
):
    _list_with_saves(archive, monkeypatch, lambda _n, _i: None, threading.Event())
    index = archive.read_index()
    assert set(index["members"]) == set(TWELVE[:5])
    assert index["last_run_finished"] is False

    again = _twelve()
    _stage1(archive, again)
    assert set(again.asked) == set(TWELVE)
    assert all(again.asked[mid][0] is not None for mid in TWELVE[:5])
    assert all(again.asked[mid] == (None, MAX_PAGES_SAFETY_CAP) for mid in TWELVE[5:])
    assert archive.read_index()["last_run_finished"] is True


def test_a_checkpoint_that_cannot_be_saved_does_not_end_the_listing(
    archive, monkeypatch
):
    def full_once(number, _index):
        if number == 1:
            raise OSError(errno.ENOSPC, "full")

    with capture_logs() as logs:
        result = _list_with_saves(archive, monkeypatch, full_once)
    assert "sync_failed" not in result
    (failed,) = [e for e in logs if e["event"] == "blog_index_checkpoint_failed"]
    assert failed["error_type"] == "OSError"
    assert set(archive.read_index()["members"]) == set(TWELVE)


def test_unfinished_run_is_not_held_for_thirty_minutes(archive, site):
    site.store({"58": [1]})
    scraper = ListScraper({"58": []})
    scraper.get_members = AsyncMock(side_effect=RuntimeError("x"))
    with patch.object(bs, "get_scraper", return_value=scraper):
        with pytest.raises(RuntimeError):
            _automatic(archive)
    assert archive.read_index()["last_run_finished"] is False

    site({"58": [1]})
    assert "held" not in _automatic(archive)


def test_finished_run_is_still_held(archive, site):
    site.store({"58": [1]})
    site({"58": [1]})
    assert "held" not in _automatic(archive)
    assert archive.read_index()["last_run_finished"] is True
    assert _automatic(archive) == {"held": True}


def test_a_run_in_which_every_member_failed_has_finished(archive):
    archive.write_index([_blog_row("1")])
    result = _stage1(archive, ListScraper({"58": [aiohttp.ClientError("x")]}))
    assert result["sync_failed"] is True
    assert archive.read_index()["last_run_finished"] is True


def test_a_stood_down_run_has_not_finished(archive, site):
    site.store({"58": [1]})
    site({"58": [1]}, {"list": 503})
    assert _visit(archive)["sync_failed_reason"] == "stand_down"
    assert archive.read_index()["last_run_finished"] is False


def test_a_run_that_could_not_reach_the_member_list_has_finished(archive):
    archive.write_index([_blog_row("1")])
    scraper = ListScraper({})
    scraper.get_members = AsyncMock(side_effect=_list_error("network"))
    result = _stage1(archive, scraper)
    assert result["sync_failed_reason"] == "members_unreachable"
    assert archive.read_index()["last_run_finished"] is True


def test_a_stage_two_save_leaves_the_mark_on_disk_alone(archive):
    archive.write_index([_blog_row("1")])

    def mark(finished):
        bs._set_index_value(
            SERVICE, archive.index_path, "last_run_finished", lambda: finished
        )

    async def a_listing_starts(_blog_id):
        mark(False)

    mark(True)  # what stage 2 loads
    _stage2(archive, FakeScraper(on_detail=a_listing_starts))
    assert (archive.folder("1") / "blog.json").exists()
    assert archive.read_index()["last_run_finished"] is False


def test_index_without_the_key_behaves_as_before(archive):
    now = datetime.now(timezone.utc).isoformat()
    archive.index_path.parent.mkdir(parents=True, exist_ok=True)
    archive.index_path.write_text(
        json.dumps({"members": {}, bs.AUTO_CHECK_KEY: now}), encoding="utf-8"
    )
    assert bs._checked_recently(SERVICE, archive.index_path) is True


def test_the_unfinished_mark_survives_a_merge():
    unfinished = {"members": {}, "last_run_finished": False}
    assert (
        bs._merge_blog_index(unfinished, {"members": {}})["last_run_finished"] is False
    )
    finished = {"members": {}, "last_run_finished": True}
    assert bs._merge_blog_index(unfinished, finished)["last_run_finished"] is True
