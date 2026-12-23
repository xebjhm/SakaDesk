"""D18: the post-sync Memories refresh builds the index once, after profiles."""

from datetime import date, datetime, timezone
from unittest.mock import AsyncMock

import pytest

from backend.services import sync_service
from backend.services.sync_service import SyncService


@pytest.mark.asyncio
async def test_index_builds_after_member_profiles(tmp_path, monkeypatch):
    calls: list[str] = []

    async def profiles(service, sdir):
        calls.append("profiles")
        return True

    async def build(sdir):
        calls.append("index")
        return 0

    async def warm(service, sdir):
        calls.append("warm")

    monkeypatch.setattr(sync_service, "refresh_member_profiles", profiles)
    monkeypatch.setattr(sync_service, "build_memory_index", build)
    monkeypatch.setattr(sync_service, "warm_album", warm)
    svc = SyncService("hinatazaka46")
    svc.service_data_dir = tmp_path
    await svc._refresh_memories()
    # Birthdays are in the index hash: building first meant a second rebuild.
    # The album caches are warmed on the fresh index (D4).
    assert calls == ["profiles", "index", "warm"]


@pytest.mark.asyncio
async def test_failed_profile_refresh_still_builds_index(tmp_path, monkeypatch):
    from structlog.testing import capture_logs

    built: list[object] = []

    async def profiles(service, sdir):
        raise RuntimeError("boom")

    async def build(sdir):
        built.append(sdir)
        return 0

    monkeypatch.setattr(sync_service, "refresh_member_profiles", profiles)
    monkeypatch.setattr(sync_service, "build_memory_index", build)
    svc = SyncService("hinatazaka46")
    svc.service_data_dir = tmp_path
    with capture_logs() as logs:
        await svc._refresh_memories()
    assert built == [tmp_path]
    (ev,) = [e for e in logs if e["event"] == "memories_member_profiles_failed"]
    assert ev["error_type"] == "RuntimeError"


@pytest.mark.asyncio
async def test_refresh_is_pending_from_scheduling_until_the_index_is_built(
    tmp_path, monkeypatch
):
    """D9: the hub asks again while the refresh is pending; the mark covers
    the gap between the sync's end and the task's first step."""
    from backend.services.memories import index as mi

    seen: list[bool] = []
    tasks: list = []

    async def profiles(service, sdir):
        seen.append(mi.refresh_pending(sdir))
        return True

    async def build(sdir):
        seen.append(mi.refresh_pending(sdir))
        return 0

    monkeypatch.setattr(sync_service, "refresh_member_profiles", profiles)
    monkeypatch.setattr(sync_service, "build_memory_index", build)
    monkeypatch.setattr(
        sync_service,
        "track_background_task",
        lambda coro, name=None: tasks.append(coro),
    )
    monkeypatch.setattr(sync_service, "request_card_check", lambda s: None)
    svc = SyncService("hinatazaka46")
    svc.service_data_dir = tmp_path
    svc._schedule_memories_refresh()
    assert mi.refresh_pending(tmp_path)  # before the task ran at all
    for coro in tasks:
        await coro
    assert seen == [True, True]
    assert not mi.refresh_pending(tmp_path)


def test_failed_scheduling_clears_the_pending_mark(tmp_path, monkeypatch):
    from backend.services.memories import index as mi

    def boom(coro, name=None):
        coro.close()
        raise RuntimeError("no loop")

    monkeypatch.setattr(sync_service, "track_background_task", boom)
    svc = SyncService("hinatazaka46")
    svc.service_data_dir = tmp_path
    svc._schedule_memories_refresh()
    assert not mi.refresh_pending(tmp_path)


