import asyncio
import json
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
from structlog.testing import capture_logs

from backend.services.memories import oshi

_REAL_NAMES_PATH = oshi._names_path
_REAL_BLOG_CACHE_PATH = oshi._blog_cache_path


@pytest.fixture(autouse=True)
def _isolate(tmp_path):
    oshi._members_cache.clear()
    oshi._failed_until.clear()
    oshi._refreshing.clear()
    with (
        patch.object(oshi, "_names_path", lambda: tmp_path / "oshi_member_names.json"),
        patch.object(
            oshi, "_blog_cache_path", lambda service: tmp_path / f"{service}_mc.json"
        ),
    ):
        yield tmp_path
    oshi._members_cache.clear()
    oshi._failed_until.clear()
    oshi._refreshing.clear()


async def _drain():
    """Let the background refresh (if any) finish."""
    for task in list(oshi._refreshing.values()):
        await task
    await asyncio.sleep(0)


def _fetcher(result=None, exc=None, gate=None, from_index=False):
    """``from_index``: the names are the blog index's, the site gave none."""
    calls = {"n": 0}

    class Fetch:
        async def read_blog_members(self, service):
            calls["n"] += 1
            if gate is not None:
                await gate.wait()
            if exc is not None:
                raise exc
            return result, from_index

    return Fetch, calls


# --- oshi_names ------------------------------------------------------------


@pytest.mark.asyncio
async def test_resolves_blog_ids_to_normalized_names():
    with (
        patch.object(
            oshi,
            "load_config",
            AsyncMock(return_value={"oshi_members": {"hinatazaka46": ["12", "99"]}}),
        ),
        patch.object(
            oshi, "_blog_members", AsyncMock(return_value={"12": "空野 ひかり"})
        ),
    ):
        assert await oshi.oshi_names("hinatazaka46") == {"空野ひかり"}


@pytest.mark.asyncio
async def test_no_setting_is_empty():
    with patch.object(oshi, "load_config", AsyncMock(return_value={})):
        assert await oshi.oshi_names("hinatazaka46") == set()


@pytest.mark.asyncio
async def test_blog_members_failure_is_empty():
    with (
        patch.object(
            oshi, "load_config", AsyncMock(return_value={"oshi_members": {"s": ["1"]}})
        ),
        patch.object(oshi, "_blog_members", AsyncMock(return_value={})),
    ):
        assert await oshi.oshi_names("s") == set()


# --- never waits on the network --------------------------------------------


@pytest.mark.asyncio
async def test_slow_network_returns_saved_names_immediately(_isolate):
    (_isolate / "oshi_member_names.json").write_text(
        json.dumps({"s": {"12": "空野 ひかり"}}), encoding="utf-8"
    )
    gate = asyncio.Event()  # never set: the fetch hangs
    fetch, calls = _fetcher({"12": "x"}, gate=gate)
    with patch.object(oshi, "BlogService", fetch):
        got = await asyncio.wait_for(oshi._blog_members("s"), timeout=1)
        assert got == {"12": "空野 ひかり"}
        await asyncio.sleep(0)
        assert calls["n"] == 1  # refresh started in the background
        # Repeat callers are served from memory and share the one refresh.
        assert await oshi._blog_members("s") == {"12": "空野 ひかり"}
        assert calls["n"] == 1
        oshi._refreshing["s"].cancel()


@pytest.mark.asyncio
async def test_falls_back_to_blog_members_cache(_isolate):
    (_isolate / "s_mc.json").write_text(
        json.dumps(
            {
                "hash": "h",
                "members": [
                    {"id": "12", "name": "空野 ひかり", "thumbnail": None},
                    {"id": "", "name": "skip"},
                    "junk",
                ],
            }
        ),
        encoding="utf-8",
    )
    fetch, _ = _fetcher(exc=RuntimeError("down"))
    with patch.object(oshi, "BlogService", fetch), capture_logs() as logs:
        assert await oshi._blog_members("s") == {"12": "空野 ひかり"}
        await _drain()
    disk = [e for e in logs if e["event"] == "oshi_members_from_disk"]
    assert disk[0]["source"] == "blog_cache" and disk[0]["count"] == 1


