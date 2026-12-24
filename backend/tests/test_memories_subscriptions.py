import json
from datetime import date
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from structlog.testing import capture_logs

from pysaka import RateLimitedError, SessionExpiredError

from backend.services.memories import subscriptions as subs_mod
from backend.services.memories.subscriptions import (
    archive_subscription_starts,
    load_subscription_starts,
)
from backend.services.memories.recap_inputs import load_subscriptions
from backend.tests.memories_archive import write_side_inputs

# The server reports every group these tests use as subscribed now.
ACTIVE = {str(g): True for g in (1, 2, 3, 5, 7, 34)}


@pytest.mark.asyncio
async def test_keeps_earliest_and_checks_once_a_day(tmp_path):
    client = AsyncMock()
    client.get_subscription_streak = AsyncMock(
        return_value={"current_start_at_date": "2025-03-01"}
    )
    n = await archive_subscription_starts(
        client, None, [34], tmp_path, active=ACTIVE, today=date(2026, 11, 10)
    )
    assert n == 1 and load_subscription_starts(tmp_path) == {"34": "2025-03-01"}
    # A later streak (after a lapse) does not move the start forward.
    client.get_subscription_streak = AsyncMock(
        return_value={"current_start_at_date": "2026-01-05"}
    )
    assert (
        await archive_subscription_starts(
            client, None, [34], tmp_path, active=ACTIVE, today=date(2026, 11, 11)
        )
        == 1
    )
    assert load_subscription_starts(tmp_path) == {"34": "2025-03-01"}
    # Same day again: skipped, no request.
    client.get_subscription_streak.reset_mock()
    assert (
        await archive_subscription_starts(
            client, None, [34], tmp_path, active=ACTIVE, today=date(2026, 11, 11)
        )
        == 0
    )
    client.get_subscription_streak.assert_not_called()


@pytest.mark.asyncio
async def test_earlier_start_replaces_later(tmp_path):
    client = AsyncMock()
    client.get_subscription_streak = AsyncMock(
        return_value={"current_start_at_date": "2026-01-05"}
    )
    await archive_subscription_starts(
        client, None, [7], tmp_path, active=ACTIVE, today=date(2026, 11, 10)
    )
    client.get_subscription_streak = AsyncMock(
        return_value={"current_start_at_date": "2024-01-05"}
    )
    await archive_subscription_starts(
        client, None, [7], tmp_path, active=ACTIVE, today=date(2026, 11, 11)
    )
    assert load_subscription_starts(tmp_path) == {"7": "2024-01-05"}


@pytest.mark.asyncio
async def test_failure_continues_and_counts_as_todays_attempt(tmp_path):
    client = AsyncMock()
    client.get_subscription_streak = AsyncMock(
        side_effect=[RuntimeError("x"), {"current_start_at_date": "2024-02-02"}]
    )
    today = date(2026, 11, 10)
    assert (
        await archive_subscription_starts(
            client, None, [1, 2], tmp_path, active=ACTIVE, today=today
        )
        == 2
    )
    assert load_subscription_starts(tmp_path) == {"2": "2024-02-02"}
    # The failed group is not retried the same day (one attempt per day).
    client.get_subscription_streak = AsyncMock(return_value=None)
    assert (
        await archive_subscription_starts(
            client, None, [1, 2], tmp_path, active=ACTIVE, today=today
        )
        == 0
    )
    client.get_subscription_streak.assert_not_called()


@pytest.mark.asyncio
async def test_failure_keeps_previous_earliest(tmp_path):
    client = AsyncMock()
    client.get_subscription_streak = AsyncMock(
        return_value={"current_start_at_date": "2024-02-02"}
    )
    await archive_subscription_starts(
        client, None, [1], tmp_path, active=ACTIVE, today=date(2026, 11, 10)
    )
    client.get_subscription_streak = AsyncMock(side_effect=RuntimeError("x"))
    await archive_subscription_starts(
        client, None, [1], tmp_path, active=ACTIVE, today=date(2026, 11, 11)
    )
    data = json.loads(
        (tmp_path / "memories" / "subscriptions.json").read_text(encoding="utf-8")
    )
    assert data["groups"]["1"] == {
        "earliest_start": "2024-02-02",
        "last_checked": "2026-11-11",
        "streaks": [
            {
                "start": "2024-02-02",
                "seen_from": "2026-11-10",
                "seen_to": "2026-11-10",
            }
        ],
    }


@pytest.mark.asyncio
async def test_auth_error_is_logged_and_stops(tmp_path):
    client = AsyncMock()
    client.get_subscription_streak = AsyncMock(side_effect=SessionExpiredError("x"))
    with capture_logs() as logs:
        n = await archive_subscription_starts(
            client, None, [1, 2], tmp_path, active=ACTIVE, today=date(2026, 11, 10)
        )
    assert n == 0 and client.get_subscription_streak.await_count == 1
    (ev,) = [e for e in logs if e["event"] == "subscription_start_stopped"]
    assert ev["reason"] == "auth" and ev["error_type"] == "SessionExpiredError"
    # Not marked: the next sync tries again.
    assert not (tmp_path / "memories" / "subscriptions.json").exists()


@pytest.mark.asyncio
async def test_rate_limit_stops_the_loop(tmp_path):
    client = AsyncMock()
    client.get_subscription_streak = AsyncMock(
        side_effect=[
            {"current_start_at_date": "2024-02-02"},
            RateLimitedError("slow down"),
            {"current_start_at_date": "2024-03-03"},
        ]
    )
    with capture_logs() as logs:
        n = await archive_subscription_starts(
            client, None, [1, 2, 3], tmp_path, active=ACTIVE, today=date(2026, 11, 10)
        )
    assert n == 1 and client.get_subscription_streak.await_count == 2
    assert load_subscription_starts(tmp_path) == {"1": "2024-02-02"}
    assert any(
        e["event"] == "subscription_start_stopped" and e["reason"] == "rate_limited"
        for e in logs
    )


@pytest.mark.asyncio
async def test_missing_field_is_ignored_but_marked_checked(tmp_path):
    client = AsyncMock()
    client.get_subscription_streak = AsyncMock(return_value=None)
    await archive_subscription_starts(
        client, None, [5], tmp_path, active=ACTIVE, today=date(2026, 11, 10)
    )
    assert load_subscription_starts(tmp_path) == {}
    data = json.loads(
        (tmp_path / "memories" / "subscriptions.json").read_text(encoding="utf-8")
    )
    assert data["groups"]["5"] == {"last_checked": "2026-11-10"}


@pytest.mark.asyncio
async def test_corrupt_file_is_rebuilt(tmp_path):
    (tmp_path / "memories").mkdir()
    (tmp_path / "memories" / "subscriptions.json").write_text("{bad", encoding="utf-8")
    assert load_subscription_starts(tmp_path) == {}
    client = AsyncMock()
    client.get_subscription_streak = AsyncMock(
        return_value={"current_start_at_date": "2025-03-01"}
    )
    await archive_subscription_starts(
        client, None, [3], tmp_path, active=ACTIVE, today=date(2026, 11, 10)
    )
    data = json.loads(
        (tmp_path / "memories" / "subscriptions.json").read_text(encoding="utf-8")
    )
    assert data["groups"]["3"]["earliest_start"] == "2025-03-01"