@pytest.mark.asyncio
async def test_a_built_index_requests_thumbnail_pregen(tmp_path, monkeypatch):
    """M4: the worker is asked for a pass only after the index built."""
    from backend.services import media_pregen

    calls: list[str] = []

    async def build(sdir):
        calls.append("index")
        return 0

    monkeypatch.setattr(sync_service, "build_memory_index", build)
    monkeypatch.setattr(media_pregen, "request", lambda s: calls.append(f"req:{s}"))
    svc = SyncService("hinatazaka46")
    svc.service_data_dir = tmp_path
    await svc._refresh_memories()
    assert calls == ["index", "req:hinatazaka46"]


@pytest.mark.asyncio
async def test_a_failed_index_build_requests_nothing(tmp_path, monkeypatch):
    from backend.services import media_pregen

    calls: list[str] = []

    async def build(sdir):
        raise RuntimeError("boom")

    monkeypatch.setattr(sync_service, "build_memory_index", build)
    monkeypatch.setattr(media_pregen, "request", lambda s: calls.append(s))
    svc = SyncService("hinatazaka46")
    svc.service_data_dir = tmp_path
    with pytest.raises(RuntimeError):
        await svc._refresh_memories()
    assert calls == []


@pytest.mark.asyncio
async def test_a_failed_pregen_request_never_fails_the_refresh(tmp_path, monkeypatch):
    from structlog.testing import capture_logs

    from backend.services import media_pregen

    def boom(service):
        raise RuntimeError("x")

    monkeypatch.setattr(media_pregen, "request", boom)
    svc = SyncService("hinatazaka46")
    svc.service_data_dir = tmp_path
    with capture_logs() as logs:
        await svc._refresh_memories()
    assert {
        "event": "media_pregen_request_failed",
        "service": "hinatazaka46",
        "error_type": "RuntimeError",
        "log_level": "warning",
    } in logs


@pytest.mark.asyncio
async def test_refresh_asks_the_face_worker_for_a_feed(tmp_path, monkeypatch):
    from backend.services.memories.faces import feed

    asked: list[str] = []

    async def noop(*a):
        return 0

    monkeypatch.setattr(sync_service, "refresh_member_profiles", noop)
    monkeypatch.setattr(sync_service, "build_memory_index", noop)
    monkeypatch.setattr(sync_service, "warm_album", noop)
    monkeypatch.setattr(feed, "request_service_safely", asked.append)
    svc = SyncService("hinatazaka46")
    svc.service_data_dir = tmp_path
    await svc._refresh_memories()
    assert asked == ["hinatazaka46"]


@pytest.mark.asyncio
async def test_a_feed_that_cannot_be_imported_still_warms_the_album(
    tmp_path, monkeypatch
):
    """numpy (or the face store) cannot be imported: the album is warmed all the same."""
    import sys

    from structlog.testing import capture_logs

    import backend.services.memories.faces as faces_pkg

    warmed: list[str] = []

    async def noop(*a):
        return 0

    async def warm(service, sdir):
        warmed.append(service)

    monkeypatch.setattr(sync_service, "refresh_member_profiles", noop)
    monkeypatch.setattr(sync_service, "build_memory_index", noop)
    monkeypatch.setattr(sync_service, "warm_album", warm)
    monkeypatch.delattr(faces_pkg, "feed", raising=False)
    monkeypatch.setitem(sys.modules, "backend.services.memories.faces.feed", None)
    svc = SyncService("hinatazaka46")
    svc.service_data_dir = tmp_path
    with capture_logs() as logs:
        await svc._refresh_memories()
    assert warmed == ["hinatazaka46"]
    assert {
        "event": "faces.feed_failed",
        "service": "hinatazaka46",
        "error_type": "ModuleNotFoundError",
        "log_level": "warning",
    } in logs


