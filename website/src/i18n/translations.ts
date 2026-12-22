/**
 * Every user-facing string on the site, in the four page languages.
 *
 * Feature names are the app's own words (SakaDesk frontend/src/i18n/locales): Messages
 * `common.messages`, Blogs `common.blogs`, Media `media.title`, Search `search.title`,
 * Memories `memories.home.title`, On This Day `memories.onThisDay.title`, Album
 * `memories.home.album`, Member memories `memories.home.memoir`, Favorites
 * `memories.home.favorites`, Voice radio `memories.home.radio`, Calendar
 * `memories.home.calendar`, Year recap `recap.player.label`, My year `memories.paper.myYear`,
 * the recap title `recap.entry.heading`, the first slide's caption
 * `recap.opening.starsNarration`, the player's controls `recap.player.{prev,next,pause,play}`
 * and the poster styles `recap.poster.style.*`.
 *
 * Inline markup: `[[<lang>|text]]` renders `<span lang="<lang>">text</span>` (see `rich` in
 * ./utils.ts), for words in another language inside a sentence. `{version}`, `{current}`
 * and `{total}` are filled in by the components.
 */
export const languages = {
  en: 'English',
  ja: '日本語',
  'zh-tw': '繁體中文',
  'zh-cn': '简体中文',
} as const;

export type Lang = keyof typeof languages;

export const defaultLang: Lang = 'en';

/** The BCP 47 tag of each page (the `lang` attribute, `hreflang`, the capture locale). */
export const htmlLang: Record<Lang, string> = {
  en: 'en',
  ja: 'ja',
  'zh-tw': 'zh-TW',
  'zh-cn': 'zh-CN',
};

/** `og:locale` of each page. */
export const ogLocale: Record<Lang, string> = {
  en: 'en_US',
  ja: 'ja_JP',
  'zh-tw': 'zh_TW',
  'zh-cn': 'zh_CN',
};

type Dict = Record<string, string>;

