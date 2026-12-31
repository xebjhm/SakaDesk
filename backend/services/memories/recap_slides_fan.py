"""The recap slides about what she says to the fan (spec §7.5–§7.7, §7.9, §7.11).

How she addresses the fan, her reminders, the photos she gave, her letter
(or short notes) and the sentence of the year, with the decision between
her top sentence and her most-said phrase (``the_sentence``). Pure
builders: each returns its slide's ``data`` dict as spec §9 lists it, or
``None`` when its show condition fails; the slides that show lines reserve
them (§5.4).

Every piece of her text a slide shows (a bubble, the name-only example, a
reminder card, the letter, a note) names its message with ``message_id`` /
``member_path`` (``recap_slides_base.ref_json``), so the frontend can open
her chat at it.
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date
from typing import Any, Literal

import structlog

from backend.services.memories import heart
from backend.services.memories import recap_lexicon as rl
from backend.services.memories.recap_photos import Photo, base_score, lit, nearness
from backend.services.memories.recap_slides_base import (
    Reserved,
    SlideInputs,
    line_json,
    own_chars,
    photo_json,
    ref_json,
    photo_of,
    reserved_drop,
    select,
    skip,
    utf16_spans,
)
from backend.services.memories.recap_text import (
    Address,
    Line,
    Phrase,
    YearText,
    address_mode,
    ask_summary,
    gift_weight,
    reminders,
    shorten_letter,
    you_word,
)

logger = structlog.get_logger(__name__)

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
LETTER_PHOTO_DAYS = 10
NOTES = 3
MIN_NOTES = 2
NOTE_COLS = 40.0
SENTENCE_MIN_SCORE = 6.0
LETTER_LIMIT_COLS = 520.0  # display columns the letter slide can show before （中略）
_BLANK_LINES = re.compile(r"\n{2,}")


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
    """The first form of ``forms`` in ``text`` (NFKC).

    The form きみ is found with ``YOU_KIMI`` (きみ or a bare 君, each with the
    pronoun's end and 君's guard), the pattern that counted it, so a bubble is
    never chosen for a きみ inside another word (好きみたい) or a 君 after a
    name; any other form (あなた, a name form) is a plain substring.
    """
    norm = heart.nfkc(text)
    return next(
        (f for f in forms if (rl.YOU_KIMI.search(norm) if f == "きみ" else f in norm)),
        None,
    )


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
    """Bubbles per form: ``left`` for one form; for two, ``round(left * n / total)``
    per form, at least 1.

    The two quotas are not capped together: rounding and the floor of 1 can
    give more than ``left`` in all. The caller then stops at ``BUBBLES``
    bubbles (``_Bubbles.add``), so the form whose lines come later in the pool
    can end with fewer bubbles than its quota.
    """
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
    (when ``ask_summary`` holds; from its four top topics), then per form
    the lines that show it — from ``year_text.notes`` and her ``you``
    candidates holding the form (best score first) — within the forms'
    quotas and, with a shift, from the form's own side; then notes that show
    no form. All at most 26 display columns, retried at 40 when fewer than
    two fit. ``None`` without an address or with fewer than two bubbles;
    otherwise the bubbles are reserved. A bubble's ``kind`` is ``form``
    (with the ``form`` it illustrates), ``ask`` or ``note`` (``form``
    ``None``). ``only_name``: see ``_only_name`` (its example is never a
    line shown already). ``form_counts`` are ``Address.counts``: how often
    she wrote each shown form (for a nickname with no counted form, her
    messages using the nickname; never 0).
    """
    yt = inp.year_text
    address = address_mode(yt, nickname_messages=inp.nickname_messages)
    if address is None:
        skip("you", "no_address")
        return None
    logger.info(
        "recap.address",
        mode=address.mode,
        forms=len(address.forms),
        shift_month=address.shift_month,
    )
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
        skip("you", "too_few_bubbles")
        return None
    picked = sorted(bubbles.picked, key=lambda b: (b[0].date, b[0].key))
    for ln, kind in picked:
        reserved.take(ln.text)
        rule = kind if kind in ("ask", "note") else "form"
        select("you", rule, ln.score, ln.key[1])
    data: dict[str, Any] = {
        "mode": address.mode,
        "forms": list(address.forms),
        "form_counts": list(address.counts),
    }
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
    data["only_name"] = _only_name(inp, reserved)
    data["bubbles"] = [
        {
            "text": ln.text,
            "date": ln.date.isoformat(),
            "kind": kind if kind in ("ask", "note") else "form",
            "form": None if kind in ("ask", "note") else kind,
            **ref_json(inp, ln.key),
        }
        for ln, kind in picked
    ]
    return data


