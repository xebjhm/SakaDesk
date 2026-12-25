"""What the content routes answer and log when an archive file cannot be read.

A group room with an unreadable member file is marked incomplete and carries no
ETag (audit 2026-12-25, API-3); the log lines hold ids and the error type, never
a path, a folder name or the error text (API-6).
"""

from __future__ import annotations

from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

from backend.main import app
from backend.tests.read_path_fixture import HINATA_GROUP, HINATA_SINGLE, build_archive

client = TestClient(app)

GROUP_URL = f"/api/content/group_messages/{HINATA_GROUP}?limit=0"
MEMBER_A = f"{HINATA_GROUP}/1 メンバーA"


@pytest.fixture
def archive(tmp_path: Path):
    root = build_archive(tmp_path / "ユーザー名")
    with patch("backend.api.content.get_output_dir", return_value=root):
        yield root


def _locked(target: Path):
    """``content.open`` that fails for ``target`` as a file held by another program."""

    def _open(file, *args, **kwargs):
        if Path(file) == target:
            raise PermissionError(13, "Permission denied", str(file))
        return open(file, *args, **kwargs)

    return patch("backend.api.content.open", _open, create=True)


# --- API-3 -------------------------------------------------------------------


def test_group_room_with_a_locked_member_file_is_incomplete_without_etag(archive):
    with _locked((archive / MEMBER_A / "messages.json").resolve()):
        partial = client.get(GROUP_URL)
    assert partial.status_code == 200
    body = partial.json()
    assert [m["id"] for m in body["messages"]] == [202, 203]
    assert body["incomplete"] is True
    assert "etag" not in partial.headers
    assert partial.headers["cache-control"] == "no-store"

    # The file is free again and was never changed: the full room comes back.
    full = client.get(GROUP_URL)
    assert [m["id"] for m in full.json()["messages"]] == [202, 201, 203]
    assert "incomplete" not in full.json()
    assert full.headers["etag"]


def test_a_complete_copy_is_still_not_modified_while_a_member_file_is_locked(archive):
    etag = client.get(GROUP_URL).headers["etag"]
    with _locked((archive / MEMBER_A / "messages.json").resolve()):
        res = client.get(GROUP_URL, headers={"If-None-Match": etag})
    assert res.status_code == 304


# --- API-6 -------------------------------------------------------------------


def _entry(logs: list, event: str) -> dict:
    [entry] = [e for e in logs if e["event"] == event]
    return dict(entry)


def _assert_no_names(logs: list, root: Path) -> None:
    text = repr(logs)
    for secret in (str(root), "ユーザー名", "メンバーA", "空野 ひかり", "Expecting"):
        assert secret not in text
    assert all("error" not in e for e in logs)


def test_group_room_read_failure_logs_ids_only(archive):
    with (
        _locked((archive / MEMBER_A / "messages.json").resolve()),
        capture_logs() as logs,
    ):
        client.get(GROUP_URL)
    assert _entry(logs, "group_member_unreadable") == {
        "event": "group_member_unreadable",
        "service": "hinatazaka46",
        "group_id": "43",
        "member_id": "1",
        "error_type": "PermissionError",
        "log_level": "warning",
    }
    _assert_no_names(logs, archive)


def test_member_room_read_failure_logs_ids_only(archive):
    with (
        _locked((archive / HINATA_SINGLE / "messages.json").resolve()),
        capture_logs() as logs,
    ):
        res = client.get(
            "/api/content/messages_by_path", params={"path": HINATA_SINGLE}
        )
    assert res.status_code == 500
    assert _entry(logs, "member_messages_unreadable") == {
        "event": "member_messages_unreadable",
        "service": "hinatazaka46",
        "group_id": "34",
        "member_id": "58",
        "error_type": "PermissionError",
        "log_level": "error",
    }
    _assert_no_names(logs, archive)


