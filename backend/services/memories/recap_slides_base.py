"""Shared ground of the recap's slide builders: inputs, reservations, payload objects.

``SlideInputs`` holds one member-year; ``Reserved`` enforces spec §5.4 (one
line, one place); ``photo_json`` / ``line_json`` build the §9 ``Photo`` and
``Sentence`` objects (``sentence_json`` the latter from the path map alone,
for the sentence picker). The log helpers emit ``recap.slide_skipped``
(``slide``, ``reason``), ``recap.select`` (``slide``, ``rule``, ``score``
when the rule has one, ``message_id``) and ``recap.reserved_drop``
(``slide``, ``item``, ``message_id``): codes, counts, scores and ids only,
never her text, a name or a path.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from datetime import date
from functools import cached_property
from typing import Any

import structlog

from backend.services.memories import heart
from backend.services.memories.facts import Fact
from backend.services.memories.people import media_url_of
from backend.services.memories.recap_period import Period
from backend.services.memories.recap_photos import Photo, Video
from backend.services.memories.recap_text import Line, YearText

logger = structlog.get_logger(__name__)

RESERVE_NEAR_MIN = 6  # shortest key a later line can have (§5.3)

Item = tuple[str, Fact]  # (member_dir, fact), as in recap_inputs.py
Key = tuple[str, int]  # (member_dir, message id)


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
    photos: tuple[Photo, ...]  # the face pool plus the pictures given to the fan
    paths: Mapping[str, str]  # member_dir -> chat path (payload "member_path")
    birthday: date | None  # her birthday in ``year`` (None when unknown)
    quiet_days: frozenset[date]  # collective quiet days of the service
    nickname_messages: int
    videos: tuple[Video, ...] = ()  # ★ videos of the period with a §6.4 verdict
    # The fan's choice (recap_choice.py), resolved for this build; None keeps the app's pick.
    # The photo comes with its size and faces (attach_faces ``extra``).
    chosen_photo: Photo | None = None
    chosen_line: Line | None = None
    member_id: str | None = None  # her first room's member id, for log lines only
    # The period's other pictures with their stored faces (picker builds only,
    # recap_inputs.build_inputs ``more_photos``); never read by a slide.
    extra_photos: tuple[Photo, ...] = ()
    # JST dates of the fan's letters to her (posters §3.2)
    letter_days: tuple[date, ...] = ()

    @cached_property
    def photo_by_key(self) -> dict[Key, Photo]:
        """The pool photos by key, built once."""
        return {p.key: p for p in self.photos}


class Reserved:
    """Lines already shown by an earlier slide (§5.4: one line, one place).

    A tested text is taken when its ``heart.sig_key`` equals a reserved
    line's, or when both keys, without the nickname placeholder, have at
    least ``RESERVE_NEAR_MIN`` characters and at least half of the **tested**
    text's own bigrams occur in the reserved line. So a fragment or a variant
    of something shown is taken, while a longer line that merely contains a
    short reserved sentence is not.

    ``holds`` is the test for a text of several lines (a ★ tile, the
    late-night pin quote): it is true when a **picked** line (reserved
    through ``take``, core of at least ``RESERVE_NEAR_MIN`` characters)
    occurs whole in the text. Lines reserved through ``take_all`` (her first
    words, gift captions and their sentences) and her habit phrase
    (``take_habit``) are exempt, so a text that merely contains one of her
    stock sentences or her habit phrase is not held.
    """

    def __init__(self) -> None:
        self._lines: list[tuple[str, set[str]]] = []  # (sig key, bigrams)
        self._picked: list[str] = []  # cores of picked lines, >= RESERVE_NEAR_MIN

    def taken(self, text: str) -> bool:
        """True when ``text`` repeats a reserved line."""
        key = heart.sig_key(text)
        core = key.replace("%%%", "")
        x = heart.bigrams(core) if len(core) >= RESERVE_NEAR_MIN else set()
        return any(
            key == k or (x and y and len(x & y) / len(x) >= 0.5) for k, y in self._lines
        )

    def holds(self, text: str) -> bool:
        """True when a picked line occurs whole in ``text`` (keys, no nickname)."""
        core = heart.sig_key(text).replace("%%%", "")
        return any(c in core for c in self._picked)

    def take(self, text: str) -> None:
        """Reserve ``text`` as a picked line."""
        core = self._take(text)
        if len(core) >= RESERVE_NEAR_MIN:
            self._picked.append(core)

    def take_habit(self, text: str) -> None:
        """Reserve her habit phrase: ``taken`` sees it, ``holds`` does not.

        A habit is a count, not a picked line (§5.4): a text that is the
        phrase or a variant of it is a repeat, a text that merely ends with
        it is not.
        """
        self._take(text)

    def _take(self, text: str) -> str:
        key = heart.sig_key(text)
        core = key.replace("%%%", "")
        y = heart.bigrams(core) if len(core) >= RESERVE_NEAR_MIN else set()
        self._lines.append((key, y))
        return core

    def take_all(self, text: str) -> None:
        """Reserve ``text`` and each sentence in it (``heart.sentence_spans``).

        A sentence that is nothing but the name (its key without the
        nickname is empty) is not reserved on its own, so it does not take
        every name-only message; the whole ``text`` still is.
        """
        self._take(text)
        for sentence, _ in heart.sentence_spans(text):
            if heart.sig_key(sentence).replace("%%%", ""):
                self._take(sentence)


def skip(slide: str, reason: str) -> None:
    logger.info("recap.slide_skipped", slide=slide, reason=reason)


def select(
    slide: str,
    rule: str,
    score: float | None = None,
    message_id: int | None = None,
) -> None:
    """Log a pick; ``score`` is omitted when the rule has no real score."""
    if score is None:
        logger.info("recap.select", slide=slide, rule=rule, message_id=message_id)
    else:
        logger.info(
            "recap.select", slide=slide, rule=rule, score=score, message_id=message_id
        )


def reserved_drop(slide: str, item: str, message_id: int | None = None) -> None:
    """Log a line left out because an earlier slide already shows it (§5.4)."""
    logger.info("recap.reserved_drop", slide=slide, item=item, message_id=message_id)


def text_of(inp: SlideInputs, item: Item) -> str:
    member_dir, f = item
    return inp.texts(member_dir, f.id)


def hhmm(f: Fact) -> str:
    """The JST clock time of ``f`` as ``HH:MM``."""
    return f"{f.hour:02d}:{f.minute:02d}"


def own_chars(text: str) -> int:
    """The characters of ``text`` as she typed them (§7.9).

    No NFKC expansion (an ellipsis counts 1); whitespace (spaces, full-width
    spaces, tabs, line breaks) and the nickname placeholders ``%%%`` /
    ``％％％`` count 0, so the number does not depend on the fan's nickname.
    """
    own = text.replace("%%%", "").replace("％％％", "")
    return sum(1 for c in own if not c.isspace())


def utf16_spans(text: str, spans: Iterable[tuple[int, int]]) -> list[list[int]]:
    """Code-point spans into ``text`` as ``[start, end)`` UTF-16 code units, by start.

    JavaScript slices strings by UTF-16 units: every character outside the
    BMP (most emoji) before a span shifts it by one.
    """

    def unit(i: int) -> int:
        return len(text[:i].encode("utf-16-le")) // 2

    return [[unit(a), unit(b)] for a, b in sorted(spans)]


def photo_of(inp: SlideInputs, item: Item) -> Photo | None:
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


def month_range(period: Period) -> range:
    """Months of the year map: the period's first month to December (or its end)."""
    return range(period.start.month, (period.end.month if period.ended else 12) + 1)


