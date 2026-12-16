"""window_placement: restore the saved bounds in Form.Load, read them back on close."""

from __future__ import annotations

from types import SimpleNamespace

from structlog.testing import capture_logs

import window_placement as wp
from backend.services.window_geometry import Rect, SavedPlacement

NORMAL, MINIMIZED, MAXIMIZED = 0, 1, 2
PRIMARY = Rect(0, 0, 3840, 2076)


class Event:
    def __init__(self) -> None:
        self.handlers: list = []

    def __iadd__(self, handler):
        self.handlers.append(handler)
        return self

    def fire(self) -> None:
        for h in self.handlers:
            h(None, None)


def box(x, y, w, h):
    return SimpleNamespace(X=x, Y=y, Width=w, Height=h)


class FakeForm:
    """The WinForms form as far as window_placement uses it; records assignments."""

    def __init__(self, bounds=(879, 362, 2082, 1352), state=NORMAL, handle=False):
        self.log: list = []
        # True once WinForms created the window: Load may already have fired.
        self.IsHandleCreated = handle
        self.queued: list = []
        self._bounds = box(*bounds)
        self.RestoreBounds = box(*bounds)
        self._state = state
        self.StartPosition = "centre"
        self.Load = Event()
        self.Resize = Event()

    @property
    def Bounds(self):
        return self._bounds

    @Bounds.setter
    def Bounds(self, value):
        self.log.append(("Bounds", (value.X, value.Y, value.Width, value.Height)))
        self._bounds = value
        if self._state == NORMAL:
            self.RestoreBounds = value

    @property
    def WindowState(self):
        return self._state

    @WindowState.setter
    def WindowState(self, value):
        self.log.append(("WindowState", value))
        self._state = value

    def BeginInvoke(self, delegate) -> None:
        self.queued.append(delegate)

    def run_queued(self) -> None:
        """The GUI thread getting to its queue."""
        for d in self.queued:
            d()
        self.queued.clear()

    def set_state(self, value) -> None:
        """A user action: changes the state and fires Resize, like WinForms."""
        self._state = value
        self.Resize.fire()


def api(areas=(PRIMARY,), fail=False):
    def work_areas():
        if fail:
            raise RuntimeError("no screens")
        return list(areas)

    return SimpleNamespace(
        work_areas=work_areas,
        make_rect=box,
        NORMAL=NORMAL,
        MINIMIZED=MINIMIZED,
        MAXIMIZED=MAXIMIZED,
        MANUAL="manual",
        action=lambda fn: fn,
    )


def attached(form, saved, **kw):
    placement = wp.WindowPlacement(form, saved, winforms=api(**kw))
    assert placement.attach() is True
    return placement


