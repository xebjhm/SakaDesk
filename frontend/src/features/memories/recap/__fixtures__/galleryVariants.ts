/**
 * Named variant cases for the dev-only slide gallery (`SlideGallery.tsx`): payloads built from a
 * contract-fixture case with one slide's data changed, so a slide author can look at a thin or
 * boundary state (`?view=design&recap=v-cover-no-photo&slide=cover`, or
 * `npm run shoot:recap -- --case v-cover-no-photo`) without a throwaway hook. Imported only by the
 * gallery, which only the dev-only design page loads.
 *
 * Adding one:
 * - One variant per state a slide's reference section calls out under "Thin data" or at a fit
 *   boundary (a size band, a clip, a count limit).
 * - The name is `v-` + lower-case words joined by `-`, starting with the slide key it is about
 *   (with `-` for `_`: `v-first-words-…` is about `first_words`). The gallery shows a variant
 *   only on that slide (`variantSlideKey`): its index row links that slide alone, and
 *   `npm run shoot:recap`, which follows the index, photographs only that slide.
 * - Build it from a fixture case with `withSlide` (or `withRecap` below when a field outside one
 *   slide must change, such as `period`), and change only the fields the variant is about.
 * - Synthetic text only: never a real name, real message text or a real nickname. Put the
 *   placeholder `%%%` in where the nickname matters.
 *
 * A slide with its own clock (months) is drawn here at its final frame; to look at a played-out
 * state, add `&at=<ms>` to its single-slide page (`npm run shoot:recap -- --case v-months-twelve
 * --slide months --at 4500`): the slide is drawn playing, its clock held at that time.
 */
import type {
    ForYouData, HerDayData, LetterData, MonthsData, RecapCoverVideo, RecapDatedText, RecapPayload, RecapPhoto, RemindersData, SentenceData, StarsData, VoiceData, YearMapData,
    YearMapPin, YouBubble, YouData,
} from '../api';
import { color } from '../../../../design/tokens/color';
import { recap as recapTokens } from '../../../../design/tokens/recap';
import { flatPicture, pictureFor, type PosterStyleShot } from '../gallery';
import { fitLetter, type LetterFit } from '../slides/kit/fitLetter';
import { recapCase, slideOf, withSlide } from './v8';

/** A copy of `recap` with top-level fields (outside the slides) replaced. */
export function withRecap(recap: RecapPayload, patch: Partial<Omit<RecapPayload, 'slides'>>): RecapPayload {
    return { ...structuredClone(recap), ...structuredClone(patch) };
}

/** The base for every variant: a case with every slide and a photo on the cover. */
const base = () => recapCase('full_final');

/** `n` film items, one per month from January, reusing the base's film photos in turn. */
function film(n: number): RecapPayload {
    const recap = base();
    const photos = slideOf(recap, 'cover').film.map((item) => item.photo);
    return withSlide(recap, 'cover', {
        film: Array.from({ length: n }, (_, i) => ({ month: i + 1, photo: structuredClone(photos[i % photos.length]) })),
    });
}

/** Her first words as the backend serves them, already clipped (84 characters / 4 lines, `…`). */
const LONG_FIRST_WORDS =
    'あけましておめでとう%%%！きのうはおそくまでおきていたから、けさはねぼうしちゃった。'
    + 'おしょうがつはおぞうにをたべて、神社へはつもうでにいったよ。おみくじは大…';

/** Her day with `peak` as the busiest hour and a little everywhere she usually writes. */
function peakAt(peak: number): Partial<HerDayData> {
    const hours = [0, 0, 0, 0, 0, 0, 0, 6, 0, 0, 0, 0, 10, 0, 0, 0, 0, 0, 4, 9, 12, 40, 1, 7];
    hours[peak] = 174;
    return { hours, peak_hour: peak, phrases: [{ text: 'おつかれさま🌙', count: 22, hour: peak }] };
}

const yearMapOf = (recap: RecapPayload) => slideOf(recap, 'year_map');
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Every date from `start` to `end`, both included (UTC, so the served JST dates are not shifted). */
function datesBetween(start: string, end: string): string[] {
    const out: string[] = [];
    for (let d = new Date(`${start}T00:00:00Z`); iso(d) <= end; d.setUTCDate(d.getUTCDate() + 1)) out.push(iso(d));
    return out;
}

/**
 * The base with its year map (and the period it counts) narrowed or reshaped: `counts` and `off`
 * replace the map's, the period's three counts follow them, so the foot stays true to the cells.
 */
function mapWith(patch: Partial<YearMapData> & Pick<YearMapData, 'counts'>, period: { start?: string; end?: string } = {}): RecapPayload {
    const recap = base();
    const p = recap.period!;
    const start = period.start ?? p.start;
    const end = period.end ?? p.end;
    const off = patch.off ?? [];
    const values = Object.values(patch.counts);
    const next = withRecap(recap, {
        period: {
            ...p, start, end,
            days_subscribed: datesBetween(start, end).length - off.length,
            days_with_messages: values.length,
            messages: values.reduce((a, b) => a + b, 0),
        },
    });
    return withSlide(next, 'year_map', patch);
}

/** The base map's counts inside [start, end]. */
const countsBetween = (start: string, end: string) =>
    Object.fromEntries(Object.entries(yearMapOf(base()).counts).filter(([d]) => d >= start && d <= end));

/** A cut like the backend's: the sorted daily counts at 25 / 50 / 75 %. */
function quartilesOf(counts: Record<string, number>): number[] {
    const v = Object.values(counts).sort((a, b) => a - b);
    return [0.25, 0.5, 0.75].map((q) => v[Math.floor(v.length * q)]);
}

/** A skewed run of daily counts (7 ones, 4 twos, 2 threes, then 4, 5, 8). */
const SPREAD = [1, 1, 2, 1, 3, 1, 2, 5, 1, 2, 4, 1, 8, 2, 1, 3];

/** The first date in [start, end] on which the base map has no message (a quiet day to pin). */
const firstQuiet = (start: string, end: string) => datesBetween(start, end).find((d) => !(d in yearMapOf(base()).counts))!;

/** Five pins, as many as the map shows: quotes long and short, the nickname, one without a quote. */
const FIVE_PINS: YearMapPin[] = [
    { date: '2026-01-01', kind: 'first', quote: null, message_id: 1, member_path: 'svc/messages/1 room' },
    { date: '2026-02-06', kind: 'birthday', quote: 'みんなお祝いありがとう%%%🎂 またひとつ大人になりました、これからもよろしくね', message_id: null, member_path: null },
    { date: '2026-05-05', kind: 'top_day', quote: 'きょうは一日じゅう%%%とお話しできてうれしかったよ☀️', n: 3, message_id: null, member_path: null },
    { date: '2026-09-15', kind: 'letter', quote: null, chars: 1640, message_id: 1, member_path: 'svc/messages/1 room' },
    { date: '2026-10-14', kind: 'latest', quote: 'ねむれなくて星をかぞえてたよ🌌 もうすぐ朝だね', time: '03:15', message_id: 1, member_path: 'svc/messages/1 room' },
];

/** Synthetic pin quotes long enough to reach the card's three-line clamp. */
const LONG_QUOTES = [
    'きょうはリハーサルでいっぱい歌ったよ、%%%もちゃんと休んでね。あしたも朝からいっしょにがんばろうね🌸',
    'おなかすいたーって言ってたら、メンバーがおにぎりを作ってくれたの。とってもしあわせな一日でした🍙',
    'ひさしぶりに地元に帰ってきたよ。駅前のパン屋さんがまだあって、なんだか泣きそうになっちゃった',
    'こんな時間までおきててごめんね、%%%。でもどうしても今日のうちに伝えたかったんだ、ほんとうにありがとう',
] as const;

type MonthCell = MonthsData['cells'][number];

/** Synthetic month lines, one per month (the placeholder in a few). */
const MONTH_LINES = [
    '%%%、あけましておめでとう🎍', 'チョコ作りに挑戦したよ🍫', '桜がさきはじめたね🌸', '新しいドラマの撮影がはじまりました',
    '%%%はゴールデンウィークどこか行った？', '雨の日はおうちで映画🎬', '夏祭りの浴衣、どうかな👘', '海に行ってきたよ🌊',
    'お月見だんごを作りました🎑', '%%%、秋といえば何の秋？🍂', 'ツアーおつかれさまでした', '今年もありがとう%%%⛄',
] as const;

/** A month line that runs past the grid's two-line clamp (and the playing view's four). */
const LONG_MONTH_LINE =
    'きょうはひさしぶりにメンバーみんなでごはんを食べに行ったよ、%%%にも見せたかったなあ。'
    + 'デザートまでぜんぶおいしくて、帰り道はずっと笑ってた🍰 また行こうねって約束したの、たのしみ';

/** The base's month photos of one shape (landscape is w > h, portrait h > w), in turn. */
function monthPhotos(shape: 'landscape' | 'portrait' | 'mixed'): RecapPhoto[] {
    const photos = [
        ...slideOf(base(), 'months').cells, ...slideOf(recapCase('shift_resubscribed'), 'months').cells,
    ].flatMap((c) => (c.photo && c.photo.w !== null && c.photo.h !== null ? [c.photo] : []));
    if (shape === 'mixed') return photos;
    return photos.filter((p) => (shape === 'landscape' ? p.w! > p.h! : p.h! > p.w!));
}

/** `n` months from January, each with a photo of `shape` and a synthetic line; `edit` changes single cells. */
function monthsOf(n: number, shape: 'landscape' | 'portrait' | 'mixed' = 'mixed', edit: (cells: MonthCell[]) => void = () => {}): RecapPayload {
    const recap = base();
    const photos = monthPhotos(shape);
    const line = slideOf(recap, 'months').cells.find((c) => c.line)!.line!;
    const cells: MonthCell[] = Array.from({ length: n }, (_, i) => ({
        month: i + 1,
        photo: { ...structuredClone(photos[i % photos.length]), message_id: 9100 + i, date: `2026-${String(i + 1).padStart(2, '0')}-15` },
        line: { ...structuredClone(line), text: MONTH_LINES[i], date: `2026-${String(i + 1).padStart(2, '0')}-15`, message_id: 9200 + i },
    }));
    edit(cells);
    return withSlide(recap, 'months', { cells });
}

