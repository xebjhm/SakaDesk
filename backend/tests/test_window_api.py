"""POST /api/window/fullscreen hands the request to the desktop layer."""

from fastapi.testclient import TestClient

from backend.main import app
from backend.services import desktop_bridge

client = TestClient(app)


def test_reports_not_applied_without_a_window():
    desktop_bridge.set_fullscreen_handler(None)
    resp = client.post("/api/window/fullscreen", json={"on": True})
    assert resp.status_code == 200
    assert resp.json() == {"applied": False}


def test_hands_the_request_to_the_window():
    seen: list[bool] = []
    desktop_bridge.set_fullscreen_handler(lambda on: seen.append(on) or True)
    try:
        assert client.post("/api/window/fullscreen", json={"on": True}).json() == {
            "applied": True
        }
        assert client.post("/api/window/fullscreen", json={"on": False}).json() == {
            "applied": True
        }
    finally:
        desktop_bridge.set_fullscreen_handler(None)
    assert seen == [True, False]


def test_rejects_anything_but_a_boolean():
    for body in ({"on": "yes"}, {"on": 1}, {}):
        assert client.post("/api/window/fullscreen", json=body).status_code == 422
