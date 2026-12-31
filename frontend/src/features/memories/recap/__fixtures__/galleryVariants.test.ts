import { describe, it, expect } from 'vitest';
import type { RecapSlideKey } from '../api';
import { bubbleSize, formatCount, voiceMinutesSize, VOICE_YEAR_MINUTES, starTextColumns, starTextStep, starsTotalSize, herDayTimeCopy, reminderLineSize, youBubbleFit, youBubbles, youCall, youCallSize, youCallWraps, youTitleCopy } from '../recapCopy';
import i18n from '../../../../i18n';
import { yearGrid } from '../slides/kit/yearGrid';
import { fitLetter } from '../slides/kit/fitLetter';
import { letterPieces } from '../slides/kit/letterPieces';
import type { LetterData, SentenceData, VoiceData } from '../api';
import { vsplit } from '../slides/kit/vsplit';
import { isLandscape } from '../slides/kit/objpos';
import { sentenceBlock } from '../recapCopy';
import { dlen } from '../slides/kit/text';
import { variantSlideKey } from '../gallery';
import { SLIDE_KEYS } from '../slideRegistry';
import { GALLERY_VARIANTS, GALLERY_VARIANT_NAMES, POSTER_STYLE_VARIANTS, POSTER_VARIANTS, galleryNickname, isGalleryVariant, withRecap } from './galleryVariants';
import { RECAP_CASES, recapCase, slideOf } from './v8';
import { POSTER, estimateMeasure } from '../poster/fitPoster';
import { posterFits, posterNickname, shownLayout } from '../poster/posterFits';
import { filmOf } from '../poster/posterStyles';

/** The slide a variant is about, as the gallery reads it (`v-first-words-…` → first_words). */
const slideOfName = (name: string): RecapSlideKey | undefined =>
    (variantSlideKey(name, SLIDE_KEYS) as RecapSlideKey | null) ?? undefined;

const NICK = 'ゆき';

