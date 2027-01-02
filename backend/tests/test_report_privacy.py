"""The public issue address carries no unredacted text, and the collectors
behind a report leave a breadcrumb for every failure they swallow."""

from __future__ import annotations

import importlib.metadata
import json
import sqlite3
import time
from contextlib import closing
from pathlib import Path
from unittest.mock import MagicMock
from urllib.parse import parse_qs, quote, urlsplit

import pytest
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

from backend.api import diagnostics, progress, report
from backend.api.progress import ProgressManager
from backend.main import app
from backend.services import log_excerpt, quarantine, report_payload, settings_store
from backend.services.memories import index as memory_index

LOGIN = "alice"
NICK = "そらまめ🌻"
ARCHIVE = "D:\\架空の保管庫\\Saka"
DOING = f"{NICK} です。ボイスを開いていました🎧 (保存先 {ARCHIVE}\\a.m4a)"
WRONG = f"C:\\Users\\{LOGIN}\\Documents\\x.m4a が開けません😢 {NICK}"
LEAKS = (LOGIN, NICK, "架空の保管庫")


def _leaks(text: str, parts: tuple[str, ...] = LEAKS) -> list[str]:
    """The ``parts`` found in ``text``, plain or as the body's JSON block escapes them."""
    return [p for p in parts if p in text or json.dumps(p)[1:-1] in text]


@pytest.fixture(autouse=True)
def sync_runs(tmp_path, monkeypatch) -> ProgressManager:
    """Fresh progress trackers, and an index path of this test's own (no file yet)."""
    runs = ProgressManager()
    monkeypatch.setattr(report, "progress_manager", runs)
    monkeypatch.setattr(memory_index, "_db_path", tmp_path / "memories_index.db")
    return runs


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


@pytest.mark.parametrize("particle", ["が", "に", "の"])
@pytest.mark.parametrize(
    ("path", "placeholder"),
    [
        pytest.param(f"C:\\Users\\{LOGIN}", "/[REDACTED]", id="profile"),
        pytest.param(ARCHIVE, "[REDACTED_DIR]", id="archive"),
    ],
)
def test_a_path_followed_directly_by_a_japanese_letter_is_redacted(
    quiet_report, path, placeholder, particle
):
    """Japanese puts a particle straight after a path, without a space."""
    typed = f"{path}{particle}ありません😢"

    _, title, body = _post(typed, typed)

    assert _leaks(title) == [] and _leaks(body) == []
    expected = f"{placeholder}{particle}ありません😢"
    assert title.endswith(expected)
    assert f"**What I was doing:** {expected}\n" in body
    assert f"**What went wrong:** {expected}\n" in body


@pytest.mark.parametrize(
    ("typed", "sent"),
    [
        (f"{ARCHIVE}に保存/削除できない", "[REDACTED_DIR]に保存/削除できない"),
        (f"{ARCHIVE}のmessages\\34", "[REDACTED_DIR]のmessages\\34"),
        (f"C:\\Users\\{LOGIN}のDocuments\\x", "/[REDACTED]のDocuments\\x"),
        (f"C:\\Users\\{LOGIN}が\\n次", "/[REDACTED]が\\n次"),
        # Another folder whose name only begins like the archive's: cut as well.
        (f"{ARCHIVE}の写真\\x", "[REDACTED_DIR]の写真\\x"),
    ],
)
def test_a_separator_after_the_japanese_text_does_not_bring_the_path_back(
    quiet_report, typed, sent
):
    _, title, body = _post(typed, typed)

    assert _leaks(title) == [] and _leaks(body) == []
    assert title.endswith(sent)
    assert f"**What I was doing:** {sent}\n" in body


def test_a_folder_name_with_hiragana_inside_is_redacted_whole():
    """Hiragana ends a match only after the known path, never inside its own name."""
    kept, inner = "D:\\空の思い出箱", "D:\\空の思い出箱の奥"
    assert report._redact_output_dir(f"{kept}\\x", kept) == "[REDACTED_DIR]\\x"
    assert report._redact_output_dir(f"{kept}を開く", kept) == "[REDACTED_DIR]を開く"
    out = report._redact_output_dir(f"{inner}\\x", [kept, inner])
    assert out == "[REDACTED_DIR]\\x"


