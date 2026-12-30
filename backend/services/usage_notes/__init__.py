"""App usage notes: one small note a week from a PC whose user turned them on.

Design: ``docs/superpowers/specs/2026-12-30-app-usage-design.md``.
"""

from __future__ import annotations

import sys
from typing import Optional

RECEIVER_URL: Optional[str] = None
"""The receiver's address without a path. While it is ``None`` there is no request,
no file and no flag."""


def run_blocked_reason() -> Optional[str]:
    """Why this run neither records nor sends, or ``None``: no address, a test run, or
    development, which a copy run from source always is."""
    if RECEIVER_URL is None:
        return "no_address"
    from backend.services import platform
    from backend.services.auto_sync_scheduler import scheduler_allowed_in_env

    if not scheduler_allowed_in_env():
        return "test"
    if platform.is_dev_mode() or not getattr(sys, "frozen", False):
        return "development"
    return None
