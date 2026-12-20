"""Word lists and patterns for the Recap 2.0 text engine (spec Appendix A).

Pure data: no matching logic lives here. Most patterns are matched against
NFKC-normalised text (``heart.nfkc``), where the full-width ``％％％`` is
already ``%%%``. ``SPLIT``, ``WORDY``, ``QUOTE_BLOCK`` and ``MATA_ASHITA`` run
on the text as written, so ``SPLIT`` and ``WORDY`` list the full-width ``％``
beside ``%``. ``%%%`` is the service's placeholder
for the owner's nickname and is matched literally (``NICK``,
``ONLY_NAME_NICK``); the real nickname never reaches this module.

These lists are deliberately separate from ``lexicon``: that module feeds
``index.INDEX_VERSION``, so editing it would rebuild every cached index row.
``fingerprint()`` versions this module instead (it is folded into the recap
cache key by ``recap``).
"""

from __future__ import annotations

import hashlib
import re

from backend.services.memories import lexicon

CONT_END: re.Pattern[str] = re.compile(
    r"(?:[にをがはでとのもへて、,]|から|けど|って|し|たり|ので|より|まで|など|とか|ような|という)$"
)
SPLIT: re.Pattern[str] = re.compile(
    r"(?<=[。!?！？])(?![。!?！？])|(?<=[…‥])(?=[぀-ヿ㐀-鿿%％A-Za-z])"
    r"|(?<=\.\.)(?=[぀-ヿ㐀-鿿%％A-Za-z])"
)
LEAD_MARK: re.Pattern[str] = re.compile(
    r"^\s*([✉📩💌🐱🍥🌸🌟⭐️☆★■□◆◇●○・▶▷❶-❿①-⑳Q]|[0-9]{1,2}[.)、:])"
)
ANSWER: re.Pattern[str] = re.compile(r"^\s*(?:→|➡|⇨|⇒|A(?![a-zA-Z])|A[.:：])")
FAN_LINE: re.Pattern[str] = re.compile(r"^\s*(?:✉|📩|💌|Q(?![a-zA-Z]))")
PROMO_EXTRA = (
    r"ブログ|更新しました|アーカイブ|見逃し|TVer|YouTube|インスタ|SHOWROOM|オンエア"
    r"|お知らせ|出演|登場|掲載|配信"
)
PROMO: re.Pattern[str] = re.compile(lexicon.PROMO_WORDS_PATTERN + "|" + PROMO_EXTRA)
EVENT: re.Pattern[str] = re.compile(
    r"ミーグリ|リアミ|ライブ|配信|公演|イベント|サイン会|部|番組|さん(?:に|、)?出演|ひな誕祭"
    r"|フェス|ツアー|収録|撮影"
)
QUOTED: re.Pattern[str] = re.compile(r"[「『][^」』]*(?:[」』]|$)")
CTX_START: re.Pattern[str] = re.compile(
    r"^(?:ということで|なので|だから|でも|それで|そして|あと|ちなみに|そんな|それ[はがをにも]"
    r"|これ[はがをにも]|その|という|って|けど|ので|まぁ|まあ)"
)
# The second-person words. A kana きみ counts only when
# something that ends a word follows it: a particle kana, one of the listed
# endings, a character that is not hiragana, katakana, kanji or ー (a mark, a
# space, an emoji, a Latin letter), or the end of the text, so 好きみたい,
# 大好きみんな, きみどり and ゆきみだいふく are not the fan. Nothing is required
# before it: a verb or adjective may modify it (がんばるきみを). A bare 君 also
# needs no name character before it (山田君, ユウ君: an honorific for someone
# else; %%%君: her name form for the fan, counted as the name, not the pronoun)
# and the same end, or 達; ``(?!は0)`` keeps out a song title.
_WORD_CHAR = r"\u3041-\u309f\u30a1-\u30fa\u30fc-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff々〆"
_YOU_END = (
    r"(?=[はがをにのもへとでや]|って|たち|だけ|こそ|より|から|しか|じゃ|なら"
    r"|だよ|だね|だか|だっ|です|さえ|まで|とか|なの|[^" + _WORD_CHAR + r"]|$)"
)
_KIMI = r"きみ" + _YOU_END
_KUN = (
    r"(?<![\u30a1-\u30fa\u30fc\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff々A-Za-z0-9%％])"
    r"君(?!は0)(?:" + _YOU_END + r"|(?=達))"
)
ADDR_YOU: re.Pattern[str] = re.compile(r"%%%|あなた|" + _KIMI + "|" + _KUN)
ADDR_ALL: re.Pattern[str] = re.compile(
    r"みんな|皆さん|みなさん|みなさま|皆様|おひさま|Buddies|ファンの"
)
LOVE: re.Pattern[str] = re.compile(
    r"大好き|だいすき|だ[ぁあー〜~]+いすき|大すき|愛してる|好きだよ|すきだよ|好きです|すきです"
)
THIRD: re.Pattern[str] = re.compile(
    r"(?:(?<!%%%)(?:ちゃん|くん|さん|先輩|(?<!疲れ)様)|「[^」]+」|[ァ-ヶー]{2,}|(?:ダンス|声|曲"
    r"|歌|味|匂い|絵文字|時間|ところ|お菓子|ご飯|食べ物|フルーツ|ジュース))"
    r"(?:の?こと)?(?:が|も|は)?[^。!?\n、,%]{0,6}?(?:大好き|だいすき|大すき|好き)"
    r"|(?:大好き|だいすき|大すき|好き)な(?![のんよぁあー〜~])"
)
THANK_REL: re.Pattern[str] = re.compile(
    r"(?:いて|支えて|応援して|見つけて|出会って|選んで|待ってて|待って|そばにいて|見て|読んで"
    r"|聞いて|褒めて|来て|会いに来て|好きでいて|味方でいて)(?:くれて|くださって|くださり"
    r"|下さって)|出会えて|会えて"
)
OKAGE: re.Pattern[str] = re.compile(r"おかげ|お陰")
THANKS: re.Pattern[str] = re.compile(r"ありがとう|ありがと|感謝")
PRESENCE: re.Pattern[str] = re.compile(
    r"そばに|傍に|隣に|となりに|一緒に|味方|ずっと|ずーっと|これからも|いつまでも|離れ|いなくなら"
)
WISH: re.Pattern[str] = re.compile(
    r"会いたい|会いたす|あいたい|話したい|待ってて|待っててね|待ってる|忘れないで|見ててね"
    r"|見守って|いてほしい|いて欲しい|いてね|来てね|甘えて"
)
CARE: re.Pattern[str] = re.compile(
    r"無理しないで|無理せず|体調|ゆっくり休|温かくして|あったかくして|気をつけて|えらい"
    r"|頑張ってる|頑張っている|お疲れ様|おつかれさま|自分のこと(?:を|も)?大切"
)
VOW: re.Pattern[str] = re.compile(
    r"幸せにする|幸せにしたい|幸せにでき|恩返し|頑張るから|届けるね|届けたい|守る|約束|誓"
    r"|笑顔にしたい|笑顔にする|楽しませ"
)
VULN: re.Pattern[str] = re.compile(
    r"悔し|不安|泣い|涙|怖い|こわい|寂し|さみし|弱音|本音|正直|落ち込"
)
JOY: re.Pattern[str] = re.compile(
    r"嬉しい|うれしい|幸せ|しあわせ|楽しかった|救われ|頑張れた|頑張れる|元気(?:が|を)?(?:出|もら)"
)
REFLECT: re.Pattern[str] = re.compile(
    r"私は|私の|気持ち|思って|伝え|本当に|正直|これから|ここから"
)
LETTER_PROMO: re.Pattern[str] = re.compile(r"完売|受付|申し込み|応募|当選")
THIRD_HON: re.Pattern[str] = re.compile(
    r"(?<!%%%)(?<!みな)(?<!皆)(?<!お客)(?<!お母)(?<!お父)(?:さん|先輩)"
)
NAME_FORM: re.Pattern[str] = re.compile(
    r"(ねぇねぇ|ねえねえ|ねーねー|ねぇ|ねえ|ねー|ねね)?[、,\s]*%%%(さん|ちゃん|くん|君|様|たん|氏)?"
)
PRONOUN: re.Pattern[str] = re.compile(_KIMI + "|" + _KUN + "|あなた")
# The form きみ of the ``you`` slide inside one of her lines (きみ or 君).
YOU_KIMI: re.Pattern[str] = re.compile(_KIMI + "|" + _KUN)
ASK_TOPICS: dict[str, re.Pattern[str]] = {
    "eat": re.compile(r"食べ|ご飯|ごはん|ランチ|朝ごはん|夜ご飯|お昼|夕飯"),
    "day": re.compile(r"どんな(一日|1日|日)|どうだった|元気|調子"),
    "doing": re.compile(r"何して|なにして|何する|なにする|何をして|予定"),
    "sleep": re.compile(r"寝|ねむ|眠|起き"),
    "watch": re.compile(r"見た|観た|みた|見てくれ|観てくれ|聴い|聞い|読ん"),
    "like": re.compile(r"好き|すき|派|どっち|どれ|どの"),
}
CARE_TOPICS: dict[str, re.Pattern[str]] = {
    "umbrella": re.compile(r"傘(を|は|も|が)?(持|忘れ|さし|必要|いる)|折りたたみ傘"),
    "warm": re.compile(
        r"(暖かく|あったかく|温かく)(して|する|ね)|風邪(ひか|引か|に気|には気)|冷え(ない|て)"
    ),
    "water": re.compile(r"水分|熱中症"),
    "sleep": re.compile(
        r"早く寝|ゆっくり休|休んでね|寝てね|寝なさい|いっぱい寝|よく寝"
    ),
    "easy": re.compile(
        r"無理しない|無理せず|無理は(しない|禁物)|頑張りすぎ|がんばりすぎ|頑張らなくて"
    ),
    "monday": re.compile(r"月曜.*(頑張|がんば|ファイト|偉い|えらい|お疲れ|憂鬱|味方)"),
    "side": re.compile(r"味方|応援して(る|ます|いる)|そばにいる(よ|から|ね)"),
    "health": re.compile(r"体調.{0,8}気をつけ|お身体|ご自愛"),
}
REQUEST: re.Pattern[str] = re.compile(
    r"てね|でね|なさい|ように|んだよ|なよ|ましょう|ください|からね"
)
MATA_ASHITA: re.Pattern[str] = re.compile(r"また明日|またあした")
# Collective quiet day (§7.3): a cause word in her next message after a day
# of restraint (自粛). Four groups, joined into one pattern below.
_CAUSE_DISASTER = r"地震|余震|震度|津波|台風|豪雨|洪水|噴火|災害|被災|避難"
_CAUSE_INCIDENT = r"事故|事件|火災|墜落|爆発"  # an accident or incident
_CAUSE_MOURNING = r"訃報|ご冥福|お悔やみ|追悼|哀悼|黙祷|黙とう|逝去|亡くなら"
_CAUSE_RESTRAINT = r"自粛|お見舞い"  # the restraint itself
# Deliberately not cause words: everyday words that an ordinary message after a
# day off carries (無事, 心配, 不安, 祈, 送れなくて, 控え, 大雨, 大雪, 停電);
# with them one member's day off would read as a collective pause.
QUIET_CAUSE: re.Pattern[str] = re.compile(
    "|".join((_CAUSE_DISASTER, _CAUSE_INCIDENT, _CAUSE_MOURNING, _CAUSE_RESTRAINT))
)
# The fan for sure: her name slot or a kana second-person word (きみ with its
# end, as above). A bare 君 is left out even with its guard: it is also the
# "you" of song titles and lyrics, which an unquoted title does not strip. Used
# where a sentence promises the line is to the fan: the gift captions and the
# notes.
ADDR_YOU_PLAIN: re.Pattern[str] = re.compile(r"%%%|あなた|" + _KIMI)
GIFT_GIVE: re.Pattern[str] = re.compile(
    r"見せ|みせ|あげる|あげちゃう|プレゼント|だけ|壁紙|限定|特別|内緒|ないしょ|秘密|ひみつ"
    r"|おすそわけ|お裾分け|送るね|送っちゃ|どうかな|似合"
)
# The fan in a gift caption: her name slot or あなた with an optional suffix,
# きみ with its end (a きみ before さん / ちゃん / くん is a name), or 君 with
# its guard (never inside a name: 山田君 is not the fan).
_N = r"(?:(?:%%%|あなた)(?:さん|ちゃん|くん)?|" + _KIMI + "|" + _KUN + ")"
_MID = r"[^。！？!?\n]"
G_STRONG: re.Pattern[str] = re.compile(
    rf"{_N}にだけ|{_N}だけ(?:に|の)|壁紙|{_N}に(?:可愛い|かわいい)って思われた"
    rf"|{_N}(?:に|へ)(?:は|も)?{_MID}{{0,14}}?(?:見せたかった|みせたかった|お見せ|見せちゃう"
    rf"|みせちゃう|見せるね|みせる(?!ら)|プレゼント|おすそわけ|お裾分け|あげちゃう)"
    rf"|{_N}に{_MID}{{0,12}}?(?:見て|みて)(?:ほし|欲し)"
)
G_MED: re.Pattern[str] = re.compile(
    rf"{_N}(?:に|へ)(?:は|も)?{_MID}{{0,14}}?(?:送っちゃ|送るね|あげる)|特別に.{{0,3}}{_N}"
    rf"|{_N}に{_MID}{{0,12}}?(?:見て|みて)もらいた|似合って(?:る|ます)?(?:かな|？|\?)"
)
G_NOT: re.Pattern[str] = re.compile(
    r"あとで|いつか|できたら|よく|成長|見せられる|みせられる|ように"
)

