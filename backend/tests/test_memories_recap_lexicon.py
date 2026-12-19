"""Recap 2.0 word lists (``recap_lexicon``)."""

from __future__ import annotations

import re
import unicodedata

import pytest

from backend.services.memories import index as mi
from backend.services.memories import lexicon
from backend.services.memories import recap_lexicon as rl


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


def test_helper_patterns_and_system_line():
    assert rl.WORDY.search("あ") and not rl.WORDY.search("🌸!!")
    assert rl.QUOTE_BLOCK.search("彼が「ありがとう」と言った😊")
    assert rl.NICK.search("%%%ちゃん") and rl.NAME_SUFFIX.search("%%%ちゃん")
    assert rl.PHRASE_STOP.search("ご覧ください📣")
    assert rl.ONLY_NAME_FILLER.fullmatch("ねぇー")
    assert rl.ONLY_NAME_NICK.sub("", "ねぇ%%%たん%%%") == "ねぇ"
    assert rl.URL.search("見てね https://example.com")
    assert len(rl.KANA_KANJI.findall("%%%さんOK🌸今日")) == 4
    assert rl.SYSTEM_LINE == "入室しました"


def test_fingerprint_is_stable_and_sensitive(monkeypatch):
    a = rl.fingerprint()
    assert re.fullmatch(r"[0-9a-f]{12}", a) and a == rl.fingerprint()
    monkeypatch.setattr(rl, "WISH", re.compile("会いたい"))
    assert rl._compute_fingerprint() != a


def test_index_version_does_not_depend_on_this_module():
    # The memory index is versioned from ``lexicon`` only; importing the recap
    # word lists must neither change INDEX_VERSION nor be reachable from it.
    assert "recap_lexicon" not in vars(mi)
    assert "recap_lexicon" not in mi._lexicon_fingerprint.__code__.co_names
    before = mi.INDEX_VERSION
    import importlib

    importlib.reload(rl)
    assert mi.INDEX_VERSION == before
    assert mi._lexicon_fingerprint() in before


def test_quiet_cause_reaches_every_grave_cause():
    from backend.services.memories import heart

    for text in (
        "大きな地震があったけど大丈夫？",  # disaster
        "台風が近づいているから気をつけてね",
        "近くで事故があって驚いたよ",  # accident or incident
        "悲しい訃報に言葉がありません",  # mourning
        "心からご冥福をお祈りします",
        "昨日は更新を自粛していました",  # restraint itself
        "被災された方にお見舞い申し上げます",
    ):
        assert rl.QUIET_CAUSE.search(heart.nfkc(text)), text
    # a compatibility form folds through nfkc (⾃ is the Kangxi radical)
    assert not rl.QUIET_CAUSE.search("⾃粛します")
    assert rl.QUIET_CAUSE.search(heart.nfkc("⾃粛します"))
    assert not hasattr(rl, "DISASTER")


def test_quiet_cause_skips_everyday_words_after_a_day_off():
    for text in (
        "控えめに言って最高",
        "昨日は送れなくてごめんね",
        "無事に終わりました",
        "大雨だったね",
        "停電してびっくりした",
        "ちょっと心配だったけど大丈夫",
    ):
        assert not rl.QUIET_CAUSE.search(text), text


# Invented text only. A kana きみ inside another word, or a 君 after a name,
# is not the fan (spec Appendix A, the pronoun's end and the 君 guard).
NOT_YOU = (
    "最近この曲が好きみたい",
    "続きみたいな感じ",
    "大好きみんな",
    "きみどり色のペン",
    "ゆきみだいふく食べた",
    "さっきみーぐり終わった",
    "すきみくさん",
    "山田君と話した",
    "ユウ君",
)
YOU = (
    "きみは",
    "きみに",
    "きみのこと",
    "ねぇきみ、",
    "がんばるきみを",
    "きみ！",
    "きみしか",
    "きみたち",
    "君が好き",
    "そんな君に",
    "君達",
)


@pytest.mark.parametrize("text", NOT_YOU)
def test_a_pronoun_inside_another_word_is_not_the_fan(text: str) -> None:
    from backend.services.memories import heart

    norm = heart.nfkc(text)
    for pattern in (rl.ADDR_YOU, rl.PRONOUN, rl.ADDR_YOU_PLAIN, rl.YOU_KIMI):
        assert not pattern.search(norm), (pattern.pattern, text)


@pytest.mark.parametrize("text", YOU)
def test_a_pronoun_with_an_end_is_the_fan(text: str) -> None:
    from backend.services.memories import heart

    norm = heart.nfkc(text)
    assert rl.ADDR_YOU.search(norm) and rl.PRONOUN.search(norm)
    assert rl.YOU_KIMI.search(norm)
    if "君" not in text:  # a bare 君 is never "the fan for sure"
        assert rl.ADDR_YOU_PLAIN.search(norm)
    else:
        assert not rl.ADDR_YOU_PLAIN.search(norm)


def test_the_kana_pronoun_ends_at_a_mark_a_latin_letter_or_the_text() -> None:
    for text in ("きみ", "きみ🌸", "きみ OK", "きみA", "きみ\nまたね", "きみ…"):
        assert rl.PRONOUN.search(text), text
    for text in ("きみー", "きみカ", "きみ様"):
        assert not rl.PRONOUN.search(text), text


def test_the_gift_name_slot_needs_the_same_end() -> None:
    assert rl.G_STRONG.search("きみにだけ見せるね")
    assert rl.G_STRONG.search("君にだけ見せるね")
    assert not rl.G_STRONG.search("好きみたいにだけ")


def test_a_gift_caption_takes_a_bare_kanji_you_only_with_its_guard() -> None:
    # Invented lines: 君 inside a name (山田君) is not the fan.
    assert not rl.G_STRONG.search("山田君にだけ見せるね")
    assert not rl.G_MED.search("山田君に送るね")
    assert rl.G_STRONG.search("君にだけ見せるね")
    assert rl.G_STRONG.search("きみにだけ見せるね")


def test_her_name_form_with_kun_is_not_the_pronoun() -> None:
    # Invented lines: %%%君 is the fan's name with a suffix, not the pronoun 君.
    # The patterns run on NFKC text; the raw full-width form is checked too.
    for raw in ("%%%君がいてくれて", "％％％君がいてくれて"):
        text = unicodedata.normalize("NFKC", raw)
        assert not rl.PRONOUN.search(text), raw
        assert not rl.PRONOUN.search(raw), raw
        assert rl.ADDR_YOU.search(text), raw
    assert rl.PRONOUN.search("君がいてくれて")
