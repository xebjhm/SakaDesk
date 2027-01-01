"""Failure paths of the desktop shell: server errors, start, shutdown, crash.

``webview`` is mocked in tests/conftest.py, so ``import desktop`` is safe.
Every failure must leave a breadcrumb that names the error type and code
locations, and never the error text (it can hold a path with the user's name).
"""

from __future__ import annotations

import asyncio
import inspect
import json
import logging
import logging.config
import re
import socket
import sqlite3
import sys
import threading
import time
from collections.abc import Callable
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
import uvicorn
from fastapi import FastAPI
from structlog.testing import capture_logs
from uvicorn.config import LOGGING_CONFIG

import desktop
from backend.services import desktop_runtime as dr
from backend.services import media_pregen, refresh_gate
from backend.services.background_tasks import drain_background_tasks
from backend.services.memories import notify_scheduler
from backend.services.memories.faces import worker as face_worker

SECRET_PATH = "C:\\Users\\さくら太郎🌸\\AppData\\app_state.db"

ignore_websockets_notice = pytest.mark.filterwarnings(
    "ignore:websockets.*is deprecated:DeprecationWarning"
)


async def _unused_app(scope, receive, send):
    """An ASGI app that is configured but never served."""


def _raised(exc: Exception) -> Exception:
    """``exc`` with a real traceback."""
    try:
        raise exc
    except Exception as caught:
        return caught


def _by_event(logs: list[Any], event: str) -> list[Any]:
    return [entry for entry in logs if entry["event"] == event]


def _assert_private(logs: list[Any]) -> None:
    dumped = json.dumps(logs, default=str, ensure_ascii=False)
    assert "さくら太郎" not in dumped
    assert "Traceback" not in dumped


@pytest.fixture(autouse=True)
def faults(monkeypatch):
    """main() and the hook tests install crash hooks: give them back afterwards
    and never take pytest's ``faulthandler`` away. The list holds the files
    ``faulthandler`` was given."""
    enabled: list[Any] = []
    monkeypatch.setattr(sys, "excepthook", sys.excepthook)
    monkeypatch.setattr(threading, "excepthook", threading.excepthook)
    monkeypatch.setattr(
        dr,
        "faulthandler",
        SimpleNamespace(
            enable=lambda file, all_threads: enabled.append(file),
            disable=lambda: None,
        ),
    )
    monkeypatch.setattr(dr, "_fault_log", None)
    monkeypatch.setattr(dr, "_hook_logs_dir", None)
    yield enabled
    for stream in enabled:
        stream.close()


def _listener() -> socket.socket:
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    sock.listen(8)
    return sock


class TestErrorFields:
    def test_names_type_code_and_locations_without_the_text(self):
        fields = dr.error_fields(_raised(PermissionError(13, "denied", SECRET_PATH)))
        assert fields["error_type"] == "PermissionError"
        assert fields["error_code"] == 13
        assert f"{__name__}:_raised:" in fields["trace"]
        _assert_private([fields])

    def test_a_database_error_carries_its_sqlite_name(self, tmp_path):
        broken = tmp_path / "app_state.db"
        broken.write_bytes(b"not a database " * 100)
        conn = sqlite3.connect(broken)
        try:
            with pytest.raises(sqlite3.DatabaseError) as caught:
                conn.execute("SELECT * FROM sqlite_master")
        finally:
            conn.close()
        assert dr.error_fields(caught.value)["error_code"] == "SQLITE_NOTADB"

    def test_an_unknown_cause_is_said_to_be_unknown(self):
        assert dr.error_fields(None) == {"error_type": None}


