"""Recognising existing installs, the used output folder and first-status."""

import asyncio
import json
import shutil
import threading
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

from backend.api import settings as settings_api
from backend.api.auth import auth_service
from backend.main import app
from backend.services import first_sync, output_dir_policy, shutdown_state
from backend.services.auto_sync_scheduler import AutoSyncScheduler
from backend.services.blog_service import BlogBackupManager
from backend.services.first_sync import recognise_existing_installs, service_status
from backend.services.service_utils import get_all_services, get_service_display_name
from backend.services.settings_store import load_config
from backend.services.sync_coordinator import EnqueueResult
from backend.services.sync_service import SyncService
from backend.tests.test_sync_service_core import _mock_sync_manager, _run_start_sync

client = TestClient(app)

SERVICE = "hinatazaka46"
OTHER = "sakurazaka46"
THIRD = "nogizaka46"
T1 = "2027-01-02T00:00:00+00:00"


@pytest.fixture
def tmp_settings(tmp_path, monkeypatch):
    path = tmp_path / "appdata" / "settings.json"
    path.parent.mkdir()
    monkeypatch.setattr(
        "backend.services.settings_store.get_settings_path", lambda: path
    )
    monkeypatch.setattr(output_dir_policy, "get_app_data_dir", lambda: path.parent)
    monkeypatch.setattr(output_dir_policy, "_home", lambda: tmp_path / "home")
    monkeypatch.setattr(
        settings_api,
        "get_default_output_dir",
        lambda: str(tmp_path / "home" / "Documents" / "SakaDesk"),
    )
    output_dir_policy.clear_grants_for_tests()
    yield path
    output_dir_policy.clear_grants_for_tests()


def _configure(path: Path, **values: object) -> None:
    path.write_text(json.dumps(values, ensure_ascii=False), encoding="utf-8")


def _write(root: Path, service: str, name: str, content: object) -> Path:
    folder = root / get_service_display_name(service)
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / name
    text = content if isinstance(content, str) else json.dumps(content)
    path.write_text(text, encoding="utf-8")
    return path


# ── recognise_existing_installs ─────────────────────────────────────


@pytest.mark.asyncio
async def test_configured_install_with_an_old_archive_is_recognised_once(
    tmp_settings, tmp_path
):
    _configure(tmp_settings, is_configured=True, output_dir=str(tmp_path))
    _write(tmp_path, SERVICE, "sync_metadata.json", {"groups": {}, "last_sync": T1})

    assert await recognise_existing_installs() == "stamped"

    assert service_status(tmp_path, SERVICE, root_seen=str(tmp_path)) == "complete"
    config = await load_config()
    assert config["first_sync_gate"] == 1
    assert config["output_root_seen"] == str(tmp_path)
    with capture_logs() as logs:
        assert await recognise_existing_installs() == "already"
    assert [(e["event"], e["outcome"]) for e in logs] == [
        ("first_sync_gate_migration", "already")
    ]


@pytest.mark.asyncio
async def test_a_sync_in_progress_after_the_key_is_not_read_as_complete(
    tmp_settings, tmp_path
):
    _configure(
        tmp_settings,
        is_configured=True,
        output_dir=str(tmp_path),
        first_sync_gate=1,
    )
    _write(tmp_path, OTHER, "sync_metadata.json", {"last_partial_sync": T1})
    _write(tmp_path, OTHER, "sync_state.json", {"room_7": {"history_scanned_at": T1}})

    assert await recognise_existing_installs() == "already"

    assert service_status(tmp_path, OTHER, root_seen=str(tmp_path)) == "pending"


def _signed_in_to(*services: str):
    async def read() -> list[str]:
        return list(services)

    return read


