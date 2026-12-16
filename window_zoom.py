"""Apply the interface zoom setting to the main window.

The Settings "Interface size" choice (``ui_zoom``, one of
``settings_store.UI_ZOOM_STEPS``) becomes the WebView2 control's
``ZoomFactor``: the page is laid out at that zoom like a browser zoom, so
text, pictures and controls all scale and the layout reflows. It is applied
after every page load (:func:`make_ui_zoom_loader`, on ``events.loaded``) and
whenever Settings saves a new value (``desktop_bridge.set_ui_zoom``).

pywebview turns on WebView2's own Ctrl + mouse wheel zoom
(``IsZoomControlEnabled``); it is turned off here, so the setting is the one
zoom: the page turns Ctrl + mouse wheel into setting steps itself.

The change is queued on the form's GUI thread with ``BeginInvoke`` and never
waited for: the backend's request thread must not block on the GUI.
Breadcrumbs: ``ui_zoom_applied`` (``percent``); ``ui_zoom_apply_failed`` with
``phase`` (``read`` / ``queue`` / ``gui``) and ``error_type``. Never raises.
"""

from __future__ import annotations

from typing import Any, Callable, Optional

import structlog

from backend.services.settings_store import UI_ZOOM_DEFAULT, resolve_ui_zoom

logger = structlog.get_logger(__name__)


def _system_action() -> Callable[[Callable[[], None]], Any]:
    import System  # type: ignore[import-not-found]

    return System.Action  # type: ignore[no-any-return]


def apply_ui_zoom(
    window: Any,
    percent: int,
    *,
    action: Optional[Callable[[Callable[[], None]], Any]] = None,
) -> None:
    """Zoom ``window``'s page to ``percent`` (queued on its GUI thread)."""
    try:
        form = getattr(window, "native", None)
        if form is None:
            logger.warning(
                "ui_zoom_apply_failed", phase="queue", error_type="no_native"
            )
            return

        def apply() -> None:
            try:
                webview = form.webview
                core = webview.CoreWebView2
                if core is not None:
                    core.Settings.IsZoomControlEnabled = False
                webview.ZoomFactor = percent / 100
                logger.info("ui_zoom_applied", percent=percent)
            except Exception as e:
                logger.warning(
                    "ui_zoom_apply_failed", phase="gui", error_type=type(e).__name__
                )

        if form.InvokeRequired:
            form.BeginInvoke((action or _system_action())(apply))
        else:
            apply()
    except Exception as e:
        logger.warning(
            "ui_zoom_apply_failed", phase="queue", error_type=type(e).__name__
        )


def make_ui_zoom_loader(
    window: Any,
    read_config: Callable[[], dict],
    *,
    action: Optional[Callable[[Callable[[], None]], Any]] = None,
) -> Callable[[], None]:
    """An ``events.loaded`` handler applying the saved zoom (100 when unreadable)."""

    def on_loaded() -> None:
        try:
            percent = resolve_ui_zoom(read_config().get("ui_zoom", UI_ZOOM_DEFAULT))
        except Exception as e:
            logger.warning(
                "ui_zoom_apply_failed", phase="read", error_type=type(e).__name__
            )
            percent = UI_ZOOM_DEFAULT
        apply_ui_zoom(window, percent, action=action)

    return on_loaded


__all__ = ["apply_ui_zoom", "make_ui_zoom_loader"]
