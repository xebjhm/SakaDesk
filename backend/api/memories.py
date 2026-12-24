"""Memories API: year recaps, the member memoir (list, header, names, timeline, binder), On This Day, the day view, the album, the favorites board, the hub, the voice radio, the gacha, the calendar album, album cover overrides, the recap poster choice and its picker lists, capsule notes, the same-time line, her 24 hours and then-and-now pairs for the active service, the export handoff.

A ``sqlite3.Error`` from the fan's own store (``app_state.db``) on a cover,
capsule, gacha or recap choice route is 503 ``store_unavailable`` (``memories.api.reject``,
``reason=store_unavailable``, ``op``), never a bare 500. A member recap whose
facts or texts could not be read is 503 ``recap_unreadable``, and so is a
poster picker route then. A timeline month not found while her facts could
not be read is 503 ``month_unreadable``, not 404. A route that names a
member answers 404 for a room no person owns only from a whole room
listing (a ``messages`` folder that is gone, its storage listable, is one);
while the listing is not whole (the archive's storage away after her rooms
were indexed, or listing it failed) it is 503 with the route's
"cannot be read just now" code: ``recap_unreadable`` on the recap routes,
``month_unreadable`` on a timeline month, ``rooms_unlisted`` on the others
(``_person``). A write keyed by a person (the recap choice, a member's
album cover, a card note) gets the same 503 while the listing is not whole
even when she is in it, so nothing is stored under a short key. A page over the whole service (the hub, the memoir's member
list, the album, the calendar, favorites, the radio, On This Day, the day
view and its years, same-time; and a group album cover) answers the same
503 ``rooms_unlisted`` while the archive cannot be listed at all
(``_require_listed``), never 200 and empty. Every route runs in one
``subscriptions.read_warning_scope``, so an unreadable ``subscriptions.json``
warns once per request however many of its readers read it, and in one
``request_timing.request_probe``, which logs ``memories.api.slow`` for a
request of a second or more (see that module for the line).
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import re
import sqlite3
from collections.abc import AsyncIterator, Iterator
from datetime import date, datetime, timezone
from pathlib import Path, PurePosixPath

import structlog
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import Response

from backend.api.content import get_output_dir
from backend.services import app_state
from backend.services.archive_urls import ArchiveReadError
from backend.services.memories import (
    album,
    album_colors,
    binder,
    calendar_album,
    capsule,
    covers,
    day24,
    day_view,
    exports,
    favorites_board,
    gacha,
    hub,
    memoir,
    nickname_moments,
    on_this_day,
    people,
    radio,
    recap_choice,
    recap_text,
    request_timing,
    same_time,
    subscriptions,
    then_now,
    timeline,
    user_store,
)
from backend.services.memories import facts as mf
from backend.services.memories import index as mi
from backend.services.memories.facts import ROOMS_UNLISTED
from backend.services.memories.index import MemberSummary
from backend.services.memories.recap import (
    PickerLists,
    RecapUnreadable,
    build_member_recap,
    build_picker_lists,
    members_overview_checked,
    recap_years_checked,
)
from backend.services.memories.recap_personal import personal_poster_checked
from backend.services.memories.recap_slides_base import sentence_json
from backend.services.service_utils import get_service_enum

logger = structlog.get_logger(__name__)


async def _timed_request(request: Request) -> AsyncIterator[None]:
    """One ``request_timing.request_probe`` around the request, by route name."""
    endpoint = request.scope.get("endpoint")
    with request_timing.request_probe(getattr(endpoint, "__name__", "unknown")):
        yield


async def _one_subscriptions_warning() -> AsyncIterator[None]:
    """One ``subscriptions.read_warning_scope`` around the request."""
    with subscriptions.read_warning_scope():
        yield


router = APIRouter(
    prefix="/api/memories",
    tags=["memories"],
    dependencies=[Depends(_timed_request), Depends(_one_subscriptions_warning)],
)

MIN_YEAR = 2020
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}\Z")


def _service_dir(service: str) -> Path:
    """The service's data dir (``people.service_data_dir``); 400 for an unknown service."""
    try:
        return people.service_data_dir(service, get_output_dir())
    except ValueError:
        logger.warning("memories.api.reject", reason="unknown_service")
        raise HTTPException(status_code=400, detail="Unknown service") from None


def _canonical(service: str) -> tuple[str, Path]:
    """The canonical service id and its data dir; 400 for an unknown service.

    The path parameter is validated case-insensitively; every Memories route
    resolves it here, so the canonical id (``get_service_enum(...).value``) is
    what keys the fan's rows (recap choice, gacha, album covers, capsule
    notes), the view caches and the payloads, and every spelling reads and
    writes the same entries.
    """
    service_data_dir = _service_dir(service)
    return get_service_enum(service).value, service_data_dir


def _check_year(year: int, now: datetime) -> None:
    if year < MIN_YEAR or year > now.year + 1:
        logger.warning("memories.api.reject", reason="year_range", year=year)
        raise HTTPException(status_code=400, detail="Year out of range")


async def _person(
    service_data_dir: Path,
    member: str,
    *,
    view: str,
    unlisted_op: str | None = None,
    unlisted_detail: str = ROOMS_UNLISTED,
    for_write: bool = False,
    **log_fields: object,
) -> MemberSummary:
    """The person owning the room at the chat-style ``member`` path.

    A path that escapes the output dir is 400; a path in another service is
    404, and so is a room no person owns in a whole room listing
    (``people.resolve_person``). A room no listed person owns while the
    listing she was looked up in was not whole (``people.RoomsUnlisted``: the
    archive's storage away, or the listing failed) is 503 with
    ``unlisted_detail``, the route's own code for "cannot be read just now"
    (``rooms_unlisted`` for a route without one), logged
    ``memories.api.reject`` (``reason`` ``rooms_unlisted``, ``op``
    ``unlisted_op``, else ``view``, ``found`` False): the state heals by
    itself, so Retry can reach her. A write route passes ``for_write``: a
    person found in a listing that was not whole is then refused the same
    way (``found`` True), as a write keyed from part of her rooms would be
    stored under a short person key. ``view`` (the route's code) and
    ``log_fields`` (ids and codes only, e.g. ``year``) are added to the
    not-found and the unlisted breadcrumbs.
    """
    try:
        summary = await people.resolve_person(
            service_data_dir, member, for_write=for_write
        )
    except people.ForeignServiceError:
        logger.warning("memories.api.reject", reason="other_service")
        raise HTTPException(status_code=404, detail="Member not found") from None
    except ArchiveReadError:
        logger.warning("memories.api.reject", reason="outside_output_dir")
        raise HTTPException(status_code=400, detail="Invalid member path") from None
    except people.RoomsUnlisted as e:
        logger.warning(
            "memories.api.reject",
            reason=ROOMS_UNLISTED,
            op=unlisted_op or view,
            view=view,
            found=e.found,
            **log_fields,
        )
        raise HTTPException(status_code=503, detail=unlisted_detail) from None
    if summary is None:
        logger.info("memories.api.member_not_found", view=view, **log_fields)
        raise HTTPException(status_code=404, detail="Member not found")
    return summary