@pytest.mark.asyncio
async def test_file_not_rewritten_when_nothing_checked(tmp_path):
    client = AsyncMock()
    client.get_subscription_streak = AsyncMock(
        return_value={"current_start_at_date": "2025-03-01"}
    )
    today = date(2026, 11, 10)
    await archive_subscription_starts(
        client, None, [34], tmp_path, active=ACTIVE, today=today
    )
    path = tmp_path / "memories" / "subscriptions.json"
    before = path.stat().st_mtime_ns
    path.write_text(path.read_text(encoding="utf-8") + " ", encoding="utf-8")
    marker = path.read_text(encoding="utf-8")
    assert (
        await archive_subscription_starts(
            client, None, [34], tmp_path, active=ACTIVE, today=today
        )
        == 0
    )
    assert path.read_text(encoding="utf-8") == marker  # untouched
    assert before <= path.stat().st_mtime_ns


# --- streak sightings (spec 4.1) ---------------------------------------------


def _client(*answers):
    client = AsyncMock()
    client.get_subscription_streak = AsyncMock(
        side_effect=[
            a if isinstance(a, Exception) or a is None else {"current_start_at_date": a}
            for a in answers
        ]
    )
    return client


def _streak(start, seen_from, seen_to):
    return {"start": start, "seen_from": seen_from, "seen_to": seen_to}


@pytest.mark.asyncio
async def test_first_sighting_creates_one_streak(tmp_path):
    with capture_logs() as logs:
        await archive_subscription_starts(
            _client("2025-03-01"),
            None,
            [34],
            tmp_path,
            active=ACTIVE,
            today=date(2026, 11, 10),
        )
    assert load_subscriptions(tmp_path).streaks == {
        "34": [_streak("2025-03-01", "2026-11-10", "2026-11-10")]
    }
    (ev,) = [e for e in logs if e["event"] == "subscription_starts_archived"]
    assert ev["streaks_added"] == 1


@pytest.mark.asyncio
async def test_same_start_on_a_later_day_extends_seen_to_only(tmp_path):
    client = _client("2025-03-01", "2025-03-01")
    await archive_subscription_starts(
        client, None, [34], tmp_path, active=ACTIVE, today=date(2026, 11, 10)
    )
    with capture_logs() as logs:
        await archive_subscription_starts(
            client, None, [34], tmp_path, active=ACTIVE, today=date(2026, 11, 12)
        )
    assert load_subscriptions(tmp_path).streaks == {
        "34": [_streak("2025-03-01", "2026-11-10", "2026-11-12")]
    }
    (ev,) = [e for e in logs if e["event"] == "subscription_starts_archived"]
    assert ev["streaks_added"] == 0


@pytest.mark.asyncio
async def test_new_start_appends_and_earliest_stays_the_minimum(tmp_path):
    client = _client("2025-03-01", "2026-09-01")
    await archive_subscription_starts(
        client, None, [34], tmp_path, active=ACTIVE, today=date(2026, 8, 1)
    )
    await archive_subscription_starts(
        client, None, [34], tmp_path, active=ACTIVE, today=date(2026, 11, 10)
    )
    assert load_subscriptions(tmp_path).streaks == {
        "34": [
            _streak("2025-03-01", "2026-08-01", "2026-08-01"),
            _streak("2026-09-01", "2026-11-10", "2026-11-10"),
        ]
    }
    assert load_subscription_starts(tmp_path) == {"34": "2025-03-01"}


@pytest.mark.asyncio
async def test_failure_and_missing_answer_keep_the_streaks(tmp_path):
    await archive_subscription_starts(
        _client("2025-03-01"),
        None,
        [1],
        tmp_path,
        active=ACTIVE,
        today=date(2026, 11, 10),
    )
    await archive_subscription_starts(
        _client(RuntimeError("x")),
        None,
        [1],
        tmp_path,
        active=ACTIVE,
        today=date(2026, 11, 11),
    )
    expected = {"1": [_streak("2025-03-01", "2026-11-10", "2026-11-10")]}
    assert load_subscriptions(tmp_path).streaks == expected
    await archive_subscription_starts(
        _client(None), None, [1], tmp_path, active=ACTIVE, today=date(2026, 11, 12)
    )
    assert load_subscriptions(tmp_path).streaks == expected
    assert load_subscription_starts(tmp_path) == {"1": "2025-03-01"}


@pytest.mark.asyncio
async def test_file_from_0_4_x_reads_empty_and_upgrades_on_next_sighting(tmp_path):
    path = tmp_path / "memories" / "subscriptions.json"
    path.parent.mkdir()
    path.write_text(
        json.dumps(
            {
                "groups": {
                    "34": {"earliest_start": "2025-03-01", "last_checked": "2026-11-09"}
                }
            }
        ),
        encoding="utf-8",
    )
    assert load_subscriptions(tmp_path).streaks == {}
    await archive_subscription_starts(
        _client("2025-03-01"),
        None,
        [34],
        tmp_path,
        active=ACTIVE,
        today=date(2026, 11, 10),
    )
    assert load_subscriptions(tmp_path).streaks == {
        "34": [_streak("2025-03-01", "2026-11-10", "2026-11-10")]
    }
    assert load_subscription_starts(tmp_path) == {"34": "2025-03-01"}


@pytest.mark.asyncio
async def test_malformed_stored_streaks_are_replaced_not_crashed_on(tmp_path):
    path = tmp_path / "memories" / "subscriptions.json"
    path.parent.mkdir()
    path.write_text(
        json.dumps(
            {"groups": {"34": {"last_checked": "2026-11-09", "streaks": "oops"}}}
        ),
        encoding="utf-8",
    )
    await archive_subscription_starts(
        _client("2025-03-01"),
        None,
        [34],
        tmp_path,
        active=ACTIVE,
        today=date(2026, 11, 10),
    )
    assert load_subscriptions(tmp_path).streaks == {
        "34": [_streak("2025-03-01", "2026-11-10", "2026-11-10")]
    }


def test_load_subscriptions_streaks_missing_or_unreadable_file_is_empty(tmp_path):
    assert load_subscriptions(tmp_path).streaks == {}
    (tmp_path / "memories").mkdir()
    (tmp_path / "memories" / "subscriptions.json").write_text("{bad", encoding="utf-8")
    assert load_subscriptions(tmp_path).streaks == {}


