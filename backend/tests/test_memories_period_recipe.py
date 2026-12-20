"""One period recipe: ``recap_inputs.year_period`` derives a member's period.

Every reader of a member's period of a year (the member recap, the memoir's
together days, the personal poster's reach, the quiet-day scan, the picker
lists, the face jobs) calls ``year_period``. The guard reads the syntax tree
of every module under ``backend/services/memories``: ``member_period`` is
called only by ``year_period`` and ``recap_period.build_period`` only by
``member_period``. The comparison runs the readers on a member with a break.
Members and texts are made up.
"""

from __future__ import annotations

import ast
from datetime import date
from pathlib import Path

import pytest

from backend.services.memories import facts as mf
from backend.services.memories import recap, recap_personal, subscription_state
from backend.services.memories import recap_inputs as ri
from backend.services.memories.reach import person_standing
from backend.tests.test_memories_memoir import GAP_NOW, gap, oshi, person  # noqa: F401

MEMORIES = Path(ri.__file__).parent
# callee -> the only functions (``module:function``) that may call it
ALLOWED_CALLERS = {
    "member_period": {"recap_inputs:year_period"},
    "build_period": {"recap_inputs:member_period"},
}


def _calls(tree: ast.AST, module: str) -> list[tuple[str, str, int]]:
    """``(callee, module:function, line)`` of every call of a guarded name."""
    found: list[tuple[str, str, int]] = []

    def visit(node: ast.AST, where: str) -> None:
        for child in ast.iter_child_nodes(node):
            inner = where
            if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
                inner = f"{module}:{child.name}"
            if isinstance(child, ast.Call):
                func = child.func
                name = (
                    func.attr
                    if isinstance(func, ast.Attribute)
                    else func.id
                    if isinstance(func, ast.Name)
                    else None
                )
                if name in ALLOWED_CALLERS:
                    found.append((name, inner, child.lineno))
            visit(child, inner)

    visit(tree, f"{module}:<module>")
    return found


def test_only_year_period_derives_a_period():
    offenders = []
    seen = set()
    for path in sorted(MEMORIES.rglob("*.py")):
        module = path.relative_to(MEMORIES).with_suffix("").as_posix()
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for callee, where, line in _calls(tree, module):
            seen.add((callee, where))
            if where not in ALLOWED_CALLERS[callee]:
                offenders.append(f"{module}.py:{line} {where} calls {callee}")
    assert offenders == [], offenders
    # the guard sees the allowed calls themselves
    assert seen == {
        ("member_period", "recap_inputs:year_period"),
        ("build_period", "recap_inputs:member_period"),
    }


def test_the_guard_catches_a_reader_that_derives_its_own_period():
    tree = ast.parse(
        "def build(year, now, days, si):\n"
        "    return ri.member_period(year, now, days, si, standing=None)\n"
    )
    assert _calls(tree, "recap") == [("member_period", "recap:build", 2)]


@pytest.mark.asyncio
async def test_every_reader_gets_the_same_period_of_a_year_with_a_break(gap):  # noqa: F811
    """空野 ひかり skipped May 2026 (an inferred break): the recap's period
    (from her window), the poster's reach and the memoir's period (from her
    tagged facts) are one period, and the readers of days only get the same
    days with the silence rule's ``ended``."""
    s = await person(gap, "空野ひかり")
    tagged = await mf.get_person_facts(gap, s)
    subs = ri.load_subscriptions(gap)
    si = ri.streak_inputs(subs, s)
    states = subscription_state.server_states(gap, view="recap")
    standing = person_standing(s, tagged, states)
    window = ri.window_items(tagged, 2026, GAP_NOW)

    memoir_period = ri.year_period(s, tagged, 2026, GAP_NOW, si, standing)
    recap_period = ri.year_period(s, window, 2026, GAP_NOW, si, standing)
    reach = recap_personal._reach(subs, s, tagged, 2026, GAP_NOW, states)
    assert memoir_period is not None
    assert memoir_period.off_by_rule["inferred"] == 31  # the break is there
    assert recap_period == memoir_period == reach.period

    days_only = ri.year_period(s, tagged, 2026, GAP_NOW, si, None)
    old_recipe = ri.member_period(
        2026,
        GAP_NOW,
        ri.message_days(ri.own_items(window)),
        si,
        standing=None,
    )
    assert days_only == old_recipe
    assert days_only is not None
    assert (days_only.start, days_only.end, days_only.off) == (
        memoir_period.start,
        memoir_period.end,
        memoir_period.off,
    )
    eligible, _ = recap._member_quiet_days(subs, s, tagged, 2026, GAP_NOW)
    assert eligible
    assert days_only.start == date(2026, 1, 1)
