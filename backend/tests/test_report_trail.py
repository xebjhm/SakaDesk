"""The trail holds allow-listed values only, stays small and never gets in the way."""

from __future__ import annotations

import json
import logging
import threading
from datetime import datetime, timezone
from pathlib import Path

import pytest
import structlog
import time_machine

from backend import main as backend_main
from backend.services import report_trail
from backend.services.report_trail import TrailHandler

LOGGER = "backend.tests.trail_probe"
T0 = datetime(2026, 12, 30, 3, 0, tzinfo=timezone.utc)
NICK = "そらまめ🌻"


@pytest.fixture
def attach():
    """Attach handlers to named loggers; all are taken off again after the test."""
    attached: list[tuple[logging.Logger, logging.Handler]] = []

    def _attach(handler: logging.Handler, name: str = LOGGER) -> logging.Handler:
        target = logging.getLogger(name)
        target.addHandler(handler)
        attached.append((target, handler))
        return handler

    yield _attach
    for target, handler in attached:
        target.removeHandler(handler)
        handler.close()


@pytest.fixture
def trail(tmp_path, attach) -> TrailHandler:
    return attach(TrailHandler(tmp_path / "report_trail.log"))


# Through the app's own structlog set-up, like every module's logger.
log = structlog.get_logger(LOGGER)


def _lines(handler: TrailHandler) -> list[dict]:
    handler.flush()
    text = handler.path.read_text(encoding="utf-8")
    assert text.endswith("\n")
    return [json.loads(line) for line in text.splitlines()]


class _Collect(logging.Handler):
    """Keeps the records of the normal log."""

    def __init__(self) -> None:
        super().__init__()
        self.events: list[tuple[str, str]] = []

    def emit(self, record: logging.LogRecord) -> None:
        message = record.msg
        assert isinstance(message, dict)
        self.events.append((message["event"], message["error_type"]))


class _Seen(logging.Handler):
    """Notes the level of every record, whatever it is."""

    def __init__(self) -> None:
        super().__init__()
        self.levels: list[str] = []

    def emit(self, record: logging.LogRecord) -> None:
        self.levels.append(record.levelname)


# --- What a line holds ---


def test_a_line_has_time_level_logger_event_and_safe_fields(trail):
    with time_machine.travel(T0, tick=False):
        log.warning("sync_finished", service="hinatazaka46", count=3, ok=True)

    assert _lines(trail) == [
        {
            "time": "2026-12-30T03:00:00.000+00:00",
            "level": "warning",
            "logger": LOGGER,
            "event": "sync_finished",
            "fields": {"service": "hinatazaka46", "count": 3, "ok": True},
        }
    ]


@pytest.mark.parametrize(
    ("value", "kept"),
    [
        (False, False),
        (-34, -34),
        ("http_403", "http_403"),
        ("0.5.3", "0.5.3"),
        ("a" * 40, "a" * 40),
        ("a" * 41, "<str:41>"),
        ("", "<str:0>"),
        ("C:\\Users\\Hanako\\a.m4a", "<str:21>"),
        ("/home/hanako", "<str:12>"),
        ("Hanako Yamada", "<str:13>"),
        (NICK, "<str:5>"),
        ("ｈａｎａ", "<str:4>"),
        ("ok\n", "<str:3>"),
        # Token-like, though short enough and without a forbidden character.
        ("ab12" * 8, "<str:32>"),
        ("ghp4abcdEFGH1234ijkl", "<str:20>"),
        ("550e8400-e29b-41d4-a716-446655440000", "<str:36>"),
        ({"name": NICK, "nested": {"path": "/x"}}, "<dict:2>"),
        (["hanako", "taro"], "<list:2>"),
        (("hanako",), "<tuple:1>"),
        (ValueError("hanako"), "<ValueError>"),
        (Path("/home/hanako"), f"<{type(Path()).__name__}>"),
        (None, "<NoneType>"),
        (1.5, "<float>"),
        (2**70, "<int>"),
    ],
)
def test_a_value_is_kept_only_when_the_allow_list_says_so(trail, value, kept):
    log.info("value_checked", detail=value)
    (line,) = _lines(trail)
    assert line["fields"] == {"detail": kept}
    assert type(line["fields"]["detail"]) is type(kept)


