# Recap 2.0 — R1: text engine, period and payload v7 (backend) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the recap's message-level, count-led selection with the sentence-level "heart score" engine, the honest period (unsubscribed days excluded) and the v7 payload, so the backend serves a complete Recap 2.0 without any face model.

**Architecture:** New pure modules under `backend/services/memories/` (`recap_lexicon`, `heart`, `recap_text`, `recap_period`, `recap_photos`, `recap_slides`), each testable on synthetic input; `recap.py` keeps its public API and cache and composes the new payload from them. Faces (R3), the frontend (R2) and the poster pickers (R4) plug into the interfaces defined here.

**Tech Stack:** Python 3.11, FastAPI, SQLite (`memories_index.db`), structlog, Pillow (already a dependency, image header only), pytest + time-machine.

**Spec:** `docs/superpowers/specs/2026-12-17-recap-2-design.md` (approved 2026-12-17). Section numbers below (§) refer to it. Where this plan and the spec disagree, the spec wins; fix the plan.

## Global Constraints

- `uv` only: `uv run pytest …`, `uv run ruff …`, `uv run python -m mypy backend/`. Never `pip`, never bare `python` / `pytest`.
- **WSL filesystem safety (mandatory):** never run `find /`, or any recursive search or scan (`find`, `grep -r`, `rg`, `fd`, `du`, `ls -R`, `tree`, `**` globs) that starts at `/` or anywhere under `/mnt/c` or another `/mnt/<drive>`. Search only inside this worktree (`/home/xtorker/repos/Project-Saka/SakaDesk-recap2`). Locate a Python package with `uv pip show -f <pkg>`. Read files on `/mnt/c` only by exact known path.
- Work only in this worktree; never `cd` to another checkout; never bare `git stash`.
- **Rule-based only** (§1.2): no model, no network, no randomness. Every rule is a deterministic function with the thresholds of the spec.
- Her text is never logged. Logs carry ids, codes, counts, scores, durations only (structlog, event names `recap.*`). No `print()`.
- All file I/O `encoding="utf-8"`, paths via `pathlib.Path`. Dates are UTC internally; JST only for the recap's calendar rules (`selection.JST`).
- Do **not** edit `backend/services/memories/lexicon.py` or `selection.py` word lists: they feed `INDEX_VERSION` and would force a full re-index. New word lists live in `recap_lexicon.py`.
- Tests: synthetic archives via `backend/tests/memories_archive.py`; CJK and emoji in every text test; `time_machine` for "now". Never paste real message text, the owner's nickname or real member data into the repository (tests, fixtures, comments, commit messages).
- New modules are covered line for line; `uv run ruff check backend`, `uv run ruff format --check backend` and `uv run python -m mypy backend/` are clean before each commit.
- Commits follow `docs/DOC_FORMATS.md` (Conventional Commits, subject ≤ 72 chars, imperative, no trailing period) and end with the line `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`. Commit with `uv run git commit` (bare `git commit` fails: pre-commit is not on PATH).
- Docstrings match the code (zero drift). When a rule in this plan refines the spec, update the spec in the same commit.

## Porting source (local, git-ignored)

The rules were validated on 18 members with two prototype scripts, kept at `.superpowers/recap2-prototype/` in this worktree (ignored by git): `preview_data.py` (the text pass) and `build_preview2.py` (slide rules, photo scores, period). Port **logic**, not structure: the prototype is review tooling (one long function, dicts, zh-TW strings, HTML). Never copy its `NICK` constant, file paths, labels or any data. Line ranges below point into those two files.

## File structure

| File | Responsibility |
|---|---|
| `backend/services/memories/recap_lexicon.py` (new) | Appendix A patterns, topic tables, `fingerprint()` |
| `backend/services/memories/heart.py` (new) | text primitives and `score_sentence` |
| `backend/services/memories/recap_text.py` (new) | one pass over a member-year's texts → `YearText`; text-only decisions (address mode, asks, reminders, gift weight) |
| `backend/services/memories/recap_period.py` (new) | period, not-subscribed days, quiet days |
| `backend/services/memories/subscriptions.py` (modify) | record streak sightings |
| `backend/services/memories/recap_photos.py` (new) | photo model, quality score, hero / cover / month / poster picks (face-ready, face-less in R1) |
| `backend/services/memories/recap_slides.py` (new) | one pure builder per slide, the §5.4 reservations, the poster block |
| `backend/services/memories/recap.py` (rewrite of the slide half) | window, tiers, phase, cache, composition v7, overview, years |
| `backend/services/memories/notify_rules.py`, `notify_content.py`, `notify_scheduler.py`, `selection.py`, `backend/i18n/*/memories_notify.json` (modify) | remove the Christmas-stub notification |
| `backend/tests/test_memories_recap_lexicon.py`, `test_memories_heart.py`, `test_memories_recap_text.py`, `test_memories_recap_period.py`, `test_memories_recap_photos.py`, `test_memories_recap_slides.py` (new) | unit tests |
| `backend/tests/test_memories_recap.py` (rewrite), `test_memories_recap_nfkc.py` (delete) | composition, cache, overview, years, contract fixture v7 |
| `frontend/src/features/memories/recap/__fixtures__/contract/recap_v7.json` (generated) | cross-layer contract for R2 (the old `recap_payloads.json` stays untouched until R2 so the frontend suite stays green) |

Task order: 1 → 2 → 3 → 4 → 5 → 6 form a chain. 7, 8, 9 and 14 are independent of the chain and of each other. 10 → 11 → 12 need 6, 7 and 9. 13 needs 12 and 14. 15 closes the wave.

---

### Task 1: `recap_lexicon.py`

**Files:**
- Create: `backend/services/memories/recap_lexicon.py`
- Test: `backend/tests/test_memories_recap_lexicon.py`

**Interfaces:**
- Produces (all `re.Pattern[str]` unless noted): `CONT_END`, `SPLIT`, `WORDY`, `LEAD_MARK`, `ANSWER`, `FAN_LINE`, `PROMO`, `EVENT`, `QUOTED`, `QUOTE_BLOCK`, `CTX_START`, `URL`, `ADDR_YOU`, `NICK`, `ADDR_ALL`, `LOVE`, `THIRD`, `THANK_REL`, `OKAGE`, `THANKS`, `PRESENCE`, `WISH`, `CARE`, `VOW`, `VULN`, `JOY`, `REFLECT`, `LETTER_PROMO`, `THIRD_HON`, `NAME_FORM`, `PRONOUN`, `REQUEST`, `MATA_ASHITA`, `DISASTER`, `PHRASE_STOP`, `NAME_SUFFIX`, `ONLY_NAME_FILLER`, `GIFT_YOU`, `GIFT_GIVE`, `G_STRONG`, `G_MED`, `G_NOT`; `ASK_TOPICS: dict[str, re.Pattern[str]]` (insertion order = match order `eat, day, doing, sleep, watch, like`); `CARE_TOPICS: dict[str, re.Pattern[str]]`; `CARE_WEIGHTS: dict[str, float]` = `{"umbrella": 3.0, "water": 3.0, "warm": 2.5, "monday": 2.0, "easy": 2.0, "sleep": 1.5, "health": 1.2, "side": 1.0}`; `SYSTEM_LINE = "入室しました"`; `def fingerprint() -> str`.

Sources: spec Appendix A verbatim. Not in the appendix, port from `preview_data.py`: `WORDY` (line 47), `QUOTE_BLOCK` (113), `NICK = %%%` (117), `PHRASE_STOP = r"https?://|ご覧ください|ありがとうございました|よろしくお願い|お知らせ"` (line 275), `NAME_SUFFIX = r"%%%(?:さん|ちゃん|くん)?"`, `ONLY_NAME_FILLER = r"(ねぇ|ねえ|ねー|ねね|ね|おーい|おい|ー|っ|よ|や|な|あ|の)+"` (line 404), `URL = r"https?://|www\."`. `PROMO = re.compile(lexicon.PROMO_WORDS_PATTERN + "|" + PROMO_EXTRA)` (import the pattern string from `lexicon.py`; do not edit that file). Add these seven to Appendix A of the spec in this commit.

`fingerprint()`: SHA-256 over every module-level pattern source and table, sorted by name, joined with `\n`; first 12 hex characters. Computed once at import.

- [ ] **Step 1: Write the failing tests**

```python
"""Recap 2.0 word lists (``recap_lexicon``)."""

from __future__ import annotations

import re

from backend.services.memories import index as mi
from backend.services.memories import lexicon, recap_lexicon as rl


def test_patterns_are_compiled_and_named():
    names = [n for n in dir(rl) if n.isupper()]
    assert len(names) >= 40
    for n in names:
        v = getattr(rl, n)
        assert isinstance(v, (re.Pattern, dict, str)), n


def test_promo_extends_the_index_promo_words():
    assert rl.PROMO.pattern.startswith(lexicon.PROMO_WORDS_PATTERN)
    assert rl.PROMO.search("ブログ更新しました")


def test_spot_checks():
    assert rl.G_STRONG.search("%%%にだけ見せるね")
    assert not rl.G_NOT.search("%%%にだけ見せるね")
    assert rl.G_NOT.search("いつか%%%に見せられるように")
    assert rl.PRONOUN.search("君に会いたい")
    assert not rl.PRONOUN.search("君は0から1になれ")
    assert rl.CARE_TOPICS["umbrella"].search("傘を持っていってね☔")
    assert list(rl.ASK_TOPICS) == ["eat", "day", "doing", "sleep", "watch", "like"]
    assert set(rl.CARE_WEIGHTS) == set(rl.CARE_TOPICS)


def test_fingerprint_is_stable_and_sensitive(monkeypatch):
    a = rl.fingerprint()
    assert re.fullmatch(r"[0-9a-f]{12}", a) and a == rl.fingerprint()
    monkeypatch.setattr(rl, "WISH", re.compile("会いたい"))
    assert rl._compute_fingerprint() != a


def test_index_version_does_not_depend_on_this_module():
    assert "recap_lexicon" not in mi._lexicon_fingerprint.__code__.co_names
```

