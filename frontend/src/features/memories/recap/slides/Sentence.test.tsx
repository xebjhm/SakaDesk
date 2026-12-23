import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { StrictMode } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';

vi.mock('../../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../../../utils/clientLog';
import i18n from '../../../../i18n';
import { SENTENCE_SCRIM, sentenceColumnScrim } from '../../../../design/tokens/recap';
import type { RecapFaceBox, RecapPayload, SentenceData } from '../api';
import { RECAP_CASES, type RecapCaseName, recapCase, slideOf, withSlide } from '../__fixtures__/v8';
import { GALLERY_VARIANTS, galleryNickname } from '../__fixtures__/galleryVariants';
import { DEFAULT_SLIDE_MS, SLIDE_REGISTRY, slideDurationMs, slideIsDark } from '../slideRegistry';
import { sentenceBlock, sentenceMeta } from '../recapCopy';
import { SENTENCE_INSET, STAGE_W } from './kit/stage';
import { SlideClockAt } from './kit/useSlideClock';
import { objectPosition } from './kit/objpos';
import { sentenceLayout, TEXT_SIDES } from './kit/textSide';
import { vsplit } from './kit/vsplit';
import { COLUMN_STEP_MS, COLUMNS_AFTER_MS, Sentence } from './Sentence';

type SentenceMode = Extract<SentenceData, { mode: 'sentence' }>;

interface Opts { reducedMotion?: boolean; still?: boolean; paused?: boolean; nickname?: string; at?: number }

function renderSentence(recap: RecapPayload, opts: Opts = {}) {
    const slide = (
        <Sentence
            data={slideOf(recap, 'sentence')}
            recap={recap}
            nickname={opts.nickname ?? 'ゆき'}
            serviceId="hinatazaka46"
            reducedMotion={opts.reducedMotion ?? false}
            paused={opts.paused ?? false}
            still={opts.still ?? false}
            onHoldForMedia={() => {}}
            onMediaEnd={() => {}}
        />
    );
    return render(opts.at === undefined ? slide : <SlideClockAt.Provider value={opts.at}>{slide}</SlideClockAt.Provider>);
}

const sentenceOf = (name: 'full_final' | 'shift_resubscribed' | 'notes_mode' = 'full_final') => slideOf(recapCase(name), 'sentence') as SentenceMode;
/** The base case with its sentence's own fields patched. */
const withSentence = (patch: Partial<SentenceMode['sentence']>, photo: Partial<SentenceMode['photo']> = {}) => {
    const data = sentenceOf();
    return withSlide(recapCase('full_final'), 'sentence', { sentence: { ...data.sentence, ...patch }, photo: { ...data.photo, ...photo } });
};
const columns = () => screen.getAllByTestId('her-vertical-line');
const fallbackReasons = () => vi.mocked(clientLog).mock.calls
    .filter(([e, f]) => e === 'recap_play' && (f as { phase: string }).phase === 'data_fallback')
    .map(([, f]) => (f as { reason: string }).reason);

beforeEach(async () => {
    await i18n.changeLanguage('zh-TW');
    vi.mocked(clientLog).mockClear();
});

describe('Sentence: registry', () => {
    it('is registered as a timed dark slide of the default eight seconds', () => {
        expect(SLIDE_REGISTRY.sentence?.component).toBe(Sentence);
        expect(SLIDE_REGISTRY.sentence?.gate).toBeFalsy();
        const slide = recapCase('full_final').slides.find((s) => s.key === 'sentence')!;
        expect(slideIsDark(slide, SLIDE_REGISTRY)).toBe(true);
        expect(slideDurationMs(slide, SLIDE_REGISTRY)).toBe(DEFAULT_SLIDE_MS);
    });

    it('pushes the photo in for exactly the slide\'s length', () => {
        const config = readFileSync(resolve(__dirname, '../../../../../tailwind.config.js'), 'utf-8');
        expect(config).toContain(`'recap-push': 'recap-push ${DEFAULT_SLIDE_MS / 1000}s `);
    });
});

describe('Sentence: sentence mode', () => {
    it('sets her sentence vertically in her reading font, the nickname replaced and marked', () => {
        renderSentence(recapCase('full_final'));
        expect(screen.getByTestId('slide-frame')).toHaveAttribute('data-variant', 'black');
        const her = screen.getByTestId('her-vertical');
        expect(her).toHaveAttribute('lang', 'ja');
        expect(her).toHaveClass('font-reading', 'font-semibold', 'text-recap-on-dark', 'text-shadow-recap');
        expect(columns().map((c) => c.textContent).join('')).toBe('ゆき、いつも見つけてくれてありがとう🌟');
        expect(within(her).getByTestId('her-vertical-nickname')).toHaveTextContent('ゆき');
        // vsplit's own cut and size: two columns, cut at the word start いつも|見 within the
        // ordinary reach (the far pause after 、 is only a fallback), set at 42.
        expect(columns().map((c) => c.textContent)).toEqual(['ゆき、いつも', '見つけてくれてありがとう🌟']);
        expect(her).toHaveClass('text-stage-42');
    });

    it('names her and the message\'s date under it; narration is never marked as hers', () => {
        renderSentence(recapCase('full_final'));
        expect(screen.getByTestId('sentence-name')).toHaveTextContent(recapCase('full_final').member.name);
        expect(screen.getByTestId('sentence-name')).toHaveAttribute('lang', 'ja');
        expect(screen.getByTestId('sentence-date')).toHaveTextContent('2026 . 08 . 25');
        expect(screen.getByTestId('sentence-date')).not.toHaveAttribute('lang');
        expect(screen.queryByTestId('sentence-count')).toBeNull();
    });

    it('labels a line from a starred message, the ★ decorative beside the words; none when not starred', () => {
        const { unmount } = renderSentence(recapCase('full_final'));
        const label = screen.getByTestId('sentence-starred');
        expect(label).toHaveTextContent('出自你收藏的訊息');
        // The label carries the word, so the mark is not read a second time.
        expect(within(label).queryByRole('img')).toBeNull();
        const star = label.querySelector('svg');
        expect(star).toHaveAttribute('aria-hidden', 'true');
        expect(star).toHaveClass('text-semantic-star');
        unmount();
        renderSentence(withSentence({ favorited: false }));
        expect(screen.queryByTestId('sentence-starred')).toBeNull();
    });

    it('draws the name alone when the date is missing or does not parse (bad_date only for the latter)', () => {
        const { unmount } = renderSentence(withSentence({ date: null as unknown as string }));
        expect(screen.queryByTestId('sentence-date')).toBeNull();
        expect(screen.getByTestId('sentence-name')).toBeInTheDocument();
        expect(fallbackReasons()).toEqual([]);
        unmount();
        renderSentence(withSentence({ date: '2026-8-25' }));
        expect(screen.queryByTestId('sentence-date')).toBeNull();
        expect(fallbackReasons()).toEqual(['bad_date']);
    });

    it('offers no actions in this wave: no buttons, nothing focusable, nothing about the fan\'s choice', () => {
        const { container } = renderSentence(withSlide(recapCase('full_final'), 'sentence', { chosen_by_fan: true }));
        expect(screen.queryAllByRole('button')).toHaveLength(0);
        expect(container.querySelectorAll('[tabindex], a, input')).toHaveLength(0);
        expect(container.textContent).not.toMatch(/換|another/i);
    });
});

describe('Sentence: phrase mode', () => {
    it('says how often she wrote the phrase instead of a date, and never labels it ★', () => {
        renderSentence(recapCase('phrase_fallback'));
        expect(columns().map((c) => c.textContent).join('')).toBe('今日もおつかれさまでした🌙');
        expect(screen.getByTestId('sentence-count')).toHaveTextContent('這一年，這句話她寫了 36 次');
        expect(screen.queryByTestId('sentence-date')).toBeNull();
        expect(screen.queryByTestId('sentence-starred')).toBeNull();
    });

    it('a ★ served on a phrase is still not drawn (a phrase belongs to no message)', () => {
        const recap = recapCase('phrase_fallback');
        const data = slideOf(recap, 'sentence');
        renderSentence(withSlide(recap, 'sentence', { sentence: { ...data.sentence, favorited: true } } as Partial<SentenceData>));
        expect(screen.queryByTestId('sentence-starred')).toBeNull();
    });

    it.each([0, -3, 2.5, null, undefined])('a count of %s draws the plain line and logs bad_count', (count) => {
        renderSentence(withSlide(recapCase('phrase_fallback'), 'sentence', { phrase_count: count } as unknown as Partial<SentenceData>));
        expect(screen.getByTestId('sentence-count')).toHaveTextContent('這一年，她一再寫下的一句話');
        expect(screen.getByTestId('sentence-count').textContent).not.toMatch(/\d/);
        expect(fallbackReasons()).toEqual(['bad_count']);
    });

    it('groups a large count', () => {
        renderSentence(withSlide(recapCase('phrase_fallback'), 'sentence', { phrase_count: 1234 } as Partial<SentenceData>));
        expect(screen.getByTestId('sentence-count')).toHaveTextContent('這一年，這句話她寫了 1,234 次');
    });
});

describe('Sentence: copy selection', () => {
    it('sentenceMeta: date and ★ in sentence mode, the count in phrase mode', () => {
        const t = i18n.t.bind(i18n);
        expect(sentenceMeta(sentenceOf(), t)).toEqual({ date: '2026 . 08 . 25', count: null, starred: true, fallbacks: [] });
        expect(sentenceMeta(slideOf(recapCase('phrase_fallback'), 'sentence'), t)).toEqual({
            date: null, count: { key: 'recap.sentence.times', params: { count: 36 } }, starred: false, fallbacks: [],
        });
    });

    it('every string follows the UI language; her words do not', async () => {
        await i18n.changeLanguage('en');
        const { unmount } = renderSentence(recapCase('full_final'));
        expect(screen.getByTestId('sentence-date')).toHaveTextContent('August 25, 2026');
        expect(screen.getByTestId('sentence-starred')).toHaveTextContent('From a message in your favorites');
        expect(columns().map((c) => c.textContent).join('')).toBe('ゆき、いつも見つけてくれてありがとう🌟');
        unmount();
        renderSentence(recapCase('phrase_fallback'));
        expect(screen.getByTestId('sentence-count')).toHaveTextContent('She wrote this line 36 times over the year');
        await i18n.changeLanguage('ja');
        expect(screen.getByTestId('sentence-count')).toHaveTextContent('この一年で36回書かれたことば');
        expect(columns().map((c) => c.textContent).join('')).toBe('今日もおつかれさまでした🌙');
    });
});

describe('Sentence: the hero', () => {
    it('a landscape hero fills the stage, under the column scrim and the soft corner; no band at the top', () => {
        const { container } = renderSentence(recapCase('full_final'));
        expect(screen.getByTestId('sentence-hero')).toHaveAttribute('data-layout', 'landscape');
        expect(screen.getAllByTestId('stage-photo')).toHaveLength(1);
        expect(screen.queryByTestId('sentence-backdrop')).toBeNull();
        expect(screen.getByTestId('sentence-scrim-corner')).toHaveClass('absolute', 'inset-0', 'bg-recap-scrim-corner');
        expect(screen.getByTestId('sentence-scrim-corner')).toHaveAttribute('aria-hidden', 'true');
        expect(screen.queryByTestId('sentence-scrim-foot')).toBeNull();
        // The progress bar's legibility is the player's (a segment edge), not a band over the photo.
        expect(container.querySelector('.bg-recap-scrim-top')).toBeNull();
    });

    it('a portrait hero stands at the left over a blurred, darkened copy of itself', () => {
        renderSentence(recapCase('shift_resubscribed'));
        expect(screen.getByTestId('sentence-hero')).toHaveAttribute('data-layout', 'portrait');
        const backdrop = screen.getByTestId('sentence-backdrop');
        expect(backdrop).toHaveAttribute('alt', '');
        expect(backdrop).toHaveAttribute('aria-hidden', 'true');
        expect(backdrop).toHaveClass('blur-recap-hero');
        expect(screen.getByTestId('sentence-portrait')).toHaveClass('mask-recap-fade', 'w-[600px]');
        // The text and its scrims are the same as on a landscape hero.
        expect(screen.getByTestId('sentence-scrim-column')).toBeInTheDocument();
        expect(screen.getByTestId('sentence-scrim-corner')).toBeInTheDocument();
    });

    it('a hero of unknown size is drawn as a landscape', () => {
        expect(sentenceOf('notes_mode').photo).toMatchObject({ w: null, h: null });
        renderSentence(recapCase('notes_mode'));
        expect(screen.getByTestId('sentence-hero')).toHaveAttribute('data-layout', 'landscape');
    });

    it('a photo that fails keeps the dark ground and every line of text, and is logged once', () => {
        renderSentence(recapCase('shift_resubscribed'));
        fireEvent.error(screen.getByTestId('stage-photo'));
        fireEvent.error(screen.getByTestId('sentence-backdrop'));
        expect(screen.queryByTestId('sentence-backdrop')).toBeNull();
        expect(screen.getByTestId('stage-photo-placeholder')).toBeInTheDocument();
        expect(screen.getByTestId('slide-frame')).toHaveClass('bg-recap-black');
        expect(screen.getByTestId('her-vertical')).toBeInTheDocument();
        expect(screen.getByTestId('sentence-name')).toBeInTheDocument();
        const photoErrors = vi.mocked(clientLog).mock.calls.filter(([, f]) => (f as { phase: string }).phase === 'photo_error');
        expect(photoErrors).toEqual([['recap_play', { phase: 'photo_error', key: 'sentence' }]]);
    });
});

describe('Sentence: the meta block stays inside its corner', () => {
    it('is at most metaWidth wide and truncates a longer line with an ellipsis, never wrapping out', () => {
        const recap = recapCase('full_final');
        renderSentence({ ...recap, member: { ...recap.member, name: '長'.repeat(40) } });
        const block = screen.getByTestId('sentence-meta').parentElement!;
        expect(block).toHaveClass('absolute', 'bottom-[44px]', 'left-[56px]');
        // The width is the token's value, written in one place (no class beside it).
        expect(block.style.width).toBe(`${SENTENCE_SCRIM.metaWidth}px`);
        expect(block.className).not.toMatch(/\bw-\[/);
        expect(screen.getByTestId('sentence-name')).toHaveClass('truncate');
        expect(screen.getByTestId('sentence-date')).toHaveClass('truncate');
        expect(screen.getByTestId('sentence-starred-text')).toHaveClass('truncate');
        renderSentence(recapCase('phrase_fallback'));
        expect(screen.getByTestId('sentence-count')).toHaveClass('truncate');
    });

    it('sets the date, label and count one ladder step up (15), the name at 25', () => {
        renderSentence(recapCase('full_final'));
        expect(screen.getByTestId('sentence-date')).toHaveClass('text-stage-15');
        expect(screen.getByTestId('sentence-starred')).toHaveClass('text-stage-15');
        expect(screen.getByTestId('sentence-name')).toHaveClass('text-stage-25');
    });
});

describe('Sentence: the vertical text fits', () => {
    it.each([
        ['v-sentence-cols-1', 1, 'text-stage-46'],
        ['v-sentence-cols-2', 2, 'text-stage-46'],
        ['v-sentence-cols-3', 3, 'text-stage-34'],
        // Cut at the pauses (、) since the review's rules: its widest column is 13, not 14.
        ['v-sentence-cols-4', 4, 'text-stage-38'],
        ['v-sentence-longest', 5, 'text-stage-30'],
    ] as const)('%s: %i columns at %s, as vsplit cuts them', (name, n, size) => {
        const recap = GALLERY_VARIANTS[name]();
        renderSentence(recap);
        expect(columns()).toHaveLength(n);
        expect(screen.getByTestId('her-vertical')).toHaveClass(size);
        expect(fallbackReasons()).toEqual([]);
    });

    it('the column scrim starts its feather ahead of the text, whatever the text\'s width', () => {
        for (const name of ['v-sentence-cols-1', 'v-sentence-longest'] as const) {
            const recap = GALLERY_VARIANTS[name]();
            const { unmount } = renderSentence(recap);
            const { lines, size } = vsplit(slideOf(recap, 'sentence').sentence.text, 'ゆき');
            const { width } = sentenceBlock(lines, size, 'ゆき');
            const scrim = screen.getByTestId('sentence-scrim-column');
            expect(scrim.style.width).toBe(`${Math.ceil(width + 84 + SENTENCE_SCRIM.columnFeather)}px`);
            // The eased curve for this text's width (tokens/recap.ts), so its left edge sits at columnEdge.
            expect(scrim.style.backgroundImage).toBe(sentenceColumnScrim(width + 84));
            unmount();
        }
    });

    it('the text block sits right 84, top 84, at most 650 tall, so a longer column wraps rather than leave the stage', () => {
        renderSentence(recapCase('full_final'));
        expect(screen.getByTestId('her-vertical')).toHaveClass('absolute', 'right-[84px]', 'top-[84px]', 'max-h-[650px]');
    });

    it('the block carries the last-resort break, and a column taller than the block is drawn whole and logged', () => {
        // Thirty ー in a row (invented, a sentence the backend serves): one column taller than the 650 px block,
        // which the block wraps at its height (the browser breaks between prolonged sound marks).
        const recap = GALLERY_VARIANTS['v-sentence-prolonged']();
        const text = (slideOf(recap, 'sentence') as SentenceMode).sentence.text;
        renderSentence(recap);
        expect(screen.getByTestId('her-vertical').className.split(' ')).toContain('break-words');
        expect(columns().map((c) => c.textContent).join('')).toBe(text.replace(/%%%/g, 'ゆき'));
        expect(fallbackReasons()).toEqual(['long_sentence']);
    });

    it('a run with no break point (48 Latin letters) is one column, drawn whole, logged long_sentence', () => {
        // In the browser the block breaks it at its edge (`break-words`); jsdom only shows the class and the text.
        const recap = GALLERY_VARIANTS['v-sentence-latin']();
        const text = (slideOf(recap, 'sentence') as SentenceMode).sentence.text;
        renderSentence(recap);
        expect(screen.getByTestId('her-vertical').className.split(' ')).toContain('break-words');
        expect(columns().some((c) => c.textContent!.includes('w'.repeat(48)))).toBe(true);
        expect(columns().map((c) => c.textContent).join('')).toBe(text);
        expect(fallbackReasons()).toEqual(['long_sentence']);
    });

    it('a sentence longer than the backend serves is drawn whole and logged long_sentence', () => {
        const long = 'あいうえおかきくけこさしすせそたちつてと'.repeat(7);
        renderSentence(withSentence({ text: long }));
        expect(columns().map((c) => c.textContent).join('')).toBe(long);
        expect(fallbackReasons()).toEqual(['long_sentence']);
    });
});

describe('Sentence: motion', () => {
    const delays = () => columns().map((c) => c.style.animationDelay);

    it('reveals the columns right to left, 250 ms apart, then the name; the photo pushes in', () => {
        renderSentence(GALLERY_VARIANTS['v-sentence-cols-3']());
        expect(COLUMN_STEP_MS).toBe(250);
        // The first column is the rightmost (vertical-rl): it comes first.
        expect(delays()).toEqual([0, 1, 2].map((i) => `${COLUMNS_AFTER_MS + i * COLUMN_STEP_MS}ms`));
        for (const c of columns()) expect(c).toHaveClass('animate-reveal');
        const meta = screen.getByTestId('sentence-meta');
        expect(parseInt(meta.style.animationDelay, 10)).toBeGreaterThan(COLUMNS_AFTER_MS + 2 * COLUMN_STEP_MS);
        expect(screen.getByTestId('sentence-push')).toHaveClass('animate-recap-push');
    });

    it('holds every animation while paused', () => {
        renderSentence(recapCase('full_final'), { paused: true });
        for (const c of columns()) expect(c.style.animationPlayState).toBe('paused');
        expect(screen.getByTestId('sentence-meta').style.animationPlayState).toBe('paused');
        expect(screen.getByTestId('sentence-push').style.animationPlayState).toBe('paused');
    });

    it.each([['still', { still: true }], ['reduced motion', { reducedMotion: true }]] as const)('%s: the final frame at once', (_, opts) => {
        renderSentence(recapCase('full_final'), opts);
        for (const c of columns()) expect(c.className).not.toMatch(/animate-/);
        expect(screen.getByTestId('sentence-meta').className).not.toMatch(/animate-/);
        expect(screen.getByTestId('sentence-push').className).not.toMatch(/animate-/);
    });

    it('the gallery\'s fixed time draws every animation held at that moment', () => {
        renderSentence(GALLERY_VARIANTS['v-sentence-cols-3'](), { at: 600 });
        expect(delays()).toEqual([0, 1, 2].map((i) => `${COLUMNS_AFTER_MS + i * COLUMN_STEP_MS - 600}ms`));
        for (const c of columns()) expect(c.style.animationPlayState).toBe('paused');
        expect(screen.getByTestId('sentence-push').style.animationDelay).toBe('-600ms');
    });
});

const FACE_LEFT: RecapFaceBox = { x: 0.1, y: 0.2, w: 0.1, h: 0.2 };
const FACE_RIGHT: RecapFaceBox = { x: 0.8, y: 0.2, w: 0.1, h: 0.2 };
const faced = (face: RecapFaceBox | null, size: { w: number | null; h: number | null } = { w: 2000, h: 1000 }) =>
    withSentence({}, { ...size, face, is_her: face ? true : null });
const layoutLogs = () => vi.mocked(clientLog).mock.calls
    .filter(([e, f]) => e === 'recap_play' && (f as { phase: string }).phase === 'layout').map(([, f]) => f);

describe('Sentence: the side away from her face (spec §7.11, Ref §B.11 flip)', () => {
    it('her face on the left: the text stays right and her face is aimed at a third', () => {
        const recap = faced(FACE_LEFT);
        renderSentence(recap);
        expect(screen.getByTestId('sentence-hero')).toHaveAttribute('data-side', 'right');
        expect(screen.getByTestId('her-vertical')).toHaveClass('right-[84px]');
        expect(screen.getByTestId('her-vertical')).not.toHaveClass('left-[84px]');
        // The right-hand layout, unmirrored: column at the right edge, corner at the bottom-left, meta left-aligned.
        expect(screen.getByTestId('sentence-scrim-column')).toHaveClass('right-0');
        expect(screen.getByTestId('sentence-scrim-column')).not.toHaveClass('left-0', '-scale-x-100');
        expect(screen.getByTestId('sentence-scrim-corner')).not.toHaveClass('-scale-x-100');
        expect(screen.getByTestId('sentence-meta-box')).toHaveClass('left-[56px]');
        expect(screen.getByTestId('sentence-meta-box')).not.toHaveClass('right-[56px]', 'text-right');
        expect(screen.getByTestId('sentence-starred')).not.toHaveClass('justify-end');
        expect(screen.getByTestId('stage-photo').style.objectPosition)
            .toBe(objectPosition(slideOf(recap, 'sentence').photo, 1280, 800, 0.34, 0.42));
        expect(layoutLogs()).toEqual([{ phase: 'layout', key: 'sentence', reason: 'text_right' }]);
    });

    it('her face on the right: text, both scrims and the name move left, her face is aimed at two thirds', () => {
        const recap = faced(FACE_RIGHT);
        renderSentence(recap);
        expect(screen.getByTestId('sentence-hero')).toHaveAttribute('data-side', 'left');
        const text = screen.getByTestId('her-vertical');
        expect(text).toHaveClass('left-[84px]', 'top-[84px]', 'max-h-[650px]');
        expect(text).not.toHaveClass('right-[84px]');
        expect(screen.getByTestId('sentence-scrim-column')).toHaveClass('left-0', '-scale-x-100');
        expect(screen.getByTestId('sentence-scrim-column')).not.toHaveClass('right-0');
        expect(screen.getByTestId('sentence-scrim-corner')).toHaveClass('inset-0', 'bg-recap-scrim-corner', '-scale-x-100');
        expect(screen.getByTestId('sentence-meta-box')).toHaveClass('right-[56px]', 'text-right');
        expect(screen.getByTestId('sentence-starred')).toHaveClass('justify-end');
        expect(screen.getByTestId('stage-photo').style.objectPosition)
            .toBe(objectPosition(slideOf(recap, 'sentence').photo, 1280, 800, 0.66, 0.42));
        expect(layoutLogs()).toEqual([{ phase: 'layout', key: 'sentence', reason: 'text_left' }]);
    });

    it('the mirrored column scrim keeps its width and curve (only its box is mirrored)', () => {
        const recap = faced(FACE_RIGHT);
        renderSentence(recap);
        const { lines, size } = vsplit(slideOf(recap, 'sentence').sentence.text, 'ゆき');
        const { width } = sentenceBlock(lines, size, 'ゆき');
        const scrim = screen.getByTestId('sentence-scrim-column');
        expect(scrim.style.width).toBe(`${Math.ceil(width + 84 + SENTENCE_SCRIM.columnFeather)}px`);
        expect(scrim.style.backgroundImage).toBe(sentenceColumnScrim(width + 84));
    });

    it('a portrait hero never flips; no face or no size keeps R2\'s layout; each is logged by code', () => {
        for (const [recap, fallback] of [
            [faced(FACE_RIGHT, { w: 1000, h: 2000 }), 'portrait'],
            [faced(null), 'no_face'],
            [faced(FACE_RIGHT, { w: null, h: null }), 'no_size'],
        ] as const) {
            vi.mocked(clientLog).mockClear();
            const { unmount } = renderSentence(recap);
            expect(screen.getByTestId('sentence-hero')).toHaveAttribute('data-side', 'right');
            expect(screen.getByTestId('her-vertical')).toHaveClass('right-[84px]');
            expect(screen.getByTestId('sentence-scrim-column')).not.toHaveClass('-scale-x-100');
            expect(layoutLogs()).toEqual([{ phase: 'layout', key: 'sentence', reason: 'text_right', fallback }]);
            unmount();
        }
    });

    it('logs the side once per visit, even in StrictMode', () => {
        render(<StrictMode><Sentence data={slideOf(faced(FACE_RIGHT), 'sentence')} recap={faced(FACE_RIGHT)} nickname="ゆき" serviceId="hinatazaka46" reducedMotion={false} paused={false} still={false} /></StrictMode>);
        expect(layoutLogs()).toHaveLength(1);
    });

    it('logs each side it draws once: a photo that changes while mounted logs its new side', () => {
        const props = (recap: RecapPayload) => ({
            data: slideOf(recap, 'sentence'), recap, nickname: 'ゆき', serviceId: 'hinatazaka46', reducedMotion: false, paused: false, still: false,
        });
        const { rerender } = render(<Sentence {...props(faced(FACE_RIGHT))} />);
        rerender(<Sentence {...props(faced(FACE_RIGHT))} />);
        rerender(<Sentence {...props(faced(FACE_LEFT))} />);
        rerender(<Sentence {...props(faced(null))} />);
        rerender(<Sentence {...props(faced(FACE_LEFT))} />);
        expect(layoutLogs()).toEqual([
            { phase: 'layout', key: 'sentence', reason: 'text_left' },
            { phase: 'layout', key: 'sentence', reason: 'text_right' },
            { phase: 'layout', key: 'sentence', reason: 'text_right', fallback: 'no_face' },
        ]);
    });

    it('every fixture case, and her face on the right, draws the side the rule gives', () => {
        const cases: [string, RecapPayload][] = [
            ...(RECAP_CASES as RecapCaseName[]).map((name) => [name, recapCase(name)] as [string, RecapPayload]),
            ['face_right', faced(FACE_RIGHT)],
            ['v-sentence-face-right-cols-5-wide', GALLERY_VARIANTS['v-sentence-face-right-cols-5-wide']()],
        ];
        const sides = new Set<string>();
        for (const [name, recap] of cases) {
            if (!recap.slides.some((s) => s.key === 'sentence')) continue;
            const { unmount } = renderSentence(recap);
            const side = sentenceLayout(slideOf(recap, 'sentence').photo).side;
            sides.add(side);
            expect(screen.getByTestId('sentence-hero'), name).toHaveAttribute('data-side', side);
            unmount();
        }
        expect([...sides].sort()).toEqual(['left', 'right']);
    });

    it('every gallery sentence keeps its text inside the rule\'s zone on either side (the promise the rule made)', () => {
        // Text right: from STAGE_W − inset − width to STAGE_W − inset; text left: from inset to inset + width (the mirror).
        // The five-column variants are here too: their size is capped by the zone (verticalSize).
        const names = Object.keys(GALLERY_VARIANTS).filter((n) => n.startsWith('v-sentence-')) as (keyof typeof GALLERY_VARIANTS)[];
        expect(names.length).toBeGreaterThan(20);
        for (const name of names) {
            const data = slideOf(GALLERY_VARIANTS[name](), 'sentence');
            // Each as the gallery draws it, with its own nickname (the Latin one is the widest).
            const nick = galleryNickname(name, 'ゆき');
            const { lines, size } = vsplit(data.sentence.text, nick);
            const { width } = sentenceBlock(lines, size, nick);
            const [r0, r1] = TEXT_SIDES.right.zone.map((z) => z * STAGE_W);
            const [l0, l1] = TEXT_SIDES.left.zone.map((z) => z * STAGE_W);
            const inset = SENTENCE_INSET;
            expect({ name, inRight: STAGE_W - inset - width >= r0 && STAGE_W - inset <= r1 }).toEqual({ name, inRight: true });
            expect({ name, inLeft: inset >= l0 && inset + width <= l1 }).toEqual({ name, inLeft: true });
        }
    });
});
