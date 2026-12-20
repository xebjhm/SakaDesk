"""Persistence of the desktop window's size/position across restarts.

How pywebview 5.3.2's WinForms backend sizes the window (measured on a
3840 x 2160 screen at 175 %, 2026-12-17):

- ``create_window(width, height)`` takes LOGICAL (96-DPI) pixels. The form sets
  that size and then ``AutoScaleMode.Dpi``, which multiplies the client area by
  the DPI scale: 1000 x 700 became a 1732 x 1177 form.
- The live form bounds (``Form.Bounds``, ``window.width``) are DEVICE pixels.
- Screens measured before ``webview.start()`` are DPI-virtualized: pywebview
  makes the process DPI aware only when it creates the window, so the primary
  work area reads 2194 x 1163 (3840 / 1.75) at startup and 3840 x 2036 after.

Handing saved device pixels back to ``create_window`` would therefore grow the
window by the DPI scale on every launch, and capping the saved size to the
startup (virtualized) work area would open every launch at one size (3822 x
1987 at 175 %), whatever size the window was closed at.

The saved bounds are applied by ``window_placement`` on the GUI thread instead,
in the form's ``Load`` handler (process already DPI aware, window not yet
visible) or, when ``Load`` fired before the handler was subscribed, by a
catch-up queued on the GUI thread (the window may then show the first-open
size for a moment), in device pixels, fitted to the device-pixel work areas
measured there (:func:`fit_to_work_areas`). Only the first-open size and the
minimum size go through ``create_window``, as logical pixels. This module has
no ``webview`` import so the logic stays unit-testable without the GUI backend.
"""

from __future__ import annotations

import ctypes
import platform
from collections.abc import Sequence
from typing import Any, NamedTuple, Optional

import structlog

logger = structlog.get_logger(__name__)

# First-open window size in LOGICAL pixels: WinForms scales it to the monitor
# DPI, so the window opens at the same apparent size at every display scale.
BASE_LOGICAL: dict[str, int] = {"width": 1200, "height": 800}

# Smallest window in LOGICAL pixels (pywebview ``min_size``; WinForms scales it
# too). The CSS pixels below are at the 100 % interface size (``ui_zoom``); a
# larger interface size leaves fewer of them (at 150 %, 640 x 427). At 100 %,
# 960 wide leaves the content sheet about 840 px beside the service and
# feature rails (64 + 48 + 8): enough for a Memories member pane (12.5-15rem)
# plus a grid of at least two 9rem album tiles beside the polaroid, and for the
# chat's member list beside a readable bubble column. 640 tall keeps the page
# header, the filter row and about two tile rows (or a chat composer plus
# several bubbles) on screen. pywebview's own default (200 x 100) let the album
# collapse.
MIN_LOGICAL: dict[str, int] = {"width": 960, "height": 640}

# GetSystemMetrics: client area of a full-screen window on the primary monitor
# (the screen minus the taskbar and a caption).
_SM_CXFULLSCREEN, _SM_CYFULLSCREEN = 16, 17

# Sanity bounds so a corrupt, absurd or minimized (160 x 28) saved size (device
# pixels) is ignored instead of restoring an unusable window. ``min_window_size``
# also never sets the minimum (logical pixels) below ``_MIN_W`` x ``_MIN_H``.
_MIN_W, _MIN_H, _MAX_W, _MAX_H = 400, 300, 7680, 4320

# A minimized window reports Location = (-32000, -32000); any saved coordinate
# at or below this threshold is treated as that sentinel and dropped (SD-AUX-04).
_ICONIC_SENTINEL = -30000


class Rect(NamedTuple):
    """A rectangle in device pixels (``x``/``y`` = top-left corner)."""

    x: int
    y: int
    width: int
    height: int


class SavedPlacement(NamedTuple):
    """The window's normal (restored) bounds in device pixels, and whether it
    was maximized. ``x``/``y`` are ``None`` when no usable position was saved."""

    width: int
    height: int
    x: Optional[int]
    y: Optional[int]
    maximized: bool


def parse_saved_placement(data: Any) -> Optional[SavedPlacement]:
    """The stored ``window`` dict as a :class:`SavedPlacement`, or ``None``.

    ``None`` when there is nothing usable: no dict, or a size that is not two
    integers inside the sanity bounds. A malformed position, or the minimized
    ``-32000`` sentinel, drops only the position. ``maximized`` counts only
    when it is a real ``True``. A legacy ``format`` key is ignored.
    """
    if not isinstance(data, dict):
        return None
    try:
        w = int(data["width"])
        h = int(data["height"])
    except (KeyError, ValueError, TypeError):
        return None
    if not (_MIN_W <= w <= _MAX_W and _MIN_H <= h <= _MAX_H):
        return None
    x: Optional[int] = None
    y: Optional[int] = None
    try:
        if data.get("x") is not None and data.get("y") is not None:
            px, py = int(data["x"]), int(data["y"])
            if px > _ICONIC_SENTINEL and py > _ICONIC_SENTINEL:
                x, y = px, py
    except (ValueError, TypeError):
        pass  # keep the valid size, drop the bad position
    return SavedPlacement(w, h, x, y, data.get("maximized") is True)