# Service dir -> the ``listing`` code of its last service-wide reject (its
# info line written); dropped when a check of that service passes.
_unlisted_logged: dict[str, str] = {}


def _reset_unlisted_log_for_tests() -> None:
    _unlisted_logged.clear()


async def _require_listed(service_data_dir: Path, view: str) -> None:
    """The one check of a service-wide page: 503 ``rooms_unlisted`` while the
    archive cannot be listed (``index.archive_unlisted``: its storage away
    while rooms of it were indexed, or its ``messages`` folder raised),
    logged ``memories.api.reject`` (``reason`` ``rooms_unlisted``, ``op``
    ``view``, ``listing`` the listing's own code). The line is info on the
    first reject of a service in a state (a ``listing`` code), then debug
    until a check of that service passes or gives another code (in
    process): same-time is polled about once a minute, so a drive unplugged
    for a day would otherwise write a line a minute. An empty answer then
    would say "nothing here" for what could not be read; the state heals by
    itself, so Retry reads it again. A gone ``messages`` folder passes: its
    whole, empty listing is the empty state."""
    listing = await mi.archive_unlisted(service_data_dir)
    key = str(service_data_dir)
    if listing is None:
        _unlisted_logged.pop(key, None)
        return
    again = _unlisted_logged.get(key) == listing
    _unlisted_logged[key] = listing
    log = logger.debug if again else logger.info
    log("memories.api.reject", reason=ROOMS_UNLISTED, op=view, listing=listing)
    raise HTTPException(status_code=503, detail=ROOMS_UNLISTED)


@contextlib.contextmanager
def _store_guard(op: str) -> Iterator[None]:
    """Map a ``sqlite3.Error`` of the fan's store to 503 ``store_unavailable``."""
    try:
        yield
    except sqlite3.Error as e:
        logger.warning(
            "memories.api.reject",
            reason="store_unavailable",
            op=op,
            error_type=type(e).__name__,
        )
        raise HTTPException(status_code=503, detail="store_unavailable") from None


def _join_body(chunks: list[bytes]) -> bytes:
    """One upload body from its streamed chunks (up to tens of MB; run in a worker)."""
    return b"".join(chunks)


async def _read_capped(request: Request, cap: int) -> list[bytes] | None:
    """The streamed body's chunks, or ``None`` once it grows past ``cap`` bytes.

    The chunks are not joined here: joining tens of MB would block the event
    loop, so callers join them in a worker thread (:func:`_join_body`).
    """
    chunks: list[bytes] = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > cap:
            return None
        chunks.append(chunk)
    return chunks


def _scan_incomplete(op: str) -> HTTPException:
    """A service-wide recap scan whose reads were not whole: 503 ``recap_unreadable``.

    Logged ``memories.api.reject`` (``reason`` ``read_incomplete``, ``op`` the
    scan). The scan stored nothing, so Retry builds it again.
    """
    logger.warning("memories.api.reject", reason="read_incomplete", op=op)
    return HTTPException(status_code=503, detail="recap_unreadable")


def _held_out_only(
    health: mf.ReadHealth, op: str, *, also: frozenset[str] = frozenset()
) -> bool:
    """Whether a group list that was not whole may be served without its
    held-out rooms: every read of it that was not whole was a room held out
    (``facts.ROOM_HELD_OUT``, counted beside ``facts.ROOM_OUT_OF_REACH``),
    with no other code but those in ``also``, so every other room of the
    listing was read. Then logs ``memories.api.served_unstored`` (info,
    ``reason`` ``room_held_out``, ``op``, ``rooms`` the reads of held-out
    rooms): the list was built without them and was not stored."""
    held = health.rooms[mf.ROOM_HELD_OUT]
    allowed = {mf.ROOM_OUT_OF_REACH, mf.ROOM_HELD_OUT, *also}
    if not held or health.rooms[mf.ROOM_OUT_OF_REACH] != held:
        return False
    if set(health.rooms) - allowed:
        return False
    logger.info(
        "memories.api.served_unstored", reason=mf.ROOM_HELD_OUT, op=op, rooms=held
    )
    return True


@router.get("/{service}/recap/years")
async def recap_year_shelf(service: str) -> dict[str, list[int]]:
    """Years with a recap for this service (the shelf of yearbooks), ascending.

    Registered before ``/{service}/recap/{year}`` so ``years`` is not read as a year.
    Years before ``MIN_YEAR`` are dropped (the recap API refuses them). 503
    ``recap_unreadable`` when the room listing or a room read was not whole
    (``rooms_unlisted`` and the room reads' codes), with or without a
    person's listed start that was not settled yet (``_scan_incomplete``);
    nothing was stored, so Retry builds it again. A listed start that was
    not settled yet alone (``start_unsettled``) is no refusal: the years read
    no start, so they are served (200) and not stored, and the next request
    reads again (``recap.years`` ``outcome`` ``unsettled``). A room held out
    (out of reach on several reads over half a minute, ``_held_out_only``)
    is no refusal either when every other room was read: the years are
    served without her, not stored.
    """
    now = datetime.now(timezone.utc)
    service, service_data_dir = _canonical(service)
    with mf.collecting() as health:
        years, whole = await recap_years_checked(service_data_dir, now=now)
    if not whole and not _held_out_only(
        health, "years", also=frozenset({mf.START_UNSETTLED})
    ):
        raise _scan_incomplete("years")
    return {"years": [y for y in years if y >= MIN_YEAR]}


@router.get("/{service}/recap/{year}/members")
async def recap_members(service: str, year: int) -> dict:
    """The multi-member opening: ``year``, ``phase``, ``members`` (tier, oshi,
    role title) and ``opening`` (``recap.members_overview_checked``). 503
    ``recap_unreadable`` when the room listing or a room read was not
    whole, a person's listed start was not settled yet (``start_unsettled``)
    or ``subscriptions.json`` could not be read (``_scan_incomplete``);
    nothing was stored, so Retry builds it again. A room held out with every
    other read whole (``_held_out_only``) is served: the members without
    her, not stored."""
    now = datetime.now(timezone.utc)
    service, service_data_dir = _canonical(service)
    _check_year(year, now)
    with mf.collecting() as health:
        out, whole = await members_overview_checked(
            service, service_data_dir, year, now=now
        )
    if not whole and not _held_out_only(health, "members"):
        raise _scan_incomplete("members")
    return out


@router.get("/{service}/recap/{year}/personal")
async def recap_personal(service: str, year: int) -> dict:
    """The personal year poster (``recap_personal.personal_poster_checked``):
    ``year``, ``phase``, ``offered``, ``people``, ``single``, ``entries`` and
    ``footer``. 503 ``recap_unreadable`` when the room listing or a room read
    was not whole, a person's listed start was not settled yet
    (``start_unsettled``) or ``subscriptions.json`` could not be read
    (``_scan_incomplete``); the
    poster was not stored, so Retry builds it again (the opening it reads is
    kept when the opening's own reads were whole)."""
    now = datetime.now(timezone.utc)
    service, service_data_dir = _canonical(service)
    _check_year(year, now)
    out, whole = await personal_poster_checked(service, service_data_dir, year, now=now)
    if not whole:
        raise _scan_incomplete("personal")
    return out


