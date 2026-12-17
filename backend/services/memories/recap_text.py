"""One pass over a member-year's messages: everything text-based of the recap.

``analyse_year`` reads her messages once and returns a ``YearText``: the
candidate sentences, "the sentence" and its alternatives, her signature
phrases, the best line of each day and of each month, and short notes to the
fan (spec §5). Rule-based and deterministic; patterns come from
``recap_lexicon`` and the sentence score from ``heart``. Her text is never
logged here (the caller logs counts).
"""

from __future__ import annotations

import dataclasses
import re
from collections import Counter, defaultdict
from collections.abc import Sequence, Set
from dataclasses import dataclass, field
from datetime import date

from backend.services.memories import heart
from backend.services.memories import recap_lexicon as rl

Key = tuple[str, int]  # (member_dir, message id)

SENTENCE_PICKS = 8
NOTE_PICKS = 12
MONTH_PICKS = 4
PHRASE_WALK = 80
PHRASE_ELIGIBLE = 14
PHRASE_MIN_COUNT = 5
HABIT = 3  # a key said this often is a habit, never a pick
LETTER_MIN_CHARS = 150
LETTER_MIN_HEART = 8.0
ELIDED = "（中略）"
_PARA_BREAK = re.compile(r"\n[ \t\u3000]*\n(?:[ \t\u3000]*\n)*")


@dataclass(frozen=True)
class TextMessage:
    """One message of hers, as the pass needs it."""

    key: Key
    jst_date: date
    hour: int
    minute: int
    type: str  # "text", "picture", …
    favorited: bool
    is_qa: bool
    text: str  # her own text; the pass normalises newlines


@dataclass(frozen=True)
class Line:
    """One sentence of hers."""

    text: str  # stripped; carries the %%% placeholder
    date: date
    key: Key
    score: float
    tags: frozenset[str]
    sig: str
    favorited: bool  # of its message


@dataclass(frozen=True)
class Phrase:
    """A signature phrase: a sentence she says again and again."""

    text: str  # her most common spelling of the habit
    count: int
    hour: int  # the hour she most often says it
    sig: str


@dataclass(frozen=True)
class Letter:
    """Her most heartfelt long message of the year."""

    key: Key
    date: date
    chars: int
    text: str  # newline-normalised full text
    highlights: tuple[tuple[int, int], ...]  # spans into ``text``
    favorited: bool
    heart: float
    score: float


@dataclass(frozen=True)
class OnlyName:
    """A message that holds nothing but the fan's name and filler."""

    key: Key
    date: date
    hour: int
    minute: int
    text: str  # stripped, at most 24 characters


@dataclass
class YearText:
    """Everything text-based the recap needs from one member-year."""

    messages: int = 0  # messages read (non-empty text)
    qa_skipped: int = 0
    sentences_seen: int = 0
    you_sentences: int = 0
    sig: Counter[str] = field(default_factory=Counter)
    candidates: list[Line] = field(default_factory=list)  # score > 0, message order
    sentences: list[Line] = field(default_factory=list)  # "the sentence" + alternatives
    phrases: list[Phrase] = field(default_factory=list)  # <= 3, through the day
    top_phrase: Phrase | None = None  # the most said eligible habit
    day_best: dict[date, Line] = field(default_factory=dict)
    month_lines: dict[int, list[Line]] = field(default_factory=dict)  # <= 4 a month
    notes: list[Line] = field(default_factory=list)  # <= 12 short lines to the fan
    letter: Letter | None = None
    name_forms: Counter[str] = field(default_factory=Counter)
    pronouns: Counter[str] = field(default_factory=Counter)
    pronoun_months: dict[str, Counter[int]] = field(default_factory=dict)
    only_name: list[OnlyName] = field(default_factory=list)
    ask_total: int = 0
    ask_topics: Counter[str] = field(default_factory=Counter)
    ask_examples: dict[str, list[Line]] = field(default_factory=dict)
    care_counts: Counter[str] = field(default_factory=Counter)
    care_examples: dict[str, list[Line]] = field(default_factory=dict)
    mata_ashita_days: int = 0


@dataclass
class _Pass:
    """Per-pass scratch state that does not belong on ``YearText``."""

    spellings: defaultdict[str, Counter[str]] = field(
        default_factory=lambda: defaultdict(Counter)
    )
    hours: defaultdict[str, Counter[int]] = field(
        default_factory=lambda: defaultdict(Counter)
    )
    note_pool: list[Line] = field(default_factory=list)
    letter: Letter | None = None  # the best-scored letter candidate so far