const en: Dict = {
  'skip': 'Skip to the content',
  'og.alt': 'SakaDesk: the title “Keep every word they sent you.” beside the Memories home of the app',
  'punct.colon': ': ',

  'nav.label': 'Main',
  'nav.home': 'SakaDesk, to the top of the page',
  'nav.archive': 'Archive',
  'nav.memories': 'Memories',
  'nav.recap': 'Year recap',
  'nav.privacy': 'Privacy',
  'nav.faq': 'FAQ',
  'nav.download': 'Download',
  'nav.menu': 'Menu',
  'nav.language': 'Language',

  'hero.eyebrow': 'SAKADESK ・ FOR WINDOWS',
  'hero.title': 'Keep every word they sent you.',
  'hero.body':
    'SakaDesk saves your Nogizaka46, Sakurazaka46, Hinatazaka46 and Yodel messages to your own PC, with their photos, videos, voice messages and letters, and gives you a place to read them again.',
  'hero.download': 'Download for Windows',
  'hero.github': 'View on GitHub',
  'hero.meta': 'v{version} ・ Free ・ Open source',
  'hero.note': 'An unofficial app. You sign in with your own subscriptions.',

  'archive.eyebrow': 'ARCHIVE',
  'archive.title': 'Four services in one window.',
  'archive.services': 'The four services',
  'archive.tabs': 'Screens of the archive',
  'tab.messages.label': 'Messages',
  'tab.messages.body':
    'Every chat the way it arrived: text, photos, videos, voice and letters. Unread messages stay covered until you open them.',
  'tab.media.label': 'Media',
  'tab.media.body':
    'One member’s photos, videos and voice messages in one gallery. Open any of them, or jump back to the message it came with.',
  'tab.blogs.label': 'Blogs',
  'tab.blogs.body':
    'The three groups’ latest blog posts in one feed, with a reader made for long posts. A full offline backup is there if you want one.',
  'tab.search.label': 'Search',
  'tab.search.body': 'One box for messages and blogs. Type in kanji, kana or romaji.',
  'archive.fact1.lead': 'It syncs by itself.',
  'archive.fact1.body':
    'SakaDesk checks for new messages on its own schedule and saves them with their media. If a download is interrupted, it carries on from where it stopped.',
  'archive.fact2.lead': 'It waits in the tray.',
  'archive.fact2.body':
    'A Windows notification for new messages, and when a voice message arrives, it rings like a call.',
  'archive.fact3.lead': 'Your letters, too.',
  'archive.fact3.body': 'The letters you sent are kept in the chat as well.',
  'archive.fact4.lead': 'Any day, by date.',
  'archive.fact4.body': 'A calendar opens any day of a chat, with Japanese holidays marked.',

  'memories.eyebrow': 'MEMORIES',
  'memories.title': 'A place to read them again.',
  'memories.body':
    'Memories lays your archive on warm paper and brings back what you might not have gone looking for.',
  'card.otd.name': 'On this day, years ago',
  'card.otd.body': 'What arrived on this day in earlier years.',
  'card.album.name': 'Album',
  'card.album.body': 'Every photo by month, on polaroids.',
  'card.binder.name': 'Member memories',
  'card.binder.body':
    'A binder of photocards for the milestones you shared, and a timeline month by month.',
  'card.favorites.name': 'Favorites',
  'card.favorites.body': 'The messages you starred, pinned to a cork board.',
  'card.calendar.name': 'Calendar',
  'card.calendar.body': 'Open any day and see it as it was.',
  'card.radio.name': 'Voice radio',
  'card.radio.body':
    'A late-night station that plays the voice messages you kept, with a sleep timer.',
  'memories.note': 'Leave a note on a day, and it comes back to you a year later.',

  'recap.eyebrow': 'YEAR RECAP ・ FROM DECEMBER 1',
  'recap.title': 'A year on the same slope',
  'recap.body':
    'Each December, SakaDesk tells the story of the year with each member: the first words, the day the most arrived, the twelve months, the voice messages, a letter. Earlier years stay on the shelf.',
  'player.label': 'Year recap',
  'player.carousel': 'slide show',
  'player.slide': 'slide',
  'player.prev': 'Previous',
  'player.next': 'Next',
  'player.pause': 'Pause',
  'player.play': 'Play',
  'player.progress': '{current} of {total}',
  'slide.recap-opening': 'The ones in your sky this year.',
  'slide.recap-cover': 'One story for each member.',
  'slide.recap-first-words': 'The first words of the year.',
  'slide.recap-her-day': 'The hours when the most arrived.',
  'slide.recap-year-map': 'The whole year on one map.',
  'slide.recap-months': 'Twelve months, one photo each.',
  'slide.recap-you': 'How often your name was called.',
  'slide.recap-voice': 'The voice messages, counted in minutes.',
  'slide.recap-letter': 'A letter, in the words that arrived.',
  'slide.recap-sentence': 'One line to close the year.',
  'recap.promise':
    'The recap is made on your PC by SakaDesk’s own fixed rules. No AI reads your messages, and nothing is uploaded.',
  'recap.posters':
    'Save the year as a poster in four styles, or one poster of your own year with everyone on it.',
  'recap.posters.label': 'Year posters',

  'privacy.eyebrow': 'ON YOUR PC',
  'privacy.title': 'It lives on your PC.',
  'privacy.stays': 'Stays on your PC',
  'privacy.leaves': 'Leaves your PC, and when',
  'privacy.stays1': 'Your messages, photos, videos, voice messages, letters and blogs, in a folder you choose.',
  'privacy.stays2': 'Your sign-in, kept by Windows Credential Manager, never in a plain file.',
  'privacy.stays3': 'Memories and the year recap: made on your PC.',
  'privacy.stays4': 'Your notes, settings and search index.',
  'privacy.leaves1.lead': 'The four services',
  'privacy.leaves1.body': 'to sign in and fetch what your subscriptions let you read.',
  'privacy.leaves2.lead': 'GitHub',
  'privacy.leaves2.body': 'to check for a new version, and to download it when you choose to update.',
  'privacy.leaves3.lead': 'A country lookup, once, when you sign in to Yodel',
  'privacy.leaves3.body': 'to tell you beforehand if you are outside Japan, where Yodel is offered.',
  'privacy.leaves4.lead': 'Only if you add your own API key',
  'privacy.leaves4.body':
    'voice transcription and translation send that message to Google Gemini or OpenAI. They stay off until you add a key.',
  'privacy.closing': 'The app has no analytics, no telemetry and no account of its own.',

  'also.eyebrow': 'ALSO',
  'also.title': 'And the small things.',
  'also1.lead': 'Five languages.',
  'also1.body': 'English, [[ja|日本語]], [[zh-TW|繁體中文]], [[zh-CN|简体中文]] and [[yue|廣東話]].',
  'also2.lead': 'Any size.',
  'also2.body': 'Make the whole interface larger or smaller, from 80 % to 150 %.',
  'also3.lead': 'Without a mouse.',
  'also3.body':
    'Works from the keyboard and with screen readers, and stays readable in Windows contrast themes.',
  'also4.lead': 'Quiet when you are busy.',
  'also4.body':
    'The call card stays silent during full-screen apps, presentations and Focus Assist.',
  'also5.lead': 'Careful updates.',
  'also5.body': 'SakaDesk checks an update against its own signature before installing it.',

  'download.title': 'Get SakaDesk',
  'download.body': 'Free and open source. For Windows.',
  'download.latest': 'Latest: v{version}',
  'download.release_notes': 'Release notes',
  'download.note':
    'The installer is not code-signed, so Windows SmartScreen may ask first: choose “More info”, then “Run anyway”.',

  'faq.eyebrow': 'FAQ',
  'faq.title': 'Questions',
  'faq1.q': 'Is SakaDesk official?',
  'faq1.a':
    'No. It is an independent, fan-made tool, not affiliated with or endorsed by any of the services. It uses your own account to read what your subscriptions already include.',
  'faq2.q': 'Is it within the Terms of Service?',
  'faq2.a':
    'That is for you to judge. Before you sign in, SakaDesk points you to each service’s terms. Please read them and use it at your own discretion.',
  'faq3.q': 'Do I need a subscription?',
  'faq3.a':
    'For messages, yes: your own paid subscription to each member. Blogs are public and need no sign-in.',
  'faq4.q': 'What happens to my archive if I stop subscribing?',
  'faq4.a': 'What is already saved stays on your PC.',
  'faq5.q': 'Is my account safe?',
  'faq5.a':
    'Your sign-in is kept by Windows Credential Manager, never in a plain file, and is sent only to the service it belongs to.',
  'faq6.q': 'Does SakaDesk use AI?',
  'faq6.a':
    'Memories and the year recap use none: they are made by fixed rules on your PC. Two optional features, voice transcription and translation, use Google Gemini or OpenAI with your own API key, and stay off until you add one.',
  'faq7.q': 'What does SakaDesk collect?',
  'faq7.a':
    'Nothing. The app has no analytics and no telemetry. This website counts page views and download clicks with Vercel Web Analytics.',
  'faq8.q': 'Is it free?',
  'faq8.a': 'Yes. SakaDesk is free and open source under the GPL-3.0 licence.',

  'footer.notice':
    'SakaDesk is an unofficial, fan-made tool. It is not affiliated with Nogizaka46, Sakurazaka46, Hinatazaka46, Yodel or their operators.',
  'footer.github': 'GitHub',
  'footer.license': 'GPL-3.0',
  'footer.languages': 'Languages',

  'shot.home.alt':
    'The Memories home in SakaDesk: this year’s recap, a message from this day a year ago, and cards for the album, member memories, favorites, voice radio and calendar',
  'shot.messages.alt': 'The Messages screen in SakaDesk: a chat with one member',
  'shot.media.alt': 'The Media gallery in SakaDesk: one member’s photos, videos and voice messages',
  'shot.blogs.alt': 'The Blogs feed in SakaDesk, with the latest posts',
  'shot.search.alt': 'Search in SakaDesk, with results from messages and blogs',
  'shot.otd.alt': 'On this day, years ago: what arrived on this date in earlier years',
  'shot.album.alt': 'The Album: photos by month, laid out as polaroids',
  'shot.binder.alt': 'Member memories: a binder of photocards',
  'shot.favorites.alt': 'Favorites: starred messages pinned to a cork board',
  'shot.calendar.alt': 'The Calendar in Memories: a month of days',
  'shot.radio.alt': 'Voice radio: a late-night station that plays saved voice messages',
  'shot.poster-sentence.alt': 'A year poster in the Sentence style',
  'shot.poster-title.alt': 'A year poster in the Title page style',
  'shot.poster-map.alt': 'A year poster in the Year map style',
  'shot.poster-months.alt': 'A year poster in the Twelve months style',
  'shot.poster-my-year.alt': 'The “My year” poster',
};