/** The base with its you slide changed. */
const you = (patch: Partial<YouData>) => withSlide(base(), 'you', patch);

/** Synthetic lines for the you bubbles: at most 17 display columns around the form. */
const YOU_LINES = [
    'おつかれさま{f}、またあしたね🌸', 'きょうの{f}の写真、すてきだったよ📷', '{f}がいるからステージがたのしいの',
    'さむくなってきたね、{f}も手袋してね🧤', 'ライブのあと{f}のことを思い出してたよ', '{f}とおしゃべりする夜がいちばんすき🌙',
] as const;

/** As wide as a served bubble gets: 22 columns around the form (26 with a four-wide form such as `%%%さん`). */
const WIDE_YOU_LINES = [
    'おつかれさま{f}、あしたもいっしょにがんばろうね', 'きょうの{f}の写真、ほんとうにすてきだったよね📷',
    '{f}がいてくれるから、ステージがたのしいんだよ🎤', 'さむくなってきたね、{f}もあったかくしてねてね🧤',
    'ライブのあと、{f}のことをずっと思い出してたよ🌙', '{f}とおしゃべりする夜が、いちばんすきなじかん🌙',
] as const;

/**
 * Her longest lines (27 – 40 columns with the nickname, the served range's top): at 22 each takes
 * two lines, so a bubble in the indent slot is as wide as the column (I1, the indent must not push it out).
 */
const LONG_YOU_LINES = [
    '{f}、きのうはおそくまでおつかれさま、ゆっくりやすんでね',
    'きょうのライブで{f}のうちわが見えたよ、ほんとうにありがとう🌸',
    'さむい日がつづくけど、{f}もマフラーと手袋をわすれずに、あったかくしてねてね🧣',
    'あしたは朝早くから遠くのロケなんだ、{f}もいい一日をすごせますように🌞',
] as const;

/** `n` bubbles of form `form` (the nickname placeholder or a pronoun), dated a month or two apart. */
function youBubblesOf(n: number, form: string, kinds: Array<YouBubble['kind']> = [], lines: readonly string[] = YOU_LINES): YouBubble[] {
    return Array.from({ length: n }, (_, i): YouBubble => {
        const date = `2026-${String(2 * i + 1).padStart(2, '0')}-1${i}`;
        const text = lines[i % lines.length].replace('{f}', form);
        const kind = kinds[i] ?? 'form';
        return kind === 'form' ? { text, date, kind, form, message_id: 1, member_path: 'svc/messages/1 room' } : { text, date, kind, form: null, message_id: 1, member_path: 'svc/messages/1 room' };
    });
}

/** A pronoun member's you slide (`pronoun`, `two` or `shift`), with her bubbles in her forms. */
function pronounYou(mode: 'pronoun' | 'two' | 'shift', nicknameCount: number): RecapPayload {
    const forms = mode === 'pronoun' ? ['きみ'] : ['きみ', 'あなた'];
    // Two forms: the last two bubbles in the second one (after the shift month, for a shift).
    const bubbles = youBubblesOf(5, 'きみ').map((b, i): YouBubble =>
        (mode !== 'pronoun' && i >= 3 ? { ...b, kind: 'form', text: b.text.replace('きみ', 'あなた'), form: 'あなた' } : b));
    const patch: Partial<YouData> = {
        forms, form_counts: mode === 'pronoun' ? [18] : [14, 9], nickname_count: nicknameCount, you_sentences: 41, bubbles,
    };
    return mode === 'shift' ? you({ ...patch, mode, shift_month: 6 } as Partial<YouData>) : you({ ...patch, mode });
}

/** Every ask topic, more often than the backend's floor of three. */
const SIX_TOPICS: NonNullable<YouData['asks']>['topics'] = [
    { key: 'eat', n: 9 }, { key: 'day', n: 7 }, { key: 'doing', n: 6 }, { key: 'sleep', n: 5 }, { key: 'watch', n: 4 }, { key: 'like', n: 3 },
];

/** Synthetic reminder lines: short (25 px), middle (22 px), long (18 px), and as long as a served one gets. */
const CARE_LINES = {
    short: '%%%、傘もってね☔',
    mid: 'あしたは雨みたいだから、%%%も傘を忘れないでね☔',
    long: 'きょうはとっても暑かったね、%%%もお水をこまめに飲んでゆっくり休んでね🥤',
    longest: 'さむい日がつづくから、%%%もマフラーと手袋をわすれずに、あったかくしてねむってね🧣',
} as const;

type CareCard = RemindersData['cards'][number];

/** Reminder cards for `topics`, in that order, with the lines given (the short one by default). */
const careCards = (topics: CareCard['topic'][], lines: string[] = []): CareCard[] =>
    topics.map((topic, i) => ({ topic, n: 12 - i * 2, text: lines[i] ?? CARE_LINES.short, date: `2026-0${i + 2}-1${i}`, message_id: 1, member_path: 'svc/messages/1 room' }));

const reminders = (cards: CareCard[]) => withSlide(base(), 'reminders', { cards });

/** One of the base's photos as a new picture: its own id (so its stand-in differs) and shape. */
function photoAs(id: number, shape: 'landscape' | 'portrait'): RecapPhoto {
    const photo = structuredClone(slideOf(base(), 'for_you').items[0].photo);
    return { ...photo, message_id: photo.message_id + 100 + id, w: shape === 'landscape' ? 40 : 30, h: shape === 'landscape' ? 30 : 40 };
}

/** Synthetic gift captions (each within the served 60 characters), the placeholder in each. */
const GIFT_CAPTIONS = {
    short: '%%%にだけ見せちゃう📸',
    sunset: '%%%に見せたかった夕焼け🌅',
    sky: '%%%へ、きょうの空のおすそわけ☁️',
    // Three lines at 304 px: 47 columns with a two-letter nickname.
    full: 'きょうのレッスンのあとに撮ったよ。%%%に見せたくて、夕方の光がきれいに写ったのを選んでみたの🌸',
    // Past three lines (58 characters and the nickname): the clamp's ellipsis.
    clamped: 'ロケでうみにいってきたよ。%%%にも見せたくて、波がきらきらしているところをたくさん撮ったの。あとでぜんぶまとめて送るね🌊',
    // The nickname in the middle of a line, where a long one must not split.
    nickname: 'きょうの衣装、%%%に見てほしくて撮ったよ👗',
} as const;

const GIFT_DATES = ['2026-05-05', '2026-08-08', '2026-11-03'] as const;

/** The base with its for_you slide drawn from `captions`, one photo of each `shapes` in turn. */
function forYou(captions: readonly string[], shapes: ReadonlyArray<'landscape' | 'portrait'> = ['landscape', 'portrait', 'landscape']): RecapPayload {
    const items: ForYouData['items'] = captions.map((caption, i) => ({
        photo: { ...photoAs(i, shapes[i % shapes.length]), date: GIFT_DATES[i] }, caption, date: GIFT_DATES[i],
    }));
    return withSlide(base(), 'for_you', { items, total: items.length + 2 });
}

const THREE_GIFTS = [GIFT_CAPTIONS.short, GIFT_CAPTIONS.sunset, GIFT_CAPTIONS.sky];

/** Synthetic ★ lines (a served one is clipped to 60 characters or three lines), the placeholder in one. */
const STAR_TEXTS: RecapDatedText[] = [
    { text: 'あしたもがんばろうね☀️', date: '2026-02-14', message_id: 1, member_path: 'svc/messages/1 room' },
    { text: '新しいふりつけ、やっと覚えたよ💃\nはやく見てほしいな', date: '2026-04-02', message_id: 1, member_path: 'svc/messages/1 room' },
    { text: 'おやつはプリンにしました🍮', date: '2026-06-21', message_id: 1, member_path: 'svc/messages/1 room' },
    { text: 'きょうは雨だったけど、帰りに虹が出たよ🌈', date: '2026-07-09', message_id: 1, member_path: 'svc/messages/1 room' },
    { text: 'さむくなってきたから、あったかくしてね🧣', date: '2026-11-18', message_id: 1, member_path: 'svc/messages/1 room' },
    { text: 'ことしもありがとう、またね', date: '2026-12-24', message_id: 1, member_path: 'svc/messages/1 room' },
];
/** As long as a served ★ line gets: three lines, 60 characters. */
const LONG_STAR_TEXT: RecapDatedText = {
    text: 'きょうはロケでとおくの海まで行ってきたよ。\n波の音がずっときこえていて、ねむくなっちゃった🌊\nまたゆっくり行けたらいいな',
    date: '2026-09-12',
    message_id: 1, member_path: 'svc/messages/1 room',
};
const NICKNAME_STAR_TEXT: RecapDatedText = { text: '%%%、きょうもおつかれさま🌙 ゆっくり休んでね', date: '2026-10-05', message_id: 1, member_path: 'svc/messages/1 room' };

/**
 * The base with its stars slide: `photos` ★ photos (portrait every third), then `texts`, and the
 * kinds served; the total is their sum.
 */
function stars(photos: number, texts: RecapDatedText[], byType: StarsData['by_type']): RecapPayload {
    const total = Object.values(byType).reduce((a, b) => a + (b ?? 0), 0);
    return withSlide(base(), 'stars', {
        total,
        by_type: byType,
        photos: Array.from({ length: photos }, (_, i) => ({ ...photoAs(20 + i, i % 3 === 1 ? 'portrait' : 'landscape'), favorited: true })),
        texts,
    });
}

const MANY_STARS: StarsData['by_type'] = { picture: 812, video: 36, voice: 54, text: 338 };

/** A total of `total` ★ (three of them texts), drawn over four photos and two lines. */
const starsTotal = (total: number) => stars(4, STAR_TEXTS.slice(0, 2), { picture: total - 3, text: 3 });

/**
 * Her ★ lines at each size of the text tile, each step with a line as wide as it holds whole:
 * 22 (7 ems a line), 18 (9), 16 (11, the short line 「あしたもがんばろうね☀️」), 15 (as long as served).
 */