@pytest.mark.parametrize(
    ("home", "login", "typed", "sent"),
    [
        # The login extends the home folder's name, and the other way round.
        ("C:\\Users\\はな", "はなこ", "C:\\Users\\はなこ\\x", "/[REDACTED]\\x"),
        ("C:\\Users\\はな", "はなこ", "C:\\Users\\はな\\x", "/[REDACTED]\\x"),
        ("C:\\Users\\はなこ", "はな", "C:\\Users\\はなこ\\x", "/[REDACTED]\\x"),
        # The login is a parent folder of the home folder, whose name is shorter.
        ("/home/はなこ/私", "はなこ", "/home/はなこ/私/x", "/[REDACTED]/x"),
    ],
)
def test_home_and_login_names_that_begin_alike_leave_nothing(home, login, typed, sent):
    assert report._redact_path(typed, login, home=home) == sent


def test_long_japanese_runs_after_a_path_scrub_in_linear_time():
    # Kanji: the whole run is read to see whether a separator follows it.
    line = f"C:\\Users\\{LOGIN}" + "庫" * 200_000 + "\\x"
    start = time.monotonic()
    report.scrub_log_line(line, LOGIN, [], ARCHIVE, home=f"C:\\Users\\{LOGIN}")
    assert time.monotonic() - start < 1.0


# --- earlier archive folders -----------------------------------------------------------

FORMER = "E:\\空想の倉庫\\Saka"


def _index_rooms(*service_dirs: str) -> None:
    """Index rows as the Memories index keeps them, one room per service folder."""
    with closing(memory_index._connect()) as c, c:
        c.executemany(
            "INSERT INTO member_index(service_dir, member_dir, data_hash, payload) "
            "VALUES (?, 'messages/1 架空/1 架空', 'h', '{}')",
            [(d,) for d in service_dirs],
        )


def test_an_earlier_archive_folder_is_redacted_everywhere(quiet_report, tmp_path):
    _index_rooms(f"{FORMER}\\架空坂46", f"{ARCHIVE}\\架空坂46")
    line = f"[warning] unreadable path={FORMER}\\架空坂46\\messages.json"
    (tmp_path / "debug.log").write_text(line + "\n", encoding="utf-8")

    data, title, body = _post(f"{FORMER}に保存", f"{FORMER}\\a.m4a", error_message=line)

    everything = [title, body, json.dumps(data["diagnostics"], ensure_ascii=False)]
    assert [_leaks(text, ("空想の倉庫",)) for text in everything] == [[], [], []]
    assert "[REDACTED_DIR]\\架空坂46" in data["diagnostics"]["logs"]["recent"][0]


def test_an_archive_folder_inside_an_earlier_one_is_redacted_whole():
    inner = f"{FORMER}\\新しい棚"
    for dirs in ([FORMER, inner], [inner, FORMER]):
        assert report._redact_output_dir(f"{inner}\\x", dirs) == "[REDACTED_DIR]\\x"


def test_index_rows_without_a_usable_folder_never_become_a_pattern(monkeypatch):
    _index_rooms("架空坂46", "倉庫/架空坂46", "D:\\架空坂46", "/srv/倉庫/架空坂46")
    monkeypatch.setattr(report, "_get_output_dir", lambda: None)
    dirs = report._known_output_dirs()
    assert "/srv/倉庫" in dirs and "倉庫" not in dirs
    assert report._redact_output_dir("D:\\x 倉庫 /srv/倉庫/x", dirs) == (
        "D:\\x 倉庫 [REDACTED_DIR]/x"
    )