@pytest.mark.asyncio
async def test_an_upgrade_counts_a_signed_in_service_with_no_archive(
    tmp_settings, tmp_path
):
    # An older version wrote nothing for an account without rooms.
    _configure(tmp_settings, is_configured=True, output_dir=str(tmp_path))
    _write(tmp_path, SERVICE, "sync_metadata.json", {"groups": {}, "last_sync": T1})

    with capture_logs() as logs:
        outcome = await recognise_existing_installs(_signed_in_to(OTHER))

    assert outcome == "stamped"
    root = str(tmp_path)
    assert service_status(tmp_path, SERVICE, root_seen=root) == "complete"
    assert service_status(tmp_path, OTHER, root_seen=root) == "complete"
    # Not signed in: still the first sync when the user signs in later.
    assert service_status(tmp_path, THIRD, root_seen=root) == "pending"
    (summary,) = [e for e in logs if e["event"] == "first_sync_existing_stamped"]
    assert (summary["services"], summary["signed_in"]) == (2, 1)


@pytest.mark.asyncio
async def test_sign_ins_are_not_read_once_the_install_is_recognised(
    tmp_settings, tmp_path
):
    _configure(
        tmp_settings, is_configured=True, output_dir=str(tmp_path), first_sync_gate=1
    )
    read = AsyncMock(return_value=[OTHER])

    assert await recognise_existing_installs(read) == "already"

    read.assert_not_awaited()
    assert service_status(tmp_path, OTHER, root_seen=str(tmp_path)) == "pending"


def test_a_status_or_a_sync_never_counts_a_sign_in(tmp_settings, tmp_path):
    # Only the start-up passes the sign-ins: a new setup whose folder was out
    # of reach when it was saved must still be held for its first sync.
    _configure(tmp_settings, is_configured=True, output_dir=str(tmp_path))

    outcome, _ = asyncio.run(first_sync.recognise_if_due(asyncio.run(load_config())))

    assert outcome == "stamped"
    assert service_status(tmp_path, SERVICE, root_seen=str(tmp_path)) == "pending"


def test_a_first_folder_save_never_counts_a_sign_in(tmp_settings, tmp_path):
    asyncio.run(first_sync.recognise_saved_folder({"output_dir": str(tmp_path)}))

    assert service_status(tmp_path, SERVICE, root_seen=str(tmp_path)) == "pending"


@pytest.mark.asyncio
async def test_a_fresh_install_writes_nothing(tmp_settings):
    assert await recognise_existing_installs() == "fresh"
    assert not tmp_settings.exists()


@pytest.mark.asyncio
async def test_unplugged_drive_defers_and_writes_nothing(tmp_settings, tmp_path):
    missing = tmp_path / "外付け"
    _configure(tmp_settings, is_configured=True, output_dir=str(missing))

    assert await recognise_existing_installs() == "deferred"

    config = await load_config()
    assert "first_sync_gate" not in config
    assert "output_root_seen" not in config
    assert not missing.exists()


@pytest.mark.asyncio
async def test_a_locked_metadata_file_is_left_unsettled(
    tmp_settings, tmp_path, monkeypatch
):
    _configure(tmp_settings, is_configured=True, output_dir=str(tmp_path))
    _write(tmp_path, SERVICE, "sync_metadata.json", {"last_sync": T1})
    locked = _write(tmp_path, OTHER, "sync_metadata.json", {"last_sync": T1})
    real_read_text = Path.read_text

    def read_text(self, *args, **kwargs):
        if self == locked:
            raise PermissionError("held")
        return real_read_text(self, *args, **kwargs)

    with monkeypatch.context() as held:
        held.setattr(Path, "read_text", read_text)
        with capture_logs() as logs:
            assert await recognise_existing_installs() == "stamped"

    (line,) = [e for e in logs if e["event"] == "first_sync_gate_migration"]
    assert (line["outcome"], line["skipped"]) == ("stamped", 1)
    config = await load_config()
    assert config["first_sync_gate"] == 1
    assert config["first_sync_unsettled"] == [OTHER]
    assert service_status(tmp_path, SERVICE, root_seen=None) == "complete"

    with capture_logs() as logs:
        assert await recognise_existing_installs() == "already"

    (line,) = [e for e in logs if e["event"] == "first_sync_unsettled_retry"]
    assert (line["settled"], line["left"]) == (1, 0)
    assert "first_sync_unsettled" not in await load_config()
    assert service_status(tmp_path, OTHER, root_seen=None) == "complete"


