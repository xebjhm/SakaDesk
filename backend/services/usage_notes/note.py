"""Making the week's note, and every change to the kept state. All of it blocks."""

from __future__ import annotations

import json
import secrets
import sys
from collections.abc import Callable, Collection
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional

import structlog

from backend.services import autostart, settings_store, usage_notes
from backend.services.i18n import resolve_ui_language
from backend.services.shutdown_state import is_shutting_down
from backend.services.usage_notes import flags, schema, store
from backend.services.usage_notes.store import (
    DueNote,
    Facts,
    Forget,
    KeptNote,
    State,
    Week,
)
from backend.version import APP_VERSION

logger = structlog.get_logger(__name__)

INVITE_AFTER = timedelta(days=14)
FORGET_AGAIN_AFTER = timedelta(hours=1)
"""How long after an accepted deletion the second one goes out, for a note that may have
been overtaken by the first."""

SEND_AFTER_S = (2 * 60.0, 30 * 60.0)
"""A note is sent at a random moment this long after it is made. It is made in the first
run of the new week, and people who open the app rarely must be counted too."""
RETRY_SOON_S = (15 * 60.0, 60 * 60.0)
RETRY_S = (3600.0, 6 * 3600.0)
ASK_EVERY = timedelta(hours=6)
"""How long a clear answer of the receiver to whether it takes notes holds."""
CLOCK_BEHIND = timedelta(weeks=4)
"""A kept week that ends later than this from now came from a wrong clock."""
SENT_KEPT = 26
"""Sent notes kept, one a week: more than the receiver's 90 days, whatever the clock says."""

FIRST_WINDOWS_11_BUILD = 22000

# The features that are switches, and the setting each is read from. ``autostart`` is
# not here: Windows itself is asked.
SWITCHES = {
    "blog_backup": "blogs_full_backup",
    "incoming_call": "incoming_call_enabled",
    "notifications": "notifications_enabled",
    "tray": "close_to_tray",
}
SWITCH_FEATURES = frozenset({*SWITCHES, "autostart"})

uniform = secrets.SystemRandom().uniform


def _now() -> datetime:
    return datetime.now(timezone.utc)


def available() -> bool:
    """Whether this copy of the app can take part at all: there is a receiver address,
    the schema can be read and the version has the form a note needs."""
    if usage_notes.RECEIVER_URL is None:
        return False
    return can_build()


def may_record() -> bool:
    """Whether this run may note anything down."""
    return usage_notes.run_blocked_reason() is None and available()


def later(seconds: tuple[float, float]) -> datetime:
    """A random moment between so many seconds from now."""
    return _now() + timedelta(seconds=uniform(*seconds))


def can_build() -> bool:
    """Whether a note can be made; logs the reason when it cannot."""
    try:
        schema.load()
    except (OSError, ValueError, KeyError, TypeError) as e:
        logger.error("usage_notes_schema_unreadable", error_type=type(e).__name__)
        return False
    if not schema.VERSION_RE.fullmatch(APP_VERSION):
        logger.info("usage_notes_skipped", reason="version_form")
        return False
    return True


# --- reading the app ---


def gather(kept: Optional[Facts] = None) -> Facts:
    """Read the version, Windows, the language and the switches as they are now.

    When neither the page nor the installer stored a language, it says ``en``, which the
    app's own backend texts fall back to; the page may then be showing another one.
    When the settings cannot be read, the language and switches are those of ``kept``,
    the facts already kept for this week.
    """
    try:
        settings: Optional[dict[str, Any]] = settings_store.read_config_sync()
    except Exception as e:
        logger.warning("usage_notes_settings_unread", error_type=type(e).__name__)
        settings = None
        if kept is not None:
            return replace(kept, version=APP_VERSION, windows=windows_version())
    on = [
        feature
        for feature, key in SWITCHES.items()
        if settings is not None and settings.get(key) is True
    ]
    # ``unknown`` and ``unmanaged`` (not an installed build) are left out as well.
    state = autostart.state(
        frozen=bool(getattr(sys, "frozen", False)), exe=Path(sys.executable)
    )
    if state == autostart.STATE_ON:
        on.append("autostart")
    language = resolve_ui_language(settings or {})
    return Facts(
        version=APP_VERSION,
        windows=windows_version(),
        language=language if language in schema.load().languages else "en",
        switched_on=tuple(on),
    )