const STAR_TEXTS_22: RecapDatedText[] = [
    { text: 'おやすみなさい', date: '2026-03-03', message_id: 1, member_path: 'svc/messages/1 room' },
    { text: 'ただいま\nおなかすいた', date: '2026-05-10', message_id: 1, member_path: 'svc/messages/1 room' },
];
const STAR_TEXTS_18: RecapDatedText[] = [
    { text: 'きょうもありがとう', date: '2026-06-01', message_id: 1, member_path: 'svc/messages/1 room' },
    { text: 'ねむくなってきた\nおやすみ🌙', date: '2026-08-20', message_id: 1, member_path: 'svc/messages/1 room' },
];
const STAR_TEXTS_16: RecapDatedText[] = [STAR_TEXTS[0], { text: 'おやつはプリンにした🍮', date: '2026-06-21', message_id: 1, member_path: 'svc/messages/1 room' }];
const STAR_TEXTS_15: RecapDatedText[] = [
    LONG_STAR_TEXT,
    { text: 'さむくなってきたから、あったかくしてね。わたしはきょう、マフラーをあたらしくしたよ🧣ふわふわでうれしい。あしたも寒そう', date: '2026-11-18', message_id: 1, member_path: 'svc/messages/1 room' },
];

/** A stand-in avatar (no file): the gallery's generated picture, square, as the member's face. */
const AVATAR_URL = pictureFor({
    message_id: 7, member_path: '', media_url: '', date: '2026-01-01', w: 400, h: 400, face: null, is_her: null, favorited: false,
});

/**
 * The base's voice slide with `patch` merged (the pick's fields under `pick`), drawn with the
 * stand-in avatar unless `avatar` is false (the fixture serves none).
 */
function voice(patch: Partial<Omit<VoiceData, 'pick'>> & { pick?: Partial<VoiceData['pick']> } = {}, avatar = true): RecapPayload {
    const recap = base();
    const served = slideOf(recap, 'voice');
    const next = withSlide(recap, 'voice', { ...patch, pick: { ...served.pick, ...patch.pick } });
    return avatar ? withRecap(next, { member: { ...next.member, avatar_url: AVATAR_URL } }) : next;
}

/**
 * A year of twelve calls whose numbers agree (the base case's six all came at night): 9 minutes in
 * all, five of them at night, the longest 65 s; the pick is that longest call.
 */
const PLAIN: Partial<Omit<VoiceData, 'pick'>> = { count: 12, minutes: 9, night_count: 5 };

/** The pick as the reader's newest ★ voice: a different, shorter call than the longest. */
const STAR_PICK: Partial<VoiceData['pick']> = { why: 'star', date: '2026-09-30', time: '21:45', seconds: 52, message_id: 3412 };

/**
 * A year whose longest call is also the pick (`why: longest`: the same call, so the same date,
 * time and length), with `count`, `minutes` and `night_count` chosen to agree with it.
 */
function voiceYear(count: number, minutes: number, night: number | null, longest: VoiceData['longest']): RecapPayload {
    return voice({
        count, minutes, night_count: night, longest,
        pick: { why: 'longest', date: longest.date, time: longest.time, seconds: longest.seconds },
    });
}

// ---------------------------------------------------------------------------------------------
// letter (Ref §B.9)

type LetterMode = Extract<LetterData, { mode: 'letter' }>;

/** The nickname the gallery draws with (`SlideGallery`): letters are fitted at its width. */
const GALLERY_NICK = 'ゆき';

/** Synthetic lines of a letter, one per line as she would write them; some name the fan. */
const LETTER_LINES = [
    '%%%へ。',
    '今年も一年、本当にありがとう。',
    '春に不安で眠れなかった夜も、%%%がくれた言葉を読み返していたよ。',
    '夏はたくさん汗をかいて、たくさん笑った気がする🌻',
    'ステージの袖でいつも、あの日のメッセージを思い出していました。',
    '秋になってからは、好きな本を読む時間が少しずつ増えたの📚',
    '新しいお店を見つけたら、つい%%%にも教えたくなっちゃう。',
    '冬が近づいて、温かい飲み物がおいしい季節になったね☕',
    'うまく言葉にできない日もあったけど、ここに書くと気持ちが軽くなるんだ。',
    '%%%がいてくれたから、わたしは今日もがんばれています。',
    'これからも、ゆっくりでいいから一緒に歩いていこうね。',
    '寒くなるから、体調には気をつけてね🧣',
    '来月はね、ちょっとだけうれしいお知らせがあるかも。',
    '毎晩ここを開くのが、わたしの小さな楽しみになりました🌙',
    'いつか直接ありがとうを言える日を楽しみにしているね。',
    '今日の空はとってもきれいで、写真を撮りたくなったよ。',
];

/** Short closings that top a letter up to the last width its fit takes; 🌸 fills the last one or two. */
const LETTER_CLOSINGS = ['これからもよろしくね。', 'またあしたね。', 'ありがとう。', 'またね。', '🌸'];

/** The order fitLetter tries its outcomes in: a later rank needs more room. */
const FIT_ORDER: readonly string[] = ['1-16', '1-15', '1-14', '2-15', '2-14', '2-13', 'scroll-14'];
const fitRank = (fit: LetterFit) => FIT_ORDER.indexOf(`${fit.columns}-${fit.size}`);

/** Her lines in at most three paragraphs (a longer letter the backend would shorten with （中略）). */
function letterText(lines: readonly string[]): string {
    const third = Math.ceil(lines.length / 3);
    const paras = [lines.slice(0, third), lines.slice(third, 2 * third), lines.slice(2 * third)].filter((p) => p.length);
    return paras.map((p) => p.join('\n')).join('\n\n');
}

/**
 * The longest letter of synthetic lines that still takes `target` at the gallery's nickname: whole
 * lines while they fit, then the closings, then 🌸 to the last width (one more 🌸 takes the next fit).
 */
export function letterAt(target: LetterFit): string {
    const rank = fitRank(target);
    const lines: string[] = [];
    const fits = (candidate: string[]) => fitRank(fitLetter(letterText(candidate), GALLERY_NICK)) <= rank;
    for (let i = 0; fits([...lines, LETTER_LINES[i % LETTER_LINES.length]]); i++) lines.push(LETTER_LINES[i % LETTER_LINES.length]);
    for (const closing of LETTER_CLOSINGS) {
        while (lines.length && fits([...lines.slice(0, -1), lines[lines.length - 1] + closing])) lines[lines.length - 1] += closing;
    }
    return letterText(lines);
}

/** The characters she typed: no whitespace, no placeholder (the backend's `own_chars`). */
const ownChars = (text: string) => Array.from(text.replace(/%%%|％％％/g, '').replace(/\s/g, '')).length;

/** `[start, end)` in UTF-16 code units of the first `phrase` in `text`. */
function spanOf(text: string, phrase: string): [number, number] {
    const at = text.indexOf(phrase);
    if (at < 0) throw new Error(`no ${phrase} in the letter`);
    return [at, at + phrase.length];
}

/** The base's letter with `text` (its count kept true) and `patch`. */
function letter(text: string, patch: Partial<LetterMode> = {}): RecapPayload {
    return withSlide(base(), 'letter', { text, chars: ownChars(text), highlights: [], ...patch });
}

/** A letter at the largest text of `target`, one line of hers marked. */
function letterFit(target: LetterFit, patch: Partial<LetterMode> = {}): RecapPayload {
    const text = letterAt(target);
    return letter(text, { highlights: [spanOf(text, LETTER_LINES[9])], ...patch });
}

/** The base's letter photo with its own size (portrait 3 : 4, landscape 4 : 3). */
function letterPhoto(shape: 'portrait' | 'landscape'): LetterMode['photo'] {
    const photo = structuredClone((slideOf(base(), 'letter') as LetterMode).photo!);
    return { ...photo, w: shape === 'landscape' ? 40 : 30, h: shape === 'landscape' ? 30 : 40 };
}

/** Short lines of hers, each one visual line at 15 in a two-column sheet (at most 24 columns). */
const SHORT_LINES = ['今年もありがとう。', '夏はたくさん笑ったね🌻', '秋は本を読んでいたよ📚', '冬は温かい飲み物を☕', 'また会いに来てね。'];
/** `n` short lines, cycling. */
const shortLines = (n: number) => Array.from({ length: n }, (_, i) => SHORT_LINES[i % SHORT_LINES.length]);
/** 20 short lines, a two-line line (35 columns), then a paragraph of a three-line line (64) and 15 short ones. */
export const COLUMN_BREAK_LETTER = [
    [...shortLines(20), LETTER_LINES[8]].join('\n'),
    [LETTER_LINES[2] + LETTER_LINES[4], ...shortLines(15)].join('\n'),
].join('\n\n');

/** A short letter for the mark variants: nine of the lines in three paragraphs (one that wraps at 16). */
const SHORT_LETTER = letterText([0, 1, 2, 8, 4, 5, 9, 10, 11].map((i) => LETTER_LINES[i]));

/** Synthetic notes as the backend serves them: to the fan, at most 40 columns (the nickname counts 4). */
const NOTES = [
    { text: '%%%の言葉に、いつも救われてるよ🕊️', date: '2026-03-08' },
    { text: 'あなたがいるから、毎日がんばれる🎈', date: '2026-06-21' },
    { text: 'きみの笑顔を思い出すと、元気が出るんだ', date: '2026-11-02' },
];
/** Three notes at the 40 columns the backend allows (`recap_slides_fan.NOTE_COLS`). */
const LONGEST_NOTES = [
    { text: '%%%がいてくれたから、今年もここまで笑顔でがんばってこられたよ。ありがとうね', date: '2026-02-14' },
    { text: 'あなたの言葉を読み返すたびに、明日もがんばろうって思えるの。いつもありがとうね。', date: '2026-07-07' },
    { text: 'きみが応援してくれるから、苦手なこともちょっとずつ好きになれた気がするんだよね。', date: '2026-12-01' },
];

