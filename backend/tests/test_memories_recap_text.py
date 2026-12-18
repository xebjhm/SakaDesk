"""The recap text pass (``recap_text``)."""

from __future__ import annotations

from datetime import date

import pytest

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
    # Fourteen morning habits said 30 down to 17 times, then a fifteenth said
    # 16 times at night: alone in its time of day and above the 40 % floor
    # (12), it would be picked if the walk did not stop at fourteen.
    msgs = []
    for i, w in enumerate("春夏秋冬朝昼夜空海山川森花雪"):
        msgs += [
            tm(1000 * i + k, f"2026-03-{1 + k:02d}", f"{w}がきれいだね", hour=10)
            for k in range(30 - i)
        ]
    msgs += [
        tm(90000 + k, f"2026-05-{1 + k:02d}", "星がきれいだね", hour=23)
        for k in range(16)
    ]
    yt = rt.analyse_year(msgs)
    assert yt.sig["星がきれいだね"] == 16
    assert yt.top_phrase is not None and yt.top_phrase.count == 30
    assert yt.phrase_ranking[0] == yt.top_phrase  # most said first
    assert [p.count for p in yt.phrase_ranking] == sorted(
        (p.count for p in yt.phrase_ranking), reverse=True
    )
    assert [p.count for p in yt.phrases] == [30, 29, 28]
    assert all(p.hour == 10 for p in yt.phrases)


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


def test_day_best_needs_four_and_month_lines_cap_at_eight() -> None:
    msgs = [tm(i, "2026-05-01", s) for i, s in enumerate(TO_YOU[:10])]
    msgs.append(tm(50, "2026-05-02", "みんなありがとうございます"))  # 1.5 + 1
    yt = rt.analyse_year(msgs)
    assert date(2026, 5, 2) not in yt.day_best
    assert len(yt.month_lines[5]) == 8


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


# ---- the letter (Task 5) ----------------------------------------------------

LETTER_PARAS = [
    "今日は少しだけ長いお話をさせてください🌙",
    "この一年、%%%がそばにいてくれたから、私は最後まで走りきることができました。"
    "不安で泣いた夜もあったけど、%%%の言葉に何度も救われました。",
    "春の公演のこと、夏の撮影のこと、思い出すことはたくさんあります。"
    "雨の日の移動も、早起きの朝も、今ではぜんぶ大切な思い出です。",
    "これからもずっと一緒にいてね。"
    "%%%を幸せにできるように、私はもっともっと頑張るから、見ててね🌸",
]
LETTER = "\n\n".join(LETTER_PARAS)
HIGHLIGHTED = {
    "%%%を幸せにできるように、私はもっともっと頑張るから、見ててね🌸",
    "不安で泣いた夜もあったけど、%%%の言葉に何度も救われました。",
}
EVENT_REPORT = (
    "今日はライブでした！\n\n"
    "ライブに来てくれた皆さん、ありがとうございました。"
    "田中さんと佐藤さんと一緒にリハーサルをして、山田さんに振り付けを教えてもらいました。"
    "先輩の鈴木さんにも差し入れをいただきました。\n\n"
    "・セットリストは明日のブログで\n\n"
    "次のライブは来月の配信イベントです。撮影もあって、収録もあって、公演も続きます。"
    "ツアーの準備もしています。リハーサルの合間にみんなでご飯を食べに行きました。"
    "ライブ、楽しみにしててね。"
)
DIARY = (
    "今日は朝から雨が降っていて、駅まで歩くのが少し大変でした。"
    "お昼はお弁当を作って持っていきました。卵焼きがうまく焼けて満足です。"
    "午後はレッスンがあって、新しい振り付けを何度も練習しました。"
    "帰りにパン屋さんに寄って、くるみのパンを買いました。"
    "夜は本を読みながらゆっくりお茶を飲みました。"
    "明日は晴れるといいなと思いながら、カーテンを閉めました。"
    "最近は寝る前にストレッチをするのが習慣になっています。"
    "週末は家族と公園に行く予定です。"
)