# ── the first folder save ───────────────────────────────────────────


def test_first_folder_save_writes_the_gate_key(tmp_settings, tmp_path):
    picked = tmp_path / "archive"
    output_dir_policy.grant(str(picked))

    response = client.post("/api/settings", json={"output_dir": str(picked)})

    assert response.status_code == 200
    saved = json.loads(tmp_settings.read_text(encoding="utf-8"))
    assert saved["first_sync_gate"] == 1


def _first_save(folder: Path) -> None:
    output_dir_policy.grant(str(folder))
    response = client.post("/api/settings", json={"output_dir": str(folder)})
    assert response.status_code == 200


def test_first_save_onto_an_existing_archive_reads_complete(tmp_settings, tmp_path):
    archive = tmp_path / "archive"
    _write(archive, SERVICE, "sync_metadata.json", {"groups": {}, "last_sync": T1})

    _first_save(archive)

    assert _status()["services"][SERVICE]["status"] == "complete"
    saved = json.loads(tmp_settings.read_text(encoding="utf-8"))
    assert saved["first_sync_gate"] == 1
    assert saved["output_root_seen"] == str(archive)


def test_first_save_onto_an_empty_folder_reads_pending(tmp_settings, tmp_path):
    archive = tmp_path / "archive"
    archive.mkdir()

    _first_save(archive)

    assert _status()["services"] == _every("pending")
    saved = json.loads(tmp_settings.read_text(encoding="utf-8"))
    assert saved["first_sync_gate"] == 1


def test_first_save_with_a_locked_file_leaves_the_service_for_a_retry(
    tmp_settings, tmp_path, monkeypatch
):
    archive = tmp_path / "archive"
    locked = _write(archive, SERVICE, "sync_metadata.json", {"last_sync": T1})
    real_read_text = Path.read_text

    def read_text(self, *args, **kwargs):
        if self == locked:
            raise PermissionError("held")
        return real_read_text(self, *args, **kwargs)

    with monkeypatch.context() as held:
        held.setattr(Path, "read_text", read_text)
        _first_save(archive)

    saved = json.loads(tmp_settings.read_text(encoding="utf-8"))
    assert saved["first_sync_gate"] == 1
    assert saved["first_sync_unsettled"] == [SERVICE]

    assert asyncio.run(recognise_existing_installs()) == "already"
    assert service_status(archive, SERVICE, root_seen=str(archive)) == "complete"


def test_a_later_save_does_not_write_the_gate_key(tmp_settings, tmp_path):
    _configure(tmp_settings, is_configured=True, output_dir=str(tmp_path))

    response = client.post(
        "/api/settings",
        json={"output_dir": str(tmp_path), "auto_download_updates": True},
    )

    assert response.status_code == 200
    saved = json.loads(tmp_settings.read_text(encoding="utf-8"))
    assert "first_sync_gate" not in saved


# ── GET /api/sync/first-status ──────────────────────────────────────


def _status() -> dict:
    response = client.get("/api/sync/first-status")
    assert response.status_code == 200
    return response.json()


def _every(status: str) -> dict:
    return {s: {"status": status, "left_out_rooms": 0} for s in get_all_services()}


def test_status_endpoint_shapes(tmp_settings, tmp_path):
    assert _status() == {
        "configured": False,
        "folder_missing": False,
        "services": _every("pending"),
    }

    root = tmp_path / "archive"
    _write(
        root,
        SERVICE,
        "sync_metadata.json",
        {"first_sync_completed_at": T1, "first_sync_left_out_rooms": 2},
    )
    _write(root, THIRD, "sync_metadata.json", "{")
    _configure(
        tmp_settings,
        is_configured=True,
        output_dir=str(root),
        output_root_seen=str(root),
    )
    expected = _every("pending")
    expected[SERVICE] = {"status": "complete", "left_out_rooms": 2}
    expected[THIRD] = {"status": "unknown", "left_out_rooms": 0}
    assert _status() == {
        "configured": True,
        "folder_missing": False,
        "services": expected,
    }

    missing = tmp_path / "外付け"
    _configure(
        tmp_settings,
        is_configured=True,
        output_dir=str(missing),
        output_root_seen=str(missing),
    )
    assert _status() == {
        "configured": True,
        "folder_missing": True,
        "services": _every("folder_missing"),
    }
    assert not missing.exists()


