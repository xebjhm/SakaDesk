"""Text primitives (and, below them, the sentence score) of the recap's heart pass.

Rule-based and deterministic: no model, no network, no randomness. The module
works on her message text but never logs it; callers log ids, counts and scores
only. Patterns come from ``recap_lexicon``; ``%%%`` stands for the owner's
nickname.
"""

from __future__ import annotations

import re
import unicodedata
from collections import Counter
from dataclasses import dataclass

from backend.services.memories import recap_lexicon as rl

Span = tuple[int, int]

REJECTED = -99.0
_ASK_TAIL = re.compile(r"[?？][^?？]{0,3}$")

# Private character classes of ``sig_key``.
_KEEP = re.compile(r"[぀-ヿ㐀-鿿A-Za-z0-9%]")
_LONG_VOWEL_RUN = re.compile(r"ー+")
_TRAILING = re.compile(r"[ーっぁぃぅぇぉ]+$")
_DISPLAY_TOKEN = re.compile(r"%%%|.")


def nfkc(s: str) -> str:
    """Return ``s`` in Unicode NFKC form."""
    return unicodedata.normalize("NFKC", s)


def sig_key(s: str) -> str:
    """Return the habit key of ``s``: NFKC, kana/kanji/alnum/% only, ー runs collapsed, trailing ーっぁぃぅぇぉ stripped."""
    k = "".join(_KEEP.findall(nfkc(s)))
    k = _LONG_VOWEL_RUN.sub("ー", k)
    return _TRAILING.sub("", k)


def bigrams(k: str) -> set[str]:
    """The set of two-character substrings of ``k``."""
    return {k[i : i + 2] for i in range(len(k) - 1)}


def similar(a: str, b: str) -> bool:
    """Return True when two sig keys share more than half of their bigrams (Jaccard)."""
    x, y = bigrams(a), bigrams(b)
    return bool(x and y) and len(x & y) / len(x | y) > 0.5


def near_duplicate(a: str, b: str) -> bool:
    """Return True when two raw sentences, minus the nickname, share at least half of the smaller one's bigrams."""
    x = bigrams(sig_key(a).replace("%%%", ""))
    y = bigrams(sig_key(b).replace("%%%", ""))
    return bool(x and y) and len(x & y) / min(len(x), len(y)) >= 0.5


def _token_cols(t: str) -> float:
    if t == "%%%":
        return 4.0
    if t in ("\ufe0f", "\u200d") or 0x1F3FB <= ord(t) <= 0x1F3FF:
        return 0.0
    return 0.55 if ord(t) < 128 else 1.0


def display_cols(s: str) -> float:
    """Return the display width of ``s``: full-width 1.0, ASCII 0.55, the nickname 4.0, emoji modifiers 0.0."""
    return sum(
        _token_cols(t) for t in _DISPLAY_TOKEN.findall(s.replace("％％％", "%%%"))
    )


def sentence_spans(text: str) -> list[tuple[str, list[Span]]]:
    """Split ``text`` into sentences, joining soft-wrapped lines; each carries its spans into ``text``."""
    chunks: list[list[tuple[int, str]]] = []
    buf: list[tuple[int, str]] = []
    pos = 0
    for raw in text.split("\n"):
        line = raw.strip()
        off = pos + (len(raw) - len(raw.lstrip()))
        pos += len(raw) + 1
        if not line:
            if buf:
                chunks.append(buf)
                buf = []
            continue
        buf.append((off, line))
        if rl.CONT_END.search(nfkc(line)) and len(line) <= 28:
            continue  # soft wrap: the sentence goes on
        chunks.append(buf)
        buf = []
    if buf:
        chunks.append(buf)
    out: list[tuple[str, list[Span]]] = []
    for ch in chunks:
        joined = "".join(line for _, line in ch)
        starts: list[tuple[int, int, int]] = []
        acc = 0
        for off, line in ch:
            starts.append((acc, off, len(line)))
            acc += len(line)
        parts: list[Span] = []
        idx = 0
        for part in rl.SPLIT.split(joined):
            if not part:
                continue
            a, b = idx, idx + len(part)
            idx = b
            if parts and not rl.WORDY.search(
                part
            ):  # a trailing emoji run belongs to the sentence before
                parts[-1] = (parts[-1][0], b)
            else:
                parts.append((a, b))
        for a, b in parts:
            seg = joined[a:b]
            a2 = a + (len(seg) - len(seg.lstrip()))
            b2 = b - (len(seg) - len(seg.rstrip()))
            # Never empty: lines are stripped and a part without a word character
            # (whitespace included) is merged into the sentence before it.
            spans: list[Span] = []
            for acc0, off, n in starts:
                lo, hi = max(a2, acc0), min(b2, acc0 + n)
                if lo < hi:
                    spans.append((off + lo - acc0, off + hi - acc0))
            out.append((joined[a2:b2], spans))
    return out


