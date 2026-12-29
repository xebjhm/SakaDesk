"""Source guard: only ``backend/services/session_store.py`` touches stored sessions.

Every read, save and delete of a service session goes through
``session_store`` (serialised, verified after writing, corrected after a
stale read). The guard reads each backend module's syntax tree, so line
breaks, spacing and aliases do not hide a call. Outside ``session_store.py``
it fails on:

- any attribute named ``load_session`` / ``save_session`` /
  ``delete_session`` / ``load_session_strict`` / ``delete_session_strict``
  (a call such as ``tm.save_session(...)``, or a bound method kept for later
  such as ``store = tm.save_session``);
- an import of one of those names (``from m import save_session as put``),
  and every call of the alias it binds;
- ``getattr(obj, "save_session")`` (and the other names) with the name as a
  string literal.

Tests are exempt.
"""

import ast
from pathlib import Path

BACKEND = Path(__file__).resolve().parent.parent
ALLOWED = BACKEND / "services" / "session_store.py"
TESTS = BACKEND / "tests"
NAMES = frozenset(
    {
        "load_session",
        "save_session",
        "delete_session",
        "load_session_strict",
        "delete_session_strict",
    }
)


def _backend_sources() -> list[Path]:
    return [
        path
        for path in sorted(BACKEND.rglob("*.py"))
        if TESTS not in path.parents and path != ALLOWED
    ]


def offenders_in(source: str) -> list[int]:
    """Line numbers of every use of a token-manager session method in ``source``."""
    tree = ast.parse(source)
    aliases: set[str] = set()
    lines: list[int] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom):
            for alias in node.names:
                if alias.name in NAMES:
                    aliases.add(alias.asname or alias.name)
                    lines.append(node.lineno)
        elif isinstance(node, ast.Attribute) and node.attr in NAMES:
            lines.append(node.lineno)
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        if isinstance(func, ast.Name) and (func.id in aliases or func.id in NAMES):
            lines.append(node.lineno)
        elif (
            isinstance(func, ast.Name)
            and func.id == "getattr"
            and len(node.args) >= 2
            and isinstance(node.args[1], ast.Constant)
            and node.args[1].value in NAMES
        ):
            lines.append(node.lineno)
    return sorted(set(lines))


def test_only_session_store_calls_the_token_manager_session_methods():
    offenders = []
    for path in _backend_sources():
        source = path.read_text(encoding="utf-8")
        for number in offenders_in(source):
            offenders.append(f"{path.relative_to(BACKEND)}:{number}")
    assert offenders == [], (
        "call backend.services.session_store instead of the token manager: "
        + ", ".join(offenders)
    )


def test_the_guard_scans_the_backend():
    sources = _backend_sources()
    assert BACKEND / "services" / "auth_service.py" in sources
    assert ALLOWED not in sources
    assert offenders_in(ALLOWED.read_text(encoding="utf-8"))


def test_the_guard_matches_every_form_of_the_call():
    assert offenders_in("tm.load_session(group.value)") == [1]
    assert offenders_in("get_token_manager().save_session(\n    s, t)") == [1]
    assert offenders_in("tm.delete_session\\\n(s)") == [1]
    assert offenders_in("store = tm.save_session\nstore(s, t)") == [1]
    assert offenders_in("tm.load_session_strict(s)") == [1]
    assert offenders_in("tm.delete_session_strict(s)") == [1]
    assert offenders_in(
        "from pysaka.credentials import TokenManager\n"
        "TokenManager.save_session(tm, s, t)"
    ) == [2]
    assert offenders_in("from x import save_session as put\n\nput(s, t)") == [1, 3]
    assert offenders_in("import x as y\ny.delete_session(s)") == [2]
    assert offenders_in('getattr(tm, "save_session")(s, t)') == [1]


def test_the_guard_ignores_other_names():
    assert offenders_in("self._delete_session(service, group)") == []
    assert offenders_in("save_sessions(s)\nx.session_save(s)") == []
    assert offenders_in('logger.info("save_session")') == []