def test_load_subscriptions_streaks_drops_malformed_entries_and_sorts(tmp_path):
    path = tmp_path / "memories" / "subscriptions.json"
    path.parent.mkdir()
    good_late = _streak("2026-05-01", "2026-05-02", "2026-06-01")
    good_early = _streak("2025-03-01", "2025-03-02", "2025-04-01")
    groups = {
        "1": {
            "streaks": [
                good_late,
                "not a dict",
                {"start": "2026-01-01", "seen_from": "2026-01-01"},
                _streak("2026-13-45", "2026-01-01", "2026-01-02"),
                _streak("2026-01-01", "bad", "2026-01-02"),
                _streak("2026-01-01", "2026-01-01", 5),
                good_early,
            ]
        },
        "2": {"earliest_start": "2025-01-01"},
        "3": {"streaks": "oops"},
        "4": "not a dict",
    }
    path.write_text(json.dumps({"groups": groups}), encoding="utf-8")
    assert load_subscriptions(tmp_path).streaks == {"1": [good_early, good_late]}
    assert load_subscription_starts(tmp_path) == {"2": "2025-01-01"}


def test_write_side_inputs_streaks_with_and_without_sub_starts(tmp_path):
    rows = [_streak("2025-03-01", "2026-11-10", "2026-11-10")]
    write_side_inputs(tmp_path, sub_starts={"1": "2025-03-01"}, streaks={"1": rows})
    assert load_subscription_starts(tmp_path) == {"1": "2025-03-01"}
    assert load_subscriptions(tmp_path).streaks == {"1": rows}
    write_side_inputs(tmp_path, streaks={"2": rows})
    assert load_subscription_starts(tmp_path) == {}
    assert load_subscriptions(tmp_path).streaks == {"2": rows}


def _events(logs, name):
    return [e for e in logs if e["event"] == name]


def test_load_subscriptions_streaks_logs_dropped_entries_per_group(tmp_path):
    path = tmp_path / "memories" / "subscriptions.json"
    path.parent.mkdir()
    good = _streak("2025-03-01", "2025-03-02", "2025-04-01")
    groups = {
        "1": {"streaks": [good, "bad", {"start": "x"}]},
        "2": {"streaks": [good]},
        "3": {"streaks": "oops"},
        "4": {"earliest_start": "2025-01-01"},
    }
    path.write_text(json.dumps({"groups": groups}), encoding="utf-8")
    with capture_logs() as logs:
        assert set(load_subscriptions(tmp_path).streaks) == {"1", "2"}
    dropped = _events(logs, "subscription_streaks_dropped")
    assert sorted((e["group_id"], e["reason"]) for e in dropped) == [
        ("1", "malformed"),
        ("3", "not_a_list"),
    ]
    assert [e["count"] for e in dropped if e["group_id"] == "1"] == [2]


@pytest.mark.asyncio
async def test_archive_logs_when_stored_streaks_are_not_a_list(tmp_path):
    path = tmp_path / "memories" / "subscriptions.json"
    path.parent.mkdir()
    path.write_text(
        json.dumps({"groups": {"34": {"last_checked": "2026-11-09", "streaks": 5}}}),
        encoding="utf-8",
    )
    with capture_logs() as logs:
        await archive_subscription_starts(
            _client("2025-03-01"),
            None,
            [34],
            tmp_path,
            active=ACTIVE,
            today=date(2026, 11, 10),
        )
    (ev,) = _events(logs, "subscription_streaks_dropped")
    assert ev["group_id"] == "34" and ev["reason"] == "not_a_list"


def test_load_subscriptions_streaks_normalises_dates_before_sorting(tmp_path):
    path = tmp_path / "memories" / "subscriptions.json"
    path.parent.mkdir()
    compact = _streak("20250301", "20250302", "20250401")
    later = _streak("2025-12-01", "2025-12-02", "2025-12-03")
    path.write_text(
        json.dumps({"groups": {"1": {"streaks": [later, compact]}}}),
        encoding="utf-8",
    )
    assert load_subscriptions(tmp_path).streaks == {
        "1": [_streak("2025-03-01", "2025-03-02", "2025-04-01"), later]
    }


@pytest.mark.asyncio
@pytest.mark.parametrize("seen_from", [None, "bad", 5])
async def test_matching_streak_without_valid_seen_from_is_repaired(tmp_path, seen_from):
    row = {"start": "2025-03-01", "seen_to": "2026-11-09"}
    if seen_from is not None:
        row["seen_from"] = seen_from
    path = tmp_path / "memories" / "subscriptions.json"
    path.parent.mkdir()
    path.write_text(
        json.dumps(
            {"groups": {"34": {"last_checked": "2026-11-09", "streaks": [row]}}}
        ),
        encoding="utf-8",
    )
    with capture_logs() as logs:
        await archive_subscription_starts(
            _client("2025-03-01"),
            None,
            [34],
            tmp_path,
            active=ACTIVE,
            today=date(2026, 11, 10),
        )
    assert load_subscriptions(tmp_path).streaks == {
        "34": [_streak("2025-03-01", "2026-11-10", "2026-11-10")]
    }
    assert len(_events(logs, "subscription_streak_repaired")) == 1


# --- read failures never erase the history -----------------------------------


def _subs_path(root: Path) -> Path:
    return root / "memories" / "subscriptions.json"


@pytest.fixture
def fresh_guard(monkeypatch):
    monkeypatch.setattr(subs_mod, "_corrupt_logged", False)


@pytest.mark.asyncio
async def test_os_error_on_read_writes_nothing(tmp_path, monkeypatch):
    write_side_inputs(
        tmp_path,
        sub_starts={"34": "2024-07-24"},
        streaks={"34": [_streak("2024-07-24", "2026-01-01", "2026-11-09")]},
    )
    before = _subs_path(tmp_path).read_bytes()
    real = Path.read_text

    def boom(self, *a, **k):
        if self.name == "subscriptions.json":
            raise PermissionError("locked")
        return real(self, *a, **k)

    monkeypatch.setattr(Path, "read_text", boom)
    client = _client("2026-11-10")
    with capture_logs() as logs:
        n = await archive_subscription_starts(
            client, None, [34], tmp_path, active=ACTIVE, today=date(2026, 11, 10)
        )
    monkeypatch.setattr(Path, "read_text", real)
    assert n == 0
    client.get_subscription_streak.assert_not_called()
    assert _subs_path(tmp_path).read_bytes() == before
    [crumb] = [e for e in logs if e["event"] == "subscription_starts_unreadable"]
    assert crumb["reason"] == "os_error" and crumb["error_type"] == "PermissionError"
    assert "locked" not in json.dumps(logs, default=str)


