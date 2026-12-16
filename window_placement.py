"""Restore and read the main window's size, position and maximized state.

``create_window`` sizes are logical and get DPI-scaled by WinForms, while the
saved bounds are device pixels (see ``backend.services.window_geometry``). So
the saved bounds are applied here, in the form's ``Load`` event: it runs on the
GUI thread during the first ``Show()``, after pywebview made the process DPI
aware and before the window is visible, so nothing flashes at another size.
Setting the bounds from ``before_show`` instead deadlocks: that hook runs on a
worker thread while the GUI thread waits for it, and ``SetWindowPos`` from
another thread waits for the GUI thread.

On close, :meth:`WindowPlacement.snapshot` reads the NORMAL bounds
(``RestoreBounds`` while maximized or minimized) and whether the window is
maximized, so a window closed maximized or minimized restores its real size.

Breadcrumbs (numbers only):

- ``window_placement`` ``action=applied`` with ``source`` (``saved`` /
  ``default``), ``maximized``, ``fitted`` (the bounds had to change to fit a
  monitor), ``x``/``y``/``w``/``h`` and ``screens``; ``action=skipped`` with
  ``reason=no_screens``.
- ``window_placement_failed`` with ``phase`` (``attach``/``load``/``save``) and
  ``error_type``. Nothing here ever raises into the GUI thread.

Pure Python on duck-typed objects: the WinForms types are imported only when no
``winforms`` stand-in is passed, so Linux CI tests it with fakes.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any, Optional

import structlog

from backend.services.window_geometry import (
    Rect,
    SavedPlacement,
    fit_to_work_areas,
    to_saved_dict,
)

logger = structlog.get_logger(__name__)


def _winforms_api() -> SimpleNamespace:
    """The WinForms pieces :class:`WindowPlacement` needs (Windows only)."""
    from System.Drawing import Rectangle  # type: ignore[import-not-found]
    from System.Windows.Forms import (  # type: ignore[import-not-found]
        FormStartPosition,
        FormWindowState,
        Screen,
    )

    def work_areas() -> list[Rect]:
        screens = sorted(Screen.AllScreens, key=lambda s: not s.Primary)
        return [
            Rect(
                s.WorkingArea.X,
                s.WorkingArea.Y,
                s.WorkingArea.Width,
                s.WorkingArea.Height,
            )
            for s in screens
        ]

    return SimpleNamespace(
        work_areas=work_areas,
        make_rect=Rectangle,
        NORMAL=FormWindowState.Normal,
        MINIMIZED=FormWindowState.Minimized,
        MAXIMIZED=FormWindowState.Maximized,
        MANUAL=FormStartPosition.Manual,
    )


def _rect(bounds: Any) -> Rect:
    return Rect(int(bounds.X), int(bounds.Y), int(bounds.Width), int(bounds.Height))


class WindowPlacement:
    """Applies ``saved`` to ``form`` on ``Load``; reads it back for saving."""

    def __init__(
        self,
        form: Any,
        saved: Optional[SavedPlacement],
        *,
        winforms: Optional[SimpleNamespace] = None,
    ) -> None:
        self._form = form
        self._saved = saved
        # Any: the WinForms stand-in is only known at runtime (see attach).
        self._wf: Any = winforms
        # The state before a minimize, so a window minimized from maximized
        # still reopens maximized.
        self._last_shown_state: Any = None

    def attach(self) -> bool:
        """Subscribe to ``Load`` and ``Resize``; never raises."""
        try:
            if self._wf is None:
                self._wf = _winforms_api()
            self._last_shown_state = self._form.WindowState
            self._form.Load += self.on_load
            self._form.Resize += self.on_resize
        except Exception as e:
            logger.warning(
                "window_placement_failed", phase="attach", error_type=type(e).__name__
            )
            return False
        return True

    def on_load(self, *_args: Any) -> None:
        """Apply the saved (or first-open) bounds, fitted to the monitors."""
        wf = self._wf
        try:
            areas = wf.work_areas()
            if self._saved is not None:
                placement, source = self._saved, "saved"
            else:
                now = _rect(self._form.Bounds)
                placement = SavedPlacement(now.width, now.height, None, None, False)
                source = "default"
            rect = fit_to_work_areas(placement, areas)
            if rect is None:
                logger.info("window_placement", action="skipped", reason="no_screens")
                return
            self._form.StartPosition = wf.MANUAL
            self._form.Bounds = wf.make_rect(rect.x, rect.y, rect.width, rect.height)
            if placement.maximized:
                self._form.WindowState = wf.MAXIMIZED
                self._last_shown_state = wf.MAXIMIZED
            logger.info(
                "window_placement",
                action="applied",
                source=source,
                maximized=placement.maximized,
                # Capped, or moved from a saved position (centring a window
                # that had no position is not a fit).
                fitted=(rect.width, rect.height) != (placement.width, placement.height)
                or (
                    placement.x is not None
                    and (rect.x, rect.y) != (placement.x, placement.y)
                ),
                x=rect.x,
                y=rect.y,
                w=rect.width,
                h=rect.height,
                screens=len(areas),
            )
        except Exception as e:
            logger.warning(
                "window_placement_failed", phase="load", error_type=type(e).__name__
            )

    def on_resize(self, *_args: Any) -> None:
        try:
            state = self._form.WindowState
            if state != self._wf.MINIMIZED:
                self._last_shown_state = state
        except Exception as e:
            logger.warning(
                "window_placement_failed", phase="resize", error_type=type(e).__name__
            )

    def snapshot(self) -> Optional[dict[str, Any]]:
        """The ``window`` dict to save (normal bounds + maximized), or ``None``
        when the form cannot be read. Call on the GUI thread; never raises."""
        wf = self._wf
        try:
            state = self._form.WindowState
            bounds = (
                self._form.Bounds if state == wf.NORMAL else self._form.RestoreBounds
            )
            maximized = state == wf.MAXIMIZED or (
                state == wf.MINIMIZED and self._last_shown_state == wf.MAXIMIZED
            )
            return to_saved_dict(_rect(bounds), maximized=maximized)
        except Exception as e:
            logger.warning(
                "window_placement_failed", phase="save", error_type=type(e).__name__
            )
            return None


def attach_window_placement(
    window: Any,
    saved: Optional[SavedPlacement],
    *,
    winforms: Optional[SimpleNamespace] = None,
) -> Optional[WindowPlacement]:
    """Attach a :class:`WindowPlacement` to a pywebview window's WinForms form.

    Call from ``window.events.before_show`` (the form exists, ``Load`` has not
    fired yet). Returns ``None`` when it cannot attach; never raises.
    """
    form = getattr(window, "native", None)
    if form is None:
        logger.warning(
            "window_placement_failed", phase="attach", error_type="no_native"
        )
        return None
    placement = WindowPlacement(form, saved, winforms=winforms)
    return placement if placement.attach() else None


__all__ = ["WindowPlacement", "attach_window_placement"]