@pytest.mark.asyncio
async def test_nothing_known_returns_empty_without_waiting():
    gate = asyncio.Event()
    fetch, calls = _fetcher({"12": "空野 ひかり"}, gate=gate)
    with patch.object(oshi, "BlogService", fetch):
        assert await asyncio.wait_for(oshi._blog_members("s"), timeout=1) == {}
        gate.set()
        await _drain()
        # Next call has the refreshed names.
        assert await oshi._blog_members("s") == {"12": "空野 ひかり"}
    assert calls["n"] == 1


@pytest.mark.asyncio
async def test_refresh_times_out_and_failure_is_cached():
    gate = asyncio.Event()
    fetch, calls = _fetcher({"12": "x"}, gate=gate)
    now = [1000.0]
    with (
        patch.object(oshi, "BlogService", fetch),
        patch.object(oshi, "_REFRESH_TIMEOUT_SECONDS", 0.01),
        patch.object(oshi, "_now", lambda: now[0]),
        capture_logs() as logs,
    ):
        assert await oshi._blog_members("s") == {}
        await _drain()
        assert any(
            e["event"] == "oshi_members_unavailable"
            and e["error_type"] == "TimeoutError"
            for e in logs
        )
        now[0] += 299
        await oshi._blog_members("s")
        assert "s" not in oshi._refreshing  # failure cached: no new fetch
        assert calls["n"] == 1
        assert any(e["event"] == "oshi_refresh_skipped" for e in logs)
        now[0] += 2
        gate.set()
        await oshi._blog_members("s")
        await _drain()
    assert calls["n"] == 2  # retried after five minutes


@pytest.mark.asyncio
async def test_empty_result_is_cached_as_failure():
    fetch, calls = _fetcher({})
    with patch.object(oshi, "BlogService", fetch), capture_logs() as logs:
        await oshi._blog_members("s")
        await _drain()
        await oshi._blog_members("s")
        await _drain()
    assert calls["n"] == 1
    assert any(e["event"] == "oshi_members_empty" and e["service"] == "s" for e in logs)


# --- the blog index's names in place of the site's -------------------------


def _unavailable(logs) -> list[tuple]:
    """``reason`` and ``filled`` of every ``oshi_members_unavailable`` line."""
    return [
        (e.get("reason"), e.get("filled"))
        for e in logs
        if e["event"] == "oshi_members_unavailable"
    ]


@pytest.mark.asyncio
async def test_index_names_are_a_failed_refresh_and_are_not_saved(_isolate):
    fetch, calls = _fetcher({"12": "空野 ひかり"}, from_index=True)
    now = [1000.0]
    with (
        patch.object(oshi, "BlogService", fetch),
        patch.object(oshi, "_now", lambda: now[0]),
        capture_logs() as logs,
    ):
        assert await oshi._blog_members("s") == {}
        await _drain()
        # Nothing else is known, so her name is served; not as the site's answer.
        assert await oshi._blog_members("s") == {"12": "空野 ひかり"}
        assert not (_isolate / "oshi_member_names.json").exists()
        now[0] += 299
        await oshi._blog_members("s")
        assert calls["n"] == 1  # paused, as after any failed refresh
        now[0] += 2
        await oshi._blog_members("s")
        await _drain()
    assert calls["n"] == 2  # asked again after five minutes, not after an hour
    assert not (_isolate / "oshi_member_names.json").exists()
    assert _unavailable(logs) == [("stored_index", 1), ("stored_index", 0)]
    assert "ひかり" not in repr(logs)