- [ ] **Step 2: Run** `uv run pytest -q backend/tests/test_memories_recap_lexicon.py` — expect `ModuleNotFoundError: recap_lexicon`.
- [ ] **Step 3: Implement** the module (patterns as module constants, `_compute_fingerprint()` reading `globals()`, `fingerprint()` returning the cached value). Add the seven patterns to the spec's Appendix A.
- [ ] **Step 4: Run** the test file — expect 5 passed. Run `uv run ruff check backend && uv run ruff format --check backend && uv run python -m mypy backend/`.
- [ ] **Step 5: Commit** `feat(memories): add the recap 2.0 word lists`

---

### Task 2: `heart.py` — text primitives

**Files:**
- Create: `backend/services/memories/heart.py`
- Test: `backend/tests/test_memories_heart.py`

**Interfaces:**
- Consumes: `recap_lexicon` patterns.
- Produces:

```python
Span = tuple[int, int]

def nfkc(s: str) -> str
def sig_key(s: str) -> str                 # habit key: NFKC, keep kana/kanji/alnum/%, collapse ー runs, strip trailing ーっぁぃぅぇぉ
def similar(a: str, b: str) -> bool        # on sig keys: bigram Jaccard > 0.5
def near_duplicate(a: str, b: str) -> bool # on raw sentences (§5.4): sig keys with %%% removed; |A∩B| / min(|A|,|B|) >= 0.5 over bigrams; False when either has no bigram
def display_cols(s: str) -> float          # full-width 1.0, ASCII 0.55, "%%%" 4.0, U+FE0F / U+200D / U+1F3FB–1F3FF 0.0 (full-width ％％％ counts as %%%)
def sentence_spans(text: str) -> list[tuple[str, list[Span]]]
def multiline_quotes(text: str) -> list[Span]   # QUOTE_BLOCK matches that contain a newline
def inside_any(spans: list[Span], blocks: list[Span]) -> bool  # every span lies in some block
def is_qa_like(text: str) -> bool
def normalise_newlines(text: str) -> str   # \r\n and \r -> \n
```

Port: `preview_data.py` 27–44 (`nfkc`, `sig_key`, `bigrams`, `similar`), 51–90 (`sentence_spans`), 96–106 (`is_qa_like`), 228–230 (multi-line quote test). `near_duplicate`: `build_preview2.py` 532–539 (`sim_key`, `similar_key`). `display_cols`: `build_preview2.py` 372–379 with the nickname width fixed at 4.0.

- [ ] **Step 1: Write the failing tests** (golden values taken from the prototype):

```python
"""Heart-score text primitives (``heart``)."""

from __future__ import annotations

import pytest

from backend.services.memories import heart


@pytest.mark.parametrize(
    ("raw", "key"),
    [
        ("おはよー！！", "おはよ"),
        ("おはよーーー☀️", "おはよ"),
        ("％％％さん、おやすみっ", "%%%さんおやすみ"),
        ("だいすきぃぃ", "だいすき"),
        ("Good morning 123", "Goodmorning123"),
        ("ありがとう。", "ありがとう"),
    ],
)
def test_sig_key(raw, key):
    assert heart.sig_key(raw) == key


def test_similar_is_bigram_jaccard_over_half():
    k = heart.sig_key
    assert heart.similar(k("いつもありがとう大好きだよ"), k("いつもありがとう大好きだよね"))
    assert not heart.similar(k("おはよう今日も頑張ろう"), k("おやすみまた明日ね"))
    assert not heart.similar("あ", "あ")  # no bigram


def test_near_duplicate_ignores_the_nickname_and_uses_the_smaller_set():
    a = "%%%、風はきみの味方になるよー！"
    b = "風はきみの味方になるよ"
    assert heart.near_duplicate(a, b)
    assert not heart.near_duplicate(a, "今日はレッスンでした")
    assert not heart.near_duplicate("あ", "あ")


def test_display_cols():
    assert heart.display_cols("あい") == 2.0
    assert heart.display_cols("ab") == pytest.approx(1.1)
    assert heart.display_cols("%%%へ") == 5.0
    assert heart.display_cols("％％％") == 4.0
    assert heart.display_cols("☀️") == 1.0  # the variation selector is free


SPANS = [
    ("おはよう！今日も頑張ろうね。", [("おはよう！", [(0, 5)]), ("今日も頑張ろうね。", [(5, 14)])]),
    (
        "今日はね、\nすごく楽しかったから\n%%%にも話したいな",
        [("今日はね、すごく楽しかったから%%%にも話したいな", [(0, 5), (6, 16), (17, 27)])],
    ),
    ("ありがとう🥰🥰\n\nまた明日ね", [("ありがとう🥰🥰", [(0, 7)]), ("また明日ね", [(9, 14)])]),
    (
        "えっと…それでね、うれしかった!!ほんとに",
        [("えっと…", [(0, 4)]), ("それでね、うれしかった!!", [(4, 17)]), ("ほんとに", [(17, 21)])],
    ),
    ("一行目。二行目！三行目？", [("一行目。", [(0, 4)]), ("二行目！", [(4, 8)]), ("三行目？", [(8, 12)])]),
    (
        "「これは\n引用の\n行です」\nって言われたよ",
        [("「これは引用の行です」", [(0, 4), (5, 8), (9, 13)]), ("って言われたよ", [(14, 21)])],
    ),
]


@pytest.mark.parametrize(("text", "expected"), SPANS)
def test_sentence_spans(text, expected):
    assert heart.sentence_spans(text) == expected


def test_spans_index_the_text():
    text = "今日はね、\nすごく楽しかったから\n%%%にも話したいな"
    sentence, spans = heart.sentence_spans(text)[0]
    assert "".join(text[a:b] for a, b in spans) == sentence


def test_multiline_quote_lines_are_detected():
    text = "「これは\n引用の\n行です」\nって言われたよ"
    blocks = heart.multiline_quotes(text)
    first, second = heart.sentence_spans(text)
    assert heart.inside_any(first[1], blocks)
    assert not heart.inside_any(second[1], blocks)
    assert heart.multiline_quotes("「一行だけ」だよ") == []


@pytest.mark.parametrize(
    ("text", "qa"),
    [
        ("✉ 好きな色は？\n→ 青！\n✉ 好きな食べ物は？\n→ いちご", True),
        ("Q 朝ごはんは?\nQ 好きな季節は?\nQ 眠い?\nA 全部ひみつ", True),
        ("今日は楽しかった\nまたね\nおやすみ", False),
        ("・りんご\n・みかん\n・ぶどう\n・もも", True),
        ("1. 起きる?\n2. 寝る?\n3. 食べる?\nどれにする?", False),
    ],
)
def test_is_qa_like(text, qa):
    assert heart.is_qa_like(text) is qa


def test_normalise_newlines():
    assert heart.normalise_newlines("a\r\nb\rc") == "a\nb\nc"
```

- [ ] **Step 2: Run** `uv run pytest -q backend/tests/test_memories_heart.py` — expect failure (module missing).
- [ ] **Step 3: Implement** by porting the ranges above.
- [ ] **Step 4: Run** the test file (all pass), then ruff + mypy.
- [ ] **Step 5: Commit** `feat(memories): add sentence splitting for the recap`

---

### Task 3: `heart.py` — `score_sentence`

**Files:**
- Modify: `backend/services/memories/heart.py`
- Test: `backend/tests/test_memories_heart.py` (append)

**Interfaces:**
- Produces:

```python
REJECTED = -99.0

@dataclass(frozen=True)
class Scored:
    score: float
    tags: frozenset[str]   # you, nick, all, love, thank_rel, okage, thanks, event_thanks, presence, wish, care, vow, vuln, joy, promo, ctx, ask, star, special, fanline, url, system
    @property
    def rejected(self) -> bool: ...   # score == REJECTED

def score_sentence(sentence: str, *, favorited: bool = False, special: bool = False) -> Scored
```

Port `preview_data.py` 137–173 exactly (order of the checks matters: hard rejects first; `you` is tested on the text with `QUOTED` parts removed; `love` needs `not THIRD`; thanks is an if / elif chain). The prototype's tag `★` becomes `star`.

- [ ] **Step 1: Append the failing tests** (golden values from the prototype):

