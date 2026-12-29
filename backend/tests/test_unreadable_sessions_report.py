"""The problem report and the diagnostics panel keep "could not be read" apart from
"not signed in", for that group only. No real credential store."""

from unittest.mock import MagicMock

import pytest

from backend.api import diagnostics, report
from backend.tests.test_session_store import NOW, FakeTM, jwt

H = "hinatazaka46"
N = "nogizaka46"
S = "sakurazaka46"
Y = "yodel"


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
    assert auth["groups_configured"] == []
    assert auth["groups_unreadable"] == [N]


def test_a_group_that_was_never_signed_in_is_not_unreadable(tm):
    auth = report._get_token_expiry()
    assert auth["token_expires_in"] is None and auth["groups_unreadable"] == []
    assert diagnostics._collect_diagnostics().auth_status.groups_unreadable == []


def test_every_signed_in_service_is_listed_in_order(tm):
    for service in (Y, S, N, H):  # stored in reverse of the listing order
        tm.put(service, jwt(NOW + 7200, service))

    auth = report._get_token_expiry()
    assert auth["has_token"] is True
    assert auth["groups_configured"] == [H, N, S, Y]
    assert auth["groups_unreadable"] == []
    assert auth["token_expires_in"].startswith("1h ")

    panel = diagnostics._collect_diagnostics().auth_status
    assert panel.groups_configured == auth["groups_configured"]


def test_the_expiry_comes_from_the_first_token_that_has_one(tm):
    tm.put(H, "not-a-jwt")
    tm.put(S, jwt(NOW - 600, "old"))
    tm.put(Y, jwt(NOW + 7200, "live"))

    auth = report._get_token_expiry()
    assert auth["groups_configured"] == [H, S, Y]
    assert auth["token_expires_in"] == "expired"


@pytest.mark.parametrize("unreadable", [[], [N]])
def test_tokens_without_a_readable_expiry_are_still_signed_in(tm, unreadable):
    tm.put(H, "not-a-jwt")
    tm.put(S, "not-a-jwt-either")
    for service in unreadable:
        tm.trouble[service] = "unavailable"

    auth = report._get_token_expiry()
    assert auth["has_token"] is True and auth["token_expires_in"] is None
    assert auth["groups_configured"] == [H, S]
    assert auth["groups_unreadable"] == unreadable
