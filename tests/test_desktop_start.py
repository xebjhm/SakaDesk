"""Starting SakaDesk when something is in the way.

A second launch while the first one closes (DESK-1), the crash notice (DESK-7),
a PC without the WebView2 runtime (DESK-9) and the listener's port (DESK-15).
``webview`` is mocked in tests/conftest.py, so ``import desktop`` is safe; no
window is ever opened.
"""

from __future__ import annotations

import json
import os
import re
import socket
import subprocess
import sys
import threading
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
import time_machine
from structlog.testing import capture_logs

import desktop
from backend.services import desktop_runtime, i18n, upgrade_service
from backend.services.desktop_runtime import (
    UPDATE_HANDOVER_FRESH_S,
    UPDATE_INSTALL_S,
    update_is_installing,
)
from backend.version import APP_VERSION

SECRET_PATH = "C:\\Users\\さくら太郎🌸\\AppData\\app_state.db"


class _Exit(BaseException):
    """Stands in for ``os._exit``, which must not return."""


def _exit(code: int) -> None:
    raise _Exit(code)


@pytest.fixture(autouse=True)
def _own_crash_hooks(monkeypatch):
    """main() installs crash hooks: give them back afterwards and never take
    pytest's ``faulthandler`` away."""
    opened: list[Any] = []
    monkeypatch.setattr(sys, "excepthook", sys.excepthook)
    monkeypatch.setattr(threading, "excepthook", threading.excepthook)
    monkeypatch.setattr(
        desktop_runtime,
        "faulthandler",
        SimpleNamespace(
            enable=lambda file, all_threads: opened.append(file),
            disable=lambda: None,
        ),
    )
    monkeypatch.setattr(desktop_runtime, "_fault_log", None)
    monkeypatch.setattr(desktop_runtime, "_hook_logs_dir", None)
    yield
    for stream in opened:
        stream.close()


class _EchoStrings(dict[str, str]):
    """A catalog whose text is the key, marked so real text cannot pass."""

    def __missing__(self, key: str) -> str:
        return f"<{key}>"


@pytest.fixture
def strings(monkeypatch) -> list[tuple[str, Any]]:
    """Echo the string keys; the list holds every ``(section, language)`` asked."""
    asked: list[tuple[str, Any]] = []

    def get(section: str, language: Any) -> dict[str, str]:
        asked.append((section, language))
        return _EchoStrings()

    monkeypatch.setattr(desktop.settings_store, "read_config_sync", lambda: {})
    monkeypatch.setattr(desktop, "resolve_ui_language", lambda _config: "ja")
    monkeypatch.setattr(desktop, "get_strings", get)
    return asked


@pytest.fixture
def notices(monkeypatch) -> list[tuple[str, str]]:
    """Record ``(name, text)`` of each notice instead of showing it."""
    shown: list[tuple[str, str]] = []
    monkeypatch.setattr(
        desktop, "_show_notice", lambda name, text, **_kw: shown.append((name, text))
    )
    return shown


class _Kernel32:
    """Named-mutex semantics: the name lives while any process has a handle."""

    def __init__(self, other_gone_after: float) -> None:
        self.polls = 0
        self._other_gone_after = other_gone_after
        self._ours: set[int] = set()
        self._next = 100
        self._existed = False

    def CreateMutexW(self, _sec, _owner, _name):  # noqa: N802 (Win32 name)
        self._existed = bool(self._ours) or self.polls < self._other_gone_after
        self._next += 1
        self._ours.add(self._next)
        return self._next

    def GetLastError(self):  # noqa: N802 (Win32 name)
        return desktop._ERROR_ALREADY_EXISTS if self._existed else 0

    def CloseHandle(self, handle):  # noqa: N802 (Win32 name)
        self._ours.remove(handle)
        return 1

    def sleep(self, _seconds: float) -> None:
        self.polls += 1


