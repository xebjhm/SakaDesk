"""Sending a kept report: the same bytes, one request, an honest outcome.

The receiver is stood in with ``respx``; no request reaches a network."""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone

import httpx
import pytest
import respx
import time_machine
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

from backend.api import report
from backend.main import app
from backend.services import report_payload, report_sender

client = TestClient(app)

T0 = datetime(2026, 12, 30, 3, 0, tzinfo=timezone.utc)
RECEIVER = "https://receiver.invalid/api/report"
REF = "R-7K2M"
NICK = "そらまめ🌻"
CONTACT = f"{NICK} hana@example.com"
DRAFT = {
    "kind": "idea",
    "area": "memories",
    "text": f"{NICK} です。思い出をもっと見たいです📮 café",
    "contact": CONTACT,
    "locale": "zh-TW",
}
# Not what the app itself would write: a rebuilt payload could not match it.
KEPT = '{ "text" : "そのまま届く🎧",\n  "schema":1 }'.encode("utf-8")


@pytest.fixture(autouse=True)
def kept_reports(monkeypatch):
    """No kept preview from another test, a known version, a configured receiver."""
    monkeypatch.setattr(report, "APP_VERSION", "9.8.7")
    monkeypatch.setattr(report, "REPORT_RECEIVER_URL", RECEIVER)
    report_payload.previews.clear()
    report._sending.clear()
    yield
    assert not report._sending
    report_payload.previews.clear()


@pytest.fixture
def receiver():
    """The receiver's route. Any request to another address is refused by ``respx``."""
    with respx.mock(assert_all_called=False) as router:
        yield router.post(RECEIVER)


def _keep(body: bytes = KEPT) -> str:
    return report_payload.previews.put(body)[0]


def _send(preview_id: str) -> dict:
    response = client.post("/api/report/send", json={"id": preview_id})
    assert response.status_code == 200, response.text
    return response.json()


def _report_events(logs: list) -> list:
    return [e for e in logs if e["event"].startswith("report_")]


def _not_sent(outcome: str, status: int | None, error_type: str | None) -> dict:
    return {
        "event": "report_not_sent",
        "outcome": outcome,
        "status": status,
        "error_type": error_type,
        "log_level": "warning",
    }


# --- What goes out ---


def test_the_previewed_bytes_are_the_sent_bytes(receiver, monkeypatch):
    """From the page's draft to the receiver, through both routes."""
    monkeypatch.setattr(report, "_get_username", lambda: "alice")
    monkeypatch.setattr(report, "_get_nicknames", lambda: [NICK])
    monkeypatch.setattr(report, "_get_output_dir", lambda: "D:\\保管庫\\Saka")
    monkeypatch.setattr(report, "_indexed_output_dirs", lambda: [])
    receiver.respond(201, json={"ref": REF})

    preview = client.post("/api/report/preview", json=DRAFT).json()
    assert not receiver.called
    # A payload built again now would differ.
    monkeypatch.setattr(report, "APP_VERSION", "0.0.1")
    monkeypatch.setattr(report, "_get_nicknames", lambda: [])

    assert _send(preview["id"]) == {"outcome": "sent", "ref": REF}
    assert receiver.call_count == 1
    assert receiver.calls.last.request.content == preview["body"].encode("utf-8")


def test_send_posts_the_attachment_bytes_unchanged(receiver, monkeypatch, tmp_path):
    trail = tmp_path / "report_trail.log"
    trail.write_text('{"event": "同期"}\n', encoding="utf-8")
    monkeypatch.setenv("SAKADESK_DATA_DIR", str(tmp_path / "appdata"))
    monkeypatch.setattr(report, "get_logs_dir", lambda: tmp_path)
    monkeypatch.setattr(report, "_get_username", lambda: "tester")
    monkeypatch.setattr(report, "_home_text", lambda: "C:\\Users\\tester")
    monkeypatch.setattr(report, "_get_nicknames", lambda: [NICK])
    monkeypatch.setattr(report, "_get_output_dir", lambda: "D:\\保管庫\\Saka")
    monkeypatch.setattr(report, "_lost_settings", lambda: None)
    monkeypatch.setattr(report.memory_index, "_db_path", tmp_path / "index.db")
    receiver.respond(201, json={"ref": REF})

    draft = {**DRAFT, "attach": True}
    preview = client.post("/api/report/preview", json=draft).json()
    assert preview["attachment"] == "attached"
    kept = report_payload.previews.get(preview["id"])
    assert kept is not None and "同期".encode("utf-8") in kept
    # Logs read again now would differ.
    trail.write_text('{"event": "あとから"}\n', encoding="utf-8")

    assert _send(preview["id"]) == {"outcome": "sent", "ref": REF}
    assert receiver.call_count == 1
    assert receiver.calls.last.request.content == kept