class TestUvicornErrors:
    """DESK-2: uvicorn's own handler writes to a stderr the exe does not have."""

    @pytest.fixture(autouse=True)
    def _uvicorn_defaults(self):
        """Start from uvicorn's default loggers, whatever ran before."""
        logging.config.dictConfig(LOGGING_CONFIG)
        error_logger = logging.getLogger("uvicorn.error")
        for present in list(error_logger.filters):
            error_logger.removeFilter(present)

    def test_an_unhandled_api_exception_reaches_the_app_log(self):
        desktop.build_server_config(_unused_app)
        with capture_logs() as logs:
            # What uvicorn's run_asgi logs for an exception in an endpoint.
            logging.getLogger("uvicorn.error").error(
                "Exception in ASGI application\n",
                exc_info=_raised(ValueError(SECRET_PATH)),
            )
        (entry,) = _by_event(logs, "uvicorn_error")
        assert entry["log_level"] == "error"
        assert entry["uvicorn_message"] == "Exception in ASGI application"
        assert entry["error_type"] == "ValueError"
        assert ":_raised:" in entry["trace"]
        _assert_private(logs)

    def test_a_traceback_passed_as_text_is_not_logged(self):
        """Starlette reports a failed lifespan as formatted traceback text."""
        desktop.build_server_config(_unused_app)
        with capture_logs() as logs:
            try:
                raise RuntimeError(SECRET_PATH)
            except RuntimeError:
                logging.getLogger("uvicorn.error").error(
                    f"Traceback (most recent call last):\n  {SECRET_PATH}"
                )
        (entry,) = _by_event(logs, "uvicorn_error")
        assert entry["uvicorn_message"] == "text_omitted"
        assert entry["error_type"] == "RuntimeError"
        _assert_private(logs)

    def test_counts_are_kept_and_other_arguments_are_not(self):
        desktop.build_server_config(_unused_app)
        with capture_logs() as logs:
            logging.getLogger("uvicorn.error").error("%s of %s", 3, SECRET_PATH)
        (entry,) = _by_event(logs, "uvicorn_error")
        assert entry["uvicorn_message"] == "%s of %s"
        assert entry["counts"] == [3]
        _assert_private(logs)

    def test_two_configs_log_each_error_once(self):
        desktop.build_server_config(_unused_app)
        desktop.build_server_config(_unused_app)
        with capture_logs() as logs:
            logging.getLogger("uvicorn.error").error("Application startup failed.")
        assert len(_by_event(logs, "uvicorn_error")) == 1

    def test_a_request_cut_off_on_exit_is_not_an_error(self):
        desktop.build_server_config(_unused_app)
        with capture_logs() as logs:
            logging.getLogger("uvicorn.error").error(
                "Exception in ASGI application\n", exc_info=asyncio.CancelledError()
            )
        (entry,) = _by_event(logs, "uvicorn_error")
        assert entry["log_level"] == "info"
        assert entry["error_type"] == "CancelledError"

    @ignore_websockets_notice
    def test_an_endpoint_that_raises_is_logged_by_a_real_server(self):
        up = threading.Event()

        @asynccontextmanager
        async def lifespan(_app: FastAPI):
            up.set()
            yield

        api = FastAPI(lifespan=lifespan)

        @api.get("/broken")
        async def broken_endpoint():
            raise ValueError(SECRET_PATH)

        sock = _listener()
        server = uvicorn.Server(desktop.build_server_config(api))
        thread = threading.Thread(
            target=server.run, kwargs={"sockets": [sock]}, daemon=True
        )
        with capture_logs() as logs:
            thread.start()
            try:
                assert up.wait(timeout=10)
                address = ("127.0.0.1", sock.getsockname()[1])
                with socket.create_connection(address, timeout=5) as conn:
                    conn.sendall(
                        b"GET /broken HTTP/1.1\r\nHost: 127.0.0.1\r\n"
                        b"Connection: close\r\n\r\n"
                    )
                    assert conn.recv(4096).startswith(b"HTTP/1.1 500")
            finally:
                server.should_exit = True
                thread.join(timeout=10)
                sock.close()
        (entry,) = _by_event(logs, "uvicorn_error")
        assert entry["error_type"] == "ValueError"
        assert "broken_endpoint" in entry["trace"]
        _assert_private(logs)

    def test_request_lines_are_still_not_logged(self):
        desktop.build_server_config(_unused_app)
        assert not logging.getLogger("uvicorn.access").isEnabledFor(logging.INFO)


