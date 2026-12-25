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
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import aiohttp
import pytest
import time_machine
from fastapi.testclient import TestClient
from pysaka.blog import MAX_PAGES_SAFETY_CAP, BlogGoneError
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
    assert removed == {"1": None, "2": True, "3": None}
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
    not be used. An error in ``listing`` is raised after the entries before it."""

    def __init__(self, listing):
        self.listing = listing
        self.walks = 0
        self.given: list[str] = []

    async def get_blogs(self, _member_id, since_date=None):
        self.walks += 1
        for item in self.listing:
            if isinstance(item, Exception):
                raise item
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
        ("get", "members?service=hinatazaka46", "get_blog_members"),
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
    """Posts stored: the whole read waits 6 h, then 24 h every time."""
    days = list(range(30, 0, -1))
    site.store({"58": days[:10]}, history_incomplete=True)
    stub = site({"58": days}, {"list": lambda key: 500 if key == "58/2" else None})
    whole = []
    for hour in range(0, 80):
        before = stub.count("list")
        with _at(hour + 0.01 * hour):
            _visit(archive)
        if stub.count("list") - before == 3:
            whole.append(hour)
    assert whole == [0, 6, 30, 54, 78]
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
    assert archive.index_path.read_bytes() == b'{"members": {'  # left as it is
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