def test_the_letter_is_her_most_heartfelt_long_message() -> None:
    assert len(LETTER) >= 150
    msgs = [tm(1, "2026-09-01", LETTER), tm(2, "2026-09-02", EVENT_REPORT)]
    yt = rt.analyse_year(msgs)
    letter = yt.letter
    assert letter is not None and letter.key == (ROOM, 1)
    assert letter.date == date(2026, 9, 1) and letter.text == LETTER
    assert letter.chars == len(LETTER) and not letter.favorited
    assert letter.heart >= rt.LETTER_MIN_HEART and letter.score > letter.heart
    assert len(letter.highlights) == 2
    assert {letter.text[a:b] for a, b in letter.highlights} == HIGHLIGHTED


def test_the_event_report_alone_is_not_heartfelt_enough() -> None:
    assert len(EVENT_REPORT) > len(LETTER)
    assert rt.analyse_year([tm(2, "2026-09-02", EVENT_REPORT)]).letter is None


def test_a_long_message_without_heart_is_no_letter() -> None:
    assert len(DIARY) >= 200
    assert rt.analyse_year([tm(1, "2026-09-03", DIARY)]).letter is None


def test_lists_qa_posts_short_and_non_text_messages_are_not_candidates() -> None:
    listed = LETTER + "\n\n・ひとつめのお知らせ\n・ふたつめのお知らせ"
    short = LETTER_PARAS[3]
    assert len(short) < 150
    for m in (
        tm(1, "2026-09-01", listed),
        tm(2, "2026-09-01", LETTER, qa=True),
        tm(3, "2026-09-01", short),
        tm(4, "2026-09-01", LETTER, type_="picture"),
    ):
        assert rt.analyse_year([m]).letter is None


def test_the_favourite_breaks_a_tie() -> None:
    msgs = [tm(1, "2026-09-01", LETTER), tm(2, "2026-09-05", LETTER, fav=True)]
    letter = rt.analyse_year(msgs).letter
    assert letter is not None and letter.key == (ROOM, 2) and letter.favorited
    # The heart excludes the favourite bonus; the letter score adds 4.
    plain = rt.analyse_year([tm(1, "2026-09-01", LETTER)]).letter
    assert plain is not None
    assert letter.heart == plain.heart and letter.score == plain.score + 4


def test_highlights_fall_back_to_one_sentence_of_five() -> None:
    text = (
        "%%%のことを考えながら、今日も一日を過ごしていました。"
        "朝ごはんを食べて、電車に乗って、%%%の顔を思い浮かべていました。"
        "お昼の休憩では、窓の外の景色を眺めて、季節が変わっていくのを感じました。"
        "夕方には少しだけ雨が降って、傘を忘れたことを後悔しました。"
        "夜は家でゆっくりして、%%%に話したいことを考えていました。"
    )
    assert len(text) >= 150
    letter = rt.analyse_year([tm(1, "2026-09-06", text)]).letter
    assert letter is not None and len(letter.highlights) == 1
    a, b = letter.highlights[0]
    assert letter.text[a:b].startswith("夜は家で")  # wish: 5 + 2.5


def _paras(*sizes: int) -> list[str]:
    return [("あ" * (n - 1)) + "。" for n in sizes]


def test_shorten_letter_drops_the_longest_free_middle_paragraph() -> None:
    paras = _paras(20, 30, 60, 40, 20)
    paras[1] = "%%%に会いたいな、ほんとうに会いたいな、いつも思ってるよ。"
    text = "\n\n".join(paras)
    a = text.index("%%%")
    hl = ((a, a + len(paras[1])),)
    out, spans = rt.shorten_letter(text, hl, limit=150)
    assert out.split("\n\n") == [paras[0], paras[1], "（中略）", paras[3], paras[4]]
    assert [out[x:y] for x, y in spans] == [paras[1]]