```python
SCORES = [
    ("%%%、いつもそばにいてくれてありがとう", 11.0, {"nick", "presence", "thank_rel", "you"}),
    ("あなたに出会えて本当によかった", 9.0, {"thank_rel", "you"}),
    ("きみのおかげで今日も頑張れたよ", 9.5, {"joy", "okage", "you"}),
    ("みんな大好きだよ", 4.5, {"all", "love"}),
    ("大好きだよ", -3.0, {"love"}),  # love +3, shorter than 8 chars -6
    ("ラーメンが大好きなんだよね", 0.0, set()),  # about a third thing
    ("今日のライブ、来てくれてありがとう！", 4.0, {"thank_rel"}),
    ("ライブありがとうございました", -1.0, {"event_thanks"}),
    ("%%%に会いたいなあ", 7.5, {"nick", "wish", "you"}),
    ("無理しないでね、%%%", 6.5, {"care", "nick", "you"}),
    ("絶対に幸せにするから、これからもずっと一緒にいてね", 9.5, {"presence", "vow", "wish"}),
    ("正直、不安で泣いた夜もあったよ", 1.5, {"vuln"}),
    ("%%%が笑ってくれると嬉しい", 6.5, {"joy", "nick", "you"}),
    ("ブログ更新しました！%%%も読んでね", 0.0, {"nick", "promo", "you"}),
    ("でも、%%%がいるから大丈夫", 3.0, {"ctx", "nick", "you"}),
    ("%%%は今日なに食べた？", 3.0, {"ask", "nick", "you"}),
    ("すき", -6.0, set()),
    ("「きみに会いたい」って曲が好き", 2.5, {"wish"}),  # quoted: not addressed to the fan
    ("君は0から1になれって歌ってきたよ", 0.0, set()),
    ("％％％、おやすみ🌙", 5.0, {"nick", "you"}),  # full-width placeholder
    ("今日は" + "とても楽しくて" * 12 + "、%%%ありがとう", 4.0, {"nick", "thanks", "you"}),  # > 70 chars: -2
]


@pytest.mark.parametrize(("sentence", "score", "tags"), SCORES)
def test_score_sentence(sentence, score, tags):
    got = heart.score_sentence(sentence)
    assert got.score == pytest.approx(score)
    assert got.tags == frozenset(tags)
    assert not got.rejected


@pytest.mark.parametrize(
    ("sentence", "tag"),
    [
        ("✉ 好きな食べ物は？", "fanline"),
        ("詳しくは https://example.jp を見てね", "url"),
        ("%%%さんが入室しました", "system"),
    ],
)
def test_hard_rejects(sentence, tag):
    got = heart.score_sentence(sentence, favorited=True)
    assert got.rejected and got.score == heart.REJECTED and got.tags == frozenset({tag})


def test_favourite_and_special_date_bonuses():
    got = heart.score_sentence("%%%に会いたいなあ", favorited=True, special=True)
    assert got.score == pytest.approx(13.0)
    assert {"star", "special"} <= got.tags


def test_length_penalties():
    long = "%%%、" + "あ" * 130
    assert heart.score_sentence(long).score == pytest.approx(5 - 8)
```

- [ ] **Step 2: Run** the file — the new tests fail with `AttributeError: score_sentence`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the file (all pass), ruff, mypy.
- [ ] **Step 5: Commit** `feat(memories): score her sentences for the recap`

---

### Task 4: `recap_text.py` — the pass: candidates, habits, picks

**Files:**
- Create: `backend/services/memories/recap_text.py`
- Test: `backend/tests/test_memories_recap_text.py`

**Interfaces:**
- Consumes: `heart`, `recap_lexicon`.
- Produces:

```python
Key = tuple[str, int]   # (member_dir, message id)

@dataclass(frozen=True)
class TextMessage:
    key: Key
    jst_date: date
    hour: int
    minute: int
    type: str            # "text", "picture", …
    favorited: bool
    is_qa: bool
    text: str            # her own text, newlines normalised by the caller or not (the pass normalises)

@dataclass(frozen=True)
class Line:              # one sentence of hers
    text: str            # stripped; carries the %%% placeholder
    date: date
    key: Key
    score: float
    tags: frozenset[str]
    sig: str
    favorited: bool      # of its message

@dataclass(frozen=True)
class Phrase:
    text: str            # her most common spelling of the habit
    count: int
    hour: int            # the hour she most often says it
    sig: str

@dataclass
class YearText:
    messages: int = 0                 # messages read (non-empty text)
    qa_skipped: int = 0
    sentences_seen: int = 0
    you_sentences: int = 0
    sig: Counter[str] = field(default_factory=Counter)
    candidates: list[Line] = field(default_factory=list)      # score > 0, in message order
    sentences: list[Line] = field(default_factory=list)       # "the sentence" and its alternatives, <= 8
    phrases: list[Phrase] = field(default_factory=list)       # <= 3, ordered through the day from 05:00
    top_phrase: Phrase | None = None                          # the most said eligible habit
    day_best: dict[date, Line] = field(default_factory=dict)
    month_lines: dict[int, list[Line]] = field(default_factory=dict)   # <= 4 per month
    notes: list[Line] = field(default_factory=list)           # <= 12 short lines to the fan
    # filled by tasks 5 and 6 (declared here so the type is complete):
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

def analyse_year(messages: Sequence[TextMessage], *, special: Set[date] = frozenset()) -> YearText
```

`Letter` and `OnlyName` are defined in tasks 5 and 6; in this task declare them as the dataclasses given there (fields only) so the module type-checks.

Rules (spec §5.1–§5.3; port `preview_data.py` 207–234 for the loop, 268–292 phrases, 294–301 the sentence, 311–315 notes, 366–369 day best, 473–486 month lines):
- Skip a message whose text is empty after stripping. Skip it whole (count `qa_skipped`) when `is_qa` or `heart.is_qa_like(text)`.
- For each sentence of `heart.sentence_spans`: drop it when all its spans lie inside a multi-line quote; score it with the message's `favorited` and `special = jst_date in special`; count `sig[sig_key]`, remember each raw spelling and the hour per key; a rejected sentence goes no further; `you_sentences += 1` when tagged `you`; keep a `Line` when `score > 0`.
- `notes` source: `score >= 5`, tagged `you`, not `ask`, key length 8–30; final list sorted by score, one per key, `sig < 3`, 12 at most.
- Phrases: walk the 80 most common keys while count ≥ 5; keep keys of length 3–22 whose most common spelling does not start with `#` / `＃`, that hold ≥ 3 kana / kanji once `NAME_SUFFIX` is removed, and match neither `PROMO` nor `PHRASE_STOP`; stop at 14 eligible. `top_phrase` = the first eligible. Pick: among those with count ≥ 40 % of the first, the first of each time-of-day bucket (05–11, 12–17, 18–21, night) that is not a prefix variant (nickname removed) of an earlier pick; then fill to three with the most said that are not variants; keep the three most said and order them by `(hour - 5) % 24`.
- `sentences`: candidates sorted by `(-score, "nick" not in tags, -len(text))`; skip `sig >= 3`, repeated keys, keys outside 10–64, and keys `heart.similar` to one already taken; 8 at most.
- `day_best`: candidates by descending score; first per date with `sig < 3`, key length 6–34 and score ≥ 4.
- `month_lines`: candidates with `sig < 3` and key length 8–34; rank score `+1.5` if `you`, `+1` if `nick`; per month sort by `(-rank, date)`, skip keys similar to one taken, 4 at most. The `Line.score` stored is the rank score.

- [ ] **Step 1: Write the failing tests.** Use this builder and cases (extend with the listed edge cases):

```python
"""The recap text pass (``recap_text``)."""

from __future__ import annotations

from datetime import date

from backend.services.memories import recap_text as rt

ROOM = "34 空野 ひかり/58 空野 ひかり"


def tm(i, day, text, *, hour=21, minute=0, fav=False, qa=False, type_="text"):
    return rt.TextMessage(
        key=(ROOM, i), jst_date=date.fromisoformat(day), hour=hour, minute=minute,
        type=type_, favorited=fav, is_qa=qa, text=text,
    )


def habit(start, n, text, *, hour, month=3):
    return [tm(start + k, f"2026-{month:02d}-{1 + k:02d}", text, hour=hour) for k in range(n)]


def test_candidates_and_the_sentence():
    msgs = [
        tm(1, "2026-02-01", "%%%、いつもそばにいてくれてありがとう🌸"),
        tm(2, "2026-02-02", "みんな大好きだよ"),
        tm(3, "2026-02-03", "今日はレッスンでした"),
        tm(4, "2026-02-04", "ブログ更新しました！%%%も読んでね"),
    ]
    yt = rt.analyse_year(msgs)
    assert [c.key[1] for c in yt.candidates] == [1, 2]
    assert yt.sentences[0].key == (ROOM, 1) and yt.sentences[0].score == 11.0
    assert yt.you_sentences == 2 and yt.messages == 4


def test_a_habit_is_never_the_sentence_but_becomes_a_phrase():
    line = "%%%、今日もそばにいてくれてありがとう"
    msgs = habit(10, 6, line, hour=23) + [tm(1, "2026-02-01", "あなたに出会えて本当によかった")]
    yt = rt.analyse_year(msgs)
    assert [s.key[1] for s in yt.sentences] == [1]
    assert yt.top_phrase is not None and yt.top_phrase.count == 6 and yt.top_phrase.hour == 23


def test_phrases_one_per_time_of_day_ordered_through_the_day():
    msgs = (
        habit(100, 10, "おはよう今日もがんばろうね☀️", hour=7)
        + habit(200, 8, "おやすみまた明日ね", hour=23, month=4)
        # said in the evening, but only a longer spelling of the night one: a variant
        + habit(300, 6, "おやすみまた明日ねえ%%%", hour=19, month=5)
        + habit(400, 5, "お昼ちゃんと食べてね🍙", hour=12, month=6)
    )
    yt = rt.analyse_year(msgs)
    assert [p.hour for p in yt.phrases] == [7, 12, 23]
    assert [p.count for p in yt.phrases] == [10, 5, 8]
    assert yt.top_phrase is not None and yt.top_phrase.count == 10


def test_qa_posts_and_quoted_lines_are_ignored():
    qa = "✉ 好きな色は？\n→ %%%の好きな色！\n✉ 好きな食べ物は？\n→ いちご"
    quote = "「%%%に\n会いたい\nって思ってる」\nって歌詞がすきなんだ"
    yt = rt.analyse_year([tm(1, "2026-02-01", qa), tm(2, "2026-02-02", quote), tm(3, "2026-02-03", "x", qa=True)])
    assert yt.qa_skipped == 2
    assert all(c.key[1] != 2 or "会いたい" not in c.text for c in yt.candidates)


def test_special_dates_and_favourites_raise_the_score():
    base = rt.analyse_year([tm(1, "2026-03-10", "%%%に会いたいなあ")]).candidates[0].score
    both = rt.analyse_year(
        [tm(1, "2026-03-10", "%%%に会いたいなあ", fav=True)], special={date(2026, 3, 10)}
    ).candidates[0]
    assert both.score == base + 5.5 and both.favorited


def test_day_best_and_month_lines():
    msgs = [
        tm(1, "2026-02-01", "%%%に会いたいなあ"),
        tm(2, "2026-02-01", "%%%、いつもそばにいてくれてありがとう"),
        tm(3, "2026-02-20", "みんな大好きだよ、ほんとに"),
        tm(4, "2026-03-05", "無理しないでね、%%%"),
    ]
    yt = rt.analyse_year(msgs)
    assert yt.day_best[date(2026, 2, 1)].key[1] == 2
    assert [l.key[1] for l in yt.month_lines[2]] == [2, 1, 3]
    assert yt.month_lines[2][0].score == 11.0 + 1.5 + 1  # you and nickname bonuses
    assert [l.key[1] for l in yt.month_lines[3]] == [4]
```