class TestFailedServerStart:
    """DESK-3: a dead backend is noticed at once and its cause is logged."""

    @ignore_websockets_notice
    def test_a_failed_start_is_logged_with_its_cause(self, monkeypatch):
        @asynccontextmanager
        async def broken_lifespan(_app: FastAPI):
            raise sqlite3.DatabaseError(SECRET_PATH)
            yield

        monkeypatch.setattr(desktop, "app", FastAPI(lifespan=broken_lifespan))
        monkeypatch.setattr(desktop, "_uvicorn_server", None)
        sock = _listener()
        try:
            with capture_logs() as logs:
                thread = threading.Thread(
                    target=desktop.start_server, args=(sock,), daemon=True
                )
                thread.start()
                thread.join(timeout=10)
                assert not thread.is_alive()
        finally:
            sock.close()
        (entry,) = _by_event(logs, "server_start_failed")
        assert entry["error_type"] == "DatabaseError"
        assert "broken_lifespan" in entry["trace"]
        _assert_private(logs)

    def test_an_exception_out_of_the_server_is_logged(self, monkeypatch):
        def run(sockets):
            raise OSError(24, "too many", SECRET_PATH)

        monkeypatch.setattr(
            desktop.uvicorn, "Server", lambda _c: SimpleNamespace(started=True, run=run)
        )
        monkeypatch.setattr(desktop, "_uvicorn_server", None)
        with capture_logs() as logs:
            desktop.start_server(SimpleNamespace())  # type: ignore[arg-type]
        (entry,) = _by_event(logs, "server_run_failed")
        assert entry["error_type"] == "OSError" and entry["error_code"] == 24
        _assert_private(logs)

    def test_waiting_stops_when_the_server_thread_is_dead(self):
        """The socket still listens, so without the check every probe hangs."""
        sock = _listener()
        port = sock.getsockname()[1]
        dead = threading.Thread(target=lambda: None)
        dead.start()
        dead.join()
        began = time.monotonic()
        try:
            with capture_logs() as logs, pytest.raises(RuntimeError) as caught:
                desktop._require_server(port, dead)
        finally:
            sock.close()
        assert time.monotonic() - began < 5
        # The dialog shows this text: unchanged.
        assert str(caught.value) == (
            f"Server failed to start on port {port} within "
            f"{desktop.SERVER_STARTUP_TIMEOUT}s"
        )
        (entry,) = _by_event(logs, "server_wait_failed")
        assert entry["reason"] == "server_stopped"

    def test_a_server_that_never_answers_is_a_timeout(self, monkeypatch):
        monkeypatch.setattr(desktop, "wait_for_server", lambda *_a, **_k: False)
        alive = SimpleNamespace(is_alive=lambda: True)
        with capture_logs() as logs, pytest.raises(RuntimeError):
            desktop._require_server(50000, alive)  # type: ignore[arg-type]
        (entry,) = _by_event(logs, "server_wait_failed")
        assert entry["reason"] == "timeout"


