"""The report preview: what is built, kept, shown and handed out (no request leaves)."""

from __future__ import annotations

import asyncio
import json
import platform
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, unquote, urlsplit

import pytest
import respx
import time_machine
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

import nav_guard
from backend.api import report
from backend.main import app
from backend.services import api_auth, diagnostics_facts, report_payload
from backend.version import APP_VERSION

client = TestClient(app)

T0 = datetime(2026, 12, 30, 3, 0, tzinfo=timezone.utc)
LOGIN = "alice"
HOME = f"C:\\Users\\{LOGIN}"
NICK = "そらまめ🌻"
ARCHIVE = "D:\\架空の保管庫\\Saka"
FORMER = "E:\\むかしの棚\\Saka"
CONTACT = f"{NICK} <{LOGIN}@example.com> C:\\Users\\{LOGIN}"
INDEXED_OUTPUT_DIRS = report._indexed_output_dirs  # the fixture stands in for it
DRAFT = {
    "kind": "problem",
    "area": "messages",
    "text": "ボイスが再生できません🎧",
    "locale": "ja",
    "attach": False,  # the report alone; the last section attaches the diagnostics
}


@pytest.fixture(autouse=True)
def report_world(monkeypatch):
    """Known private values and versions, no kept preview, and no way out."""
    monkeypatch.setattr(report, "_get_username", lambda: LOGIN)
    monkeypatch.setattr(report, "_home_text", lambda: HOME)
    monkeypatch.setattr(report, "_get_nicknames", lambda: [NICK])
    monkeypatch.setattr(report, "_get_output_dir", lambda: ARCHIVE)
    monkeypatch.setattr(report, "_indexed_output_dirs", lambda: [FORMER])
    monkeypatch.setattr(report, "APP_VERSION", "9.8.7")
    monkeypatch.setattr(report, "PYSAKA_VERSION", "6.5.4")
    monkeypatch.setattr(
        report_payload, "os_facts", lambda: {"name": "Windows", "release": "11"}
    )
    report_payload.previews.clear()
    with respx.mock(assert_all_called=False) as outside:
        yield
        assert not outside.calls
    report_payload.previews.clear()


def _preview(**changes) -> dict:
    response = client.post("/api/report/preview", json={**DRAFT, **changes})
    assert response.status_code == 200, response.text
    return response.json()


def _issue(data: dict) -> tuple[str, str]:
    """The title and body the GitHub address carries."""
    query = parse_qs(urlsplit(data["github_url"]).query, strict_parsing=True)
    assert set(query) == {"title", "body"}
    return query["title"][0], query["body"][0]


# --- The payload ---


def test_the_body_is_schema_2_in_a_fixed_order_without_escapes():
    data = _preview(contact="@はな🌸")

    assert set(data) == {
        "id",
        "body",
        "text",
        "can_send",
        "github_url",
        "attachment",
        "attachment_cause",
        "omitted",
    }
    assert data["body"] == (
        '{"schema":2,"kind":"problem","area":"messages",'
        '"text":"ボイスが再生できません🎧","contact":"@はな🌸",'
        '"app":{"version":"9.8.7","sdk":"6.5.4"},'
        '"os":{"name":"Windows","release":"11"},"locale":"ja"}'
    )


def test_the_same_input_gives_the_same_bytes_under_another_id():
    first, second = _preview(), _preview()
    assert first["body"] == second["body"]
    assert first["id"] != second["id"]


def test_the_answered_body_is_byte_for_byte_the_kept_one():
    data = _preview(contact=CONTACT)
    assert report_payload.previews.get(data["id"]) == data["body"].encode("utf-8")


def test_os_facts_are_the_platform_names(monkeypatch):
    monkeypatch.undo()
    assert report_payload.os_facts() == {
        "name": platform.system(),
        "release": platform.release(),
    }


@pytest.mark.parametrize("contact", [None, "", "  \n"])
def test_an_empty_contact_is_left_out(contact):
    data = _preview(contact=contact)
    assert "contact" not in json.loads(data["body"])
    assert "contact" not in data["text"]


def test_the_text_is_trimmed():
    payload = json.loads(_preview(text="\n 止まりました \n")["body"])
    assert payload["text"] == "止まりました"


def test_half_an_emoji_is_replaced_instead_of_failing():
    """A page that cuts text by UTF-16 units can leave a lone surrogate."""
    response = client.post(
        "/api/report/preview",
        content=json.dumps({**DRAFT, "text": "x\ud83c", "contact": "y\ud83c"}),
        headers={"Content-Type": "application/json"},
    )
    assert response.status_code == 200
    payload = json.loads(response.json()["body"])
    assert (payload["text"], payload["contact"]) == ("x\ufffd", "y\ufffd")


# --- Redaction ---


def test_the_text_is_scrubbed_everywhere_it_is_shown():
    token = "ab12" * 10
    typed = (
        f"C:\\Users\\{LOGIN}\\a.m4a {ARCHIVE}\\b.m4a {FORMER}\\c.m4a {NICK} {token} 😢"
    )
    data = _preview(text=typed)

    assert json.loads(data["body"])["text"] == (
        "/[REDACTED]\\a.m4a [REDACTED_DIR]\\b.m4a [REDACTED_DIR]\\c.m4a "
        "[REDACTED] [REDACTED_SECRET] 😢"
    )
    shown = [data["body"], data["text"], *_issue(data)]
    for private in (LOGIN, NICK, "架空の保管庫", "むかしの棚", token):
        assert not [s for s in shown if private in s]


