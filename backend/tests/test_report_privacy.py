"""The public issue address carries no unredacted text, and the collectors
behind a report leave a breadcrumb for every failure they swallow."""

from __future__ import annotations

import importlib.metadata
import json
import time
from pathlib import Path
from unittest.mock import MagicMock
from urllib.parse import parse_qs, quote, urlsplit

import pytest
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

from backend.api import diagnostics, report
from backend.main import app

LOGIN = "alice"
NICK = "そらまめ🌻"
ARCHIVE = "D:\\架空の保管庫\\Saka"
DOING = f"{NICK} です。ボイスを開いていました🎧 (保存先 {ARCHIVE}\\a.m4a)"
WRONG = f"C:\\Users\\{LOGIN}\\Documents\\x.m4a が開けません😢 {NICK}"
LEAKS = (LOGIN, NICK, "架空の保管庫")


def _leaks(text: str, parts: tuple[str, ...] = LEAKS) -> list[str]:
    """The ``parts`` found in ``text``, plain or as the body's JSON block escapes them."""
    return [p for p in parts if p in text or json.dumps(p)[1:-1] in text]


@pytest.fixture
def quiet_report(tmp_path, monkeypatch):
    """The report endpoint with a known login, nickname and archive folder."""
    monkeypatch.setattr(report, "_get_username", lambda: LOGIN)
    monkeypatch.setattr(report, "_get_nicknames", lambda: [NICK])
    monkeypatch.setattr(report, "_get_output_dir", lambda: ARCHIVE)
    monkeypatch.setattr(report, "_get_token_expiry", lambda: {})
    monkeypatch.setattr(report, "_get_sync_state", lambda: {})
    monkeypatch.setattr(report, "get_logs_dir", lambda: tmp_path)


def _post(what_doing: str, what_wrong: str, **context) -> tuple[dict, str, str]:
    """Send a report; returns the response and the address's title and body."""
    response = TestClient(app).post(
        "/api/report",
        params={"what_doing": what_doing, "what_wrong": what_wrong},
        json={"category": "other", **context},
    )
    assert response.status_code == 200
    data = response.json()
    query = parse_qs(urlsplit(data["github_url"]).query)
    return data, query["title"][0], query["body"][0]


def test_typed_text_is_redacted_in_the_title_and_body_of_the_address(quiet_report):
    data, title, body = _post(DOING, WRONG)

    assert _leaks(title) == [] and _leaks(body) == []
    # The harmless rest of the text still arrives, redacted like the clipboard copy.
    assert title.startswith("[Bug] Other: /[REDACTED]\\Documents\\x.m4a")
    assert "ボイスを開いていました🎧" in body
    assert "が開けません😢 [REDACTED]" in body
    text = data["diagnostics"]["report_text"]
    assert f"**What I was doing:** {text['what_doing']}\n" in body
    assert f"**What went wrong:** {text['what_wrong']}\n" in body


def test_crash_text_is_redacted_everywhere_in_the_address(quiet_report):
    """After a crash the same text is sent as ``what_wrong`` and ``error_message``."""
    crash = f"TypeError: {WRONG}\n  at Room (C:\\Users\\{LOGIN}\\app.js)"
    _, title, body = _post("", crash, error_message=crash)

    assert _leaks(title) == [] and _leaks(body) == []
    assert "TypeError" in title


# What the user types, and the first two characters of the private name in it. The
# scrubber only knows whole names: a name cut before redaction would leave these.
CUT_CASES = [
    pytest.param(f"C:\\Users\\{LOGIN}", LOGIN[:2], id="login"),
    pytest.param(NICK, NICK[:2], id="nickname"),
    pytest.param(ARCHIVE, "架空", id="archive"),
]


@pytest.mark.parametrize(("typed", "fragment"), CUT_CASES)
def test_long_typed_text_is_redacted_before_it_is_cut(quiet_report, typed, fragment):
    """The length cut lands on every position of ``typed``; no part of it survives.

    The filler encodes to one character of the address per character, so moving
    ``typed`` one place left gives it exactly one more encoded character before
    the cut. Cutting first and redacting after would leave ``fragment`` behind.
    """

    def shown(what_doing: str) -> str:
        _, _, body = _post(what_doing, "")
        text = body.split("**What I was doing:** ")[1].split("\n")[0]
        assert text.endswith("…")  # it really was cut
        return text

    kept = len(shown("." * 9000)) - 1
    for room in range(len(quote(typed)) + 1):
        text = shown("." * (kept - room) + typed + "." * 200)
        assert fragment not in text, f"room={room}"


@pytest.mark.parametrize(("typed", "fragment"), CUT_CASES)
def test_the_title_is_redacted_before_it_is_cut(quiet_report, typed, fragment):
    """The same for the title, which keeps 50 characters of ``what_wrong``."""
    for start in range(50 - len(typed), 51):
        _, title, _ = _post("", "." * start + typed + "." * 60)
        assert fragment not in title, f"start={start}"