Also cover: the 8-sentence cap and the similarity dedupe (two near-identical lines → one), key-length bounds of `sentences` (a 9-character key is skipped), `notes` (excludes questions and habits, cap 12), an empty input (`YearText()` defaults, no exception), `\r\n` input.

- [ ] **Step 2: Run** `uv run pytest -q backend/tests/test_memories_recap_text.py` — fails (module missing).
- [ ] **Step 3: Implement** `analyse_year` as one loop plus small private finishers (`_phrases`, `_sentences`, `_day_best`, `_month_lines`, `_notes`); keep per-key raw spellings and hours in local dicts, not on `YearText`.
- [ ] **Step 4: Run** the file, ruff, mypy; check `uv run pytest -q backend/tests/test_memories_recap_text.py --cov=backend.services.memories.recap_text --cov-report=term-missing` shows no missed line in the code written so far.
- [ ] **Step 5: Commit** `feat(memories): pick her sentences and habits for the recap`

---

### Task 5: `recap_text.py` — the letter

**Files:**
- Modify: `backend/services/memories/recap_text.py`
- Test: `backend/tests/test_memories_recap_text.py` (append)

**Interfaces:**
- Produces:

```python
@dataclass(frozen=True)
class Letter:
    key: Key
    date: date
    chars: int
    text: str                              # newline-normalised full text
    highlights: tuple[tuple[int, int], ...]   # spans into ``text``
    favorited: bool
    heart: float
    score: float

LETTER_MIN_CHARS = 150
LETTER_MIN_HEART = 8.0

def shorten_letter(text: str, highlights: Sequence[tuple[int, int]], *, limit: int) -> tuple[str, tuple[tuple[int, int], ...]]
```

Rules (spec §7.9; port `preview_data.py` 235–266 and 316–321, and `build_preview2.py` 955–975 for the shortening):
- Candidate: `type == "text"`, `len(nfkc(text)) >= 150`, not Q&A, fewer than two lines matching `LEAD_MARK`.
- Per sentence the base score is `score_sentence(s)` without bonuses; `heart` = sum of the five best `max(base, 0)`.
- `score = heart + 1.5·min(you_in, 4) + 1.5·min(vuln, 3) + min(reflect, 6) + min(chars, 600)/150 − 2·list_lines − 1.5·promo − min(event, 4) − 1.5·min(third, 4) + (4 if favourited)`, where `you_in` = sentences with base > 0 that address the fan outside quotes, `vuln` / `event` = distinct matches of `VULN` / `EVENT` in the NFKC text, `reflect` = matches of `REFLECT`, `promo` = distinct `PROMO` matches + distinct `LETTER_PROMO` matches, `third` = matches of `THIRD_HON`.
- `YearText.letter` = the best-scored candidate when its `heart >= 8`, else `None`.
- Highlights: the spans of up to two sentences with base ≥ 7 and ≤ 90 chars; else one with base ≥ 5; else one with base ≥ 3.
- `shorten_letter`: when `heart.display_cols(text) > limit`, replace whole paragraphs (blank-line separated) that hold no highlight with `（中略）`, longest first, never the first or the last paragraph, merging neighbouring `（中略）`; return the new text and the highlight spans re-based onto it. Text within the limit is returned unchanged.

- [ ] **Step 1: Append failing tests:** a 200+ char heartfelt message addressed to the fan becomes the letter with two highlights whose spans reproduce the sentences (`text[a:b]`); a longer event report (many `ライブ`, `さん`, list lines) loses to it; a 200-char message with `heart < 8` yields `letter is None`; a message with two `・` lines is not a candidate; a Q&A post is not a candidate; the favourite bonus breaks a tie; `shorten_letter` drops the longest highlight-free middle paragraph, keeps first and last, and the returned spans still cover the highlighted sentences; a text within the limit is unchanged.
- [ ] **Step 2: Run** — the new tests fail.
- [ ] **Step 3: Implement** inside the Task 4 loop (reuse the per-sentence base scores computed there; do not split the text twice).
- [ ] **Step 4: Run** the file with coverage (no missed line), ruff, mypy.
- [ ] **Step 5: Commit** `feat(memories): find her most heartfelt letter of the year`

---

### Task 6: `recap_text.py` — how she addresses the fan, asks, reminders, gifts

**Files:**
- Modify: `backend/services/memories/recap_text.py`
- Test: `backend/tests/test_memories_recap_text.py` (append)

**Interfaces:**
- Produces:

```python
@dataclass(frozen=True)
class OnlyName:
    key: Key
    date: date
    hour: int
    minute: int
    text: str            # stripped, at most 24 characters

@dataclass(frozen=True)
class Address:
    mode: Literal["nickname", "pronoun", "two", "shift"]
    forms: tuple[str, ...]       # nickname: her most common name form (e.g. "ねぇ%%%さん"); pronoun: 1 form; two / shift: 2 forms (shift: early, late)
    shift_month: int | None      # first month of the late form
    counts: tuple[int, ...]      # occurrences of each form, same order

@dataclass(frozen=True)
class Reminder:
    topic: str
    count: int
    line: Line

def pronoun_shift(months: Mapping[str, Mapping[int, int]], a: str, b: str) -> tuple[str, str, int] | None
def address_mode(yt: YearText, *, nickname_messages: int) -> Address | None
def ask_summary(yt: YearText) -> tuple[int, list[tuple[str, int]]] | None   # (total asks, topics with n >= 3 by count desc)
def reminders(yt: YearText) -> list[Reminder]                             # ranked, at most 4; [] when fewer than 3 topics qualify
def gift_weight(caption: str) -> int                                      # 0 (not a gift caption), 1 or 2
def clip_text(text: str, *, limit: int = 84, lines: int = 4) -> str
```

Rules (spec §7.5–§7.7; port `preview_data.py` 379–431 for the loop and `build_preview2.py` 514–530 `gift_weight`, 803–823 forms and shift, 843–850 asks, 893–900 reminders, `preview_data.py` 345–353 `clip`):
- Second loop over the same messages (inside `analyse_year`, after the Q&A decision is known but **before** skipping Q&A posts for the name / pronoun counts, exactly as the prototype does):
  - Pronouns: on NFKC text with `QUOTED` removed, every `PRONOUN` match, `君` counted as `きみ`; `pronoun_months[form][month] += 1` once per message per form.
  - Name forms: when the text holds `%%%`, each `NAME_FORM` match counts `prefix + "%%%" + suffix`.
  - Only-name: the message's `sig_key` with `%%%(さん|ちゃん|くん|たん)?` and then `ONLY_NAME_FILLER` removed is empty → `OnlyName` (text = first 24 chars of the stripped raw text).
  - `mata_ashita_days`: distinct dates whose text matches `MATA_ASHITA`.
  - For non-Q&A messages, per non-rejected sentence scored without bonuses: tagged `you` and `ask` → `ask_total += 1`, first matching `ASK_TOPICS` topic gets the count and (key length 6–26, at most 40 per topic) the example. Not `PROMO`: for each `CARE_TOPICS` topic matching, when tagged `you` or `REQUEST` matches → `care_counts[topic] += 1`; example kept when tagged `you` and key length 8–34.
- `pronoun_shift(months, a, b)`: cut months = every month in which either form occurs, sorted, without the first. For each cut and each ordering (early, late) of `(a, b)` then `(b, a)`: `e_before`, `l_before` = messages using the early / late form before the cut, `e_after`, `l_after` = from the cut on; valid when `e_before >= 8 and l_after >= 8 and e_before >= 1.5 * l_before and l_after >= 3 * e_after`; separation = `e_before / (e_before + l_before) + l_after / (l_after + e_after)`; return the valid `(early, late, cut)` with the largest separation (the first found on ties); `None` when none is valid.
- `address_mode`: `nickname` when `nickname_messages >= 30 or (nickname_messages >= 5 and nickname_messages >= 0.6 * yt.you_sentences)` → forms = the most common name form (`"%%%"` when none was counted). Else with no pronoun → `None`. Else take the two most common pronouns: when the second is used ≥ 30 % as often as the first → `two`, or `shift` when `pronoun_shift` finds one for the pair; otherwise `pronoun`. (A shift is looked for only between two forms that are both shown.)
- `ask_summary`: `None` unless `ask_total >= 10` and some topic has ≥ 3.
- `reminders`: topics with count ≥ 3, ranked by `count * CARE_WEIGHTS[topic]` descending (ties: higher count, then the order of `CARE_TOPICS`); each with its best example (highest score, key not similar to one already used); topics without an example are skipped; fewer than three left → `[]`; four at most.
- `gift_weight`: NFKC caption; `0` when longer than 60 chars, or `GIFT_YOU` or `GIFT_GIVE` is missing, or `PROMO` matches, or `G_NOT` matches; `2` when `G_STRONG` matches; `1` when `G_MED` matches; else `0`.
- `clip_text`: port the prototype's `clip` (whole lines up to the limits, then `…`).