def test_fresh_endpoint_is_gone():
    # Not a request: with a built frontend the page answers unknown paths.
    paths = app.openapi()["paths"]
    assert "/api/sync/first-status" in paths
    assert "/api/settings/fresh" not in paths


# ── the guard ───────────────────────────────────────────────────────


@pytest.fixture
def fake_coordinator(monkeypatch):
    fake = MagicMock()
    fake.enqueue.return_value = EnqueueResult("started")
    fake.start_sequence.return_value = {"sequence_id": "s", "results": {}}
    monkeypatch.setattr("backend.api.sync.is_shutting_down", lambda: False)
    with (
        patch("backend.api.sync.get_coordinator", return_value=fake),
        patch("backend.services.sync_launcher.get_coordinator", return_value=fake),
    ):
        yield fake


def test_start_is_refused_while_the_folder_is_missing(
    tmp_settings, tmp_path, fake_coordinator
):
    missing_dir = tmp_path / "外付け"
    _configure(
        tmp_settings,
        is_configured=True,
        output_dir=str(missing_dir),
        output_root_seen=str(missing_dir),
    )

    for response in (
        client.post(f"/api/sync/start?service={SERVICE}"),
        client.post("/api/sync/start-all", json={"services": [SERVICE]}),
    ):
        assert response.status_code == 409
        assert response.json() == {
            "detail": "output folder missing",
            "code": "folder_missing",
        }
    fake_coordinator.enqueue.assert_not_called()
    fake_coordinator.start_sequence.assert_not_called()
    assert not missing_dir.exists()


def test_start_goes_on_when_the_folder_was_never_used(
    tmp_settings, tmp_path, fake_coordinator
):
    _configure(
        tmp_settings,
        is_configured=True,
        output_dir=str(tmp_path / "new"),
        first_sync_gate=1,
    )

    response = client.post(f"/api/sync/start?service={SERVICE}")

    assert response.status_code == 200
    fake_coordinator.enqueue.assert_called_once()


@pytest.mark.asyncio
async def test_the_automatic_sync_skips_a_missing_folder(tmp_path):
    missing = tmp_path / "外付け"
    launch = AsyncMock()
    scheduler = AutoSyncScheduler([SERVICE], launch=launch)
    settings = {
        "auto_sync_enabled": True,
        "is_configured": True,
        "output_dir": str(missing),
        "output_root_seen": str(missing),
    }

    with (
        patch(
            "backend.services.auto_sync_scheduler.is_shutting_down",
            return_value=False,
        ),
        capture_logs() as logs,
    ):
        reason = await scheduler._decide(SERVICE, settings)

    assert reason == "folder_missing"
    assert [(e["event"], e["service"], e["reason"]) for e in logs] == [
        ("sync_skipped", SERVICE, "folder_missing")
    ]
    launch.assert_not_awaited()
    assert not missing.exists()


@pytest.mark.asyncio
async def test_start_sync_itself_refuses_a_missing_folder(tmp_settings, tmp_path):
    missing = tmp_path / "外付け"
    _configure(
        tmp_settings,
        is_configured=True,
        output_dir=str(missing),
        output_root_seen=str(missing),
    )
    tracker = MagicMock()

    with (
        patch("backend.services.sync_service.progress_manager") as progress,
        capture_logs() as logs,
    ):
        progress.get.return_value = tracker
        assert await SyncService().start_sync(force_resync=True) is False

    tracker.error.assert_called_once_with("folder_missing", code="folder_missing")
    assert [
        (e["reason"], e["origin"]) for e in logs if e["event"] == "sync_skipped"
    ] == [("folder_missing", "start_sync")]
    assert not missing.exists()


# ── start-up ────────────────────────────────────────────────────────


