import React, { useState } from 'react';
import { describe, it, expect, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../__tests__/mocks/server';
import i18n from '../../../../i18n';
import type { RecapFaces, RecapPayload, RecapPhoto, RecapSentence } from '../api';
import { recapCase, slideOf } from '../__fixtures__/v8';
import { POSTER_VARIANTS } from '../__fixtures__/galleryVariants';

vi.mock('../../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../../../utils/clientLog';
vi.mock('../posterImage', async (importOriginal) => {
    const real = await importOriginal<typeof import('../posterImage')>();
    return { ...real, renderToCanvas: vi.fn(), canvasToPng: vi.fn(), savePng: vi.fn() };
});
import { ImageUnreadableError, SaveError, canvasToPng, renderToCanvas, savePng } from '../posterImage';
vi.mock('./useSoftFocus', () => ({ useSoftFocus: vi.fn() }));
import { useSoftFocus, type SoftFocus, type SoftRequest } from './useSoftFocus';
// The real measurer (the estimate in jsdom) unless a case stubs it.
vi.mock('./useMeasure', async (importOriginal) => {
    const real = await importOriginal<typeof import('./useMeasure')>();
    return { ...real, useMeasure: vi.fn(real.useMeasure) };
});
import { useMeasure } from './useMeasure';
import { estimateMeasure, type Measure } from './fitPoster';
import { MEMORIES_TIMEOUT_MS } from '../../api';
import { AWAIT_RETRIES, AWAIT_RETRY_MS, CHOICE_DEBOUNCE_MS, PosterPage, type PosterPageProps } from './PosterPage';
import { forgetStyles } from './posterStyles';

const SERVICE = 'hinatazaka46';
const SOFT = 'data:image/jpeg;base64,SOFT';

/** What the mocked `useSoftFocus` answers while Soft focus is on (`off` while it is off). */
let softOn: (requests: readonly SoftRequest[]) => SoftFocus = () => ({ status: 'ready', urlOf: () => SOFT, failed: [] });
const OFF: SoftFocus = { status: 'off', urlOf: () => null, failed: [] };

const posterLogs = () => vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'recap_poster');
const phases = (phase: string) => posterLogs().filter(([, f]) => (f as { phase?: string }).phase === phase);

/** The scaled preview (the export copy holds a second poster, aria-hidden). */
const preview = () => within(screen.getByRole('figure'));
const previewSrc = () => preview().queryByTestId('poster-photo')?.getAttribute('src') ?? null;

const PATH = recapCase('full_final').poster!.photos[0].member_path;

/** A promise the test settles later: a handler held on it answers only then. */
function deferred() {
    let release!: () => void;
    const promise = new Promise<void>((resolve) => { release = resolve; });
    return { promise, release };
}

/** Run the fake clock forward inside act, so timers and the answers they wait on settle. */
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

function withChosenSentence(r: RecapPayload, s: RecapSentence): RecapPayload {
    const copy = structuredClone(r);
    const slide = copy.slides.find((x) => x.key === 'sentence')!;
    const data = slide.data as { mode: string; sentence: RecapSentence; chosen_by_fan: boolean; phrase_count?: number };
    data.mode = 'sentence';
    data.sentence = s;
    data.chosen_by_fan = true;
    delete data.phrase_count;
    copy.poster!.chosen = { ...copy.poster!.chosen, sentence: true };
    return copy;
}

function withChosenPhoto(r: RecapPayload, p: RecapPhoto, faces: RecapFaces): RecapPayload {
    const copy = structuredClone(r);
    const slide = copy.slides.find((x) => x.key === 'sentence')!;
    (slide.data as { photo: RecapPhoto; chosen_by_fan: boolean }).photo = p;
    (slide.data as { chosen_by_fan: boolean }).chosen_by_fan = true;
    copy.poster!.chosen = { ...copy.poster!.chosen, photo: true };
    copy.faces = faces;
    return copy;
}

type PageOpts = Partial<Omit<PosterPageProps, 'recap'>> & { recap?: RecapPayload };

/** The page over a recap held in state, as `RecapEntry` holds it (`onRecap` commits the refetched payload). */
const Harness: React.FC<PageOpts & { initial: RecapPayload }> = ({ initial, onRecap, ...rest }) => {
    const [recap, setRecap] = useState(initial);
    return (
        <PosterPage
            recap={recap}
            service={SERVICE}
            memberPath={PATH}
            nickname="ゆき"
            surface="end"
            onWatchAgain={() => {}}
            onBack={() => {}}
            {...rest}
            onRecap={(next) => { onRecap?.(next); setRecap(next); }}
        />
    );
};

function renderPage(opts: PageOpts = {}) {
    const { recap = recapCase('full_final'), ...rest } = opts;
    return render(<Harness initial={recap} {...rest} />);
}

/** The picker's two lists answer from `recap`'s own poster lists, each one page. */
function servePicker(recap: RecapPayload) {
    const sentences = recap.poster!.sentences.filter((s): s is RecapSentence => s.message_id !== null);
    server.use(
        http.get('/api/memories/:service/recap/:year/photos', () => HttpResponse.json({ items: recap.poster!.photos, total: recap.poster!.photos.length, next_offset: null })),
        http.get('/api/memories/:service/recap/:year/sentences', () => HttpResponse.json({ items: sentences, total: sentences.length, next_offset: null })),
    );
}

const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
const pickDialog = () => screen.getByRole('dialog', { name: '自分で選ぶ' });

/** Open "Pick…" and choose the `index`-th photo of its grid (the dialog closes). */
async function pickPhotoInDialog(index: number) {
    await user().click(screen.getByRole('button', { name: '自分で選ぶ…' }));
    const buttons = await within(pickDialog()).findAllByRole('button', { name: /の写真/ });
    await user().click(buttons[index]);
}

/** Open "Pick…", go to its Sentences tab and choose the `index`-th row (the dialog closes). */
async function pickSentenceInDialog(index: number) {
    await user().click(screen.getByRole('button', { name: '自分で選ぶ…' }));
    await user().click(within(pickDialog()).getByRole('tab', { name: 'ひとこと' }));
    await within(pickDialog()).findByRole('list');
    const rows = within(within(pickDialog()).getByRole('tabpanel')).getAllByRole('button').filter((b) => b.closest('li'));
    await user().click(rows[index]);
}

beforeAll(async () => { await i18n.changeLanguage('ja'); });
beforeEach(() => {
    forgetStyles();
    vi.mocked(clientLog).mockClear();
    vi.mocked(useMeasure).mockReset();
    softOn = () => ({ status: 'ready', urlOf: () => SOFT, failed: [] });
    vi.mocked(useSoftFocus).mockReset();
    vi.mocked(useSoftFocus).mockImplementation((requests, on) => (on ? softOn(requests) : OFF));
    vi.mocked(renderToCanvas).mockReset();
    vi.mocked(renderToCanvas).mockResolvedValue({ canvas: document.createElement('canvas'), fontFallbacks: [], fontTruncation: null });
    vi.mocked(canvasToPng).mockReset();
    vi.mocked(canvasToPng).mockResolvedValue(new Blob(['png'], { type: 'image/png' }));
    vi.mocked(savePng).mockReset();
    vi.mocked(savePng).mockResolvedValue({ outcome: 'handed_off' });
});
afterEach(() => { vi.useRealTimers(); });

describe('PosterPage', () => {
    it('focuses its heading on open, logs open with the surface, and Esc goes back', async () => {
        const onBack = vi.fn();
        renderPage({ onBack, surface: 'cover' });
        expect(screen.getByRole('heading', { level: 1, name: '一年のポスター' })).toHaveFocus();
        expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
        expect(posterLogs()).toContainEqual(['recap_poster', expect.objectContaining({ phase: 'open', surface: 'cover', member_id: '58' })]);
        await userEvent.keyboard('{Escape}');
        expect(onBack).toHaveBeenCalledTimes(1);
        expect(phases('close')).toHaveLength(1);
    });

    it('leaves Esc to an open dialog', async () => {
        const onBack = vi.fn();
        renderPage({ onBack });
        const dialog = document.createElement('div');
        dialog.setAttribute('aria-modal', 'true');
        document.body.appendChild(dialog);
        try {
            await userEvent.keyboard('{Escape}');
            expect(onBack).not.toHaveBeenCalled();
        } finally {
            dialog.remove();
        }
    });

    it('shows a swapped sentence at once, sends one PUT for presses within 400 ms, then refetches', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
        const recap = recapCase('full_final');
        const [, second, third] = recap.poster!.sentences as RecapSentence[];
        const puts: unknown[] = [];
        server.use(
            http.put('/api/memories/:service/recap/:year/choice', async ({ request }) => { puts.push(await request.json()); return new HttpResponse(null, { status: 204 }); }),
            http.get('/api/memories/:service/recap/:year', () => HttpResponse.json(withChosenSentence(recap, second))),
        );
        const onRecap = vi.fn();
        renderPage({ recap, onRecap });
        const before = preview().getByTestId('poster-text').textContent;
        await user.click(screen.getByRole('button', { name: '別のひとこと' }));
        expect(preview().getByTestId('poster-text').textContent).not.toBe(before); // at once
        await user.click(screen.getByRole('button', { name: '別のひとこと' }));
        await act(async () => { await vi.advanceTimersByTimeAsync(CHOICE_DEBOUNCE_MS); });
        await waitFor(() => expect(onRecap).toHaveBeenCalledTimes(1));
        expect(puts).toHaveLength(1); // latest press only
        expect((puts[0] as { sentence: { text: string } }).sentence.text).toBe(third.text);
        expect(phases('swap')).toEqual([
            ['recap_poster', expect.objectContaining({ reason: 'sentence', member_id: '58' })],
            ['recap_poster', expect.objectContaining({ reason: 'sentence', member_id: '58' })],
        ]);
        expect(CHOICE_DEBOUNCE_MS).toBe(400);
    });

    it('shows a swapped photo at once and counts where it is in the list', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
        const recap = recapCase('full_final');
        const [first, next] = recap.poster!.photos;
        const puts: unknown[] = [];
        server.use(
            http.put('/api/memories/:service/recap/:year/choice', async ({ request }) => { puts.push(await request.json()); return new HttpResponse(null, { status: 204 }); }),
            http.get('/api/memories/:service/recap/:year', () => HttpResponse.json(withChosenPhoto(recap, next, 'unavailable'))),
        );
        const onRecap = vi.fn();
        renderPage({ recap, onRecap });
        expect(previewSrc()).toBe(first.media_url);
        expect(screen.getByTestId('poster-status')).toHaveTextContent('写真 1 / 12 ・ ひとこと 1 / 8');
        await user.click(screen.getByRole('button', { name: '別の写真' }));
        expect(previewSrc()).toBe(next.media_url);
        expect(screen.getByTestId('poster-status')).toHaveTextContent('写真 2 / 12 ・ ひとこと 1 / 8');
        expect(phases('swap')).toContainEqual(['recap_poster', expect.objectContaining({ reason: 'photo' })]);
        // The debounce runs out inside the test: one PUT, the refetch adopted, the photo kept.
        await tick(CHOICE_DEBOUNCE_MS);
        await waitFor(() => expect(onRecap).toHaveBeenCalledTimes(1));
        expect(puts).toHaveLength(1);
        expect(previewSrc()).toBe(next.media_url);
    });

    it('says "your pick" for a sentence outside the list', () => {
        // full_chosen's slide sentence is a fan's pick that the poster list does not hold.
        renderPage({ recap: recapCase('full_chosen') });
        expect(screen.getByTestId('poster-status')).toHaveTextContent('ひとこと：あなたが選んだもの');
    });

    it('disables Another sentence in phrase mode with a single entry, with its reason', () => {
        renderPage({ recap: recapCase('phrase_fallback') });
        const button = screen.getByRole('button', { name: '別のひとこと' });
        expect(button).toHaveAttribute('aria-disabled', 'true');
        expect(button).toHaveAccessibleDescription('ほかに選べるひとことはありません');
        expect(screen.getByRole('button', { name: '別の写真' })).not.toHaveAttribute('aria-disabled');
    });

    it('disables Another photo when the list holds one photo, with its reason', () => {
        const recap = recapCase('phrase_fallback');
        recap.poster!.photos = recap.poster!.photos.slice(0, 1);
        renderPage({ recap });
        expect(screen.getByRole('button', { name: '別の写真' })).toHaveAccessibleDescription('ほかに選べる写真はありません');
    });

    it('reverts and says so when the PUT fails, logging the code only', async () => {
        server.use(http.put('/api/memories/:service/recap/:year/choice', () => HttpResponse.json({ detail: 'store_unavailable' }, { status: 503 })));
        renderPage();
        const before = preview().getByTestId('poster-text').textContent;
        await userEvent.click(screen.getByRole('button', { name: '別のひとこと' }));
        expect(preview().getByTestId('poster-text').textContent).not.toBe(before);
        expect(await screen.findByRole('alert')).toHaveTextContent('選択を保存できませんでした。もう一度お試しください');
        expect(preview().getByTestId('poster-text').textContent).toBe(before);
        expect(phases('choice_failed')).toEqual([['recap_poster', { phase: 'choice_failed', error_code: 'store_unavailable', member_id: '58' }]]);
    });

    describe('a write that timed out (it may still have been stored)', () => {
        /** Press Another sentence, let its PUT hang past the timeout, and answer the refetch with `answer`. */
        async function timedOut(answer: (recap: RecapPayload, pressed: RecapSentence) => Response) {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
            const recap = recapCase('full_final');
            const pressed = recap.poster!.sentences[1] as RecapSentence;
            server.use(
                http.put('/api/memories/:service/recap/:year/choice', () => new Promise<Response>(() => {})),
                http.get('/api/memories/:service/recap/:year', () => answer(recap, pressed)),
            );
            const onRecap = vi.fn();
            renderPage({ recap, onRecap });
            const before = preview().getByTestId('poster-text').textContent;
            await user.click(screen.getByRole('button', { name: '別のひとこと' }));
            const shown = preview().getByTestId('poster-text').textContent;
            await tick(CHOICE_DEBOUNCE_MS);
            await tick(MEMORIES_TIMEOUT_MS);
            await waitFor(() => expect(phases('choice_failed')).toHaveLength(1));
            expect(phases('choice_failed')).toEqual([['recap_poster', { phase: 'choice_failed', error_code: 'timeout', member_id: '58' }]]);
            return { before, shown, onRecap, pressed };
        }

        it('stored: the refetched payload carries the press, so it stays and no error shows', async () => {
            const { shown, onRecap } = await timedOut((recap, s) => HttpResponse.json(withChosenSentence(recap, s)));
            await waitFor(() => expect(onRecap).toHaveBeenCalledTimes(1));
            expect(onRecap.mock.calls[0][0].poster.chosen.sentence).toBe(true);
            expect(preview().getByTestId('poster-text').textContent).toBe(shown);
            expect(screen.queryByRole('alert')).toBeNull();
            expect(phases('choice_decided')).toEqual([['recap_poster', { phase: 'choice_decided', outcome: 'stored', member_id: '58' }]]);
        });

        it('not stored: the refetched payload lacks the press, so the screen reverts and says so', async () => {
            const { before, onRecap } = await timedOut((recap) => HttpResponse.json(recap));
            expect(await screen.findByRole('alert')).toHaveTextContent('選択を保存できませんでした');
            expect(preview().getByTestId('poster-text').textContent).toBe(before);
            expect(onRecap).toHaveBeenCalledTimes(1);
            expect(phases('choice_decided')).toEqual([['recap_poster', { phase: 'choice_decided', outcome: 'not_stored', member_id: '58' }]]);
        });

        it('a newer press while the timeout\'s refetch is awaited wins: that refetch\'s answer is dropped', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
            const recap = recapCase('full_final');
            const [, , third] = recap.poster!.sentences as RecapSentence[];
            const firstGet = deferred();
            let firstAnswered = false;
            let puts = 0;
            let gets = 0;
            server.use(
                http.put('/api/memories/:service/recap/:year/choice', () => {
                    puts += 1;
                    return puts === 1 ? new Promise<Response>(() => {}) : new HttpResponse(null, { status: 204 });
                }),
                http.get('/api/memories/:service/recap/:year', async () => {
                    gets += 1;
                    if (gets === 1) {
                        await firstGet.promise;
                        firstAnswered = true;
                        // Not stored: had it been taken, the screen would revert and say so.
                        return HttpResponse.json(recap);
                    }
                    return HttpResponse.json(withChosenSentence(recap, third));
                }),
            );
            const onRecap = vi.fn();
            renderPage({ recap, onRecap });
            await user.click(screen.getByRole('button', { name: '別のひとこと' }));
            await tick(CHOICE_DEBOUNCE_MS);
            await tick(MEMORIES_TIMEOUT_MS);
            await waitFor(() => expect(gets).toBe(1));
            await user.click(screen.getByRole('button', { name: '別のひとこと' }));
            const newer = preview().getByTestId('poster-text').textContent;
            firstGet.release();
            await waitFor(() => expect(firstAnswered).toBe(true));
            await tick(0);
            expect(onRecap).not.toHaveBeenCalled();
            expect(screen.queryByRole('alert')).toBeNull();
            expect(preview().getByTestId('poster-text').textContent).toBe(newer);
            await tick(CHOICE_DEBOUNCE_MS);
            await waitFor(() => expect(onRecap).toHaveBeenCalledTimes(1));
            expect(onRecap.mock.calls[0][0]).toEqual(withChosenSentence(recap, third));
            expect(screen.queryByRole('alert')).toBeNull();
            expect(phases('choice_failed')).toEqual([['recap_poster', { phase: 'choice_failed', error_code: 'timeout', member_id: '58' }]]);
        });

        /** Reset on a recap with a choice, its DELETE hanging past the timeout; the refetch answers `answer`. */
        async function resetTimedOut(answer: RecapPayload) {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
            server.use(
                http.delete('/api/memories/:service/recap/:year/choice', () => new Promise<Response>(() => {})),
                http.get('/api/memories/:service/recap/:year', () => HttpResponse.json(answer)),
            );
            const onRecap = vi.fn();
            renderPage({ recap: recapCase('full_chosen'), onRecap });
            await user.click(screen.getByRole('button', { name: '元の選択に戻す' }));
            await tick(CHOICE_DEBOUNCE_MS);
            await tick(MEMORIES_TIMEOUT_MS);
            await waitFor(() => expect(onRecap).toHaveBeenCalledTimes(1));
            expect(phases('choice_failed')).toEqual([['recap_poster', { phase: 'choice_failed', error_code: 'timeout', member_id: '58' }]]);
        }

        it('a timed-out Reset is carried by a payload with no choice: no error, Reset goes away', async () => {
            await resetTimedOut(recapCase('full_final'));
            expect(screen.queryByRole('alert')).toBeNull();
            expect(screen.queryByRole('button', { name: '元の選択に戻す' })).toBeNull();
        });

        it('a timed-out Reset is not carried by a payload that still holds a choice: reverted with the line', async () => {
            await resetTimedOut(recapCase('full_chosen'));
            expect(await screen.findByRole('alert')).toHaveTextContent('選択を保存できませんでした');
            expect(screen.getByRole('button', { name: '元の選択に戻す' })).toBeInTheDocument();
        });

        it('the refetch fails too: the screen reverts and says the choice could not be confirmed', async () => {
            const { before } = await timedOut(() => HttpResponse.json({ detail: 'x' }, { status: 500 }));
            const alert = await screen.findByRole('alert');
            expect(alert).toHaveTextContent('選択を保存できたか確認できませんでした。もう一度お試しください');
            expect(alert).not.toHaveTextContent('選択を保存できませんでした');
            expect(preview().getByTestId('poster-text').textContent).toBe(before);
            expect(phases('choice_decided')).toEqual([['recap_poster', { phase: 'choice_decided', outcome: 'unknown', member_id: '58' }]]);
        });

        it('Save leaves the unconfirmed line on screen', async () => {
            await timedOut(() => HttpResponse.json({ detail: 'x' }, { status: 500 }));
            await screen.findByRole('alert');
            fireEvent.click(screen.getByRole('button', { name: '画像を保存' }));
            await waitFor(() => expect(savePng).toHaveBeenCalled());
            expect(screen.getByRole('alert')).toHaveTextContent('選択を保存できたか確認できませんでした');
        });

        it('the unconfirmed line goes at the next press', async () => {
            await timedOut(() => HttpResponse.json({ detail: 'x' }, { status: 500 }));
            await screen.findByRole('alert');
            fireEvent.click(screen.getByRole('button', { name: '別のひとこと' }));
            await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
        });

        it('an unconfirmed write may have been stored: Watch again reloads the payload', async () => {
            const onWatchAgain = vi.fn();
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
            server.use(
                http.put('/api/memories/:service/recap/:year/choice', () => new Promise<Response>(() => {})),
                http.get('/api/memories/:service/recap/:year', () => HttpResponse.json({ detail: 'x' }, { status: 500 })),
            );
            renderPage({ onWatchAgain });
            await user.click(screen.getByRole('button', { name: '別のひとこと' }));
            await tick(CHOICE_DEBOUNCE_MS);
            await tick(MEMORIES_TIMEOUT_MS);
            await screen.findByRole('alert');
            await user.click(screen.getByRole('button', { name: 'もう一度見る' }));
            await waitFor(() => expect(onWatchAgain).toHaveBeenCalledTimes(1));
            expect(onWatchAgain).toHaveBeenCalledWith(true);
            expect(phases('flush')).toEqual([['recap_poster', { phase: 'flush', outcome: 'stored', member_id: '58' }]]);
        });
    });

    describe('under React StrictMode (the dev server mounts, unmounts and mounts again)', () => {
        it('a failed write still reverts, says so and releases Watch again', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
            server.use(http.put('/api/memories/:service/recap/:year/choice', () => HttpResponse.json({ detail: 'store_unavailable' }, { status: 503 })));
            const onWatchAgain = vi.fn();
            render(<React.StrictMode><Harness initial={recapCase('full_final')} onWatchAgain={onWatchAgain} /></React.StrictMode>);
            const before = preview().getByTestId('poster-text').textContent;
            await user.click(screen.getByRole('button', { name: '別のひとこと' }));
            expect(preview().getByTestId('poster-text').textContent).not.toBe(before);
            await user.click(screen.getByRole('button', { name: 'もう一度見る' }));
            expect(await screen.findByRole('alert')).toHaveTextContent('選択を保存できませんでした');
            expect(preview().getByTestId('poster-text').textContent).toBe(before);
            await waitFor(() => expect(screen.getByRole('button', { name: 'もう一度見る' })).not.toHaveAttribute('aria-busy'));
            expect(screen.getByRole('button', { name: '別のひとこと' })).not.toHaveAttribute('aria-disabled');
            expect(onWatchAgain).not.toHaveBeenCalled();
            expect(phases('flush')).toEqual([['recap_poster', { phase: 'flush', outcome: 'failed', member_id: '58' }]]);
            expect(phases('choice_failed')).toEqual([['recap_poster', { phase: 'choice_failed', error_code: 'store_unavailable', member_id: '58' }]]);
            // One open, and no close from StrictMode's simulated unmount.
            expect(phases('open')).toHaveLength(1);
            expect(phases('close')).toEqual([]);
        });
    });

    describe('the latest press wins over an answer still on its way', () => {
        it('a PUT that answers after a newer press is not refetched, and only the newer payload reaches onRecap', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
            const recap = recapCase('full_final');
            const [, second, third] = recap.poster!.sentences as RecapSentence[];
            const firstPut = deferred();
            let firstAnswered = false;
            const puts: string[] = [];
            const gets: number[] = [];
            server.use(
                http.put('/api/memories/:service/recap/:year/choice', async ({ request }) => {
                    const body = await request.json() as { sentence: { text: string } };
                    puts.push(body.sentence.text);
                    if (puts.length === 1) {
                        await firstPut.promise;
                        firstAnswered = true;
                    }
                    return new HttpResponse(null, { status: 204 });
                }),
                http.get('/api/memories/:service/recap/:year', () => { gets.push(Date.now()); return HttpResponse.json(withChosenSentence(recap, third)); }),
            );
            const onRecap = vi.fn();
            renderPage({ recap, onRecap });
            await user.click(screen.getByRole('button', { name: '別のひとこと' }));
            await tick(CHOICE_DEBOUNCE_MS);
            await waitFor(() => expect(puts).toEqual([second.text]));
            // A newer press while the first PUT is in flight; the first answers before the newer one is sent.
            await user.click(screen.getByRole('button', { name: '別のひとこと' }));
            firstPut.release();
            // The first PUT's answer was delivered before anything is said not to follow it.
            await waitFor(() => expect(firstAnswered).toBe(true));
            await tick(0);
            expect(gets).toEqual([]);
            expect(onRecap).not.toHaveBeenCalled();
            await tick(CHOICE_DEBOUNCE_MS);
            await waitFor(() => expect(onRecap).toHaveBeenCalledTimes(1));
            expect(puts).toEqual([second.text, third.text]);
            expect(gets).toHaveLength(1);
        });

        it('a refetch that answers after a newer press never reaches onRecap or the screen', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
            const recap = recapCase('full_final');
            const [, second] = recap.poster!.sentences as RecapSentence[];
            const firstGet = deferred();
            let firstAnswered = false;
            let gets = 0;
            server.use(
                http.put('/api/memories/:service/recap/:year/choice', () => new HttpResponse(null, { status: 204 })),
                http.get('/api/memories/:service/recap/:year', async () => {
                    gets += 1;
                    if (gets === 1) {
                        await firstGet.promise;
                        firstAnswered = true;
                    }
                    return HttpResponse.json(withChosenSentence(recap, second));
                }),
            );
            const onRecap = vi.fn();
            renderPage({ recap, onRecap });
            await user.click(screen.getByRole('button', { name: '別のひとこと' }));
            await tick(CHOICE_DEBOUNCE_MS);
            await waitFor(() => expect(gets).toBe(1));
            await user.click(screen.getByRole('button', { name: '別のひとこと' }));
            const newer = preview().getByTestId('poster-text').textContent;
            firstGet.release();
            await waitFor(() => expect(firstAnswered).toBe(true));
            await tick(0);
            expect(onRecap).not.toHaveBeenCalled();
            expect(preview().getByTestId('poster-text').textContent).toBe(newer);
            // Flush the newer press so nothing is left pending.
            await tick(CHOICE_DEBOUNCE_MS);
            await waitFor(() => expect(onRecap).toHaveBeenCalledTimes(1));
        });

        it('a PUT that fails after a newer press neither reverts nor says so', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
            const recap = recapCase('full_final');
            const firstPut = deferred();
            let firstAnswered = false;
            let puts = 0;
            server.use(
                http.put('/api/memories/:service/recap/:year/choice', async () => {
                    puts += 1;
                    if (puts === 1) {
                        await firstPut.promise;
                        firstAnswered = true;
                        return HttpResponse.json({ detail: 'store_unavailable' }, { status: 503 });
                    }
                    return new HttpResponse(null, { status: 204 });
                }),
                http.get('/api/memories/:service/recap/:year', () => HttpResponse.json(recap)),
            );
            renderPage({ recap });
            await user.click(screen.getByRole('button', { name: '別のひとこと' }));
            await tick(CHOICE_DEBOUNCE_MS);
            await waitFor(() => expect(puts).toBe(1));
            await user.click(screen.getByRole('button', { name: '別のひとこと' }));
            const newer = preview().getByTestId('poster-text').textContent;
            firstPut.release();
            await waitFor(() => expect(firstAnswered).toBe(true));
            await tick(0);
            expect(screen.queryByRole('alert')).toBeNull();
            expect(phases('choice_failed')).toEqual([]);
            expect(preview().getByTestId('poster-text').textContent).toBe(newer);
            await tick(CHOICE_DEBOUNCE_MS);
            await waitFor(() => expect(puts).toBe(2));
        });
    });

    it('Reset sends DELETE and is shown only with a choice', async () => {
        const deletes: string[] = [];
        server.use(
            http.delete('/api/memories/:service/recap/:year/choice', ({ request }) => {
                deletes.push(new URL(request.url).searchParams.get('member') ?? '');
                return new HttpResponse(null, { status: 204 });
            }),
            http.get('/api/memories/:service/recap/:year', () => HttpResponse.json(recapCase('full_final'))),
        );
        const { unmount } = renderPage();
        expect(screen.queryByRole('button', { name: '元の選択に戻す' })).toBeNull();
        unmount();
        const onRecap = vi.fn();
        renderPage({ recap: recapCase('full_chosen'), onRecap });
        await userEvent.click(screen.getByRole('button', { name: '元の選択に戻す' }));
        expect(phases('reset')).toHaveLength(1);
        await waitFor(() => expect(onRecap).toHaveBeenCalledTimes(1));
        expect(deletes).toEqual([PATH]);
        // The refetched payload holds no choice: Reset goes away.
        expect(screen.queryByRole('button', { name: '元の選択に戻す' })).toBeNull();
    });

    it('opens in Paper when the opening photo would cover her face', () => {
        const recap = recapCase('full_final');
        const fill = { x: 0, y: 0, w: 1, h: 1 };
        recap.poster!.photos = recap.poster!.photos.map((p) => ({ ...p, w: 40, h: 30, face: fill }));
        renderPage({ recap });
        expect(screen.getByRole('button', { name: '余白', pressed: true })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '全面', pressed: false })).toBeInTheDocument();
        expect(preview().getByTestId('poster-view')).toHaveAttribute('data-layout', 'paper');
        expect(phases('layout')).toContainEqual(['recap_poster', expect.objectContaining({ reason: 'paper' })]);
    });

    it('recommends Paper on a full-bleed photo that covers her face, and switches to it', async () => {
        const recap = recapCase('full_final');
        const fill = { x: 0, y: 0, w: 1, h: 1 };
        recap.poster!.photos = recap.poster!.photos.map((p) => ({ ...p, w: 40, h: 30, face: fill }));
        renderPage({ recap });
        await userEvent.click(screen.getByRole('button', { name: '全面' }));
        expect(screen.getByText('この写真は全面だと顔に文字がかかります。余白レイアウトがおすすめです')).toBeInTheDocument();
        expect(phases('layout')).toContainEqual(['recap_poster', expect.objectContaining({ reason: 'covers_face' })]);
        await userEvent.click(screen.getByRole('button', { name: '余白レイアウトにする' }));
        expect(screen.getByRole('button', { name: '余白', pressed: true })).toBeInTheDocument();
    });

    it('the layout switch and the toggles have names and pressed / checked states', async () => {
        renderPage();
        expect(screen.getByRole('group', { name: 'レイアウト' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '全面', pressed: true })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '余白', pressed: false })).toBeInTheDocument();
        expect(screen.getByRole('switch', { name: 'ソフトフォーカス', checked: false })).toBeInTheDocument();
        expect(screen.getByRole('switch', { name: 'ニックネームを表示', checked: true })).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: '余白' }));
        expect(screen.getByRole('button', { name: '余白', pressed: true })).toBeInTheDocument();
        expect(preview().getByTestId('poster-view')).toHaveAttribute('data-layout', 'paper');
    });

    it('clicking a switch row\'s text toggles its switch', async () => {
        renderPage();
        await userEvent.click(screen.getByText('ソフトフォーカス'));
        expect(screen.getByRole('switch', { name: 'ソフトフォーカス', checked: true })).toBeInTheDocument();
        await userEvent.click(screen.getByText('ニックネームを表示'));
        expect(screen.getByRole('switch', { name: 'ニックネームを表示', checked: false })).toBeInTheDocument();
    });

    it('Save leaves a standing choice failure on screen', async () => {
        server.use(http.put('/api/memories/:service/recap/:year/choice', () => HttpResponse.json({ detail: 'store_unavailable' }, { status: 503 })));
        renderPage();
        await userEvent.click(screen.getByRole('button', { name: '別のひとこと' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('選択を保存できませんでした');
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        await waitFor(() => expect(savePng).toHaveBeenCalled());
        expect(screen.getByRole('alert')).toHaveTextContent('選択を保存できませんでした');
    });

    it('a failed save does not replace a standing choice failure (with no such line, its own line shows)', async () => {
        server.use(http.put('/api/memories/:service/recap/:year/choice', () => HttpResponse.json({ detail: 'store_unavailable' }, { status: 503 })));
        vi.mocked(renderToCanvas).mockRejectedValueOnce(new Error('boom'));
        renderPage();
        await userEvent.click(screen.getByRole('button', { name: '別のひとこと' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('選択を保存できませんでした');
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        await waitFor(() => expect(phases('save_failed')).toHaveLength(1));
        expect(screen.getByRole('alert')).toHaveTextContent('選択を保存できませんでした');
        expect(screen.getByRole('alert')).not.toHaveTextContent('画像を作れませんでした');
        // "a failed render keeps the page and shows one line" below: the save's line when none stands.
    });

    describe('a choice that changes while the image is captured', () => {
        const r = recapCase('full_final');
        const photos = r.poster!.photos;
        const props = { service: SERVICE, memberPath: PATH, nickname: 'ゆき', surface: 'end' as const, onWatchAgain: () => {}, onBack: () => {}, onRecap: () => {} };
        const last = <T,>(list: readonly T[]): T => list[list.length - 1];
        /** The next capture waits until the test lets it end. */
        const heldCapture = () => {
            let release!: () => void;
            vi.mocked(renderToCanvas).mockImplementationOnce(() => new Promise((resolve) => {
                release = () => resolve({ canvas: document.createElement('canvas'), fontFallbacks: [], fontTruncation: null });
            }));
            return () => release();
        };

        it('is captured once more, and the save exports what the page shows when it ends', async () => {
            const first = heldCapture();
            const view = render(<PosterPage {...props} recap={r} />);
            fireEvent.click(screen.getByRole('button', { name: '画像を保存' }));
            // The payload moves on during the capture (a write adopted elsewhere): another photo is shown.
            view.rerender(<PosterPage {...props} recap={withChosenPhoto(r, photos[1], 'ready')} />);
            await act(async () => { first(); });
            await waitFor(() => expect(savePng).toHaveBeenCalledOnce());
            expect(renderToCanvas).toHaveBeenCalledTimes(2);
            expect(phases('save_recapture')).toEqual([['recap_poster', { phase: 'save_recapture', member_id: '58' }]]);
            expect(last(phases('save'))[1]).toMatchObject({ outcome: 'handed_off' });
        });

        it('changed again during the second capture, the save ends with the line that says the poster changed, and exports nothing', async () => {
            const first = heldCapture();
            const second = heldCapture();
            const view = render(<PosterPage {...props} recap={r} />);
            fireEvent.click(screen.getByRole('button', { name: '画像を保存' }));
            view.rerender(<PosterPage {...props} recap={withChosenPhoto(r, photos[1], 'ready')} />);
            await act(async () => { first(); });
            await waitFor(() => expect(renderToCanvas).toHaveBeenCalledTimes(2));
            view.rerender(<PosterPage {...props} recap={withChosenPhoto(r, photos[2], 'ready')} />);
            await act(async () => { second(); });
            // The cause is named: the poster changed while it was made (never "could not be made").
            const line = await screen.findByTestId('poster-error');
            expect(line).toHaveTextContent(i18n.t('recap.poster.saveFailedChanged'));
            expect(line).not.toHaveTextContent(i18n.t('recap.poster.saveFailedRender'));
            expect(savePng).not.toHaveBeenCalled();
            expect(renderToCanvas).toHaveBeenCalledTimes(2);
            expect(phases('save_recapture')).toHaveLength(1);
            expect(last(phases('save_failed'))[1]).toMatchObject({ reason: 'choice_changed' });
        });

        it('changed to a photo that is not drawn, the second capture is refused as the first would be: the photo line, its code', async () => {
            const first = heldCapture();
            const view = render(<PosterPage {...props} recap={r} />);
            fireEvent.click(screen.getByRole('button', { name: '画像を保存' }));
            view.rerender(<PosterPage {...props} recap={withChosenPhoto(r, { ...photos[1], media_url: '' }, 'ready')} />);
            await act(async () => { first(); });
            expect(await screen.findByTestId('poster-error')).toHaveTextContent(i18n.t('recap.poster.saveFailedPhoto'));
            expect(renderToCanvas).toHaveBeenCalledOnce();
            expect(savePng).not.toHaveBeenCalled();
            expect(phases('save_recapture')).toEqual([]);
            expect(last(phases('save_failed'))[1]).toMatchObject({ reason: 'photo_unreadable' });
        });

        it('unchanged, it is captured once', async () => {
            renderPage({ recap: r });
            await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
            await waitFor(() => expect(savePng).toHaveBeenCalledOnce());
            expect(renderToCanvas).toHaveBeenCalledOnce();
            expect(phases('save_recapture')).toEqual([]);
        });
    });

    it('saves the export copy at 1080 wide with the member file name and logs the outcome', async () => {
        renderPage();
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        await waitFor(() => expect(savePng).toHaveBeenCalled());
        expect(renderToCanvas).toHaveBeenCalledWith(screen.getByTestId('poster-export').firstElementChild, { width: 1080, requireImages: true });
        expect(savePng).toHaveBeenCalledWith(expect.any(Blob), 'SakaDesk 2026 空野 ひかり.png', undefined, expect.any(AbortSignal));
        // The variant saved, as booleans.
        await waitFor(() => expect(phases('save')).toEqual([
            ['recap_poster', { phase: 'save', outcome: 'handed_off', style: 'sentence', soft: false, nickname_shown: true, member_id: '58' }],
        ]));
        expect(JSON.stringify(posterLogs())).not.toContain('空野'); // never a name or a file name
    });

    it('says the image is ready once it is handed to the save window, and not when it failed', async () => {
        vi.mocked(savePng).mockRejectedValueOnce(new SaveError('export_rejected'));
        renderPage();
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        await screen.findByTestId('poster-error');
        expect(screen.queryByText(i18n.t('recap.poster.saveOpened'))).toBeNull();
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        expect(await screen.findByText(i18n.t('recap.poster.saveOpened'))).toBeInTheDocument();
        expect(screen.queryByTestId('poster-error')).toBeNull();
    });

    it('a failed render keeps the page and shows one line; a font fallback is only logged', async () => {
        vi.mocked(renderToCanvas).mockRejectedValueOnce(new Error('boom'));
        renderPage();
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        expect(await screen.findByTestId('poster-error')).toHaveTextContent('画像を作れませんでした。もう一度お試しください');
        expect(screen.getByRole('heading', { name: '一年のポスター' })).toBeInTheDocument();
        expect(phases('save_failed')).toEqual([
            ['recap_poster', { phase: 'save_failed', reason: 'render_failed', style: 'sentence', soft: false, nickname_shown: true, member_id: '58' }],
        ]);
        expect(savePng).not.toHaveBeenCalled();

        vi.mocked(renderToCanvas).mockResolvedValueOnce({
            canvas: document.createElement('canvas'), fontFallbacks: ['font_truncated'], fontTruncation: { needed: 70, truncated: 6 },
        });
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        await waitFor(() => expect(phases('save')).toHaveLength(1));
        expect(phases('font_fallback')).toEqual([['recap_poster', { phase: 'font_fallback', fallback: 'font_truncated', count: 70, dropped: 6, member_id: '58' }]]);
        expect(screen.queryByTestId('poster-error')).toBeNull();
    });

    it('a failed encode says the image could not be made; a failed write says it could not be saved', async () => {
        vi.mocked(canvasToPng).mockRejectedValueOnce(new Error('encode'));
        renderPage();
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        expect(await screen.findByTestId('poster-error')).toHaveTextContent('画像を作れませんでした');
        expect(phases('save_failed')).toContainEqual(['recap_poster', expect.objectContaining({ reason: 'encode_failed' })]);

        vi.mocked(savePng).mockRejectedValueOnce(new SaveError('export_too_large'));
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        await waitFor(() => expect(screen.getByTestId('poster-error')).toHaveTextContent('画像を保存できませんでした'));
        expect(phases('save_failed')).toContainEqual([
            'recap_poster', { phase: 'save_failed', reason: 'write_failed', error_code: 'export_too_large', style: 'sentence', soft: false, nickname_shown: true, member_id: '58' },
        ]);
        expect(phases('save_failed')).toHaveLength(2);
    });

    it('the export copy is outside any transformed ancestor and aria-hidden', () => {
        renderPage();
        const exp = screen.getByTestId('poster-export');
        expect(exp.parentElement).toBe(document.body);
        expect(exp).toHaveAttribute('aria-hidden', 'true');
        // It carries the group's variables, and the scaled preview is the figure's.
        expect(exp.getAttribute('style')).toContain('--');
        expect(within(exp).getByTestId('poster-view')).toBeInTheDocument();
        expect(preview().getByTestId('poster-view')).not.toBe(within(exp).getByTestId('poster-view'));
    });

    it('the original-photo line shows with Soft focus off and on, and there is no Share version', async () => {
        renderPage();
        expect(screen.getByTestId('poster-original-notice')).toHaveTextContent('この画像には元の写真が含まれています');
        await userEvent.click(screen.getByRole('switch', { name: 'ソフトフォーカス' }));
        expect(screen.getByTestId('poster-original-notice')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: '共有用' })).toBeNull();
        expect(screen.queryByText(/共有するときに/)).toBeNull();
    });

    it('holds Save while the soft copy is being made, and lets it go once ready', () => {
        softOn = () => ({ status: 'pending', urlOf: () => null, failed: [] });
        const { rerender } = renderPage({ recap: recapCase('full_final') });
        act(() => { screen.getByRole('switch', { name: 'ソフトフォーカス' }).click(); });
        const save = () => screen.getByRole('button', { name: '画像を保存' });
        expect(save()).toHaveAttribute('aria-disabled', 'true');
        expect(save()).toHaveAccessibleDescription('写真をやわらかくしています…');
        const held = screen.getByTestId('poster-save-held');
        expect(held).toHaveTextContent('写真をやわらかくしています…');
        expect(held).toHaveAttribute('role', 'status');
        expect(held).toHaveAttribute('aria-live', 'polite');
        // the original is drawn meanwhile
        expect(previewSrc()).toBe(recapCase('full_final').poster!.photos[0].media_url);
        softOn = () => ({ status: 'ready', urlOf: () => SOFT, failed: [] });
        rerender(<Harness initial={recapCase('full_final')} />);
        expect(save()).not.toHaveAttribute('aria-disabled');
        expect(screen.getByTestId('poster-save-held')).toBe(held);
        expect(held).toHaveTextContent('');
        expect(previewSrc()).toBe(SOFT);
    });

    it('a photo that cannot be softened is drawn and saved as it is, with a line and one soft_failed', async () => {
        const original = recapCase('full_final').poster!.photos[0].media_url;
        softOn = (requests) => ({ status: 'failed', urlOf: () => null, failed: requests.map((r) => r.src) });
        renderPage();
        await userEvent.click(screen.getByRole('switch', { name: 'ソフトフォーカス' }));
        expect(screen.getByTestId('poster-soft-unavailable')).toHaveTextContent('この写真はやわらかくできないため、そのまま表示しています');
        expect(screen.getByTestId('poster-soft-unavailable')).toHaveAttribute('role', 'status');
        expect(previewSrc()).toBe(original);
        await userEvent.click(screen.getByRole('switch', { name: 'ニックネームを表示' }));
        expect(phases('soft_failed')).toEqual([['recap_poster', { phase: 'soft_failed', member_id: '58' }]]);
        // Re-renders with the same failure add no line.
        await userEvent.click(screen.getByRole('button', { name: '余白' }));
        expect(phases('soft_failed')).toHaveLength(1);
        const save = screen.getByRole('button', { name: '画像を保存' });
        expect(save).not.toHaveAttribute('aria-disabled');
        await userEvent.click(save);
        await waitFor(() => expect(savePng).toHaveBeenCalled());
        // the PNG holds the original photo, so the save line says it is not softened
        expect(phases('save')[0][1]).toMatchObject({ outcome: 'handed_off', soft: false, nickname_shown: false });
    });

    it('hands both copies the same soft photo, made for the box the layout draws', async () => {
        renderPage();
        await userEvent.click(screen.getByRole('switch', { name: 'ソフトフォーカス' }));
        expect(screen.getAllByTestId('poster-photo').map((img) => img.getAttribute('src'))).toEqual([SOFT, SOFT]);
        const calls = vi.mocked(useSoftFocus).mock.calls;
        expect(calls[calls.length - 1][0]).toEqual([{ src: recapCase('full_final').poster!.photos[0].media_url, box: { w: 448, h: 560 } }]);
        await userEvent.click(screen.getByRole('button', { name: '余白' }));
        const after = vi.mocked(useSoftFocus).mock.calls;
        const paper = after[after.length - 1][0][0].box;
        expect(paper.w).toBeLessThan(448);
    });

    it('Watch again and Back to the list log close and call their handlers', async () => {
        const onWatchAgain = vi.fn();
        const first = renderPage({ onWatchAgain });
        await userEvent.click(screen.getByRole('button', { name: 'もう一度見る' }));
        // Nothing was pressed: the payload is current, so no reload.
        await waitFor(() => expect(onWatchAgain).toHaveBeenCalledWith(false));
        expect(phases('flush')).toEqual([['recap_poster', { phase: 'flush', outcome: 'clean', member_id: '58' }]]);
        expect(phases('close')).toHaveLength(1);
        first.unmount();
        const onBack = vi.fn();
        renderPage({ onBack });
        await userEvent.click(screen.getByRole('button', { name: '一覧に戻る' }));
        expect(onBack).toHaveBeenCalledTimes(1);
        expect(phases('close')).toHaveLength(2);
    });

    it('a press made just before leaving is still sent, and nothing is refetched after unmount', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
        const puts: unknown[] = [];
        const gets: string[] = [];
        server.use(
            http.put('/api/memories/:service/recap/:year/choice', async ({ request }) => { puts.push(await request.json()); return new HttpResponse(null, { status: 204 }); }),
            http.get('/api/memories/:service/recap/:year', ({ request }) => { gets.push(request.url); return HttpResponse.json(recapCase('full_final')); }),
        );
        const { unmount } = renderPage();
        await user.click(screen.getByRole('button', { name: '別のひとこと' }));
        unmount();
        await waitFor(() => expect(puts).toHaveLength(1));
        await tick(CHOICE_DEBOUNCE_MS + 100);
        expect(gets).toEqual([]);
        expect(phases('choice_failed')).toEqual([]);
    });

    it('a write sent on unmount that fails is logged with its code', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
        server.use(http.put('/api/memories/:service/recap/:year/choice', () => HttpResponse.json({ detail: 'store_unavailable' }, { status: 503 })));
        const { unmount } = renderPage();
        await user.click(screen.getByRole('button', { name: '別のひとこと' }));
        unmount();
        await waitFor(() => expect(phases('choice_failed')).toHaveLength(1));
        expect(phases('choice_failed')).toEqual([['recap_poster', { phase: 'choice_failed', error_code: 'store_unavailable', member_id: '58' }]]);
    });

    it('unmount with a PUT in flight: the write finishes, no GET follows, onRecap is never called', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
        const put = deferred();
        let putDone = false;
        const gets: string[] = [];
        server.use(
            http.put('/api/memories/:service/recap/:year/choice', async () => {
                await put.promise;
                putDone = true;
                return new HttpResponse(null, { status: 204 });
            }),
            http.get('/api/memories/:service/recap/:year', ({ request }) => { gets.push(request.url); return HttpResponse.json(recapCase('full_final')); }),
        );
        const onRecap = vi.fn();
        const { unmount } = renderPage({ onRecap });
        await user.click(screen.getByRole('button', { name: '別のひとこと' }));
        await tick(CHOICE_DEBOUNCE_MS);
        unmount();
        put.release();
        await waitFor(() => expect(putDone).toBe(true));
        await tick(CHOICE_DEBOUNCE_MS + AWAIT_RETRY_MS);
        expect(gets).toEqual([]);
        expect(onRecap).not.toHaveBeenCalled();
        expect(phases('choice_failed')).toEqual([]);
    });

    describe('a picked photo awaiting its face', () => {
        const recap = recapCase('full_final');
        const picked = recap.poster!.photos[3];
        const old = recap.poster!.photos[0];
        const face = { x: 0.1, y: 0.2, w: 0.2, h: 0.3 };

        function serveAnswers(answers: RecapPayload[]) {
            const gets: number[] = [];
            servePicker(recap);
            server.use(
                http.put('/api/memories/:service/recap/:year/choice', () => new HttpResponse(null, { status: 204 })),
                http.get('/api/memories/:service/recap/:year', () => {
                    gets.push(Date.now());
                    return HttpResponse.json(answers[Math.min(gets.length - 1, answers.length - 1)]);
                }),
            );
            return gets;
        }

        /** Pick `picked` (the fourth photo) through the dialog and let the debounce run out. */
        async function pick() {
            await pickPhotoInDialog(3);
            await act(async () => { await vi.advanceTimersByTimeAsync(CHOICE_DEBOUNCE_MS); });
        }

        it('keeps the old photo while its face is pending, retries once, then shows it with its face', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const gets = serveAnswers([
                withChosenPhoto(recap, { ...picked, face: null }, 'partial'),
                withChosenPhoto(recap, { ...picked, face }, 'ready'),
            ]);
            renderPage({ recap });
            await pick();
            await waitFor(() => expect(gets).toHaveLength(1));
            expect(previewSrc()).toBe(old.media_url);
            expect(phases('pick')).toEqual([['recap_poster', expect.objectContaining({ reason: 'photo', member_id: '58' })]]);
            await act(async () => { await vi.advanceTimersByTimeAsync(200); });
            expect(preview().getByText('この写真を準備しています…')).toBeInTheDocument();
            // Save is held meanwhile, with the same reason (the line beside it stays quiet: the preview says it).
            expect(screen.getByRole('button', { name: '画像を保存' })).toHaveAccessibleDescription('この写真を準備しています…');
            expect(screen.getByTestId('poster-save-held')).toHaveTextContent('');
            await act(async () => { await vi.advanceTimersByTimeAsync(AWAIT_RETRY_MS); });
            await waitFor(() => expect(previewSrc()).toBe(picked.media_url));
            expect(gets).toHaveLength(2);
            expect(screen.queryByText('この写真を準備しています…')).toBeNull();
            expect(phases('photo_wait')).toEqual([['recap_poster', { phase: 'photo_wait', outcome: 'settled', count: 1, member_id: '58' }]]);
            expect(AWAIT_RETRY_MS).toBe(1500);
        });

        it('shows the photo as it is after the last retry, and asks no more', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const gets = serveAnswers([withChosenPhoto(recap, { ...picked, face: null }, 'partial')]);
            renderPage({ recap });
            await pick();
            await waitFor(() => expect(gets).toHaveLength(1));
            for (let i = 1; i <= AWAIT_RETRIES; i += 1) {
                expect(previewSrc()).toBe(old.media_url);
                await act(async () => { await vi.advanceTimersByTimeAsync(AWAIT_RETRY_MS); });
                await waitFor(() => expect(gets).toHaveLength(1 + i));
            }
            await waitFor(() => expect(previewSrc()).toBe(picked.media_url));
            await act(async () => { await vi.advanceTimersByTimeAsync(AWAIT_RETRY_MS * 3); });
            expect(gets).toHaveLength(1 + AWAIT_RETRIES);
            expect(phases('photo_wait')).toEqual([['recap_poster', { phase: 'photo_wait', outcome: 'gave_up', count: AWAIT_RETRIES, member_id: '58' }]]);
            expect(AWAIT_RETRIES).toBe(4);
        });

        it('shows a photo without a face at once when faces are unavailable, with no retry', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const gets = serveAnswers([withChosenPhoto(recap, { ...picked, face: null }, 'unavailable')]);
            renderPage({ recap });
            await pick();
            await waitFor(() => expect(previewSrc()).toBe(picked.media_url));
            await act(async () => { await vi.advanceTimersByTimeAsync(AWAIT_RETRY_MS * 3); });
            expect(gets).toHaveLength(1);
            expect(phases('photo_wait')).toEqual([['recap_poster', { phase: 'photo_wait', outcome: 'settled', count: 0, member_id: '58' }]]);
        });

        /** Pick `picked`, its first refetch answering it still analysed: the page waits (one retry pending). */
        async function waiting(answers: RecapPayload[], opts: PageOpts = {}) {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const gets = serveAnswers(answers);
            const view = renderPage({ recap, ...opts });
            await pick();
            await waitFor(() => expect(gets).toHaveLength(1));
            expect(phases('photo_wait')).toEqual([]);
            return { gets, ...view };
        }
        const stillAnalysing = () => withChosenPhoto(recap, { ...picked, face: null }, 'partial');
        const cancelled = (count: number) => [['recap_poster', { phase: 'photo_wait', outcome: 'cancelled', count, member_id: '58' }]];

        it('a wait superseded by a newer swap ends cancelled, once', async () => {
            const other = recap.poster!.photos[1];
            const { gets } = await waiting([stillAnalysing(), withChosenPhoto(recap, other, 'ready')]);
            await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole('button', { name: '別の写真' }));
            await tick(CHOICE_DEBOUNCE_MS);
            await waitFor(() => expect(gets).toHaveLength(2));
            await waitFor(() => expect(phases('photo_wait')).toEqual(cancelled(1)));
            await tick(AWAIT_RETRY_MS * 2);
            expect(phases('photo_wait')).toEqual(cancelled(1));
        });

        it('a wait replaced by a new pick ends cancelled; the new wait has its own line', async () => {
            const { unmount } = await waiting([stillAnalysing()]);
            await pickPhotoInDialog(5);
            expect(phases('photo_wait')).toEqual(cancelled(1));
            // The second wait ends too (its payload never carries it, or the page closes): one line of its own.
            await tick(CHOICE_DEBOUNCE_MS);
            unmount();
            expect(phases('photo_wait')).toEqual([...cancelled(1), ...cancelled(0)]);
        });

        it('Reset ends a wait cancelled', async () => {
            const { gets } = await waiting([stillAnalysing(), recap]);
            server.use(http.delete('/api/memories/:service/recap/:year/choice', () => new HttpResponse(null, { status: 204 })));
            // The picked photo is the payload's choice now, so Reset is offered.
            await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole('button', { name: '元の選択に戻す' }));
            expect(phases('photo_wait')).toEqual(cancelled(1));
            // The DELETE and its refetch run inside the test; nothing logs a second line.
            await tick(CHOICE_DEBOUNCE_MS);
            await waitFor(() => expect(gets).toHaveLength(2));
            expect(phases('photo_wait')).toEqual(cancelled(1));
        });

        it('a failed write ends a wait cancelled', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            servePicker(recap);
            server.use(http.put('/api/memories/:service/recap/:year/choice', () => HttpResponse.json({ detail: 'store_unavailable' }, { status: 503 })));
            renderPage({ recap });
            await pick();
            expect(await screen.findByRole('alert')).toHaveTextContent('選択を保存できませんでした');
            expect(phases('photo_wait')).toEqual(cancelled(0));
        });

        it('stored but its refetch failed: one soft alert line, Save held (never the old photo as the chosen one), a new pick clears it', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            servePicker(recap);
            let gets = 0;
            server.use(
                http.put('/api/memories/:service/recap/:year/choice', () => new HttpResponse(null, { status: 204 })),
                http.get('/api/memories/:service/recap/:year', () => {
                    gets += 1;
                    return gets === 1 ? HttpResponse.json({ detail: 'x' }, { status: 500 }) : HttpResponse.json(withChosenPhoto(recap, { ...picked, face }, 'ready'));
                }),
            );
            renderPage({ recap });
            await pick();
            const alert = await screen.findByRole('alert');
            expect(alert).toHaveTextContent('選んだ写真をまだ表示できないようです');
            expect(screen.getAllByRole('alert')).toHaveLength(1);
            // The old photo is still drawn: Save is held with that reason, and nothing is exported.
            expect(previewSrc()).toBe(old.media_url);
            const save = screen.getByRole('button', { name: '画像を保存' });
            expect(save).toHaveAttribute('aria-disabled', 'true');
            expect(save).toHaveAccessibleDescription('選んだ写真をまだ表示できないようです。もう一度選んでみてください');
            expect(screen.getByTestId('poster-save-held')).toHaveTextContent('');
            await user().click(save);
            expect(savePng).not.toHaveBeenCalled();
            expect(vi.mocked(clientLog)).toHaveBeenCalledWith('control_blocked', { kind: 'button', reason: 'held', target: 'poster_save' });
            expect(phases('photo_wait')).toEqual([['recap_poster', { phase: 'photo_wait', outcome: 'gave_up', count: 0, member_id: '58' }]]);
            expect(phases('photo_unshown')).toEqual([['recap_poster', { phase: 'photo_unshown', member_id: '58' }]]);
            // Picking it again: stored and shown, the line goes and Save is free.
            await pickPhotoInDialog(3);
            expect(screen.queryByTestId('poster-error')).toBeNull();
            await act(async () => { await vi.advanceTimersByTimeAsync(CHOICE_DEBOUNCE_MS); });
            await waitFor(() => expect(previewSrc()).toBe(picked.media_url));
            expect(screen.getByRole('button', { name: '画像を保存' })).not.toHaveAttribute('aria-disabled');
        });

        it('a photo that could not be shown holds Save only in a style that draws the chosen photo', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const every = { ...recap, poster: { ...recap.poster!, styles: ['sentence', 'title_page', 'year_map', 'twelve_months'] } } as RecapPayload;
            servePicker(every);
            server.use(
                http.put('/api/memories/:service/recap/:year/choice', () => new HttpResponse(null, { status: 204 })),
                http.get('/api/memories/:service/recap/:year', () => HttpResponse.json({ detail: 'x' }, { status: 500 })),
            );
            renderPage({ recap: every });
            await pick();
            expect(await screen.findByRole('alert')).toHaveTextContent('選んだ写真をまだ表示できないようです');
            const held = '選んだ写真をまだ表示できないようです。もう一度選んでみてください';
            const save = () => screen.getByRole('button', { name: '画像を保存' });
            expect(save()).toHaveAttribute('aria-disabled', 'true');
            expect(save()).toHaveAccessibleDescription(held);
            // The Year map draws no chosen photo and offers no Pick: Save is free there, and saves.
            await user().click(screen.getByRole('button', { name: '一年の地図' }));
            expect(save()).not.toHaveAttribute('aria-disabled');
            await user().click(save());
            await waitFor(() => expect(savePng).toHaveBeenCalled());
            // Twelve months draws her months, never the chosen photo, and offers no Pick: free.
            await user().click(screen.getByRole('button', { name: '十二か月' }));
            expect(save()).not.toHaveAttribute('aria-disabled');
            // The Title page draws the Sentence style's chosen photo and offers Pick: held, with its reason.
            await user().click(screen.getByRole('button', { name: '扉ページ' }));
            expect(save()).toHaveAttribute('aria-disabled', 'true');
            expect(save()).toHaveAccessibleDescription(held);
            // Back in Sentence the earlier photo is still drawn: held again, with its reason.
            await user().click(screen.getByRole('button', { name: 'ひとこと' }));
            expect(save()).toHaveAttribute('aria-disabled', 'true');
            expect(save()).toHaveAccessibleDescription(held);
        });

        it('says the chosen photo cannot be shown yet only in a style that draws it', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const every = { ...recap, poster: { ...recap.poster!, styles: ['sentence', 'title_page', 'year_map', 'twelve_months'] } } as RecapPayload;
            servePicker(every);
            server.use(
                http.put('/api/memories/:service/recap/:year/choice', () => new HttpResponse(null, { status: 204 })),
                http.get('/api/memories/:service/recap/:year', () => HttpResponse.json({ detail: 'x' }, { status: 500 })),
            );
            renderPage({ recap: every });
            await pick();
            const line = '選んだ写真をまだ表示できないようです';
            expect(await screen.findByRole('alert')).toHaveTextContent(line);
            // The Year map and Twelve months draw no chosen photo: no Pick, no line.
            await user().click(screen.getByRole('button', { name: '一年の地図' }));
            expect(screen.queryByTestId('poster-error')).toBeNull();
            await user().click(screen.getByRole('button', { name: '十二か月' }));
            expect(screen.queryByTestId('poster-error')).toBeNull();
            // The Title page draws the chosen photo: the line is back while it is still not shown.
            await user().click(screen.getByRole('button', { name: '扉ページ' }));
            expect(screen.getByTestId('poster-error')).toHaveTextContent(line);
            await user().click(screen.getByRole('button', { name: 'ひとこと' }));
            expect(screen.getByTestId('poster-error')).toHaveTextContent(line);
        });

        it('unmount ends a wait cancelled, once', async () => {
            const { unmount } = await waiting([stillAnalysing()]);
            unmount();
            expect(phases('photo_wait')).toEqual(cancelled(1));
            await tick(AWAIT_RETRY_MS * 2);
            expect(phases('photo_wait')).toEqual(cancelled(1));
        });

        it('asks nothing after unmount during a retry wait', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const gets = serveAnswers([withChosenPhoto(recap, { ...picked, face: null }, 'partial')]);
            const { unmount } = renderPage({ recap });
            await pick();
            await waitFor(() => expect(gets).toHaveLength(1));
            unmount();
            await act(async () => { await vi.advanceTimersByTimeAsync(AWAIT_RETRY_MS * 3); });
            expect(gets).toHaveLength(1);
        });

        it('a sentence chosen in the dialog closes it, shows at once, logs pick and sends one PUT', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const s: RecapSentence = { ...(recap.poster!.sentences[4] as RecapSentence) };
            const puts: unknown[] = [];
            servePicker(recap);
            server.use(
                http.put('/api/memories/:service/recap/:year/choice', async ({ request }) => { puts.push(await request.json()); return new HttpResponse(null, { status: 204 }); }),
                http.get('/api/memories/:service/recap/:year', () => HttpResponse.json(withChosenSentence(recap, s))),
            );
            const onRecap = vi.fn();
            renderPage({ recap, onRecap });
            await pickSentenceInDialog(4);
            expect(screen.queryByRole('dialog')).toBeNull();
            expect(preview().getByTestId('poster-text').textContent).toContain('ゆき');
            expect(screen.getByTestId('poster-status')).toHaveTextContent('ひとこと 5 / 8');
            expect(phases('pick')).toEqual([['recap_poster', expect.objectContaining({ reason: 'sentence' })]]);
            // The debounce runs out inside the test, and the stored pick stays on screen.
            await tick(CHOICE_DEBOUNCE_MS);
            await waitFor(() => expect(onRecap).toHaveBeenCalledTimes(1));
            expect(puts).toEqual([expect.objectContaining({ sentence: { member_path: s.member_path, message_id: s.message_id, text: s.text } })]);
            expect(screen.getByTestId('poster-status')).toHaveTextContent('ひとこと 5 / 8');
        });
    });

    describe('the "Pick…" dialog', () => {
        it('sits in the row of the two swaps and opens on its Photos tab', async () => {
            servePicker(recapCase('full_final'));
            renderPage();
            const pick = screen.getByRole('button', { name: '自分で選ぶ…' });
            expect(pick.parentElement).toBe(screen.getByRole('button', { name: '別の写真' }).parentElement);
            expect(pick.previousElementSibling).toBe(screen.getByRole('button', { name: '別の写真' }));
            await userEvent.click(pick);
            expect(within(pickDialog()).getByRole('tab', { name: '写真' })).toHaveAttribute('aria-selected', 'true');
            expect(await within(pickDialog()).findAllByRole('button', { name: /の写真/ })).toHaveLength(12);
        });

        it('Esc closes the dialog only, and focus goes back to "Pick…"', async () => {
            servePicker(recapCase('full_final'));
            const onBack = vi.fn();
            renderPage({ onBack });
            const pick = screen.getByRole('button', { name: '自分で選ぶ…' });
            await userEvent.click(pick);
            await within(pickDialog()).findAllByRole('button', { name: /の写真/ });
            await userEvent.keyboard('{Escape}');
            expect(screen.queryByRole('dialog')).toBeNull();
            expect(onBack).not.toHaveBeenCalled();
            expect(phases('close')).toEqual([]);
            await waitFor(() => expect(pick).toHaveFocus());
            // The next Esc is the page's again.
            await userEvent.keyboard('{Escape}');
            expect(onBack).toHaveBeenCalledTimes(1);
        });

        it('focus goes back to "Pick…" after a choice too', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const recap = recapCase('full_final');
            servePicker(recap);
            server.use(
                http.put('/api/memories/:service/recap/:year/choice', () => new HttpResponse(null, { status: 204 })),
                http.get('/api/memories/:service/recap/:year', () => HttpResponse.json(recap)),
            );
            renderPage({ recap });
            await pickSentenceInDialog(1);
            await waitFor(() => expect(screen.getByRole('button', { name: '自分で選ぶ…' })).toHaveFocus());
            await tick(CHOICE_DEBOUNCE_MS);
        });

        it('shows her sentences with the nickname the poster draws: the mask once the nickname is hidden', async () => {
            servePicker(recapCase('full_final'));
            renderPage();
            await userEvent.click(screen.getByRole('switch', { name: 'ニックネームを表示' }));
            await userEvent.click(screen.getByRole('button', { name: '自分で選ぶ…' }));
            await userEvent.click(within(pickDialog()).getByRole('tab', { name: 'ひとこと' }));
            const list = await within(pickDialog()).findByRole('list');
            expect(list.textContent).not.toContain('ゆき');
            expect(list.textContent).toContain('＊＊＊');
        });
    });
});