@pytest.mark.parametrize("name", [LOGGER, "pysaka.client"])
def test_debug_events_leave_no_line(tmp_path, attach, name):
    """Events of the app and of the SDK, on loggers that do let DEBUG through."""
    handler = attach(TrailHandler(tmp_path / "t.log"), name)
    normal_log = _Seen()
    attach(normal_log, name)
    probe = structlog.get_logger(name)
    for level in ("debug", "info", "warning", "error"):
        getattr(probe, level)("level_checked")

    assert normal_log.levels == ["DEBUG", "INFO", "WARNING", "ERROR"]
    assert [line["level"] for line in _lines(handler)] == ["info", "warning", "error"]


def test_keys_that_name_a_path_a_person_or_an_id_are_dropped(trail):
    keys = [
        *("path", "file", "dir", "folder", "name", "nickname", "user", "url"),
        *("member_id", "group_id", "message_id", "blog_id", "last_read_id"),
        *("cache_path", "display_name", "image_url", "member_dir", "member_ids"),
        *("Path", "FILE", "Member_ID", "memberId", "userID", "displayName", "URL"),
        *("blog-id", "message.id", "member", "id", "person"),
        *("user says", NICK, "x" * 41),
    ]
    log.info("keys_checked", kept=7, **{key: "hanako" for key in keys})

    (line,) = _lines(trail)
    assert line["fields"] == {"kept": 7}


def test_an_event_has_a_bounded_number_of_fields(trail):
    log.info("many_fields", **{f"k{n}": n for n in range(200)})
    (line,) = _lines(trail)
    assert len(line["fields"]) == report_trail.MAX_FIELDS


@pytest.mark.parametrize(
    ("event", "kept"),
    [
        ("sync_finished", "sync_finished"),
        ("memories.export.fetch", "memories.export.fetch"),
        ("Hanako Yamada signed in", "<str:23>"),
        ("Hanako", "<str:6>"),
        (f"{NICK} が開けません", "<str:12>"),
        ("Saved to C:\\Users\\Hanako", "<str:24>"),
        ("a_" * 40 + "a", "<str:81>"),
        ("x " * 5000, "<str:10000>"),
        ("sync\nfinished", "<str:13>"),
        ("key_ab12ab12ab12ab12", "<str:20>"),
    ],
)
def test_an_event_name_made_at_run_time_must_look_like_a_code(trail, event, kept):
    """These names reach the call as a value, as an f-string's result does."""
    log.info(event)
    (line,) = _lines(trail)
    assert line["event"] == kept


def test_a_sentence_is_kept_only_as_a_literal_of_the_calling_function(trail):
    member = "Hanako"
    log.info("Loading messages")
    log.info(f"Loading messages of {member}")
    assert [line["event"] for line in _lines(trail)] == [
        "Loading messages",
        "<str:26>",
    ]


def test_a_traceback_is_only_counted(trail):
    try:
        raise ValueError(f"no file for {NICK}")
    except ValueError:
        log.error("read_failed", exc_info=True)

    (line,) = _lines(trail)
    assert set(line["fields"]) == {"exception"}
    assert line["fields"]["exception"].startswith("<str:")


def test_a_plain_logging_call_never_shows_its_arguments(trail):
    plain = logging.getLogger(LOGGER)
    plain.warning("Could not open %s", f"C:\\Users\\Hanako\\{NICK}")
    plain.warning("Server closed")
    plain.warning(ValueError("hanako"))

    lines = _lines(trail)
    assert [line["event"] for line in lines] == [
        "<str:17>",
        "Server closed",
        "<ValueError>",
    ]
    assert all(line["fields"] == {} for line in lines)


def test_a_line_of_the_sdk_goes_by_the_same_rules(tmp_path, attach):
    handler = attach(TrailHandler(tmp_path / "t.log"), "pysaka")
    structlog.get_logger("pysaka.client").info(
        "Media given up", reason="http_404", member_id=34, url="https://x.invalid/a"
    )
    (line,) = _lines(handler)
    assert (line["logger"], line["event"]) == ("pysaka.client", "Media given up")
    assert line["fields"] == {"reason": "http_404"}


# --- The file ---


def test_the_file_never_exceeds_400_lines_and_keeps_the_newest(trail):
    assert report_trail.MAX_LINES == 400
    for start in range(0, 1500, 75):
        for n in range(start, start + 75):
            log.info("event_counted", n=n)
        numbers = [line["fields"]["n"] for line in _lines(trail)]
        newest = start + 74
        assert len(numbers) <= 400
        assert len(numbers) >= min(newest + 1, 300)
        assert numbers == list(range(newest - len(numbers) + 1, newest + 1))
    assert [p.name for p in trail.path.parent.iterdir()] == ["report_trail.log"]


