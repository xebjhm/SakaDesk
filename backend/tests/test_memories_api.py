"""Year recap HTTP API (``backend/api/memories.py``)."""

from __future__ import annotations

import contextlib
import json
import threading
from datetime import datetime
from unittest.mock import patch

import httpx

import pytest
import time_machine
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

from backend.api import memories as api
from backend.main import app
from backend.services import app_state
from backend.services.memories import exports
from backend.services.memories import index as mi
from backend.tests.memories_archive import unplugged
from backend.tests.test_memories_recap import (
    FINAL,
    HIKARI,
    SERVICE,
    SVC_NAME,
    fail_facts,
    full_rows,
    lock_texts,
    write_room,
    write_subs,
)

client = TestClient(app)
MEMBER = f"{SVC_NAME}/messages/{HIKARI[0]}/{HIKARI[1]}"


@pytest.fixture
def out(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    app_state.set_db_path(tmp_path / "app.db")
    app_state.init_db()
    svc = tmp_path / "out" / SVC_NAME
    svc.mkdir(parents=True)
    write_room(svc, HIKARI, full_rows())
    write_subs(svc, {"34": "2024-07-24"})
    with patch("backend.api.memories.get_output_dir", return_value=svc.parent):
        yield svc.parent


def get(url, **params):
    with time_machine.travel(FINAL, tick=False):
        return client.get(url, params=params)


def test_member_recap_happy_path(out):
    r = get(f"/api/memories/{SERVICE}/recap/2026", member=MEMBER)
    assert r.status_code == 200
    body = r.json()
    assert body["year"] == 2026
    assert body["member"]["id"] == "58"
    assert body["version"] == 8 and body["tier"] == "full"
    assert [s["key"] for s in body["slides"]][0] == "cover"
    assert body["poster"] is not None


@pytest.mark.parametrize("failure", ["facts", "texts"])
def test_member_recap_from_a_failed_read_is_503_and_retry_builds(
    out, monkeypatch, failure
):
    with monkeypatch.context() as mp:
        if failure == "facts":
            fail_facts(mp)
        else:
            lock_texts(mp)
        with capture_logs() as logs:
            r = get(f"/api/memories/{SERVICE}/recap/2026", member=MEMBER)
    assert r.status_code == 503
    assert r.json()["detail"] == "recap_unreadable"
    reason = {"facts": "facts_read_failed", "texts": "texts_unreadable"}[failure]
    rejects = [e for e in logs if e["event"] == "memories.api.reject"]
    assert [(e["reason"], e["op"]) for e in rejects] == [(reason, "recap")]
    # Retry: the read works again and nothing of the failure was cached
    r = get(f"/api/memories/{SERVICE}/recap/2026", member=MEMBER)
    assert r.status_code == 200
    assert r.json()["tier"] == "full" and r.json()["poster"] is not None


def test_members_overview(out):
    r = get(f"/api/memories/{SERVICE}/recap/2026/members")
    assert r.status_code == 200
    body = r.json()
    assert body["year"] == 2026
    assert body["members"][0]["member_path"] == MEMBER
    assert "opening" in body


def test_traversal_is_400(out):
    r = get(f"/api/memories/{SERVICE}/recap/2026", member="../../etc/passwd")
    assert r.status_code == 400
    r = get(f"/api/memories/{SERVICE}/recap/2026", member=f"{SVC_NAME}/../../x")
    assert r.status_code == 400


TRAVERSALS = ["../../etc/passwd", f"{SVC_NAME}/../../x"]
EMPTY_CHOICE = {"photo": None, "sentence": None}


def _member_route(route: str, member: str):
    """One request to a 0.5.0 recap route that takes a ``member`` path."""
    url = f"/api/memories/{SERVICE}/recap/2026"
    params = {"member": member}
    with time_machine.travel(FINAL, tick=False):
        if route == "choice_put":
            return client.put(f"{url}/choice", params=params, json=EMPTY_CHOICE)
        if route == "choice_delete":
            return client.delete(f"{url}/choice", params=params)
        return client.get(f"{url}/{route}", params=params)


@pytest.mark.parametrize("member", TRAVERSALS)
@pytest.mark.parametrize(
    "route", ["choice_put", "choice_delete", "photos", "sentences"]
)
def test_traversal_is_400_on_each_recap_member_route(out, route, member):
    with capture_logs() as logs:
        r = _member_route(route, member)
    assert r.status_code == 400
    assert r.json()["detail"] == "Invalid member path"
    rejects = [e for e in logs if e["event"] == "memories.api.reject"]
    assert [e["reason"] for e in rejects] == ["outside_output_dir"]


@pytest.mark.parametrize(
    "route", ["choice_put", "choice_delete", "photos", "sentences"]
)
def test_her_own_room_answers_on_each_recap_member_route(out, route):
    """The same routes accept her room, so the 400 above is the path check."""
    assert _member_route(route, MEMBER).status_code in (200, 204)


def test_traversal_is_400_on_the_personal_route(out):
    """The personal poster takes no ``member``: its one path input is the service.

    An encoded ``..`` reaches the route and is refused as an unknown service;
    a ``..`` with an encoded slash matches no route at all.
    """
    with capture_logs() as logs:
        r = get("/api/memories/%2E%2E/recap/2026/personal")
    assert (r.status_code, r.json()["detail"]) == (400, "Unknown service")
    rejects = [e for e in logs if e["event"] == "memories.api.reject"]
    assert [e["reason"] for e in rejects] == ["unknown_service"]
    assert get("/api/memories/..%2F..%2Fetc/recap/2026/personal").status_code == 404
    assert get(f"/api/memories/{SERVICE}/recap/2026/personal").status_code == 200


def test_unknown_member_is_404(out):
    r = get(
        f"/api/memories/{SERVICE}/recap/2026",
        member=f"{SVC_NAME}/messages/99 誰か/1 誰か",
    )
    assert r.status_code == 404


def test_missing_member_is_422(out):
    assert get(f"/api/memories/{SERVICE}/recap/2026").status_code == 422


def test_unknown_service_is_400(out):
    assert get("/api/memories/nope/recap/2026/members").status_code == 400
    assert get("/api/memories/nope/recap/2026", member=MEMBER).status_code == 400


@pytest.mark.parametrize("year", [2019, 2029])
def test_year_out_of_range_is_400(out, year):
    assert get(f"/api/memories/{SERVICE}/recap/{year}/members").status_code == 400
    r = get(f"/api/memories/{SERVICE}/recap/{year}", member=MEMBER)
    assert r.status_code == 400


def test_no_absolute_paths_in_response(out, tmp_path):
    texts = [
        get(f"/api/memories/{SERVICE}/recap/2026", member=MEMBER).text,
        get(f"/api/memories/{SERVICE}/recap/2026/members").text,
    ]
    for text in texts:
        assert str(tmp_path) not in text
        assert "/tmp" not in text and "\\\\" not in text
        json.loads(text)


def test_now_is_utc_aware(out):
    seen = {}

    async def fake(service, d, year, *, now):
        seen["now"] = now
        return {"year": year}, True

    with patch("backend.api.memories.members_overview_checked", fake):
        get(f"/api/memories/{SERVICE}/recap/2026/members")
    assert (
        isinstance(seen["now"], datetime)
        and seen["now"].utcoffset().total_seconds() == 0
    )


def test_recap_years(out):
    r = get(f"/api/memories/{SERVICE}/recap/years")
    assert r.status_code == 200
    assert r.json() == {"years": [2026]}


def test_recap_years_drops_years_before_min_year(out):
    async def fake(d, *, now):
        return [2019, 2024, 2026], True

    with patch("backend.api.memories.recap_years_checked", fake):
        r = get(f"/api/memories/{SERVICE}/recap/years")
    assert r.json() == {"years": [2024, 2026]}


def test_recap_years_unknown_service_is_400(out):
    assert get("/api/memories/nope/recap/years").status_code == 400


def test_member_of_another_service_is_404(out):
    other = out / "櫻坂46" / "messages" / "1 誰か" / "2 誰か"
    other.mkdir(parents=True)
    r = get(
        f"/api/memories/{SERVICE}/recap/2026", member="櫻坂46/messages/1 誰か/2 誰か"
    )
    assert r.status_code == 404


# --- export uploads ----------------------------------------------------

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
GIF = b"GIF89a" + b"\x00" * 32


@pytest.fixture
def store():
    exports.store.clear()
    yield exports.store
    exports.store.clear()


def chunked(data: bytes, size: int = 1024):
    """A streamed body without Content-Length (only the streaming cap can stop it)."""
    for i in range(0, len(data), size):
        yield data[i : i + size]


@pytest.mark.asyncio
async def test_upload_bodies_are_joined_off_the_event_loop(store, monkeypatch):
    on_loop: list[bool] = []
    real = api._join_body

    def spy(chunks):
        on_loop.append(threading.current_thread() is threading.main_thread())
        return real(chunks)

    monkeypatch.setattr(api, "_join_body", spy)
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://testserver"
    ) as c:
        r = await c.post("/api/memories/export", params={"kind": "png"}, content=PNG)
    assert r.status_code == 200
    assert on_loop == [False]  # joined in a worker thread
    fetched = client.get(f"/api/memories/export/{r.json()['token']}")
    assert fetched.status_code == 200 and fetched.content == PNG


