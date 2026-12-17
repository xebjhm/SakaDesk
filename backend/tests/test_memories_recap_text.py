"""The recap text pass (``recap_text``)."""

from __future__ import annotations

from datetime import date

from backend.services.memories import recap_text as rt

ROOM = "1 テスト 花子/2 テスト 花子"


def tm(
    i: int,
    day: str,
    text: str,
    *,
    hour: int = 21,
    minute: int = 0,
    fav: bool = False,
    qa: bool = False,
    type_: str = "text",
) -> rt.TextMessage:
    return rt.TextMessage(
        key=(ROOM, i),
        jst_date=date.fromisoformat(day),
        hour=hour,
        minute=minute,
        type=type_,
        favorited=fav,
        is_qa=qa,
        text=text,
    )


def habit(
    start: int, n: int, text: str, *, hour: int, month: int = 3
) -> list[rt.TextMessage]:
    return [
        tm(start + k, f"2026-{month:02d}-{1 + k:02d}", text, hour=hour)
        for k in range(n)
    ]


# Ten distinct lines to the fan, each scored > 0 and none like another.
TO_YOU = [
    "%%%に出会えて本当によかったと思う",
    "あなたのおかげで毎日がんばれてるよ",
    "きみと一緒に見た夕焼けを忘れないで",
    "%%%がいるから明日もがんばれるんだ🌸",
    "あなたにまた会いたいなって思ってた",
    "きみの味方でずっといるからね✨",
    "%%%、これからも隣にいてほしいな",
    "あなたを幸せにするって約束するね",
    "きみが笑ってくれると嬉しい気持ちになる",
    "%%%のこと考えながら歌の練習してた🎤",
    "あなたが選んでくれた服を今日着たよ👗",
    "きみのために新しいダンスを覚えたんだ",
    "%%%に届けたい景色がたくさんあるの🌈",
]


def test_candidates_and_the_sentence() -> None:
    msgs = [
        tm(1, "2026-02-01", "%%%、いつもそばにいてくれてありがとう🌸"),
        tm(2, "2026-02-02", "みんな大好きだよ"),
        tm(3, "2026-02-03", "今日はレッスンでした"),
        tm(4, "2026-02-04", "ブログ更新しました！%%%も読んでね"),
    ]
    yt = rt.analyse_year(msgs)
    # The promo sentence is not a candidate; "%%%も読んでね" (+5, no promo
    # word of its own) is.
    assert [c.key[1] for c in yt.candidates] == [1, 2, 4]
    assert all("ブログ" not in c.text for c in yt.candidates)
    assert yt.sentences[0].key == (ROOM, 1) and yt.sentences[0].score == 11.0
    assert yt.you_sentences == 2 and yt.messages == 4
    assert yt.sentences_seen == 5


def test_a_habit_is_never_the_sentence_but_becomes_a_phrase() -> None:
    line = "%%%、今日もそばにいてくれてありがとう"
    msgs = habit(10, 6, line, hour=23) + [
        tm(1, "2026-02-01", "あなたに出会えて本当によかった")
    ]
    yt = rt.analyse_year(msgs)
    assert [s.key[1] for s in yt.sentences] == [1]
    assert yt.top_phrase is not None
    assert yt.top_phrase.count == 6 and yt.top_phrase.hour == 23
    assert yt.top_phrase.text == line


def test_phrases_one_per_time_of_day_ordered_through_the_day() -> None:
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


def test_phrases_fill_to_three_with_the_most_said() -> None:
    # All three in the evening: one per time of day gives one, the rest fill in.
    msgs = (
        habit(100, 9, "今日もおつかれさまでした🍵", hour=20)
        + habit(200, 7, "ごはん美味しかったなあ", hour=19, month=4)
        + habit(300, 6, "明日も早起きがんばるぞ", hour=21, month=5)
        + habit(400, 5, "今日もおつかれさまでした%%%", hour=20, month=6)
    )
    yt = rt.analyse_year(msgs)
    assert [p.count for p in yt.phrases] == [7, 9, 6]  # 19h, 20h, 21h


def test_phrase_filters() -> None:
    msgs = (
        habit(100, 6, "#ハッシュタグ日記", hour=9)  # a hashtag
        + habit(200, 6, "ブログ書いたよ見てね", hour=9, month=4)  # promo
        + habit(300, 6, "よろしくお願いします🙇", hour=9, month=5)  # formal closer
        + habit(400, 6, "%%%さんOK", hour=9, month=6)  # < 3 kana / kanji
        + habit(500, 4, "四回だけ言ったこと", hour=9, month=7)  # < 5 times
    )
    yt = rt.analyse_year(msgs)
    assert yt.phrases == [] and yt.top_phrase is None


def test_phrase_walk_stops_at_fourteen_eligible() -> None:
    words = "春夏秋冬朝昼夜空海山川森花雪風雲"
    msgs = []
    for i, w in enumerate(words):
        msgs += [
            tm(1000 * i + k, f"2026-03-{1 + k:02d}", f"{w}がきれいだね", hour=10)
            for k in range(5 + i)
        ]
    yt = rt.analyse_year(msgs)
    # Sixteen eligible keys; the walk keeps the fourteen most said, so the
    # three picks come from the top of that list.
    assert yt.top_phrase is not None and yt.top_phrase.count == 20
    assert [p.count for p in yt.phrases] == [20, 19, 18]