- [ ] **Step 1: Append failing tests:**
  - `pronoun_shift({"きみ": {1: 6, 2: 9, 3: 10, 5: 3, 8: 4}, "あなた": {2: 3, 4: 5, 5: 12, 6: 10, 9: 20}}, "あなた", "きみ") == ("きみ", "あなた", 4)` (cut 4: 25 : 3 before, 47 : 7 after, separation 1.763; cut 5 is valid too at 1.615; cuts 3 and 6 fail the ratios); a steady 50 / 50 pair → `None`; a pair with fewer than 8 on one side → `None`.
  - `address_mode`: 40 nickname messages → `nickname` with the form `%%%さん` when she writes it that way most; 3 nickname messages and 30 `あなた` → `pronoun`; `あなた` 30 / `きみ` 12 without a shift → `two`; the shift fixture → `shift` with `shift_month`; no nickname and no pronoun → `None`.
  - quoted pronouns are not counted (`「きみに会いたい」って曲`); `君は0から1になれ` is not counted.
  - only-name: `"ねぇねぇ%%%〜"` counts, `"%%%おはよう"` does not.
  - asks: 12 questions to the fan over three topics → `ask_summary` returns `(12, [...])` ordered by count; 9 questions → `None`; a question inside a Q&A post is not counted.
  - reminders: umbrella ×3, sleep ×5, water ×3 → order umbrella, water (9.0 each; the tie falls to the order of `CARE_TOPICS`), then sleep (7.5); two topics only → `[]`; a promo sentence with `傘` is not counted; a reminder phrased as a request without naming the fan counts but cannot be the example.
  - `gift_weight`: `"%%%にだけ見せるね"` → 2; `"%%%に送るね"` → 1; `"いつか%%%に見せられるように"` → 0; a 70-char caption → 0; `"みんなに見せるね"` → 0; a promo caption → 0.
  - `clip_text`: three short lines stay; a fifth line is cut with `…`; one 100-char line is cut at 84 + `…`.
- [ ] **Step 2: Run** — fail.
- [ ] **Step 3: Implement.** Define the tie-breaks stated above explicitly in the code and docstrings.
- [ ] **Step 4: Run** the file with coverage (no missed line in the module), ruff, mypy.
- [ ] **Step 5: Commit** `feat(memories): read how she addresses and looks after the fan`

---

### Task 7: `recap_period.py`

**Files:**
- Create: `backend/services/memories/recap_period.py`
- Test: `backend/tests/test_memories_recap_period.py`

**Interfaces:**
- Consumes: nothing from tasks 1–6 (plain data in).
- Produces:

```python
ENDED_AFTER_DAYS = 21
LEADING_GAP_DAYS = 21
INFER_MIN_RUN = 7
INFER_P = 0.01

@dataclass(frozen=True)
class Streak:            # one sighting range of a streak start (subscriptions.json "streaks")
    start: date
    seen_from: date
    seen_to: date

@dataclass(frozen=True)
class Period:
    start: date
    end: date
    ended: bool
    off: frozenset[date]            # not subscribed
    off_by_rule: dict[str, int]     # {"recorded": n, "evidence": n, "inferred": n} (days)
    days_subscribed: int
    days_with_messages: int
    messages: int

def build_period(
    year: int,
    today: date,                      # JST date of "now"
    message_days: Mapping[date, int], # non-promo messages per JST date, any year (only this year's are used)
    *,
    subscription_start: date | None,
    streaks: Sequence[Streak] = (),
    known_starts: Sequence[date] = (),   # streak starts known without sighting ranges (e.g. earliest_start)
) -> Period | None                      # None when the year has no message up to ``today``

def missing_days(period: Period, message_days: Mapping[date, int]) -> list[date]   # message-less, subscribed days inside the period
def collective_quiet_days(per_member: Mapping[str, Set[date]], eligible: int) -> set[date]
```

Rules (spec §4; port `build_preview2.py` 553–568 for the inference):
- Only dates in `[Jan 1, min(today, Dec 31)]` of `year` count. `end` = the last such date with a message. `start = max(Jan 1, subscription_start)` (Jan 1 when unknown or later than `end`); with `first` = the first date with a message: `first < start` or `(first - start).days > 21` → `start = first`. `ended = (today - end).days > 21`.
- Runs = maximal runs of message-less dates inside `[start, end]`.
- **recorded:** for consecutive streaks (sorted by `start`) `a`, `b`: the dates in `(a.seen_to, b.start)` that are message-less.
- **evidence:** for every start `s` in `streaks` ∪ `known_starts` with `start < s <= end`: when at least one message exists before `s` inside the period, the whole message-less run that ends on `s - 1 day` (if `s - 1` is message-less).
- **inferred:** with long runs = runs of length ≥ 7 not already fully off, `n = span days − days in all runs of length ≥ 7`, `r = days_with_messages / max(n, 1)`: a long run of length `L` is off when `n * r * (1 - r) ** L < 0.01`.
- A date counts once; `off_by_rule` attributes it to the first rule that claimed it, in the order recorded, evidence, inferred. `days_subscribed = span − len(off)`.
- `missing_days`: message-less dates of the period that are not `off`.
- `collective_quiet_days`: dates present for at least `min(3, eligible)` members; empty when `eligible < 1`.

- [ ] **Step 1: Write failing tests** (dates built with a helper `days(start, end, skip=...)` → `{date: 1}`):
  - full year, daily poster, today Dec 10 → start Jan 1, end = last message, `ended False`, no off days.
  - `subscription_start` Mar 1, first message Mar 1 → start Mar 1; first message Mar 30 (gap > 21) → start Mar 30; first message Feb 20 with `subscription_start` Mar 1 → start Feb 20; `subscription_start` in a later year → Jan 1 rule falls to first message when the gap > 21.
  - last message Nov 1, today Dec 10 → `ended True`; last message Dec 1 → `False`.
  - recorded: streaks `[S(Jan 1, seen Jan 5..Aug 14), S(Aug 29, seen Aug 29..Dec 1)]`, no messages Aug 15–28 → those 14 days off, `off_by_rule["recorded"] == 14`.
  - evidence: no streaks, `known_starts=[Aug 29]`, messages before Aug 15 and from Aug 29 → Aug 15–28 off by evidence; with no message before Aug 29 → not applied (that is the period start case).
  - inferred: daily poster with one 10-day hole → off; a sparse poster (a message every 4 days, 9-day hole) → not off; a 6-day hole → never off.
  - rule order: a hole covered by both recorded and inferred is counted under `recorded` once.
  - `missing_days` excludes off days; `days_subscribed` arithmetic.
  - `collective_quiet_days({"a": {d}, "b": {d}, "c": {d, e}}, 5) == {d}`; with `eligible=2` two members suffice; `eligible=0` → empty.
  - no message in the year → `None`; messages only after `today` → `None`.
- [ ] **Step 2: Run** `uv run pytest -q backend/tests/test_memories_recap_period.py` — fails.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** with coverage (no missed line), ruff, mypy.
- [ ] **Step 5: Commit** `feat(memories): tell unsubscribed days from her silence`

---

### Task 8: `subscriptions.py` — record streak sightings

**Files:**
- Modify: `backend/services/memories/subscriptions.py`
- Modify: `backend/tests/memories_archive.py` (`write_side_inputs` gains `streaks: dict[str, list[dict[str, str]]] | None`)
- Test: `backend/tests/test_memories_subscriptions.py` (append)

**Interfaces:**
- Produces:

```python
def load_streaks(service_data_dir: Path) -> dict[str, list[dict[str, str]]]
# {group_id: [{"start": "YYYY-MM-DD", "seen_from": "YYYY-MM-DD", "seen_to": "YYYY-MM-DD"}, ...]} sorted by start; malformed entries dropped
```

File shape after this task: `{"groups": {"<gid>": {"earliest_start": "…", "last_checked": "…", "streaks": [{"start", "seen_from", "seen_to"}]}}}`.

Rules (spec §4.1): in `archive_subscription_starts`, when the API answers with a parsable `current_start_at_date`: if the group's last streak entry has the same `start`, set its `seen_to = today`; otherwise append `{start, seen_from: today, seen_to: today}`. `mark()` must **carry the existing `streaks` list over** on every path (failure, missing answer, success) — today it rebuilds the entry and would drop it. `earliest_start` behaviour and every existing log event are unchanged; add `streaks_added` to the final `subscription_starts_archived` event. Update the module docstring.

