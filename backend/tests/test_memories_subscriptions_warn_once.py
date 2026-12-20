"""An unreadable ``subscriptions.json`` warns once per request, not per read.

Several readers of one request read the file (the member list for every
person lookup, each view's own load). Every Memories route runs in one
warning scope (``subscriptions.read_warning_scope``): the first failed read
of the request warns, the others are counted in one debug line at the end,
and the route still answers as it does with the file unreadable (two of
the routes 503, the rest 200). A failed read still counts in each reader's
read health, so nothing built from it is stored
(``test_memories_subscriptions_unreadable.py``). Members, folders and texts
are made up.
"""

from __future__ import annotations

import asyncio
from unittest.mock import patch

import pytest
import time_machine
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

from backend.main import app
from backend.services.memories import index as mi
from backend.services.memories import people
from backend.services.memories import subscriptions as subs_mod
from backend.tests import test_memories_recap_first_title as ft
from backend.tests.test_memories_subscriptions_unreadable import stayed  # noqa: F401

# route -> the status it answers with the file unreadable: the opening and
# the personal poster refuse a build from a failed read (``recap_unreadable``)
ROUTES = {
    "recap/years": 200,
    "recap/2026/members": 503,
    "recap/2026/personal": 503,
    "recap/2026?member={member}": 200,
    "recap/2026/photos?member={member}": 200,
    "memoir/members": 200,
    "memoir?member={member}": 200,
    "memoir/cards?member={member}": 200,
    "hub": 200,
    "on-this-day": 200,
    "album/members": 200,
    "radio/members": 200,
}


def _always_unreadable(mp) -> None:
    real = subs_mod._read_strict

    def strict(path):
        if path.name == "subscriptions.json":
            raise subs_mod._Unreadable from PermissionError()
        return real(path)

    mp.setattr(subs_mod, "_read_strict", strict)


def _events(logs, name: str) -> list[dict]:
    return [e for e in logs if e["event"] == name]


@pytest.mark.parametrize("route", ROUTES)
def test_one_request_warns_once(stayed, monkeypatch, route):  # noqa: F811
    summaries = asyncio.run(mi.list_members(stayed))
    hikari = next(x for x in summaries if x.name_norm == "空野ひかり")
    member = people.chat_path(stayed, hikari.member_dirs[0])
    url = f"/api/memories/{ft.SERVICE}/" + route.format(member=member)
    _always_unreadable(monkeypatch)
    client = TestClient(app)
    with patch("backend.api.memories.get_output_dir", return_value=stayed.parent):
        for _ in range(2):  # a second request warns again, once
            with capture_logs() as logs:
                with time_machine.travel(ft.NOW, tick=False):
                    r = client.get(url)
            assert r.status_code == ROUTES[route], route
            warnings = _events(logs, "subscription_starts_unreadable")
            assert len(warnings) == 1, route
            assert warnings[0]["log_level"] == "warning"
            repeats = _events(logs, "subscription_starts_unreadable_repeats")
            assert len(repeats) <= 1
            assert all(e["count"] > 0 for e in repeats)


def test_outside_a_scope_every_failed_read_warns(stayed, monkeypatch):  # noqa: F811
    _always_unreadable(monkeypatch)
    with capture_logs() as logs:
        for _ in range(3):
            subs_mod.read_groups(stayed)
    assert len(_events(logs, "subscription_starts_unreadable")) == 3


def test_a_scope_warns_once_and_counts_the_rest(stayed, monkeypatch):  # noqa: F811
    _always_unreadable(monkeypatch)
    with capture_logs() as logs:
        with subs_mod.read_warning_scope():
            for _ in range(3):
                assert subs_mod.read_groups(stayed) == ({}, True)
    assert len(_events(logs, "subscription_starts_unreadable")) == 1
    (repeats,) = _events(logs, "subscription_starts_unreadable_repeats")
    assert repeats["count"] == 2 and repeats["log_level"] == "debug"


@pytest.mark.asyncio
async def test_worker_threads_share_the_scope_of_their_request(stayed, monkeypatch):  # noqa: F811
    _always_unreadable(monkeypatch)
    with capture_logs() as logs:
        with subs_mod.read_warning_scope():
            await asyncio.gather(
                *(asyncio.to_thread(subs_mod.read_groups, stayed) for _ in range(4))
            )
    assert len(_events(logs, "subscription_starts_unreadable")) == 1


# --- one build reads the file once ------------------------------------------------------


@pytest.mark.asyncio
async def test_the_personal_poster_and_its_opening_load_the_history_once(
    stayed,  # noqa: F811
    monkeypatch,
):
    from datetime import datetime, timezone

    from backend.services.memories import recap_inputs as ri
    from backend.services.memories import recap_personal

    loads: list[str] = []
    real = ri.load_subscriptions

    def counted(sdir):
        loads.append(sdir.name)
        return real(sdir)

    monkeypatch.setattr(ri, "load_subscriptions", counted)
    with capture_logs() as logs:
        with time_machine.travel(ft.NOW, tick=False):
            await recap_personal.personal_poster_checked(
                ft.SERVICE, stayed, 2026, now=datetime.now(timezone.utc)
            )
    assert [e["outcome"] for e in logs if e["event"] == "recap.overview_cache"] == [
        "miss"
    ]
    assert len(loads) == 1