def test_a_long_token_like_run_comes_back_as_the_redaction_mark():
    """What a person sees who types 40 or more letters or digits without a break."""
    data = _preview(text="x" * 4000)

    assert json.loads(data["body"])["text"] == "[REDACTED_SECRET]"
    assert data["text"].startswith("[REDACTED_SECRET]\n\nschema: 2\nkind: ")
    title, issue = _issue(data)
    assert title == "[REDACTED_SECRET]"
    assert issue.startswith("[REDACTED_SECRET]\n\nkind: problem\n")
    assert "xx" not in data["body"] + data["text"] + data["github_url"]


def test_without_a_saved_archive_folder_the_default_one_is_scrubbed(monkeypatch):
    monkeypatch.setattr(report, "_get_output_dir", lambda: None)
    monkeypatch.setattr(
        report, "get_default_output_dir", lambda: Path("/srv/既定の棚/Saka")
    )
    data = _preview(text="/srv/既定の棚/Saka/a.m4a")
    assert json.loads(data["body"])["text"] == "[REDACTED_DIR]/a.m4a"


def test_the_contact_is_sent_as_typed():
    typed = f"  {CONTACT} "
    data = _preview(contact=typed)
    assert json.loads(data["body"])["contact"] == typed
    assert typed in data["text"]


def test_the_contact_is_not_in_the_github_address():
    title, issue = _issue(_preview(contact="hana@example.com"))
    assert "hana" not in title + issue
    assert "contact" not in title + issue


def _broken(*_args, **_kwargs):
    raise RuntimeError(f"boom {NICK}")


@pytest.mark.parametrize(
    ("name", "stand_in", "cause", "error_type"),
    [
        ("_get_nicknames", lambda: None, "nicknames_unavailable", None),
        ("scrub_log_line", _broken, "scrub_failed", "RuntimeError"),
    ],
)
def test_nothing_is_built_when_the_text_cannot_be_scrubbed(
    monkeypatch, name, stand_in, cause, error_type
):
    monkeypatch.setattr(report, name, stand_in)
    with capture_logs() as logs:
        response = client.post("/api/report/preview", json=DRAFT)

    assert response.status_code == 503
    assert response.json()["code"] == "redaction_unavailable"
    assert DRAFT["text"] not in response.text
    assert len(report_payload.previews) == 0
    assert [e for e in logs if e["event"].startswith("report_")] == [
        {
            "event": "report_redaction_unavailable",
            "cause": cause,
            "error_type": error_type,
            "log_level": "warning",
        },
        {
            "event": "report_preview_refused",
            "reason": "redaction_unavailable",
            "log_level": "info",
        },
    ]


def test_nothing_is_built_without_the_login_name_and_the_home_folder(monkeypatch):
    monkeypatch.setattr(report, "_get_username", lambda: "")
    monkeypatch.setattr(report, "_home_text", lambda: "")
    with capture_logs() as logs:
        response = client.post("/api/report/preview", json=DRAFT)

    assert response.status_code == 503
    assert response.json()["code"] == "redaction_unavailable"
    assert len(report_payload.previews) == 0
    assert [e for e in logs if e["event"].startswith("report_")] == [
        {
            "event": "report_redaction_unavailable",
            "cause": "user_folder_unknown",
            "error_type": None,
            "log_level": "warning",
        },
        {
            "event": "report_preview_refused",
            "reason": "redaction_unavailable",
            "log_level": "info",
        },
    ]


@pytest.mark.parametrize(
    ("login", "home", "unreadable"),
    [("", HOME, "login_name"), (LOGIN, "", "home_folder")],
)
def test_one_of_login_name_and_home_folder_is_enough(
    monkeypatch, login, home, unreadable
):
    monkeypatch.setattr(report, "_get_username", lambda: login)
    monkeypatch.setattr(report, "_home_text", lambda: home)
    with capture_logs() as logs:
        data = _preview(text=f"{HOME}\\a.m4a 😢")

    assert json.loads(data["body"])["text"] == "/[REDACTED]\\a.m4a 😢"
    partial, built = [e for e in logs if e["event"].startswith("report_")]
    assert partial == {
        "event": "report_redaction_partial",
        "unreadable": unreadable,
        "log_level": "warning",
    }
    assert built["event"] == "report_preview_built"


def test_unreadable_earlier_archive_folders_do_not_stop_a_preview(
    monkeypatch, tmp_path
):
    """Decided for typed text only: the folder then stays as the person wrote it."""
    damaged = tmp_path / "index.db"
    damaged.write_text("壊れた索引" * 1000, encoding="utf-8")
    monkeypatch.setattr(report.memory_index, "_path", lambda: damaged)
    monkeypatch.setattr(report, "_indexed_output_dirs", INDEXED_OUTPUT_DIRS)
    typed = f"{FORMER}\\a.m4a"
    with capture_logs() as logs:
        data = _preview(text=typed)

    assert json.loads(data["body"])["text"] == typed
    failed, built = [e for e in logs if e["event"].startswith("report_")]
    assert failed == {
        "event": "report_former_dirs_read_failed_redaction_partial",
        "error_type": "DatabaseError",
        "log_level": "warning",
    }
    assert built["event"] == "report_preview_built"


# --- Refusals ---


