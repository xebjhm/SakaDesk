"""Heart-score text primitives (``heart``)."""

from __future__ import annotations

import pytest

from backend.services.memories import heart


@pytest.mark.parametrize(
    ("raw", "key"),
    [
        ("おはよー！！", "おはよ"),
        ("おはよーーー☀\ufe0f", "おはよ"),
        ("％％％さん、おやすみっ", "%%%さんおやすみ"),
        ("だいすきぃぃ", "だいすき"),
        ("Good morning 123", "Goodmorning123"),
        ("ありがとう。", "ありがとう"),
    ],
)
def test_sig_key(raw: str, key: str) -> None:
    assert heart.sig_key(raw) == key


def test_similar_is_bigram_jaccard_over_half() -> None:
    k = heart.sig_key
    assert heart.similar(
        k("いつもありがとう大好きだよ"), k("いつもありがとう大好きだよね")
    )
    assert not heart.similar(k("おはよう今日も頑張ろう"), k("おやすみまた明日ね"))
    assert not heart.similar("あ", "あ")  # no bigram


def test_near_duplicate_ignores_the_nickname_and_uses_the_smaller_set() -> None:
    a = "%%%、風はきみの味方になるよー！"
    b = "風はきみの味方になるよ"
    assert heart.near_duplicate(a, b)
    assert not heart.near_duplicate(a, "今日はレッスンでした")
    assert not heart.near_duplicate("あ", "あ")


def test_display_cols() -> None:
    assert heart.display_cols("あい") == 2.0
    assert heart.display_cols("ab") == pytest.approx(1.1)
    assert heart.display_cols("%%%へ") == 5.0
    assert heart.display_cols("％％％") == 4.0
    assert heart.display_cols("☀\ufe0f") == 1.0  # the variation selector is free
    assert heart.display_cols("👍🏽\u200d") == 1.0  # skin tone and joiner are free


SPANS = [
    (
        "おはよう！今日も頑張ろうね。",
        [("おはよう！", [(0, 5)]), ("今日も頑張ろうね。", [(5, 14)])],
    ),
    (
        "今日はね、\nすごく楽しかったから\n%%%にも話したいな",
        [
            (
                "今日はね、すごく楽しかったから%%%にも話したいな",
                [(0, 5), (6, 16), (17, 27)],
            )
        ],
    ),
    (
        "ありがとう🥰🥰\n\nまた明日ね",
        [("ありがとう🥰🥰", [(0, 7)]), ("また明日ね", [(9, 14)])],
    ),
    (
        "えっと…それでね、うれしかった!!ほんとに",
        [
            ("えっと…", [(0, 4)]),
            ("それでね、うれしかった!!", [(4, 17)]),
            ("ほんとに", [(17, 21)]),
        ],
    ),
    (
        "一行目。二行目！三行目？",
        [("一行目。", [(0, 4)]), ("二行目！", [(4, 8)]), ("三行目？", [(8, 12)])],
    ),
    (
        "「これは\n引用の\n行です」\nって言われたよ",
        [
            ("「これは引用の行です」", [(0, 4), (5, 8), (9, 13)]),
            ("って言われたよ", [(14, 21)]),
        ],
    ),
    (
        "ありがとう！🥰✨",
        [("ありがとう！🥰✨", [(0, 8)])],
    ),  # a trailing emoji run joins the sentence before
    # blank lines and whitespace-only segments yield nothing
    ("\n\nおはよう！\n  \n", [("おはよう！", [(2, 7)])]),
    ("今日は、\n\nまたね", [("今日は、", [(0, 4)]), ("またね", [(6, 9)])]),
    ("おはよう！  　", [("おはよう！", [(0, 5)])]),
    ("", []),
]


@pytest.mark.parametrize(("text", "expected"), SPANS)
def test_sentence_spans(
    text: str, expected: list[tuple[str, list[heart.Span]]]
) -> None:
    assert heart.sentence_spans(text) == expected


def test_spans_index_the_text() -> None:
    text = "今日はね、\nすごく楽しかったから\n%%%にも話したいな"
    sentence, spans = heart.sentence_spans(text)[0]
    assert "".join(text[a:b] for a, b in spans) == sentence