def windows_version() -> str:
    """``10``, ``11`` or ``other`` (also off Windows)."""
    read = getattr(sys, "getwindowsversion", None)
    if read is None:
        return "other"
    found = read()
    if found.major != 10:
        return "other"
    return "11" if found.build >= FIRST_WINDOWS_11_BUILD else "10"


# --- the note ---


def _fields(week: Week, facts: Facts, note_id: Optional[str]) -> dict[str, Any]:
    """The note's fields in the order they are sent."""
    known = schema.load()
    return {
        "schema": known.version,
        "week": week.week,
        "id": note_id,
        "version": facts.version,
        "windows": facts.windows,
        "language": facts.language,
        "features": schema.in_order(
            (*week.features, *facts.switched_on), known.features
        ),
        "problems": schema.in_order(week.problems, known.problems),
    }


def preview() -> dict[str, Any]:
    """This week's note so far. Its ``id`` is ``None``: the note is made when the week
    ends. While nothing is recorded it has the switches and no flags.

    While on, the facts shown are also the ones kept for the note.
    """
    week = Week(schema.week_of(_now()))
    if may_record():
        flags.drain()
        try:
            state = settle()
            kept = state.week if store.is_on(state) else None
        except OSError as e:
            logger.warning("usage_preview_not_kept", error_type=type(e).__name__)
            kept = None
        if kept is not None and kept.week == week.week:
            week = kept
    return _fields(week, week.facts or gather(), None)


# --- the flags and the weeks ---


def keep_flags(
    noted: Collection[flags.Flag],
    sync_day: Optional[date],
    still_wanted: Callable[[], bool],
) -> None:
    """Write flags into their week, and the first completed sync's day.

    A flag of the week before still reaches that week's note if it is not made yet.
    ``still_wanted`` is asked under the store's lock: once the notes were turned off, no
    flag is written, also when they are on again.
    """

    def update(state: State) -> State:
        return _with_flags(state, noted if still_wanted() else (), sync_day)

    store.change(update)
    if noted:
        settle()
        store.change(update)


def _with_flags(
    state: State, noted: Collection[flags.Flag], sync_day: Optional[date]
) -> State:
    if sync_day and state.first_sync is None and not state.invite_answered:
        state = replace(state, first_sync=sync_day)
    week = state.week
    if week is None or not store.is_on(state):
        return state
    known = schema.load()
    used = {v for w, field, v in noted if w == week.week and field == "features"}
    seen = {v for w, field, v in noted if w == week.week and field == "problems"}
    return replace(
        state,
        week=replace(
            week,
            features=tuple(
                schema.in_order(
                    {*week.features, *(used - SWITCH_FEATURES)}, known.features
                )
            ),
            problems=tuple(schema.in_order({*week.problems, *seen}, known.problems)),
        ),
    )


def settle() -> State:
    """Bring the state to the current week and return it; nothing changes in a run that
    records nothing, nor once shutdown has begun: the next run does it then.

    While on, the version, Windows, language and switches are kept with the week each
    time. A finished week's note is made from the last ones read in that week, so a week
    with two versions counts for the later one. The note is fixed from then on.
    """
    state = store.read()
    if state.trouble is not None or not may_record():
        return state
    # They come from other files, so they are not read under the store's lock.
    facts = None
    if store.is_on(state):
        week = state.week
        this_week = week is not None and week.week == schema.week_of(_now())
        facts = gather(week.facts if week is not None and this_week else None)
    now = _now()
    # Asked under the lock: a round cut off by ``stop`` may still be running here.
    return store.change(lambda s: s if is_shutting_down() else _settled(s, now, facts))


def _settled(state: State, now: datetime, facts: Optional[Facts]) -> State:
    current = schema.week_of(now)
    due = state.due
    if due and current > schema.next_week(due.note.week):
        state = _give_up(state, "week_over")
    elif due and _from_wrong_clock(due.note.week, now):
        state = _give_up(state, "clock")
    if store.is_on(state):
        state = _in_week(state, now, facts)
    return replace(state, sent=state.sent[-SENT_KEPT:])


def _from_wrong_clock(week: str, now: datetime) -> bool:
    return schema.week_end(week) - now > CLOCK_BEHIND