class TestReopenWhileClosing:
    @pytest.fixture
    def windows(self, monkeypatch, tmp_path) -> Callable[..., _Kernel32]:
        monkeypatch.setenv("SAKADESK_DATA_DIR", str(tmp_path))

        def set_up(
            *, gone_after: float, window: Callable[[], bool] = lambda: False
        ) -> _Kernel32:
            kernel32 = _Kernel32(gone_after)
            monkeypatch.setattr(desktop.platform, "system", lambda: "Windows")
            monkeypatch.setattr(
                desktop.ctypes,
                "windll",
                SimpleNamespace(kernel32=kernel32),
                raising=False,
            )
            monkeypatch.setattr(desktop, "_instance_mutex_handle", None)
            monkeypatch.setattr(desktop, "_focus_existing_window", window)
            monkeypatch.setattr(
                desktop,
                "time",
                SimpleNamespace(
                    sleep=kernel32.sleep,
                    monotonic=lambda: kernel32.polls * desktop.INSTANCE_POLL_S,
                ),
            )
            return kernel32

        return set_up

    def test_it_starts_once_the_closing_one_has_ended(self, windows, notices):
        kernel32 = windows(gone_after=3)
        with capture_logs() as logs:
            assert desktop._claim_instance() is True
        assert kernel32.polls == 3
        assert notices == []
        # This process now holds the mutex, so the installer waits for it.
        assert len(kernel32._ours) == 1
        assert "instance_wait_finished" in [e["event"] for e in logs]

    def test_it_says_so_when_the_other_one_keeps_closing(
        self, windows, notices, strings
    ):
        kernel32 = windows(gone_after=float("inf"))
        with capture_logs() as logs:
            assert desktop._claim_instance() is False
        assert kernel32.polls * desktop.INSTANCE_POLL_S == desktop.INSTANCE_WAIT_S
        assert notices == [("still_closing", "<still_closing>")]
        assert strings == [("desktop", "ja")]
        # The notice must not keep the name alive for the installer.
        assert kernel32._ours == set()
        assert "instance_wait_timed_out" in [e["event"] for e in logs]

    def test_a_running_window_comes_forward_at_once(self, windows, notices):
        kernel32 = windows(gone_after=float("inf"), window=lambda: True)
        assert desktop._claim_instance() is False
        assert kernel32.polls == 0 and notices == []

    def test_a_window_that_appears_while_waiting_comes_forward(self, windows, notices):
        """Two quick launches: the first has the mutex but no window yet."""
        kernel32 = windows(gone_after=float("inf"), window=lambda: kernel32.polls >= 2)
        assert desktop._claim_instance() is False
        assert kernel32.polls == 2 and notices == []

    def test_it_leaves_an_update_to_setup_as_soon_as_the_other_one_ends(
        self, windows, notices
    ):
        """It must not start, nor hold files or the mutex, while Setup replaces them."""
        kernel32 = windows(gone_after=3)
        upgrade_service.record_handover(APP_VERSION, "99.0.0")
        with capture_logs() as logs:
            assert desktop._claim_instance() is False
        assert kernel32.polls == 3 and notices == []
        assert kernel32._ours == set()
        assert "instance_left_to_setup" in [e["event"] for e in logs]

    def test_an_update_that_setup_gave_up_ends_in_a_notice(
        self, windows, notices, strings
    ):
        """The old app hangs longer than Setup waits: the click must not vanish."""
        kernel32 = windows(gone_after=float("inf"))
        upgrade_service.record_handover(APP_VERSION, "99.0.0")
        assert desktop._claim_instance() is False
        assert notices == [("still_closing", "<still_closing>")]
        assert kernel32._ours == set()

    def test_it_starts_when_the_other_one_ends_after_setup_gave_up(
        self, windows, notices
    ):
        """Nobody else would open SakaDesk then, so leaving would lose the click."""
        with time_machine.travel("2026-12-25T10:00:00Z", tick=False) as now:

            def no_window() -> bool:
                now.shift(UPDATE_HANDOVER_FRESH_S / 2)
                return False

            windows(gone_after=3, window=no_window)
            upgrade_service.record_handover(APP_VERSION, "99.0.0")
            assert desktop._claim_instance() is True

    @pytest.mark.parametrize("failure", ["null_handle", "exception"])
    def test_a_failed_question_while_waiting_means_still_there(
        self, windows, notices, strings, monkeypatch, failure
    ):
        """Taking it for "gone" would start a second SakaDesk beside the first."""
        kernel32 = windows(gone_after=float("inf"))
        ask = kernel32.CreateMutexW

        def fails_later(*args):
            if kernel32.polls == 0:
                return ask(*args)
            if failure == "exception":
                raise OSError(5, SECRET_PATH)
            return 0

        monkeypatch.setattr(kernel32, "CreateMutexW", fails_later)
        assert desktop._claim_instance() is False
        assert [name for name, _text in notices] == ["still_closing"]

    def test_its_notice_cannot_be_taken_for_the_app_window(self, windows, tk, strings):
        """This process is not the running app, so the title must differ."""
        windows(gone_after=float("inf"))
        assert desktop._claim_instance() is False
        assert tk.titles == ["<notice_title>"]
        assert sorted(tk.texts) == ["<close>", "<still_closing>"]

    def test_an_old_update_record_does_not_stop_the_wait(self, windows, notices):
        """The record of an update that did not finish can stay for days."""
        kernel32 = windows(gone_after=3)
        with time_machine.travel("2026-12-25T10:00:00Z", tick=False) as now:
            upgrade_service.record_handover(APP_VERSION, "99.0.0")
            now.shift(UPDATE_HANDOVER_FRESH_S)
            assert desktop._claim_instance() is True
        assert kernel32.polls == 3

    @pytest.mark.parametrize("age_s", [0, UPDATE_INSTALL_S - 1])
    def test_the_old_version_does_not_start_while_setup_replaces_it(
        self, windows, notices, age_s
    ):
        """The old app is gone, so nothing but the record tells of the update."""
        kernel32 = windows(gone_after=0)
        with time_machine.travel("2026-12-25T10:00:00Z", tick=False) as now:
            upgrade_service.record_handover(APP_VERSION, "99.0.0")
            now.shift(age_s)
            with capture_logs() as logs:
                assert desktop._claim_instance() is False
        # It neither waits nor shows a window: both would hold files.
        assert kernel32.polls == 0 and notices == []
        assert "instance_left_to_setup" in [e["event"] for e in logs]

    def test_the_mutex_is_free_before_the_old_version_exits(self, windows, monkeypatch):
        kernel32 = windows(gone_after=0)
        upgrade_service.record_handover(APP_VERSION, "99.0.0")
        held_at_exit: list[int] = []

        def exit_now(code: int) -> None:
            held_at_exit.append(len(kernel32._ours))
            raise _Exit(code)

        monkeypatch.setattr(desktop, "harden_frozen_windows", lambda: None)
        monkeypatch.setattr(desktop.os, "_exit", exit_now)
        with pytest.raises(_Exit):
            desktop.main()
        assert held_at_exit[0] == 0

    @pytest.mark.parametrize("gone_after", [0, 1])
    def test_the_new_version_starts_when_setup_opens_it(
        self, windows, notices, monkeypatch, gone_after
    ):
        """Also when an old copy, about to leave, holds the mutex for a moment."""
        kernel32 = windows(gone_after=gone_after)
        upgrade_service.record_handover(APP_VERSION, "99.0.0")
        monkeypatch.setattr("backend.version.APP_VERSION", "99.0.0")
        assert desktop._claim_instance() is True
        assert kernel32.polls == gone_after and len(kernel32._ours) == 1

    def test_an_update_that_failed_keeps_the_app_closed_only_for_a_while(
        self, windows, notices
    ):
        kernel32 = windows(gone_after=0)
        with time_machine.travel("2026-12-25T10:00:00Z", tick=False) as now:
            upgrade_service.record_handover(APP_VERSION, "99.0.0")
            now.shift(UPDATE_INSTALL_S)
            assert desktop._claim_instance() is True
        assert kernel32.polls == 0 and len(kernel32._ours) == 1

    @pytest.mark.parametrize("content", [None, "{", "[]", "{}", '{"at": "空"}'])
    def test_without_a_usable_record_it_starts(self, windows, notices, content):
        windows(gone_after=0)
        if content is not None:
            record = upgrade_service.get_app_data_dir() / "upgrade_handover.json"
            record.write_text(content, encoding="utf-8")
        assert desktop._claim_instance() is True

    def test_the_wait_covers_the_longest_normal_quit(self):
        kill_one_child_s = 5
        assert (
            desktop.INSTANCE_WAIT_S > desktop.SERVER_JOIN_TIMEOUT_S + kill_one_child_s
        )

    def test_the_wait_outlasts_setup(self):
        """A notice shown while Setup may still go on would hold its files."""
        script = Path(desktop.__file__).parent / "tooling" / "windows" / "setup.iss"
        text = script.read_text(encoding="utf-8-sig")
        loop = re.search(r"while \(Waited < (\d+)\).*?Sleep\((\d+)\)", text, re.DOTALL)
        assert loop is not None
        rounds, pause_ms = int(loop.group(1)), int(loop.group(2))
        grace_s = 0.5
        assert desktop.INSTANCE_WAIT_S > rounds * pause_ms / 1000 + 2 * grace_s
        assert desktop.INSTANCE_POLL_S < grace_s

    @pytest.mark.parametrize("claimed", [True, False])
    def test_main_goes_on_only_with_the_claim(self, monkeypatch, claimed):
        class _Started(BaseException):
            pass

        def start():
            raise _Started

        monkeypatch.setattr(desktop, "harden_frozen_windows", lambda: None)
        monkeypatch.setattr(desktop, "_claim_instance", lambda: claimed)
        monkeypatch.setattr(desktop, "create_server_socket", start)
        monkeypatch.setattr(desktop.os, "_exit", _exit)
        with pytest.raises(_Started if claimed else _Exit):
            desktop.main()