@pytest.mark.parametrize(
    ("changes", "code"),
    [
        ({"kind": "praise"}, "invalid_kind"),
        ({"kind": ["problem"]}, "invalid_request"),
        ({"area": "messages "}, "invalid_area"),
        ({"area": None}, "invalid_request"),
        ({"locale": "ko"}, "invalid_locale"),
        ({"locale": 1}, "invalid_request"),
        ({"text": 5}, "invalid_request"),
        ({"text": None}, "invalid_request"),
        ({"text": " \n\u3000"}, "text_required"),
        ({"text": "秘" * 4001}, "text_too_long"),
        ({"contact": {"mail": "秘"}}, "invalid_request"),
        ({"contact": "秘" * 201}, "contact_too_long"),
        # Redaction makes this one longer than the limit.
        ({"text": NICK + "あ" * 3995}, "text_too_long"),
    ],
)
def test_a_refused_draft_has_a_code_and_keeps_nothing(changes, code):
    with capture_logs() as logs:
        response = client.post("/api/report/preview", json={**DRAFT, **changes})

    assert response.status_code == 400
    assert response.json() == {"detail": "Report preview refused", "code": code}
    assert len(report_payload.previews) == 0
    refused = [e for e in logs if e["event"].startswith("report_")]
    assert refused == [
        {"event": "report_preview_refused", "reason": code, "log_level": "info"}
    ]


@pytest.mark.parametrize(
    "body",
    ['["秘"]', '"秘"', "5", "null", "", '{"text": "秘', "{}", '{"text": "秘"}'],
)
def test_a_body_that_is_no_draft_is_refused_without_an_echo(body):
    with capture_logs() as logs:
        response = client.post(
            "/api/report/preview",
            content=body.encode("utf-8"),
            headers={"Content-Type": "application/json"},
        )

    assert response.status_code == 400
    assert response.json() == {
        "detail": "Report preview refused",
        "code": "invalid_request",
    }
    assert len(report_payload.previews) == 0
    assert [e for e in logs if e["event"].startswith("report_")] == [
        {
            "event": "report_preview_refused",
            "reason": "invalid_request",
            "log_level": "info",
        }
    ]
    assert "秘" not in str(logs)


@pytest.mark.parametrize("kind", ["problem", "idea"])
@pytest.mark.parametrize(
    "area", ["messages", "blogs", "memories", "backup", "sign_in", "app", "other"]
)
def test_every_kind_and_area_is_accepted(kind, area):
    payload = json.loads(_preview(kind=kind, area=area)["body"])
    assert (payload["kind"], payload["area"]) == (kind, area)


@pytest.mark.parametrize("locale", ["en", "ja", "zh-TW", "zh-CN", "yue"])
def test_every_interface_language_is_accepted(locale):
    assert json.loads(_preview(locale=locale)["body"])["locale"] == locale


def test_the_longest_text_and_contact_are_accepted():
    payload = json.loads(_preview(text="🎧" * 4000, contact="🌸" * 200)["body"])
    assert (len(payload["text"]), len(payload["contact"])) == (4000, 200)


def test_a_body_over_the_size_limit_is_refused(monkeypatch):
    assert report_payload.MAX_BODY_BYTES == 48 * 1024
    size = len(_preview()["body"].encode("utf-8"))
    report_payload.previews.clear()

    monkeypatch.setattr(report_payload, "MAX_BODY_BYTES", size)
    _preview()
    report_payload.previews.clear()

    monkeypatch.setattr(report_payload, "MAX_BODY_BYTES", size - 1)
    response = client.post("/api/report/preview", json=DRAFT)
    assert (response.status_code, response.json()["code"]) == (413, "too_large")
    assert len(report_payload.previews) == 0


# --- The readable text and the file ---


def test_the_readable_text_shows_every_fact_of_the_body():
    assert _preview(contact="@はな🌸")["text"] == (
        "ボイスが再生できません🎧\n"
        "\n"
        "schema: 2\n"
        "kind: problem\n"
        "area: messages\n"
        "app.version: 9.8.7\n"
        "app.sdk: 6.5.4\n"
        "os.name: Windows\n"
        "os.release: 11\n"
        "locale: ja\n"
        "contact: @はな🌸\n"
    )


def test_every_key_of_the_body_is_named_in_the_readable_text():
    def names(part: dict, prefix: str = "") -> list[str]:
        found: list[str] = []
        for key, value in part.items():
            inner = isinstance(value, dict)
            found += names(value, f"{prefix}{key}.") if inner else [prefix + key]
        return found

    data = _preview(contact="@はな🌸")
    text, facts = data["text"].split("\n\n")
    assert text == DRAFT["text"]  # the one value that stands without its name
    shown = [line.split(": ")[0] for line in facts.splitlines()]
    assert sorted(["text", *shown]) == sorted(names(json.loads(data["body"])))


def test_the_file_is_the_readable_text_as_an_attachment():
    data = _preview(contact=CONTACT)
    for _ in range(2):  # the webview may ask more than once
        response = client.get(f"/api/report/file/{data['id']}")
        assert response.status_code == 200
        assert response.content == data["text"].encode("utf-8")
        assert response.headers["content-type"] == "text/plain; charset=utf-8"
        assert response.headers["cache-control"] == "no-store"
        assert response.headers["x-content-type-options"] == "nosniff"
        assert response.headers["content-disposition"] == (
            'attachment; filename="sakadesk-report.txt"'
        )


def test_the_file_opens_with_the_page_cookie_and_not_without():
    """A hidden iframe sends no token header, only the page's cookie."""
    url = f"/api/report/file/{_preview()['id']}"
    window = "http://127.0.0.1:8765"  # not the pytest-only host exemption
    jar = {api_auth.TOKEN_COOKIE: api_auth.cookie_value()}
    page = TestClient(app, base_url=window, cookies=jar)

    same_origin = {"Sec-Fetch-Site": "same-origin"}
    assert page.get(url, headers=same_origin).status_code == 200
    other_site = {"Sec-Fetch-Site": "cross-site"}
    assert page.get(url, headers=other_site).status_code == 401
    assert TestClient(app, base_url=window).get(url).status_code == 401


