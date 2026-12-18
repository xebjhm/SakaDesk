"""The year recap's slides and poster data (spec §5.4, §7, §8.3, §9).

The entry point: ``build_slides`` owns the order of the §5.4 reservations
(first words, gift captions, then the sentence decision, taken once by
``recap_slides_fan.the_sentence``, kept next to ``slide_sentence`` so that
no builder module imports this one), the photos, and the pick passed to
``slide_sentence`` and ``poster_block``; it emits the slides in
``SLIDE_KEYS`` order with the poster block. The builders live in
``recap_slides_year`` (her year) and ``recap_slides_fan`` (what she says to
the fan) on top of ``recap_slides_base``; the public names are re-exported
here through ``__all__``.

One pure builder per slide turns the already-computed text analysis
(``recap_text.YearText``), the period (``recap_period.Period``) and the photo
picks (``recap_photos``) of one member's year into the slide's ``data`` dict,
exactly as spec §9 lists it, or ``None`` when the slide's show condition
(§7 table) fails. Rule-based and deterministic: every pick states its
tie-break and no ``set`` is iterated to choose.

Logs carry slide keys, rule codes, counts, scores and message ids only, never
her text, a name or a path: ``recap.slide_skipped`` (``slide``, ``reason``),
``recap.select`` (``slide``, ``rule``, ``score`` when the rule has one,
``message_id``; the cover's ``no_photo``, the letter photo's rule and the
sentence's last resorts ``sentence_repeat`` and ``phrase_repeat``
included), ``recap.reserved_drop`` (``slide``, ``item``, ``message_id``: a
gift caption, a closing sentence or phrase, the ``only_name`` example, a
pin quote, ★ text or letter highlight left out under §5.4),
``recap.month_line`` (``month``, ``candidates``, ``too_wide``, ``taken``:
a month of the range left without a line), ``recap.address`` (``mode``,
``forms``, ``shift_month``), ``recap.slide_floor`` (``count``) and
``recap_choice``'s ``recap.choice_applied`` and ``recap.choice_skipped``
(``reason``: ``slide_floor`` here when a resolved choice is dropped with
the slides, ``no_poster`` / ``no_sentence_slide`` in ``apply``).
"""

from __future__ import annotations

from datetime import date
from typing import Any

import structlog

from backend.services.memories import recap_choice
from backend.services.memories.recap_photos import (
    Photo,
    is_dim,
    month_best,
    pick_cover,
    pick_hero,
    poster_photos,
    text_overlap,
)
from backend.services.memories.recap_slides_base import (
    Item,
    Reserved,
    SlideInputs,
    line_json,
    photo_json,
    skip,
)
from backend.services.memories.recap_slides_fan import (
    letter_photo,
    LETTER_LIMIT_COLS,
    SENTENCE_MIN_SCORE,
    SentencePick,
    pick_json,
    slide_for_you,
    slide_letter,
    slide_reminders,
    slide_sentence,
    slide_you,
    the_sentence,
)
from backend.services.memories.recap_slides_year import (
    slide_cover,
    slide_first_words,
    slide_her_day,
    slide_months,
    slide_stars,
    slide_voice,
    slide_year_map,
)

logger = structlog.get_logger(__name__)

__all__ = [
    "Item",
    "SlideInputs",
    "Reserved",
    "photo_json",
    "line_json",
    "SLIDE_KEYS",
    "MIN_SLIDES",
    "SENTENCE_MIN_SCORE",
    "LETTER_LIMIT_COLS",
    "slide_cover",
    "slide_first_words",
    "slide_her_day",
    "slide_year_map",
    "slide_months",
    "slide_you",
    "slide_reminders",
    "slide_for_you",
    "slide_voice",
    "slide_letter",
    "slide_stars",
    "slide_sentence",
    "SentencePick",
    "the_sentence",
    "poster_block",
    "build_slides",
]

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
POSTER_SENTENCES = 8
WEEKS = 53