@pytest.mark.parametrize("sep", ["￥", "¥", "//", "￥￥"])
def test_paths_typed_with_yen_signs_or_double_slashes_are_redacted(quiet_report, sep):
    """A Japanese keyboard types a yen sign where Windows shows a backslash."""
    profile = sep.join(["C:", "Users", LOGIN, "音声.m4a"])
    archive = sep.join([*ARCHIVE.split("\\"), "音声.m4a"])

    _, title, body = _post(archive, f"{profile} 😢")

    assert _leaks(title) == [] and _leaks(body) == []
    assert f"/[REDACTED]{sep}音声.m4a 😢" in body
    assert f"[REDACTED_DIR]{sep}音声.m4a" in body


@pytest.mark.parametrize("char", ["/", "¥", "￥"])
def test_long_separator_runs_scrub_in_linear_time(char):
    line = "C:" + char * 100_000 + "Users" + char * 100_000 + "alic"
    start = time.monotonic()
    report.scrub_log_line(line, LOGIN, [], ARCHIVE, home=f"C:\\Users\\{LOGIN}")
    assert time.monotonic() - start < 1.0


def test_long_typed_text_stays_redacted_when_the_address_is_trimmed(quiet_report):
    """Trimming works on the redacted text: it never brings a raw name back."""
    data, title, body = _post(DOING * 40, WRONG * 40)

    assert len(data["github_url"]) <= report.MAX_GITHUB_URL_LENGTH
    assert "…" in body  # it really was cut
    assert _leaks(title) == [] and _leaks(body) == []


def test_typed_text_is_withheld_from_the_address_when_nicknames_are_unknown(
    quiet_report, monkeypatch
):
    monkeypatch.setattr(report, "_get_nicknames", lambda: None)

    data, title, body = _post(DOING, WRONG, error_message=WRONG)

    assert title.strip() == "[Bug] Other:"
    parts = (*LEAKS, "ボイスを開いていました", "が開けません", "🎧", "😢")
    assert _leaks(title, parts) == [] and _leaks(body, parts) == []
    assert "**What I was doing:** \n" in body
    assert "**What went wrong:** \n" in body
    assert data["diagnostics"]["report_text"] == {
        "what_doing": None,
        "what_wrong": None,
    }


# --- SDK version -----------------------------------------------------------------------


def test_report_names_the_installed_sdk_version(quiet_report):
    data, _, _ = _post("", "")
    installed = importlib.metadata.version("pysaka")
    assert data["diagnostics"]["system"]["pysaka_version"] == installed


def test_sdk_version_falls_back_to_unknown_with_a_breadcrumb(monkeypatch):
    def missing(name):
        raise importlib.metadata.PackageNotFoundError(name)

    monkeypatch.setattr(importlib.metadata, "version", missing)
    with capture_logs() as logs:
        assert report._get_pysaka_version() == "unknown"
    assert logs == [
        {
            "event": "report_sdk_version_read_failed",
            "error_type": "PackageNotFoundError",
            "log_level": "warning",
        }
    ]


# --- swallowed collector failures ------------------------------------------------------


def _settings(tmp_path: Path, output_dir: Path) -> Path:
    path = tmp_path / "settings.json"
    path.write_text(json.dumps({"output_dir": str(output_dir)}), encoding="utf-8")
    return path


def _metadata(output_dir: Path, content: str) -> None:
    service = output_dir / "架空坂46"
    service.mkdir(parents=True)
    (service / "sync_metadata.json").write_text(content, encoding="utf-8")


def _only(logs: list, event: str) -> dict:
    """The one ``event`` line without its name."""
    (entry,) = [e for e in logs if e["event"] == event]
    return {k: v for k, v in entry.items() if k != "event"}


def _warned(error_type: str) -> dict:
    return {"error_type": error_type, "log_level": "warning"}


NO_ARCHIVE = {"reason": "no_archive_folder", "log_level": "info"}


def _broken_token_manager():
    raise RuntimeError(f"keyring: {NICK}")


def test_report_auth_failure_leaves_a_breadcrumb(monkeypatch):
    monkeypatch.setattr(report, "get_token_manager", _broken_token_manager)
    with capture_logs() as logs:
        assert report._get_token_expiry()["has_token"] is False
    assert _only(logs, "report_auth_read_failed") == _warned("RuntimeError")


def test_report_metadata_failure_leaves_a_breadcrumb(tmp_path, monkeypatch):
    out = tmp_path / "保管庫"
    _metadata(out, "{broken")
    path = _settings(tmp_path, out)
    monkeypatch.setattr(report, "get_settings_path", lambda: path)
    with capture_logs() as logs:
        assert report._get_sync_state() == {"last_sync": None, "last_error": None}
    assert _only(logs, "report_sync_metadata_read_failed") == _warned("JSONDecodeError")