@router.get("/{service}/recap/{year}")
async def recap_member(service: str, year: int, member: str = Query(...)) -> dict:
    """One member's year recap, payload v8 (``recap.build_member_recap``):
    ``year``, ``phase``, ``tier``, ``version``, ``member``, ``period``,
    ``faces``, ``slides`` and ``poster``. 503 ``recap_unreadable``
    (``memories.api.reject``, ``reason`` ``facts_read_failed`` /
    ``room_out_of_reach`` / ``index_folder_unavailable`` /
    ``texts_unreadable``) when her facts or texts
    could not be read (``recap.RecapUnreadable``; nothing was cached, so
    Retry builds again),
    and (``reason`` ``rooms_unlisted``) when no listed person owns the room
    while the room listing was not whole (``_person``). 404 when no person
    owns the room and the listing was whole.

    A recap served (200, whatever its tier: a "short" member is reached only
    from inside that year's recap) writes the ``recap_opened`` marker of
    (canonical service id, year) the first time
    (``app_state.amark_recap_opened``, in a thread; ``recap.opened_marked``,
    info, ``service`` code and ``year``, on that first write only), which
    the December notice reads. A failed write is one
    ``recap.opened_mark_failed`` warning (``service``, ``year``,
    ``error_type``) and the recap is served all the same. A 404 or 503
    writes nothing, and the background preparation, which does not come
    through this route, never writes it."""
    now = datetime.now(timezone.utc)
    service, service_data_dir = _canonical(service)
    _check_year(year, now)
    summary = await _person(
        service_data_dir,
        member,
        view="recap",
        unlisted_detail="recap_unreadable",
        year=year,
    )
    try:
        payload = await build_member_recap(
            service, service_data_dir, summary, year, now=now
        )
    except RecapUnreadable as e:
        logger.warning("memories.api.reject", reason=e.reason, op="recap")
        raise HTTPException(status_code=503, detail="recap_unreadable") from None
    # The recap_opened marker the December notice reads: written the first
    # time only, and a failed write never fails the request.
    try:
        first = await app_state.amark_recap_opened(service, year)
    except Exception as exc:  # noqa: BLE001 - the recap is served regardless
        logger.warning(
            "recap.opened_mark_failed",
            service=service,
            year=year,
            error_type=type(exc).__name__,
        )
    else:
        if first:
            logger.info("recap.opened_marked", service=service, year=year)
    return payload


CHOICE_BODY_MAX = 4096
_CHOICE_KEYS = frozenset({"photo", "sentence"})
_CHOICE_PHOTO_KEYS = frozenset({"member_path", "message_id"})
_CHOICE_SENTENCE_KEYS = frozenset({"member_path", "message_id", "text"})
_SQLITE_INT_MAX = 2**63 - 1  # sqlite3 raises OverflowError (not sqlite3.Error) above


def _choice_id(v: object) -> int:
    """A message id that SQLite can store (``0 … 2**63 - 1``); 400 ``bad_body`` otherwise."""
    if not isinstance(v, int) or isinstance(v, bool) or not 0 <= v <= _SQLITE_INT_MAX:
        raise _bad_body()
    return v


def _own_path(part: dict, own: frozenset[str]) -> bool:
    """``member_path`` is a string naming one of her own rooms (a list is not hashable)."""
    path = part["member_path"]
    return isinstance(path, str) and path in own


def _parse_choice_body(
    raw: bytes, own: frozenset[str]
) -> tuple[tuple[str, int] | None, tuple[str, int, str] | None]:
    """``(photo, sentence)`` of a ``PUT …/choice`` body; 400 ``bad_body`` otherwise.

    Exactly ``photo`` and ``sentence``, each ``null`` or an object with exactly
    its keys; every ``member_path`` one of her own rooms (``own``); ``text``
    a string the poster can take (``recap_text.poster_text_ok``: 1–
    ``POSTER_TEXT_MAX`` characters (code points), encodable as UTF-8), the
    same bound the picker, the app's own pick and a stored choice are held to.
    """
    try:
        body = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise _bad_body() from None
    if not isinstance(body, dict) or set(body) != _CHOICE_KEYS:
        raise _bad_body()
    photo = sentence = None
    p, s = body["photo"], body["sentence"]
    if p is not None:
        if (
            not isinstance(p, dict)
            or set(p) != _CHOICE_PHOTO_KEYS
            or not _own_path(p, own)
        ):
            raise _bad_body()
        photo = (p["member_path"], _choice_id(p["message_id"]))
    if s is not None:
        if (
            not isinstance(s, dict)
            or set(s) != _CHOICE_SENTENCE_KEYS
            or not _own_path(s, own)
        ):
            raise _bad_body()
        text = s["text"]
        if not isinstance(text, str) or not recap_text.poster_text_ok(text):
            raise _bad_body()
        sentence = (s["member_path"], _choice_id(s["message_id"]), text)
    return photo, sentence


@router.put("/{service}/recap/{year}/choice", status_code=204)
async def recap_choice_set_route(
    service: str, year: int, request: Request, member: str = Query(...)
) -> Response:
    """Store the fan's poster choice for one member-year (recap 2.0 spec §8.3).

    Body ``{"photo": {"member_path", "message_id"} | null, "sentence":
    {"member_path", "message_id", "text"} | null}``; a malformed body is 400
    ``bad_body``. Replaces the whole row; both parts ``null`` deletes it.
    The recap applies it from the next build on (``recap_choice.apply``).
    While the room listing is not whole it is 503 ``recap_unreadable``, also
    for a person found in it (``_person`` with ``for_write``): nothing is
    stored under a key made from part of her rooms.
    """
    now = datetime.now(timezone.utc)
    service, service_data_dir = _canonical(service)
    _check_year(year, now)
    summary = await _person(
        service_data_dir,
        member,
        view="choice_set",
        unlisted_detail="recap_unreadable",
        for_write=True,
        year=year,
    )
    chunks = await _read_capped(request, CHOICE_BODY_MAX)
    if chunks is None:
        raise _bad_body()
    own = frozenset(people.chat_path(service_data_dir, r) for r in summary.member_dirs)
    photo, sentence = _parse_choice_body(_join_body(chunks), own)
    with _store_guard("choice_set"):
        await user_store.aset_recap_choice(
            service,
            people.person_key(summary),
            year,
            photo=photo,
            sentence=sentence,
            now=now,
        )
    return Response(status_code=204)


@router.delete("/{service}/recap/{year}/choice", status_code=204)
async def recap_choice_clear_route(
    service: str, year: int, member: str = Query(...)
) -> Response:
    """Back to the app's pick (idempotent: 204 either way); 503
    ``recap_unreadable`` while the room listing is not whole, also for a
    person found in it (``_person`` with ``for_write``)."""
    now = datetime.now(timezone.utc)
    service, service_data_dir = _canonical(service)
    _check_year(year, now)
    summary = await _person(
        service_data_dir,
        member,
        view="choice_clear",
        unlisted_detail="recap_unreadable",
        for_write=True,
        year=year,
    )
    with _store_guard("choice_clear"):
        await user_store.aclear_recap_choice(service, people.person_key(summary), year)
    return Response(status_code=204)


