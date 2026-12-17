"""The year recap's slides and poster data (spec §5.4, §7, §8.3, §9).

One pure builder per slide turns the already-computed text analysis
(``recap_text.YearText``), the period (``recap_period.Period``) and the photo
picks (``recap_photos``) of one member's year into the slide's ``data`` dict,
exactly as spec §9 lists it, or ``None`` when the slide's show condition
(§7 table) fails. Rule-based and deterministic: every pick states its
tie-break and no ``set`` is iterated to choose.

Logs carry slide keys, rule codes, counts, scores and message ids only, never
her text, a name or a path: ``recap.slide_skipped`` (``slide``, ``reason``),
``recap.select`` (``slide``, ``rule``, ``score``, ``message_id``) and
``recap.slide_floor`` (``count``).
"""

from __future__ import annotations

import re
import statistics
from collections import Counter
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date
from functools import cached_property
from typing import Any

import structlog

from backend.services.memories import heart
from backend.services.memories.facts import Fact
from backend.services.memories.people import media_url_of
from backend.services.memories.recap_period import Period
from backend.services.memories.recap_photos import (
    HER,
    Photo,
    base_score,
    month_best,
    nearness,
    pick_cover,
    pick_hero,
    poster_photos,
)
from backend.services.memories.recap_text import (
    Address,
    Line,
    Phrase,
    YearText,
    address_mode,
    ask_summary,
    clip_text,
    gift_weight,
    reminders,
    shorten_letter,
)

logger = structlog.get_logger(__name__)

Item = tuple[str, Fact]  # (member_dir, fact), as in recap.py
Key = tuple[str, int]  # (member_dir, message id)

DAY_START_MIN = 5 * 60  # her day runs from 05:00 to 04:59
LATE_FROM_MIN = 30  # the latest-night pin: 00:30 …
LATE_TO_MIN = 4 * 60 + 59  # … to 04:59
THOUSANDTH = 1000
MAX_PINS = 5
MONTH_LINE_COLS = 30.0
MIN_MONTH_CELLS = 4
MIN_MONTH_LINES = 3
BUBBLES = 6
BUBBLE_COLS = (26.0, 40.0)  # the second only when fewer than two bubbles fit
MIN_BUBBLES = 2
ASK_BUBBLES = 4
MIN_ONLY_NAME = 2
MIN_ASK_TOPICS_SHOWN = 2
MAX_ASK_TOPICS = 4
MIN_REMINDERS = 3
GIFTS = 3
MIN_GIFTS = 2
VOICE_MIN = 5
VOICE_MIN_SECONDS = 300.0
NIGHT_MIN = 3
LETTER_PHOTO_DAYS = 10
NOTES = 3
MIN_NOTES = 2
NOTE_COLS = 40.0
STARS_MIN = 5
STAR_TILES = 6
MIN_STAR_TILES = 3
STAR_TEXT_LIMIT = 60
STAR_TEXT_LINES = 3
POSTER_SENTENCES = 8
WEEKS = 53

SLIDE_KEYS = (
    "cover",
    "first_words",
    "her_day",
    "year_map",
    "months",
    "you",
    "reminders",
    "for_you",
    "voice",
    "letter",
    "stars",
    "sentence",
)
MIN_SLIDES = 4  # after the cover
SENTENCE_MIN_SCORE = 6.0
LETTER_LIMIT_COLS = 520.0  # display columns the letter slide can show before （中略）
_BLANK_LINES = re.compile(r"\n{2,}")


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

    @cached_property
    def photo_by_key(self) -> dict[Key, Photo]:
        """The pool photos by key, built once."""
        return {p.key: p for p in self.photos}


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


def _photo_of(inp: SlideInputs, item: Item) -> Photo | None:
    """The pool photo of a picture item, else one built without size from its fact.

    ``None`` when the fact has no media file.
    """
    member_dir, f = item
    key = (member_dir, f.id)
    pooled = inp.photo_by_key.get(key)
    if pooled is not None:
        return pooled
    if f.media_file is None:
        return None
    return Photo(
        key, f.jst_date, f.ts, f.media_file, f.favorited, f.photo_score or 0, None, None
    )