def _only_name(inp: SlideInputs, reserved: Reserved) -> dict[str, Any] | None:
    """§7.5 name-only messages: the count and the first one not shown already.

    ``None`` below ``MIN_ONLY_NAME``. The example is the first of
    ``year_text.only_name`` that is not ``reserved``; when every one is,
    ``text`` and ``date`` are ``None`` and ``n`` is unchanged. Skipping the
    first one is logged as a ``recap.reserved_drop``. ``message_id`` /
    ``member_path`` name the example's message (``None`` without one).
    """
    yt = inp.year_text
    if len(yt.only_name) < MIN_ONLY_NAME:
        return None
    example = next((o for o in yt.only_name if not reserved.taken(o.text)), None)
    if example is not yt.only_name[0]:
        reserved_drop("you", "only_name", yt.only_name[0].key[1])
    return {
        "n": len(yt.only_name),
        "text": None if example is None else example.text,
        "date": None if example is None else example.date.isoformat(),
        **ref_json(inp, None if example is None else example.key),
    }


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
        skip("reminders", "too_few_topics")
        return None
    for _, _, ln in cards:
        reserved.take(ln.text)
        select("reminders", "care", ln.score, ln.key[1])
    return {
        "cards": [
            {
                "topic": t,
                "n": n,
                "text": ln.text,
                "date": ln.date.isoformat(),
                **ref_json(inp, ln.key),
            }
            for t, n, ln in cards
        ]
    }


