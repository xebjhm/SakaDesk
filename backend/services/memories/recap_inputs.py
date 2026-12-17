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
  (``streak_inputs``).
- **Items**: her own messages inside the period, by ``(ts, id)``.
- **Texts**: one ``facts.load_texts`` per room, for the items with text and
  every caption id; anything else reads as ``""``.
- **Photos**: ``recap_photos.face_pool`` of the period's pictures with a
  media file, plus every picture whose caption gives it to the fan
  (``recap_text.gift_weight`` > 0), by ``(ts, key)``; each pool photo's size
  is read once from the file header (``None`` when unreadable).
- **Quiet days** (§7.3): ``quiet_candidates`` gives one member's
  message-less days whose next text comes within two days (facts only);
  ``confirm_quiet`` keeps those whose next text has a cause word
  (``recap_lexicon.QUIET_CAUSE``: disaster, incident, mourning, restraint),
  loading only those texts; ``quiet_days_of`` does both.

Logs nothing itself; ``recap.py`` logs the counts in ``InputStats``.
"""

from __future__ import annotations

import time
from collections import Counter
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta
from pathlib import Path

from backend.services.memories import facts as mf
from backend.services.memories import heart
from backend.services.memories import index as mi
from backend.services.memories import people
from backend.services.memories import selection as sel
from backend.services.memories import subscriptions
from backend.services.memories.facts import Fact
from backend.services.memories.recap_lexicon import QUIET_CAUSE
from backend.services.memories.recap_period import (
    Period,
    Streak,
    build_period,
    missing_days,
)
from backend.services.memories.recap_photos import Photo, face_pool, image_size
from backend.services.memories.recap_slides import SlideInputs
from backend.services.memories.recap_text import TextMessage, analyse_year, gift_weight
from backend.services.memories.selection import JST

Item = tuple[str, Fact]  # (member_dir, fact)
Key = tuple[str, int]  # (member_dir, message id)
TextLoader = Callable[[str, set[int]], dict[int, str]]  # (member_dir, ids) -> texts

QUIET_MAX_MISSING = 6  # a member missing more days is not considered (§7.3)
QUIET_NEXT_DAYS = 2  # her next text must come within this many days


@dataclass(frozen=True)
class StreakInputs:
    """The subscription history of one person, as ``build_period`` takes it."""

    subscription_start: date | None
    streaks: tuple[Streak, ...]
    known_starts: tuple[date, ...]


@dataclass(frozen=True)
class InputStats:
    """Counts for the ``recap.build`` breadcrumb (no text)."""

    sentences: int
    candidates: int
    qa_skipped: int
    text_ms: int
    photos: int
    sizes_unreadable: int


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
    """``subscriptions.json`` read once: streaks and stored starts per group id."""

    streaks: dict[str, list[dict[str, str]]]
    starts: dict[str, str]


def load_subscriptions(service_data_dir: Path) -> Subscriptions:
    """Read ``subscriptions.json`` once (``load_streaks`` and the stored starts)."""
    return Subscriptions(
        streaks=subscriptions.load_streaks(service_data_dir),
        starts=subscriptions.load_subscription_starts(service_data_dir),
    )


def streak_inputs(subs: Subscriptions, summary: mi.MemberSummary) -> StreakInputs:
    """Streaks and known starts of the person's groups.

    ``known_starts`` holds each group's stored ``earliest_start`` and every
    streak's ``start``; malformed dates are dropped.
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
                )
            )
    starts = subs.starts
    known = [d for g in sorted(groups & set(starts)) if (d := parse_day(starts[g]))]
    known += [s.start for s in streaks]
    return StreakInputs(
        subscription_start=parse_day(summary.subscription_start),
        streaks=tuple(sorted(streaks, key=lambda s: (s.start, s.seen_from))),
        known_starts=tuple(sorted(set(known))),
    )


def member_period(
    year: int, now: datetime, days: dict[date, int], si: StreakInputs
) -> Period | None:
    """Her period of ``year`` as of ``now`` (``None`` without a message)."""
    return build_period(
        year,
        now.astimezone(JST).date(),
        days,
        subscription_start=si.subscription_start,
        streaks=si.streaks,
        known_starts=si.known_starts,
    )


def room_loader(service_data_dir: Path) -> TextLoader:
    """A ``TextLoader`` reading ``messages.json`` of a room under the service."""

    def load(member_dir: str, ids: set[int]) -> dict[int, str]:
        return mf.load_texts(service_data_dir, service_data_dir / member_dir, ids)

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
) -> tuple[SlideInputs, InputStats]:
    """The ``SlideInputs`` of her year (see the module docstring) and its counts."""
    items = tuple(
        sorted(
            (i for i in own if period.start <= i[1].jst_date <= period.end),
            key=lambda i: (i[1].ts, i[1].id, i[0]),
        )
    )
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

    pictures = {i: p for i in items if (p := _photo(i)) is not None}
    fact_of = {p.key: i[1] for i, p in pictures.items()}
    pool = {p.key: p for p in face_pool(list(pictures.values()))}
    for (rel, f), p in pictures.items():
        if f.caption_id is not None and gift_weight(texts(rel, f.caption_id)) > 0:
            pool.setdefault(p.key, p)
    photos = tuple(
        _sized(service_data_dir, p, fact_of[p.key])
        for p in sorted(pool.values(), key=lambda p: (p.ts, p.key))
    )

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
        paths={
            rel: people.chat_path(service_data_dir, rel) for rel in summary.member_dirs
        },
        birthday=birthday,
        quiet_days=quiet_days,
        nickname_messages=sum(1 for _, f in items if f.has_nickname),
    )
    stats = InputStats(
        sentences=year_text.sentences_seen,
        candidates=len(year_text.candidates),
        qa_skipped=year_text.qa_skipped,
        text_ms=text_ms,
        photos=len(photos),
        sizes_unreadable=sum(1 for p in photos if p.w is None),
    )
    return inp, stats