@pytest.mark.parametrize(
    ("url", "params", "cap_owner", "cap_name", "detail"),
    [
        (
            "/api/memories/export",
            {"kind": "png"},
            exports,
            "MAX_BYTES",
            "Export too large",
        ),
    ],
)
@pytest.mark.parametrize("declared", [True, False])
def test_upload_over_the_cap_is_413(
    store, monkeypatch, url, params, cap_owner, cap_name, detail, declared
):
    monkeypatch.setattr(cap_owner, cap_name, 4096)
    data = PNG + b"\x00" * 8192
    content = data if declared else chunked(data)
    with patch.object(api, "_join_body") as join:
        r = client.post(url, params=params, content=content)
    assert r.status_code == 413 and r.json()["detail"] == detail
    join.assert_not_called()  # rejected before anything was joined
    assert len(store._entries) == 0


def test_export_whose_bytes_do_not_match_the_kind_is_400(store):
    r = client.post("/api/memories/export", params={"kind": "png"}, content=GIF)
    assert r.status_code == 400


def test_export_of_another_kind_is_422(store):
    r = client.post("/api/memories/export", params={"kind": "gif"}, content=PNG)
    assert r.status_code == 422


def test_unknown_export_token_is_404(store):
    assert client.get("/api/memories/export/missing").status_code == 404


