"""A failed read of ``subscriptions.json`` is never stored, wherever it is read.

The failure travels with the value (``recap_inputs.Subscriptions.unreadable``):
the member list, which reads the file once for every binder, the recap
overview, the personal poster and the member recap each count it where their
own read health lives, so their result is served but not kept, and the next
request with the file readable builds and stores the true one. A missing file
(a new install) is no failed read. Members, folders and texts are made up.
"""

from __future__ import annotations

from datetime import datetime, timezone
from unittest.mock import patch

import pytest
import time_machine
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

from backend.main import app
from backend.services import app_state
from backend.services.memories import binder, memoir
from backend.services.memories import index as mi
from backend.services.memories import oshi as oshi_mod
from backend.services.memories import recap, recap_personal
from backend.services.memories import recap_inputs as ri
from backend.services.memories import subscriptions as subs_mod
from backend.tests import test_memories_binder as tb
from backend.tests import test_memories_recap_first_title as ft
from backend.tests.test_memories_binder import svc  # noqa: F401  (fixture)

STREAK = {
    "34": [{"start": "2023-04-01", "seen_from": "2023-04-01", "seen_to": "2026-12-10"}]
}


def _views(logs) -> list[tuple[str, str]]:
    return [
        (e["view"], e["outcome"]) for e in logs if e["event"] == "memories_view_cache"
    ]


def _unreadable(mp) -> None:
    """The readers' load of ``subscriptions.json`` fails with an ``OSError``
    (``recap_inputs.load_subscriptions``); every other read of it works, so
    the memory index keeps its stored starts and its hashes."""
    real_strict = subs_mod._read_strict
    real_load = ri.load_subscriptions
    failing = {"on": False}

    def strict(path):
        if failing["on"] and path.name == "subscriptions.json":
            raise subs_mod._Unreadable from PermissionError()
        return real_strict(path)

    def load(sdir):
        failing["on"] = True
        try:
            return real_load(sdir)
        finally:
            failing["on"] = False

    mp.setattr(subs_mod, "_read_strict", strict)
    mp.setattr(ri, "load_subscriptions", load)


@pytest.fixture
def stayed(tmp_path, monkeypatch):
    """空野 ひかり was away from her messages but a streak proves the whole time;
    海辺 しずく wrote without a break since a later start."""
    mi.set_db_path(tmp_path / "idx.db")
    app_state.set_db_path(tmp_path / "app.db")
    app_state.init_db()

    async def no_oshi(service):
        return set()

    monkeypatch.setattr(oshi_mod, "oshi_names", no_oshi)
    s = tmp_path / "out" / ft.SVC_NAME
    s.mkdir(parents=True)
    ft.away_and_back(s)
    ft.write_subs(s, {"34": "2023-04-01", "40": "2024-01-15"}, streaks=STREAK)
    return s


def _first(titles: dict[str, str | None]) -> list[str]:
    return [name for name, key in titles.items() if key == "recap.titles.first"]


@pytest.mark.asyncio
async def test_the_member_list_over_an_unreadable_history_is_never_stored(
    svc,  # noqa: F811
    monkeypatch,
):
    async def no_oshi(service):
        return set()

    monkeypatch.setattr(oshi_mod, "oshi_names", no_oshi)
    tb._sighted(svc, "2026-08-01")
    tb.server_groups(svc, tb.ENDED)
    s = await tb.kumoi(svc)
    with monkeypatch.context() as mp:
        _unreadable(mp)
        with capture_logs() as logs:
            await memoir.list_memoir_members(tb.SERVICE, svc, now=tb.NOW)
    assert {o for v, o in _views(logs)} == {"transient"}
    assert ("memoir_members", "transient") in _views(logs)
    assert "subscription_starts_unreadable" in [e["event"] for e in logs]
    with capture_logs() as logs:
        good = await binder.build_binder(tb.SERVICE, svc, s, now=tb.NOW)
    assert _views(logs) == [("binder", "miss")]
    assert tb.cards_of(good)["anniv.y2"]["earned"]  # the sighting is read now


@pytest.mark.asyncio
async def test_the_overview_over_an_unreadable_history_is_rebuilt(stayed, monkeypatch):
    with monkeypatch.context() as mp:
        _unreadable(mp)
        with capture_logs() as logs:
            with time_machine.travel(ft.NOW, tick=False):
                _, whole = await recap.members_overview_checked(
                    ft.SERVICE, stayed, 2026, now=datetime.now(timezone.utc)
                )
    assert not whole
    assert [e["outcome"] for e in logs if e["event"] == "recap.overview_cache"] == [
        "uncacheable"
    ]
    assert [e["reason"] for e in logs if e["event"] == "recap.read_incomplete"] == [
        subs_mod.UNREADABLE
    ]
    with capture_logs() as logs:
        titles = await ft.overview(stayed)
    assert [e["outcome"] for e in logs if e["event"] == "recap.overview_cache"] == [
        "miss"
    ]
    assert _first(titles) == ["空野 ひかり"]  # her streak proves the whole time


