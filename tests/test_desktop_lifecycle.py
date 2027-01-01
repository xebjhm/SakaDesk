"""Tests for desktop.py lifecycle logic (single-instance guard + atomic settings).

Covers the pure/injectable pieces of the SD-AUX-01/03 fixes without booting the
GUI: the ``webview`` module is already mocked in conftest, so ``import desktop``
is safe here.

- SD-AUX-01: ``_acquire_instance_mutex`` must return False when the named mutex
  already exists (ERROR_ALREADY_EXISTS) so a second launch bails out cleanly,
  and True for the first instance / on failure (fail-open).
- SD-AUX-03: ``_save_window_data_to_settings`` must write settings.json
  atomically and never lose unrelated keys already present in the file.
"""

from __future__ import annotations

import ast
import json
import re
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import call

from structlog.testing import capture_logs

import desktop


class _FakeKernel32:
    """Minimal stand-in for ctypes.windll.kernel32 used by the mutex guard."""

    def __init__(self, handle: int, last_error: int) -> None:
        self._handle = handle
        self._last_error = last_error

    def CreateMutexW(self, _sec, _initial, _name):  # noqa: N802 (Win32 name)
        return self._handle

    def GetLastError(self):  # noqa: N802 (Win32 name)
        return self._last_error


def _patch_windows(monkeypatch, kernel32) -> None:
    monkeypatch.setattr(desktop.platform, "system", lambda: "Windows")
    monkeypatch.setattr(
        desktop.ctypes, "windll", SimpleNamespace(kernel32=kernel32), raising=False
    )
    # Reset the module global so one test's handle can't leak into another.
    monkeypatch.setattr(desktop, "_instance_mutex_handle", None, raising=False)


class TestSingleInstanceGuard:
    def test_first_instance_returns_true(self, monkeypatch):
        # New mutex created, no prior owner -> we are the first instance.
        _patch_windows(monkeypatch, _FakeKernel32(handle=0x1234, last_error=0))
        assert desktop._acquire_instance_mutex() is True

    def test_second_instance_returns_false(self, monkeypatch):
        # CreateMutexW still returns a handle but flags ERROR_ALREADY_EXISTS.
        _patch_windows(
            monkeypatch,
            _FakeKernel32(handle=0x1234, last_error=desktop._ERROR_ALREADY_EXISTS),
        )
        assert desktop._acquire_instance_mutex() is False

    def test_null_handle_fails_open(self, monkeypatch):
        # CreateMutexW failure returns NULL (0) without raising -> fail open so
        # the app still starts (mutex protection merely absent).
        _patch_windows(monkeypatch, _FakeKernel32(handle=0, last_error=0))
        assert desktop._acquire_instance_mutex() is True

    def test_non_windows_fails_open(self, monkeypatch):
        monkeypatch.setattr(desktop.platform, "system", lambda: "Linux")
        assert desktop._acquire_instance_mutex() is True


class TestAtomicSettingsWrite:
    def test_preserves_existing_keys(self, tmp_path):
        settings_path = tmp_path / "settings.json"
        settings_path.write_text(
            json.dumps({"language": "ja", "translation_provider": "gemini"}),
            encoding="utf-8",
        )

        desktop._save_window_data_to_settings(
            {"width": 1000, "height": 700, "x": 10, "y": 20}, settings_path
        )

        loaded = json.loads(settings_path.read_text(encoding="utf-8"))
        assert loaded["language"] == "ja"
        assert loaded["translation_provider"] == "gemini"
        assert loaded["window"] == {"width": 1000, "height": 700, "x": 10, "y": 20}

    def test_creates_file_when_missing(self, tmp_path):
        settings_path = tmp_path / "sub" / "settings.json"  # parent doesn't exist
        desktop._save_window_data_to_settings(
            {"width": 800, "height": 600}, settings_path
        )
        loaded = json.loads(settings_path.read_text(encoding="utf-8"))
        assert loaded["window"] == {"width": 800, "height": 600}

    def test_no_leftover_tmp_files(self, tmp_path):
        settings_path = tmp_path / "settings.json"
        desktop._save_window_data_to_settings(
            {"width": 800, "height": 600}, settings_path
        )
        # atomic_write_json must clean up its mkstemp temp file.
        assert [p.name for p in tmp_path.iterdir()] == ["settings.json"]


class TestLegacyWindowMigration:
    def test_keeps_legacy_file_when_settings_unreadable(self, tmp_path, monkeypatch):
        """An unreadable settings.json is not overwritten, so the legacy
        window.json must survive for a later migration attempt."""
        monkeypatch.setattr(desktop, "get_app_data_dir", lambda: tmp_path)
        (tmp_path / "settings.json").write_text("{broken", encoding="utf-8")
        legacy = tmp_path / "window.json"
        legacy.write_text(json.dumps({"width": 900, "height": 700}), encoding="utf-8")

        desktop._load_window_placement()

        assert legacy.exists()
        assert (tmp_path / "settings.json").read_text(encoding="utf-8") == "{broken"


