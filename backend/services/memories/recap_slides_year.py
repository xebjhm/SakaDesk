"""The recap slides about her year (spec §7.1–§7.4, §7.8, §7.10).

Cover, first words, her day, the year map, the months, her voice and the
fan's stars. Pure builders: each returns its slide's ``data`` dict as spec
§9 lists it, or ``None`` when its show condition fails. Pin quotes and star
texts follow the §5.4 reservations they are given.
"""

from __future__ import annotations

import statistics
from collections import Counter
from collections.abc import Mapping
from datetime import date
from typing import Any

import structlog

from backend.services.memories import heart
from backend.services.memories.people import media_url_of
from backend.services.memories.recap_photos import Photo, base_score, pick_video
from backend.services.memories.recap_slides_base import (
    Item,
    Reserved,
    SlideInputs,
    hhmm,
    line_json,
    month_range,
    own_chars,
    photo_json,
    ref_json,
    photo_of,
    reserved_drop,
    select,
    skip,
    text_of,
)
from backend.services.memories.recap_text import Line, clip_text

logger = structlog.get_logger(__name__)

DAY_START_MIN = 5 * 60  # her day runs from 05:00 to 04:59
LATE_FROM_MIN = 30  # the latest-night pin: 00:30 …
LATE_TO_MIN = 4 * 60 + 59  # … to 04:59
THOUSANDTH = 1000
MAX_PINS = 5
MONTH_LINE_COLS = 30.0
MIN_MONTH_CELLS = 4
MIN_MONTH_LINES = 3
OHAYO_MIN_DAYS = 10  # her_day: a greeting count is served from these on (§7.2)
OYASUMI_MIN_DAYS = 10
MATA_ASHITA_MIN_DAYS = 30
VOICE_MIN = 5
VOICE_MIN_SECONDS = 300.0
NIGHT_MIN = 3
STARS_MIN = 5
STAR_TILES = 6
MIN_STAR_TILES = 3
STAR_TEXT_LIMIT = 60
STAR_TEXT_LINES = 3


def slide_cover(
    inp: SlideInputs, cover: Photo | None, months: Mapping[int, Photo]
) -> dict[str, Any]:
    """§7 cover: the cover photo, the best ★ video and a film strip of month-best photos.

    ``video`` is ``pick_video(inp.videos)`` as ``{media_url, start, end,
    focus: {x, y}, message_id, member_path}`` (each number rounded to 4
    places, as the face box; the last two name the clip's message), or
    ``None`` when no video scores at least 0.3; it is
    logged as ``cover_video`` (rule ``video`` or ``none``). A cover without
    a photo is logged as rule ``no_photo``. The film is in month order.
    """
    if cover is None:
        select("cover", "no_photo")
    else:
        select("cover", "cover", message_id=cover.key[1])
    video = pick_video(inp.videos)
    if video is None:
        select("cover_video", "none")
    else:
        select("cover_video", "video", video.score, video.key[1])
    return {
        "photo": None if cover is None else photo_json(inp, cover),
        "video": None
        if video is None
        else {
            "media_url": media_url_of(inp.service, video.media_file),
            "start": round(video.start, 4),
            "end": round(video.end, 4),
            "focus": {"x": round(video.focus[0], 4), "y": round(video.focus[1], 4)},
            **ref_json(inp, video.key),
        },
        "film": [
            {"month": m, "photo": photo_json(inp, months[m])} for m in sorted(months)
        ],
    }


def slide_first_words(inp: SlideInputs, reserved: Reserved) -> dict[str, Any] | None:
    """§7.1: her first text of the period, clipped; ``None`` when she wrote none.

    Always shown when it exists, whatever ``reserved`` holds (§5.4); the
    shown text and each sentence in it are reserved. ``count_from`` is the
    number of counted messages (``period.messages``) from this one on,
    inclusive. ``message_id`` / ``member_path`` name the message.
    """
    for item in inp.items:
        f = item[1]
        text = text_of(inp, item)
        if f.type != "text" or not text.strip():
            continue
        select("first_words", "first_text", message_id=f.id)
        shown = clip_text(text)
        reserved.take_all(shown)
        return {
            "text": shown,
            "date": f.jst_date.isoformat(),
            "time": hhmm(f),
            "new_year": f.jst_date.month == 1 and f.jst_date.day <= 3,
            "count_from": len(inp.items) - inp.items.index(item),
            **ref_json(inp, (item[0], f.id)),
        }
    skip("first_words", "no_text")
    return None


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