def test_a_burst_before_any_write_is_bounded(trail):
    for n in range(1000):
        log.info("event_counted", n=n)
    numbers = [line["fields"]["n"] for line in _lines(trail)]
    assert len(numbers) <= 400
    assert numbers[-1] == 999


@pytest.mark.parametrize("shared", [True, False])
def test_two_writers_at_once_lose_nothing_but_the_oldest(tmp_path, attach, shared):
    """Two threads, through one handler or through two on the same file."""
    path = tmp_path / "report_trail.log"
    names = [f"{LOGGER}.a", f"{LOGGER}.b"]
    first = TrailHandler(path)
    handlers = [first, first if shared else TrailHandler(path)]
    for name, handler in zip(names, handlers):
        attach(handler, name)
    start = threading.Barrier(2)

    def write(name: str, handler: TrailHandler) -> None:
        mine = structlog.get_logger(name)
        start.wait(timeout=5)
        for n in range(450):
            mine.info("event_counted", n=n)
            if n % 10 == 9:
                handler.flush()

    threads = [threading.Thread(target=write, args=p) for p in zip(names, handlers)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)
        assert not thread.is_alive()
    for name in names:
        structlog.get_logger(name).info("event_counted", n=450)
    handlers[0].flush()
    lines = _lines(handlers[1])

    assert 300 <= len(lines) <= 400
    assert {line["logger"] for line in lines[-2:]} == set(names)
    for name in names:
        numbers = [line["fields"]["n"] for line in lines if line["logger"] == name]
        assert numbers == list(range(numbers[0], 451))


def test_a_new_start_adds_to_the_file_and_drops_an_unfinished_line(trail):
    trail.path.write_text('{"event": "earlier"}\n{"event": "cut o', encoding="utf-8")
    log.info("app_started")
    assert [line["event"] for line in _lines(trail)] == ["earlier", "app_started"]


# --- Out of the way ---


def _keep_from_the_app(monkeypatch) -> None:
    """Probe events stay off the root logger, where the app's own trail listens."""
    monkeypatch.setattr(logging.getLogger(LOGGER), "propagate", False)


def test_the_write_happens_on_another_thread(trail, monkeypatch):
    monkeypatch.setattr(report_trail, "FLUSH_DELAY_S", 0.01)
    _keep_from_the_app(monkeypatch)
    written = threading.Event()
    writers: list[threading.Thread] = []

    def record(path: Path, lines: list[str]) -> None:
        writers.append(threading.current_thread())
        written.set()

    monkeypatch.setattr(report_trail, "_write_lines", record)
    log.info("app_started")
    assert written.wait(timeout=5)
    assert threading.main_thread() not in writers


def test_a_folder_that_cannot_be_written_is_told_once(tmp_path, attach):
    normal_log = attach(_Collect(), report_trail.__name__)
    handler = TrailHandler(tmp_path / "missing" / "report_trail.log")
    attach(handler)
    attach(handler, report_trail.__name__)  # it must leave its own line out

    for n in range(3):
        log.info("event_counted", n=n)
        handler.flush()

    assert not handler.path.parent.exists()
    assert normal_log.events == [("report_trail_write_failed", "FileNotFoundError")]

    handler.path.parent.mkdir()
    log.info("event_counted", n=3)
    lines = _lines(handler)
    assert [line["event"] for line in lines] == ["event_counted"] * 4
    assert [line["fields"]["n"] for line in lines] == [0, 1, 2, 3]


def test_a_failure_inside_the_handler_never_reaches_the_log_call(
    trail, attach, monkeypatch
):
    normal_log = attach(_Collect(), report_trail.__name__)

    def broken(record: logging.LogRecord) -> str:
        raise RecursionError(NICK)

    monkeypatch.setattr(report_trail, "_trail_line", broken)
    _keep_from_the_app(monkeypatch)
    log.info("event_counted", n=1)
    log.info("event_counted", n=2)
    assert normal_log.events == [("report_trail_event_failed", "RecursionError")]


# --- The app ---


def test_the_app_attaches_one_trail_in_its_log_folder():
    found = [h for h in logging.getLogger().handlers if isinstance(h, TrailHandler)]
    assert [h.path for h in found] == [backend_main.log_dir / "report_trail.log"]


def test_attaching_again_replaces_the_trail(tmp_path):
    root = logging.getLogger()
    before = root.handlers[:]
    try:
        report_trail.attach_trail(tmp_path)
        report_trail.attach_trail(tmp_path)
        found = [h for h in root.handlers if isinstance(h, TrailHandler)]
        assert [h.path for h in found] == [tmp_path / "report_trail.log"]
    finally:
        root.handlers[:] = before
