"""Memories core-wave HTTP API (``backend/api/memories.py``): binder, memoir, ...

Later core tasks append their route tests here.
"""

from __future__ import annotations

from datetime import datetime, timezone
from unittest.mock import patch

import pytest
import time_machine
from fastapi.testclient import TestClient

from backend.main import app
from backend.services import app_state
from backend.services.memories import index as mi
from backend.tests.memories_archive import msg, write_room, write_side_inputs

client = TestClient(app)
SERVICE = "hinatazaka46"
SVC_NAME = "日向坂46"
ROOM = "messages/34 空野 ひかり/58 空野 ひかり"
MEMBER = f"{SVC_NAME}/{ROOM}"
NOW = datetime(2026, 11, 10, 3, 0, tzinfo=timezone.utc)
WORDS = "メリークリスマス🎄 ありがとう"


@pytest.fixture
def out(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    app_state.set_db_path(tmp_path / "app.db")
    app_state.init_db()
    svc = tmp_path / "out" / SVC_NAME
    write_room(
        svc,
        "34 空野 ひかり",
        "58 空野 ひかり",
        [
            msg(1, "2024-07-24T03:00:00Z", content="はじめまして"),
            msg(2, "2024-12-24T11:00:00Z", content=WORDS),
        ],
        letters=[{"id": 1, "text": "手紙", "created_at": "2024-08-01T00:00:00Z"}],
    )
    write_side_inputs(svc, sub_starts={"34": "2024-07-24"})
    with patch("backend.api.memories.get_output_dir", return_value=svc.parent):
        yield svc.parent


def get(url, **params):
    with time_machine.travel(NOW, tick=False):
        return client.get(url, params=params)


def test_cards_happy_path(out):
    r = get(f"/api/memories/{SERVICE}/memoir/cards", member=MEMBER)
    assert r.status_code == 200
    body = r.json()
    assert body["progress"]["earned"] >= 1
    cards = {card["key"]: card for sh in body["shelves"] for card in sh["cards"]}
    assert cards["first.message"]["face"]["member_path"] == MEMBER
    assert cards["special.christmas"]["face"]["text"] == WORDS
    assert cards["anniv.y1"]["date"] == "2025-07-24"  # today comes from the clock


def test_cards_traversal_is_400(out):
    for bad in ("../../etc/passwd", f"{SVC_NAME}/../../x"):
        r = get(f"/api/memories/{SERVICE}/memoir/cards", member=bad)
        assert r.status_code == 400


def test_cards_unknown_member_is_404(out):
    (out / SVC_NAME / "messages" / "99 x" / "98 x").mkdir(parents=True)
    r = get(
        f"/api/memories/{SERVICE}/memoir/cards", member=f"{SVC_NAME}/messages/99 x/98 x"
    )
    assert r.status_code == 404
    (out / "櫻坂46" / "messages" / "1 x" / "2 x").mkdir(parents=True)
    r = get(f"/api/memories/{SERVICE}/memoir/cards", member="櫻坂46/messages/1 x/2 x")
    assert r.status_code == 404


def test_cards_unknown_service_is_400(out):
    r = get("/api/memories/nope/memoir/cards", member=MEMBER)
    assert r.status_code == 400


def test_cards_member_is_required(out):
    assert get(f"/api/memories/{SERVICE}/memoir/cards").status_code == 422


def test_cards_json_has_no_absolute_paths(out):
    r = get(f"/api/memories/{SERVICE}/memoir/cards", member=MEMBER)
    text = r.text
    assert str(out) not in text
    assert str(out).replace("\\", "/") not in text


# --- memoir: list, header, names, timeline (C3) ------------------------------------


@pytest.fixture
def no_oshi(monkeypatch):
    from backend.services.memories import oshi as oshi_mod

    async def fake(service):
        return set()

    monkeypatch.setattr(oshi_mod, "oshi_names", fake)


def test_memoir_members_happy_path(out, no_oshi):
    r = get(f"/api/memories/{SERVICE}/memoir/members")
    assert r.status_code == 200
    (row,) = r.json()["members"]
    assert row["member_path"] == MEMBER and row["oshi"] is False
    assert row["progress"]["earned"] >= 1
    assert str(out) not in r.text


def test_memoir_members_unknown_service_is_400(out):
    assert get("/api/memories/nope/memoir/members").status_code == 400


def test_memoir_header_happy_path(out):
    r = get(f"/api/memories/{SERVICE}/memoir", member=MEMBER)
    assert r.status_code == 200
    body = r.json()
    assert body["member_path"] == MEMBER
    # the recap's model of 2024: two messages, the silence between them is
    # inferred as not subscribed, the period runs on from 12-24 to the year's
    # end; 2025 and 2026 hold no message of hers, so they count no day:
    # 07-24 and 12-24 .. 12-31
    assert body["chips"]["subscription_days"] == 9
    assert body["chips"]["nickname_count"] is None


def test_memoir_names_happy_path_and_year(out):
    r = get(f"/api/memories/{SERVICE}/memoir/names", member=MEMBER)
    assert r.status_code == 200 and r.json() == {"years": [], "items": []}
    r = get(f"/api/memories/{SERVICE}/memoir/names", member=MEMBER, year=2024)
    assert r.status_code == 200
    r = get(f"/api/memories/{SERVICE}/memoir/names", member=MEMBER, year="x")
    assert r.status_code == 422
    r = get(f"/api/memories/{SERVICE}/memoir/names", member=MEMBER, year=2019)
    assert r.status_code == 400  # outside the recap range, like the recap routes


def test_memoir_timeline_happy_path(out):
    r = get(f"/api/memories/{SERVICE}/memoir/timeline", member=MEMBER)
    assert r.status_code == 200
    months = r.json()["months"]
    assert months[0] == {"month": "2024-07", "count": 1}
    assert months[-1] == {"month": "2024-12", "count": 1}
    assert len(months) == 6
    r = get(f"/api/memories/{SERVICE}/memoir/timeline/2024-12", member=MEMBER)
    assert r.status_code == 200
    body = r.json()
    assert body["count"] == 1 and body["messages"]["top"]["text"] == WORDS
    assert str(out) not in r.text


@pytest.mark.parametrize("month", ["2024-13", "2024-7", "24-07", "2024-00", "x"])
def test_memoir_timeline_bad_month_is_400(out, month):
    r = get(f"/api/memories/{SERVICE}/memoir/timeline/{month}", member=MEMBER)
    assert r.status_code == 400


def test_memoir_timeline_month_outside_range_is_404(out):
    r = get(f"/api/memories/{SERVICE}/memoir/timeline/2025-01", member=MEMBER)
    assert r.status_code == 404


MEMBER_ROUTES = (
    "memoir",
    "memoir/names",
    "memoir/timeline",
    "memoir/timeline/2024-12",
)


@pytest.mark.parametrize("route", MEMBER_ROUTES)
def test_memoir_member_routes_validate_member(out, route):
    url = f"/api/memories/{SERVICE}/{route}"
    assert get(url, member="../../etc/passwd").status_code == 400
    assert get(url, member=f"{SVC_NAME}/../../x").status_code == 400
    (out / SVC_NAME / "messages" / "99 x" / "98 x").mkdir(parents=True, exist_ok=True)
    assert get(url, member=f"{SVC_NAME}/messages/99 x/98 x").status_code == 404
    (out / "櫻坂46" / "messages" / "1 x" / "2 x").mkdir(parents=True, exist_ok=True)
    assert get(url, member="櫻坂46/messages/1 x/2 x").status_code == 404
    assert get(f"/api/memories/nope/{route}", member=MEMBER).status_code == 400
    assert get(url).status_code == 422


# --- On This Day and the day view (C4) ------------------------------------------------


def test_on_this_day_happy_path(out, no_oshi):
    r = get(f"/api/memories/{SERVICE}/on-this-day", date="12-24")
    assert r.status_code == 200
    body = r.json()
    assert body["month_day"] == "12-24"
    years = {y["year"]: y for y in body["years"]}
    assert list(years) == [2024, 2025]  # 2026-12-24 is still ahead
    assert years[2024]["preview"][0]["text"] == WORDS
    assert years[2025] == {"year": 2025, "has_messages": False}
    assert str(out) not in r.text


def test_on_this_day_defaults_to_today_in_jst(out, no_oshi):
    r = get(f"/api/memories/{SERVICE}/on-this-day")
    assert r.status_code == 200 and r.json()["month_day"] == "11-10"


@pytest.mark.parametrize("bad", ["2024-12-24", "12/24", "1224", "13-01", "02-30", "x"])
def test_on_this_day_bad_date_is_400(out, bad):
    r = get(f"/api/memories/{SERVICE}/on-this-day", date=bad)
    assert r.status_code == 400


def test_on_this_day_unknown_service_is_400(out):
    assert get("/api/memories/nope/on-this-day", date="12-24").status_code == 400


def test_day_happy_path_and_member(out, no_oshi):
    r = get(f"/api/memories/{SERVICE}/day", date="2024-12-24")
    assert r.status_code == 200
    body = r.json()
    assert body["date"] == "2024-12-24" and body["other_services"] == []
    (m,) = body["messages"]
    assert m["text"] == WORDS and m["member_path"] == MEMBER
    assert body["members"][0]["member_path"] == MEMBER
    r = get(f"/api/memories/{SERVICE}/day", date="2024-12-24", member=MEMBER)
    assert r.status_code == 200 and len(r.json()["messages"]) == 1
    assert str(out) not in r.text


def test_day_others_flag_parsing(out, no_oshi):
    write_room(
        out / "櫻坂46",
        "1 誰か",
        "2 誰か",
        [msg(1, "2024-12-24T01:00:00Z", content="櫻坂")],
    )
    url = f"/api/memories/{SERVICE}/day"
    for on in ("1", "true"):
        body = get(url, date="2024-12-24", others=on).json()
        assert body["other_services"] == ["sakurazaka46"]
        assert [m["service"] for m in body["messages"]] == [
            "sakurazaka46",
            SERVICE,
        ]
    for off in ("0", "false"):
        assert get(url, date="2024-12-24", others=off).json()["other_services"] == []
    assert get(url, date="2024-12-24").json()["other_services"] == []
    assert get(url, date="2024-12-24", others="maybe").status_code == 400
    # others is ignored for one member
    body = get(url, date="2024-12-24", others=1, member=MEMBER).json()
    assert body["other_services"] == []


@pytest.mark.parametrize(
    "bad", ["12-24", "2024-13-01", "2024-02-30", "2024/12/24", "20241224", "x"]
)
def test_day_bad_date_is_400(out, bad):
    assert get(f"/api/memories/{SERVICE}/day", date=bad).status_code == 400


def test_day_validates_member_and_service(out):
    url = f"/api/memories/{SERVICE}/day"
    assert get(url).status_code == 422
    assert get(url, date="2024-12-24", member="../../etc/passwd").status_code == 400
    assert get(url, date="2024-12-24", member=f"{SVC_NAME}/../../x").status_code == 400
    (out / "櫻坂46" / "messages" / "1 x" / "2 x").mkdir(parents=True, exist_ok=True)
    r = get(url, date="2024-12-24", member="櫻坂46/messages/1 x/2 x")
    assert r.status_code == 404
    assert get("/api/memories/nope/day", date="2024-12-24").status_code == 400


# --- album (C5) ------------------------------------------------------------------------


def test_album_members_happy_path(out, no_oshi):
    r = get(f"/api/memories/{SERVICE}/album/members")
    assert r.status_code == 200
    assert r.json() == {"total": 0, "members": []}  # text only: nobody is listed
    assert get("/api/memories/nope/album/members").status_code == 400


def test_album_months_member_optional_and_kind(out, no_oshi):
    url = f"/api/memories/{SERVICE}/album/months"
    assert get(url).json() == {"months": []}
    for kind in ("all", "picture", "video", "favorite"):
        r = get(url, kind=kind, member=MEMBER)
        assert r.status_code == 200 and r.json() == {"months": []}
    for bad in ("voice", "ALL", ""):
        assert get(url, kind=bad).status_code == 400


def test_album_month_route(out, no_oshi):
    url = f"/api/memories/{SERVICE}/album/month/2024-12"
    r = get(url)
    assert r.status_code == 200
    assert r.json() == {"month": "2024-12", "items": [], "bursts": []}
    assert get(url, member=MEMBER, kind="picture").status_code == 200
    assert get(url, kind="nope").status_code == 400


@pytest.mark.parametrize("month", ["2024-13", "2024-7", "24-07", "2024-00", "x"])
def test_album_month_bad_month_is_400(out, month):
    r = get(f"/api/memories/{SERVICE}/album/month/{month}")
    assert r.status_code == 400


def test_album_colors_route(out, no_oshi):
    r = get(f"/api/memories/{SERVICE}/album/colors")
    assert r.status_code == 200 and r.json() == {"colors": {}}
    r = get(f"/api/memories/{SERVICE}/album/colors", member=MEMBER)
    assert r.status_code == 200 and r.json() == {"colors": {}}


ALBUM_ROUTES = ("album/months", "album/month/2024-12", "album/colors")


@pytest.mark.parametrize("route", ALBUM_ROUTES)
def test_album_routes_validate_member(out, no_oshi, route):
    url = f"/api/memories/{SERVICE}/{route}"
    assert get(url, member="../../etc/passwd").status_code == 400
    assert get(url, member=f"{SVC_NAME}/../../x").status_code == 400
    (out / SVC_NAME / "messages" / "99 x" / "98 x").mkdir(parents=True, exist_ok=True)
    assert get(url, member=f"{SVC_NAME}/messages/99 x/98 x").status_code == 404
    (out / "櫻坂46" / "messages" / "1 x" / "2 x").mkdir(parents=True, exist_ok=True)
    assert get(url, member="櫻坂46/messages/1 x/2 x").status_code == 404
    assert get(f"/api/memories/nope/{route}").status_code == 400


@pytest.fixture
def album_out(out, monkeypatch):
    from PIL import Image

    from backend.services.memories import people

    svc = out / SVC_NAME
    write_room(
        svc,
        "34 空野 ひかり",
        "58 空野 ひかり",
        [
            msg(1, "2024-07-24T03:00:00Z", content="はじめまして"),
            msg(2, "2024-12-24T11:00:00Z", content=WORDS),
            msg(
                3,
                "2024-12-24T11:01:00Z",
                "picture",
                fav=True,
                media_file=f"{ROOM}/picture/3.jpg".replace("/", "\\"),
            ),
        ],
    )
    (svc / ROOM / "picture").mkdir(exist_ok=True)
    Image.new("RGB", (60, 40), (220, 30, 30)).save(svc / ROOM / "picture" / "3.jpg")
    monkeypatch.setattr(people, "output_dir", lambda: out)
    return out


def test_album_routes_with_photos(album_out, no_oshi):
    base = f"/api/memories/{SERVICE}/album"
    r = get(f"{base}/members")
    assert r.json()["total"] == 1 and r.json()["members"][0]["member_path"] == MEMBER
    r = get(f"{base}/months", member=MEMBER)
    (month,) = r.json()["months"]
    assert month["month"] == "2024-12" and month["count"] == 1
    assert month["cover"]["caption"] == WORDS and month["cover_rule"] == "favorite"
    assert month["cover_color"].startswith("#")
    texts = [r.text]
    r = get(f"{base}/month/2024-12")
    (item,) = r.json()["items"]
    assert item["media_file"] == f"{ROOM}/picture/3.jpg"
    assert item["media_url"].startswith("/api/content/media/")
    texts.append(r.text)
    r = get(f"{base}/colors", member=MEMBER)
    assert r.json()["colors"]["2024-12"].startswith("#")
    texts.append(r.text)
    for text in texts:
        assert str(album_out) not in text
        assert str(album_out).replace("\\", "/") not in text


# --- favorites board and hub (C6) --------------------------------------------------


@pytest.fixture
def fav_out(out):
    svc = out / SVC_NAME
    write_room(
        svc,
        "34 空野 ひかり",
        "58 空野 ひかり",
        [
            msg(1, "2024-07-24T03:00:00Z", content="はじめまして"),
            msg(2, "2024-12-24T11:00:00Z", content=WORDS, fav=True),
            msg(3, "2024-11-10T03:00:00Z", content="二年前の今日"),
        ],
    )
    app_state.record_favorite(
        SERVICE, 2, True, at=datetime(2026, 1, 1, tzinfo=timezone.utc)
    )
    return out


def test_favorites_route(fav_out, no_oshi):
    url = f"/api/memories/{SERVICE}/favorites"
    r = get(url)
    assert r.status_code == 200
    body = r.json()
    assert body["total"] == 1 and body["members"][0]["member_path"] == MEMBER
    (item,) = body["items"]
    assert item["text"] == WORDS and item["favorited_at"].startswith("2026-01-01")
    assert get(url, member=MEMBER).json()["items"][0]["id"] == 2
    assert str(fav_out) not in r.text


def test_favorites_route_validates_member(fav_out, no_oshi):
    url = f"/api/memories/{SERVICE}/favorites"
    assert get(url, member="../../etc/passwd").status_code == 400
    assert get(url, member=f"{SVC_NAME}/../../x").status_code == 400
    (fav_out / SVC_NAME / "messages" / "99 x" / "98 x").mkdir(parents=True)
    assert get(url, member=f"{SVC_NAME}/messages/99 x/98 x").status_code == 404
    (fav_out / "櫻坂46" / "messages" / "1 x" / "2 x").mkdir(parents=True)
    assert get(url, member="櫻坂46/messages/1 x/2 x").status_code == 404
    assert get("/api/memories/nope/favorites").status_code == 400


def test_hub_route(fav_out, no_oshi):
    r = get(f"/api/memories/{SERVICE}/hub")
    assert r.status_code == 200
    body = r.json()
    otd = body["on_this_day"]
    assert otd["rule"] == "today" and otd["years_ago"] == 2  # today from the clock
    assert otd["message"]["text"] == "二年前の今日" and otd["member_path"] == MEMBER
    assert body["counts"] == {
        "album": 0,
        "members": 1,
        "favorites": 1,
        "voices": 0,
        "days": 3,
    }
    assert body["countdown"]["kind"] == "anniversary"
    assert body["countdown"]["date"] == "2027-07-24" and body["countdown"]["years"] == 3
    assert body["capsule"] is None and body["gacha_left"] == 3
    assert body["same_time"]["message"]["id"] in {1, 3}  # 12:00 JST, like now
    assert str(fav_out) not in r.text
    assert get("/api/memories/nope/hub").status_code == 400


def test_memoir_timeline_month_whose_facts_failed_is_503(out, monkeypatch):
    """0.5.1 L9: a failed fact query is not "Month not found": 503 with the
    real cause in the breadcrumb (the page shows its gentle error with Retry)."""
    import sqlite3

    from structlog.testing import capture_logs

    from backend.services.memories import facts as mf

    def locked(*a, **k):
        raise sqlite3.OperationalError("disk I/O error")

    monkeypatch.setattr(mf, "facts_in_range", locked)
    with capture_logs() as logs:
        r = get(f"/api/memories/{SERVICE}/memoir/timeline/2024-12", member=MEMBER)
    assert r.status_code == 503 and r.json()["detail"] == "month_unreadable"
    reasons = [
        e.get("reason")
        for e in logs
        if e["event"] in ("memories_skip", "memories.api.reject")
    ]
    assert "facts_read_failed" in reasons and "month_out_of_range" not in reasons
    monkeypatch.undo()
    assert (
        get(
            f"/api/memories/{SERVICE}/memoir/timeline/2024-12", member=MEMBER
        ).status_code
        == 200
    )