const notes = (list: ReadonlyArray<{ text: string; date: string }>): RecapPayload => {
    const recap = base();
    const slide = recap.slides.find((s) => s.key === 'letter')!;
    // The whole data is replaced: a notes slide carries none of the letter's fields.
    slide.data = { mode: 'notes', notes: list.map((note) => ({ ...note, message_id: 1, member_path: 'svc/messages/1 room' })) } satisfies LetterData;
    return recap;
};

type SentenceMode = Extract<SentenceData, { mode: 'sentence' }>;

/**
 * Her closing sentence as the backend could serve it: one sentence (`heart.sentence_spans` cuts at
 * 。！？, so none of these holds one inside), 10 – 64 kept characters (`_sentences`), synthetic.
 * Widths are `dlen` with the gallery's two-character nickname; each sits at the widest text that
 * still takes its column count (Ref §B.11.2: 9, 20, 34, 50), and `longest` at the backend's
 * practical most (64 kept characters and the punctuation between them).
 */
const SENTENCES = {
    // Ten kept characters at nine widths: only a short nickname (three kept, two drawn) gets one column.
    cols1: 'ずっとすきだよ%%%',
    cols2: '%%%がいてくれたから、ここまで来られたよ',
    cols3: 'いつも見つけてくれてありがとう、%%%のおかげで、毎日がんばれたよね🌸',
    cols4: '%%%、今年もたくさんのメッセージをありがとう、うれしい日もさみしい日も、そばにいてくれて救われたよね',
    longest: '%%%、今年もたくさんのメッセージをありがとう〜、うれしい日も、さみしい日も、%%%がそばにいてくれたから、'
        + 'わたしは最後まで笑顔でいられたよ♡🌸✨',
    nickname: '%%%、いつもとなりで笑ってくれてありがとう、来年もよろしくね',
    nicknameStart: 'きょうもありがとう、%%%のおかげだよ',
    nicknameEnd: '一日おつかれさま%%%、ゆっくり休んでね',
    digits: '12月25日は%%%と過ごせて、本当にうれしかったよ',
    ascii: 'きょうのLIVE、%%%の声がちゃんと届いてたよ',
    // A presentation selector (☺️), a joined family, a flag and a keycap, written as escapes.
    emoji: '%%%と見た花火\u263A\uFE0F、家族みんな\u{1F468}\u200D\u{1F469}\u200D\u{1F467}で\u{1F1EF}\u{1F1F5}の夏を楽しんだよ#\uFE0F\u20E3',
    marks: '%%%、きょうも来てくれてありがとう♡ また明日ね。',
    // Thirty prolonged sound marks in a row (`vsplit` never cuts the run): one column taller than the
    // 650 px block at any size. The block is at most 650 px tall and the browser breaks between
    // prolonged sound marks, so the column wraps into one more. 55 characters, a key of 22.
    prolonged: '%%%、きょうはほんとうにたのしかったよ、やった' + 'ー'.repeat(30) + '！',
    // 48 Latin letters in a row (the poster's `text-latin`): a run with no break point, which `vsplit`
    // never cuts and the browser cannot break; the block breaks it at its edge (`break-words`).
    // 64 characters, a key of 63.
    latin: 'きょうはほんとうにたのしかった、' + 'w'.repeat(48),
    // Five balanced columns short enough for 46 px by height: the text-side zone alone sets the size (38).
    fiveWide: '春の桜も夏の花火も、秋の紅葉も冬の雪も、全部の季節に%%%がいた、楽しい一年をありがとう、来年もよろしくね',
} as const;

/** The base's sentence slide (a starred line on a landscape photo) with `patch` on its sentence. */
const sentenceSlide = (patch: Partial<SentenceMode['sentence']> = {}, photo: Partial<RecapPhoto> = {}): RecapPayload => {
    const data = slideOf(base(), 'sentence') as SentenceMode;
    return withSlide(base(), 'sentence', { sentence: { ...data.sentence, ...patch }, photo: { ...data.photo, ...photo } });
};

/** A phrase-mode slide as the backend serves one: no date, no message, not starred, with its count. */
const phraseSlide = (text: string, count: number): RecapPayload => {
    const data = slideOf(base(), 'sentence') as SentenceMode;
    return withSlide(base(), 'sentence', {
        mode: 'phrase',
        sentence: { text, date: null, message_id: null, member_path: null, favorited: false },
        phrase_count: count,
        photo: data.photo,
    } as Partial<SentenceData>);
};

/** A ★ clip with an empty URL: the element makes no request, as with `v-sentence-photo-fails`. */
const COVER_VIDEO: RecapCoverVideo = { media_url: '', start: 1.5, end: 6, focus: { x: 0.5, y: 0.35 }, message_id: 1, member_path: 'svc/messages/1 room' };