class TestMainWindowKwargs:
    def test_sets_a_minimum_size(self, monkeypatch):
        """D4b: pywebview's default minimum (200 x 100) let the album collapse."""
        monkeypatch.setattr(
            desktop.window_geometry, "min_window_size", lambda: (960, 640)
        )
        kwargs = desktop._main_window_kwargs(None, 8000, False)
        assert kwargs["min_size"] == (960, 640)
        assert kwargs["resizable"] is True and kwargs["hidden"] is False
        assert (
            kwargs["url"] == f"http://127.0.0.1:8000/#t={desktop.api_auth.LAUNCH_TOKEN}"
        )

    def test_windows_opens_at_the_logical_first_open_size(self, monkeypatch):
        """WinForms DPI-scales create_window sizes, so the saved DEVICE-pixel
        bounds are applied in Form.Load (window_placement), never here."""
        monkeypatch.setattr(desktop.platform, "system", lambda: "Windows")
        monkeypatch.setattr(
            desktop.window_geometry, "first_open_size", lambda: (1200, 800)
        )
        saved = desktop.window_geometry.SavedPlacement(3018, 1908, 449, 92, True)
        kwargs = desktop._main_window_kwargs(saved, 8000, True)
        assert (kwargs["width"], kwargs["height"]) == (1200, 800)
        assert kwargs["x"] is None and kwargs["y"] is None
        assert kwargs["hidden"] is True

    def test_other_platforms_pass_the_saved_bounds(self, monkeypatch):
        monkeypatch.setattr(desktop.platform, "system", lambda: "Linux")
        saved = desktop.window_geometry.SavedPlacement(1300, 900, 40, 50, False)
        kwargs = desktop._main_window_kwargs(saved, 8000, False)
        assert (kwargs["width"], kwargs["height"], kwargs["x"], kwargs["y"]) == (
            1300,
            900,
            40,
            50,
        )

    def test_text_select_true_so_pywebview_injects_no_style(self):
        """The app CSP (style-src 'self') refuses pywebview's injected
        ``body{user-select:none}`` <style>; the app's own CSS carries that rule."""
        kwargs = desktop._main_window_kwargs(None, 8000, False)
        assert kwargs["text_select"] is True


class TestLoadWindowPlacement:
    def test_reads_the_saved_placement(self, tmp_path, monkeypatch):
        monkeypatch.setattr(desktop, "get_app_data_dir", lambda: tmp_path)
        (tmp_path / "settings.json").write_text(
            json.dumps(
                {
                    "window": {
                        "width": 3018,
                        "height": 1908,
                        "x": 449,
                        "y": 92,
                        "maximized": True,
                    }
                }
            ),
            encoding="utf-8",
        )
        assert (
            desktop._load_window_placement()
            == desktop.window_geometry.SavedPlacement(3018, 1908, 449, 92, True)
        )

    def test_nothing_saved_is_none(self, tmp_path, monkeypatch):
        monkeypatch.setattr(desktop, "get_app_data_dir", lambda: tmp_path)
        assert desktop._load_window_placement() is None


def _is_call_to(stmt: ast.stmt, dotted: str) -> bool:
    """True when ``stmt`` is a bare expression statement calling ``dotted``."""
    if not (isinstance(stmt, ast.Expr) and isinstance(stmt.value, ast.Call)):
        return False
    return ast.unparse(stmt.value.func) == dotted


class TestQuittingAfterGuiLoop:
    def test_main_marks_quitting_as_soon_as_the_gui_loop_returns(self):
        source = Path(desktop.__file__).resolve().read_text(encoding="utf-8")
        (main,) = [
            n
            for n in ast.parse(source).body
            if isinstance(n, ast.FunctionDef) and n.name == "main"
        ]
        blocks = [
            block
            for node in ast.walk(main)
            for field in ("body", "orelse", "finalbody")
            if isinstance(block := getattr(node, field, None), list)
        ]
        (block, at) = [
            (block, i)
            for block in blocks
            for i, stmt in enumerate(block)
            if _is_call_to(stmt, "webview.start")
        ][0]
        following = block[at + 1]
        assert _is_call_to(following, "_mark_quitting")
        assert isinstance(following, ast.Expr)
        assert isinstance(following.value, ast.Call) and not following.value.args