const ja: Dict = {
  'skip': '本文へ移動',
  'og.alt': 'SakaDesk のロゴと見出し「Keep every word they sent you.」、その横にアプリの「思い出」ホームの画面',
  'punct.colon': '：',

  'nav.label': 'メイン',
  'nav.home': 'SakaDesk、ページの先頭へ',
  'nav.archive': 'アーカイブ',
  'nav.memories': '思い出',
  'nav.recap': '一年の振り返り',
  'nav.privacy': 'プライバシー',
  'nav.faq': 'よくある質問',
  'nav.download': 'ダウンロード',
  'nav.menu': 'メニュー',
  'nav.language': '言語',

  'hero.eyebrow': 'SAKADESK ・ FOR WINDOWS',
  'hero.title': '届いた言葉を、ずっと手元に。',
  'hero.body':
    '乃木坂46・櫻坂46・日向坂46・Yodel のメッセージを、写真も動画もボイスもレターも、あなたの PC に保存します。いつでも読み返せる場所になります。',
  'hero.download': 'Windows 版をダウンロード',
  'hero.github': 'GitHub で見る',
  'hero.meta': 'v{version} ・ 無料 ・ オープンソース',
  'hero.note': '非公式のアプリです。ご自身の会員アカウントでログインして使います。',

  'archive.eyebrow': 'ARCHIVE',
  'archive.title': '四つのサービスを、ひとつの窓に。',
  'archive.services': '四つのサービス',
  'archive.tabs': 'アーカイブの画面',
  'tab.messages.label': 'メッセージ',
  'tab.messages.body':
    '届いたままのトーク。テキスト、写真、動画、ボイス、レター。未読は、開くまでそっと隠れています。',
  'tab.media.label': 'メディア',
  'tab.media.body':
    'ひとりのメンバーの写真、動画、ボイスをひとつのギャラリーに。そこから元のメッセージへ戻ることもできます。',
  'tab.blogs.label': 'ブログ',
  'tab.blogs.body':
    '三つのグループの最新ブログをひとつのフィードで。長い記事も読みやすいリーダーつき。必要なら、まるごとオフライン保存もできます。',
  'tab.search.label': '検索',
  'tab.search.body': 'メッセージもブログも、ひとつの検索欄から。漢字でも、かなでも、ローマ字でも。',
  'archive.fact1.lead': '同期はおまかせ。',
  'archive.fact1.body':
    '新しいメッセージを自動で確認し、写真や動画といっしょに保存します。途中で止まっても、続きから再開します。',
  'archive.fact2.lead': 'トレイで待機。',
  'archive.fact2.body': '新着は Windows の通知でお知らせ。ボイスが届くと、着信のように鳴ります。',
  'archive.fact3.lead': '送ったレターも。',
  'archive.fact3.body': 'あなたが送ったレターも、トークの中に残ります。',
  'archive.fact4.lead': '日付から、どの日へも。',
  'archive.fact4.body': 'カレンダーから好きな日のトークを開けます。日本の祝日つき。',

  'memories.eyebrow': 'MEMORIES',
  'memories.title': '読み返すための場所。',
  'memories.body':
    '「思い出」は、保存したものをあたたかい紙の上に並べ、探しに行かなかった一日を、そっと連れてきます。',
  'card.otd.name': 'あの年の今日',
  'card.otd.body': 'これまでの年の、今日と同じ日に届いたもの。',
  'card.album.name': 'アルバム',
  'card.album.body': '写真を月ごとに、ポラロイドのように。',
  'card.binder.name': 'メンバーの思い出',
  'card.binder.body': 'いっしょに迎えた節目がカードになるバインダーと、月ごとのタイムライン。',
  'card.favorites.name': 'お気に入り',
  'card.favorites.body': 'スターをつけたメッセージを、コルクボードに。',
  'card.calendar.name': 'カレンダー',
  'card.calendar.body': '好きな日を開いて、その日のままに。',
  'card.radio.name': 'ボイスラジオ',
  'card.radio.body': '保存したボイスを流す深夜のラジオ局。スリープタイマーつき。',
  'memories.note': 'その日にメモを残すと、一年後にもう一度届きます。',

  'recap.eyebrow': 'YEAR RECAP ・ FROM DECEMBER 1',
  'recap.title': '同じ坂道を歩いた一年',
  'recap.body':
    '毎年12月、メンバーひとりひとりとの一年を、物語のようにふり返ります。最初のひとこと、いちばん多く届いた日、12か月、ボイス、レター。過ぎた年も、棚に残ります。',
  'player.label': '一年の振り返り',
  'player.carousel': 'スライドショー',
  'player.slide': 'スライド',
  'player.prev': '前へ',
  'player.next': '次へ',
  'player.pause': '一時停止',
  'player.play': '再生',
  'player.progress': '{current} / {total}',
  'slide.recap-opening': 'この一年、あなたの空にいた人たち。',
  'slide.recap-cover': 'メンバーごとに、ひとつの物語。',
  'slide.recap-first-words': 'この年の、最初のひとこと。',
  'slide.recap-her-day': 'いちばん多く届いた時間。',
  'slide.recap-year-map': '一年を一枚の地図に。',
  'slide.recap-months': '12か月を、一枚ずつの写真で。',
  'slide.recap-you': '名前を呼んでくれた回数。',
  'slide.recap-voice': '届いたボイスを、分で数えて。',
  'slide.recap-letter': '届いた言葉のままの、一通のレター。',
  'slide.recap-sentence': '一年をしめくくる一行。',
  'recap.promise':
    'ふり返りは、あなたの PC の中で、決まったルールだけで作られます。AI がメッセージを読むことはなく、どこにも送られません。',
  'recap.posters':
    '一年を4つのスタイルのポスターとして保存できます。全員と歩いたあなた自身の一年を、一枚にまとめることも。',
  'recap.posters.label': '一年のポスター',

  'privacy.eyebrow': 'ON YOUR PC',
  'privacy.title': '置き場所は、あなたの PC。',
  'privacy.stays': 'PC に残るもの',
  'privacy.leaves': 'PC の外へ出るもの、その場面',
  'privacy.stays1': 'メッセージ、写真、動画、ボイス、レター、ブログ。保存先はあなたが選ぶフォルダです。',
  'privacy.stays2': 'ログイン情報は Windows の資格情報マネージャーに。平文のファイルには保存しません。',
  'privacy.stays3': '「思い出」と「一年の振り返り」は、PC の中で作られます。',
  'privacy.stays4': 'メモ、設定、検索用のインデックス。',
  'privacy.leaves1.lead': '四つのサービス',
  'privacy.leaves1.body': 'ログインと、会員として読める内容の取得のため。',
  'privacy.leaves2.lead': 'GitHub',
  'privacy.leaves2.body': '新しいバージョンの確認と、更新を選んだときのダウンロードのため。',
  'privacy.leaves3.lead': 'Yodel へのログイン時に一度だけ、国の確認',
  'privacy.leaves3.body': 'Yodel は日本国内向けのため、事前にお知らせできるようにしています。',
  'privacy.leaves4.lead': 'ご自身の API キーを登録した場合のみ',
  'privacy.leaves4.body':
    'ボイスの文字起こしと翻訳は、その内容を Google Gemini または OpenAI に送ります。キーを登録するまでは動きません。',
  'privacy.closing': 'アプリには、アクセス解析も利用状況の送信も、専用のアカウントもありません。',

  'also.eyebrow': 'ALSO',
  'also.title': 'それから、こまかなこと。',
  'also1.lead': '5つの言語。',
  'also1.body': '[[en|English]]、日本語、[[zh-TW|繁體中文]]、[[zh-CN|简体中文]]、[[yue|廣東話]]。',
  'also2.lead': '好きな大きさで。',
  'also2.body': '画面全体を 80 % から 150 % まで拡大・縮小できます。',
  'also3.lead': 'マウスなしでも。',
  'also3.body':
    'キーボードやスクリーンリーダーで操作でき、Windows のコントラストテーマでも読みやすく。',
  'also4.lead': '忙しいときは静かに。',
  'also4.body': '全画面表示やプレゼン中、集中モードのあいだは、着信カードは鳴りません。',
  'also5.lead': 'アップデートは慎重に。',
  'also5.body': 'インストールの前に、SakaDesk 自身の署名で確認します。',

  'download.title': 'SakaDesk をはじめる',
  'download.body': '無料、オープンソース。Windows 用です。',
  'download.latest': '最新版: v{version}',
  'download.release_notes': 'リリースノート',
  'download.note':
    'インストーラーにはコード署名がないため、Windows の SmartScreen が確認を出すことがあります。「詳細情報」→「実行」を選んでください。',

  'faq.eyebrow': 'FAQ',
  'faq.title': 'よくある質問',
  'faq1.q': 'SakaDesk は公式のアプリですか？',
  'faq1.a':
    'いいえ。ファンが作った非公式のツールで、各サービスとの提携や公認はありません。ご自身のアカウントで、会員として読める内容だけを扱います。',
  'faq2.q': '利用規約に反しませんか？',
  'faq2.a':
    'ご自身でご判断ください。ログインの前に、各サービスの利用規約をご案内しています。内容をご確認のうえ、ご自身の責任でお使いください。',
  'faq3.q': '会員登録は必要ですか？',
  'faq3.a':
    'メッセージには、メンバーごとのご自身の有料会員登録が必要です。ブログは公開されているので、ログインなしで読めます。',
  'faq4.q': '会員をやめたら、保存した分はどうなりますか？',
  'faq4.a': 'すでに保存したものは、そのまま PC に残ります。',
  'faq5.q': 'アカウントは安全ですか？',
  'faq5.a':
    'ログイン情報は Windows の資格情報マネージャーに保存され、平文のファイルには残りません。送信先は、そのサービスだけです。',
  'faq6.q': 'AI は使われていますか？',
  'faq6.a':
    '「思い出」と「一年の振り返り」には使われていません。PC の中で、決まったルールだけで作られます。ボイスの文字起こしと翻訳の二つは任意の機能で、ご自身の API キーで Google Gemini または OpenAI を使います。キーを登録するまでは動きません。',
  'faq7.q': 'どんな情報を集めていますか？',
  'faq7.a':
    '何も集めていません。アプリには、アクセス解析も利用状況の送信もありません。なお、このサイトでは Vercel Web Analytics でページの閲覧数とダウンロードのクリック数を数えています。',
  'faq8.q': '無料ですか？',
  'faq8.a': 'はい。SakaDesk は無料で、GPL-3.0 ライセンスのオープンソースです。',

  'footer.notice':
    'SakaDesk はファンが作った非公式のツールです。乃木坂46、櫻坂46、日向坂46、Yodel および各運営会社とは関係ありません。',
  'footer.github': 'GitHub',
  'footer.license': 'GPL-3.0',
  'footer.languages': '言語',

  'shot.home.alt':
    'SakaDesk の「思い出」ホーム：今年の振り返り、一年前の今日に届いたメッセージ、そしてアルバム、メンバーの思い出、お気に入り、ボイスラジオ、カレンダーのカード',
  'shot.messages.alt': 'SakaDesk のメッセージ画面：ひとりのメンバーとのトーク',
  'shot.media.alt': 'SakaDesk のメディア画面：ひとりのメンバーの写真、動画、ボイス',
  'shot.blogs.alt': 'SakaDesk のブログ画面：最新の記事のフィード',
  'shot.search.alt': 'SakaDesk の検索：メッセージとブログからの結果',
  'shot.otd.alt': 'あの年の今日：これまでの年の、同じ日に届いたもの',
  'shot.album.alt': 'アルバム：月ごとの写真がポラロイドのように並ぶ画面',
  'shot.binder.alt': 'メンバーの思い出：フォトカードのバインダー',
  'shot.favorites.alt': 'お気に入り：スターをつけたメッセージが並ぶコルクボード',
  'shot.calendar.alt': '「思い出」のカレンダー：ひと月の日付',
  'shot.radio.alt': 'ボイスラジオ：保存したボイスを流す深夜のラジオ局',
  'shot.poster-sentence.alt': '一年のポスター（ひとこと）',
  'shot.poster-title.alt': '一年のポスター（扉ページ）',
  'shot.poster-map.alt': '一年のポスター（一年の地図）',
  'shot.poster-months.alt': '一年のポスター（十二か月）',
  'shot.poster-my-year.alt': '「わたしの一年」のポスター',
};