def test_an_unknown_file_is_404():
    with capture_logs() as logs:
        response = client.get("/api/report/file/nope")
    assert (response.status_code, response.json()["code"]) == (404, "expired")
    assert {
        "event": "report_preview_expired",
        "at": "file",
        "log_level": "info",
    } in logs


# --- Keeping ---


def test_a_preview_is_kept_for_ten_minutes():
    with time_machine.travel(T0, tick=False):
        url = f"/api/report/file/{_preview()['id']}"
    with time_machine.travel(T0 + timedelta(minutes=9, seconds=59), tick=False):
        assert client.get(url).status_code == 200
    with time_machine.travel(T0 + timedelta(minutes=10), tick=False):
        assert client.get(url).status_code == 404
    assert len(report_payload.previews) == 0


def test_the_oldest_of_nine_previews_goes():
    ids = [_preview()["id"] for _ in range(9)]
    status = [client.get(f"/api/report/file/{i}").status_code for i in ids]
    assert status == [404] + [200] * 8


def test_an_expired_preview_goes_even_when_nothing_asks_again(monkeypatch):
    monkeypatch.setattr(report_payload, "PREVIEW_TTL_SECONDS", 0.05)

    async def scenario() -> None:
        await report.preview_report(dict(DRAFT))
        assert len(report_payload.previews) == 1
        while len(report_payload.previews):
            await asyncio.sleep(0.01)

    asyncio.run(asyncio.wait_for(scenario(), timeout=5))


# --- Sending is not available ---


def test_can_send_follows_the_receiving_address(monkeypatch):
    assert report.REPORT_RECEIVER_URL is None
    assert _preview()["can_send"] is False
    monkeypatch.setattr(report, "REPORT_RECEIVER_URL", "https://receiver.invalid/r")
    assert _preview()["can_send"] is True


# --- The GitHub address ---


def test_the_github_address_holds_the_text_and_the_public_facts_only():
    data = _preview(text="止まりました😢\n二行目です", contact="hana@example.com")

    parts = urlsplit(data["github_url"])
    assert f"{parts.scheme}://{parts.netloc}{parts.path}" == (
        "https://github.com/xebjhm/SakaDesk/issues/new"
    )
    assert _issue(data) == (
        "止まりました😢",
        "止まりました😢\n二行目です\n"
        "\n"
        "kind: problem\n"
        "area: messages\n"
        "app.version: 9.8.7\n"
        "app.sdk: 6.5.4\n"
        "os.name: Windows\n"
        "os.release: 11\n",
    )


def test_an_idea_is_told_from_a_problem_in_the_github_address():
    _, issue = _issue(_preview(kind="idea", area="sign_in"))
    text, facts = issue.split("\n\n")
    assert text == DRAFT["text"]
    assert facts.startswith("kind: idea\narea: sign_in\napp.version: ")


# Runs of letters short enough to be no secret; one address character each.
ASCII = "abcdefg."


@pytest.mark.parametrize("unit", ["報", "🎧", "\n報", ASCII])
def test_the_longest_text_gives_an_address_the_shell_opens(unit):
    text = (unit * 4000)[:4000].strip()
    data = _preview(text=text)

    url = data["github_url"]
    assert len(url) <= 8000
    assert nav_guard._web_url_problem(url) is None
    title, issue = _issue(data)
    assert len(title) <= 61
    shown, facts = issue.split("\n\ntext cut: " if "text cut: " in issue else "\n\n")
    if unit == ASCII:  # it fits whole
        assert len(text) == 4000
        assert shown == text
        return
    kept = len(shown) - 1
    assert shown == text[:kept] + "…"
    assert facts.startswith(f"{kept} / {len(text)}\n")
    # The longest start that fits: one more character would not.
    assert len(url) > 8000 - 14
    # The report itself is not cut.
    assert json.loads(data["body"])["text"] == text


@pytest.mark.parametrize(
    ("typed", "public"),
    [
        ("@someone 見て", "@\u200bsomeone 見て"),
        ("これは@someoneさんの話😢", "これは@\u200bsomeoneさんの話😢"),
        ("@one と @2two", "@\u200bone と @\u200b2two"),
        ("a@b.example", "a@\u200bb.example"),
        ("20時 @ 部屋 @", "20時 @ 部屋 @"),
    ],
)
def test_the_public_address_mentions_nobody(typed, public):
    data = _preview(text=typed)

    title, issue = _issue(data)
    assert title == public
    assert issue.startswith(f"{public}\n\nkind: problem\n")
    # Everything that is not public stays as typed.
    assert json.loads(data["body"])["text"] == typed
    assert data["text"].startswith(f"{typed}\n\nschema: 2\nkind: ")
    saved = client.get(f"/api/report/file/{data['id']}").content.decode("utf-8")
    assert saved == data["text"]
    assert "\u200b" not in data["body"] + data["text"]


def test_the_address_limit_counts_the_added_characters():
    text = "@a" * 2000
    data = _preview(text=text)

    url = data["github_url"]
    assert 8000 - 14 < len(url) <= 8000
    shown, facts = _issue(data)[1].split("\n\ntext cut: ")
    kept = int(facts.split(" / ")[0])
    assert shown.replace("\u200b", "") == text[:kept] + "…"
    assert shown.count("\u200b") == kept // 2


