"""Put the main window in and out of full screen for the page.

WebView2 inside this window refuses the page's own ``requestFullscreen``
("not granted"), so the video player asks the host instead
(``POST /api/window/fullscreen`` -> ``desktop_bridge.set_fullscreen``) and
fills the window itself. Full screen here is pywebview's borderless form over
the whole monitor (``BrowserForm.toggle_fullscreen``); the form's
``is_fullscreen`` flag is the one record of the state, so a repeated request
changes nothing.

The change is queued on the form's GUI thread with ``BeginInvoke`` and never
waited for: the backend's request thread must not block on the GUI.
Breadcrumbs: ``window_fullscreen`` (``on``, ``changed``);
``window_fullscreen_failed`` with ``phase`` (``queue`` / ``gui``) and
``error_type``. Never raises.
"""

from __future__ import annotations

from typing import Any, Callable, Optional

import structlog

logger = structlog.get_logger(__name__)


def _system_action() -> Callable[[Callable[[], None]], Any]:
    import System  # type: ignore[import-not-found]

    return System.Action  # type: ignore[no-any-return]


def apply_fullscreen(
    window: Any,
    on: bool,
    *,
    action: Optional[Callable[[Callable[[], None]], Any]] = None,
) -> bool:
    """Queue ``window`` into (``on``) or out of full screen.

    Returns whether the change was queued (``False`` without a native form or
    when queueing failed), not whether the window changed.
    """
    try:
        form = getattr(window, "native", None)
        if form is None:
            logger.warning(
                "window_fullscreen_failed", phase="queue", error_type="no_native"
            )
            return False

        def apply() -> None:
            try:
                changed = bool(getattr(form, "is_fullscreen", False)) != on
                if changed:
                    form.toggle_fullscreen()
                logger.info("window_fullscreen", on=on, changed=changed)
            except Exception as e:
                logger.warning(
                    "window_fullscreen_failed",
                    phase="gui",
                    error_type=type(e).__name__,
                )

        if form.InvokeRequired:
            form.BeginInvoke((action or _system_action())(apply))
        else:
            apply()
        return True
    except Exception as e:
        logger.warning(
            "window_fullscreen_failed", phase="queue", error_type=type(e).__name__
        )
        return False


__all__ = ["apply_fullscreen"]
