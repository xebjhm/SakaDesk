"""The first-sync marker and the status of a service."""

import json
from pathlib import Path

import pytest
from structlog.testing import capture_logs

from backend.services import first_sync
from backend.services.first_sync import (
    left_out_rooms,
    record_run,
    service_status,
    stamp_existing,
)
from backend.services.service_utils import get_service_display_name

SERVICE = "hinatazaka46"
T1 = "2027-01-02T00:00:00+00:00"
T2 = "2027-02-01T00:00:00+00:00"


def _write(root: Path, service: str, name: str, content: object) -> Path:
    """Put ``content`` (a str is written as it is) in the service's folder."""
    folder = root / get_service_display_name(service)
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / name
    text = (
        content if isinstance(content, str) else json.dumps(content, ensure_ascii=False)
    )
    path.write_text(text, encoding="utf-8")
    return path


def _read(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def test_status_of_each_state(tmp_path):
    assert service_status(tmp_path, SERVICE, root_seen=None) == "pending"

    _write(tmp_path, SERVICE, "sync_metadata.json", {"groups": {}})
    assert service_status(tmp_path, SERVICE, root_seen=None) == "pending"

    _write(tmp_path, SERVICE, "sync_metadata.json", {"first_sync_completed_at": T1})
    assert service_status(tmp_path, SERVICE, root_seen=str(tmp_path)) == "complete"

    missing = tmp_path / "外付け"
    assert service_status(missing, SERVICE, root_seen=str(missing)) == "folder_missing"
    # A fresh install: the default folder has not been made yet.
    assert service_status(missing, SERVICE, root_seen=None) == "pending"


def test_metadata_that_is_not_a_json_object_is_unknown(tmp_path):
    for content in ("{", "[1]"):
        _write(tmp_path, SERVICE, "sync_metadata.json", content)
        with capture_logs() as logs:
            assert service_status(tmp_path, SERVICE, root_seen=None) == "unknown"
        assert [e["event"] for e in logs] == ["first_sync_metadata_unreadable"]
        assert logs[0]["service"] == SERVICE


def test_left_out_rooms_reads_the_count(tmp_path):
    assert left_out_rooms(tmp_path, SERVICE) == 0
    _write(tmp_path, SERVICE, "sync_metadata.json", {"first_sync_left_out_rooms": 2})
    assert left_out_rooms(tmp_path, SERVICE) == 2
    _write(tmp_path, SERVICE, "sync_metadata.json", "{")
    assert left_out_rooms(tmp_path, SERVICE) == 0


def test_clean_run_sets_the_marker_once():
    meta: dict = {}
    assert record_run(meta, set(), T1) is True
    assert meta["first_sync_completed_at"] == T1
    assert record_run(meta, set(), T2) is True
    assert meta["first_sync_completed_at"] == T1


def test_same_rooms_failing_twice_opens_with_a_count():
    meta: dict = {}
    assert record_run(meta, {9, 5}, T1) is False
    assert meta["first_sync_left_out"] == {"gids": [5, 9], "runs": 1}
    with capture_logs() as logs:
        assert record_run(meta, {9}, T2, service=SERVICE) is True  # no new failure
    assert meta["first_sync_completed_at"] == T2
    assert meta["first_sync_left_out_rooms"] == 1
    assert "first_sync_left_out" not in meta
    assert [(e["event"], e["service"]) for e in logs] == [
        ("first_sync_left_out_run", SERVICE),
        ("first_sync_marked", SERVICE),
    ]


def test_a_new_failing_room_starts_the_count_again():
    meta: dict = {}
    record_run(meta, {5}, T1)
    assert record_run(meta, {5, 9}, T2) is False
    assert meta["first_sync_left_out"] == {"gids": [5, 9], "runs": 1}
    assert "first_sync_completed_at" not in meta


def test_a_clean_run_forgets_the_rooms_left_out():
    meta: dict = {}
    record_run(meta, {5}, T1)
    assert record_run(meta, set(), T2) is True
    assert meta == {"first_sync_completed_at": T2}


@pytest.mark.parametrize("later", [{5}, {5, 9, 11}])
def test_a_marked_service_counts_the_latest_run(later):
    meta: dict = {}
    record_run(meta, {5, 9}, T1)
    record_run(meta, {5, 9}, T1)
    assert meta["first_sync_left_out_rooms"] == 2
    with capture_logs() as logs:
        assert record_run(meta, later, T2, service=SERVICE) is True
    assert meta["first_sync_left_out_rooms"] == len(later)
    assert meta["first_sync_completed_at"] == T1
    assert [(e["event"], e["service"], e["rooms"]) for e in logs] == [
        ("first_sync_left_out_after_marked", SERVICE, len(later))
    ]


def test_a_clean_run_after_opening_with_rooms_left_out_clears_the_count(tmp_path):
    meta: dict = {}
    record_run(meta, {5}, T1)
    assert record_run(meta, {5}, T1) is True  # the same room fails every run
    _write(tmp_path, SERVICE, "sync_metadata.json", meta)
    assert left_out_rooms(tmp_path, SERVICE) == 1

    assert record_run(meta, set(), T2) is True
    _write(tmp_path, SERVICE, "sync_metadata.json", meta)
    assert left_out_rooms(tmp_path, SERVICE) == 0
    assert meta == {"first_sync_completed_at": T1}


@pytest.mark.parametrize("marker", ["", 5])
def test_a_marker_that_is_not_a_time_is_pending(tmp_path, marker):
    _write(tmp_path, SERVICE, "sync_metadata.json", {"first_sync_completed_at": marker})
    assert service_status(tmp_path, SERVICE, root_seen=None) == "pending"


@pytest.mark.parametrize(
    "previous",
    ["x", [5], {"gids": 5, "runs": 1}, {"gids": [5], "runs": "1"}],
)
def test_a_wrong_shaped_left_out_record_starts_the_count_again(previous):
    meta: dict = {"first_sync_left_out": previous}
    assert record_run(meta, {5}, T1) is False
    assert meta["first_sync_left_out"] == {"gids": [5], "runs": 1}


@pytest.mark.parametrize("count", ["2", True, -1, 2.5])
def test_a_count_that_is_not_a_positive_int_is_zero(tmp_path, count):
    _write(
        tmp_path, SERVICE, "sync_metadata.json", {"first_sync_left_out_rooms": count}
    )
    assert left_out_rooms(tmp_path, SERVICE) == 0


def test_a_service_folder_that_is_a_file_has_not_synced(tmp_path):
    folder = tmp_path / get_service_display_name(SERVICE)
    folder.write_text("x", encoding="utf-8")
    assert service_status(tmp_path, SERVICE, root_seen=None) == "pending"
    assert left_out_rooms(tmp_path, SERVICE) == 0
    assert stamp_existing(tmp_path, T2) == ([], [])


def test_existing_install_is_stamped_from_any_old_signal(tmp_path):
    a = _write(
        tmp_path,
        "hinatazaka46",
        "sync_metadata.json",
        {"last_sync": T1, "groups": {"1_2": {"member_name": "花子🌸"}}},
    )
    b = _write(tmp_path, "nogizaka46", "sync_metadata.json", {"last_partial_sync": T1})
    _write(
        tmp_path,
        "sakurazaka46",
        "sync_state.json",
        {"room_7": {"history_scanned_at": "2027-01-01T00:00:00Z"}},
    )
    d = _write(
        tmp_path, "yodel", "sync_metadata.json", {"groups": {}, "last_sync": None}
    )
    d_state = _write(
        tmp_path, "yodel", "sync_state.json", {"room_7": {}, "7_8": {"last_id": 3}}
    )
    before = d.read_bytes(), d_state.read_bytes()

    stamped, skipped = stamp_existing(tmp_path, T2)
    assert sorted(stamped) == ["hinatazaka46", "nogizaka46", "sakurazaka46"]
    assert skipped == []

    assert _read(a) == {
        "last_sync": T1,
        "groups": {"1_2": {"member_name": "花子🌸"}},
        "first_sync_completed_at": T2,
    }
    assert _read(b) == {"last_partial_sync": T1, "first_sync_completed_at": T2}
    c = tmp_path / get_service_display_name("sakurazaka46") / "sync_metadata.json"
    assert _read(c) == {"groups": {}, "first_sync_completed_at": T2}
    assert (d.read_bytes(), d_state.read_bytes()) == before


def test_stamping_skips_unreadable_files(tmp_path):
    broken = _write(tmp_path, "hinatazaka46", "sync_metadata.json", "{")
    _write(
        tmp_path,
        "hinatazaka46",
        "sync_state.json",
        {"room_7": {"history_scanned_at": "2027-01-01T00:00:00Z"}},
    )
    _write(tmp_path, "nogizaka46", "sync_state.json", "{")

    with capture_logs() as logs:
        assert stamp_existing(tmp_path, T2) == ([], ["hinatazaka46", "nogizaka46"])

    assert broken.read_text(encoding="utf-8") == "{"
    assert [
        e["service"] for e in logs if e["event"] == "first_sync_metadata_unreadable"
    ] == ["hinatazaka46", "nogizaka46"]
    (summary,) = [e for e in logs if e["event"] == "first_sync_existing_stamped"]
    assert summary["services"] == 0


def test_stamping_twice_keeps_the_first_time(tmp_path):
    path = _write(tmp_path, SERVICE, "sync_metadata.json", {"last_sync": T1})
    assert stamp_existing(tmp_path, T1) == ([SERVICE], [])
    assert stamp_existing(tmp_path, T2) == ([], [])
    assert _read(path)["first_sync_completed_at"] == T1


def test_a_locked_metadata_file_is_skipped(tmp_path, monkeypatch):
    locked = _write(tmp_path, SERVICE, "sync_metadata.json", {"last_sync": T1})
    real_read_text = Path.read_text

    def read_text(self, *args, **kwargs):
        if self == locked:
            raise PermissionError("locked")
        return real_read_text(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", read_text)
    assert stamp_existing(tmp_path, T2) == ([], [SERVICE])


def test_a_failed_write_is_skipped(tmp_path, monkeypatch):
    path = _write(tmp_path, SERVICE, "sync_metadata.json", {"last_sync": T1})

    def fail(*args, **kwargs):
        raise OSError("disk")

    monkeypatch.setattr(first_sync, "atomic_write_json", fail)
    with capture_logs() as logs:
        assert stamp_existing(tmp_path, T2) == ([], [SERVICE])
    assert _read(path) == {"last_sync": T1}
    (event,) = [e for e in logs if e["event"] == "first_sync_stamp_failed"]
    assert (event["service"], event["error_type"]) == (SERVICE, "OSError")


def test_a_marked_service_keeps_no_left_out_record():
    meta: dict = {
        "first_sync_completed_at": T1,
        "first_sync_left_out": {"gids": [5], "runs": 1},
    }
    assert record_run(meta, {9}, T2) is True
    assert meta == {"first_sync_completed_at": T1, "first_sync_left_out_rooms": 1}


def test_stamping_turns_the_left_out_record_into_a_count(tmp_path):
    path = _write(
        tmp_path,
        SERVICE,
        "sync_metadata.json",
        {"last_partial_sync": T1, "first_sync_left_out": {"gids": [5, 9], "runs": 1}},
    )
    assert stamp_existing(tmp_path, T2) == ([SERVICE], [])
    assert _read(path) == {
        "last_partial_sync": T1,
        "first_sync_completed_at": T2,
        "first_sync_left_out_rooms": 2,
    }