# --- Logs ---


def test_the_logs_hold_codes_and_counts_only():
    with capture_logs() as logs:
        data = _preview(contact=CONTACT)
        client.get(f"/api/report/file/{data['id']}")
        client.post("/api/report/preview", json={**DRAFT, "contact": CONTACT * 20})

    events = [e for e in logs if e["event"].startswith("report_")]
    built, served, refused = events
    assert built == {
        "event": "report_preview_built",
        "kind": "problem",
        "area": "messages",
        "body_bytes": len(data["body"].encode("utf-8")),
        "text_chars": len(DRAFT["text"]),
        "github_url_chars": len(data["github_url"]),
        "github_text_chars": len(DRAFT["text"]),
        "evicted": 0,
        "can_send": False,
        "attachment": "none",
        "attachment_cause": None,
        "error_entries": 0,
        "trail_lines": 0,
        "crash_chars": 0,
        "omitted": 0,
        "crash_chars_omitted": 0,
        "log_level": "info",
    }
    assert served == {
        "event": "report_file_served",
        "file_bytes": len(data["text"].encode("utf-8")),
        "log_level": "info",
    }
    assert refused["reason"] == "contact_too_long"
    everything = str(logs)
    for private in (DRAFT["text"], CONTACT, LOGIN, NICK, data["id"]):
        assert private not in everything


# --- The diagnostics attachment ---

FACTS = {
    "machine": {"app_version": "9.8.7", "memory_gb": 15.8, "webview": None},
    "sync": {
        "first_sync": {"hinatazaka46": "done"},
        "queue": {"paused": False, "waiting": []},
        "services": {"hinatazaka46": {"state": "running"}},
        "free_gb": 120,
    },
}
TRAIL = [f"trail {i:02d} 同期" for i in range(60)]
ERRORS = [f'[error] e{i:02d} "失敗"\n  Traceback' for i in range(15)]
CRASH_LINES = [f"frame {i} 落ちた" for i in range(8)]
CRASH = "\n".join(CRASH_LINES)
ESCAPED = ' C:\\Users\\tester\\x "引用" \x07 🌻'


def _attachment(**changes) -> report_payload.Attachment:
    parts: dict[str, Any] = {
        "facts": FACTS,
        "errors": ERRORS,
        "trail": TRAIL,
        "crash": CRASH,
        **changes,
    }
    return report_payload.Attachment(**parts)


def _body(attachment=None, text="止まりました", contact=None) -> bytes:
    draft = report_payload.check_draft("problem", "app", text, contact, "ja")
    return report_payload.build_body(draft, draft.text, "9.8.7", "6.5.4", attachment)


def _encoded(payload: dict) -> bytes:
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    return text.encode("utf-8")


def test_schema_is_2_and_the_key_order_is_fixed():
    assert report_payload.SCHEMA == 2
    plain = json.loads(_body(contact="@はな"))
    keys = ["schema", "kind", "area", "text", "contact", "app", "os", "locale"]
    assert list(plain) == keys
    assert plain["schema"] == 2

    attached = json.loads(_body(_attachment(), contact="@はな"))
    assert list(attached) == [*keys, "diagnostics"]
    assert list(attached["diagnostics"]) == [
        "facts",
        "errors",
        "trail",
        "crash",
        "omitted",
    ]
    assert attached.pop("diagnostics") == {
        "facts": FACTS,
        "errors": ERRORS,
        "trail": TRAIL,
        "crash": CRASH,
        "omitted": {"errors": 0, "trail": 0, "crash_chars": 0},
    }
    assert attached == plain


def test_attach_defaults_to_on_for_a_problem_and_off_for_an_idea():
    def attach(kind, *given):
        return report_payload.check_draft(kind, "app", "x", None, "ja", *given).attach

    assert attach("problem") is True
    assert attach("idea") is False
    assert attach("problem", None) is True
    assert attach("problem", False) is False
    assert attach("idea", True) is True


@pytest.mark.parametrize("attach", [1, 0, "true", "", [], {}])
def test_attach_must_be_a_boolean(attach):
    with pytest.raises(report_payload.ReportRefused) as refused:
        report_payload.check_draft("problem", "app", "x", None, "ja", attach)
    assert (refused.value.code, refused.value.status) == ("invalid_request", 400)


def test_a_large_attachment_is_fitted_not_refused():
    trail = [f"{i:03d} ".ljust(120, "t") for i in range(400)]
    errors = [f"{i:03d} ".ljust(600, "e") for i in range(100)]
    crash = "".join(f"{i:03d} ".ljust(99, "c") + "\n" for i in range(640))
    assert len(crash) == 64_000
    text = "報" * 4000
    given = _attachment(trail=trail, errors=errors, crash=crash)

    body = _body(given, text=text)

    assert len(body) <= 49_152
    payload = json.loads(body)
    part = payload["diagnostics"]
    assert payload["text"] == text
    assert part["facts"] == FACTS
    assert part["trail"] == trail[-40:]
    assert part["errors"] == errors[-10:]
    assert part["crash"] and crash.endswith(part["crash"])
    assert part["omitted"] == {
        "errors": 90,
        "trail": 360,
        "crash_chars": 64_000 - len(part["crash"]),
    }
    assert part["omitted"]["crash_chars"] > 0
    # The caller's own lists are left alone.
    assert (len(given.trail), len(given.errors)) == (400, 100)


