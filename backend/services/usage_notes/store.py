"""The usage notes' one file, ``usage_notes.json`` in the app data folder.

It holds the switch, this week's flags, last week's note until it is sent, the notes the
receiver may still have, and the numbers waiting for deletion. Every access takes one
lock and blocks: call it in a worker thread.

A missing file reads as off and a read never creates it. A file that cannot be read
counts as off too and no read replaces it. Only a change the user makes does
(:func:`change` with ``by_user``): every number still legible in a damaged file is then
put on the deletion list, because the app can no longer show those notes. A file that
cannot be opened is left alone even then, and what it says is not known, not "off".
"""

from __future__ import annotations

import json
import os
import re
import tempfile
import threading
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from datetime import date, datetime, timedelta
from functools import partial
from pathlib import Path
from typing import Any, Optional

import structlog

from backend.services.platform import get_app_data_dir
from backend.services.quarantine import retry_held
from backend.services.service_utils import _replace_with_retry
from backend.services.usage_notes import flags, run_blocked_reason, schema

logger = structlog.get_logger(__name__)

FILE_NAME = "usage_notes.json"
FORMAT = 1
RECEIVER_KEEPS = timedelta(days=90)
"""How long after its week ends the receiver keeps a note."""

_ANY_ID = re.compile(r"(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])")

HELD = "held"
"""The ``trouble`` of a file that is there but cannot be opened."""

_lock = threading.Lock()
# The trouble last logged, so that a file that stays unreadable is logged once.
_logged_trouble: Optional[str] = None


class FileHeld(OSError):
    """The file is there but cannot be opened, so it must not be replaced."""


class _Damaged(ValueError):
    """The file's content is not usable; the text is a reason code."""


@dataclass(frozen=True, repr=False)
class KeptNote:
    """A finished note as the exact text that is sent.

    ``unsure`` is true from just before a request until a clear answer: the receiver may
    have the note, or get it yet.
    """

    body: str
    week: str
    id: str
    unsure: bool = False

    @property
    def until(self) -> datetime:
        """When the receiver deletes it by itself."""
        return schema.week_end(self.week) + RECEIVER_KEEPS


@dataclass(frozen=True, repr=False)
class DueNote:
    """Last week's note, the time from which it is sent and how often that failed."""

    note: KeptNote
    send_at: datetime
    failures: int = 0


@dataclass(frozen=True, repr=False)
class Forget:
    """A number the receiver is still to delete.

    ``twice``: its note may still be on its way, so one accepted request is not enough.
    ``after`` is set once the first of the two was accepted: when the second is due.
    """

    id: str
    twice: bool
    after: Optional[datetime] = None


@dataclass(frozen=True, repr=False)
class Facts:
    """What a note says apart from the week's flags."""

    version: str
    windows: str
    language: str
    switched_on: tuple[str, ...]


@dataclass(frozen=True, repr=False)
class Week:
    """A week whose note is not made yet: its flags, and the facts as last read in it."""

    week: str
    features: tuple[str, ...] = ()
    problems: tuple[str, ...] = ()
    facts: Optional[Facts] = None


@dataclass(frozen=True, repr=False)
class State:
    """The file's content. ``trouble`` (never written) says why it could not be read.

    ``last_week`` is the latest week a note was made for. ``asked_open`` is the
    receiver's last answer, which holds until ``ask_from``.
    """

    on: bool = False
    agreed_schema: Optional[int] = None
    first_sync: Optional[date] = None
    invite_answered: bool = False
    week: Optional[Week] = None
    last_week: Optional[str] = None
    due: Optional[DueNote] = None
    sent: tuple[KeptNote, ...] = ()
    forget: tuple[Forget, ...] = ()
    ask_from: Optional[datetime] = None
    asked_open: bool = False
    trouble: Optional[str] = field(default=None, compare=False)


def is_on(state: State) -> bool:
    """Turned on, for the schema this version has: a new schema needs a new consent, and
    without a schema that can be read nothing is on."""
    if not state.on:
        return False
    try:
        return state.agreed_schema == schema.load().version
    except (OSError, ValueError, KeyError, TypeError):
        return False