def test_a_report_without_an_index_does_not_create_one(tmp_path):
    with capture_logs() as logs:
        assert report._indexed_output_dirs() == []
    assert not (tmp_path / "memories_index.db").exists()
    assert not [e for e in logs if e["log_level"] == "warning"]


def test_an_unreadable_index_leaves_a_breadcrumb(tmp_path):
    (tmp_path / "memories_index.db").write_text("壊れた索引" * 200, encoding="utf-8")
    with capture_logs() as logs:
        assert report._indexed_output_dirs() == []
    entry = _only(logs, "report_former_dirs_read_failed_redaction_partial")
    assert entry == _warned(sqlite3.DatabaseError.__name__)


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


# --- log text that goes with a report --------------------------------------------------

STAMP = "2027-01-02T06:19:07.320541Z"


@pytest.fixture
def excerpt_world(tmp_path, monkeypatch) -> Path:
    """Known private values for the real ``attachment_scrubber``; no index yet, and
    no settings file at the returned path."""
    path = tmp_path / "settings.json"
    monkeypatch.setattr(report, "get_settings_path", lambda: path)
    monkeypatch.setattr(settings_store, "get_settings_path", lambda: path)
    monkeypatch.setattr(report, "_get_username", lambda: "tester")
    monkeypatch.setattr(report, "_home_text", lambda: "C:\\Users\\tester")
    monkeypatch.setattr(report, "_get_nicknames", lambda: ["ももんが"])
    monkeypatch.setattr(report, "_get_output_dir", lambda: "D:\\保存先")
    return path


def _plant(log_dir: Path, planted: str) -> None:
    """Logs that hold ``planted`` in an entry's first line, in its traceback (both in
    ``error.log`` and ``debug.log``), in the trail and in a traceback of the crash
    file."""
    entry = (
        f"{STAMP} [error    ] failed [backend.x] value={planted}\n"
        f'Traceback (most recent call last):\n  File "{planted}", line 3\n'
    )
    for name, text in {
        "error.log": entry,
        "debug.log": entry,
        "report_trail.log": f'{{"event": "failed", "value": "{planted}"}}\n',
        "crash.log": f"[{STAMP}] Error: x\n\nTraceback (most recent call last):\n"
        f'  File "{planted}", line 3\n',
    }.items():
        (log_dir / name).write_text(text, encoding="utf-8")


def _excerpt_with(log_dir: Path, planted: str) -> str:
    """The whole excerpt, as one text, of logs that hold ``planted`` (:func:`_plant`)."""
    _plant(log_dir, planted)
    excerpt = log_excerpt.build_excerpt(log_dir, report.attachment_scrubber())
    # Every source arrived, so an absent value was removed and not just never read.
    assert "line 3" in excerpt.errors[0]
    assert "failed" in excerpt.trail[0]
    assert "line 3" in excerpt.crash
    return "\n".join([*excerpt.errors, *excerpt.trail, excerpt.crash])


@pytest.mark.parametrize(
    "path",
    [
        "C:\\Users\\tester\\x",
        "C:\\\\Users\\\\tester\\\\x",
        "C:/Users/tester/x",
        "c:\\users\\TESTER\\x",
        "C:\\Users\\TESTER~1\\x",
    ],
)
def test_profile_paths_in_every_form_are_removed_from_the_excerpt(
    excerpt_world, tmp_path, path
):
    text = _excerpt_with(tmp_path, path)
    assert "tester" not in text.lower()
    assert text.count("/[REDACTED]") == 4


def test_a_short_profile_path_is_removed_from_the_excerpt(
    excerpt_world, monkeypatch, tmp_path
):
    """Neither the login name nor the home folder matches it: only its form does."""
    monkeypatch.setattr(report, "_get_username", lambda: "johnsmith")
    monkeypatch.setattr(report, "_home_text", lambda: "C:\\Users\\johnsmith")
    text = _excerpt_with(tmp_path, "C:\\Users\\JOHNSM~1\\x")
    assert "johnsm" not in text.lower()
    assert text.count("/[REDACTED]") == 4