def test_shorten_letter_merges_neighbouring_cuts_and_keeps_the_ends() -> None:
    paras = _paras(50, 40, 60, 30, 50)
    paras[3] = "きみのそばにいたいな🌸"
    text = "\n\n".join(paras)
    a = text.index("きみ")
    hl = ((a, a + len(paras[3])),)
    out, spans = rt.shorten_letter(text, hl, limit=120)
    assert out.split("\n\n") == [paras[0], "（中略）", paras[3], paras[4]]
    assert [out[x:y] for x, y in spans] == [paras[3]]


def test_shorten_letter_stops_when_nothing_is_left_to_cut() -> None:
    paras = _paras(80, 70, 60, 90)
    text = "\n\n".join(paras)
    hl = ((82, 90), (160, 170))  # inside both middle paragraphs
    assert rt.shorten_letter(text, hl, limit=50) == (text, hl)


def test_shorten_letter_leaves_three_paragraphs_alone() -> None:
    paras = _paras(80, 120, 90)
    text = "\n\n".join(paras)
    assert rt.shorten_letter(text, (), limit=100) == (text, ())
    blank_first = "\n\n" + "あ" * 40 + "\n\n" + "い" * 60 + "\n\n" + "う" * 40
    assert rt.shorten_letter(blank_first, (), limit=60) == (blank_first, ())


def test_shorten_letter_shortens_four_paragraphs() -> None:
    paras = _paras(30, 70, 50, 30)
    out, spans = rt.shorten_letter("\n\n".join(paras), (), limit=120)
    assert out.split("\n\n") == [paras[0], "（中略）", paras[2], paras[3]]
    assert spans == ()


@pytest.mark.parametrize(
    ("pre", "post"), [("\n\n", ""), ("", "\n\n"), ("\n \n\n", "\n\n\n")]
)
def test_shorten_letter_keeps_her_first_and_last_paragraph(pre: str, post: str) -> None:
    paras = [
        "あ" * 40,
        "い" * 60,
        "%%%に会いたいな、いつも思ってるよ。",
        "う" * 50,
        "え" * 40,
    ]
    text = pre + "\n\n".join(paras) + post
    a = text.index("%%%")
    hl = ((a, a + len(paras[2])),)
    out, spans = rt.shorten_letter(text, hl, limit=150)
    kept = [paras[0], "（中略）", paras[2], "（中略）", paras[4]]
    assert out == pre + "\n\n".join(kept) + post
    assert [out[x:y] for x, y in spans] == [paras[2]]


def test_shorten_letter_leaves_a_text_within_the_limit() -> None:
    hl = ((0, 5),)
    assert rt.shorten_letter(LETTER, hl, limit=1000) == (LETTER, hl)


# ---- how she addresses and looks after the fan (Task 6) -------------------

SHIFT_MONTHS = {
    "きみ": {1: 6, 2: 9, 3: 10, 5: 3, 8: 4},
    "あなた": {2: 3, 4: 5, 5: 12, 6: 10, 9: 20},
}


def by_month(months: dict[str, dict[int, int]]) -> list[rt.TextMessage]:
    """One message per pronoun use, on distinct days of each month."""
    out: list[rt.TextMessage] = []
    for form, per in months.items():
        for month, n in per.items():
            for k in range(n):
                day = f"2026-{month:02d}-{1 + k:02d}"
                text = f"{form}に今日も会えてうれしい🌷"
                out.append(tm(len(out) + 1, day, text))
    return out


