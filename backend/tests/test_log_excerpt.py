"""Log text for a report is read from the end of each file, in whole entries and
lines, and every line goes through the scrubber."""

from __future__ import annotations

import traceback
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


def test_recent_lines_need_one_line_that_begins_like_an_entry(tmp_path):
    path = _write(tmp_path / "debug.log", "rest of an entry", _line(1, "info", "ok"))
    with capture_logs() as logs:
        assert log_excerpt.read_recent(path) == log_excerpt.read_lines(path)
        _write(path, '{"event": "ok"}')
        assert log_excerpt.read_recent(path) == []
        path.write_text("", encoding="utf-8")  # nothing logged yet: no odd format
        assert log_excerpt.read_recent(path) == []
    assert logs == [
        {
            "event": "log_excerpt_unexpected_format",
            "source": "debug",
            "log_level": "warning",
        }
    ]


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


def test_a_crash_line_over_the_limit_gives_a_marker_and_a_breadcrumb(tmp_path):
    _write(tmp_path / "crash.log", "x" * 200)
    with capture_logs() as logs:
        assert log_excerpt.crash_tail(tmp_path, _as_is, max_chars=100) == (
            "[crash entry too long to include]"
        )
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


# --- The text of exceptions ---

HEADER = "[2027-01-02T06:19:07+00:00] Error:"
TRACE = "Traceback (most recent call last):"
FRAMES = ('  File "x.py", line 3, in run', "    open(path)", "    ~~~~^^^^^^")
SECRET = "こんにちは秘密"
DURING = "During handling of the above exception, another exception occurred:"


def test_the_text_of_a_crash_is_withheld(tmp_path):
    _write(
        tmp_path / "crash.log",
        f"{HEADER} {SECRET} [WinError 32] x",
        f"{SECRET} on a second line",
        "",
        TRACE,
        *FRAMES,
        f"ValueError: {SECRET} [WinError 32] x",
        "",
        f"  {SECRET} indented",
        "",
        "Windows fatal exception: access violation",
    )
    with capture_logs() as logs:
        tail = log_excerpt.crash_tail(tmp_path, _as_is)
    assert tail.split("\n") == [
        f"{HEADER} [WinError 32] [text withheld]",
        "",
        TRACE,
        *FRAMES,
        "ValueError: [WinError 32] [text withheld]",
        "",
        "Windows fatal exception: access violation",
    ]
    assert logs == [
        {
            "event": "log_excerpt_text_withheld",
            "source": "crash.log",
            "count": 2,
            "log_level": "info",
        }
    ]


def test_the_text_of_a_traceback_in_an_entry_is_withheld(tmp_path):
    first = _line(1, "error", "failed")
    _write(
        tmp_path / "error.log",
        first,
        TRACE,
        *FRAMES,
        f"pkg.errors.Odd.<locals>.Lost: {SECRET}",
        SECRET,
        "",
        DURING,
        "",
        TRACE,
        *FRAMES,
        f"PermissionError: [Errno 13] {SECRET}",
    )
    (entry,) = log_excerpt.error_entries(tmp_path, _as_is)
    assert entry.split("\n") == [
        first,
        TRACE,
        *FRAMES,
        "pkg.errors.Odd.<locals>.Lost: [text withheld]",
        "",
        DURING,
        "",
        TRACE,
        *FRAMES,
        "PermissionError: [Errno 13] [text withheld]",
    ]


def test_the_first_line_of_an_entry_is_kept_as_it_was_logged(tmp_path):
    """Also an error's text in a field of it: the caller's log line decides that."""
    first = f"{_line(1, 'error', 'failed')} error='boom text'"
    _write(tmp_path / "error.log", first, TRACE, *FRAMES, "ValueError: boom text")
    (entry,) = log_excerpt.error_entries(tmp_path, _as_is)
    assert entry.split("\n") == [first, TRACE, *FRAMES, "ValueError: [text withheld]"]


def test_an_exception_without_text_stays_as_it_is(tmp_path):
    lines = [_line(1, "error", "failed"), TRACE, *FRAMES, "asyncio.CancelledError"]
    _write(tmp_path / "error.log", *lines)
    with capture_logs() as logs:
        assert log_excerpt.error_entries(tmp_path, _as_is) == ["\n".join(lines)]
    assert logs == []


