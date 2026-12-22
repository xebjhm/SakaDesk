"""One pass over a member-year's messages: everything text-based of the recap.

``analyse_year`` reads her messages once and returns a ``YearText``: the
candidate sentences, "the sentence" and its alternatives, her signature
phrases, the best line of each day and of each month, and short notes to the
fan (spec §5), plus the ★ sentences scoring <= 0 that only the sentence
picker offers (``starred_low``). Rule-based and deterministic; patterns come from
``recap_lexicon`` and the sentence score from ``heart``. Her text is never
logged here (the caller logs counts).
"""

from __future__ import annotations

import dataclasses
import re
from collections import Counter, defaultdict
from collections.abc import Mapping, Sequence, Set
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Literal

from backend.services.memories import heart
from backend.services.memories import recap_lexicon as rl

Key = tuple[str, int]  # (member_dir, message id)

SENTENCE_PICKS = 8
NOTE_PICKS = 12
MONTH_PICKS = 8  # candidates a month; the slide keeps the first short, unshown one
PHRASE_WALK = 80
PHRASE_ELIGIBLE = 14
PHRASE_MIN_COUNT = 5
HABIT = 3  # a key said this often is a habit, never a pick
POSTER_SIG_MAX = 64  # longest key the poster takes: the app's pick and the picker
# longest text the poster takes, in characters (code points): see poster_text_ok
POSTER_TEXT_MAX = 120
ASK_EXAMPLES = 40  # examples kept per ask topic
LETTER_MIN_CHARS = 150
LETTER_MIN_HEART = 8.0
ELIDED = "（中略）"
PRONOUN_MIN_MESSAGES = 5  # a pronoun form is stated only from this many messages
EVENING_FROM_HOUR = 17  # また明日 counts from 17:00 …
DAY_START_HOUR = 5  # … to 04:59, which belongs to the day before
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


@dataclass(frozen=True)
class Address:
    """How she addresses the fan (spec §7.5)."""

    mode: Literal["nickname", "pronoun", "two", "shift"]
    # nickname: her most common name form; pronoun: one form; two: the two
    # most used, most used first; shift: (early, late).
    forms: tuple[str, ...]
    shift_month: int | None  # first month of the late form
    counts: tuple[int, ...]  # occurrences of each form, same order


@dataclass(frozen=True)
class Reminder:
    """A topic she keeps reminding the fan of, with her best line on it."""

    topic: str
    count: int
    line: Line