class TestUpdateRecord:
    """What a second launch concludes from ``upgrade_handover.json``."""

    @pytest.fixture(autouse=True)
    def _own_data_dir(self, tmp_path, monkeypatch):
        monkeypatch.setenv("SAKADESK_DATA_DIR", str(tmp_path / "さくら太郎"))

    @staticmethod
    def _check() -> tuple[bool, str]:
        with capture_logs() as logs:
            answer = update_is_installing()
        (entry,) = [e for e in logs if e["event"] == "update_handover_checked"]
        assert "さくら太郎" not in repr(logs)
        return answer, entry["outcome"]

    @pytest.mark.parametrize(
        "age_s,expected",
        [
            (0, (True, "installing")),
            (UPDATE_HANDOVER_FRESH_S - 1, (True, "installing")),
            (UPDATE_HANDOVER_FRESH_S, (False, "stale")),
            (3 * 86400 + 5, (False, "stale")),
            (-60, (False, "stale")),  # the clock was set back
        ],
    )
    def test_only_a_fresh_record_counts(self, age_s, expected):
        with time_machine.travel("2026-12-25T10:00:00Z", tick=False) as now:
            upgrade_service.record_handover(APP_VERSION, "99.0.0")
            now.shift(age_s)
            assert self._check() == expected

    def test_a_record_of_another_version_does_not_count(self):
        upgrade_service.record_handover("0.0.1", "99.0.0")
        assert self._check() == (False, "other_version")

    def test_a_record_without_a_version_does_not_count(self):
        record = upgrade_service.get_app_data_dir() / "upgrade_handover.json"
        written = datetime.now(timezone.utc).isoformat()
        record.write_text(json.dumps({"at": written}), encoding="utf-8")
        assert self._check() == (False, "unreadable")

    def test_no_record_means_no_update(self):
        assert self._check() == (False, "none")

    @pytest.mark.parametrize("content", ["{", "[]", "{}", '{"at": 5}', '{"at": "空"}'])
    def test_an_unusable_record_does_not_count_and_is_left_alone(self, content):
        record = upgrade_service.get_app_data_dir() / "upgrade_handover.json"
        record.write_text(content, encoding="utf-8")
        assert self._check() == (False, "unreadable")
        assert record.read_text(encoding="utf-8") == content