@pytest.mark.parametrize("last", [f"ValueError: {SECRET}", f"ValueError: \n{SECRET}"])
def test_an_exception_without_a_traceback_is_withheld(tmp_path, last):
    first = _line(1, "error", "failed")
    _write(tmp_path / "error.log", first, last)
    (entry,) = log_excerpt.error_entries(tmp_path, _as_is)
    assert entry == f"{first}\nValueError: [text withheld]"


def test_the_end_of_a_traceback_in_another_form_is_withheld_whole(tmp_path):
    first = _line(1, "error", "failed")
    _write(tmp_path / "error.log", first, TRACE, *FRAMES, f"{SECRET}: x")
    (entry,) = log_excerpt.error_entries(tmp_path, _as_is)
    assert entry.split("\n") == [first, TRACE, *FRAMES, "[text withheld]"]


def test_the_text_inside_an_exception_group_is_withheld(tmp_path):
    first = _line(1, "error", "failed")
    try:
        raise ExceptionGroup(SECRET, [ValueError(SECRET), OSError(5, SECRET)])
    except ExceptionGroup as e:
        trace = "".join(traceback.format_exception(e)).rstrip("\n")
    assert trace.count(SECRET) == 3
    _write(tmp_path / "error.log", first, trace)
    (entry,) = log_excerpt.error_entries(tmp_path, _as_is)
    assert SECRET not in entry
    assert "  | ExceptionGroup: [text withheld]\n" in entry
    assert "    | ValueError: [text withheld]\n" in entry
    assert "    | OSError: [Errno 5] [text withheld]\n" in entry
    assert 'File "' in entry


def test_a_crash_file_cut_inside_an_exception_text_does_not_show_it(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(log_excerpt, "_MAX_BYTES", 500)
    _write(
        tmp_path / "crash.log",
        f"{HEADER} x",
        *[SECRET] * 40,
        "",
        TRACE,
        *FRAMES,
        "KeyError",
    )
    tail = log_excerpt.crash_tail(tmp_path, _as_is)
    assert tail.split("\n") == ["", TRACE, *FRAMES, "KeyError"]


def test_a_faulthandler_dump_keeps_every_line(tmp_path):
    lines = [
        "Fatal Python error: Segmentation fault",
        "",
        "Current thread 0x00001a2c (most recent call first):",
        '  File "x.py", line 3 in run',
        "  <no Python frame>",
        "",
        "Extension modules: _cffi_backend, PIL._imaging (total: 2)",
    ]
    _write(tmp_path / "crash.log", *lines)
    assert log_excerpt.crash_tail(tmp_path, _as_is) == "\n".join(lines)


# --- All of it ---


def test_every_line_of_every_source_goes_through_the_scrubber(tmp_path):
    _write(
        tmp_path / "error.log",
        _line(1, "error", "failed SECRET"),
        "Traceback (most recent call last):",
        '  File "SECRET.py", line 3, in run',
        "ValueError: no",
    )
    _write(tmp_path / "report_trail.log", '{"event": "SECRET"}', '{"v": "SECRET"}')
    _write(
        tmp_path / "crash.log",
        "Thread 0x01 (most recent call first):",
        '  File "SECRET.py", line 3 in run',
    )

    with capture_logs() as logs:
        excerpt = log_excerpt.build_excerpt(
            tmp_path, lambda s: s.replace("SECRET", "x")
        )

    assert '\n  File "x.py", line 3, in run\n' in excerpt.errors[0]
    assert excerpt.trail == ['{"event": "x"}', '{"v": "x"}']
    assert excerpt.crash.endswith('\n  File "x.py", line 3 in run')
    assert "SECRET" not in "\n".join([*excerpt.errors, *excerpt.trail, excerpt.crash])
    assert logs == [
        {
            "event": "log_excerpt_text_withheld",
            "source": "error.log",
            "count": 1,
            "log_level": "info",
        },
        {
            "event": "log_excerpt_built",
            "error_entries": 1,
            "trail_lines": 2,
            "crash_chars": len(excerpt.crash),
            "log_level": "info",
        },
    ]


def test_an_empty_log_folder_gives_an_empty_excerpt(tmp_path):
    excerpt = log_excerpt.build_excerpt(tmp_path, _as_is)
    assert excerpt == log_excerpt.Excerpt(errors=[], trail=[], crash="")
