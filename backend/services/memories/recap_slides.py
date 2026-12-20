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
``forms``, ``shift_month``), ``recap.note_skipped`` (``slide``,
``reason``, ``message_id``: a letter note without a plain "you"),
``recap.slide_floor`` (``count``),
``recap.poster_styles`` (one boolean per style and ``facts``, the number of
facts) and ``recap_choice``'s ``recap.choice_applied`` and ``recap.choice_skipped``
(``reason``: ``slide_floor`` here when a resolved choice is dropped with
the slides, ``no_poster`` / ``no_sentence_slide`` in ``apply``).
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import date
from typing import Any

import structlog

from backend.services.memories import heart, recap_choice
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
    STARS_MIN,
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
    "POSTER_STYLES",
    "POSTER_SENTENCES",
    "WEEKS",
    "poster_facts",
    "poster_phrase",
    "poster_styles",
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


POSTER_STYLES = ("sentence", "title_page", "year_map", "twelve_months")
TITLE_FACTS = 3  # the Title page draws at most three facts …
TITLE_FACTS_MIN = 2  # … and is offered from two
NICKNAME_FACT_MIN = 30
VOICE_FACT_MIN = 5  # calls, and minutes
OYASUMI_FACT_MIN = 10  # days (the her-day slide's count)
LETTERS_FACT_MIN = 1
PHOTOS_FACT_MIN = 12
TITLE_LINE_COLS = 26.0
TWELVE_MONTHS_MIN = 6


def poster_facts(
    inp: SlideInputs,
    *,
    voice: Mapping[str, Any] | None,
    her_day: Mapping[str, Any] | None,
) -> list[dict[str, Any]]:
    """Posters §3.2: the Title page's facts, the first three whose floor is met.

    In order: ``nickname`` (messages that call the fan by name, from 30),
    ``voice`` (the voice slide's calls and minutes, from five of each),
    ``oyasumi`` (the her-day slide's days with おやすみ, from 10),
    ``letters`` (the fan's letters dated inside the period, from one),
    ``stars`` (★ messages, from five), ``photos`` (her pictures, from 12) and
    ``messages`` (always). A fact below its floor is left out, never zero.
    """
    out: list[dict[str, Any]] = []
    if inp.nickname_messages >= NICKNAME_FACT_MIN:
        out.append({"key": "nickname", "n": inp.nickname_messages})
    if (
        voice is not None
        and voice["count"] >= VOICE_FACT_MIN
        and voice["minutes"] >= VOICE_FACT_MIN
    ):
        out.append({"key": "voice", "n": voice["count"], "m": voice["minutes"]})
    oyasumi = None if her_day is None else her_day.get("oyasumi_days")
    if oyasumi is not None and oyasumi >= OYASUMI_FACT_MIN:
        out.append({"key": "oyasumi", "n": oyasumi})
    start, end = inp.period.start, inp.period.end
    letters = sum(1 for d in inp.letter_days if start <= d <= end)
    if letters >= LETTERS_FACT_MIN:
        out.append({"key": "letters", "n": letters})
    stars = sum(1 for _, f in inp.items if f.favorited)
    if stars >= STARS_MIN:
        out.append({"key": "stars", "n": stars})
    photos = _picture_count(inp)
    if photos >= PHOTOS_FACT_MIN:
        out.append({"key": "photos", "n": photos})
    out.append({"key": "messages", "n": inp.period.messages})
    return out[:TITLE_FACTS]


def _picture_count(inp: SlideInputs) -> int:
    return sum(1 for _, f in inp.items if f.type == "picture")


def poster_phrase(inp: SlideInputs) -> str | None:
    """Posters §3.2: her most-said phrase when it is at most 26 display columns."""
    top = inp.year_text.top_phrase
    if top is None or heart.display_cols(top.text) > TITLE_LINE_COLS:
        return None
    return top.text


def poster_styles(
    *, sentence: bool, photos: int, facts: int, year_map: bool, months: int
) -> list[str]:
    """Posters §3.5: the styles that can be drawn, in the picker's order."""
    ok = {
        "sentence": sentence,
        "title_page": photos > 0 and facts >= TITLE_FACTS_MIN,
        "year_map": year_map,
        "twelve_months": months >= TWELVE_MONTHS_MIN,
    }
    return [s for s in POSTER_STYLES if ok[s]]


def poster_block(
    inp: SlideInputs,
    pick: SentencePick | None,
    hero: Photo | None,
    sentence_day: date | None,
    *,
    built: Mapping[str, dict[str, Any] | None],
    months: Mapping[int, Photo],
) -> dict[str, Any] | None:
    """§8.3 / §9 and posters §3, §5: the poster's material for every style.

    ``pick`` is the sentence decision ``build_slides`` took once
    (``the_sentence``); ``built`` the slides as built (``sentence``,
    ``voice``, ``her_day``, ``year_map`` are read); ``months`` the
    month-best photos (``month_best``, the cover's film strip).
    ``styles``: :func:`poster_styles`. ``sentences``: with the ``sentence``
    style only (else empty), the pick first, then the other
    ``year_text.sentences`` (the pick is not repeated); eight at most.
    ``photos``: ``recap_photos.poster_photos`` (the hero first). ``facts``:
    :func:`poster_facts`; ``phrase``: :func:`poster_phrase`; ``counts``:
    the period's messages and her pictures (the Year map's footnote).
    ``weekly[i]`` counts the messages of days ``7i … 7i+6`` from January 1
    (the 53rd week also takes the year's last day). ``chosen`` starts with
    both parts ``False``; ``recap_choice.apply`` sets it. ``None`` when no
    style can be drawn.
    """
    photos = poster_photos(inp.photos, hero, sentence_day)
    facts = poster_facts(inp, voice=built.get("voice"), her_day=built.get("her_day"))
    sentence = pick is not None and built.get("sentence") is not None
    styles = poster_styles(
        sentence=sentence,
        photos=len(photos),
        facts=len(facts),
        year_map=built.get("year_map") is not None,
        months=len(months),
    )
    logger.info(
        "recap.poster_styles",
        **{s: s in styles for s in POSTER_STYLES},
        facts=len(facts),
    )
    if not styles:
        skip("poster", "no_style")
        return None
    sentences: list[dict[str, Any]] = []
    if sentence and pick is not None:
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
        "facts": facts,
        "phrase": poster_phrase(inp),
        "styles": styles,
        "counts": {"messages": inp.period.messages, "photos": _picture_count(inp)},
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
    never changed by a pick: ``first_words`` yields to nothing (it is shown
    whenever she wrote a text), the gifts yield only to her first words, and
    every later line yields to what is shown before it, except the
    sentence's last resorts (``sentence_repeat`` / ``phrase_repeat``). The
    sentence is decided once, after the gifts and
    before the photos (its date steers the hero photo; the same pick goes to
    ``slide_sentence`` and ``poster_block``, which also reads the built
    slides and the month photos), and reserves its text only when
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
    poster = poster_block(inp, pick, hero, sentence_day, built=built, months=months)
    recap_choice.apply(inp, slides, poster)
    return slides, poster