def test_pronoun_shift_finds_the_best_cut() -> None:
    assert rt.pronoun_shift(SHIFT_MONTHS, "あなた", "きみ") == ("きみ", "あなた", 4)
    steady = {
        "きみ": dict.fromkeys(range(1, 13), 5),
        "あなた": dict.fromkeys(range(1, 13), 5),
    }
    assert rt.pronoun_shift(steady, "きみ", "あなた") is None
    thin = {"きみ": {1: 5, 2: 2}, "あなた": {3: 20, 4: 20}}
    assert rt.pronoun_shift(thin, "あなた", "きみ") is None
    assert rt.pronoun_shift({"きみ": {1: 9}}, "きみ", "あなた") is None


def test_address_mode_nickname() -> None:
    msgs = [tm(i, "2026-03-01", "%%%さん、おはよう☀️") for i in range(40)]
    msgs += [tm(100 + i, "2026-03-02", "ねぇ%%%、おやすみ🌙") for i in range(5)]
    yt = rt.analyse_year(msgs)
    assert yt.name_forms["%%%さん"] == 40 and yt.name_forms["ねぇ%%%"] == 5
    mode = rt.address_mode(yt, nickname_messages=45)
    assert mode == rt.Address("nickname", ("%%%さん",), None, (40,))


def test_address_mode_nickname_by_share_without_a_counted_form() -> None:
    yt = rt.YearText(you_sentences=8)
    mode = rt.address_mode(yt, nickname_messages=5)
    # no counted form: the count is her messages using the nickname, never 0
    assert mode == rt.Address("nickname", ("%%%",), None, (5,))
    assert rt.address_mode(rt.YearText(you_sentences=9), nickname_messages=5) is None


def test_address_mode_pronoun_two_and_shift() -> None:
    nick = [tm(900 + i, "2026-01-05", "%%%、いってきます🚃") for i in range(3)]
    one = rt.analyse_year(nick + by_month({"あなた": {1: 10, 2: 10, 3: 10}}))
    assert rt.address_mode(one, nickname_messages=3) == rt.Address(
        "pronoun", ("あなた",), None, (30,)
    )
    two = rt.analyse_year(
        by_month(
            {
                "あなた": dict.fromkeys(range(1, 11), 3),
                "きみ": dict.fromkeys(range(1, 13), 1),
            }
        )
    )
    assert rt.address_mode(two, nickname_messages=0) == rt.Address(
        "two", ("あなた", "きみ"), None, (30, 12)
    )
    shift = rt.analyse_year(by_month(SHIFT_MONTHS))
    assert shift.pronouns == {"あなた": 50, "きみ": 32}
    assert rt.address_mode(shift, nickname_messages=0) == rt.Address(
        "shift", ("きみ", "あなた"), 4, (32, 50)
    )
    assert (
        rt.address_mode(
            rt.analyse_year([tm(1, "2026-01-01", "雨だね☔")]), nickname_messages=0
        )
        is None
    )


def test_pronouns_outside_quotes_once_a_month_per_message() -> None:
    yt = rt.analyse_year(
        [
            tm(1, "2026-02-01", "「きみに会いたい」って曲が好き🎵"),
            tm(2, "2026-02-02", "君は0から1になれって歌詞🎶"),
            tm(3, "2026-02-03", "君ときみと、ずっと一緒だよ💫"),
        ]
    )
    assert yt.pronouns == {"きみ": 2}
    assert yt.pronoun_months == {"きみ": {2: 1}}


def test_only_name_and_mata_ashita() -> None:
    qa = "✉ 好きな色は？\n→ 青！\n✉ 明日の予定は？\n→ また明日ね"
    yt = rt.analyse_year(
        [
            tm(1, "2026-02-01", "ねぇねぇ%%%〜", hour=22, minute=5),
            tm(2, "2026-02-01", "%%%おはよう"),
            tm(3, "2026-02-02", "  %%%" + "ー" * 30),
            tm(4, "2026-02-03", "また明日ね👋"),
            tm(5, "2026-02-03", "またあした！"),
            tm(6, "2026-02-04", qa),  # a Q&A post still counts for these
        ]
    )
    assert [o.key[1] for o in yt.only_name] == [1, 3]
    first = yt.only_name[0]
    assert (first.date, first.hour, first.minute, first.text) == (
        date(2026, 2, 1),
        22,
        5,
        "ねぇねぇ%%%〜",
    )
    assert yt.only_name[1].text == "%%%" + "ー" * 21
    assert yt.mata_ashita_days == 2


