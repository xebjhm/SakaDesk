import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

vi.mock('../../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../../../utils/clientLog';
import i18n from '../../../../i18n';
import type { LetterData, RecapPayload } from '../api';
import { recapCase, slideOf, withSlide } from '../__fixtures__/v8';
import { GALLERY_VARIANTS } from '../__fixtures__/galleryVariants';
import { SLIDE_REGISTRY, slideDurationMs } from '../slideRegistry';
import { SlideClockAt } from './kit/useSlideClock';
import { Letter } from './Letter';

type LetterMode = Extract<LetterData, { mode: 'letter' }>;

interface Opts { reducedMotion?: boolean; still?: boolean; paused?: boolean; nickname?: string; at?: number; onHold?: () => void }

function renderLetter(recap: RecapPayload, opts: Opts = {}) {
    const slide = (
        <Letter
            data={slideOf(recap, 'letter')}
            recap={recap}
            nickname={opts.nickname ?? 'ゆき'}
            serviceId="hinatazaka46"
            reducedMotion={opts.reducedMotion ?? false}
            paused={opts.paused ?? false}
            still={opts.still ?? false}
            onHoldForMedia={opts.onHold ?? (() => {})}
            onMediaEnd={() => {}}
        />
    );
    return render(opts.at === undefined ? slide : <SlideClockAt.Provider value={opts.at}>{slide}</SlideClockAt.Provider>);
}

const letterOf = (name: 'full_final' | 'shift_resubscribed' = 'full_final') => slideOf(recapCase(name), 'letter') as LetterMode;
const withLetter = (patch: Partial<LetterMode>, name: 'full_final' | 'shift_resubscribed' = 'full_final') =>
    withSlide(recapCase(name), 'letter', patch);
const sheet = () => screen.getByTestId('letter-sheet');
/** The letter as drawn: one block per served line, joined back with the line breaks. */
const drawn = () => screen.getAllByTestId('letter-line').map((l) => l.textContent).join('\n');
const marks = () => screen.queryAllByTestId('letter-mark');
const fallbackReasons = () => vi.mocked(clientLog).mock.calls
    .filter(([e, f]) => e === 'recap_play' && (f as { phase: string }).phase === 'data_fallback')
    .map(([, f]) => (f as { reason: string }).reason);

beforeEach(async () => {
    await i18n.changeLanguage('zh-TW');
    vi.mocked(clientLog).mockClear();
});

describe('Letter: registry', () => {
    it('is registered as a timed light slide: 14 s for a letter, 8 s for notes', () => {
        expect(SLIDE_REGISTRY.letter?.component).toBe(Letter);
        expect(SLIDE_REGISTRY.letter?.gate).toBeFalsy();
        expect(SLIDE_REGISTRY.letter?.dark).toBeFalsy();
        const slide = (r: RecapPayload) => r.slides.find((s) => s.key === 'letter')!;
        expect(slideDurationMs(slide(recapCase('full_final')), SLIDE_REGISTRY)).toBe(14000);
        expect(slideDurationMs(slide(recapCase('notes_mode')), SLIDE_REGISTRY)).toBe(8000);
    });
});

describe('Letter: letter mode', () => {
    it('names the chapter, the day and the served count on tan paper', () => {
        renderLetter(recapCase('full_final'));
        expect(screen.getByTestId('slide-frame')).toHaveAttribute('data-variant', 'letter');
        expect(screen.getByText('第三章 ・ 一封信')).toHaveClass('text-recap-letter-sepia');
        expect(screen.getByText('第三章 ・ 一封信')).not.toHaveClass('text-accent-strong');
        expect(screen.getByTestId('letter-date').textContent).toBe('9月15日');
        expect(within(screen.getByTestId('letter-date')).getAllByTestId('letter-date-unit').map((u) => u.textContent)).toEqual(['月', '日']);
        const title = screen.getByRole('heading');
        expect(title.textContent).toBe('那一天，她寫了一封 164 個字的信。');
        // Two clauses, so the line breaks between them.
        expect(within(title).getAllByTestId('letter-clause')).toHaveLength(2);
    });

    it('draws her whole letter as served, the nickname replaced and marked, in her reading font', () => {
        renderLetter(recapCase('full_final'));
        const data = letterOf();
        const text = screen.getByTestId('letter-text');
        expect(drawn()).toBe(data.text.replace(/%%%/g, 'ゆき'));
        expect(text).toHaveClass('font-reading', 'text-recap-letter-ink', 'whitespace-pre-wrap', '[&_.underline]:whitespace-nowrap');
        for (const piece of within(text).getAllByTestId('memory-text')) expect(piece).toHaveAttribute('lang', 'ja');
        expect(text.querySelectorAll('.underline')).toHaveLength(4);
    });

    it('marks the served highlights; a highlight with the nickname keeps it substituted and marked', () => {
        renderLetter(recapCase('full_final'));
        expect(marks()).toHaveLength(2);
        expect(marks()[0].tagName).toBe('MARK');
        expect(marks()[0].textContent).toBe('正直に言うと、ステージに立つのが怖い日もあったけど、ゆきがそばにいてくれると思うと勇気が出たの。');
        expect(marks()[0].querySelector('.underline')).toHaveTextContent('ゆき');
        expect(marks()[1].textContent).toBe('わたしはゆきを幸せにしたいし、もっと笑顔にしたいって思ってる。');
        expect(marks()[0]).toHaveClass('bg-recap-mark', 'bg-no-repeat', 'box-decoration-clone', 'font-semibold');
    });

    it('cuts at UTF-16 offsets: an emoji outside the BMP before the highlight (contract fixture)', () => {
        renderLetter(recapCase('shift_resubscribed'));
        expect(marks().map((m) => m.textContent)).toEqual(['あなたが応援してくれたから、毎日が本当に幸せで、心からありがとうって思っています🫶']);
        expect(vi.mocked(clientLog)).not.toHaveBeenCalled();
    });

    it('sets the backend\'s cut mark apart: muted, never marked, named for a screen reader', () => {
        renderLetter(recapCase('shift_resubscribed'));
        const cut = screen.getByTestId('letter-elided');
        expect(cut).toHaveClass('text-muted');
        expect(cut.closest('mark')).toBeNull();
        expect(within(cut).getByText('（中略）')).toHaveAttribute('aria-hidden', 'true');
        expect(within(cut).getByText('此處略去了信的一部分。')).toHaveClass('sr-only');
    });

    it('drops a malformed highlight, draws the text whole and says why by code', () => {
        // Inside the placeholder, reversed, then a good one and one overlapping it.
        renderLetter(withLetter({ highlights: [[0, 2], [5, 4], [4, 8], [6, 9]] }));
        expect(drawn()).toBe(letterOf().text.replace(/%%%/g, 'ゆき'));
        expect(marks().map((m) => m.textContent)).toEqual(['。今年も']);
        expect(fallbackReasons()).toEqual(['highlight_split', 'bad_highlight', 'highlight_overlap']);
    });

    it('draws each served line as its own block that keeps two lines on either side of a column break', () => {
        renderLetter(withLetter({ text: 'あい\n\n%%%へ\nうえ', highlights: [] }));
        const lines = screen.getAllByTestId('letter-line');
        expect(lines.map((l) => l.textContent)).toEqual(['あい', '', 'ゆきへ', 'うえ']);
        // Strict Japanese line breaking: no line starts with a small kana, ー or closing punctuation.
        for (const line of lines) expect(line).toHaveClass('[orphans:2]', '[widows:2]', 'text-pretty', '[line-break:strict]');
        // An empty served line keeps one line's height.
        expect(lines[1].querySelector('br')).not.toBeNull();
        expect(screen.getByTestId('letter-text').textContent).not.toContain('\n');
    });

    it('draws no empty block for line breaks at the very end of her text', () => {
        renderLetter(withLetter({ text: 'あい\nうえ\n\n', highlights: [] }));
        expect(screen.getAllByTestId('letter-line').map((l) => l.textContent)).toEqual(['あい', 'うえ']);
    });

    it('draws a highlight over a line break as one mark per line, in order', () => {
        renderLetter(withLetter({ text: 'あいう\nえお\nか', highlights: [[1, 6]] }));
        expect(marks().map((m) => m.textContent)).toEqual(['いう', 'えお']);
        expect(marks().map((m) => m.closest('[data-testid="letter-line"]'))).toEqual(screen.getAllByTestId('letter-line').slice(0, 2));
        expect(marks().map((m) => m.style.animationDelay)).toEqual(['1000ms', '1400ms']);
    });

    it('sets a mark that directly follows another a little apart, so two phrases read as two', () => {
        renderLetter(withLetter({ text: 'あいうえお', highlights: [[0, 2], [2, 4]] }));
        // The gap is a spacer before the second mark, never on the mark (a wrapped mark would
        // repeat it on each of its lines under box-decoration-clone).
        for (const m of marks()) expect(m).not.toHaveClass('ml-0.5');
        const gaps = screen.getAllByTestId('letter-mark-gap');
        expect(gaps).toHaveLength(1);
        expect(gaps[0]).toHaveAttribute('aria-hidden', 'true');
        expect(gaps[0]).toHaveClass('inline-block', 'w-0.5');
        expect(gaps[0].nextElementSibling).toBe(marks()[1]);
    });

    it('sits a fitted letter on a sheet its own size, centred in the sheet\'s area; a scrolling one fills it', () => {
        const { unmount } = renderLetter(recapCase('full_final'));
        expect(sheet()).toHaveClass('flex', 'flex-col', 'justify-center');
        const paper = sheet().firstElementChild as HTMLElement;
        expect(paper).toHaveClass('max-h-full', 'py-9');
        expect(paper).not.toHaveClass('h-full');
        unmount();
        renderLetter(withLetter({ text: 'あ'.repeat(1351), highlights: [] }));
        expect(sheet().firstElementChild).toHaveClass('h-full');
    });

    it('asks the player to hold once the reader scrolls the letter, not on focus; still or not', () => {
        for (const still of [false, true]) {
            const onHold = vi.fn();
            const { unmount } = renderLetter(withLetter({ text: 'あ'.repeat(1351), highlights: [] }), { onHold, still });
            const region = screen.getByRole('region', { name: '她的信，可捲動閱讀' });
            act(() => { region.focus(); });
            expect(onHold).not.toHaveBeenCalled();
            fireEvent.scroll(region);
            fireEvent.scroll(region);
            expect(onHold).toHaveBeenCalledTimes(1);
            unmount();
        }
    });

    it('says the reader starred the letter only when it is favourited, the ★ named', () => {
        const { unmount } = renderLetter(withLetter({ favorited: true }));
        const line = screen.getByTestId('letter-starred');
        expect(line.textContent).toBe('你為這封信點了 。');
        expect(within(line).getByRole('img', { name: '收藏' })).toHaveClass('text-semantic-star');
        // The sheet's own ★ is decoration: the line says it.
        expect(within(sheet()).getByTestId('letter-sheet-star')).toHaveAttribute('aria-hidden', 'true');
        unmount();
        renderLetter(withLetter({ favorited: false }));
        expect(screen.queryByTestId('letter-starred')).toBeNull();
        expect(screen.queryByTestId('letter-sheet-star')).toBeNull();
    });

    it('lays a polaroid of the photo with its own month; none without a photo, the column kept', () => {
        const { unmount } = renderLetter(recapCase('full_final'));
        const polaroid = screen.getByTestId('letter-polaroid');
        expect(polaroid).toHaveClass('-rotate-[4deg]');
        const photo = within(polaroid).getByTestId('stage-photo');
        expect(photo).toHaveAttribute('alt', '');
        expect(photo).toHaveClass('h-[183px]', 'w-[174px]');
        expect(photo.style.objectPosition).toBe('50% 25%');
        expect(within(polaroid).getByTestId('letter-polaroid-caption').textContent).toBe('2026 ・ 10 月');
        const column = screen.getByTestId('letter-column');
        expect(column).toHaveClass('left-[60px]', 'top-[96px]', 'w-[300px]');
        unmount();
        renderLetter(withLetter({ photo: null }));
        expect(screen.queryByTestId('letter-polaroid')).toBeNull();
        expect(screen.getByTestId('letter-column')).toHaveClass('left-[60px]', 'top-[96px]', 'w-[300px]');
        expect(vi.mocked(clientLog)).not.toHaveBeenCalled();
    });

    it('keeps the polaroid frame when its photo fails to load', () => {
        renderLetter(recapCase('full_final'));
        fireEvent.error(screen.getByTestId('stage-photo'));
        const polaroid = screen.getByTestId('letter-polaroid');
        expect(within(polaroid).getByTestId('stage-photo-placeholder')).toHaveClass('h-[183px]', 'w-[174px]');
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_play', { phase: 'photo_error', key: 'letter' });
    });

    it.each([
        [651, 1, 16], [726, 1, 15], [840, 1, 14], [1008, 2, 15], [1150, 2, 14], [1350, 2, 13],
    ] as const)('sets %i widths as fitLetter says: %s column(s) at %i', (n, columns, size) => {
        renderLetter(withLetter({ text: 'あ'.repeat(n), highlights: [] }));
        expect(sheet()).toHaveAttribute('data-columns', String(columns));
        expect(screen.getByTestId('letter-text')).toHaveClass(`text-stage-${size}`);
        if (columns === 2) {
            expect(sheet()).toHaveClass('left-[372px]', 'right-[48px]');
            expect(screen.getByTestId('letter-text')).toHaveClass('columns-2', 'gap-x-12');
        } else {
            expect(sheet()).toHaveClass('left-[520px]', 'right-[170px]');
            expect(screen.getByTestId('letter-text')).not.toHaveClass('columns-2');
        }
        // Nothing on a fitted letter is focusable.
        expect(sheet().querySelectorAll('[tabindex]')).toHaveLength(0);
    });

    it('measures the letter with the nickname drawn: a long nickname takes a smaller step', () => {
        const text = '%%%'.repeat(217);
        const { unmount } = renderLetter(withLetter({ text, highlights: [] }), { nickname: 'ゆきの' });
        expect(sheet()).toHaveAttribute('data-columns', '1');
        unmount();
        renderLetter(withLetter({ text, highlights: [] }), { nickname: 'ゆきのん' });
        expect(sheet()).toHaveAttribute('data-columns', '2');
    });

    it('scrolls a letter too long for two columns: one column at 14, a named, focusable region with a hint below', () => {
        renderLetter(withLetter({ text: 'あ'.repeat(1351), highlights: [] }));
        expect(sheet()).toHaveAttribute('data-columns', 'scroll');
        expect(sheet()).toHaveClass('left-[520px]', 'right-[170px]');
        const region = screen.getByRole('region', { name: '她的信，可捲動閱讀' });
        expect(region).toHaveAttribute('tabindex', '0');
        expect(region).toHaveAttribute('data-recap-scroll');
        expect(region).toHaveClass('pointer-events-auto', 'overflow-y-auto', 'overscroll-contain', 'focus-visible:ring-2');
        expect(screen.getByTestId('letter-text')).toHaveClass('text-stage-14');
        expect(screen.getByTestId('letter-scroll-more')).toHaveAttribute('aria-hidden', 'true');
    });

    it('fades the sheet up, draws the marks after a second, drops the polaroid last; held by Pause', () => {
        const { unmount } = renderLetter(recapCase('full_final'));
        expect(sheet().firstElementChild).toHaveClass('animate-reveal');
        expect(marks()[0]).toHaveClass('animate-recap-mark');
        expect(marks()[0].style.animationDelay).toBe('1000ms');
        expect(marks()[1].style.animationDelay).toBe('1400ms');
        const drop = screen.getByTestId('letter-polaroid').firstElementChild as HTMLElement;
        expect(drop).toHaveClass('animate-fan-in');
        expect(parseInt(drop.style.animationDelay, 10)).toBeGreaterThan(1400);
        unmount();
        renderLetter(recapCase('full_final'), { paused: true });
        expect(marks()[0].style.animationPlayState).toBe('paused');
        expect((screen.getByTestId('letter-polaroid').firstElementChild as HTMLElement).style.animationPlayState).toBe('paused');
    });

    it('shows the final state at once when still or under reduced motion', () => {
        for (const opts of [{ still: true }, { reducedMotion: true }]) {
            const { unmount } = renderLetter(recapCase('full_final'), opts);
            expect(sheet().firstElementChild).not.toHaveClass('animate-reveal');
            expect(marks()[0]).not.toHaveClass('animate-recap-mark');
            expect(marks()[0]).toHaveClass('bg-recap-mark');
            expect(screen.getByTestId('letter-polaroid').firstElementChild).not.toHaveClass('animate-fan-in');
            unmount();
        }
    });

    it('draws its motion at a fixed time for the gallery (&at)', () => {
        renderLetter(recapCase('full_final'), { at: 1450 });
        expect(marks()[0].style.animationDelay).toBe('-450ms');
        expect(marks()[0].style.animationPlayState).toBe('paused');
        expect(marks()[1].style.animationDelay).toBe('-50ms');
    });

    it('has nothing focusable and logs nothing for served data', () => {
        const { container } = renderLetter(recapCase('full_final'));
        expect(container.querySelectorAll('button, a[href], input, select, textarea, [tabindex]')).toHaveLength(0);
        expect(vi.mocked(clientLog)).not.toHaveBeenCalled();
    });

    it('speaks the UI language while her letter stays as written', async () => {
        await i18n.changeLanguage('en');
        const { unmount } = renderLetter(withLetter({ favorited: true }));
        expect(screen.getByRole('heading').textContent).toBe('That day, she wrote a letter of 164 characters.');
        expect(screen.getByTestId('letter-date').textContent).toBe('Sep 15');
        expect(screen.getByTestId('letter-polaroid-caption').textContent).toBe('October 2026');
        expect(within(screen.getByTestId('letter-starred')).getByRole('img', { name: 'star' })).toBeInTheDocument();
        expect(marks()[1].textContent).toBe('わたしはゆきを幸せにしたいし、もっと笑顔にしたいって思ってる。');
        unmount();
        await i18n.changeLanguage('ja');
        renderLetter(recapCase('full_final'));
        expect(screen.getByRole('heading').textContent).toBe('その日、164文字の手紙が届きました。');
        expect(screen.getByRole('heading').textContent).not.toMatch(/彼女/);
    });
});

describe('Letter: notes mode', () => {
    it('draws two served notes, each her words with its date, tilted to alternate sides', () => {
        renderLetter(recapCase('notes_mode'));
        expect(screen.getByText('第三章 ・ 短短幾句')).toHaveClass('text-recap-letter-sepia');
        expect(screen.getByRole('heading').textContent).toBe('這幾句短短的話，是對你說的。');
        expect(screen.queryByTestId('letter-sheet')).toBeNull();
        expect(screen.queryByTestId('letter-polaroid')).toBeNull();
        const notes = screen.getAllByTestId('letter-note');
        expect(notes).toHaveLength(2);
        expect(notes[0]).toHaveClass('self-start', '-rotate-[1.2deg]');
        expect(notes[1]).toHaveClass('self-end', 'rotate-1');
        // In date order, earliest first (served in score order: 6/15, then 4/15).
        expect(within(notes[0]).getByTestId('letter-note-date').textContent).toBe('4 月 15 日');
        expect(within(notes[1]).getByTestId('letter-note-date').textContent).toBe('6 月 15 日');
        const words = within(notes[1]).getByTestId('memory-text');
        expect(words).toHaveAttribute('lang', 'ja');
        expect(words).toHaveClass('[line-break:strict]');
        expect(words).toHaveTextContent('ゆきの言葉にいつも救われてるよ🕊️');
        expect(words.querySelector('.underline')).toHaveTextContent('ゆき');
        expect(vi.mocked(clientLog)).not.toHaveBeenCalled();
    });

    it('draws three notes, the third leaning like the first', () => {
        renderLetter(GALLERY_VARIANTS['v-letter-notes-three']());
        const notes = screen.getAllByTestId('letter-note');
        expect(notes).toHaveLength(3);
        expect(notes[2]).toHaveClass('self-start', '-rotate-[1.2deg]');
    });

    it('reveals the notes one after another on an inner box; final at once when still', () => {
        const { unmount } = renderLetter(recapCase('notes_mode'));
        const inner = (i: number) => screen.getAllByTestId('letter-note')[i].firstElementChild as HTMLElement;
        expect(inner(0)).toHaveClass('animate-reveal');
        expect(parseInt(inner(1).style.animationDelay, 10)).toBeGreaterThan(parseInt(inner(0).style.animationDelay || '0', 10));
        expect(screen.getAllByTestId('letter-note')[0]).not.toHaveClass('animate-reveal');
        unmount();
        renderLetter(recapCase('notes_mode'), { still: true });
        expect(inner(0)).not.toHaveClass('animate-reveal');
    });

    it('caps more than three notes and logs it; a single note is still drawn', () => {
        const notes = (slideOf(GALLERY_VARIANTS['v-letter-notes-three'](), 'letter') as Extract<LetterData, { mode: 'notes' }>).notes;
        const { unmount } = renderLetter(withSlide(recapCase('notes_mode'), 'letter', { notes: [...notes, notes[0]] }));
        expect(screen.getAllByTestId('letter-note')).toHaveLength(3);
        expect(fallbackReasons()).toEqual(['bad_notes']);
        unmount();
        vi.mocked(clientLog).mockClear();
        renderLetter(withSlide(recapCase('notes_mode'), 'letter', { notes: notes.slice(0, 1) }));
        expect(screen.getAllByTestId('letter-note')).toHaveLength(1);
        expect(fallbackReasons()).toEqual(['few_notes']);
    });

    it('has nothing focusable, and speaks the UI language while her notes stay as written', async () => {
        const { container, unmount } = renderLetter(recapCase('notes_mode'));
        expect(container.querySelectorAll('button, a[href], input, select, textarea, [tabindex]')).toHaveLength(0);
        unmount();
        await i18n.changeLanguage('en');
        renderLetter(recapCase('notes_mode'));
        expect(screen.getByRole('heading').textContent).toBe('A few short lines, written to you.');
        expect(within(screen.getAllByTestId('letter-note')[1]).getByTestId('letter-note-date').textContent).toBe('June 15');
        expect(within(screen.getAllByTestId('letter-note')[1]).getByTestId('memory-text')).toHaveTextContent('ゆきの言葉にいつも救われてるよ🕊️');
    });
});

describe('Letter: the measured safety net (fonts an estimate cannot know)', () => {
    /** Mocks the paper's two heights by its outcome (`data-columns` / `data-size` on the sheet). */
    function mockHeights(overflows: (columns: string, size: string) => boolean) {
        const sheetOf = (el: HTMLElement) => el.closest('[data-testid="letter-sheet"]') as HTMLElement | null;
        const isPaper = (el: HTMLElement) => el.dataset.testid === 'letter-paper';
        vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
            return isPaper(this) ? 600 : 0;
        });
        vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
            if (!isPaper(this)) return 0;
            const sheet = sheetOf(this)!;
            return overflows(sheet.dataset.columns!, sheet.dataset.size!) ? 640 : 600.5;
        });
    }
    afterEach(() => { vi.restoreAllMocks(); });

    const fitted = () => withLetter({ text: 'あ'.repeat(651), highlights: [] });

    it('keeps the estimated outcome when the text fits its box', () => {
        mockHeights(() => false);
        renderLetter(fitted());
        expect(sheet()).toHaveAttribute('data-columns', '1');
        expect(sheet()).toHaveAttribute('data-size', '16');
        expect(fallbackReasons()).toEqual([]);
    });

    it('takes the next outcome of the ladder when the text overflows once, with one breadcrumb', () => {
        mockHeights((columns, size) => columns === '1' && size === '16');
        renderLetter(fitted());
        expect(sheet()).toHaveAttribute('data-columns', '1');
        expect(sheet()).toHaveAttribute('data-size', '15');
        expect(screen.getByTestId('letter-text')).toHaveClass('text-stage-15');
        expect(fallbackReasons()).toEqual(['fit_overflow']);
    });

    it('ends on the scrolling letter when every fitted outcome overflows; nothing is cut', () => {
        mockHeights(() => true);
        renderLetter(fitted());
        expect(sheet()).toHaveAttribute('data-columns', 'scroll');
        expect(screen.getByRole('region', { name: '她的信，可捲動閱讀' })).toBeInTheDocument();
        expect(fallbackReasons()).toEqual(['fit_overflow']);
    });

    it('changes nothing without a layout (both heights 0, as in the test DOM)', () => {
        renderLetter(fitted());
        expect(sheet()).toHaveAttribute('data-size', '16');
        expect(fallbackReasons()).toEqual([]);
    });

    it('checks again once the fonts have loaded', async () => {
        let loaded!: () => void;
        const ready = new Promise<void>((r) => { loaded = r; });
        Object.defineProperty(document, 'fonts', { configurable: true, value: { ready } });
        let wide = false;
        mockHeights((columns, size) => wide && columns === '1' && size === '16');
        renderLetter(fitted());
        expect(sheet()).toHaveAttribute('data-size', '16');
        wide = true;
        await act(async () => { loaded(); await ready; });
        expect(sheet()).toHaveAttribute('data-size', '15');
        expect(fallbackReasons()).toEqual(['fit_overflow']);
        delete (document as unknown as { fonts?: unknown }).fonts;
    });
});