def _write(path: Path, data: dict[str, Any]) -> None:
    """Replace the file atomically, flushed to disk first: a power cut must not leave
    an empty one."""
    fd, tmp_path = tempfile.mkstemp(dir=path.parent, suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
            f.flush()
            os.fsync(f.fileno())
        _replace_with_retry(tmp_path, str(path))
    except BaseException:
        Path(tmp_path).unlink(missing_ok=True)
        raise


def read() -> State:
    """The file's state; off, with ``trouble``, when it cannot be read. Blocking."""
    with _lock:
        state = _read(_path())
        _tell_flags(state)
    return state


def change(update: Callable[[State], State], *, by_user: bool = False) -> State:
    """Read, apply ``update`` and write if it changed anything, in one step. Blocking.

    ``update`` runs under the lock and must not call this module's functions that
    take it. A damaged file stays as it is, and its state is returned, unless
    ``by_user`` (see the module docstring). :class:`FileHeld` is raised when the file
    cannot be opened. A failed write raises ``OSError`` and changes nothing.
    """
    with _lock:
        path = _path()
        before = _read(path)
        _tell_flags(before)  # if it was off, what waits goes before it is turned on
        if before.trouble is not None:
            if before.trouble == HELD:
                raise FileHeld(HELD)
            if not by_user:
                return before
            before = _salvage(path)
            after = update(before)
            _write(path, _to_json(after))
            logger.warning("usage_notes_file_replaced", count=len(before.forget))
        else:
            after = update(before)
            if after != before:
                _write(path, _to_json(after))
        _tell_flags(after)
    return after


def _path() -> Path:
    return get_app_data_dir() / FILE_NAME


def _tell_flags(state: State) -> None:
    if state.trouble == HELD:
        flags.store_says(on=None, noted=frozenset(), wants_sync_day=None)
        return
    week = state.week
    noted = (
        frozenset(
            [(week.week, "features", v) for v in week.features]
            + [(week.week, "problems", v) for v in week.problems]
        )
        if week is not None
        else frozenset()
    )
    flags.store_says(
        on=is_on(state) and run_blocked_reason() is None,
        noted=noted,
        wants_sync_day=(
            state.trouble is None
            and state.first_sync is None
            and not state.invite_answered
        ),
    )


def _read(path: Path) -> State:
    global _logged_trouble
    error: Exception
    try:
        raw = retry_held(partial(path.read_text, encoding="utf-8"))
        state = _from_json(raw)
    except FileNotFoundError:
        state = State()
    except OSError as e:
        state, error = State(trouble=HELD), e
    except _Damaged as e:
        state, error = State(trouble=str(e)), e
    except (ValueError, RecursionError) as e:  # not JSON, or not UTF-8
        state, error = State(trouble="not_json"), e
    if state.trouble is not None and state.trouble != _logged_trouble:
        logger.warning(
            "usage_notes_file_unreadable",
            reason=state.trouble,
            error_type=type(error).__name__,
        )
    _logged_trouble = state.trouble
    return state


def _salvage(path: Path) -> State:
    """A new state whose deletion list has every number legible in the damaged file.

    Whether the invitation was answered is lost, so it counts as answered.
    """
    text = retry_held(path.read_bytes).decode("utf-8", errors="replace")
    ids = dict.fromkeys(_ANY_ID.findall(text))
    return State(
        invite_answered=True, forget=tuple(Forget(id=i, twice=True) for i in ids)
    )


# --- the file's form ---


def _to_json(state: State) -> dict[str, Any]:
    week, due = state.week, state.due
    return {
        "format": FORMAT,
        "on": state.on,
        "agreed_schema": state.agreed_schema,
        "first_sync": state.first_sync.isoformat() if state.first_sync else None,
        "invite_answered": state.invite_answered,
        "week": week
        and {
            "week": week.week,
            "features": list(week.features),
            "problems": list(week.problems),
            "facts": week.facts and _facts_json(week.facts),
        },
        "last_week": state.last_week,
        "due": due
        and {
            **_note_json(due.note),
            "send_at": due.send_at.isoformat(),
            "failures": due.failures,
        },
        "sent": [_note_json(note) for note in state.sent],
        "forget": [
            {"id": f.id, "twice": f.twice, "after": _time_json(f.after)}
            for f in state.forget
        ],
        "ask_from": _time_json(state.ask_from),
        "asked_open": state.asked_open,
    }


def _time_json(moment: Optional[datetime]) -> Optional[str]:
    return None if moment is None else moment.isoformat()


def _facts_json(facts: Facts) -> dict[str, Any]:
    return {
        "version": facts.version,
        "windows": facts.windows,
        "language": facts.language,
        "switched_on": list(facts.switched_on),
    }


def _note_json(note: KeptNote) -> dict[str, Any]:
    return {"body": note.body, "unsure": note.unsure}


def _from_json(text: str) -> State:
    """The state in ``text``. Raises ``ValueError``; never drops a part it cannot read."""
    raw = json.loads(text)
    if not isinstance(raw, dict):
        raise _Damaged("not_object")
    if raw.get("format") != FORMAT:
        raise _Damaged("format")
    try:
        week, due, first_sync = raw["week"], raw["due"], raw["first_sync"]
        last_week = raw["last_week"]
        agreed = raw["agreed_schema"]
        if agreed is not None and type(agreed) is not int:
            raise ValueError
        return State(
            on=_bool(raw["on"]),
            agreed_schema=agreed,
            first_sync=None if first_sync is None else date.fromisoformat(first_sync),
            invite_answered=_bool(raw["invite_answered"]),
            week=None
            if week is None
            else Week(
                _week(week["week"]),
                _texts(week["features"]),
                _texts(week["problems"]),
                _maybe_facts(week["facts"]),
            ),
            last_week=None if last_week is None else _week(last_week),
            due=None
            if due is None
            else DueNote(
                _kept_note(due), _moment(due["send_at"]), _count(due["failures"])
            ),
            sent=tuple(_kept_note(note) for note in raw["sent"]),
            forget=tuple(
                Forget(_id(f["id"]), _bool(f["twice"]), _maybe_moment(f["after"]))
                for f in raw["forget"]
            ),
            ask_from=_maybe_moment(raw["ask_from"]),
            asked_open=_bool(raw["asked_open"]),
        )
    except (ValueError, KeyError, TypeError, AttributeError):
        # The error is dropped: it can hold a piece of the content.
        raise _Damaged("content") from None


def _bool(value: Any) -> bool:
    if not isinstance(value, bool):
        raise ValueError
    return value


def _count(value: Any) -> int:
    if type(value) is not int:
        raise ValueError
    return value


def _text(value: Any) -> str:
    if not isinstance(value, str):
        raise ValueError
    return value


def _maybe_facts(raw: Any) -> Optional[Facts]:
    if raw is None:
        return None
    return Facts(
        _text(raw["version"]),
        _text(raw["windows"]),
        _text(raw["language"]),
        _texts(raw["switched_on"]),
    )


def _texts(value: Any) -> tuple[str, ...]:
    if not isinstance(value, list) or not all(isinstance(v, str) for v in value):
        raise ValueError
    return tuple(value)


def _week(value: Any) -> str:
    if not schema.is_week(value):
        raise ValueError
    return str(value)


def _id(value: Any) -> str:
    if not isinstance(value, str) or not schema.ID_RE.fullmatch(value):
        raise ValueError
    return value


def _moment(value: Any) -> datetime:
    moment = datetime.fromisoformat(value)
    if moment.tzinfo is None:
        raise ValueError
    return moment


def _maybe_moment(value: Any) -> Optional[datetime]:
    return None if value is None else _moment(value)


def _kept_note(raw: Any) -> KeptNote:
    return replace(kept_note(raw["body"]), unsure=_bool(raw["unsure"]))


def kept_note(body: str) -> KeptNote:
    """``body`` with its week and number. Its other fields are not checked: a note of an
    earlier schema stays readable."""
    note = json.loads(body)
    return KeptNote(body=body, week=_week(note["week"]), id=_id(note["id"]))


def reset_for_tests() -> None:
    """Test-only: log an unreadable file again."""
    global _logged_trouble
    _logged_trouble = None