# --- a member recap while the room listing is not whole ----------------------------


def index_rooms(svc):
    """Store an index row for every room of ``svc`` (blocking; no event loop)."""
    inputs = mi._load_inputs(svc)
    for _, rooms in inputs.rooms:
        for room in rooms:
            mi._get_sync(svc, room, inputs)


@contextlib.contextmanager
def messages_away(out):
    """The archive away for the block (an unplugged drive: no folder above
    ``messages`` exists, ``memories_archive.unplugged``), after its rooms
    were indexed (so the index knows they were there)."""
    index_rooms(out / SVC_NAME)
    with unplugged(out):
        yield


@contextlib.contextmanager
def messages_gone(out):
    """The service's ``messages`` folder gone for the block while the
    output root can be listed, after its rooms were indexed."""
    index_rooms(out / SVC_NAME)
    root = out / SVC_NAME / "messages"
    old = root.with_name("messages.old")
    root.rename(old)
    try:
        yield
    finally:
        old.rename(root)


def test_member_recap_while_the_room_listing_is_not_whole_is_503(out):
    with messages_away(out), capture_logs() as logs:
        r = get(f"/api/memories/{SERVICE}/recap/2026", member=MEMBER)
    assert (r.status_code, r.json()) == (503, {"detail": "recap_unreadable"})
    rejects = [e for e in logs if e["event"] == "memories.api.reject"]
    assert [(e["reason"], e["op"]) for e in rejects] == [("rooms_unlisted", "recap")]
    # the folder back: Retry reaches her recap
    r = get(f"/api/memories/{SERVICE}/recap/2026", member=MEMBER)
    assert r.status_code == 200 and r.json()["tier"] == "full"


def test_member_recap_of_a_room_that_is_gone_is_404(out):
    gone = f"{SVC_NAME}/messages/{HIKARI[0]}/999 海辺 しずく"
    with capture_logs() as logs:
        r = get(f"/api/memories/{SERVICE}/recap/2026", member=gone)
    assert (r.status_code, r.json()) == (404, {"detail": "Member not found"})
    assert not [e for e in logs if e["event"] == "memories.api.reject"]


def test_member_recap_of_a_room_whose_file_is_missing_is_503_not_404(out):
    """Her folder is there and the index holds her rows, but her
    ``messages.json`` is not: a room that cannot be read just now."""
    index_rooms(out / SVC_NAME)
    path = out / SVC_NAME / "messages" / HIKARI[0] / HIKARI[1] / "messages.json"
    path.rename(path.with_name("messages.json.tmp"))
    with capture_logs() as logs:
        r = get(f"/api/memories/{SERVICE}/recap/2026", member=MEMBER)
    assert (r.status_code, r.json()) == (503, {"detail": "recap_unreadable"})
    rejects = [e for e in logs if e["event"] == "memories.api.reject"]
    assert [(e["reason"], e["op"]) for e in rejects] == [("room_out_of_reach", "recap")]
    path.with_name("messages.json.tmp").rename(path)
    r = get(f"/api/memories/{SERVICE}/recap/2026", member=MEMBER)
    assert r.status_code == 200 and r.json()["tier"] == "full"


