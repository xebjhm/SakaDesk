"""Shared set-up of the usage notes tests: an address, a data folder, known app facts."""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

from backend.services import platform, shutdown_state, usage_notes
from backend.services.usage_notes import flags, note, scheduler, store

RECEIVER = "https://receiver.invalid"
NOTES = f"{RECEIVER}/v1/notes"
FORGET = f"{RECEIVER}/v1/forget"
STATE = f"{RECEIVER}/v1/state"

THURSDAY = datetime(2026, 12, 31, 12, 0, tzinfo=timezone.utc)  # 2026-W53
MONDAY = datetime(2027, 1, 4, 0, 5, tzinfo=timezone.utc)  # 2027-W01
OPEN = {"schema": 1, "open": True}
DUE = MONDAY + timedelta(minutes=2)  # when a note made on MONDAY goes out
STATUS_OFF = {
    "available": True,
    "on": False,
    "invite": False,
    "forget_waiting": False,
    "unreadable": False,
}


def prepare(monkeypatch, tmp_path: Path) -> Path:
    """An installed app with a receiver address and an empty data folder; returns the
    notes file's path."""
    monkeypatch.setenv("SAKADESK_DATA_DIR", str(tmp_path))
    monkeypatch.setattr(usage_notes, "RECEIVER_URL", RECEIVER)
    monkeypatch.setattr(note, "APP_VERSION", "0.7.0")
    monkeypatch.setattr(note, "windows_version", lambda: "11")
    monkeypatch.setattr(note, "resolve_ui_language", lambda settings: "ja")
    # The earliest moment each time: a note is due after 2 minutes, tried again after
    # 15 minutes, then after an hour.
    monkeypatch.setattr(note, "uniform", lambda low, high: low)
    monkeypatch.setattr(
        "backend.services.auto_sync_scheduler.scheduler_allowed_in_env", lambda: True
    )
    monkeypatch.setattr(platform, "is_dev_mode", lambda: False)
    monkeypatch.setattr(usage_notes, "sys", SimpleNamespace(frozen=True))
    reset()
    return tmp_path / store.FILE_NAME


def reset() -> None:
    """What a restart forgets."""
    flags.reset_for_tests()
    store.reset_for_tests()
    shutdown_state.reset_for_tests()
    scheduler._active = None


def tick(current: scheduler.UsageNotesScheduler | None = None) -> float:
    """One round of a scheduler whose start-up delay is over (a new one by default)."""
    return asyncio.run((current or scheduler.UsageNotesScheduler()).tick())


def hours(count: float) -> timedelta:
    return timedelta(hours=count)