@pytest.mark.asyncio
async def test_refresh_asks_for_a_recap_preparation_after_the_album(
    tmp_path, monkeypatch
):
    from backend.services.memories import recap_prep
    from backend.services.memories.faces import feed

    calls: list[str] = []

    async def noop(*a):
        return 0

    async def warm(service, sdir):
        calls.append("warm")

    monkeypatch.setattr(sync_service, "refresh_member_profiles", noop)
    monkeypatch.setattr(sync_service, "build_memory_index", noop)
    monkeypatch.setattr(sync_service, "warm_album", warm)
    monkeypatch.setattr(feed, "request_service_safely", lambda s: calls.append("feed"))
    monkeypatch.setattr(
        recap_prep,
        "request_safely",
        lambda s, *, source: calls.append(f"prep:{s}:{source}"),
    )
    svc = SyncService("hinatazaka46")
    svc.service_data_dir = tmp_path
    await svc._refresh_memories()
    assert calls == ["feed", "warm", "prep:hinatazaka46:sync"]


@pytest.mark.asyncio
async def test_a_recap_preparation_request_never_fails_the_refresh(
    tmp_path, monkeypatch
):
    from structlog.testing import capture_logs

    from backend.services.memories import index as mi
    from backend.services.memories import recap_prep

    async def noop(*a):
        return 0

    def boom(service, *, source):
        raise RuntimeError("invented")

    monkeypatch.setattr(sync_service, "refresh_member_profiles", noop)
    monkeypatch.setattr(sync_service, "build_memory_index", noop)
    monkeypatch.setattr(sync_service, "warm_album", noop)
    monkeypatch.setattr(recap_prep, "request_safely", boom)
    svc = SyncService("hinatazaka46")
    svc.service_data_dir = tmp_path
    mi.begin_refresh(tmp_path)
    with capture_logs() as logs:
        await svc._refresh_memories()
    assert not mi.refresh_pending(tmp_path)
    assert {
        "event": "prep.failed",
        "stage": "sync_hook",
        "service": "hinatazaka46",
        "error_type": "RuntimeError",
        "log_level": "warning",
    } in logs


@pytest.mark.asyncio
async def test_a_real_request_before_the_start_does_nothing(tmp_path, monkeypatch):
    """Under pytest the preparation is never started: the hook is a skip."""
    from structlog.testing import capture_logs

    async def noop(*a):
        return 0

    monkeypatch.setattr(sync_service, "refresh_member_profiles", noop)
    monkeypatch.setattr(sync_service, "build_memory_index", noop)
    monkeypatch.setattr(sync_service, "warm_album", noop)
    svc = SyncService("hinatazaka46")
    svc.service_data_dir = tmp_path
    with capture_logs() as logs:
        await svc._refresh_memories()
    assert {
        "event": "prep.skip",
        "service": "hinatazaka46",
        "reason": "not_started",
        "log_level": "info",
    } in logs


@pytest.mark.asyncio
async def test_a_refresh_whose_index_build_raises_still_asks_for_a_pass(
    tmp_path, monkeypatch
):
    """I-2: the request is made whatever the refresh's outcome, after end_refresh."""
    from backend.services.memories import index as mi
    from backend.services.memories import recap_prep

    seen: list[tuple[str, str, bool]] = []

    async def noop(*a):
        return 0

    async def broken(sdir):
        raise RuntimeError("invented")

    def request(service, *, source):
        seen.append((service, source, mi.refresh_pending(tmp_path)))

    monkeypatch.setattr(sync_service, "refresh_member_profiles", noop)
    monkeypatch.setattr(sync_service, "build_memory_index", broken)
    monkeypatch.setattr(recap_prep, "request_safely", request)
    svc = SyncService("hinatazaka46")
    svc.service_data_dir = tmp_path
    mi.begin_refresh(tmp_path)
    with pytest.raises(RuntimeError):
        await svc._refresh_memories()
    assert seen == [("hinatazaka46", "sync", False)]  # after the mark ended


