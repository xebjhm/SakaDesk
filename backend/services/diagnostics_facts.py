"""What kind of PC this is and what the sync is doing, as versions, codes and counts.

The one place these facts are gathered: the start-up log line
(``desktop_runtime.log_app_start_info``) takes its values from
:func:`machine_facts`, and :func:`gather` gives them together with
:func:`sync_facts`. No fact holds a path, a member or group name, or the text
of an error.

Only light modules are imported at the top: ``backend.main`` logs the start-up
line before its other imports, which can fail. What :func:`sync_facts` reads is
imported when it is called.
"""

from __future__ import annotations

import asyncio
import importlib.metadata
import os
import platform
import sys
from collections.abc import Callable
from typing import Any

import structlog

from backend.services import desktop_runtime
from backend.version import APP_VERSION

logger = structlog.get_logger(__name__)

# What is taken from a service's ``SyncProgress.get_status()``: codes and counts.
# Never its ``detail`` or ``detail_extra`` (a name, or the text of an error).
_PROGRESS_KEYS = ("state", "phase", "completed", "total", "failed", "error_code")


def _read(fact: str, read: Callable[[], Any]) -> Any:
    """``read()``, or ``None`` when it raises.

    That logs ``diagnostics_fact_unreadable`` (``fact``, ``error_type``) at debug.
    """
    try:
        return read()
    except Exception as e:
        logger.debug(
            "diagnostics_fact_unreadable", fact=fact, error_type=type(e).__name__
        )
        return None


def _os_name() -> str:
    """``Windows 11`` on Windows, else the system's name (``Linux``)."""
    system = platform.system()
    return f"{system} {platform.release()}" if system == "Windows" else system


def _os_build() -> str:
    """The Windows version with its build number, else the kernel release."""
    if platform.system() == "Windows":
        return platform.version()
    return platform.release()


def machine_facts() -> dict[str, Any]:
    """Versions and machine, no name and no path.

    The keys are always the same, in this order. A value that cannot be read is
    ``None``, as are ``webview2_version`` and ``scale_percent`` before a window
    exists (see ``desktop_runtime.webview_facts``). Never raises.
    """
    return {
        "app_version": APP_VERSION,
        "sdk_version": _read(
            "sdk_version", lambda: importlib.metadata.version("pysaka")
        ),
        "os": _read("os", _os_name),
        "os_build": _read("os_build", _os_build),
        "locale": _read("locale", lambda: desktop_runtime.locale_tag()),
        "ram_gb": _read("ram_gb", lambda: desktop_runtime.ram_gb()),
        "cpu_count": _read("cpu_count", os.cpu_count),
        "frozen": bool(getattr(sys, "frozen", False)),
        **desktop_runtime.webview_facts(),
    }


def _free_gb() -> float | None:
    """Free GiB, one decimal, on the drive of the archive folder; ``None`` when
    the drive cannot be read. Blocking."""
    from backend.services import output_dir_policy, path_resolver

    free, _ = output_dir_policy.free_space(path_resolver.get_output_dir())
    return None if free is None else round(free / 1024**3, 1)


async def _first_sync() -> dict[str, str]:
    """The ``status`` of each service as ``GET /api/sync/first-status`` answers it.

    Empty when that cannot be read, which logs ``diagnostics_fact_unreadable``
    (``fact``, ``error_type``) as a warning.
    """
    from backend.services import first_sync

    try:
        answer = await first_sync.first_status()
    except Exception as e:
        logger.warning(
            "diagnostics_fact_unreadable",
            fact="first_sync",
            error_type=type(e).__name__,
        )
        return {}
    return {service: entry["status"] for service, entry in answer["services"].items()}


async def sync_facts() -> dict[str, Any]:
    """What the sync is doing now, in codes and counts.

    - ``first_sync``: each service's first-sync status; empty when unreadable.
    - ``queue``: the service whose job is ``running`` (``None`` when none is) and
      how many jobs are ``waiting``.
    - ``services``: ``state``, ``phase``, ``completed``, ``total``, ``failed`` and
      ``error_code`` of each service that has a progress tracker in this run.
    - ``free_gb``: free GiB, one decimal, on the drive that holds the archive
      folder; ``None`` when it cannot be read.
    """
    from backend.api.progress import progress_manager
    from backend.services.sync_coordinator import get_coordinator

    first = await _first_sync()
    free_gb = await asyncio.to_thread(_read, "free_gb", _free_gb)
    queue = get_coordinator().snapshot()
    running = queue["running"]
    return {
        "first_sync": first,
        "queue": {
            "running": running["service"] if running else None,
            "waiting": len(queue["queued"]),
        },
        "services": {
            service: {key: status[key] for key in _PROGRESS_KEYS}
            for service, status in progress_manager.get_all_status().items()
        },
        "free_gb": free_gb,
    }


async def gather() -> dict[str, Any]:
    """``{"machine": machine_facts(), "sync": sync_facts()}``."""
    return {"machine": machine_facts(), "sync": await sync_facts()}