def _month_range(period: Period) -> range:
    """Months of the year map: the period's first month to December (or its end)."""
    return range(period.start.month, (period.end.month if period.ended else 12) + 1)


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
    inp: SlideInputs,
    counts: Mapping[date, int],
    letter_day: date | None,
    reserved: Reserved,
) -> list[dict[str, Any]]:
    """§7.3 pins: collected in order, one per date (the earlier kind wins), by date, five at most.

    A shown pin's quote that ``reserved`` holds becomes ``None``; a quote that
    is shown is reserved (date order).
    """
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
    shown = [pins[d] for d in sorted(pins)][:MAX_PINS]
    for p in shown:
        quote = p["quote"]
        if quote is None:
            continue
        if reserved.taken(quote):
            p["quote"] = None
        else:
            reserved.take(quote)
    return shown


def slide_year_map(
    inp: SlideInputs, letter_day: date | None, reserved: Reserved
) -> dict[str, Any]:
    """§7.3: daily counts, intensity cut points, off and ★ days, and the pins.

    Pin quotes follow §5.4: one already shown elsewhere is dropped.
    """
    counts = Counter(f.jst_date for _, f in inp.items)
    p = inp.period
    return {
        "month_from": _month_range(p).start,
        "month_to": _month_range(p).stop - 1,
        "counts": {d.isoformat(): counts[d] for d in sorted(counts)},
        "quartiles": _quartiles(counts),
        "off": [d.isoformat() for d in sorted(p.off)],
        "star_days": sorted(
            {f.jst_date.isoformat() for _, f in inp.items if f.favorited}
        ),
        "pins": _pins(inp, counts, letter_day, reserved),
    }


# --- 4 months -----------------------------------------------------------------------------


def slide_months(
    inp: SlideInputs, months: Mapping[int, Photo], reserved: Reserved
) -> dict[str, Any] | None:
    """§7.4: per month of the map, the month-best photo and the first free short line.

    A month's line is the first of ``year_text.month_lines`` of at most 30
    display columns that ``reserved`` (and an earlier month) does not hold. A
    month with neither is dropped. Shown with at least four cells and three
    lines; only then are its lines reserved.
    """
    local = Reserved()
    cells: list[tuple[int, Photo | None, Line | None]] = []
    for m in _month_range(inp.period):
        photo = months.get(m)
        line = next(
            (
                ln
                for ln in inp.year_text.month_lines.get(m, [])
                if heart.display_cols(ln.text) <= MONTH_LINE_COLS
                and not reserved.taken(ln.text)
                and not local.taken(ln.text)
            ),
            None,
        )
        if photo is None and line is None:
            continue
        if line is not None:
            local.take(line.text)
        cells.append((m, photo, line))
    lines = [ln for _, _, ln in cells if ln is not None]
    if len(cells) < MIN_MONTH_CELLS:
        _skip("months", "too_few_cells")
        return None
    if len(lines) < MIN_MONTH_LINES:
        _skip("months", "too_few_lines")
        return None
    for ln in lines:
        reserved.take(ln.text)
        _select("months", "month_line", ln.score, ln.key[1])
    return {
        "cells": [
            {
                "month": m,
                "photo": None if photo is None else photo_json(inp, photo),
                "line": None if line is None else line_json(inp, line),
            }
            for m, photo, line in cells
        ]
    }


# --- 5 you ----------------------------------------------------------------------------------


@dataclass
class _Bubbles:
    """The ``you`` slide's bubbles being picked: one per date, none reserved."""

    reserved: Reserved
    picked: list[tuple[Line, str]] = field(default_factory=list)  # (line, kind)
    local: Reserved = field(default_factory=Reserved)

    def add(self, line: Line, kind: str, limit: float) -> bool:
        if (
            len(self.picked) >= BUBBLES
            or heart.display_cols(line.text) > limit
            or self.reserved.taken(line.text)
            or self.local.taken(line.text)
            or any(ln.date == line.date for ln, _ in self.picked)
        ):
            return False
        self.picked.append((line, kind))
        self.local.take(line.text)
        return True


def _form_of(text: str, forms: Sequence[str]) -> str | None:
    """The first form of ``forms`` in ``text`` (NFKC; 君 also read as きみ)."""
    norm = heart.nfkc(text)
    folded = norm.replace("君", "きみ")
    return next((f for f in forms if f in norm or f in folded), None)