PICKER_OFFSET_MAX = 100_000


def _check_offset(offset: int) -> None:
    """A picker page offset: ``0 … PICKER_OFFSET_MAX``, else 400 ``bad_offset``."""
    if not 0 <= offset <= PICKER_OFFSET_MAX:
        logger.warning("memories.api.reject", reason="bad_offset")
        raise HTTPException(status_code=400, detail="bad_offset")


def _check_query(q: str) -> str:
    """The stripped sentence filter, at most ``FILTER_MAX`` characters; else 400 ``bad_query``.

    Only its length is ever logged.
    """
    stripped = q.strip()
    if len(stripped) > recap_choice.FILTER_MAX:
        logger.warning("memories.api.reject", reason="bad_query", q_len=len(stripped))
        raise HTTPException(status_code=400, detail="bad_query")
    return stripped


async def _picker_lists(
    service: str,
    service_data_dir: Path,
    summary: MemberSummary,
    year: int,
    now: datetime,
) -> PickerLists:
    """``recap.build_picker_lists``; 503 ``recap_unreadable`` when a read failed."""
    try:
        return await build_picker_lists(
            service, service_data_dir, summary, year, now=now
        )
    except RecapUnreadable as e:
        logger.warning("memories.api.reject", reason=e.reason, op="picker")
        raise HTTPException(status_code=503, detail="recap_unreadable") from None


@router.get("/{service}/recap/{year}/photos")
async def recap_picker_photos_route(
    service: str, year: int, member: str = Query(...), offset: int = Query(0)
) -> dict:
    """One page of the poster picker's photos (spec §8.3, ``recap.build_picker_lists``).

    ``{"items": [Photo], "total", "next_offset"}``, ``PHOTO_PAGE`` a page;
    400 for a year or an ``offset`` out of range, 404 or 503 for a member no
    listed person owns (``_person``), 503 ``recap_unreadable`` when her facts
    or texts could not be read.
    """
    now = datetime.now(timezone.utc)
    service, service_data_dir = _canonical(service)
    _check_year(year, now)
    _check_offset(offset)
    summary = await _person(
        service_data_dir,
        member,
        view="picker",
        unlisted_detail="recap_unreadable",
        year=year,
    )
    lists = await _picker_lists(service, service_data_dir, summary, year, now)
    # the cached Photo dicts are only sliced here and serialised, never mutated
    items, nxt = recap_choice.page(lists.photos, offset, recap_choice.PHOTO_PAGE)
    logger.info(
        "memories.api.picker",
        kind="photos",
        member_id=summary.member_ids[0] if summary.member_ids else None,
        offset=offset,
        q_len=0,
        total=len(lists.photos),
    )
    return {"items": items, "total": len(lists.photos), "next_offset": nxt}


def _sentence_page(
    lists: PickerLists, q: str, offset: int
) -> tuple[list[dict], int, int | None]:
    """Blocking (NFKC over every line): the filtered page, the filtered total, the next offset."""
    found = recap_choice.filter_sentences(lists.sentences, q)
    items, nxt = recap_choice.page(found, offset, recap_choice.SENTENCE_PAGE)
    return [sentence_json(lists.inp_paths, x) for x in items], len(found), nxt


@router.get("/{service}/recap/{year}/sentences")
async def recap_picker_sentences_route(
    service: str,
    year: int,
    member: str = Query(...),
    q: str = Query(""),
    offset: int = Query(0),
) -> dict:
    """One page of the poster picker's sentences (spec §8.3, ``recap.build_picker_lists``).

    ``{"items": [Sentence], "total", "next_offset"}``, ``SENTENCE_PAGE`` a
    page; ``total`` counts the lines left by the filter ``q``
    (``recap_choice.filter_sentences``). 400 for a year or an ``offset`` out
    of range and ``bad_query`` for a ``q`` longer than ``FILTER_MAX``
    characters after strip, 404 or 503 for a member no listed person owns
    (``_person``), 503 ``recap_unreadable`` when her facts or texts could
    not be read. ``q`` is
    never logged, only its length.
    """
    now = datetime.now(timezone.utc)
    service, service_data_dir = _canonical(service)
    _check_year(year, now)
    _check_offset(offset)
    query = _check_query(q)
    summary = await _person(
        service_data_dir,
        member,
        view="picker",
        unlisted_detail="recap_unreadable",
        year=year,
    )
    lists = await _picker_lists(service, service_data_dir, summary, year, now)
    items, total, nxt = await asyncio.to_thread(_sentence_page, lists, query, offset)
    logger.info(
        "memories.api.picker",
        kind="sentences",
        member_id=summary.member_ids[0] if summary.member_ids else None,
        offset=offset,
        q_len=len(query),
        total=total,
    )
    return {"items": items, "total": total, "next_offset": nxt}


@router.get("/{service}/memoir/cards")
async def memoir_cards(service: str, member: str = Query(...)) -> dict:
    """The person's 卡冊 photocard binder (``binder.build_binder``).

    ``member`` is the chat path of any of her rooms; the binder covers the
    whole person. Unknown service or an escaping path is 400; another
    service's room is 404; a room no person owns is 404 or 503 as
    ``_person`` says.
    """
    now = datetime.now(timezone.utc)
    service, service_data_dir = _canonical(service)
    summary = await _person(service_data_dir, member, view="binder")
    return await binder.build_binder(service, service_data_dir, summary, now=now)


@router.get("/{service}/memoir/members")
async def memoir_members(service: str) -> dict:
    """The memoir's member list, oshi first, with binder progress (``memoir``)."""
    now = datetime.now(timezone.utc)
    service, service_data_dir = _canonical(service)
    await _require_listed(service_data_dir, "memoir_members")
    return await memoir.list_memoir_members(service, service_data_dir, now=now)


@router.get("/{service}/memoir")
async def memoir_header(service: str, member: str = Query(...)) -> dict:
    """The memoir header of the person owning ``member``: name, avatar, chips."""
    now = datetime.now(timezone.utc)
    service, service_data_dir = _canonical(service)
    summary = await _person(service_data_dir, member, view="memoir")
    return await memoir.memoir_header(service, service_data_dir, summary, now=now)


@router.get("/{service}/memoir/names")
async def memoir_names(
    service: str, member: str = Query(...), year: int | None = Query(None)
) -> dict:
    """Every sentence with the fan's nickname, newest first (``nickname_moments``).

    ``year`` filters the items; ``years`` always lists every year with items.
    A ``year`` outside the recap range is 400, like the recap routes.
    """
    if year is not None:
        _check_year(year, datetime.now(timezone.utc))
    service, service_data_dir = _canonical(service)
    summary = await _person(service_data_dir, member, view="names")
    return await nickname_moments.nickname_moments(
        service, service_data_dir, summary, year=year
    )


@router.get("/{service}/memoir/timeline")
async def memoir_timeline(service: str, member: str = Query(...)) -> dict:
    """The timeline rail: message counts per month, first to last month."""
    service, service_data_dir = _canonical(service)
    summary = await _person(service_data_dir, member, view="timeline")
    return await timeline.timeline_months(service, service_data_dir, summary)