@pytest.mark.asyncio
@pytest.mark.parametrize("raw", ["{bad", "[1, 2]", '{"groups": [1]}', '{"x": {}}'])
async def test_corrupt_file_is_moved_aside_then_rebuilt(tmp_path, raw, fresh_guard):
    path = _subs_path(tmp_path)
    path.parent.mkdir()
    aside = path.with_name("subscriptions.corrupt.json")
    aside.write_text("older", encoding="utf-8")  # an older one is replaced
    path.write_text(raw, encoding="utf-8")
    with capture_logs() as logs:
        await archive_subscription_starts(
            _client("2025-03-01"),
            None,
            [3],
            tmp_path,
            active=ACTIVE,
            today=date(2026, 11, 10),
        )
    assert aside.read_text(encoding="utf-8") == raw
    data = json.loads(path.read_text(encoding="utf-8"))
    assert data["groups"]["3"]["earliest_start"] == "2025-03-01"
    [crumb] = [e for e in logs if e["event"] == "subscription_starts_corrupt"]
    assert crumb["action"] == "moved_aside"


@pytest.mark.asyncio
async def test_corrupt_file_that_cannot_be_moved_is_left_alone(
    tmp_path, monkeypatch, fresh_guard
):
    path = _subs_path(tmp_path)
    path.parent.mkdir()
    path.write_text("{bad", encoding="utf-8")

    def no_replace(src, dst):
        raise OSError("busy")

    monkeypatch.setattr(subs_mod.os, "replace", no_replace)
    client = _client("2025-03-01")
    with capture_logs() as logs:
        n = await archive_subscription_starts(
            client, None, [3], tmp_path, active=ACTIVE, today=date(2026, 11, 10)
        )
    assert n == 0 and path.read_text(encoding="utf-8") == "{bad"
    client.get_subscription_streak.assert_not_called()
    [crumb] = [e for e in logs if e["event"] == "subscription_starts_corrupt"]
    assert crumb["action"] == "move_failed" and crumb["error_type"] == "OSError"


@pytest.mark.asyncio
async def test_write_flushes_and_fsyncs_before_replace(tmp_path, monkeypatch):
    calls: list[str] = []
    real_fsync, real_replace = subs_mod.os.fsync, subs_mod.os.replace

    def fsync(fd):
        calls.append("fsync")
        real_fsync(fd)

    def replace(src, dst):
        calls.append("replace")
        real_replace(src, dst)

    monkeypatch.setattr(subs_mod.os, "fsync", fsync)
    monkeypatch.setattr(subs_mod.os, "replace", replace)
    await archive_subscription_starts(
        _client("2025-03-01"),
        None,
        [3],
        tmp_path,
        active=ACTIVE,
        today=date(2026, 11, 10),
    )
    assert calls == ["fsync", "replace"]
    assert load_subscription_starts(tmp_path) == {"3": "2025-03-01"}
    assert list(_subs_path(tmp_path).parent.glob(".subscriptions.*")) == []


def test_load_subscriptions_streaks_logs_a_corrupt_file_once_per_process(
    tmp_path, fresh_guard
):
    path = _subs_path(tmp_path)
    path.parent.mkdir()
    path.write_text("{bad", encoding="utf-8")
    with capture_logs() as logs:
        assert load_subscriptions(tmp_path).streaks == {}
        assert load_subscriptions(tmp_path).streaks == {}
        assert load_subscription_starts(tmp_path) == {}
    events = [e for e in logs if e["event"] == "subscription_starts_corrupt"]
    assert len(events) == 1 and events[0]["action"] == "read_as_empty"
    assert path.read_text(encoding="utf-8") == "{bad"  # readers never move it


def test_readers_on_an_os_error_read_empty(tmp_path, monkeypatch):
    write_side_inputs(tmp_path, sub_starts={"34": "2024-07-24"})
    real = Path.read_text

    def boom(self, *a, **k):
        if self.name == "subscriptions.json":
            raise PermissionError("locked")
        return real(self, *a, **k)

    monkeypatch.setattr(Path, "read_text", boom)
    with capture_logs() as logs:
        assert load_subscription_starts(tmp_path) == {}
    assert [
        e["reason"] for e in logs if e["event"] == "subscription_starts_unreadable"
    ] == ["os_error"]


@pytest.mark.asyncio
async def test_a_failed_write_leaves_no_temporary_file(tmp_path, monkeypatch):
    def no_replace(src, dst):
        raise OSError("disk full")

    monkeypatch.setattr(subs_mod.os, "replace", no_replace)
    with capture_logs() as logs:
        n = await archive_subscription_starts(
            _client("2025-03-01"),
            None,
            [3],
            tmp_path,
            active=ACTIVE,
            today=date(2026, 11, 10),
        )
    assert n == 1
    assert list((tmp_path / "memories").iterdir()) == []
    [crumb] = [e for e in logs if e["event"] == "subscription_starts_write_failed"]
    assert crumb["error_type"] == "OSError"


# --- an undecodable file is a corrupt file ------------------------------------------

UNDECODABLE = b"\xff\xfe"


def test_readers_read_an_undecodable_file_as_empty(tmp_path, fresh_guard):
    path = _subs_path(tmp_path)
    path.parent.mkdir()
    path.write_bytes(UNDECODABLE)
    with capture_logs() as logs:
        assert load_subscriptions(tmp_path).streaks == {}
        assert load_subscription_starts(tmp_path) == {}
    [crumb] = [e for e in logs if e["event"] == "subscription_starts_corrupt"]
    assert crumb["action"] == "read_as_empty"
    assert crumb["error_type"] == "UnicodeDecodeError"
    assert path.read_bytes() == UNDECODABLE  # readers never move it


@pytest.mark.asyncio
async def test_writer_moves_an_undecodable_file_aside(tmp_path, fresh_guard):
    path = _subs_path(tmp_path)
    path.parent.mkdir()
    path.write_bytes(UNDECODABLE)
    with capture_logs() as logs:
        n = await archive_subscription_starts(
            _client("2025-03-01"),
            None,
            [3],
            tmp_path,
            active=ACTIVE,
            today=date(2026, 11, 10),
        )
    assert n == 1
    assert path.with_name("subscriptions.corrupt.json").read_bytes() == UNDECODABLE
    assert load_subscription_starts(tmp_path) == {"3": "2025-03-01"}
    [crumb] = [e for e in logs if e["event"] == "subscription_starts_corrupt"]
    assert crumb["action"] == "moved_aside"
    assert crumb["error_type"] == "UnicodeDecodeError"


@pytest.mark.asyncio
async def test_file_io_runs_off_the_event_loop_and_writes_the_same(
    tmp_path, monkeypatch
):
    write_side_inputs(tmp_path, sub_starts={"34": "2024-07-24"})
    ran: list[str] = []
    real = subs_mod.asyncio.to_thread

    async def to_thread(func, *a, **k):
        ran.append(func.__name__)
        return await real(func, *a, **k)

    monkeypatch.setattr(subs_mod.asyncio, "to_thread", to_thread)
    n = await archive_subscription_starts(
        _client("2025-03-01"),
        None,
        [3],
        tmp_path,
        active=ACTIVE,
        today=date(2026, 11, 10),
    )
    assert n == 1
    assert ran == ["_groups_for_update", "_write_atomic"]
    assert json.loads(_subs_path(tmp_path).read_text(encoding="utf-8")) == {
        "groups": {
            "34": {"earliest_start": "2024-07-24"},
            "3": {
                "last_checked": "2026-11-10",
                "earliest_start": "2025-03-01",
                "streaks": [
                    {
                        "start": "2025-03-01",
                        "seen_from": "2026-11-10",
                        "seen_to": "2026-11-10",
                    }
                ],
            },
        }
    }