@pytest.mark.asyncio
async def test_index_names_fill_only_the_ids_that_have_no_name(_isolate):
    saved = {"s": {"12": "空野 ひかり", "7": "月岡 あかり"}}
    path = _isolate / "oshi_member_names.json"
    path.write_text(json.dumps(saved), encoding="utf-8")
    index_names = {"12": "空野 ひかる", "34": "海野 つばさ", "56": ""}
    fetch, _ = _fetcher(index_names, from_index=True)
    config = {"oshi_members": {"s": ["7", "34", "56"]}}
    with (
        patch.object(oshi, "load_config", AsyncMock(return_value=config)),
        patch.object(oshi, "BlogService", fetch),
        capture_logs() as logs,
    ):
        assert await oshi.oshi_names("s") == {"月岡あかり"}
        await _drain()
        assert await oshi._blog_members("s") == {
            "12": "空野 ひかり",  # the name held is kept
            "7": "月岡 あかり",  # and so is one the index does not have
            "34": "海野 つばさ",  # an id without a name gets the index's
        }
        assert await oshi.oshi_names("s") == {"月岡あかり", "海野つばさ"}
    assert json.loads(path.read_text(encoding="utf-8")) == saved
    assert _unavailable(logs) == [("stored_index", 1)]


@pytest.mark.asyncio
async def test_saved_names_that_could_not_be_opened_at_first_are_read_again(_isolate):
    saved = {"s": {"12": "空野 ひかり", "7": "月岡 あかり"}}
    path = _isolate / "oshi_member_names.json"
    path.write_text(json.dumps(saved), encoding="utf-8")
    real = oshi._read_json
    held = [path]

    def held_once(file):
        if file in held:
            held.remove(file)
            raise PermissionError(13, "denied")
        return real(file)

    index_names = {"12": "空野 ひかる", "34": "海野 つばさ"}
    fetch, _ = _fetcher(index_names, from_index=True)
    config = {"oshi_members": {"s": ["12", "7"]}}
    with (
        patch.object(oshi, "load_config", AsyncMock(return_value=config)),
        patch.object(oshi, "BlogService", fetch),
        patch.object(oshi, "_read_json", held_once),
        capture_logs() as logs,
    ):
        assert await oshi.oshi_names("s") == set()  # nothing could be read yet
        await _drain()
        assert await oshi._blog_members("s") == {
            "12": "空野 ひかり",  # the saved name, not the index's
            "7": "月岡 あかり",  # an id that only the file has
            "34": "海野 つばさ",  # an id that only the index has
        }
        assert await oshi.oshi_names("s") == {"空野ひかり", "月岡あかり"}
    assert json.loads(path.read_text(encoding="utf-8")) == saved
    read = [e for e in logs if e["event"] == "oshi_members_from_disk"]
    assert [(e["source"], e["count"]) for e in read] == [("none", 0), ("saved", 2)]
    assert _unavailable(logs) == [("stored_index", 1)]
    assert "ひかり" not in repr(logs)


@pytest.mark.asyncio
async def test_an_index_without_names_is_a_failed_refresh_too():
    fetch, calls = _fetcher({}, from_index=True)
    with patch.object(oshi, "BlogService", fetch), capture_logs() as logs:
        assert await oshi._blog_members("s") == {}
        await _drain()
        assert await oshi._blog_members("s") == {}
        await _drain()
    assert calls["n"] == 1  # paused
    assert _unavailable(logs) == [("stored_index", 0)]
    assert not any(e["event"] == "oshi_members_empty" for e in logs)
    assert "s" not in oshi._members_cache


@pytest.mark.asyncio
async def test_concurrent_calls_make_one_fetch():
    gate = asyncio.Event()
    fetch, calls = _fetcher({"12": "空野 ひかり"}, gate=gate)
    with patch.object(oshi, "BlogService", fetch):
        results = await asyncio.gather(*[oshi._blog_members("s") for _ in range(5)])
        await asyncio.sleep(0)
        gate.set()
        await _drain()
    assert calls["n"] == 1 and results == [{}] * 5


