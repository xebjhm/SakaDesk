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

import re
import statistics
from collections import Counter
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date
from typing import Any

import structlog

from backend.services.memories import heart
from backend.services.memories.facts import Fact
from backend.services.memories.people import media_url_of
from backend.services.memories.recap_period import Period
from backend.services.memories.recap_photos import HER, Photo, base_score
from backend.services.memories.recap_text import (
    Address,
    Line,
    YearText,
    address_mode,
    ask_summary,
    clip_text,
    gift_weight,
    reminders,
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
MIN_REMINDERS = 3
GIFTS = 3
MIN_GIFTS = 2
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
    for p in inp.photos:
        if p.key == key:
            return p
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
        "month_from": _month_range(p).start,
        "month_to": _month_range(p).stop - 1,
        "counts": {d.isoformat(): counts[d] for d in sorted(counts)},
        "quartiles": _quartiles(counts),
        "off": [d.isoformat() for d in sorted(p.off)],
        "star_days": sorted(
            {f.jst_date.isoformat() for _, f in inp.items if f.favorited}
        ),
        "pins": _pins(inp, counts, letter_day),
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


def _ask_bubbles(yt: YearText, topics: Sequence[str], bubbles: _Bubbles) -> None:
    """Up to four questions, one per topic first, spread over the year.

    The four slots go round the topics in order (capped by each topic's
    examples); a topic with ``w`` slots tries the examples at the centres of
    ``w`` equal parts of its date-ordered list first, then the rest in date
    order.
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
        got = 0
        for i in order:
            if got >= w:
                break
            if bubbles.add(lines[i], "ask", BUBBLE_COLS[0]):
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
    (when ``ask_summary`` holds), then per form the lines that show it — from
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
    if summary is not None:
        _ask_bubbles(yt, [t for t, _ in summary[1]], bubbles)
    quota = _quotas(address, BUBBLES - len(bubbles.picked))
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
            "topics": [{"key": t, "n": n} for t, n in summary[1]]
            if len(summary[1]) >= MIN_ASK_TOPICS_SHOWN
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