def test_start_up_recognises_before_the_start_up_jobs(monkeypatch):
    order: list[str] = []

    async def recognise(signed_in) -> str:
        assert signed_in == auth_service.stored_sign_ins
        order.append("recognise")
        return "fresh"

    def first_job():
        order.append("jobs")
        return asyncio.sleep(0)

    monkeypatch.setattr(first_sync, "recognise_existing_installs", recognise)
    monkeypatch.setattr("backend.main._deferred_blog_backup", first_job)
    try:
        with TestClient(app):
            pass
    finally:
        # The lifespan runs a real shutdown, which latches this process-wide.
        shutdown_state.reset_for_tests()

    assert order == ["recognise", "jobs"]


# ── the folder a sync has used ──────────────────────────────────────


@pytest.mark.asyncio
async def test_a_sync_records_the_folder_it_used(tmp_settings, tmp_path):
    _configure(
        tmp_settings,
        is_configured=True,
        output_dir=str(tmp_path),
        first_sync_gate=1,
    )
    mock_client = MagicMock()
    mock_client.access_token = "tok"
    mock_client.refresh_if_needed = AsyncMock()
    mock_client.get_groups = AsyncMock(
        return_value=[{"id": 100, "name": "部屋", "state": "open"}]
    )
    mock_client.get_members = AsyncMock(return_value=[])
    manager = _mock_sync_manager()
    manager.client = mock_client

    await _run_start_sync(
        SyncService(), tmp_path, groups=[], members=[], mock_manager=manager
    )

    assert (await load_config())["output_root_seen"] == str(tmp_path)


@pytest.mark.asyncio
async def test_the_folder_is_saved_only_when_it_differs(tmp_settings, tmp_path):
    await first_sync.record_root_seen(tmp_path, str(tmp_path))
    assert not tmp_settings.exists()

    await first_sync.record_root_seen(tmp_path, None)
    assert (await load_config())["output_root_seen"] == str(tmp_path)


@pytest.mark.asyncio
async def test_a_folder_that_cannot_be_saved_does_not_raise(tmp_path):
    with (
        patch.object(
            first_sync, "update_config", AsyncMock(side_effect=PermissionError("held"))
        ),
        capture_logs() as logs,
    ):
        await first_sync.record_root_seen(tmp_path, None)

    assert [(e["event"], e["error_type"]) for e in logs] == [
        ("output_root_seen_not_saved", "PermissionError")
    ]


# ── deferred installs ───────────────────────────────────────────────


def test_a_deferred_install_is_folder_missing_and_start_is_refused(
    tmp_settings, tmp_path, fake_coordinator
):
    away = tmp_path / "外付け"
    _configure(tmp_settings, is_configured=True, output_dir=str(away))
    assert asyncio.run(recognise_existing_installs()) == "deferred"

    assert _status() == {
        "configured": True,
        "folder_missing": True,
        "services": _every("folder_missing"),
    }
    response = client.post(f"/api/sync/start?service={SERVICE}")

    assert (response.status_code, response.json()["code"]) == (409, "folder_missing")
    fake_coordinator.enqueue.assert_not_called()
    assert not away.exists()


def test_a_folder_that_comes_back_is_recognised_without_a_restart(
    tmp_settings, tmp_path
):
    away = tmp_path / "外付け"
    _configure(tmp_settings, is_configured=True, output_dir=str(away))
    assert asyncio.run(recognise_existing_installs()) == "deferred"

    _write(away, SERVICE, "sync_metadata.json", {"last_sync": T1})

    assert _status()["services"][SERVICE]["status"] == "complete"
    assert json.loads(tmp_settings.read_text(encoding="utf-8"))["first_sync_gate"] == 1