class TestRestore:
    def test_saved_bounds_are_applied_exactly_in_load(self):
        form = FakeForm()
        attached(form, SavedPlacement(1000, 700, 200, 150, False))
        assert form.log == []  # nothing before Load
        form.Load.fire()
        assert form.StartPosition == "manual"
        assert form.log == [("Bounds", (200, 150, 1000, 700))]

    def test_a_maximized_window_gets_its_normal_bounds_then_maximizes(self):
        form = FakeForm()
        attached(form, SavedPlacement(1000, 700, 200, 150, True))
        form.Load.fire()
        assert form.log == [
            ("Bounds", (200, 150, 1000, 700)),
            ("WindowState", MAXIMIZED),
        ]
        assert (form.RestoreBounds.Width, form.RestoreBounds.Height) == (1000, 700)

    def test_oversized_saved_bounds_are_fitted_to_the_monitor(self):
        form = FakeForm()
        attached(form, SavedPlacement(3864, 2100, -12, -12, False))
        form.Load.fire()
        assert form.log == [("Bounds", (0, 0, 3840, 2076))]

    def test_first_open_is_fitted_and_centred(self):
        """Nothing saved: the DPI-scaled default (2082 x 1352 at 175 %) is kept,
        centred; on a small screen it is capped first."""
        form = FakeForm(bounds=(0, 0, 1200, 800))
        attached(form, None, areas=(Rect(0, 0, 1366, 728),))
        form.Load.fire()
        assert form.log == [("Bounds", (83, 0, 1200, 728))]

    def test_the_restore_is_logged_with_numbers_only(self):
        form = FakeForm()
        attached(form, SavedPlacement(3864, 2100, -12, -12, True))
        with capture_logs() as logs:
            form.Load.fire()
        (entry,) = [e for e in logs if e["event"] == "window_placement"]
        assert entry["action"] == "applied"
        assert entry["source"] == "saved"
        assert entry["maximized"] is True
        assert entry["fitted"] is True
        assert (entry["x"], entry["y"], entry["w"], entry["h"]) == (0, 0, 3840, 2076)
        assert entry["screens"] == 1

    def test_centring_a_first_open_is_not_a_fit(self):
        form = FakeForm(bounds=(0, 0, 2082, 1352))
        attached(form, None)
        with capture_logs() as logs:
            form.Load.fire()
        (entry,) = [e for e in logs if e["event"] == "window_placement"]
        assert (entry["source"], entry["fitted"]) == ("default", False)

    def test_no_known_monitor_leaves_the_form_alone(self):
        form = FakeForm()
        attached(form, SavedPlacement(1000, 700, 200, 150, False), areas=())
        with capture_logs() as logs:
            form.Load.fire()
        assert form.log == []
        assert {
            "event": "window_placement",
            "action": "skipped",
            "reason": "no_screens",
            "log_level": "info",
        } in logs

    def test_a_failure_never_raises_into_the_gui_thread(self):
        form = FakeForm()
        attached(form, SavedPlacement(1000, 700, 200, 150, False), fail=True)
        with capture_logs() as logs:
            form.Load.fire()
        assert form.log == []
        assert any(
            e["event"] == "window_placement_failed"
            and e["phase"] == "load"
            and e["error_type"] == "RuntimeError"
            for e in logs
        )


class TestMissedLoad:
    """pywebview runs ``before_show`` handlers on a thread it does not wait for
    and calls ``Show()`` at once, so ``Load`` can fire before it is subscribed."""

    def test_a_load_that_fired_before_attaching_is_caught_up_on_the_gui_thread(self):
        form = FakeForm(handle=True)
        attached(form, SavedPlacement(1000, 700, 200, 150, True))
        assert form.log == []  # only queued: never touched from this thread
        with capture_logs() as logs:
            form.run_queued()
        assert form.log == [
            ("Bounds", (200, 150, 1000, 700)),
            ("WindowState", MAXIMIZED),
        ]
        (entry,) = [e for e in logs if e["event"] == "window_placement"]
        assert (entry["action"], entry["late"]) == ("applied", True)

    def test_load_and_the_catch_up_apply_it_once(self):
        form = FakeForm(handle=True)
        attached(form, SavedPlacement(1000, 700, 200, 150, False))
        with capture_logs() as logs:
            form.Load.fire()
            form.run_queued()
        assert form.log == [("Bounds", (200, 150, 1000, 700))]
        (entry,) = [e for e in logs if e["event"] == "window_placement"]
        assert entry["late"] is False

    def test_nothing_is_queued_before_the_window_exists(self):
        form = FakeForm(handle=False)
        attached(form, SavedPlacement(1000, 700, 200, 150, False))
        assert form.queued == []

    def test_a_failure_to_queue_the_catch_up_is_reported_not_raised(self):
        form = FakeForm(handle=True)

        def gone(_delegate):
            raise RuntimeError("handle destroyed")

        form.BeginInvoke = gone
        with capture_logs() as logs:
            placement = attached(form, SavedPlacement(1000, 700, 200, 150, False))
        assert placement is not None
        assert any(
            e["event"] == "window_placement_failed"
            and e["phase"] == "catch_up"
            and e["error_type"] == "RuntimeError"
            for e in logs
        )


