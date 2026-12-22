"""From one member's archived facts to the year recap's slide inputs (spec §4–§7).

``recap.py`` owns the window, tiers, cache and API; this module turns a
person's facts plus the side inputs (subscription streaks, the service's quiet
days) into the ``recap_period.Period`` and the ``recap_slides.SlideInputs`` of
one year. Blocking: it runs in the recap's worker thread.

- **Facts window**: JST Jan 1 00:00 of the year to ``min(now, Dec 31
  23:59:59)``, *not* cut by the subscription start (the period rule of §4
  decides where her year starts). ``window_items`` keeps its non-promo facts,
  the subscription welcome included (it counts toward the tier);
  ``own_items`` drops the welcome (no slide shows it).
- **Period**: ``recap_period.build_period`` on her messages per JST date
  (``message_days`` of ``own_items``), today's JST date, the person's
  ``subscription_start`` and the recorded streaks of her groups
  (``streak_inputs``). Its ``ended`` is then the shared decision
  (``decided_period``: ``reach.period_ended`` over her standing with the
  server and her last own message) whenever ``member_period`` is given a
  ``standing``; that decision keeps the silence rule only for a past year the
  server's state cannot settle (see ``reach.period_ended``). Every reader
  takes it from ``year_period``, the one place that derives it.
- **Together days** (``together_of``): her N, the days ``reach.together_days``
  counts from her start to ``reach.reached_until``, over the decided period
  of every year (``year_period``) with the recorded streaks as proven. The
  memoir header's ``subscription_days`` chip (up to today) and the
  overview's ``first`` title (up to the recap year's last day,
  ``year_last_day``) both read it here.
- **Items** (``period_items``): her own messages inside the period, by
  ``(ts, id, member_dir)``.
- **Texts**: one ``facts.load_texts`` per room, for the items with text and
  every caption id; anything else reads as ``""``.
- **Photos** (``pool_photos``): ``recap_photos.face_pool`` of the period's
  pictures with a media file, plus every picture whose caption gives it to
  the fan (``recap_text.gift_weight`` > 0), by ``(ts, key)``; each pool
  photo's size is read once from the file header (``None`` when
  unreadable).
- **Videos** (``pool_videos``): the newest ``VIDEO_POOL`` ★ videos of the
  period with a media file, oldest first (§6.4).
- **Faces** (§6.5): the face modules (they need numpy) are imported inside
  the functions that use them, never at module import. ``face_jobs`` lists
  the worker jobs of one member-year, the photo pool then the ★ videos;
  ``face_jobs_for`` builds them from her facts (``[]`` without a period)
  and appends the fan's chosen photo (``chosen_photo_item``) when it is not
  already a photo job.
  ``pending_jobs`` keeps the jobs still to do for a model: a file that does
  not exist is never queued, nor one that already has a fresh row (one
  batched store read per kind). ``attach_faces`` gives the pool its stored
  faces. With no model (faces off) it reads nothing: ``state``
  ``unavailable``, ``identity`` ``off``. Otherwise it stats every pool
  photo and video (``people.media_rel``); a file that does not exist is
  left out and never counted as missing. It reads the fresh rows, builds
  the background from ``store.embeddings(model, parent=...)`` (only the
  rows of the current output folder: the parent of ``service_data_dir``),
  with her own rooms (her ``member_dirs`` and the pool's rooms) counted as
  one room, and her identity from the pool's readable photo rows
  (``faces.identity``). A photo with a readable row gets its
  ``FaceInfo`` and the row's oriented ``w`` / ``h``; a video whose verdict
  has a ``focus`` becomes a ``recap_photos.Video`` (none without a known
  identity, so such a room gets no cover video). ``missing`` counts the
  existing pool files without a fresh row, ``extra_missing`` the existing
  ``extra`` files without one. ``state`` is ``ready`` when both are 0 or
  the worker has finished with every job the request queued (``settled``:
  a file it could not analyse counts as finished, without faces), else
  ``partial``; ``identity`` is the mode, or
  ``unknown`` without a reference. Any exception while reading the store
  or computing the identity means no faces for this build: ``state``
  ``unavailable``, ``identity`` ``off``, ``failed`` set, and one warning
  ``recap.faces_failed`` (``stage`` ``read`` or ``identity``,
  ``error_type``). ``bg_faces`` and ``bg_rooms`` are the background's
  faces and full rooms (``identity.Background``). ``extra`` photos (the
  fan's chosen photo when it is outside the pool, and the picker's extras)
  have their rows read with the pool's and are faced with the pool's
  identity; they never change the identity, ``missing``, ``her``, ``not_her`` or ``dim``, and
  count only in ``extra_missing`` (so a chosen photo still waiting for its
  analysis makes the state ``partial`` unless the wait settled); with
  faces off or failed they come back unchanged.
- **The fan's choice** (``recap_choice``): ``build_inputs`` resolves the
  stored row against the period's items (``chosen_photo_item``: the
  chosen picture of hers in the period whose file exists;
  ``recap_choice.resolve_sentence``; ``recap_choice.log_stale`` with a
  reason for a part that does not resolve). A chosen photo in the pool is
  the pool's faced photo (one the face step did not return is stale,
  ``not_in_pool``); one outside it is
  sized and passed to ``attach_faces`` as ``extra``. Both land in
  ``SlideInputs.chosen_photo`` / ``chosen_line``.
- **The picker's extras** (``more_photos``, the picker build only): every
  other picture item of the period with a media file, outside the pool and
  not the chosen photo, is appended to ``extra`` unsized (no file is
  opened; ``attach_faces`` reads only its stat), by ``(ts, key)``. Faced from
  their stored rows, they land in ``SlideInputs.extra_photos``; without a
  row they keep ``w`` / ``h`` / ``faces`` ``None``.
- **Quiet days** (§7.3): ``quiet_candidates`` gives one member's
  message-less days whose next text comes within two days (facts only);
  ``confirm_quiet`` keeps those whose next text has a cause word
  (``recap_lexicon.QUIET_CAUSE``: disaster, incident, mourning, restraint),
  loading only those texts; ``quiet_days_of`` does both.

Logs ``recap.faces_failed``, the debug ``recap_period_ended_by_state``
(:func:`decided_period`) and (through ``recap_choice.log_stale``)
``recap.choice_stale``; ``recap.py`` logs the counts in ``InputStats``.
"""