describe('gallery variants', () => {
    it.each(GALLERY_VARIANT_NAMES)('%s is named v-<slide>-<words>, builds, and still has its slide', (name) => {
        expect(name).toMatch(/^v-[a-z0-9]+(-[a-z0-9]+)*$/);
        const key = slideOfName(name);
        expect(key, `no slide key starts ${name}`).toBeDefined();
        const recap = GALLERY_VARIANTS[name]();
        expect(recap.slides.some((s) => s.key === key)).toBe(true);
        // A fresh copy each time: one caller cannot change another's.
        expect(GALLERY_VARIANTS[name]()).not.toBe(recap);
        expect(GALLERY_VARIANTS[name]()).toEqual(recap);
    });

    it('never shares a name with a fixture case', () => {
        for (const name of GALLERY_VARIANT_NAMES) expect((RECAP_CASES as string[]).includes(name)).toBe(false);
        expect(isGalleryVariant('v-cover-no-photo')).toBe(true);
        expect(isGalleryVariant('standard')).toBe(false);
        expect(isGalleryVariant('toString')).toBe(false);
    });

    it('cover variants: no photo, one film item, twelve film items', () => {
        expect(slideOf(GALLERY_VARIANTS['v-cover-no-photo'](), 'cover').photo).toBeNull();
        expect(slideOf(GALLERY_VARIANTS['v-cover-film-one'](), 'cover').film).toHaveLength(1);
        const twelve = slideOf(GALLERY_VARIANTS['v-cover-film-twelve'](), 'cover').film;
        expect(twelve.map((f) => f.month)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    });

    it('first_words variants sit in the bands their names say', () => {
        const text = (name: keyof typeof GALLERY_VARIANTS) => slideOf(GALLERY_VARIANTS[name](), 'first_words').text;
        expect(dlen(text('v-first-words-short'), NICK)).toBeLessThanOrEqual(12);
        expect(bubbleSize(text('v-first-words-short'), NICK)).toBe(46);
        const mid = dlen(text('v-first-words-mid'), NICK);
        expect(mid).toBeGreaterThan(30);
        expect(mid).toBeLessThanOrEqual(56);
        expect(bubbleSize(text('v-first-words-mid'), NICK)).toBe(30);
        const long = text('v-first-words-long');
        expect(long.endsWith('…')).toBe(true);
        expect(Array.from(long).length).toBeLessThanOrEqual(84);
        expect(bubbleSize(long, NICK)).toBe(22);
        expect(text('v-first-words-latin')).toMatch(/^[\x20-\x7e]+$/);
        // The placeholder is in at least one of them.
        expect(GALLERY_VARIANT_NAMES.some((n) => JSON.stringify(GALLERY_VARIANTS[n]()).includes('%%%'))).toBe(true);
    });

    it('her_day variants: each thin state and band their names say', () => {
        const day = (name: keyof typeof GALLERY_VARIANTS) => slideOf(GALLERY_VARIANTS[name](), 'her_day');
        expect(day('v-her-day-no-phrases').phrases).toEqual([]);
        expect(day('v-her-day-morning-only')).toMatchObject({ ohayo_days: 42, oyasumi_days: null });
        expect(day('v-her-day-night-only')).toMatchObject({ ohayo_days: null, oyasumi_days: 120 });
        expect(day('v-her-day-every-line').phrases).toHaveLength(3);
        expect(day('v-her-day-no-medians')).toMatchObject({ first_median_min: null, last_median_min: null });
        expect(herDayTimeCopy(day('v-her-day-close-medians'))?.key).toBe('recap.herDay.around');
        expect(herDayTimeCopy(day('v-her-day-range-medians'))?.key).toBe('recap.herDay.range');
        for (const [name, peak] of [['v-her-day-peak-midnight', 0], ['v-her-day-peak-noon', 12]] as const) {
            const d = day(name);
            expect(d.peak_hour).toBe(peak);
            expect(Math.max(...d.hours)).toBe(d.hours[peak]);
        }
    });

    it('months variants: the counts, the missing photo and line, the long line, the nickname, one photo shape', () => {
        const cells = (name: keyof typeof GALLERY_VARIANTS) => slideOf(GALLERY_VARIANTS[name](), 'months').cells;
        for (const [name, n] of [['v-months-one', 1], ['v-months-six', 6], ['v-months-seven', 7], ['v-months-twelve', 12]] as const) {
            expect(cells(name).map((c) => c.month)).toEqual(Array.from({ length: n }, (_, i) => i + 1));
            expect(cells(name).every((c) => c.photo && c.line)).toBe(true);
        }
        expect(cells('v-months-no-photo').filter((c) => c.photo === null)).toHaveLength(1);
        expect(cells('v-months-no-line').filter((c) => c.line === null)).toHaveLength(1);
        expect(dlen(cells('v-months-long-line')[1].line!.text, NICK)).toBeGreaterThan(80);
        expect(cells('v-months-nickname')[0].line!.text).toContain('%%%');
        expect(cells('v-months-landscape').every((c) => c.photo!.w! > c.photo!.h!)).toBe(true);
        expect(cells('v-months-portrait').every((c) => c.photo!.h! > c.photo!.w!)).toBe(true);
        // Each month's photo is its own message, so the stand-in pictures differ.
        expect(new Set(cells('v-months-twelve').map((c) => c.photo!.message_id)).size).toBe(12);
    });

    it('year_map variants: rows, heat steps, off days, shared date, quiet day, quotes, no pins', () => {
        const recapOf = (name: keyof typeof GALLERY_VARIANTS) => GALLERY_VARIANTS[name]();
        const gridOf = (name: keyof typeof GALLERY_VARIANTS) => {
            const r = recapOf(name);
            const map = slideOf(r, 'year_map');
            return yearGrid(map, r.year, r.period, map.pins.map((p, i) => ({ date: p.date, number: i + 1 })));
        };
        const few = gridOf('v-year-map-few-months');
        expect(few.rows).toHaveLength(7);
        expect(few.rows[0].days[0].state).toBe('outside');
        expect(few.fallbacks).toEqual([]);
        const levelsOf = (name: keyof typeof GALLERY_VARIANTS) =>
            gridOf(name).rows.flatMap((r) => r.days).map((d) => d.level).filter((l): l is NonNullable<typeof l> => l !== null);
        const spread = levelsOf('v-year-map-spread');
        expect(slideOf(recapOf('v-year-map-spread'), 'year_map').quartiles).toEqual([1, 2, 3]);
        expect([...new Set(spread)].sort()).toEqual([1, 2, 3, 4]);
        // The darkest step holds the rarer days.
        expect(spread.filter((l) => l === 4).length / spread.length).toBeLessThan(0.25);
        const tied = levelsOf('v-year-map-tied');
        expect([...new Set(tied)].sort()).toEqual([1, 4]);
        expect(tied.filter((l) => l === 1).length).toBeGreaterThan(tied.filter((l) => l === 4).length);
        expect(gridOf('v-year-map-off').legend.off).toBe(true);
        const shared = slideOf(recapOf('v-year-map-shared-date'), 'year_map').pins.map((p) => p.date);
        expect(new Set(shared).size).toBe(shared.length - 1);
        const quiet = slideOf(recapOf('v-year-map-quiet'), 'year_map');
        const quietPin = quiet.pins.find((p) => p.kind === 'quiet')!;
        expect(quiet.counts[quietPin.date]).toBeUndefined();
        const quotes = slideOf(recapOf('v-year-map-quotes'), 'year_map').pins;
        expect(quotes).toHaveLength(5);
        expect(quotes.some((p) => p.quote === null)).toBe(true);
        expect(quotes.some((p) => p.quote?.includes('%%%'))).toBe(true);
        expect(slideOf(recapOf('v-year-map-no-pins'), 'year_map').pins).toEqual([]);
        // The count limits: five cards with a quiet day, and four, every quote long enough to clamp.
        const five = slideOf(recapOf('v-year-map-five-quiet'), 'year_map').pins;
        expect(five).toHaveLength(5);
        expect(new Set(five.map((p) => p.date)).size).toBe(5);
        expect(five.filter((p) => p.kind === 'quiet')).toHaveLength(1);
        expect(five.filter((p) => p.kind !== 'quiet').every((p) => (p.quote ?? '').length >= 40)).toBe(true);
        const four = slideOf(recapOf('v-year-map-four'), 'year_map').pins;
        expect(four).toHaveLength(4);
        expect(new Set(four.map((p) => p.date)).size).toBe(4);
        expect(four.every((p) => p.quote !== null)).toBe(true);
        // The busiest day that is also the latest: five cards, one with two details on its date line.
        const both = slideOf(recapOf('v-year-map-five-both'), 'year_map').pins;
        expect(both).toHaveLength(6);
        expect(new Set(both.map((p) => p.date)).size).toBe(5);
        expect(both.filter((p) => p.kind === 'top_day' || p.kind === 'latest').map((p) => p.date)).toEqual(['2026-05-05', '2026-05-05']);
        expect(gridOf('v-year-map-five-both').fallbacks).toEqual([]);
        expect(gridOf('v-year-map-five-quiet').fallbacks).toEqual([]);
        expect(gridOf('v-year-map-four').fallbacks).toEqual([]);
        // Where the map's counts change, the period's counts follow them, so the foot stays true.
        for (const name of ['v-year-map-few-months', 'v-year-map-spread', 'v-year-map-tied', 'v-year-map-off'] as const) {
            const r = recapOf(name);
            const map = slideOf(r, 'year_map');
            const values = Object.values(map.counts);
            expect(r.period!.days_with_messages, name).toBe(values.length);
            expect(r.period!.messages, name).toBe(values.reduce((a, b) => a + b, 0));
        }
    });

    it('you variants: each mode and title, the call at each ladder step and past its floor, asks, the name-only line, the bubbles', () => {
        const t = i18n.getFixedT('zh-TW');
        const data = (name: keyof typeof GALLERY_VARIANTS) => slideOf(GALLERY_VARIANTS[name](), 'you');
        const nick = (name: keyof typeof GALLERY_VARIANTS) => galleryNickname(name, NICK);
        const titleKey = (name: keyof typeof GALLERY_VARIANTS) => youTitleCopy(data(name), 2026, t)?.key;
        expect(titleKey('v-you-nickname-name')).toBe('recap.you.titleName');
        expect(titleKey('v-you-nickname-suffix')).toBe('recap.you.titleNickname');
        expect(titleKey('v-you-nickname-honorific')).toBe('recap.you.titleHonorific');
        expect(titleKey('v-you-two-never')).toBe('recap.you.titleTwoNone');
        expect(titleKey('v-you-two-rarely')).toBe('recap.you.titleTwoRare');
        expect(titleKey('v-you-shift')).toBe('recap.you.titleShift');
        expect(titleKey('v-you-pronoun-never')).toBe('recap.you.titlePronounNone');
        expect(titleKey('v-you-pronoun-rarely')).toBe('recap.you.titlePronounRare');
        const size = (name: keyof typeof GALLERY_VARIANTS) => youCallSize(youCall(data(name), nick(name))!.length);
        expect(size('v-you-nickname-name')).toBe(72);
        expect(size('v-you-nickname-suffix')).toBe(60);
        expect(size('v-you-two-never')).toBe(46);
        expect(size('v-you-shift')).toBe(42);
        expect(size('v-you-call-38')).toBe(38);
        expect(youCallWraps(youCall(data('v-you-call-38'), NICK)!.length)).toBe(false);
        expect(size('v-you-nickname-latin')).toBe(38);
        expect(youCallWraps(youCall(data('v-you-nickname-latin'), nick('v-you-nickname-latin'))!.length)).toBe(true);
        expect(nick('v-you-nickname-latin')).toMatch(/^[A-Za-z ]{12,}$/);
        expect(nick('v-you-nickname-blank')).toBe('');
        expect(nick('v-you-shift')).toBe(NICK);
        expect(galleryNickname('full_final', NICK)).toBe(NICK);
        // A shift's bubbles: the first form before the shift month, the second after it.
        const shift = data('v-you-shift');
        expect(shift.mode === 'shift' && shift.shift_month).toBe(6);
        for (const b of shift.bubbles) if (b.kind === 'form') expect(b.form).toBe(b.date < '2026-06-01' ? 'きみ' : 'あなた');
        expect(data('v-you-asks-one-topic').asks?.topics).toHaveLength(1);
        expect(data('v-you-asks-topics').asks?.topics).toHaveLength(6);
        expect(youBubbles(data('v-you-only-name')).items.map((b) => b.kind)).toContain('only');
        expect(data('v-you-only-name-no-text').only_name).toEqual({ n: 3, text: null, date: null, message_id: null, member_path: null });
        expect(data('v-you-one-bubble').bubbles).toHaveLength(1);
        expect(data('v-you-six-bubbles').bubbles).toHaveLength(6);
        // The widest: every line within two columns of the served 26, with the gallery's nickname.
        for (const b of data('v-you-six-bubbles').bubbles) expect(dlen(b.text, NICK)).toBeGreaterThanOrEqual(24);
        for (const b of data('v-you-fullest').bubbles) expect(dlen(b.text, NICK)).toBe(26);
        // Every variant's bubbles are within the served width (26) and set at 22 with the gallery's nickname.
        // The longest: 27 – 40 columns each, two lines at 22; the indent slot (a two-line bubble) is not indented.
        const long = data('v-you-long-bubbles').bubbles;
        for (const b of long) expect(dlen(b.text, NICK)).toBeGreaterThanOrEqual(27);
        for (const b of long) expect(dlen(b.text, NICK)).toBeLessThanOrEqual(40);
        expect(Math.max(...long.map((b) => dlen(b.text, NICK)))).toBeGreaterThanOrEqual(38);
        expect(youBubbleFit(long.map((b) => b.text), NICK)).toEqual({ size: 22, lines: 2, indent: [false, false, false, false], tight: false });
        const wide = new Set(['v-you-nickname-latin', 'v-you-long-bubbles']);
        for (const name of GALLERY_VARIANT_NAMES.filter((n) => n.startsWith('v-you-') && !wide.has(n))) {
            for (const b of data(name).bubbles) expect(dlen(b.text, nick(name)), name).toBeLessThanOrEqual(26);
            expect(youBubbleFit(data(name).bubbles.map((b) => b.text), nick(name)).size, name).toBe(22);
            // Served bubbles are in date order.
            const dates = data(name).bubbles.map((b) => b.date);
            expect([...dates].sort(), name).toEqual(dates);
        }
        const fullest = data('v-you-fullest');
        expect(fullest.asks?.topics).toHaveLength(6);
        expect(fullest.only_name).not.toBeNull();
        expect(fullest.bubbles).toHaveLength(6);
    });

    it('reminders variants: one to four cards, her line at each size and at its longest, the longest labels', () => {
        const cards = (name: keyof typeof GALLERY_VARIANTS) => slideOf(GALLERY_VARIANTS[name](), 'reminders').cards;
        expect(cards('v-reminders-one')).toHaveLength(1);
        expect(cards('v-reminders-two')).toHaveLength(2);
        expect(cards('v-reminders-three')).toHaveLength(3);
        expect(cards('v-reminders-four')).toHaveLength(4);
        expect(cards('v-reminders-four').map((c) => reminderLineSize(c.text, NICK))).toEqual([25, 22, 18, 18]);
        // The longest: a served line's key is at most 34 characters, the nickname drawn on top.
        const longest = cards('v-reminders-four')[3].text;
        expect(Array.from(longest.replace('%%%', '')).length).toBeLessThanOrEqual(40);
        expect(dlen(longest, NICK)).toBeGreaterThan(dlen(cards('v-reminders-four')[2].text, NICK));
        expect(cards('v-reminders-long-labels').map((c) => c.topic)).toEqual(['warm', 'easy', 'sleep', 'monday']);
    });

    it('for_you variants: two and three prints, a full and a clamped caption, the nickname, each photo shape, a missing photo', () => {
        const items = (name: keyof typeof GALLERY_VARIANTS) => slideOf(GALLERY_VARIANTS[name](), 'for_you').items;
        expect(items('v-for-you-two')).toHaveLength(2);
        expect(items('v-for-you-three')).toHaveLength(3);
        // Every caption is within the served 60 characters.
        for (const name of GALLERY_VARIANT_NAMES.filter((n) => n.startsWith('v-for-you-'))) {
            for (const item of items(name)) expect(Array.from(item.caption.replace(/%%%/g, '')).length, name).toBeLessThanOrEqual(60);
        }
        // Three lines at 19 columns (304 px at 16): one caption fills them, one runs past them.
        const full = dlen(items('v-for-you-caption-full')[0].caption, NICK);
        expect(full).toBeGreaterThan(38);
        expect(full).toBeLessThanOrEqual(56);
        expect(dlen(items('v-for-you-caption-clamped')[0].caption, NICK)).toBeGreaterThan(57);
        expect(items('v-for-you-nickname')[0].caption).toContain('%%%');
        expect(galleryNickname('v-for-you-nickname', NICK)).toMatch(/^[A-Za-z ]{12,}$/);
        expect(items('v-for-you-portrait').every((i) => i.photo.h! > i.photo.w!)).toBe(true);
        expect(items('v-for-you-landscape').every((i) => i.photo.w! > i.photo.h!)).toBe(true);
        expect(items('v-for-you-missing-photo')[1].photo.media_url).toBe('');
        expect(items('v-for-you-fullest')).toHaveLength(3);
        expect(items('v-for-you-nickname-clamped')[0].caption).toContain('%%%');
        expect(galleryNickname('v-for-you-nickname-clamped', NICK)).toMatch(/^[A-Za-z ]{12,}$/);
        expect(dlen(items('v-for-you-nickname-clamped')[0].caption, 'Alexandria Rose')).toBeGreaterThan(57);
    });

    it('stars variants: one to six tiles, only photos, only texts, one and every kind, a long text, the nickname, a large total', () => {
        const data = (name: keyof typeof GALLERY_VARIANTS) => slideOf(GALLERY_VARIANTS[name](), 'stars');
        const count = (name: keyof typeof GALLERY_VARIANTS) => data(name).photos.length + data(name).texts.length;
        (['one', 'two', 'three', 'four', 'five', 'six'] as const).forEach((n, i) => {
            expect(count(`v-stars-${n}`)).toBe(i + 1);
            if (i > 0) expect(data(`v-stars-${n}`).texts.length, n).toBeGreaterThan(0);
        });
        expect(data('v-stars-photos-only').texts).toHaveLength(0);
        expect(data('v-stars-photos-only').photos).toHaveLength(6);
        expect(data('v-stars-texts-only').photos).toHaveLength(0);
        expect(data('v-stars-texts-only').texts).toHaveLength(6);
        expect(Object.keys(data('v-stars-one-type').by_type)).toEqual(['picture']);
        expect(Object.keys(data('v-stars-all-types').by_type).sort()).toEqual(['picture', 'text', 'video', 'voice']);
        // A served ★ text is clipped to 60 characters or three lines.
        const long = data('v-stars-long-text').texts[0].text;
        expect(Array.from(long).length).toBeLessThanOrEqual(60);
        expect(long.split('\n').length).toBeLessThanOrEqual(3);
        expect(data('v-stars-nickname').texts.some((t) => t.text.includes('%%%'))).toBe(true);
        expect(galleryNickname('v-stars-nickname', NICK)).toMatch(/^[A-Za-z ]{12,}$/);
        expect(data('v-stars-many').total).toBe(1240);
        expect(count('v-stars-fullest')).toBe(6);
        // The totals at each step's boundaries, sized as their names say.
        const totalSize = (name: keyof typeof GALLERY_VARIANTS) => starsTotalSize(formatCount(data(name).total, 'zh-TW'));
        expect(totalSize('v-stars-total-999')).toBe(170);
        expect(totalSize('v-stars-total-1000')).toBe(132);
        expect(totalSize('v-stars-total-9999')).toBe(132);
        expect(totalSize('v-stars-total-10000')).toBe(84);
        expect(totalSize('v-stars-total-999999')).toBe(84);
        expect(totalSize('v-stars-total-1000000')).toBe(72);
        expect(totalSize('v-stars-total-9999999')).toBe(72);
        // Her lines at each text size; every served-shape line within 60 characters / three lines.
        const steps = [['v-stars-text-22', 22], ['v-stars-text-18', 18], ['v-stars-text-16', 16], ['v-stars-text-15', 15]] as const;
        for (const [name, size] of steps) {
            // Each step's variant holds a line exactly as wide as the step takes whole.
            if (size !== 15) {
                const widest = Math.max(...data(name).texts.flatMap((t) => t.text.split('\n').map((l) => dlen(l, NICK))));
                expect(widest, name).toBe(starTextColumns(size));
            }
            for (const t of data(name).texts) {
                expect(starTextStep(t.text, NICK).size, `${name} ${t.text}`).toBe(size);
                expect(Array.from(t.text).length).toBeLessThanOrEqual(60);
                expect(t.text.split('\n').length).toBeLessThanOrEqual(3);
            }
        }
        // The total is the sum of its kinds, and never below the five the backend shows the slide from.
        for (const name of GALLERY_VARIANT_NAMES.filter((n) => n.startsWith('v-stars-'))) {
            const d = data(name);
            expect(Object.values(d.by_type).reduce((a, b) => a + (b ?? 0), 0), name).toBe(d.total);
            expect(d.total, name).toBeGreaterThanOrEqual(5);
        }
    });

    it('voice variants: each state their names say, and each minutes step at its largest value', () => {
        const d = (name: keyof typeof GALLERY_VARIANTS) => slideOf(GALLERY_VARIANTS[name](), 'voice');
        expect(d('v-voice-pick-star').pick.why).toBe('star');
        expect(d('v-voice-pick-longest').pick.why).toBe('longest');
        expect(d('v-voice-no-night').night_count).toBeNull();
        expect(d('v-voice-pick-longest').night_count).toBeGreaterThan(0);
        expect(d('v-voice-no-media').pick.media_url).toBe('');
        expect(GALLERY_VARIANTS['v-voice-no-avatar']().member.avatar_url).toBeNull();
        expect(d('v-voice-longest-hour').longest.seconds).toBeGreaterThanOrEqual(3600);
        expect(d('v-voice-longest-short').longest.seconds).toBeLessThan(60);
        const unit = (lng: string, n: number) => i18n.getFixedT(lng)('recap.voice.minutesUnit', { count: n });
        const size = (name: keyof typeof GALLERY_VARIANTS, lng: string) => {
            const n = d(name).minutes;
            return voiceMinutesSize(formatCount(n, lng), unit(lng, n));
        };
        // Each step's largest value in the language where it is the step's last.
        expect(size('v-voice-minutes-999', 'en')).toBe(170);
        expect(size('v-voice-minutes-9999', 'zh-TW')).toBe(170);
        expect(size('v-voice-minutes-9999', 'en')).toBe(132);
        expect(size('v-voice-minutes-99999', 'zh-TW')).toBe(132);
        // The top: the whole of the payload's year (2026: 365 days), at the last step in both.
        const top = GALLERY_VARIANTS['v-voice-minutes-525600']();
        expect(d('v-voice-minutes-525600').minutes).toBe(365 * 24 * 60);
        expect(top.year).toBe(2026);
        expect(size('v-voice-minutes-525600', 'zh-TW')).toBe(84);
        expect(size('v-voice-minutes-525600', 'en')).toBe(84);
        // The fullest: every line, the star pick, a call over an hour.
        const full = d('v-voice-fullest');
        expect(full.pick.why).toBe('star');
        expect(full.night_count).toBeGreaterThan(0);
        expect(full.longest.seconds).toBeGreaterThanOrEqual(3600);
    });

    it('every voice variant and fixture case tells one story: its numbers agree with each other', () => {
        // The backend rounds `minutes` and every `seconds` half up, so each bound allows half a unit.
        const voices = [
            ...GALLERY_VARIANT_NAMES.filter((n) => n.startsWith('v-voice-')).map((n) => [n, GALLERY_VARIANTS[n]()] as const),
            ...RECAP_CASES.map((n) => [n, recapCase(n)] as const),
        ].flatMap(([name, recap]) => recap.slides.filter((s) => s.key === 'voice').map((s) => [name, s.data as VoiceData, recap.year] as const));
        expect(voices.length).toBeGreaterThan(GALLERY_VARIANT_NAMES.filter((n) => n.startsWith('v-voice-')).length);
        for (const [name, v, year] of voices) {
            const longest = v.longest.seconds;
            // The calls can make the minutes, and the minutes hold the longest call.
            expect(v.count * (longest + 0.5), name).toBeGreaterThanOrEqual((v.minutes - 0.5) * 60);
            expect((v.minutes + 0.5) * 60, name).toBeGreaterThanOrEqual(longest - 0.5);
            // No more minutes than the payload's own year holds (a leap year's is the ceiling).
            const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
            expect(v.minutes, name).toBeLessThanOrEqual((leap ? 366 : 365) * 24 * 60);
            expect(v.minutes, name).toBeLessThanOrEqual(VOICE_YEAR_MINUTES);
            if (v.night_count !== null) expect(v.night_count, name).toBeLessThanOrEqual(v.count);
            expect(v.pick.seconds, name).toBeLessThanOrEqual(longest);
            if (v.pick.why === 'longest') {
                expect([v.pick.date, v.pick.time, v.pick.seconds], name).toEqual([v.longest.date, v.longest.time, longest]);
            }
        }
    });

    it('letter variants: each fit at its largest text, the marks, the cut, the photo, the notes', () => {
        type L = Extract<LetterData, { mode: 'letter' }>;
        type N = Extract<LetterData, { mode: 'notes' }>;
        const data = (name: keyof typeof GALLERY_VARIANTS) => slideOf(GALLERY_VARIANTS[name](), 'letter') as L;
        const notes = (name: keyof typeof GALLERY_VARIANTS) => (slideOf(GALLERY_VARIANTS[name](), 'letter') as N).notes;
        const fits = [
            ['v-letter-one-16', 1, 16, 1, 15], ['v-letter-one-15', 1, 15, 1, 14], ['v-letter-one-14', 1, 14, 2, 15],
            ['v-letter-two-15', 2, 15, 2, 14], ['v-letter-two-14', 2, 14, 2, 13], ['v-letter-two-13', 2, 13, 'scroll', 14],
        ] as const;
        for (const [name, columns, size, nextColumns, nextSize] of fits) {
            const text = data(name).text;
            expect(fitLetter(text, NICK), name).toEqual({ columns, size });
            // The largest that still takes it: one more character takes the next fit.
            expect(fitLetter(`${text}🌸`, NICK), name).toEqual({ columns: nextColumns, size: nextSize });
        }
        expect(fitLetter(data('v-letter-scroll').text, NICK)).toEqual({ columns: 'scroll', size: 14 });
        // The column-break case: two columns at 15 (24 columns a line in a 360 px column). The
        // two-line served line takes estimated lines 21-22 of 41, where an even split breaks; the
        // three-line one (49-72 columns) sits in the second paragraph.
        const broken = data('v-letter-column-break').text;
        expect(fitLetter(broken, NICK)).toEqual({ columns: 2, size: 15 });
        const est = (line: string) => (line === '' ? 1 : Math.ceil(dlen(line, NICK) / 24));
        const lines = broken.split('\n');
        const two = lines.findIndex((line) => est(line) === 2);
        expect(lines.slice(0, two).reduce((n, line) => n + est(line), 0)).toBe(20);
        const total = lines.reduce((n, line) => n + est(line), 0);
        expect(total).toBe(41);
        expect(lines.some((line) => est(line) === 3)).toBe(true);
        expect(broken).not.toBe(data('v-letter-two-15').text);
        expect(fitLetter(data('v-letter-fullest').text, NICK)).toEqual({ columns: 2, size: 13 });
        for (const name of GALLERY_VARIANT_NAMES.filter((n) => n.startsWith('v-letter-') && !n.startsWith('v-letter-notes'))) {
            const d = data(name);
            // Every mark is drawable, and the count is the letter's own characters (no spaces, no nickname).
            expect(letterPieces(d.text, d.highlights).fallbacks, name).toEqual([]);
            if (name !== 'v-letter-elided') expect(d.chars, name).toBe(Array.from(d.text.replace(/%%%/g, '').replace(/\s/g, '')).length);
            // A letter over the backend's fit limit has at most three paragraphs (else it would be cut with （中略）).
            if (dlen(d.text, 'ゆきのん') > 520) expect(d.text.split(/\n\s*\n/).length, name).toBeLessThanOrEqual(3);
        }
        const marked = (name: keyof typeof GALLERY_VARIANTS) => {
            const d = data(name);
            return letterPieces(d.text, d.highlights).pieces.filter((p) => p.kind === 'mark').map((p) => p.text);
        };
        expect(data('v-letter-mark-start').highlights[0][0]).toBe(0);
        expect(data('v-letter-mark-end').highlights[0][1]).toBe(data('v-letter-mark-end').text.length);
        const [a, b] = data('v-letter-marks-adjacent').highlights;
        expect(a[1]).toBe(b[0]);
        expect(dlen(marked('v-letter-mark-wrapping')[0], NICK)).toBeGreaterThan(31);
        const runs = data('v-letter-blank-runs').text;
        expect(runs).toMatch(/\n(?:[ \t\u3000]*\n){18}/);
        const single = runs.replace(/^(?:[ \t\u3000]*\n)+/, '').replace(/\n(?:[ \t\u3000]*\n)+/g, '\n\n');
        expect(fitLetter(runs, NICK)).toEqual(fitLetter(single, NICK));
        expect(fitLetter(runs, NICK).columns).toBe(1);
        expect(marked('v-letter-mark-nickname')[0]).toContain('%%%');
        expect(marked('v-letter-mark-two-lines')[0].split('\n')).toHaveLength(2);
        const astral = data('v-letter-mark-astral');
        expect(astral.text.slice(0, astral.highlights[0][0])).toMatch(/[\u{10000}-\u{10FFFF}]/u);
        expect(marked('v-letter-mark-astral')[0]).toMatch(/^春に不安で/);
        expect(data('v-letter-elided').text).toContain('（中略）');
        expect(data('v-letter-favorited').favorited).toBe(true);
        expect(data('v-letter-not-favorited').favorited).toBe(false);
        expect(data('v-letter-no-photo').photo).toBeNull();
        expect(data('v-letter-photo-portrait').photo!.h!).toBeGreaterThan(data('v-letter-photo-portrait').photo!.w!);
        expect(data('v-letter-photo-landscape').photo!.w!).toBeGreaterThan(data('v-letter-photo-landscape').photo!.h!);
        expect(galleryNickname('v-letter-nickname-latin', NICK)).toMatch(/^[A-Za-z ]{12,}$/);
        expect(data('v-letter-nickname-latin').text).toContain('%%%');
        expect(data('v-letter-fullest').favorited).toBe(true);
        expect(notes('v-letter-notes-two')).toHaveLength(2);
        expect(notes('v-letter-notes-three')).toHaveLength(3);
        // The backend's widest note: 40 display columns with the nickname counted 4 (`heart.display_cols`).
        for (const n of notes('v-letter-notes-longest')) expect(dlen(n.text, 'ゆきのん'), n.text).toBe(40);
        expect(notes('v-letter-notes-nickname').some((n) => n.text.includes('%%%'))).toBe(true);
        expect(galleryNickname('v-letter-notes-nickname', NICK)).toMatch(/^[A-Za-z ]{12,}$/);
        for (const name of GALLERY_VARIANT_NAMES.filter((n) => n.startsWith('v-letter-notes'))) {
            const list = notes(name);
            expect(new Set(list.map((n) => n.date)).size, name).toBe(list.length);
            for (const n of list) expect(dlen(n.text, 'ゆきのん'), n.text).toBeLessThanOrEqual(40);
        }
    });

    it('sentence variants: what the backend could serve, each column count at its widest, each photo', () => {
        const data = (name: keyof typeof GALLERY_VARIANTS) => slideOf(GALLERY_VARIANTS[name](), 'sentence') as SentenceData;
        const nick = (name: keyof typeof GALLERY_VARIANTS) => galleryNickname(name, NICK);
        // heart.sig_key: NFKC, kana / kanji / alphanumerics / % only (the placeholder counts three).
        const kept = (text: string) => (text.normalize('NFKC').match(/[\u3040-\u30ff\u3400-\u9fffA-Za-z0-9%]/g) ?? []).length;
        const names = GALLERY_VARIANT_NAMES.filter((n) => n.startsWith('v-sentence-'));
        for (const name of names) {
            const d = data(name);
            const text = d.sentence.text;
            // One sentence (heart.sentence_spans cuts after 。！？!?): none inside, at most one at the end.
            expect(text.slice(0, -1), name).not.toMatch(/[。！？!?]/);
            if (d.mode === 'sentence') {
                expect(kept(text), name).toBeGreaterThanOrEqual(10);
                expect(kept(text), name).toBeLessThanOrEqual(64);
                expect(d.sentence.date, name).toMatch(/^\d{4}-\d{2}-\d{2}$/);
            } else {
                // recap_text._phrases: a key of 3 – 22 characters, said at least five times.
                expect(kept(text), name).toBeLessThanOrEqual(22);
                expect(d.phrase_count, name).toBeGreaterThanOrEqual(5);
                expect(d.sentence).toMatchObject({ date: null, message_id: null, member_path: null, favorited: false });
            }
            // Nothing leaves the 650 px block, but the two long runs: each has one column taller than the
            // block, which wraps it into one more column (the block is at most 650 px tall).
            const { lines, size } = vsplit(text, nick(name));
            expect(sentenceBlock(lines, size, nick(name)).tall, name).toBe(name === 'v-sentence-prolonged' || name === 'v-sentence-latin');
        }
        // Sentences the backend serves: 120 code points at most (`poster_text_ok`). Thirty ー in a row, which
        // the browser may break between; 48 Latin letters, a run with no break point (`break-words`).
        const prolonged = data('v-sentence-prolonged').sentence.text;
        expect([...prolonged].length).toBeLessThanOrEqual(120);
        expect(prolonged).toMatch(/ー{30}！$/);
        const latin = data('v-sentence-latin').sentence.text;
        expect([...latin]).toHaveLength(64);
        expect(latin).toMatch(/、w{48}$/);
        // `vsplit` never cuts between two letters: the run stays in one column.
        expect(vsplit(latin, NICK).lines.some((l) => l.includes('w'.repeat(48)))).toBe(true);
        const width = (name: keyof typeof GALLERY_VARIANTS) => dlen(data(name).sentence.text, NICK);
        const cols = (name: keyof typeof GALLERY_VARIANTS) => vsplit(data(name).sentence.text, NICK).lines.length;
        expect([width('v-sentence-cols-1'), width('v-sentence-cols-2'), width('v-sentence-cols-3'), width('v-sentence-cols-4')]).toEqual([9, 20, 34, 50]);
        expect([1, 2, 3, 4].map((n) => cols(`v-sentence-cols-${n}` as keyof typeof GALLERY_VARIANTS))).toEqual([1, 2, 3, 4]);
        expect(cols('v-sentence-longest')).toBe(5);
        expect(width('v-sentence-longest')).toBeGreaterThan(70);
        expect(data('v-sentence-fullest').sentence.favorited).toBe(true);
        expect(data('v-sentence-not-starred').sentence.favorited).toBe(false);
        expect(data('v-sentence-phrase').mode).toBe('phrase');
        // The photos: portrait, very tall, panorama, size unknown (drawn as landscape), flat white and black, broken.
        expect(isLandscape(data('v-sentence-portrait').photo)).toBe(false);
        expect(data('v-sentence-portrait-tall').photo).toMatchObject({ w: 600, h: 1800 });
        expect(data('v-sentence-panorama').photo).toMatchObject({ w: 3000, h: 1000 });
        expect(data('v-sentence-unknown-size').photo).toMatchObject({ w: null, h: null });
        expect(data('v-sentence-white-photo').photo.media_url).toMatch(/^data:image\/svg\+xml,/);
        expect(data('v-sentence-black-photo').photo.media_url).toMatch(/^data:image\/svg\+xml,/);
        expect(data('v-sentence-photo-fails').photo.media_url).toBe('');
        expect(galleryNickname('v-sentence-nickname-latin', NICK)).toBe('Alexandria Rose');
        expect(galleryNickname('v-sentence-nickname-blank', NICK)).toBe('');
        // The nickname lands at a column's start and at a column's end.
        expect(vsplit(data('v-sentence-nickname-start').sentence.text, NICK).lines[1].startsWith('%%%')).toBe(true);
        expect(vsplit(data('v-sentence-nickname-end').sentence.text, NICK).lines[0]).toMatch(/%%%、$/);
    });

    it('a variant changes only the slide it is about (and the period its map counts)', () => {
        const base = recapCase('full_final');
        // These narrow or reshape the map, so the period's counts are rewritten with it (withRecap).
        const WITH_PERIOD = new Set(['v-year-map-few-months', 'v-year-map-spread', 'v-year-map-tied', 'v-year-map-off']);
        for (const name of GALLERY_VARIANT_NAMES) {
            const v = GALLERY_VARIANTS[name]();
            const key = slideOfName(name);
            // The voice variants draw the member with a stand-in avatar (the fixture serves none), except the one without.
            const member = name.startsWith('v-voice-') && name !== 'v-voice-no-avatar' ? { ...base.member, avatar_url: v.member.avatar_url } : base.member;
            // The cover's kanji-name variant changes her name only (an invented one).
            if (name === 'v-cover-name-kanji') {
                expect(v.member.name).toBe('直海 そら');
                expect({ ...v, slides: [], member: base.member }).toEqual({ ...base, slides: [] });
                continue;
            }
            if (name.startsWith('v-voice-') && name !== 'v-voice-no-avatar') expect(v.member.avatar_url, name).toMatch(/^data:image\/svg\+xml,/);
            if (WITH_PERIOD.has(name)) expect({ ...v, slides: [], period: null }).toEqual({ ...base, member, slides: [], period: null });
            else expect({ ...v, slides: [] }).toEqual({ ...base, member, slides: [] });
            expect(v.slides.filter((s) => s.key !== key)).toEqual(base.slides.filter((s) => s.key !== key));
        }
    });

    it('withRecap replaces top-level fields on a copy', () => {
        const base = recapCase('full_final');
        const next = withRecap(base, { period: null });
        expect(next.period).toBeNull();
        expect(base.period).not.toBeNull();
        expect(next.slides).toEqual(base.slides);
    });
});

/** The poster variants decisions §4 names, `face-wide` (the rows below her) and the long rows at 17 and 15 px. */
const POSTER_NAMES = [
    'face-left', 'face-right', 'face-centre', 'face-large', 'face-none', 'text-long', 'text-short', 'phrase', 'no-size', 'soft',
    'nickname-hidden', 'face-wide', 'rows-17', 'rows-15', 'text-longest', 'text-longest-nickname', 'text-run', 'text-prolonged',
    'text-latin',
];
/** The keys of a served photo (`RecapPhoto`, as `contract.test.ts` checks it). */
const PHOTO_KEYS = ['message_id', 'member_path', 'media_url', 'date', 'w', 'h', 'face', 'is_her', 'favorited'];

describe('poster variants', () => {
    it.each([['rows-17', 17], ['rows-15', 15]] as const)('%s draws rows longer than the 20 px measuring width at %i px, ending at FOOT − PAD − GAP', (name, size) => {
        const v = POSTER_VARIANTS[name]();
        const { fit } = posterFits(v, estimateMeasure(posterNickname(v)));
        expect(fit).toMatchObject({ mode: 'horizontal', size, coversFace: false });
        // At least one row is wider than the 396 px box holds at 20 px: measured there, it would wrap.
        const room20 = (POSTER.W - 2 * POSTER.M) / (20 * POSTER.ROW_ADVANCE);
        expect(Math.max(...fit.lines.map((l) => dlen(l, posterNickname(v))))).toBeGreaterThan(room20);
        expect(fit.text.y + fit.text.h).toBeCloseTo(POSTER.FOOT - POSTER.PAD - POSTER.GAP, 6);
    });

    it('text-longest is the longest text the poster takes: 120 characters, a key of 64', () => {
        const { text } = POSTER_VARIANTS['text-longest']();
        // `POSTER_TEXT_MAX` (120) and `POSTER_SIG_MAX` (64) of backend/services/memories/recap_text.py.
        // The key (`heart.sig_key`) keeps kana, kanji, ASCII letters and digits and `%`, nothing else.
        expect(Array.from(text)).toHaveLength(120);
        const key = Array.from(text.normalize('NFKC')).filter((c) => /[\u3040-\u30ff\u3400-\u9fffA-Za-z0-9%]/.test(c));
        expect(key).toHaveLength(64);
    });

    it('text-longest fits by the estimate: five columns of 24 em, whole in the paper column, rows in the full-bleed layout', () => {
        const v = POSTER_VARIANTS['text-longest']();
        const nick = posterNickname(v);
        expect(vsplit(v.text, nick).lines.map((l) => dlen(l, nick))).toEqual([24, 24, 24, 24, 24]);
        const { fit, paper } = posterFits(v, estimateMeasure(nick));
        // Paper: 24 em are 385.2 px at 15 px, inside the 388 px box; one size up they are not.
        expect(paper.size).toBe(15);
        expect(paper.text.h).toBeLessThanOrEqual(POSTER.PAPER_PHOTO_H);
        expect(paper.text.w).toBeLessThanOrEqual(POSTER.PAPER_TEXT_MAX_W);
        // Full-bleed: no column size holds 24 em (410.9 px at 16 px, the bound is 392), so rows.
        expect(fit.mode).toBe('horizontal');
        expect(fit.fits).toBe(true);
        expect(fit.text.y).toBeGreaterThanOrEqual(POSTER.M);
    });

    it('text-longest-nickname is text-longest with a nickname of 20 full-width characters', () => {
        const v = POSTER_VARIANTS['text-longest-nickname']();
        expect(v.text).toBe(POSTER_VARIANTS['text-longest']().text);
        expect(Array.from(v.nickname)).toHaveLength(20);
        expect(v.showNickname).toBe(true);
    });

    it('the three long shapes are what their names say: 120 characters ending in 52 marks, thirty ー in a row, 48 Latin letters', () => {
        // Each is a sentence the backend lets through: 120 characters at most, a key (`heart.sig_key`) of 10 to 64.
        const run = POSTER_VARIANTS['text-run']().text;
        expect(Array.from(run)).toHaveLength(120);
        expect(run).toMatch(/\u{2728}{52}$/u);
        expect(Array.from(run).filter((c) => /[\u3040-\u30ff]/.test(c))).toHaveLength(64);
        const prolonged = POSTER_VARIANTS['text-prolonged']().text;
        expect(Array.from(prolonged)).toHaveLength(46);
        expect(prolonged).toMatch(/ー{30}！$/);
        const latin = POSTER_VARIANTS['text-latin']().text;
        expect(Array.from(latin)).toHaveLength(64);
        expect(latin).toMatch(/、w{48}$/);
    });

    it.each([
        ['text-run', [28, 28, 32, 32]],
        ['text-prolonged', [12, 34]],
    ] as const)('%s is more than the paper layout holds, and whole in full-bleed rows clear of her face', (name, widths) => {
        const v = POSTER_VARIANTS[name]();
        const nick = posterNickname(v);
        const { fit, paper } = posterFits(v, estimateMeasure(nick));
        expect(paper.lines.map((l) => dlen(l, nick))).toEqual(widths);
        expect(paper).toMatchObject({ size: 13, fits: false });
        expect(shownLayout('paper', paper)).toBe('full');
        expect(fit).toMatchObject({ mode: 'horizontal', size: 19, fits: true, coversFace: false });
        expect(fit.text.y).toBeGreaterThanOrEqual(POSTER.M);
    });

    it('text-latin is one run of 48 Latin letters: by the estimate it fits both layouts, in rows in full-bleed', () => {
        const v = POSTER_VARIANTS['text-latin']();
        const nick = posterNickname(v);
        const { fit, paper } = posterFits(v, estimateMeasure(nick));
        expect(paper).toMatchObject({ size: 13, fits: true });
        expect(fit).toMatchObject({ mode: 'horizontal', size: 19, fits: true, coversFace: false });
    });

    it('every other variant fits the paper layout, text-longest included', () => {
        for (const name of POSTER_NAMES.filter((n) => n !== 'text-run' && n !== 'text-prolonged')) {
            const v = POSTER_VARIANTS[name]();
            expect(posterFits(v, estimateMeasure(posterNickname(v))).paper.fits, name).toBe(true);
        }
    });

    it('names every variant decisions §4 lists, the rows cases, and no other', () => {
        expect(Object.keys(POSTER_VARIANTS).sort()).toEqual([...POSTER_NAMES].sort());
    });

    it.each(POSTER_NAMES)('%s builds a served photo, 53 weeks and invented text', (name) => {
        const v = POSTER_VARIANTS[name]();
        expect(Object.keys(v.photo).sort()).toEqual([...PHOTO_KEYS].sort());
        expect(Number.isInteger(v.photo.message_id) && v.photo.message_id >= 9000).toBe(true);
        expect(v.photo.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(v.photo.media_url).toMatch(/^data:image\/svg\+xml,/);
        expect(v.photo.w === null || Number.isInteger(v.photo.w)).toBe(true);
        if (v.photo.face) {
            for (const k of ['x', 'y', 'w', 'h'] as const) expect(typeof v.photo.face[k]).toBe('number');
        }
        expect(v.weekly).toHaveLength(53);
        expect(v.weekly.every((n) => Number.isInteger(n) && n >= 0)).toBe(true);
        expect(v.nickname).toBe(name === 'text-longest-nickname' ? NICK.repeat(10) : NICK);
        expect(v.text.length).toBeGreaterThan(0);
        // A fresh copy each time.
        expect(POSTER_VARIANTS[name]()).not.toBe(v);
        expect(POSTER_VARIANTS[name]()).toEqual(v);
    });

    it('the weeks have empty weeks and one clear maximum', () => {
        const { weekly } = POSTER_VARIANTS['face-left']();
        const max = Math.max(...weekly);
        expect(weekly.filter((n) => n === max)).toHaveLength(1);
        expect(weekly).toContain(0);
    });

    it('the variants differ only where their names say', () => {
        expect(POSTER_VARIANTS.soft().soft).toBe(true);
        expect(POSTER_VARIANTS['nickname-hidden']().showNickname).toBe(false);
        expect(POSTER_VARIANTS['face-none']().photo.face).toBeNull();
        expect(POSTER_VARIANTS['no-size']().photo).toMatchObject({ w: null, h: null });
        const phrase = POSTER_VARIANTS.phrase();
        expect(phrase).toMatchObject({ date: null, phraseCount: 128 });
        expect(POSTER_VARIANTS['text-short']().text).toContain('24');
        expect(Array.from(POSTER_VARIANTS['text-long']().text).length).toBeGreaterThan(Array.from(POSTER_VARIANTS['face-left']().text).length);
        for (const name of POSTER_NAMES.filter((n) => n !== 'soft' && n !== 'nickname-hidden')) {
            expect(POSTER_VARIANTS[name](), name).toMatchObject({ soft: false, showNickname: true });
        }
    });

    it('every poster style variant is drawable in its style', () => {
        for (const [style, variants] of Object.entries(POSTER_STYLE_VARIANTS)) {
            for (const [name, build] of Object.entries(variants)) {
                const r = build();
                expect(r.poster, `${style} ${name}`).not.toBeNull();
                if (style === 'year_map') expect(r.slides.some((s) => s.key === 'year_map'), name).toBe(true);
                if (style === 'title_page') expect(r.poster!.photos.length > 0 && r.poster!.facts.length >= 2, name).toBe(true);
                if (style === 'twelve_months') expect(filmOf(r).length, name).toBeGreaterThanOrEqual(6);
            }
        }
    });
});