@router.get("/{service}/memoir/timeline/{month}")
async def memoir_timeline_month(
    service: str, month: str, member: str = Query(...)
) -> dict:
    """One timeline month. A malformed ``month`` is 400; one outside her range
    404; 503 ``month_unreadable`` when her facts could not be read
    (``timeline.MonthUnreadable``: a fact query failed or one of her rooms
    was out of reach, ``memories.api.reject`` ``reason`` that code; nothing
    was stored, so Retry builds again)
    and when no listed person owns the room while the room listing was not
    whole (``_person``)."""
    now = datetime.now(timezone.utc)
    service, service_data_dir = _canonical(service)
    if not timeline.MONTH_RE.match(month):
        logger.warning("memories.api.reject", reason="bad_month")
        raise HTTPException(status_code=400, detail="Invalid month")
    summary = await _person(
        service_data_dir,
        member,
        unlisted_op="timeline_month",
        unlisted_detail="month_unreadable",
        view="timeline",
    )
    try:
        return await timeline.timeline_month(
            service, service_data_dir, summary, month, now=now
        )
    except timeline.MonthOutOfRange:
        logger.info("memories.api.month_not_found", month=month)
        raise HTTPException(status_code=404, detail="Month not found") from None
    except timeline.MonthUnreadable as e:
        logger.warning("memories.api.reject", reason=e.reason, op="timeline_month")
        raise HTTPException(status_code=503, detail="month_unreadable") from None


@router.get("/{service}/on-this-day")
async def on_this_day_route(
    service: str, month_day_q: str | None = Query(None, alias="date")
) -> dict:
    """On This Day for ``date`` (``MM-DD``; default: today in JST).

    A malformed or impossible ``date`` (e.g. ``02-30``) is 400.
    """
    now = datetime.now(timezone.utc)
    service, service_data_dir = _canonical(service)
    month_day = (
        month_day_q if month_day_q is not None else on_this_day.month_day_of(now)
    )
    try:
        on_this_day.parse_month_day(month_day)
    except ValueError:
        logger.warning("memories.api.reject", reason="bad_date")
        raise HTTPException(status_code=400, detail="Invalid date") from None
    await _require_listed(service_data_dir, "on_this_day")
    return await on_this_day.on_this_day(service, service_data_dir, month_day, now=now)


def _parse_month_day(raw: str) -> str:
    """An ``MM-DD`` month-day (``on_this_day.parse_month_day``); 400 otherwise."""
    try:
        on_this_day.parse_month_day(raw)
    except ValueError:
        logger.warning("memories.api.reject", reason="bad_date")
        raise HTTPException(status_code=400, detail="Invalid date") from None
    return raw


def _parse_day(raw: str) -> date:
    """A ``YYYY-MM-DD`` date; 400 for any other format or an impossible date."""
    try:
        if not DATE_RE.match(raw):
            raise ValueError(raw)
        return date.fromisoformat(raw)
    except ValueError:
        logger.warning("memories.api.reject", reason="bad_date")
        raise HTTPException(status_code=400, detail="Invalid date") from None


_TRUE = frozenset({"1", "true", "yes", "on"})
_FALSE = frozenset({"0", "false", "no", "off"})


def _parse_flag(raw: str | None) -> bool:
    """A boolean query flag (``1/true/yes/on``, ``0/false/no/off``; absent = off).

    Any other value is 400, like every other validation error here.
    """
    if raw is None:
        return False
    value = raw.strip().lower()
    if value in _TRUE:
        return True
    if value in _FALSE:
        return False
    logger.warning("memories.api.reject", reason="bad_flag")
    raise HTTPException(status_code=400, detail="Invalid flag")


@router.get("/{service}/day")
async def day_route(
    service: str,
    day_q: str = Query(..., alias="date"),
    member: str | None = Query(None),
    others_q: str | None = Query(None, alias="others"),
) -> dict:
    """The 那一天 day view of ``date`` (``YYYY-MM-DD``), merged across people.

    ``member`` (chat path of any of her rooms) limits it to one person and
    disables ``others``; ``others`` (``1/true/yes/on`` or ``0/false/no/off``,
    anything else 400) adds the fan's other services.
    """
    now = datetime.now(timezone.utc)
    service, service_data_dir = _canonical(service)
    day = _parse_day(day_q)
    others = _parse_flag(others_q)
    summary = await _optional_person(service_data_dir, member, "day")
    return await day_view.day_view(
        service,
        service_data_dir,
        day,
        member=summary,
        include_other_services=others,
        now=now,
    )


@router.get("/{service}/day/years")
async def day_years_route(
    service: str,
    month_day: str = Query(...),
    member: str | None = Query(None),
) -> dict:
    """歷年同一天: ``month_day`` (``MM-DD``, else 400) in every year with
    messages (``day_view.day_years``); ``member`` (chat path of any of her
    rooms) limits it to one person."""
    now = datetime.now(timezone.utc)
    service, service_data_dir = _canonical(service)
    md = _parse_month_day(month_day)
    summary = await _optional_person(service_data_dir, member, "day_years")
    return await day_view.day_years(
        service, service_data_dir, md, member=summary, now=now
    )


async def _optional_person(
    service_data_dir: Path, member: str | None, view: str, *, for_write: bool = False
) -> MemberSummary | None:
    """The person owning ``member`` (``_person``, with ``for_write``), or
    ``None`` (全員) when it is absent, after the service-wide check
    (``_require_listed``)."""
    if member is None:
        await _require_listed(service_data_dir, view)
        return None
    return await _person(service_data_dir, member, view=view, for_write=for_write)


def _check_kind(kind: str) -> None:
    if kind not in album.KINDS:
        logger.warning("memories.api.reject", reason="bad_kind")
        raise HTTPException(status_code=400, detail="Invalid kind")


@router.get("/{service}/album/members")
async def album_members_route(service: str) -> dict:
    """The album's member list with picture + video counts (``album``)."""
    service, service_data_dir = _canonical(service)
    await _require_listed(service_data_dir, "album")
    return await album.album_members(service, service_data_dir)


@router.get("/{service}/album/months")
async def album_months_route(
    service: str, member: str | None = Query(None), kind: str = Query("all")
) -> dict:
    """The album's monthly sections, newest first.

    ``member`` (chat path of any of her rooms) limits it to one person;
    absent means everyone. ``kind`` is ``all|picture|video|favorite`` (400
    otherwise).
    """
    service, service_data_dir = _canonical(service)
    _check_kind(kind)
    summary = await _optional_person(service_data_dir, member, "album")
    return await album.album_months(
        service, service_data_dir, member=summary, kind=kind
    )


@router.get("/{service}/album/month/{month}")
async def album_month_route(
    service: str,
    month: str,
    member: str | None = Query(None),
    kind: str = Query("all"),
) -> dict:
    """One album month: items in time order and bursts. A malformed month is 400."""
    service, service_data_dir = _canonical(service)
    if not timeline.MONTH_RE.match(month):
        logger.warning("memories.api.reject", reason="bad_month")
        raise HTTPException(status_code=400, detail="Invalid month")
    _check_kind(kind)
    summary = await _optional_person(service_data_dir, member, "album")
    return await album.album_month(
        service, service_data_dir, month, member=summary, kind=kind
    )


