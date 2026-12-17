"""The year recap's slides and poster data (spec §5.4, §7, §8.3, §9).

One pure builder per slide turns the already-computed text analysis
(``recap_text.YearText``), the period (``recap_period.Period``) and the photo
picks (``recap_photos``) of one member's year into the slide's ``data`` dict,
exactly as spec §9 lists it, or ``None`` when the slide's show condition
(§7 table) fails. Rule-based and deterministic: every pick states its
tie-break and no ``set`` is iterated to choose.

Logs carry slide keys, rule codes, counts, scores and message ids only, never
her text, a name or a path: ``recap.slide_skipped`` (``slide``, ``reason``),
``recap.select`` (``slide``, ``rule``, ``score``, ``message_id``).
"""

from __future__ import annotations

import statistics
from collections import Counter
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import date
from typing import Any

import structlog

from backend.services.memories import heart
from backend.services.memories.facts import Fact
from backend.services.memories.people import media_url_of
from backend.services.memories.recap_period import Period
from backend.services.memories.recap_photos import HER, Photo
from backend.services.memories.recap_text import Line, YearText, clip_text

logger = structlog.get_logger(__name__)

Item = tuple[str, Fact]  # (member_dir, fact), as in recap.py
Key = tuple[str, int]  # (member_dir, message id)

DAY_START_MIN = 5 * 60  # her day runs from 05:00 to 04:59
LATE_FROM_MIN = 30  # the latest-night pin: 00:30 …
LATE_TO_MIN = 4 * 60 + 59  # … to 04:59
THOUSANDTH = 1000
MAX_PINS = 5


@dataclass(frozen=True)
class SlideInputs:
    """Everything the slide builders read for one member-year."""

    service: str
    year: int
    period: Period
    items: tuple[
        Item, ...
    ]  # her non-promo, non-welcome facts inside the period, by (ts, id)
    texts: Callable[
        [str, int], str
    ]  # (member_dir, message id) -> her text ("" when none)
    year_text: YearText
    photos: tuple[Photo, ...]  # every non-promo picture of the period with a media file
    paths: Mapping[str, str]  # member_dir -> chat path (payload "member_path")
    birthday: date | None  # her birthday in ``year`` (None when unknown)
    quiet_days: frozenset[date]  # collective quiet days of the service
    nickname_messages: int


class Reserved:
    """Lines already shown by an earlier slide (§5.4: one line, one place).

    A text is taken when it is a ``heart.near_duplicate`` of a reserved line
    or has the same ``heart.sig_key``.
    """

    def __init__(self) -> None:
        self._lines: list[tuple[str, str]] = []  # (text, sig key)

    def taken(self, text: str) -> bool:
        """True when ``text`` repeats a reserved line."""
        key = heart.sig_key(text)
        return any(key == k or heart.near_duplicate(text, t) for t, k in self._lines)

    def take(self, text: str) -> None:
        """Reserve ``text``."""
        self._lines.append((text, heart.sig_key(text)))


# --- shared helpers ------------------------------------------------------------


def _skip(slide: str, reason: str) -> None:
    logger.info("recap.slide_skipped", slide=slide, reason=reason)


def _select(slide: str, rule: str, score: float, message_id: int | None) -> None:
    logger.info(
        "recap.select", slide=slide, rule=rule, score=score, message_id=message_id
    )


def _text(inp: SlideInputs, item: Item) -> str:
    member_dir, f = item
    return inp.texts(member_dir, f.id)


def _hhmm(f: Fact) -> str:
    return f"{f.hour}:{f.minute:02d}"


def photo_json(inp: SlideInputs, p: Photo) -> dict[str, Any]:
    """The ``Photo`` object of spec §9.

    ``face`` is her box, else the main face box, else ``None``; ``is_her`` is
    ``None`` without face info or a known identity, else ``her >= HER``.
    ``w`` / ``h`` are ``None`` when the file was unreadable.
    """
    f = p.faces
    box = None
    if f is not None:
        box = f.her_box or (f.main_box if f.count >= 1 else None)
    return {
        "message_id": p.key[1],
        "member_path": inp.paths[p.key[0]],
        "media_url": media_url_of(inp.service, p.media_file),
        "date": p.date.isoformat(),
        "w": p.w,
        "h": p.h,
        "face": None
        if box is None
        else {"x": box[0], "y": box[1], "w": box[2], "h": box[3]},
        "is_her": None if f is None or f.her is None else f.her >= HER,
        "favorited": p.favorited,
    }


def line_json(inp: SlideInputs, line: Line) -> dict[str, Any]:
    """The ``Sentence`` object of spec §9."""
    return {
        "text": line.text,
        "date": line.date.isoformat(),
        "message_id": line.key[1],
        "member_path": inp.paths[line.key[0]],
        "favorited": line.favorited,
    }


# --- 0 cover ---------------------------------------------------------------------


def slide_cover(
    inp: SlideInputs, cover: Photo | None, months: Mapping[int, Photo]
) -> dict[str, Any]:
    """§7 cover: the cover photo and a film strip of month-best photos (month order).

    The ★ video arrives in a later wave (``video`` is ``None``).
    """
    if cover is not None:
        _select("cover", "cover", 0.0, cover.key[1])
    return {
        "photo": None if cover is None else photo_json(inp, cover),
        "video": None,
        "film": [
            {"month": m, "photo": photo_json(inp, months[m])} for m in sorted(months)
        ],
    }


# --- 1 first_words -------------------------------------------------------------------


