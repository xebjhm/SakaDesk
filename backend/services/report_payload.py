"""The problem report a person writes: its payload, its previews and its readable form.

The payload (schema 2) is built once, as bytes, by :func:`build_body`. It can carry
a diagnostics :class:`Attachment`, whose oldest log lines are dropped until the body
fits (:func:`_fit`). Those bytes are kept in memory under a random id
(:data:`previews`), and everything shown or handed out is derived from them: the JSON
of the preview, the readable text (:func:`render_text`) and the public GitHub address
(:func:`build_github_url`).

This module does not redact. The caller scrubs the person's text between
:func:`check_draft` and :func:`build_body`, and hands over an attachment that is
already scrubbed; the contact is kept as typed. Refusals carry a code, never a value
the person typed.
"""

from __future__ import annotations

import json
import platform
import re
import secrets
import threading
import time
from collections import OrderedDict
from collections.abc import Iterable
from dataclasses import dataclass, field
from typing import Any, Optional
from urllib.parse import quote, urlencode

import structlog

logger = structlog.get_logger(__name__)

SCHEMA = 2
KINDS = ("problem", "idea")
AREAS = ("messages", "blogs", "memories", "backup", "sign_in", "app", "other")
LOCALES = ("en", "ja", "zh-TW", "zh-CN", "yue")

MAX_TEXT_CHARS = 4000
MAX_CONTACT_CHARS = 200
MAX_BODY_BYTES = 48 * 1024

KEPT_TRAIL_LINES = 40
"""Newest trail lines that go only after the crash text (:func:`_fit`)."""
KEPT_ERROR_ENTRIES = 10
"""Newest error entries that go last of all (:func:`_fit`)."""

PREVIEW_TTL_SECONDS = 10 * 60
MAX_PREVIEWS = 8

NEW_ISSUE_URL = "https://github.com/xebjhm/SakaDesk/issues/new"
MAX_GITHUB_URL_CHARS = 8000
"""Longest address built. The desktop shell refuses one over 8192 characters
(``nav_guard.MAX_URL_LENGTH``)."""
MAX_TITLE_CHARS = 60
CUT_MARK = "\u2026"

_SURROGATE = re.compile("[\ud800-\udfff]")
_MENTION = re.compile(r"@(?=[^\W_])")


class ReportRefused(Exception):
    """No payload was built. ``code`` says why; ``status`` is the HTTP status."""

    def __init__(self, code: str, status: int = 400) -> None:
        super().__init__(code)
        self.code = code
        self.status = status


@dataclass(frozen=True)
class Draft:
    """The checked input. ``text`` is trimmed; ``contact`` is as typed or ``None``.

    ``attach`` says whether the person wants the diagnostics attached.
    """

    kind: str
    area: str
    locale: str
    text: str = field(repr=False)
    contact: Optional[str] = field(repr=False)
    attach: bool


@dataclass(frozen=True)
class Attachment:
    """A report's scrubbed diagnostics; ``errors`` and ``trail`` are oldest first."""

    facts: dict[str, Any] = field(repr=False)
    errors: list[str] = field(repr=False)
    trail: list[str] = field(repr=False)
    crash: str = field(repr=False)


def _encodable(text: str) -> str:
    """``text`` with each lone surrogate, which UTF-8 cannot carry, as U+FFFD.

    A length limit in the page can cut an emoji in half and leave one.
    """
    return _SURROGATE.sub("\ufffd", text)


def check_draft(
    kind: Any, area: Any, text: Any, contact: Any, locale: Any, attach: Any = None
) -> Draft:
    """The input as a :class:`Draft`, or :class:`ReportRefused` with a code.

    Lengths are counted in Unicode code points: the text after trimming, the
    contact as typed. A contact that is absent, empty or blank becomes ``None``.
    An absent ``attach`` means yes for a problem and no for an idea. A field of the
    wrong type, or a missing one other than the contact and ``attach``, is
    ``invalid_request``.
    """
    if not all(isinstance(value, str) for value in (kind, area, text, locale)):
        raise ReportRefused("invalid_request")
    if contact is not None and not isinstance(contact, str):
        raise ReportRefused("invalid_request")
    if attach is not None and not isinstance(attach, bool):
        raise ReportRefused("invalid_request")
    if kind not in KINDS:
        raise ReportRefused("invalid_kind")
    if area not in AREAS:
        raise ReportRefused("invalid_area")
    if locale not in LOCALES:
        raise ReportRefused("invalid_locale")
    trimmed = _encodable(text.strip())
    if not trimmed:
        raise ReportRefused("text_required")
    if len(trimmed) > MAX_TEXT_CHARS:
        raise ReportRefused("text_too_long")
    if contact is not None and len(contact) > MAX_CONTACT_CHARS:
        raise ReportRefused("contact_too_long")
    kept_contact = _encodable(contact) if contact and contact.strip() else None
    return Draft(
        kind=kind,
        area=area,
        locale=locale,
        text=trimmed,
        contact=kept_contact,
        attach=kind == "problem" if attach is None else attach,
    )