@router.get("/{service}/album/colors")
async def album_colors_route(service: str, member: str | None = Query(None)) -> dict:
    """The album's monthly colour ribbon (``album_colors.month_colors_for``)."""
    service, service_data_dir = _canonical(service)
    summary = await _optional_person(service_data_dir, member, "album")
    return await album_colors.month_colors_for(service, service_data_dir, summary)


@router.get("/{service}/favorites")
async def favorites_route(service: str, member: str | None = Query(None)) -> dict:
    """The favorites cork board (``favorites_board.favorites_board``).

    ``member`` (chat path of any of her rooms) limits the items to one
    person; the member list always covers everyone.
    """
    service, service_data_dir = _canonical(service)
    summary = await _optional_person(service_data_dir, member, "favorites")
    return await favorites_board.favorites_board(
        service, service_data_dir, member=summary
    )


RADIO_MIN_YEAR = 2000
RADIO_MAX_YEAR = 2100


@router.get("/{service}/radio/members")
async def radio_members_route(service: str) -> dict:
    """The radio's member list with voice counts and lengths (``radio``)."""
    service, service_data_dir = _canonical(service)
    await _require_listed(service_data_dir, "radio")
    return await radio.radio_members(service, service_data_dir)


@router.get("/{service}/radio/program")
async def radio_program_route(
    service: str,
    program: str = Query(...),
    member: str | None = Query(None),
    year: int | None = Query(None),
) -> dict:
    """One radio program's tracks (``radio.radio_program``).

    ``program`` is one of ``radio.PROGRAMS`` (400 otherwise); ``year`` picks
    the chronological program's year and must be 2000-2100 (400 otherwise);
    ``member`` (chat path of any of her rooms) limits it to one person.
    """
    now = datetime.now(timezone.utc)
    service, service_data_dir = _canonical(service)
    if program not in radio.PROGRAMS:
        logger.warning("memories.api.reject", reason="bad_program")
        raise HTTPException(status_code=400, detail="Invalid program")
    if year is not None and not RADIO_MIN_YEAR <= year <= RADIO_MAX_YEAR:
        logger.warning("memories.api.reject", reason="year_range", year=year)
        raise HTTPException(status_code=400, detail="Year out of range")
    summary = await _optional_person(service_data_dir, member, "radio")
    return await radio.radio_program(
        service, service_data_dir, program=program, member=summary, year=year, now=now
    )


@router.get("/{service}/radio/cassettes")
async def radio_cassettes_route(service: str, member: str | None = Query(None)) -> dict:
    """One cassette per year with voices, oldest first (``radio.radio_cassettes``)."""
    service, service_data_dir = _canonical(service)
    summary = await _optional_person(service_data_dir, member, "radio")
    return await radio.radio_cassettes(service, service_data_dir, member=summary)


@router.get("/{service}/gacha")
async def gacha_state_route(service: str) -> dict:
    """Today's gacha pulls, the pulls left and the history (``gacha.gacha_state``)."""
    now = datetime.now(timezone.utc)
    service, service_data_dir = _canonical(service)
    with _store_guard("gacha_state"):
        return await gacha.gacha_state(service, service_data_dir, now=now)


@router.post("/{service}/gacha/pull")
async def gacha_pull_route(service: str) -> dict:
    """Draw the next gacha pull of the JST day (``gacha.pull``).

    409 ``no_pulls_left`` once the day's pulls are used (also when a racing
    click took the last one); 503 ``store_unavailable`` on a store error.
    """
    now = datetime.now(timezone.utc)
    service, service_data_dir = _canonical(service)
    with _store_guard("gacha_pull"):
        body = await gacha.pull(service, service_data_dir, now=now)
    if body is None:
        logger.info("memories.api.reject", reason="no_pulls_left")
        raise HTTPException(status_code=409, detail="no_pulls_left")
    return body


def _check_month(month: str) -> None:
    if not timeline.MONTH_RE.match(month):
        logger.warning("memories.api.reject", reason="bad_month")
        raise HTTPException(status_code=400, detail="Invalid month")


@router.get("/{service}/calendar/months")
async def calendar_months_route(service: str, member: str | None = Query(None)) -> dict:
    """The JST months with at least one message, oldest first (``calendar_album``).

    Registered before ``/{service}/calendar/{month}`` so ``months`` is not read
    as a month.
    """
    service, service_data_dir = _canonical(service)
    summary = await _optional_person(service_data_dir, member, "calendar")
    return await calendar_album.calendar_months(
        service, service_data_dir, member=summary
    )


@router.get("/{service}/calendar/{month}")
async def calendar_month_route(
    service: str, month: str, member: str | None = Query(None)
) -> dict:
    """One calendar month's day cells (``calendar_album.calendar_month``).

    A malformed ``month`` is 400; a month without messages gives ``days: []``.
    """
    now = datetime.now(timezone.utc)
    service, service_data_dir = _canonical(service)
    _check_month(month)
    summary = await _optional_person(service_data_dir, member, "calendar")
    return await calendar_album.calendar_month(
        service, service_data_dir, month, member=summary, now=now
    )


COVER_BODY_MAX = 4096
_COVER_KEYS = frozenset({"member", "month", "room", "id"})


def _bad_body() -> HTTPException:
    logger.warning("memories.api.reject", reason="bad_body")
    return HTTPException(status_code=400, detail="bad_body")


def _safe_room(room: object) -> bool:
    """A non-empty relative POSIX room path without ``..``, ``\\`` or a root."""
    if not isinstance(room, str) or not room or "\\" in room:
        return False
    parts = PurePosixPath(room)
    return not parts.is_absolute() and ".." not in parts.parts


def _parse_cover_body(raw: bytes) -> tuple[str | None, str, str, int]:
    """``(member, month, room, id)`` of a ``PUT /album/cover`` body; 400 otherwise.

    The body must be a JSON object with exactly ``member`` (string or
    ``null``), ``month`` (``YYYY-MM``), ``room`` (a relative room path) and
    ``id`` (a non-negative integer).
    """
    try:
        body = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise _bad_body() from None
    if not isinstance(body, dict) or set(body) != _COVER_KEYS:
        raise _bad_body()
    member, month, room, mid = body["member"], body["month"], body["room"], body["id"]
    if member is not None and not isinstance(member, str):
        raise _bad_body()
    if not isinstance(month, str) or not timeline.MONTH_RE.match(month):
        raise _bad_body()
    if not _safe_room(room):
        raise _bad_body()
    if not isinstance(mid, int) or isinstance(mid, bool) or mid < 0:
        raise _bad_body()
    return member, month, room, mid