def _ask_bubbles(
    yt: YearText, topics: Sequence[str], bubbles: _Bubbles, limit: float
) -> None:
    """Up to four questions, one per topic first, spread over the year.

    The four slots go round the topics in order (capped by each topic's
    examples); a topic with ``w`` slots tries the examples at the centres of
    ``w`` equal parts of its date-ordered list first, then the rest in date
    order. Called once per column limit; questions already picked count.
    """
    exs = {
        t: sorted(yt.ask_examples.get(t, []), key=lambda ln: (ln.date, ln.key))
        for t in topics
    }
    want = dict.fromkeys(exs, 0)
    slots = ASK_BUBBLES
    while slots:
        grew = False
        for t, lines in exs.items():
            if slots and want[t] < len(lines):
                want[t] += 1
                slots -= 1
                grew = True
        if not grew:
            break
    for t, lines in exs.items():
        w, n = want[t], len(lines)
        order = [(2 * q + 1) * n // (2 * w) for q in range(w)]
        order += [i for i in range(n) if i not in order]
        got = sum(1 for ln, kind in bubbles.picked if kind == "ask" and ln in lines)
        for i in order:
            if got >= w:
                break
            if bubbles.add(lines[i], "ask", limit):
                got += 1


def _quotas(address: Address, left: int) -> dict[str, int]:
    """Bubbles per form: all for one form; for two, in proportion (each >= 1)."""
    if address.mode in ("two", "shift"):
        total = sum(address.counts) or 1
        return {
            f: max(1, round(left * n / total))
            for f, n in zip(address.forms, address.counts)
        }
    return {address.forms[0]: left}


def _on_side(address: Address, form: str, day: date) -> bool:
    """With a shift, the early form only before ``shift_month``, the late from it on."""
    if address.mode != "shift" or address.shift_month is None:
        return True
    return (day.month < address.shift_month) == (form == address.forms[0])


def slide_you(inp: SlideInputs, reserved: Reserved) -> dict[str, Any] | None:
    """§7.5: how she addresses the fan, what she asks, and up to six bubbles.

    Bubbles, one per date and none ``reserved``: first up to four questions
    (when ``ask_summary`` holds; from its four top topics), then per form the lines that show it — from
    ``year_text.notes`` and her ``you`` candidates holding the form (best
    score first) — within the forms' quotas and, with a shift, from the form's
    own side; then notes that show no form. All at most 26 display columns,
    retried at 40 when fewer than two fit. ``None`` without an address or with
    fewer than two bubbles; otherwise the bubbles are reserved.
    """
    yt = inp.year_text
    address = address_mode(yt, nickname_messages=inp.nickname_messages)
    if address is None:
        _skip("you", "no_address")
        return None
    bubbles = _Bubbles(reserved)
    summary = ask_summary(yt)
    top = [] if summary is None else summary[1][:MAX_ASK_TOPICS]
    quota: dict[str, int] | None = None
    pool = list(yt.notes)
    for wanted in address.forms:
        pool += sorted(
            (
                c
                for c in yt.candidates
                if "you" in c.tags and _form_of(c.text, [wanted])
            ),
            key=lambda c: (-c.score, c.date, c.key),
        )
    for limit in BUBBLE_COLS:
        if limit != BUBBLE_COLS[0] and len(bubbles.picked) >= MIN_BUBBLES:
            break
        _ask_bubbles(yt, [t for t, _ in top], bubbles, limit)
        if quota is None:
            quota = _quotas(address, BUBBLES - len(bubbles.picked))
        for ln in pool:
            form = _form_of(ln.text, address.forms)
            if (
                form is not None
                and quota[form] > 0
                and _on_side(address, form, ln.date)
                and bubbles.add(ln, form, limit)
            ):
                quota[form] -= 1
        for ln in pool:
            if _form_of(ln.text, address.forms) is None:
                bubbles.add(ln, "note", limit)
    if len(bubbles.picked) < MIN_BUBBLES:
        _skip("you", "too_few_bubbles")
        return None
    picked = sorted(bubbles.picked, key=lambda b: (b[0].date, b[0].key))
    for ln, kind in picked:
        reserved.take(ln.text)
        rule = kind if kind in ("ask", "note") else "form"
        _select("you", rule, ln.score, ln.key[1])
    data: dict[str, Any] = {"mode": address.mode, "forms": list(address.forms)}
    if address.mode == "shift":
        data["shift_month"] = address.shift_month
    data["nickname_count"] = inp.nickname_messages
    data["you_sentences"] = yt.you_sentences
    data["asks"] = (
        None
        if summary is None
        else {
            "n": summary[0],
            "topics": [{"key": t, "n": n} for t, n in top]
            if len(top) >= MIN_ASK_TOPICS_SHOWN
            else [],
        }
    )
    first = yt.only_name[0] if len(yt.only_name) >= MIN_ONLY_NAME else None
    data["only_name"] = (
        None
        if first is None
        else {
            "n": len(yt.only_name),
            "text": first.text,
            "date": first.date.isoformat(),
        }
    )
    data["bubbles"] = [
        {"text": ln.text, "date": ln.date.isoformat(), "kind": kind}
        for ln, kind in picked
    ]
    return data


# --- 6 reminders ----------------------------------------------------------------------------


def slide_reminders(inp: SlideInputs, reserved: Reserved) -> dict[str, Any] | None:
    """§7.6: ``recap_text.reminders`` minus reserved lines; ``None`` below three cards.

    A topic whose example is reserved takes its next example (best score
    first, ties: the earlier); a topic with none left is dropped. Shown cards
    reserve their lines.
    """
    yt = inp.year_text
    local = Reserved()
    cards: list[tuple[str, int, Line]] = []
    for r in reminders(yt):
        rest = sorted(
            (ln for ln in yt.care_examples.get(r.topic, []) if ln != r.line),
            key=lambda ln: -ln.score,
        )
        line = next(
            (
                ln
                for ln in (r.line, *rest)
                if not reserved.taken(ln.text) and not local.taken(ln.text)
            ),
            None,
        )
        if line is None:
            continue
        local.take(line.text)
        cards.append((r.topic, r.count, line))
    if len(cards) < MIN_REMINDERS:
        _skip("reminders", "too_few_topics")
        return None
    for _, _, ln in cards:
        reserved.take(ln.text)
        _select("reminders", "care", ln.score, ln.key[1])
    return {
        "cards": [
            {"topic": t, "n": n, "text": ln.text, "date": ln.date.isoformat()}
            for t, n, ln in cards
        ]
    }


# --- 7 for_you -------------------------------------------------------------------------------


def slide_for_you(inp: SlideInputs) -> dict[str, Any] | None:
    """§7.7: pictures whose caption gives them to the fan, three at most.

    Qualifying: a picture with a media file and a caption whose
    ``gift_weight`` is above 0, one per ``(date, sig_key(caption))`` in item
    order. Chosen by weight, then ``base_score``, then date, then key; one per
    month; shown in date order. ``total`` counts every qualifying picture.
    """
    seen: set[tuple[date, str]] = set()
    gifts: list[tuple[int, Photo, str]] = []
    for item in inp.items:
        member_dir, f = item
        if f.type != "picture" or f.caption_id is None:
            continue
        caption = inp.texts(member_dir, f.caption_id)
        weight = gift_weight(caption)
        mark = (f.jst_date, heart.sig_key(caption))
        if weight <= 0 or mark in seen:
            continue
        photo = _photo_of(inp, item)
        if photo is None:
            continue
        seen.add(mark)
        gifts.append((weight, photo, caption))
    chosen: list[tuple[int, Photo, str]] = []
    months: set[int] = set()
    ranked = sorted(
        gifts, key=lambda g: (-g[0], -base_score(g[1]), g[1].date, g[1].key)
    )
    for gift in ranked:
        if gift[1].date.month in months:
            continue
        months.add(gift[1].date.month)
        chosen.append(gift)
        _select("for_you", f"weight_{gift[0]}", base_score(gift[1]), gift[1].key[1])
        if len(chosen) >= GIFTS:
            break
    if len(chosen) < MIN_GIFTS:
        _skip("for_you", "too_few_gifts")
        return None
    return {
        "items": [
            {
                "photo": photo_json(inp, p),
                "caption": _BLANK_LINES.sub(
                    "\n", heart.normalise_newlines(caption)
                ).strip(),
                "date": p.date.isoformat(),
            }
            for _, p, caption in sorted(chosen, key=lambda g: (g[1].date, g[1].key))
        ],
        "total": len(gifts),
    }


# --- 8 voice ------------------------------------------------------------------------------------


def slide_voice(inp: SlideInputs) -> dict[str, Any] | None:
    """§7.8: her voice messages with a media file; at least five and five minutes.

    ``night_count`` (22:00–03:59) is reported only from three, else 0. The
    longest call ties to the earlier; the pick is the newest ★ voice, else
    the longest.
    """
    voices = [it for it in inp.items if it[1].type == "voice" and it[1].media_file]
    seconds = sum(f.duration_s or 0.0 for _, f in voices)
    if len(voices) < VOICE_MIN:
        _skip("voice", "too_few_calls")
        return None
    if seconds < VOICE_MIN_SECONDS:
        _skip("voice", "too_short")
        return None
    night = sum(1 for _, f in voices if f.hour >= 22 or f.hour < 4)
    longest = max(voices, key=lambda it: it[1].duration_s or 0.0)
    starred = [it for it in voices if it[1].favorited]
    pick, why = (starred[-1], "star") if starred else (longest, "longest")
    member_dir, f = pick
    _select("voice", why, f.duration_s or 0.0, f.id)
    return {
        "count": len(voices),
        "minutes": int(seconds / 60 + 0.5),  # half up
        "night_count": night if night >= NIGHT_MIN else 0,
        "longest": {
            "date": longest[1].jst_date.isoformat(),
            "seconds": round(longest[1].duration_s or 0.0),
        },
        "pick": {
            "message": {
                "id": f.id,
                "member_path": inp.paths[member_dir],
                "media_url": media_url_of(inp.service, f.media_file),
                "date": f.jst_date.isoformat(),
                "seconds": round(f.duration_s or 0.0),
            },
            "why": why,
        },
    }


# --- 9 letter -----------------------------------------------------------------------------------


def _letter_photo(
    inp: SlideInputs,
    day: date,
    hero: Photo | None,
    months: Mapping[int, Photo],
    cover: Photo | None,
) -> Photo | None:
    """§7.9 polaroid: the best photo within ten days of ``day`` that is not the hero.

    Among those with a counted face when any has one, else all of them, by
    ``base_score + nearness`` (ties: the newer ``ts``, then the higher key).
    Else that month's best, else the cover; never the hero, so possibly
    ``None``.
    """

    def free(p: Photo | None) -> bool:
        return p is not None and (hero is None or p.key != hero.key)

    near = [
        p
        for p in inp.photos
        if abs((p.date - day).days) <= LETTER_PHOTO_DAYS and free(p)
    ]
    faced = [p for p in near if p.faces is not None and p.faces.count >= 1]
    if near:
        return max(
            faced or near,
            key=lambda p: (base_score(p) + nearness(p, day), p.ts, p.key),
        )
    month = months.get(day.month)
    if free(month):
        return month
    return cover if free(cover) else None


def slide_letter(
    inp: SlideInputs,
    reserved: Reserved,
    hero: Photo | None,
    months: Mapping[int, Photo],
    cover: Photo | None,
) -> dict[str, Any] | None:
    """§7.9: her letter, shortened to ``LETTER_LIMIT_COLS``, with a photo near its day.

    The letter's text is always shown whole (exempt from §5.4); a highlight
    span whose sentence ``reserved`` holds is dropped. Without a letter: up to
    three ``year_text.notes`` (score order) that are not reserved, at most 40
    display columns, one per date; ``None`` below two, else the notes are
    reserved.
    """
    letter = inp.year_text.letter
    if letter is not None:
        text, all_spans = shorten_letter(
            letter.text, letter.highlights, limit=LETTER_LIMIT_COLS
        )
        spans = [(a, b) for a, b in all_spans if not reserved.taken(text[a:b])]
        photo = _letter_photo(inp, letter.date, hero, months, cover)
        _select("letter", "letter", letter.score, letter.key[1])
        return {
            "mode": "letter",
            "text": text,
            "date": letter.date.isoformat(),
            "chars": letter.chars,
            "highlights": [[a, b] for a, b in spans],
            "favorited": letter.favorited,
            "photo": None if photo is None else photo_json(inp, photo),
        }
    local = Reserved()
    notes: list[Line] = []
    for ln in inp.year_text.notes:
        if (
            heart.display_cols(ln.text) > NOTE_COLS
            or reserved.taken(ln.text)
            or local.taken(ln.text)
            or any(n.date == ln.date for n in notes)
        ):
            continue
        local.take(ln.text)
        notes.append(ln)
        if len(notes) >= NOTES:
            break
    if len(notes) < MIN_NOTES:
        _skip("letter", "too_few_notes")
        return None
    for ln in notes:
        reserved.take(ln.text)
        _select("letter", "note", ln.score, ln.key[1])
    return {
        "mode": "notes",
        "notes": [{"text": ln.text, "date": ln.date.isoformat()} for ln in notes],
    }


# --- 10 stars ------------------------------------------------------------------------------------


def slide_stars(inp: SlideInputs, reserved: Reserved) -> dict[str, Any] | None:
    """§7.10: the fan's ★ of the period by type, and up to six tiles.

    Tiles: ★ pictures with a media file, one per date first, best
    ``base_score`` first (ties: newer ``ts``, then higher key), shown in date
    order; then ★ texts in item order, clipped to 60 characters / three
    lines, skipping a text ``reserved`` holds (§5.4); shown texts are
    reserved. ``total`` and ``by_type`` count every ★. Shown from five ★ and
    three tiles.
    """
    starred = [it for it in inp.items if it[1].favorited]
    photos: list[Photo] = []
    for it in starred:
        p = _photo_of(inp, it) if it[1].type == "picture" else None
        if p is not None:
            photos.append(p)
    ranked = sorted(photos, key=lambda p: (base_score(p), p.ts, p.key), reverse=True)
    days: set[date] = set()
    first: list[Photo] = []
    rest: list[Photo] = []
    for p in ranked:
        (rest if p.date in days else first).append(p)
        days.add(p.date)
    wall = sorted((first + rest)[:STAR_TILES], key=lambda p: (p.date, p.ts, p.key))
    texts: list[dict[str, Any]] = []
    for member_dir, f in starred:
        if len(wall) + len(texts) >= STAR_TILES:
            break
        text = inp.texts(member_dir, f.id)
        if f.type == "text" and text.strip() and not reserved.taken(text):
            clipped = clip_text(text, limit=STAR_TEXT_LIMIT, lines=STAR_TEXT_LINES)
            texts.append({"text": clipped, "date": f.jst_date.isoformat()})
    if len(starred) < STARS_MIN:
        _skip("stars", "too_few_stars")
        return None
    if len(wall) + len(texts) < MIN_STAR_TILES:
        _skip("stars", "too_few_tiles")
        return None
    for t in texts:
        reserved.take(t["text"])
    return {
        "total": len(starred),
        "by_type": dict(Counter(f.type for _, f in starred)),
        "photos": [photo_json(inp, p) for p in wall],
        "texts": texts,
    }


# --- 11 sentence ---------------------------------------------------------------------------------


@dataclass(frozen=True)
class _Pick:
    """The sentence of the year: her top line, or her most-said phrase."""

    mode: str  # "sentence" | "phrase"
    text: str
    line: Line | None
    phrase: Phrase | None


def _the_sentence(inp: SlideInputs) -> _Pick | None:
    """The top sentence when it scores >= 6, else the top phrase, else ``None``."""
    yt = inp.year_text
    if yt.sentences and yt.sentences[0].score >= SENTENCE_MIN_SCORE:
        top = yt.sentences[0]
        return _Pick("sentence", top.text, top, None)
    if yt.top_phrase is not None:
        return _Pick("phrase", yt.top_phrase.text, None, yt.top_phrase)
    return None


def _pick_json(inp: SlideInputs, pick: _Pick) -> dict[str, Any]:
    """The pick as a ``Sentence``; a phrase has no date, message or path."""
    if pick.line is not None:
        return line_json(inp, pick.line)
    return {
        "text": pick.text,
        "date": None,
        "message_id": None,
        "member_path": None,
        "favorited": False,
    }


def slide_sentence(inp: SlideInputs, hero: Photo | None) -> dict[str, Any] | None:
    """§7.11: the sentence (below a score of 6, the top phrase) on the hero photo."""
    pick = _the_sentence(inp)
    if pick is None:
        _skip("sentence", "no_sentence")
        return None
    if hero is None:
        _skip("sentence", "no_hero")
        return None
    if pick.line is not None:
        _select("sentence", pick.mode, pick.line.score, pick.line.key[1])
    else:
        _select("sentence", pick.mode, 0.0, None)
    data: dict[str, Any] = {"mode": pick.mode, "sentence": _pick_json(inp, pick)}
    if pick.phrase is not None:
        data["phrase_count"] = pick.phrase.count
    data["photo"] = photo_json(inp, hero)
    data["chosen_by_fan"] = False
    return data


# --- poster and composition ---------------------------------------------------------------------


def poster_block(
    inp: SlideInputs, hero: Photo | None, sentence_day: date | None
) -> dict[str, Any] | None:
    """§8.3 / §9 poster: alternative sentences and photos, and the weekly counts.

    ``sentences``: in ``phrase`` mode the phrase first, then
    ``year_text.sentences``; eight at most. ``photos``:
    ``recap_photos.poster_photos`` (the hero first). ``weekly[i]`` counts the
    messages of days ``7i … 7i+6`` from January 1 (the 53rd week also takes
    the year's last day). ``None`` without a sentence or a photo.
    """
    pick = _the_sentence(inp)
    if pick is None:
        _skip("poster", "no_sentence")
        return None
    photos = poster_photos(inp.photos, hero, sentence_day)
    if not photos:
        _skip("poster", "no_photo")
        return None
    sentences = [] if pick.line is not None else [_pick_json(inp, pick)]
    sentences += [line_json(inp, ln) for ln in inp.year_text.sentences]
    jan_1 = date(inp.year, 1, 1)
    weekly = [0] * WEEKS
    for _, f in inp.items:
        weekly[min(WEEKS - 1, max(0, (f.jst_date - jan_1).days // 7))] += 1
    return {
        "sentences": sentences[:POSTER_SENTENCES],
        "photos": [photo_json(inp, p) for p in photos],
        "weekly": weekly,
    }


def build_slides(
    inp: SlideInputs,
) -> tuple[list[dict[str, Any]], dict[str, Any] | None]:
    """Every shown slide as ``{key, data}`` in ``SLIDE_KEYS`` order, and the poster.

    The sentence is decided first (its date steers the hero photo), then the
    photos (hero, cover, month best). Slides that reserve lines are built in
    the order of §5.4 — sentence, you, reminders, months, letter notes (and
    letter highlights checked), year-map pin quotes, star texts — the
    sentence reserving its text only when its slide is shown. Fewer than
    ``MIN_SLIDES`` slides besides the cover gives ``([], None)`` and logs
    ``recap.slide_floor``.
    """
    pick = _the_sentence(inp)
    sentence_day = None if pick is None or pick.line is None else pick.line.date
    hero = pick_hero(inp.photos, sentence_day)
    cover = pick_cover(inp.photos, hero)
    months = month_best(inp.photos)
    reserved = Reserved()
    built: dict[str, dict[str, Any] | None] = {}
    built["sentence"] = slide_sentence(inp, hero)
    if pick is not None and built["sentence"] is not None:
        reserved.take(pick.text)
    built["you"] = slide_you(inp, reserved)
    built["reminders"] = slide_reminders(inp, reserved)
    built["months"] = slide_months(inp, months, reserved)
    built["letter"] = slide_letter(inp, reserved, hero, months, cover)
    letter = inp.year_text.letter
    letter_day = None if letter is None else letter.date
    built["year_map"] = slide_year_map(inp, letter_day, reserved)
    built["stars"] = slide_stars(inp, reserved)
    built["cover"] = slide_cover(inp, cover, months)
    built["first_words"] = slide_first_words(inp)
    built["her_day"] = slide_her_day(inp)
    built["for_you"] = slide_for_you(inp)
    built["voice"] = slide_voice(inp)
    slides: list[dict[str, Any]] = []
    for key in SLIDE_KEYS:
        data = built[key]
        if data is not None:
            slides.append({"key": key, "data": data})
    if len(slides) - 1 < MIN_SLIDES:
        logger.info("recap.slide_floor", count=len(slides) - 1)
        return [], None
    return slides, poster_block(inp, hero, sentence_day)
