"""window_zoom: the interface zoom setting becomes the WebView2 zoom factor."""

from __future__ import annotations

from types import SimpleNamespace

from structlog.testing import capture_logs

import window_zoom as wz


class FakeForm:
    """The WinForms form as far as window_zoom uses it; BeginInvoke queues."""

    def __init__(self, invoke_required: bool = True, core: bool = True) -> None:
        self.InvokeRequired = invoke_required
        self.queued: list = []
        self.webview = SimpleNamespace(
            ZoomFactor=1.0,
            CoreWebView2=SimpleNamespace(
                Settings=SimpleNamespace(IsZoomControlEnabled=True)
            )
            if core
            else None,
        )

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
        wz.apply_ui_zoom(window(form), 125, action=action)
        assert form.webview.ZoomFactor == 1.0  # nothing yet: only queued
        assert len(form.queued) == 1
        form.run_queued()
        assert form.webview.ZoomFactor == 1.25

    def test_turns_off_webview2_own_zoom_so_the_setting_is_the_only_one(self):
        form = FakeForm()
        wz.apply_ui_zoom(window(form), 100, action=action)
        form.run_queued()
        assert form.webview.CoreWebView2.Settings.IsZoomControlEnabled is False

    def test_runs_at_once_on_the_gui_thread(self):
        form = FakeForm(invoke_required=False)
        wz.apply_ui_zoom(window(form), 80, action=action)
        assert form.webview.ZoomFactor == 0.8
        assert form.queued == []

    def test_logs_the_applied_zoom(self):
        form = FakeForm(invoke_required=False)
        with capture_logs() as logs:
            wz.apply_ui_zoom(window(form), 150, action=action)
        assert {"event": "ui_zoom_applied", "percent": 150, "log_level": "info"} in logs

    def test_zooms_even_before_webview2_is_ready(self):
        form = FakeForm(invoke_required=False, core=False)
        wz.apply_ui_zoom(window(form), 110, action=action)
        assert form.webview.ZoomFactor == 1.1

    def test_no_native_form_is_logged_not_raised(self):
        with capture_logs() as logs:
            wz.apply_ui_zoom(SimpleNamespace(native=None), 125, action=action)
        assert {
            "event": "ui_zoom_apply_failed",
            "phase": "queue",
            "error_type": "no_native",
            "log_level": "warning",
        } in logs

    def test_a_failure_on_the_gui_thread_is_logged_not_raised(self):
        form = FakeForm()
        form.webview = None  # torn down
        wz.apply_ui_zoom(window(form), 125, action=action)
        with capture_logs() as logs:
            form.run_queued()
        assert any(
            e["event"] == "ui_zoom_apply_failed" and e["phase"] == "gui" for e in logs
        )

    def test_a_failure_to_queue_is_logged_not_raised(self):
        form = FakeForm()

        def gone(_delegate):
            raise RuntimeError("handle destroyed")

        form.BeginInvoke = gone
        with capture_logs() as logs:
            wz.apply_ui_zoom(window(form), 125, action=action)
        assert any(
            e["event"] == "ui_zoom_apply_failed"
            and e["phase"] == "queue"
            and e["error_type"] == "RuntimeError"
            for e in logs
        )


class TestOnLoaded:
    def test_applies_the_saved_zoom_after_each_page_load(self):
        form = FakeForm(invoke_required=False)
        on_loaded = wz.make_ui_zoom_loader(
            window(form), lambda: {"ui_zoom": 125}, action=action
        )
        on_loaded()
        assert form.webview.ZoomFactor == 1.25

    def test_a_bad_saved_value_applies_100(self):
        form = FakeForm(invoke_required=False)
        form.webview.ZoomFactor = 1.5
        wz.make_ui_zoom_loader(
            window(form), lambda: {"ui_zoom": "huge"}, action=action
        )()
        assert form.webview.ZoomFactor == 1.0

    def test_unreadable_settings_apply_100(self):
        form = FakeForm(invoke_required=False)
        form.webview.ZoomFactor = 1.5

        def broken():
            raise OSError("locked")

        with capture_logs() as logs:
            wz.make_ui_zoom_loader(window(form), broken, action=action)()
        assert form.webview.ZoomFactor == 1.0
        assert {
            "event": "ui_zoom_apply_failed",
            "phase": "read",
            "error_type": "OSError",
            "log_level": "warning",
        } in logs