@pytest.mark.parametrize("found,expected", [(0, False), (7, True)])
def test_focusing_tells_whether_there_is_a_window(found, expected):
    user32 = SimpleNamespace(
        FindWindowW=lambda _cls, _title: found,
        IsWindowVisible=lambda _hwnd: 1,
        IsIconic=lambda _hwnd: 0,
        ShowWindow=lambda _hwnd, _how: 1,
        SetForegroundWindow=lambda _hwnd: 1,
    )
    assert desktop._focus_window(None, user32=user32) is expected


class _FakeTk:
    """Just enough tkinter to read a notice and press its buttons."""

    LEFT, RIGHT, E = "left", "right", "e"

    def __init__(self) -> None:
        self.texts: list[str] = []
        self.commands: dict[str, Callable[[], Any]] = {}
        self.titles: list[str] = []
        self.loops = 0

    def _widget(self, *_args, text: str = "", command=None, **_kw):
        if text:
            self.texts.append(text)
        if command is not None:
            self.commands[text] = command
        return SimpleNamespace(pack=lambda **_kw: None)

    Label = Frame = Button = _widget

    def Tk(self):  # noqa: N802 (tkinter name)
        def mainloop() -> None:
            self.loops += 1

        return SimpleNamespace(
            title=self.titles.append,
            resizable=lambda *_args: None,
            destroy=lambda: None,
            mainloop=mainloop,
        )