@pytest.mark.asyncio
async def test_a_failed_refresh_drops_the_old_answer(tmp_path, monkeypatch):
    """I-2, end to end: the sync request of a failed refresh forgets."""
    from structlog.testing import capture_logs

    from backend.services.memories import index as mi
    from backend.services.memories import recap_prep

    async def noop(*a):
        return 0

    async def broken(sdir):
        raise RuntimeError("invented")

    scheduled: list[str] = []
    monkeypatch.setattr(sync_service, "refresh_member_profiles", noop)
    monkeypatch.setattr(sync_service, "build_memory_index", broken)
    monkeypatch.setattr(
        recap_prep, "_schedule", lambda service, source: scheduled.append(service)
    )
    monkeypatch.setattr(
        recap_prep,
        "_now",
        lambda: datetime(2026, 12, 10, 3, 0, tzinfo=timezone.utc),
    )
    recap_prep._reset_for_tests()
    import asyncio

    monkeypatch.setattr(recap_prep, "_loop", asyncio.get_running_loop())
    today = date(2026, 12, 10)
    recap_prep._ended[("hinatazaka46", 2026, today)] = recap_prep._Ended(
        str(tmp_path), True, 0, recap_prep._faces_stored()
    )
    svc = SyncService("hinatazaka46")
    svc.service_data_dir = tmp_path
    mi.begin_refresh(tmp_path)
    try:
        with capture_logs() as logs:
            with pytest.raises(RuntimeError):
                await svc._refresh_memories()
    finally:
        recap_prep._reset_for_tests()
    assert scheduled == ["hinatazaka46"]
    assert {
        "event": "prep.forget",
        "service": "hinatazaka46",
        "reason": "sync",
        "answers": 1,
        "log_level": "info",
    } in logs


# --- I-1: a sync that does not complete drops the answer too -------------------


def _answer_world(monkeypatch, tmp_path):
    """recap_prep with a prepared answer of hinatazaka46 for today, started, and
    its scheduling recorded (no pass runs)."""
    import asyncio

    from backend.services.memories import recap_prep

    scheduled: list[tuple[str, str]] = []
    recap_prep._reset_for_tests()
    monkeypatch.setattr(
        recap_prep,
        "_schedule",
        lambda service, source: scheduled.append((service, source)),
    )
    monkeypatch.setattr(
        recap_prep,
        "_now",
        lambda: datetime(2026, 12, 10, 3, 0, tzinfo=timezone.utc),
    )
    monkeypatch.setattr(recap_prep, "_loop", asyncio.get_running_loop())
    # worker jobs: none, so the answer reads true while no mark is open
    monkeypatch.setattr(recap_prep, "_worker_jobs", lambda service_dir: 0)
    recap_prep._ended[("hinatazaka46", 2026, date(2026, 12, 10))] = recap_prep._Ended(
        str(tmp_path / "日向坂46"), True, 0, recap_prep._faces_stored()
    )
    assert recap_prep.prepared("hinatazaka46", 2026)
    return scheduled


_DATA_DIR = "日向坂46"  # the service folder the patched display name gives


async def _sync_ending_with(tmp_path, monkeypatch, exc):
    """Drive a real ``start_sync`` of one room: her messages are written under
    the sync's writing mark, then the media step (phase 3) raises ``exc``."""
    from backend.services.memories import index as mi
    from backend.tests import test_sync_service_core as core

    client = core._room_client(list(core._ROOM_ROWS))
    manager = core._stateful_manager(client, {}, [])
    written: list[bool] = []
    real = manager.sync_member.side_effect

    async def member(*a, **kw):
        written.append(mi.refresh_pending(tmp_path / _DATA_DIR))
        return await real(*a, **kw)

    manager.sync_member.side_effect = member

    def media(self, items, *, phase):
        raise exc

    monkeypatch.setattr(SyncService, "_contained_media", media)
    try:
        return await core._run_start_sync(
            SyncService("hinatazaka46"),
            tmp_path,
            groups=[core._ROOM],
            members=[],
            mock_manager=manager,
        )
    finally:
        assert written and all(written)  # the rooms were written under the mark