@pytest.mark.parametrize("escape", ["\\xe9", "\\xc9", "\\u00e9", "\\u00C9", "é", "É"])
def test_escaped_letters_match_in_either_case(excerpt_world, monkeypatch, escape):
    monkeypatch.setattr(report, "_get_username", lambda: "rené")
    monkeypatch.setattr(report, "_home_text", lambda: "")
    scrub = report.attachment_scrubber()
    assert scrub(f"C:\\Users\\REN{escape}\\x") == "/[REDACTED]\\x"


@pytest.mark.parametrize(
    ("login", "line", "sent"),
    [
        ("tester", "DESKTOP\\tester", "DESKTOP\\/[REDACTED]"),
        ("tester", "user TESTER, next", "user /[REDACTED], next"),
        ("山田", "user 山田", "user /[REDACTED]"),
        ("山田", "user \\u5c71\\u7530", "user /[REDACTED]"),
        # Part of a longer word.
        ("tester", "tester_x tester-PC my-tester testers", None),
        ("tester", "testerさん", None),
        ("山田", "山田太 小山田", None),
        # Too short to be told from an ordinary word.
        ("me", "tell me", None),
        ("林", "user 林", None),
    ],
)
def test_the_login_name_outside_a_path_is_removed_as_a_whole_word(
    excerpt_world, monkeypatch, login, line, sent
):
    monkeypatch.setattr(report, "_get_username", lambda: login)
    monkeypatch.setattr(report, "_home_text", lambda: f"C:\\Users\\{login}")
    assert report.attachment_scrubber()(line) == (line if sent is None else sent)
    # Only log text: what the person typed keeps the word.
    assert report._scrub_report_text(line) == line


@pytest.mark.parametrize(
    ("planted", "private"),
    [
        ("ももんが", "ももんが"),
        ("Bearer eyJhbGciOiJIUzI1NiJ9.e30.c2ln", "eyJhbGciOi"),
        ("D:\\保存先\\日向坂46", "保存先"),
    ],
)
def test_nickname_token_and_archive_folder_are_removed_from_the_excerpt(
    excerpt_world, tmp_path, planted, private
):
    assert private not in _excerpt_with(tmp_path, planted)


def test_an_earlier_archive_folder_is_removed_from_the_excerpt(excerpt_world, tmp_path):
    _index_rooms(f"{FORMER}\\架空坂46")
    assert "空想の倉庫" not in _excerpt_with(tmp_path, f"{FORMER}\\架空坂46\\x")


@pytest.mark.parametrize(
    "planted",
    [
        # As faulthandler writes them, and as JSON does.
        "C:\\Users\\\\u5c71\\u7530\\AppData\\x.py",
        '{\\"path\\": \\"C:\\\\Users\\\\\\u5c71\\u7530\\\\x\\"}',
        "C:\\Users\\\\u9e7f~1\\x",  # a short name that is not the login's own
        "D:\\\\u4fdd\\u5b58\\u5148\\x",
        "\\u7a7a\\U0001f33b",
        "\\u7a7a\\ud83c\\udf3b",
    ],
)
def test_escaped_characters_are_recognised_in_the_excerpt(
    excerpt_world, monkeypatch, tmp_path, planted
):
    monkeypatch.setattr(report, "_get_username", lambda: "山田")
    monkeypatch.setattr(report, "_home_text", lambda: "C:\\Users\\山田")
    monkeypatch.setattr(report, "_get_nicknames", lambda: ["空🌻"])
    text = _excerpt_with(tmp_path, planted).lower()
    for part in (
        "u5c71",
        "u7530",
        "u9e7f",
        "u4fdd",
        "u5b58",
        "u7a7a",
        "1f33b",
        "udf3b",
    ):
        assert part not in text