@pytest.fixture
def tk(monkeypatch) -> _FakeTk:
    fake = _FakeTk()
    monkeypatch.setitem(sys.modules, "tkinter", fake)  # type: ignore[arg-type]
    return fake


class TestCrashNotice:
    def test_it_uses_the_ui_language_and_shows_only_catalog_text(self, tk, strings):
        desktop.show_error_dialog()
        assert strings == [("desktop", "ja")]
        assert tk.loops == 1
        # Every word on screen comes from the catalog; the title is the app's.
        assert sorted(tk.texts) == ["<close>", "<crash>", "<open_logs>"]
        assert tk.titles == ["SakaDesk"]

    def test_it_can_open_the_log_folder(self, tk, strings, monkeypatch, tmp_path):
        opened: list[str] = []
        monkeypatch.setattr(desktop, "get_logs_dir", lambda: tmp_path)
        monkeypatch.setattr(desktop.os, "startfile", opened.append, raising=False)
        desktop.show_error_dialog()
        tk.commands["<open_logs>"]()
        assert opened == [str(tmp_path)]

    def test_a_folder_that_cannot_open_is_logged_without_its_path(self, monkeypatch):
        def broken(_path):
            raise PermissionError(13, "denied", SECRET_PATH)

        monkeypatch.setattr(desktop, "get_logs_dir", lambda: SECRET_PATH)
        monkeypatch.setattr(desktop.os, "startfile", broken, raising=False)
        with capture_logs() as logs:
            desktop._open_logs_folder()
        (entry,) = [e for e in logs if e["event"] == "logs_folder_open_failed"]
        assert entry["error_type"] == "PermissionError"
        assert "さくら太郎" not in repr(logs)