- [ ] **Step 1: Append failing tests** (follow the existing tests' fake client in this file): first sighting creates one entry; a second day with the same start extends `seen_to` only; a new start appends a second entry and leaves `earliest_start` at the minimum; a per-group failure and a missing answer keep the list; a file written by 0.4.x (no `streaks`) is read as `{}` and upgraded on the next sighting; `load_streaks` drops entries with bad dates and sorts by start; `load_subscription_starts` is unaffected.
- [ ] **Step 2: Run** `uv run pytest -q backend/tests/test_memories_subscriptions.py` — new tests fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the file, then `uv run pytest -q backend/tests/test_memories_index.py backend/tests/test_sync_memories_refresh.py` (readers of the file), ruff, mypy.
- [ ] **Step 5: Commit** `feat(memories): record each subscription streak the app sees`

---

### Task 9: `recap_photos.py` — photo model and picks (face-ready)

**Files:**
- Create: `backend/services/memories/recap_photos.py`
- Test: `backend/tests/test_memories_recap_photos.py`

**Interfaces:**
- Produces:

```python
Key = tuple[str, int]
Box = tuple[float, float, float, float]      # x, y, w, h in image pixels

@dataclass(frozen=True)
class FaceInfo:                # filled by R3; R1 always passes faces=None
    count: int                 # counted faces
    main_box: Box              # the largest counted face
    main_score: float
    main_inside: bool          # fully inside the frame
    her: float | None          # similarity of her face, None when identity is unknown
    her_box: Box | None

@dataclass(frozen=True)
class Photo:
    key: Key
    date: date
    ts: datetime
    media_file: str
    favorited: bool
    photo_score: int
    w: int | None
    h: int | None
    faces: FaceInfo | None = None

HER = 0.30
HER_SURE = 0.45
POOL_MIN_HER = 6

def image_size(path: Path) -> tuple[int, int] | None           # Pillow header read; None on any error (logged by code, never the path)
def quality(p: Photo) -> float                                 # q of spec §6.3
def base_score(p: Photo) -> float                              # base of spec §6.3
def pick_pool(photos: Sequence[Photo]) -> list[Photo]          # the "her" photos when >= 6 exist, else all
def nearness(p: Photo, day: date | None) -> float              # same day 3, <= 3 days 2, <= 10 days 1, else 0
def pick_hero(photos: Sequence[Photo], sentence_day: date | None, *, text_overlap: Callable[[Photo], float] | None = None) -> Photo | None
def pick_cover(photos: Sequence[Photo], hero: Photo | None) -> Photo | None
def month_best(photos: Sequence[Photo]) -> dict[int, Photo]
def poster_photos(photos: Sequence[Photo], hero: Photo | None, sentence_day: date | None, *, limit: int = 12) -> list[Photo]
def face_pool(photos: Sequence[Photo]) -> list[Photo]          # §6.5 pool: every ★, per month 10 best by photo_score + 20 spread evenly
```

Rules (spec §6.3 and §6.5; port `build_preview2.py` 420–468 `load_photos` / `base`, 582–600 `near`, `pick_hero`, `pick_cover`, and `preview_data.py` 322–334 for the pool):
- `quality` with faces: the formula of §6.3 (`r` = main face area / image area). Without faces (`faces is None` or `count == 0`): `min(photo_score, 400) / 400`.
- `base_score = quality + identity + favourite`: identity `0` when there is no face or `her is None`; `+3` at `her >= 0.45`; `0` at `>= 0.30`; `−9` below. Favourite: `+20` when ★ and a face and (`her is None` or `her >= 0.30`); otherwise `+3` when ★.
- `pick_hero`: max over `pick_pool` of `base + (1.5 − 10·text_overlap(p) if landscape else 0) + nearness`; `text_overlap` defaults to `0`; landscape = `w > h` (unknown size is not landscape). Ties: newer `ts`, then higher id.
- `pick_cover`: max over the pool minus the hero of `base + 1.5 (portrait, h > w) + 1 (exactly one counted face) − 2 (same date as the hero)`.
- `month_best`: per month the best `base`; "her" photos first, any photo when a month has none.
- `poster_photos`: the hero first, then by `base + nearness` descending, one per date, `limit` in all.
- `face_pool`: de-duplicated by key, ordered by `ts`.

- [ ] **Step 1: Write failing tests** with a `photo(i, day, *, fav=False, score=100, w=1200, h=800, faces=None)` helper: face-less quality (`photo_score` 200 → 0.5; 900 → 1.0); the favourite bonuses (+3 without a face, +20 with a face that is hers or unknown, +3 with a face that is not hers); identity bonus / penalty at 0.45 / 0.30 / 0.29; each row of the size and count tables of §6.3 with a `FaceInfo` (one face at 10 % → +3; three faces → −2; face cut by the frame → −2; short side 400 px → −3); `pick_pool` switches at six "her" photos; `pick_hero` prefers the photo taken on the sentence's day and a landscape one, and subtracts the overlap; `pick_cover` avoids the hero and the hero's day and prefers portrait; `month_best` falls back to a non-her photo for a month without one; `poster_photos` is hero-first, one per date, capped; `face_pool` keeps every ★ and at most 30 per month (10 best + 20 spread); `image_size` on a real 3×2 PNG written with Pillow in `tmp_path`, on a missing file and on a text file (both `None`); empty inputs return `None` / `{}` / `[]`.
- [ ] **Step 2: Run** `uv run pytest -q backend/tests/test_memories_recap_photos.py` — fails.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** with coverage (no missed line), ruff, mypy.
- [ ] **Step 5: Commit** `feat(memories): score and pick the recap's photos`

---

### Task 10: `recap_slides.py` — inputs, cover, first words, her day, year map

**Files:**
- Create: `backend/services/memories/recap_slides.py`
- Test: `backend/tests/test_memories_recap_slides.py`

**Interfaces:**
- Consumes: `recap_text` (`YearText`, `Line`, `clip_text`, …), `recap_period.Period`, `recap_photos`, `facts.Fact`, `people.media_url_of`, `people.iso_utc`.
- Produces:

```python
Item = tuple[str, Fact]        # (member_dir, fact), as in recap.py

@dataclass(frozen=True)
class SlideInputs:
    service: str
    year: int
    period: Period
    items: tuple[Item, ...]            # her non-promo, non-welcome facts inside the period, by (ts, id)
    texts: Callable[[str, int], str]   # (member_dir, message id) -> her text ("" when none)
    year_text: YearText
    photos: tuple[Photo, ...]          # every non-promo picture of the period with a media file
    paths: Mapping[str, str]           # member_dir -> chat path (payload "member_path")
    birthday: date | None              # her birthday in ``year`` (None when unknown)
    quiet_days: frozenset[date]        # collective quiet days of the service
    nickname_messages: int

class Reserved:                         # §5.4: one line, one place
    def taken(self, text: str) -> bool  # near duplicate of a reserved line
    def take(self, text: str) -> None

def photo_json(inp: SlideInputs, p: Photo) -> dict       # the "Photo" object of spec §9
def line_json(inp: SlideInputs, line: Line) -> dict      # the "Sentence" object of spec §9
def slide_cover(inp: SlideInputs, cover: Photo | None, months: Mapping[int, Photo]) -> dict
def slide_first_words(inp: SlideInputs) -> dict | None
def slide_her_day(inp: SlideInputs) -> dict
def slide_year_map(inp: SlideInputs, letter_day: date | None) -> dict
```

Every builder returns the slide's `data` dict exactly as spec §9 lists it, or `None` when its show condition (§7 table) fails; a skipped slide logs `recap.slide_skipped` with `slide` and `reason` (a short code); every pick logs `recap.select` with `slide`, `rule`, `score`, `message_id`.

Rules (spec §7.1–§7.3; port `build_preview2.py` 672–790 and `preview_data.py` 354–377):
- `photo_json`: `{message_id, member_path, media_url, date (ISO), w, h, face, is_her, favorited}`; `face` = `{x, y, w, h}` of `faces.her_box` (else the main box) or `null`; `is_her` = `None` when there is no face info or identity is unknown, else `her >= 0.30`. `w` / `h` may be `null` (unreadable file) — state this in spec §9.
- `cover`: `{photo, video: None, film: [{month, photo}]}` (film in month order; video arrives in R3).
- `first_words`: the first item with `type == "text"` and non-blank text → `{text: clip_text(text), date, time: "H:MM", new_year: date.month == 1 and date.day <= 3}`; `None` when there is none.
- `her_day`: `hours` (24 counts of the items' JST hour), `peak_hour` (highest count, earliest on ties), `first_median_min` / `last_median_min` (median over days of the first / last minute of the day, a message before 05:00 counting as the previous day + 1440 — exactly the prototype's per-day list), `ohayo_days`, `oyasumi_days` (distinct dates with that greeting bit), `mata_ashita_days`, `phrases` (`{text, count, hour}` from `year_text.phrases`).
- `year_map`: `month_from` = period start month; `month_to` = `end.month` when ended else 12; `counts` = `{ISO date: n}`; `quartiles` = the three cut points of the daily counts (days with messages); `off` = sorted ISO dates; `star_days` = dates holding a ★ item; `pins` per §7.3 — collected in the stated order, each date pinned once, then sorted by date, five at most. Pin kinds and fields: `top_day` (`n`, `quote` = that day's `day_best` text or `None`), `birthday` (`quote`), `letter`, `latest` (the item with the latest clock time in 00:30–04:59 that has text; `time`, `quote` = `clip_text(text, limit=40, lines=2)`), `quiet` (first date of `inp.quiet_days` inside the period), `thousandth` (date of the 1,000th item, only when there are ≥ 1,000), `first` (the period's first item).

- [ ] **Step 1: Write failing tests** using a small synthetic `SlideInputs` factory (`facts` built with `Fact(...)` directly; texts from a dict): each builder's happy path asserts the full `data` dict; `first_words` skips a leading picture and returns `None` for a media-only room; `new_year` true on Jan 2 and false on Jan 4; `her_day` medians with a 02:00 message counted on the previous day; `peak_hour` tie; `year_map` quartiles, off days, the pin order and cap (seven candidates → five kept, sorted by date), no `thousandth` below 1,000 messages, `first` only when fewer than three pins, `month_to` for an ended period; `photo_json` with and without size and face info; `Reserved` (a near duplicate is taken, a different line is not).
- [ ] **Step 2: Run** `uv run pytest -q backend/tests/test_memories_recap_slides.py` — fails.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** with coverage (no missed line so far), ruff, mypy.
- [ ] **Step 5: Commit** `feat(memories): build the opening slides of the recap`

---

### Task 11: `recap_slides.py` — months, you, reminders, photos for you

**Files:**
- Modify: `backend/services/memories/recap_slides.py`
- Test: `backend/tests/test_memories_recap_slides.py` (append)

**Interfaces:**
- Produces:

```python
def slide_months(inp: SlideInputs, months: Mapping[int, Photo], reserved: Reserved) -> dict | None
def slide_you(inp: SlideInputs, reserved: Reserved) -> dict | None
def slide_reminders(inp: SlideInputs, reserved: Reserved) -> dict | None
def slide_for_you(inp: SlideInputs) -> dict | None
```

Rules (spec §7.4–§7.7; port `build_preview2.py` 780–800 months, 803–890 you, 893–912 reminders, 914–932 for-you):
- `months`: for each month of the year map's range: `photo` = `months.get(m)`, `line` = the first of `year_text.month_lines[m]` with `display_cols <= 30` that `reserved` does not hold (then reserve it); cells with neither are dropped; shown when ≥ 4 cells and ≥ 3 lines; `{cells: [{month, photo, line}]}`.
- `you`: `address = address_mode(...)`; bubbles from `year_text.notes` plus, per form, candidates tagged `you` that contain the form — at most six, in date order, one per date, each `display_cols <= 26` (retry with 40 when fewer than two fit), not reserved (then reserved). `two`: split in proportion to the forms' counts (each at least one). `shift`: a form's bubble must come from its own side of `shift_month`. Asks from `ask_summary` (`topics` listed only when ≥ 2) with up to four example questions spread over the year (one per topic first). `only_name` when ≥ 2 (`n` and the first example). `None` when `address is None` or fewer than two bubbles. `data` as spec §9 (`mode`, `forms`, `shift_month`, `nickname_count`, `you_sentences`, `asks`, `only_name`, `bubbles: [{text, date, kind}]`, `kind` = the form it shows, `"ask"` for a question, else `"note"`).
- `reminders`: `recap_text.reminders(year_text)` minus reserved lines (a topic whose example is reserved takes its next example; none left → dropped); `None` below three cards; `{cards: [{topic, n, text, date}]}`.
- `for_you`: pictures with a caption (`fact.caption_id`) whose `gift_weight > 0`; one per `(date, sig_key(caption))`; sort by `(-weight, -base_score, date)`; one per month; three at most; `None` below two; `{items: [{photo, caption, date}], total}` (`total` = all qualifying pictures).

- [ ] **Step 1: Append failing tests:** months with five photo months and three lines is shown, with three cells is not; a month line equal to a reserved sentence is replaced by the next one; a line of 31 columns is skipped; `you` in each of the four modes (bubbles follow the proportion / the shift side; never two from one day); `you` returns `None` with one bubble; asks appear only from 10 questions; pills (`topics`) only with two topics; `only_name` needs two; reminders drop a reserved example and vanish under three cards; `for_you` keeps the strong caption first, one per month, needs two, counts `total`.
- [ ] **Step 2: Run** — fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** with coverage, ruff, mypy.
- [ ] **Step 5: Commit** `feat(memories): build the slides about how she treats the fan`

---

### Task 12: `recap_slides.py` — voice, letter, stars, the sentence, poster, composition

**Files:**
- Modify: `backend/services/memories/recap_slides.py`
- Test: `backend/tests/test_memories_recap_slides.py` (append)

**Interfaces:**
- Produces:

```python
SLIDE_KEYS = ("cover", "first_words", "her_day", "year_map", "months", "you", "reminders",
              "for_you", "voice", "letter", "stars", "sentence")
MIN_SLIDES = 4                 # after the cover
SENTENCE_MIN_SCORE = 6.0
LETTER_LIMIT_COLS = 520.0      # display columns the letter slide can show before （中略）

def slide_voice(inp: SlideInputs) -> dict | None
def slide_letter(inp: SlideInputs, reserved: Reserved, hero: Photo | None, months: Mapping[int, Photo], cover: Photo | None) -> dict | None
def slide_stars(inp: SlideInputs) -> dict | None
def slide_sentence(inp: SlideInputs, hero: Photo | None) -> dict | None
def poster_block(inp: SlideInputs, hero: Photo | None, sentence_day: date | None) -> dict | None
def build_slides(inp: SlideInputs) -> tuple[list[dict], dict | None]    # ([{key, data}], poster)
```

Rules (spec §7.8–§7.11, §8.3, §5.4; port `build_preview2.py` 569–600, 934–1045):
- The sentence is decided first: `line = year_text.sentences[0]` when it exists and scores ≥ 6 → mode `sentence`; else `year_text.top_phrase` → mode `phrase` (`phrase_count`, no date); else no sentence slide and no poster. `sentence_day` = the line's date (`None` for a phrase).
- Photos: `hero = pick_hero(photos, sentence_day)`, `cover = pick_cover(photos, hero)`, `months = month_best(photos)`.
- Reservation order (§5.4): sentence → you → reminders → months → letter notes. Build in that order; emit in `SLIDE_KEYS` order.
- `voice`: voice items with a media file; shown when count ≥ 5 and total ≥ 5 minutes; `night_count` = hour ≥ 22 or < 4 (reported only when ≥ 3, else 0); `longest`; `pick` = the newest ★ voice (`why: "star"`) else the longest (`why: "longest"`); `pick.message` = `{id, member_path, media_url, date, seconds}`.
- `letter`: with `year_text.letter` → `{mode: "letter", text, date, chars, highlights, favorited, photo}`, the text passed through `shorten_letter(limit=LETTER_LIMIT_COLS)`; photo = the best `base_score` photo within ± 10 days that is not the hero, else that month's best, else the cover, else `None`. Without a letter → up to three `year_text.notes` not reserved, `display_cols <= 40`, one per date → `{mode: "notes", notes}`; `None` below two notes.
- `stars`: ★ items of the period; `total`, `by_type`; tiles: ★ photos (one per date first, best `base_score` first), then ★ texts (`clip_text(limit=60, lines=3)`), six in all; shown when `total >= 5` and tiles ≥ 3.
- `sentence`: needs the line and a hero → `{mode, sentence: line_json | {text, date: None, …}, phrase_count?, photo, chosen_by_fan: False}`.
- `poster_block`: `{sentences: [line_json × ≤ 8], photos: [photo_json × ≤ 12], weekly: [53 ints]}` (`weekly[i]` = messages in days `7i … 7i+6` from Jan 1); `None` without a sentence or a photo. In `phrase` mode `sentences` holds the phrase first.
- `build_slides`: cover always first; fewer than `MIN_SLIDES` other slides → `([], None)` and `recap.slide_floor` logged with the count.

- [ ] **Step 1: Append failing tests:** voice thresholds (4 clips, or 4 minutes → `None`), the ★ pick beats the longest, `night_count` hidden under 3; letter mode with a nearby photo that is not the hero; notes mode with three lines from different days; under two notes → `None`; stars under five → `None`, tile order and cap; the sentence slide in `sentence` and `phrase` mode and `None` without a hero; poster `weekly` has 53 entries summing to the period's messages, photos hero-first; **one line, one place**: a fixture where the best `you` bubble equals the sentence, and a month line equals a `you` bubble — assert no text appears in two slides; `build_slides` emits keys in `SLIDE_KEYS` order, and returns `([], None)` for a member with only a cover and two slides.
- [ ] **Step 2: Run** — fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `uv run pytest -q backend/tests/test_memories_recap_slides.py --cov=backend.services.memories.recap_slides --cov-report=term-missing` (no missed line), ruff, mypy.
- [ ] **Step 5: Commit** `feat(memories): build the closing slides and the poster data`

---

### Task 13: `recap.py` — compose payload v7

**Files:**
- Modify: `backend/services/memories/recap.py` (remove the 1.0 slide half; keep tiers, titles, overview, years, cache)
- Modify: `backend/api/memories.py` (docstrings only, if they describe the old payload)
- Rewrite: `backend/tests/test_memories_recap.py`; Delete: `backend/tests/test_memories_recap_nfkc.py`
- Generate: `frontend/src/features/memories/recap/__fixtures__/contract/recap_v7.json`
- Modify: `docs/superpowers/specs/2026-12-17-recap-2-design.md` (the two refinements below)

**Interfaces:**
- Consumes: everything above; `subscriptions.load_streaks`, `load_subscription_starts`.
- Produces (unchanged signatures): `build_member_recap(service, service_data_dir, summary, year, *, now) -> dict`, `build_members_overview(...)`, `recap_years(...)`, `tier_for`, `assign_titles`, `recap_window`. `phase_flags(year, now) -> str` now returns only the phase. `RECAP_VERSION = "7"`. Removed: `SLIDE_KEYS` (moved to `recap_slides`), `has_christmas_stub`, every `_sNN_*` builder, `_poster`, `christmas_open`.

Payload (spec §9): `{year, phase, tier, version: 7, member: {id, name, avatar_url, graduated}, period: {start, end, ended, days_subscribed, days_with_messages, messages} | None, faces: "unavailable", slides, poster}`.

Rules:
- Facts window: JST `Jan 1 00:00` of the year to `min(now, Dec 31 23:59:59)`, **not** cut by the subscription start (the period rule of §4 decides the start). `tier_for` counts the non-promo facts of that window.
- `tier` `short` / `none`, or no period → `slides: []`, `poster: None`, `period` as computed (or `None`).
- Otherwise: items = non-promo, non-welcome facts inside `[period.start, period.end]`; texts loaded once per room for the ids with `chars > 0` and the caption ids; `TextMessage` list for `analyse_year` (`special = selection.special_dates(year, summary.birthday, summary.subscription_start)`); photos = non-promo pictures with a media file (`image_size` read only for the photos that are picked: build `Photo` with `w = h = None`, then fill sizes for the candidates of hero / cover / months / poster / for-you / letter / stars before the picks that need orientation — implement as a small memoised `sized(photo)` helper passed through `SlideInputs`-level picks); streak inputs from `load_streaks` / `load_subscription_starts` for the person's group ids.
- Quiet days: `async def _quiet_days(service_data_dir, year, now) -> frozenset[date]` — for every member with tier `full` or `standard`: her period; only when `len(missing_days) <= 6`; a missing day counts for her when her next text message is at most two days later and matches `DISASTER` (load that room's texts for just those ids); then `collective_quiet_days(per_member, eligible)`. Cached in process with `_scan_key("quiet", …)` like the overview. Runs only on a recap cache miss.
- `_data_hash` adds `recap_lexicon.fingerprint()` and `_stat(service_data_dir / "memories" / "subscriptions.json")`; drops `christmas_open`.
- Caching: a payload whose `faces` is `"partial"` is never cached; `"ready"` and `"unavailable"` are. (Spec §6.5 says "only `ready`": correct it to this.)
- `build_members_overview` drops `christmas_open` from its result; otherwise unchanged.
- Logs: `recap.build` gains `period_days`, `off_days`, `off_recorded`, `off_evidence`, `off_inferred`, `sentences`, `candidates`, `qa_skipped`, `text_ms`; no text, names or paths.

- [ ] **Step 1: Rewrite the test module.** Keep (adapted) the existing tests of tiers, `recap_window`, `assign_titles`, the overview, `recap_years`, the scan cache and the recap cache hit / miss / uncacheable paths. Replace every slide test with composition tests on a synthetic full-tier room (≥ 150 messages with CJK + emoji texts written for the purpose: a habit said 6 times, a clear best sentence, a long heartfelt letter, 12 questions, reminders on three topics, two gift-caption photos, 6 voice messages ≥ 5 minutes, 6 ★, photos in 5 months):
  - payload keys and `version == 7`; `faces == "unavailable"`; slide keys == the expected subset of `recap_slides.SLIDE_KEYS` in order; `poster` present.
  - the window is not cut by a stored subscription start later than her first message.
  - a streak hole (`write_side_inputs(streaks=…)`) appears in `year_map.off` and reduces `period.days_subscribed`.
  - quiet day: three full-tier members share a message-less day and their next messages mention `地震` → pinned as `quiet`; with two of three → not pinned when three are eligible.
  - `standard` tier (60 messages) builds; `short` returns no slides; a thin `standard` member under the four-slide floor returns no slides and keeps `tier == "standard"`.
  - cache: second call hits; touching `subscriptions.json` misses; a lexicon fingerprint change (monkeypatch `recap_lexicon.fingerprint`) misses.
  - logs: `capture_logs()` holds `recap.select` / `recap.build` and no event contains any of the fixture's texts.
  - the contract test writes `recap_v7.json` (`member_recaps`: `full_partial`, `full_final`, `standard`, `phrase_fallback`, `notes_mode`, `tier_none`; `overview`; `years`) with the same "rewrite, fail once, review, commit" behaviour as today. The old `recap_payloads.json` is not touched.
- [ ] **Step 2: Run** `uv run pytest -q backend/tests/test_memories_recap.py` — fails.
- [ ] **Step 3: Implement**; delete `test_memories_recap_nfkc.py`; update the module docstring to the v7 rules; fix the two spec sentences.
- [ ] **Step 4: Run** the file twice (the first run writes the fixture and fails by design; the second passes), then the whole backend suite `uv run pytest -q -p no:cacheprovider`, ruff, mypy. Expect the frontend suite untouched (`cd frontend && npx vitest run src/features/memories/recap` still green: it reads the old fixture).
- [ ] **Step 5: Commit** `feat(memories)!: serve the recap 2.0 payload` with a `BREAKING CHANGE:` footer saying the recap API payload is v7 and the frontend follows in the next wave.

---

### Task 14: remove the Christmas-stub notification

**Files:**
- Modify: `backend/services/memories/notify_rules.py` (`recap_occasions`: Dec 1 `open` and Jan `ready` only; docstrings), `notify_content.py` (delete `christmas_ready`, the `christmas` branch of `recap_plan`, the `christmas_pending` reason, `__all__`), `notify_scheduler.py` (delete `CHRISTMAS_RECHECK_S`, `_christmas_pending` and the branch in `_build_recap`; docstring items), `selection.py` (delete `RECAP_CHRISTMAS_MD` and fix the comment above it; `INDEX_VERSION` hashes only the constants of `lexicon.py`, so it is unaffected)
- Modify: `backend/i18n/{en,ja,zh-TW,zh-CN,yue}/memories_notify.json` (delete `recap_christmas_title`, `recap_christmas_body`)
- Test: `backend/tests/test_memories_notify_rules.py`, `test_memories_notify_content.py`, `test_memories_notify_scheduler.py`, `test_memories_core_api.py` (update / delete the Christmas cases)

**Interfaces:**
- Consumes: nothing from this plan. Must land **before** Task 13 (which deletes `recap.has_christmas_stub`); until then `recap.has_christmas_stub` simply has no caller.
- Produces: `recap_occasions(service, today, slot)` never returns subject `christmas`.

- [ ] **Step 1: Change the tests first:** `test_recap_christmas_only_on_dec_25` becomes `test_no_recap_occasion_on_dec_25` (empty list on Dec 25, `open` still on Dec 1, `ready` still in January); delete `test_recap_christmas_and_ready`'s Christmas half and keep its `ready` half; remove the scheduler's Christmas-pending tests. Before editing, note `uv run python -c "from backend.services.memories import index as mi; print(mi.INDEX_VERSION)"`; after the change it must print the same value.
- [ ] **Step 2: Run** the four test files — the new expectations fail.
- [ ] **Step 3: Implement** the removals. Search the worktree for leftovers: `grep -rn -i "christmas" backend --include=*.py --include=*.json | grep -i -E "recap|notify"` must return nothing (cards / binder / postcards keep their own Christmas rules; do not touch them).
- [ ] **Step 4: Run** `uv run pytest -q backend/tests/test_memories_notify_rules.py backend/tests/test_memories_notify_content.py backend/tests/test_memories_notify_scheduler.py backend/tests/test_memories_notify_delivery.py backend/tests/test_memories_notify_store.py backend/tests/test_memories_core_api.py`, ruff, mypy.
- [ ] **Step 5: Commit** `feat(memories): drop the Christmas page notification`

---

### Task 15: wave verification

- [ ] **Step 1:** `uv run pytest -q -p no:cacheprovider` — everything passes (baseline before the wave: 6,651 passed, 7 skipped).
- [ ] **Step 2:** `uv run ruff check backend && uv run ruff format --check backend && uv run python -m mypy backend/` — clean.
- [ ] **Step 3:** coverage of the new modules: `uv run pytest -q backend/tests/test_memories_recap_lexicon.py backend/tests/test_memories_heart.py backend/tests/test_memories_recap_text.py backend/tests/test_memories_recap_period.py backend/tests/test_memories_recap_photos.py backend/tests/test_memories_recap_slides.py backend/tests/test_memories_recap.py --cov=backend.services.memories --cov-report=term-missing` — `recap_lexicon`, `heart`, `recap_text`, `recap_period`, `recap_photos`, `recap_slides` at 100 %, `recap` not below its figure before the wave.
- [ ] **Step 4:** frontend untouched: `cd frontend && npx vitest run src/features/memories/recap src/i18n` — green.
- [ ] **Step 5 (controller, real data, read-only, nothing committed):** run the new engine over the verify archive on the Windows side and compare, member by member, with the prototype's output for the 18 approved previews: the sentence and its seven alternatives, the three phrases, the letter's date (or notes mode), the address mode / forms / shift month, the reminder topics, the for-you photos, the off days and the period. Every difference is either explained by a rule this plan tightened (§5.4 reservations, tie-breaks) or fixed before the wave is closed. Record the outcome in the wave's review notes, without any message text.
- [ ] **Step 6:** request a code review of the wave's diff (`superpowers:requesting-code-review`), address the findings, re-run steps 1–3.

## Out of scope for R1

Face models and the face store (R3), the frontend (R2), the poster pickers, stored choices and the removal of the share-GIF route (R4), Gacha parking, hub and copy (R5). The CHANGELOG entry is written with the pull request at the end of the feature, because the change only becomes visible to users once R2 lands.

## Execution notes

Deviations decided while executing this plan (the tasks above are kept as written; the code and the spec are the reference):

- **Four slide modules.** `recap_slides.py` was split by subject into `recap_slides_base.py` (inputs, `Reserved`, payload objects, log helpers), `recap_slides_year.py` (her year), `recap_slides_fan.py` (what she says to the fan) and `recap_slides.py` (entry point, reservation order, poster block, re-exports).
- **`recap_inputs.py`.** The archive half of the composition (facts window, items, texts, the text pass, the photo pool with sizes, the streak inputs, one member's quiet days) moved out of `recap.py` into its own module.
- **`recap_window` removed.** The tier, the overview, the years shelf and the quiet days all count in one facts window (`recap_inputs.facts_window`), not cut by the subscription start.
- **`ended`** is judged on `min(today, Dec 31)`, so a past year does not end later just because it is viewed later.
- **Extended reservation order (§5.4).** `sentence` → `first_words` → `for_you` → `you` → `reminders` → `months` → `letter` notes → `year_map` pin quotes → `stars` texts; `first_words` and `for_you` are always shown and reserve what they show; the sentence is decided once in `build_slides`.
- **Proven subscription days (§4).** Every date in `[start, seen_to]` of a recorded streak is proven subscribed and never marked not subscribed; the inferred rule skips a run that holds a proven day.
- **`PAYLOAD_VERSION` / `RULES_VERSION`.** The served contract number (`version: 7`) and the version of the recap's rules are separate constants (`RECAP_VERSION` is gone); the cache hash folds both and the lexicon fingerprint, and a ratchet test pins `RULES_VERSION` to a digest of the rule modules' sources.
