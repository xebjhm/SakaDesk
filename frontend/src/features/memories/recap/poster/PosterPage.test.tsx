import React, { createRef, useState } from 'react';
import { describe, it, expect, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../__tests__/mocks/server';
import i18n from '../../../../i18n';
import type { RecapFaces, RecapPayload, RecapPhoto, RecapSentence } from '../api';
import { recapCase } from '../__fixtures__/v7';
import type { Frosted } from './useFrosted';

vi.mock('../../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../../../utils/clientLog';
vi.mock('../posterImage', async (importOriginal) => {
    const real = await importOriginal<typeof import('../posterImage')>();
    return { ...real, renderToCanvas: vi.fn(), canvasToPng: vi.fn(), savePng: vi.fn() };
});
import { SaveError, canvasToPng, renderToCanvas, savePng } from '../posterImage';
vi.mock('./useFrosted', () => ({ useFrosted: vi.fn() }));
import { useFrosted } from './useFrosted';
import { AWAIT_RETRIES, AWAIT_RETRY_MS, CHOICE_DEBOUNCE_MS, PosterPage, type PosterPageProps, type PosterPickHandle } from './PosterPage';

const SERVICE = 'hinatazaka46';
const FROST = 'data:image/png;base64,FROST';

/** What the mocked `useFrosted` answers while blur is on (`off` while it is off). */
let frostOn: Frosted = { url: FROST, status: 'ready' };

const posterLogs = () => vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'recap_poster');
const phases = (phase: string) => posterLogs().filter(([, f]) => (f as { phase?: string }).phase === phase);

/** The scaled preview (the export copy holds a second poster, aria-hidden). */
const preview = () => within(screen.getByRole('figure'));
const previewSrc = () => preview().queryByTestId('poster-photo')?.getAttribute('src') ?? null;

const PATH = recapCase('full_final').poster!.photos[0].member_path;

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

beforeAll(async () => { await i18n.changeLanguage('ja'); });
beforeEach(() => {
    vi.mocked(clientLog).mockClear();
    frostOn = { url: FROST, status: 'ready' };
    vi.mocked(useFrosted).mockReset();
    vi.mocked(useFrosted).mockImplementation((_src: string, on: boolean) => (on ? frostOn : { url: null, status: 'off' }));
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
        expect(screen.getByRole('heading', { name: '年間ポスター' })).toHaveFocus();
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
        server.use(
            http.put('/api/memories/:service/recap/:year/choice', () => new HttpResponse(null, { status: 204 })),
            http.get('/api/memories/:service/recap/:year', () => HttpResponse.json({ detail: 'x' }, { status: 500 })),
        );
        const recap = recapCase('full_final');
        const [first, next] = recap.poster!.photos;
        renderPage({ recap });
        expect(previewSrc()).toBe(first.media_url);
        expect(screen.getByTestId('poster-status')).toHaveTextContent('写真 1 / 12 ・ ひとこと 1 / 8');
        await userEvent.click(screen.getByRole('button', { name: '別の写真' }));
        expect(previewSrc()).toBe(next.media_url);
        expect(screen.getByTestId('poster-status')).toHaveTextContent('写真 2 / 12 ・ ひとこと 1 / 8');
        expect(phases('swap')).toContainEqual(['recap_poster', expect.objectContaining({ reason: 'photo' })]);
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
        expect(screen.queryByRole('button', { name: 'アプリの選択に戻す' })).toBeNull();
        unmount();
        const onRecap = vi.fn();
        renderPage({ recap: recapCase('full_chosen'), onRecap });
        await userEvent.click(screen.getByRole('button', { name: 'アプリの選択に戻す' }));
        expect(phases('reset')).toHaveLength(1);
        await waitFor(() => expect(onRecap).toHaveBeenCalledTimes(1));
        expect(deletes).toEqual([PATH]);
        // The refetched payload holds no choice: Reset goes away.
        expect(screen.queryByRole('button', { name: 'アプリの選択に戻す' })).toBeNull();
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
        expect(screen.getByRole('switch', { name: '写真をぼかす', checked: false })).toBeInTheDocument();
        expect(screen.getByRole('switch', { name: 'ニックネームを表示', checked: true })).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: '余白' }));
        expect(screen.getByRole('button', { name: '余白', pressed: true })).toBeInTheDocument();
        expect(preview().getByTestId('poster-view')).toHaveAttribute('data-layout', 'paper');
    });

    it('the share version sets blur on and the nickname off, and hides the original-photo line', async () => {
        renderPage();
        expect(screen.getByTestId('poster-original-notice')).toHaveTextContent('この画像には元の写真が含まれています');
        await userEvent.click(screen.getByRole('button', { name: '共有用' }));
        expect(screen.getByRole('switch', { name: '写真をぼかす', checked: true })).toBeInTheDocument();
        expect(screen.getByRole('switch', { name: 'ニックネームを表示', checked: false })).toBeInTheDocument();
        expect(screen.queryByTestId('poster-original-notice')).toBeNull();
        expect(preview().getByTestId('poster-text')).toHaveTextContent('『＊＊＊』');
        expect(previewSrc()).toBe(FROST);
    });

    it('saves the export copy at 1080 wide with the member file name and logs the outcome', async () => {
        renderPage();
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        await waitFor(() => expect(savePng).toHaveBeenCalled());
        expect(renderToCanvas).toHaveBeenCalledWith(screen.getByTestId('poster-export').firstElementChild, { width: 1080 });
        expect(savePng).toHaveBeenCalledWith(expect.any(Blob), 'SakaDesk 2026 空野 ひかり.png');
        await waitFor(() => expect(posterLogs()).toContainEqual(['recap_poster', expect.objectContaining({ phase: 'save', outcome: 'handed_off', member_id: '58' })]));
        expect(JSON.stringify(posterLogs())).not.toContain('空野'); // never a name or a file name
    });

    it('a failed render keeps the page and shows one line; a font fallback is only logged', async () => {
        vi.mocked(renderToCanvas).mockRejectedValueOnce(new Error('boom'));
        renderPage();
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        expect(await screen.findByTestId('poster-error')).toHaveTextContent('画像を作れませんでした。もう一度お試しください');
        expect(screen.getByRole('heading', { name: '年間ポスター' })).toBeInTheDocument();
        expect(phases('save_failed')).toEqual([['recap_poster', { phase: 'save_failed', reason: 'render_failed', member_id: '58' }]]);
        expect(savePng).not.toHaveBeenCalled();

        vi.mocked(renderToCanvas).mockResolvedValueOnce({
            canvas: document.createElement('canvas'), fontFallbacks: ['font_truncated'], fontTruncation: { needed: 70, truncated: 6 },
        });
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        await waitFor(() => expect(phases('save')).toHaveLength(1));
        expect(phases('font_fallback')).toEqual([['recap_poster', { phase: 'font_fallback', fallback: 'font_truncated', count: 70, dropped: 6, member_id: '58' }]]);
        expect(screen.queryByTestId('poster-error')).toBeNull();
    });

    it('a failed encode says the image could not be made; a failed write says it could not be saved; a cancel says nothing', async () => {
        vi.mocked(canvasToPng).mockRejectedValueOnce(new Error('encode'));
        renderPage();
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        expect(await screen.findByTestId('poster-error')).toHaveTextContent('画像を作れませんでした');
        expect(phases('save_failed')).toContainEqual(['recap_poster', expect.objectContaining({ reason: 'encode_failed' })]);

        vi.mocked(savePng).mockRejectedValueOnce(new SaveError('export_too_large'));
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        await waitFor(() => expect(screen.getByTestId('poster-error')).toHaveTextContent('画像を保存できませんでした'));
        expect(phases('save_failed')).toContainEqual(['recap_poster', { phase: 'save_failed', reason: 'write_failed', error_code: 'export_too_large', member_id: '58' }]);

        vi.mocked(savePng).mockRejectedValueOnce(new SaveError('export_cancelled'));
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        await waitFor(() => expect(screen.queryByTestId('poster-error')).toBeNull());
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

    it('holds Save while the frost is pending, and lets it go once ready', () => {
        frostOn = { url: null, status: 'pending' };
        const { rerender } = renderPage({ recap: recapCase('full_final') });
        // Turn blur on through the share version.
        act(() => { screen.getByRole('button', { name: '共有用' }).click(); });
        const save = () => screen.getByRole('button', { name: '画像を保存' });
        expect(save()).toHaveAttribute('aria-disabled', 'true');
        expect(save()).toHaveAccessibleDescription('写真をぼかしています…');
        // The same words on screen beside Save, kept from assistive tech (Save's description reads them).
        expect(screen.getByTestId('poster-save-held')).toHaveTextContent('写真をぼかしています…');
        expect(screen.getByTestId('poster-save-held')).toHaveAttribute('aria-hidden', 'true');
        frostOn = { url: FROST, status: 'ready' };
        rerender(<Harness initial={recapCase('full_final')} />);
        expect(save()).not.toHaveAttribute('aria-disabled');
        expect(screen.queryByTestId('poster-save-held')).toBeNull();
    });

    it('a failed frost disables Save, logs blur_failed once, and never shows the original', async () => {
        frostOn = { url: null, status: 'failed' };
        renderPage();
        const original = recapCase('full_final').poster!.photos[0].media_url;
        await userEvent.click(screen.getByRole('switch', { name: '写真をぼかす' }));
        const save = screen.getByRole('button', { name: '画像を保存' });
        expect(save).toHaveAttribute('aria-disabled', 'true');
        expect(save).toHaveAccessibleDescription('この写真はぼかせません。ぼかしをオフにするか、別の写真を選んでください');
        expect(screen.getByTestId('poster-save-held')).toHaveTextContent('この写真はぼかせません');
        await userEvent.click(screen.getByRole('switch', { name: 'ニックネームを表示' }));
        expect(phases('blur_failed')).toEqual([['recap_poster', { phase: 'blur_failed', member_id: '58' }]]);
        for (const img of document.querySelectorAll('img')) expect(img.getAttribute('src')).not.toBe(original);
        await userEvent.click(save);
        expect(renderToCanvas).not.toHaveBeenCalled();
    });

    it('hands both copies the same frosted photo', async () => {
        renderPage();
        await userEvent.click(screen.getByRole('switch', { name: '写真をぼかす' }));
        const srcs = screen.getAllByTestId('poster-photo').map((img) => img.getAttribute('src'));
        expect(srcs).toEqual([FROST, FROST]);
        expect(vi.mocked(useFrosted).mock.calls.every(([src]) => src === recapCase('full_final').poster!.photos[0].media_url)).toBe(true);
    });

    it('Watch again and Back to the list log close and call their handlers', async () => {
        const onWatchAgain = vi.fn();
        const onBack = vi.fn();
        renderPage({ onWatchAgain, onBack });
        await userEvent.click(screen.getByRole('button', { name: 'もう一度見る' }));
        expect(onWatchAgain).toHaveBeenCalledTimes(1);
        await userEvent.click(screen.getByRole('button', { name: '一覧に戻る' }));
        expect(onBack).toHaveBeenCalledTimes(1);
        expect(phases('close')).toHaveLength(2);
    });

    it('a press made just before leaving is still sent, and nothing is refetched after unmount', async () => {
        const puts: unknown[] = [];
        const gets: string[] = [];
        server.use(
            http.put('/api/memories/:service/recap/:year/choice', async ({ request }) => { puts.push(await request.json()); return new HttpResponse(null, { status: 204 }); }),
            http.get('/api/memories/:service/recap/:year', ({ request }) => { gets.push(request.url); return HttpResponse.json(recapCase('full_final')); }),
        );
        const { unmount } = renderPage();
        await userEvent.click(screen.getByRole('button', { name: '別のひとこと' }));
        unmount();
        await waitFor(() => expect(puts).toHaveLength(1));
        await new Promise((r) => setTimeout(r, CHOICE_DEBOUNCE_MS + 100));
        expect(gets).toEqual([]);
    });

    describe('a picked photo awaiting its face', () => {
        const recap = recapCase('full_final');
        const picked = recap.poster!.photos[3];
        const old = recap.poster!.photos[0];
        const face = { x: 0.1, y: 0.2, w: 0.2, h: 0.3 };

        function serveAnswers(answers: RecapPayload[]) {
            const gets: number[] = [];
            server.use(
                http.put('/api/memories/:service/recap/:year/choice', () => new HttpResponse(null, { status: 204 })),
                http.get('/api/memories/:service/recap/:year', () => {
                    gets.push(Date.now());
                    return HttpResponse.json(answers[Math.min(gets.length - 1, answers.length - 1)]);
                }),
            );
            return gets;
        }

        async function pick(handle: React.RefObject<PosterPickHandle>) {
            act(() => { handle.current!.pickPhoto(picked); });
            await act(async () => { await vi.advanceTimersByTimeAsync(CHOICE_DEBOUNCE_MS); });
        }

        it('keeps the old photo while its face is pending, retries once, then shows it with its face', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const gets = serveAnswers([
                withChosenPhoto(recap, { ...picked, face: null }, 'partial'),
                withChosenPhoto(recap, { ...picked, face }, 'ready'),
            ]);
            const handle = createRef<PosterPickHandle>();
            renderPage({ recap, pickRef: handle });
            await pick(handle);
            await waitFor(() => expect(gets).toHaveLength(1));
            expect(previewSrc()).toBe(old.media_url);
            expect(phases('pick')).toEqual([['recap_poster', expect.objectContaining({ reason: 'photo', member_id: '58' })]]);
            await act(async () => { await vi.advanceTimersByTimeAsync(200); });
            expect(screen.getByText('この写真を準備しています…')).toBeInTheDocument();
            await act(async () => { await vi.advanceTimersByTimeAsync(AWAIT_RETRY_MS); });
            await waitFor(() => expect(previewSrc()).toBe(picked.media_url));
            expect(gets).toHaveLength(2);
            expect(screen.queryByText('この写真を準備しています…')).toBeNull();
            expect(AWAIT_RETRY_MS).toBe(1500);
        });

        it('shows the photo as it is after the last retry, and asks no more', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const gets = serveAnswers([withChosenPhoto(recap, { ...picked, face: null }, 'partial')]);
            const handle = createRef<PosterPickHandle>();
            renderPage({ recap, pickRef: handle });
            await pick(handle);
            await waitFor(() => expect(gets).toHaveLength(1));
            for (let i = 1; i <= AWAIT_RETRIES; i += 1) {
                expect(previewSrc()).toBe(old.media_url);
                await act(async () => { await vi.advanceTimersByTimeAsync(AWAIT_RETRY_MS); });
                await waitFor(() => expect(gets).toHaveLength(1 + i));
            }
            await waitFor(() => expect(previewSrc()).toBe(picked.media_url));
            await act(async () => { await vi.advanceTimersByTimeAsync(AWAIT_RETRY_MS * 3); });
            expect(gets).toHaveLength(1 + AWAIT_RETRIES);
            expect(AWAIT_RETRIES).toBe(4);
        });

        it('shows a photo without a face at once when faces are unavailable, with no retry', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const gets = serveAnswers([withChosenPhoto(recap, { ...picked, face: null }, 'unavailable')]);
            const handle = createRef<PosterPickHandle>();
            renderPage({ recap, pickRef: handle });
            await pick(handle);
            await waitFor(() => expect(previewSrc()).toBe(picked.media_url));
            await act(async () => { await vi.advanceTimersByTimeAsync(AWAIT_RETRY_MS * 3); });
            expect(gets).toHaveLength(1);
        });

        it('asks nothing after unmount during a retry wait', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const gets = serveAnswers([withChosenPhoto(recap, { ...picked, face: null }, 'partial')]);
            const handle = createRef<PosterPickHandle>();
            const { unmount } = renderPage({ recap, pickRef: handle });
            await pick(handle);
            await waitFor(() => expect(gets).toHaveLength(1));
            unmount();
            await act(async () => { await vi.advanceTimersByTimeAsync(AWAIT_RETRY_MS * 3); });
            expect(gets).toHaveLength(1);
        });

        it('a picked sentence shows at once and logs pick', async () => {
            server.use(
                http.put('/api/memories/:service/recap/:year/choice', () => new HttpResponse(null, { status: 204 })),
                http.get('/api/memories/:service/recap/:year', () => HttpResponse.json(recap)),
            );
            const handle = createRef<PosterPickHandle>();
            renderPage({ recap, pickRef: handle });
            const s: RecapSentence = { ...(recap.poster!.sentences[4] as RecapSentence) };
            act(() => { handle.current!.pickSentence(s); });
            expect(screen.getByTestId('poster-status')).toHaveTextContent('ひとこと 5 / 8');
            expect(phases('pick')).toEqual([['recap_poster', expect.objectContaining({ reason: 'sentence' })]]);
        });
    });
});