def _refused() -> tuple[report.RedactionUnavailable, dict]:
    """The refusal of ``attachment_scrubber`` and its log line."""
    with capture_logs() as logs, pytest.raises(report_payload.ReportRefused) as caught:
        report.attachment_scrubber()
    refusal = caught.value
    assert isinstance(refusal, report.RedactionUnavailable)
    assert (refusal.code, refusal.status) == ("redaction_unavailable", 503)
    return refusal, _only(logs, "report_redaction_unavailable")


def _cause(cause: str, error_type: str | None = None, **fields: str) -> dict:
    return {
        "cause": cause,
        "error_type": error_type,
        "log_level": "warning",
        **fields,
    }


def _refused_settings(reason: str) -> None:
    """Log text is refused for ``reason``; the person's own text is not."""
    refusal, entry = _refused()
    assert refusal.cause == "settings_unusable"
    assert entry == _cause("settings_unusable", reason=reason)
    assert report._scrub_report_text("C:\\Users\\tester\\x") == "/[REDACTED]\\x"


def test_the_scrubber_is_refused_after_damaged_settings_were_set_aside(
    excerpt_world, monkeypatch
):
    monkeypatch.setattr(quarantine, "_kinds", [])
    excerpt_world.write_text("{broken", encoding="utf-8")
    settings_store.read_config_sync()
    assert not excerpt_world.exists()

    _refused_settings("set_aside")

    settings_store.dismiss_set_aside_notice()
    assert report.attachment_scrubber()("x") == "x"


def test_the_scrubber_is_refused_while_the_settings_live_in_memory(
    excerpt_world, monkeypatch
):
    monkeypatch.setitem(settings_store._memory_only, str(excerpt_world), {})
    _refused_settings("memory_only")


# The real reader, which the fixture replaces.
GET_OUTPUT_DIR = report._get_output_dir


@pytest.mark.parametrize("root", ["[]", "null", '"x"'])
def test_the_scrubber_is_refused_when_the_settings_are_not_an_object(
    excerpt_world, monkeypatch, root
):
    monkeypatch.setattr(report, "_get_output_dir", GET_OUTPUT_DIR)
    excerpt_world.write_text(root, encoding="utf-8")
    _refused_settings("unreadable")


def test_the_scrubber_is_refused_when_the_archive_folder_cannot_be_read(
    excerpt_world, monkeypatch
):
    def locked(path):
        raise PermissionError(13, "Permission denied", str(path))

    monkeypatch.setattr(report, "_get_output_dir", GET_OUTPUT_DIR)
    monkeypatch.setattr(report, "read_settings_file", locked)
    excerpt_world.write_text('{"output_dir": "D:\\\\保存先"}', encoding="utf-8")
    _refused_settings("unreadable")


def test_the_scrubber_is_built_when_no_settings_were_ever_saved(
    excerpt_world, monkeypatch
):
    """The default folder is the archive folder then."""
    monkeypatch.setattr(report, "_get_output_dir", GET_OUTPUT_DIR)
    monkeypatch.setattr(report, "get_default_output_dir", lambda: Path("/srv/既定の棚"))
    assert not excerpt_world.exists()
    assert report.attachment_scrubber()("/srv/既定の棚/x") == "[REDACTED_DIR]/x"


def test_the_scrubber_is_refused_when_nicknames_cannot_be_read(
    excerpt_world, monkeypatch
):
    monkeypatch.setattr(report, "_get_nicknames", lambda: None)
    refusal, entry = _refused()
    assert refusal.cause == "nicknames_unavailable"
    assert entry == _cause("nicknames_unavailable")


def test_the_scrubber_is_refused_when_no_user_folder_is_known(
    excerpt_world, monkeypatch
):
    monkeypatch.setattr(report, "_get_username", lambda: "")
    monkeypatch.setattr(report, "_home_text", lambda: "")
    refusal, entry = _refused()
    assert refusal.cause == "user_folder_unknown"
    assert entry == _cause("user_folder_unknown")


def test_the_scrubber_is_refused_when_earlier_archive_folders_cannot_be_read(
    excerpt_world, tmp_path
):
    (tmp_path / "memories_index.db").write_text("壊れた索引" * 200, encoding="utf-8")
    refusal, entry = _refused()
    assert refusal.cause == "former_dirs_unreadable"
    assert entry == _cause("former_dirs_unreadable", "DatabaseError")