def test_a_lock_that_clears_reads_complete_never_pending(
    tmp_settings, tmp_path, monkeypatch
):
    _configure(tmp_settings, is_configured=True, output_dir=str(tmp_path))
    # No metadata, and a state file that is held: only the recognition reads it.
    locked = _write(
        tmp_path, SERVICE, "sync_state.json", {"room_7": {"history_scanned_at": T1}}
    )
    real_read_text = Path.read_text

    def read_text(self, *args, **kwargs):
        if self == locked:
            raise PermissionError("held")
        return real_read_text(self, *args, **kwargs)

    with monkeypatch.context() as held:
        held.setattr(Path, "read_text", read_text)
        services = _status()["services"]
    assert services[SERVICE]["status"] == "unknown"
    assert services[OTHER]["status"] == "pending"

    assert _status()["services"][SERVICE]["status"] == "complete"


@pytest.mark.asyncio
async def test_two_callers_do_not_stamp_at_once(tmp_settings, tmp_path, monkeypatch):
    monkeypatch.setattr(first_sync, "_recognition_lock", asyncio.Lock())
    _configure(tmp_settings, is_configured=True, output_dir=str(tmp_path))

    outcomes = await asyncio.gather(
        recognise_existing_installs(), recognise_existing_installs()
    )

    assert sorted(outcomes) == ["already", "stamped"]


@pytest.mark.asyncio
async def test_a_status_waits_for_a_save_in_progress(
    tmp_settings, tmp_path, monkeypatch
):
    lock = asyncio.Lock()
    monkeypatch.setattr(first_sync, "_recognition_lock", lock)
    _configure(
        tmp_settings,
        is_configured=True,
        output_dir=str(tmp_path),
        output_root_seen=str(tmp_path),
        first_sync_gate=1,
    )
    path = _write(tmp_path, SERVICE, "sync_metadata.json", "{")  # not readable now

    async with lock:  # as ``keeping_marker`` does around a sync's save
        asked = asyncio.create_task(first_sync.first_status())
        done, _ = await asyncio.wait({asked}, timeout=0.2)
        assert not done
        path.write_text(json.dumps({"first_sync_completed_at": T1}), encoding="utf-8")

    answer = await asyncio.wait_for(asked, timeout=5)
    assert answer["services"][SERVICE]["status"] == "complete"


# ── a change of folder ──────────────────────────────────────────────


def _configured_on(tmp_settings: Path, folder: Path) -> None:
    folder.mkdir()
    _configure(
        tmp_settings,
        is_configured=True,
        output_dir=str(folder),
        output_root_seen=str(folder),
        first_sync_gate=1,
    )


def test_a_change_to_another_archive_reads_complete(tmp_settings, tmp_path):
    _configured_on(tmp_settings, tmp_path / "first")
    other = tmp_path / "other"
    _write(other, SERVICE, "sync_metadata.json", {"last_sync": T1})

    _first_save(other)

    assert _status()["services"][SERVICE]["status"] == "complete"
    saved = json.loads(tmp_settings.read_text(encoding="utf-8"))
    assert saved["output_root_seen"] == str(other)


def test_a_change_to_an_empty_folder_reads_pending_then_missing(tmp_settings, tmp_path):
    _configured_on(tmp_settings, tmp_path / "first")
    empty = tmp_path / "empty"
    empty.mkdir()

    _first_save(empty)
    assert _status()["services"] == _every("pending")

    empty.rmdir()
    assert _status()["services"] == _every("folder_missing")


# ── failures ────────────────────────────────────────────────────────


def test_a_save_answers_200_when_the_recognition_fails(
    tmp_settings, tmp_path, monkeypatch
):
    archive = tmp_path / "archive"
    archive.mkdir()
    monkeypatch.setattr(
        first_sync, "stamp_existing", MagicMock(side_effect=RuntimeError("boom"))
    )

    with capture_logs() as logs:
        _first_save(archive)

    assert [
        e["error_type"] for e in logs if e["event"] == "first_sync_saved_folder_failed"
    ] == ["RuntimeError"]


def test_the_scheduler_is_woken_after_the_recognition(
    tmp_settings, tmp_path, monkeypatch
):
    order: list[str] = []

    async def recognise(config) -> None:
        order.append("recognise")

    monkeypatch.setattr(first_sync, "recognise_saved_folder", recognise)
    monkeypatch.setattr(settings_api, "wake_scheduler", lambda: order.append("wake"))
    folder = tmp_path / "archive"
    output_dir_policy.grant(str(folder))

    response = client.post(
        "/api/settings",
        json={"output_dir": str(folder), "sync_interval_minutes": 30},
    )

    assert response.status_code == 200
    assert order == ["recognise", "wake"]