ASKS = [
    "%%%は今日なに食べたの？",
    "%%%は今日なに食べたの？",
    "あなたはお昼ごはん食べた？",
    "あなたはお昼ごはん食べた？",
    "きみは朝ごはん何食べた？",
    "きみは朝ごはん何食べた？",
    "きみはどっち派？",  # like
    "きみはどっち派？",
    "きみはどっち派？",
    "あなたの一日はどうだった？",  # day
    "あなたの一日はどうだった？",
    "あなたの一日はどうだった？",
]


def test_ask_summary() -> None:
    msgs = [tm(i, "2026-04-01", s) for i, s in enumerate(ASKS)]
    yt = rt.analyse_year(msgs)
    assert yt.ask_total == 12
    # Equal counts follow the order of ASK_TOPICS: day before like.
    assert rt.ask_summary(yt) == (12, [("eat", 6), ("day", 3), ("like", 3)])
    assert [ln.key[1] for ln in yt.ask_examples["day"]] == [9, 10, 11]
    assert rt.ask_summary(rt.analyse_year(msgs[:9])) is None


def test_asks_need_a_topic_and_skip_qa_posts() -> None:
    msgs = [tm(i, "2026-04-01", "%%%はどう思う？") for i in range(12)]
    msgs.append(tm(50, "2026-04-02", "%%%は何食べた？", qa=True))
    yt = rt.analyse_year(msgs)
    assert yt.ask_total == 12 and not yt.ask_topics
    assert rt.ask_summary(yt) is None


def test_ask_examples_cap_at_forty_and_need_a_short_key() -> None:
    msgs = [tm(i, "2026-04-01", "%%%は今日なに食べたの？") for i in range(45)]
    msgs.append(tm(99, "2026-04-02", "%%%ご飯？"))  # key of 5 characters
    yt = rt.analyse_year(msgs)
    assert yt.ask_topics["eat"] == 46 and len(yt.ask_examples["eat"]) == 40


def care(start: int, n: int, text: str) -> list[rt.TextMessage]:
    return [tm(start + k, f"2026-06-{1 + k:02d}", text) for k in range(n)]


def test_reminders_rank_by_count_times_weight() -> None:
    msgs = (
        care(100, 3, "%%%、明日は傘を持っていってね☔")
        + care(200, 5, "あなたも今日は早く寝てね🌙")
        + care(300, 3, "%%%、水分をこまめにとってね💧")
    )
    yt = rt.analyse_year(msgs)
    got = rt.reminders(yt)
    assert [(r.topic, r.count) for r in got] == [
        ("umbrella", 3),
        ("water", 3),
        ("sleep", 5),
    ]
    assert got[0].line.text == "%%%、明日は傘を持っていってね☔"
    assert rt.reminders(rt.analyse_year(msgs[:8])) == []  # two topics only


def test_reminders_requests_promo_ties_and_examples() -> None:
    msgs = (
        care(100, 2, "%%%、明日は傘を持っていってね☔")
        + care(110, 1, "明日は雨だから傘を忘れないようにね")  # a request: counts
        + care(120, 1, "傘を持ったグッズの発売が決まったよ、%%%もチェックしてね")
        + care(200, 5, "あなたも今日は早く寝てね🌙")
        + care(300, 3, "%%%、温かくして過ごしてね🧣")
        + care(400, 3, "水分をちゃんととってね")  # requests only: no example
    )
    yt = rt.analyse_year(msgs)
    assert yt.care_counts["umbrella"] == 3 and yt.care_counts["water"] == 3
    assert [ln.key[1] for ln in yt.care_examples["umbrella"]] == [100, 101]
    got = rt.reminders(yt)
    # sleep and warm tie at 7.5: the higher count goes first.
    assert [r.topic for r in got] == ["umbrella", "sleep", "warm"]