def photo_json(inp: SlideInputs, p: Photo) -> dict[str, Any]:
    """The ``Photo`` object of spec §9.

    ``face`` is her box, else the main counted face's box, clipped to the
    picture and given in fractions of ``w`` / ``h`` (four decimals, all in
    0-1); ``None`` without a box, without a size or when the box lies
    outside the picture. ``w`` / ``h`` are the displayed size (EXIF
    orientation applied).
    ``is_her`` is ``None`` without face info or a known identity, else
    ``her >= her_min`` of the identity mode. ``w`` / ``h`` are ``None`` when
    the file was unreadable.
    """
    f = p.faces
    box = None
    if f is not None:
        box = f.her_box or (f.main_box if f.count >= 1 else None)
    face = None
    if box is not None and p.w and p.h:
        x0, y0 = max(box[0], 0.0), max(box[1], 0.0)
        x1, y1 = min(box[0] + box[2], float(p.w)), min(box[1] + box[3], float(p.h))
        if x1 > x0 and y1 > y0:
            face = {
                "x": round(x0 / p.w, 4),
                "y": round(y0 / p.h, 4),
                "w": round((x1 - x0) / p.w, 4),
                "h": round((y1 - y0) / p.h, 4),
            }
    return {
        "message_id": p.key[1],
        "member_path": inp.paths[p.key[0]],
        "media_url": media_url_of(inp.service, p.media_file),
        "date": p.date.isoformat(),
        "w": p.w,
        "h": p.h,
        "face": face,
        "is_her": None if f is None or f.her is None else f.her >= f.her_min,
        "favorited": p.favorited,
    }


def ref_json(inp: SlideInputs, key: Key | None) -> dict[str, Any]:
    """Where a shown piece sits in her chat: ``message_id`` and ``member_path``.

    The pair the frontend's "View in chat" opens (the same two fields a
    ``Photo`` and a ``Sentence`` carry). Both are ``None`` for a piece that
    belongs to no single message (``key`` is ``None``).
    """
    if key is None:
        return {"message_id": None, "member_path": None}
    return {"message_id": key[1], "member_path": inp.paths[key[0]]}


def line_json(inp: SlideInputs, line: Line) -> dict[str, Any]:
    """The ``Sentence`` object of spec §9."""
    return sentence_json(inp.paths, line)


def sentence_json(paths: Mapping[str, str], line: Line) -> dict[str, Any]:
    """The ``Sentence`` object of spec §9 from the room -> chat path map alone."""
    return {
        "text": line.text,
        "date": line.date.isoformat(),
        "message_id": line.key[1],
        "member_path": paths[line.key[0]],
        "favorited": line.favorited,
    }
