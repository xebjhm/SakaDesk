"""A listed room that goes out of reach after the listing is a failed read.

The archive leaves (a drive asleep, a room's ``messages.json`` gone) after a
scan's listing and key, or after a view's hashes, and before the room reads.
The short answer must not be stored under the key of the full listing: the
recap scans and the member recap answer 503, a member view is served and not
stored, and once the folder is back the next call builds the full answer.
Members and texts are made up (the recap tests' archive).
"""

from __future__ import annotations

import contextlib
import json
import sqlite3
from collections import OrderedDict
from pathlib import Path
from unittest.mock import patch

import pytest
import time_machine
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

from backend.main import app
from backend.services import app_state
from backend.services.memories import facts as mf
from backend.services.memories import index as mi
from backend.services.memories import recap
from backend.tests.test_memories_recap import (
    FINAL,
    HIKARI,
    MIZUKI,
    SERVICE,
    SVC_NAME,
    full_rows,
    write_room,
    write_subs,
)

client = TestClient(app)
P = f"/api/memories/{SERVICE}"
MEMBER = f"{SVC_NAME}/messages/{HIKARI[0]}/{HIKARI[1]}"


@pytest.fixture
def svc(tmp_path, monkeypatch):
    mi.set_db_path(tmp_path / "idx.db")
    app_state.set_db_path(tmp_path / "app.db")
    app_state.init_db()
    monkeypatch.setattr(recap, "_scan_cache", OrderedDict())
    monkeypatch.setattr(recap, "_PICKER_CACHE", OrderedDict())
    s = tmp_path / "out" / SVC_NAME
    s.mkdir(parents=True)
    write_room(s, HIKARI, full_rows())
    write_room(s, MIZUKI, full_rows(MIZUKI))
    write_subs(s, {"34": "2024-07-24", "66": "2024-07-24"})
    with patch("backend.api.memories.get_output_dir", return_value=s.parent):
        yield s


class Away:
    """Take the archive out of reach once, when armed, and bring it back.

    ``mode`` ``folder`` moves the service's ``messages`` folder away,
    ``file`` one room's ``messages.json`` (Hikari's).
    """

    def __init__(self, s: Path, mode: str) -> None:
        if mode == "folder":
            self.here = s / "messages"
        else:
            self.here = s / "messages" / HIKARI[0] / HIKARI[1] / "messages.json"
        self.away = self.here.with_name(self.here.name + ".away")
        self.armed = False

    def leave(self) -> None:
        if self.armed and self.here.exists():
            self.here.rename(self.away)
            self.armed = False

    def come_back(self) -> None:
        if self.away.exists():
            self.away.rename(self.here)


def get(path: str, **params):
    with time_machine.travel(FINAL, tick=False):
        return client.get(P + path, params=params)


def events(logs, name):
    return [e for e in logs if e["event"] == name]


@contextlib.contextmanager
def leaving_after(target, name: str, away: Away):
    """``target.name`` answers, then the archive leaves (when armed)."""
    real = getattr(target, name)

    async def then_away(*a, **kw):
        out = await real(*a, **kw)
        away.leave()
        return out

    with patch.object(target, name, then_away):
        yield


SCANS = [
    ("/recap/years", "recap.years", "years"),
    ("/recap/2026/members", "recap.overview_cache", "members"),
]


@pytest.mark.parametrize("mode", ["folder", "file"])
@pytest.mark.parametrize(("path", "crumb", "op"), SCANS, ids=["years", "overview"])
def test_a_scan_whose_rooms_leave_after_its_key_is_503_and_not_stored(
    svc, mode, path, crumb, op
):
    away = Away(svc, mode)
    with leaving_after(recap, "_scan_key", away):
        away.armed = True
        with capture_logs() as logs:
            r = get(path)
        assert (r.status_code, r.json()) == (503, {"detail": "recap_unreadable"})
        assert [e["outcome"] for e in events(logs, crumb)] == ["uncacheable"]
        rejects = events(logs, "memories.api.reject")
        assert [(e["reason"], e["op"]) for e in rejects] == [("read_incomplete", op)]
        incomplete = events(logs, "recap.read_incomplete")
        assert {e["reason"] for e in incomplete} == {mf.ROOM_OUT_OF_REACH}
        assert not recap._scan_cache
        away.come_back()
        with capture_logs() as logs:
            r = get(path)
    assert r.status_code == 200
    assert [e["outcome"] for e in events(logs, crumb)] == ["miss"]
    if op == "years":
        assert r.json() == {"years": [2026]}
    else:
        assert len(r.json()["members"]) == 2


def view_rows(s: Path, view: str) -> int:
    with contextlib.closing(sqlite3.connect(mi._path())) as c:
        return c.execute(
            "SELECT COUNT(*) FROM memories_view_cache WHERE service_dir=? AND view=?",
            (str(s), view),
        ).fetchone()[0]