@pytest.mark.parametrize(
    ("trail", "errors", "crash_lines"),
    [
        (45, 15, 8),  # 1: the trail, down to its newest 40
        (40, 15, 8),
        (40, 12, 8),  # 2: the errors, down to their newest 10
        (40, 10, 8),
        (40, 10, 4),  # 3: the crash, by halves
        (40, 10, 2),
        (40, 10, 0),
        (25, 10, 0),  # 4: the rest of the trail
        (0, 10, 0),
        (0, 4, 0),  # 5: the rest of the errors
        (0, 0, 0),
    ],
)
def test_what_is_dropped_goes_oldest_first_and_keeps_the_newest_of_each_part(
    monkeypatch, trail, errors, crash_lines
):
    """With room for exactly this much, exactly this much is kept.

    Every line holds what JSON writes longer than it is, so the sizes must be those of
    the encoded text.
    """
    all_trail = [line + ESCAPED for line in TRAIL]
    all_errors = [f"{entry}{ESCAPED}\n  {ESCAPED}" for entry in ERRORS]
    all_crash = [line + ESCAPED for line in CRASH_LINES]
    given = _attachment(trail=all_trail, errors=all_errors, crash="\n".join(all_crash))
    crash = "\n".join(all_crash[8 - crash_lines :])
    expected = json.loads(_body(given))
    expected["diagnostics"] = {
        "facts": FACTS,
        "errors": all_errors[15 - errors :],
        "trail": all_trail[60 - trail :],
        "crash": crash,
        "omitted": {
            "errors": 15 - errors,
            "trail": 60 - trail,
            "crash_chars": len(given.crash) - len(crash),
        },
    }
    room = _encoded(expected)
    monkeypatch.setattr(report_payload, "MAX_BODY_BYTES", len(room))

    assert _body(given) == room


def test_a_wrong_count_drops_more_instead_of_refusing(monkeypatch):
    """Should an item be measured too long, too little is dropped at first."""
    newest = _attachment(errors=ERRORS[-10:], trail=TRAIL[-40:])
    monkeypatch.setattr(report_payload, "MAX_BODY_BYTES", len(_body(newest)) - 1)
    with capture_logs() as logs:
        fitted = _body(_attachment())
    assert logs == []  # once is enough with the right sizes
    part = json.loads(fitted)["diagnostics"]
    assert part["crash"] and part["crash"] != CRASH

    real = report_payload._encode

    def measured_too_long(value) -> bytes:
        return real(value) + (b"x" * 10_000 if isinstance(value, str) else b"")

    monkeypatch.setattr(report_payload, "_encode", measured_too_long)
    with capture_logs() as logs:
        # The same is dropped in the same order, one item at a time.
        assert _body(_attachment()) == fitted
    assert {(e["event"], e["log_level"]) for e in logs} == {
        ("report_fit_repeated", "warning")
    }
    assert all(e["over_bytes"] > 0 for e in logs)

    # It ends also when nothing is left to drop.
    monkeypatch.setattr(report_payload, "MAX_BODY_BYTES", len(_body()) - 1)
    with pytest.raises(report_payload.ReportRefused) as refused:
        _body(_attachment())
    assert refused.value.code == "too_large"


def test_a_crash_without_a_line_start_after_its_middle(monkeypatch):
    """Cut at the last line start before the middle; one single line goes whole."""
    long_line = "x" * 1000
    given = _attachment(trail=[], errors=[], crash=f"a\n{long_line}\n")
    size = len(_body(given))

    monkeypatch.setattr(report_payload, "MAX_BODY_BYTES", size - 1)
    part = json.loads(_body(given))["diagnostics"]
    assert (part["crash"], part["omitted"]["crash_chars"]) == (f"{long_line}\n", 2)

    monkeypatch.setattr(report_payload, "MAX_BODY_BYTES", size - 10)
    part = json.loads(_body(given))["diagnostics"]
    assert (part["crash"], part["omitted"]["crash_chars"]) == ("", 1003)


def test_half_an_emoji_in_the_attachment_is_replaced_instead_of_failing():
    part = json.loads(_body(_attachment(trail=["x\ud83c"])))["diagnostics"]
    assert part["trail"] == ["x\ufffd"]


def test_the_readable_text_shows_every_part_and_says_what_was_left_out(monkeypatch):
    plain = report_payload.render_text(_body())
    whole = _attachment(errors=ERRORS[:1], trail=TRAIL[:2], crash="")
    assert report_payload.render_text(_body(whole)) == plain + (
        "\n"
        "Diagnostics\n"
        "\n"
        "This PC and sync\n"
        "machine.app_version: 9.8.7\n"
        "machine.memory_gb: 15.8\n"
        "machine.webview: null\n"
        "sync.first_sync.hinatazaka46: done\n"
        "sync.queue.paused: false\n"
        "sync.queue.waiting: []\n"
        "sync.services.hinatazaka46.state: running\n"
        "sync.free_gb: 120\n"
        "\n"
        "Recent errors\n"
        f"{ERRORS[0]}\n"
        "\n"
        "Activity trail\n"
        f"{TRAIL[0]}\n{TRAIL[1]}\n"
        "\n"
        "Last crash\n"
        "(none)\n"
    )

    # Room for 40 trail lines, 10 errors and no more than half of the crash.
    newest = _attachment(errors=ERRORS[-10:], trail=TRAIL[-40:])
    monkeypatch.setattr(report_payload, "MAX_BODY_BYTES", len(_body(newest)) - 1)
    text = report_payload.render_text(_body(_attachment()))
    assert f"{ERRORS[-1]}\n(5 older entries left out to fit)\n\nActivity" in text
    assert f"{TRAIL[-1]}\n(20 older lines left out to fit)\n\nLast crash" in text
    assert text.endswith(f"{CRASH_LINES[-1]}\n(48 older characters left out to fit)\n")


