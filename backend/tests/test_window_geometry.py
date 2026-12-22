"""Window size/position persistence (pure helpers, no GUI backend).

Field evidence (2026-12-17, 3840 x 2160 at 175 %, pywebview 5.3.2 WinForms):

- ``create_window(width=1000, height=700)`` produced a 1732 x 1177 form: WinForms
  ``AutoScaleMode.Dpi`` multiplies the requested CLIENT area by the DPI scale, so
  ``create_window`` sizes are logical (96-DPI) pixels.
- The live form bounds (``window.width``/``Bounds``) are device pixels, and
  setting ``Form.Bounds`` in the form's ``Load`` handler kept them exactly.
- Screens measured before ``webview.start()`` are DPI-virtualized: the primary
  work area read 2194 x 1163 (3840 / 1.75) at startup and 3840 x 2036 later.

So saved bounds are device pixels applied in ``Load`` (``window_placement``),
fitted to the monitors' device-pixel work areas measured there; only the
first-open size and the minimum size go through ``create_window``, as logical
pixels.
"""

from __future__ import annotations

import pytest

from backend.services import window_geometry as wg

PRIMARY = wg.Rect(0, 0, 3840, 2076)
LEFT = wg.Rect(-1920, 0, 1920, 1040)  # a 1080p monitor left of the primary
RIGHT = wg.Rect(3840, 0, 1920, 1040)  # a 1080p monitor right of the primary


def placement(w=1000, h=700, x=200, y=150, maximized=False) -> wg.SavedPlacement:
    return wg.SavedPlacement(width=w, height=h, x=x, y=y, maximized=maximized)


class TestParseSavedPlacement:
    @pytest.mark.parametrize("data", [None, {}, "x", 3])
    def test_nothing_usable_is_none(self, data):
        assert wg.parse_saved_placement(data) is None

    def test_a_normal_window(self):
        data = {"width": 3018, "height": 1908, "x": 449, "y": 92}
        assert wg.parse_saved_placement(data) == placement(3018, 1908, 449, 92)

    def test_a_maximized_window(self):
        data = {"width": 3018, "height": 1908, "x": 449, "y": 92, "maximized": True}
        assert wg.parse_saved_placement(data).maximized is True

    @pytest.mark.parametrize("flag", ["yes", 1, None])
    def test_maximized_must_be_a_real_boolean(self, flag):
        data = {"width": 1000, "height": 700, "maximized": flag}
        assert wg.parse_saved_placement(data).maximized is False

    def test_legacy_format_key_is_ignored(self):
        data = {"width": 1000, "height": 700, "x": 1, "y": 2, "format": "logical"}
        assert wg.parse_saved_placement(data) == placement(1000, 700, 1, 2)

    def test_size_without_position(self):
        assert wg.parse_saved_placement({"width": 1000, "height": 700}) == placement(
            x=None, y=None
        )

    @pytest.mark.parametrize(
        "size",
        [(160, 28), (399, 700), (1000, 299), (7681, 700), (1000, 4321)],
    )
    def test_an_absurd_size_is_rejected(self, size):
        """(160, 28) is what a minimized form reports."""
        data = {"width": size[0], "height": size[1], "x": 0, "y": 0}
        assert wg.parse_saved_placement(data) is None

    def test_a_non_integer_size_is_rejected(self):
        assert wg.parse_saved_placement({"width": "wide", "height": 700}) is None

    def test_a_bad_position_keeps_the_size(self):
        data = {"width": 1000, "height": 700, "x": "left", "y": 5}
        assert wg.parse_saved_placement(data) == placement(x=None, y=None)

    def test_the_minimized_sentinel_position_is_dropped(self):
        data = {"width": 1000, "height": 700, "x": -32000, "y": -32000}
        assert wg.parse_saved_placement(data) == placement(x=None, y=None)


