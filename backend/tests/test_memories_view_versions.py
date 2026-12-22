"""Ratchet: changed card or memoir code must bump the version its cache keys on.

``cards.CARDS_VERSION`` is folded into the binder's (and the personal
poster's) cache hash, ``memoir.MEMBERS_VERSION`` / ``memoir.HEADER_VERSION``
into the memoir list's / header's; a stored view is rebuilt only when its
version changes. Each version is pinned here together with a SHA-256 digest
of the code of the modules whose output it guards, so a change to that code
fails until the version is bumped and the new pair is pinned.

The digest is taken over ``ast.unparse`` of each module with its docstrings
removed: a comment, a docstring or a re-wrap never moves it; any change of
the code does (also one that changes no output: bump or not, then re-pin, at
the author's judgement, as with ``recap.RULES_VERSION``). ``memoir.py``
holds both memoir versions: a change there bumps the one of the part that
changed (the list or the header), then the pair of both is pinned.
"""

from __future__ import annotations

import ast
import hashlib
from pathlib import Path

import pytest

from backend.services.memories import cards, memoir

ROOT = Path(cards.__file__).parent

# name -> (the modules whose code it guards, the pinned (versions, digest))
GUARDS: dict[str, tuple[tuple[str, ...], tuple[tuple[int, ...], str]]] = {
    "cards.CARDS_VERSION": (
        ("cards.py", "binder.py"),
        ((11,), "ecb5f1cb5d54110e53168ea39b014721300b484c3cedcfac395039b2145f83d9"),
    ),
    "memoir.MEMBERS_VERSION, memoir.HEADER_VERSION": (
        ("memoir.py",),
        ((2, 3), "5089e7c778d3eb861efece637155336294c95d692c189cfb628464d84bdd58ed"),
    ),
}


def _versions(name: str) -> tuple[int, ...]:
    if name == "cards.CARDS_VERSION":
        return (cards.CARDS_VERSION,)
    return (memoir.MEMBERS_VERSION, memoir.HEADER_VERSION)


def _without_docstrings(tree: ast.AST) -> ast.AST:
    for node in ast.walk(tree):
        if isinstance(
            node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)
        ):
            body = node.body
            if (
                body
                and isinstance(body[0], ast.Expr)
                and isinstance(body[0].value, ast.Constant)
                and isinstance(body[0].value.value, str)
            ):
                node.body = body[1:] or [ast.Pass()]
    return tree


def code_digest(names: tuple[str, ...], root: Path = ROOT) -> str:
    """SHA-256 over the modules' code, in order (no docstring, no comment)."""
    h = hashlib.sha256()
    for name in names:
        tree = ast.parse((root / name).read_text(encoding="utf-8"))
        code = ast.unparse(_without_docstrings(tree))
        h.update(name.encode("utf-8") + b"\0" + code.encode("utf-8") + b"\0")
    return h.hexdigest()


def version_problem(
    name: str,
    versions: tuple[int, ...],
    digest: str,
    pinned: tuple[tuple[int, ...], str],
) -> str | None:
    """What is wrong with ``(versions, digest)`` against the pinned pair.

    While the digest differs and no version moved, it asks for a bump and
    offers no pair; once a version is greater (none lower), it gives the
    pair to pin.
    """
    if (versions, digest) == pinned:
        return None
    if any(v < p for v, p in zip(versions, pinned[0])):
        return f"{name} {versions} is lower than the pinned {pinned[0]}"
    if versions == pinned[0]:
        return (
            f"code guarded by {name} changed: bump it (now {versions}), "
            "then run this test again for the pair to pin"
        )
    return f"{name} was bumped: pin the new pair here: ({versions}, {digest!r})"


@pytest.mark.parametrize("name", sorted(GUARDS))
def test_each_version_matches_the_code_it_guards(name):
    modules, pinned = GUARDS[name]
    problem = version_problem(name, _versions(name), code_digest(modules), pinned)
    assert problem is None, problem


def test_the_ratchet_asks_for_a_bump_before_offering_a_pair():
    pinned = ((3,), "a" * 64)
    assert version_problem("X", (3,), "a" * 64, pinned) is None
    changed = version_problem("X", (3,), "b" * 64, pinned)
    assert changed is not None and "bump it" in changed
    assert "b" * 64 not in changed  # no pair to paste before the bump
    bumped = version_problem("X", (4,), "b" * 64, pinned)
    assert bumped is not None and f"((4,), {'b' * 64!r})" in bumped
    behind = version_problem("X", (2,), "a" * 64, pinned)
    assert behind is not None and "lower than the pinned" in behind
    one_of_two = version_problem("X", (2, 4), "b" * 64, ((2, 3), "a" * 64))
    assert one_of_two is not None and "pin the new pair" in one_of_two


def test_the_digest_follows_code_not_comments_or_docstrings(tmp_path):
    src = tmp_path / "m.py"
    src.write_text('"""Doc."""\n\nX = 1  # note\n', encoding="utf-8")
    base = code_digest(("m.py",), tmp_path)
    src.write_text('"""Other doc,\nre-wrapped."""\n\n# a comment\nX = 1\n', "utf-8")
    assert code_digest(("m.py",), tmp_path) == base
    src.write_text('"""Doc."""\n\nX = 2\n', encoding="utf-8")
    assert code_digest(("m.py",), tmp_path) != base