def poster_block(
    inp: SlideInputs,
    pick: SentencePick | None,
    hero: Photo | None,
    sentence_day: date | None,
) -> dict[str, Any] | None:
    """§8.3 / §9 poster: alternative sentences and photos, and the weekly counts.

    ``pick`` is the sentence decision ``build_slides`` took once
    (``the_sentence``). ``sentences``: the pick first, then the other
    ``year_text.sentences`` (the pick is not repeated); eight at most. ``photos``:
    ``recap_photos.poster_photos`` (the hero first). ``weekly[i]`` counts the
    messages of days ``7i … 7i+6`` from January 1 (the 53rd week also takes
    the year's last day). ``chosen`` starts with both parts ``False``;
    ``recap_choice.apply`` sets it. ``None`` without a sentence or a photo.
    """
    if pick is None:
        skip("poster", "no_sentence")
        return None
    photos = poster_photos(inp.photos, hero, sentence_day)
    if not photos:
        skip("poster", "no_photo")
        return None
    sentences = [pick_json(inp, pick)]
    sentences += [
        line_json(inp, ln) for ln in inp.year_text.sentences if ln != pick.line
    ]
    jan_1 = date(inp.year, 1, 1)
    weekly = [0] * WEEKS
    for _, f in inp.items:
        weekly[min(WEEKS - 1, max(0, (f.jst_date - jan_1).days // 7))] += 1
    return {
        "sentences": sentences[:POSTER_SENTENCES],
        "photos": [photo_json(inp, p) for p in photos],
        "weekly": weekly,
        "chosen": {"sentence": False, "photo": False},
    }


def _log_floor(
    inp: SlideInputs, hero: Photo | None, cover: Photo | None, letter: Photo | None
) -> None:
    """One ``recap.select`` line (``slide="photos"``, ``rule="dim"``) for the brightness floor.

    Counts and booleans only: ``photos`` and ``dim`` count the pool, and
    ``hero_dim`` / ``cover_dim`` / ``letter_dim`` say whether the photo
    finally picked is dim (``None`` when there is no such pick). Logged only
    when face data gave at least one luma value.
    """
    if not any(
        p.faces is not None and p.faces.luma_mean is not None for p in inp.photos
    ):
        return

    def dim(p: Photo | None) -> bool | None:
        return None if p is None else is_dim(p)

    logger.info(
        "recap.select",
        slide="photos",
        rule="dim",
        photos=len(inp.photos),
        dim=sum(1 for p in inp.photos if is_dim(p)),
        hero_dim=dim(hero),
        cover_dim=dim(cover),
        letter_dim=dim(letter),
    )


def build_slides(
    inp: SlideInputs,
) -> tuple[list[dict[str, Any]], dict[str, Any] | None]:
    """Every shown slide as ``{key, data}`` in ``SLIDE_KEYS`` order, and the poster.

    Slides that reserve lines are built in the order of §5.4 — first words,
    gift captions, the sentence, you, reminders, months, letter notes (and
    letter highlights checked), year-map pin quotes, star texts. A fact is
    never changed by a pick: ``first_words`` is always shown, the gifts
    yield only to her first words, and every later line yields to what is
    shown before it. The sentence is decided once, after the gifts and
    before the photos (its date steers the hero photo; the same pick goes to
    ``slide_sentence`` and ``poster_block``), and reserves its text only when
    its slide is shown. Fewer than ``MIN_SLIDES`` slides besides the cover
    gives ``([], None)`` and logs ``recap.slide_floor`` (and, when a part of
    the fan's choice had resolved, ``recap.choice_skipped``). The last step is
    ``recap_choice.apply``: the fan's resolved choice replaces the sentence
    slide's sentence and photo once the story is built without it.
    """
    reserved = Reserved()
    built: dict[str, dict[str, Any] | None] = {}
    built["first_words"] = slide_first_words(inp, reserved)
    built["for_you"] = slide_for_you(inp, reserved)
    pick = the_sentence(inp, reserved)
    sentence_day = None if pick is None or pick.line is None else pick.line.date
    hero = pick_hero(inp.photos, sentence_day, text_overlap=text_overlap)
    cover = pick_cover(inp.photos, hero)
    months = month_best(inp.photos)
    built["sentence"] = slide_sentence(inp, pick, hero)
    if pick is not None and built["sentence"] is not None:
        if pick.line is None:  # a phrase: a habit is a count, not a line
            reserved.take_habit(pick.text)
        else:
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
    polaroid = None
    if letter is not None and built["letter"] is not None:
        polaroid = letter_photo(inp, letter.date, hero, months, cover)[0]
    _log_floor(inp, hero, cover, polaroid)
    built["her_day"] = slide_her_day(inp)
    built["voice"] = slide_voice(inp)
    slides: list[dict[str, Any]] = []
    for key in SLIDE_KEYS:
        data = built[key]
        if data is not None:
            slides.append({"key": key, "data": data})
    if len(slides) - 1 < MIN_SLIDES:
        logger.info("recap.slide_floor", count=len(slides) - 1)
        recap_choice.log_skipped(inp, "slide_floor")
        return [], None
    poster = poster_block(inp, pick, hero, sentence_day)
    recap_choice.apply(inp, slides, poster)
    return slides, poster