# Helper patterns used by the text primitives (not part of the validated
# preview set).
WORDY: re.Pattern[str] = re.compile(r"[぀-ヿ㐀-鿿A-Za-z0-9%％]")
QUOTE_BLOCK: re.Pattern[str] = re.compile(r"[「『][^」』]*?(?:[」』]|\n\s*\n|\Z)")
NICK: re.Pattern[str] = re.compile(r"%%%")
PHRASE_STOP: re.Pattern[str] = re.compile(
    r"https?://|ご覧ください|ありがとうございました|よろしくお願い|お知らせ"
)
NAME_SUFFIX: re.Pattern[str] = re.compile(r"%%%(?:さん|ちゃん|くん)?")
# The name and its suffixes, removed before testing for an only-name message.
ONLY_NAME_NICK: re.Pattern[str] = re.compile(r"%%%(?:さん|ちゃん|くん|たん)?")
ONLY_NAME_FILLER: re.Pattern[str] = re.compile(
    r"(ねぇ|ねえ|ねー|ねね|ね|おーい|おい|ー|っ|よ|や|な|あ|の)+"
)
URL: re.Pattern[str] = re.compile(r"https?://|www\.")
# One kana or kanji character (a phrase needs three besides the name).
KANA_KANJI: re.Pattern[str] = re.compile(r"[぀-ヿ㐀-鿿]")