from __future__ import annotations

import time
from collections import Counter
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Literal, cast

import structlog

from backend.services.memories import facts as mf
from backend.services.memories import heart
from backend.services.memories import index as mi
from backend.services.memories import people, recap_choice
from backend.services.memories import selection as sel
from backend.services.memories import subscriptions
from backend.services.memories.facts import Fact
from backend.services.memories.recap_lexicon import QUIET_CAUSE
from backend.services.memories.reach import (
    Ended,
    Standing,
    TogetherDays,
    period_ended,
    person_standing,
    reached_until,
    together_days,
)
from backend.services.memories.recap_period import (
    Period,
    Streak,
    build_period,
    missing_days,
)
from backend.services.memories.recap_photos import (
    Photo,
    Video,
    face_pool,
    image_size,
    is_dim,
)
from backend.services.memories.recap_slides import SlideInputs
from backend.services.memories.recap_text import TextMessage, analyse_year, gift_weight
from backend.services.memories.selection import JST

if TYPE_CHECKING:  # the face modules need numpy: imported where they are used
    import numpy as np

    from backend.services.memories.faces import store
    from backend.services.memories.faces.worker import FaceJob
    from backend.services.memories.subscription_state import ServerStates
    from backend.services.memories.user_store import RecapChoice

logger = structlog.get_logger(__name__)

Item = tuple[str, Fact]  # (member_dir, fact)
Key = tuple[str, int]  # (member_dir, message id)
TextLoader = Callable[[str, set[int]], dict[int, str]]  # (member_dir, ids) -> texts

QUIET_MAX_MISSING = 6  # a member missing more days is not considered (§7.3)
QUIET_NEXT_DAYS = 2  # her next text must come within this many days
VIDEO_POOL = 6  # newest ★ videos of the period scanned for the cover (§6.4)


@dataclass(frozen=True)
class StreakInputs:
    """The subscription history of one person, as ``build_period`` takes it.

    ``known_starts`` are the starts the service reported; an observed start
    (``Streak.start_observed``) is only in ``streaks``.
    """

    subscription_start: date | None
    streaks: tuple[Streak, ...]
    known_starts: tuple[date, ...]

    @property
    def decision_starts(self) -> tuple[date, ...]:
        """Every start that shows a subscription began: ``known_starts`` and the
        streaks' starts, observed ones included (a break did happen). The
        past-year decision (``reach.period_ended``) reads these."""
        return tuple(sorted(set(self.known_starts) | {s.start for s in self.streaks}))


@dataclass(frozen=True)
class InputStats:
    """Counts for the ``recap.build`` and ``recap.identity`` breadcrumbs (no text)."""

    sentences: int
    candidates: int
    qa_skipped: int
    text_ms: int
    photos: int
    sizes_unreadable: int
    faces: str = "unavailable"  # FaceData.state
    faces_missing: int = 0
    extra_missing: int = 0  # FaceData.extra_missing: ``extra`` files still unanalysed
    identity: str = "off"  # FaceData.identity
    faces_counted: int = 0
    her_photos: int = 0
    not_her_photos: int = 0
    dim_photos: int = 0
    videos_scored: int = 0
    faces_failed: bool = False  # FaceData.failed: no faces, not cached
    bg_faces: int = 0  # FaceData.bg_faces
    bg_rooms: int = 0  # FaceData.bg_rooms


def parse_day(raw: str | None) -> date | None:
    """A ``YYYY-MM-DD`` string as a date; ``None`` when empty or malformed."""
    try:
        return date.fromisoformat(raw) if raw else None
    except ValueError:
        return None