def test_missing_member_room_logs_ids_only(archive):
    (archive / HINATA_SINGLE / "messages.json").unlink()
    with capture_logs() as logs:
        res = client.get(
            "/api/content/messages_by_path", params={"path": HINATA_SINGLE}
        )
    assert res.status_code == 404
    entry = _entry(logs, "member_messages_missing")
    assert (entry["group_id"], entry["member_id"]) == ("34", "58")
    _assert_no_names(logs, archive)


def test_groups_read_failures_log_ids_only(archive):
    (archive / MEMBER_A / "messages.json").write_text("{bad", encoding="utf-8")
    (archive / "日向坂46" / "sync_metadata.json").write_text("{bad", encoding="utf-8")
    with capture_logs() as logs:
        assert client.get("/api/content/groups?service=hinatazaka46").status_code == 200
    entry = _entry(logs, "groups_member_unreadable")
    assert (entry["service"], entry["group_id"], entry["member_id"]) == (
        "hinatazaka46",
        "43",
        "1",
    )
    assert entry["error_type"]
    assert _entry(logs, "sync_metadata_unreadable")["error_type"] == "JSONDecodeError"
    _assert_no_names(logs, archive)


def test_missing_output_dir_is_logged_without_its_path(tmp_path):
    gone = tmp_path / "ユーザー名" / "gone"
    with (
        patch("backend.api.content.get_output_dir", return_value=gone),
        capture_logs() as logs,
    ):
        assert client.get("/api/content/groups").json() == []
    assert _entry(logs, "output_dir_missing")["route"] == "groups"
    _assert_no_names(logs, gone)


def test_unread_count_failures_log_ids_only(archive):
    for member in (MEMBER_A, HINATA_SINGLE):
        (archive / member / "messages.json").write_text("{bad", encoding="utf-8")
    with capture_logs() as logs:
        res = client.post(
            "/api/content/unread_counts", json={HINATA_GROUP: 0, HINATA_SINGLE: 0}
        )
    assert res.json() == {HINATA_GROUP: 2, HINATA_SINGLE: 0}
    in_group = _entry(logs, "unread_member_unreadable")
    assert (in_group["group_id"], in_group["member_id"]) == ("43", "1")
    single = _entry(logs, "unread_count_failed")
    assert (single["group_id"], single["member_id"]) == ("34", "58")
    _assert_no_names(logs, archive)


def test_param_routes_log_ids_only_when_a_file_is_unreadable(archive):
    room = (archive / HINATA_GROUP).resolve()
    msg_file = room / "1 メンバーA" / "messages.json"
    params = {"service": "hinatazaka46", "talk_room_id": 43}
    with (
        patch("backend.api.content.resolve_messages_file", return_value=msg_file),
        patch("backend.api.content.resolve_talk_room_path", return_value=room),
        _locked(msg_file),
        capture_logs() as logs,
    ):
        single = client.get("/api/content/messages", params={**params, "member_id": 1})
        merged = client.get("/api/content/talk_room_messages", params=params)
    assert (single.status_code, merged.status_code) == (500, 200)
    for event in ("messages_unreadable", "talk_room_member_unreadable"):
        entry = _entry(logs, event)
        assert (entry["service"], entry["talk_room_id"], str(entry["member_id"])) == (
            "hinatazaka46",
            43,
            "1",
        )
        assert entry["error_type"] == "PermissionError"
    _assert_no_names(logs, archive)


def test_clipboard_failure_logs_the_error_type_only(archive):
    picture = archive / HINATA_SINGLE / "picture" / "1.jpg"
    picture.parent.mkdir()
    picture.write_bytes(b"\xff\xd8\xff\xe0")
    with (
        patch("backend.api.content.is_windows", return_value=True),
        patch(
            "backend.api.content.copy_file_to_clipboard",
            side_effect=RuntimeError(f"failed: {picture}"),
        ),
        capture_logs() as logs,
    ):
        res = client.post(
            "/api/content/clipboard",
            json={"media_url": f"/api/content/media/{HINATA_SINGLE}/picture/1.jpg"},
        )
    assert res.status_code == 500
    assert _entry(logs, "clipboard_copy_failed")["error_type"] == "RuntimeError"
    _assert_no_names(logs, archive)