# Every route that looks a member up: (method, path, query, body, detail, op).
# ``detail`` is the 503 code of the route (or its page) for "cannot be read just
# now"; ``rooms_unlisted`` where the route has none of its own.
_R = f"/api/memories/{SERVICE}"
_CARD = {"kind": "card", "card_key": "first_message", "date": "2026-01-01"}
MEMBER_ROUTES = [
    ("GET", f"{_R}/recap/2026", {}, None, "recap_unreadable", "recap"),
    (
        "PUT",
        f"{_R}/recap/2026/choice",
        {},
        EMPTY_CHOICE,
        "recap_unreadable",
        "choice_set",
    ),
    ("DELETE", f"{_R}/recap/2026/choice", {}, None, "recap_unreadable", "choice_clear"),
    ("GET", f"{_R}/recap/2026/photos", {}, None, "recap_unreadable", "picker"),
    ("GET", f"{_R}/recap/2026/sentences", {}, None, "recap_unreadable", "picker"),
    ("GET", f"{_R}/memoir/cards", {}, None, "rooms_unlisted", "binder"),
    ("GET", f"{_R}/memoir", {}, None, "rooms_unlisted", "memoir"),
    ("GET", f"{_R}/memoir/names", {}, None, "rooms_unlisted", "names"),
    ("GET", f"{_R}/memoir/timeline", {}, None, "rooms_unlisted", "timeline"),
    (
        "GET",
        f"{_R}/memoir/timeline/2026-01",
        {},
        None,
        "month_unreadable",
        "timeline_month",
    ),
    ("GET", f"{_R}/day", {"date": "2026-01-01"}, None, "rooms_unlisted", "day"),
    (
        "GET",
        f"{_R}/day/years",
        {"month_day": "01-01"},
        None,
        "rooms_unlisted",
        "day_years",
    ),
    ("GET", f"{_R}/album/months", {}, None, "rooms_unlisted", "album"),
    ("GET", f"{_R}/album/month/2026-01", {}, None, "rooms_unlisted", "album"),
    ("GET", f"{_R}/album/colors", {}, None, "rooms_unlisted", "album"),
    ("PUT", f"{_R}/album/cover", None, "cover", "rooms_unlisted", "album_cover"),
    (
        "DELETE",
        f"{_R}/album/cover",
        {"month": "2026-01"},
        None,
        "rooms_unlisted",
        "album_cover",
    ),
    ("GET", f"{_R}/favorites", {}, None, "rooms_unlisted", "favorites"),
    (
        "GET",
        f"{_R}/radio/program",
        {"program": "chrono"},
        None,
        "rooms_unlisted",
        "radio",
    ),
    ("GET", f"{_R}/radio/cassettes", {}, None, "rooms_unlisted", "radio"),
    ("GET", f"{_R}/calendar/months", {}, None, "rooms_unlisted", "calendar"),
    ("GET", f"{_R}/calendar/2026-01", {}, None, "rooms_unlisted", "calendar"),
    (
        "GET",
        f"{_R}/capsule",
        {"card": "first_message"},
        None,
        "rooms_unlisted",
        "capsule",
    ),
    ("POST", f"{_R}/capsule", None, "note", "rooms_unlisted", "capsule_create"),
    ("GET", f"{_R}/memoir/day24", {}, None, "rooms_unlisted", "day24"),
    ("GET", f"{_R}/then-now/first-meet", {}, None, "rooms_unlisted", "then_now"),
]


def _ask(method, path, query, body, member):
    """One request naming ``member`` (in the query, or in the body's anchor)."""
    params = None if query is None else {**query, "member": member}
    if body == "cover":
        body = {
            "member": member,
            "month": "2026-01",
            "room": "messages/1 x/2 x",
            "id": 1,
        }
    elif body == "note":
        body = {"anchor": {**_CARD, "member": member}, "body": "メモ"}
    with time_machine.travel(FINAL, tick=False):
        return client.request(method, path, params=params, json=body)


@pytest.mark.parametrize(
    ("method", "path", "query", "body", "detail", "op"),
    MEMBER_ROUTES,
    ids=[f"{m} {p.removeprefix(_R)}" for m, p, *_ in MEMBER_ROUTES],
)
def test_a_member_lookup_while_the_room_listing_is_not_whole_is_503(
    out, method, path, query, body, detail, op
):
    with messages_away(out), capture_logs() as logs:
        r = _ask(method, path, query, body, MEMBER)
    assert (r.status_code, r.json()) == (503, {"detail": detail})
    rejects = [e for e in logs if e["event"] == "memories.api.reject"]
    assert [(e["reason"], e["op"]) for e in rejects] == [("rooms_unlisted", op)]
    assert not [e for e in logs if e["event"] == "memories.api.member_not_found"]