def facts_window(year: int, now: datetime) -> tuple[datetime, datetime]:
    """The recap's facts window as aware datetimes (empty when start > end)."""
    start = datetime(year, 1, 1, tzinfo=JST)
    return start, min(now, datetime(year, 12, 31, 23, 59, 59, tzinfo=JST))


def year_last_day(year: int, now: datetime) -> date:
    """The JST date of the facts window's end: Dec 31 of ``year``, or today
    while ``year`` is the current one (the earlier of the two), the day the
    year's period runs to at most."""
    return facts_window(year, now)[1].astimezone(JST).date()


def window_items(tagged: Iterable[Item], year: int, now: datetime) -> list[Item]:
    """Her non-promo facts inside the facts window (the welcome included)."""
    start, end = facts_window(year, now)
    return [i for i in tagged if not i[1].is_promo and start <= i[1].ts <= end]


def own_items(window: Iterable[Item]) -> list[Item]:
    """``window`` without the subscription welcome, by ``(ts, id, member_dir)``."""
    return sorted(
        (i for i in window if not i[1].is_welcome),
        key=lambda i: (i[1].ts, i[1].id, i[0]),
    )


def message_days(own: Iterable[Item]) -> dict[date, int]:
    """Her messages per JST date."""
    return dict(Counter(f.jst_date for _, f in own))


@dataclass(frozen=True)
class Subscriptions:
    """``subscriptions.json`` read once: streaks and stored starts per group id.

    ``unreadable``: the read failed (an ``OSError``; both maps are then
    empty). Each consumer counts it where its read health lives
    (:func:`note_unreadable`), so nothing built from it is stored.
    ``stat``: the file's ``subscriptions.file_stat``, taken before the read,
    for a cache key over this content (never newer than it); not part of
    equality.
    """

    streaks: dict[str, list[subscriptions.StreakRow]]  # by group id, by start
    starts: dict[str, str]
    unreadable: bool
    stat: str = field(default="-", compare=False)


def load_subscriptions(service_data_dir: Path) -> Subscriptions:
    """Read ``subscriptions.json`` once (``subscriptions.read_groups``): its
    streaks, its stored starts, whether the read failed and the file's stat
    taken just before the read. Blocking."""
    stat = subscriptions.file_stat(service_data_dir)
    groups, unreadable = subscriptions.read_groups(service_data_dir)
    return Subscriptions(
        streaks=subscriptions.streaks_of(groups),
        starts=subscriptions.starts_of(groups),
        unreadable=unreadable,
        stat=stat,
    )


def note_unreadable(subs: Subscriptions, health: mf.ReadHealth | None) -> None:
    """Count a failed read of ``subs`` (``subscriptions.UNREADABLE``) in
    ``health``, else in the view build running (``facts.note_failed_read``)."""
    if not subs.unreadable:
        return
    if health is not None:
        health.note(subscriptions.UNREADABLE)
    else:
        mf.note_failed_read(subscriptions.UNREADABLE)


def streak_inputs(subs: Subscriptions, summary: mi.MemberSummary) -> StreakInputs:
    """Streaks and known starts of the person's groups.

    ``known_starts`` holds each group's stored ``earliest_start`` and every
    streak's ``start`` the service reported (not a ``start_observed`` one);
    malformed dates are dropped.
    """
    groups = set(summary.group_ids)
    streaks: list[Streak] = []
    for gid in sorted(groups & set(subs.streaks)):
        for row in subs.streaks[gid]:
            streaks.append(
                Streak(
                    start=date.fromisoformat(row["start"]),
                    seen_from=date.fromisoformat(row["seen_from"]),
                    seen_to=date.fromisoformat(row["seen_to"]),
                    start_observed=row.get("start_observed") is True,
                )
            )
    starts = subs.starts
    known = [d for g in sorted(groups & set(starts)) if (d := parse_day(starts[g]))]
    known += [s.start for s in streaks if not s.start_observed]
    return StreakInputs(
        subscription_start=parse_day(summary.subscription_start),
        streaks=tuple(sorted(streaks, key=lambda s: (s.start, s.seen_from))),
        known_starts=tuple(sorted(set(known))),
    )


def decided_period(
    period: Period | None,
    today: date,
    standing: Standing,
    member_id: str | None,
    *,
    starts: Iterable[date],
) -> Period | None:
    """``period`` with ``ended`` replaced by ``reach.period_ended``.

    ``starts`` are her known subscription starts, observed ones included
    (``StreakInputs.decision_starts``).

    One ``recap_period_ended_by_state`` debug line (member id, year, the
    silence rule's and the decided value, the reason code) when the decision
    differs from the silence rule.
    """
    if period is None:
        return None
    decided, reason = period_ended(period, today, standing, starts=starts)
    if decided == period.ended:
        return period
    logger.debug(
        "recap_period_ended_by_state",
        member_id=member_id,
        year=period.start.year,
        silence_rule=period.ended,
        decided=decided,
        reason=reason,
    )
    return replace(period, ended=decided)