# --- a sighting proves "subscribed": only while the server reports it active ---------


def _streak_client(start: str) -> AsyncMock:
    client = AsyncMock()
    client.get_subscription_streak = AsyncMock(
        return_value={"current_start_at_date": start}
    )
    return client


@pytest.mark.asyncio
async def test_an_active_groups_sighting_moves(tmp_path):
    client = _streak_client("2026-03-01")
    for day in (10, 11):
        await archive_subscription_starts(
            client, None, [34], tmp_path, active={"34": True}, today=date(2026, 11, day)
        )
    assert load_subscriptions(tmp_path).streaks == {
        "34": [
            {"start": "2026-03-01", "seen_from": "2026-11-10", "seen_to": "2026-11-11"}
        ]
    }


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "active, reason",
    [({"34": False}, "not_active"), ({}, "unknown")],
    ids=["lapsed", "unknown"],
)
async def test_a_group_not_reported_active_records_no_sighting(
    tmp_path, active, reason
):
    client = _streak_client("2026-03-01")
    await archive_subscription_starts(
        client, None, [34], tmp_path, active={"34": True}, today=date(2026, 11, 10)
    )
    client.get_subscription_streak.return_value = {
        "current_start_at_date": "2025-01-01"
    }
    with capture_logs() as logs:
        await archive_subscription_starts(
            client, None, [34], tmp_path, active=active, today=date(2026, 11, 12)
        )
    # the earliest start and the day of the check are still facts
    assert load_subscription_starts(tmp_path) == {"34": "2025-01-01"}
    stored = json.loads(
        (tmp_path / "memories" / "subscriptions.json").read_text(encoding="utf-8")
    )
    assert stored["groups"]["34"]["last_checked"] == "2026-11-12"
    # the stored streaks are carried over unchanged
    assert load_subscriptions(tmp_path).streaks == {
        "34": [
            {"start": "2026-03-01", "seen_from": "2026-11-10", "seen_to": "2026-11-10"}
        ]
    }
    skipped = [e for e in logs if e["event"] == "subscription_sighting_skipped"]
    assert [(e["group_id"], e["reason"]) for e in skipped] == [(34, reason)]


@pytest.mark.asyncio
async def test_a_lapse_then_a_new_streak_gives_recorded_off_days(tmp_path):
    """End to end: daily checks while the state changes, then the period."""
    from backend.services.memories import recap_inputs as ri
    from backend.services.memories import index as mi
    from backend.services.memories.recap_period import build_period, missing_days

    client = _streak_client("2026-01-01")
    states = {}
    for d in range(1, 21):  # subscribed Jan 1-20
        states[date(2026, 1, d)] = True
    for d in range(21, 32):  # lapsed Jan 21-31: the API still answers the old start
        states[date(2026, 1, d)] = False
    for d in range(1, 11):  # a new streak from Feb 1
        states[date(2026, 2, d)] = True
    for day, on in states.items():
        if day.month == 2:
            client.get_subscription_streak.return_value = {
                "current_start_at_date": "2026-02-01"
            }
        await archive_subscription_starts(
            client, None, [34], tmp_path, active={"34": on}, today=day
        )
    summary = mi.MemberSummary("x", "x", ("r",), ("58",), ("34",), None, None, False)
    si = ri.streak_inputs(ri.load_subscriptions(tmp_path), summary)
    assert [(s.start, s.seen_to) for s in si.streaks] == [
        (date(2026, 1, 1), date(2026, 1, 20)),
        (date(2026, 2, 1), date(2026, 2, 10)),
    ]
    # she wrote Jan 1-14 and from Feb 1; the fan saw nothing Jan 15-31
    days = {date(2026, 1, d): 1 for d in range(1, 15)}
    days.update({date(2026, 2, d): 1 for d in range(1, 11)})
    period = build_period(
        2026,
        date(2026, 2, 10),
        days,
        subscription_start=None,
        streaks=si.streaks,
        known_starts=si.known_starts,
    )
    assert period is not None
    lapse = {date(2026, 1, d) for d in range(21, 32)}
    assert lapse <= period.off
    assert period.off_by_rule.get("recorded", 0) >= len(lapse)
    span = (period.end - period.start).days + 1
    assert period.days_subscribed == span - len(period.off)
    assert not lapse & set(missing_days(period, days))


# --- a "not active" check closes the streak (``inactive_seen``) -------------------


async def _checks(tmp_path, client, plan) -> None:
    """One archive run per ``(day, state, api_start)`` of ``plan``."""
    for day, state, start in plan:
        client.get_subscription_streak.return_value = {"current_start_at_date": start}
        await archive_subscription_starts(
            client,
            None,
            [34],
            tmp_path,
            active={} if state is None else {"34": state},
            today=day,
        )


def _stored_group(tmp_path) -> dict:
    raw = (tmp_path / "memories" / "subscriptions.json").read_text(encoding="utf-8")
    return json.loads(raw)["groups"]["34"]


@pytest.mark.asyncio
async def test_a_not_active_check_closes_the_streak_with_the_same_start(tmp_path):
    from backend.services.memories import index as mi
    from backend.services.memories import recap_inputs as ri
    from backend.services.memories.recap_period import build_period

    client = _streak_client("2026-01-01")
    s = "2026-01-01"  # the API answers the same start throughout
    await _checks(
        tmp_path,
        client,
        [
            (date(2026, 1, 1), True, s),
            (date(2026, 1, 10), True, s),
            (date(2026, 1, 15), False, s),
            (date(2026, 1, 20), False, s),
            (date(2026, 1, 25), True, s),
        ],
    )
    assert _stored_group(tmp_path)["inactive_seen"] == "2026-01-20"
    assert load_subscriptions(tmp_path).streaks["34"] == [
        {"start": "2026-01-01", "seen_from": "2026-01-01", "seen_to": "2026-01-10"},
        {
            "start": "2026-01-25",
            "seen_from": "2026-01-25",
            "seen_to": "2026-01-25",
            "start_observed": True,
        },
    ]
    summary = mi.MemberSummary("x", "x", ("r",), ("58",), ("34",), None, None, False)
    si = ri.streak_inputs(ri.load_subscriptions(tmp_path), summary)
    # she wrote Jan 1-5, on Jan 18 (a message the fan still has) and from Jan 25
    days = {date(2026, 1, d): 1 for d in (1, 2, 3, 4, 5, 18, 25, 26, 27)}
    period = build_period(
        2026,
        date(2026, 1, 27),
        days,
        subscription_start=None,
        streaks=si.streaks,
        known_starts=si.known_starts,
    )
    assert period is not None
    gap = {date(2026, 1, d) for d in range(11, 25)} - {date(2026, 1, 18)}
    assert period.off == frozenset(gap)
    assert period.off_by_rule["recorded"] == len(gap)
    assert date(2026, 1, 18) not in period.off  # a message day stays


