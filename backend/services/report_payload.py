"""The problem report a person writes: its payload, its previews and its readable form.

The payload (schema 1) is built once, as bytes, by :func:`build_body`. Those bytes
are kept in memory under a random id (:data:`previews`), and everything shown or
handed out is derived from them: the JSON of the preview, the readable text
(:func:`render_text`) and the public GitHub address (:func:`build_github_url`).

This module does not redact. The caller scrubs the person's text between
:func:`check_draft` and :func:`build_body`; the contact is kept as typed. Refusals
carry a code, never a value the person typed.
"""

from __future__ import annotations

import json
import platform
import re
import secrets
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass, field
from typing import Any, Optional
from urllib.parse import quote, urlencode

import structlog

logger = structlog.get_logger(__name__)

SCHEMA = 1
KINDS = ("problem", "idea")
AREAS = ("messages", "blogs", "memories", "backup", "sign_in", "app", "other")
LOCALES = ("en", "ja", "zh-TW", "zh-CN", "yue")

MAX_TEXT_CHARS = 4000
MAX_CONTACT_CHARS = 200
MAX_BODY_BYTES = 48 * 1024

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
    """The checked input. ``text`` is trimmed; ``contact`` is as typed or ``None``."""

    kind: str
    area: str
    locale: str
    text: str = field(repr=False)
    contact: Optional[str] = field(repr=False)


def _encodable(text: str) -> str:
    """``text`` with each lone surrogate, which UTF-8 cannot carry, as U+FFFD.

    A length limit in the page can cut an emoji in half and leave one.
    """
    return _SURROGATE.sub("\ufffd", text)


def check_draft(kind: Any, area: Any, text: Any, contact: Any, locale: Any) -> Draft:
    """The input as a :class:`Draft`, or :class:`ReportRefused` with a code.

    Lengths are counted in Unicode code points: the text after trimming, the
    contact as typed. A contact that is absent, empty or blank becomes ``None``.
    A field of the wrong type, or a missing one other than the contact, is
    ``invalid_request``.
    """
    if not all(isinstance(value, str) for value in (kind, area, text, locale)):
        raise ReportRefused("invalid_request")
    if contact is not None and not isinstance(contact, str):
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
        kind=kind, area=area, locale=locale, text=trimmed, contact=kept_contact
    )


def os_facts() -> dict[str, str]:
    """The operating system's name and release, as ``platform`` gives them."""
    return {"name": platform.system(), "release": platform.release()}


def build_body(
    draft: Draft, scrubbed_text: str, app_version: str, sdk_version: str
) -> bytes:
    """The payload as UTF-8 JSON: fixed key order, no ASCII escaping, no spaces.

    ``scrubbed_text`` is sent in place of ``draft.text``. Redaction can lengthen
    a text; one that then exceeds :data:`MAX_TEXT_CHARS` is refused like a text
    typed too long. A body over :data:`MAX_BODY_BYTES` is refused with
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
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode(
        "utf-8"
    )
    if len(body) > MAX_BODY_BYTES:
        raise ReportRefused("too_large", 413)
    return body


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


def render_text(body: bytes) -> str:
    """The whole kept payload as readable text (the copy and the saved file)."""
    return _render(json.loads(body), public=False)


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
    schema, the locale and the contact field are never in it. When the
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
