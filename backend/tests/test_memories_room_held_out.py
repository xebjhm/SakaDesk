"""One room that stays unreadable is held out of its group's recap lists.

A listed room out of reach on ``index.HOLD_OUT_READS`` reads in a row over at
least ``index.HOLD_OUT_SPAN_S`` is held out: the years shelf and the members
list are served without her (never stored) while every other room was read.
Her own pages and every total over the group keep answering 503. One read
that reaches her file ends the hold at once.
"""

from __future__ import annotations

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
from backend.tests.test_memories_recap import (
    FINAL,
    HIKARI,
    SERVICE,
    SHIZUKU,
    SVC_NAME,
    full_rows,
    write_room,
    write_subs,
)

client = TestClient(app)
URL = f"/api/memories/{SERVICE}"
SHIZUKU_PATH = f"{SVC_NAME}/messages/{SHIZUKU[0]}/{SHIZUKU[1]}"


class Clock:
    """The hold's monotonic clock, moved by hand."""

    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def clock(monkeypatch):
    c = Clock()
    monkeypatch.setattr(mi, "_hold_clock", c)
    return c


@pytest.fixture
def out(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    app_state.set_db_path(tmp_path / "app.db")
    app_state.init_db()
    svc = tmp_path / "out" / SVC_NAME
    svc.mkdir(parents=True)
    write_room(svc, HIKARI, full_rows())
    write_room(svc, SHIZUKU, full_rows(SHIZUKU))
    write_subs(svc, {"34": "2024-07-24", "40": "2024-07-24"})
    with patch("backend.api.memories.get_output_dir", return_value=svc.parent):
        yield svc.parent


@pytest.fixture
def unreadable(monkeypatch):
    """Her ``messages.json`` can be stat'ed and not read; ``heal()`` undoes it."""
    real = mi._load_msgs

    def load(path: Path):
        if path.parent.name == SHIZUKU[1]:
            raise PermissionError(13, "denied")
        return real(path)

    monkeypatch.setattr(mi, "_load_msgs", load)

    class Fault:
        @staticmethod
        def heal() -> None:
            monkeypatch.setattr(mi, "_load_msgs", real)

        @staticmethod
        def again() -> None:
            monkeypatch.setattr(mi, "_load_msgs", load)

    return Fault


def get(path, **params):
    with time_machine.travel(FINAL, tick=False):
        return client.get(f"{URL}{path}", params=params)


def test_the_bound_is_three_reads_over_thirty_seconds():
    assert (mi.HOLD_OUT_READS, mi.HOLD_OUT_SPAN_S) == (3, 30.0)


def test_a_room_is_held_after_three_reads_spanning_thirty_seconds(clock):
    key = ("svc", "messages/1 x/2 x")
    assert mi._note_unreached(key) is False  # t=0
    clock.now += 29.0
    assert mi._note_unreached(key) is False  # 2 reads
    assert mi._note_unreached(key) is False  # 3 reads within 29 s
    clock.now += 1.0
    assert mi._note_unreached(key) is True  # 4 reads, 30 s
    mi._note_reached(key)
    assert mi._note_unreached(key) is False  # one read that reached ends it


def test_exactly_three_reads_spanning_thirty_seconds_hold_the_room(clock):
    """The third read is the one that holds: three, not four."""
    key = ("svc", "messages/1 x/2 x")
    assert mi._note_unreached(key) is False  # t=0, 1 read
    clock.now += 30.0
    assert mi._note_unreached(key) is False  # t=30, 2 reads
    assert mi._note_unreached(key) is True  # t=30, 3 reads


def test_two_reads_however_far_apart_hold_nothing(clock):
    key = ("svc", "messages/1 x/2 x")
    mi._note_unreached(key)
    clock.now += 3600.0
    assert mi._note_unreached(key) is False


def _until_held(clock) -> None:
    """Visits of the years shelf until her room is held out."""
    assert get("/recap/years").status_code == 503
    clock.now += mi.HOLD_OUT_SPAN_S
    assert get("/recap/years").status_code == 200


def test_group_lists_are_served_without_a_held_room(out, clock, unreadable):
    with capture_logs() as logs:
        first = get("/recap/years")
    assert (first.status_code, first.json()) == (503, {"detail": "recap_unreadable"})
    clock.now += 10.0
    assert get("/recap/years").status_code == 503  # not long enough yet
    clock.now += mi.HOLD_OUT_SPAN_S
    with capture_logs() as logs:
        years = get("/recap/years")
        members = get("/recap/2026/members")
    assert (years.status_code, years.json()) == (200, {"years": [2026]})
    assert members.status_code == 200
    paths = [m["member_path"] for m in members.json()["members"]]
    assert paths == [f"{SVC_NAME}/messages/{HIKARI[0]}/{HIKARI[1]}"]
    served = [e for e in logs if e["event"] == "memories.api.served_unstored"]
    assert [(e["reason"], e["op"], e["log_level"]) for e in served] == [
        ("room_held_out", "years", "info"),
        ("room_held_out", "members", "info"),
    ]
    assert all(isinstance(e["rooms"], int) and e["rooms"] >= 1 for e in served)
    # never stored: each visit builds again
    outcomes = [e["outcome"] for e in logs if e["event"] == "recap.years"]
    assert outcomes == ["uncacheable"]
    with capture_logs() as logs:
        assert get("/recap/years").status_code == 200
    assert [e["outcome"] for e in logs if e["event"] == "recap.years"] == [
        "uncacheable"
    ]


def test_her_pages_and_group_totals_keep_answering_503(out, clock, unreadable):
    _until_held(clock)
    personal = get("/recap/2026/personal")
    assert (personal.status_code, personal.json()) == (
        503,
        {"detail": "recap_unreadable"},
    )
    mine = get("/recap/2026", member=SHIZUKU_PATH)
    assert (mine.status_code, mine.json()) == (503, {"detail": "recap_unreadable"})


def test_one_read_of_her_room_ends_the_hold(out, clock, unreadable):
    _until_held(clock)
    unreadable.heal()
    mine = get("/recap/2026", member=SHIZUKU_PATH)
    assert mine.status_code == 200
    assert not mi._unreached
    unreadable.again()  # out of reach again: the count starts over
    with patch.object(mi, "_cache_get", lambda *a, **kw: None):
        assert get("/recap/years").status_code == 503


def test_a_second_room_out_of_reach_that_is_not_held_keeps_the_lists_at_503(
    out, clock, unreadable, monkeypatch
):
    _until_held(clock)
    real = mi._load_msgs

    def hikari_too(path: Path):
        if path.parent.name == HIKARI[1]:
            raise PermissionError(13, "denied")
        return real(path)

    monkeypatch.setattr(mi, "_load_msgs", hikari_too)
    with patch.object(mi, "_cache_get", lambda *a, **kw: None):
        assert get("/recap/years").status_code == 503
        assert get("/recap/2026/members").status_code == 503


def test_another_failed_read_keeps_the_lists_at_503(
    out, clock, unreadable, monkeypatch
):
    """Only rooms held out may be left out: a fact query of another room
    that fails (``facts_read_failed``) keeps both lists at 503."""
    _until_held(clock)
    real = mf.facts_in_range

    def hikari_fails(service_data_dir, member_dir, *a, **kw):
        if Path(member_dir).name == HIKARI[1]:
            raise RuntimeError("query failed")
        return real(service_data_dir, member_dir, *a, **kw)

    monkeypatch.setattr(mf, "facts_in_range", hikari_fails)
    with capture_logs() as logs:
        years = get("/recap/years")
        members = get("/recap/2026/members")
    assert (years.status_code, years.json()) == (503, {"detail": "recap_unreadable"})
    assert (members.status_code, members.json()) == (
        503,
        {"detail": "recap_unreadable"},
    )
    assert [e for e in logs if e["event"] == "memory_facts_read_failed"]
    assert not [e for e in logs if e["event"] == "memories.api.served_unstored"]
    # the fault was the reason: without it both lists are served again
    monkeypatch.setattr(mf, "facts_in_range", real)
    assert get("/recap/years").status_code == 200
    assert get("/recap/2026/members").status_code == 200