def test_multiline_quote_lines_are_detected() -> None:
    text = "「これは\n引用の\n行です」\nって言われたよ"
    blocks = heart.multiline_quotes(text)
    first, second = heart.sentence_spans(text)
    assert heart.inside_any(first[1], blocks)
    assert not heart.inside_any(second[1], blocks)
    assert heart.multiline_quotes("「一行だけ」だよ") == []


def test_inside_any_needs_every_span_and_at_least_one_block() -> None:
    assert not heart.inside_any([(0, 3)], [])
    assert not heart.inside_any([(0, 3), (5, 9)], [(0, 4)])
    assert heart.inside_any([(0, 3), (5, 9)], [(0, 4), (4, 10)])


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
def test_is_qa_like(text: str, qa: bool) -> None:
    assert heart.is_qa_like(text) is qa


def test_normalise_newlines() -> None:
    assert heart.normalise_newlines("a\r\nb\rc") == "a\nb\nc"


SCORES = [
    (
        "%%%、いつもそばにいてくれてありがとう",
        11.0,
        {"nick", "presence", "thank_rel", "you"},
    ),
    ("あなたに出会えて本当によかった", 9.0, {"thank_rel", "you"}),
    ("きみのおかげで今日も頑張れたよ", 9.5, {"joy", "okage", "you"}),
    ("みんな大好きだよ", 4.5, {"all", "love"}),
    ("大好きだよ", -3.0, {"love"}),  # love +3, shorter than 8 chars -6
    ("ラーメンが大好きなんだよね", 0.0, set()),  # about a third thing
    ("今日のライブ、来てくれてありがとう！", 4.0, {"thank_rel"}),
    ("ライブありがとうございました", -1.0, {"event_thanks"}),
    ("%%%に会いたいなあ", 7.5, {"nick", "wish", "you"}),
    ("無理しないでね、%%%", 6.5, {"care", "nick", "you"}),
    (
        "絶対に幸せにするから、これからもずっと一緒にいてね",
        9.5,
        {"presence", "vow", "wish"},
    ),
    ("正直、不安で泣いた夜もあったよ", 1.5, {"vuln"}),
    ("%%%が笑ってくれると嬉しい", 6.5, {"joy", "nick", "you"}),
    ("ブログ更新しました！%%%も読んでね", 0.0, {"nick", "promo", "you"}),
    ("でも、%%%がいるから大丈夫", 3.0, {"ctx", "nick", "you"}),
    ("%%%は今日なに食べた？", 3.0, {"ask", "nick", "you"}),
    ("すき", -6.0, set()),
    (
        "「きみに会いたい」って曲が好き",
        2.5,
        {"wish"},
    ),  # quoted: not addressed to the fan
    ("君は0から1になれって歌ってきたよ", 0.0, set()),
    ("％％％、おやすみ🌙", 5.0, {"nick", "you"}),  # full-width placeholder
    (
        "今日は" + "とても楽しくて" * 12 + "、%%%ありがとう",
        4.0,
        {"nick", "thanks", "you"},
    ),  # > 70 chars: -2
]


@pytest.mark.parametrize(("sentence", "score", "tags"), SCORES)
def test_score_sentence(sentence: str, score: float, tags: set[str]) -> None:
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
def test_hard_rejects(sentence: str, tag: str) -> None:
    got = heart.score_sentence(sentence, favorited=True)
    assert got.rejected and got.score == heart.REJECTED and got.tags == frozenset({tag})


def test_favourite_and_special_date_bonuses() -> None:
    got = heart.score_sentence("%%%に会いたいなあ", favorited=True, special=True)
    assert got.score == pytest.approx(13.0)
    assert {"star", "special"} <= got.tags


def test_length_penalties() -> None:
    long = "%%%、" + "あ" * 130
    assert heart.score_sentence(long).score == pytest.approx(5 - 8)


def test_ask_also_matches_a_question_mark_near_the_end() -> None:
    assert "ask" in heart.score_sentence("%%%は元気？だよね").tags
    assert "ask" not in heart.score_sentence("%%%は元気だよ").tags
