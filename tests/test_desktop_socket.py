"""Server socket and readiness probe of desktop.py (security audit 2026-11-13).

``webview`` is mocked in tests/conftest.py, so ``import desktop`` is safe.
"""

from __future__ import annotations

import json
import socket
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, urlparse

import pytest
from structlog.testing import capture_logs

import desktop
from backend.services import api_auth


def test_app_url_carries_the_token_in_the_fragment():
    assert desktop._app_url(8123) == f"http://127.0.0.1:8123/#t={api_auth.LAUNCH_TOKEN}"
    assert desktop._app_url(8123, "?view=call-popup") == (
        f"http://127.0.0.1:8123/?view=call-popup#t={api_auth.LAUNCH_TOKEN}"
    )


def test_bind_option_prefers_exclusive_address_use(monkeypatch):
    monkeypatch.setattr(desktop.socket, "SO_EXCLUSIVEADDRUSE", 4, raising=False)
    assert desktop._bind_option() == 4
    monkeypatch.delattr(desktop.socket, "SO_EXCLUSIVEADDRUSE", raising=False)
    assert desktop._bind_option() == socket.SO_REUSEADDR


def test_create_server_socket_returns_a_listening_socket():
    with capture_logs() as logs:
        port, sock = desktop.create_server_socket()
    try:
        assert sock.getsockopt(socket.SOL_SOCKET, socket.SO_ACCEPTCONN) == 1
        assert sock.getsockname() == ("127.0.0.1", port)
        assert "server_port_allocated" in _events(logs)
    finally:
        sock.close()


def test_a_squatter_cannot_listen_on_our_port_after_us():
    """Our listener keeps its address, also against a socket that asks to reuse it."""
    port, sock = desktop.create_server_socket()
    squatter = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    squatter.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        with pytest.raises(OSError):
            squatter.bind(("127.0.0.1", port))
            squatter.listen(1)
    finally:
        squatter.close()
        sock.close()


@pytest.mark.skipif(
    not hasattr(socket, "SO_EXCLUSIVEADDRUSE"), reason="Windows-only socket option"
)
def test_a_port_a_squatter_holds_is_never_ours_on_windows():
    """A socket bound with SO_REUSEADDR, not even listening, keeps its port from us."""
    squatter = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    squatter.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    squatter.bind(("127.0.0.1", 0))
    try:
        port, sock = desktop.create_server_socket()
        sock.close()
        assert port != squatter.getsockname()[1]
    finally:
        squatter.close()


def _serve(proof_for):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802 (http.server API)
            nonce = parse_qs(urlparse(self.path).query).get("nonce", [""])[0]
            body = json.dumps({"status": "ok", "proof": proof_for(nonce)}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def test_wait_for_server_accepts_only_the_real_proof():
    real = _serve(api_auth.health_proof)
    fake = _serve(lambda nonce: "0" * 64)
    try:
        assert desktop.wait_for_server("127.0.0.1", real.server_address[1], timeout=3)
        assert not desktop.wait_for_server(
            "127.0.0.1", fake.server_address[1], timeout=1
        )
    finally:
        real.shutdown()
        fake.shutdown()


def _events(logs):
    return [entry["event"] for entry in logs]


def test_the_socket_is_closed_when_listen_fails(monkeypatch):
    """A socket whose listen() fails is closed, and the start fails with a log line."""
    closed: list = []

    class DeafSocket(socket.socket):
        def listen(self, *args):
            raise OSError("listen failed")

        def close(self):
            closed.append(self)
            super().close()

    monkeypatch.setattr(desktop.socket, "socket", DeafSocket)
    with capture_logs() as logs, pytest.raises(OSError):
        desktop.create_server_socket()
    assert closed
    assert "server_port_allocate_failed" in _events(logs)
    assert "server_port_allocated" not in _events(logs)


def test_a_port_in_use_is_never_ours():
    live = socket.socket()
    live.bind(("127.0.0.1", 0))
    live.listen(1)
    try:
        port, sock = desktop.create_server_socket()
        sock.close()
        assert port != live.getsockname()[1]
    finally:
        live.close()


def test_http_error_answer_warns_once_without_leaking_secrets():
    class NotFound(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802 (http.server API)
            self.send_response(404)
            self.end_headers()

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), NotFound)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with capture_logs() as logs:
            assert not desktop.wait_for_server(
                "127.0.0.1", server.server_address[1], timeout=1
            )
    finally:
        server.shutdown()
    assert _events(logs).count("server_identity_mismatch") == 1
    dumped = json.dumps(logs, default=str)
    assert api_auth.LAUNCH_TOKEN not in dumped
    assert "nonce" not in dumped


@pytest.mark.parametrize("payload", [b"not json", b"[1, 2]"])
def test_non_proof_bodies_warn_once(payload):
    class Odd(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802 (http.server API)
            self.send_response(200)
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Odd)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with capture_logs() as logs:
            assert not desktop.wait_for_server(
                "127.0.0.1", server.server_address[1], timeout=1
            )
    finally:
        server.shutdown()
    assert _events(logs).count("server_identity_mismatch") == 1
