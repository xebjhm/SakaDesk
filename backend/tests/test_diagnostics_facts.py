"""Machine and sync facts: fixed keys, codes and counts, never a path or a name."""

import getpass
import json
import shutil
from types import SimpleNamespace

import pytest
from structlog.testing import capture_logs

from backend.api import progress
from backend.services import (
    desktop_runtime,
    diagnostics_facts,
    first_sync,
    sync_coordinator,
)
from backend.services.service_utils import get_all_services
from backend.services.sync_coordinator import SyncCoordinator, SyncJob
from backend.version import APP_VERSION

SERVICE = "hinatazaka46"
OTHER = "sakurazaka46"
THIRD = "nogizaka46"
PRIVATE = "C:\\Users\\tester\\x 花子"
MACHINE_KEYS = [
    "app_version",
    "sdk_version",
    "os",
    "os_build",
    "locale",
    "ram_gb",
    "cpu_count",
    "frozen",
    "webview2_version",
    "scale_percent",
]


@pytest.fixture(autouse=True)
def no_window_yet(monkeypatch):
    """Start without a window, and put back what another test's window left."""
    monkeypatch.setattr(
        desktop_runtime,
        "_webview_facts",
        {"webview2_version": None, "scale_percent": None},
    )


@pytest.fixture
def sync_state(tmp_path, monkeypatch):
    """A configured install with 12.34 GiB free, an idle queue and no progress."""
    data_dir = tmp_path / "appdata"
    data_dir.mkdir()
    archive = tmp_path / "tester 花子"
    archive.mkdir()
    settings = {
        "is_configured": True,
        "output_dir": str(archive),
        first_sync.GATE_KEY: 1,
        first_sync.ROOT_SEEN_KEY: str(archive),
    }
    (data_dir / "settings.json").write_text(
        json.dumps(settings, ensure_ascii=False), encoding="utf-8"
    )
    monkeypatch.setenv("SAKADESK_DATA_DIR", str(data_dir))
    measured = []

    def disk_usage(folder):
        measured.append(folder)
        return SimpleNamespace(free=int(12.34 * 1024**3), total=100 * 1024**3)

    monkeypatch.setattr(shutil, "disk_usage", disk_usage)
    manager = progress.ProgressManager()
    monkeypatch.setattr(progress, "progress_manager", manager)
    coordinator = SyncCoordinator(progress=manager)
    monkeypatch.setattr(sync_coordinator, "get_coordinator", lambda: coordinator)
    return SimpleNamespace(
        archive=archive, measured=measured, manager=manager, coordinator=coordinator
    )


def _control(version="130.0.2849.80"):
    environment = SimpleNamespace(BrowserVersionString=version)
    return SimpleNamespace(CoreWebView2=SimpleNamespace(Environment=environment))


def test_machine_facts_have_fixed_keys_and_no_path():
    facts = diagnostics_facts.machine_facts()
    assert list(facts) == MACHINE_KEYS
    assert facts["app_version"] == APP_VERSION and facts["sdk_version"]
    assert facts["os"] and facts["os_build"]
    for value in facts.values():
        for private in ("\\", "/", getpass.getuser()):
            assert private not in str(value)


def test_a_value_that_cannot_be_read_is_none(monkeypatch):
    def broken():
        raise OSError(PRIVATE)

    monkeypatch.setattr(desktop_runtime, "ram_gb", broken)
    with capture_logs() as logs:
        facts = diagnostics_facts.machine_facts()
    assert facts["ram_gb"] is None
    assert list(facts) == MACHINE_KEYS and facts["os"]
    (line,) = logs
    assert line == {
        "event": "diagnostics_fact_unreadable",
        "log_level": "debug",
        "fact": "ram_gb",
        "error_type": "OSError",
    }


def test_webview_facts_repeat_what_was_logged(monkeypatch):
    assert desktop_runtime.webview_facts() == {
        "webview2_version": None,
        "scale_percent": None,
    }
    monkeypatch.setattr(desktop_runtime, "scale_percent", lambda _control: 175)
    with capture_logs() as logs:
        desktop_runtime._log_webview_info(_control())
    (line,) = logs
    facts = desktop_runtime.webview_facts()
    assert facts == {"webview2_version": "130.0.2849.80", "scale_percent": 175}
    assert line == {"event": "webview_info", "log_level": "info", **facts}
    machine = diagnostics_facts.machine_facts()
    assert {key: machine[key] for key in facts} == facts


@pytest.mark.asyncio
async def test_sync_facts_carry_codes_and_counts_only(sync_state):
    tracker = sync_state.manager.get(SERVICE)
    tracker.start_phase("downloading", "Downloading Media", 3, 40, "files")
    tracker.update(7, detail="花子", detail_extra=PRIVATE)
    tracker.add_failed(2)
    tracker.error(PRIVATE, code="storage")
    assert tracker.get_status()["detail"] == PRIVATE

    result = await diagnostics_facts.sync_facts()

    assert result == {
        "first_sync": {service: "pending" for service in get_all_services()},
        "queue": {"running": None, "waiting": 0},
        "services": {
            SERVICE: {
                "state": "error",
                "phase": "error",
                "completed": 7,
                "total": 40,
                "failed": 2,
                "error_code": "storage",
            }
        },
        "free_gb": 12.3,
    }
    assert sync_state.measured == [sync_state.archive]
    text = json.dumps(result, ensure_ascii=False)
    assert "tester" not in text and "花子" not in text


@pytest.mark.asyncio
async def test_sync_facts_name_the_running_service_and_count_the_waiting(sync_state):
    sync_state.coordinator._running = SyncJob(SERVICE)
    sync_state.coordinator._queue.extend([SyncJob(OTHER), SyncJob(THIRD)])

    result = await diagnostics_facts.sync_facts()

    assert result["queue"] == {"running": SERVICE, "waiting": 2}


@pytest.mark.asyncio
async def test_sync_facts_that_cannot_be_read_do_not_raise(sync_state, monkeypatch):
    def broken(*_args):
        raise OSError(PRIVATE)

    monkeypatch.setattr(first_sync, "first_status", broken)
    monkeypatch.setattr(shutil, "disk_usage", broken)
    with capture_logs() as logs:
        result = await diagnostics_facts.sync_facts()

    assert result["first_sync"] == {} and result["free_gb"] is None
    (line,) = [e for e in logs if e["event"] == "diagnostics_fact_unreadable"]
    assert (line["fact"], line["error_type"]) == ("first_sync", "OSError")
    assert "tester" not in repr(line)


@pytest.mark.asyncio
async def test_gather_joins_the_machine_and_the_sync(sync_state):
    result = await diagnostics_facts.gather()
    assert list(result) == ["machine", "sync"]
    assert result["machine"] == diagnostics_facts.machine_facts()
    assert result["sync"] == await diagnostics_facts.sync_facts()


def test_the_start_up_line_and_the_facts_agree():
    with capture_logs() as logs:
        desktop_runtime.log_app_start_info()
    (line,) = [e for e in logs if e["event"] == "app_start_info"]
    logged = {k: v for k, v in line.items() if k not in ("event", "log_level")}
    facts = diagnostics_facts.machine_facts()
    assert list(logged) == MACHINE_KEYS[:8]
    assert logged == {key: facts[key] for key in logged}
