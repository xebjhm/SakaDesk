"""Source guard: only ``backend/services/session_store.py`` touches stored sessions.

Every read, save and delete of a service session goes through
``session_store`` (serialised, verified after writing, corrected after a
stale read). A direct ``load_session(`` / ``save_session(`` /
``delete_session(`` call anywhere else in the backend fails this test. Tests
are exempt.
"""

import re
from pathlib import Path

BACKEND = Path(__file__).resolve().parent.parent
ALLOWED = BACKEND / "services" / "session_store.py"
TESTS = BACKEND / "tests"
CALL = re.compile(r"\b(load_session|save_session|delete_session)\(")


def _backend_sources() -> list[Path]:
    return [
        path
        for path in sorted(BACKEND.rglob("*.py"))
        if TESTS not in path.parents and path != ALLOWED
    ]


def test_only_session_store_calls_the_token_manager_session_methods():
    offenders = []
    for path in _backend_sources():
        text = path.read_text(encoding="utf-8")
        for number, line in enumerate(text.splitlines(), start=1):
            if CALL.search(line):
                offenders.append(f"{path.relative_to(BACKEND)}:{number}")
    assert offenders == [], (
        "call backend.services.session_store instead of the token manager: "
        + ", ".join(offenders)
    )


def test_the_guard_scans_the_backend_and_matches_calls():
    sources = _backend_sources()
    assert BACKEND / "services" / "auth_service.py" in sources
    assert ALLOWED not in sources
    assert CALL.search("tm.load_session(group.value)")
    assert CALL.search("get_token_manager().save_session(")
    assert not CALL.search("self._delete_session(service, group)")
    assert CALL.search(ALLOWED.read_text(encoding="utf-8"))