def _in_week(state: State, now: datetime, facts: Optional[Facts]) -> State:
    """The state with the current week open and the finished one's note made.

    A clock set back leaves the open week alone until it has caught up.
    """
    current = schema.week_of(now)
    ended = state.week
    if ended and ended.week == current:
        return replace(state, week=replace(ended, facts=facts or ended.facts))
    if ended and ended.week > current and not _from_wrong_clock(ended.week, now):
        logger.debug("usage_week_kept", reason="clock_behind")
        return state
    state = replace(state, week=Week(current, facts=facts))
    if ended is None:
        return state
    reason = None
    if ended.week > current:
        reason = "clock"
    elif schema.next_week(ended.week) != current:
        reason = "too_old"
    elif (
        state.last_week is not None
        and state.last_week >= ended.week
        and not _from_wrong_clock(state.last_week, now)
    ):
        reason = "already_made"
    elif ended.facts is None:
        reason = "no_facts"
    if reason is not None or ended.facts is None:
        logger.info("usage_week_dropped", reason=reason)
        return state
    return _with_due(state, ended, ended.facts, now)


def _with_due(state: State, ended: Week, facts: Facts, now: datetime) -> State:
    try:
        body = schema.encode(_fields(ended, facts, secrets.token_hex(16)))
    except schema.NoteRefused as e:
        logger.error("usage_week_dropped", reason=f"refused_{e}")
        return state
    left = (schema.week_end(schema.week_of(now)) - now).total_seconds()
    delay = min(uniform(*SEND_AFTER_S), left / 2)
    logger.info("usage_note_fixed")
    return replace(
        state,
        due=DueNote(store.kept_note(body), now + timedelta(seconds=delay)),
        last_week=ended.week,
    )


def _give_up(state: State, reason: str) -> State:
    """:func:`_without_due`, with a line that says why."""
    if state.due is not None:
        logger.info("usage_note_dropped", reason=reason, unsure=state.due.note.unsure)
    return _without_due(state)


def _without_due(state: State) -> State:
    """Give up the unsent note; one the receiver may have stays among the sent ones."""
    due = state.due
    if due is None:
        return state
    sent = state.sent if not due.note.unsure else (*state.sent, due.note)
    return replace(state, due=None, sent=sent)


# --- what the user does ---


def switch(on: bool) -> State:
    """Turn the notes on (for the current schema) or off.

    Off drops this week's flags and the note not sent yet. Turning on answers the
    invitation. Raises ``OSError`` when it cannot be stored.
    """
    if not on:
        flags.drop()
    week = None
    if on and may_record():
        week = Week(schema.week_of(_now()), facts=gather())

    def update(state: State) -> State:
        if not on:
            return replace(_give_up(state, "switched_off"), on=False, week=None)
        if store.is_on(state):
            return state
        return replace(
            _give_up(state, "new_consent"),
            on=True,
            agreed_schema=schema.load().version,
            invite_answered=True,
            week=week,
        )

    state = store.change(update, by_user=True)
    logger.info("usage_notes_switched", on=on)
    return state


def delete_all() -> State:
    """Turn off, put every note the receiver may have on the deletion list and empty
    the rest, in one write. Kept are that the invitation was answered and the last week
    a note was made for, so that no second one is made for it."""
    flags.drop()

    def update(state: State) -> State:
        notes = _give_up(state, "deleted").sent
        added = tuple(Forget(n.id, twice=n.unsure) for n in notes)
        return State(
            invite_answered=True,
            last_week=state.last_week,
            forget=(*state.forget, *added),
        )

    state = store.change(update, by_user=True)
    logger.info("usage_notes_delete_asked", waiting=len(state.forget))
    return state


def decline_invite() -> State:
    """The user said "Not now": the invitation does not come back."""
    state = store.change(
        lambda state: replace(state, invite_answered=True), by_user=True
    )
    logger.info("usage_invite_answered", answer="later")
    return state


def status() -> dict[str, bool]:
    """The answer of ``GET /status``. Without an address the file is not read."""
    if not available():
        keys = ("available", "on", "invite", "forget_waiting", "unreadable")
        return dict.fromkeys(keys, False)
    state = store.read()
    on = store.is_on(state)
    return {
        "available": True,
        "on": on,
        "invite": (
            state.trouble is None
            and not on
            and not state.invite_answered
            and state.first_sync is not None
            and _now().date() >= state.first_sync + INVITE_AFTER
        ),
        # A deletion with ``after`` was accepted once already.
        "forget_waiting": any(f.after is None for f in state.forget),
        "unreadable": state.trouble is not None,
    }


