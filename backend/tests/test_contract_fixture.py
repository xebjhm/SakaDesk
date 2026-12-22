"""The contract-fixture check (``backend/tests/contract_fixture.py``)."""

from __future__ import annotations

import pytest

from backend.tests import contract_fixture as cf

NODEID = "backend/tests/test_x.py::test_y[空野 ひかり]"


def test_a_mismatch_fails_names_the_command_and_leaves_the_file(tmp_path, monkeypatch):
    monkeypatch.delenv(cf.UPDATE_ENV, raising=False)
    path = tmp_path / "c.json"
    path.write_text("old 🌸\n", encoding="utf-8")
    with pytest.raises(pytest.fail.Exception) as failed:
        cf.check_contract(path, "new 🌙\n", NODEID)
    assert (
        "SAKADESK_UPDATE_CONTRACT=1 uv run python -m pytest "
        "'backend/tests/test_x.py::test_y[空野 ひかり]'"
    ) in str(failed.value)
    assert "<" not in str(failed.value)
    assert path.read_text(encoding="utf-8") == "old 🌸\n"


def test_a_match_passes_and_the_env_var_rewrites(tmp_path, monkeypatch):
    monkeypatch.delenv(cf.UPDATE_ENV, raising=False)
    path = tmp_path / "c.json"
    path.write_text("same\n", encoding="utf-8")
    cf.check_contract(path, "same\n", NODEID)
    monkeypatch.setenv(cf.UPDATE_ENV, "1")
    cf.check_contract(path, "new 🌙\n", NODEID)
    assert path.read_text(encoding="utf-8") == "new 🌙\n"