export const GALLERY_VARIANTS = {
    // Ref §B.0 Thin data: no photo → the tinted column; one film item; a full year of film.
    'v-cover-no-photo': () => withSlide(base(), 'cover', { photo: null }),
    'v-cover-film-one': () => film(1),
    'v-cover-film-twelve': () => film(12),
    // Spec §6.4: a ★ clip on the cover. The gallery draws still, so it shows the photo and the badge (Play).
    'v-cover-video': () => withSlide(base(), 'cover', { video: COVER_VIDEO }),
    'v-cover-video-no-photo': () => withSlide(base(), 'cover', { photo: null, video: COVER_VIDEO }),
    // An invented name whose kanji (直, 海) differ between the Japanese and Chinese forms: drawn in
    // a Chinese UI it must keep the Japanese ones (lang="ja" on the name).
    'v-cover-name-kanji': () => withRecap(base(), { member: { ...base().member, name: '直海 そら' } }),
    // Ref §B.1: the bubble's size bands (≤ 12 → 46, ≤ 30 → 38, ≤ 56 → 30, else 22) and the clip.
    'v-first-words-short': () => withSlide(base(), 'first_words', { text: 'おはよう%%%🌸' }),
    'v-first-words-mid': () => withSlide(base(), 'first_words', {
        text: 'あけましておめでとう！きのうは雪がふっていたけど、けさは晴れたよ☀️ ことしもいっしょにたのしもうね',
    }),
    'v-first-words-long': () => withSlide(base(), 'first_words', { text: LONG_FIRST_WORDS }),
    'v-first-words-latin': () => withSlide(base(), 'first_words', { text: 'Happy new year %%%! See you soon at the hall :)' }),
    // Ref §B.2: the narration's thin states, the hours sentence's band, the hour names' bands.
    'v-her-day-no-phrases': () => withSlide(base(), 'her_day', { phrases: [] }),
    // No phrase but a greeting line: the no-catchphrase line is not drawn under it.
    'v-her-day-greeting-no-phrases': () => withSlide(base(), 'her_day', { phrases: [], ohayo_days: 42 }),
    'v-her-day-morning-only': () => withSlide(base(), 'her_day', { ohayo_days: 42 }),
    'v-her-day-night-only': () => withSlide(base(), 'her_day', { oyasumi_days: 120, mata_ashita_days: 45 }),
    'v-her-day-every-line': () => withSlide(base(), 'her_day', {
        first_median_min: 430, last_median_min: 1420, ohayo_days: 186, oyasumi_days: 240, mata_ashita_days: 64,
        phrases: [
            { text: 'おはよう%%%☀️', count: 186, hour: 7 },
            { text: 'お昼ごはんなににしようかな', count: 80, hour: 12 },
            { text: 'おやすみ%%%、きょうもいちにちおつかれさまでした🌙', count: 240, hour: 23 },
        ],
    }),
    'v-her-day-no-medians': () => withSlide(base(), 'her_day', { first_median_min: null, last_median_min: null }),
    'v-her-day-close-medians': () => withSlide(base(), 'her_day', { first_median_min: 1200, last_median_min: 1289 }),
    'v-her-day-range-medians': () => withSlide(base(), 'her_day', { first_median_min: 1200, last_median_min: 1290 }),
    'v-her-day-peak-midnight': () => withSlide(base(), 'her_day', peakAt(0)),
    'v-her-day-peak-noon': () => withSlide(base(), 'her_day', peakAt(12)),
    // Ref §B.3: few months (the large cells), a skewed year with all four heat steps, tied cuts, days not subscribed,
    // two pins on one date, a quiet day, quotes (one null), no pins.
    'v-year-map-few-months': () => mapWith({
        month_from: 6, counts: countsBetween('2026-06-10', '2026-12-08'),
        star_days: yearMapOf(base()).star_days.filter((d) => d >= '2026-06-10'),
        pins: yearMapOf(base()).pins.filter((p) => p.date >= '2026-06-10'),
    }, { start: '2026-06-10' }),
    // A skewed year like a real one (most days one or two messages, a few long ones): the cuts come
    // out [1, 2, 3], so all four steps show and the darkest holds only the rarer days.
    'v-year-map-spread': () => {
        const counts = Object.fromEntries(Object.keys(yearMapOf(base()).counts).map((d, i) => [d, SPREAD[i % SPREAD.length]]));
        return mapWith({ counts, quartiles: quartilesOf(counts) });
    },
    // Tied cuts, as a quiet year serves them: one message reads lightest, more reads darkest.
    'v-year-map-tied': () => {
        const counts = Object.fromEntries(Object.keys(yearMapOf(base()).counts).map((d, i) => [d, i % 5 === 0 ? 2 : 1]));
        return mapWith({ counts, quartiles: [1, 1, 1] });
    },
    'v-year-map-off': () => {
        const off = datesBetween('2026-08-03', '2026-08-23');
        const counts = Object.fromEntries(Object.entries(yearMapOf(base()).counts).filter(([d]) => !off.includes(d)));
        return mapWith({ counts, off });
    },
    'v-year-map-shared-date': () => withSlide(base(), 'year_map', {
        pins: [
            { date: '2026-01-01', kind: 'first', quote: null, message_id: 1, member_path: 'svc/messages/1 room' },
            { date: '2026-05-05', kind: 'top_day', quote: null, n: 3, message_id: null, member_path: null },
            { date: '2026-05-05', kind: 'birthday', quote: 'おめでとうって言ってくれてありがとう%%%🎂', message_id: null, member_path: null },
            { date: '2026-09-15', kind: 'letter', quote: null, chars: 164, message_id: 1, member_path: 'svc/messages/1 room' },
        ],
    }),
    'v-year-map-quiet': () => withSlide(base(), 'year_map', {
        pins: [...yearMapOf(base()).pins, { date: firstQuiet('2026-07-01', '2026-07-31'), kind: 'quiet' as const, quote: null, message_id: null, member_path: null }]
            .sort((a, b) => a.date.localeCompare(b.date)),
    }),
    'v-year-map-quotes': () => withSlide(base(), 'year_map', { pins: FIVE_PINS }),
    'v-year-map-no-pins': () => withSlide(base(), 'year_map', { pins: [] }),
    // The count limits: five cards with a quiet day (its note is the only unclamped text), and four;
    // every quote long enough to reach the three-line clamp.
    'v-year-map-five-quiet': () => withSlide(base(), 'year_map', {
        pins: [
            { date: '2026-02-06', kind: 'birthday', quote: LONG_QUOTES[1], message_id: null, member_path: null },
            { date: '2026-03-20', kind: 'thousandth', quote: LONG_QUOTES[0], message_id: 1, member_path: 'svc/messages/1 room' },
            { date: '2026-05-05', kind: 'top_day', quote: LONG_QUOTES[2], n: 3, message_id: null, member_path: null },
            { date: firstQuiet('2026-07-01', '2026-07-31'), kind: 'quiet' as const, quote: null, message_id: null, member_path: null },
            { date: '2026-10-14', kind: 'latest', quote: LONG_QUOTES[3], time: '03:15', message_id: 1, member_path: 'svc/messages/1 room' },
        ],
    }),
    // One day that is both her busiest and her latest: its card carries two details on the date line.
    'v-year-map-five-both': () => withSlide(base(), 'year_map', {
        pins: [
            { date: '2026-02-06', kind: 'birthday', quote: LONG_QUOTES[1], message_id: null, member_path: null },
            { date: '2026-03-20', kind: 'thousandth', quote: LONG_QUOTES[0], message_id: 1, member_path: 'svc/messages/1 room' },
            { date: '2026-05-05', kind: 'top_day', quote: LONG_QUOTES[2], n: 12, message_id: null, member_path: null },
            { date: '2026-05-05', kind: 'latest', quote: null, time: '03:15', message_id: 1, member_path: 'svc/messages/1 room' },
            { date: firstQuiet('2026-07-01', '2026-07-31'), kind: 'quiet' as const, quote: null, message_id: null, member_path: null },
            { date: '2026-09-15', kind: 'letter', quote: null, chars: 1640, message_id: 1, member_path: 'svc/messages/1 room' },
        ],
    }),
    'v-year-map-four': () => withSlide(base(), 'year_map', {
        pins: [
            { date: '2026-02-06', kind: 'birthday', quote: LONG_QUOTES[1], message_id: null, member_path: null },
            { date: '2026-03-20', kind: 'thousandth', quote: LONG_QUOTES[0], message_id: 1, member_path: 'svc/messages/1 room' },
            { date: '2026-05-05', kind: 'top_day', quote: LONG_QUOTES[2], n: 3, message_id: null, member_path: null },
            { date: '2026-10-14', kind: 'latest', quote: LONG_QUOTES[3], time: '03:15', message_id: 1, member_path: 'svc/messages/1 room' },
        ],
    }),
    // Ref §B.4: one month; one row (six); the second row beginning (seven); the whole year; a month
    // without a photo, one without a line, a line past the clamp, the nickname in a line; all
    // landscape and all portrait photos.
    'v-months-one': () => monthsOf(1),
    'v-months-six': () => monthsOf(6),
    'v-months-seven': () => monthsOf(7),
    'v-months-twelve': () => monthsOf(12),
    'v-months-no-photo': () => monthsOf(6, 'mixed', (cells) => { cells[2].photo = null; }),
    'v-months-no-line': () => monthsOf(6, 'mixed', (cells) => { cells[3].line = null; }),
    'v-months-long-line': () => monthsOf(6, 'mixed', (cells) => { cells[1].line!.text = LONG_MONTH_LINE; }),
    'v-months-nickname': () => monthsOf(6, 'mixed', (cells) => {
        cells[0].line!.text = '%%%、%%%って呼んでもいい？いつもありがとう%%%';
    }),
    'v-months-landscape': () => monthsOf(12, 'landscape'),
    'v-months-portrait': () => monthsOf(12, 'portrait'),
    // Ref §B.5: each mode (the three nickname forms, two, shift, pronoun) with the "never" and the
    // "rarely" titles; the call at each ladder step (with the gallery's two-wide nickname: the bare
    // name 72, a suffix 60, two forms 46, a shift 42, a long form 38) and at its floor (a long Latin
    // nickname, which may wrap after the nickname); a blank nickname (the mask); asks with one topic
    // and with every topic; the name-only count with and without its example; one bubble and six.
    'v-you-nickname-name': () => you({ forms: ['%%%'], form_counts: [32], bubbles: youBubblesOf(6, '%%%') }),
    'v-you-nickname-suffix': () => you({ forms: ['%%%ちゃん'], form_counts: [27], bubbles: youBubblesOf(6, '%%%ちゃん') }),
    'v-you-nickname-honorific': () => you({ forms: ['%%%さん'], form_counts: [31], bubbles: youBubblesOf(6, '%%%さん') }),
    'v-you-two-never': () => pronounYou('two', 0),
    'v-you-two-rarely': () => pronounYou('two', 4),
    'v-you-shift': () => pronounYou('shift', 3),
    'v-you-pronoun-never': () => pronounYou('pronoun', 0),
    'v-you-pronoun-rarely': () => pronounYou('pronoun', 3),
    'v-you-call-38': () => you({ forms: ['ねぇねぇ%%%ちゃん'], form_counts: [30], bubbles: youBubblesOf(4, 'ねぇねぇ%%%ちゃん') }),
    'v-you-nickname-latin': () => you({ forms: ['%%%ちゃん'], form_counts: [27], bubbles: youBubblesOf(6, '%%%ちゃん') }),
    'v-you-nickname-blank': () => you({ forms: ['%%%'], form_counts: [32], bubbles: youBubblesOf(6, '%%%') }),
    'v-you-asks-one-topic': () => you({ asks: { n: 11, topics: [{ key: 'eat', n: 6 }] }, bubbles: youBubblesOf(4, '%%%', ['form', 'ask']) }),
    'v-you-asks-topics': () => you({ asks: { n: 34, topics: SIX_TOPICS }, bubbles: youBubblesOf(6, '%%%', ['form', 'ask', 'note', 'ask']) }),
    'v-you-only-name': () => you({ only_name: { n: 5, text: '%%%ー！', date: '2026-04-02', message_id: 1, member_path: 'svc/messages/1 room' }, bubbles: youBubblesOf(5, '%%%') }),
    'v-you-only-name-no-text': () => you({ only_name: { n: 3, text: null, date: null, message_id: null, member_path: null }, bubbles: youBubblesOf(5, '%%%') }),
    'v-you-one-bubble': () => you({ bubbles: youBubblesOf(1, '%%%') }),
    'v-you-six-bubbles': () => you({ bubbles: youBubblesOf(6, '%%%', [], WIDE_YOU_LINES) }),
    // Four of her longest lines: two lines each at 22; the third (the indent slot) stays in the column.
    'v-you-long-bubbles': () => you({ bubbles: youBubblesOf(4, '%%%', [], LONG_YOU_LINES) }),
    // The fullest: the honorific title, every topic as a pill, the name-only count, six bubbles.
    'v-you-fullest': () => you({
        forms: ['%%%さん'], form_counts: [31], asks: { n: 34, topics: SIX_TOPICS },
        only_name: { n: 4, text: null, date: null, message_id: null, member_path: null }, bubbles: youBubblesOf(6, '%%%さん', ['form', 'ask', 'form', 'note'], WIDE_YOU_LINES),
    }),
    // Ref §B.6: one, two, three (the third spans) and four cards (the most served); her line at
    // each size and at its longest; the longest labels (English).
    'v-reminders-one': () => reminders(careCards(['umbrella'])),
    'v-reminders-two': () => reminders(careCards(['umbrella', 'water'], [CARE_LINES.short, CARE_LINES.mid])),
    'v-reminders-three': () => reminders(careCards(['umbrella', 'water', 'warm'], [CARE_LINES.short, CARE_LINES.mid, CARE_LINES.long])),
    'v-reminders-four': () => reminders(careCards(['umbrella', 'water', 'sleep', 'side'], [CARE_LINES.short, CARE_LINES.mid, CARE_LINES.long, CARE_LINES.longest])),
    'v-reminders-long-labels': () => reminders(careCards(['warm', 'easy', 'sleep', 'monday'], [CARE_LINES.longest, CARE_LINES.long, CARE_LINES.longest, CARE_LINES.mid])),
    // Ref §B.7: two prints and three; a caption that fills three lines and one past them; the
    // nickname mid-caption (a long one); every photo portrait, every one landscape; a photo that
    // does not load; the fullest (three prints, the longest captions).
    'v-for-you-two': () => forYou([GIFT_CAPTIONS.short, GIFT_CAPTIONS.sunset]),
    'v-for-you-three': () => forYou(THREE_GIFTS),
    'v-for-you-caption-full': () => forYou([GIFT_CAPTIONS.full, GIFT_CAPTIONS.sunset, GIFT_CAPTIONS.sky]),
    'v-for-you-caption-clamped': () => forYou([GIFT_CAPTIONS.clamped, GIFT_CAPTIONS.sunset, GIFT_CAPTIONS.sky]),
    'v-for-you-nickname': () => forYou([GIFT_CAPTIONS.nickname, GIFT_CAPTIONS.sunset, GIFT_CAPTIONS.short]),
    'v-for-you-portrait': () => forYou(THREE_GIFTS, ['portrait']),
    'v-for-you-landscape': () => forYou(THREE_GIFTS, ['landscape']),
    'v-for-you-missing-photo': () => {
        const recap = forYou(THREE_GIFTS);
        slideOf(recap, 'for_you').items[1].photo.media_url = '';
        return recap;
    },
    'v-for-you-fullest': () => forYou([GIFT_CAPTIONS.clamped, GIFT_CAPTIONS.full, GIFT_CAPTIONS.nickname]),
    // The long Latin nickname inside the clamped caption: the clamp still ends on a whole line.
    'v-for-you-nickname-clamped': () => forYou([GIFT_CAPTIONS.clamped, GIFT_CAPTIONS.full, GIFT_CAPTIONS.nickname]),
    // Ref §B.10: one to six tiles (three and fewer in one capped row); only photos, only her
    // lines; one kind and every kind; the longest line; the nickname in a line (a long one); a
    // total far above the tiles; the fullest (six tiles, every kind, a large total, the longest line).
    'v-stars-one': () => stars(1, [], { picture: 5 }),
    'v-stars-two': () => stars(1, STAR_TEXTS.slice(0, 1), { picture: 3, text: 2 }),
    'v-stars-three': () => stars(2, STAR_TEXTS.slice(0, 1), { picture: 4, text: 2 }),
    'v-stars-four': () => stars(3, STAR_TEXTS.slice(0, 1), { picture: 5, text: 3 }),
    'v-stars-five': () => stars(3, STAR_TEXTS.slice(0, 2), { picture: 5, voice: 1, text: 4 }),
    'v-stars-six': () => stars(4, STAR_TEXTS.slice(0, 2), { picture: 6, voice: 2, text: 5 }),
    'v-stars-photos-only': () => stars(6, [], { picture: 9 }),
    'v-stars-texts-only': () => stars(0, STAR_TEXTS, { text: 8 }),
    'v-stars-one-type': () => stars(3, [], { picture: 7 }),
    'v-stars-all-types': () => stars(3, STAR_TEXTS.slice(0, 3), { picture: 4, video: 2, voice: 1, text: 5 }),
    'v-stars-long-text': () => stars(2, [LONG_STAR_TEXT, STAR_TEXTS[2]], { picture: 4, text: 3 }),
    'v-stars-nickname': () => stars(2, [NICKNAME_STAR_TEXT, STAR_TEXTS[2]], { picture: 4, text: 3 }),
    'v-stars-many': () => stars(4, STAR_TEXTS.slice(0, 2), MANY_STARS),
    'v-stars-fullest': () => stars(4, [LONG_STAR_TEXT, NICKNAME_STAR_TEXT], MANY_STARS),
    // The total at the largest value of each step and the first of the next (the numeral and its
    // ★ stay in the 420 px column: 170 to 999, 132 to 9,999, 84 to 999,999, 72 to 9,999,999).
    'v-stars-total-999': () => starsTotal(999),
    'v-stars-total-1000': () => starsTotal(1000),
    'v-stars-total-9999': () => starsTotal(9999),
    'v-stars-total-10000': () => starsTotal(10000),
    'v-stars-total-999999': () => starsTotal(999_999),
    'v-stars-total-1000000': () => starsTotal(1_000_000),
    'v-stars-total-9999999': () => starsTotal(9_999_999),
    // Her ★ line at each size of the text tile (two photos, two lines, so two rows).
    'v-stars-text-22': () => stars(2, STAR_TEXTS_22, { picture: 4, text: 3 }),
    'v-stars-text-18': () => stars(2, STAR_TEXTS_18, { picture: 4, text: 3 }),
    'v-stars-text-16': () => stars(2, STAR_TEXTS_16, { picture: 4, text: 3 }),
    'v-stars-text-15': () => stars(2, STAR_TEXTS_15, { picture: 4, text: 3 }),
    // Ref §B.8: the pick by star and by longest; with and without the night line; no audio; no
    // avatar (the contract always serves the pick's time, so a call without one is not a variant:
    // `Voice.test.tsx` covers it); the minutes numeral at each step's largest real value (170 to
    // 999 in English, to 9,999 with 分鐘; 132 to 9,999 / 99,999; 84 to the 2026 year's 525,600); a longest
    // call over an hour and one under a minute; the fullest (the longest lines in every language).
    // Every variant's numbers agree: the calls can make the minutes, the longest fits in them, the
    // night calls are among the calls, and a `longest` pick is the longest call.
    'v-voice-pick-star': () => voice({ ...PLAIN, pick: STAR_PICK }),
    'v-voice-pick-longest': () => voice(PLAIN),
    'v-voice-no-night': () => voice({ ...PLAIN, night_count: null }),
    'v-voice-no-media': () => voice({ ...PLAIN, pick: { media_url: '' } }),
    'v-voice-no-avatar': () => voice(PLAIN, false),
    'v-voice-minutes-999': () => voiceYear(412, 999, 138, { date: '2026-08-14', time: '00:12', seconds: 312 }),
    'v-voice-minutes-9999': () => voiceYear(1240, 9999, 402, { date: '2026-08-14', time: '00:12', seconds: 1980 }),
    'v-voice-minutes-99999': () => voiceYear(9812, 99_999, 3120, { date: '2026-08-14', time: '00:12', seconds: 3725 }),
    // The whole of 2026 (not a leap year) in calls back to back, one an hour: the most minutes it holds.
    'v-voice-minutes-525600': () => voiceYear(8760, 525_600, 2190, { date: '2026-12-31', time: '23:00', seconds: 3600 }),
    'v-voice-longest-hour': () => voiceYear(12, 75, 5, { date: '2026-03-20', time: '23:30', seconds: 3725 }),
    'v-voice-longest-short': () => voiceYear(12, 8, 5, { date: '2026-03-20', time: '23:30', seconds: 48 }),
    'v-voice-fullest': () => voice({
        count: 1234, minutes: 999, night_count: 456,
        longest: { date: '2026-09-30', time: '23:58', seconds: 7325 },
        pick: { ...STAR_PICK, seconds: 7325 },
    }),
    // Ref §B.9: each fit outcome and size at the longest letter that still takes it (one more 🌸
    // takes the next), and one past two columns (it scrolls); a mark at the very start and the very
    // end, two adjacent, one wrapping over lines, one holding the nickname, one after an emoji
    // outside the BMP; the backend's （中略）; favourited and not; no photo, a portrait and a
    // landscape photo; a long Latin nickname; the fullest. Notes: two and three, the longest the
    // backend serves (40 columns each), the nickname in a note (a long one).
    'v-letter-one-16': () => letterFit({ columns: 1, size: 16 }),
    'v-letter-one-15': () => letterFit({ columns: 1, size: 15 }),
    'v-letter-one-14': () => letterFit({ columns: 1, size: 14 }),
    'v-letter-two-15': () => letterFit({ columns: 2, size: 15 }),
    'v-letter-two-14': () => letterFit({ columns: 2, size: 14 }),
    'v-letter-two-13': () => letterFit({ columns: 2, size: 13 }),
    // Two columns at 15 with a two-line served line where an even split puts the column break
    // (estimated lines 21-22 of 41) and a three-line one in the second paragraph: each must stay
    // whole (orphans / widows 2), never one visual line of it on either side.
    'v-letter-column-break': () => {
        const text = COLUMN_BREAK_LETTER;
        return letter(text, { highlights: [spanOf(text, LETTER_LINES[8])] });
    },
    'v-letter-scroll': () => {
        const text = `${letterAt({ columns: 2, size: 13 })}\n${LETTER_LINES.slice(2, 8).join('\n')}`;
        return letter(text, { highlights: [spanOf(text, LETTER_LINES[9])] });
    },
    'v-letter-mark-start': () => {
        const text = SHORT_LETTER.slice(LETTER_LINES[0].length + 1);
        return letter(text, { highlights: [[0, LETTER_LINES[1].length]] });
    },
    'v-letter-mark-end': () => letter(SHORT_LETTER, { highlights: [[SHORT_LETTER.length - LETTER_LINES[11].length, SHORT_LETTER.length]] }),
    'v-letter-marks-adjacent': () => {
        const text = SHORT_LETTER.replace(`${LETTER_LINES[9]}\n`, LETTER_LINES[9]);
        const first = spanOf(text, LETTER_LINES[9]);
        return letter(text, { highlights: [first, [first[1], first[1] + LETTER_LINES[10].length]] });
    },
    'v-letter-mark-wrapping': () => letter(SHORT_LETTER, { highlights: [spanOf(SHORT_LETTER, LETTER_LINES[8])] }),
    // Her own run of empty lines (one a line of ideographic spaces) before the last line, and two
    // at the very start: drawn as one empty line, none at the start, so it stays one column.
    'v-letter-blank-runs': () => {
        const last = LETTER_LINES[11];
        const body = SHORT_LETTER.slice(0, SHORT_LETTER.length - last.length).replace(/\n+$/, '');
        const text = `\n\u3000\n${body}${'\n'.repeat(10)}\u3000\u3000${'\n'.repeat(9)}${last}`;
        return letter(text, { highlights: [spanOf(text, LETTER_LINES[8])] });
    },
    // A mark over a served line break: drawn as one mark per line, in order.
    'v-letter-mark-two-lines': () => {
        const [start] = spanOf(SHORT_LETTER, LETTER_LINES[9]);
        return letter(SHORT_LETTER, { highlights: [[start, start + LETTER_LINES[9].length + 1 + LETTER_LINES[10].length]] });
    },
    'v-letter-mark-nickname': () => letter(SHORT_LETTER, { highlights: [spanOf(SHORT_LETTER, LETTER_LINES[2])] }),
    'v-letter-mark-astral': () => {
        const text = SHORT_LETTER.replace('%%%へ。', '%%%へ🌸🫶');
        return letter(text, { highlights: [spanOf(text, LETTER_LINES[2])] });
    },
    'v-letter-elided': () => withSlide(base(), 'letter', structuredClone(slideOf(recapCase('shift_resubscribed'), 'letter'))),
    'v-letter-favorited': () => withSlide(base(), 'letter', { favorited: true }),
    'v-letter-not-favorited': () => withSlide(base(), 'letter', { favorited: false }),
    'v-letter-no-photo': () => withSlide(base(), 'letter', { photo: null }),
    'v-letter-photo-portrait': () => withSlide(base(), 'letter', { photo: letterPhoto('portrait') }),
    'v-letter-photo-landscape': () => withSlide(base(), 'letter', { photo: letterPhoto('landscape') }),
    'v-letter-nickname-latin': () => letter(SHORT_LETTER, { highlights: [spanOf(SHORT_LETTER, LETTER_LINES[2])], favorited: true }),
    'v-letter-fullest': () => letterFit({ columns: 2, size: 13 }, { favorited: true, photo: letterPhoto('portrait') }),
    'v-letter-notes-two': () => notes(NOTES.slice(0, 2)),
    'v-letter-notes-three': () => notes(NOTES),
    'v-letter-notes-longest': () => notes(LONGEST_NOTES),
    'v-letter-notes-nickname': () => notes([NOTES[0], LONGEST_NOTES[0], NOTES[2]]),
    'v-sentence-cols-1': () => sentenceSlide({ text: SENTENCES.cols1 }),
    'v-sentence-cols-2': () => sentenceSlide({ text: SENTENCES.cols2 }),
    'v-sentence-cols-3': () => sentenceSlide({ text: SENTENCES.cols3 }),
    'v-sentence-cols-4': () => sentenceSlide({ text: SENTENCES.cols4 }),
    'v-sentence-longest': () => sentenceSlide({ text: SENTENCES.longest }),
    'v-sentence-fullest': () => sentenceSlide({ text: SENTENCES.longest, favorited: true }),
    'v-sentence-not-starred': () => sentenceSlide({ favorited: false }),
    'v-sentence-phrase': () => phraseSlide('今日もおつかれさまでした🌙', 36),
    'v-sentence-phrase-longest': () => phraseSlide('きょうも一日おつかれさま、ゆっくり休んでね🌙', 1234),
    'v-sentence-nickname-latin': () => sentenceSlide({ text: SENTENCES.nickname }),
    'v-sentence-nickname-blank': () => sentenceSlide({ text: SENTENCES.nickname }),
    'v-sentence-nickname-start': () => sentenceSlide({ text: SENTENCES.nicknameStart }),
    'v-sentence-nickname-end': () => sentenceSlide({ text: SENTENCES.nicknameEnd }),
    'v-sentence-digits': () => sentenceSlide({ text: SENTENCES.digits, date: '2026-12-25' }),
    'v-sentence-ascii': () => sentenceSlide({ text: SENTENCES.ascii }),
    'v-sentence-emoji': () => sentenceSlide({ text: SENTENCES.emoji }),
    'v-sentence-marks': () => sentenceSlide({ text: SENTENCES.marks }),
    'v-sentence-prolonged': () => sentenceSlide({ text: SENTENCES.prolonged }),
    'v-sentence-latin': () => sentenceSlide({ text: SENTENCES.latin }),
    'v-sentence-portrait': () => sentenceSlide({ text: SENTENCES.cols4 }, { w: 30, h: 40 }),
    'v-sentence-portrait-tall': () => sentenceSlide({ text: SENTENCES.longest }, { w: 600, h: 1800 }),
    'v-sentence-panorama': () => sentenceSlide({}, { w: 3000, h: 1000 }),
    'v-sentence-unknown-size': () => sentenceSlide({}, { w: null, h: null }),
    'v-sentence-white-photo': () => sentenceSlide({ text: SENTENCES.longest }, { media_url: flatPicture(recapTokens.color.onDark, 40, 30) }),
    'v-sentence-white-portrait': () => sentenceSlide({ text: SENTENCES.longest }, { w: 30, h: 40, media_url: flatPicture(recapTokens.color.onDark, 30, 40) }),
    'v-sentence-black-photo': () => sentenceSlide({ text: SENTENCES.longest }, { media_url: flatPicture(color.viewer.stage, 40, 30) }),
    'v-sentence-photo-fails': () => sentenceSlide({}, { media_url: '' }),
    // Spec §7.11 / Ref §B.11 flip: her face box decides the side (the stand-in picture rings the box).
    'v-sentence-face-left': () => sentenceSlide({}, { w: 2000, h: 1000, face: { x: 0.1, y: 0.2, w: 0.1, h: 0.2 }, is_her: true }),
    'v-sentence-face-right': () => sentenceSlide({}, { w: 2000, h: 1000, face: { x: 0.8, y: 0.2, w: 0.1, h: 0.2 }, is_her: true }),
    'v-sentence-face-centre': () => sentenceSlide({}, { w: 2000, h: 1000, face: { x: 0.25, y: 0, w: 0.5, h: 1 }, is_her: true }),
    'v-sentence-face-right-longest': () => sentenceSlide({ text: SENTENCES.longest, favorited: true }, { w: 2000, h: 1000, face: { x: 0.8, y: 0.2, w: 0.1, h: 0.2 }, is_her: true }),
    'v-sentence-face-right-white': () => sentenceSlide({ text: SENTENCES.longest, favorited: true }, {
        w: 2000, h: 1000, face: { x: 0.8, y: 0.2, w: 0.1, h: 0.2 }, is_her: true, media_url: flatPicture(recapTokens.color.onDark, 2000, 1000),
    }),
    'v-sentence-face-right-portrait': () => sentenceSlide({}, { w: 1000, h: 2000, face: { x: 0.6, y: 0.1, w: 0.2, h: 0.1 }, is_her: true }),
    // Not wide enough to fill the stage (1.1 < HERO_FILL_RATIO): drawn as a portrait, the text stays right.
    'v-sentence-face-right-near-square': () => sentenceSlide({}, { w: 1100, h: 1000, face: { x: 0.7, y: 0.15, w: 0.2, h: 0.25 }, is_her: true }),
    // Five balanced columns, capped at the rule's zone, on either side.
    'v-sentence-cols-5-wide': () => sentenceSlide({ text: SENTENCES.fiveWide }),
    'v-sentence-face-right-cols-5-wide': () => sentenceSlide({ text: SENTENCES.fiveWide }, { w: 2000, h: 1000, face: { x: 0.8, y: 0.2, w: 0.1, h: 0.2 }, is_her: true }),
    // The narrowest text on the left.
    'v-sentence-face-right-short': () => sentenceSlide({ text: SENTENCES.cols1 }, { w: 2000, h: 1000, face: { x: 0.8, y: 0.2, w: 0.1, h: 0.2 }, is_her: true }),
} satisfies Record<`v-${string}`, () => RecapPayload>;