VIEWS = [
    ("/memoir/timeline", "timeline_months", "months"),
    ("/calendar/months", "calendar_months", "months"),
    ("/favorites", "favorites", "total"),
]


@pytest.mark.parametrize(("path", "view", "field"), VIEWS, ids=[v[1] for v in VIEWS])
def test_a_member_view_whose_room_leaves_after_its_hashes_is_not_stored(
    svc, path, view, field
):
    away = Away(svc, "folder")
    with leaving_after(mi, "data_hashes", away):
        away.armed = True
        with capture_logs() as logs:
            r = get(path, member=MEMBER)
        assert r.status_code == 200
        lines = [e for e in events(logs, "memories_view_cache") if e["view"] == view]
        assert [(e["outcome"], e.get("reason")) for e in lines] == [
            ("transient", mf.ROOM_OUT_OF_REACH)
        ]
        assert view_rows(svc, view) == 0
        away.come_back()
        with capture_logs() as logs:
            r = get(path, member=MEMBER)
    assert r.status_code == 200
    lines = [e for e in events(logs, "memories_view_cache") if e["view"] == view]
    assert [e["outcome"] for e in lines] == ["miss"]
    assert view_rows(svc, view) == 1
    assert r.json()[field]


def recap_rows() -> int:
    with contextlib.closing(sqlite3.connect(mi._path())) as c:
        made = c.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='recap_cache'"
        ).fetchone()
        if made is None:
            return 0
        return c.execute("SELECT COUNT(*) FROM recap_cache").fetchone()[0]


@pytest.mark.parametrize(
    ("path", "op", "crumb"),
    [
        ("/recap/2026", "recap", "recap.cache"),
        ("/recap/2026/sentences", "picker", "recap.picker_cache"),
    ],
    ids=["recap", "picker"],
)
def test_a_member_recap_whose_room_is_out_of_reach_is_503_and_not_stored(
    svc, path, op, crumb
):
    away = Away(svc, "folder")
    real = mf.get_person_facts

    async def away_first(*a, **kw):
        away.leave()
        return await real(*a, **kw)

    with patch.object(mf, "get_person_facts", away_first):
        away.armed = True
        with capture_logs() as logs:
            r = get(path, member=MEMBER)
        assert (r.status_code, r.json()) == (503, {"detail": "recap_unreadable"})
        rejects = events(logs, "memories.api.reject")
        assert [(e["reason"], e["op"]) for e in rejects] == [(mf.ROOM_OUT_OF_REACH, op)]
        assert [e["outcome"] for e in events(logs, crumb)] == ["miss"]
        assert not events(logs, "recap.built")
        assert recap_rows() == 0 and not recap._PICKER_CACHE
        away.come_back()
        r = get(path, member=MEMBER)
    assert r.status_code == 200
    if op == "recap":
        assert r.json()["tier"] == "full" and r.json()["poster"] is not None
        assert recap_rows() == 1
    else:
        assert r.json()["total"] > 0 and len(recap._PICKER_CACHE) == 1


def test_the_stored_index_payload_does_not_carry_the_runtime_mark():
    marked = mi.MemberIndex(member_dir="messages/1 x/2 x", out_of_reach=True)
    plain = mi.MemberIndex(member_dir="messages/1 x/2 x")
    assert marked.to_json() == plain.to_json()
    assert "out_of_reach" not in json.loads(marked.to_json())
    assert mi.MemberIndex.from_json(marked.to_json()).out_of_reach is False


@pytest.mark.parametrize("mode", ["folder", "file"])
def test_a_timeline_month_whose_room_leaves_after_its_hashes_is_503(svc, mode):
    """A month of a room out of reach cannot be read just now: 503, not 404."""
    away = Away(svc, mode)
    with leaving_after(mi, "data_hashes", away):
        away.armed = True
        with capture_logs() as logs:
            r = get("/memoir/timeline/2026-06", member=MEMBER)
        assert (r.status_code, r.json()) == (503, {"detail": "month_unreadable"})
        skips = [e["reason"] for e in events(logs, "memories_skip")]
        assert skips == [mf.ROOM_OUT_OF_REACH]
        rejects = events(logs, "memories.api.reject")
        assert [(e["reason"], e["op"]) for e in rejects] == [
            (mf.ROOM_OUT_OF_REACH, "timeline_month")
        ]
        assert view_rows(svc, "timeline_month") == 0
        away.come_back()
        r = get("/memoir/timeline/2026-06", member=MEMBER)
    assert r.status_code == 200 and r.json()["month"] == "2026-06"
    assert view_rows(svc, "timeline_month") == 1


def test_a_timeline_month_without_messages_is_still_404(svc):
    with capture_logs() as logs:
        r = get("/memoir/timeline/2030-01", member=MEMBER)
    assert (r.status_code, r.json()) == (404, {"detail": "Month not found"})
    assert [e["reason"] for e in events(logs, "memories_skip")] == [
        "month_out_of_range"
    ]
