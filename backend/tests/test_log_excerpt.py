"""Log text for a report is read from the end of each file, in whole entries and
lines, and every line goes through the scrubber."""

from __future__ import annotations

from pathlib import Path

import pytest
from structlog.testing import capture_logs

from backend.services import log_excerpt


def _as_is(line: str) -> str:
    return line


def _line(second: int, level: str, event: str) -> str:
    """A line as the console renderer writes it."""
    stamp = f"2027-01-02T06:19:{second:02d}.320541Z"
    return f"{stamp} [{level:<9}] {event:<30} [backend.x] count=1"


def _write(path: Path, *lines: str) -> Path:
    path.write_text("".join(f"{line}\n" for line in lines), encoding="utf-8")
    return path


def _unreadable(logs: list) -> list[dict]:
    return [e for e in logs if e["event"] == "log_excerpt_unreadable"]


TRACEBACK = (
    "Traceback (most recent call last):",
    '  File "x.py", line 3, in run',
    "ValueError: 読めません😢",
)


# --- Entries ---


def test_an_entry_keeps_its_traceback_lines(tmp_path):
    warning, error = _line(1, "warning", "slow"), _line(2, "error", "failed")
    path = _write(tmp_path / "error.log", warning, error, *TRACEBACK)
    assert log_excerpt.read_entries(path) == [warning, "\n".join([error, *TRACEBACK])]


def test_windows_line_ends_are_not_part_of_an_entry(tmp_path):
    first, second = _line(1, "warning", "slow"), _line(2, "error", "failed")
    path = tmp_path / "error.log"
    path.write_bytes(f"{first}\r\n{second}\r\n  more\r\n".encode("utf-8"))
    assert log_excerpt.read_entries(path) == [first, f"{second}\n  more"]


def test_a_long_file_is_read_from_its_end_without_the_cut_entry(tmp_path):
    cut = [_line(1, "error", "cut"), *TRACEBACK]
    last = _line(2, "error", "last")
    path = _write(tmp_path / "error.log", *cut, last)
    # The last entry, and the end of the traceback before it.
    size = len(f"{last}\n".encode("utf-8")) + 50
    assert log_excerpt.read_entries(path, max_bytes=size) == [last]


def test_only_warnings_and_errors_are_kept_newest_last(tmp_path):
    lines = [
        _line(1, "warning", "first"),
        _line(2, "info", "left_out [error]"),
        _line(3, "error", "second"),
        _line(4, "debug", "left_out"),
        _line(5, "warning", "third"),
    ]
    _write(tmp_path / "error.log", *lines)
    kept = [lines[0], lines[2], lines[4]]
    assert log_excerpt.error_entries(tmp_path, _as_is) == kept
    assert log_excerpt.error_entries(tmp_path, _as_is, limit=2) == kept[1:]


def test_errors_come_from_the_debug_log_only_without_an_error_log(tmp_path):
    debug = _line(1, "error", "from_debug")
    _write(tmp_path / "debug.log", _line(0, "info", "left_out"), debug)
    assert log_excerpt.error_entries(tmp_path, _as_is) == [debug]

    error = _line(2, "error", "from_error")
    _write(tmp_path / "error.log", error)
    assert log_excerpt.error_entries(tmp_path, _as_is) == [error]


def test_a_missing_or_locked_file_reads_as_nothing(tmp_path, monkeypatch):
    path = tmp_path / "error.log"
    with capture_logs() as logs:
        assert log_excerpt.read_entries(path) == []
    assert _unreadable(logs) == [
        {
            "event": "log_excerpt_unreadable",
            "source": "error.log",
            "error_type": "FileNotFoundError",
            "log_level": "info",
        }
    ]

    _write(path, _line(1, "error", "failed"))

    def locked(self, *args, **kwargs):
        raise PermissionError(13, "Permission denied", str(self))

    with monkeypatch.context() as patched, capture_logs() as logs:
        patched.setattr(Path, "open", locked)
        assert log_excerpt.read_entries(path) == []
    assert _unreadable(logs) == [
        {
            "event": "log_excerpt_unreadable",
            "source": "error.log",
            "error_type": "PermissionError",
            "log_level": "warning",
        }
    ]


def test_bytes_that_are_not_utf8_do_not_raise(tmp_path):
    path = tmp_path / "error.log"
    path.write_bytes(_line(1, "error", "failed").encode("utf-8") + b" \xff\x81\n")
    (entry,) = log_excerpt.read_entries(path)
    assert entry.endswith(" \ufffd\ufffd")