def test_the_members_route_over_an_unreadable_history_is_503(stayed, monkeypatch):
    client = TestClient(app)
    url = f"/api/memories/{ft.SERVICE}/recap/2026/members"
    with patch("backend.api.memories.get_output_dir", return_value=stayed.parent):
        with monkeypatch.context() as mp:
            _unreadable(mp)
            with time_machine.travel(ft.NOW, tick=False):
                r = client.get(url)
        assert r.status_code == 503 and r.json()["detail"] == "recap_unreadable"
        with time_machine.travel(ft.NOW, tick=False):
            r = client.get(url)
    assert r.status_code == 200
    titles = {x["name"]: x["title_key"] for x in r.json()["members"]}
    assert _first(titles) == ["空野 ひかり"]


async def _personal(sdir) -> list[str]:
    with capture_logs() as logs:
        with time_machine.travel(ft.NOW, tick=False):
            await recap_personal.personal_poster_checked(
                ft.SERVICE, sdir, 2026, now=datetime.now(timezone.utc)
            )
    return [e["outcome"] for e in logs if e["event"] == "recap.personal"]


@pytest.mark.asyncio
async def test_the_personal_poster_over_an_unreadable_history_is_rebuilt(
    stayed, monkeypatch
):
    with monkeypatch.context() as mp:
        _unreadable(mp)
        assert await _personal(stayed) == ["uncacheable"]
    assert await _personal(stayed) == ["miss"]
    assert await _personal(stayed) == ["hit"]


@pytest.mark.asyncio
async def test_the_member_recap_over_an_unreadable_history_is_not_stored(
    stayed, monkeypatch
):
    s = next(x for x in await mi.list_members(stayed) if x.name_norm == "空野ひかり")

    async def build() -> list[str]:
        with capture_logs() as logs:
            with time_machine.travel(ft.NOW, tick=False):
                await recap.build_member_recap(
                    ft.SERVICE, stayed, s, 2026, now=datetime.now(timezone.utc)
                )
        return [e["outcome"] for e in logs if e["event"] == "recap.cache"]

    with monkeypatch.context() as mp:
        _unreadable(mp)
        assert await build() == ["miss"]
    assert await build() == ["miss"]  # nothing of the failed read was kept
    assert await build() == ["hit"]


@pytest.mark.asyncio
async def test_a_missing_history_is_no_failed_read(stayed):
    (stayed / "memories" / "subscriptions.json").unlink()
    with capture_logs() as logs:
        await ft.overview(stayed)
    assert [e["outcome"] for e in logs if e["event"] == "recap.overview_cache"] == [
        "miss"
    ]
    assert "subscription_starts_unreadable" not in [e["event"] for e in logs]
    with capture_logs() as logs:
        await ft.overview(stayed)
    assert [e["outcome"] for e in logs if e["event"] == "recap.overview_cache"] == [
        "hit"
    ]
    assert await _personal(stayed) == ["miss"]
    assert await _personal(stayed) == ["hit"]


@pytest.mark.asyncio
async def test_a_member_list_without_a_history_file_is_stored(
    svc,  # noqa: F811
    monkeypatch,
):
    async def no_oshi(service):
        return set()

    monkeypatch.setattr(oshi_mod, "oshi_names", no_oshi)
    (svc / "memories" / "subscriptions.json").unlink()
    with capture_logs() as logs:
        await memoir.list_memoir_members(tb.SERVICE, svc, now=tb.NOW)
    assert {o for v, o in _views(logs)} == {"miss"}
    with capture_logs() as logs:
        await memoir.list_memoir_members(tb.SERVICE, svc, now=tb.NOW)
    assert _views(logs) == [("memoir_members", "hit")]


def test_one_load_reads_the_file_once_and_carries_the_failure(stayed, monkeypatch):
    reads: list[str] = []
    real = subs_mod._read_strict

    def counting(path):
        reads.append(path.name)
        return real(path)

    monkeypatch.setattr(subs_mod, "_read_strict", counting)
    good = ri.load_subscriptions(stayed)
    assert reads == ["subscriptions.json"] and not good.unreadable
    assert good.starts == {"34": "2023-04-01", "40": "2024-01-15"}
    with monkeypatch.context() as mp:
        _unreadable(mp)
        bad = ri.load_subscriptions(stayed)
    assert bad == ri.Subscriptions({}, {}, unreadable=True)
    (stayed / "memories" / "subscriptions.json").unlink()
    assert ri.load_subscriptions(stayed) == ri.Subscriptions({}, {}, unreadable=False)


# --- each reader's own guard: the other readers already hold a good answer ----------