@router.put("/{service}/album/cover", status_code=204)
async def album_cover_set_route(service: str, request: Request) -> Response:
    """Set the album cover of a month (``covers.set_cover_override``).

    Body ``{"member": str | null, "month": "YYYY-MM", "room": str, "id": int}``
    (``member`` = chat path of any of her rooms; ``null`` = the 全員 album).
    A malformed body is 400 ``bad_body``; a message that is not a picture /
    video of that month in that scope is 400 ``not_in_month``. 503
    ``rooms_unlisted`` (nothing stored): for the 全員 album while the archive
    cannot be listed at all (``_require_listed``: its storage away, or its
    ``messages`` folder raised); for a member while her room listing is not
    whole, also when she is in it (``_person`` with ``for_write``).
    """
    now = datetime.now(timezone.utc)
    service, service_data_dir = _canonical(service)
    chunks = await _read_capped(request, COVER_BODY_MAX)
    if chunks is None:
        raise _bad_body()
    member, month, room, mid = _parse_cover_body(_join_body(chunks))
    summary = await _optional_person(
        service_data_dir, member, "album_cover", for_write=True
    )
    try:
        with _store_guard("cover_set"):
            await covers.set_cover_override(
                service,
                service_data_dir,
                member=summary,
                month=month,
                room=room,
                message_id=mid,
                now=now,
            )
    except ValueError:
        logger.info("memories.api.reject", reason="not_in_month")
        raise HTTPException(status_code=400, detail="not_in_month") from None
    return Response(status_code=204)


@router.delete("/{service}/album/cover", status_code=204)
async def album_cover_clear_route(
    service: str, month: str = Query(...), member: str | None = Query(None)
) -> Response:
    """Clear a month's album cover override (idempotent: 204 either way).

    503 ``rooms_unlisted`` (nothing cleared): for the 全員 album while the
    archive cannot be listed at all (``_require_listed``); for a member while
    her room listing is not whole, also when she is in it (``_person`` with
    ``for_write``).
    """
    service, service_data_dir = _canonical(service)
    _check_month(month)
    summary = await _optional_person(
        service_data_dir, member, "album_cover", for_write=True
    )
    with _store_guard("cover_clear"):
        await covers.clear_cover_override(
            service, service_data_dir, member=summary, month=month
        )
    return Response(status_code=204)


CAPSULE_BODY_MAX = 64 * 1024
_CAPSULE_CREATE_KEYS = frozenset({"anchor", "body"})
_CAPSULE_UPDATE_KEYS = frozenset({"body"})


def _bad_note() -> HTTPException:
    logger.warning("memories.api.reject", reason="bad_note")
    return HTTPException(status_code=400, detail="bad_note")


