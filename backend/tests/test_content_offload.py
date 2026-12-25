"""SD-BE-API-01 — content.py blocking FS I/O must be off-loaded to a thread.

``GET /api/content/groups`` parses every member's messages.json and
``POST /api/content/unread_counts`` re-reads them per conversation. On a large
library that is many MB of json.load per request; done on the event loop it
freezes every other endpoint (media streaming, sync polls). These tests pin
that the blocking work of these two and of the client-path routes (settings
read, path checks, file reads, clipboard write) runs in worker threads, while
re-verifying the responses are unchanged.
"""

import asyncio
import json
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from backend.api import content
from backend.main import app

client = TestClient(app)


def _write_member(member_dir: Path, messages: list) -> None:
    member_dir.mkdir(parents=True, exist_ok=True)
    (member_dir / "messages.json").write_text(
        json.dumps(
            {
                "member": {"name": "Test"},
                "messages": messages,
                "total_messages": len(messages),
            }
        ),
        encoding="utf-8",
    )


def test_get_groups_offloads_to_thread(tmp_path):
    """The whole library scan + per-file json.load in /groups runs off-loop."""
    svc = tmp_path / "日向坂46" / "messages" / "34 空野 ひかり" / "58 空野 ひかり"
    _write_member(svc, [{"id": 1}, {"id": 2}])

    with patch("backend.api.content.get_output_dir", return_value=tmp_path):
        with patch(
            "backend.api.content.asyncio.to_thread",
            wraps=__import__("asyncio").to_thread,
        ) as mock_to_thread:
            resp = client.get("/api/content/groups")
    assert resp.status_code == 200
    assert mock_to_thread.called
    # Response still well-formed.
    body = resp.json()
    assert "groups" in body


def test_unread_counts_offloads_to_thread(tmp_path):
    """The per-conversation messages.json reads in /unread_counts run off-loop."""
    member = tmp_path / "日向坂46" / "member1"
    _write_member(member, [{"id": 100}, {"id": 200}])

    with patch("backend.api.content.get_output_dir", return_value=tmp_path):
        with patch(
            "backend.api.content.asyncio.to_thread",
            wraps=__import__("asyncio").to_thread,
        ) as mock_to_thread:
            resp = client.post(
                "/api/content/unread_counts", json={"日向坂46/member1": 100}
            )
    assert resp.status_code == 200
    assert mock_to_thread.called
    # Correctness preserved: ID 200 is the single unread message.
    assert resp.json()["日向坂46/member1"] == 1


def _on_event_loop() -> bool:
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return False
    return True


ROOM = "日向坂46/messages/34 空野 ひかり"
MEMBER = f"{ROOM}/58 空野 ひかり"
PICTURE = f"{MEMBER}/picture/1.jpg"


@pytest.mark.parametrize(
    "method,url,body",
    [
        ("GET", f"/api/content/media/{PICTURE}", None),
        ("GET", f"/api/content/avatar/{PICTURE}?w=64", None),
        ("GET", f"/api/content/download/{PICTURE}", None),
        ("GET", f"/api/content/messages_by_path?path={MEMBER}", None),
        ("GET", f"/api/content/group_messages/{ROOM}", None),
        ("GET", f"/api/content/profile_images?path={MEMBER}", None),
        (
            "POST",
            "/api/content/clipboard",
            {"media_url": f"/api/content/media/{PICTURE}"},
        ),
    ],
)
def test_client_path_routes_touch_the_disk_off_loop(
    tmp_path, monkeypatch, method, url, body
):
    """Settings read, path checks, ETag stats and the clipboard write (audit API-9)."""
    _write_member(tmp_path / MEMBER, [{"id": 1}])
    (tmp_path / MEMBER / "picture").mkdir()
    (tmp_path / PICTURE).write_bytes(b"\xff\xd8\xff\xe0")
    calls: list[tuple[str, bool]] = []

    def _recorded(name, real):
        def _call(*args, **kwargs):
            calls.append((name, _on_event_loop()))
            return real(*args, **kwargs)

        monkeypatch.setattr(content, name, _call)

    _recorded("get_output_dir", lambda: tmp_path)
    _recorded("resolve_service_path_or_http", content.resolve_service_path_or_http)
    _recorded("_etag", content._etag)
    _recorded("copy_file_to_clipboard", lambda path: None)
    monkeypatch.setattr(content, "is_windows", lambda: True)

    resp = client.request(method, url, json=body)

    assert resp.status_code == 200
    names = {name for name, _ in calls}
    assert {"get_output_dir", "resolve_service_path_or_http"} <= names
    if method == "POST":
        assert "copy_file_to_clipboard" in names
    assert [name for name, on_loop in calls if on_loop] == []


@pytest.mark.parametrize("folder_exists", [True, False])
@pytest.mark.parametrize(
    "method,url,body,empty",
    [
        ("GET", "/api/content/groups", None, []),
        ("POST", "/api/content/unread_counts", {MEMBER: 0}, {}),
    ],
)
def test_sidebar_polls_find_the_archive_folder_off_loop(
    tmp_path, monkeypatch, method, url, body, empty, folder_exists
):
    """The settings read and the folder check can wait on a sleeping drive too."""
    root = tmp_path / "archive"
    if folder_exists:
        _write_member(root / MEMBER, [{"id": 1}])
    calls: list[tuple[str, bool]] = []
    real_exists = Path.exists

    def _output_dir() -> Path:
        calls.append(("get_output_dir", _on_event_loop()))
        return root

    def _exists(self, *args, **kwargs):
        if self == root:
            calls.append(("exists", _on_event_loop()))
        return real_exists(self, *args, **kwargs)

    monkeypatch.setattr(content, "get_output_dir", _output_dir)
    monkeypatch.setattr(Path, "exists", _exists)

    resp = client.request(method, url, json=body)

    assert resp.status_code == 200
    if not folder_exists:
        assert resp.json() == empty
    elif method == "POST":
        assert resp.json() == {MEMBER: 1}
    else:
        assert [g["id"] for g in resp.json()["groups"]] == ["34"]
    assert {name for name, _ in calls} == {"get_output_dir", "exists"}
    assert [name for name, on_loop in calls if on_loop] == []


def test_clipboard_writes_do_not_interleave(tmp_path, monkeypatch):
    """In worker threads two copies could overlap; the route holds the lock while it writes."""
    (tmp_path / MEMBER / "picture").mkdir(parents=True)
    (tmp_path / PICTURE).write_bytes(b"\xff\xd8\xff\xe0")
    held: list[bool] = []
    monkeypatch.setattr(
        content,
        "copy_file_to_clipboard",
        lambda path: held.append(content._clipboard_lock.locked()),
    )
    monkeypatch.setattr(content, "get_output_dir", lambda: tmp_path)
    monkeypatch.setattr(content, "is_windows", lambda: True)

    resp = client.post(
        "/api/content/clipboard",
        json={"media_url": f"/api/content/media/{PICTURE}"},
    )

    assert resp.status_code == 200
    assert held == [True]
    assert not content._clipboard_lock.locked()