export type GalleryVariantName = keyof typeof GALLERY_VARIANTS;

/** Variants drawn with their own nickname instead of the gallery's: a long Latin one, and none (the mask). */
export const GALLERY_VARIANT_NICKNAMES: Partial<Record<GalleryVariantName, string>> = {
    'v-you-nickname-latin': 'Alexandria Rose',
    'v-you-nickname-blank': '',
    'v-for-you-nickname': 'Alexandria Rose',
    'v-for-you-nickname-clamped': 'Alexandria Rose',
    'v-stars-nickname': 'Alexandria Rose',
    'v-letter-nickname-latin': 'Alexandria Rose',
    'v-letter-notes-nickname': 'Alexandria Rose',
    'v-sentence-nickname-latin': 'Alexandria Rose',
    'v-sentence-nickname-blank': '',
};

/** The nickname a gallery case is drawn with: its own when it names one, else `fallback`. */
export function galleryNickname(name: string, fallback: string): string {
    return isGalleryVariant(name) ? (GALLERY_VARIANT_NICKNAMES[name] ?? fallback) : fallback;
}

/** Every variant name, in declaration order. */
export const GALLERY_VARIANT_NAMES = Object.keys(GALLERY_VARIANTS) as GalleryVariantName[];

export const isGalleryVariant = (name: string): name is GalleryVariantName =>
    Object.prototype.hasOwnProperty.call(GALLERY_VARIANTS, name);

