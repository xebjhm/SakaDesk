"""Text-free view cache (``backend/services/memories/view_cache.py``)."""

from __future__ import annotations

import asyncio
import sqlite3

import pytest
from structlog.testing import capture_logs

from backend.services.memories import facts as mf
from backend.services.memories import index as mi
from backend.services.memories import view_cache as vc


@pytest.fixture
def sdir(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    return tmp_path / "日向坂46"


def builder(payload):
    calls = []

    async def build():
        calls.append(1)
        return payload

    return build, calls


def outcomes(logs):
    return [e["outcome"] for e in logs if e["event"] == "memories_view_cache"]


@pytest.mark.asyncio
async def test_miss_builds_and_writes_then_hit_skips_build(sdir):
    payload = {"items": [{"id": 1, "text": None, "caption": None}], "n": 3}
    build, calls = builder(payload)
    with capture_logs() as logs:
        assert await vc.cached_view(sdir, "binder", "k", "h1", build) == payload
        assert await vc.cached_view(sdir, "binder", "k", "h1", build) == payload
    assert len(calls) == 1
    assert outcomes(logs) == ["miss", "hit"]
    ev = next(e for e in logs if e["event"] == "memories_view_cache")
    assert set(ev) == {"event", "log_level", "view", "outcome"}


@pytest.mark.asyncio
async def test_changed_hash_rebuilds(sdir):
    build, calls = builder({"v": 1})
    await vc.cached_view(sdir, "binder", "k", "h1", build)
    await vc.cached_view(sdir, "binder", "k", "h2", build)
    await vc.cached_view(sdir, "binder", "k", "h2", build)
    assert len(calls) == 2


@pytest.mark.asyncio
async def test_views_keys_and_services_are_separate(sdir):
    build, calls = builder({"v": 1})
    await vc.cached_view(sdir, "binder", "k", "h", build)
    await vc.cached_view(sdir, "album", "k", "h", build)
    await vc.cached_view(sdir, "binder", "k2", "h", build)
    await vc.cached_view(sdir.parent / "櫻坂46", "binder", "k", "h", build)
    assert len(calls) == 4


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "payload",
    [
        {"text": "彼女の言葉"},
        {"items": [{"caption": "見せたかった"}]},
        {"a": {"b": [{"sentence": "ありがとう"}]}},
        {"tracks": [{"segments": [{"start": 0, "end": 1, "text": None}]}]},
        {"notes": [{"note": "来年も"}]},
    ],
)
async def test_payload_with_text_is_not_stored(sdir, payload):
    build, calls = builder(payload)
    with capture_logs() as logs:
        assert await vc.cached_view(sdir, "binder", "k", "h", build) == payload
        await vc.cached_view(sdir, "binder", "k", "h", build)
    assert len(calls) == 2
    assert outcomes(logs) == ["uncacheable", "uncacheable"]
    blob = repr(logs)
    assert "彼女" not in blob and "見せた" not in blob and "ありがとう" not in blob


def test_contains_text():
    assert not vc.contains_text({"text": None, "caption": None, "sentence": None})
    assert not vc.contains_text([{"id": 1}, "text", {"title": "x"}])
    assert vc.contains_text([[{"text": ""}]])  # non-null counts
    # transcript segments and capsule notes are text too (fun wave)
    assert not vc.contains_text({"segments": None, "note": None})
    assert vc.contains_text({"tracks": [{"segments": []}]})
    assert vc.contains_text({"note": ""})


@pytest.mark.asyncio
async def test_sqlite_error_still_returns_the_build_result(sdir, monkeypatch):
    def broken():
        raise sqlite3.OperationalError("disk I/O error")

    monkeypatch.setattr(vc.mi, "_connect", broken)
    build, calls = builder({"v": 1})
    with capture_logs() as logs:
        assert await vc.cached_view(sdir, "binder", "k", "h", build) == {"v": 1}
    assert len(calls) == 1
    fails = [e for e in logs if e["event"] == "memories_view_cache_failed"]
    assert {e["op"] for e in fails} == {"read", "write"}
    assert all(e["error_type"] == "OperationalError" for e in fails)


@pytest.mark.asyncio
async def test_corrupt_row_is_a_miss(sdir):
    build, calls = builder({"v": 1})
    await vc.cached_view(sdir, "binder", "k", "h", build)
    import contextlib

    with contextlib.closing(mi._connect()) as c, c:
        c.execute("UPDATE memories_view_cache SET payload='[1'")
    assert await vc.cached_view(sdir, "binder", "k", "h", build) == {"v": 1}
    assert len(calls) == 2