@pytest.mark.asyncio
async def test_success_is_cached_for_an_hour_and_saved(_isolate):
    fetch, calls = _fetcher({"12": "空野 ひかり"})
    now = [1000.0]
    with (
        patch.object(oshi, "BlogService", fetch),
        patch.object(oshi, "_now", lambda: now[0]),
    ):
        await oshi._blog_members("s")
        await _drain()
        assert json.loads(
            (_isolate / "oshi_member_names.json").read_text(encoding="utf-8")
        ) == {"s": {"12": "空野 ひかり"}}
        now[0] += 3599
        assert await oshi._blog_members("s") == {"12": "空野 ひかり"}
        assert calls["n"] == 1
        now[0] += 2
        # Stale: served at once, refreshed behind.
        assert await oshi._blog_members("s") == {"12": "空野 ひかり"}
        await _drain()
    assert calls["n"] == 2


@pytest.mark.asyncio
async def test_save_merges_services_and_heals_bad_file(_isolate):
    path = _isolate / "oshi_member_names.json"
    path.write_text("[1, 2]", encoding="utf-8")
    oshi._write_disk_members("a", {"1": "A"})
    oshi._write_disk_members("b", {"2": "B"})
    assert json.loads(path.read_text(encoding="utf-8")) == {
        "a": {"1": "A"},
        "b": {"2": "B"},
    }
    path.write_text("{not json", encoding="utf-8")
    oshi._write_disk_members("a", {"1": "A"})
    assert json.loads(path.read_text(encoding="utf-8")) == {"a": {"1": "A"}}


@pytest.mark.asyncio
async def test_save_failure_is_logged_not_raised():
    fetch, _ = _fetcher({"12": "空野 ひかり"})
    with (
        patch.object(oshi, "BlogService", fetch),
        patch.object(oshi, "_write_disk_members", side_effect=OSError("ro")),
        capture_logs() as logs,
    ):
        await oshi._blog_members("s")
        await _drain()
    assert any(
        e["event"] == "oshi_names_save_failed" and e["error_type"] == "OSError"
        for e in logs
    )
    assert oshi._members_cache["s"][1] == {"12": "空野 ひかり"}


@pytest.mark.asyncio
async def test_unreadable_disk_files_are_logged(_isolate):
    (_isolate / "oshi_member_names.json").write_text("{bad", encoding="utf-8")
    (_isolate / "s_mc.json").write_text("{bad", encoding="utf-8")
    with capture_logs() as logs:
        assert oshi._read_disk_members("s") == ({}, "none")
    events = {e["event"] for e in logs}
    assert {"oshi_names_file_unreadable", "oshi_blog_cache_unreadable"} <= events


def test_saved_names_ignore_non_string_values(_isolate):
    (_isolate / "oshi_member_names.json").write_text(
        json.dumps({"s": {"1": "A", "2": 3, "3": ""}, "t": ["x"]}), encoding="utf-8"
    )
    assert oshi._read_disk_members("s") == ({"1": "A"}, "saved")
    assert oshi._read_disk_members("t") == ({}, "none")


@pytest.mark.asyncio
async def test_refresh_from_another_loop_is_replaced():
    class _Done:
        def done(self):
            return False

        def get_loop(self):
            return object()

    oshi._refreshing["s"] = _Done()  # type: ignore[assignment]
    fetch, calls = _fetcher({"12": "空野 ひかり"})
    with patch.object(oshi, "BlogService", fetch):
        await oshi._blog_members("s")
        await _drain()
    assert calls["n"] == 1


def test_default_paths():
    with patch.object(oshi, "get_settings_path", lambda: Path("/x/settings.json")):
        assert _REAL_NAMES_PATH() == Path("/x/oshi_member_names.json")
    with patch.object(
        oshi.BlogService, "get_members_cache_path", lambda self, s: Path(s)
    ):
        assert _REAL_BLOG_CACHE_PATH("svc") == Path("svc")