// ---------------------------------------------------------------------------------------------
// The year poster (spec §8.2): `PosterView`'s inputs, one variant per placement case.

/** What `PosterView` draws, short of the fit (computed from these) and the member and year. */
export interface PosterVariant {
    photo: RecapPhoto;
    text: string;
    date: string | null;
    phraseCount?: number;
    nickname: string;
    showNickname: boolean;
    soft: boolean;
    weekly: number[];
}

/**
 * The longest text the poster is ever given: `POSTER_TEXT_MAX` (120) characters with a key of
 * `POSTER_SIG_MAX` (64) letters (`backend/services/memories/recap_text.py`). Invented: five
 * phrases of 13, 13, 13, 13 and 12 letters, each filled to 24 characters with one mark, which the
 * key drops (`heart.sig_key`). No nickname placeholder: its length is the same for every fan.
 */
const LONGEST_PHRASES = ['ことしもたくさんわらったね', 'あめのひもはれのひもそばに', 'てがみをよんでげんきがでた', 'らいねんもおなじばしょでね', 'ゆっくりあるいていこうね'] as const;
const LONGEST_MARKS = ['\u{1F338}', '\u{2728}', '\u{1F340}', '\u{1F319}', '\u{1F31F}'] as const;
const POSTER_LONGEST = LONGEST_PHRASES
    .map((phrase, i) => phrase + LONGEST_MARKS[i].repeat(24 - Array.from(phrase).length))
    .join('');

/**
 * Sentences the backend lets through (120 characters at most, a key of 10 to 64) that the paper
 * layout cannot draw whole, and one that has no break point. Invented.
 * `POSTER_RUN`: the letters of `POSTER_LONGEST` with commas, then all 52 marks in one run: 120
 * characters whose columns are 28, 28, 32 and 32 em.
 * `POSTER_PROLONGED`: 46 characters, thirty of them one prolonged sound mark after another, which
 * `vsplit` never cuts: columns of 12 and 34 em.
 * `POSTER_LATIN`: a run of 48 Latin letters. It has no break point, and it is wider on the page
 * than the estimate takes it for (0.55 em a letter).
 */