def test_start_up_goes_on_when_the_recognition_raises(monkeypatch):
    async def recognise(signed_in) -> str:
        raise PermissionError("held")

    monkeypatch.setattr(first_sync, "recognise_existing_installs", recognise)
    try:
        with capture_logs() as logs, TestClient(app) as started:
            assert started.get("/api/sync/queue").status_code != 500
    finally:
        shutdown_state.reset_for_tests()

    assert [
        e["error_type"]
        for e in logs
        if e["event"] == "first_sync_gate_migration_failed"
    ] == ["PermissionError"]


# ── verify and the blog backup ──────────────────────────────────────


def _configure_missing(tmp_settings: Path, folder: Path) -> None:
    _configure(
        tmp_settings,
        is_configured=True,
        output_dir=str(folder),
        output_root_seen=str(folder),
        first_sync_gate=1,
    )


@pytest.mark.asyncio
async def test_verify_refuses_a_missing_folder(tmp_settings, tmp_path):
    missing = tmp_path / "外付け"
    _configure_missing(tmp_settings, missing)
    tracker = MagicMock()

    with patch("backend.services.sync_service.progress_manager") as progress:
        progress.get.return_value = tracker
        await SyncService().verify_and_fix_media()

    tracker.error.assert_called_once_with("folder_missing", code="folder_missing")
    tracker.complete.assert_not_called()
    assert not missing.exists()


@pytest.mark.asyncio
async def test_the_blog_backup_skips_a_missing_folder(tmp_settings, tmp_path):
    missing = tmp_path / "外付け"
    _configure_missing(tmp_settings, missing)

    with (
        patch("backend.services.blog_service.BlogService") as service,
        capture_logs() as logs,
    ):
        await BlogBackupManager()._run_backup(SERVICE, threading.Event())

    service.assert_not_called()
    assert [
        (e["service"], e["reason"]) for e in logs if e["event"] == "blog_backup_skipped"
    ] == [(SERVICE, "folder_missing")]
    assert not missing.exists()


# ── settling per service ────────────────────────────────────────────


def test_a_change_whose_recognition_fails_is_tried_again(
    tmp_settings, tmp_path, monkeypatch
):
    _configured_on(tmp_settings, tmp_path / "first")
    other = tmp_path / "other"
    _write(other, SERVICE, "sync_metadata.json", {"last_sync": T1})
    real = first_sync.stamp_existing
    calls: list[int] = []

    def fails_once(*args, **kwargs):
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError("boom")
        return real(*args, **kwargs)

    monkeypatch.setattr(first_sync, "stamp_existing", fails_once)

    _first_save(other)
    saved = json.loads(tmp_settings.read_text(encoding="utf-8"))
    assert "first_sync_gate" not in saved

    assert _status()["services"][SERVICE]["status"] == "complete"


def test_a_damaged_file_keeps_only_its_own_service_open(tmp_settings, tmp_path):
    _configure(tmp_settings, is_configured=True, output_dir=str(tmp_path))
    damaged = _write(tmp_path, SERVICE, "sync_metadata.json", "{")
    assert _status()["services"][SERVICE]["status"] == "unknown"

    # A first sync of another service, after the recognition.
    _write(tmp_path, OTHER, "sync_metadata.json", {"last_partial_sync": T1})
    with patch.object(first_sync, "update_config", AsyncMock()) as write:
        services = _status()["services"]
    write.assert_not_awaited()
    assert services[SERVICE]["status"] == "unknown"
    assert services[OTHER]["status"] == "pending"

    damaged.write_text(json.dumps({"last_sync": T1}), encoding="utf-8")
    services = _status()["services"]

    assert services[SERVICE]["status"] == "complete"
    assert services[OTHER]["status"] == "pending"
    saved = json.loads(tmp_settings.read_text(encoding="utf-8"))
    assert "first_sync_unsettled" not in saved