def _outcomes(logs, event: str) -> list[str]:
    return [e["outcome"] for e in logs if e["event"] == event]


def _incomplete(logs) -> list[tuple[str | None, str]]:
    return [
        (e.get("scan"), e["reason"])
        for e in logs
        if e["event"] == "recap.read_incomplete"
    ]


def _hikari_of(summaries):
    return next(x for x in summaries if x.name_norm == "空野ひかり")


@pytest.mark.asyncio
async def test_the_memoir_header_counts_its_own_failed_read(stayed, monkeypatch):
    s = _hikari_of(await mi.list_members(stayed))

    async def header() -> list[tuple[str, str]]:
        with capture_logs() as logs:
            await memoir.memoir_header(
                ft.SERVICE, stayed, s, now=ft.NOW.astimezone(timezone.utc)
            )
        return _views(logs)

    with monkeypatch.context() as mp:
        _unreadable(mp)
        assert await header() == [("memoir_header", "transient")]
    assert await header() == [("memoir_header", "miss")]
    assert await header() == [("memoir_header", "hit")]


@pytest.mark.asyncio
async def test_the_binder_counts_its_own_failed_read(
    svc,  # noqa: F811
    monkeypatch,
):
    tb._sighted(svc, "2026-08-01")
    tb.server_groups(svc, tb.ENDED)
    s = await tb.kumoi(svc)
    with monkeypatch.context() as mp:
        _unreadable(mp)
        with capture_logs() as logs:
            bad = await binder.build_binder(tb.SERVICE, svc, s, now=tb.NOW)
    assert _views(logs) == [("binder", "transient")]
    assert not tb.cards_of(bad)["anniv.y2"]["earned"]
    with capture_logs() as logs:
        good = await binder.build_binder(tb.SERVICE, svc, s, now=tb.NOW)
    assert _views(logs) == [("binder", "miss")]
    assert tb.cards_of(good)["anniv.y2"]["earned"]


@pytest.mark.asyncio
async def test_the_personal_poster_counts_its_own_failed_read(stayed, monkeypatch):
    """The overview is already stored from a good read: only the poster's
    own read of the history fails."""
    await ft.overview(stayed)
    with monkeypatch.context() as mp:
        _unreadable(mp)
        assert await _personal(stayed) == ["uncacheable"]
    assert await _personal(stayed) == ["miss"]
    assert await _personal(stayed) == ["hit"]


@pytest.mark.asyncio
async def test_the_member_recap_counts_its_own_failed_read(stayed, monkeypatch):
    """The quiet-day scan is already stored from a good read: only the
    recap build's own read of the history fails."""
    s = _hikari_of(await mi.list_members(stayed))
    with time_machine.travel(ft.NOW, tick=False):
        await recap._quiet_days_checked(stayed, 2026, datetime.now(timezone.utc))

    async def build() -> tuple[list[str], list[str]]:
        with capture_logs() as logs:
            with time_machine.travel(ft.NOW, tick=False):
                await recap.build_member_recap(
                    ft.SERVICE, stayed, s, 2026, now=datetime.now(timezone.utc)
                )
        return _outcomes(logs, "recap.cache"), _outcomes(logs, "recap.quiet_days")

    with monkeypatch.context() as mp:
        _unreadable(mp)
        assert await build() == (["miss"], ["hit"])
    assert await build() == (["miss"], ["hit"])  # nothing of the failed read was kept
    assert await build() == (["hit"], [])


@pytest.mark.asyncio
async def test_the_quiet_day_scan_counts_its_failed_read(stayed, monkeypatch):
    async def scan() -> tuple[list[str], bool]:
        with capture_logs() as logs:
            with time_machine.travel(ft.NOW, tick=False):
                _, health = await recap._quiet_days_checked(
                    stayed, 2026, datetime.now(timezone.utc)
                )
        return _outcomes(logs, "recap.quiet_days"), health.whole

    with monkeypatch.context() as mp:
        _unreadable(mp)
        assert await scan() == (["uncacheable"], False)
    assert await scan() == (["miss"], True)
    assert await scan() == (["hit"], True)


@pytest.mark.asyncio
async def test_the_picker_lists_count_their_failed_read(stayed, monkeypatch):
    s = _hikari_of(await mi.list_members(stayed))

    async def lists():
        with capture_logs() as logs:
            with time_machine.travel(ft.NOW, tick=False):
                await recap.build_picker_lists(
                    ft.SERVICE, stayed, s, 2026, now=datetime.now(timezone.utc)
                )
        return _outcomes(logs, "recap.picker_cache"), _incomplete(logs)

    with monkeypatch.context() as mp:
        _unreadable(mp)
        assert await lists() == (["miss"], [("picker", subs_mod.UNREADABLE)])
    assert await lists() == (["miss"], [])  # nothing of the failed read was kept
    assert await lists() == (["hit"], [])