@dataclass
class YearText:
    """Everything text-based the recap needs from one member-year."""

    messages: int = 0  # messages read (non-empty text)
    qa_skipped: int = 0
    sentences_seen: int = 0
    you_sentences: int = 0
    sig: Counter[str] = field(default_factory=Counter)
    candidates: list[Line] = field(default_factory=list)  # score > 0, message order
    # ★ sentences scoring <= 0, for the sentence picker only (never a slide)
    starred_low: list[Line] = field(default_factory=list)  # message order
    sentences: list[Line] = field(default_factory=list)  # "the sentence" + alternatives
    phrases: list[Phrase] = field(default_factory=list)  # <= 3, through the day
    top_phrase: Phrase | None = None  # the most said eligible habit
    phrase_ranking: list[Phrase] = field(
        default_factory=list
    )  # eligible, most said first
    day_best: dict[date, Line] = field(default_factory=dict)
    month_lines: dict[int, list[Line]] = field(default_factory=dict)  # <= 8 a month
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

    A message whose text is blank is skipped. The fan's name forms, the
    pronouns, only-name messages and また明日 evenings are counted over every
    other message, Q&A posts included; a Q&A post (``is_qa`` or
    ``heart.is_qa_like``) is then counted in ``qa_skipped`` and skipped for
    everything else. ``special`` holds the JST dates whose sentences get the
    special-date bonus.
    """
    yt = YearText()
    st = _Pass()
    mata_days: set[date] = set()
    for msg in messages:
        text = heart.normalise_newlines(msg.text)
        if not text.strip():
            continue
        yt.messages += 1
        _count_address(yt, msg, text)
        if rl.MATA_ASHITA.search(text) and (
            msg.hour >= EVENING_FROM_HOUR or msg.hour < DAY_START_HOUR
        ):
            # an evening's また明日; before 05:00 it closes the day before
            day = msg.jst_date
            mata_days.add(day - timedelta(days=1) if msg.hour < DAY_START_HOUR else day)
        if msg.is_qa or heart.is_qa_like(text):
            yt.qa_skipped += 1
            continue
        kept = _read_message(yt, st, msg, text, msg.jst_date in special)
        for sentence in kept:
            _count_ask_and_care(yt, msg, sentence)
        _consider_letter(st, msg, text, kept)
    yt.mata_ashita_days = len(mata_days)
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

    A sentence scoring > 0 is a candidate; one scoring <= 0 (not rejected)
    of a ★ message goes to ``starred_low``. Returns the message's kept
    sentences with their bonus-free scores, for the letter and the
    per-sentence counts.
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
            if msg.favorited:
                yt.starred_low.append(
                    Line(
                        text=sen.strip(),
                        date=msg.jst_date,
                        key=msg.key,
                        score=scored.score,
                        tags=scored.tags,
                        sig=key,
                        favorited=True,
                    )
                )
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
    text: str, highlights: Sequence[tuple[int, int]], *, limit: float
) -> tuple[str, tuple[tuple[int, int], ...]]:
    """Fit a letter to ``limit`` display columns by eliding middle paragraphs.

    Text within the limit, and a letter of three or fewer non-blank
    paragraphs (separated by blank lines), comes back unchanged. Otherwise
    non-blank paragraphs that hold no highlight are replaced with
    ``（中略）``, longest first (ties: the earlier one), never the first or the
    last non-blank paragraph, until the text fits or nothing is left to cut;
    neighbouring ``（中略）`` merge into one. Returns the new text and the
    highlight spans re-based onto it.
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
    real = [i for i, (s, e) in enumerate(paras) if text[s:e].strip()]
    if len(real) <= 3:
        return text, spans
    held = [any(a < e and s < b for a, b in spans) for s, e in paras]
    cut = [False] * len(paras)
    out = text, spans
    while True:
        free = [i for i in real[1:-1] if not cut[i] and not held[i]]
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
    """Fill ``phrase_ranking``, ``top_phrase`` and up to three ``phrases``.

    Walks the 80 most common keys while said at least five times and keeps
    eligible ones (key length 3–22, not a hashtag, three kana / kanji besides
    the name, no promo or formal closer), stopping at fourteen; they are
    ``phrase_ranking`` (most said first) and the first is ``top_phrase``. Picks: among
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
    yt.phrase_ranking = eligible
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


def poster_text_ok(text: str) -> bool:
    """Whether the poster can take ``text``: the one bound every side reads.

    1–``POSTER_TEXT_MAX`` (120) characters (code points, as ``len`` counts
    them, not UTF-16 units) and encodable as UTF-8 (no lone surrogate). A
    sentence reaches the poster with a key of at most ``POSTER_SIG_MAX``
    letters, so a longer text is marks (emoji, punctuation, spaces); past
    about 120 characters the paper layout cannot draw the whole text, and the
    poster must never show her sentence cut. The app's own sentence picks
    and their alternatives (``_sentences``), the sentence picker
    (``recap_choice.picker_sentences``), the ``PUT …/choice`` route and a
    stored choice (``recap_choice.resolve_sentence``) all apply it, so
    nothing the app offers is refused. A phrase-mode pick
    (``recap_slides_fan.the_sentence`` from ``phrase_ranking``) is not
    checked here: its key is at most 22 letters, so only a phrase spelled
    with more than about a hundred marks could exceed the bound.
    """
    if not 1 <= len(text) <= POSTER_TEXT_MAX:
        return False
    try:
        text.encode("utf-8")
    except UnicodeEncodeError:
        return False
    return True


def _sentences(yt: YearText) -> list[Line]:
    """Pick the sentence of the year and its alternatives: best first, at most eight.

    Order: score descending, then nickname-tagged first, then longer first.
    Skips habits, repeated or similar keys, keys outside 10–``POSTER_SIG_MAX``
    (64) characters and texts the poster cannot take (``poster_text_ok``).
    """
    ranked = sorted(
        yt.candidates, key=lambda c: (-c.score, "nick" not in c.tags, -len(c.text))
    )
    seen: list[str] = []
    out: list[Line] = []
    for c in ranked:
        if (
            yt.sig[c.sig] >= HABIT
            or c.sig in seen
            or not 10 <= len(c.sig) <= POSTER_SIG_MAX
            or not poster_text_ok(c.text)
        ):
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
    """Up to eight lines a month, ranked by score +1.5 for ``you``, +1 for ``nick``.

    Candidates must not be habits and have a key of 8–34 characters; per month
    they are sorted by rank descending, then date; similar keys are skipped.
    The stored ``Line.score`` is the rank score. Eight, not one: the slide
    takes the first of at most 30 columns that no earlier slide shows (§7.4).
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

    Sorted by score, one per key, habits skipped, only lines that address the
    fan plainly (``you_word`` is ``plain``; a bare 君 alone is left out before
    the cap, so it never uses up a place), twelve at most.
    """
    seen: set[str] = set()
    out: list[Line] = []
    for c in sorted(pool, key=lambda c: -c.score):
        if c.sig in seen or yt.sig[c.sig] >= HABIT or you_word(c.text) != "plain":
            continue
        seen.add(c.sig)
        out.append(c)
        if len(out) >= NOTE_PICKS:
            break
    return out


def _count_address(yt: YearText, msg: TextMessage, text: str) -> None:
    """Count pronouns, name forms and only-name messages of one message.

    Pronouns are counted outside quotes, 君 as きみ; ``pronoun_months`` counts
    the message once per form. Name forms keep her prefix and suffix around
    ``%%%``. A message whose habit key is empty once the name and filler are
    removed is an only-name message.
    """
    norm = heart.nfkc(text)
    forms: dict[str, None] = {}  # first-match order keeps the pass deterministic
    for m in rl.PRONOUN.finditer(rl.QUOTED.sub("", norm)):
        form = m.group(0).replace("君", "きみ")
        yt.pronouns[form] += 1
        forms[form] = None
    for form in forms:
        yt.pronoun_months.setdefault(form, Counter())[msg.jst_date.month] += 1
    if "%%%" not in norm:
        return
    for m in rl.NAME_FORM.finditer(norm):
        yt.name_forms[(m.group(1) or "") + "%%%" + (m.group(2) or "")] += 1
    rest = rl.ONLY_NAME_NICK.sub("", heart.sig_key(norm))
    if not rl.ONLY_NAME_FILLER.sub("", rest):
        yt.only_name.append(
            OnlyName(
                key=msg.key,
                date=msg.jst_date,
                hour=msg.hour,
                minute=msg.minute,
                text=text.strip()[:24],
            )
        )


def _count_ask_and_care(yt: YearText, msg: TextMessage, s: _Sentence) -> None:
    """Count one kept sentence as a question to the fan and as a reminder.

    A question is tagged ``you`` and ``ask``; it goes to the first matching
    ``ASK_TOPICS`` topic (example kept for keys of 6–26, 40 a topic). A
    non-promo sentence counts for every matching ``CARE_TOPICS`` topic when it
    is tagged ``you`` or phrased as a request; only ``you`` sentences with a
    key of 8–34 become examples.
    """
    tags = s.base.tags
    norm = heart.nfkc(s.text)
    line = Line(
        text=s.text.strip(),
        date=msg.jst_date,
        key=msg.key,
        score=s.base.score,
        tags=tags,
        sig=s.sig,
        favorited=msg.favorited,
    )
    you = "you" in tags
    if you and "ask" in tags:
        yt.ask_total += 1
        for topic, pattern in rl.ASK_TOPICS.items():
            if pattern.search(norm):
                yt.ask_topics[topic] += 1
                held = len(yt.ask_examples.get(topic, ()))
                if 6 <= len(s.sig) <= 26 and held < ASK_EXAMPLES:
                    yt.ask_examples.setdefault(topic, []).append(line)
                break
    if rl.PROMO.search(norm):
        return
    for topic, pattern in rl.CARE_TOPICS.items():
        if pattern.search(norm) and (you or rl.REQUEST.search(norm)):
            yt.care_counts[topic] += 1
            if you and 8 <= len(s.sig) <= 34:
                yt.care_examples.setdefault(topic, []).append(line)


def pronoun_shift(
    months: Mapping[str, Mapping[int, int]], a: str, b: str
) -> tuple[str, str, int] | None:
    """Find the month she moved from one pronoun to the other.

    ``months[form][month]`` counts the messages using ``form``. Each month in
    which either form occurs, the first excepted, is a cut; for each cut and
    each ordering (early, late), ``(a, b)`` then ``(b, a)``, the cut is valid
    when before it the early form has >= 8 messages and >= 1.5x the late one,
    and from it on the late form has >= 8 and >= 3x the early one. Returns
    ``(early, late, cut)`` with the largest separation (share of the early
    form before + share of the late form after; the first found on ties), or
    ``None``.
    """
    per = {a: months.get(a, {}), b: months.get(b, {})}
    best: tuple[str, str, int] | None = None
    best_sep = 0.0
    for cut in sorted(set(per[a]) | set(per[b]))[1:]:
        before = {f: sum(n for m, n in per[f].items() if m < cut) for f in per}
        after = {f: sum(n for m, n in per[f].items() if m >= cut) for f in per}
        for early, late in ((a, b), (b, a)):
            eb, lb = before[early], before[late]
            ea, la = after[early], after[late]
            if eb >= 8 and la >= 8 and eb >= 1.5 * lb and la >= 3 * ea:
                sep = eb / (eb + lb) + la / (la + ea)
                if sep > best_sep:
                    best, best_sep = (early, late, cut), sep
    return best


def address_mode(yt: YearText, *, nickname_messages: int) -> Address | None:
    """Decide how the ``you`` slide names the fan (spec §7.5).

    ``nickname`` when she uses the nickname in >= 30 messages, or in >= 5 and
    at least 60 % as many as her sentences to the fan: the form is her most
    common name form; when no name form was counted, the form is ``%%%`` and
    its count is ``nickname_messages`` (never a served 0). Otherwise only
    pronoun forms used in >= ``PRONOUN_MIN_MESSAGES`` messages count (one
    match is not a form of address); ``None`` without one; ``two`` when the
    second most used of them is used >= 30 % as often as the first, or
    ``shift`` when ``pronoun_shift`` finds a cut between those two; else
    ``pronoun``. Forms are ranked by uses; equal counts keep the form counted
    first.
    """
    if nickname_messages >= 30 or (
        nickname_messages >= 5 and nickname_messages >= 0.6 * yt.you_sentences
    ):
        top = yt.name_forms.most_common(1)
        form, n = top[0] if top else ("%%%", nickname_messages)
        return Address("nickname", (form,), None, (n,))
    ranked = [
        (form, n)
        for form, n in yt.pronouns.most_common()
        if sum(yt.pronoun_months.get(form, {}).values()) >= PRONOUN_MIN_MESSAGES
    ][:2]
    if not ranked:
        return None
    first, n1 = ranked[0]
    if len(ranked) < 2 or ranked[1][1] < 0.3 * n1:
        return Address("pronoun", (first,), None, (n1,))
    second, n2 = ranked[1]
    shift = pronoun_shift(yt.pronoun_months, first, second)
    if shift is None:
        return Address("two", (first, second), None, (n1, n2))
    early, late, cut = shift
    return Address("shift", (early, late), cut, (yt.pronouns[early], yt.pronouns[late]))


def ask_summary(yt: YearText) -> tuple[int, list[tuple[str, int]]] | None:
    """Her questions to the fan: the total and the topics asked >= 3 times.

    Topics are ordered by count descending, ties in ``ASK_TOPICS`` order.
    ``None`` unless she asked >= 10 times and some topic has >= 3.
    """
    order = list(rl.ASK_TOPICS)
    topics = sorted(
        ((t, n) for t, n in yt.ask_topics.items() if n >= 3),
        key=lambda tn: (-tn[1], order.index(tn[0])),
    )
    if yt.ask_total < 10 or not topics:
        return None
    return yt.ask_total, topics


def reminders(yt: YearText) -> list[Reminder]:
    """Up to four topics she keeps reminding the fan of (spec §7.6).

    Topics counted >= 3 times are ranked by count x ``CARE_WEIGHTS``
    descending; ties go to the higher count, then the ``CARE_TOPICS`` order.
    Each takes its highest-scored example (ties: the earlier) whose key is not
    similar to one already used; a topic without such an example is skipped.
    Fewer than three left gives ``[]``.
    """
    order = list(rl.CARE_TOPICS)
    counts = yt.care_counts
    ranked = sorted(
        (t for t, n in counts.items() if n >= 3),
        key=lambda t: (-counts[t] * rl.CARE_WEIGHTS[t], -counts[t], order.index(t)),
    )
    used: list[str] = []
    out: list[Reminder] = []
    for topic in ranked:
        examples = sorted(yt.care_examples.get(topic, []), key=lambda ln: -ln.score)
        line = next(
            (ln for ln in examples if not any(heart.similar(ln.sig, u) for u in used)),
            None,
        )
        if line is None:
            continue
        used.append(line.sig)
        out.append(Reminder(topic, counts[topic], line))
        if len(out) >= 4:
            break
    return out if len(out) >= 3 else []


def you_word(text: str) -> Literal["plain", "kun_only", "none"]:
    """How a line addresses the fan, on its NFKC text with ``QUOTED`` stripped.

    ``plain``: ``ADDR_YOU_PLAIN`` (her name slot or a kana second-person
    word); ``kun_only``: only a bare 君 (``ADDR_YOU``); else ``none``. A note
    shown as "said to you" must be ``plain``.
    """
    bare = rl.QUOTED.sub("", heart.nfkc(text))
    if rl.ADDR_YOU_PLAIN.search(bare):
        return "plain"
    return "kun_only" if rl.ADDR_YOU.search(bare) else "none"


def gift_weight(caption: str) -> int:
    """How surely a photo caption gives the photo to the fan: 0, 1 or 2.

    On the NFKC caption: 0 when longer than 60 characters, without a word for
    the fan or a giving word, promo, or hedged (``G_NOT``); 2 for strong
    phrasing (``G_STRONG``); 1 for medium (``G_MED``); else 0.
    """
    c = heart.nfkc(caption)
    if (
        len(c) > 60
        or not rl.ADDR_YOU_PLAIN.search(c)
        or not rl.GIFT_GIVE.search(c)
        or rl.PROMO.search(c)
        or rl.G_NOT.search(c)
    ):
        return 0
    if rl.G_STRONG.search(c):
        return 2
    return 1 if rl.G_MED.search(c) else 0


def clip_text(text: str, *, limit: int = 84, lines: int = 4) -> str:
    """Clip ``text`` to whole non-empty lines within ``limit`` chars and ``lines``.

    Lines are stripped and blank ones dropped. Stops before the first line
    that would pass either limit and appends ``…``; a line longer than
    ``limit`` on its own is cut at ``limit`` and gets ``…``.
    """
    out: list[str] = []
    total = 0
    for raw in heart.normalise_newlines(text).split("\n"):
        ln = raw.strip()
        if not ln:
            continue
        if out and (total + len(ln) > limit or len(out) >= lines):
            return "\n".join(out) + "…"
        if len(ln) > limit:
            return "\n".join([*out, ln[:limit] + "…"])
        out.append(ln)
        total += len(ln)
    return "\n".join(out)