describe('PosterPage (R4 fix round)', () => {
    const SENTENCE = '別のひとこと';
    const RESET = '元の選択に戻す';

    describe('Watch again with a press the payload does not hold yet', () => {
        it('a press still waiting for its debounce is sent at once, the controls are held, then the payload is reloaded', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
            const put = deferred();
            const puts: unknown[] = [];
            server.use(
                http.put('/api/memories/:service/recap/:year/choice', async ({ request }) => {
                    puts.push(await request.json());
                    await put.promise;
                    return new HttpResponse(null, { status: 204 });
                }),
                http.get('/api/memories/:service/recap/:year', () => HttpResponse.json(recapCase('full_final'))),
            );
            const onWatchAgain = vi.fn();
            renderPage({ onWatchAgain });
            await user.click(screen.getByRole('button', { name: SENTENCE }));
            await user.click(screen.getByRole('button', { name: 'もう一度見る' }));
            // Sent now, without waiting out the debounce.
            await waitFor(() => expect(puts).toHaveLength(1));
            const watch = screen.getByRole('button', { name: 'もう一度見る' });
            expect(watch).toHaveAttribute('aria-busy', 'true');
            expect(screen.getByRole('button', { name: SENTENCE })).toHaveAccessibleDescription('選択を保存しています…');
            expect(screen.getByRole('switch', { name: 'ソフトフォーカス' })).toHaveAttribute('aria-disabled', 'true');
            expect(screen.getByTestId('poster-save-held')).toHaveTextContent('選択を保存しています…');
            expect(onWatchAgain).not.toHaveBeenCalled();
            put.release();
            await waitFor(() => expect(onWatchAgain).toHaveBeenCalledWith(true));
            expect(onWatchAgain).toHaveBeenCalledTimes(1);
            expect(phases('close')).toHaveLength(1);
        });

        it('a write in flight is waited for, then the payload is reloaded', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
            const put = deferred();
            let puts = 0;
            server.use(
                http.put('/api/memories/:service/recap/:year/choice', async () => {
                    puts += 1;
                    await put.promise;
                    return new HttpResponse(null, { status: 204 });
                }),
                http.get('/api/memories/:service/recap/:year', () => new Promise<Response>(() => {})),
            );
            const onWatchAgain = vi.fn();
            renderPage({ onWatchAgain });
            await user.click(screen.getByRole('button', { name: SENTENCE }));
            await tick(CHOICE_DEBOUNCE_MS);
            await waitFor(() => expect(puts).toBe(1));
            await user.click(screen.getByRole('button', { name: 'もう一度見る' }));
            await tick(100);
            expect(onWatchAgain).not.toHaveBeenCalled();
            put.release();
            await waitFor(() => expect(onWatchAgain).toHaveBeenCalledWith(true));
            expect(puts).toBe(1);
        });

        it('a failed write keeps the page with its error line, and nothing is replayed', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
            server.use(http.put('/api/memories/:service/recap/:year/choice', () => HttpResponse.json({ detail: 'store_unavailable' }, { status: 503 })));
            const onWatchAgain = vi.fn();
            renderPage({ onWatchAgain });
            const before = preview().getByTestId('poster-text').textContent;
            await user.click(screen.getByRole('button', { name: SENTENCE }));
            await user.click(screen.getByRole('button', { name: 'もう一度見る' }));
            expect(await screen.findByRole('alert')).toHaveTextContent('選択を保存できませんでした');
            expect(onWatchAgain).not.toHaveBeenCalled();
            expect(preview().getByTestId('poster-text').textContent).toBe(before);
            expect(screen.getByRole('button', { name: 'もう一度見る' })).not.toHaveAttribute('aria-busy');
            expect(screen.getByRole('button', { name: SENTENCE })).not.toHaveAttribute('aria-disabled');
            expect(phases('close')).toEqual([]);
        });

        it('a stored press the payload never showed is reloaded, also after a later press failed', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
            let puts = 0;
            let gets = 0;
            server.use(
                // The first write is stored; the second is refused.
                http.put('/api/memories/:service/recap/:year/choice', () => {
                    puts += 1;
                    return puts === 1 ? new HttpResponse(null, { status: 204 }) : HttpResponse.json({ detail: 'store_unavailable' }, { status: 503 });
                }),
                // The payload cannot be fetched after the stored write.
                http.get('/api/memories/:service/recap/:year', () => { gets += 1; return HttpResponse.json({ detail: 'x' }, { status: 500 }); }),
            );
            const onWatchAgain = vi.fn();
            const onRecap = vi.fn();
            renderPage({ onWatchAgain, onRecap });
            await user.click(screen.getByRole('button', { name: SENTENCE }));
            await tick(CHOICE_DEBOUNCE_MS);
            await waitFor(() => expect(gets).toBe(1));
            await tick(50);
            expect(onRecap).not.toHaveBeenCalled();
            await user.click(screen.getByRole('button', { name: SENTENCE }));
            await tick(CHOICE_DEBOUNCE_MS);
            expect(await screen.findByRole('alert')).toHaveTextContent('選択を保存できませんでした');
            expect(puts).toBe(2);
            // The store holds the first press; the payload on screen does not.
            await user.click(screen.getByRole('button', { name: 'もう一度見る' }));
            await waitFor(() => expect(onWatchAgain).toHaveBeenCalledTimes(1));
            expect(onWatchAgain).toHaveBeenCalledWith(true);
        });

        it('once the payload carries the press, Watch again replays without a reload', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
            const recap = recapCase('full_final');
            const pressed = recap.poster!.sentences[1] as RecapSentence;
            server.use(
                http.put('/api/memories/:service/recap/:year/choice', () => new HttpResponse(null, { status: 204 })),
                http.get('/api/memories/:service/recap/:year', () => HttpResponse.json(withChosenSentence(recap, pressed))),
            );
            const onWatchAgain = vi.fn();
            const onRecap = vi.fn();
            renderPage({ recap, onWatchAgain, onRecap });
            await user.click(screen.getByRole('button', { name: SENTENCE }));
            await tick(CHOICE_DEBOUNCE_MS);
            await waitFor(() => expect(onRecap).toHaveBeenCalledTimes(1));
            await user.click(screen.getByRole('button', { name: 'もう一度見る' }));
            await waitFor(() => expect(onWatchAgain).toHaveBeenCalledTimes(1));
            expect(onWatchAgain).toHaveBeenCalledWith(false);
        });
    });

    describe('failure breadcrumbs', () => {
        it('a write in flight at unmount that then fails is logged once', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
            const put = deferred();
            server.use(http.put('/api/memories/:service/recap/:year/choice', async () => {
                await put.promise;
                return HttpResponse.json({ detail: 'store_unavailable' }, { status: 503 });
            }));
            const { unmount } = renderPage();
            await user.click(screen.getByRole('button', { name: SENTENCE }));
            await tick(CHOICE_DEBOUNCE_MS);
            unmount();
            put.release();
            await waitFor(() => expect(phases('choice_failed')).toHaveLength(1));
            await tick(CHOICE_DEBOUNCE_MS);
            expect(phases('choice_failed')).toEqual([['recap_poster', { phase: 'choice_failed', error_code: 'store_unavailable', member_id: '58' }]]);
        });

        it('a photo that cannot be read at Save refuses the save: the photo line, a code, no PNG', async () => {
            vi.mocked(renderToCanvas).mockRejectedValueOnce(new ImageUnreadableError());
            renderPage();
            await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
            expect(await screen.findByTestId('poster-error')).toHaveTextContent('この写真はいま使えないようです。ほかの写真を選んでみてください');
            expect(phases('save_failed')).toEqual([
                ['recap_poster', { phase: 'save_failed', reason: 'photo_unreadable', style: 'sentence', soft: false, nickname_shown: true, member_id: '58' }],
            ]);
            expect(savePng).not.toHaveBeenCalled();
        });

        it('a poster with no photo drawn is never saved', async () => {
            const recap = recapCase('full_final');
            recap.poster!.photos = recap.poster!.photos.map((p) => ({ ...p, media_url: '' }));
            const slide = recap.slides.find((x) => x.key === 'sentence')!;
            (slide.data as { photo: RecapPhoto }).photo = { ...(slide.data as { photo: RecapPhoto }).photo, media_url: '' };
            renderPage({ recap });
            await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
            expect(await screen.findByTestId('poster-error')).toHaveTextContent('この写真はいま使えないようです。ほかの写真を選んでみてください');
            expect(phases('save_failed')).toEqual([
                ['recap_poster', expect.objectContaining({ phase: 'save_failed', reason: 'photo_unreadable' })],
            ]);
            expect(renderToCanvas).not.toHaveBeenCalled();
        });

        it('the photo line goes when another photo is shown; a failed render still says "try again"', async () => {
            vi.mocked(renderToCanvas).mockRejectedValueOnce(new ImageUnreadableError());
            server.use(http.put('/api/memories/:service/recap/:year/choice', () => new Promise<Response>(() => {})));
            renderPage();
            await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
            expect(await screen.findByTestId('poster-error')).toHaveTextContent('この写真はいま使えないようです');
            await userEvent.click(screen.getByRole('button', { name: '別の写真' }));
            expect(screen.queryByTestId('poster-error')).toBeNull();
            vi.mocked(renderToCanvas).mockRejectedValueOnce(new Error('render'));
            await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
            expect(await screen.findByTestId('poster-error')).toHaveTextContent('画像を作れませんでした。もう一度お試しください');
        });

        it('a broken photo on screen is logged once per photo, with a code', () => {
            renderPage();
            const [shown, copy] = screen.getAllByTestId('poster-photo');
            fireEvent.error(shown);
            fireEvent.error(copy);
            fireEvent.error(shown);
            expect(phases('photo_error')).toEqual([['recap_poster', { phase: 'photo_error', error_code: 'load_failed', member_id: '58' }]]);
        });

        it('a stored part the rebuilt payload does not carry leaves a breadcrumb', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
            const recap = recapCase('full_final');
            server.use(
                http.put('/api/memories/:service/recap/:year/choice', () => new HttpResponse(null, { status: 204 })),
                // Stored, but the build did not apply it: the payload holds no choice.
                http.get('/api/memories/:service/recap/:year', () => HttpResponse.json(recap)),
            );
            const onRecap = vi.fn();
            renderPage({ recap, onRecap });
            await user.click(screen.getByRole('button', { name: SENTENCE }));
            await tick(CHOICE_DEBOUNCE_MS);
            await waitFor(() => expect(onRecap).toHaveBeenCalledTimes(1));
            expect(phases('choice_unapplied')).toEqual([['recap_poster', { phase: 'choice_unapplied', reason: 'sentence', member_id: '58' }]]);
        });
    });

    describe('nothing changes between pressing Save and the capture', () => {
        it('every control that changes the poster is held, with its reason, until the save ends', async () => {
            let finish!: (v: Awaited<ReturnType<typeof renderToCanvas>>) => void;
            vi.mocked(renderToCanvas).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
            renderPage({ recap: recapCase('full_chosen') });
            await userEvent.click(screen.getByRole('switch', { name: 'ソフトフォーカス' }));
            await userEvent.click(screen.getByRole('switch', { name: 'ニックネームを表示' }));
            await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
            const reason = '画像を保存しています…';
            for (const name of [SENTENCE, '別の写真', '自分で選ぶ…', RESET]) {
                const button = screen.getByRole('button', { name });
                expect(button, name).toHaveAttribute('aria-disabled', 'true');
                expect(button, name).toHaveAccessibleDescription(reason);
            }
            // A sighted mouse user sees the reason too: as a held Button's title.
            expect(screen.getByRole('button', { name: SENTENCE })).toHaveAttribute('title', reason);
            for (const name of ['全面', '余白']) {
                expect(screen.getByRole('button', { name }), name).toHaveAttribute('aria-disabled', 'true');
                expect(screen.getByRole('button', { name }), name).toHaveAccessibleDescription(expect.stringContaining(reason));
                expect(screen.getByRole('button', { name }), name).toHaveAttribute('title', reason);
            }
            const softSwitch = screen.getByRole('switch', { name: 'ソフトフォーカス' });
            expect(softSwitch).toHaveAttribute('aria-disabled', 'true');
            expect(softSwitch).toHaveAccessibleDescription(reason);
            expect(softSwitch).toHaveAttribute('title', reason);
            expect(screen.getByRole('switch', { name: 'ニックネームを表示' })).toHaveAttribute('title', reason);
            // A press during the save changes nothing.
            await userEvent.click(softSwitch);
            await userEvent.click(screen.getByRole('button', { name: '余白' }));
            await userEvent.click(screen.getByRole('button', { name: SENTENCE }));
            expect(screen.getByRole('switch', { name: 'ソフトフォーカス', checked: true })).toBeInTheDocument();
            expect(screen.getByRole('button', { name: '全面', pressed: true })).toBeInTheDocument();
            expect(phases('swap')).toEqual([]);
            await act(async () => { finish({ canvas: document.createElement('canvas'), fontFallbacks: [], fontTruncation: null }); });
            await waitFor(() => expect(phases('save')).toEqual([
                ['recap_poster', { phase: 'save', outcome: 'handed_off', style: 'sentence', soft: true, nickname_shown: false, member_id: '58' }],
            ]));
            expect(screen.getByRole('switch', { name: 'ソフトフォーカス' })).not.toHaveAttribute('aria-disabled');
            expect(screen.getByRole('button', { name: SENTENCE })).not.toHaveAttribute('aria-disabled');
        });

        it('Save is held while a picked photo is still being prepared', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const recap = recapCase('full_final');
            servePicker(recap);
            server.use(
                http.put('/api/memories/:service/recap/:year/choice', () => new HttpResponse(null, { status: 204 })),
                http.get('/api/memories/:service/recap/:year', () => new Promise<Response>(() => {})),
            );
            renderPage({ recap });
            await pickPhotoInDialog(3);
            const save = screen.getByRole('button', { name: '画像を保存' });
            expect(save).toHaveAttribute('aria-disabled', 'true');
            expect(save).toHaveAccessibleDescription('この写真を準備しています…');
            await user().click(save);
            expect(renderToCanvas).not.toHaveBeenCalled();
        });
    });

    describe('a save still running when the page ends', () => {
        const drawn = () => ({ canvas: document.createElement('canvas'), fontFallbacks: [], fontTruncation: null });

        it('Back during the render: nothing is handed over, and the save is logged cancelled before close', async () => {
            let finish!: (v: Awaited<ReturnType<typeof renderToCanvas>>) => void;
            vi.mocked(renderToCanvas).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
            const onBack = vi.fn();
            renderPage({ onBack });
            await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
            await waitFor(() => expect(renderToCanvas).toHaveBeenCalled());
            await userEvent.click(screen.getByRole('button', { name: '一覧に戻る' }));
            expect(onBack).toHaveBeenCalledTimes(1);
            await act(async () => { finish(drawn()); });
            expect(canvasToPng).not.toHaveBeenCalled();
            expect(savePng).not.toHaveBeenCalled();
            expect(phases('save')).toEqual([
                ['recap_poster', { phase: 'save', outcome: 'cancelled', style: 'sentence', soft: false, nickname_shown: true, member_id: '58' }],
            ]);
            expect(phases('save_failed')).toEqual([]);
            const order = posterLogs().map(([, f]) => (f as { phase: string }).phase);
            expect(order.indexOf('save')).toBeLessThan(order.indexOf('close'));
            expect(screen.queryByTestId('poster-error')).toBeNull();
        });

        it('Esc during the upload: the upload is aborted, and nothing is said or logged as a failure', async () => {
            let signal: AbortSignal | undefined;
            vi.mocked(savePng).mockImplementationOnce((_blob, _name, _fetch, s) => {
                signal = s;
                return new Promise<{ outcome: 'handed_off' }>((_resolve, reject) => {
                    s?.addEventListener('abort', () => reject(new SaveError('export_cancelled')));
                });
            });
            const onBack = vi.fn();
            renderPage({ onBack });
            await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
            await waitFor(() => expect(savePng).toHaveBeenCalled());
            expect(signal?.aborted).toBe(false);
            await userEvent.keyboard('{Escape}');
            expect(onBack).toHaveBeenCalledTimes(1);
            expect(signal?.aborted).toBe(true);
            await act(async () => {});
            expect(phases('save')).toEqual([
                ['recap_poster', { phase: 'save', outcome: 'cancelled', style: 'sentence', soft: false, nickname_shown: true, member_id: '58' }],
            ]);
            expect(phases('save_failed')).toEqual([]);
            expect(screen.queryByTestId('poster-error')).toBeNull();
        });

        it('unmount during the render (the app\'s navigation): nothing is handed over afterwards', async () => {
            let finish!: (v: Awaited<ReturnType<typeof renderToCanvas>>) => void;
            vi.mocked(renderToCanvas).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
            const view = renderPage();
            await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
            await waitFor(() => expect(renderToCanvas).toHaveBeenCalled());
            view.unmount();
            // The unmount's microtask ends the visit: the save is cancelled, then `close`.
            await act(async () => {});
            await act(async () => { finish(drawn()); });
            expect(savePng).not.toHaveBeenCalled();
            expect(phases('save').map(([, f]) => (f as { outcome?: string }).outcome)).toEqual(['cancelled']);
            expect(phases('close')).toHaveLength(1);
        });

        it('a save that ends on its own is not touched by leaving afterwards', async () => {
            const onBack = vi.fn();
            renderPage({ onBack });
            await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
            await waitFor(() => expect(phases('save')).toHaveLength(1));
            await userEvent.click(screen.getByRole('button', { name: '一覧に戻る' }));
            expect(phases('save').map(([, f]) => (f as { outcome?: string }).outcome)).toEqual(['handed_off']);
        });
    });

    describe('Reset', () => {
        it('shows the app\'s pick at once, and its button does not come back once the payload answers', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
            const del = deferred();
            server.use(
                http.delete('/api/memories/:service/recap/:year/choice', async () => { await del.promise; return new HttpResponse(null, { status: 204 }); }),
                http.get('/api/memories/:service/recap/:year', () => HttpResponse.json(recapCase('full_final'))),
            );
            const chosen = recapCase('full_chosen');
            const app = recapCase('full_final');
            const onRecap = vi.fn();
            renderPage({ recap: chosen, onRecap });
            await user.click(screen.getByRole('button', { name: RESET }));
            // At once: the first of the poster's sentences and the app's photo; no Reset.
            const first = chosen.poster!.sentences[0];
            expect(first.text).toBe(slideOf(app, 'sentence').sentence.text);
            expect(screen.getByTestId('poster-status')).toHaveTextContent('写真 1 / 12 ・ ひとこと 1 / 8');
            expect(previewSrc()).toBe(app.poster!.photos[0].media_url);
            expect(screen.queryByRole('button', { name: RESET })).toBeNull();
            const shown = preview().getByTestId('poster-text').textContent;
            await tick(CHOICE_DEBOUNCE_MS);
            del.release();
            await waitFor(() => expect(onRecap).toHaveBeenCalledTimes(1));
            expect(screen.queryByRole('button', { name: RESET })).toBeNull();
            expect(preview().getByTestId('poster-text').textContent).toBe(shown);
        });

        it('a failed Reset shows the stored choice again with the error line', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
            server.use(http.delete('/api/memories/:service/recap/:year/choice', () => HttpResponse.json({ detail: 'store_unavailable' }, { status: 503 })));
            renderPage({ recap: recapCase('full_chosen') });
            const stored = preview().getByTestId('poster-text').textContent;
            await user.click(screen.getByRole('button', { name: RESET }));
            expect(preview().getByTestId('poster-text').textContent).not.toBe(stored);
            await tick(CHOICE_DEBOUNCE_MS);
            expect(await screen.findByRole('alert')).toHaveTextContent('選択を保存できませんでした');
            expect(preview().getByTestId('poster-text').textContent).toBe(stored);
            expect(screen.getByRole('button', { name: RESET })).toBeInTheDocument();
        });

        it('in phrase mode the app\'s pick is her phrase, shown at once', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
            const phrase = recapCase('phrase_fallback');
            const other = recapCase('full_final').poster!.sentences[1] as RecapSentence;
            server.use(http.delete('/api/memories/:service/recap/:year/choice', () => new Promise<Response>(() => {})));
            renderPage({ recap: withChosenSentence(phrase, other) });
            expect(preview().getByTestId('poster-text').textContent).not.toContain(phrase.poster!.sentences[0].text);
            await user.click(screen.getByRole('button', { name: RESET }));
            expect(phrase.poster!.sentences[0].message_id).toBeNull();
            expect(preview().getByTestId('poster-text').textContent?.replace(/\s/g, '')).toBe(phrase.poster!.sentences[0].text.replace(/\s/g, ''));
        });

        it('focus moves to the first action of the row when Reset removes itself, never to the body', async () => {
            server.use(http.delete('/api/memories/:service/recap/:year/choice', () => new Promise<Response>(() => {})));
            renderPage({ recap: recapCase('full_chosen') });
            screen.getByRole('button', { name: RESET }).focus();
            await userEvent.keyboard('{Enter}');
            expect(screen.queryByRole('button', { name: RESET })).toBeNull();
            expect(document.activeElement).not.toBe(document.body);
            expect(screen.getByRole('button', { name: SENTENCE })).toHaveFocus();
        });

        it('focus moves to the first action of the row when "Use paper" removes itself, never to the body', async () => {
            const recap = recapCase('full_final');
            const fill = { x: 0, y: 0, w: 1, h: 1 };
            recap.poster!.photos = recap.poster!.photos.map((p) => ({ ...p, w: 40, h: 30, face: fill }));
            renderPage({ recap });
            await userEvent.click(screen.getByRole('button', { name: '全面' }));
            screen.getByRole('button', { name: '余白レイアウトにする' }).focus();
            await userEvent.keyboard('{Enter}');
            expect(screen.queryByRole('button', { name: '余白レイアウトにする' })).toBeNull();
            expect(screen.getByRole('button', { name: '余白', pressed: true })).toBeInTheDocument();
            expect(document.activeElement).not.toBe(document.body);
            expect(screen.getByRole('button', { name: SENTENCE })).toHaveFocus();
        });

        describe('in phrase mode Save waits for her phrase\'s count', () => {
            const HELD = '選択を保存しています…';
            const save = () => screen.getByRole('button', { name: '画像を保存' });
            /** A recap in phrase mode whose stored choice is a sentence: Reset puts her phrase back. */
            function chosenInPhraseMode() {
                const phrase = recapCase('phrase_fallback');
                const other = recapCase('full_final').poster!.sentences[1] as RecapSentence;
                const data = slideOf(phrase, 'sentence');
                return { phrase, chosen: withChosenSentence(phrase, other), count: data.mode === 'phrase' ? data.phrase_count : 0 };
            }
            const words = (r: RecapPayload) => r.poster!.sentences[0].text.replace(/\s/g, '');

            it('held from Reset until the payload is back, then released with the count drawn', async () => {
                vi.useFakeTimers({ shouldAdvanceTime: true });
                const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
                const { phrase, chosen, count } = chosenInPhraseMode();
                const del = deferred();
                const back = deferred();
                let gets = 0;
                server.use(
                    http.delete('/api/memories/:service/recap/:year/choice', async () => { await del.promise; return new HttpResponse(null, { status: 204 }); }),
                    http.get('/api/memories/:service/recap/:year', async () => { gets += 1; await back.promise; return HttpResponse.json(phrase); }),
                );
                const onRecap = vi.fn();
                renderPage({ recap: chosen, onRecap });
                expect(save()).not.toHaveAttribute('aria-disabled');
                await user.click(screen.getByRole('button', { name: RESET }));
                // Her phrase is on the poster and its count is not known: no count line, and Save is held at once.
                expect(preview().queryByTestId('poster-date')).toBeNull();
                expect(save()).toHaveAttribute('aria-disabled', 'true');
                expect(save()).toHaveAccessibleDescription(HELD);
                expect(screen.getByTestId('poster-save-held')).toHaveTextContent(HELD);
                await user.click(save());
                expect(renderToCanvas).not.toHaveBeenCalled();
                // Stored, the payload not back yet: still held.
                await tick(CHOICE_DEBOUNCE_MS);
                del.release();
                await waitFor(() => expect(gets).toBe(1));
                expect(save()).toHaveAttribute('aria-disabled', 'true');
                back.release();
                await waitFor(() => expect(onRecap).toHaveBeenCalledTimes(1));
                expect(count).toBeGreaterThan(0);
                // The payload is the page's again: the count is drawn, and Save is live.
                await waitFor(() => expect(preview().getByTestId('poster-date')).toHaveTextContent(`${count}回書かれたことば`));
                await waitFor(() => expect(save()).not.toHaveAttribute('aria-disabled'));
                expect(screen.getByTestId('poster-save-held')).toHaveTextContent('');
                // Released with the count: not a release without it.
                expect(phases('save_released')).toEqual([]);
            });

            it('released when the refetch fails: the page and the image both show her phrase without a count', async () => {
                vi.useFakeTimers({ shouldAdvanceTime: true });
                const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
                const { phrase, chosen } = chosenInPhraseMode();
                server.use(
                    http.delete('/api/memories/:service/recap/:year/choice', () => new HttpResponse(null, { status: 204 })),
                    http.get('/api/memories/:service/recap/:year', () => HttpResponse.json({ detail: 'x' }, { status: 500 })),
                );
                const onRecap = vi.fn();
                renderPage({ recap: chosen, onRecap });
                await user.click(screen.getByRole('button', { name: RESET }));
                expect(save()).toHaveAttribute('aria-disabled', 'true');
                await tick(CHOICE_DEBOUNCE_MS);
                await waitFor(() => expect(save()).not.toHaveAttribute('aria-disabled'));
                expect(onRecap).not.toHaveBeenCalled();
                // The choice is stored; no line says the payload could not be read again (left out on purpose).
                expect(screen.queryByRole('alert')).toBeNull();
                // What the page shows is what Save draws: her phrase, no count, in the preview and in the export copy.
                expect(preview().getByTestId('poster-text').textContent?.replace(/\s/g, '')).toBe(words(phrase));
                expect(preview().queryByTestId('poster-date')).toBeNull();
                const exported = within(screen.getByTestId('poster-export'));
                expect(exported.getByTestId('poster-text').textContent?.replace(/\s/g, '')).toBe(words(phrase));
                expect(exported.queryByTestId('poster-date')).toBeNull();
                // The release without the count leaves its own line, once.
                expect(phases('save_released')).toEqual([['recap_poster', { phase: 'save_released', member_id: '58' }]]);
            });

            it('a failed write releases Save on the sentence that is still stored, with its line', async () => {
                vi.useFakeTimers({ shouldAdvanceTime: true });
                const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
                const { chosen } = chosenInPhraseMode();
                server.use(http.delete('/api/memories/:service/recap/:year/choice', () => HttpResponse.json({ detail: 'store_unavailable' }, { status: 503 })));
                renderPage({ recap: chosen });
                const stored = preview().getByTestId('poster-text').textContent;
                await user.click(screen.getByRole('button', { name: RESET }));
                expect(save()).toHaveAttribute('aria-disabled', 'true');
                await tick(CHOICE_DEBOUNCE_MS);
                expect(await screen.findByRole('alert')).toHaveTextContent('選択を保存できませんでした');
                expect(preview().getByTestId('poster-text').textContent).toBe(stored);
                expect(preview().getByTestId('poster-date')).toBeInTheDocument();
                expect(save()).not.toHaveAttribute('aria-disabled');
                // A revert says why itself (choice_failed): no save_released.
                expect(phases('save_released')).toEqual([]);
            });

            it('a press that leaves her phrase on the poster keeps Save held', async () => {
                const { phrase, chosen } = chosenInPhraseMode();
                server.use(
                    http.delete('/api/memories/:service/recap/:year/choice', () => new Promise<Response>(() => {})),
                    http.put('/api/memories/:service/recap/:year/choice', () => new Promise<Response>(() => {})),
                );
                renderPage({ recap: chosen });
                await userEvent.click(screen.getByRole('button', { name: RESET }));
                await userEvent.click(screen.getByRole('button', { name: '別の写真' }));
                expect(preview().getByTestId('poster-text').textContent?.replace(/\s/g, '')).toBe(words(phrase));
                expect(save()).toHaveAttribute('aria-disabled', 'true');
                expect(save()).toHaveAccessibleDescription(HELD);
            });

            it('sentence mode is unchanged: Reset does not hold Save', async () => {
                server.use(http.delete('/api/memories/:service/recap/:year/choice', () => new Promise<Response>(() => {})));
                renderPage({ recap: recapCase('full_chosen') });
                await userEvent.click(screen.getByRole('button', { name: RESET }));
                expect(save()).not.toHaveAttribute('aria-disabled');
                expect(screen.getByTestId('poster-save-held')).toHaveTextContent('');
            });
        });
    });

    describe('a fan with no nickname', () => {
        it('draws the story\'s fallback word without the switch', async () => {
            renderPage({ nickname: 'あなた', nicknameFallback: true });
            expect(screen.queryByRole('switch', { name: 'ニックネームを表示' })).toBeNull();
            const text = () => preview().getByTestId('poster-text').textContent ?? '';
            expect(text()).toContain('あなた');
            expect(text()).not.toContain('＊＊＊');
            expect(preview().getByTestId('poster-foot').textContent).not.toContain('あなた');
        });
    });

    describe('robustness', () => {
        it('a held Esc (auto-repeat) does not leave the page', async () => {
            const onBack = vi.fn();
            renderPage({ onBack });
            fireEvent.keyDown(window, { key: 'Escape', repeat: true });
            fireEvent.keyDown(document.body, { key: 'Escape', repeat: true });
            expect(onBack).not.toHaveBeenCalled();
            fireEvent.keyDown(document.body, { key: 'Escape', isComposing: true });
            fireEvent.keyDown(document.body, { key: 'Escape', ctrlKey: true });
            expect(onBack).not.toHaveBeenCalled();
            fireEvent.keyDown(document.body, { key: 'Escape' });
            expect(onBack).toHaveBeenCalledTimes(1);
        });

        it('the placement note is inside the page\'s live region', async () => {
            const recap = recapCase('full_final');
            const fill = { x: 0, y: 0, w: 1, h: 1 };
            recap.poster!.photos = recap.poster!.photos.map((p) => ({ ...p, w: 40, h: 30, face: fill }));
            renderPage({ recap });
            await userEvent.click(screen.getByRole('button', { name: '全面' }));
            const note = screen.getByText('この写真は全面だと顔に文字がかかります。余白レイアウトがおすすめです');
            expect(note.closest('[aria-live="polite"]')).toBe(screen.getByTestId('poster-status-region'));
            expect(screen.getByTestId('poster-status').closest('[aria-live="polite"]')).toBe(screen.getByTestId('poster-status-region'));
        });

        it('close is logged once when the page ends by unmount (app navigation, a year change)', async () => {
            const { unmount } = renderPage();
            unmount();
            await waitFor(() => expect(phases('close')).toEqual([['recap_poster', { phase: 'close', member_id: '58' }]]));
        });

        it('a refetched payload without a poster is handed up, and nothing throws', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
            const gone = { ...recapCase('full_final'), poster: null };
            server.use(
                http.put('/api/memories/:service/recap/:year/choice', () => new HttpResponse(null, { status: 204 })),
                http.get('/api/memories/:service/recap/:year', () => HttpResponse.json(gone)),
            );
            const onRecap = vi.fn();
            // The page as RecapEntry holds it: gone once the payload has no poster.
            const Host: React.FC = () => {
                const [recap, setRecap] = useState<RecapPayload>(recapCase('full_final'));
                return recap.poster
                    ? <PosterPage recap={recap} service={SERVICE} memberPath={PATH} nickname="ゆき" surface="end"
                        onRecap={(next) => { onRecap(next); setRecap(next); }} onWatchAgain={() => {}} onBack={() => {}} />
                    : <p>list</p>;
            };
            render(<Host />);
            await user.click(screen.getByRole('button', { name: SENTENCE }));
            await tick(CHOICE_DEBOUNCE_MS);
            await waitFor(() => expect(onRecap).toHaveBeenCalledWith(gone));
            expect(screen.getByText('list')).toBeInTheDocument();
        });

        it('unmount aborts an older write still in flight before it sends the pending one', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
            const signals: AbortSignal[] = [];
            const bodies: string[] = [];
            server.use(http.put('/api/memories/:service/recap/:year/choice', async ({ request }) => {
                signals.push(request.signal);
                bodies.push(((await request.json()) as { sentence: { text: string } }).sentence.text);
                if (signals.length === 1) await new Promise(() => {});
                return new HttpResponse(null, { status: 204 });
            }));
            const recap = recapCase('full_final');
            const { unmount } = renderPage({ recap });
            await user.click(screen.getByRole('button', { name: SENTENCE }));
            await tick(CHOICE_DEBOUNCE_MS);
            await waitFor(() => expect(signals).toHaveLength(1));
            await user.click(screen.getByRole('button', { name: SENTENCE }));
            unmount();
            await waitFor(() => expect(signals).toHaveLength(2));
            expect(signals[0].aborted).toBe(true);
            expect(bodies[1]).toBe((recap.poster!.sentences[2] as RecapSentence).text);
            expect(phases('choice_failed')).toEqual([]);
        });

        it('a photo swap that supersedes a pick ends the photo wait at once', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const recap = recapCase('full_final');
            servePicker(recap);
            server.use(
                http.put('/api/memories/:service/recap/:year/choice', () => new HttpResponse(null, { status: 204 })),
                http.get('/api/memories/:service/recap/:year', () => new Promise<Response>(() => {})),
            );
            renderPage({ recap });
            await pickPhotoInDialog(3);
            await tick(200);
            expect(preview().getByText('この写真を準備しています…')).toBeInTheDocument();
            await user().click(screen.getByRole('button', { name: '別の写真' }));
            expect(preview().queryByText('この写真を準備しています…')).toBeNull();
            expect(phases('photo_wait')).toEqual([['recap_poster', { phase: 'photo_wait', outcome: 'cancelled', count: 0, member_id: '58' }]]);
        });
    });
});