@pytest.mark.asyncio
async def test_a_closed_streak_is_never_extended(tmp_path):
    client = _streak_client("2026-01-01")
    s = "2026-01-01"
    await _checks(
        tmp_path,
        client,
        [
            (date(2026, 1, 1), True, s),
            (date(2026, 1, 2), False, s),
            (date(2026, 1, 3), True, s),
            (date(2026, 1, 4), True, s),
            (date(2026, 1, 5), True, "2025-12-01"),  # an earlier start still extends
        ],
    )
    assert load_subscriptions(tmp_path).streaks["34"] == [
        {"start": "2026-01-01", "seen_from": "2026-01-01", "seen_to": "2026-01-01"},
        # the entry after the closed one moves on the following active days
        {
            "start": "2026-01-03",
            "seen_from": "2026-01-03",
            "seen_to": "2026-01-05",
            "start_observed": True,
        },
    ]


@pytest.mark.asyncio
async def test_an_unknown_state_between_two_active_checks_closes_nothing(tmp_path):
    client = _streak_client("2026-01-01")
    s = "2026-01-01"
    await _checks(
        tmp_path,
        client,
        [
            (date(2026, 1, 1), True, s),
            (date(2026, 1, 2), None, s),
            (date(2026, 1, 3), True, s),
        ],
    )
    assert "inactive_seen" not in _stored_group(tmp_path)
    assert load_subscriptions(tmp_path).streaks["34"] == [
        {"start": "2026-01-01", "seen_from": "2026-01-01", "seen_to": "2026-01-03"},
    ]


@pytest.mark.asyncio
async def test_a_new_start_after_a_lapse_is_the_new_entrys_start(tmp_path):
    client = _streak_client("2026-01-01")
    await _checks(
        tmp_path,
        client,
        [
            (date(2026, 1, 1), True, "2026-01-01"),
            (date(2026, 1, 5), False, "2026-01-01"),
            (date(2026, 1, 9), True, "2026-01-08"),
            (date(2026, 1, 10), True, "2026-01-08"),
        ],
    )
    assert load_subscriptions(tmp_path).streaks["34"] == [
        {"start": "2026-01-01", "seen_from": "2026-01-01", "seen_to": "2026-01-01"},
        {"start": "2026-01-08", "seen_from": "2026-01-09", "seen_to": "2026-01-10"},
    ]
    assert load_subscription_starts(tmp_path) == {"34": "2026-01-01"}


@pytest.mark.asyncio
async def test_a_start_not_after_the_lapse_is_never_trusted(tmp_path):
    # the API reports a start on the very day the app saw the group not active
    client = _streak_client("2026-01-01")
    await _checks(
        tmp_path,
        client,
        [
            (date(2026, 1, 1), True, "2026-01-01"),
            (date(2026, 1, 5), False, "2026-01-01"),
            (date(2026, 1, 9), True, "2026-01-05"),
        ],
    )
    assert load_subscriptions(tmp_path).streaks["34"][-1] == {
        "start": "2026-01-09",
        "seen_from": "2026-01-09",
        "seen_to": "2026-01-09",
        "start_observed": True,
    }


@pytest.mark.asyncio
async def test_a_malformed_inactive_seen_is_treated_as_absent(tmp_path):
    client = _streak_client("2026-01-01")
    await _checks(tmp_path, client, [(date(2026, 1, 1), True, "2026-01-01")])
    path = tmp_path / "memories" / "subscriptions.json"
    stored = json.loads(path.read_text(encoding="utf-8"))
    stored["groups"]["34"]["inactive_seen"] = "not-a-day"
    path.write_text(json.dumps(stored), encoding="utf-8")
    with capture_logs() as logs:
        await _checks(
            tmp_path,
            client,
            [
                (date(2026, 1, 2), True, "2026-01-01"),
                (date(2026, 1, 3), True, "2026-01-01"),
            ],
        )
    assert load_subscriptions(tmp_path).streaks["34"] == [
        {"start": "2026-01-01", "seen_from": "2026-01-01", "seen_to": "2026-01-03"},
    ]
    assert "inactive_seen" not in _stored_group(tmp_path)
    dropped = [e for e in logs if e["event"] == "subscription_inactive_seen_dropped"]
    # logged once: the dropped value is not written back
    assert [(e["group_id"], e["reason"]) for e in dropped] == [("34", "malformed")]


@pytest.mark.asyncio
async def test_an_old_file_without_inactive_seen_counts_as_never_seen_inactive(
    tmp_path,
):
    path = tmp_path / "memories" / "subscriptions.json"
    path.parent.mkdir(parents=True)
    old = {
        "start": "2026-01-01",
        "seen_from": "2026-01-01",
        "seen_to": "2026-01-04",
    }
    path.write_text(
        json.dumps(
            {"groups": {"34": {"earliest_start": "2026-01-01", "streaks": [old]}}}
        ),
        encoding="utf-8",
    )
    client = _streak_client("2026-01-01")
    await _checks(tmp_path, client, [(date(2026, 1, 6), True, "2026-01-01")])
    assert load_subscriptions(tmp_path).streaks["34"] == [
        {**old, "seen_to": "2026-01-06"}
    ]


# --- the server's stated state (subscription_state) -------------------------------


@pytest.mark.parametrize(
    ("server_groups", "count"),
    [([{"is_active": False}, {"is_active": True}], 2), ("34", 1), (7, 1)],
    ids=["list", "string", "number"],
)
def test_a_malformed_server_groups_is_logged_and_gives_nothing(
    tmp_path, server_groups, count
):
    from backend.services.memories import subscription_state as ss

    (tmp_path / "sync_metadata.json").write_text(
        json.dumps({"server_groups": server_groups}), encoding="utf-8"
    )
    with capture_logs() as logs:
        assert ss.lapsed_groups(tmp_path, view="recap") == frozenset()
        assert ss.server_states(tmp_path, view="recap") == ss.NO_STATES
    skips = [e for e in logs if e["event"] == "memories_skip"]
    assert (
        skips
        == [
            {
                "event": "memories_skip",
                "log_level": "warning",
                "view": "recap",
                "reason": "server_groups_malformed",
                "count": count,
            }
        ]
        * 2
    )


def test_server_states_reads_lapsed_and_stated_active(tmp_path):
    from backend.services.memories import subscription_state as ss

    (tmp_path / "sync_metadata.json").write_text(
        json.dumps(
            {
                "server_groups": {
                    "34": {"is_active": True},
                    "40": {"is_active": False},
                    "41": {"is_active": False, "state": "closed"},
                    "42": {"is_active": "true"},
                    "43": {},
                }
            }
        ),
        encoding="utf-8",
    )
    with capture_logs() as logs:
        states = ss.server_states(tmp_path, view="recap")
    assert states == ss.ServerStates(lapsed=frozenset({"40"}), active=frozenset({"34"}))
    assert not [e for e in logs if e["event"] == "memories_skip"]
    assert ss.server_states(tmp_path / "missing", view="recap") == ss.NO_STATES


