"""The trail holds allow-listed values only, stays small and never gets in the way."""

from __future__ import annotations

import importlib.util
import json
import logging
import threading
from datetime import datetime, timezone
from pathlib import Path
from types import ModuleType

import pysaka
import pytest
import structlog
import time_machine

from backend import main as backend_main
from backend.services import report_trail
from backend.services.report_trail import TrailHandler
from backend.services.service_utils import get_all_services

LOGGER = "backend.tests.trail_probe"
T0 = datetime(2026, 12, 30, 3, 0, tzinfo=timezone.utc)
NICK = "そらまめ🌻"


def _sdk_logging() -> ModuleType:
    """``pysaka/logging.py`` from its own file, under another name.

    ``tests/conftest.py`` leaves a mock at ``sys.modules["pysaka.logging"]``. In a run
    that has loaded it, an import would give that mock, and ``backend.main`` has set up
    no logging.
    """
    path = Path(str(pysaka.__file__)).with_name("logging.py")
    spec = importlib.util.spec_from_file_location("trail_test_sdk_logging", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


SDK_LOGGING = _sdk_logging()


def _named_loggers() -> dict[str, logging.Logger]:
    known = logging.Logger.manager.loggerDict.items()
    return {name: found for name, found in known if isinstance(found, logging.Logger)}


@pytest.fixture(autouse=True)
def real_logging():
    """The SDK's real logging set-up, at the app's root level, for one test.

    Only its structlog configuration and the root level are used. The root handlers
    (the app's and pytest's) and the levels of other loggers are put back at once,
    the rest after the test. Loggers are not cached on first use: one that was would
    keep this configuration in later tests.
    """
    root = logging.getLogger()
    structlog_before = structlog.get_config()
    logger_class = logging.getLoggerClass()
    root_level = root.level
    handlers = root.handlers[:]
    levels = {name: found.level for name, found in _named_loggers().items()}
    try:
        try:
            SDK_LOGGING.configure_logging(log_level=logging.DEBUG)
        finally:
            root.handlers[:] = handlers
            for name, found in _named_loggers().items():
                found.setLevel(levels.get(name, logging.NOTSET))
        structlog.configure(cache_logger_on_first_use=False)
        yield
    finally:
        structlog.configure(**structlog_before)
        logging.setLoggerClass(logger_class)
        root.setLevel(root_level)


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


# Through the app's own structlog set-up (``real_logging``), like every module's logger.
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
        ("v0.5.3", "v0.5.3"),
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


@pytest.mark.parametrize(
    "key",
    [
        *("key", "Key", "state_key", "stateKey", "State-Key", "STATE.KEY"),
        *("sortKey", "cookie_keys", "cookieKeys"),
        *("username", "UserName", "USERID", "filepath", "filePath", "FilePath"),
        *("hostname", "Host", "email", "Mail", "gid", "GID", "mid", "Uid"),
        *("group", "Room", "title", "query", "Keyword", "text", "Caption"),
        *("member_names", "displayNames", "cache_paths", "imageUrls", "data-dirs"),
        *("log_file", "missingFiles", "archive_folder", "current.user"),
        *("error", "old", "New", "kept_as", "country", "Country"),
    ],
)
@pytest.mark.parametrize("value", ["hanako", 58])
def test_more_keys_that_can_name_somebody_are_dropped(trail, key, value):
    log.info("key_checked", count=7, **{key: value})
    (line,) = _lines(trail)
    assert line["fields"] == {"count": 7}


@pytest.mark.parametrize(
    "value", ["34_58", "58", "2026-12-30", "2026.12.30", "-34", "0.5.3", "_", "-"]
)
def test_digits_and_separators_alone_are_no_code(trail, value):
    log.info("value_checked", detail=value)
    (line,) = _lines(trail)
    assert line["fields"] == {"detail": f"<str:{len(value)}>"}


@pytest.mark.parametrize(
    "key",
    [
        *("memberid", "MEMBERID", "member_id_", "Member-Id", "groupid", "messageid"),
        *("STATEKEY", "statekey", "APIKey", "api.key", "keptas", "nick_name", "e-mail"),
    ],
)
@pytest.mark.parametrize("value", ["hanako", 58])
def test_a_listed_key_is_dropped_however_its_words_are_joined(trail, key, value):
    log.info("key_checked", count=7, **{key: value})
    (line,) = _lines(trail)
    assert line["fields"] == {"count": 7}


@pytest.mark.parametrize(
    "key", ["members", "groups", "newest", "renewal", "text_chars", "mode", "hosted"]
)
def test_a_key_that_only_looks_like_a_listed_one_is_kept(trail, key):
    log.info("key_checked", **{key: 7})
    (line,) = _lines(trail)
    assert line["fields"] == {key: 7}


@pytest.mark.parametrize("key", ["newservice", "NEWSERVICE", "new_service_", "Site_"])
def test_a_service_key_is_known_however_its_words_are_joined(trail, key):
    log.info("service_checked", **{key: "HanakoBackup"})
    (line,) = _lines(trail)
    assert line["fields"] == {key: "<str:12>"}


@pytest.mark.parametrize("key", ["service", "new_service", "newService", "site"])
@pytest.mark.parametrize(
    ("value", "kept"),
    [
        ("hinatazaka46", "hinatazaka46"),
        ("nogizaka46", "nogizaka46"),
        ("sakurazaka46", "sakurazaka46"),
        ("yodel", "yodel"),
        ("HanakoBackup", "<str:12>"),
        ("日向坂46", "<str:5>"),
        ("花子の棚", "<str:4>"),
        ("", "<str:0>"),
        (34, "<int>"),
        (None, "<NoneType>"),
        (["yodel"], "<list:1>"),
    ],
)
def test_a_service_passes_only_when_the_app_knows_it(trail, key, value, kept):
    log.info("service_checked", **{key: value})
    (line,) = _lines(trail)
    assert line["fields"] == {key: kept}


def test_every_service_of_the_app_is_known(trail):
    for service in get_all_services():
        log.info("service_checked", service=service)
    kept = [line["fields"]["service"] for line in _lines(trail)]
    assert kept == get_all_services()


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
    """The events and fields of ``pysaka.manager`` that carry a room's state key."""
    handler = attach(TrailHandler(tmp_path / "t.log"), "pysaka")
    gid, mid, message_id = 34, 58, 902210
    state_key = f"{gid}_{mid}"
    sdk = structlog.get_logger("pysaka.manager")
    sdk.info("Given up media has a new URL", state_key=state_key, message_id=message_id)
    sdk.warning(
        "Media given up",
        state_key=state_key,
        message_id=message_id,
        reason="http_404",
        tries=3,
    )
    sdk.warning(
        "Media unavailable",
        state_key=state_key,
        message_id=message_id,
        reason="http_410",
        tries=1,
    )
    sdk.info(
        "Deferred media left pending",
        state_key=state_key,
        kind="letters",
        reason="media_missing",
        missing=2,
    )

    lines = _lines(handler)
    assert {line["logger"] for line in lines} == {"pysaka.manager"}
    assert [(line["event"], line["fields"]) for line in lines] == [
        ("Given up media has a new URL", {}),
        ("Media given up", {"reason": "http_404", "tries": 3}),
        ("Media unavailable", {"reason": "http_410", "tries": 1}),
        (
            "Deferred media left pending",
            {"kind": "letters", "reason": "media_missing", "missing": 2},
        ),
    ]
    for line in lines:
        kept = json.dumps([line["event"], line["fields"]])
        assert not [i for i in (gid, mid, message_id) if str(i) in kept]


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


def test_without_a_new_thread_the_lines_wait_for_the_next_flush(
    trail, attach, monkeypatch
):
    normal_log = attach(_Collect(), report_trail.__name__)
    tried: list[int] = []

    class NoThread(threading.Timer):
        def start(self) -> None:
            tried.append(1)
            raise RuntimeError("can't start new thread")

    monkeypatch.setattr(report_trail.threading, "Timer", NoThread)
    _keep_from_the_app(monkeypatch)
    log.info("event_counted", n=1)
    log.info("event_counted", n=2)

    assert len(tried) == 2  # the second event plans a write again
    assert not trail.path.exists()
    assert normal_log.events == [("report_trail_event_failed", "RuntimeError")]
    assert [line["fields"]["n"] for line in _lines(trail)] == [1, 2]


def test_closing_writes_the_waiting_lines(trail, monkeypatch):
    monkeypatch.setattr(report_trail, "FLUSH_DELAY_S", 60)
    _keep_from_the_app(monkeypatch)
    log.info("app_stopped")
    assert not trail.path.exists()
    trail.close()
    (line,) = trail.path.read_text(encoding="utf-8").splitlines()
    assert json.loads(line)["event"] == "app_stopped"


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