describe('PosterPage (the poster draws the whole sentence)', () => {
    /** 120 invented characters ending in one run of 52 marks: more than the paper layout holds (the gallery's `text-run`). */
    const RUN = POSTER_VARIANTS['text-run']().text;
    const REASON = 'このひとことは少し長いので、余白レイアウトには収まりきりません';
    const HORIZONTAL = '横に縦書きが収まらないため、下に横書きで置いています';
    const COVERS = 'この写真は全面だと顔に文字がかかります。余白レイアウトがおすすめです';
    const USE_PAPER = '余白レイアウトにする';
    const view = () => preview().getByTestId('poster-view');
    const exportView = () => within(screen.getByTestId('poster-export')).getByTestId('poster-view');
    const status = () => within(screen.getByTestId('poster-status-region'));
    const layoutReasons = () => phases('layout').map(([, f]) => (f as { reason?: string }).reason);
    const unfitLogs = () => phases('layout').filter(([, f]) => (f as { reason?: string }).reason === 'paper_unfit');
    /** `recap` with the fan's stored choice: the long sentence. */
    const chosenLong = (recap: RecapPayload) => withChosenSentence(recap, { ...(recap.poster!.sentences[1] as RecapSentence), text: RUN });
    /** `full_final` with every photo of the poster's list filled by her face: any full-bleed text covers it. */
    function faceFilled(): RecapPayload {
        const recap = recapCase('full_final');
        recap.poster!.photos = recap.poster!.photos.map((p) => ({ ...p, w: 40, h: 30, face: { x: 0, y: 0, w: 1, h: 1 } }));
        return recap;
    }

    it('draws full-bleed while the sentence is too long for the paper layout, says why on the Paper pill, and brings paper back', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
        const recap = recapCase('full_final');
        const sentences = recap.poster!.sentences as RecapSentence[];
        sentences[1] = { ...sentences[1], text: RUN };
        server.use(
            http.put('/api/memories/:service/recap/:year/choice', () => new HttpResponse(null, { status: 204 })),
            http.get('/api/memories/:service/recap/:year', () => HttpResponse.json(withChosenSentence(recap, sentences[2]))),
        );
        const onRecap = vi.fn();
        renderPage({ recap, onRecap });
        // The fan chooses the paper layout; the opening sentence fits it.
        await user.click(screen.getByRole('button', { name: '余白' }));
        expect(view()).toHaveAttribute('data-layout', 'paper');
        expect(unfitLogs()).toEqual([]);

        // Another sentence: the long one. Paper cannot hold it, so full-bleed is drawn, on both copies.
        await user.click(screen.getByRole('button', { name: '別のひとこと' }));
        expect(preview().getByTestId('poster-text').textContent).toBe(RUN);
        expect(view()).toHaveAttribute('data-layout', 'full');
        expect(view()).toHaveAttribute('data-mode', 'horizontal');
        expect(view()).toHaveAttribute('data-fits', 'true');
        expect(exportView().outerHTML).toBe(view().outerHTML);
        // The pills: Full-bleed shows as the layout drawn; Paper is held and says why.
        expect(screen.getByRole('button', { name: '全面', pressed: true })).not.toHaveAttribute('aria-disabled');
        const paperPill = screen.getByRole('button', { name: '余白', pressed: false });
        expect(paperPill).toHaveAttribute('aria-disabled', 'true');
        expect(paperPill).toHaveAttribute('title', REASON);
        expect(paperPill).toHaveAccessibleDescription(expect.stringContaining(REASON));
        // A press on the held pill changes nothing, and Use paper is not offered.
        await user.click(paperPill);
        expect(view()).toHaveAttribute('data-layout', 'full');
        expect(screen.queryByRole('button', { name: USE_PAPER })).toBeNull();
        // One breadcrumb for the refusal, beside the placement that is drawn.
        expect(unfitLogs()).toEqual([['recap_poster', { phase: 'layout', reason: 'paper_unfit', member_id: '58' }]]);
        expect(layoutReasons().filter((r) => r !== 'paper_unfit').pop()).toMatch(/^(horizontal|covers_face)$/);

        // Another sentence: a short one. The fan's layout comes back and the pill is free again.
        await user.click(screen.getByRole('button', { name: '別のひとこと' }));
        expect(preview().getByTestId('poster-text').textContent).not.toBe(RUN);
        expect(view()).toHaveAttribute('data-layout', 'paper');
        expect(exportView().outerHTML).toBe(view().outerHTML);
        expect(screen.getByRole('button', { name: '余白', pressed: true })).not.toHaveAttribute('aria-disabled');
        expect(screen.getByRole('button', { name: '余白' })).not.toHaveAttribute('title');
        expect(layoutReasons().pop()).toBe('paper');
        expect(unfitLogs()).toHaveLength(1);
        // The latest press is stored and its payload adopted: nothing moves.
        await tick(CHOICE_DEBOUNCE_MS);
        await waitFor(() => expect(onRecap).toHaveBeenCalledTimes(1));
        expect(view()).toHaveAttribute('data-layout', 'paper');
    });

    it('opens full-bleed when her face would be covered and paper cannot hold the sentence; a save then is an ordinary save', async () => {
        renderPage({ recap: chosenLong(faceFilled()) });
        expect(preview().getByTestId('poster-text').textContent).toBe(RUN);
        expect(view()).toHaveAttribute('data-layout', 'full');
        expect(view()).toHaveAttribute('data-mode', 'horizontal');
        expect(view()).toHaveAttribute('data-fits', 'true');
        expect(screen.getByRole('button', { name: '全面', pressed: true })).toBeInTheDocument();
        const paperPill = screen.getByRole('button', { name: '余白', pressed: false });
        expect(paperPill).toHaveAttribute('aria-disabled', 'true');
        expect(paperPill).toHaveAttribute('title', REASON);
        // Her face is covered, and paper cannot help: the page's note says why paper is not offered,
        // in place of the line that recommends it; the way out it cannot give is not offered.
        expect(status().getByText(REASON)).toBeInTheDocument();
        expect(screen.queryByText(COVERS)).toBeNull();
        expect(screen.queryByRole('button', { name: USE_PAPER })).toBeNull();
        expect(layoutReasons()).toContain('covers_face');
        expect(layoutReasons()).not.toContain('paper');
        expect(unfitLogs()).toEqual([['recap_poster', { phase: 'layout', reason: 'paper_unfit', member_id: '58' }]]);

        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        await waitFor(() => expect(savePng).toHaveBeenCalled());
        const saved = vi.mocked(renderToCanvas).mock.calls[0][0] as HTMLElement;
        expect(saved).toBe(exportView());
        expect(saved).toHaveAttribute('data-layout', 'full');
        await waitFor(() => expect(phases('save')).toEqual([
            ['recap_poster', { phase: 'save', outcome: 'handed_off', style: 'sentence', soft: false, nickname_shown: true, member_id: '58' }],
        ]));
        expect(phases('save_failed')).toEqual([]);
        expect(unfitLogs()).toHaveLength(1);
    });

    it('an opening that could not be paper stays full-bleed with a shorter sentence, and Use paper is offered again', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
        const recap = chosenLong(faceFilled());
        const first = recap.poster!.sentences[0] as RecapSentence;
        server.use(
            http.put('/api/memories/:service/recap/:year/choice', () => new HttpResponse(null, { status: 204 })),
            http.get('/api/memories/:service/recap/:year', () => HttpResponse.json(withChosenSentence(recap, first))),
        );
        const onRecap = vi.fn();
        renderPage({ recap, onRecap });
        expect(view()).toHaveAttribute('data-layout', 'full');
        // From a pick outside the list, Another sentence shows the list's first: a short one.
        await user.click(screen.getByRole('button', { name: '別のひとこと' }));
        expect(preview().getByTestId('poster-text').textContent).not.toBe(RUN);
        // The page opened in full-bleed, and that is the fan's layout until they change it.
        expect(view()).toHaveAttribute('data-layout', 'full');
        expect(screen.getByRole('button', { name: '余白', pressed: false })).not.toHaveAttribute('aria-disabled');
        expect(screen.getByText(COVERS)).toBeInTheDocument();
        expect(status().queryByText(REASON)).toBeNull();
        await user.click(screen.getByRole('button', { name: USE_PAPER }));
        expect(view()).toHaveAttribute('data-layout', 'paper');
        expect(screen.getByRole('button', { name: '余白', pressed: true })).toBeInTheDocument();
        expect(unfitLogs()).toHaveLength(1);
        await tick(CHOICE_DEBOUNCE_MS);
        await waitFor(() => expect(onRecap).toHaveBeenCalledTimes(1));
    });

    it('while a save runs the Paper pill names the save, and afterwards the length again', async () => {
        let finish!: (v: Awaited<ReturnType<typeof renderToCanvas>>) => void;
        vi.mocked(renderToCanvas).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
        renderPage({ recap: chosenLong(recapCase('full_final')) });
        expect(screen.getByRole('button', { name: '余白' })).toHaveAttribute('title', REASON);
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        expect(screen.getByRole('button', { name: '余白' })).toHaveAttribute('title', '画像を保存しています…');
        expect(screen.getByRole('button', { name: '全面' })).toHaveAttribute('aria-disabled', 'true');
        await act(async () => { finish({ canvas: document.createElement('canvas'), fontFallbacks: [], fontTruncation: null }); });
        await waitFor(() => expect(phases('save')).toHaveLength(1));
        expect(screen.getByRole('button', { name: '余白' })).toHaveAttribute('title', REASON);
        expect(screen.getByRole('button', { name: '余白' })).toHaveAttribute('aria-disabled', 'true');
        expect(screen.getByRole('button', { name: '全面' })).not.toHaveAttribute('aria-disabled');
    });

    describe('the page says why the paper layout is held, once, in the status region', () => {
        /** `full_final` with every poster photo landscape and faceless: full-bleed text never covers her. */
        function faceless(): RecapPayload {
            const recap = recapCase('full_final');
            recap.poster!.photos = recap.poster!.photos.map((p) => ({ ...p, w: 2000, h: 1000, face: null }));
            return recap;
        }
        const reasonLines = () => status().queryAllByText(REASON);

        it('Paper selected, then a sentence paper cannot hold, rows below her: the horizontal note, then the reason', async () => {
            server.use(http.put('/api/memories/:service/recap/:year/choice', () => new Promise<Response>(() => {})));
            const recap = faceless();
            const sentences = recap.poster!.sentences as RecapSentence[];
            sentences[1] = { ...sentences[1], text: RUN };
            renderPage({ recap });
            await userEvent.click(screen.getByRole('button', { name: '余白' }));
            expect(view()).toHaveAttribute('data-layout', 'paper');
            expect(reasonLines()).toHaveLength(0);
            await userEvent.click(screen.getByRole('button', { name: '別のひとこと' }));
            expect(view()).toHaveAttribute('data-layout', 'full');
            expect(view()).toHaveAttribute('data-mode', 'horizontal');
            const lines = within(screen.getByTestId('poster-status-region')).getAllByRole('paragraph').map((p) => p.textContent);
            expect(lines.slice(1)).toEqual([HORIZONTAL, REASON]);
            expect(reasonLines()).toHaveLength(1);
            // The fan selects Full-bleed (her face is not covered): the reason goes.
            await userEvent.click(screen.getByRole('button', { name: '全面' }));
            expect(reasonLines()).toHaveLength(0);
            expect(status().getByText(HORIZONTAL)).toBeInTheDocument();
        });

        it('Full-bleed selected, paper refused, her face clear: no line on the page, the reason on the pill only', async () => {
            // A measurer (not the estimate) under which paper never holds the sentence but full-bleed columns
            // do at 26 px or more: vertical full-bleed, no note.
            const stub: Measure = (mode, _lines, size) => mode === 'vertical'
                ? (size > 24 ? { w: 60, h: 200 } : { w: 60, h: 1000 })
                : { w: 396, h: 40 };
            vi.mocked(useMeasure).mockImplementation(() => stub);
            server.use(http.put('/api/memories/:service/recap/:year/choice', () => new Promise<Response>(() => {})));
            renderPage({ recap: faceless() });
            expect(view()).toHaveAttribute('data-layout', 'full');
            expect(view()).toHaveAttribute('data-mode', 'vertical');
            expect(reasonLines()).toHaveLength(0);
            // The pill is held for the length: the fan cannot select Paper here, so no line.
            expect(screen.getByRole('button', { name: '余白' })).toHaveAttribute('title', REASON);
        });

        it('Paper selected, refused, no note: the reason alone, and it goes when the sentence fits again', async () => {
            // The estimate, except while `refuse`: then paper never holds a sentence and full-bleed columns do
            // at 26 px or more (vertical full-bleed, no note). Read when the next sentence is fitted.
            let refuse = false;
            const real = estimateMeasure('ゆき');
            const stub: Measure = (mode, lines, size) => (refuse && mode === 'vertical'
                ? (size > 24 ? { w: 60, h: 200 } : { w: 60, h: 1000 })
                : real(mode, lines, size));
            vi.mocked(useMeasure).mockImplementation(() => stub);
            server.use(http.put('/api/memories/:service/recap/:year/choice', () => new Promise<Response>(() => {})));
            renderPage({ recap: faceless() });
            await userEvent.click(screen.getByRole('button', { name: '余白' }));
            expect(view()).toHaveAttribute('data-layout', 'paper');
            // The next sentence: paper does not hold it; full-bleed columns do.
            refuse = true;
            await userEvent.click(screen.getByRole('button', { name: '別のひとこと' }));
            expect(view()).toHaveAttribute('data-layout', 'full');
            expect(view()).toHaveAttribute('data-mode', 'vertical');
            const lines = within(screen.getByTestId('poster-status-region')).getAllByRole('paragraph').map((p) => p.textContent);
            expect(lines.slice(1)).toEqual([REASON]);
            // A sentence that fits again: paper is drawn and the line goes.
            refuse = false;
            await userEvent.click(screen.getByRole('button', { name: '別のひとこと' }));
            expect(view()).toHaveAttribute('data-layout', 'paper');
            expect(reasonLines()).toHaveLength(0);
        });
    });

    describe('the refusals leave one line each when they start', () => {
        it('text_unfit: not even the full-bleed rows hold her words; once, with its size and ids only', () => {
            // Columns too tall for any size; rows taller than the 384 px above their foot at every size.
            const stub: Measure = (mode) => (mode === 'vertical' ? { w: 60, h: 2000 } : { w: 396, h: 500 });
            vi.mocked(useMeasure).mockImplementation(() => stub);
            const { rerender } = renderPage();
            expect(view()).toHaveAttribute('data-layout', 'full');
            expect(view()).toHaveAttribute('data-fits', 'false');
            const lines = phases('layout').filter(([, f]) => (f as { reason?: string }).reason === 'text_unfit');
            expect(lines).toEqual([['recap_poster', { phase: 'layout', reason: 'text_unfit', size: expect.any(Number), member_id: '58' }]]);
            expect([19, 17, 15]).toContain((lines[0][1] as { size: number }).size);
            rerender(<Harness initial={recapCase('full_final')} />);
            expect(phases('layout').filter(([, f]) => (f as { reason?: string }).reason === 'text_unfit')).toHaveLength(1);
        });

        it('paper_unfit starts later too: a fan in full-bleed swaps to a long sentence over her covered face; one line', async () => {
            server.use(http.put('/api/memories/:service/recap/:year/choice', () => new Promise<Response>(() => {})));
            const recap = faceFilled();
            const sentences = recap.poster!.sentences as RecapSentence[];
            sentences[1] = { ...sentences[1], text: RUN };
            renderPage({ recap });
            // Her face would be covered and paper holds the opening sentence: the page opens in paper.
            expect(view()).toHaveAttribute('data-layout', 'paper');
            await userEvent.click(screen.getByRole('button', { name: '全面' }));
            expect(status().getByText(COVERS)).toBeInTheDocument();
            expect(unfitLogs()).toEqual([]);
            await userEvent.click(screen.getByRole('button', { name: '別のひとこと' }));
            expect(preview().getByTestId('poster-text').textContent).toBe(RUN);
            expect(status().getAllByText(REASON)).toHaveLength(1);
            expect(status().queryByText(COVERS)).toBeNull();
            expect(unfitLogs()).toEqual([['recap_poster', { phase: 'layout', reason: 'paper_unfit', member_id: '58' }]]);
        });
    });

    it('focus moves to the first action of the row when "Use paper" leaves without its own press, never to the body', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
        // The stored pick is the long sentence over her covered face; the write of a shorter one fails and reverts.
        server.use(http.put('/api/memories/:service/recap/:year/choice', () => HttpResponse.json({ detail: 'store_unavailable' }, { status: 503 })));
        renderPage({ recap: chosenLong(faceFilled()) });
        await user.click(screen.getByRole('button', { name: '別のひとこと' }));
        const usePaper = screen.getByRole('button', { name: USE_PAPER });
        usePaper.focus();
        await tick(CHOICE_DEBOUNCE_MS);
        await waitFor(() => expect(preview().getByTestId('poster-text').textContent).toBe(RUN));
        expect(screen.queryByRole('button', { name: USE_PAPER })).toBeNull();
        expect(document.activeElement).not.toBe(document.body);
        expect(screen.getByRole('button', { name: '別のひとこと' })).toHaveFocus();
    });
});