# --- a start the app only observed (``start_observed``) ---------------------------


def _period_of(tmp_path, days, today):
    from backend.services.memories import index as mi
    from backend.services.memories import recap_inputs as ri
    from backend.services.memories.recap_period import build_period

    summary = mi.MemberSummary("x", "x", ("r",), ("58",), ("34",), None, None, False)
    si = ri.streak_inputs(ri.load_subscriptions(tmp_path), summary)
    p = build_period(
        today.year,
        today,
        days,
        subscription_start=date(2024, 1, 1),
        streaks=si.streaks,
        known_starts=si.known_starts,
    )
    assert p is not None
    return p, si


def _daily(first: date, last: date) -> dict[date, int]:
    from datetime import timedelta

    out, d = {}, first
    while d <= last:
        out[d] = 1
        d += timedelta(days=1)
    return out


OBSERVED_PLAN = [(date(2026, 12, 5), False, "2024-01-01")] + [
    (date(2026, 12, d), True, "2024-01-01") for d in range(6, 20)
]


@pytest.mark.asyncio
async def test_an_observed_start_is_marked_and_stays_marked(tmp_path):
    await _checks(tmp_path, _streak_client("2024-01-01"), OBSERVED_PLAN)
    assert load_subscriptions(tmp_path).streaks["34"] == [
        {
            "start": "2026-12-06",
            "seen_from": "2026-12-06",
            "seen_to": "2026-12-19",
            "start_observed": True,
        }
    ]


@pytest.mark.asyncio
async def test_an_observed_start_claims_no_evidence_in_the_tail(tmp_path):
    # subscribed since 2024, silent since Oct 31, one not-active check on Dec 5
    await _checks(tmp_path, _streak_client("2024-01-01"), OBSERVED_PLAN)
    p, _ = _period_of(
        tmp_path, _daily(date(2026, 1, 1), date(2026, 10, 31)), date(2026, 12, 19)
    )
    assert p.off == frozenset() and p.tail_off == frozenset()
    assert p.tail_off_by_rule == {"recorded": 0, "evidence": 0}


@pytest.mark.asyncio
async def test_an_observed_start_claims_no_evidence_in_the_period(tmp_path):
    await _checks(tmp_path, _streak_client("2024-01-01"), OBSERVED_PLAN)
    # a sparse writer (one day in six: no run of 7 but the gap), so her rhythm
    # explains the gap and the inferred rule stays out
    days = {
        d: 1
        for d in _daily(date(2026, 1, 1), date(2026, 10, 31))
        if d.toordinal() % 6 == date(2026, 1, 1).toordinal() % 6
    }
    days.update({date(2026, 12, 6): 1, date(2026, 12, 12): 1})  # she writes again
    p, _ = _period_of(tmp_path, days, date(2026, 12, 19))
    assert p.off == frozenset()
    assert p.off_by_rule == {"recorded": 0, "evidence": 0, "inferred": 0}
    assert p.days_subscribed == (p.end - p.start).days + 1
    # a daily writer's 35 silent days are still inferred from her rhythm alone
    daily = _daily(date(2026, 1, 1), date(2026, 10, 31))
    daily.update(_daily(date(2026, 12, 6), date(2026, 12, 18)))
    q, _ = _period_of(tmp_path, daily, date(2026, 12, 19))
    assert q.off_by_rule == {"recorded": 0, "evidence": 0, "inferred": 35}


@pytest.mark.asyncio
async def test_an_observed_start_still_bounds_the_recorded_rule(tmp_path):
    s = "2024-01-01"
    plan = [
        (date(2026, 11, 1), True, s),
        (date(2026, 11, 10), True, s),
        (date(2026, 11, 20), False, s),
        (date(2026, 12, 1), True, s),
    ]
    await _checks(tmp_path, _streak_client(s), plan)
    days = _daily(date(2026, 1, 1), date(2026, 11, 5))
    days.update(_daily(date(2026, 12, 1), date(2026, 12, 3)))
    p, si = _period_of(tmp_path, days, date(2026, 12, 3))
    gap = set(_daily(date(2026, 11, 11), date(2026, 11, 30)))
    assert p.off == frozenset(gap)
    assert p.off_by_rule == {"recorded": len(gap), "evidence": 0, "inferred": 0}
    # the observed start is no service start, but it still shows a break
    assert date(2026, 12, 1) not in si.known_starts
    assert date(2026, 12, 1) in si.decision_starts


@pytest.mark.asyncio
async def test_a_real_api_start_after_a_lapse_is_unmarked_and_feeds_evidence(tmp_path):
    plan = [
        (date(2026, 11, 1), True, "2024-01-01"),
        (date(2026, 11, 5), False, "2024-01-01"),
        (date(2026, 11, 20), True, "2026-11-18"),
    ]
    await _checks(tmp_path, _streak_client("2024-01-01"), plan)
    rows = load_subscriptions(tmp_path).streaks["34"]
    assert [r.get("start_observed", False) for r in rows] == [False, False]
    days = _daily(date(2026, 1, 1), date(2026, 11, 1))
    days[date(2026, 11, 20)] = 1
    p, si = _period_of(tmp_path, days, date(2026, 11, 20))
    assert date(2026, 11, 18) in si.known_starts
    # Nov 2-4 recorded (seen_to Nov 1 < d < Nov 18), the rest before Nov 18 too
    assert set(_daily(date(2026, 11, 2), date(2026, 11, 17))) <= p.off


@pytest.mark.asyncio
async def test_a_file_without_start_observed_reads_as_before(tmp_path):
    path = tmp_path / "memories" / "subscriptions.json"
    path.parent.mkdir(parents=True)
    row = {"start": "2026-12-06", "seen_from": "2026-12-06", "seen_to": "2026-12-19"}
    path.write_text(
        json.dumps({"groups": {"34": {"streaks": [row]}}}), encoding="utf-8"
    )
    assert load_subscriptions(tmp_path).streaks["34"] == [row]
    p, si = _period_of(
        tmp_path, _daily(date(2026, 1, 1), date(2026, 10, 31)), date(2026, 12, 19)
    )
    assert date(2026, 12, 6) in si.known_starts
    assert p.tail_off_by_rule["evidence"] == 35  # Nov 1 .. Dec 5, as before