class TestSnapshotKeepsAnUnrestoredSave:
    """Saving the size of a window whose saved placement was never applied
    would overwrite the user's real placement with the first-open size."""

    def test_never_restored(self):
        placement = attached(FakeForm(), SavedPlacement(1000, 700, 200, 150, False))
        with capture_logs() as logs:
            assert placement.snapshot() is None
        assert {
            "event": "window_geometry_save_skipped",
            "reason": "not_restored",
            "log_level": "info",
        } in logs

    def test_restore_failed(self):
        form = FakeForm()
        placement = attached(
            form, SavedPlacement(1000, 700, 200, 150, False), fail=True
        )
        form.Load.fire()
        assert placement.snapshot() is None

    def test_no_monitor_to_restore_onto(self):
        form = FakeForm()
        placement = attached(form, SavedPlacement(1000, 700, 200, 150, False), areas=())
        form.Load.fire()
        assert placement.snapshot() is None

    def test_nothing_saved_yet_is_saved_even_unrestored(self):
        placement = attached(FakeForm(bounds=(1, 2, 1200, 800)), None)
        assert placement.snapshot() == {
            "width": 1200,
            "height": 800,
            "x": 1,
            "y": 2,
            "maximized": False,
        }


class TestSnapshot:
    def test_a_normal_window_saves_its_bounds(self):
        form = FakeForm(bounds=(449, 92, 3018, 1908))
        placement = attached(form, None)
        assert placement.snapshot() == {
            "width": 3018,
            "height": 1908,
            "x": 449,
            "y": 92,
            "maximized": False,
        }

    def test_a_maximized_window_saves_its_normal_bounds(self):
        form = FakeForm(bounds=(449, 92, 3018, 1908))
        placement = attached(form, None)
        form._bounds = box(-12, -12, 3864, 2100)
        form.set_state(MAXIMIZED)
        assert placement.snapshot() == {
            "width": 3018,
            "height": 1908,
            "x": 449,
            "y": 92,
            "maximized": True,
        }

    def test_a_minimized_window_saves_its_normal_bounds(self):
        form = FakeForm(bounds=(449, 92, 3018, 1908))
        placement = attached(form, None)
        form._bounds = box(-32000, -32000, 160, 28)
        form.set_state(MINIMIZED)
        assert placement.snapshot() == {
            "width": 3018,
            "height": 1908,
            "x": 449,
            "y": 92,
            "maximized": False,
        }

    def test_minimized_from_maximized_stays_maximized(self):
        form = FakeForm(bounds=(449, 92, 3018, 1908))
        placement = attached(form, None)
        form.set_state(MAXIMIZED)
        form.set_state(MINIMIZED)
        assert placement.snapshot()["maximized"] is True

    def test_restored_after_maximized_is_normal_again(self):
        form = FakeForm(bounds=(449, 92, 3018, 1908))
        placement = attached(form, None)
        form.set_state(MAXIMIZED)
        form.set_state(NORMAL)
        assert placement.snapshot()["maximized"] is False

    def test_a_restored_maximized_window_keeps_its_state_until_changed(self):
        form = FakeForm()
        placement = attached(form, SavedPlacement(1000, 700, 200, 150, True))
        form.Load.fire()
        form.set_state(MINIMIZED)
        assert placement.snapshot() == {
            "width": 1000,
            "height": 700,
            "x": 200,
            "y": 150,
            "maximized": True,
        }

    def test_an_unreadable_form_saves_nothing(self):
        form = FakeForm()
        placement = attached(form, None)
        del form.RestoreBounds
        form._state = MAXIMIZED
        with capture_logs() as logs:
            assert placement.snapshot() is None
        assert any(
            e["event"] == "window_placement_failed" and e["phase"] == "save"
            for e in logs
        )


class TestAttach:
    def test_a_form_without_events_is_reported_not_raised(self):
        placement = wp.WindowPlacement(SimpleNamespace(), None, winforms=api())
        with capture_logs() as logs:
            assert placement.attach() is False
        assert any(
            e["event"] == "window_placement_failed" and e["phase"] == "attach"
            for e in logs
        )

    def test_a_window_without_a_native_form_gives_none(self):
        with capture_logs() as logs:
            assert (
                wp.attach_window_placement(SimpleNamespace(native=None), None) is None
            )
        assert any(
            e["event"] == "window_placement_failed" and e["error_type"] == "no_native"
            for e in logs
        )