def slide_for_you(inp: SlideInputs, reserved: Reserved) -> dict[str, Any] | None:
    """§7.7: pictures whose caption gives them to the fan, three at most.

    Qualifying: a picture with a media file and a caption whose
    ``gift_weight`` is above 0, one per ``(date, sig_key(caption))`` in item
    order. Chosen by weight, then ``base_score``, then date, then key; one per
    month; shown in date order. ``total`` counts every qualifying picture.
    While choosing, a gift whose shown caption is already ``reserved`` (her
    first words, §5.4) is skipped (``recap.reserved_drop``) and the next gift
    may take its month. When the slide is shown, each shown caption and each
    sentence in it are reserved.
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
        photo = photo_of(inp, item)
        if photo is None:
            continue
        seen.add(mark)
        shown = _BLANK_LINES.sub("\n", heart.normalise_newlines(caption)).strip()
        gifts.append((weight, photo, shown))
    chosen: list[tuple[int, Photo, str]] = []
    months: set[int] = set()
    ranked = sorted(
        gifts, key=lambda g: (-g[0], -base_score(g[1]), g[1].date, g[1].key)
    )
    for gift in ranked:
        if gift[1].date.month in months:
            continue
        if reserved.taken(gift[2]):
            reserved_drop("for_you", "caption", gift[1].key[1])
            continue
        months.add(gift[1].date.month)
        chosen.append(gift)
        select("for_you", f"weight_{gift[0]}", base_score(gift[1]), gift[1].key[1])
        if len(chosen) >= GIFTS:
            break
    if len(chosen) < MIN_GIFTS:
        skip("for_you", "too_few_gifts")
        return None
    items: list[dict[str, Any]] = []
    for _, p, shown in sorted(chosen, key=lambda g: (g[1].date, g[1].key)):
        reserved.take_all(shown)
        items.append(
            {"photo": photo_json(inp, p), "caption": shown, "date": p.date.isoformat()}
        )
    return {"items": items, "total": len(gifts)}


def letter_photo(
    inp: SlideInputs,
    day: date,
    hero: Photo | None,
    months: Mapping[int, Photo],
    cover: Photo | None,
) -> tuple[Photo | None, str]:
    """§7.9 polaroid: the best photo within ten days of ``day`` that is not the hero.

    Dim photos (near-black or near-blank) are dropped first (after the hero
    is excluded) unless every one is dim; this pick has no "her" step.
    Among those with a counted face when any has one, else all of them, by
    ``base_score + nearness`` (ties: the newer ``ts``, then the higher key).
    Else that month's best, else the cover; never the hero, so possibly
    ``None``. Returns the photo and the rule that supplied it: ``near_face``,
    ``near``, ``month_best``, ``cover`` or ``none``.
    """

    def free(p: Photo | None) -> bool:
        return p is not None and (hero is None or p.key != hero.key)

    near = lit(
        [
            p
            for p in inp.photos
            if abs((p.date - day).days) <= LETTER_PHOTO_DAYS and free(p)
        ]
    )
    faced = [p for p in near if p.faces is not None and p.faces.count >= 1]
    if near:
        best = max(
            faced or near,
            key=lambda p: (base_score(p) + nearness(p, day), p.ts, p.key),
        )
        return best, "near_face" if faced else "near"
    month = months.get(day.month)
    if free(month):
        return month, "month_best"
    return (cover, "cover") if free(cover) else (None, "none")


def slide_letter(
    inp: SlideInputs,
    reserved: Reserved,
    hero: Photo | None,
    months: Mapping[int, Photo],
    cover: Photo | None,
) -> dict[str, Any] | None:
    """§7.9: her letter, shortened to ``LETTER_LIMIT_COLS``, with a photo near its day.

    The letter is shown even when another slide holds one of its sentences
    (exempt from §5.4), with middle paragraphs elided as （中略） towards
    ``LETTER_LIMIT_COLS`` (``shorten_letter``); a highlight span whose sentence ``reserved`` holds
    is dropped. ``highlights`` are ``[start, end)`` UTF-16 code units into
    ``text`` as served (with ``%%%``), by start; ``chars`` counts the whole
    letter as she typed it, even when ``text`` is shortened (``own_chars``:
    no whitespace, the nickname placeholder counts 0). Without a letter: up
    to three ``year_text.notes`` (score order) that are not reserved, at most
    40 display columns, one per date, each addressing the fan plainly
    (``you_word`` is ``plain``: her name slot or a kana second-person word,
    never a bare 君 alone; a skipped note logs ``recap.note_skipped`` with
    ``note_kun_only`` / ``note_no_you``); ``None`` below two, else the notes
    are reserved.
    """
    letter = inp.year_text.letter
    if letter is not None:
        text, all_spans = shorten_letter(
            letter.text, letter.highlights, limit=LETTER_LIMIT_COLS
        )
        spans = []
        for a, b in all_spans:
            if reserved.taken(text[a:b]):
                reserved_drop("letter", "highlight", letter.key[1])
            else:
                spans.append((a, b))
        photo, rule = letter_photo(inp, letter.date, hero, months, cover)
        select("letter", "letter", letter.score, letter.key[1])
        select("letter_photo", rule, message_id=None if photo is None else photo.key[1])
        return {
            "mode": "letter",
            "text": text,
            "date": letter.date.isoformat(),
            "chars": own_chars(letter.text),
            "highlights": utf16_spans(text, spans),
            "favorited": letter.favorited,
            "photo": None if photo is None else photo_json(inp, photo),
            **ref_json(inp, letter.key),
        }
    local = Reserved()
    notes: list[Line] = []
    for ln in inp.year_text.notes:
        kind = you_word(ln.text)
        if kind != "plain":  # "said to you" must not rest on a bare 君
            logger.info(
                "recap.note_skipped",
                slide="letter",
                reason="note_kun_only" if kind == "kun_only" else "note_no_you",
                message_id=ln.key[1],
            )
            continue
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
        skip("letter", "too_few_notes")
        return None
    for ln in notes:
        reserved.take(ln.text)
        select("letter", "note", ln.score, ln.key[1])
    return {
        "mode": "notes",
        "notes": [
            {"text": ln.text, "date": ln.date.isoformat(), **ref_json(inp, ln.key)}
            for ln in notes
        ],
    }


SentenceMode = Literal["sentence", "phrase"]


@dataclass(frozen=True)
class SentencePick:
    """The sentence of the year: her top line, or her most-said phrase."""

    mode: SentenceMode
    text: str
    line: Line | None
    phrase: Phrase | None


def the_sentence(inp: SlideInputs, reserved: Reserved) -> SentencePick | None:
    """§7.11: the closing line, yielding to lines already ``reserved``.

    The first of ``year_text.sentences`` scoring at least
    ``SENTENCE_MIN_SCORE`` that is not taken (mode ``sentence``); else the
    most said eligible phrase (``phrase_ranking``) that is not taken (mode
    ``phrase``); else the best such sentence even though an earlier slide
    shows it (rule ``sentence_repeat``: a real line with its date and photo
    beats a repeated phrase); else ``top_phrase`` even though an earlier
    slide shows it (rule ``phrase_repeat``); else ``None``. Each line
    skipped is logged as a ``recap.reserved_drop``.
    """
    yt = inp.year_text
    for ln in yt.sentences:
        if ln.score < SENTENCE_MIN_SCORE:
            break
        if not reserved.taken(ln.text):
            return SentencePick("sentence", ln.text, ln, None)
        reserved_drop("sentence", "sentence", ln.key[1])
    for ph in yt.phrase_ranking:
        if not reserved.taken(ph.text):
            return SentencePick("phrase", ph.text, None, ph)
        reserved_drop("sentence", "phrase")
    if yt.sentences and yt.sentences[0].score >= SENTENCE_MIN_SCORE:
        top = yt.sentences[0]
        select("sentence", "sentence_repeat")
        return SentencePick("sentence", top.text, top, None)
    if yt.top_phrase is not None:
        select("sentence", "phrase_repeat")
        return SentencePick("phrase", yt.top_phrase.text, None, yt.top_phrase)
    return None


def pick_json(inp: SlideInputs, pick: SentencePick) -> dict[str, Any]:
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


def slide_sentence(
    inp: SlideInputs, pick: SentencePick | None, hero: Photo | None
) -> dict[str, Any] | None:
    """§7.11: ``pick`` (``the_sentence``, decided once by the caller) on the hero photo."""
    if pick is None:
        skip("sentence", "no_sentence")
        return None
    if hero is None:
        skip("sentence", "no_hero")
        return None
    if pick.line is not None:
        select("sentence", pick.mode, pick.line.score, pick.line.key[1])
    else:
        select("sentence", pick.mode)
    data: dict[str, Any] = {"mode": pick.mode, "sentence": pick_json(inp, pick)}
    if pick.phrase is not None:
        data["phrase_count"] = pick.phrase.count
    data["photo"] = photo_json(inp, hero)
    data["chosen_by_fan"] = False
    return data
