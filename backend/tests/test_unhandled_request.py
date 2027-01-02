"""A request that fails with an unhandled error leaves one line and a coded 500."""

import json
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

from backend import main as backend_main
from backend.api.errors import unhandled_request_handler
from backend.main import app

PRIVATE = "C:\\Users\\花子\\messages.json"


def test_unhandled_request_error_logs_the_route_template():
    async def boom(name: str):
        raise RuntimeError(f"{PRIVATE} {name}")

    app.add_api_route("/boom/{name}", boom)
    route = app.router.routes.pop()
    app.router.routes.insert(0, route)  # before the SPA's catch-all, if built
    try:
        client = TestClient(app, raise_server_exceptions=False)
        with capture_logs() as logs:
            response = client.get("/boom/月丘みのり?token=ひみつ")
    finally:
        app.router.routes.remove(route)

    assert response.status_code == 500
    assert response.json() == {"detail": "Internal Server Error", "code": "internal"}
    (line,) = [e for e in logs if e["event"] == "unhandled_request_error"]
    assert line["method"] == "GET"
    assert line["route"] == "/boom/{name}"
    assert line["error_type"] == "RuntimeError"
    assert line["origin"].endswith(":boom")
    assert ":boom:" in line["trace"]
    dumped = json.dumps(logs, default=str, ensure_ascii=False)
    for private in ("花子", "月丘", "ひみつ", "Users"):
        assert private not in dumped


@pytest.mark.asyncio
async def test_a_request_that_matched_no_route_gets_a_placeholder():
    request = SimpleNamespace(method="GET", scope={"path": f"/{PRIVATE}"})
    with capture_logs() as logs:
        response = await unhandled_request_handler(request, OSError(PRIVATE))
    assert response.status_code == 500
    (line,) = logs
    assert line["route"] == "unmatched" and line["error_type"] == "OSError"
    assert "花子" not in repr(logs)


def test_an_error_inside_middleware_is_answered_and_logged(monkeypatch):
    def broken(_origin: str, _host: str) -> bool:
        raise RuntimeError(PRIVATE)

    monkeypatch.setattr(backend_main, "_is_own_origin", broken)  # in api_guard
    client = TestClient(app, raise_server_exceptions=False)
    with capture_logs() as logs:
        response = client.get("/api/settings", headers={"origin": "http://testserver"})

    assert response.status_code == 500
    assert response.json() == {"detail": "Internal Server Error", "code": "internal"}
    (line,) = [e for e in logs if e["event"] == "unhandled_request_error"]
    assert line["route"] == "unmatched" and line["error_type"] == "RuntimeError"
    assert "花子" not in json.dumps(logs, default=str, ensure_ascii=False)