describe('poster styles', () => {
    const every = () => {
        const r = recapCase('full_final');
        r.poster!.styles = ['sentence', 'title_page', 'year_map', 'twelve_months'];
        return r;
    };
    const style = (name: string) => screen.getByRole('button', { name });
    const shown = () => screen.getAllByTestId('poster-view')[0].getAttribute('data-style');
    const last = <T,>(list: readonly T[]): T => list[list.length - 1];

    it('opens on the first style, switches, logs it and remembers it for the member and year', async () => {
        const { unmount } = renderPage({ recap: every() });
        expect(shown()).toBe('sentence');
        expect(last(phases('open'))[1]).toMatchObject({ style: 'sentence' });
        await userEvent.click(style('一年の地図'));
        expect(shown()).toBe('year_map');
        expect(phases('style')).toEqual([['recap_poster', { phase: 'style', style: 'year_map', member_id: '58' }]]);
        // The shown style again: nothing to log.
        await userEvent.click(style('一年の地図'));
        expect(phases('style')).toHaveLength(1);
        unmount();
        renderPage({ recap: every() });
        expect(shown()).toBe('year_map');
        expect(last(phases('open'))[1]).toMatchObject({ style: 'year_map' });
    });

    it('has no picker for a poster with one style', () => {
        const r = recapCase('full_final');
        r.poster!.styles = ['sentence'];
        renderPage({ recap: r });
        expect(screen.queryByRole('group', { name: 'スタイル' })).toBeNull();
    });

    it('offers only the served styles, in their order, the shown one selected', () => {
        const r = recapCase('full_final');
        r.poster!.styles = ['sentence', 'year_map'];
        renderPage({ recap: r });
        const group = screen.getByRole('group', { name: 'スタイル' });
        expect(within(group).getAllByRole('button').map((b) => b.textContent)).toEqual(['ひとこと', '一年の地図']);
        expect(within(group).getByRole('button', { name: 'ひとこと' })).toHaveAttribute('aria-pressed', 'true');
    });

    it('shows each style its own controls', async () => {
        renderPage({ recap: every() });
        const has = (name: string, role: 'button' | 'switch' = 'button') => screen.queryByRole(role, { name }) !== null;
        const controls = () => [has('余白'), has('別のひとこと'), has('別の写真'), has('ソフトフォーカス', 'switch'), has('ニックネームを表示', 'switch')];
        expect(controls()).toEqual([true, true, true, true, true]);
        await userEvent.click(style('扉ページ'));
        expect(controls()).toEqual([false, false, true, true, true]);
        await userEvent.click(style('一年の地図'));
        expect(controls()).toEqual([false, false, false, false, true]);
        expect(screen.queryByTestId('poster-status')).toBeNull();
        await userEvent.click(style('十二か月'));
        expect(controls()).toEqual([false, false, false, true, true]);
        expect(screen.queryByTestId('poster-status')).toBeNull();
    });

    it('the title page picks its photo alone, and the counter counts photos only', async () => {
        servePicker(every());
        renderPage({ recap: every() });
        await userEvent.click(style('扉ページ'));
        expect(screen.getByTestId('poster-status').textContent).not.toMatch(/ひとこと/);
        expect(screen.getByTestId('poster-status')).toHaveTextContent('写真 1 / 12');
        await userEvent.click(screen.getByRole('button', { name: /選ぶ/ }));
        expect(await screen.findAllByRole('tab')).toHaveLength(1);
    });

    it('a title page without the sentence style has no photo controls', async () => {
        const r = every();
        r.poster!.styles = ['title_page', 'year_map'];
        r.poster!.sentences = [];
        renderPage({ recap: r });
        expect(shown()).toBe('title_page');
        expect(screen.queryByRole('button', { name: '別の写真' })).toBeNull();
        expect(screen.queryByRole('button', { name: /選ぶ/ })).toBeNull();
        expect(screen.queryByTestId('poster-status')).toBeNull();
    });

    it('says the image holds her photo for every style but the year map', async () => {
        renderPage({ recap: every() });
        for (const [name, notice] of [['扉ページ', true], ['一年の地図', false], ['十二か月', true], ['ひとこと', true]] as const) {
            await userEvent.click(style(name));
            expect(screen.queryByTestId('poster-original-notice') !== null, name).toBe(notice);
        }
    });

    it('a soft twelve months asks one bitmap per photo tile, for the tile box', async () => {
        renderPage({ recap: every() });
        await userEvent.click(style('十二か月'));
        await userEvent.click(screen.getByRole('switch', { name: 'ソフトフォーカス' }));
        const asked = last(vi.mocked(useSoftFocus).mock.calls)[0];
        const film = slideOf(every(), 'cover').film;
        expect(asked).toEqual(film.map((f) => ({ src: f.photo.media_url, box: { w: 93, h: 84 } })));
    });

    it('hands the soft-focus hook the same request across re-renders (no reload)', async () => {
        renderPage({ recap: every() });
        await userEvent.click(style('十二か月'));
        await userEvent.click(screen.getByRole('switch', { name: 'ソフトフォーカス' }));
        const before = vi.mocked(useSoftFocus).mock.calls.length;
        const asked = last(vi.mocked(useSoftFocus).mock.calls)[0];
        // A re-render that changes nothing the tiles draw (the nickname, the shown style's own toggles).
        await userEvent.click(screen.getByRole('switch', { name: 'ニックネームを表示' }));
        await userEvent.click(screen.getByRole('switch', { name: 'ニックネームを表示' }));
        expect(vi.mocked(useSoftFocus).mock.calls.length).toBeGreaterThan(before);
        expect(vi.mocked(useSoftFocus).mock.calls.slice(before).every(([requests]) => requests === asked)).toBe(true);
    });

    it('logs soft_failed once per photo, never again for one already failed', async () => {
        const film = slideOf(every(), 'cover').film.map((f) => f.photo.media_url);
        let failed = [film[0]];
        softOn = () => ({ status: 'failed', urlOf: () => null, failed });
        renderPage({ recap: every() });
        await userEvent.click(style('十二か月'));
        await userEvent.click(screen.getByRole('switch', { name: 'ソフトフォーカス' }));
        expect(phases('soft_failed')).toHaveLength(1);
        failed = [film[0], film[1]];
        await userEvent.click(screen.getByRole('switch', { name: 'ニックネームを表示' }));
        expect(phases('soft_failed')).toHaveLength(2);
        failed = [film[1]];
        await userEvent.click(screen.getByRole('switch', { name: 'ニックネームを表示' }));
        expect(phases('soft_failed')).toHaveLength(2);
    });

    it('keeps the "cannot be softened" live region mounted and empty until it has something to say', async () => {
        softOn = (requests) => ({ status: 'failed', urlOf: () => null, failed: requests.map((r) => r.src) });
        renderPage({ recap: every() });
        const region = screen.getByTestId('poster-soft-unavailable');
        expect(region).toHaveAttribute('role', 'status');
        expect(region).toHaveTextContent('');
        await userEvent.click(screen.getByRole('switch', { name: 'ソフトフォーカス' }));
        expect(screen.getByTestId('poster-soft-unavailable')).toBe(region);
        expect(region).toHaveTextContent('この写真はやわらかくできないため、そのまま表示しています');
    });

    it('with the nickname switch off, neither the preview nor the saved copy of any style draws it', async () => {
        renderPage({ recap: every() });
        const copies = () => [screen.getByRole('figure').textContent ?? '', screen.getByTestId('poster-export').textContent ?? ''];
        const names = ['ひとこと', '扉ページ', '一年の地図', '十二か月'];
        for (const name of names) {
            await userEvent.click(style(name));
            for (const text of copies()) expect(text, `${name} shown`).toContain('ゆき');
        }
        await userEvent.click(screen.getByRole('switch', { name: 'ニックネームを表示' }));
        for (const name of names) {
            await userEvent.click(style(name));
            for (const text of copies()) expect(text, `${name} hidden`).not.toContain('ゆき');
        }
    });

    it('draws the group\'s tagline in the sentence style: a non-slope group walked together', () => {
        renderPage({ recap: every(), service: 'yodel' });
        expect(shown()).toBe('sentence');
        expect(within(screen.getAllByTestId('poster-view')[0]).getByText('一緒に歩いた一年')).toBeInTheDocument();
    });

    const FIXED = '写真がいま使えないようです。ほかのスタイルを試してみてください';
    const CHOOSE = 'この写真はいま使えないようです。ほかの写真を選んでみてください';
    const exportCopy = () => within(screen.getByTestId('poster-export'));
    /** Fire `error` on the tile photo of `src` in both copies (each copy reports its own). */
    const failTile = (src: string) => {
        for (const copy of [preview(), exportCopy()]) {
            const img = copy.queryAllByTestId('poster-photo').find((i) => i.getAttribute('src') === src);
            if (img) fireEvent.error(img);
        }
    };
    /** Every style served, the cover's film holding a photo for all twelve months. */
    const twelveFull = () => {
        const r = every();
        const cover = r.slides.find((x) => x.key === 'cover')!;
        (cover.data as { film: { month: number; photo: RecapPhoto }[] }).film = r.poster!.photos.slice(0, 12).map((photo, i) => ({ month: i + 1, photo }));
        return r;
    };

    it('twelve months draws a tile whose photo cannot be loaded as the quiet tile, in both copies, logs it once and still saves', async () => {
        renderPage({ recap: every() });
        await userEvent.click(style('十二か月'));
        const before = preview().getAllByTestId('poster-photo').length;
        const src = preview().getAllByTestId('poster-photo')[0].getAttribute('src')!;
        failTile(src);
        expect(preview().getAllByTestId('poster-photo')).toHaveLength(before - 1);
        expect(exportCopy().getAllByTestId('poster-photo')).toHaveLength(before - 1);
        expect(preview().queryAllByTestId('poster-photo').some((i) => i.getAttribute('src') === src)).toBe(false);
        expect(phases('photo_error')).toEqual([['recap_poster', { phase: 'photo_error', error_code: 'load_failed', member_id: '58' }]]);
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        await waitFor(() => expect(savePng).toHaveBeenCalled());
        expect(last(phases('save'))[1]).toMatchObject({ outcome: 'handed_off', style: 'twelve_months' });
    });

    it('a Twelve months photo that fails in the export copy alone is dropped from both copies, logged once', async () => {
        renderPage({ recap: twelveFull() });
        await userEvent.click(style('十二か月'));
        const before = preview().getAllByTestId('poster-photo').length;
        const src = exportCopy().getAllByTestId('poster-photo')[0].getAttribute('src')!;
        fireEvent.error(exportCopy().getAllByTestId('poster-photo').find((i) => i.getAttribute('src') === src)!);
        expect(preview().getAllByTestId('poster-photo')).toHaveLength(before - 1);
        expect(exportCopy().getAllByTestId('poster-photo')).toHaveLength(before - 1);
        expect(phases('photo_error')).toEqual([['recap_poster', { phase: 'photo_error', error_code: 'load_failed', member_id: '58' }]]);
    });

    it('falls back to the first style when a refreshed payload no longer offers the one shown', async () => {
        const all = every();
        const { rerender } = render(
            <PosterPage recap={all} service={SERVICE} memberPath={PATH} nickname="ゆき" surface="end" onWatchAgain={() => {}} onBack={() => {}} onRecap={() => {}} />,
        );
        await userEvent.click(style('十二か月'));
        expect(shown()).toBe('twelve_months');
        const fewer = every();
        fewer.poster!.styles = ['sentence', 'year_map'];
        rerender(<PosterPage recap={fewer} service={SERVICE} memberPath={PATH} nickname="ゆき" surface="end" onWatchAgain={() => {}} onBack={() => {}} onRecap={() => {}} />);
        expect(shown()).toBe('sentence');
    });

    it('a Twelve months save says soft only when at least one tile is drawn softened', async () => {
        renderPage({ recap: twelveFull() });
        await userEvent.click(style('十二か月'));
        await userEvent.click(screen.getByRole('switch', { name: 'ソフトフォーカス' }));
        // one tile softened, the others could not be: the PNG holds a softened photo
        softOn = (requests) => ({
            status: 'failed',
            urlOf: (src) => (src === requests[0]?.src ? SOFT : null),
            failed: requests.slice(1).map((r) => r.src),
        });
        await userEvent.click(screen.getByRole('switch', { name: 'ニックネームを表示' }));
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        await waitFor(() => expect(phases('save')).toHaveLength(1));
        expect(last(phases('save'))[1]).toMatchObject({ outcome: 'handed_off', style: 'twelve_months', soft: true });
        // none softened: the save says so
        softOn = (requests) => ({ status: 'failed', urlOf: () => null, failed: requests.map((r) => r.src) });
        await userEvent.click(screen.getByRole('switch', { name: 'ニックネームを表示' }));
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        await waitFor(() => expect(phases('save')).toHaveLength(2));
        expect(last(phases('save'))[1]).toMatchObject({ outcome: 'handed_off', style: 'twelve_months', soft: false });
    });

    it('twelve months stays savable while one tile still holds a photo; with none, Save is refused (an all-quiet poster is not saved)', async () => {
        const r = twelveFull();
        renderPage({ recap: r });
        await userEvent.click(style('十二か月'));
        const photos = r.poster!.photos.slice(0, 12);
        for (const photo of photos.slice(0, 11)) failTile(photo.media_url);
        expect(preview().getAllByTestId('poster-photo')).toHaveLength(1);
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        await waitFor(() => expect(savePng).toHaveBeenCalledOnce());
        failTile(photos[11].media_url);
        expect(preview().queryAllByTestId('poster-photo')).toHaveLength(0);
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        expect(screen.getByTestId('poster-error')).toHaveTextContent(FIXED);
        expect(savePng).toHaveBeenCalledOnce();
        expect(last(phases('save_failed'))[1]).toMatchObject({ reason: 'photo_unreadable', style: 'twelve_months' });
    });

    it('twelve unreadable photos log twelve lines, no more on re-render, and Save says to try another style', async () => {
        const r = twelveFull();
        renderPage({ recap: r });
        await userEvent.click(style('十二か月'));
        expect(preview().getAllByTestId('poster-photo')).toHaveLength(12);
        for (const photo of r.poster!.photos.slice(0, 12)) failTile(photo.media_url);
        expect(preview().queryAllByTestId('poster-photo')).toHaveLength(0);
        expect(phases('photo_error')).toHaveLength(12);
        await userEvent.click(screen.getByRole('switch', { name: 'ニックネームを表示' }));
        expect(phases('photo_error')).toHaveLength(12);
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        expect(screen.getByTestId('poster-error')).toHaveTextContent(FIXED);
        expect(savePng).not.toHaveBeenCalled();
        expect(last(phases('save_failed'))[1]).toMatchObject({ reason: 'photo_unreadable', style: 'twelve_months' });
    });

    it('a photo unreadable at Save: twelve months says to try another style, no PNG', async () => {
        vi.mocked(renderToCanvas).mockRejectedValueOnce(new ImageUnreadableError());
        renderPage({ recap: every() });
        await userEvent.click(style('十二か月'));
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        expect(await screen.findByTestId('poster-error')).toHaveTextContent(FIXED);
        expect(savePng).not.toHaveBeenCalled();
        expect(last(phases('save_failed'))[1]).toMatchObject({ reason: 'photo_unreadable', style: 'twelve_months' });
    });

    it('a photo unreadable at Save: a title page that cannot change its photo says to try another style', async () => {
        vi.mocked(renderToCanvas).mockRejectedValueOnce(new ImageUnreadableError());
        const r = every();
        r.poster!.styles = ['title_page', 'year_map'];
        r.poster!.sentences = [];
        renderPage({ recap: r });
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        expect(await screen.findByTestId('poster-error')).toHaveTextContent(FIXED);
        expect(last(phases('save_failed'))[1]).toMatchObject({ reason: 'photo_unreadable', style: 'title_page' });
    });

    it('a photo unreadable at Save: the sentence style still asks for another photo', async () => {
        vi.mocked(renderToCanvas).mockRejectedValueOnce(new ImageUnreadableError());
        renderPage({ recap: every() });
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        expect(await screen.findByTestId('poster-error')).toHaveTextContent(CHOOSE);
    });

    it.each([['ひとこと', 'sentence'], ['扉ページ', 'title_page'], ['一年の地図', 'year_map'], ['十二か月', 'twelve_months']] as const)(
        'saves the %s style at 1080 wide (1350 tall), the style in the log',
        async (name, key) => {
            renderPage({ recap: every() });
            await userEvent.click(style(name));
            await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
            await waitFor(() => expect(savePng).toHaveBeenCalled());
            const [node, opts] = last(vi.mocked(renderToCanvas).mock.calls);
            expect((node as HTMLElement).getAttribute('data-style')).toBe(key);
            expect(opts).toMatchObject({ width: 1080, requireImages: key !== 'year_map' });
            expect(last(phases('save'))[1]).toMatchObject({ outcome: 'handed_off', style: key });
        },
    );

    it('a year-map-only poster logs no sentence layout', () => {
        const r = recapCase('full_final');
        r.poster = { ...r.poster!, styles: ['year_map'], sentences: [], photos: [] };
        renderPage({ recap: r });
        expect(phases('layout')).toHaveLength(0);
    });

    it('a year-map-only poster draws and saves with no photo at all', async () => {
        const r = recapCase('full_final');
        r.poster = { ...r.poster!, styles: ['year_map'], sentences: [], photos: [] };
        renderPage({ recap: r });
        expect(shown()).toBe('year_map');
        expect(screen.queryByTestId('poster-original-notice')).toBeNull();
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        await waitFor(() => expect(savePng).toHaveBeenCalled());
        expect(phases('save_failed')).toHaveLength(0);
    });
});