def test_reminders_skip_an_example_like_one_already_used() -> None:
    msgs = (
        care(100, 3, "%%%、傘を持って温かくしてね☔")  # umbrella and warm
        + care(200, 3, "%%%、水分をこまめにとってね💧")
        + care(400, 3, "%%%、無理しないで休んでね🍵")  # easy and sleep
    )
    yt = rt.analyse_year(msgs)
    assert yt.care_counts["warm"] == 3 and yt.care_counts["sleep"] == 3
    # warm and sleep only have lines already shown for umbrella and easy.
    got = rt.reminders(yt)
    assert [r.topic for r in got] == ["umbrella", "water", "easy"]


@pytest.mark.parametrize(
    ("caption", "weight"),
    [
        ("%%%にだけ見せるね", 2),
        ("%%%に送るね", 1),
        ("いつか%%%に見せられるように", 0),
        ("%%%に見せるね" + "あ" * 62, 0),
        ("みんなに見せるね", 0),
        ("%%%にだけ見せるね、写真集の特典です", 0),
        ("%%%どうかな", 0),
        ("％％％にだけ見せるね", 2),
    ],
)
def test_gift_weight(caption: str, weight: int) -> None:
    assert rt.gift_weight(caption) == weight


def test_clip_text() -> None:
    assert rt.clip_text("おはよう\n\n今日も晴れ☀️\nいってきます") == (
        "おはよう\n今日も晴れ☀️\nいってきます"
    )
    five = "いち\nに\nさん\nよん\nご"
    assert rt.clip_text(five) == "いち\nに\nさん\nよん…"
    assert rt.clip_text("あ" * 100) == "あ" * 84 + "…"
    assert rt.clip_text("い" * 50 + "\n" + "う" * 50) == "い" * 50 + "…"
    assert rt.clip_text("え\r\nお", limit=10, lines=1) == "え…"


def test_reminders_cap_at_four() -> None:
    msgs = (
        care(100, 3, "%%%、明日は傘を持っていってね☔")
        + care(200, 3, "%%%、水分をこまめにとってね💧")
        + care(300, 3, "%%%、温かくして過ごしてね🧣")
        + care(400, 3, "あなたは頑張りすぎないでね🍀")
        + care(500, 3, "あなたも今日は早く寝てね🌙")
    )
    got = rt.reminders(rt.analyse_year(msgs))
    assert [r.topic for r in got] == ["umbrella", "water", "warm", "easy"]


@pytest.mark.parametrize(
    ("text", "kind"),
    [
        ("君の笑顔が見たいな🌸", "kun_only"),  # 君 alone: a title word or someone else
        ("君は0から1になれ", "none"),  # ADDR_YOU's lyric exception
        ("きみの笑顔が見たいな🌸", "plain"),
        ("あなたの笑顔が見たいな🌸", "plain"),
        ("%%%の笑顔が見たいな🌸", "plain"),
        ("％％％の笑顔が見たいな🌸", "plain"),
        ("君ときみの歌を聴いてね🎧", "plain"),  # 君 and きみ
        ("「きみと夏」を聴いてね🎧", "none"),  # the kana word is in a title
        ("『%%%へ』という曲だよ", "none"),  # the slot is in quotes
        ("「きみ」と君", "kun_only"),
        ("今日は晴れたね☀️", "none"),
    ],
)
def test_you_word(text: str, kind: str) -> None:
    assert rt.you_word(text) == kind