def multiline_quotes(text: str) -> list[Span]:
    """Return the spans of quote blocks in ``text`` that contain a newline."""
    return [
        (m.start(), m.end())
        for m in rl.QUOTE_BLOCK.finditer(text)
        if "\n" in m.group(0)
    ]


def inside_any(spans: list[Span], blocks: list[Span]) -> bool:
    """Return True when every span lies inside some block (False if there are no blocks)."""
    return bool(blocks) and all(
        any(a <= x and y <= b for a, b in blocks) for x, y in spans
    )


def is_qa_like(text: str) -> bool:
    """Return True when ``text`` looks like a Q&A or list message (marks, questions, answers)."""
    lines = [ln for ln in nfkc(text).split("\n") if ln.strip()]
    if len(lines) < 4:
        return False
    marks: Counter[str] = Counter()
    q_end = 0
    for ln in lines:
        m = rl.LEAD_MARK.match(ln)
        if m:
            marks[m.group(1)] += 1
        if ln.rstrip().endswith("?"):
            q_end += 1
    answers = sum(1 for ln in lines if rl.ANSWER.match(ln))
    top = marks.most_common(1)[0][1] if marks else 0
    return (top >= 3 and q_end >= 3) or answers >= 2 or top >= 4


def normalise_newlines(text: str) -> str:
    """Turn ``\\r\\n`` and ``\\r`` into ``\\n``."""
    return text.replace("\r\n", "\n").replace("\r", "\n")


@dataclass(frozen=True)
class Scored:
    """A sentence score with the rule tags that produced it."""

    score: float
    tags: frozenset[str]

    @property
    def rejected(self) -> bool:
        """True when a hard reject (fan line, URL, system line) set the score."""
        return self.score == REJECTED


def _rejected(tag: str) -> Scored:
    return Scored(REJECTED, frozenset({tag}))


def score_sentence(
    sentence: str, *, favorited: bool = False, special: bool = False
) -> Scored:
    """Score how much ``sentence`` speaks to the fan; hard rejects return ``REJECTED``."""
    t = nfkc(sentence)
    n = len(t)
    if rl.FAN_LINE.match(t):
        return _rejected("fanline")
    if rl.URL.search(t):
        return _rejected("url")
    if rl.SYSTEM_LINE in t:
        return _rejected("system")
    tags: set[str] = set()
    bare = rl.QUOTED.sub("", t)  # a title or quoted speech does not address the fan
    you = bool(rl.ADDR_YOU.search(bare))
    allf = bool(rl.ADDR_ALL.search(bare))
    sc = 0.0
    if you:
        sc += 5
        tags.add("you")
    elif allf:
        sc += 1.5
        tags.add("all")
    if rl.NICK.search(bare):
        tags.add("nick")
    if rl.LOVE.search(t) and not rl.THIRD.search(t) and (you or allf or n <= 24):
        sc += 3
        tags.add("love")
    if rl.THANK_REL.search(t):
        sc += 4
        tags.add("thank_rel")
    elif rl.OKAGE.search(t):
        sc += 3
        tags.add("okage")
    elif rl.THANKS.search(t):
        if rl.EVENT.search(t) and not you:
            sc -= 1
            tags.add("event_thanks")
        else:
            sc += 1
            tags.add("thanks")
    presence = len(set(rl.PRESENCE.findall(t)))
    if presence:
        sc += min(presence, 2) * 2
        tags.add("presence")
    if rl.WISH.search(t):
        sc += 2.5
        tags.add("wish")
    if rl.CARE.search(t):
        sc += 1.5
        tags.add("care")
    if rl.VOW.search(t):
        sc += 3
        tags.add("vow")
    if rl.VULN.search(t):
        sc += 1.5
        tags.add("vuln")
    if rl.JOY.search(t) and (you or allf):
        sc += 1.5
        tags.add("joy")
    if rl.PROMO.search(t):
        sc -= 5
        tags.add("promo")
    if rl.CTX_START.match(t):
        sc -= 2
        tags.add("ctx")
    if t.rstrip().endswith("?") or _ASK_TAIL.search(t):
        sc -= 2
        tags.add("ask")
    if n < 8:
        sc -= 6
    elif n > 120:
        sc -= 8
    elif n > 70:
        sc -= 2
    if favorited:
        sc += 4
        tags.add("star")
    if special:
        sc += 1.5
        tags.add("special")
    return Scored(sc, frozenset(tags))
