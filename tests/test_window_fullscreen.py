"""window_fullscreen: the page's full-screen request reaches the WinForms form."""

from __future__ import annotations

from types import SimpleNamespace

from structlog.testing import capture_logs

import window_fullscreen as wfs
import window_placement as wp
from backend.services import desktop_bridge


class FakeForm:
    """The WinForms form as far as window_fullscreen uses it; BeginInvoke queues."""

    def __init__(self, invoke_required: bool = True, fullscreen: bool = False) -> None:
        self.InvokeRequired = invoke_required
        self.is_fullscreen = fullscreen
        self.toggles = 0
        self.queued: list = []

    def toggle_fullscreen(self) -> None:
        self.toggles += 1
        self.is_fullscreen = not self.is_fullscreen

    def BeginInvoke(self, delegate) -> None:
        self.queued.append(delegate)

    def run_queued(self) -> None:
        for d in self.queued:
            d()
        self.queued.clear()


def action(fn):
    """Stand-in for System.Action: the callable itself."""
    return fn


def window(form):
    return SimpleNamespace(native=form)


class TestApply:
    def test_queues_on_the_gui_thread_without_waiting(self):
        form = FakeForm()
        assert wfs.apply_fullscreen(window(form), True, action=action) is True
        assert form.is_fullscreen is False  # nothing yet: only queued
        form.run_queued()
        assert form.is_fullscreen is True

    def test_runs_at_once_on_the_gui_thread(self):
        form = FakeForm(invoke_required=False)
        assert wfs.apply_fullscreen(window(form), True) is True
        assert form.is_fullscreen is True

    def test_leaves_full_screen(self):
        form = FakeForm(fullscreen=True)
        wfs.apply_fullscreen(window(form), False, action=action)
        form.run_queued()
        assert form.is_fullscreen is False

    def test_a_repeated_request_changes_nothing(self):
        form = FakeForm(fullscreen=True)
        with capture_logs() as logs:
            wfs.apply_fullscreen(window(form), True, action=action)
            form.run_queued()
        assert form.toggles == 0
        assert logs == [
            {
                "event": "window_fullscreen",
                "log_level": "info",
                "on": True,
                "changed": False,
            }
        ]

    def test_without_a_native_form_nothing_is_queued(self):
        with capture_logs() as logs:
            assert wfs.apply_fullscreen(window(None), True, action=action) is False
        assert logs[0]["event"] == "window_fullscreen_failed"
        assert logs[0]["error_type"] == "no_native"

    def test_a_failing_toggle_is_logged_not_raised(self):
        form = FakeForm()

        def boom() -> None:
            raise RuntimeError("secret detail")

        form.toggle_fullscreen = boom
        with capture_logs() as logs:
            wfs.apply_fullscreen(window(form), True, action=action)
            form.run_queued()
        assert logs == [
            {
                "event": "window_fullscreen_failed",
                "log_level": "warning",
                "phase": "gui",
                "error_type": "RuntimeError",
            }
        ]

    def test_a_failing_queue_is_logged_not_raised(self):
        form = FakeForm()

        def boom(_delegate) -> None:
            raise OSError("gone")

        form.BeginInvoke = boom
        with capture_logs() as logs:
            assert wfs.apply_fullscreen(window(form), True, action=action) is False
        assert logs[0]["phase"] == "queue"
        assert logs[0]["error_type"] == "OSError"


class TestBridge:
    def test_without_a_window_the_request_is_not_applied(self):
        desktop_bridge.set_fullscreen_handler(None)
        with capture_logs() as logs:
            assert desktop_bridge.set_fullscreen(True) is False
        assert logs[0]["event"] == "window_fullscreen_unhandled"

    def test_hands_the_request_to_the_window(self):
        seen: list[bool] = []
        desktop_bridge.set_fullscreen_handler(lambda on: seen.append(on) or True)
        try:
            assert desktop_bridge.set_fullscreen(True) is True
            assert desktop_bridge.set_fullscreen(False) is True
        finally:
            desktop_bridge.set_fullscreen_handler(None)
        assert seen == [True, False]

    def test_a_failing_handler_is_logged_not_raised(self):
        def boom(_on: bool) -> bool:
            raise RuntimeError("secret detail")

        desktop_bridge.set_fullscreen_handler(boom)
        try:
            with capture_logs() as logs:
                assert desktop_bridge.set_fullscreen(True) is False
        finally:
            desktop_bridge.set_fullscreen_handler(None)
        assert logs[0]["event"] == "window_fullscreen_failed"
        assert logs[0]["error_type"] == "RuntimeError"
        assert "secret" not in str(logs)


class TestPlacementWhileFullScreen:
    def test_a_window_closed_in_full_screen_saves_the_placement_it_had_before(self):
        box = lambda x, y, w, h: SimpleNamespace(X=x, Y=y, Width=w, Height=h)  # noqa: E731
        api = SimpleNamespace(
            NORMAL="normal", MINIMIZED="minimized", MAXIMIZED="maximized", make_rect=box
        )
        form = SimpleNamespace(
            is_fullscreen=True,
            WindowState="maximized",
            Bounds=box(0, 0, 3840, 2160),
            RestoreBounds=box(0, 0, 3840, 2160),
            old_state="normal",
            old_location=SimpleNamespace(X=449, Y=92),
            old_size=SimpleNamespace(Width=3018, Height=1908),
        )
        placement = wp.WindowPlacement(form, None, winforms=api)
        assert placement.snapshot() == {
            "width": 3018,
            "height": 1908,
            "x": 449,
            "y": 92,
            "maximized": False,
        }