const zhTw: Dict = {
  'skip': '跳到主要內容',
  'og.alt': 'SakaDesk 的標誌與標題「Keep every word they sent you.」，旁邊是軟體的「回憶」首頁畫面',
  'punct.colon': '：',

  'nav.label': '主選單',
  'nav.home': 'SakaDesk，回到頁面頂端',
  'nav.archive': '保存',
  'nav.memories': '回憶',
  'nav.recap': '年度回顧',
  'nav.privacy': '隱私',
  'nav.faq': '常見問題',
  'nav.download': '下載',
  'nav.menu': '選單',
  'nav.language': '語言',

  'hero.eyebrow': 'SAKADESK ・ FOR WINDOWS',
  'hero.title': '收到的每一句話，都好好留著。',
  'hero.body':
    'SakaDesk 把乃木坂46、櫻坂46、日向坂46 和 Yodel 的訊息存進你自己的電腦，照片、影片、語音和信件都在，隨時可以回頭再讀一次。',
  'hero.download': '下載 Windows 版',
  'hero.github': '在 GitHub 上查看',
  'hero.meta': 'v{version} ・ 免費 ・ 開放原始碼',
  'hero.note': '非官方軟體，使用你自己訂閱的帳號登入。',

  'archive.eyebrow': 'ARCHIVE',
  'archive.title': '四個服務，一個視窗。',
  'archive.services': '四個服務',
  'archive.tabs': '保存的畫面',
  'tab.messages.label': '訊息',
  'tab.messages.body':
    '聊天室照收到時的樣子保存：文字、照片、影片、語音、信件。未讀訊息在你打開之前會先蓋著。',
  'tab.media.label': '媒體',
  'tab.media.body':
    '一位成員的照片、影片和語音集中在同一個媒體庫，可以直接打開，也可以跳回它原本所在的訊息。',
  'tab.blogs.label': 'Blog',
  'tab.blogs.body':
    '三個團體最新的 Blog 集中在一個頁面，長文也好讀。需要的話，還能整份離線備份。',
  'tab.search.label': '搜尋',
  'tab.search.body': '訊息和 Blog 用同一個搜尋框。漢字、假名、羅馬拼音都找得到。',
  'archive.fact1.lead': '自己會同步。',
  'archive.fact1.body':
    'SakaDesk 會定時檢查新訊息，連同照片和影片一起存下來。下載被打斷時，會從停下的地方接著做。',
  'archive.fact2.lead': '在系統匣待命。',
  'archive.fact2.body': '新訊息會以 Windows 通知提醒；語音訊息到的時候，會像來電一樣響起。',
  'archive.fact3.lead': '你寄出的信也在。',
  'archive.fact3.body': '你寄出的信件會一起保存在聊天室裡。',
  'archive.fact4.lead': '用日期找到任何一天。',
  'archive.fact4.body': '從月曆打開聊天室裡的任何一天，還標有日本的節日。',

  'memories.eyebrow': 'MEMORIES',
  'memories.title': '一個可以回頭再讀的地方。',
  'memories.body':
    '「回憶」把保存下來的東西鋪在溫暖的紙上，把你沒特別去找的那一天，輕輕帶回來。',
  'card.otd.name': '那年今日',
  'card.otd.body': '往年的今天收到的訊息。',
  'card.album.name': '相簿',
  'card.album.body': '所有照片按月份排好，像一張張拍立得。',
  'card.binder.name': '成員回憶',
  'card.binder.body': '把一起走過的里程碑收成一本卡冊，還有逐月的時光軸。',
  'card.favorites.name': '我的最愛',
  'card.favorites.body': '你加星號的訊息，釘在軟木板上。',
  'card.calendar.name': '月曆',
  'card.calendar.body': '打開任何一天，看看當時的樣子。',
  'card.radio.name': '語音電台',
  'card.radio.body': '深夜電台，播放你保存的語音，附睡眠定時。',
  'memories.note': '在某一天留下一張便條，一年後它會再回到你面前。',

  'recap.eyebrow': 'YEAR RECAP ・ FROM DECEMBER 1',
  'recap.title': '走在同一條坡道上的一年',
  'recap.body':
    '每年十二月，SakaDesk 會把你和每位成員的這一年說成一個小故事：第一句話、訊息最多的那一天、十二個月、語音、一封信。過去的年份也都留在架上。',
  'player.label': '年度回顧',
  'player.carousel': '輪播',
  'player.slide': '投影片',
  'player.prev': '上一張',
  'player.next': '下一張',
  'player.pause': '暫停',
  'player.play': '播放',
  'player.progress': '{current} / {total}',
  'slide.recap-opening': '這一年，在你天空裡的她們。',
  'slide.recap-cover': '每位成員，各有一個故事。',
  'slide.recap-first-words': '這一年的第一句話。',
  'slide.recap-her-day': '訊息最常來的時刻。',
  'slide.recap-year-map': '一整年，畫成一張地圖。',
  'slide.recap-months': '十二個月，各一張照片。',
  'slide.recap-you': '叫了你名字的次數。',
  'slide.recap-voice': '收到的語音，用分鐘來數。',
  'slide.recap-letter': '一封信，用的是收到的原話。',
  'slide.recap-sentence': '為這一年收尾的一句話。',
  'recap.promise':
    '回顧完全在你的電腦上、依固定的規則製作。沒有 AI 讀你的訊息，也不會上傳到任何地方。',
  'recap.posters':
    '把這一年存成海報，有四種風格；也可以把你和所有成員的一年，收成一張。',
  'recap.posters.label': '年度海報',

  'privacy.eyebrow': 'ON YOUR PC',
  'privacy.title': '放在你自己的電腦裡。',
  'privacy.stays': '留在電腦上的',
  'privacy.leaves': '會離開電腦的，以及什麼時候',
  'privacy.stays1': '訊息、照片、影片、語音、信件和 Blog，存在你自己選的資料夾。',
  'privacy.stays2': '登入資訊交給 Windows 認證管理員保管，不會存成明文檔案。',
  'privacy.stays3': '「回憶」和年度回顧都在你的電腦上製作。',
  'privacy.stays4': '你的便條、設定和搜尋索引。',
  'privacy.leaves1.lead': '四個服務',
  'privacy.leaves1.body': '登入，並取得你訂閱後本來就能讀的內容。',
  'privacy.leaves2.lead': 'GitHub',
  'privacy.leaves2.body': '檢查有沒有新版本，以及你決定更新時下載安裝檔。',
  'privacy.leaves3.lead': '登入 Yodel 時查詢一次所在國家',
  'privacy.leaves3.body': 'Yodel 只在日本提供，所以先提醒你。',
  'privacy.leaves4.lead': '只有在你填入自己的 API 金鑰之後',
  'privacy.leaves4.body':
    '語音轉文字和翻譯會把該則內容送到 Google Gemini 或 OpenAI。沒有金鑰時這兩項不會運作。',
  'privacy.closing': '這個軟體沒有流量分析、沒有使用資料回傳，也不需要另外註冊帳號。',

  'also.eyebrow': 'ALSO',
  'also.title': '還有一些小地方。',
  'also1.lead': '五種語言。',
  'also1.body': '[[en|English]]、[[ja|日本語]]、繁體中文、[[zh-CN|简体中文]]、[[yue|廣東話]]。',
  'also2.lead': '大小隨你。',
  'also2.body': '整個介面可以從 80 % 縮放到 150 %。',
  'also3.lead': '不用滑鼠也行。',
  'also3.body': '可以用鍵盤和螢幕閱讀器操作，在 Windows 高對比佈景主題下也看得清楚。',
  'also4.lead': '你忙的時候保持安靜。',
  'also4.body': '全螢幕、簡報或專注模式時，來電小卡不會響。',
  'also5.lead': '更新很謹慎。',
  'also5.body': '安裝前會先用 SakaDesk 自己的簽章驗證。',

  'download.title': '開始使用 SakaDesk',
  'download.body': '免費、開放原始碼。Windows 專用。',
  'download.latest': '最新版本：v{version}',
  'download.release_notes': '版本說明',
  'download.note':
    '安裝檔沒有程式碼簽章，Windows SmartScreen 可能會先詢問：選「其他資訊」，再選「仍要執行」。',

  'faq.eyebrow': 'FAQ',
  'faq.title': '常見問題',
  'faq1.q': 'SakaDesk 是官方的嗎？',
  'faq1.a':
    '不是。它是粉絲自製的非官方工具，和各服務沒有合作或授權關係，只用你自己的帳號讀取你訂閱後本來就能看的內容。',
  'faq2.q': '這樣符合服務條款嗎？',
  'faq2.a':
    '這需要你自己判斷。登入前，SakaDesk 會請你先看過各服務的條款。請讀過之後，再自行決定是否使用。',
  'faq3.q': '需要訂閱嗎？',
  'faq3.a': '訊息需要你自己對各成員的付費訂閱。Blog 是公開的，不用登入。',
  'faq4.q': '如果之後不訂閱了，已經保存的內容會怎樣？',
  'faq4.a': '已經存下來的都會留在你的電腦上。',
  'faq5.q': '我的帳號安全嗎？',
  'faq5.a': '登入資訊由 Windows 認證管理員保管，不會存成明文檔案，也只會傳給它所屬的服務。',
  'faq6.q': 'SakaDesk 有用 AI 嗎？',
  'faq6.a':
    '「回憶」和年度回顧完全沒有，都是在你的電腦上依固定規則製作。語音轉文字和翻譯這兩項是選用功能，會用你自己的 API 金鑰連到 Google Gemini 或 OpenAI；沒有填金鑰就不會運作。',
  'faq7.q': 'SakaDesk 會蒐集什麼資料？',
  'faq7.a':
    '什麼都不蒐集。軟體本身沒有流量分析，也不回傳使用資料。這個網站則用 Vercel Web Analytics 計算瀏覽次數和下載點擊數。',
  'faq8.q': '是免費的嗎？',
  'faq8.a': '是。SakaDesk 免費，並以 GPL-3.0 授權開放原始碼。',

  'footer.notice':
    'SakaDesk 是粉絲自製的非官方工具，與乃木坂46、櫻坂46、日向坂46、Yodel 及其營運公司無關。',
  'footer.github': 'GitHub',
  'footer.license': 'GPL-3.0',
  'footer.languages': '語言',

  'shot.home.alt':
    'SakaDesk 的「回憶」首頁：今年的年度回顧、一年前的今天收到的訊息，以及相簿、成員回憶、我的最愛、語音電台和月曆的卡片',
  'shot.messages.alt': 'SakaDesk 的訊息畫面：和一位成員的聊天室',
  'shot.media.alt': 'SakaDesk 的媒體庫：一位成員的照片、影片和語音',
  'shot.blogs.alt': 'SakaDesk 的 Blog 頁面：最新文章',
  'shot.search.alt': 'SakaDesk 的搜尋：來自訊息和 Blog 的結果',
  'shot.otd.alt': '那年今日：往年同一天收到的訊息',
  'shot.album.alt': '相簿：按月份排好、像拍立得一樣的照片',
  'shot.binder.alt': '成員回憶：一本小卡卡冊',
  'shot.favorites.alt': '我的最愛：加了星號的訊息，釘在軟木板上',
  'shot.calendar.alt': '「回憶」的月曆：一整個月的日子',
  'shot.radio.alt': '語音電台：播放保存語音的深夜電台',
  'shot.poster-sentence.alt': '年度海報（一句話）',
  'shot.poster-title.alt': '年度海報（扉頁）',
  'shot.poster-map.alt': '年度海報（一年的地圖）',
  'shot.poster-months.alt': '年度海報（十二個月）',
  'shot.poster-my-year.alt': '「我的年表」海報',
};

