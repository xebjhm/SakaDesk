"""What a usage note may hold: the lists in ``data/usage/schema.json``, and its weeks."""

from __future__ import annotations

import json
import re
import sys
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path
from typing import Any

BUNDLE_DIR = "data/usage"
FILE_NAME = "schema.json"
MAX_NOTE_BYTES = 2048

ID_RE = re.compile(r"[0-9a-f]{32}")
VERSION_RE = re.compile(r"[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}")
_WEEK_RE = re.compile(r"([0-9]{4})-W([0-9]{2})")
_NOTE_KEYS = (
    "schema",
    "week",
    "id",
    "version",
    "windows",
    "language",
    "features",
    "problems",
)


class NoteRefused(ValueError):
    """A note that must not be kept or sent; the text is a reason code."""


@dataclass(frozen=True)
class Schema:
    """The allowed values, in the order a note lists them."""

    version: int
    windows: tuple[str, ...]
    languages: tuple[str, ...]
    features: tuple[str, ...]
    problems: tuple[str, ...]


def schema_path() -> Path:
    """``<_MEIPASS>/data/usage/schema.json`` when frozen, else the repository's file."""
    base = getattr(sys, "_MEIPASS", None)
    root = Path(base) if base else Path(__file__).resolve().parents[3]
    return root / BUNDLE_DIR / FILE_NAME


@lru_cache(maxsize=1)
def load() -> Schema:
    """The schema, read once. Raises ``OSError``, ``ValueError``, ``KeyError`` or
    ``TypeError`` when the file cannot be used."""
    raw = json.loads(schema_path().read_text(encoding="utf-8"))
    return Schema(
        version=int(raw["schema"]),
        windows=tuple(raw["windows"]),
        languages=tuple(raw["languages"]),
        features=tuple(raw["features"]),
        problems=tuple(raw["problems"]),
    )


def in_order(values: Iterable[str], allowed: tuple[str, ...]) -> list[str]:
    """The ``allowed`` ones among ``values``, each once, in the order of ``allowed``."""
    present = set(values)
    return [value for value in allowed if value in present]


def encode(note: Mapping[str, Any]) -> str:
    """The note as the text that is sent, after checking every field of it.

    Raises :class:`NoteRefused` with the name of the first field that is not allowed.
    """
    known = load()
    if tuple(note) != _NOTE_KEYS:
        raise NoteRefused("fields")
    if note["schema"] != known.version:
        raise NoteRefused("schema")
    if not is_week(note["week"]):
        raise NoteRefused("week")
    if not _matches(ID_RE, note["id"]):
        raise NoteRefused("id")
    if not _matches(VERSION_RE, note["version"]):
        raise NoteRefused("version")
    if note["windows"] not in known.windows:
        raise NoteRefused("windows")
    if note["language"] not in known.languages:
        raise NoteRefused("language")
    for name, allowed in (("features", known.features), ("problems", known.problems)):
        if note[name] != in_order(note[name], allowed):
            raise NoteRefused(name)
    text = json.dumps(note, ensure_ascii=False, separators=(",", ":"))
    if len(text.encode("utf-8")) > MAX_NOTE_BYTES:
        raise NoteRefused("size")
    return text


def _matches(pattern: re.Pattern[str], value: Any) -> bool:
    return isinstance(value, str) and pattern.fullmatch(value) is not None


# --- weeks: ISO weeks in UTC, written ``2026-W53`` ---


def week_of(moment: datetime) -> str:
    """The week ``moment`` (an aware datetime) lies in."""
    year, week, _ = moment.astimezone(timezone.utc).isocalendar()
    return f"{year:04d}-W{week:02d}"


def week_end(week: str) -> datetime:
    """The first moment after ``week``. Raises ``ValueError`` for no such week."""
    match = _WEEK_RE.fullmatch(week)
    if match is None:
        raise ValueError("week")
    monday = date.fromisocalendar(int(match[1]), int(match[2]), 1)
    start = datetime(monday.year, monday.month, monday.day, tzinfo=timezone.utc)
    return start + timedelta(days=7)


def next_week(week: str) -> str:
    """The week after ``week``."""
    return week_of(week_end(week))


def is_week(value: Any) -> bool:
    """Whether ``value`` names a week that exists."""
    if not isinstance(value, str):
        return False
    try:
        week_end(value)
    except (ValueError, OverflowError):
        return False
    return True