def member_period(
    year: int,
    now: datetime,
    days: dict[date, int],
    si: StreakInputs,
    *,
    standing: Standing | None,
    member_id: str | None = None,
) -> Period | None:
    """Her period of ``year`` as of ``now`` (``None`` without a message).

    With a ``standing`` its ``ended`` is the shared decision
    (:func:`decided_period`); every caller that reads ``ended`` passes one.
    ``None`` keeps the silence rule, for callers that read only the period's
    days (the quiet-day scan, the face jobs, the picker lists). Called only
    by :func:`year_period`.
    """
    today = now.astimezone(JST).date()
    period = build_period(
        year,
        today,
        days,
        subscription_start=si.subscription_start,
        streaks=si.streaks,
        known_starts=si.known_starts,
    )
    if standing is None:
        return period
    return decided_period(period, today, standing, member_id, starts=si.decision_starts)


def year_period(
    summary: mi.MemberSummary,
    tagged: Iterable[Item],
    year: int,
    now: datetime,
    si: StreakInputs,
    standing: Standing | None,
) -> Period | None:
    """Her period of ``year`` from her tagged facts: :func:`member_period`
    over the :func:`message_days` of her :func:`own_items` of the
    :func:`window_items` of ``year``, with ``standing``
    (``reach.person_standing``) and her first member id. The one place a
    member's period of a year is derived (``tagged`` may also be the year's
    :func:`window_items` already: the window of a window is itself). With a
    ``standing`` its ``ended`` is decided; ``None`` keeps the silence rule
    for callers that read only the period's days. The member recap, the
    memoir's together days (:func:`together_of`), the personal poster's
    reach, the quiet-day scan, the picker lists and the face jobs read it
    here."""
    own = own_items(window_items(tagged, year, now))
    return member_period(
        year,
        now,
        message_days(own),
        si,
        standing=standing,
        member_id=summary.member_ids[0] if summary.member_ids else None,
    )


def together_of(
    summary: mi.MemberSummary,
    tagged: Sequence[Item],
    start: date | None,
    now: datetime,
    ended: Ended | None,
    states: ServerStates,
    si: StreakInputs,
    *,
    through: date | None = None,
) -> TogetherDays | None:
    """Her together days, or ``None`` when ``start`` or ``until`` is unknown.

    ``until`` is ``reach.reached_until(ended, today JST)``, and never later
    than ``through`` when one is given (the overview's ``first`` title of a
    year passes :func:`year_last_day`, so a past year's days are counted
    only up to its last day, not up to today; the memoir header passes none:
    its N runs to today). A ``start`` after ``until`` counts no day. The period of
    each year from ``start`` to ``until`` is :func:`year_period` with her
    standing from ``states`` (``reach.person_standing``); the recorded
    streaks ``si.streaks`` count as proven (``reach.together_days``). The
    one recipe behind the memoir header's ``subscription_days`` chip and
    the overview's ``first`` title. No I/O.
    """
    until = reached_until(ended, now.astimezone(JST).date())
    if start is None or until is None:
        return None
    if through is not None:
        until = min(until, through)
    standing = person_standing(summary, tagged, states)
    periods = {
        year: year_period(summary, tagged, year, now, si, standing)
        for year in range(start.year, until.year + 1)
    }
    return together_days(start, until, periods, proven=si.streaks)


def room_loader(
    service_data_dir: Path, health: mf.ReadHealth | None = None
) -> TextLoader:
    """A ``TextLoader`` reading ``messages.json`` of a room under the service.

    A room whose file cannot be read gives ``{}`` and counts in ``health``
    (``facts.load_texts``).
    """

    def load(member_dir: str, ids: set[int]) -> dict[int, str]:
        return mf.load_texts(
            service_data_dir, service_data_dir / member_dir, ids, health=health
        )

    return load


def _load_by_room(load: TextLoader, keys: Iterable[Key]) -> dict[str, dict[int, str]]:
    wanted: dict[str, set[int]] = {}
    for rel, mid in keys:
        wanted.setdefault(rel, set()).add(mid)
    return {rel: load(rel, ids) for rel, ids in sorted(wanted.items())}


def quiet_candidates(
    period: Period, days: dict[date, int], own: Sequence[Item]
) -> dict[date, Item] | None:
    """§7.3, facts only: her missing days with her next text within two days.

    ``None`` when she misses more than ``QUIET_MAX_MISSING`` days (she is not
    considered). Maps each such day to that next text's item.
    """
    missing = missing_days(period, days)
    if len(missing) > QUIET_MAX_MISSING:
        return None
    texted = [i for i in own if i[1].chars > 0]
    candidates: dict[date, Item] = {}
    for d in missing:
        nxt = next((i for i in texted if i[1].jst_date > d), None)
        if nxt is not None and nxt[1].jst_date <= d + timedelta(days=QUIET_NEXT_DAYS):
            candidates[d] = nxt
    return candidates


