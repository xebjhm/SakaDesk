import { describe, it, expect, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../__tests__/mocks/server';
import { installMediaTileHarness, type MediaTileHarness } from '../../../../__tests__/mediaTileHarness';
import i18n from '../../../../i18n';
import type { RecapPickerPage, RecapSentence } from '../api';
import { recapCase } from '../__fixtures__/v8';

vi.mock('../../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../../../utils/clientLog';
import { FILTER_DEBOUNCE_MS, PosterPicker, type PosterPickerProps } from './PosterPicker';

const SERVICE = 'hinatazaka46';
const RECAP = recapCase('full_final');
const PATH = RECAP.poster!.photos[0].member_path;
const PHOTOS = RECAP.poster!.photos;
const SENTENCES = RECAP.poster!.sentences.filter((s): s is RecapSentence => s.message_id !== null);

const PHOTOS_ROUTE = '/api/memories/:service/recap/:year/photos';
const SENTENCES_ROUTE = '/api/memories/:service/recap/:year/sentences';

const page = <T,>(items: T[], next: number | null = null, total = items.length): RecapPickerPage<T> => ({ items, total, next_offset: next });

const pickerLogs = () => vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'recap_poster');

/** The requests the dialog sent to one of its routes, by URL. */
function serve(photos: (url: URL) => Response | Promise<Response>, sentences: (url: URL) => Response | Promise<Response>) {
    const asked = { photos: [] as URL[], sentences: [] as URL[] };
    server.use(
        http.get(PHOTOS_ROUTE, ({ request }) => { const u = new URL(request.url); asked.photos.push(u); return photos(u); }),
        http.get(SENTENCES_ROUTE, ({ request }) => { const u = new URL(request.url); asked.sentences.push(u); return sentences(u); }),
    );
    return asked;
}
const serveFixture = () => serve(() => HttpResponse.json(page(PHOTOS)), () => HttpResponse.json(page(SENTENCES)));

function renderPicker(over: Partial<PosterPickerProps> = {}) {
    const props: PosterPickerProps = {
        isOpen: true, service: SERVICE, year: RECAP.year, memberPath: PATH, memberId: '58', nickname: 'ゆき',
        onClose: vi.fn(), onPickPhoto: vi.fn(), onPickSentence: vi.fn(), ...over,
    };
    return { props, ...render(<PosterPicker {...props} />) };
}

const dialog = () => screen.getByRole('dialog', { name: '自分で選ぶ' });
const panel = () => within(dialog()).getByRole('tabpanel');
const photoButtons = () => within(panel()).findAllByRole('button', { name: /の写真/ });
const sentenceRows = async () => {
    await within(panel()).findByRole('list');
    return within(panel()).getAllByRole('button').filter((b) => b.closest('li'));
};

let h: MediaTileHarness;
beforeAll(async () => { await i18n.changeLanguage('ja'); });
beforeEach(() => {
    vi.mocked(clientLog).mockClear();
    h = installMediaTileHarness();
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('PosterPicker', () => {
    it('draws the Photos tab alone for the title page', async () => {
        serveFixture();
        renderPicker({ photosOnly: true });
        expect(await within(dialog()).findAllByRole('tab')).toHaveLength(1);
        expect(within(dialog()).getByRole('tab', { selected: true })).toHaveTextContent('写真');
        expect(within(dialog()).queryByRole('tab', { name: 'ひとこと' })).toBeNull();
        expect(await photoButtons()).not.toHaveLength(0);
    });

    it('opens on the Photos tab: a tab list without pressed states, the panel named by its tab', async () => {
        serveFixture();
        renderPicker();
        const tabs = within(dialog()).getAllByRole('tab');
        expect(tabs.map((t) => t.textContent)).toEqual(['写真', 'ひとこと']);
        expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
        expect(tabs[0]).toHaveAttribute('tabindex', '0');
        expect(tabs[1]).toHaveAttribute('aria-selected', 'false');
        expect(tabs[1]).toHaveAttribute('tabindex', '-1');
        for (const tab of tabs) expect(tab).not.toHaveAttribute('aria-pressed');
        expect(screen.getByRole('tablist')).toHaveAccessibleName('自分で選ぶ');
        expect(panel()).toHaveAccessibleName('写真');
        expect(await photoButtons()).toHaveLength(PHOTOS.length);
    });

    it('draws every photo from the thumbnail route, never the original file, in a four-column grid', async () => {
        serveFixture();
        renderPicker();
        await photoButtons();
        // The scheduler loads a few at a time: settle each batch until every tile has asked.
        await waitFor(async () => {
            await h.load();
            expect(h.requested().length).toBe(PHOTOS.length);
        });
        for (const src of h.requested()) {
            expect(src.startsWith('/api/content/thumb/'), src).toBe(true);
            expect(src).toMatch(/[?&]w=\d+/);
        }
        expect(h.requested().some((src) => src.startsWith('/api/content/media/'))).toBe(false);
        expect(within(panel()).getByRole('list')).toHaveClass('grid', 'grid-cols-4');
        for (const tile of within(panel()).getAllByTestId('memory-thumb')) expect(tile).toHaveClass('aspect-square', 'w-full');
    });

    it('marks ★ photos and sentences with the star colour and a spoken name', async () => {
        serveFixture();
        renderPicker();
        const buttons = await photoButtons();
        const starredPhotos = PHOTOS.filter((p) => p.favorited).length;
        expect(starredPhotos).toBeGreaterThan(0);
        expect(buttons.filter((b) => b.querySelector('svg.text-semantic-star'))).toHaveLength(starredPhotos);
        const first = buttons[PHOTOS.findIndex((p) => p.favorited)];
        expect(first).toHaveAccessibleName(expect.stringMatching(/の写真 お気に入り$/));
        await userEvent.click(screen.getByRole('tab', { name: 'ひとこと' }));
        const rows = await sentenceRows();
        expect(rows.filter((r) => r.querySelector('svg.text-semantic-star'))).toHaveLength(SENTENCES.filter((s) => s.favorited).length);
        expect(rows[0]).toHaveAccessibleName(expect.stringContaining('お気に入り'));
    });

    it('Load more appends the next page, skipping an item the first page already held', async () => {
        const second = PHOTOS.slice(0, 3).map((p, i) => ({ ...p, message_id: 9000 + i }));
        const asked = serve(
            (u) => HttpResponse.json(u.searchParams.get('offset') === '0'
                ? page(PHOTOS, PHOTOS.length, PHOTOS.length + 3)
                // A rebuild between the two pages repeats the first page's last item.
                : page([PHOTOS[PHOTOS.length - 1], ...second], null, PHOTOS.length + 3)),
            () => HttpResponse.json(page(SENTENCES)),
        );
        renderPicker();
        expect(await photoButtons()).toHaveLength(PHOTOS.length);
        await userEvent.click(within(dialog()).getByRole('button', { name: 'さらに読み込む' }));
        await waitFor(async () => expect(await photoButtons()).toHaveLength(PHOTOS.length + 3));
        expect(asked.photos.map((u) => u.searchParams.get('offset'))).toEqual(['0', String(PHOTOS.length)]);
        expect(asked.photos.every((u) => u.searchParams.get('member') === PATH)).toBe(true);
        expect(within(dialog()).queryByRole('button', { name: 'さらに読み込む' })).toBeNull();
    });

    it('sends the fan\'s own nickname in a filter as the stored placeholder, and nothing when there is none', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
        const asked = serve(() => HttpResponse.json(page(PHOTOS)), () => HttpResponse.json(page(SENTENCES)));
        const { unmount } = renderPicker({ filterNickname: 'ゆき' });
        await user.click(screen.getByRole('tab', { name: 'ひとこと' }));
        await sentenceRows();
        await user.type(within(panel()).getByRole('searchbox'), 'ゆきへ');
        await act(async () => { await vi.advanceTimersByTimeAsync(FILTER_DEBOUNCE_MS); });
        await waitFor(() => expect(asked.sentences).toHaveLength(2));
        expect(asked.sentences[1].searchParams.get('q')).toBe('%%%へ');
        unmount();
        // A fan with no nickname: the filter is sent as typed.
        renderPicker({ filterNickname: '' });
        await user.click(screen.getByRole('tab', { name: 'ひとこと' }));
        await sentenceRows();
        await user.type(within(panel()).getByRole('searchbox'), 'ゆきへ');
        await act(async () => { await vi.advanceTimersByTimeAsync(FILTER_DEBOUNCE_MS); });
        await waitFor(() => expect(asked.sentences).toHaveLength(4));
        expect(asked.sentences[3].searchParams.get('q')).toBe('ゆきへ');
    });

    it('a filter at the 40-character limit stays within it after the placeholder replaces a short nickname', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
        const asked = serve(() => HttpResponse.json(page(PHOTOS)), () => HttpResponse.json(page(SENTENCES)));
        renderPicker({ filterNickname: 'ゆ' });
        await user.click(screen.getByRole('tab', { name: 'ひとこと' }));
        await sentenceRows();
        // 40 characters, the invented one-character nickname twice: 44 once each becomes %%%.
        const typed = `ゆ${'あ'.repeat(38)}ゆ`;
        expect(typed).toHaveLength(40);
        fireEvent.change(within(panel()).getByRole('searchbox'), { target: { value: typed } });
        await act(async () => { await vi.advanceTimersByTimeAsync(FILTER_DEBOUNCE_MS); });
        await waitFor(() => expect(asked.sentences).toHaveLength(2));
        const sent = asked.sentences[1].searchParams.get('q')!;
        expect(sent).toHaveLength(40);
        expect(sent).toBe(`%%%${'あ'.repeat(37)}`);
    });

    it('a filter whose cut would split an emoji is sent without it, and the dialog stays', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const asked = serve(() => HttpResponse.json(page(PHOTOS)), () => HttpResponse.json(page(SENTENCES)));
        renderPicker({ filterNickname: 'ゆ' });
        await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole('tab', { name: 'ひとこと' }));
        await sentenceRows();
        // 39 units typed; the placeholder makes it 41, so the cut falls inside the emoji
        const typed = `ゆ${'あ'.repeat(36)}🌸`;
        fireEvent.change(within(panel()).getByRole('searchbox'), { target: { value: typed } });
        await act(async () => { await vi.advanceTimersByTimeAsync(FILTER_DEBOUNCE_MS); });
        await waitFor(() => expect(asked.sentences).toHaveLength(2));
        expect(asked.sentences[1].searchParams.get('q')).toBe(`%%%${'あ'.repeat(36)}`);
        expect(dialog()).toBeInTheDocument();
        expect(await sentenceRows()).not.toHaveLength(0);
    });

    it('filters sentences 250 ms after the last key, from the top, and says when nothing matches', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
        const asked = serve(
            () => HttpResponse.json(page(PHOTOS)),
            (u) => HttpResponse.json(u.searchParams.get('q') === 'ありがとう' ? page([]) : page(SENTENCES)),
        );
        renderPicker();
        await user.click(screen.getByRole('tab', { name: 'ひとこと' }));
        await sentenceRows();
        expect(asked.sentences).toHaveLength(1);
        expect(asked.sentences[0].searchParams.has('q')).toBe(false);
        const filter = within(panel()).getByRole('searchbox', { name: 'ひとことを絞り込む' });
        await user.type(filter, 'ありがとう');
        await act(async () => { await vi.advanceTimersByTimeAsync(FILTER_DEBOUNCE_MS - 50); });
        expect(asked.sentences).toHaveLength(1);
        await act(async () => { await vi.advanceTimersByTimeAsync(50); });
        await waitFor(() => expect(asked.sentences).toHaveLength(2));
        expect(asked.sentences[1].searchParams.get('q')).toBe('ありがとう');
        expect(asked.sentences[1].searchParams.get('offset')).toBe('0');
        expect(await within(panel()).findByText('当てはまるひとことはありません')).toBeInTheDocument();
        expect(FILTER_DEBOUNCE_MS).toBe(250);
    });

    it('a newer filter aborts the request still on its way, and its late answer is never shown', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
        let releaseOld!: () => void;
        const held = new Promise<void>((r) => { releaseOld = r; });
        const signals: AbortSignal[] = [];
        server.use(
            http.get(PHOTOS_ROUTE, () => HttpResponse.json(page(PHOTOS))),
            http.get(SENTENCES_ROUTE, async ({ request }) => {
                signals.push(request.signal);
                const q = new URL(request.url).searchParams.get('q');
                if (q === 'あ') { await held; return HttpResponse.json(page(SENTENCES.slice(0, 1))); }
                return HttpResponse.json(page(q === null ? SENTENCES : SENTENCES.slice(1, 3)));
            }),
        );
        renderPicker();
        await user.click(screen.getByRole('tab', { name: 'ひとこと' }));
        await sentenceRows();
        const filter = within(panel()).getByRole('searchbox');
        await user.type(filter, 'あ');
        await act(async () => { await vi.advanceTimersByTimeAsync(FILTER_DEBOUNCE_MS); });
        await waitFor(() => expect(signals).toHaveLength(2));
        await user.type(filter, 'い');
        await act(async () => { await vi.advanceTimersByTimeAsync(FILTER_DEBOUNCE_MS); });
        await waitFor(() => expect(signals).toHaveLength(3));
        expect(signals[1].aborted).toBe(true);
        await waitFor(async () => expect(await sentenceRows()).toHaveLength(2));
        await act(async () => { releaseOld(); await vi.advanceTimersByTimeAsync(10); });
        expect(await sentenceRows()).toHaveLength(2);
    });

    it('sends nothing while an IME composition is in progress, and the committed text 250 ms after it ends', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
        const asked = serveFixture();
        renderPicker();
        await user.click(screen.getByRole('tab', { name: 'ひとこと' }));
        await sentenceRows();
        const filter = within(panel()).getByRole('searchbox');
        fireEvent.compositionStart(filter);
        fireEvent.change(filter, { target: { value: 'あり' } });
        await act(async () => { await vi.advanceTimersByTimeAsync(FILTER_DEBOUNCE_MS * 3); });
        fireEvent.change(filter, { target: { value: '有り難う' } });
        await act(async () => { await vi.advanceTimersByTimeAsync(FILTER_DEBOUNCE_MS * 3); });
        expect(asked.sentences).toHaveLength(1);
        fireEvent.compositionEnd(filter);
        await act(async () => { await vi.advanceTimersByTimeAsync(FILTER_DEBOUNCE_MS - 50); });
        expect(asked.sentences).toHaveLength(1);
        await act(async () => { await vi.advanceTimersByTimeAsync(50); });
        await waitFor(() => expect(asked.sentences).toHaveLength(2));
        expect(asked.sentences[1].searchParams.get('q')).toBe('有り難う');
    });

    it('a composition abandoned by leaving the field does not block the filter for good', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
        const asked = serveFixture();
        renderPicker();
        await user.click(screen.getByRole('tab', { name: 'ひとこと' }));
        await sentenceRows();
        const filter = within(panel()).getByRole('searchbox');
        fireEvent.compositionStart(filter);
        fireEvent.change(filter, { target: { value: 'あり' } });
        await act(async () => { await vi.advanceTimersByTimeAsync(FILTER_DEBOUNCE_MS * 3); });
        expect(asked.sentences).toHaveLength(1);
        // No compositionend arrives (the IME was dismissed by a click elsewhere).
        fireEvent.blur(filter);
        await act(async () => { await vi.advanceTimersByTimeAsync(FILTER_DEBOUNCE_MS); });
        await waitFor(() => expect(asked.sentences).toHaveLength(2));
        expect(asked.sentences[1].searchParams.get('q')).toBe('あり');
    });

    it('keeps the rows on screen, busy and quiet, while a new filter loads, then swaps them', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
        let release!: () => void;
        const held = new Promise<void>((r) => { release = r; });
        server.use(
            http.get(PHOTOS_ROUTE, () => HttpResponse.json(page(PHOTOS))),
            http.get(SENTENCES_ROUTE, async ({ request }) => {
                if (new URL(request.url).searchParams.get('q') === null) return HttpResponse.json(page(SENTENCES));
                await held;
                return HttpResponse.json(page(SENTENCES.slice(0, 2)));
            }),
        );
        renderPicker();
        await user.click(screen.getByRole('tab', { name: 'ひとこと' }));
        expect(await sentenceRows()).toHaveLength(SENTENCES.length);
        expect(within(panel()).getByRole('list')).not.toHaveAttribute('aria-busy');
        await user.type(within(panel()).getByRole('searchbox'), 'ゆ');
        await act(async () => { await vi.advanceTimersByTimeAsync(FILTER_DEBOUNCE_MS + 300); });
        const list = within(panel()).getByRole('list');
        expect(list).toHaveAttribute('aria-busy', 'true');
        expect(list).toHaveClass('opacity-60');
        expect(await sentenceRows()).toHaveLength(SENTENCES.length);
        expect(within(panel()).queryByRole('status')).toBeNull();
        await act(async () => { release(); await vi.advanceTimersByTimeAsync(10); });
        await waitFor(async () => expect(await sentenceRows()).toHaveLength(2));
        expect(within(panel()).getByRole('list')).not.toHaveAttribute('aria-busy');
    });

    it('says she has no sentence yet when the list is empty without a filter', async () => {
        serve(() => HttpResponse.json(page(PHOTOS)), () => HttpResponse.json(page([])));
        renderPicker();
        await userEvent.click(screen.getByRole('tab', { name: 'ひとこと' }));
        expect(await within(panel()).findByText('選べるひとことはまだありません')).toBeInTheDocument();
        expect(within(panel()).queryByText('当てはまるひとことはありません')).toBeNull();
    });

    it('Home and End select the first and last tab; each tab controls the panel', async () => {
        serveFixture();
        renderPicker();
        const [photos, sentences] = within(dialog()).getAllByRole('tab');
        for (const tab of [photos, sentences]) expect(tab).toHaveAttribute('aria-controls', panel().id);
        act(() => photos.focus());
        await userEvent.keyboard('{End}');
        expect(sentences).toHaveFocus();
        expect(sentences).toHaveAttribute('aria-selected', 'true');
        expect(sentences).toHaveAttribute('aria-controls', panel().id);
        await userEvent.keyboard('{Home}');
        expect(photos).toHaveFocus();
        expect(photos).toHaveAttribute('aria-selected', 'true');
        await sentenceRows().catch(() => undefined);
        await photoButtons();
    });

    it('moves between the tabs with ← / →, focusing and selecting', async () => {
        serveFixture();
        renderPicker();
        const [photos, sentences] = within(dialog()).getAllByRole('tab');
        act(() => photos.focus());
        await userEvent.keyboard('{ArrowRight}');
        expect(sentences).toHaveFocus();
        expect(sentences).toHaveAttribute('aria-selected', 'true');
        expect(panel()).toHaveAccessibleName('ひとこと');
        await userEvent.keyboard('{ArrowRight}');
        expect(photos).toHaveFocus();
        await userEvent.keyboard('{ArrowLeft}');
        expect(sentences).toHaveFocus();
        await sentenceRows();
    });

    it('shows her sentences in Japanese with the nickname the poster draws, the mask when it is hidden', async () => {
        serveFixture();
        const { unmount } = renderPicker({ nickname: 'ゆき' });
        await userEvent.click(screen.getByRole('tab', { name: 'ひとこと' }));
        const rows = await sentenceRows();
        const text = rows[0].querySelector('[lang="ja"]');
        expect(text).not.toBeNull();
        expect(text!.textContent).toContain('ゆき');
        unmount();
        renderPicker({ nickname: '' });
        await userEvent.click(screen.getByRole('tab', { name: 'ひとこと' }));
        const masked = await sentenceRows();
        expect(masked[0].textContent).not.toContain('ゆき');
        expect(masked[0].textContent).toContain('＊＊＊');
    });

    it('choosing a photo closes the dialog and hands the photo over', async () => {
        serveFixture();
        const { props } = renderPicker();
        await userEvent.click((await photoButtons())[3]);
        expect(props.onClose).toHaveBeenCalledTimes(1);
        expect(props.onPickPhoto).toHaveBeenCalledWith(PHOTOS[3]);
        expect(props.onPickSentence).not.toHaveBeenCalled();
    });

    it('choosing a sentence closes the dialog and hands the sentence over', async () => {
        serveFixture();
        const { props } = renderPicker();
        await userEvent.click(screen.getByRole('tab', { name: 'ひとこと' }));
        await userEvent.click((await sentenceRows())[2]);
        expect(props.onClose).toHaveBeenCalledTimes(1);
        expect(props.onPickSentence).toHaveBeenCalledWith(SENTENCES[2]);
        expect(props.onPickPhoto).not.toHaveBeenCalled();
    });

    it('a list that fails says so, offers Retry and logs a code, never the filter text', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
        let fail = true;
        serve(
            () => (fail ? HttpResponse.json({ detail: 'store_unavailable' }, { status: 503 }) : HttpResponse.json(page(PHOTOS))),
            (u) => (u.searchParams.get('q') ? new HttpResponse(null, { status: 500 }) : HttpResponse.json(page(SENTENCES))),
        );
        renderPicker();
        expect(await within(panel()).findByRole('alert')).toHaveTextContent('一覧を読み込めませんでした');
        expect(pickerLogs()).toEqual([['recap_poster', { phase: 'picker_failed', reason: 'photo', error_code: 'store_unavailable', member_id: '58' }]]);
        fail = false;
        await user.click(within(panel()).getByRole('button', { name: 'もう一度' }));
        expect(await photoButtons()).toHaveLength(PHOTOS.length);
        await user.click(screen.getByRole('tab', { name: 'ひとこと' }));
        await sentenceRows();
        await user.type(within(panel()).getByRole('searchbox'), '秘密の言葉');
        await act(async () => { await vi.advanceTimersByTimeAsync(FILTER_DEBOUNCE_MS); });
        expect(await within(panel()).findByRole('alert')).toBeInTheDocument();
        expect(pickerLogs().slice(-1)[0]).toEqual(['recap_poster', { phase: 'picker_failed', reason: 'sentence', error_code: '500', count: 5, member_id: '58' }]);
        expect(JSON.stringify(vi.mocked(clientLog).mock.calls)).not.toContain('秘密');
    });

    it('closing with a request on its way aborts it and sets nothing afterwards', async () => {
        let release!: () => void;
        const held = new Promise<void>((r) => { release = r; });
        const signals: AbortSignal[] = [];
        server.use(http.get(PHOTOS_ROUTE, async ({ request }) => { signals.push(request.signal); await held; return HttpResponse.json(page(PHOTOS)); }));
        const errors = vi.spyOn(console, 'error');
        const { rerender, props } = renderPicker();
        await waitFor(() => expect(signals).toHaveLength(1));
        rerender(<PosterPicker {...props} isOpen={false} />);
        expect(signals[0].aborted).toBe(true);
        await act(async () => { release(); await Promise.resolve(); });
        expect(errors).not.toHaveBeenCalled();
        expect(pickerLogs()).toEqual([]);
        errors.mockRestore();
    });

    it('reloads from the top each time it opens', async () => {
        const asked = serveFixture();
        const { rerender, props } = renderPicker();
        await photoButtons();
        rerender(<PosterPicker {...props} isOpen={false} />);
        rerender(<PosterPicker {...props} isOpen />);
        await photoButtons();
        expect(asked.photos.map((u) => u.searchParams.get('offset'))).toEqual(['0', '0']);
    });
});