const POSTER_RUN = `${LONGEST_PHRASES.join('、')}${'\u{2728}'.repeat(52)}`;
const POSTER_PROLONGED = `きょうもたのしかったよ、やった${'ー'.repeat(30)}！`;
const POSTER_LATIN = `きょうはほんとうにたのしかった、${'w'.repeat(48)}`;

/**
 * The poster's invented texts: short (with a two-digit number), the default, long, the longest the
 * poster takes, three shapes the fit has to guard, and her phrase.
 */
const POSTER_TEXTS = {
    short: 'あした24日、%%%に会えるね',
    default: '%%%がいてくれたから、今日もがんばれたよ',
    long: 'あしたも%%%に会えるって思うだけで、どんなに寒い朝でもちゃんと起きられるんだよ、ほんとうにありがとう',
    longest: POSTER_LONGEST,
    run: POSTER_RUN,
    prolonged: POSTER_PROLONGED,
    latin: POSTER_LATIN,
    phrase: 'おやすみなさい',
    /** Packs into two rows of 20 and 21 em at 17 px: wider than the 396 px box holds at 20 px (18.86 em). */
    rows17: 'ねえ%%%、きょうはほんとうにありがとう、あしたもいっしょにわらおうね、またあおうね',
    /** Packs into two rows of 20 and 23 em at 15 px. */
    rows15: '%%%へ、ことしいちばんうれしかったのは、あの日のおてがみをよんだときでした、ありがとう',
} as const;

/** A long nickname: 20 full-width characters (invented). */
const POSTER_LONG_NICKNAME = 'ゆき'.repeat(10);

/** 53 weeks: quiet ones, a few empty, a busy spring and one clear maximum (week 31). */
const POSTER_WEEKLY: readonly number[] = [
    3, 5, 0, 4, 6, 8, 7, 0, 5, 9, 12, 14, 11, 10, 13, 9, 8, 0, 6, 7, 9, 11, 10, 12, 15, 14, 13, 16, 18, 17, 21,
    36, 19, 14, 12, 0, 8, 9, 7, 6, 10, 11, 9, 8, 7, 0, 5, 6, 9, 12, 14, 10, 4,
];

/** A served photo at `w` × `h` with her box `face`, its picture drawn by `pictureFor` (an invented id from 9000). */
function posterPhoto(id: number, w: number | null, h: number | null, face: RecapPhoto['face']): RecapPhoto {
    const photo: Omit<RecapPhoto, 'media_url'> = {
        message_id: 9000 + id,
        member_path: '日向坂46/messages/34 空野 ひかり/58 空野 ひかり',
        date: '2026-05-24',
        w,
        h,
        face,
        is_her: face ? true : null,
        favorited: false,
    };
    return { ...photo, media_url: pictureFor({ ...photo, media_url: '' }) };
}

function posterVariant(photo: RecapPhoto, patch: Partial<PosterVariant> = {}): PosterVariant {
    return {
        photo, text: POSTER_TEXTS.default, date: '2026-05-24', nickname: 'ゆき', showNickname: true, soft: false,
        weekly: [...POSTER_WEEKLY], ...patch,
    };
}

/** The default photo: landscape, her face on the left. */
const faceLeft = (id: number) => posterPhoto(id, 2000, 1000, { x: 0.1, y: 0.2, w: 0.1, h: 0.2 });

/**
 * The poster gallery's variants (`?view=design&poster=<layout>&variant=<name>`): where her face
 * is (left, right, centre, filling the picture, none, too wide for a side: rows, long rows at 17 and
 * 15 px), the text's length (short, long, the longest the poster takes, alone and with a long
 * nickname, two the paper layout cannot hold and one with no break point), her phrase, a photo of unknown size, Soft focus
 * and the hidden nickname. A fresh copy on every call.
 */
export const POSTER_VARIANTS: Record<string, () => PosterVariant> = {
    'face-left': () => posterVariant(faceLeft(1)),
    'face-right': () => posterVariant(posterPhoto(2, 2000, 1000, { x: 0.8, y: 0.2, w: 0.1, h: 0.2 })),
    'face-centre': () => posterVariant(posterPhoto(3, 1000, 1250, { x: 0.4, y: 0.15, w: 0.2, h: 0.2 })),
    'face-large': () => posterVariant(posterPhoto(4, 1000, 1250, { x: 0.05, y: 0.02, w: 0.9, h: 0.96 })),
    'face-none': () => posterVariant(posterPhoto(5, 2000, 1000, null)),
    // No side has room beside a face this wide, so the rows go below her.
    'face-wide': () => posterVariant(posterPhoto(12, 1000, 1250, { x: 0.2, y: 0.05, w: 0.6, h: 0.35 })),
    // Long rows below a wide face, low enough that 19 px covers her and 17 px (then 15 px) clears
    // her: rows longer than the measuring box holds at 20 px, measured as they are drawn.
    'rows-17': () => posterVariant(posterPhoto(13, 1000, 1250, { x: 0.2, y: 0.3, w: 0.6, h: 0.2 }), { text: POSTER_TEXTS.rows17 }),
    'rows-15': () => posterVariant(posterPhoto(14, 1000, 1250, { x: 0.2, y: 0.36, w: 0.6, h: 0.2 }), { text: POSTER_TEXTS.rows15 }),
    'text-long': () => posterVariant(faceLeft(6), { text: POSTER_TEXTS.long }),
    // The longest text the poster takes (120 characters): it must stay whole in both layouts.
    'text-longest': () => posterVariant(faceLeft(15), { text: POSTER_TEXTS.longest }),
    // The longest text with a long nickname in the foot: the nickname has no maximum length in the
    // settings, so 20 full-width characters (invented) stand for a long one.
    'text-longest-nickname': () => posterVariant(faceLeft(19), { text: POSTER_TEXTS.longest, nickname: POSTER_LONG_NICKNAME }),
    // More than the paper layout holds (drawn full-bleed whatever is asked): 120 characters ending in one run of
    // marks, on a photo whose face is high enough for the rows to clear it, and thirty prolonged sound marks in a row.
    'text-run': () => posterVariant(posterPhoto(16, 2000, 1000, { x: 0.1, y: 0.05, w: 0.1, h: 0.15 }), { text: POSTER_TEXTS.run }),
    'text-prolonged': () => posterVariant(faceLeft(17), { text: POSTER_TEXTS.prolonged }),
    // A run with no break point: the rows' block has to break inside it.
    'text-latin': () => posterVariant(faceLeft(18), { text: POSTER_TEXTS.latin }),
    'text-short': () => posterVariant(faceLeft(7), { text: POSTER_TEXTS.short }),
    phrase: () => posterVariant(faceLeft(8), { text: POSTER_TEXTS.phrase, date: null, phraseCount: 128 }),
    'no-size': () => posterVariant(posterPhoto(9, null, null, null)),
    soft: () => posterVariant(faceLeft(10), { soft: true }),
    'nickname-hidden': () => posterVariant(faceLeft(11), { showNickname: false }),
};

/** Variants drawn for another group than the page's: `other-group` is a group that is not a 坂 group (the foot's "walked together" tagline). */
export const POSTER_STYLE_VARIANT_SERVICE: Readonly<Record<string, string>> = { 'other-group': 'yodel' };

/**
 * The style gallery's variants (`?view=design&posterStyle=<style>&variant=<name>`), each a payload
 * built from a contract case (so it stays one the backend could serve): the Title page with three
 * and two facts, with her phrase as the line and with no line; the Year map of a whole year, of a
 * year still running, of a fan who subscribed late, with one pin, with no photo and of a group that
 * is not a 坂 group (`other-group`, drawn for `yodel`); Twelve months
 * with seven, twelve and six months of photos. A fresh copy on every call.
 */
export const POSTER_STYLE_VARIANTS: Record<PosterStyleShot, Record<string, () => RecapPayload>> = {
    title_page: {
        'three-facts': () => recapCase('full_final'),
        'two-facts': () => {
            const r = recapCase('full_final');
            r.poster!.facts = [{ key: 'voice', n: 6, m: 7 }, { key: 'messages', n: r.period!.messages }];
            return r;
        },
        'phrase-line': () => {
            const r = recapCase('full_final');
            const s = r.slides.find((x) => x.key === 'sentence');
            if (s && s.key === 'sentence') s.data.sentence = { ...s.data.sentence, text: 'あしたも%%%に会えるって思うだけで、どんなに寒い朝でもちゃんと起きられるんだよ' };
            r.poster!.phrase = 'おやすみなさい';
            return r;
        },
        'no-line': () => {
            const r = recapCase('full_final');
            const s = r.slides.find((x) => x.key === 'sentence');
            if (s && s.key === 'sentence') s.data.sentence = { ...s.data.sentence, text: 'あしたも%%%に会えるって思うだけで、どんなに寒い朝でもちゃんと起きられるんだよ' };
            r.poster!.phrase = null;
            return r;
        },
    },
    year_map: {
        'whole-year': () => recapCase('full_final'),
        'year-so-far': () => recapCase('full_partial'),
        'subscribed-late': () => recapCase('shift_resubscribed'),
        'one-pin': () => {
            const r = recapCase('full_final');
            const m = r.slides.find((x) => x.key === 'year_map');
            if (m && m.key === 'year_map') m.data.pins = m.data.pins.slice(0, 1);
            return r;
        },
        'no-photos': () => {
            const r = recapCase('standard');
            r.poster!.counts = { ...r.poster!.counts, photos: 0 };
            return r;
        },
        'other-group': () => recapCase('full_final'),
    },
    twelve_months: {
        seven: () => recapCase('full_final'),
        twelve: () => {
            const r = recapCase('full_final');
            const c = r.slides.find((x) => x.key === 'cover');
            if (c && c.key === 'cover') {
                const film = c.data.film;
                c.data.film = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, photo: film[i % film.length].photo }));
            }
            return r;
        },
        'six-so-far': () => {
            const r = recapCase('full_partial');
            const c = r.slides.find((x) => x.key === 'cover');
            if (c && c.key === 'cover') c.data.film = c.data.film.slice(0, 6);
            return r;
        },
    },
};
