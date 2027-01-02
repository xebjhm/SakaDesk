"""Extended tests for diagnostics API endpoint (GET /api/diagnostics)."""

import asyncio
import json
from datetime import datetime
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

from backend.api import diagnostics, report
from backend.main import app
from backend.services.memories import index as memory_index

client = TestClient(app)

STAMP = "2027-01-02T06:19:07.320541Z"


class TestDiagnosticsEndpoint:
    """Tests for GET /api/diagnostics."""

    @patch("backend.api.diagnostics.get_logs_dir")
    @patch("backend.api.diagnostics.get_token_manager")
    @patch("backend.api.diagnostics.get_settings_path")
    def test_diagnostics_no_settings_file(
        self, mock_settings, mock_tm, mock_logs, tmp_path
    ):
        """Returns defaults when settings file does not exist."""
        mock_settings.return_value = tmp_path / "nonexistent.json"
        mock_tm.return_value = MagicMock(load_session=MagicMock(return_value=None))
        mock_logs.return_value = tmp_path / "logs"
        response = client.get("/api/diagnostics")
        assert response.status_code == 200
        data = response.json()
        assert data["config_state"]["is_configured"] is False
        assert data["config_state"]["output_dir_configured"] is False

    @patch("backend.api.diagnostics.get_logs_dir")
    @patch("backend.api.diagnostics.get_token_manager")
    @patch("backend.api.diagnostics.get_settings_path")
    def test_diagnostics_with_settings(
        self, mock_settings, mock_tm, mock_logs, tmp_path
    ):
        """Reads config state from settings file."""
        settings_path = tmp_path / "settings.json"
        settings_path.write_text(
            json.dumps(
                {
                    "is_configured": True,
                    "output_dir": str(tmp_path / "data"),
                    "auto_sync_enabled": False,
                    "sync_interval_minutes": 5,
                    "adaptive_sync_enabled": False,
                    "notifications_enabled": False,
                    "blogs_full_backup": True,
                }
            ),
            encoding="utf-8",
        )
        mock_settings.return_value = settings_path
        mock_tm.return_value = MagicMock(load_session=MagicMock(return_value=None))
        mock_logs.return_value = tmp_path / "logs"
        response = client.get("/api/diagnostics")
        assert response.status_code == 200
        data = response.json()
        assert data["config_state"]["is_configured"] is True
        assert data["config_state"]["auto_sync"] is False
        assert data["config_state"]["sync_interval"] == 5
        assert data["config_state"]["blogs_full_backup"] is True

    @patch("backend.api.diagnostics.get_logs_dir")
    @patch("backend.api.diagnostics.get_token_manager")
    @patch("backend.api.diagnostics.get_settings_path")
    def test_diagnostics_system_info(self, mock_settings, mock_tm, mock_logs, tmp_path):
        """System info fields are populated."""
        mock_settings.return_value = tmp_path / "nonexistent.json"
        mock_tm.return_value = MagicMock(load_session=MagicMock(return_value=None))
        mock_logs.return_value = tmp_path / "logs"
        response = client.get("/api/diagnostics")
        data = response.json()
        sys_info = data["system"]
        assert sys_info["os"] in ("Linux", "Windows", "Darwin")
        assert isinstance(sys_info["python_version"], str)
        assert isinstance(sys_info["app_version"], str)

    @patch("backend.api.diagnostics.get_logs_dir")
    @patch("backend.api.diagnostics.get_token_manager")
    @patch("backend.api.diagnostics.get_settings_path")
    def test_diagnostics_with_auth_token(
        self, mock_settings, mock_tm, mock_logs, tmp_path
    ):
        """Auth status shows token info when session exists."""
        mock_settings.return_value = tmp_path / "nonexistent.json"
        mock_tm_inst = MagicMock()
        mock_tm_inst.load_session.return_value = {"access_token": "fake_jwt"}
        mock_tm.return_value = mock_tm_inst
        mock_logs.return_value = tmp_path / "logs"
        with patch(
            "backend.api.diagnostics.get_jwt_remaining_seconds", return_value=3600
        ):
            response = client.get("/api/diagnostics")
        data = response.json()
        assert data["auth_status"]["has_token"] is True
        assert "1h" in data["auth_status"]["token_expires_in"]

    @patch("backend.api.diagnostics.get_logs_dir")
    @patch("backend.api.diagnostics.get_token_manager")
    @patch("backend.api.diagnostics.get_settings_path")
    def test_diagnostics_logs_from_debug(
        self, mock_settings, mock_tm, mock_logs, tmp_path
    ):
        """Reads log lines from debug.log."""
        log_dir = tmp_path / "logs"
        log_dir.mkdir()
        debug_log = log_dir / "debug.log"
        # Timestamps as in a real log: an entry begins at one.
        lines = [f"{STAMP} [INFO] line {i}\n" for i in range(60)]
        lines.append(f"{STAMP} [ERROR] something failed\n")
        debug_log.write_text("".join(lines), encoding="utf-8")

        mock_settings.return_value = tmp_path / "nonexistent.json"
        mock_tm.return_value = MagicMock(load_session=MagicMock(return_value=None))
        mock_logs.return_value = log_dir

        response = client.get("/api/diagnostics")
        data = response.json()
        # recent should have last 50 lines
        assert len(data["logs"]["recent"]) <= 50
        # errors should be extracted
        assert any("failed" in e for e in data["logs"]["errors"])

    @patch("backend.api.diagnostics.get_logs_dir")
    @patch("backend.api.diagnostics.get_token_manager")
    @patch("backend.api.diagnostics.get_settings_path")
    def test_diagnostics_logs_from_error_log(
        self, mock_settings, mock_tm, mock_logs, tmp_path
    ):
        """Prefers error.log for error/warning extraction."""
        log_dir = tmp_path / "logs"
        log_dir.mkdir()
        debug_log = log_dir / "debug.log"
        debug_log.write_text("[INFO] ok\n", encoding="utf-8")
        error_log = log_dir / "error.log"
        error_log.write_text(
            # Timestamps as in a real log: an entry begins at one.
            f"{STAMP} [ERROR] from error.log\n{STAMP} [WARNING] warn msg\n",
            encoding="utf-8",
        )

        mock_settings.return_value = tmp_path / "nonexistent.json"
        mock_tm.return_value = MagicMock(load_session=MagicMock(return_value=None))
        mock_logs.return_value = log_dir

        response = client.get("/api/diagnostics")
        data = response.json()
        assert any("from error.log" in e for e in data["logs"]["errors"])
        assert any("warn msg" in w for w in data["logs"]["warnings"])

    @patch("backend.api.diagnostics.get_logs_dir")
    @patch("backend.api.diagnostics.get_token_manager")
    @patch("backend.api.diagnostics.get_settings_path")
    def test_diagnostics_show_what_sync_saved_for_a_service(
        self, mock_settings, mock_tm, mock_logs, tmp_path
    ):
        """The member count and the last sync are read from the metadata file.

        The file is what a sync that left nothing out saves
        (``SyncService.save_metadata``): member rows, room states, ``last_sync``.
        """

        def member_row(group_id, member_id):
            return {
                "group_id": group_id,
                "group_name": "架空 はな",
                "group_thumbnail": None,
                "member_id": member_id,
                "member_name": "架空 はな",
                "last_message_id": 3,
                "thumbnail": None,
                "portrait": None,
                "last_sync_ts": "2025-06-01T11:59:00Z",
            }

        last_sync = "2025-06-01T12:00:05.123456+00:00"
        synced = {
            "groups": {
                "1_10": member_row(1, 10),
                "2_20": member_row(2, 20),
                "2_21": member_row(2, 21),
            },
            "last_sync": last_sync,
            "server_groups": {
                "1": {"state": "open", "is_active": True, "unread_count": 0},
                "2": {"state": "open", "is_active": True, "unread_count": 0},
            },
        }
        output_dir = tmp_path / "output"
        svc_dir = output_dir / "日向坂46"
        svc_dir.mkdir(parents=True)
        (svc_dir / "sync_metadata.json").write_text(
            json.dumps(synced, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        settings_path = tmp_path / "settings.json"
        settings_path.write_text(
            json.dumps({"is_configured": True, "output_dir": str(output_dir)}),
            encoding="utf-8",
        )
        mock_settings.return_value = settings_path
        mock_tm.return_value = MagicMock(load_session=MagicMock(return_value=None))
        mock_logs.return_value = tmp_path / "logs"

        response = client.get("/api/diagnostics")
        (service,) = response.json()["sync_state"]["services"]
        assert service["member_count"] == 3  # the member rows, not the two rooms
        # The panel shows the time of the sync in this machine's local time.
        local = datetime.fromisoformat(last_sync).astimezone()
        assert service["last_sync"] == local.strftime("%Y-%m-%d %H:%M:%S")


class TestFormatDuration:
    """Tests for the _format_duration helper."""

    def test_expired(self):
        from backend.api.diagnostics import _format_duration

        assert _format_duration(-1) == "expired"

    def test_seconds(self):
        from backend.api.diagnostics import _format_duration

        assert _format_duration(45) == "45s"

    def test_minutes(self):
        from backend.api.diagnostics import _format_duration

        assert _format_duration(125) == "2m 5s"

    def test_hours(self):
        from backend.api.diagnostics import _format_duration

        assert _format_duration(7320) == "2h 2m"


class TestDiagnosticsScrubbing:
    """SEC-5 — diagnostics must scrub secrets from returned log tails."""

    @patch("backend.api.diagnostics.get_logs_dir")
    @patch("backend.api.diagnostics.get_token_manager")
    @patch("backend.api.diagnostics.get_settings_path")
    def test_diagnostics_scrubs_secrets_from_logs(
        self, mock_settings, mock_tm, mock_logs, tmp_path
    ):
        jwt = (
            "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ."
            "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c"
        )
        log_dir = tmp_path / "logs"
        log_dir.mkdir()
        (log_dir / "debug.log").write_text(
            # A timestamp as in a real log: without one the line is not shown at all.
            f"{STAMP} [INFO] refreshed access token={jwt} done\n",
            encoding="utf-8",
        )
        mock_settings.return_value = tmp_path / "nonexistent.json"
        mock_tm.return_value = MagicMock(load_session=MagicMock(return_value=None))
        mock_logs.return_value = log_dir

        response = client.get("/api/diagnostics")
        assert response.status_code == 200
        body = response.text
        assert jwt not in body
        assert "[REDACTED_SECRET]" in body


def test_diagnostics_errors_are_codes_never_paths(tmp_path, monkeypatch):
    """Review M8: /api/diagnostics needs no login, so an error must not echo a
    path (an OSError's text carries the settings or log path)."""
    secret = str(tmp_path / "ひなた" / "settings.json")

    def unreadable(path):
        raise PermissionError(13, "denied", secret)

    monkeypatch.setattr(diagnostics, "read_settings_file", unreadable)

    class BrokenDir:
        def exists(self):
            raise OSError(5, "io", secret)

    monkeypatch.setattr(diagnostics, "get_logs_dir", lambda: BrokenDir())
    with capture_logs() as logs:
        resp = diagnostics._collect_diagnostics()
    assert resp.config_state["error"] == "settings_unreadable"
    assert resp.logs.recent == ["logs_unreadable"]
    dumped = resp.model_dump_json() + repr(logs)
    assert secret not in dumped and "ひなた" not in dumped
    events = {e["event"]: e for e in logs}
    assert events["diagnostics_config_read_failed"]["error_type"] == "PermissionError"
    assert events["diagnostics_logs_read_failed"]["error_type"] == "OSError"


# --- facts, whole entries and the crash log --------------------------------------------


@pytest.fixture
def log_dir(tmp_path, monkeypatch):
    """The log folder of a data folder of this test's own, for the user ``tester``."""
    data_dir = tmp_path / "appdata"
    logs = data_dir / "logs"
    logs.mkdir(parents=True)
    monkeypatch.setenv("SAKADESK_DATA_DIR", str(data_dir))
    monkeypatch.setattr(memory_index, "_db_path", tmp_path / "memories_index.db")
    for module in (diagnostics, report):
        monkeypatch.setattr(module, "_get_username", lambda: "tester")
    monkeypatch.setattr(
        diagnostics,
        "get_token_manager",
        lambda: MagicMock(load_session=MagicMock(return_value=None)),
    )
    return logs


TRACEBACK = (
    "Traceback (most recent call last):\n"
    '  File "C:\\Users\\tester\\AppData\\x.py", line 3, in run\n'
    "    save()\n"
    "OSError: [WinError 112] 花子 🌻\n"
)
SHOWN_TRACEBACK = (
    "Traceback (most recent call last):\n"
    '  File "/[REDACTED]\\AppData\\x.py", line 3, in run\n'
    "    save()\n"
    "OSError: [WinError 112] [text withheld]"
)


def test_diagnostics_hold_machine_and_sync_facts(log_dir):
    body = client.get("/api/diagnostics").json()
    assert set(body["machine"]) == {
        "app_version",
        "sdk_version",
        "os",
        "os_build",
        "locale",
        "ram_gb",
        "cpu_count",
        "frozen",
        "webview2_version",
        "scale_percent",
    }
    assert body["machine"]["app_version"] == body["system"]["app_version"]
    assert set(body["sync"]) == {"first_sync", "queue", "services", "free_gb"}
    assert set(body["sync"]["queue"]) == {"running", "waiting"}
    assert body["withheld"] is None


def test_facts_that_cannot_be_gathered_do_not_cost_the_rest(log_dir, monkeypatch):
    async def broken():
        raise RuntimeError("C:\\Users\\tester")

    monkeypatch.setattr(diagnostics.diagnostics_facts, "sync_facts", broken)
    with capture_logs() as logs:
        response = client.get("/api/diagnostics")
    assert response.status_code == 200
    assert response.json()["sync"] == {}
    assert response.json()["machine"]["app_version"]
    (entry,) = [e for e in logs if e["event"] == "diagnostics_facts_failed"]
    assert entry == {
        "event": "diagnostics_facts_failed",
        "log_level": "warning",
        "error_type": "RuntimeError",
    }


def test_sync_facts_that_never_come_do_not_hold_the_answer(log_dir, monkeypatch):
    async def never():
        await asyncio.Event().wait()

    monkeypatch.setattr(diagnostics.diagnostics_facts, "sync_facts", never)
    monkeypatch.setattr(diagnostics.diagnostics_facts, "GATHER_TIMEOUT_S", 0.05)
    with capture_logs() as logs:
        response = client.get("/api/diagnostics")
    assert response.status_code == 200
    assert response.json()["sync"] == {}
    assert response.json()["machine"]["app_version"]
    (entry,) = [e for e in logs if e["event"] == "diagnostics_fact_unreadable"]
    assert entry == {
        "event": "diagnostics_fact_unreadable",
        "log_level": "warning",
        "fact": "sync",
        "error_type": "TimeoutError",
    }


def test_an_error_keeps_its_traceback(log_dir):
    (log_dir / "error.log").write_text(
        f"{STAMP} [error    ] sync_failed [backend.x] code=7\n{TRACEBACK}"
        f"{STAMP} [warning  ] retry [backend.x]\n",
        encoding="utf-8",
    )
    logs = client.get("/api/diagnostics").json()["logs"]
    assert logs["errors"] == [
        f"{STAMP} [error    ] sync_failed [backend.x] code=7\n{SHOWN_TRACEBACK}"
    ]
    assert logs["warnings"] == [f"{STAMP} [warning  ] retry [backend.x]"]


def test_the_recent_lines_hold_no_exception_text(log_dir):
    """Also when the 50 lines begin inside the text of an exception."""
    text = "".join(f"花子 {i}\n" for i in range(60))
    (log_dir / "debug.log").write_text(
        f"{STAMP} [error    ] failed [backend.x]\n{TRACEBACK}{text}", encoding="utf-8"
    )
    recent = client.get("/api/diagnostics").json()["logs"]["recent"]
    assert recent == [
        f"{STAMP} [error    ] failed [backend.x]",
        *SHOWN_TRACEBACK.split("\n"),
    ]


def test_log_lines_in_an_unknown_format_are_not_shown(log_dir):
    """In a JSON line the text of an exception cannot be told from the rest."""
    lines = [
        json.dumps(
            {"timestamp": STAMP, "level": "error", "exception": "ValueError: 花子 🌻"},
            ensure_ascii=False,
        )
        for _ in range(3)
    ]
    (log_dir / "debug.log").write_text("\n".join(lines) + "\n", encoding="utf-8")
    with capture_logs() as logs:
        body = client.get("/api/diagnostics").json()
    assert body["logs"] == {"recent": [], "errors": [], "warnings": []}
    assert body["withheld"] is None
    assert "花子" not in json.dumps(body, ensure_ascii=False)
    (entry,) = [e for e in logs if e["event"] == "log_excerpt_unexpected_format"]
    assert entry == {
        "event": "log_excerpt_unexpected_format",
        "source": "debug",
        "log_level": "warning",
    }


def test_many_warnings_do_not_push_out_the_errors(log_dir):
    (log_dir / "error.log").write_text(
        "".join(
            f"{STAMP} [{level}] n={i}\n"
            for level in ("critical", "error", "warning")
            for i in range(60)
        ),
        encoding="utf-8",
    )
    logs = client.get("/api/diagnostics").json()["logs"]
    assert logs["errors"] == [f"{STAMP} [error] n={i}" for i in range(10, 60)]
    assert logs["warnings"] == [f"{STAMP} [warning] n={i}" for i in range(10, 60)]


def test_a_critical_entry_is_among_the_errors(log_dir):
    line = f"{STAMP} [critical ] stopped [backend.x]"
    (log_dir / "error.log").write_text(f"{line}\n", encoding="utf-8")
    assert client.get("/api/diagnostics").json()["logs"]["errors"] == [line]


def test_the_crash_tail_is_scrubbed(log_dir):
    (log_dir / "crash.log").write_text(
        f"[{STAMP}] Error: 花子 🌻\n{TRACEBACK}", encoding="utf-8"
    )
    crash = client.get("/api/diagnostics").json()["crash"]
    assert "tester" not in crash
    assert crash == f"[{STAMP}] Error: [text withheld]\n{SHOWN_TRACEBACK}"


def _write_every_log(log_dir):
    line = f"{STAMP} [error    ] failed name=花子\n"
    for name in ("debug.log", "error.log"):
        (log_dir / name).write_text(line, encoding="utf-8")
    (log_dir / "crash.log").write_text(TRACEBACK, encoding="utf-8")


def _assert_withheld(cause):
    with capture_logs() as logs:
        body = client.get("/api/diagnostics").json()
    assert body["logs"] == {"recent": [], "errors": [], "warnings": []}
    assert body["crash"] == ""
    assert body["withheld"] == cause
    assert body["machine"]["app_version"]
    (entry,) = [e for e in logs if e["event"] == "diagnostics_logs_withheld"]
    assert (entry["reason"], entry["log_level"]) == (cause, "warning")
    return body


def test_logs_are_withheld_when_they_cannot_be_scrubbed(log_dir, monkeypatch):
    _write_every_log(log_dir)
    for module in (diagnostics, report):
        monkeypatch.setattr(module, "_get_nicknames", lambda: None)
    monkeypatch.setattr(
        diagnostics, "get_app_data_dir", lambda: "C:\\Users\\tester\\AppData"
    )
    body = _assert_withheld("nicknames_unavailable")
    # The fields outside the logs are still shown, and still scrubbed.
    assert body["system"]["app_data_dir"] == "/[REDACTED]\\AppData"


def test_one_line_that_cannot_be_scrubbed_withholds_all(log_dir, monkeypatch):
    _write_every_log(log_dir)

    def scrub(line):
        if line.startswith("Traceback"):  # only in crash.log, which is read last
            raise report.RedactionUnavailable("scrub_failed")
        return line

    monkeypatch.setattr(diagnostics, "attachment_scrubber", lambda: scrub)
    _assert_withheld("scrub_failed")