def confirm_quiet(candidates: dict[date, Item], load: TextLoader) -> set[date]:
    """The candidate days whose next text has a cause word (``QUIET_CAUSE``).

    Only those texts are loaded; none when there is no candidate.
    """
    if not candidates:
        return set()
    texts = _load_by_room(load, ((rel, f.id) for rel, f in candidates.values()))
    return {
        d
        for d, (rel, f) in candidates.items()
        if QUIET_CAUSE.search(heart.nfkc(texts[rel].get(f.id, "")))
    }


def quiet_days_of(
    period: Period,
    days: dict[date, int],
    own: Sequence[Item],
    load: TextLoader,
) -> set[date] | None:
    """§7.3: her message-less days whose next text has a cause word.

    ``quiet_candidates`` then ``confirm_quiet``; ``None`` when she is not
    considered.
    """
    candidates = quiet_candidates(period, days, own)
    return None if candidates is None else confirm_quiet(candidates, load)


def _photo(item: Item) -> Photo | None:
    rel, f = item
    if f.type != "picture" or not f.media_file:
        return None
    return Photo(
        (rel, f.id),
        f.jst_date,
        f.ts,
        f.media_file,
        f.favorited,
        f.photo_score or 0,
        None,
        None,
    )


def _sized(service_data_dir: Path, p: Photo, f: Fact) -> Photo:
    """``p`` with the size of its file (``None`` / ``None`` when unreadable)."""
    rel = people.media_file_for(f)
    size = image_size(service_data_dir / rel) if rel else None
    return replace(p, w=size[0] if size else None, h=size[1] if size else None)


def period_items(own: Sequence[Item], period: Period) -> tuple[Item, ...]:
    """Her own items inside the period, by ``(ts, id, member_dir)``."""
    return tuple(
        sorted(
            (i for i in own if period.start <= i[1].jst_date <= period.end),
            key=lambda i: (i[1].ts, i[1].id, i[0]),
        )
    )


def pool_photos(items: Sequence[Item], texts: Callable[[str, int], str]) -> list[Photo]:
    """§6.5 photo pool, without sizes: ``face_pool`` plus every gift picture, by ``(ts, key)``."""
    pictures = {i: p for i in items if (p := _photo(i)) is not None}
    pool = {p.key: p for p in face_pool(list(pictures.values()))}
    for (rel, f), p in pictures.items():
        if f.caption_id is not None and gift_weight(texts(rel, f.caption_id)) > 0:
            pool.setdefault(p.key, p)
    return sorted(pool.values(), key=lambda p: (p.ts, p.key))


def pool_videos(items: Sequence[Item]) -> list[Item]:
    """The newest ``VIDEO_POOL`` ★ videos with a media file, oldest first."""
    favs = [
        i for i in items if i[1].type == "video" and i[1].favorited and i[1].media_file
    ]
    return sorted(favs, key=lambda i: (i[1].ts, i[1].id, i[0]))[-VIDEO_POOL:]


def face_jobs(
    service_data_dir: Path, items: Sequence[Item], load: TextLoader
) -> list[FaceJob]:
    """The worker jobs of one member-year: the photo pool, then the ★ videos."""
    from backend.services.memories.faces.worker import FaceJob

    caption_keys = [
        (rel, f.caption_id)
        for rel, f in items
        if f.type == "picture" and f.caption_id is not None
    ]
    by_room = _load_by_room(load, caption_keys)

    def texts(member_dir: str, mid: int) -> str:
        return by_room.get(member_dir, {}).get(mid, "")

    sd = str(service_data_dir)
    out: list[FaceJob] = []
    for p in pool_photos(items, texts):
        rel = people.media_rel(p.media_file)
        if rel is not None:
            out.append(FaceJob("photo", sd, p.key[0], rel, service_data_dir / rel))
    for member_dir, f in pool_videos(items):
        rel = people.media_rel(f.media_file)
        if rel is not None:
            out.append(FaceJob("video", sd, member_dir, rel, service_data_dir / rel))
    return out


def chat_paths(service_data_dir: Path, summary: mi.MemberSummary) -> dict[str, str]:
    """Her room folders -> chat paths (the payload's ``member_path``)."""
    return {rel: people.chat_path(service_data_dir, rel) for rel in summary.member_dirs}


def chosen_photo_item(
    service_data_dir: Path,
    choice: RecapChoice | None,
    items: Sequence[Item],
    paths: Mapping[str, str],
) -> tuple[tuple[Item, str] | None, str | None]:
    """The chosen photo's item and media file, or ``None`` and the stale reason.

    ``recap_choice.resolve_photo`` resolves the message; a picture whose file
    does not exist (or has no usable path) does not resolve either
    (``file_missing``). The reason is ``None`` without a photo part.
    """
    it, why = recap_choice.resolve_photo(choice, items, paths)
    if it is None:
        return None, why
    rel = people.media_file_for(it[1])
    if rel is None or not (service_data_dir / rel).is_file():
        return None, "file_missing"
    return (it, rel), None


