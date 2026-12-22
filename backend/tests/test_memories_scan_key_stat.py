"""A scan's cache key never names a newer ``subscriptions.json`` than the
content it was built from.

The quiet-days scan and the opening behind the personal poster take the
load of ``subscriptions.json`` from their caller. Their key folds in the
file's stat, and that stat comes with the load (taken before the read), so
a file rewritten between the caller's load and the scan stores the answer
under the old file's key: the next request, which loads the new file, builds
again. Members and texts are made up (the ``stayed`` fixture).
"""

from __future__ import annotations

import json

import pytest
from structlog.testing import capture_logs

from backend.services.memories import recap
from backend.services.memories import recap_inputs as ri
from backend.services.memories import subscriptions
from backend.tests import test_memories_recap_first_title as ft
from backend.tests.test_memories_subscriptions_unreadable import stayed  # noqa: F401

YEAR = 2026


def _rewrite(sdir) -> None:
    """The same groups, one more byte: a new stat, other content."""
    path = subscriptions._path(sdir)
    data = json.loads(path.read_text(encoding="utf-8"))
    path.write_text(json.dumps(data, ensure_ascii=False) + " ", encoding="utf-8")


def _outcomes(logs, event: str) -> list[str]:
    return [e["outcome"] for e in logs if e["event"] == event]


@pytest.mark.asyncio
async def test_a_history_rewritten_after_the_load_is_not_stored_under_its_key(
    stayed,  # noqa: F811
):
    subs = ri.load_subscriptions(stayed)
    _rewrite(stayed)
    await recap._quiet_days_checked(stayed, YEAR, ft.NOW, subs)
    with capture_logs() as logs:
        await recap._quiet_days_checked(
            stayed, YEAR, ft.NOW, ri.load_subscriptions(stayed)
        )
    assert _outcomes(logs, "recap.quiet_days") == ["miss"]


@pytest.mark.asyncio
async def test_an_opening_over_a_history_rewritten_after_the_load_is_built_again(
    stayed,  # noqa: F811
):
    subs = ri.load_subscriptions(stayed)
    _rewrite(stayed)
    await recap.members_overview_checked(
        ft.SERVICE, stayed, YEAR, now=ft.NOW, subs=subs
    )
    with capture_logs() as logs:
        await recap.members_overview_checked(
            ft.SERVICE, stayed, YEAR, now=ft.NOW, subs=ri.load_subscriptions(stayed)
        )
    assert _outcomes(logs, "recap.overview_cache") == ["miss"]