def test_qa_posts_and_quoted_lines_are_ignored() -> None:
    qa = "✉ 好きな色は？\n→ %%%の好きな色！\n✉ 好きな食べ物は？\n→ いちご"
    quote = "「%%%に\n会いたい\nって思ってる」\nって歌詞がすきなんだ"
    yt = rt.analyse_year(
        [
            tm(1, "2026-02-01", qa),
            tm(2, "2026-02-02", quote),
            tm(3, "2026-02-03", "x", qa=True),
        ]
    )
    assert yt.qa_skipped == 2
    assert all(c.key[1] != 2 or "会いたい" not in c.text for c in yt.candidates)
    assert yt.sentences_seen == 1  # only the line after the quote


def test_special_dates_and_favourites_raise_the_score() -> None:
    base = rt.analyse_year([tm(1, "2026-03-10", "%%%に会いたいなあ")]).candidates[0]
    both = rt.analyse_year(
        [tm(1, "2026-03-10", "%%%に会いたいなあ", fav=True)],
        special={date(2026, 3, 10)},
    ).candidates[0]
    assert both.score == base.score + 5.5 and both.favorited
    assert {"star", "special"} <= both.tags and not base.favorited


def test_day_best_and_month_lines() -> None:
    msgs = [
        tm(1, "2026-02-01", "%%%に会いたいなあ"),
        tm(2, "2026-02-01", "%%%、いつもそばにいてくれてありがとう"),
        tm(3, "2026-02-20", "みんな大好きだよ、ほんとに"),
        tm(4, "2026-03-05", "無理しないでね、%%%"),
    ]
    yt = rt.analyse_year(msgs)
    assert yt.day_best[date(2026, 2, 1)].key[1] == 2
    assert date(2026, 2, 20) in yt.day_best  # 4.5 >= 4
    assert [ln.key[1] for ln in yt.month_lines[2]] == [2, 1, 3]
    assert yt.month_lines[2][0].score == 11.0 + 1.5 + 1  # you and nickname bonuses
    assert [ln.key[1] for ln in yt.month_lines[3]] == [4]


def test_day_best_needs_four_and_month_lines_cap_at_four() -> None:
    msgs = [tm(i, "2026-05-01", s) for i, s in enumerate(TO_YOU[:6])]
    msgs.append(tm(50, "2026-05-02", "みんなありがとうございます"))  # 1.5 + 1
    yt = rt.analyse_year(msgs)
    assert date(2026, 5, 2) not in yt.day_best
    assert len(yt.month_lines[5]) == 4


def test_month_lines_skip_similar_lines() -> None:
    msgs = [
        tm(1, "2026-06-01", "%%%、いつもそばにいてくれてありがとう"),
        tm(2, "2026-06-02", "%%%、いつもそばにいてくれてありがとうね"),
    ]
    yt = rt.analyse_year(msgs)
    assert [ln.key[1] for ln in yt.month_lines[6]] == [1]


def test_sentences_cap_dedupe_and_key_bounds() -> None:
    msgs = [tm(i, "2026-04-01", s) for i, s in enumerate(TO_YOU[:10])]
    msgs += [
        tm(20, "2026-04-02", "%%%、いつもそばにいてくれてありがとう"),
        tm(21, "2026-04-03", "%%%、いつもそばにいてくれてありがとうね"),
        tm(22, "2026-04-04", "%%%に会いたいな"),  # a 9-character key
    ]
    yt = rt.analyse_year(msgs)
    assert len(yt.sentences) == 8
    keys = [s.key[1] for s in yt.sentences]
    assert not ({20, 21} <= set(keys))  # near-identical lines: one at most
    assert 22 not in keys
    assert any(c.key[1] == 22 for c in yt.candidates)


def test_sentences_skip_a_repeated_key() -> None:
    line = "%%%に出会えて本当によかった"
    yt = rt.analyse_year([tm(1, "2026-02-01", line), tm(2, "2026-02-02", line)])
    assert [s.key[1] for s in yt.sentences] == [1]
    assert yt.sig[yt.sentences[0].sig] == 2


def test_notes_exclude_questions_and_habits_and_cap_at_twelve() -> None:
    msgs = [tm(i, "2026-07-01", s) for i, s in enumerate(TO_YOU)]
    msgs.append(tm(40, "2026-07-02", "あなたは今日なにしてたの？"))
    msgs += habit(60, 3, "あなたに会えてうれしいよ", hour=21, month=8)
    yt = rt.analyse_year(msgs)
    keys = [n.key[1] for n in yt.notes]
    assert len(keys) == 12
    assert 40 not in keys and not any(60 <= k < 63 for k in keys)
    scores = [n.score for n in yt.notes]
    assert scores == sorted(scores, reverse=True)


def test_notes_keep_one_line_per_key() -> None:
    line = "%%%に出会えて本当によかった"
    yt = rt.analyse_year([tm(1, "2026-02-01", line), tm(2, "2026-02-02", line)])
    assert [n.key[1] for n in yt.notes] == [1]


def test_empty_input_and_blank_messages() -> None:
    assert rt.analyse_year([]) == rt.YearText()
    assert rt.analyse_year([tm(1, "2026-01-01", "  \n ")]) == rt.YearText()


def test_crlf_input_reads_like_lf() -> None:
    lf = "今日は寒かったね\n%%%、ちゃんと温かくしてね⛄"
    a = rt.analyse_year([tm(1, "2026-01-10", lf)])
    b = rt.analyse_year([tm(1, "2026-01-10", lf.replace("\n", "\r\n"))])
    assert [c.text for c in a.candidates] == [c.text for c in b.candidates]
    assert all("\r" not in c.text for c in b.candidates)


def test_rejected_sentences_count_in_sig_but_go_no_further() -> None:
    yt = rt.analyse_year([tm(1, "2026-01-10", "✉ %%%に会いたい")])
    assert yt.sentences_seen == 1 and sum(yt.sig.values()) == 1
    assert yt.candidates == [] and yt.you_sentences == 0