def _at_least(n: int, minimum: int) -> int | None:
    return n if n >= minimum else None


def slide_her_day(inp: SlideInputs) -> dict[str, Any]:
    """§7.2: hour histogram, peak hour, median first / last minute, greetings, phrases.

    ``peak_hour`` is the hour with the most messages; ties go to the hour that
    comes first in her day (from 05:00). The median minutes count from 0:00
    of the day a message belongs to (before 05:00: the previous day), so
    300–1739. ``ohayo_days`` / ``oyasumi_days`` / ``mata_ashita_days`` are
    ``None`` below 10 / 10 / 30 days.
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
        "ohayo_days": _at_least(
            len({f.jst_date for _, f in inp.items if f.has_greeting("ohayo")}),
            OHAYO_MIN_DAYS,
        ),
        "oyasumi_days": _at_least(
            len({f.jst_date for _, f in inp.items if f.has_greeting("oyasumi")}),
            OYASUMI_MIN_DAYS,
        ),
        "mata_ashita_days": _at_least(yt.mata_ashita_days, MATA_ASHITA_MIN_DAYS),
        "phrases": [
            {"text": p.text, "count": p.count, "hour": p.hour} for p in yt.phrases
        ],
    }


def _quartiles(counts: Mapping[date, int]) -> list[int]:
    """Cut points of the daily counts: the sorted values at 25 / 50 / 75 % (prototype)."""
    values = sorted(counts.values())
    if not values:
        return [0, 0, 0]
    return [values[int(len(values) * q)] for q in (0.25, 0.5, 0.75)]


def _latest(inp: SlideInputs) -> tuple[Item, str] | None:
    """The item with text whose JST clock time is the latest in 00:30–04:59 (ties: the earlier)."""
    best: tuple[int, Item, str] | None = None
    for item in inp.items:
        f = item[1]
        minute = f.hour * 60 + f.minute
        if not LATE_FROM_MIN <= minute <= LATE_TO_MIN:
            continue
        text = text_of(inp, item)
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

    The ``latest`` quote is her text clipped to 40 chars / two lines, the
    lines joined with a space. A collective quiet day is pinned only on a day
    of the period on which she sent nothing and that is not in
    ``period.off`` (the first such day). A shown pin's quote that
    ``reserved`` has taken becomes ``None`` (the two-line ``latest`` quote
    also when it holds a picked line whole, ``Reserved.holds``); a quote that
    is shown is reserved (date order).

    Every pin names the message it stands for (``message_id`` /
    ``member_path``, kept when its quote is dropped): the day's best line for
    ``top_day`` and ``birthday`` (``None`` on a day without one), her letter,
    the late message, the thousandth message, her first message; a ``quiet``
    pin has none.
    """
    yt = inp.year_text
    pins: dict[date, dict[str, Any]] = {}

    def best_quote(day: date) -> str | None:
        ln = yt.day_best.get(day)
        return None if ln is None else ln.text

    def best_key(day: date) -> tuple[str, int] | None:
        ln = yt.day_best.get(day)
        return None if ln is None else ln.key

    def pin(
        day: date,
        kind: str,
        quote: str | None,
        key: tuple[str, int] | None,
        **extra: Any,
    ) -> None:
        if day in pins:
            return
        pins[day] = {
            "date": day.isoformat(),
            "kind": kind,
            "quote": quote,
            **extra,
            **ref_json(inp, key),
        }
        select("year_map", kind)

    if counts:
        top = max(sorted(counts), key=lambda d: counts[d])  # ties: the earliest
        pin(top, "top_day", best_quote(top), best_key(top), n=counts[top])
    if inp.birthday is not None and counts.get(inp.birthday):
        pin(inp.birthday, "birthday", best_quote(inp.birthday), best_key(inp.birthday))
    if letter_day is not None and yt.letter is not None:
        pin(letter_day, "letter", None, yt.letter.key, chars=own_chars(yt.letter.text))
    late = _latest(inp)
    if late is not None:
        item, text = late
        pin(
            item[1].jst_date,
            "latest",
            clip_text(text, limit=40, lines=2).replace("\n", " "),
            (item[0], item[1].id),
            time=hhmm(item[1]),
        )
    quiet = sorted(
        d
        for d in inp.quiet_days
        if inp.period.start <= d <= inp.period.end
        and counts.get(d, 0) == 0
        and d not in inp.period.off
    )
    if quiet:
        pin(quiet[0], "quiet", None, None)
    if len(pins) < 4 and len(inp.items) >= THOUSANDTH:
        thousandth = inp.items[THOUSANDTH - 1]
        day = thousandth[1].jst_date
        pin(day, "thousandth", best_quote(day), (thousandth[0], thousandth[1].id))
    if len(pins) < 3 and inp.items:
        pin(
            inp.items[0][1].jst_date,
            "first",
            None,
            (inp.items[0][0], inp.items[0][1].id),
        )
    shown = [pins[d] for d in sorted(pins)][:MAX_PINS]
    for p in shown:
        quote = p["quote"]
        if quote is None:
            continue
        several_lines = p["kind"] == "latest"  # the only quote of two lines
        if reserved.taken(quote) or (several_lines and reserved.holds(quote)):
            p["quote"] = None
            reserved_drop("year_map", p["kind"])
        else:
            reserved.take(quote)
    return shown