def test_the_kept_bytes_go_out_untouched(receiver):
    receiver.respond(201, json={"ref": REF})
    _send(_keep())
    assert receiver.calls.last.request.content == KEPT


def test_the_headers_say_the_app_and_nothing_about_the_person(receiver):
    receiver.respond(201, json={"ref": REF})
    _send(_keep())

    headers = receiver.calls.last.request.headers
    assert headers["content-type"] == "application/json; charset=utf-8"
    assert headers["user-agent"] == "SakaDesk/9.8.7"
    assert set(headers) == {
        "host",
        "accept",
        "accept-encoding",
        "connection",
        "content-type",
        "content-length",
        "user-agent",
    }


# --- The outcomes ---


@pytest.mark.parametrize("ref", ["R-7K2M", "R-abcd1234"])
def test_a_201_with_a_reference_is_sent_and_no_longer_kept(receiver, ref):
    receiver.respond(201, json={"ref": ref})
    preview_id = _keep()

    with capture_logs() as logs:
        assert _send(preview_id) == {"outcome": "sent", "ref": ref}
        assert _send(preview_id) == {"outcome": "expired"}

    assert receiver.call_count == 1
    assert len(report_payload.previews) == 0
    assert _report_events(logs) == [
        {"event": "report_sent", "status": 201, "log_level": "info"},
        {"event": "report_preview_expired", "at": "send", "log_level": "info"},
    ]


@pytest.mark.parametrize(
    ("answer", "outcome", "status", "error_type"),
    [
        (httpx.Response(201, json={}), "way_out", 201, "no_usable_ref"),
        (httpx.Response(201, json={"ref": None}), "way_out", 201, "no_usable_ref"),
        (httpx.Response(201, json={"ref": "R-7K2"}), "way_out", 201, "no_usable_ref"),
        (
            httpx.Response(201, json={"ref": "R-123456789"}),
            "way_out",
            201,
            "no_usable_ref",
        ),
        (
            httpx.Response(201, json={"ref": "R-7K2M\n"}),
            "way_out",
            201,
            "no_usable_ref",
        ),
        (
            httpx.Response(201, json={"ref": "R-７Ｋ２Ｍ"}),
            "way_out",
            201,
            "no_usable_ref",
        ),
        (httpx.Response(201, json=["R-7K2M"]), "way_out", 201, "no_usable_ref"),
        (httpx.Response(201, text="受付 R-7K2M"), "way_out", 201, "no_usable_ref"),
        (httpx.Response(201, content=b"\xff\xfe\x00"), "way_out", 201, "no_usable_ref"),
        (httpx.Response(200, json={"ref": REF}), "way_out", 200, None),
        (httpx.Response(400), "way_out", 400, None),
        (httpx.Response(404), "way_out", 404, None),
        (httpx.Response(413), "way_out", 413, None),
        (httpx.Response(500), "way_out", 500, None),
        (httpx.Response(429), "later", 429, None),
        (httpx.Response(503), "later", 503, None),
        (httpx.ConnectTimeout, "later", None, "ConnectTimeout"),
        (httpx.ReadTimeout, "later", None, "ReadTimeout"),
        (httpx.ConnectError, "later", None, "ConnectError"),
        (httpx.RemoteProtocolError, "later", None, "RemoteProtocolError"),
        (httpx.UnsupportedProtocol, "way_out", None, "UnsupportedProtocol"),
    ],
)
def test_anything_else_is_not_sent_and_stays_kept(
    receiver, answer, outcome, status, error_type
):
    receiver.mock(side_effect=[answer, httpx.Response(201, json={"ref": REF})])
    preview_id = _keep()

    with capture_logs() as logs:
        assert _send(preview_id) == {"outcome": outcome}
    assert receiver.call_count == 1  # no retry
    assert _report_events(logs) == [_not_sent(outcome, status, error_type)]

    # Try again: the person's own second press sends the same bytes.
    assert _send(preview_id) == {"outcome": "sent", "ref": REF}
    assert [c.request.content for c in receiver.calls] == [KEPT, KEPT]


def test_a_redirect_is_not_followed():
    with respx.mock(assert_all_called=False) as router:
        first = router.post(RECEIVER).respond(
            307, headers={"Location": "https://elsewhere.invalid/"}
        )
        second = router.route(host="elsewhere.invalid").respond(201, json={"ref": REF})
        with capture_logs() as logs:
            assert _send(_keep()) == {"outcome": "way_out"}

    assert (first.call_count, second.call_count) == (1, 0)
    assert _report_events(logs) == [_not_sent("way_out", 307, None)]