async def _capsule_body(request: Request, keys: frozenset[str]) -> dict:
    """The JSON object body of a capsule write with exactly ``keys``; 400 otherwise.

    A body over :data:`CAPSULE_BODY_MAX` bytes is ``bad_note`` (it cannot hold
    a note of at most ``capsule.MAX_CHARS`` characters); anything that is not
    such an object is ``bad_body``.
    """
    chunks = await _read_capped(request, CAPSULE_BODY_MAX)
    if chunks is None:
        raise _bad_note()
    try:
        body = json.loads(_join_body(chunks).decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise _bad_body() from None
    if not isinstance(body, dict) or set(body) != keys:
        raise _bad_body()
    return body


def _capsule_reject(e: capsule.CapsuleError) -> HTTPException:
    if e.code == "bad_note":
        return _bad_note()
    if e.code == "unknown_member":
        logger.info("memories.api.member_not_found", view="capsule")
        return HTTPException(status_code=404, detail="Member not found")
    return _bad_body()


def _note_not_found(note_id: int) -> HTTPException:
    logger.info("memories.api.note_not_found", note_id=note_id)
    return HTTPException(status_code=404, detail="Note not found")


# SQLite's INTEGER PRIMARY KEY range: an id outside it names no note (and
# would overflow the driver), so it is 404 like any other unknown note.
NOTE_ID_MAX = 2**63 - 1


def _check_note_id(note_id: int) -> None:
    if not 1 <= note_id <= NOTE_ID_MAX:
        logger.info("memories.api.note_not_found", reason="note_id_range")
        raise HTTPException(status_code=404, detail="Note not found")


@router.get("/{service}/capsule")
async def capsule_list_route(
    service: str,
    day_q: str | None = Query(None, alias="date"),
    member: str | None = Query(None),
    card: str | None = Query(None),
) -> dict:
    """The fan's notes on one anchor (``capsule.notes_for_anchor``).

    Either ``date`` (``YYYY-MM-DD``, the day notes) or ``member`` (chat path
    of any of her rooms) + ``card`` (a card key) -- anything else is 400.
    """
    service, service_data_dir = _canonical(service)
    if (day_q is None) == (member is None and card is None):
        logger.warning("memories.api.reject", reason="bad_anchor")
        raise HTTPException(status_code=400, detail="Invalid anchor")
    if day_q is not None:
        with _store_guard("capsule_list"):
            return await capsule.notes_for_anchor(
                service,
                service_data_dir,
                day=_parse_day(day_q),
                member=None,
                card_key=None,
            )
    if member is None or card is None or not capsule.valid_card_key(card):
        logger.warning("memories.api.reject", reason="bad_anchor")
        raise HTTPException(status_code=400, detail="Invalid anchor")
    summary = await _person(service_data_dir, member, view="capsule")
    with _store_guard("capsule_list"):
        return await capsule.notes_for_anchor(
            service, service_data_dir, day=None, member=summary, card_key=card
        )


@router.get("/{service}/capsule/due")
async def capsule_due_route(service: str, month_day: str | None = Query(None)) -> dict:
    """The notes resurfacing on ``month_day`` (``MM-DD``) this JST year.

    ``capsule.resurfacing``: each with ``years_ago`` and her message of the
    anchor day. A malformed or impossible ``month_day`` is 400.
    """
    now = datetime.now(timezone.utc)
    service, service_data_dir = _canonical(service)
    try:
        if month_day is None:  # required; 400 like every other bad date
            raise ValueError("missing")
        on_this_day.parse_month_day(month_day)
    except ValueError:
        logger.warning("memories.api.reject", reason="bad_date")
        raise HTTPException(status_code=400, detail="Invalid date") from None
    with _store_guard("capsule_due"):
        return await capsule.resurfacing(
            service, service_data_dir, month_day=month_day, now=now
        )


@router.post("/{service}/capsule")
async def capsule_create_route(service: str, request: Request) -> dict:
    """Write a capsule note (``capsule.create_note``); returns the note.

    Body ``{"anchor": {"kind": "day", "date"} | {"kind": "card", "member",
    "card_key", "date"}, "body": str}``. A malformed body or anchor is 400
    ``bad_body``; an empty or over-long note 400 ``bad_note``; a card
    ``member`` no person owns (or another service's) 404, one escaping the
    output dir 400, and one looked up while the room listing was not whole
    503 ``rooms_unlisted``, whether or not a listed person owns it (as
    ``_person`` with ``for_write``).
    """
    now = datetime.now(timezone.utc)
    service, service_data_dir = _canonical(service)
    body = await _capsule_body(request, _CAPSULE_CREATE_KEYS)
    try:
        with _store_guard("capsule_create"):
            return await capsule.create_note(
                service,
                service_data_dir,
                anchor=body["anchor"],
                body=body["body"],
                now=now,
            )
    except capsule.CapsuleError as e:
        raise _capsule_reject(e) from None
    except people.RoomsUnlisted as e:
        logger.warning(
            "memories.api.reject",
            reason=ROOMS_UNLISTED,
            op="capsule_create",
            found=e.found,
        )
        raise HTTPException(status_code=503, detail=ROOMS_UNLISTED) from None
    except people.ForeignServiceError:
        logger.warning("memories.api.reject", reason="other_service")
        raise HTTPException(status_code=404, detail="Member not found") from None
    except ArchiveReadError:
        logger.warning("memories.api.reject", reason="outside_output_dir")
        raise HTTPException(status_code=400, detail="Invalid member path") from None


@router.put("/{service}/capsule/{note_id}")
async def capsule_update_route(service: str, note_id: int, request: Request) -> dict:
    """Replace a note's body (``{"body": str}``); 404 for an unknown note,
    another service's or an id outside 1..2^63-1, 400 ``bad_note`` /
    ``bad_body`` for a bad body."""
    now = datetime.now(timezone.utc)
    service, service_data_dir = _canonical(service)
    _check_note_id(note_id)
    body = await _capsule_body(request, _CAPSULE_UPDATE_KEYS)
    try:
        with _store_guard("capsule_update"):
            note = await capsule.update_note(
                service, service_data_dir, note_id=note_id, body=body["body"], now=now
            )
    except capsule.CapsuleError as e:
        raise _capsule_reject(e) from None
    if note is None:
        raise _note_not_found(note_id)
    return note


@router.delete("/{service}/capsule/{note_id}", status_code=204)
async def capsule_delete_route(service: str, note_id: int) -> Response:
    """Delete a note; 404 for an unknown note, another service's or an id
    outside 1..2^63-1."""
    service, service_data_dir = _canonical(service)
    _check_note_id(note_id)
    with _store_guard("capsule_delete"):
        found = await capsule.delete_note(service, service_data_dir, note_id=note_id)
    if not found:
        raise _note_not_found(note_id)
    return Response(status_code=204)


@router.get("/{service}/same-time")
async def same_time_route(service: str) -> dict | None:
    """同じ時刻 for the current JST minute (``same_time.same_time``), or ``null``."""
    now = datetime.now(timezone.utc)
    service, service_data_dir = _canonical(service)
    await _require_listed(service_data_dir, "same_time")
    return await same_time.same_time(service, service_data_dir, now=now)


SEED_RE = re.compile(r"^\d{1,18}\Z")


def _parse_seed(raw: str | None) -> int | None:
    """The 🎲 seed: absent, or 1-18 ASCII digits; anything else is 400."""
    if raw is None:
        return None
    if not SEED_RE.match(raw):
        logger.warning("memories.api.reject", reason="bad_seed")
        raise HTTPException(status_code=400, detail="Invalid seed")
    return int(raw)


def _parse_recent(raw: str | None) -> frozenset[int]:
    """Recently shown message ids: comma-separated, each 1-18 ASCII digits, at
    most ``day24.RECENT_MAX``; anything else is 400."""
    if raw is None:
        return frozenset()
    parts = raw.split(",")
    if len(parts) > day24.RECENT_MAX or not all(SEED_RE.match(p) for p in parts):
        logger.warning("memories.api.reject", reason="bad_recent")
        raise HTTPException(status_code=400, detail="Invalid recent")
    return frozenset(int(p) for p in parts)


@router.get("/{service}/memoir/day24")
async def memoir_day24_route(
    service: str,
    member: str = Query(...),
    seed: str | None = Query(None),
    recent: str | None = Query(None),
) -> dict:
    """彼女の24時間 of the person owning ``member`` (``day24.build_day24``).

    ``seed`` (1-18 digits, else 400) rebuilds the day (🎲); without it the
    JST date picks the day. ``recent`` (comma-separated ids the client showed
    in its last re-rolls, else 400) are avoided. ``{"slots": []}`` when her
    day is too thin.
    """
    now = datetime.now(timezone.utc)
    service, service_data_dir = _canonical(service)
    parsed = _parse_seed(seed)
    shown = _parse_recent(recent)
    summary = await _person(service_data_dir, member, view="day24")
    return await day24.build_day24(
        service, service_data_dir, summary, seed=parsed, now=now, recent=shown
    )


@router.get("/{service}/then-now/first-meet")
async def then_now_first_meet_route(
    service: str, member: str = Query(...)
) -> dict | None:
    """初見と今 of the person owning ``member`` as same-kind rows
    (``then_now.then_now_first_meet``), or ``null`` when no row has both sides."""
    service, service_data_dir = _canonical(service)
    summary = await _person(service_data_dir, member, view="then_now")
    return await then_now.then_now_first_meet(service, service_data_dir, summary)


@router.get("/{service}/hub")
async def hub_route(service: str) -> dict:
    """The Memories hub board (``hub.build_hub``): moment, counts, countdown."""
    now = datetime.now(timezone.utc)
    service, service_data_dir = _canonical(service)
    await _require_listed(service_data_dir, "hub")
    return await hub.build_hub(service, service_data_dir, now=now)


@router.post("/export")
async def export_store(
    request: Request, kind: exports.ExportKind = Query(...)
) -> dict[str, str]:
    """Hold a rendered PNG export in memory for a download.

    The body is the raw file. Its signature must match ``kind`` (else 400) and it
    may be at most ``exports.MAX_BYTES`` (else 413). Returns ``{"token": ...}``
    for ``GET /api/memories/export/{token}``. Nothing is written to disk.
    """
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > exports.MAX_BYTES:
        logger.warning("memories.export.reject", kind=kind, reason="too_large")
        raise HTTPException(status_code=413, detail="Export too large")
    chunks = await _read_capped(request, exports.MAX_BYTES)
    if chunks is None:
        logger.warning("memories.export.reject", kind=kind, reason="too_large")
        raise HTTPException(status_code=413, detail="Export too large")
    data = await asyncio.to_thread(_join_body, chunks)
    total = len(data)
    if not exports.magic_matches(kind, data):
        logger.warning(
            "memories.export.reject",
            kind=kind,
            size_kb=total // 1024,
            reason="magic_mismatch",
        )
        raise HTTPException(status_code=400, detail="Content does not match kind")
    token, evicted = exports.store.put(kind, data)
    logger.info(
        "memories.export.stored",
        kind=kind,
        size_kb=total // 1024,
        evicted=evicted,
        outcome="stored",
    )
    return {"token": token}


@router.get("/export/{token}")
async def export_fetch(token: str, filename: str | None = Query(None)) -> Response:
    """Return a held export as an attachment (the webview opens its save dialog).

    ``filename`` is sanitised and its extension forced to the export's kind.
    Unknown or expired tokens are 404. The entry stays until its TTL, so a
    repeated request from the webview still succeeds.
    """
    entry = exports.store.get(token)
    if entry is None:
        logger.info("memories.export.fetch", outcome="not_found")
        raise HTTPException(status_code=404, detail="Export not found")
    name = exports.sanitize_filename(filename, entry.kind)
    logger.info(
        "memories.export.fetch",
        kind=entry.kind,
        size_kb=len(entry.data) // 1024,
        outcome="served",
    )
    return Response(
        content=entry.data,
        media_type=exports.MEDIA_TYPES[entry.kind],
        headers={
            "Content-Disposition": exports.content_disposition(name, entry.kind),
            "X-Content-Type-Options": "nosniff",
        },
    )