def test_the_readable_text_holds_everything_the_body_holds():
    def strings(value) -> list[str]:
        if isinstance(value, dict):
            return [s for inner in value.values() for s in strings(inner)]
        if isinstance(value, list):
            return [s for inner in value for s in strings(inner)]
        return [value] if isinstance(value, str) else []

    facts = {**FACTS, "listed": ["一つ目", {"deep": "二つ目"}]}
    body = _body(_attachment(facts=facts))
    found = strings(json.loads(body)["diagnostics"])
    assert {"一つ目", "二つ目", "running", CRASH, *TRAIL, *ERRORS} <= set(found)
    text = report_payload.render_text(body)
    assert [s for s in found if s not in text] == []


def test_the_github_address_never_carries_the_attachment():
    marked = _attachment(
        facts={"machine": {"mark": "MARKfacts"}},
        errors=["MARKerrors"],
        trail=["MARKtrail"],
        crash="MARKcrash",
    )
    body = _body(marked)
    assert body.count(b"MARK") == 4
    address = report_payload.build_github_url(body)
    assert "MARK" not in unquote(address.url)
    assert address == report_payload.build_github_url(_body())


def test_a_body_too_large_without_an_attachment_is_still_refused(monkeypatch):
    size = len(_body())
    monkeypatch.setattr(report_payload, "MAX_BODY_BYTES", size - 1)
    for attachment in (None, _attachment()):
        with pytest.raises(report_payload.ReportRefused) as refused:
            _body(attachment)
        assert (refused.value.code, refused.value.status) == ("too_large", 413)


# --- The preview builds the attachment ---

# What the page sends when nobody touched the choice.
UNDECIDED = {key: value for key, value in DRAFT.items() if key != "attach"}
STAMP = "2027-01-02T06:19:07.320541Z"


@pytest.fixture
def log_dir(tmp_path, monkeypatch) -> Path:
    """Logs of this test's own that can be scrubbed, and no Memories index."""
    logs = tmp_path / "logs"
    logs.mkdir()
    (logs / "error.log").write_text(
        f"{STAMP} [error    ] sync_failed [backend.x] room=花子\n", encoding="utf-8"
    )
    (logs / "report_trail.log").write_text('{"event": "開始"}\n', encoding="utf-8")
    (logs / "crash.log").write_text("Thread 0x01\n  止まった\n", encoding="utf-8")
    monkeypatch.setenv("SAKADESK_DATA_DIR", str(tmp_path))
    monkeypatch.setattr(report, "get_logs_dir", lambda: logs)
    monkeypatch.setattr(report, "_lost_settings", lambda: None)
    monkeypatch.setattr(report.memory_index, "_db_path", tmp_path / "index.db")
    return logs


def _post_undecided(**changes) -> tuple[dict, list]:
    """A preview of :data:`UNDECIDED`, and its ``report_`` log lines."""
    with capture_logs() as logs:
        response = client.post("/api/report/preview", json={**UNDECIDED, **changes})
    assert response.status_code == 200, response.text
    return response.json(), [e for e in logs if e["event"].startswith("report_")]


def _left_out(data: dict, built: dict, cause: str) -> None:
    """The report was built and kept whole, without diagnostics, and says so and why."""
    assert data["attachment"] == built["attachment"] == "unavailable"
    assert data["attachment_cause"] == built["attachment_cause"] == cause
    assert data["omitted"] == 0
    payload = json.loads(data["body"])
    assert payload["text"] == DRAFT["text"]
    assert "diagnostics" not in payload
    assert "Diagnostics" not in data["text"]
    assert report_payload.previews.get(data["id"]) == data["body"].encode("utf-8")


def test_a_problem_preview_carries_the_attachment_by_default(log_dir):
    data, logs = _post_undecided()

    assert (data["attachment"], data["omitted"]) == ("attached", 0)
    assert data["attachment_cause"] is None
    part = json.loads(data["body"])["diagnostics"]
    assert part["facts"]["machine"]["app_version"] == APP_VERSION
    assert set(part["facts"]) == {"machine", "sync"}
    assert part["errors"] == [f"{STAMP} [error    ] sync_failed [backend.x] room=花子"]
    assert part["trail"] == ['{"event": "開始"}']
    assert part["crash"] == "Thread 0x01\n  止まった"
    (built,) = [e for e in logs if e["event"] == "report_preview_built"]
    counts = ("attachment", "error_entries", "trail_lines", "crash_chars", "omitted")
    assert [built[key] for key in counts] == ["attached", 1, 1, len(part["crash"]), 0]
    assert "花子" not in str(logs)


@pytest.mark.parametrize(
    "changes", [{"attach": False}, {"kind": "idea"}, {"kind": "idea", "attach": False}]
)
def test_attach_false_builds_the_report_as_before(log_dir, monkeypatch, changes):
    async def gathered() -> dict:
        raise AssertionError("nothing is gathered for a report without diagnostics")

    monkeypatch.setattr(diagnostics_facts, "gather", gathered)
    data, logs = _post_undecided(**changes)

    assert (data["attachment"], data["omitted"]) == ("none", 0)
    assert data["attachment_cause"] is None
    assert "diagnostics" not in json.loads(data["body"])
    assert [e["event"] for e in logs] == ["report_preview_built"]