@pytest.mark.asyncio
async def test_a_sync_that_fails_after_writing_drops_the_answer(tmp_path, monkeypatch):
    from backend.services.memories import recap_prep

    scheduled = _answer_world(monkeypatch, tmp_path)
    try:
        assert (
            await _sync_ending_with(tmp_path, monkeypatch, RuntimeError("invented"))
            is False
        )
        assert not recap_prep.prepared("hinatazaka46", 2026)
        assert scheduled == [("hinatazaka46", "sync")]
    finally:
        recap_prep._reset_for_tests()


@pytest.mark.asyncio
async def test_a_sync_cancelled_after_writing_drops_the_answer(tmp_path, monkeypatch):
    import asyncio

    from backend.services.memories import recap_prep

    scheduled = _answer_world(monkeypatch, tmp_path)
    try:
        with pytest.raises(asyncio.CancelledError):
            await _sync_ending_with(tmp_path, monkeypatch, asyncio.CancelledError())
        assert not recap_prep.prepared("hinatazaka46", 2026)
        assert scheduled == [("hinatazaka46", "sync")]
    finally:
        recap_prep._reset_for_tests()


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["expired", "refresh_failed"])
async def test_a_sync_meeting_an_expired_session_drops_the_answer(
    tmp_path, monkeypatch, kind
):
    from pysaka import RefreshFailedError, SessionExpiredError

    from backend.services.memories import recap_prep

    exc = SessionExpiredError("x") if kind == "expired" else RefreshFailedError("x")
    scheduled = _answer_world(monkeypatch, tmp_path)
    try:
        with pytest.raises(type(exc)):
            await _sync_ending_with(tmp_path, monkeypatch, exc)
        assert not recap_prep.prepared("hinatazaka46", 2026)
        assert scheduled == [("hinatazaka46", "sync")]
    finally:
        recap_prep._reset_for_tests()


@pytest.mark.asyncio
async def test_a_sync_stopped_before_its_writing_mark_changes_nothing(
    tmp_path, monkeypatch
):
    from unittest.mock import patch

    from backend.services.memories import recap_prep

    scheduled = _answer_world(monkeypatch, tmp_path)
    svc = SyncService("hinatazaka46")
    try:
        with patch.object(
            svc,
            "load_app_settings",
            new_callable=AsyncMock,
            return_value={"is_configured": False},
        ):
            assert await svc.start_sync() is False
        assert recap_prep.prepared("hinatazaka46", 2026)
        assert scheduled == []
    finally:
        recap_prep._reset_for_tests()


@pytest.mark.asyncio
async def test_a_sync_that_ends_during_shutdown_asks_for_no_pass(tmp_path, monkeypatch):
    from structlog.testing import capture_logs

    from backend.services import shutdown_state
    from backend.services.memories import recap_prep

    scheduled = _answer_world(monkeypatch, tmp_path)
    monkeypatch.setattr(sync_service, "is_shutting_down", lambda: True)
    try:
        with capture_logs() as logs:
            assert (
                await _sync_ending_with(tmp_path, monkeypatch, RuntimeError("x"))
                is False
            )
        assert scheduled == []
        assert {
            "event": "recap_prep_request_skipped",
            "service": "hinatazaka46",
            "reason": "shutdown",
            "log_level": "info",
        } in logs
    finally:
        recap_prep._reset_for_tests()
        assert not shutdown_state.is_shutting_down()


def test_a_completed_sync_whose_refresh_cannot_be_scheduled_still_asks(
    tmp_path, monkeypatch
):
    seen: list[str] = []

    def boom(coro, name=None):
        coro.close()
        raise RuntimeError("no loop")

    monkeypatch.setattr(sync_service, "track_background_task", boom)
    svc = SyncService("hinatazaka46")
    svc.service_data_dir = tmp_path
    monkeypatch.setattr(svc, "_request_recap_prep", lambda: seen.append("asked"))
    svc._schedule_memories_refresh()
    assert seen == ["asked"]