def test_a_line_that_cannot_be_scrubbed_is_refused(excerpt_world, monkeypatch):
    def broken(*args, **kwargs):
        raise RuntimeError("ももんが")

    scrub = report.attachment_scrubber()
    monkeypatch.setattr(report, "scrub_log_line", broken)
    with capture_logs() as logs, pytest.raises(report.RedactionUnavailable) as caught:
        scrub("ももんが")
    assert caught.value.cause == "scrub_failed"
    assert _only(logs, "report_redaction_unavailable") == _cause(
        "scrub_failed", "RuntimeError"
    )


@pytest.mark.parametrize("source", ["error.log", "debug.log"])
def test_nothing_personal_reaches_the_kept_bytes(
    excerpt_world, monkeypatch, tmp_path, sync_runs, source
):
    """``debug.log`` is read only when there is no ``error.log``."""
    planted = " ".join(
        [
            "C:\\Users\\tester\\x",
            "C:\\\\Users\\\\tester\\\\x",
            "C:/Users/tester/x",
            "by tester,",
            "ももんが",
            "Bearer eyJhbGciOiJIUzI1NiJ9.e30.c2ln",
            "D:\\保存先\\x",
        ]
    )
    _plant(tmp_path, planted)
    if source == "debug.log":
        (tmp_path / "error.log").unlink()
    monkeypatch.setenv("SAKADESK_DATA_DIR", str(tmp_path / "appdata"))
    monkeypatch.setattr(report, "get_logs_dir", lambda: tmp_path)
    monkeypatch.setattr(progress, "progress_manager", sync_runs)
    tracker = sync_runs.get("hinatazaka46")
    tracker.start_phase("downloading", planted, 3, 40, "files")
    tracker.update(7, detail=planted, detail_extra=planted)

    response = TestClient(app).post(
        "/api/report/preview",
        json={
            "kind": "problem",
            "area": "app",
            "text": f"止まりました {planted}",
            "locale": "ja",
        },
    )

    assert response.status_code == 200, response.text
    data = response.json()
    kept = report_payload.previews.get(data["id"])
    report_payload.previews.discard(data["id"])
    assert kept is not None
    # Every source arrived, so an absent value was removed and not just never read.
    assert data["attachment"] == "attached"
    part = json.loads(kept)["diagnostics"]
    assert "failed" in part["errors"][0] and "line 3" in part["errors"][0]
    assert "failed" in part["trail"][0]
    assert "line 3" in part["crash"]
    service = part["facts"]["sync"]["services"]["hinatazaka46"]
    assert (service["state"], service["completed"]) == ("running", 7)

    attached = json.dumps(part, ensure_ascii=False).lower()
    assert "tester" not in attached
    for shown in (kept.decode("utf-8"), data["text"]):
        for private in ("Users", "ももんが", "eyJhbGciOi", "保存先"):
            assert private not in shown
        # The one place it stays: a bare word in what the person typed.
        assert shown.count("tester") == 1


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


def test_diagnostics_redact_an_earlier_archive_folder(quiet_diagnostics, tmp_path):
    _index_rooms(f"{FORMER}\\架空坂46")
    (tmp_path / "logs").mkdir()
    (tmp_path / "logs" / "debug.log").write_text(
        f"[error] unreadable path={FORMER}\\x.json\n", encoding="utf-8"
    )
    logs = diagnostics._collect_diagnostics().logs
    assert logs.errors == ["[error] unreadable path=[REDACTED_DIR]\\x.json"]


# --- what sync really recorded ---------------------------------------------------------

SERVICE = "hinatazaka46"
# As sync writes the file: no last_error, no message_count.
SYNCED = {
    "last_sync": "2025-06-01T12:00:00Z",
    "groups": {"1_1": {"group_id": 1, "member_id": 1, "last_message_id": 3}},
}