@pytest.mark.parametrize(
    ("method", "path", "query", "body", "detail", "op"),
    MEMBER_ROUTES,
    ids=[f"{m} {p.removeprefix(_R)}" for m, p, *_ in MEMBER_ROUTES],
)
def test_a_member_lookup_of_a_gone_room_in_a_whole_listing_is_404(
    out, method, path, query, body, detail, op
):
    gone = f"{SVC_NAME}/messages/{HIKARI[0]}/999 海辺 しずく"
    with capture_logs() as logs:
        r = _ask(method, path, query, body, gone)
    assert (r.status_code, r.json()) == (404, {"detail": "Member not found"})
    assert not [e for e in logs if e["event"] == "memories.api.reject"]


def test_a_404_comes_only_from_a_lookup_in_a_whole_listing(out, monkeypatch):
    """The listing she was looked up in failed; a later folder listing would be
    whole again. The answer follows the listing she was looked up in."""
    real = mi._scan_rooms
    calls = []

    def first_fails(service_data_dir, *, fresh=True):
        calls.append(fresh)
        if len(calls) == 1:
            return (), "failed"
        return real(service_data_dir, fresh=fresh)

    monkeypatch.setattr(mi, "_scan_rooms", first_fails)
    with capture_logs() as logs:
        r = get(f"/api/memories/{SERVICE}/recap/2026", member=MEMBER)
    assert (r.status_code, r.json()) == (503, {"detail": "recap_unreadable"})
    rejects = [e for e in logs if e["event"] == "memories.api.reject"]
    assert [(e["reason"], e["op"]) for e in rejects] == [("rooms_unlisted", "recap")]
    assert len(calls) == 1  # no second listing to ask whether the first was whole


@pytest.mark.parametrize(
    ("path", "scan"),
    [("years", "years"), ("2026/members", "overview"), ("2026/personal", "personal")],
)
def test_a_recap_scan_from_a_room_listing_that_is_not_whole_is_503(out, path, scan):
    """An empty listing of a folder that is away is no whole read of "nobody"."""
    url = f"/api/memories/{SERVICE}/recap/{path}"
    with messages_away(out), capture_logs() as logs:
        r = get(url)
    assert (r.status_code, r.json()) == (503, {"detail": "recap_unreadable"})
    incomplete = [e for e in logs if e["event"] == "recap.read_incomplete"]
    assert ("rooms_unlisted", scan) in [(e["reason"], e["scan"]) for e in incomplete]
    rejects = [e for e in logs if e["event"] == "memories.api.reject"]
    assert [e["reason"] for e in rejects] == ["read_incomplete"]
    # nothing was stored: the folder back, the scan reads her again
    r = get(url)
    assert r.status_code == 200
    if scan == "years":
        assert r.json() == {"years": [2026]}
    else:
        assert r.json()["year"] == 2026


@pytest.mark.asyncio
async def test_the_quiet_days_scan_from_a_room_listing_that_is_not_whole_is_not_whole(
    out,
):
    from backend.services.memories import recap

    svc = out / SVC_NAME
    with messages_away(out):
        days, health = await recap._quiet_days_checked(svc, 2026, FINAL)
    assert days == frozenset() and dict(health.rooms) == {"rooms_unlisted": 1}
    _, health = await recap._quiet_days_checked(svc, 2026, FINAL)
    assert health.whole


# --- a service with nothing archived yet is whole and empty -------------------------


@pytest.fixture
def empty_out(tmp_path):
    """A signed-in service with nothing archived: no ``messages`` folder, no
    stored index row (a new install before its first room)."""
    mi.set_db_path(tmp_path / "idx.db")
    app_state.set_db_path(tmp_path / "app.db")
    app_state.init_db()
    svc = tmp_path / "out" / SVC_NAME
    svc.mkdir(parents=True)
    with patch("backend.api.memories.get_output_dir", return_value=svc.parent):
        yield svc.parent


def test_the_recap_scans_of_a_service_with_nothing_archived_are_empty_and_whole(
    empty_out,
):
    with capture_logs() as logs:
        years = get(f"/api/memories/{SERVICE}/recap/years")
        members = get(f"/api/memories/{SERVICE}/recap/2026/members")
        personal = get(f"/api/memories/{SERVICE}/recap/2026/personal")
    assert (years.status_code, years.json()) == (200, {"years": []})
    assert members.status_code == 200 and members.json()["members"] == []
    assert personal.status_code == 200 and personal.json()["offered"] is False
    assert not [e for e in logs if e["event"] == "recap.read_incomplete"]
    listed = [e for e in logs if e["event"] == "memory_members_listed"]
    assert listed and all(
        e["whole"] is True and e["reason"] == "no_archive" for e in listed
    )


def test_a_member_lookup_in_a_service_with_nothing_archived_is_404(empty_out):
    gone = f"{SVC_NAME}/messages/{HIKARI[0]}/{HIKARI[1]}"
    with capture_logs() as logs:
        memoir_r = get(f"/api/memories/{SERVICE}/memoir", member=gone)
        recap_r = get(f"/api/memories/{SERVICE}/recap/2026", member=gone)
    assert (memoir_r.status_code, memoir_r.json()) == (
        404,
        {"detail": "Member not found"},
    )
    assert recap_r.status_code == 404
    assert not [e for e in logs if e["event"] == "memories.api.reject"]


