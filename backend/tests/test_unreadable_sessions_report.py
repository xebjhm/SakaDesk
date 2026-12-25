"""The problem report and the diagnostics panel keep "could not be read" apart from
"not signed in", for that group only. No real credential store."""

from unittest.mock import MagicMock

import pytest

from backend.api import diagnostics, report
from backend.tests.test_session_store import NOW, FakeTM, jwt

H = "hinatazaka46"
N = "nogizaka46"


@pytest.fixture
def tm(monkeypatch, tmp_path) -> FakeTM:
    store = FakeTM()
    monkeypatch.setattr(report, "get_token_manager", lambda: store)
    monkeypatch.setattr(diagnostics, "get_token_manager", lambda: store)
    monkeypatch.setattr(diagnostics, "get_settings_path", lambda: tmp_path / "none")
    monkeypatch.setattr(diagnostics, "get_logs_dir", lambda: tmp_path / "logs")
    monkeypatch.setattr(diagnostics, "_get_nicknames", lambda: [])
    tracker = MagicMock()
    tracker.snapshot.return_value = diagnostics.DiskUsage(state="pending")
    monkeypatch.setattr(diagnostics, "_disk_usage_tracker", tracker)
    return store


def test_one_group_that_cannot_be_read_does_not_hide_the_others(tm):
    tm.put(H, jwt(NOW + 7200, "live"))
    tm.trouble[N] = "unavailable"

    auth = report._get_token_expiry()
    assert auth["has_token"] is True and auth["groups_configured"] == [H]
    assert auth["groups_unreadable"] == [N]

    panel = diagnostics._collect_diagnostics().auth_status
    assert panel.has_token is True and panel.groups_configured == [H]
    assert panel.groups_unreadable == [N]


def test_no_readable_group_is_unreadable_not_signed_out(tm):
    tm.trouble[N] = "unavailable"
    auth = report._get_token_expiry()
    assert auth["has_token"] is False and auth["token_expires_in"] == "unreadable"
    assert auth["groups_unreadable"] == [N]


def test_a_group_that_was_never_signed_in_is_not_unreadable(tm):
    auth = report._get_token_expiry()
    assert auth["token_expires_in"] is None and auth["groups_unreadable"] == []
    assert diagnostics._collect_diagnostics().auth_status.groups_unreadable == []