def test_an_idea_can_carry_the_attachment(log_dir):
    data, _ = _post_undecided(kind="idea", attach=True)
    assert data["attachment"] == "attached"
    assert "diagnostics" in json.loads(data["body"])


@pytest.mark.parametrize("attach", ["true", 1, 0, []])
def test_an_attach_that_is_no_boolean_is_refused_before_anything_is_gathered(
    monkeypatch, attach
):
    async def gathered() -> dict:
        raise AssertionError("gathered for a refused draft")

    monkeypatch.setattr(diagnostics_facts, "gather", gathered)
    with capture_logs() as logs:
        response = client.post("/api/report/preview", json={**DRAFT, "attach": attach})
    assert response.status_code == 400
    assert response.json()["code"] == "invalid_request"
    assert len(report_payload.previews) == 0
    assert [e["event"] for e in logs if e["event"].startswith("report_")] == [
        "report_preview_refused"
    ]


def test_an_attachment_that_cannot_be_scrubbed_is_left_out_and_said(log_dir, tmp_path):
    (tmp_path / "index.db").write_text("壊れた索引" * 1000, encoding="utf-8")
    data, (refused, built) = _post_undecided()

    _left_out(data, built, "former_dirs_unreadable")
    assert refused == {
        "event": "report_redaction_unavailable",
        "cause": "former_dirs_unreadable",
        "error_type": "DatabaseError",
        "log_level": "warning",
    }


def test_lost_settings_are_named_as_the_cause(log_dir, monkeypatch):
    """The dialog tells the person what to do about this one."""
    monkeypatch.setattr(report, "_lost_settings", lambda: "set_aside")
    data, (refused, built) = _post_undecided()

    _left_out(data, built, "settings_unusable")
    assert (refused["cause"], refused["reason"]) == ("settings_unusable", "set_aside")


def test_one_log_line_that_cannot_be_scrubbed_leaves_the_attachment_out(
    log_dir, monkeypatch
):
    real = report.scrub_log_line

    def picky(line, *args, **kwargs):
        if "止まった" in line:
            raise RuntimeError(line)
        return real(line, *args, **kwargs)

    monkeypatch.setattr(report, "scrub_log_line", picky)
    data, (refused, built) = _post_undecided()

    _left_out(data, built, "scrub_failed")
    assert refused["event"] == "report_redaction_unavailable"
    assert refused["cause"] == "scrub_failed"


def test_facts_that_cannot_be_gathered_leave_the_attachment_out(log_dir, monkeypatch):
    async def broken() -> dict:
        raise RuntimeError(f"boom {NICK}")

    monkeypatch.setattr(diagnostics_facts, "gather", broken)
    data, (failed, built) = _post_undecided()

    _left_out(data, built, "gather_failed")
    assert failed == {
        "event": "report_attachment_failed",
        "step": "facts",
        "error_type": "RuntimeError",
        "log_level": "warning",
    }


def test_sync_facts_that_never_come_do_not_cost_the_attachment(log_dir, monkeypatch):
    async def never() -> dict:
        await asyncio.Event().wait()
        return {}

    monkeypatch.setattr(diagnostics_facts, "sync_facts", never)
    monkeypatch.setattr(diagnostics_facts, "GATHER_TIMEOUT_S", 0.05)
    data, logs = _post_undecided()

    assert (data["attachment"], data["attachment_cause"]) == ("attached", None)
    part = json.loads(data["body"])["diagnostics"]
    assert part["facts"]["machine"]["app_version"] == APP_VERSION
    assert part["facts"]["sync"] == {}
    assert part["trail"] == ['{"event": "開始"}']
    assert [e["event"] for e in logs] == ["report_preview_built"]


def test_logs_that_cannot_be_reached_leave_the_attachment_out(log_dir, monkeypatch):
    def locked() -> Path:
        raise PermissionError(13, "Permission denied", HOME)

    monkeypatch.setattr(report, "get_logs_dir", locked)
    data, (failed, built) = _post_undecided()

    _left_out(data, built, "excerpt_failed")
    assert failed == {
        "event": "report_attachment_failed",
        "step": "excerpt",
        "error_type": "PermissionError",
        "log_level": "warning",
    }


def test_the_preview_text_is_rendered_from_the_kept_bytes(log_dir):
    data, _ = _post_undecided()

    kept = report_payload.previews.get(data["id"])
    assert kept is not None and kept == data["body"].encode("utf-8")
    assert data["text"] == report_payload.render_text(kept)
    for shown in ("Diagnostics", "room=花子", "開始", "止まった"):
        assert shown in data["text"]
        assert shown not in unquote(data["github_url"])


def test_what_was_left_out_to_fit_is_counted_without_the_crash_characters(log_dir):
    trail = "".join(f"{i:03d} {'あ' * 300}\n" for i in range(200))
    (log_dir / "report_trail.log").write_text(trail, encoding="utf-8")
    crash = "Thread 0x01\n" + "".join(f"  {i} {'い' * 80}\n" for i in range(150))
    (log_dir / "crash.log").write_text(crash, encoding="utf-8")
    data, logs = _post_undecided()

    part = json.loads(data["body"])["diagnostics"]
    assert part["omitted"]["trail"] == 160
    assert part["omitted"]["crash_chars"] > 0
    assert data["omitted"] == 160
    (built,) = [e for e in logs if e["event"] == "report_preview_built"]
    assert built["trail_lines"] == 40
    assert built["crash_chars"] == len(part["crash"])
    assert built["omitted"] == 160
    assert built["crash_chars_omitted"] == part["omitted"]["crash_chars"]