class TestQuitRegistration:
    def test_desktop_registers_the_tray_quit_handler(self):
        source = Path(desktop.__file__).resolve().read_text(encoding="utf-8")
        (main,) = [
            n
            for n in ast.parse(source).body
            if isinstance(n, ast.FunctionDef) and n.name == "main"
        ]
        calls = [n for n in ast.walk(main) if isinstance(n, ast.Call)]
        (register,) = [
            c for c in calls if ast.unparse(c.func) == "app_control.register_quit"
        ]
        (tray,) = [c for c in calls if ast.unparse(c.func) == "TrayController"]
        (on_quit,) = [k.value for k in tray.keywords if k.arg == "on_quit"]
        assert [ast.unparse(a) for a in register.args] == [ast.unparse(on_quit)]
        (built,) = [
            n.value
            for n in ast.walk(main)
            if isinstance(n, ast.Assign)
            and [ast.unparse(t) for t in n.targets] == [ast.unparse(on_quit)]
        ]
        assert isinstance(built, ast.Call)
        assert ast.unparse(built.func) == "make_quit_handler"
        (loop,) = [c for c in calls if ast.unparse(c.func) == "webview.start"]
        assert register.lineno < loop.lineno


class TestNavigationGuardInstall:
    def test_main_installs_the_guard_before_the_gui_loop_starts(self):
        source = (Path(desktop.__file__).resolve()).read_text(encoding="utf-8")
        body = source[source.index("\ndef main(") :]
        install_at = body.index("        _install_navigation_guard(")
        start = re.search(r"^ +webview\.start\($", body, re.MULTILINE)
        assert start is not None
        assert install_at < start.start()

    def test_skipped_off_windows(self):
        calls: list[dict] = []
        with capture_logs() as logs:
            assert (
                desktop._install_navigation_guard(
                    8765, is_windows=False, install=lambda **kw: calls.append(kw)
                )
                is False
            )
        assert calls == []
        assert {
            "event": "nav_guard",
            "installed": False,
            "reason": "platform",
            "log_level": "info",
        } in logs

    def test_installs_with_the_app_origin_on_windows(self):
        calls: list[dict] = []
        assert desktop._install_navigation_guard(
            8765, is_windows=True, install=lambda **kw: calls.append(kw) is None
        )
        assert calls == [{"host": "127.0.0.1", "port": 8765}]

    def test_new_window_links_open_in_the_browser_explicitly(self):
        assert (
            call("OPEN_EXTERNAL_LINKS_IN_BROWSER", True)
            in desktop.webview.settings.__setitem__.call_args_list
        )


class TestUpdaterSelfCheckFlag:
    """OD-6: ``--self-check-updater`` runs before anything else and maps to exit codes."""

    @staticmethod
    def _run(monkeypatch, argv, self_check):
        from backend.services import release_signing

        exits: list[int] = []

        class _Exit(BaseException):
            pass

        def fake_exit(code):
            exits.append(code)
            raise _Exit

        monkeypatch.setattr(desktop.os, "_exit", fake_exit, raising=False)
        monkeypatch.setattr(release_signing, "self_check", self_check)
        try:
            desktop._run_updater_self_check(argv)
        except _Exit:
            pass
        return exits

    def test_no_flag_does_nothing(self, monkeypatch):
        calls = []
        exits = self._run(monkeypatch, ["SakaDesk.exe"], lambda: calls.append(1))
        assert exits == [] and calls == []

    def test_success_exits_zero(self, monkeypatch):
        calls = []
        exits = self._run(
            monkeypatch,
            ["SakaDesk.exe", "--self-check-updater"],
            lambda: calls.append(1),
        )
        assert calls == [1]
        assert exits == [0]

    def test_failure_exits_one(self, monkeypatch):
        def broken():
            raise RuntimeError("boom")

        exits = self._run(monkeypatch, ["--self-check-updater"], broken)
        assert exits == [1]

    def test_the_flag_is_handled_before_main_and_the_heavy_imports(self):
        source = (Path(desktop.__file__)).read_text(encoding="utf-8")
        tree = ast.parse(source)
        names = []
        for node in tree.body:
            if isinstance(node, ast.Import):
                names.append(node.names[0].name)
            elif isinstance(node, ast.Expr) and isinstance(node.value, ast.Call):
                func = node.value.func
                names.append(
                    func.id if isinstance(func, ast.Name) else ast.unparse(func)
                )
        assert names.index("_run_updater_self_check") < names.index("webview")
        assert names.index("_run_faces_self_check") < names.index("webview")
        assert names.index("_run_updater_self_check") < names.index(
            "_run_faces_self_check"
        )