def face_jobs_for(
    service_data_dir: Path,
    summary: mi.MemberSummary,
    tagged: Sequence[Item],
    year: int,
    now: datetime,
    *,
    choice: RecapChoice | None = None,
    health: mf.ReadHealth | None = None,
    subs: Subscriptions | None = None,
) -> list[FaceJob]:
    """Blocking: ``face_jobs`` of one person's year (``[]`` without a period).

    The fan's chosen photo (``chosen_photo_item``: the message and its file)
    is appended when it resolves and is not already a photo job. A failed
    read of ``subscriptions.json`` or of a room's texts counts in ``health``,
    else in the view build running (``facts.note_failed_read``). ``subs`` is
    the caller's load of ``subscriptions.json`` when it has one (loaded here
    otherwise).
    """
    own = own_items(window_items(tagged, year, now))
    if subs is None:
        subs = load_subscriptions(service_data_dir)
    note_unreadable(subs, health)
    # the period's days only: no standing
    period = year_period(summary, tagged, year, now, streak_inputs(subs, summary), None)
    if period is None:
        return []
    items = period_items(own, period)
    jobs = face_jobs(service_data_dir, items, room_loader(service_data_dir, health))
    found, _ = chosen_photo_item(
        service_data_dir, choice, items, chat_paths(service_data_dir, summary)
    )
    if found is not None and all(
        (j.member_dir, j.media_file) != (found[0][0], found[1])
        for j in jobs
        if j.kind == "photo"
    ):
        from backend.services.memories.faces.worker import FaceJob

        (member_dir, _), rel = found
        jobs.append(
            FaceJob(
                "photo", str(service_data_dir), member_dir, rel, service_data_dir / rel
            )
        )
    return jobs


FaceState = Literal["ready", "partial", "unavailable"]


@dataclass(frozen=True)
class FaceData:
    """The pool with its stored faces (see ``attach_faces`` in the module docstring)."""

    state: FaceState
    photos: tuple[Photo, ...]
    videos: tuple[Video, ...]
    missing: int  # existing pool files without a fresh row
    identity: str  # "centred" | "raw" | "unknown" | "off"
    faces: int  # counted faces in the pool's readable photos
    her: int  # photos whose face is her
    not_her: int  # photos with a face and a known identity that are not her
    dim: int  # photos dim by their stored luma
    failed: bool = False  # a face step raised: no faces for this build, not cached
    bg_faces: int = 0  # faces behind the background's mean (identity.Background)
    bg_rooms: int = 0  # full rooms of the mode decision (identity.Background)
    # attach_faces ``extra``, faced with the pool's identity
    extra: tuple[Photo, ...] = ()
    extra_missing: int = 0  # existing ``extra`` files without a fresh row


def _stamps(
    service_data_dir: Path, pairs: Iterable[tuple[str, str | None]]
) -> dict[tuple[str, str], store.Stamp]:
    """``(member_dir, media_file)`` -> stamp of every file of ``pairs`` that exists.

    ``pairs`` are the pool's photos or videos, or the ``extra`` photos (the
    fan's chosen photo outside the pool, the picker's extras).
    """
    from backend.services.memories.faces import store

    out: dict[tuple[str, str], store.Stamp] = {}
    for member_dir, media_file in pairs:
        rel = people.media_rel(media_file)
        if rel is None:
            continue
        st = store.stamp(service_data_dir / rel)
        if st is not None:
            out[(member_dir, rel)] = st
    return out


def pending_jobs(jobs: Sequence[FaceJob], model: str) -> list[FaceJob]:
    """Blocking: the ``jobs`` still to do for ``model``, in their order.

    A job whose file does not exist is dropped (it is never queued), and so
    is one whose file already has a fresh row. The rows are read in one
    batch per kind and service folder (in practice one per kind). May raise
    ``sqlite3.Error``, like every store read.
    """
    from backend.services.memories.faces import store

    groups: dict[tuple[str, str], dict[store.RoomFile, store.Stamp]] = {}
    for job in jobs:
        st = store.stamp(job.path)
        if st is not None:
            groups.setdefault((job.kind, job.service_dir), {})[
                (job.member_dir, job.media_file)
            ] = st
    fresh: set[tuple[str, str, str, str]] = set()
    for (kind, sd), wanted in sorted(groups.items()):
        read = store.photo_rows if kind == "photo" else store.video_rows
        fresh |= {(kind, sd, *key) for key in read(sd, model, wanted)}
    return [
        j
        for j in jobs
        if (j.member_dir, j.media_file) in groups.get((j.kind, j.service_dir), {})
        and j.key not in fresh
    ]


def _faces_off(
    photos: Sequence[Photo], extra: Sequence[Photo] = (), failed: bool = False
) -> FaceData:
    return FaceData(
        "unavailable",
        tuple(photos),
        (),
        0,
        "off",
        0,
        0,
        0,
        0,
        failed,
        extra=tuple(extra),
    )


def _failed(
    photos: Sequence[Photo], extra: Sequence[Photo], stage: str, e: BaseException
) -> FaceData:
    """One breadcrumb (a stage code and the error type), and no faces for this build."""
    logger.warning("recap.faces_failed", stage=stage, error_type=type(e).__name__)
    return _faces_off(photos, extra, failed=True)