def test_a_service_whose_indexed_rooms_are_away_answers_503(out):
    with messages_away(out), capture_logs() as logs:
        years = get(f"/api/memories/{SERVICE}/recap/years")
        memoir_r = get(f"/api/memories/{SERVICE}/memoir", member=MEMBER)
    assert (years.status_code, years.json()) == (503, {"detail": "recap_unreadable"})
    assert (memoir_r.status_code, memoir_r.json()) == (
        503,
        {"detail": "rooms_unlisted"},
    )
    listed = [e for e in logs if e["event"] == "memory_members_listed"]
    assert listed and all(
        e["whole"] is False and e["reason"] == "messages_away" for e in listed
    )


def test_a_service_whose_messages_folder_is_gone_reads_as_empty(out):
    """The storage can be listed and ``messages`` is not there: the empty
    state and "not found", never "cannot be read" for good."""
    with messages_gone(out), capture_logs() as logs:
        years = get(f"/api/memories/{SERVICE}/recap/years")
        members = get(f"/api/memories/{SERVICE}/recap/2026/members")
        memoir_r = get(f"/api/memories/{SERVICE}/memoir", member=MEMBER)
    assert (years.status_code, years.json()) == (200, {"years": []})
    assert members.status_code == 200 and members.json()["members"] == []
    assert (memoir_r.status_code, memoir_r.json()) == (
        404,
        {"detail": "Member not found"},
    )
    assert not [e for e in logs if e["event"] == "memories.api.reject"]
    listed = [e for e in logs if e["event"] == "memory_members_listed"]
    assert listed and all(
        e["whole"] is True and e["reason"] == "messages_gone" for e in listed
    )
    # the folder back: her pages again, without a restart
    r = get(f"/api/memories/{SERVICE}/memoir", member=MEMBER)
    assert r.status_code == 200
    assert get(f"/api/memories/{SERVICE}/recap/years").json() == {"years": [2026]}


# Every read over the whole service: (path, query, op of the reject line).
SERVICE_READS = [
    ("/hub", {}, "hub"),
    ("/memoir/members", {}, "memoir_members"),
    ("/album/members", {}, "album"),
    ("/album/months", {}, "album"),
    ("/album/month/2026-01", {}, "album"),
    ("/album/colors", {}, "album"),
    ("/calendar/months", {}, "calendar"),
    ("/calendar/2026-01", {}, "calendar"),
    ("/favorites", {}, "favorites"),
    ("/radio/members", {}, "radio"),
    ("/radio/program", {"program": "chrono"}, "radio"),
    ("/radio/cassettes", {}, "radio"),
    ("/on-this-day", {"date": "01-01"}, "on_this_day"),
    ("/day", {"date": "2026-01-01"}, "day"),
    ("/day/years", {"month_day": "01-01"}, "day_years"),
    ("/same-time", {}, "same_time"),
]


@pytest.mark.parametrize(
    ("path", "query", "op"), SERVICE_READS, ids=[p for p, *_ in SERVICE_READS]
)
def test_a_service_wide_read_while_the_archive_is_away_is_503(out, path, query, op):
    """Not 200 and empty: "nothing here" for what could not be read."""
    with messages_away(out), capture_logs() as logs:
        r = get(f"{_R}{path}", **query)
    assert (r.status_code, r.json()) == (503, {"detail": "rooms_unlisted"})
    rejects = [e for e in logs if e["event"] == "memories.api.reject"]
    assert [(e["reason"], e["op"], e["listing"]) for e in rejects] == [
        ("rooms_unlisted", op, "messages_away")
    ]
    # back: the same read answers
    assert get(f"{_R}{path}", **query).status_code == 200


def test_the_service_wide_reject_is_info_once_per_change_of_state(out, monkeypatch):
    """A polled read (same-time, about once a minute) must not write a
    warning on every call while a drive is unplugged: info on the first
    reject of a state, then debug; a new state, or away again after the
    archive was back, is a new info line."""

    def levels(logs):
        return [
            (e["listing"], e["log_level"])
            for e in logs
            if e["event"] == "memories.api.reject"
        ]

    with messages_away(out), capture_logs() as logs:
        for _ in range(3):
            assert get(f"{_R}/same-time").status_code == 503
        assert get(f"{_R}/hub").status_code == 503  # another page, same state
    assert levels(logs) == [
        ("messages_away", "info"),
        ("messages_away", "debug"),
        ("messages_away", "debug"),
        ("messages_away", "debug"),
    ]
    assert get(f"{_R}/same-time").status_code == 200  # back: the state ends
    with capture_logs() as logs:
        with messages_away(out):
            get(f"{_R}/same-time")
        real = mi._listable
        monkeypatch.setattr(
            mi,
            "_listable",
            lambda p: None if p.name == "messages" else real(p),
        )
        get(f"{_R}/same-time")  # another state: scan_failed
        get(f"{_R}/same-time")
    assert levels(logs) == [
        ("messages_away", "info"),
        ("scan_failed", "info"),
        ("scan_failed", "debug"),
    ]