class TestNoticeTexts:
    @pytest.mark.parametrize("lang", i18n.SUPPORTED)
    def test_every_language_has_every_text(self, lang):
        path = i18n._I18N_DIR / lang / "desktop.json"
        catalogue = json.loads(path.read_text(encoding="utf-8"))
        assert set(catalogue) == set(desktop._NOTICE_FALLBACK)
        assert all(isinstance(v, str) and v.strip() for v in catalogue.values())
        # The title by which a second launch and Setup look for the app.
        assert catalogue["notice_title"] != "SakaDesk"

    def test_the_built_in_text_is_the_english_catalogue(self):
        path = i18n._I18N_DIR / "en" / "desktop.json"
        catalogue = json.loads(path.read_text(encoding="utf-8"))
        assert desktop._NOTICE_FALLBACK == catalogue

    @pytest.mark.parametrize("content", [None, "{", "[]", "{}"])
    def test_an_unusable_catalogue_still_gives_words(
        self, tk, monkeypatch, tmp_path, content
    ):
        for lang in ("en", "ja"):
            (tmp_path / lang).mkdir()
            if content is not None:
                path = tmp_path / lang / "desktop.json"
                path.write_text(content, encoding="utf-8")
        monkeypatch.setattr(i18n, "_I18N_DIR", tmp_path)
        monkeypatch.setattr(desktop.settings_store, "read_config_sync", lambda: {})
        monkeypatch.setattr(desktop, "resolve_ui_language", lambda _config: "ja")
        i18n._load.cache_clear()
        try:
            with capture_logs() as logs:
                desktop.show_error_dialog()
        finally:
            i18n._load.cache_clear()
        built_in = desktop._NOTICE_FALLBACK
        assert sorted(tk.texts) == sorted(
            built_in[key] for key in ("crash", "open_logs", "close")
        )
        assert "notice_text_missing" in [e["event"] for e in logs]


class TestNoWebView2:
    def test_it_says_what_is_missing_then_quits_properly(
        self, tk, strings, monkeypatch
    ):
        order: list[str] = []
        opened: list[str] = []
        thread = object()

        def stop(given) -> None:
            assert given is thread
            order.append("server")
            raise _Exit(0)

        monkeypatch.setattr(desktop, "_quitting", False)
        monkeypatch.setattr(desktop, "_stop_server_and_exit", stop)
        monkeypatch.setattr(desktop.nav_guard, "open_external", opened.append)
        with capture_logs() as logs, pytest.raises(_Exit):
            desktop._leave_without_webview2(
                lambda: order.append("tray"),
                thread,  # type: ignore[arg-type]
            )
        assert order == ["tray", "server"]
        assert desktop._quitting is True  # a late toast click touches no window
        assert sorted(tk.texts) == ["<close>", "<webview2_get>", "<webview2_missing>"]
        tk.commands["<webview2_get>"]()
        assert opened == [desktop.WEBVIEW2_URL]
        assert desktop.WEBVIEW2_URL.startswith("https://developer.microsoft.com/")
        assert "start_stopped" in [e["event"] for e in logs]

    @pytest.mark.parametrize("missing", [True, False])
    def test_main_opens_the_window_only_with_webview2(self, monkeypatch, missing):
        class _Opened(BaseException):
            pass

        def opened(*_args, **_kw):
            raise _Opened

        def left(_stop_tray, _thread):
            raise _Exit(0)

        nothing = lambda *_args, **_kw: None  # noqa: E731
        for name in (
            "harden_frozen_windows",
            "start_server",
            "_require_server",
            "_register_app_identity",
            "_reconcile_autostart",
            "_load_window_placement",
            "_install_navigation_guard",
            "request_initial_tooltip",
        ):
            monkeypatch.setattr(desktop, name, nothing)
        for name in (
            "set_ui_zoom_handler",
            "set_open_chat_handler",
            "set_open_login_handler",
            "set_open_memories_handler",
            "set_call_popup_host",
            "set_open_window_handler",
        ):
            monkeypatch.setattr(desktop.desktop_bridge, name, nothing)
        monkeypatch.setattr(desktop.platform, "system", lambda: "Windows")
        monkeypatch.setattr(desktop, "_claim_instance", lambda: True)
        monkeypatch.setattr(desktop, "create_server_socket", lambda: (50000, None))
        monkeypatch.setattr(desktop, "_main_window_kwargs", lambda *_args: {})
        monkeypatch.setattr(
            desktop,
            "TrayController",
            lambda **_kw: SimpleNamespace(start=nothing, stop=nothing, available=False),
        )
        monkeypatch.setattr(desktop.nav_guard, "webview2_missing", lambda: missing)
        watched: list[Any] = []
        monkeypatch.setattr(desktop, "watch_webview2", watched.append)
        monkeypatch.setattr(desktop, "_leave_without_webview2", left)
        monkeypatch.setattr(desktop.webview, "start", opened)
        # Should main() crash, fail here: no real exit, crash.log or dialog.
        monkeypatch.setattr(desktop.os, "_exit", _exit)
        monkeypatch.setattr(desktop, "record_crash", nothing)
        monkeypatch.setattr(desktop, "show_error_dialog", nothing)
        with pytest.raises(_Exit if missing else _Opened) as caught:
            desktop.main()
        assert caught.value.args == ((0,) if missing else ())
        # Hooked before the window loop starts.
        assert watched == [desktop.nav_guard._load_edgechrome]