class TestFacesSelfCheckFlag:
    """R3 Task 9: ``--self-check-faces`` runs before anything else and maps to exit codes."""

    @staticmethod
    def _run(monkeypatch, argv, run):
        from backend.services.memories.faces import selfcheck

        exits: list[int] = []

        class _Exit(BaseException):
            pass

        def fake_exit(code):
            exits.append(code)
            raise _Exit

        monkeypatch.setattr(desktop.os, "_exit", fake_exit, raising=False)
        monkeypatch.setattr(selfcheck, "run", run)
        try:
            desktop._run_faces_self_check(argv)
        except _Exit:
            pass
        return exits

    def test_no_flag_does_nothing(self, monkeypatch):
        calls = []
        exits = self._run(monkeypatch, ["SakaDesk.exe"], lambda: calls.append(1))
        assert exits == [] and calls == []

    def test_the_updater_flag_does_not_run_the_faces_check(self, monkeypatch):
        calls = []
        exits = self._run(
            monkeypatch,
            ["SakaDesk.exe", "--self-check-updater"],
            lambda: calls.append(1),
        )
        assert exits == [] and calls == []

    def test_success_exits_zero(self, monkeypatch, capsys):
        calls = []
        exits = self._run(
            monkeypatch,
            ["SakaDesk.exe", "--self-check-faces"],
            lambda: calls.append(1),
        )
        assert calls == [1]
        assert exits == [0]
        assert capsys.readouterr() == ("", "")

    def test_failure_exits_one_after_naming_the_stage(self, monkeypatch, capsys):
        from backend.services.memories.faces import selfcheck

        def broken():
            raise selfcheck.SelfCheckFailed("video")

        exits = self._run(monkeypatch, ["--self-check-faces"], broken)
        assert exits == [1]
        assert capsys.readouterr() == (
            "",
            "faces self-check failed: stage=video reason=check_failed\n",
        )

    def test_an_unavailable_stack_names_its_reason(self, monkeypatch, capsys):
        from backend.services.memories.faces import detector

        def broken():
            raise detector.FacesUnavailable("model_hash")

        exits = self._run(monkeypatch, ["--self-check-faces"], broken)
        assert exits == [1]
        assert capsys.readouterr().err == (
            "faces self-check failed: stage=load reason=model_hash\n"
        )

    def test_any_exception_exits_one(self, monkeypatch, capsys):
        def broken():
            raise RuntimeError("boom")

        exits = self._run(monkeypatch, ["--self-check-faces"], broken)
        assert exits == [1]
        assert capsys.readouterr().err == (
            "faces self-check failed: stage=run reason=RuntimeError\n"
        )

    def test_a_windowed_app_without_stderr_still_exits_one(self, monkeypatch):
        def broken():
            raise RuntimeError("boom")

        monkeypatch.setattr(desktop.sys, "stderr", None)
        exits = self._run(monkeypatch, ["--self-check-faces"], broken)
        assert exits == [1]

    def test_the_failure_is_matched_by_class_not_by_name(self):
        """Review Minor 5: the classes themselves decide, so a renamed class
        cannot silently turn into ``stage=run``, and a look-alike class with
        the same name is not taken for one."""
        from backend.services.memories.faces import detector, selfcheck

        class SelfCheckFailed(Exception):  # same name, another class
            stage = "video"

        class Probe(selfcheck.SelfCheckFailed):  # another name, the class
            pass

        assert desktop._faces_check_failure(Probe("embed")) == ("embed", "check_failed")
        assert desktop._faces_check_failure(SelfCheckFailed()) == (
            "run",
            "SelfCheckFailed",
        )
        unavailable = type("Renamed", (detector.FacesUnavailable,), {})
        assert desktop._faces_check_failure(unavailable("model_hash")) == (
            "load",
            "model_hash",
        )

    def test_matching_the_failure_imports_nothing(self, monkeypatch):
        """Nothing is imported to name a failure: before the face modules
        were imported no exception can be one of theirs."""
        import sys

        for name in (
            "backend.services.memories.faces.selfcheck",
            "backend.services.memories.faces.detector",
        ):
            monkeypatch.delitem(sys.modules, name, raising=False)
        assert desktop._faces_check_failure(ImportError("x")) == ("run", "ImportError")
        assert "backend.services.memories.faces.selfcheck" not in sys.modules
        assert "backend.services.memories.faces.detector" not in sys.modules


class TestWindowDataToSave:
    def test_the_placement_snapshot_is_saved(self):
        placement = SimpleNamespace(snapshot=lambda: {"width": 1, "maximized": True})
        assert desktop._window_data_to_save(SimpleNamespace(), placement) == {
            "width": 1,
            "maximized": True,
        }

    def test_without_a_placement_pywebview_bounds_are_saved(self):
        window = SimpleNamespace(x=449, y=92, width=3018, height=1908)
        assert desktop._window_data_to_save(window, None) == {
            "width": 3018,
            "height": 1908,
            "x": 449,
            "y": 92,
            "maximized": False,
        }

    def test_a_minimized_window_without_a_placement_saves_nothing(self):
        window = SimpleNamespace(x=-32000, y=-32000, width=160, height=28)
        with capture_logs() as logs:
            assert desktop._window_data_to_save(window, None) is None
        assert {
            "event": "window_geometry_save_skipped",
            "reason": "minimized",
            "log_level": "info",
        } in logs
