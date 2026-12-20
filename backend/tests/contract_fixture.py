"""Cross-layer contract fixtures: backend payloads the frontend tests read.

The JSON files under ``frontend/src/features/memories/recap/__fixtures__/contract/``
are committed. A backend test builds the payload and compares it with the
committed file; on a mismatch it fails and leaves the file alone. To accept a
reviewed, intentional payload change, regenerate and commit the file:

    SAKADESK_UPDATE_CONTRACT=1 uv run python -m pytest backend/tests/test_memories_recap.py backend/tests/test_memories_recap_personal.py -k contract_fixture
"""

from __future__ import annotations

import os
import shlex
from pathlib import Path

import pytest

CONTRACT_DIR = (
    Path(__file__).resolve().parents[2]
    / "frontend/src/features/memories/recap/__fixtures__/contract"
)
UPDATE_ENV = "SAKADESK_UPDATE_CONTRACT"


def check_contract(path: Path, text: str, nodeid: str) -> None:
    """Fail when ``text`` differs from the committed ``path``.

    ``nodeid`` is the calling test's ``request.node.nodeid``: the failure
    message quotes the command that regenerates this one fixture, run from
    the repository root. With ``SAKADESK_UPDATE_CONTRACT=1`` the file is
    written instead and the test passes; without it the file is never written.
    """
    if os.environ.get(UPDATE_ENV) == "1":
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
        return
    old = path.read_text(encoding="utf-8") if path.exists() else None
    if old != text:
        pytest.fail(
            f"contract fixture {path.name} differs from the payload the backend "
            f"builds. If the change is intended, regenerate it, review the diff "
            f"and commit it. Command: {regenerate_command(nodeid)}"
        )


def regenerate_command(nodeid: str) -> str:
    """The shell command that rewrites the fixture of the test ``nodeid``."""
    return f"{UPDATE_ENV}=1 uv run python -m pytest {shlex.quote(nodeid)}"