def test_view_hash():
    h = vc.view_hash("a", 1, None)
    assert len(h) == 16 and h == vc.view_hash("a", 1, None)
    assert h != vc.view_hash("a", 2, None)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "payload",
    [{"when": object()}, {"n": float("nan"), "bad": {1, 2}}],
)
async def test_unserialisable_payload_is_returned_uncached(sdir, payload):
    build, calls = builder(payload)
    with capture_logs() as logs:
        assert await vc.cached_view(sdir, "binder", "k", "h", build) is payload
        assert await vc.cached_view(sdir, "binder", "k", "h", build) is payload
    assert len(calls) == 2  # nothing was stored
    assert outcomes(logs) == ["unserialisable", "unserialisable"]
    assert not [e for e in logs if e["event"] == "memories_view_cache_failed"]


@pytest.mark.asyncio
async def test_a_transient_build_is_returned_but_never_stored(sdir):
    """A view built from a transient failure (e.g. probes that could not read the
    archive) must not be cached: the next open builds it again."""
    calls = []

    async def build():
        calls.append(1)
        if len(calls) == 1:
            return vc.Uncacheable({"colors": {}}, "probe_unavailable")
        return {"colors": {"2024-09": "#aa0000"}}

    with capture_logs() as logs:
        assert await vc.cached_view(sdir, "album_colors", "k", "h", build) == {
            "colors": {}
        }
        assert await vc.cached_view(sdir, "album_colors", "k", "h", build) == {
            "colors": {"2024-09": "#aa0000"}
        }
        await vc.cached_view(sdir, "album_colors", "k", "h", build)
    assert len(calls) == 2
    assert outcomes(logs) == ["transient", "miss", "hit"]
    ev = next(e for e in logs if e["event"] == "memories_view_cache")
    assert ev["reason"] == "probe_unavailable"


# --- a view built from a failed read is never stored ----------------------------


def transients(logs):
    return [
        (e["view"], e["reason"])
        for e in logs
        if e["event"] == "memories_view_cache" and e["outcome"] == "transient"
    ]


def marking(reason, *, calls=None, how="direct"):
    """A build that hits ``reason`` in the facts layer once (first call only)."""
    calls = [] if calls is None else calls

    async def child():
        mf._mark(None, reason)

    async def build():
        calls.append(1)
        if len(calls) == 1:
            if how == "thread":
                await asyncio.to_thread(mf._mark, None, reason)
            elif how == "task":
                await asyncio.create_task(child())
            else:
                mf._mark(None, reason)
            return {"n": 1}
        return {"n": 2}

    return build, calls


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "reason", [mf.FACTS_READ_FAILED, mf.INDEX_STALE, mf.TEXTS_UNREADABLE]
)
@pytest.mark.parametrize("how", ["direct", "thread", "task"])
async def test_a_build_with_a_failed_read_is_served_but_never_stored(sdir, reason, how):
    build, calls = marking(reason, how=how)
    with capture_logs() as logs:
        assert await vc.cached_view(sdir, "binder", "k", "h", build) == {"n": 1}
        assert await vc.cached_view(sdir, "binder", "k", "h", build) == {"n": 2}
        assert await vc.cached_view(sdir, "binder", "k", "h", build) == {"n": 2}
    assert len(calls) == 2
    assert outcomes(logs) == ["transient", "miss", "hit"]
    assert transients(logs) == [("binder", reason)]
    ev = next(e for e in logs if e["event"] == "memories_view_cache")
    assert set(ev) == {"event", "log_level", "view", "outcome", "reason", "rooms"}
    assert ev["rooms"] == 1
    assert mf._BUILD.get() is None


@pytest.mark.asyncio
async def test_the_first_cause_named_is_the_failed_query(sdir):
    async def build():
        mf._mark(None, mf.INDEX_STALE)
        mf._mark(None, mf.TEXTS_UNREADABLE)
        mf._mark(None, mf.FACTS_READ_FAILED)
        return {"n": 1}

    with capture_logs() as logs:
        await vc.cached_view(sdir, "binder", "k", "h", build)
    assert transients(logs) == [("binder", mf.FACTS_READ_FAILED)]
    assert [e["rooms"] for e in logs if e.get("outcome") == "transient"] == [3]