def attach_faces(
    service_data_dir: Path,
    photos: Sequence[Photo],
    videos: Sequence[Item],
    model: str | None,
    *,
    settled: bool = False,
    rooms: Sequence[str] = (),
    extra: Sequence[Photo] = (),
) -> FaceData:
    """The pool with the store's faces (see the module docstring). Blocking.

    ``settled``: the worker has finished with every job the request queued,
    so pool files still without a fresh row do not make the pool partial.
    ``rooms``: her room folders in this service (with the rooms of the
    pool's files, they are her own rooms of the mode decision).
    ``extra``: photos outside the pool faced with the pool's identity and
    left out of the pool's counts (``FaceData.extra``, in the order given);
    an existing one without a fresh row counts in ``extra_missing``, which
    makes the state ``partial`` like ``missing`` does.
    """
    if model is None:
        return _faces_off(photos, extra)
    sd = str(service_data_dir)
    try:
        from backend.services.memories.faces import store

        want_p = _stamps(service_data_dir, ((p.key[0], p.media_file) for p in photos))
        want_v = _stamps(service_data_dir, ((m, f.media_file) for m, f in videos))
        rows = store.photo_rows(sd, model, want_p)
        vrows = store.video_rows(sd, model, want_v)
        want_x = _stamps(service_data_dir, ((p.key[0], p.media_file) for p in extra))
        xrows = store.photo_rows(sd, model, want_x) if want_x else {}
        emb, counts = store.embeddings(model, parent=str(service_data_dir.parent))
    except Exception as e:  # noqa: BLE001 - faces never fail a recap
        return _failed(photos, extra, "read", e)
    missing = len(want_p) - len(rows) + len(want_v) - len(vrows)
    extra_missing = len(want_x) - len(xrows)
    own = {*rooms, *(p.key[0] for p in photos), *(m for m, _ in videos)}
    try:
        return _with_faces(
            photos,
            videos,
            rows,
            vrows,
            emb,
            counts,
            frozenset((sd, m) for m in own),
            missing,
            settled,
            extra,
            xrows,
            extra_missing,
        )
    except Exception as e:  # noqa: BLE001 - faces never fail a recap
        return _failed(photos, extra, "identity", e)


def _with_faces(
    photos: Sequence[Photo],
    videos: Sequence[Item],
    rows: Mapping[store.RoomFile, store.PhotoRow],
    vrows: Mapping[store.RoomFile, store.VideoRow],
    emb: np.ndarray,
    per_room: Mapping[tuple[str, str], int],
    own: frozenset[tuple[str, str]],
    missing: int,
    settled: bool,
    extra: Sequence[Photo],
    xrows: Mapping[store.RoomFile, store.PhotoRow],
    extra_missing: int,
) -> FaceData:
    from backend.services.memories.faces import identity

    bg = identity.background(emb, per_room, own=own)
    ident = identity.identity_for([r for r in rows.values() if r.readable], bg)

    def faced(p: Photo, table: Mapping[store.RoomFile, store.PhotoRow]) -> Photo:
        rel = people.media_rel(p.media_file)
        row = table.get((p.key[0], rel)) if rel is not None else None
        if row is None or not row.readable:
            return p
        return replace(p, w=row.w, h=row.h, faces=identity.face_info(row, ident))

    out = [faced(p, rows) for p in photos]
    vids: list[Video] = []
    for member_dir, f in videos:
        rel = people.media_rel(f.media_file)
        vrow = vrows.get((member_dir, rel)) if rel is not None else None
        verdict = identity.video_verdict(vrow, ident) if vrow is not None else None
        if verdict is not None and verdict.focus is not None and f.media_file:
            vids.append(
                Video(
                    (member_dir, f.id),
                    f.jst_date,
                    f.ts,
                    f.media_file,
                    verdict.score,
                    verdict.start,
                    verdict.end,
                    verdict.focus,
                )
            )
    known = [
        p.faces
        for p in out
        if p.faces is not None and p.faces.count >= 1 and p.faces.her is not None
    ]
    her = sum(1 for fi in known if fi.her is not None and fi.her >= fi.her_min)
    return FaceData(
        "ready" if (missing == 0 and extra_missing == 0) or settled else "partial",
        tuple(out),
        tuple(vids),
        missing,
        ident.mode if ident.known else "unknown",
        ident.faces,
        her,
        len(known) - her,
        sum(1 for p in out if is_dim(p)),
        bg_faces=bg.faces,
        bg_rooms=bg.rooms,
        extra=tuple(faced(p, xrows) for p in extra),
        extra_missing=extra_missing,
    )