# --- The trail ---


def test_the_trail_keeps_its_newest_lines(tmp_path):
    lines = [f'{{"event": "step_{i}"}}' for i in range(5)]
    _write(tmp_path / "report_trail.log", *lines)
    assert log_excerpt.trail_lines(tmp_path, _as_is) == lines
    assert log_excerpt.trail_lines(tmp_path, _as_is, limit=2) == lines[-2:]


# --- The crash file ---


def test_the_crash_tail_keeps_whole_lines(tmp_path):
    lines = [f"  line {i:03d} " + "x" * 88 for i in range(400)]
    path = _write(tmp_path / "crash.log", *lines)
    assert path.stat().st_size >= 40_000

    tail = log_excerpt.crash_tail(tmp_path, _as_is, max_chars=1000)

    assert len(tail) <= 1000
    kept = tail.split("\n")
    assert kept == lines[-len(kept) :]
    assert len(tail) + 1 + len(lines[0]) > 1000  # one more line would not fit


def test_a_crash_line_over_the_limit_is_left_out_with_a_breadcrumb(tmp_path):
    _write(tmp_path / "crash.log", "x" * 200)
    with capture_logs() as logs:
        assert log_excerpt.crash_tail(tmp_path, _as_is, max_chars=100) == ""
    assert logs == [
        {
            "event": "log_excerpt_crash_too_long",
            "source": "crash.log",
            "max_chars": 100,
            "log_level": "warning",
        }
    ]


def test_a_faulthandler_dump_is_read_as_plain_lines(tmp_path):
    _write(
        tmp_path / "crash.log",
        "Fatal Python error: Segmentation fault",
        "",
        "Thread 0x00001a2c (most recent call first):",
        '  File "C:\\Users\\tester\\AppData\\x.py", line 3 in run',
    )
    tail = log_excerpt.crash_tail(tmp_path, lambda s: s.replace("tester", "-"))
    assert tail == (
        "Fatal Python error: Segmentation fault\n"
        "\n"
        "Thread 0x00001a2c (most recent call first):\n"
        '  File "C:\\Users\\-\\AppData\\x.py", line 3 in run'
    )


@pytest.mark.parametrize("current", [None, "", "\n\n"])
def test_the_older_crash_file_is_used_when_the_current_one_is_empty(tmp_path, current):
    if current is not None:
        (tmp_path / "crash.log").write_text(current, encoding="utf-8")
    assert log_excerpt.crash_tail(tmp_path, _as_is) == ""

    _write(tmp_path / "crash.log.1", "older crash")
    assert log_excerpt.crash_tail(tmp_path, _as_is) == "older crash"

    _write(tmp_path / "crash.log", "newer crash")
    assert log_excerpt.crash_tail(tmp_path, _as_is) == "newer crash"


# --- All of it ---


def test_every_line_of_every_source_goes_through_the_scrubber(tmp_path):
    _write(
        tmp_path / "error.log",
        _line(1, "error", "failed SECRET"),
        "Traceback (most recent call last):",
        "ValueError: SECRET",
    )
    _write(tmp_path / "report_trail.log", '{"event": "SECRET"}', '{"v": "SECRET"}')
    _write(tmp_path / "crash.log", "Error: SECRET", "", "  in SECRET")

    with capture_logs() as logs:
        excerpt = log_excerpt.build_excerpt(
            tmp_path, lambda s: s.replace("SECRET", "x")
        )

    assert excerpt.errors[0].endswith("\nValueError: x")
    assert excerpt.trail == ['{"event": "x"}', '{"v": "x"}']
    assert excerpt.crash == "Error: x\n\n  in x"
    assert "SECRET" not in "\n".join([*excerpt.errors, *excerpt.trail, excerpt.crash])
    assert logs == [
        {
            "event": "log_excerpt_built",
            "error_entries": 1,
            "trail_lines": 2,
            "crash_chars": len(excerpt.crash),
            "log_level": "info",
        }
    ]


def test_an_empty_log_folder_gives_an_empty_excerpt(tmp_path):
    excerpt = log_excerpt.build_excerpt(tmp_path, _as_is)
    assert excerpt == log_excerpt.Excerpt(errors=[], trail=[], crash="")