def _synced_archive(out: Path) -> Path:
    service = out / "日向坂46"
    service.mkdir(parents=True)
    (service / "sync_metadata.json").write_text(json.dumps(SYNCED), encoding="utf-8")
    return service


def test_a_failed_sync_is_reported_by_its_code(tmp_path, monkeypatch, sync_runs):
    out = tmp_path / "保管庫"
    _synced_archive(out)
    path = _settings(tmp_path, out)
    monkeypatch.setattr(report, "get_settings_path", lambda: path)
    sync_runs.get(SERVICE).error("SESSION_EXPIRED")
    sync_runs.get("sakurazaka46").error(f"cannot open {ARCHIVE}")

    assert report._get_sync_state() == {
        "last_sync": SYNCED["last_sync"],
        "last_error": f"{SERVICE}:session_expired, sakurazaka46:unknown",
    }


def test_a_failed_first_sync_is_reported_without_an_archive(
    tmp_path, monkeypatch, sync_runs
):
    path = _settings(tmp_path, tmp_path / "まだ無い保管庫")
    monkeypatch.setattr(report, "get_settings_path", lambda: path)
    sync_runs.get(SERVICE).error("REFRESH_FAILED")
    assert report._get_sync_state()["last_error"] == f"{SERVICE}:refresh_failed"


def test_only_a_failed_sync_counts_as_a_sync_error(sync_runs):
    sync_runs.get(SERVICE).error("CANCELLED")
    sync_runs.get("sakurazaka46").complete()
    verify = sync_runs.get("nogizaka46")
    verify.set_job_kind("verify")
    verify.error("REFRESH_FAILED")
    assert report._last_sync_errors() == {}


def test_diagnostics_show_a_failed_sync_as_an_error(quiet_diagnostics, sync_runs):
    _synced_archive(quiet_diagnostics)
    sync_runs.get(SERVICE).error(f"cannot open {ARCHIVE}")
    state = diagnostics._collect_diagnostics().sync_state
    (service,) = state.services
    assert service.last_sync is not None  # it synced once; that is not "OK" now
    assert service.last_error == "unknown"
    assert state.last_error == f"{SERVICE}:unknown"


def test_diagnostics_show_a_failed_yodel_sync_as_an_error(quiet_diagnostics, sync_runs):
    """The Yodel folder is named ``Yodel``; its progress tracker is ``yodel``."""
    folder = quiet_diagnostics / "Yodel"
    folder.mkdir(parents=True)
    (folder / "sync_metadata.json").write_text(json.dumps(SYNCED), encoding="utf-8")
    sync_runs.get("yodel").error("SESSION_EXPIRED")
    (service,) = diagnostics._collect_diagnostics().sync_state.services
    assert (service.service_id, service.display_name) == ("yodel", "Yodel")
    assert service.last_error == "session_expired"


def test_diagnostics_keep_a_folder_that_is_no_service(quiet_diagnostics):
    (quiet_diagnostics / "その他").mkdir(parents=True)
    (service,) = diagnostics._collect_diagnostics().sync_state.services
    assert service.service_id == "その他" and service.last_error is None


def test_diagnostics_count_the_messages_in_the_archive(quiet_diagnostics):
    service_dir = _synced_archive(quiet_diagnostics)
    for name, content in {
        "1 架空 はな": json.dumps({"messages": [{"id": i} for i in range(3)]}),
        "2 架空 ゆき": json.dumps({"messages": [{"id": 9}]}),
        "3 架空 つき": "{broken",
    }.items():
        room = service_dir / "messages" / name / name
        room.mkdir(parents=True)
        (room / "messages.json").write_text(content, encoding="utf-8")
    with capture_logs() as logs:
        (service,) = diagnostics._collect_diagnostics().sync_state.services
    assert service.message_count == 4
    assert _only(logs, "diagnostics_message_count_partial") == {
        "skipped": 1,
        "log_level": "warning",
    }