@pytest.mark.parametrize(
    ("path", "query", "op"), SERVICE_READS, ids=[p for p, *_ in SERVICE_READS]
)
def test_a_service_wide_read_of_a_gone_messages_folder_is_200(out, path, query, op):
    with messages_gone(out), capture_logs() as logs:
        r = get(f"{_R}{path}", **query)
    assert r.status_code == 200
    assert not [e for e in logs if e["event"] == "memories.api.reject"]


def test_a_service_wide_read_with_nothing_archived_is_200(empty_out):
    """Away with nothing indexed reads as nothing archived (no row says the
    service ever had rooms): the empty state, as before."""
    with unplugged(empty_out):
        r = get(f"/api/memories/{SERVICE}/hub")
    assert r.status_code == 200


def test_the_service_wide_check_opens_messages_once_when_it_is_there(out, monkeypatch):
    """One cheap check: no room is listed for it."""
    calls = []
    real = mi.os.scandir

    def counting(path):
        calls.append(str(path))
        return real(path)

    monkeypatch.setattr(mi.os, "scandir", counting)
    assert mi._archive_unlisted_sync(out / SVC_NAME) is None
    assert calls == [str(out / SVC_NAME / "messages")]


def test_a_person_found_in_a_listing_that_was_not_whole_is_served(out, monkeypatch):
    """One group folder that fails to list must not take her page down: she
    is in the listing, so her memoir is served."""
    real = mi._scan_rooms

    def failed_but_she_is_there(service_data_dir, *, fresh=True):
        rooms, _ = real(service_data_dir, fresh=fresh)
        return rooms, "failed"

    monkeypatch.setattr(mi, "_scan_rooms", failed_but_she_is_there)
    with capture_logs() as logs:
        r = get(f"/api/memories/{SERVICE}/memoir", member=MEMBER)
    assert r.status_code == 200
    assert not [e for e in logs if e["event"] == "memories.api.reject"]
    resolved = [e for e in logs if e["event"] == "memories_person_resolved"]
    assert [(e["found"], e["whole"]) for e in resolved] == [(True, False)]


# Every write keyed by a person: the routes of MEMBER_ROUTES that store or clear.
WRITE_ROUTES = [r for r in MEMBER_ROUTES if r[0] != "GET"]


@pytest.mark.parametrize(
    ("method", "path", "query", "body", "detail", "op"),
    WRITE_ROUTES,
    ids=[f"{m} {p.removeprefix(_R)}" for m, p, *_ in WRITE_ROUTES],
)
def test_a_write_for_a_person_found_in_a_listing_that_was_not_whole_is_503(
    out, monkeypatch, method, path, query, body, detail, op
):
    """She is in the listing, but the listing may lack some of her rooms: a
    write keyed from it would be stored under a short person key and lost.
    Refused with the route's "cannot be read just now", nothing written."""
    from backend.services.memories import covers, user_store

    real = mi._scan_rooms

    def failed_but_she_is_there(service_data_dir, *, fresh=True):
        rooms, _ = real(service_data_dir, fresh=fresh)
        return rooms, "failed"

    writes: list[str] = []

    def spy(name):
        async def write(*a, **kw):
            writes.append(name)

        return write

    for mod, name in (
        (user_store, "aset_recap_choice"),
        (user_store, "aclear_recap_choice"),
        (user_store, "aadd_note"),
        (covers, "set_cover_override"),
        (covers, "clear_cover_override"),
    ):
        monkeypatch.setattr(mod, name, spy(name))
    monkeypatch.setattr(mi, "_scan_rooms", failed_but_she_is_there)
    with capture_logs() as logs:
        r = _ask(method, path, query, body, MEMBER)
    assert (r.status_code, writes) == (503, [])
    assert r.json() == {"detail": detail}
    rejects = [e for e in logs if e["event"] == "memories.api.reject"]
    assert [(e["reason"], e["op"], e["found"]) for e in rejects] == [
        ("rooms_unlisted", op, True)
    ]
    resolved = [e for e in logs if e["event"] == "memories_person_resolved"]
    assert [(e["found"], e["whole"]) for e in resolved] == [(True, False)]