def test_a_pronoun_below_the_floor_is_not_stated() -> None:
    # four messages of きみ: too few to say she calls the fan so
    yt = rt.analyse_year(by_month({"きみ": {3: 4}}))
    assert yt.pronouns == {"きみ": 4}
    assert rt.address_mode(yt, nickname_messages=0) is None
    five = rt.analyse_year(by_month({"きみ": {3: 5}}))
    assert rt.address_mode(five, nickname_messages=0) == rt.Address(
        "pronoun", ("きみ",), None, (5,)
    )


def test_a_second_form_below_the_floor_gives_pronoun_not_two() -> None:
    yt = rt.analyse_year(by_month({"きみ": {3: 6}, "あなた": {4: 2}}))
    assert rt.address_mode(yt, nickname_messages=0) == rt.Address(
        "pronoun", ("きみ",), None, (6,)
    )


def test_the_floor_counts_messages_not_uses() -> None:
    # three messages, each with the word twice: six uses, three messages
    msgs = [tm(i, f"2026-03-0{i}", "きみと、きみの毎日に🌷") for i in (1, 2, 3)]
    yt = rt.analyse_year(msgs)
    assert yt.pronouns == {"きみ": 6}
    assert rt.address_mode(yt, nickname_messages=0) is None


def test_a_pronoun_inside_a_word_is_not_counted() -> None:
    yt = rt.analyse_year(
        [
            tm(1, "2026-02-01", "最近この曲が好きみたい🎵"),
            tm(2, "2026-02-02", "山田君と話したよ"),
            tm(3, "2026-02-03", "がんばるきみを見てるよ"),
        ]
    )
    assert yt.pronouns == {"きみ": 1}
    assert yt.you_sentences == 1


def test_notes_count_only_plain_lines_toward_the_cap() -> None:
    kun = [
        "君の笑顔を思い出してがんばれた",
        "君に出会えて本当によかったと思う",
        "君がいるから明日もがんばれるんだ🌸",
    ]
    msgs = [tm(200 + i, "2026-06-01", s) for i, s in enumerate(kun)]
    msgs += [tm(i, "2026-07-01", s) for i, s in enumerate(TO_YOU)]
    yt = rt.analyse_year(msgs)
    assert all(rt.you_word(n.text) == "plain" for n in yt.notes)
    assert len(yt.notes) == 12


def test_mata_ashita_counts_evenings_only() -> None:
    yt = rt.analyse_year(
        [
            tm(1, "2026-02-01", "また明日ね👋", hour=9),  # a morning: not counted
            tm(2, "2026-02-02", "また明日ね👋", hour=16, minute=59),
            tm(3, "2026-02-03", "また明日ね👋", hour=23, minute=10),
            tm(4, "2026-02-05", "またあした！", hour=1, minute=30),  # Feb 4's night
            tm(5, "2026-02-04", "またあした！", hour=17),  # the same evening
            tm(6, "2026-02-06", "またあした！", hour=4, minute=59),  # Feb 5
        ]
    )
    assert yt.mata_ashita_days == 3


def test_a_starred_sentence_scoring_zero_or_less_lands_in_starred_low() -> None:
    plain = rt.analyse_year([tm(1, "2026-03-01", "こんにちは")])
    starred = rt.analyse_year([tm(1, "2026-03-01", "こんにちは", fav=True)])
    assert plain.starred_low == [] and plain.candidates == []
    assert starred.candidates == []
    (low,) = starred.starred_low
    assert (low.text, low.key, low.favorited) == ("こんにちは", (ROOM, 1), True)
    assert low.score <= 0 and low.sig == "こんにちは"
    # everything else of the pass is as without the star
    assert starred.sentences == plain.sentences == []
    assert starred.sig == plain.sig and starred.notes == plain.notes


def test_a_rejected_starred_sentence_is_not_in_starred_low() -> None:
    yt = rt.analyse_year([tm(1, "2026-03-01", "✉ %%%に会いたい", fav=True)])
    assert yt.starred_low == [] and yt.candidates == []


def test_poster_sig_max_is_the_pick_upper_bound() -> None:
    assert rt.POSTER_SIG_MAX == 64