def test_report_sync_state_failure_leaves_a_breadcrumb(tmp_path, monkeypatch):
    out = tmp_path / "保管庫"
    out.write_text("a file, not a folder", encoding="utf-8")
    path = _settings(tmp_path, out)
    monkeypatch.setattr(report, "get_settings_path", lambda: path)
    with capture_logs() as logs:
        assert report._get_sync_state() == {"last_sync": None, "last_error": None}
    assert _only(logs, "report_sync_state_read_failed") == _warned("NotADirectoryError")


def test_report_before_the_first_sync_is_not_a_failure(tmp_path, monkeypatch):
    path = _settings(tmp_path, tmp_path / "まだ無い保管庫")
    monkeypatch.setattr(report, "get_settings_path", lambda: path)
    with capture_logs() as logs:
        assert report._get_sync_state() == {"last_sync": None, "last_error": None}
    assert _only(logs, "report_sync_state_skipped") == NO_ARCHIVE
    assert not [e for e in logs if e["log_level"] == "warning"]


def test_report_log_read_failure_leaves_a_breadcrumb(tmp_path):
    log = tmp_path / "debug.log"
    log.mkdir()  # exists, but cannot be opened as a file
    with capture_logs() as logs:
        assert report._get_smart_logs(log, LOGIN, [NICK])["errors"] == []
    entry = _only(logs, "report_logs_read_failed")
    assert set(entry) == {"error_type", "log_level"}


@pytest.fixture
def quiet_diagnostics(tmp_path, monkeypatch):
    """The panel's collector on temporary folders, without the disk walk."""
    out = tmp_path / "保管庫"
    path = _settings(tmp_path, out)
    monkeypatch.setattr(diagnostics, "get_settings_path", lambda: path)
    monkeypatch.setattr(diagnostics, "get_logs_dir", lambda: tmp_path / "logs")
    monkeypatch.setattr(diagnostics, "_get_nicknames", lambda: [])
    monkeypatch.setattr(
        diagnostics,
        "get_token_manager",
        lambda: MagicMock(load_session=MagicMock(return_value=None)),
    )
    tracker = MagicMock()
    tracker.snapshot.return_value = diagnostics.DiskUsage(state="pending")
    monkeypatch.setattr(diagnostics, "_disk_usage_tracker", tracker)
    return out


def test_diagnostics_auth_failure_leaves_a_breadcrumb(quiet_diagnostics, monkeypatch):
    monkeypatch.setattr(diagnostics, "get_token_manager", _broken_token_manager)
    with capture_logs() as logs:
        assert diagnostics._collect_diagnostics().auth_status.has_token is False
    assert _only(logs, "diagnostics_auth_read_failed") == _warned("RuntimeError")


def test_diagnostics_metadata_failure_leaves_a_breadcrumb(quiet_diagnostics):
    _metadata(quiet_diagnostics, "{broken")
    with capture_logs() as logs:
        (service,) = diagnostics._collect_diagnostics().sync_state.services
    assert service.last_sync is None
    assert _only(logs, "diagnostics_sync_metadata_read_failed") == _warned(
        "JSONDecodeError"
    )


def test_diagnostics_bad_sync_time_leaves_a_breadcrumb(quiet_diagnostics):
    _metadata(quiet_diagnostics, json.dumps({"last_sync": "きのう"}))
    with capture_logs() as logs:
        (service,) = diagnostics._collect_diagnostics().sync_state.services
    assert service.last_sync == "きのう"
    assert _only(logs, "diagnostics_last_sync_parse_failed") == _warned("ValueError")


def test_diagnostics_sync_state_failure_leaves_a_breadcrumb(quiet_diagnostics):
    quiet_diagnostics.write_text("a file, not a folder", encoding="utf-8")
    with capture_logs() as logs:
        assert diagnostics._collect_diagnostics().sync_state.services == []
    assert _only(logs, "diagnostics_sync_state_read_failed") == _warned(
        "NotADirectoryError"
    )


def test_diagnostics_before_the_first_sync_is_not_a_failure(quiet_diagnostics):
    with capture_logs() as logs:  # the archive folder does not exist yet
        assert diagnostics._collect_diagnostics().sync_state.services == []
    assert _only(logs, "diagnostics_sync_state_skipped") == NO_ARCHIVE
    assert not [e for e in logs if e["event"] == "diagnostics_sync_state_read_failed"]


def test_diagnostics_log_tail_failure_leaves_a_breadcrumb(tmp_path):
    with capture_logs() as logs:
        assert diagnostics._tail_lines(tmp_path / "無い.log", 10) == []
    assert _only(logs, "diagnostics_log_tail_read_failed") == _warned(
        "FileNotFoundError"
    )