def build_inputs(
    *,
    service: str,
    service_data_dir: Path,
    summary: mi.MemberSummary,
    year: int,
    period: Period,
    own: Sequence[Item],
    quiet_days: frozenset[date],
    load: TextLoader,
    faces_model: str | None = None,
    faces_settled: bool = False,
    choice: RecapChoice | None = None,
    more_photos: bool = False,
) -> tuple[SlideInputs, InputStats]:
    """The ``SlideInputs`` of her year (see the module docstring) and its counts.

    ``faces_model`` is the worker's model id, ``None`` when faces are off;
    ``faces_settled`` is ``attach_faces``'s ``settled``; ``choice`` the fan's
    stored poster choice (``None`` without a row); ``more_photos`` adds the
    picker's extras (``SlideInputs.extra_photos``).
    """
    items = period_items(own, period)
    keys: list[Key] = []
    for rel, f in items:
        if f.chars > 0:
            keys.append((rel, f.id))
        if f.caption_id is not None:
            keys.append((rel, f.caption_id))
    by_room = _load_by_room(load, keys)

    def texts(member_dir: str, mid: int) -> str:
        return by_room.get(member_dir, {}).get(mid, "")

    started = time.perf_counter()
    messages = [
        TextMessage(
            key=(rel, f.id),
            jst_date=f.jst_date,
            hour=f.hour,
            minute=f.minute,
            type=f.type,
            favorited=f.favorited,
            is_qa=f.is_qa,
            text=text,
        )
        for rel, f in items
        if (text := texts(rel, f.id)).strip()
    ]
    special = sel.special_dates(year, summary.birthday, summary.subscription_start)
    year_text = analyse_year(messages, special=special)
    text_ms = round((time.perf_counter() - started) * 1000)

    paths = chat_paths(service_data_dir, summary)
    found, photo_why = chosen_photo_item(service_data_dir, choice, items, paths)
    photo_it = found[0] if found is not None else None
    line, line_why = recap_choice.resolve_sentence(choice, items, paths, texts)
    member_id = summary.member_ids[0] if summary.member_ids else None
    fact_of = {(rel, f.id): f for rel, f in items}
    sized = [
        _sized(service_data_dir, p, fact_of[p.key]) for p in pool_photos(items, texts)
    ]
    chosen_key = (photo_it[0], photo_it[1].id) if photo_it is not None else None
    in_pool = chosen_key is not None and any(p.key == chosen_key for p in sized)
    extra: list[Photo] = []
    if photo_it is not None and not in_pool:
        # chosen_photo_item only returns pictures with a media file
        base = cast(Photo, _photo(photo_it))
        extra = [_sized(service_data_dir, base, photo_it[1])]
    chosen_extra = len(extra)  # 1 when the chosen photo leads ``extra``
    if more_photos:
        taken = {p.key for p in sized} | {p.key for p in extra}
        more = [p for i in items if (p := _photo(i)) is not None and p.key not in taken]
        extra += sorted(more, key=lambda p: (p.ts, p.key))
    fd = attach_faces(
        service_data_dir,
        sized,
        pool_videos(items),
        faces_model,
        settled=faces_settled,
        rooms=summary.member_dirs,
        extra=extra,
    )
    photos = fd.photos
    chosen_photo: Photo | None = None
    if in_pool:
        # attach_faces returns every pool photo; should it ever lose this one,
        # the part is stale for this build (never a StopIteration in a thread)
        chosen_photo = next((p for p in photos if p.key == chosen_key), None)
        if chosen_photo is None:
            photo_why = "not_in_pool"
    elif chosen_extra:
        chosen_photo = fd.extra[0]
    extra_photos = fd.extra[chosen_extra:]
    recap_choice.log_stale(photo_why, line_why, member_id=member_id, year=year)

    bday = parse_day(summary.birthday)
    birthday = None
    if bday is not None:
        try:
            birthday = date(year, bday.month, bday.day)
        except ValueError:  # Feb 29 in a common year: Feb 28, as special_dates
            birthday = date(year, bday.month, 28)
    inp = SlideInputs(
        service=service,
        year=year,
        period=period,
        items=items,
        texts=texts,
        year_text=year_text,
        photos=photos,
        videos=fd.videos,
        paths=paths,
        birthday=birthday,
        quiet_days=quiet_days,
        nickname_messages=sum(1 for _, f in items if f.has_nickname),
        chosen_photo=chosen_photo,
        chosen_line=line,
        member_id=member_id,
        extra_photos=extra_photos,
    )
    stats = InputStats(
        sentences=year_text.sentences_seen,
        candidates=len(year_text.candidates),
        qa_skipped=year_text.qa_skipped,
        text_ms=text_ms,
        photos=len(photos),
        sizes_unreadable=sum(1 for p in photos if p.w is None),
        faces=fd.state,
        faces_missing=fd.missing,
        extra_missing=fd.extra_missing,
        identity=fd.identity,
        faces_counted=fd.faces,
        her_photos=fd.her,
        not_her_photos=fd.not_her,
        dim_photos=fd.dim,
        videos_scored=len(fd.videos),
        faces_failed=fd.failed,
        bg_faces=fd.bg_faces,
        bg_rooms=fd.bg_rooms,
    )
    return inp, stats