const zhCn: Dict = {
  'skip': '跳到主要内容',
  'og.alt': 'SakaDesk 的标志与标题“Keep every word they sent you.”，旁边是软件的“回忆”首页界面',
  'punct.colon': '：',

  'nav.label': '主菜单',
  'nav.home': 'SakaDesk，回到页面顶部',
  'nav.archive': '保存',
  'nav.memories': '回忆',
  'nav.recap': '年度回顾',
  'nav.privacy': '隐私',
  'nav.faq': '常见问题',
  'nav.download': '下载',
  'nav.menu': '菜单',
  'nav.language': '语言',

  'hero.eyebrow': 'SAKADESK ・ FOR WINDOWS',
  'hero.title': '收到的每一句话，都好好留着。',
  'hero.body':
    'SakaDesk 把乃木坂46、樱坂46、日向坂46 和 Yodel 的消息保存到你自己的电脑上，照片、视频、语音和信件都在，随时可以回头再读一遍。',
  'hero.download': '下载 Windows 版',
  'hero.github': '在 GitHub 上查看',
  'hero.meta': 'v{version} ・ 免费 ・ 开源',
  'hero.note': '非官方软件，使用你自己订阅的账号登录。',

  'archive.eyebrow': 'ARCHIVE',
  'archive.title': '四个服务，一个窗口。',
  'archive.services': '四个服务',
  'archive.tabs': '保存的界面',
  'tab.messages.label': '消息',
  'tab.messages.body':
    '聊天按收到时的样子保存：文字、照片、视频、语音、信件。未读消息在你打开之前会先盖着。',
  'tab.media.label': '媒体',
  'tab.media.body':
    '一位成员的照片、视频和语音集中在同一个媒体库里，可以直接打开，也可以跳回它原来所在的消息。',
  'tab.blogs.label': 'Blog',
  'tab.blogs.body':
    '三个团体最新的 Blog 汇集在同一个页面，长文也好读。需要的话，还能整份离线备份。',
  'tab.search.label': '搜索',
  'tab.search.body': '消息和 Blog 共用一个搜索框。汉字、假名、罗马音都能搜到。',
  'archive.fact1.lead': '会自己同步。',
  'archive.fact1.body':
    'SakaDesk 会定时检查新消息，连同照片和视频一起保存下来。下载中断时，会从停下的地方接着继续。',
  'archive.fact2.lead': '在系统托盘待命。',
  'archive.fact2.body': '新消息会以 Windows 通知提醒；语音消息到达时，会像来电一样响起。',
  'archive.fact3.lead': '你寄出的信也在。',
  'archive.fact3.body': '你寄出的信件也会一起保存在聊天里。',
  'archive.fact4.lead': '按日期找到任何一天。',
  'archive.fact4.body': '从日历打开聊天里的任何一天，还标出了日本的节假日。',

  'memories.eyebrow': 'MEMORIES',
  'memories.title': '一个可以回头再读的地方。',
  'memories.body':
    '“回忆”把保存下来的内容铺在温暖的纸上，把你没有特意去找的那一天，轻轻带回来。',
  'card.otd.name': '那年今日',
  'card.otd.body': '往年的今天收到的消息。',
  'card.album.name': '相册',
  'card.album.body': '所有照片按月份排好，像一张张拍立得。',
  'card.binder.name': '成员回忆',
  'card.binder.body': '把一起走过的里程碑收成一本卡册，还有逐月的时光轴。',
  'card.favorites.name': '收藏',
  'card.favorites.body': '你收藏的消息，钉在软木板上。',
  'card.calendar.name': '日历',
  'card.calendar.body': '打开任何一天，看看当时的样子。',
  'card.radio.name': '语音电台',
  'card.radio.body': '深夜电台，播放你保存的语音，带睡眠定时。',
  'memories.note': '在某一天留下一张便条，一年后它会再回到你面前。',

  'recap.eyebrow': 'YEAR RECAP ・ FROM DECEMBER 1',
  'recap.title': '走在同一条坡道上的一年',
  'recap.body':
    '每年十二月，SakaDesk 会把你和每位成员的这一年讲成一个小故事：第一句话、消息最多的那一天、十二个月、语音、一封信。过去的年份也都留在书架上。',
  'player.label': '年度回顾',
  'player.carousel': '轮播',
  'player.slide': '幻灯片',
  'player.prev': '上一张',
  'player.next': '下一张',
  'player.pause': '暂停',
  'player.play': '播放',
  'player.progress': '{current} / {total}',
  'slide.recap-opening': '这一年，在你天空里的她们。',
  'slide.recap-cover': '每位成员，各有一个故事。',
  'slide.recap-first-words': '这一年的第一句话。',
  'slide.recap-her-day': '消息最常来的时刻。',
  'slide.recap-year-map': '一整年，画成一张地图。',
  'slide.recap-months': '十二个月，每月一张照片。',
  'slide.recap-you': '叫了你名字的次数。',
  'slide.recap-voice': '收到的语音，用分钟来数。',
  'slide.recap-letter': '一封信，用的是收到的原话。',
  'slide.recap-sentence': '为这一年收尾的一句话。',
  'recap.promise':
    '回顾完全在你的电脑上、按固定的规则生成。没有 AI 读取你的消息，也不会上传到任何地方。',
  'recap.posters':
    '可以把这一年保存为海报，共有四种风格；也可以把你和所有成员的一年，汇成一张。',
  'recap.posters.label': '年度海报',

  'privacy.eyebrow': 'ON YOUR PC',
  'privacy.title': '放在你自己的电脑里。',
  'privacy.stays': '留在电脑上的',
  'privacy.leaves': '会离开电脑的，以及在什么时候',
  'privacy.stays1': '消息、照片、视频、语音、信件和 Blog，保存在你自己选择的文件夹里。',
  'privacy.stays2': '登录信息交给 Windows 凭据管理器保管，不会存成明文文件。',
  'privacy.stays3': '“回忆”和年度回顾都在你的电脑上生成。',
  'privacy.stays4': '你的便条、设置和搜索索引。',
  'privacy.leaves1.lead': '四个服务',
  'privacy.leaves1.body': '用于登录，并获取你订阅后本来就能看的内容。',
  'privacy.leaves2.lead': 'GitHub',
  'privacy.leaves2.body': '检查是否有新版本，以及在你决定更新时下载安装包。',
  'privacy.leaves3.lead': '登录 Yodel 时查询一次所在国家',
  'privacy.leaves3.body': 'Yodel 只在日本提供，所以会先提醒你。',
  'privacy.leaves4.lead': '只有在你填入自己的 API 密钥之后',
  'privacy.leaves4.body':
    '语音转文字和翻译会把该条内容发送到 Google Gemini 或 OpenAI。没有密钥时这两项不会运行。',
  'privacy.closing': '这个软件没有流量统计、没有使用数据回传，也不需要另外注册账号。',

  'also.eyebrow': 'ALSO',
  'also.title': '还有一些小细节。',
  'also1.lead': '五种语言。',
  'also1.body': '[[en|English]]、[[ja|日本語]]、[[zh-TW|繁體中文]]、简体中文、[[yue|廣東話]]。',
  'also2.lead': '大小随你。',
  'also2.body': '整个界面可以在 80 % 到 150 % 之间缩放。',
  'also3.lead': '不用鼠标也行。',
  'also3.body': '可以用键盘和屏幕阅读器操作，在 Windows 高对比度主题下也看得清楚。',
  'also4.lead': '你忙的时候保持安静。',
  'also4.body': '全屏、演示或专注助手开启时，来电小卡不会响。',
  'also5.lead': '更新很谨慎。',
  'also5.body': '安装前会先用 SakaDesk 自己的签名进行验证。',

  'download.title': '开始使用 SakaDesk',
  'download.body': '免费、开源。仅支持 Windows。',
  'download.latest': '最新版本：v{version}',
  'download.release_notes': '版本说明',
  'download.note':
    '安装包没有代码签名，Windows SmartScreen 可能会先询问：选择“更多信息”，再选择“仍要运行”。',

  'faq.eyebrow': 'FAQ',
  'faq.title': '常见问题',
  'faq1.q': 'SakaDesk 是官方的吗？',
  'faq1.a':
    '不是。它是粉丝自制的非官方工具，与各服务没有合作或授权关系，只用你自己的账号读取你订阅后本来就能看的内容。',
  'faq2.q': '这样符合服务条款吗？',
  'faq2.a':
    '这需要你自己判断。登录前，SakaDesk 会请你先阅读各服务的条款。请读过之后，再自行决定是否使用。',
  'faq3.q': '需要订阅吗？',
  'faq3.a': '消息需要你自己对各成员的付费订阅。Blog 是公开的，不用登录。',
  'faq4.q': '如果之后不再订阅，已经保存的内容会怎样？',
  'faq4.a': '已经保存下来的都会留在你的电脑上。',
  'faq5.q': '我的账号安全吗？',
  'faq5.a': '登录信息由 Windows 凭据管理器保管，不会存成明文文件，也只会发送给它所属的服务。',
  'faq6.q': 'SakaDesk 用了 AI 吗？',
  'faq6.a':
    '“回忆”和年度回顾完全没有，都是在你的电脑上按固定规则生成。语音转文字和翻译这两项是可选功能，会用你自己的 API 密钥连接 Google Gemini 或 OpenAI；没有填写密钥就不会运行。',
  'faq7.q': 'SakaDesk 会收集什么数据？',
  'faq7.a':
    '什么都不收集。软件本身没有流量统计，也不回传使用数据。这个网站则用 Vercel Web Analytics 统计浏览次数和下载点击数。',
  'faq8.q': '是免费的吗？',
  'faq8.a': '是。SakaDesk 免费，并以 GPL-3.0 许可证开源。',

  'footer.notice':
    'SakaDesk 是粉丝自制的非官方工具，与乃木坂46、樱坂46、日向坂46、Yodel 及其运营公司无关。',
  'footer.github': 'GitHub',
  'footer.license': 'GPL-3.0',
  'footer.languages': '语言',

  'shot.home.alt':
    'SakaDesk 的“回忆”首页：今年的年度回顾、一年前的今天收到的消息，以及相册、成员回忆、收藏、语音电台和日历的卡片',
  'shot.messages.alt': 'SakaDesk 的消息界面：和一位成员的聊天',
  'shot.media.alt': 'SakaDesk 的媒体库：一位成员的照片、视频和语音',
  'shot.blogs.alt': 'SakaDesk 的 Blog 页面：最新文章',
  'shot.search.alt': 'SakaDesk 的搜索：来自消息和 Blog 的结果',
  'shot.otd.alt': '那年今日：往年同一天收到的消息',
  'shot.album.alt': '相册：按月份排好、像拍立得一样的照片',
  'shot.binder.alt': '成员回忆：一本小卡卡册',
  'shot.favorites.alt': '收藏：收藏的消息，钉在软木板上',
  'shot.calendar.alt': '“回忆”的日历：一整个月的日子',
  'shot.radio.alt': '语音电台：播放保存语音的深夜电台',
  'shot.poster-sentence.alt': '年度海报（一句话）',
  'shot.poster-title.alt': '年度海报（扉页）',
  'shot.poster-map.alt': '年度海报（一年的地图）',
  'shot.poster-months.alt': '年度海报（十二个月）',
  'shot.poster-my-year.alt': '“我的年表”海报',
};

export const translations: Record<Lang, Dict> = {
  en,
  ja,
  'zh-tw': zhTw,
  'zh-cn': zhCn,
};