def sent_notes() -> list[dict[str, Any]]:
    """The notes the receiver may still have by this PC's clock, newest first. One whose
    sending has had no clear answer is among them, also while it is still tried again.
    Without an address the file is not read."""
    if usage_notes.RECEIVER_URL is None:
        return []
    now = _now()
    notes = [n for n in _without_due(store.read()).sent if n.until > now]
    notes.sort(key=lambda n: n.week, reverse=True)
    return [json.loads(n.body) for n in notes]


# --- sending, called by the scheduler ---


def begin_send(note_id: str) -> Optional[KeptNote]:
    """Write down that this note is about to go out, and return it.

    ``None`` when it is not to be sent (any more), with a line that says why. It is on
    disk before the request starts, so a note deleted, or an app that ends, during the
    request is still deleted.
    """
    now = _now()
    taken: list[KeptNote] = []

    def update(state: State) -> State:
        due = state.due
        if due is None or due.note.id != note_id or not store.is_on(state):
            return state
        if schema.next_week(due.note.week) != schema.week_of(now):
            return state
        taken.append(due.note)
        return replace(state, due=replace(due, note=replace(due.note, unsure=True)))

    state = store.change(update)
    if not taken:
        reason = "no_longer_due" if state.trouble is None else "file_unreadable"
        logger.info("usage_note_skipped", reason=reason)
        return None
    return taken[0]


def end_send(before: KeptNote, outcome: str) -> None:
    """Keep how a send ended; ``before`` is what :func:`begin_send` returned.

    The outcomes are those of ``sender.send_note``. After ``later`` and ``unsure`` it is
    tried again, soon the first time; ``blocked`` changes nothing. When the user turned
    the notes off meanwhile, the note is among the sent ones and stays there only if it
    may be stored. When they deleted, its deletion is asked for twice whatever the answer
    was.
    """
    settled = replace(before, unsure=False)

    def update(state: State) -> State:
        if outcome == "sent":
            state = replace(
                state,
                sent=tuple(settled if n.id == before.id else n for n in state.sent),
            )
        elif outcome != "unsure" and not before.unsure:
            state = replace(
                state, sent=tuple(n for n in state.sent if n.id != before.id)
            )
        due = state.due
        if due is None or due.note.id != before.id:
            return state
        if outcome == "sent":
            return replace(state, due=None, sent=(*state.sent, settled))
        if outcome == "blocked":
            return replace(state, due=replace(due, note=before))
        if outcome == "refused":
            return _give_up(replace(state, due=replace(due, note=before)), "refused")
        kept = due.note if outcome == "unsure" else before
        retry = RETRY_S if due.failures else RETRY_SOON_S
        return replace(state, due=DueNote(kept, later(retry), due.failures + 1))

    store.change(update)


def keep_receiver_state(accepts: Optional[bool]) -> None:
    """Keep whether the receiver accepts notes, and from when to ask again: soon when it
    gave no clear answer (``None``), which counts as no."""
    ask_from = later(RETRY_SOON_S) if accepts is None else _now() + ASK_EVERY
    store.change(lambda s: replace(s, ask_from=ask_from, asked_open=accepts is True))


def deletions_due() -> list[str]:
    """The numbers whose deletion is to be asked for now.

    A second request set for later than :data:`FORGET_AGAIN_AFTER` from now came from a
    wrong clock; its wait starts again, so that it is never lost.
    """
    now = _now()
    again = now + FORGET_AGAIN_AFTER
    state = store.change(
        lambda s: replace(
            s,
            forget=tuple(
                replace(f, after=again) if f.after and f.after > again else f
                for f in s.forget
            ),
        )
    )
    return [f.id for f in state.forget if f.after is None or f.after <= now]


def forgotten(ids: Collection[str]) -> None:
    """The receiver accepted the deletion of these numbers.

    A number that must be asked for twice stays, for :data:`FORGET_AGAIN_AFTER` from now.
    """
    again = _now() + FORGET_AGAIN_AFTER

    def update(state: State) -> State:
        left = []
        for entry in state.forget:
            if entry.id not in ids:
                left.append(entry)
            elif entry.twice:
                left.append(replace(entry, twice=False, after=again))
        return replace(state, forget=tuple(left))

    store.change(update)