@dataclass(frozen=True)
class _Sentence:
    """A kept (not rejected, not quoted) sentence with its bonus-free score."""

    text: str
    spans: list[tuple[int, int]]
    sig: str
    base: heart.Scored


def analyse_year(
    messages: Sequence[TextMessage], *, special: Set[date] = frozenset()
) -> YearText:
    """Read a member-year's messages once and return its ``YearText``.

    A message whose text is blank is skipped; a Q&A post (``is_qa`` or
    ``heart.is_qa_like``) is counted in ``qa_skipped`` and skipped whole.
    ``special`` holds the JST dates whose sentences get the special-date bonus.
    """
    yt = YearText()
    st = _Pass()
    for msg in messages:
        text = heart.normalise_newlines(msg.text)
        if not text.strip():
            continue
        yt.messages += 1
        if msg.is_qa or heart.is_qa_like(text):
            yt.qa_skipped += 1
            continue
        kept = _read_message(yt, st, msg, text, msg.jst_date in special)
        _consider_letter(st, msg, text, kept)
    _phrases(yt, st)
    yt.sentences = _sentences(yt)
    yt.day_best = _day_best(yt)
    yt.month_lines = _month_lines(yt)
    yt.notes = _notes(yt, st.note_pool)
    if st.letter is not None and st.letter.heart >= LETTER_MIN_HEART:
        yt.letter = st.letter
    return yt


def _read_message(
    yt: YearText, st: _Pass, msg: TextMessage, text: str, special: bool
) -> list[_Sentence]:
    """Score each sentence of one message and record it on ``yt`` / ``st``.

    Returns the message's kept sentences with their bonus-free scores, for the
    letter and the per-sentence counts.
    """
    kept: list[_Sentence] = []
    quotes = heart.multiline_quotes(text)
    for sen, spans in heart.sentence_spans(text):
        if heart.inside_any(spans, quotes):
            continue  # a line of a multi-line quote
        yt.sentences_seen += 1
        base = heart.score_sentence(sen)
        scored = (
            heart.score_sentence(sen, favorited=msg.favorited, special=special)
            if msg.favorited or special
            else base
        )
        key = heart.sig_key(sen)
        yt.sig[key] += 1
        st.spellings[key][sen] += 1
        st.hours[key][msg.hour] += 1
        if scored.rejected:
            continue
        kept.append(_Sentence(sen, spans, key, base))
        you = "you" in scored.tags
        if you:
            yt.you_sentences += 1
        if scored.score <= 0:
            continue
        line = Line(
            text=sen.strip(),
            date=msg.jst_date,
            key=msg.key,
            score=scored.score,
            tags=scored.tags,
            sig=key,
            favorited=msg.favorited,
        )
        yt.candidates.append(line)
        if (
            scored.score >= 5
            and you
            and "ask" not in scored.tags
            and 8 <= len(key) <= 30
        ):
            st.note_pool.append(line)
    return kept


def _consider_letter(
    st: _Pass, msg: TextMessage, text: str, kept: list[_Sentence]
) -> None:
    """Score ``msg`` as a letter candidate and keep it when it beats the best.

    Candidates are text messages of at least 150 NFKC characters with fewer
    than two lead-marked (list) lines; Q&A posts never reach here. On equal
    scores the earlier message stays.
    """
    norm = heart.nfkc(text)
    chars = len(norm)
    if msg.type != "text" or chars < LETTER_MIN_CHARS:
        return
    list_lines = sum(1 for ln in text.split("\n") if rl.LEAD_MARK.match(ln))
    if list_lines >= 2:
        return  # a list or a branching game, not a letter
    bases = sorted((max(s.base.score, 0.0) for s in kept), reverse=True)
    heart_sum = sum(bases[:5])
    you_in = sum(1 for s in kept if s.base.score > 0 and "you" in s.base.tags)
    promo = len(set(rl.PROMO.findall(norm))) + len(set(rl.LETTER_PROMO.findall(norm)))
    score = (
        heart_sum
        + 1.5 * min(you_in, 4)
        + 1.5 * min(len(set(rl.VULN.findall(norm))), 3)
        + min(len(rl.REFLECT.findall(norm)), 6)
        + min(chars, 600) / 150
        - 2 * list_lines
        - 1.5 * promo
        - min(len(set(rl.EVENT.findall(norm))), 4)
        - 1.5 * min(len(rl.THIRD_HON.findall(norm)), 4)
        + (4 if msg.favorited else 0)
    )
    if st.letter is not None and score <= st.letter.score:
        return
    st.letter = Letter(
        key=msg.key,
        date=msg.jst_date,
        chars=chars,
        text=text,
        highlights=_highlights(kept),
        favorited=msg.favorited,
        heart=heart_sum,
        score=score,
    )