def test_a_sync_recognises_a_folder_that_came_back(tmp_settings, tmp_path):
    away = tmp_path / "外付け"
    _configure(tmp_settings, is_configured=True, output_dir=str(away))
    assert asyncio.run(recognise_existing_installs()) == "deferred"
    _write(away, SERVICE, "sync_metadata.json", {"last_sync": T1})
    svc = SyncService(service=SERVICE)

    with (
        patch.object(svc, "load_config", AsyncMock(return_value={})),
        patch("backend.services.sync_service.progress_manager"),
    ):
        # No sign-in: the run ends after the recognition.
        assert asyncio.run(svc.start_sync()) is False

    saved = json.loads(tmp_settings.read_text(encoding="utf-8"))
    assert saved["first_sync_gate"] == 1
    assert service_status(away, SERVICE, root_seen=str(away)) == "complete"


def test_a_folder_that_reappears_during_a_status_is_not_read_as_pending(
    tmp_settings, tmp_path, monkeypatch
):
    away = tmp_path / "外付け"
    _configure(tmp_settings, is_configured=True, output_dir=str(away))
    real = first_sync._is_reachable

    def then_it_returns(folder: Path) -> bool:
        reachable = real(folder)
        folder.mkdir(exist_ok=True)
        return reachable

    monkeypatch.setattr(first_sync, "_is_reachable", then_it_returns)

    assert _status()["services"] == _every("folder_missing")


# ── a folder that is changing or vanishing ──────────────────────────


def test_status_during_a_folder_change_is_never_pending(
    tmp_settings, tmp_path, monkeypatch
):
    # The new folder is saved (no gate key) and not recognised yet.
    _configure(tmp_settings, is_configured=True, output_dir=str(tmp_path))
    _write(tmp_path, OTHER, "sync_metadata.json", {"first_sync_completed_at": T1})
    monkeypatch.setattr(
        first_sync, "recognise_if_due", AsyncMock(return_value=("already", []))
    )

    expected = _every("unknown")
    expected[OTHER] = {"status": "complete", "left_out_rooms": 0}
    assert _status()["services"] == expected


@pytest.mark.asyncio
@pytest.mark.parametrize("when", ["before", "during"])
async def test_a_folder_that_vanishes_during_recognition_is_not_settled(
    tmp_settings, tmp_path, monkeypatch, when
):
    archive = tmp_path / "外付け"
    _write(archive, SERVICE, "sync_metadata.json", {"groups": {}})
    _configure(tmp_settings, is_configured=True, output_dir=str(archive))
    real = first_sync.stamp_existing

    def then_it_vanishes(*args, **kwargs):
        result = real(*args, **kwargs)
        shutil.rmtree(archive)
        return result

    if when == "before":
        shutil.rmtree(archive)
    else:
        monkeypatch.setattr(first_sync, "stamp_existing", then_it_vanishes)

    with capture_logs() as logs:
        await first_sync.recognise_saved_folder(await load_config())

    assert [e["outcome"] for e in logs if e["event"] == "first_sync_saved_folder"] == [
        "deferred"
    ]
    config = await load_config()
    assert "first_sync_gate" not in config
    assert "output_root_seen" not in config


@pytest.mark.asyncio
async def test_recognition_is_deferred_when_the_folder_vanishes_while_stamping(
    tmp_settings, tmp_path, monkeypatch
):
    archive = tmp_path / "外付け"
    _write(archive, SERVICE, "sync_metadata.json", {"last_sync": T1})
    _configure(tmp_settings, is_configured=True, output_dir=str(archive))
    real = first_sync.stamp_existing

    def then_it_vanishes(*args, **kwargs):
        result = real(*args, **kwargs)
        shutil.rmtree(archive)
        return result

    monkeypatch.setattr(first_sync, "stamp_existing", then_it_vanishes)

    assert await recognise_existing_installs() == "deferred"

    config = await load_config()
    assert "first_sync_gate" not in config
    assert "output_root_seen" not in config