def _overlap(a: Rect, b: Rect) -> int:
    """Area shared by two rectangles (0 when they do not intersect)."""
    w = min(a.x + a.width, b.x + b.width) - max(a.x, b.x)
    h = min(a.y + a.height, b.y + b.height) - max(a.y, b.y)
    return w * h if w > 0 and h > 0 else 0


def fit_to_work_areas(
    placement: SavedPlacement, work_areas: Sequence[Rect]
) -> Optional[Rect]:
    """Device-pixel bounds to restore ``placement`` at, or ``None`` when no
    monitor is known.

    ``work_areas`` are the monitors' usable areas, the primary first. The window
    goes to the monitor it overlaps most; with no position, or no overlap (the
    monitor was unplugged), it is centred on the primary. It is then capped to
    that monitor's work area and moved fully inside it, so neither an edge nor
    the title bar ends up off screen.
    """
    if not work_areas:
        return None
    area = work_areas[0]
    w, h = placement.width, placement.height
    if placement.x is not None and placement.y is not None:
        saved = Rect(placement.x, placement.y, w, h)
        best = max(work_areas, key=lambda a: _overlap(saved, a))
        if _overlap(saved, best) > 0:
            area = best
            w, h = min(w, area.width), min(h, area.height)
            x = min(max(saved.x, area.x), area.x + area.width - w)
            y = min(max(saved.y, area.y), area.y + area.height - h)
            return Rect(x, y, w, h)
    w, h = min(w, area.width), min(h, area.height)
    return Rect(area.x + (area.width - w) // 2, area.y + (area.height - h) // 2, w, h)


def to_saved_dict(bounds: Rect, *, maximized: bool) -> dict[str, Any]:
    """The ``window`` dict stored in settings.json for these normal bounds."""
    return {
        "width": int(bounds.width),
        "height": int(bounds.height),
        "x": int(bounds.x),
        "y": int(bounds.y),
        "maximized": bool(maximized),
    }


def primary_work_size() -> Optional[tuple[int, int]]:
    """The primary monitor's usable size, or ``None`` when unknown
    (non-Windows / failure).

    On Windows an unknown size logs ``window_geometry.work_size_unknown``:
    ``reason="read_failed"`` (warning, ``error_type``) when the read raised,
    ``reason="empty"`` (info) when it gave no positive size.

    Called before ``webview.start()``, while the process is not yet DPI aware,
    this is in LOGICAL pixels (3840 x 2160 at 175 % reads about 2194 x 1163),
    the unit ``create_window`` takes.
    """
    if platform.system() != "Windows":
        return None
    try:
        gsm = ctypes.windll.user32.GetSystemMetrics  # type: ignore[attr-defined]
        w, h = int(gsm(_SM_CXFULLSCREEN)), int(gsm(_SM_CYFULLSCREEN))
    except Exception as e:  # noqa: BLE001 - the first-open size falls back
        logger.warning(
            "window_geometry.work_size_unknown",
            reason="read_failed",
            error_type=type(e).__name__,
        )
        return None
    if w > 0 and h > 0:
        return w, h
    logger.info("window_geometry.work_size_unknown", reason="empty")
    return None


_UNSET: Any = object()


def first_open_size(work: Any = _UNSET) -> tuple[int, int]:
    """``create_window`` size (LOGICAL pixels) when nothing was saved:
    ``BASE_LOGICAL`` capped to the primary monitor's usable area (``work``,
    logical; default the live :func:`primary_work_size`, ``None`` = unknown).
    ``window_placement`` then fits and centres it in device pixels."""
    if work is _UNSET:
        work = primary_work_size()
    w, h = BASE_LOGICAL["width"], BASE_LOGICAL["height"]
    if work is not None:
        w, h = min(w, work[0]), min(h, work[1])
    return w, h


def min_window_size(work: Any = _UNSET) -> tuple[int, int]:
    """pywebview ``min_size`` in LOGICAL pixels.

    pywebview hands ``min_size`` to ``Form.MinimumSize`` before switching the
    form to ``AutoScaleMode.Dpi``, so WinForms scales it like the window size:
    the effective minimum is ``MIN_LOGICAL`` (960 x 640 CSS px at the 100 %
    interface size) at any DPI. It
    is capped to the primary monitor's usable area (``work``, logical; default
    the live :func:`primary_work_size`, ``None`` = unknown) so a small or
    heavily scaled screen can still hold the window, and never set below the
    sanity floor.
    """
    if work is _UNSET:
        work = primary_work_size()
    w, h = MIN_LOGICAL["width"], MIN_LOGICAL["height"]
    if work is not None:
        w, h = min(w, work[0]), min(h, work[1])
    return max(w, _MIN_W), max(h, _MIN_H)