def _highlights(kept: list[_Sentence]) -> tuple[tuple[int, int], ...]:
    """Spans of up to two sentences scoring >= 7, else one >= 5, else one >= 3.

    Only sentences of at most 90 characters qualify; best score first (ties:
    the earlier sentence).
    """
    ranked = sorted((s for s in kept if len(s.text) <= 90), key=lambda s: -s.base.score)
    picks = [s for s in ranked if s.base.score >= 7][:2]
    if not picks:
        picks = [s for s in ranked if s.base.score >= 5][:1]
    if not picks:
        picks = [s for s in ranked if s.base.score >= 3][:1]
    return tuple(sp for s in picks for sp in s.spans)


def shorten_letter(
    text: str, highlights: Sequence[tuple[int, int]], *, limit: int
) -> tuple[str, tuple[tuple[int, int], ...]]:
    """Fit a letter to ``limit`` display columns by eliding middle paragraphs.

    Text within the limit comes back unchanged. Otherwise whole paragraphs
    (separated by blank lines) that hold no highlight are replaced with
    ``（中略）``, longest first (ties: the earlier one), never the first or the
    last paragraph, until the text fits or nothing is left to cut; neighbouring
    ``（中略）`` merge into one. Returns the new text and the highlight spans
    re-based onto it.
    """
    spans = tuple(highlights)
    if heart.display_cols(text) <= limit:
        return text, spans
    paras: list[tuple[int, int]] = []
    pos = 0
    for m in _PARA_BREAK.finditer(text):
        paras.append((pos, m.start()))
        pos = m.end()
    paras.append((pos, len(text)))
    held = [any(a < e and s < b for a, b in spans) for s, e in paras]
    cut = [False] * len(paras)
    out = text, spans
    while True:
        free = [
            i
            for i in range(1, len(paras) - 1)
            if not cut[i] and not held[i] and text[slice(*paras[i])].strip()
        ]
        if not free:
            return out
        cut[max(free, key=lambda i: paras[i][1] - paras[i][0])] = True
        out = _render(text, paras, cut, spans)
        if heart.display_cols(out[0]) <= limit:
            return out


def _render(
    text: str,
    paras: list[tuple[int, int]],
    cut: list[bool],
    spans: tuple[tuple[int, int], ...],
) -> tuple[str, tuple[tuple[int, int], ...]]:
    """Rebuild ``text`` with cut paragraphs elided and re-base ``spans``."""
    pieces: list[str] = []
    length = 0
    moved: list[int] = []  # new start minus old start, per paragraph
    for i, (s, e) in enumerate(paras):
        moved.append(length - s)
        if i and cut[i] and cut[i - 1]:
            continue  # merged into the （中略） before it
        if i:
            sep = text[paras[i - 1][1] : s]
            pieces.append(sep)
            length += len(sep)
            moved[i] = length - s
        body = ELIDED if cut[i] else text[s:e]
        pieces.append(body)
        length += len(body)
    rebased = []
    for a, b in spans:
        i = next(k for k, (s, e) in enumerate(paras) if s <= a < max(e, s + 1))
        rebased.append((a + moved[i], b + moved[i]))
    return "".join(pieces), tuple(rebased)


def _bucket(hour: int) -> int:
    """Time of day: 0 morning (5–11), 1 day (12–17), 2 evening (18–21), 3 night."""
    if 5 <= hour <= 11:
        return 0
    if 12 <= hour <= 17:
        return 1
    if 18 <= hour <= 21:
        return 2
    return 3


def _variant(a: str, b: str) -> bool:
    """True when one key, nickname removed, is a prefix of the other."""
    x, y = a.replace("%%%", ""), b.replace("%%%", "")
    return x.startswith(y) or y.startswith(x)