def test_every_launch_takes_a_free_port_and_ignores_the_old_port_file(
    tmp_path, monkeypatch
):
    """A port file left by an earlier version is neither used nor rewritten."""
    probe = socket.socket()
    probe.bind(("127.0.0.1", 0))
    saved = probe.getsockname()[1]
    probe.close()
    port_file = tmp_path / ".port"
    port_file.write_text(str(saved), encoding="utf-8")
    monkeypatch.setattr(desktop, "get_app_data_dir", lambda: tmp_path)
    asked: list[int] = []

    class _Socket(socket.socket):
        def bind(self, address):
            asked.append(address[1])
            super().bind(address)

    monkeypatch.setattr(desktop.socket, "socket", _Socket)
    port, sock = desktop.create_server_socket()
    try:
        assert asked == [0]
        assert sock.getsockname() == ("127.0.0.1", port)
        assert sock.getsockopt(socket.SOL_SOCKET, socket.SO_ACCEPTCONN) == 1
        assert port_file.read_text(encoding="utf-8") == str(saved)
    finally:
        sock.close()


def test_the_backend_is_imported_only_inside_main(tmp_path):
    """A fresh interpreter: the rest of the suite has backend.main loaded."""
    code = (
        "import sys, unittest.mock\n"
        "sys.modules['webview'] = unittest.mock.MagicMock()\n"
        "import desktop\n"
        "assert 'backend.main' not in sys.modules\n"
        "desktop._load_backend()\n"
        "assert desktop.app is not None\n"
    )
    done = subprocess.run(
        [sys.executable, "-c", code],
        cwd=Path(desktop.__file__).parent,
        env={**os.environ, "SAKADESK_DATA_DIR": str(tmp_path)},
        capture_output=True,
        encoding="utf-8",
        errors="replace",
        timeout=120,
    )
    assert done.returncode == 0, done.stderr


def test_a_failing_webview_import_reaches_crash_log(tmp_path):
    """Run as the app is run; the stand-in ``webview`` fails before any window."""
    broken = tmp_path / "broken"
    broken.mkdir()
    (broken / "webview.py").write_text(
        "raise RuntimeError('窓の読み込み失敗')\n", encoding="utf-8"
    )
    done = subprocess.run(
        [sys.executable, str(Path(desktop.__file__))],
        env={
            **os.environ,
            "PYTHONPATH": str(broken),
            "SAKADESK_DATA_DIR": str(tmp_path / "data"),
        },
        capture_output=True,
        encoding="utf-8",
        errors="replace",
        timeout=120,
    )
    assert done.returncode == 1, done.stderr
    saved = (tmp_path / "data" / "logs" / "crash.log").read_text(encoding="utf-8")
    assert "窓の読み込み失敗" in saved