@pytest.mark.asyncio
async def test_an_observed_start_still_shows_the_break_for_a_past_year(tmp_path):
    from datetime import datetime, timezone

    from backend.services.memories import index as mi
    from backend.services.memories import recap_inputs as ri
    from backend.services.memories.reach import Standing

    s = "2024-01-01"
    plan = [(date(2027, 1, 5), False, s), (date(2027, 1, 6), True, s)]
    await _checks(tmp_path, _streak_client(s), plan)
    summary = mi.MemberSummary("x", "x", ("r",), ("58",), ("34",), None, None, False)
    si = ri.streak_inputs(ri.load_subscriptions(tmp_path), summary)
    assert si.known_starts == (date(2024, 1, 1),)  # the archived earliest start
    assert si.decision_starts == (date(2024, 1, 1), date(2027, 1, 6))
    days = _daily(date(2026, 1, 1), date(2026, 12, 3))
    standing = Standing(None, date(2026, 12, 3), known_active=True)
    now = datetime(2027, 1, 20, 3, tzinfo=timezone.utc)
    p = ri.member_period(2026, now, days, si, standing=standing)
    assert p is not None and p.ended is True  # the break keeps the silence rule


# --- a damaged ``start_observed`` is never read as a reported start -----------------


def _write_flags(tmp_path, flags):
    """One group ``34`` whose streaks carry ``flags`` as ``start_observed`` (MISSING: absent)."""
    rows = []
    for i, flag in enumerate(flags):
        row = {
            "start": f"2026-0{i + 1}-01",
            "seen_from": f"2026-0{i + 1}-01",
            "seen_to": f"2026-0{i + 1}-10",
        }
        if flag is not MISSING:
            row["start_observed"] = flag
        rows.append(row)
    path = tmp_path / "memories" / "subscriptions.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"groups": {"34": {"streaks": rows}}}), encoding="utf-8")


MISSING = object()


@pytest.mark.parametrize(
    ("flag", "observed"),
    [
        (True, True),
        (False, False),
        (MISSING, False),
        ("yes", True),
        ("false", True),
        ("", True),
        (1, True),
        (0, True),
        (None, True),
        ([], True),
        ({}, True),
    ],
)
def test_start_observed_value_shapes(tmp_path, flag, observed):
    _write_flags(tmp_path, [flag])
    (row,) = load_subscriptions(tmp_path).streaks["34"]
    assert row.get("start_observed", False) is observed
    assert ("start_observed" in row) is observed  # False reads as absent


def test_a_damaged_start_is_never_evidence(tmp_path):
    from backend.services.memories import index as mi
    from backend.services.memories import recap_inputs as ri

    _write_flags(tmp_path, ["true"])
    summary = mi.MemberSummary("x", "x", ("r",), ("58",), ("34",), None, None, False)
    si = ri.streak_inputs(ri.load_subscriptions(tmp_path), summary)
    assert si.streaks[0].start_observed is True
    assert date(2026, 1, 1) not in si.known_starts


def test_damaged_start_observed_values_log_once_per_load(tmp_path):
    _write_flags(tmp_path, ["yes", 1, True, False, MISSING])
    with capture_logs() as logs:
        rows = load_subscriptions(tmp_path).streaks["34"]
    assert [r.get("start_observed", False) for r in rows] == [
        True,
        True,
        True,
        False,
        False,
    ]
    damaged = _events(logs, "subscription_start_observed_repaired")
    assert damaged == [
        {
            "event": "subscription_start_observed_repaired",
            "log_level": "warning",
            "group_id": "34",
            "reason": "not_a_boolean",
            "count": 2,
        }
    ]
    with capture_logs() as logs:
        _write_flags(tmp_path, [True, False, MISSING])
        load_subscriptions(tmp_path).streaks
    assert _events(logs, "subscription_start_observed_repaired") == []


# --- a re-subscription on the day the lapse was seen (0.5.1 H7) ----------------------


def test_a_sighting_on_the_inactive_seen_day_stores_an_observed_start():
    """``_sighting`` with ``inactive_seen`` = today and the API's start today
    (a check runs once per day, so only a hand-edited or merged file reaches
    it). The reported start is not after ``inactive_seen``, so the entry
    starts on the day itself, marked ``start_observed``: an entry never
    holds a day the app saw not active, and the inactive day is one. (A
    later sighting of a start on the inactive day:
    ``test_a_start_not_after_the_lapse_is_never_trusted``.)"""
    from backend.services.memories.subscriptions import _sighting

    streaks = [
        {"start": "2025-06-01", "seen_from": "2026-01-10", "seen_to": "2026-01-10"}
    ]
    assert _sighting(streaks, "2026-12-05", "2026-12-05", "2026-12-05", 34)
    assert streaks[-1] == {
        "start": "2026-12-05",
        "seen_from": "2026-12-05",
        "seen_to": "2026-12-05",
        "start_observed": True,
    }


def test_a_loaded_streak_row_is_what_its_type_says():
    """0.5.1 Y2: ``recap_inputs.Subscriptions.streaks`` carries
    ``subscriptions.StreakRow``: three ISO date strings and, only when the
    start is observed, ``start_observed: True``."""
    import typing

    from backend.services.memories import recap_inputs
    from backend.services.memories import subscriptions as subs_mod

    hints = typing.get_type_hints(subs_mod.StreakRow)
    assert hints == {
        "start": str,
        "seen_from": str,
        "seen_to": str,
        "start_observed": bool,
    }
    assert subs_mod.StreakRow.__required_keys__ == {"start", "seen_from", "seen_to"}
    field = typing.get_type_hints(recap_inputs.Subscriptions)["streaks"]
    assert field == dict[str, list[subs_mod.StreakRow]]
    assert subs_mod._valid_streak(
        {"start": "2025-03-10", "seen_from": "2025-03-10", "seen_to": "2025-04-01"}
    ) == {"start": "2025-03-10", "seen_from": "2025-03-10", "seen_to": "2025-04-01"}
    assert (
        subs_mod._valid_streak(
            {
                "start": "2025-03-10",
                "seen_from": "2025-03-10",
                "seen_to": "2025-04-01",
                "start_observed": True,
            }
        )["start_observed"]
        is True
    )


def test_a_failed_stat_of_the_file_is_logged_with_its_cause(tmp_path, monkeypatch):
    """``file_stat`` folds into the cache keys: a missing file is the quiet
    ``-``; any other ``OSError`` is ``-`` too and logs ``recap.stat_failed``
    (``error_type``), the line of every other stat of a cache key."""
    svc = tmp_path / "日向坂46"
    (svc / "memories").mkdir(parents=True)
    with capture_logs() as logs:
        assert subs_mod.file_stat(svc) == "-"  # not there: quiet
    assert not [e for e in logs if e["event"] == "recap.stat_failed"]
    (svc / "memories" / "subscriptions.json").write_text("{}", encoding="utf-8")
    real = Path.stat

    def locked(self, *args, **kwargs):
        if self.name == "subscriptions.json":
            raise PermissionError("invented")
        return real(self, *args, **kwargs)

    monkeypatch.setattr(Path, "stat", locked)
    with capture_logs() as logs:
        assert subs_mod.file_stat(svc) == "-"
    assert [
        (e["error_type"], e["log_level"])
        for e in logs
        if e["event"] == "recap.stat_failed"
    ] == [("PermissionError", "warning")]
