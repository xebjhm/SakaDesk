/**
 * Every user-facing string on the site, in the four page languages.
 *
 * Each language is written in that language from the same outline, not translated line by
 * line: whole plain sentences, as a fan would say them.
 *
 * Feature names are the app's own words (SakaDesk frontend/src/i18n/locales): Search
 * `search.title`, the blog photo album `blogGallery.title`, the backup switch
 * `settings.blogFullBackup`, Memories `memories.home.title`, On This Day
 * `memories.onThisDay.title`, Album `memories.home.album`, Voice radio `memories.home.radio`,
 * Year recap `recap.player.label`, My year `memories.paper.myYear`, About `common.about`, the
 * player's controls `recap.player.{prev,next,pause,play}`. Japanese says 購読 for a
 * subscription, as the app does.
 *
 * What the app keeps on the PC is called a backup, on every page.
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
  'og.alt': 'SakaDesk: the title “Read your Sakamichi messages on your PC” beside the Messages screen of the app',

  'nav.label': 'Main',
  'nav.home': 'SakaDesk, to the top of the page',
  'nav.basics': 'The basics',
  'nav.extras': 'Extras',
  'nav.recap': 'Year recap',
  'nav.faq': 'FAQ',
  'nav.download': 'Download',
  'nav.menu': 'Menu',
  'nav.language': 'Language',

  'hero.eyebrow': 'SAKADESK ・ FOR WINDOWS',
  'hero.title': 'Read your Sakamichi messages on your PC',
  'hero.body':
    'SakaDesk is an unofficial, fan-made app for Windows. Sign in with your own account and your Nogizaka46, Sakurazaka46, Hinatazaka46 and Yodel messages open on your PC. It does most of what you use the phone apps for, and adds search, a blog photo album and Memories.',
  'hero.download': 'Download for Windows',
  'hero.github': 'Source on GitHub',
  'hero.meta': 'v{version} ・ Free ・ Open source',

  'basics.title': 'It does most of what the phone apps do',
  'basics.services': 'The four services',
  'basics.1':
    'You can read your messages and open the photos, videos and voice messages. Unread messages stay covered until you open them, the same as on the phone.',
  'basics.2':
    'New messages show up as Windows notifications, and a voice message rings like an incoming call.',
  'basics.3': 'All four services share one window, and the three groups’ blogs are in it too.',
  'basics.note': 'You still need the official apps to subscribe to a member or to send a letter.',
  'basics.media': 'One member’s photos, videos and voice messages on one page.',
  'basics.blogs': 'The latest blog posts from the three groups.',

  'extras.title': 'What the phone apps don’t have',
  'extras.search.name': 'Search',
  'extras.search.body':
    'You remember a line but not the day it was sent? Type a few words and it comes up. Search covers messages and blogs together, and you can type in kanji, kana or romaji.',
  'extras.album.name': 'Blog photo album',
  'extras.album.body':
    'Every photo from one member’s blog posts on a single page. Click a photo to open the post it came from.',
  'extras.album.note':
    'The blog photo album and full-text blog search need “Blog Full Backup” switched on in Settings.',
  'extras.backup.name': 'Backup',
  'extras.backup.body':
    'The messages, photos, videos and voice messages you receive are backed up to a folder you choose. If you stop subscribing later, you can still open what is in the backup.',
  'extras.memories.name': 'Memories',
  'extras.memories.body':
    'What arrived on this day in earlier years, each month’s photos, and a radio that plays your voice messages one after another. They are all under Memories.',
  'card.otd.name': 'On this day, years ago',
  'card.album.name': 'Album',
  'card.radio.name': 'Voice radio',

  'recap.title': 'Year recap',
  'recap.body':
    'From December 1 each year, SakaDesk puts your year with each member into a recap: the first words of the year, the hour their messages usually come, a photo for each month, how many minutes of voice messages. Earlier years stay available too.',
  'player.label': 'Year recap',
  'player.carousel': 'slide show',
  'player.slide': 'slide',
  'player.prev': 'Previous',
  'player.next': 'Next',
  'player.pause': 'Pause',
  'player.play': 'Play',
  'player.progress': '{current} of {total}',
  'slide.recap-opening': 'The opening: every member who messaged you this year',
  'slide.recap-cover': 'Each member has a recap of their own',
  'slide.recap-first-words': 'The first words of the year',
  'slide.recap-her-day': 'The hour their messages usually come',
  'slide.recap-year-map': 'The whole year of messages in one chart',
  'slide.recap-months': 'Twelve months, one photo each',
  'slide.recap-you': 'How many times they said your name',
  'slide.recap-voice': 'Minutes of voice messages',
  'slide.recap-letter': 'One especially long message',
  'slide.recap-sentence': 'One line to end the year',
  'recap.promise':
    'The recap is worked out on your PC by fixed rules. No AI is involved and nothing is uploaded.',
  'recap.posters':
    'You can save the recap as a poster, in four styles. There is also a “My year” poster about your own year.',
  'recap.posters.label': 'Year posters',

  'download.title': 'Download SakaDesk',
  'download.body': 'Free, with the source on GitHub. It runs on Windows only.',
  'download.latest': 'Latest: v{version}',
  'download.release_notes': 'Release notes',
  'download.note':
    'The installer is not code-signed, so Windows SmartScreen may stop it first. Choose “More info”, then “Run anyway”.',

  'faq.title': 'Questions people ask',
  'faq1.q': 'Is SakaDesk official?',
  'faq1.a':
    'No. A fan made it, and it has no connection with the companies that run the services. It only uses your own account to read what your subscription already lets you read.',
  'faq2.q': 'Does it break the terms of service?',
  'faq2.a':
    'That is for you to judge. Before your first sign-in, SakaDesk points you to each service’s terms. Please read them and decide for yourself.',
  'faq3.q': 'Do I need a subscription?',
  'faq3.a':
    'Messages need your own paid subscription to each member. Blogs are public, so you can read them without signing in.',
  'faq4.q': 'If I stop subscribing, do I lose the backup?',
  'faq4.a': 'No. What is already backed up stays on your PC, and you can keep opening it.',
  'faq5.q': 'Is my account safe, and where does my data go?',
  'faq5.a':
    'Your sign-in is kept by Windows Credential Manager and is sent only to the service it belongs to. Your messages and files stay on your PC, and the app collects no usage data. Before a Yodel sign-in the app asks ipwho.is which country you are connecting from, because Yodel works only in Japan. This website counts page views and download clicks with Vercel Web Analytics.',
  'faq6.q': 'Does it use AI?',
  'faq6.a':
    'Memories and the year recap don’t. They are worked out by fixed rules on your PC. Voice transcription and translation are optional and only run after you add your own Google Gemini or Groq (trial) API key. When you use them, that one item is sent to the one you chose.',

  'footer.heart': 'If you like SakaDesk, open About and give the heart a few clicks.',
  'footer.notice':
    'SakaDesk is an unofficial, fan-made tool. It is not affiliated with Nogizaka46, Sakurazaka46, Hinatazaka46, Yodel or their operators.',
  'footer.github': 'GitHub',
  'footer.license': 'GPL-3.0',
  'footer.languages': 'Languages',

  'shot.messages.alt': 'The Messages screen in SakaDesk: a chat with one member',
  'shot.media.alt': 'The Media gallery in SakaDesk: one member’s photos, videos and voice messages',
  'shot.blogs.alt': 'The Blogs feed in SakaDesk, with the latest posts',
  'shot.search.alt': 'Search in SakaDesk, with results from messages and blogs',
  'shot.blog-album.alt': 'The blog photo album in SakaDesk: the photos from one member’s blog posts',
  'shot.otd.alt': 'On this day, years ago: what arrived on this date in earlier years',
  'shot.album.alt': 'The Album: photos by month',
  'shot.radio.alt': 'Voice radio: a player for saved voice messages',
  'shot.poster-sentence.alt': 'A year poster in the Sentence style',
  'shot.poster-title.alt': 'A year poster in the Title page style',
  'shot.poster-map.alt': 'A year poster in the Year map style',
  'shot.poster-months.alt': 'A year poster in the Twelve months style',
  'shot.poster-my-year.alt': 'The “My year” poster',
};

const ja: Dict = {
  'skip': '本文へ移動',
  'og.alt':
    'SakaDesk のロゴと見出し「Read your Sakamichi messages on your PC」、その横にアプリのメッセージ画面',

  'nav.label': 'メイン',
  'nav.home': 'SakaDesk、ページの先頭へ',
  'nav.basics': '基本の機能',
  'nav.extras': 'SakaDesk だけの機能',
  'nav.recap': '一年の振り返り',
  'nav.faq': 'よくある質問',
  'nav.download': 'ダウンロード',
  'nav.menu': 'メニュー',
  'nav.language': '言語',

  'hero.eyebrow': 'SAKADESK ・ FOR WINDOWS',
  'hero.title': '坂道のメッセージを PC で読む',
  'hero.body':
    'SakaDesk は、ファンが作った非公式の Windows アプリです。ご自身のアカウントでログインすると、乃木坂46・櫻坂46・日向坂46・Yodel のメッセージを PC で読めます。スマホアプリでふだん使う機能はだいたいそろっていて、検索やブログの写真アルバム、「思い出」も使えます。',
  'hero.download': 'Windows 版をダウンロード',
  'hero.github': 'GitHub でソースを見る',
  'hero.meta': 'v{version} ・ 無料 ・ オープンソース',

  'basics.title': 'スマホアプリでできることは、だいたいできます',
  'basics.services': '四つのサービス',
  'basics.1':
    'メッセージ、写真、動画、ボイスを見られます。未読のメッセージは、スマホと同じように、自分で開くまで隠れたままです。',
  'basics.2':
    '新しいメッセージが届くと、Windows の通知でお知らせします。ボイスが届いたときは、着信のように鳴ります。',
  'basics.3':
    '四つのサービスを、ひとつのウィンドウで切り替えて使えます。三つのグループのブログも読めます。',
  'basics.note': 'メンバーの購読とレターの送信は、これまでどおり公式アプリをお使いください。',
  'basics.media': 'ひとりのメンバーの写真、動画、ボイスを、一か所でまとめて見られます。',
  'basics.blogs': '三つのグループの最新のブログ。',

  'extras.title': 'スマホアプリにはない機能',
  'extras.search.name': '検索',
  'extras.search.body':
    'あのひとことがいつのメッセージだったか思い出せないときも、言葉をいくつか入れるだけで見つかります。メッセージとブログをまとめて探せて、漢字でも、かなでも、ローマ字でも検索できます。',
  'extras.album.name': 'ブログの写真アルバム',
  'extras.album.body':
    'ひとりのメンバーのブログの写真を、まとめて一覧できます。写真を選ぶと、その写真が載っていた記事が開きます。',
  'extras.album.note':
    'ブログの写真アルバムとブログの全文検索は、設定で「ブログ完全バックアップ」をオンにすると使えます。',
  'extras.backup.name': 'バックアップ',
  'extras.backup.body':
    '届いたメッセージ、写真、動画、ボイスは、ご自身で選んだフォルダにバックアップされます。あとで購読をやめても、バックアップした分はそのまま見られます。',
  'extras.memories.name': '思い出',
  'extras.memories.body':
    'これまでの年の今日に届いたものや、月ごとの写真、流したままで聴けるボイスラジオなどが、「思い出」にまとまっています。',
  'card.otd.name': 'あの年の今日',
  'card.album.name': 'アルバム',
  'card.radio.name': 'ボイスラジオ',

  'recap.title': '一年の振り返り',
  'recap.body':
    '毎年12月1日から、メンバーひとりひとりとの一年をふり返ることができます。その年の最初のひとこと、メッセージがよく届く時間、月ごとの写真、ボイスの合計時間などをまとめてお見せします。これまでの年の分も、あとから見られます。',
  'player.label': '一年の振り返り',
  'player.carousel': 'スライドショー',
  'player.slide': 'スライド',
  'player.prev': '前へ',
  'player.next': '次へ',
  'player.pause': '一時停止',
  'player.play': '再生',
  'player.progress': '{current} / {total}',
  'slide.recap-opening': 'オープニング：この一年にメッセージが届いたメンバー',
  'slide.recap-cover': 'メンバーごとに、ひとつずつの振り返り',
  'slide.recap-first-words': 'その年の最初のひとこと',
  'slide.recap-her-day': 'メッセージがよく届く時間',
  'slide.recap-year-map': '一年分のメッセージを一枚の図に',
  'slide.recap-months': '12か月、月ごとに一枚の写真',
  'slide.recap-you': '名前を呼んでくれた回数',
  'slide.recap-voice': 'ボイスの合計時間',
  'slide.recap-letter': 'とくに長かったメッセージ',
  'slide.recap-sentence': '一年をしめくくるひとこと',
  'recap.promise':
    '振り返りは、PC の中で、決まったルールだけを使って作られます。AI は使っておらず、内容がどこかへ送られることもありません。',
  'recap.posters':
    '振り返りは、4つのスタイルのポスターとして保存できます。ご自身の一年をまとめた「わたしの一年」のポスターもあります。',
  'recap.posters.label': '一年のポスター',

  'download.title': 'SakaDesk をダウンロード',
  'download.body': '無料で、ソースコードは GitHub で公開しています。Windows 専用です。',
  'download.latest': '最新版: v{version}',
  'download.release_notes': 'リリースノート',
  'download.note':
    'インストーラーにはコード署名がないため、Windows の SmartScreen に止められることがあります。そのときは「詳細情報」を押してから「実行」を選んでください。',

  'faq.title': 'よくある質問',
  'faq1.q': 'SakaDesk は公式のアプリですか？',
  'faq1.a':
    'いいえ。ファンが作った非公式のツールで、各サービスの運営会社とは関係がありません。ご自身のアカウントで、購読していれば読める内容だけを扱います。',
  'faq2.q': '利用規約に反しませんか？',
  'faq2.a':
    'ご自身でご判断ください。はじめてログインする前に、各サービスの利用規約をご案内しています。内容をご確認のうえ、お使いになるかどうかをお決めください。',
  'faq3.q': '購読は必要ですか？',
  'faq3.a':
    'メッセージを読むには、メンバーごとにご自身で購読（有料）している必要があります。ブログは公開されているので、ログインしなくても読めます。',
  'faq4.q': '購読をやめたら、バックアップはどうなりますか？',
  'faq4.a': 'そのまま残ります。すでに PC にバックアップした分は、あとからでも開けます。',
  'faq5.q': 'アカウントやデータは安全ですか？',
  'faq5.a':
    'ログイン情報は Windows の資格情報マネージャーに保存され、そのサービスにだけ送られます。メッセージやファイルは PC の中に置かれ、アプリが利用状況を集めることはありません。Yodel にログインするときだけ、日本からの接続かどうかを ipwho.is に問い合わせます（Yodel は日本国内でのみ使えるためです）。なお、このサイトでは Vercel Web Analytics でページの閲覧数とダウンロードのクリック数を数えています。',
  'faq6.q': 'AI は使われていますか？',
  'faq6.a':
    '「思い出」と「一年の振り返り」には使っていません。どちらも PC の中で、決まったルールだけで作られます。ボイスの文字起こしと翻訳は任意の機能で、ご自身の Google Gemini か Groq（お試し）の API キーを登録したときだけ動きます。使うときは、その内容が、選んだほうのサービスへ送られます。',

  'footer.heart':
    'SakaDesk を気に入っていただけたら、「アプリについて」のハートを何度か押してみてください。',
  'footer.notice':
    'SakaDesk はファンが作った非公式のツールです。乃木坂46、櫻坂46、日向坂46、Yodel および各運営会社とは関係ありません。',
  'footer.github': 'GitHub',
  'footer.license': 'GPL-3.0',
  'footer.languages': '言語',

  'shot.messages.alt': 'SakaDesk のメッセージ画面：ひとりのメンバーとのトーク',
  'shot.media.alt': 'SakaDesk のメディア画面：ひとりのメンバーの写真、動画、ボイス',
  'shot.blogs.alt': 'SakaDesk のブログ画面：最新の記事',
  'shot.search.alt': 'SakaDesk の検索：メッセージとブログからの結果',
  'shot.blog-album.alt': 'SakaDesk のブログの写真アルバム：ひとりのメンバーのブログの写真',
  'shot.otd.alt': 'あの年の今日：これまでの年の、同じ日に届いたもの',
  'shot.album.alt': 'アルバム：月ごとに並んだ写真',
  'shot.radio.alt': 'ボイスラジオ：保存したボイスを流すプレーヤー',
  'shot.poster-sentence.alt': '一年のポスター（ひとこと）',
  'shot.poster-title.alt': '一年のポスター（扉ページ）',
  'shot.poster-map.alt': '一年のポスター（一年の地図）',
  'shot.poster-months.alt': '一年のポスター（十二か月）',
  'shot.poster-my-year.alt': '「わたしの一年」のポスター',
};

const zhTw: Dict = {
  'skip': '跳到主要內容',
  'og.alt':
    'SakaDesk 的標誌與標題「Read your Sakamichi messages on your PC」，旁邊是軟體的訊息畫面',

  'nav.label': '主選單',
  'nav.home': 'SakaDesk，回到頁面頂端',
  'nav.basics': '基本功能',
  'nav.extras': '獨家功能',
  'nav.recap': '年度回顧',
  'nav.faq': '常見問題',
  'nav.download': '下載',
  'nav.menu': '選單',
  'nav.language': '語言',

  'hero.eyebrow': 'SAKADESK ・ FOR WINDOWS',
  'hero.title': '在電腦上看坂道訊息',
  'hero.body':
    'SakaDesk 是粉絲做的非官方 Windows 軟體。用你自己的帳號登入，乃木坂46、櫻坂46、日向坂46 和 Yodel 的訊息就能在電腦上看。手機 app 平常用得到的功能大部分都有，還多了搜尋、Blog 相簿和回憶。',
  'hero.download': '下載 Windows 版',
  'hero.github': '在 GitHub 看原始碼',
  'hero.meta': 'v{version} ・ 免費 ・ 開放原始碼',

  'basics.title': '手機 app 能做的，這裡大多也行',
  'basics.services': '支援的四個服務',
  'basics.1': '訊息、照片、影片、語音都能看。未讀的訊息一樣先蓋著，等你自己點開。',
  'basics.2': '有新訊息會跳 Windows 通知。語音訊息來的時候，會像來電一樣響。',
  'basics.3': '四個服務放在同一個視窗，三個團體的 Blog 也在裡面。',
  'basics.note': '訂閱成員和寄信，還是要回官方 app。',
  'basics.media': '一位成員的照片、影片和語音，可以集中在一頁看。',
  'basics.blogs': '三個團體的最新 Blog。',

  'extras.title': '手機 app 沒有的',
  'extras.search.name': '搜尋',
  'extras.search.body':
    '記得有一句話，卻忘了是哪天說的？打幾個字就找得到。訊息和 Blog 一起搜，漢字、假名、羅馬拼音都可以。',
  'extras.album.name': 'Blog 相簿',
  'extras.album.body': '把一位成員 Blog 裡的照片全部排在一起，點照片就回到那篇文章。',
  'extras.album.note': 'Blog 相簿和 Blog 的全文搜尋，要先在設定打開「Blog 完整備份」。',
  'extras.backup.name': '備份',
  'extras.backup.body':
    '收到的訊息、照片、影片和語音，都會備份到你自己選的資料夾。之後就算不訂了，備份裡的還是看得到。',
  'extras.memories.name': '回憶',
  'extras.memories.body':
    '往年的今天收到了什麼、每個月的照片、可以放著聽的語音電台，都收在「回憶」裡。',
  'card.otd.name': '那年今日',
  'card.album.name': '相簿',
  'card.radio.name': '語音電台',

  'recap.title': '年度回顧',
  'recap.body':
    '每年 12 月 1 日起，SakaDesk 會把你和每位成員這一年的訊息整理成一份回顧：今年的第一句話、最常傳訊息來的時間、每個月一張照片、語音一共幾分鐘。往年的也可以回去看。',
  'player.label': '年度回顧',
  'player.carousel': '輪播',
  'player.slide': '投影片',
  'player.prev': '上一張',
  'player.next': '下一張',
  'player.pause': '暫停',
  'player.play': '播放',
  'player.progress': '{current} / {total}',
  'slide.recap-opening': '開場：今年傳過訊息給你的成員',
  'slide.recap-cover': '每位成員各有一份回顧',
  'slide.recap-first-words': '今年收到的第一句話',
  'slide.recap-her-day': '最常傳訊息來的時間',
  'slide.recap-year-map': '一整年的訊息畫成一張圖',
  'slide.recap-months': '十二個月，每個月一張照片',
  'slide.recap-you': '叫了你幾次名字',
  'slide.recap-voice': '語音一共幾分鐘',
  'slide.recap-letter': '特別長的那一則訊息',
  'slide.recap-sentence': '最後留下一句話',
  'recap.promise': '回顧是在你的電腦上照固定的規則算出來的，沒有用 AI，內容也不會上傳。',
  'recap.posters':
    '回顧可以存成海報，有四種樣式。另外還有一張「我的年表」，放的是你自己這一年的紀錄。',
  'recap.posters.label': '年度海報',

  'download.title': '下載 SakaDesk',
  'download.body': '免費，原始碼公開在 GitHub。只有 Windows 版。',
  'download.latest': '最新版本：v{version}',
  'download.release_notes': '版本說明',
  'download.note':
    '安裝檔沒有程式碼簽章，Windows SmartScreen 可能會先擋下來。按「其他資訊」，再按「仍要執行」就能安裝。',

  'faq.title': '常見問題',
  'faq1.q': 'SakaDesk 是官方的嗎？',
  'faq1.a':
    '不是。這是粉絲自己做的工具，和各服務的營運公司沒有關係。它只會用你的帳號，讀取你訂閱之後本來就看得到的內容。',
  'faq2.q': '會違反服務條款嗎？',
  'faq2.a':
    '這要請你自己判斷。第一次登入前，SakaDesk 會先請你看過各服務的條款，看完再決定要不要用。',
  'faq3.q': '要訂閱才能用嗎？',
  'faq3.a': '訊息要有你自己的付費訂閱才看得到。Blog 是公開的，不登入也能看。',
  'faq4.q': '不訂之後，備份的內容還在嗎？',
  'faq4.a': '還在。已經備份到電腦裡的不會消失，一樣可以打開來看。',
  'faq5.q': '我的帳號和資料安全嗎？',
  'faq5.a':
    '登入資訊交給 Windows 認證管理員保管，只會傳給它所屬的服務。訊息和檔案都留在你的電腦，軟體本身不蒐集使用資料。只有登入 Yodel 之前，會先向 ipwho.is 查一下你的連線來自哪個國家，因為 Yodel 只能在日本使用。這個網站則用 Vercel Web Analytics 計算瀏覽和下載的次數。',
  'faq6.q': '有用到 AI 嗎？',
  'faq6.a':
    '回憶和年度回顧沒有，都是在你的電腦上照固定規則算出來的。語音轉文字和翻譯是另外的選用功能，要填你自己的 Google Gemini 或 Groq（試用）API 金鑰才會動。用的時候，那一則內容會送到你選的那一家。',

  'footer.heart': '喜歡 SakaDesk 的話，打開「關於」，幫它多按幾下愛心吧。',
  'footer.notice':
    'SakaDesk 是粉絲自製的非官方工具，與乃木坂46、櫻坂46、日向坂46、Yodel 及其營運公司無關。',
  'footer.github': 'GitHub',
  'footer.license': 'GPL-3.0',
  'footer.languages': '語言',

  'shot.messages.alt': 'SakaDesk 的訊息畫面：和一位成員的聊天室',
  'shot.media.alt': 'SakaDesk 的媒體庫：一位成員的照片、影片和語音',
  'shot.blogs.alt': 'SakaDesk 的 Blog 頁面：最新文章',
  'shot.search.alt': 'SakaDesk 的搜尋：來自訊息和 Blog 的結果',
  'shot.blog-album.alt': 'SakaDesk 的 Blog 相簿：一位成員 Blog 裡的照片',
  'shot.otd.alt': '那年今日：往年同一天收到的訊息',
  'shot.album.alt': '相簿：按月份排好的照片',
  'shot.radio.alt': '語音電台：播放已備份語音的播放器',
  'shot.poster-sentence.alt': '年度海報（一句話）',
  'shot.poster-title.alt': '年度海報（扉頁）',
  'shot.poster-map.alt': '年度海報（一年的地圖）',
  'shot.poster-months.alt': '年度海報（十二個月）',
  'shot.poster-my-year.alt': '「我的年表」海報',
};

const zhCn: Dict = {
  'skip': '跳到主要内容',
  'og.alt':
    'SakaDesk 的标志与标题“Read your Sakamichi messages on your PC”，旁边是软件的消息界面',

  'nav.label': '主菜单',
  'nav.home': 'SakaDesk，回到页面顶部',
  'nav.basics': '基本功能',
  'nav.extras': '独家功能',
  'nav.recap': '年度回顾',
  'nav.faq': '常见问题',
  'nav.download': '下载',
  'nav.menu': '菜单',
  'nav.language': '语言',

  'hero.eyebrow': 'SAKADESK ・ FOR WINDOWS',
  'hero.title': '在电脑上看坂道消息',
  'hero.body':
    'SakaDesk 是粉丝做的非官方 Windows 软件。用你自己的账号登录，就能在电脑上看乃木坂46、樱坂46、日向坂46 和 Yodel 的消息。手机 App 平时用得到的功能大部分都有，还多了搜索、Blog 相册和回忆。',
  'hero.download': '下载 Windows 版',
  'hero.github': '在 GitHub 看源码',
  'hero.meta': 'v{version} ・ 免费 ・ 开源',

  'basics.title': '手机 App 能做的，这里大多也行',
  'basics.services': '支持的四个服务',
  'basics.1': '消息、照片、视频、语音都能看。未读的消息一样先盖着，等你自己点开。',
  'basics.2': '有新消息会弹 Windows 通知。语音消息来的时候，会像来电一样响。',
  'basics.3': '四个服务放在同一个窗口里，三个团体的 Blog 也在里面。',
  'basics.note': '订阅成员和寄信，还是要回官方 App。',
  'basics.media': '一位成员的照片、视频和语音，可以集中在一页看。',
  'basics.blogs': '三个团体的最新 Blog。',

  'extras.title': '手机 App 没有的',
  'extras.search.name': '搜索',
  'extras.search.body':
    '记得有一句话，却忘了是哪天说的？打几个字就能找到。消息和 Blog 一起搜，汉字、假名、罗马音都可以。',
  'extras.album.name': 'Blog 相册',
  'extras.album.body': '把一位成员 Blog 里的照片全部排在一起，点照片就回到那篇文章。',
  'extras.album.note': 'Blog 相册和 Blog 的全文搜索，要先在设置里打开“Blog 完整备份”。',
  'extras.backup.name': '备份',
  'extras.backup.body':
    '收到的消息、照片、视频和语音，都会备份到你自己选的文件夹。以后就算不订了，备份里的还是能看。',
  'extras.memories.name': '回忆',
  'extras.memories.body':
    '往年的今天收到了什么、每个月的照片、可以挂着听的语音电台，都收在“回忆”里。',
  'card.otd.name': '那年今日',
  'card.album.name': '相册',
  'card.radio.name': '语音电台',

  'recap.title': '年度回顾',
  'recap.body':
    '每年 12 月 1 日起，SakaDesk 会把你和每位成员这一年的消息整理成一份回顾：今年的第一句话、最常发消息来的时间、每个月一张照片、语音一共多少分钟。往年的也可以回去看。',
  'player.label': '年度回顾',
  'player.carousel': '轮播',
  'player.slide': '幻灯片',
  'player.prev': '上一张',
  'player.next': '下一张',
  'player.pause': '暂停',
  'player.play': '播放',
  'player.progress': '{current} / {total}',
  'slide.recap-opening': '开场：今年给你发过消息的成员',
  'slide.recap-cover': '每位成员各有一份回顾',
  'slide.recap-first-words': '今年收到的第一句话',
  'slide.recap-her-day': '最常发消息来的时间',
  'slide.recap-year-map': '一整年的消息画成一张图',
  'slide.recap-months': '十二个月，每个月一张照片',
  'slide.recap-you': '叫了你几次名字',
  'slide.recap-voice': '语音一共多少分钟',
  'slide.recap-letter': '特别长的那一条消息',
  'slide.recap-sentence': '最后留下一句话',
  'recap.promise': '回顾是在你的电脑上按固定规则算出来的，没有用 AI，内容也不会上传。',
  'recap.posters':
    '回顾可以存成海报，有四种样式。另外还有一张“我的年表”，放的是你自己这一年的记录。',
  'recap.posters.label': '年度海报',

  'download.title': '下载 SakaDesk',
  'download.body': '免费，源码公开在 GitHub。只有 Windows 版。',
  'download.latest': '最新版本：v{version}',
  'download.release_notes': '版本说明',
  'download.note':
    '安装包没有代码签名，Windows SmartScreen 可能会先拦下来。点“更多信息”，再点“仍要运行”就能安装。',

  'faq.title': '常见问题',
  'faq1.q': 'SakaDesk 是官方的吗？',
  'faq1.a':
    '不是。这是粉丝自己做的工具，和各服务的运营公司没有关系。它只会用你的账号，读取你订阅之后本来就能看到的内容。',
  'faq2.q': '会违反服务条款吗？',
  'faq2.a':
    '这要请你自己判断。第一次登录前，SakaDesk 会先请你看一遍各服务的条款，看完再决定要不要用。',
  'faq3.q': '要订阅才能用吗？',
  'faq3.a': '消息要有你自己的付费订阅才能看。Blog 是公开的，不登录也能看。',
  'faq4.q': '不订之后，备份的内容还在吗？',
  'faq4.a': '还在。已经备份到电脑里的不会消失，照样可以打开来看。',
  'faq5.q': '我的账号和数据安全吗？',
  'faq5.a':
    '登录信息交给 Windows 凭据管理器保管，只会发给它所属的服务。消息和文件都留在你的电脑上，软件本身不收集使用数据。只有登录 Yodel 之前，会先向 ipwho.is 查一下你的连接来自哪个国家，因为 Yodel 只能在日本使用。这个网站则用 Vercel Web Analytics 统计浏览和下载的次数。',
  'faq6.q': '用到 AI 了吗？',
  'faq6.a':
    '回忆和年度回顾没有，都是在你的电脑上按固定规则算出来的。语音转文字和翻译是另外的可选功能，要填你自己的 Google Gemini 或 Groq（试用）API 密钥才会工作。用的时候，那一条内容会发到你选的那一家。',

  'footer.heart': '喜欢 SakaDesk 的话，打开“关于”，帮它多点几下爱心吧。',
  'footer.notice':
    'SakaDesk 是粉丝自制的非官方工具，与乃木坂46、樱坂46、日向坂46、Yodel 及其运营公司无关。',
  'footer.github': 'GitHub',
  'footer.license': 'GPL-3.0',
  'footer.languages': '语言',

  'shot.messages.alt': 'SakaDesk 的消息界面：和一位成员的聊天',
  'shot.media.alt': 'SakaDesk 的媒体库：一位成员的照片、视频和语音',
  'shot.blogs.alt': 'SakaDesk 的 Blog 页面：最新文章',
  'shot.search.alt': 'SakaDesk 的搜索：来自消息和 Blog 的结果',
  'shot.blog-album.alt': 'SakaDesk 的 Blog 相册：一位成员 Blog 里的照片',
  'shot.otd.alt': '那年今日：往年同一天收到的消息',
  'shot.album.alt': '相册：按月份排好的照片',
  'shot.radio.alt': '语音电台：播放已备份语音的播放器',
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