def _phrases(yt: YearText, st: _Pass) -> None:
    """Fill ``top_phrase`` and up to three ``phrases`` ordered through the day.

    Walks the 80 most common keys while said at least five times and keeps
    eligible ones (key length 3–22, not a hashtag, three kana / kanji besides
    the name, no promo or formal closer), stopping at fourteen. Picks: among
    those said at least 40 % as often as the first, the first of each time of
    day that is not a variant of an earlier pick; then the most said
    non-variants up to three; the three most said, ordered from 05:00.
    """
    eligible: list[Phrase] = []
    for key, n in yt.sig.most_common(PHRASE_WALK):
        if n < PHRASE_MIN_COUNT:
            break
        spelling = st.spellings[key].most_common(1)[0][0]
        core = rl.NAME_SUFFIX.sub("", key)
        if (
            not 3 <= len(key) <= 22
            or spelling.lstrip().startswith(("#", "＃"))
            or len(rl.KANA_KANJI.findall(core)) < 3
            or rl.PROMO.search(key)
            or rl.PHRASE_STOP.search(key)
        ):
            continue
        hour = st.hours[key].most_common(1)[0][0]
        eligible.append(Phrase(text=spelling, count=n, hour=hour, sig=key))
        if len(eligible) >= PHRASE_ELIGIBLE:
            break
    if not eligible:
        return
    yt.top_phrase = eligible[0]
    floor = eligible[0].count * 0.4
    picked: list[Phrase] = []
    for ph in eligible:  # the best of each time of day, among real repeats
        if ph.count < floor:
            break
        if all(_bucket(ph.hour) != _bucket(q.hour) for q in picked) and not any(
            _variant(ph.sig, q.sig) for q in picked
        ):
            picked.append(ph)
    for ph in eligible:  # then the most said
        if len(picked) >= 3:
            break
        if ph not in picked and not any(_variant(ph.sig, q.sig) for q in picked):
            picked.append(ph)
    top = sorted(picked, key=lambda p: -p.count)[:3]
    yt.phrases = sorted(top, key=lambda p: (p.hour - 5) % 24)


def _sentences(yt: YearText) -> list[Line]:
    """ "The sentence" and its alternatives: best first, at most eight.

    Order: score descending, then nickname-tagged first, then longer first.
    Skips habits, repeated or similar keys and keys outside 10–64 characters.
    """
    ranked = sorted(
        yt.candidates, key=lambda c: (-c.score, "nick" not in c.tags, -len(c.text))
    )
    seen: list[str] = []
    out: list[Line] = []
    for c in ranked:
        if yt.sig[c.sig] >= HABIT or c.sig in seen or not 10 <= len(c.sig) <= 64:
            continue
        if any(heart.similar(c.sig, k) for k in seen):
            continue
        seen.append(c.sig)
        out.append(c)
        if len(out) >= SENTENCE_PICKS:
            break
    return out


def _day_best(yt: YearText) -> dict[date, Line]:
    """The best candidate of each day: score >= 4, not a habit, key 6–34."""
    best: dict[date, Line] = {}
    for c in sorted(yt.candidates, key=lambda c: -c.score):
        if c.date in best or yt.sig[c.sig] >= HABIT or not 6 <= len(c.sig) <= 34:
            continue
        if c.score < 4:
            continue
        best[c.date] = c
    return best


def _month_lines(yt: YearText) -> dict[int, list[Line]]:
    """Up to four lines a month, ranked by score +1.5 for ``you``, +1 for ``nick``.

    Candidates must not be habits and have a key of 8–34 characters; per month
    they are sorted by rank descending, then date; similar keys are skipped.
    The stored ``Line.score`` is the rank score.
    """
    by_month: defaultdict[int, list[Line]] = defaultdict(list)
    for c in yt.candidates:
        if yt.sig[c.sig] >= HABIT or not 8 <= len(c.sig) <= 34:
            continue
        rank = (
            c.score + (1.5 if "you" in c.tags else 0) + (1 if "nick" in c.tags else 0)
        )
        by_month[c.date.month].append(dataclasses.replace(c, score=rank))
    out: dict[int, list[Line]] = {}
    for month, lines in by_month.items():
        seen: list[str] = []
        picks: list[Line] = []
        for c in sorted(lines, key=lambda c: (-c.score, c.date)):
            if any(heart.similar(c.sig, k) for k in seen):
                continue
            seen.append(c.sig)
            picks.append(c)
            if len(picks) >= MONTH_PICKS:
                break
        out[month] = picks
    return out


def _notes(yt: YearText, pool: list[Line]) -> list[Line]:
    """Short lines to the fan (score >= 5, ``you``, not a question, key 8–30).

    Sorted by score, one per key, habits skipped, twelve at most.
    """
    seen: set[str] = set()
    out: list[Line] = []
    for c in sorted(pool, key=lambda c: -c.score):
        if c.sig in seen or yt.sig[c.sig] >= HABIT:
            continue
        seen.add(c.sig)
        out.append(c)
        if len(out) >= NOTE_PICKS:
            break
    return out