def os_facts() -> dict[str, str]:
    """The operating system's name and release, as ``platform`` gives them."""
    return {"name": platform.system(), "release": platform.release()}


def _encode(value: Any) -> bytes:
    """``value`` as UTF-8 JSON without spaces or ASCII escaping (:func:`_encodable`)."""
    text = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    return _encodable(text).encode("utf-8")


def _count_omitted(diagnostics: dict[str, Any], name: str, count: int) -> int:
    """Add ``count`` to one ``omitted`` number; return how many digits it grew by."""
    omitted = diagnostics["omitted"]
    before = len(str(omitted[name]))
    omitted[name] += count
    return len(str(omitted[name])) - before


def _drop_oldest(diagnostics: dict[str, Any], name: str, keep: int, over: int) -> int:
    """Drop the oldest items of one list while ``over`` is above 0 and more than
    ``keep`` are left; return the bytes the body is still over by."""
    items = diagnostics[name]
    dropped = 0
    while over > 0 and len(items) - dropped > keep:
        comma = 1 if len(items) - dropped > 1 else 0
        over -= len(_encode(items[dropped])) + comma
        over += _count_omitted(diagnostics, name, 1)
        dropped += 1
    del items[:dropped]
    return over


def _cut_crash(diagnostics: dict[str, Any], over: int) -> int:
    """Cut the crash text to its later half while ``over`` is above 0 and text is
    left; return the bytes the body is still over by.

    Each cut is at the first line start at or after the middle, or else at the last
    one before it. A text of one line is dropped whole.
    """
    crash = diagnostics["crash"]
    while over > 0 and crash:
        last = len(crash) - 1  # a line end here starts no further line
        newline = crash.find("\n", max(len(crash) // 2 - 1, 0), last)
        if newline < 0:
            newline = crash.rfind("\n", 0, last)
        cut = newline + 1 if newline >= 0 else len(crash)
        over -= len(_encode(crash[:cut])) - 2  # without the quotes
        over += _count_omitted(diagnostics, "crash_chars", cut)
        crash = crash[cut:]
    diagnostics["crash"] = crash
    return over


def _shorten(diagnostics: dict[str, Any], over: int) -> None:
    """Drop ``over`` bytes of log text in the order :func:`_fit` gives, or all of it.

    Each dropped item is measured once; the body is not encoded again here.
    """
    over = _drop_oldest(diagnostics, "trail", KEPT_TRAIL_LINES, over)
    over = _drop_oldest(diagnostics, "errors", KEPT_ERROR_ENTRIES, over)
    over = _cut_crash(diagnostics, over)
    over = _drop_oldest(diagnostics, "trail", 0, over)
    _drop_oldest(diagnostics, "errors", 0, over)


def _fit(payload: dict[str, Any]) -> bytes:
    """``payload`` encoded in at most :data:`MAX_BODY_BYTES`.

    While the body is over the limit, its ``diagnostics`` (changed in place) lose, in
    this order:

    1. the oldest trail line, until :data:`KEPT_TRAIL_LINES` remain;
    2. the oldest error entry, until :data:`KEPT_ERROR_ENTRIES` remain;
    3. the earlier half of the crash text, until it is empty (:func:`_cut_crash`);
    4. the remaining trail lines, oldest first;
    5. the remaining error entries, oldest first.

    ``omitted`` counts the lines, the entries and the crash characters dropped. Once
    is enough when what was dropped is measured right. Should the body still be over
    the limit, ``report_fit_repeated`` (``over_bytes``) is logged as a warning and the
    same is done again, until the body fits or none of the five is left. The person's
    text, the contact and the facts are never cut: a body then still over the limit,
    or one over it without ``diagnostics``, is refused with ``too_large``.
    """
    body = _encode(payload)
    diagnostics = payload.get("diagnostics")
    shortened = False
    while (
        len(body) > MAX_BODY_BYTES
        and diagnostics is not None
        and (diagnostics["trail"] or diagnostics["errors"] or diagnostics["crash"])
    ):
        over = len(body) - MAX_BODY_BYTES
        if shortened:
            logger.warning("report_fit_repeated", over_bytes=over)
        _shorten(diagnostics, over)
        shortened = True
        body = _encode(payload)
    if len(body) > MAX_BODY_BYTES:
        raise ReportRefused("too_large", 413)
    return body


def build_body(
    draft: Draft,
    scrubbed_text: str,
    app_version: str,
    sdk_version: str,
    attachment: Optional[Attachment] = None,
) -> bytes:
    """The payload as UTF-8 JSON: fixed key order, no ASCII escaping, no spaces.

    ``scrubbed_text`` is sent in place of ``draft.text``. Redaction can lengthen
    a text; one that then exceeds :data:`MAX_TEXT_CHARS` is refused like a text
    typed too long. ``attachment``, when given, becomes the last key,
    ``diagnostics``, whatever ``draft.attach`` says; it is shortened to fit
    :data:`MAX_BODY_BYTES` (:func:`_fit`). A body that cannot fit is refused with
    ``too_large``.
    """
    if len(scrubbed_text) > MAX_TEXT_CHARS:
        raise ReportRefused("text_too_long")
    payload: dict[str, Any] = {
        "schema": SCHEMA,
        "kind": draft.kind,
        "area": draft.area,
        "text": scrubbed_text,
    }
    if draft.contact is not None:
        payload["contact"] = draft.contact
    payload["app"] = {"version": app_version, "sdk": sdk_version}
    payload["os"] = os_facts()
    payload["locale"] = draft.locale
    if attachment is not None:
        payload["diagnostics"] = {
            "facts": attachment.facts,
            "errors": list(attachment.errors),
            "trail": list(attachment.trail),
            "crash": attachment.crash,
            "omitted": {"errors": 0, "trail": 0, "crash_chars": 0},
        }
    return _fit(payload)


def _without_mentions(text: str) -> str:
    """``text`` with a zero-width space after each ``@`` before a letter or digit.

    GitHub notifies the account an ``@name`` names; with the space between them it
    reads the same and names nobody. An e-mail-like ``a@b.example`` gets one too,
    which is fine: only the public address uses this.
    """
    return _MENTION.sub("@\u200b", text)


def _render(
    payload: dict[str, Any], *, public: bool, keep: Optional[int] = None
) -> str:
    """The person's text, a blank line, then one ``name: value`` line per fact.

    The diagnostics are never part of it (:func:`render_text` adds them).

    The names are the payload's own keys, the same in every language. ``public``
    leaves only the kind, the area and the versions (app, SDK, operating system) as
    facts and defuses the text's mentions (:func:`_without_mentions`). ``keep`` cuts
    the text to that many characters plus :data:`CUT_MARK`, and a ``text cut``
    line then gives the kept and the full length.
    """
    text = payload["text"]
    facts: list[tuple[str, Any]] = []
    if keep is not None and keep < len(text):
        facts.append(("text cut", f"{keep} / {len(text)}"))
        text = text[:keep] + CUT_MARK
    if public:
        text = _without_mentions(text)
    if not public:
        facts.append(("schema", payload["schema"]))
    facts += [
        ("kind", payload["kind"]),
        ("area", payload["area"]),
        ("app.version", payload["app"]["version"]),
        ("app.sdk", payload["app"]["sdk"]),
        ("os.name", payload["os"]["name"]),
        ("os.release", payload["os"]["release"]),
    ]
    if not public:
        facts.append(("locale", payload["locale"]))
        if "contact" in payload:
            facts.append(("contact", payload["contact"]))
    lines = "\n".join(f"{name}: {value}" for name, value in facts)
    return f"{text}\n\n{lines}\n"


def _fact_lines(value: Any, name: str = "") -> list[str]:
    """One ``name: value`` line per fact, nested keys and list positions dotted.

    A string stands as it is; any other value, an empty object or list too, as JSON.
    """
    if isinstance(value, (dict, list)) and value:
        items: Iterable[tuple[Any, Any]] = (
            value.items() if isinstance(value, dict) else enumerate(value)
        )
        prefix = f"{name}." if name else ""
        return [
            line
            for key, inner in items
            for line in _fact_lines(inner, f"{prefix}{key}")
        ]
    if not name:
        return []
    shown = value if isinstance(value, str) else json.dumps(value)
    return [f"{name}: {shown}"]


def _render_diagnostics(diagnostics: dict[str, Any]) -> str:
    """The attachment as readable text: a heading, then one headed section per part.

    The headings are English in every language, for the person who reads the report.
    An empty part says ``(none)``; a shortened one ends with how much was left out,
    counted in entries for the errors, in lines for the trail and in characters for
    the crash text.
    """
    omitted = diagnostics["omitted"]
    crash = diagnostics["crash"]
    parts: list[tuple[str, list[str], int, str]] = [
        ("This PC and sync", _fact_lines(diagnostics["facts"]), 0, "lines"),
        ("Recent errors", diagnostics["errors"], omitted["errors"], "entries"),
        ("Activity trail", diagnostics["trail"], omitted["trail"], "lines"),
        (
            "Last crash",
            [crash] if crash else [],
            omitted["crash_chars"],
            "characters",
        ),
    ]
    sections = ["Diagnostics"]
    for heading, lines, left_out, unit in parts:
        shown = [heading, *(lines or ["(none)"])]
        if left_out:
            shown.append(f"({left_out} older {unit} left out to fit)")
        sections.append("\n".join(shown))
    return "\n\n".join(sections) + "\n"


def render_text(body: bytes) -> str:
    """The whole kept payload as readable text (the copy and the saved file).

    The diagnostics, when the payload has them, follow the other facts after a blank
    line (:func:`_render_diagnostics`).
    """
    payload = json.loads(body)
    text = _render(payload, public=False)
    if "diagnostics" in payload:
        text += "\n" + _render_diagnostics(payload["diagnostics"])
    return text


@dataclass(frozen=True)
class GithubAddress:
    """The new-issue address and how many characters of the text it carries."""

    url: str = field(repr=False)
    text_chars: int


def build_github_url(body: bytes) -> GithubAddress:
    """The public repository's new-issue address for the kept payload.

    The title is the text's first line, cut to :data:`MAX_TITLE_CHARS`; the issue
    body is the text, the kind, the area and the versions (:func:`_render`,
    ``public``). Neither can mention an account (:func:`_without_mentions`). The
    schema, the locale, the contact field and the diagnostics are never in it. When the
    percent-encoded address would exceed :data:`MAX_GITHUB_URL_CHARS`, the text is
    cut to the longest start that fits.
    """
    payload = json.loads(body)
    text = payload["text"]
    title = text.splitlines()[0]
    if len(title) > MAX_TITLE_CHARS:
        title = title[:MAX_TITLE_CHARS] + CUT_MARK
    title = _without_mentions(title)

    def address(keep: int) -> str:
        issue = _render(payload, public=True, keep=keep)
        query = urlencode({"title": title, "body": issue}, quote_via=quote)
        return f"{NEW_ISSUE_URL}?{query}"

    url = address(len(text))
    if len(url) <= MAX_GITHUB_URL_CHARS:
        return GithubAddress(url=url, text_chars=len(text))
    low, high = 0, len(text) - 1
    while low < high:
        middle = (low + high + 1) // 2
        if len(address(middle)) <= MAX_GITHUB_URL_CHARS:
            low = middle
        else:
            high = middle - 1
    return GithubAddress(url=address(low), text_chars=low)


class PreviewStore:
    """The kept payload bytes by random id, in memory only (thread-safe).

    At most :data:`MAX_PREVIEWS`, the oldest dropped first, each for
    :data:`PREVIEW_TTL_SECONDS`. Expired entries are dropped on every ``put`` and
    ``get``; ``discard`` lets the caller drop one earlier or on a timer.
    """

    def __init__(self) -> None:
        self._entries: OrderedDict[str, tuple[bytes, float]] = OrderedDict()
        self._lock = threading.Lock()

    def _drop_expired(self, now: float) -> None:
        expired = [
            preview_id
            for preview_id, (_, kept_at) in self._entries.items()
            if now - kept_at >= PREVIEW_TTL_SECONDS
        ]
        for preview_id in expired:
            del self._entries[preview_id]
        if expired:
            logger.info("report_preview_expired", at="access", count=len(expired))

    def put(self, body: bytes) -> tuple[str, int]:
        """Keep ``body``; return its id and how many older previews were dropped
        to make room."""
        preview_id = secrets.token_urlsafe(32)
        now = time.time()
        with self._lock:
            self._drop_expired(now)
            evicted = 0
            while len(self._entries) >= MAX_PREVIEWS:
                self._entries.popitem(last=False)
                evicted += 1
            self._entries[preview_id] = (body, now)
        return preview_id, evicted

    def get(self, preview_id: str) -> Optional[bytes]:
        """The kept bytes, or ``None`` when the id is unknown or expired. The
        entry stays until it expires."""
        with self._lock:
            self._drop_expired(time.time())
            entry = self._entries.get(preview_id)
        return entry[0] if entry else None

    def discard(self, preview_id: str) -> bool:
        """Drop one preview now; ``False`` when it was not kept any more."""
        with self._lock:
            return self._entries.pop(preview_id, None) is not None

    def __len__(self) -> int:
        with self._lock:
            return len(self._entries)

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()


previews = PreviewStore()