def slide_year_map(
    inp: SlideInputs, letter_day: date | None, reserved: Reserved
) -> dict[str, Any]:
    """§7.3: daily counts, intensity cut points, off and ★ days, and the pins.

    ``off`` holds the period's not-subscribed days and its tail's
    (``Period.tail_off``, after ``end`` up to the year's last day so far).

    Pin quotes follow §5.4: one already shown elsewhere is dropped.
    """
    counts = Counter(f.jst_date for _, f in inp.items)
    p = inp.period
    return {
        "month_from": month_range(p).start,
        "month_to": month_range(p).stop - 1,
        "counts": {d.isoformat(): counts[d] for d in sorted(counts)},
        "quartiles": _quartiles(counts),
        # the tail's recorded / evidence lapses too: a day after her last
        # message the fan was not subscribed is never drawn as her silence
        "off": [d.isoformat() for d in sorted(p.off | p.tail_off)],
        "star_days": sorted(
            {f.jst_date.isoformat() for _, f in inp.items if f.favorited}
        ),
        "pins": _pins(inp, counts, letter_day, reserved),
    }


def slide_months(
    inp: SlideInputs, months: Mapping[int, Photo], reserved: Reserved
) -> dict[str, Any] | None:
    """§7.4: per month of the map, the month-best photo and the first free short line.

    A month's line is the first of ``year_text.month_lines`` of at most 30
    display columns that ``reserved`` (and an earlier month) does not hold. A
    month with neither is dropped. Shown with at least four cells and three
    lines; only then are its lines reserved. Each month of the range that
    ends without a line logs ``recap.month_line`` (``month``,
    ``candidates``, ``too_wide``, ``taken``).
    """
    local = Reserved()
    cells: list[tuple[int, Photo | None, Line | None]] = []
    for m in month_range(inp.period):
        photo = months.get(m)
        candidates = inp.year_text.month_lines.get(m, [])
        line = None
        too_wide = taken = 0
        for ln in candidates:
            if heart.display_cols(ln.text) > MONTH_LINE_COLS:
                too_wide += 1
            elif reserved.taken(ln.text) or local.taken(ln.text):
                taken += 1
            else:
                line = ln
                break
        if line is None:
            logger.info(
                "recap.month_line",
                month=m,
                candidates=len(candidates),
                too_wide=too_wide,
                taken=taken,
            )
        if photo is None and line is None:
            continue
        if line is not None:
            local.take(line.text)
        cells.append((m, photo, line))
    lines = [ln for _, _, ln in cells if ln is not None]
    if len(cells) < MIN_MONTH_CELLS:
        skip("months", "too_few_cells")
        return None
    if len(lines) < MIN_MONTH_LINES:
        skip("months", "too_few_lines")
        return None
    for ln in lines:
        reserved.take(ln.text)
        select("months", "month_line", ln.score, ln.key[1])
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