@pytest.mark.asyncio
async def test_an_inner_view_built_from_a_failed_read_marks_the_outer(sdir):
    inner_build, inner_calls = marking(mf.FACTS_READ_FAILED)
    outer_calls = []

    async def outer():
        outer_calls.append(1)
        inner = await vc.cached_view(sdir, "binder", "inner", "h", inner_build)
        return {"inner": inner}

    with capture_logs() as logs:
        assert await vc.cached_view(sdir, "memoir_members", "all", "h", outer) == {
            "inner": {"n": 1}
        }
        assert await vc.cached_view(sdir, "memoir_members", "all", "h", outer) == {
            "inner": {"n": 2}
        }
        await vc.cached_view(sdir, "memoir_members", "all", "h", outer)
    assert transients(logs) == [
        ("binder", mf.FACTS_READ_FAILED),
        ("memoir_members", mf.FACTS_READ_FAILED),
    ]
    assert (len(inner_calls), len(outer_calls)) == (2, 2)
    assert outcomes(logs)[-1] == "hit"


@pytest.mark.asyncio
async def test_an_inner_hit_leaves_the_outer_whole(sdir):
    async def inner():
        return {"n": 1}

    await vc.cached_view(sdir, "binder", "inner", "h", inner)

    async def outer():
        return {"inner": await vc.cached_view(sdir, "binder", "inner", "h", inner)}

    with capture_logs() as logs:
        await vc.cached_view(sdir, "memoir_members", "all", "h", outer)
    assert outcomes(logs) == ["hit", "miss"]


@pytest.mark.asyncio
async def test_an_explicit_health_made_inside_a_build_also_marks_it(sdir):
    async def build():
        own = mf.ReadHealth()  # as the recap makes its own
        mf._mark(own, mf.INDEX_STALE)
        assert own.rooms == {mf.INDEX_STALE: 1}
        return {"n": 1}

    with capture_logs() as logs:
        await vc.cached_view(sdir, "hub", "k", "h", build)
    assert transients(logs) == [("hub", mf.INDEX_STALE)]


def test_an_explicit_health_outside_a_build_marks_only_itself():
    own = mf.ReadHealth()
    mf._mark(own, mf.TEXTS_UNREADABLE)
    assert own.rooms == {mf.TEXTS_UNREADABLE: 1} and own.parent is None
    mf._mark(None, mf.TEXTS_UNREADABLE)  # no build, no health: nothing to mark


@pytest.mark.asyncio
async def test_two_builds_awaited_together_do_not_share_their_health(sdir):
    both = asyncio.Event()
    started = []

    def build(failing):
        async def run():
            started.append(failing)
            if len(started) == 2:
                both.set()
            await both.wait()  # both builds are inside cached_view at once
            if failing:
                await asyncio.to_thread(mf._mark, None, mf.FACTS_READ_FAILED)
            return {"failing": failing}

        return run

    with capture_logs() as logs:
        await asyncio.gather(
            vc.cached_view(sdir, "binder", "a", "h", build(True)),
            vc.cached_view(sdir, "binder", "b", "h", build(False)),
        )
    assert sorted(outcomes(logs)) == ["miss", "transient"]
    assert vc._read(str(sdir), "binder", "a", "h") is None
    assert vc._read(str(sdir), "binder", "b", "h") == {"failing": False}


@pytest.mark.asyncio
async def test_the_build_health_is_unset_after_a_build_that_raised(sdir):
    async def build():
        assert mf._BUILD.get() is not None
        mf._mark(None, mf.FACTS_READ_FAILED)
        raise RuntimeError("boom")

    with pytest.raises(RuntimeError):
        await vc.cached_view(sdir, "binder", "k", "h", build)
    assert mf._BUILD.get() is None
    good, _ = builder({"n": 1})
    with capture_logs() as logs:
        await vc.cached_view(sdir, "binder", "k", "h", good)
    assert outcomes(logs) == ["miss"]


@pytest.mark.asyncio
async def test_the_build_health_is_unset_after_a_cancelled_build(sdir):
    entered = asyncio.Event()
    seen = []

    async def build():
        entered.set()
        await asyncio.sleep(3600)
        return {"n": 1}

    async def call():
        try:
            await vc.cached_view(sdir, "binder", "k", "h", build)
        finally:
            seen.append(mf._BUILD.get())

    task = asyncio.create_task(call())
    await entered.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert seen == [None] and mf._BUILD.get() is None
