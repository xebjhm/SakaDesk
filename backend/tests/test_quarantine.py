"""Files that exist but cannot be read are set aside, never overwritten."""

from datetime import datetime, timezone
from pathlib import Path

import pytest
import time_machine
from structlog.testing import capture_logs

from backend.services import quarantine

NOW = datetime(2026, 1, 2, 3, 4, 5, tzinfo=timezone.utc)
STAMP = "20260102T030405Z"


@pytest.fixture(autouse=True)
def _no_kinds(monkeypatch):
    monkeypatch.setattr(quarantine, "_kinds", [])


@pytest.fixture
def damaged(tmp_path) -> Path:
    path = tmp_path / "設定.json"
    path.write_text("{壊れた🌸", encoding="utf-8")
    return path


def test_the_file_is_kept_under_a_dated_name_and_remembered(damaged):
    with time_machine.travel(NOW, tick=False), capture_logs() as logs:
        kept = quarantine.set_aside(damaged, kind="settings")
    assert kept == damaged.with_name(f"設定.json.corrupt-{STAMP}")
    assert kept.read_text(encoding="utf-8") == "{壊れた🌸"
    assert not damaged.exists()
    assert quarantine.set_aside_kinds() == ["settings"]
    (event,) = [e for e in logs if e["event"] == "file_set_aside"]
    assert (event["kind"], event["kept"]) == ("settings", 1)
    assert "設定" not in repr(logs)


def test_a_kind_can_be_remembered_once_and_forgotten():
    quarantine.remember("settings_run_only")
    quarantine.remember("settings_run_only")
    assert quarantine.set_aside_kinds() == ["settings_run_only"]
    quarantine.forget("settings_run_only")
    quarantine.forget("settings_run_only")
    assert quarantine.set_aside_kinds() == []


def test_a_taken_name_gets_a_counter_and_a_kind_is_noted_once(damaged):
    with time_machine.travel(NOW, tick=False):
        quarantine.set_aside(damaged, kind="settings")
        damaged.write_text("second", encoding="utf-8")
        second = quarantine.set_aside(damaged, kind="settings")
    assert second is not None and second.name == f"設定.json.corrupt-{STAMP}-2"
    assert second.read_text(encoding="utf-8") == "second"
    assert damaged.with_name(f"設定.json.corrupt-{STAMP}").exists()
    assert quarantine.set_aside_kinds() == ["settings"]


def test_only_the_newest_copies_of_that_file_are_kept(tmp_path):
    path = tmp_path / "app_state.db"
    path.write_bytes(b"new")
    old = [tmp_path / f"app_state.db.corrupt-2025010{i}T000000Z" for i in range(1, 6)]
    for copy in old:
        copy.write_bytes(b"old")
    wal = tmp_path / f"{old[0].name}-wal"
    wal.write_bytes(b"wal")
    others = [
        tmp_path / "settings.json.corrupt-20240101T000000Z",
        tmp_path / "app_state.db.corrupt-by-hand",
    ]
    for other in others:
        other.write_bytes(b"other")

    kept = quarantine.set_aside(path, kind="app_state", keep=5)

    assert kept is not None and kept.exists()
    assert not old[0].exists() and not wal.exists()
    assert all(copy.exists() for copy in old[1:])
    assert all(other.exists() for other in others)


def _older_copies(path: Path, count: int) -> list[Path]:
    copies = [
        path.with_name(f"{path.name}.corrupt-2025010{i}T000000Z")
        for i in range(1, count + 1)
    ]
    for copy in copies:
        copy.write_bytes(b"old")
    return copies


def test_no_copy_is_removed_when_keep_is_none(tmp_path):
    path = tmp_path / "app_state.db"
    path.write_bytes(b"new")
    old = _older_copies(path, 7)
    wal = tmp_path / f"{old[0].name}-wal"
    wal.write_bytes(b"wal")

    with capture_logs() as logs:
        kept = quarantine.set_aside(path, kind="app_state", keep=None)

    assert kept is not None and kept.read_bytes() == b"new"
    assert all(copy.exists() for copy in old) and wal.exists()
    (event,) = [e for e in logs if e["event"] == "file_set_aside"]
    assert (event["kind"], event["kept"]) == ("app_state", 8)


def test_five_copies_are_kept_when_the_caller_names_no_number(damaged):
    old = _older_copies(damaged, 7)

    with capture_logs() as logs:
        kept = quarantine.set_aside(damaged, kind="settings")

    assert kept is not None and kept.exists()
    assert [copy.exists() for copy in old] == [False] * 3 + [True] * 4
    (event,) = [e for e in logs if e["event"] == "file_set_aside"]
    assert (event["kind"], event["kept"]) == ("settings", 5)


def test_the_copy_just_made_survives_a_clock_that_went_back(damaged):
    newer = [damaged.with_name(f"設定.json.corrupt-2030010{i}T000000Z") for i in (1, 2)]
    for copy in newer:
        copy.write_text("x", encoding="utf-8")
    with time_machine.travel(NOW, tick=False):
        kept = quarantine.set_aside(damaged, kind="settings", keep=1)
    assert kept is not None and kept.exists()
    assert not any(copy.exists() for copy in newer)


def test_a_file_that_cannot_be_moved_stays_and_gives_none(damaged, monkeypatch):
    def refuse(self, target):
        raise PermissionError(13, "denied", str(self))

    monkeypatch.setattr(Path, "rename", refuse)
    with capture_logs() as logs:
        assert quarantine.set_aside(damaged, kind="transcript") is None
    assert damaged.read_text(encoding="utf-8") == "{壊れた🌸"
    assert quarantine.set_aside_kinds() == []
    (event,) = logs
    assert event["event"] == "file_set_aside_failed"
    assert (event["kind"], event["error_type"]) == ("transcript", "PermissionError")
    assert "設定" not in repr(logs)


def test_a_file_held_for_a_moment_is_moved_on_windows(damaged, monkeypatch):
    real = Path.rename
    calls = []

    def flaky(self, target):
        calls.append(1)
        if len(calls) < 3:
            raise PermissionError(13, "denied")
        return real(self, target)

    monkeypatch.setattr(Path, "rename", flaky)
    monkeypatch.setattr(quarantine.sys, "platform", "win32")
    monkeypatch.setattr(quarantine.time, "sleep", lambda s: None)
    assert quarantine.set_aside(damaged, kind="settings") is not None
    assert len(calls) == 3


def test_a_spared_copy_is_never_pruned(tmp_path):
    path = tmp_path / "app_state.db"
    path.write_bytes(b"new")
    old = [tmp_path / f"app_state.db.corrupt-2025010{i}T000000Z" for i in range(1, 4)]
    for copy in old:
        copy.write_bytes(b"old")
    kept = quarantine.set_aside(path, kind="app_state", keep=2, spare=[old[0].name])
    assert kept is not None and kept.exists()
    assert [copy.exists() for copy in old] == [True, False, False]