class TestFitToWorkAreas:
    def test_a_window_that_fits_is_kept(self):
        assert wg.fit_to_work_areas(placement(), [PRIMARY]) == wg.Rect(
            200, 150, 1000, 700
        )

    def test_maximized_bounds_are_capped_and_moved_inside(self):
        """0.5.0 saved the maximized bounds (3864 x 2100 at -12, -12)."""
        saved = placement(3864, 2100, -12, -12)
        assert wg.fit_to_work_areas(saved, [PRIMARY]) == PRIMARY

    def test_a_window_hanging_off_the_bottom_right_is_moved_inside(self):
        saved = placement(1000, 700, 3500, 1900)
        assert wg.fit_to_work_areas(saved, [PRIMARY]) == wg.Rect(2840, 1376, 1000, 700)

    def test_a_window_on_an_unplugged_monitor_is_centred_on_the_primary(self):
        saved = placement(1000, 700, 9000, 100)
        assert wg.fit_to_work_areas(saved, [PRIMARY]) == wg.Rect(1420, 688, 1000, 700)

    def test_no_position_is_centred_on_the_primary(self):
        saved = placement(1000, 700, None, None)
        assert wg.fit_to_work_areas(saved, [PRIMARY, RIGHT]) == wg.Rect(
            1420, 688, 1000, 700
        )

    def test_a_window_on_a_secondary_monitor_stays_there(self):
        saved = placement(1000, 700, 4000, 100)
        assert wg.fit_to_work_areas(saved, [PRIMARY, RIGHT]) == wg.Rect(
            4000, 100, 1000, 700
        )

    def test_a_monitor_left_of_the_primary_works(self):
        saved = placement(1000, 700, -1800, 100)
        assert wg.fit_to_work_areas(saved, [PRIMARY, LEFT]) == wg.Rect(
            -1800, 100, 1000, 700
        )

    def test_a_window_spanning_two_monitors_goes_to_the_larger_overlap(self):
        saved = placement(1000, 700, 3500, 100)  # 340 px on the primary, 660 on RIGHT
        assert wg.fit_to_work_areas(saved, [PRIMARY, RIGHT]) == wg.Rect(
            3840, 100, 1000, 700
        )

    def test_too_big_for_a_small_secondary_monitor_is_capped_to_it(self):
        saved = placement(3000, 2000, 3900, 0)
        assert wg.fit_to_work_areas(saved, [PRIMARY, RIGHT]) == RIGHT

    def test_no_known_monitor_gives_none(self):
        assert wg.fit_to_work_areas(placement(), []) is None


class TestFirstOpenSize:
    def test_the_logical_base_size(self):
        """Logical: WinForms scales it, 1200 x 800 became 2082 x 1352 at 175 %."""
        assert wg.first_open_size(work=None) == (1200, 800)

    def test_capped_to_a_small_screen(self):
        assert wg.first_open_size(work=(1366, 688)) == (1200, 688)


class TestMinWindowSize:
    def test_the_logical_minimum(self):
        assert wg.min_window_size(work=None) == (960, 640)
        assert wg.min_window_size(work=(2194, 1163)) == (960, 640)

    def test_capped_to_a_small_or_heavily_scaled_screen(self):
        """1920 x 1080 at 150 % leaves about 1280 x 688 logical pixels."""
        assert wg.min_window_size(work=(1280, 600)) == (960, 600)

    def test_never_below_the_sanity_floor(self):
        assert wg.min_window_size(work=(300, 200)) == (400, 300)


class TestSavedDict:
    def test_round_trip(self):
        data = wg.to_saved_dict(wg.Rect(449, 92, 3018, 1908), maximized=True)
        assert data == {
            "width": 3018,
            "height": 1908,
            "x": 449,
            "y": 92,
            "maximized": True,
        }
        assert wg.parse_saved_placement(data) == placement(3018, 1908, 449, 92, True)

    def test_no_drift_over_many_restarts(self):
        """Fit + save + parse is a fixed point for a window that fits."""
        saved = placement(3018, 1908, 449, 92)
        for _ in range(20):
            rect = wg.fit_to_work_areas(saved, [PRIMARY])
            saved = wg.parse_saved_placement(wg.to_saved_dict(rect, maximized=False))
        assert saved == placement(3018, 1908, 449, 92)


def test_primary_work_size_is_none_off_windows(monkeypatch):
    monkeypatch.setattr(wg.platform, "system", lambda: "Linux")
    assert wg.primary_work_size() is None


def test_a_failed_primary_work_size_read_leaves_a_breadcrumb(monkeypatch):
    """0.5.1 L6: the swallowed failure logs its ``error_type``; the fallback
    (``None``) stays. A read of zero is logged too."""
    from types import SimpleNamespace

    from structlog.testing import capture_logs

    monkeypatch.setattr(wg.platform, "system", lambda: "Windows")
    monkeypatch.delattr(wg.ctypes, "windll", raising=False)  # raises AttributeError
    with capture_logs() as logs:
        assert wg.primary_work_size() is None
        zero = SimpleNamespace(user32=SimpleNamespace(GetSystemMetrics=lambda i: 0))
        monkeypatch.setattr(wg.ctypes, "windll", zero, raising=False)
        assert wg.primary_work_size() is None
    assert [
        (e["reason"], e.get("error_type"), e["log_level"])
        for e in logs
        if e["event"] == "window_geometry.work_size_unknown"
    ] == [("read_failed", "AttributeError", "warning"), ("empty", None, "info")]