def slide_first_words(inp: SlideInputs) -> dict[str, Any] | None:
    """§7.1: her first text of the period, clipped; ``None`` when she wrote none."""
    for item in inp.items:
        f = item[1]
        text = _text(inp, item)
        if f.type != "text" or not text.strip():
            continue
        _select("first_words", "first_text", 0.0, f.id)
        return {
            "text": clip_text(text),
            "date": f.jst_date.isoformat(),
            "time": _hhmm(f),
            "new_year": f.jst_date.month == 1 and f.jst_date.day <= 3,
        }
    _skip("first_words", "no_text")
    return None


# --- 2 her_day ---------------------------------------------------------------------------


def _day_minutes(items: tuple[Item, ...]) -> dict[date, list[int]]:
    """Minutes of each of her days; a message before 05:00 is the previous day + 1440."""
    out: dict[date, list[int]] = {}
    for _, f in items:
        minute = f.hour * 60 + f.minute
        day = f.jst_date
        if minute < DAY_START_MIN:
            day = date.fromordinal(day.toordinal() - 1)
            minute += 1440
        out.setdefault(day, []).append(minute)
    return out


def _median_min(values: list[int]) -> int | None:
    return int(round(statistics.median(values))) if values else None


def slide_her_day(inp: SlideInputs) -> dict[str, Any]:
    """§7.2: hour histogram, peak hour, median first / last minute, greetings, phrases.

    ``peak_hour`` is the hour with the most messages; ties go to the hour that
    comes first in her day (from 05:00).
    """
    hours = [0] * 24
    for _, f in inp.items:
        hours[f.hour] += 1
    peak = max(range(24), key=lambda h: (hours[h], -((h - 5) % 24)))
    per_day = _day_minutes(inp.items)
    yt = inp.year_text
    return {
        "hours": hours,
        "peak_hour": peak,
        "first_median_min": _median_min([min(v) for v in per_day.values()]),
        "last_median_min": _median_min([max(v) for v in per_day.values()]),
        "ohayo_days": len(
            {f.jst_date for _, f in inp.items if f.has_greeting("ohayo")}
        ),
        "oyasumi_days": len(
            {f.jst_date for _, f in inp.items if f.has_greeting("oyasumi")}
        ),
        "mata_ashita_days": yt.mata_ashita_days,
        "phrases": [
            {"text": p.text, "count": p.count, "hour": p.hour} for p in yt.phrases
        ],
    }


# --- 3 year_map ---------------------------------------------------------------------------


def _quartiles(counts: Mapping[date, int]) -> list[int]:
    """Cut points of the daily counts: the sorted values at 25 / 50 / 75 % (prototype)."""
    values = sorted(counts.values())
    if not values:
        return [0, 0, 0]
    return [values[int(len(values) * q)] for q in (0.25, 0.5, 0.75)]


def _latest(inp: SlideInputs) -> tuple[Item, str] | None:
    """The text item with the latest clock time in 00:30–04:59 (ties: the earlier)."""
    best: tuple[int, Item, str] | None = None
    for item in inp.items:
        f = item[1]
        minute = f.hour * 60 + f.minute
        if not LATE_FROM_MIN <= minute <= LATE_TO_MIN:
            continue
        text = _text(inp, item)
        if not text.strip():
            continue
        if best is None or minute > best[0]:
            best = (minute, item, text)
    return None if best is None else (best[1], best[2])


def _pins(
    inp: SlideInputs, counts: Mapping[date, int], letter_day: date | None
) -> list[dict[str, Any]]:
    """§7.3 pins: collected in order, one per date (the earlier kind wins), by date, five at most."""
    yt = inp.year_text
    pins: dict[date, dict[str, Any]] = {}

    def best_quote(day: date) -> str | None:
        ln = yt.day_best.get(day)
        return None if ln is None else ln.text

    def pin(day: date, kind: str, quote: str | None, **extra: Any) -> None:
        if day in pins:
            return
        pins[day] = {"date": day.isoformat(), "kind": kind, "quote": quote, **extra}
        _select("year_map", kind, 0.0, None)

    if counts:
        top = max(sorted(counts), key=lambda d: counts[d])  # ties: the earliest
        pin(top, "top_day", best_quote(top), n=counts[top])
    if inp.birthday is not None and counts.get(inp.birthday):
        pin(inp.birthday, "birthday", best_quote(inp.birthday))
    if letter_day is not None and yt.letter is not None:
        pin(letter_day, "letter", None, chars=yt.letter.chars)
    late = _latest(inp)
    if late is not None:
        item, text = late
        pin(
            item[1].jst_date,
            "latest",
            clip_text(text, limit=40, lines=2),
            time=_hhmm(item[1]),
        )
    quiet = sorted(d for d in inp.quiet_days if inp.period.start <= d <= inp.period.end)
    if quiet:
        pin(quiet[0], "quiet", None)
    if len(pins) < 4 and len(inp.items) >= THOUSANDTH:
        day = inp.items[THOUSANDTH - 1][1].jst_date
        pin(day, "thousandth", best_quote(day))
    if len(pins) < 3 and inp.items:
        pin(inp.items[0][1].jst_date, "first", None)
    return [pins[d] for d in sorted(pins)][:MAX_PINS]


def slide_year_map(inp: SlideInputs, letter_day: date | None) -> dict[str, Any]:
    """§7.3: daily counts, intensity cut points, off and ★ days, and the pins."""
    counts = Counter(f.jst_date for _, f in inp.items)
    p = inp.period
    return {
        "month_from": p.start.month,
        "month_to": p.end.month if p.ended else 12,
        "counts": {d.isoformat(): counts[d] for d in sorted(counts)},
        "quartiles": _quartiles(counts),
        "off": [d.isoformat() for d in sorted(p.off)],
        "star_days": sorted(
            {f.jst_date.isoformat() for _, f in inp.items if f.favorited}
        ),
        "pins": _pins(inp, counts, letter_day),
    }