def test_an_unlisted_scan_never_answers_from_a_stored_whole_entry(out, monkeypatch):
    """The same people as a stored whole scan, from a listing that was not
    whole: no cache hit, 503."""
    assert get(f"/api/memories/{SERVICE}/recap/years").json() == {"years": [2026]}
    real = mi.list_members_checked

    async def same_people_not_whole(sdir):
        listed, _ = await real(sdir)
        return listed, False

    monkeypatch.setattr(mi, "list_members_checked", same_people_not_whole)
    with capture_logs() as logs:
        r = get(f"/api/memories/{SERVICE}/recap/years")
    assert (r.status_code, r.json()) == (503, {"detail": "recap_unreadable"})
    outcomes = [e["outcome"] for e in logs if e["event"] == "recap.years"]
    assert outcomes == ["uncacheable"]


# --- the recap_opened marker (background recap B3) --------------------------------


def opened_lines(logs, event):
    return [(e["service"], e["year"]) for e in logs if e["event"] == event]


def test_a_served_member_recap_marks_its_year_opened_once(out):
    assert not app_state.recap_opened(SERVICE, 2026)
    with capture_logs() as logs:
        r = get(f"/api/memories/{SERVICE}/recap/2026", member=MEMBER)
    assert r.status_code == 200
    assert app_state.recap_opened(SERVICE, 2026)
    # the first write only, by the service's code (never a name or a path)
    assert opened_lines(logs, "recap.opened_marked") == [(SERVICE, 2026)]
    first = app_state.get_prefs()[app_state.recap_opened_key(SERVICE, 2026)]
    with capture_logs() as logs:
        r = get(f"/api/memories/{SERVICE}/recap/2026", member=MEMBER)
    assert r.status_code == 200
    assert opened_lines(logs, "recap.opened_marked") == []  # nothing new
    assert app_state.get_prefs()[app_state.recap_opened_key(SERVICE, 2026)] == first


def test_the_marker_is_per_service_and_per_year(out):
    assert get(f"/api/memories/{SERVICE}/recap/2026", member=MEMBER).status_code == 200
    assert app_state.recap_opened(SERVICE, 2026)
    assert not app_state.recap_opened(SERVICE, 2025)
    assert not app_state.recap_opened("sakurazaka46", 2026)


def test_a_member_recap_route_spelled_in_capitals_marks_the_canonical_service(out):
    r = get(f"/api/memories/{SERVICE.upper()}/recap/2026", member=MEMBER)
    assert r.status_code == 200
    assert app_state.recap_opened(SERVICE, 2026)
    assert not app_state.recap_opened(SERVICE.upper(), 2026)


def test_a_404_marks_nothing(out):
    r = get(
        f"/api/memories/{SERVICE}/recap/2026",
        member=f"{SVC_NAME}/messages/99 誰か/1 誰か",
    )
    assert r.status_code == 404
    assert not app_state.recap_opened(SERVICE, 2026)


@pytest.mark.parametrize("failure", ["facts", "unlisted"])
def test_a_503_marks_nothing(out, monkeypatch, failure):
    with contextlib.ExitStack() as stack:
        if failure == "facts":
            fail_facts(monkeypatch)
        else:
            stack.enter_context(messages_away(out))
        r = get(f"/api/memories/{SERVICE}/recap/2026", member=MEMBER)
    assert r.status_code == 503
    assert not app_state.recap_opened(SERVICE, 2026)


def test_a_marker_write_that_fails_still_serves_the_recap(out, monkeypatch):
    import sqlite3

    async def boom(service, year, *, at=None):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(app_state, "amark_recap_opened", boom)
    with capture_logs() as logs:
        r = get(f"/api/memories/{SERVICE}/recap/2026", member=MEMBER)
    assert r.status_code == 200 and r.json()["tier"] == "full"
    failed = [e for e in logs if e["event"] == "recap.opened_mark_failed"]
    assert [
        (e["log_level"], e["service"], e["year"], e["error_type"]) for e in failed
    ] == [("warning", SERVICE, 2026, "OperationalError")]
    assert set(failed[0]) <= {
        "event",
        "log_level",
        "service",
        "year",
        "error_type",
        "logger",
        "timestamp",
        "thread_name",
    }  # no message text, no path
    assert opened_lines(logs, "recap.opened_marked") == []


def test_the_preparation_of_a_member_does_not_mark(out):
    import asyncio

    from backend.services.memories import recap

    svc = out / SVC_NAME

    async def prepare():
        summaries, whole = await mi.list_members_checked(svc)
        assert whole and summaries
        return await recap.prep_member_recap(
            SERVICE, svc, summaries[0], 2026, now=FINAL
        )

    with time_machine.travel(FINAL, tick=False):
        asyncio.run(prepare())
    assert not app_state.recap_opened(SERVICE, 2026)