# Weight of each ``CARE_TOPICS`` key when scoring a reminder (keys match).
CARE_WEIGHTS: dict[str, float] = {
    "umbrella": 3.0,
    "water": 3.0,
    "warm": 2.5,
    "monday": 2.0,
    "easy": 2.0,
    "sleep": 1.5,
    "health": 1.2,
    "side": 1.0,
}

# The line the service posts when a member enters a room; never her words.
SYSTEM_LINE = "入室しました"


def _compute_fingerprint() -> str:
    """SHA-256 over every upper-case module constant, first 12 hex chars.

    A pattern counts as its source and flags, a dict as its items in order
    (a pattern value again as source and flags), anything else as its
    ``repr``. Names are sorted, so reordering the definitions does not change
    the hash; any pattern, table, word or weight edit does, and so does
    reordering a dict's entries. Comments and docstrings are not hashed.
    """
    parts: list[str] = []
    for name in sorted(globals()):
        if not name.isupper():
            continue
        value = globals()[name]
        if isinstance(value, re.Pattern):
            value = (value.pattern, value.flags)
        elif isinstance(value, dict):
            value = [
                (k, (v.pattern, v.flags) if isinstance(v, re.Pattern) else v)
                for k, v in value.items()
            ]
        parts.append(f"{name}={value!r}")
    return hashlib.sha256("\n".join(parts).encode("utf-8")).hexdigest()[:12]


_FINGERPRINT = _compute_fingerprint()


def fingerprint() -> str:
    """The word lists' version, computed once at import."""
    return _FINGERPRINT