class TestShutdownDuringALongRequest:
    """DESK-4: a request that never ends must not block the shutdown hooks."""

    def test_requests_have_a_limit_on_exit(self):
        config = desktop.build_server_config(_unused_app)
        assert config.timeout_graceful_shutdown == dr.GRACEFUL_SHUTDOWN_TIMEOUT_S

    @ignore_websockets_notice
    def test_the_lifespan_shutdown_still_runs(self):
        up = threading.Event()
        in_request = threading.Event()
        hooks_ran = threading.Event()

        async def app(scope, receive, send):
            if scope["type"] == "lifespan":
                await receive()
                await send({"type": "lifespan.startup.complete"})
                up.set()
                await receive()
                hooks_ran.set()
                await send({"type": "lifespan.shutdown.complete"})
                return
            in_request.set()
            await asyncio.Event().wait()  # a login the user never finishes

        sock = _listener()
        port = sock.getsockname()[1]
        server = uvicorn.Server(desktop.build_server_config(app))
        thread = threading.Thread(
            target=server.run, kwargs={"sockets": [sock]}, daemon=True
        )
        thread.start()
        try:
            assert up.wait(timeout=10)
            with socket.create_connection(("127.0.0.1", port), timeout=5) as conn:
                conn.sendall(b"POST /login HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
                assert in_request.wait(timeout=5)
                server.should_exit = True
                assert hooks_ran.wait(timeout=desktop.SERVER_JOIN_TIMEOUT_S)
        finally:
            server.should_exit = True
            server.force_exit = True
            thread.join(timeout=10)
            sock.close()


class TestShutdownBudget:
    """DESK-5: the shell waits at least as long as the steps it waits for."""

    def test_the_parts_add_up_to_the_join_limit(self):
        assert dr.SERVER_JOIN_TIMEOUT_S == (
            dr.GRACEFUL_SHUTDOWN_TIMEOUT_S
            + dr.RENEWAL_WAIT_S
            + dr.STOP_STEPS_S
            + dr.DRAIN_LIMIT_S
            + dr.SHUTDOWN_MARGIN_S
        )

    def test_a_cancelled_renewal_can_finish_inside_its_wait(self):
        assert refresh_gate.RENEWAL_CANCEL_GRACE_SECONDS < dr.RENEWAL_WAIT_S

    def test_the_two_slowest_steps_fit_together(self):
        own_limits = sorted(
            (
                media_pregen.STOP_TIMEOUT_S,
                notify_scheduler.STOP_TIMEOUT_S,
                face_worker.STOP_TIMEOUT_S,
            )
        )
        assert sum(own_limits[-2:]) <= dr.STOP_STEPS_S

    def test_the_drain_reaches_its_own_timeout_first(self):
        own = inspect.signature(drain_background_tasks).parameters["timeout"].default
        assert own < dr.DRAIN_LIMIT_S

    def test_the_installer_waits_longer_than_the_slowest_quit(self):
        script = Path(desktop.__file__).parent / "tooling" / "windows" / "setup.iss"
        text = script.read_text(encoding="utf-8-sig")
        loop = re.search(r"Waited < (\d+)\).*?Sleep\((\d+)\)", text, re.DOTALL)
        assert loop is not None
        installer_wait_s = int(loop[1]) * int(loop[2]) / 1000
        kill_a_child_s = 3 + 2  # _kill_children: after terminate, after kill
        assert dr.SERVER_JOIN_TIMEOUT_S + kill_a_child_s < installer_wait_s

    def test_a_shutdown_that_ends_is_logged(self):
        ended = SimpleNamespace(join=lambda timeout: None, is_alive=lambda: False)
        with capture_logs() as logs:
            assert desktop._wait_for_shutdown(ended) is True  # type: ignore[arg-type]
        assert _by_event(logs, "shutdown_finished")

    def test_a_shutdown_that_runs_out_of_time_names_what_was_running(self, monkeypatch):
        waited: list[float] = []
        stuck = SimpleNamespace(
            join=lambda timeout: waited.append(timeout), is_alive=lambda: True
        )
        server = SimpleNamespace(server_state=SimpleNamespace(tasks={1, 2}))
        monkeypatch.setattr(desktop, "_uvicorn_server", server)
        monkeypatch.setattr(dr, "_running_steps", ["media_pregen.stop"])
        with capture_logs() as logs:
            assert desktop._wait_for_shutdown(stuck) is False  # type: ignore[arg-type]
        assert waited == [dr.SERVER_JOIN_TIMEOUT_S]
        (entry,) = _by_event(logs, "shutdown_timed_out")
        assert entry["log_level"] == "error"
        assert entry["limit_s"] == dr.SERVER_JOIN_TIMEOUT_S
        assert entry["steps"] == ["media_pregen.stop"] and entry["requests"] == 2


class TestCrashRecord:
    """DESK-6: a crash reaches the normal log and keeps earlier crash entries."""

    @staticmethod
    def _crash(logs_dir: Callable[[], Path], text: str) -> None:
        exc = _raised(RuntimeError(f"{text} {SECRET_PATH}"))
        dr.record_crash(exc, f"traceback of {text}", logs_dir)

    def test_the_crash_is_in_the_normal_log(self, tmp_path):
        with capture_logs() as logs:
            self._crash(lambda: tmp_path, "一回目")
        (entry,) = _by_event(logs, "app_crashed")
        assert entry["log_level"] == "error"
        assert entry["error_type"] == "RuntimeError"
        assert ":_raised:" in entry["trace"]
        _assert_private(logs)

    def test_a_second_crash_keeps_the_first(self, tmp_path):
        self._crash(lambda: tmp_path, "一回目")
        self._crash(lambda: tmp_path, "二回目")
        saved = (tmp_path / "crash.log").read_text(encoding="utf-8")
        assert saved.index("traceback of 一回目") < saved.index("traceback of 二回目")

    def test_the_file_does_not_grow_without_limit(self, tmp_path):
        crash_log = tmp_path / "crash.log"
        for number in range(12):
            dr.append_crash_log(crash_log, f"{number}: " + "🌸" * 100, max_bytes=1000)
        files = sorted(p.name for p in tmp_path.iterdir())
        assert files == ["crash.log", "crash.log.1"]
        assert all(p.stat().st_size <= 1000 for p in tmp_path.iterdir())
        assert "11: " in crash_log.read_text(encoding="utf-8")

    def test_one_huge_entry_keeps_its_end(self, tmp_path):
        crash_log = tmp_path / "crash.log"
        dr.append_crash_log(crash_log, "🌸" * 1000 + "the cause", max_bytes=1000)
        assert crash_log.stat().st_size <= 1000
        assert crash_log.read_text(encoding="utf-8").endswith("the cause\n")

    def test_a_huge_crash_keeps_its_time_and_its_end(self, tmp_path):
        exc = _raised(RuntimeError("四回目"))
        huge = "🌸" * dr.CRASH_LOG_MAX_BYTES + "the cause"
        dr.record_crash(exc, huge, lambda: tmp_path)
        saved = (tmp_path / "crash.log").read_text(encoding="utf-8")
        assert re.match(r"\[\d{4}-\d\d-\d\dT[^]]+\] Error: 四回目\n", saved)
        assert saved.endswith("the cause\n")

    def test_a_failed_rotation_still_writes_the_crash(self, tmp_path, monkeypatch):
        def held_open(_self, _target):
            raise PermissionError(13, "in use", SECRET_PATH)

        crash_log = tmp_path / "crash.log"
        dr.append_crash_log(crash_log, "一回目" * 100, max_bytes=1000)
        monkeypatch.setattr(Path, "replace", held_open)
        with capture_logs() as logs:
            dr.append_crash_log(crash_log, "二回目" * 100, max_bytes=1000)
        assert "二回目" in crash_log.read_text(encoding="utf-8")
        (entry,) = _by_event(logs, "crash_log_rotate_failed")
        assert entry["error_type"] == "PermissionError"
        _assert_private(logs)

    def test_a_file_that_cannot_be_opened_is_logged(self, tmp_path):
        (tmp_path / "crash.log").mkdir()  # open() fails on a folder
        with capture_logs() as logs:
            self._crash(lambda: tmp_path, "五回目")
        assert _by_event(logs, "crash_log_write_failed")
        _assert_private(logs)

    def test_a_dialog_that_cannot_open_is_logged(self, monkeypatch):
        monkeypatch.setitem(sys.modules, "tkinter", None)  # import tkinter fails
        with capture_logs() as logs:
            desktop.show_error_dialog()
        (entry,) = _by_event(logs, "error_dialog_failed")
        assert entry["error_type"] == "ModuleNotFoundError"
        _assert_private(logs)

    def test_a_file_that_cannot_be_written_never_raises(self):
        def no_logs_dir() -> Path:
            raise PermissionError(13, "denied", SECRET_PATH)

        with capture_logs() as logs:
            self._crash(no_logs_dir, "三回目")
        assert _by_event(logs, "app_crashed")
        (entry,) = _by_event(logs, "crash_log_write_failed")
        assert entry["error_type"] == "PermissionError"
        _assert_private(logs)

    def test_main_records_a_crash_and_still_shows_the_dialog(
        self, tmp_path, monkeypatch
    ):
        class _Exit(BaseException):
            pass

        def fake_exit(code):
            raise _Exit(code)

        def broken():
            raise RuntimeError("起動失敗")

        shown: list[str] = []
        monkeypatch.setattr(desktop, "harden_frozen_windows", broken)
        monkeypatch.setattr(desktop, "get_logs_dir", lambda: tmp_path)
        monkeypatch.setattr(
            desktop, "show_error_dialog", lambda: shown.append("dialog")
        )
        monkeypatch.setattr(desktop, "_kill_children", lambda _children: None)
        monkeypatch.setattr(desktop.os, "_exit", fake_exit)
        with capture_logs() as logs, pytest.raises(_Exit) as caught:
            desktop.main()
        assert caught.value.args == (1,)
        assert shown == ["dialog"]
        (entry,) = _by_event(logs, "app_crashed")
        assert entry["error_type"] == "RuntimeError"
        assert "起動失敗" in (tmp_path / "crash.log").read_text(encoding="utf-8")


class _Child:
    """A stand-in for multiprocessing.Process that ignores ``survives`` signals."""

    pid = 4321
    name = "SpawnProcess-1"

    def __init__(self, survives: int = 0, error: Exception | None = None) -> None:
        self._left = survives + 1
        self._error = error

    def is_alive(self) -> bool:
        return self._left > 0

    def _signal(self) -> None:
        if self._error is not None:
            raise self._error
        self._left -= 1

    terminate = kill = _signal

    def join(self, timeout: float) -> None:
        pass


class TestPrivateBreadcrumbs:
    """DESK-14: error types and codes only, and no silent shutdown failure."""

    def test_a_child_that_ends_is_not_reported(self):
        with capture_logs() as logs:
            desktop._kill_children([_Child()])
        assert logs == []

    def test_a_child_that_needed_a_kill_is_reported(self):
        with capture_logs() as logs:
            desktop._kill_children([_Child(survives=1)])
        assert [e["event"] for e in logs] == ["child_alive_after_terminate"]
        assert logs[0]["pid"] == 4321

    def test_a_child_that_outlives_the_kill_is_an_error(self):
        with capture_logs() as logs:
            desktop._kill_children([_Child(survives=2)])
        (entry,) = _by_event(logs, "child_alive_after_kill")
        assert entry["log_level"] == "error" and entry["pid"] == 4321

    def test_a_failed_terminate_is_reported_and_the_next_child_still_ends(self):
        second = _Child()
        with capture_logs() as logs:
            desktop._kill_children([_Child(error=OSError(5, SECRET_PATH)), second])
        (entry,) = _by_event(logs, "child_terminate_failed")
        assert entry["error_type"] == "OSError"
        assert not second.is_alive()
        _assert_private(logs)

    def test_a_failed_search_teardown_is_reported(self, monkeypatch):
        from backend.services import search_service

        def broken():
            raise OSError(5, SECRET_PATH)

        monkeypatch.setattr(search_service, "shutdown_search_service", broken)
        with capture_logs() as logs:
            desktop._shutdown_search_fallback()
        (entry,) = _by_event(logs, "shutdown_search_failed")
        assert entry["error_type"] == "OSError"
        _assert_private(logs)

    def test_a_failed_geometry_save_logs_no_path(self, tmp_path, monkeypatch):
        def broken(*_args):
            raise PermissionError(13, "denied", SECRET_PATH)

        monkeypatch.setattr(desktop, "get_app_data_dir", lambda: tmp_path)
        monkeypatch.setattr(desktop, "_save_window_data_to_settings", broken)
        with capture_logs() as logs:
            desktop._save_window_geometry({"width": 960})
        (entry,) = _by_event(logs, "window_geometry_save_failed")
        assert entry["error_type"] == "PermissionError"
        assert "exc_info" not in entry
        _assert_private(logs)

    def test_a_failed_window_migration_logs_no_path(self, tmp_path, monkeypatch):
        def broken(*_args):
            raise PermissionError(13, "denied", SECRET_PATH)

        (tmp_path / "window.json").write_text('{"width": 960}', encoding="utf-8")
        monkeypatch.setattr(desktop, "get_app_data_dir", lambda: tmp_path)
        monkeypatch.setattr(desktop, "_save_window_data_to_settings", broken)
        with capture_logs() as logs:
            desktop._load_window_placement()
        (entry,) = _by_event(logs, "window_migration_failed")
        assert entry["error_type"] == "PermissionError"
        assert "exc_info" not in entry
        _assert_private(logs)

    def test_an_unreadable_saved_placement_names_the_error_type(
        self, tmp_path, monkeypatch
    ):
        def broken(_path):
            raise PermissionError(13, "denied", SECRET_PATH)

        (tmp_path / "settings.json").write_text("{}", encoding="utf-8")
        monkeypatch.setattr(desktop, "get_app_data_dir", lambda: tmp_path)
        monkeypatch.setattr(desktop.settings_store, "read_settings_file", broken)
        with capture_logs() as logs:
            assert desktop._load_window_placement() is None
        (entry,) = _by_event(logs, "window_geometry_read_failed")
        assert entry["error_type"] == "PermissionError"
        _assert_private(logs)

    def test_a_failed_mutex_logs_the_error_type_only(self, monkeypatch):
        def broken(*_args):
            raise OSError(5, SECRET_PATH)

        monkeypatch.setattr(desktop.platform, "system", lambda: "Windows")
        monkeypatch.setattr(
            desktop.ctypes,
            "windll",
            SimpleNamespace(kernel32=SimpleNamespace(CreateMutexW=broken)),
            raising=False,
        )
        with capture_logs() as logs:
            assert desktop._acquire_instance_mutex() is True
        (entry,) = _by_event(logs, "instance_mutex_failed")
        assert entry["error_type"] == "OSError"
        assert "exc_info" not in entry
        _assert_private(logs)


class TestUncaughtErrors:
    def test_thread_exception_reaches_crash_log(self, tmp_path, monkeypatch, faults):
        passed_on: list[Any] = []
        monkeypatch.setattr(threading, "excepthook", passed_on.append)
        dr.install_excepthooks(lambda: tmp_path)
        dr.install_excepthooks(lambda: tmp_path)

        def fail_in_background():
            raise RuntimeError(f"裏で失敗 {SECRET_PATH}")

        with capture_logs() as logs:
            thread = threading.Thread(target=fail_in_background)
            thread.start()
            thread.join(timeout=5)
        saved = (tmp_path / "crash.log").read_text(encoding="utf-8")
        assert "裏で失敗" in saved and "fail_in_background" in saved
        (entry,) = _by_event(logs, "app_crashed")
        assert entry["error_type"] == "RuntimeError"
        _assert_private(logs)
        # Installed twice, wrapped once.
        assert len(passed_on) == 1 and len(faults) == 1
        assert Path(faults[0].name) == tmp_path / "crash.log"

    def test_a_main_thread_exception_is_recorded_and_passed_on(
        self, tmp_path, monkeypatch
    ):
        passed_on: list[Any] = []
        monkeypatch.setattr(sys, "excepthook", lambda *args: passed_on.append(args))
        dr.install_excepthooks(lambda: tmp_path)
        exc = _raised(ValueError("主の失敗"))
        sys.excepthook(ValueError, exc, exc.__traceback__)
        assert "主の失敗" in (tmp_path / "crash.log").read_text(encoding="utf-8")
        assert passed_on == [(ValueError, exc, exc.__traceback__)]

    def test_rotation_closes_and_reopens_the_fault_log(self, tmp_path, faults):
        crash_log = tmp_path / "crash.log"
        dr.install_excepthooks(lambda: tmp_path)
        dr.append_crash_log(crash_log, "一" * 200, max_bytes=1000)
        dr.append_crash_log(crash_log, "二" * 200, max_bytes=1000)
        assert (tmp_path / "crash.log.1").exists()
        assert len(faults) == 2 and faults[0].closed and not faults[1].closed

    def test_import_failure_of_the_backend_reaches_crash_log_and_the_dialog(
        self, tmp_path, monkeypatch
    ):
        class _Exit(BaseException):
            pass

        def fake_exit(code):
            raise _Exit(code)

        shown: list[str] = []
        monkeypatch.setitem(sys.modules, "backend.main", None)  # the import fails
        monkeypatch.setattr(desktop, "get_logs_dir", lambda: tmp_path)
        monkeypatch.setattr(
            desktop, "show_error_dialog", lambda: shown.append("dialog")
        )
        monkeypatch.setattr(desktop, "_kill_children", lambda _children: None)
        monkeypatch.setattr(desktop.os, "_exit", fake_exit)
        with capture_logs() as logs, pytest.raises(_Exit) as caught:
            desktop.main()
        assert caught.value.args == (1,)
        assert shown == ["dialog"]
        (entry,) = _by_event(logs, "app_crashed")
        assert entry["error_type"] == "ModuleNotFoundError"
        assert "backend.main" in (tmp_path / "crash.log").read_text(encoding="utf-8")


class TestCrashLogUpkeep:
    def test_an_unopenable_crash_log_is_logged_once_logging_is_set_up(
        self, tmp_path, monkeypatch
    ):
        class _WentOn(BaseException):
            pass

        def go_on():
            raise _WentOn

        (tmp_path / "crash.log").mkdir()  # open() fails on a folder
        load = desktop._load_backend

        def load_then_mark():
            load()
            desktop.logger.info("backend_loaded")

        monkeypatch.setattr(desktop, "_load_backend", load_then_mark)
        monkeypatch.setattr(desktop, "get_logs_dir", lambda: tmp_path)
        monkeypatch.setattr(desktop, "harden_frozen_windows", go_on)
        with capture_logs() as logs, pytest.raises(_WentOn):
            desktop.main()
        events = [entry["event"] for entry in logs]
        after = events[events.index("backend_loaded") :]
        assert after.count("crash_handler_unavailable") == 1

    def test_an_oversized_crash_log_is_rotated_when_it_is_opened(
        self, tmp_path, faults
    ):
        crash_log = tmp_path / "crash.log"
        crash_log.write_bytes(b"x" * (dr.CRASH_LOG_MAX_BYTES + 1))
        dr.install_excepthooks(lambda: tmp_path)
        assert (tmp_path / "crash.log.1").stat().st_size > dr.CRASH_LOG_MAX_BYTES
        assert crash_log.stat().st_size == 0 and len(faults) == 1

    def test_a_keyboard_interrupt_is_not_a_crash(self, tmp_path, monkeypatch):
        passed_on: list[Any] = []
        monkeypatch.setattr(sys, "excepthook", lambda *args: passed_on.append(args))
        dr.install_excepthooks(lambda: tmp_path)
        exc = KeyboardInterrupt()
        with capture_logs() as logs:
            sys.excepthook(KeyboardInterrupt, exc, None)
        assert passed_on == [(KeyboardInterrupt, exc, None)]
        assert _by_event(logs, "app_crashed") == []
        assert (tmp_path / "crash.log").read_bytes() == b""

    def test_a_thread_that_exits_is_not_a_crash(self, tmp_path, monkeypatch):
        passed_on: list[Any] = []
        monkeypatch.setattr(threading, "excepthook", passed_on.append)
        dr.install_excepthooks(lambda: tmp_path)
        with capture_logs() as logs:
            thread = threading.Thread(target=sys.exit)
            thread.start()
            thread.join(timeout=5)
        assert [args.exc_type for args in passed_on] == [SystemExit]
        assert _by_event(logs, "app_crashed") == []
        assert (tmp_path / "crash.log").read_bytes() == b""


class _Event:
    """A .NET event as pythonnet shows it: ``+=`` subscribes."""

    def __init__(self) -> None:
        self.handlers: list[Callable[..., None]] = []

    def __iadd__(self, handler: Callable[..., None]) -> _Event:
        self.handlers.append(handler)
        return self


def _edge_backend(ran: list[Any]) -> type:
    class Backend:
        def on_webview_ready(self, sender, args):
            ran.append(sender)

    return Backend


class TestWebView2Watch:
    def test_process_failed_is_logged(self):
        core = SimpleNamespace(
            ProcessFailed=_Event(),
            Environment=SimpleNamespace(BrowserVersionString="130.0.2849.80"),
        )
        control = SimpleNamespace(CoreWebView2=core, Handle=0x1234)
        ran: list[Any] = []
        backend = _edge_backend(ran)
        with capture_logs() as logs:
            assert dr.watch_webview2(lambda: backend) is True
            backend().on_webview_ready(control, None)
            (handler,) = core.ProcessFailed.handlers
            kind = SimpleNamespace(ToString=lambda: "RenderProcessExited")
            handler(None, SimpleNamespace(ProcessFailedKind=kind, ExitCode=-5))
        assert ran == [control]
        (info,) = _by_event(logs, "webview_info")
        assert info["webview2_version"] == "130.0.2849.80"
        assert "scale_percent" in info
        (entry,) = _by_event(logs, "webview_process_failed")
        assert entry["kind"] == "RenderProcessExited" and entry["exit_code"] == -5

    def test_the_scale_comes_from_the_window_dpi(self):
        user32 = SimpleNamespace(GetDpiForWindow=lambda _hwnd: 168)
        control = SimpleNamespace(Handle=0x1234)
        assert dr.scale_percent(control, user32=user32) == 175

    def test_hook_failure_is_logged_and_start_up_goes_on(self):
        def no_backend():
            raise ImportError(SECRET_PATH)

        ran: list[Any] = []
        backend = _edge_backend(ran)
        control = SimpleNamespace(CoreWebView2=None, Handle=0)
        with capture_logs() as logs:
            assert dr.watch_webview2(no_backend) is False
            assert dr.watch_webview2(lambda: backend) is True
            backend().on_webview_ready(control, None)
        assert ran == [control]  # pywebview's own set-up still ran
        entries = _by_event(logs, "webview_process_hook_unavailable")
        assert [e["error_type"] for e in entries] == ["ImportError", "AttributeError"]
        _assert_private(logs)