def test_an_answer_that_never_ends_stops_at_the_time_limit(receiver, monkeypatch):
    assert report_sender.SEND_TIMEOUT_S == 10
    monkeypatch.setattr(report_sender, "SEND_TIMEOUT_S", 0.05)

    async def silent(request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(30)
        return httpx.Response(201, json={"ref": REF})

    receiver.mock(side_effect=silent)
    with capture_logs() as logs:
        assert _send(_keep()) == {"outcome": "later"}
    assert _report_events(logs) == [_not_sent("later", None, "TimeoutError")]


# --- No request at all ---


def test_without_an_address_there_is_no_client_and_no_request(receiver, monkeypatch):
    def no_client(*args, **kwargs):
        raise AssertionError("a client was created")

    monkeypatch.setattr(report, "REPORT_RECEIVER_URL", None)
    monkeypatch.setattr(report_sender.httpx, "AsyncClient", no_client)
    preview_id = _keep()

    with capture_logs() as logs:
        assert _send(preview_id) == {"outcome": "way_out"}

    assert not receiver.called
    assert report_payload.previews.get(preview_id) == KEPT
    assert _report_events(logs) == [_not_sent("way_out", None, "no_receiver")]


def test_an_unknown_id_is_expired(receiver):
    with capture_logs() as logs:
        assert _send("nope") == {"outcome": "expired"}
    assert not receiver.called
    assert _report_events(logs) == [
        {"event": "report_preview_expired", "at": "send", "log_level": "info"}
    ]


@pytest.mark.parametrize(
    "body", ['{"id": ["秘"]}', '{"id": 5}', "{}", '["秘"]', '"秘"', "null", "", "{秘"]
)
@pytest.mark.parametrize("url", [RECEIVER, None])
def test_a_body_without_an_id_is_refused_without_an_echo(
    receiver, monkeypatch, body, url
):
    monkeypatch.setattr(report, "REPORT_RECEIVER_URL", url)
    with capture_logs() as logs:
        response = client.post(
            "/api/report/send",
            content=body.encode("utf-8"),
            headers={"Content-Type": "application/json"},
        )

    assert response.status_code == 400
    assert response.json() == {
        "detail": "Report send refused",
        "code": "invalid_request",
    }
    assert not receiver.called
    assert _report_events(logs) == [
        {
            "event": "report_send_refused",
            "reason": "invalid_request",
            "log_level": "info",
        }
    ]


def test_a_preview_can_be_sent_for_ten_minutes(receiver):
    receiver.respond(503)
    with time_machine.travel(T0, tick=False):
        preview_id = _keep()
    with time_machine.travel(T0 + timedelta(minutes=9, seconds=59), tick=False):
        assert _send(preview_id) == {"outcome": "later"}
    with time_machine.travel(T0 + timedelta(minutes=10), tick=False):
        assert _send(preview_id) == {"outcome": "expired"}
    assert receiver.call_count == 1


# --- Two at the same moment ---


@pytest.mark.parametrize(
    ("status", "expected"),
    [
        (201, {"outcome": "sent", "ref": REF}),
        (503, {"outcome": "later", "ref": None}),
    ],
)
def test_two_sends_at_the_same_moment_make_one_request(receiver, status, expected):
    async def slow(request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(0.05)
        return httpx.Response(status, json={"ref": REF})

    receiver.mock(side_effect=slow)
    wanted = {"id": _keep()}

    async def both() -> list[report.SendResponse]:
        return await asyncio.gather(
            report.send_report(wanted), report.send_report(wanted)
        )

    with capture_logs() as logs:
        answers = asyncio.run(both())

    assert [a.model_dump() for a in answers] == [expected, expected]
    assert receiver.call_count == 1
    assert [e["event"] for e in _report_events(logs)].count("report_send_joined") == 1


def test_a_caller_that_goes_away_does_not_stop_the_send(receiver):
    """The bytes may be on their way: the report must end as sent or not sent."""

    async def slow(request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(0.05)
        return httpx.Response(201, json={"ref": REF})

    receiver.mock(side_effect=slow)
    wanted = {"id": _keep()}

    async def leave_and_return() -> report.SendResponse:
        first = asyncio.create_task(report.send_report(wanted))
        await asyncio.sleep(0.01)
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first
        return await report.send_report(wanted)

    answer = asyncio.run(leave_and_return())
    assert (answer.outcome, answer.ref) == ("sent", REF)
    assert receiver.call_count == 1


# --- Logs ---


def test_the_logs_never_hold_the_report_the_reference_or_the_address(receiver):
    receiver.mock(
        side_effect=[
            httpx.Response(400, text="受け取れません"),
            httpx.ConnectError(f"cannot reach {RECEIVER}"),
            httpx.Response(201, json={"ref": REF}),
        ]
    )
    preview_id = _keep()
    with capture_logs() as logs:
        outcomes = [_send(preview_id)["outcome"] for _ in range(3)]

    assert outcomes == ["way_out", "later", "sent"]
    everything = str(logs)
    for private in (
        "そのまま届く",
        "受け取れません",
        REF,
        "receiver.invalid",
        preview_id,
    ):
        assert private not in everything