def slide_voice(inp: SlideInputs) -> dict[str, Any] | None:
    """§7.8: her voice messages with a media file; at least five and five minutes.

    ``night_count`` (22:00–03:59) is reported only from three, else
    ``None``. The longest call ties to the earlier; the pick is the newest ★
    voice, else the longest. Times are JST ``HH:MM``.
    """
    voices = [it for it in inp.items if it[1].type == "voice" and it[1].media_file]
    seconds = sum(f.duration_s or 0.0 for _, f in voices)
    if len(voices) < VOICE_MIN:
        skip("voice", "too_few_calls")
        return None
    if seconds < VOICE_MIN_SECONDS:
        skip("voice", "too_short")
        return None
    night = sum(1 for _, f in voices if f.hour >= 22 or f.hour < 4)
    longest = max(voices, key=lambda it: it[1].duration_s or 0.0)
    starred = [it for it in voices if it[1].favorited]
    pick, why = (starred[-1], "star") if starred else (longest, "longest")
    member_dir, f = pick
    select("voice", why, f.duration_s or 0.0, f.id)
    return {
        "count": len(voices),
        "minutes": int(seconds / 60 + 0.5),  # half up
        "night_count": _at_least(night, NIGHT_MIN),
        "longest": {
            "date": longest[1].jst_date.isoformat(),
            "time": hhmm(longest[1]),
            "seconds": round(longest[1].duration_s or 0.0),
        },
        "pick": {
            "message_id": f.id,
            "member_path": inp.paths[member_dir],
            "media_url": media_url_of(inp.service, f.media_file),
            "date": f.jst_date.isoformat(),
            "time": hhmm(f),
            "seconds": round(f.duration_s or 0.0),
            "why": why,
        },
    }


def slide_stars(inp: SlideInputs, reserved: Reserved) -> dict[str, Any] | None:
    """§7.10: the fan's ★ of the period by type, and up to six tiles.

    Tiles: ★ pictures with a media file, one per date first, best
    ``base_score`` first (ties: newer ``ts``, then higher key), shown in date
    order; then ★ texts in item order, clipped to 60 characters / three
    lines, skipping a tile whose clip ``reserved`` has taken or that holds a
    picked line whole (``Reserved.holds``, §5.4); shown tiles are reserved.
    ``total`` and ``by_type`` count every ★. Shown from five ★ and three
    tiles. A text tile names its message (``message_id`` / ``member_path``).
    """
    starred = [it for it in inp.items if it[1].favorited]
    photos: list[Photo] = []
    for it in starred:
        p = photo_of(inp, it) if it[1].type == "picture" else None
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
        if f.type != "text" or not text.strip():
            continue
        clipped = clip_text(text, limit=STAR_TEXT_LIMIT, lines=STAR_TEXT_LINES)
        if reserved.taken(clipped) or reserved.holds(clipped):
            reserved_drop("stars", "text", f.id)
        else:
            texts.append(
                {
                    "text": clipped,
                    "date": f.jst_date.isoformat(),
                    **ref_json(inp, (member_dir, f.id)),
                }
            )
    if len(starred) < STARS_MIN:
        skip("stars", "too_few_stars")
        return None
    if len(wall) + len(texts) < MIN_STAR_TILES:
        skip("stars", "too_few_tiles")
        return None
    for t in texts:
        reserved.take(t["text"])
    return {
        "total": len(starred),
        "by_type": dict(Counter(f.type for _, f in starred)),
        "photos": [photo_json(inp, p) for p in wall],
        "texts": texts,
    }
