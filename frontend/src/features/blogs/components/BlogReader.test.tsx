import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../../i18n';
import { BlogReader, type BlogReaderProps } from './BlogReader';
import { formatBlogDate } from '../../../utils/dateFormatters';
import { clientLog } from '../../../utils/clientLog';
import { persisted } from '../../../core/persistence/persisted';
import { useAppStore } from '../../../store/appStore';
import { __resetTranslationHiddenLogForTests } from '../../../hooks/useTranslationTarget';

vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));

vi.mock('../../../data/memberData', () => ({
    toGroupId: () => 'hinatazaka',
    getMemberNameKanji: (n: string) => n,
    getMemberByName: (n: string) => (n === '春野 ひなた' ? { nameKanji: n } : null),
    getMemberByBlogId: () => null,
    getMemberPenlightHex: () => ['#5bbee4', '#f2a0c0'],
}));

// The photo viewer is out of scope here: a stand-in shows which photo it opened.
vi.mock('../../../core/media/PhotoDetailModal', async () => {
    const { createElement } = await import('react');
    return {
        MediaViewerModal: ({ currentIndex, sequence }: { currentIndex: number; sequence?: string }) =>
            createElement('div', { 'data-testid': 'photo-viewer', 'data-sequence': sequence }, String(currentIndex)),
    };
});

const CONTENT = {
    meta: { id: '142', member_name: '春野 ひなた', title: '春の日記 42 🌸', published_at: '2026-11-03T09:00:00Z', url: '' },
    content: { html: '<p>春が来た🌸<br><br><a href="https://example.com/more">もっと見る</a></p>' },
    images: [],
};

const props = (over: Partial<BlogReaderProps> = {}): BlogReaderProps => ({
    content: CONTENT,
    member: { id: '9901', name: '春野 ひなた' },
    blog: { id: '142', title: '春の日記 42 🌸', published_at: '2026-11-03T09:00:00Z', url: '', thumbnail: null, cached: true },
    memberBlogs: [],
    currentIndex: -1,
    loading: false,
    error: null,
    onBack: vi.fn(),
    onRetry: vi.fn(),
    onNavigate: vi.fn(),
    onMemberClick: vi.fn(),
    serviceId: 'hinatazaka46',
    ...over,
});

beforeAll(async () => { await i18n.changeLanguage('en'); });

describe('BlogReader', () => {
    it('marks the post title, member names and body as Japanese and uses the accent roles', () => {
        const { container } = render(<BlogReader {...props()} />);
        const title = screen.getByRole('heading', { level: 1 });
        expect(title).toHaveAttribute('lang', 'ja');
        for (const name of screen.getAllByRole('button', { name: '春野 ひなた' })) {
            expect(name).toHaveAttribute('lang', 'ja');
            expect(name).toHaveClass('text-accent-strong');
        }
        expect(container.querySelector('article > div[lang="ja"]')).not.toBeNull();
        expect(container.innerHTML).not.toMatch(/-group-(subtle|strong|accent)|ring-group\b/);
    });

    it('breadcrumbs a post that has no member wash', () => {
        render(<BlogReader {...props({ member: { id: '000', name: 'ポカ' } })} />);
        expect(clientLog).toHaveBeenCalledWith('blog_fallback', { target: 'wash', reason: 'mascot' });
    });

    it('sets the post in the reading type at a readable width', () => {
        const { container } = render(<BlogReader {...props()} />);
        expect(container.querySelector('article')).toHaveClass('max-w-2xl', 'px-8');
        const body = screen.getByText(/春が来た/).closest('div');
        expect(body).toHaveClass('text-reading');
        expect(body).not.toHaveClass('font-reading'); // the serif is for titles only
        expect(screen.getByRole('heading', { level: 1, name: '春の日記 42 🌸' })).toHaveClass('text-heading', 'font-reading');
    });

    it('dates the post in the app language', () => {
        const { container } = render(<BlogReader {...props()} />);
        const time = container.querySelector('time')!;
        expect(time).toHaveAttribute('dateTime', '2026-11-03T09:00:00Z');
        expect(time.textContent).toBe(formatBlogDate(new Date('2026-11-03T09:00:00Z'), 'en', 'long'));
    });

    it('goes back and opens the member timeline from the breadcrumb', () => {
        const p = props();
        render(<BlogReader {...p} />);
        fireEvent.click(screen.getByRole('button', { name: 'Back to latest blogs' }));
        fireEvent.click(screen.getAllByRole('button', { name: '春野 ひなた' })[0]);
        expect(p.onBack).toHaveBeenCalledTimes(1);
        expect(p.onMemberClick).toHaveBeenCalledTimes(1);
    });

    it('shows a translated error with a retry instead of the raw message', () => {
        const p = props({ content: null, error: 'Failed to fetch blog content: 500' });
        render(<BlogReader {...p} />);
        const alert = screen.getByRole('alert');
        expect(alert).toHaveTextContent('This post could not be loaded');
        expect(alert).not.toHaveTextContent('Failed to fetch');
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
        expect(p.onRetry).toHaveBeenCalledTimes(1);
    });

    it('announces loading', async () => {
        render(<BlogReader {...props({ content: null, loading: true })} />);
        expect(await screen.findByRole('status', { name: 'Loading post...' })).toHaveTextContent('Loading post...');
    });

    it('paints the member penlight wash from member data through CSS variables', () => {
        const { container } = render(<BlogReader {...props()} />);
        const wash = container.querySelector('.bg-member-wash') as HTMLElement;
        expect(wash).toHaveAttribute('aria-hidden', 'true');
        expect(wash.style.getPropertyValue('--ds-member-wash-1')).toBe('#5bbee4');
        expect(wash.style.getPropertyValue('--ds-member-wash-2')).toBe('#f2a0c0');
        // The gradients come from the utility, not from an inline style or stylesheet.
        expect(container.querySelector('style')).toBeNull();
        expect(container.querySelector('[style*="gradient"]')).toBeNull();
    });

    it('paints no wash for the mascot', () => {
        const { container } = render(<BlogReader {...props({ member: { id: '000', name: 'ポカ' } })} />);
        const wash = container.querySelector('.bg-member-wash') as HTMLElement;
        expect(wash.getAttribute('style')).toBeNull();
    });

    it('keeps the rail column even before the member post list arrives', () => {
        const { container } = render(<BlogReader {...props()} />);
        expect(container.querySelector('.w-14.shrink-0')).not.toBeNull();
    });
});

describe('BlogReader translate with a failing cache read', () => {
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); useAppStore.setState({ translationEnabled: false }); });

    it('treats the failed read as a miss, logs it and still calls the translate API', async () => {
        useAppStore.setState({ translationEnabled: true });
        vi.spyOn(persisted, 'getTranslations').mockRejectedValue(new TypeError('Failed to fetch'));
        vi.spyOn(persisted, 'putTranslations').mockResolvedValue(undefined);
        const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true, translations: ['spring'] }) });
        vi.stubGlobal('fetch', fetchMock);
        render(<BlogReader {...props()} />);
        fireEvent.click(screen.getByRole('button', { name: /translate/i }));
        await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/translation/translate', expect.anything()));
        expect(clientLog).toHaveBeenCalledWith('translation_batch_failed', { count: 1, error_type: 'typeerror', caller: 'blog' });
    });
});

describe('BlogReader translate with a late answer', () => {
    const KEY = 'translation:blog:hinatazaka46:142:en';
    /** One line per paragraph of CONTENT. */
    const SPRING = ['Spring is here', 'Read more'];
    const NEXT_POST: Partial<BlogReaderProps> = {
        blog: { id: '143', title: '夏の日記 🌻', published_at: '2026-11-04T09:00:00Z', url: '', thumbnail: null, cached: true },
        content: {
            ...CONTENT,
            meta: { ...CONTENT.meta, id: '143', title: '夏の日記 🌻' },
            content: { html: '<p>夏が来た🌻</p>' },
        },
    };
    let put: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        useAppStore.setState({ translationEnabled: true, translationTargetLanguage: 'en' });
        vi.spyOn(persisted, 'getTranslations').mockResolvedValue({});
        put = vi.spyOn(persisted, 'putTranslations').mockResolvedValue(undefined);
    });
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        useAppStore.setState({ translationEnabled: false, translationTargetLanguage: null });
    });

    /** A translate API that answers only when told to, and rejects an aborted request as fetch does. */
    function mockSlowFetch() {
        let answer!: (res: unknown) => void;
        const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise((resolve, reject) => {
            answer = resolve;
            init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }));
        vi.stubGlobal('fetch', fetchMock);
        return { fetchMock, answer: (res: unknown) => answer(res) };
    }

    const translated = (...translations: string[]) => ({ ok: true, json: async () => ({ ok: true, translations }) });
    const settle = () => new Promise<void>((r) => setTimeout(r, 0));
    const translateButton = () => screen.getByRole('button', { name: 'Translate' });

    it.each([
        ['hit', { [KEY]: JSON.stringify(SPRING) } as Record<string, string>],
        ['miss', {} as Record<string, string>],
    ])('ignores a late cache %s once another post is shown, and pays for nothing', async (_name, cached) => {
        const { fetchMock } = mockSlowFetch();
        let release!: (m: Record<string, string>) => void;
        vi.mocked(persisted.getTranslations).mockImplementationOnce(() => new Promise((r) => { release = r; }));
        const { container, rerender } = render(<BlogReader {...props()} />);
        fireEvent.click(translateButton());
        rerender(<BlogReader {...props(NEXT_POST)} />);
        await act(async () => { release(cached); await settle(); });

        expect(container.querySelector('.blog-translation-inline')).toBeNull();
        expect(translateButton()).toBeEnabled();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('does not show a late translation on another post, but caches it under its own key', async () => {
        const { fetchMock, answer } = mockSlowFetch();
        const { container, rerender } = render(<BlogReader {...props()} />);
        fireEvent.click(translateButton());
        await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
        rerender(<BlogReader {...props(NEXT_POST)} />);
        await act(async () => { answer(translated(...SPRING)); await settle(); });

        expect(put).toHaveBeenCalledWith({ [KEY]: JSON.stringify(SPRING) });
        expect(container.querySelector('.blog-translation-inline')).toBeNull();
        expect(translateButton()).toBeEnabled();
    });

    it('does not show a late translation under a new language', async () => {
        const { fetchMock, answer } = mockSlowFetch();
        const { container } = render(<BlogReader {...props()} />);
        fireEvent.click(translateButton());
        await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
        act(() => { useAppStore.setState({ translationTargetLanguage: 'zh-TW' }); });
        await act(async () => { answer(translated(...SPRING)); await settle(); });

        expect(put).toHaveBeenCalledWith({ [KEY]: JSON.stringify(SPRING) });
        expect(container.querySelector('.blog-translation-inline')).toBeNull();
        expect(translateButton()).toBeEnabled();
        expect(fetchMock).toHaveBeenCalledOnce();
    });

    it('does not show a late failure under a new language', async () => {
        const { fetchMock, answer } = mockSlowFetch();
        render(<BlogReader {...props()} />);
        fireEvent.click(translateButton());
        await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
        act(() => { useAppStore.setState({ translationTargetLanguage: 'zh-TW' }); });
        await act(async () => {
            answer({ ok: false, status: 502, json: async () => ({ code: 'incomplete' }) });
            await settle();
        });

        expect(translateButton()).toBeEnabled();
    });

    it('shows a cached translation after a failure', async () => {
        const { fetchMock, answer } = mockSlowFetch();
        const { container } = render(<BlogReader {...props()} />);
        fireEvent.click(translateButton());
        await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
        await act(async () => {
            answer({ ok: false, status: 502, json: async () => ({ code: 'incomplete' }) });
            await settle();
        });
        vi.mocked(persisted.getTranslations).mockResolvedValue({ [KEY]: JSON.stringify(SPRING) });
        fireEvent.click(screen.getByRole('button', { name: i18n.t('translation.error.failed') }));

        expect(await screen.findByRole('button', { name: i18n.t('translation.translated') })).toBeInTheDocument();
        expect(container.querySelector('span.blog-translation-inline')).toHaveTextContent('Spring is here');
        expect(fetchMock).toHaveBeenCalledOnce();
    });

    it('removes a shown translation when the language changes, and asks for nothing by itself', async () => {
        const { fetchMock, answer } = mockSlowFetch();
        const { container } = render(<BlogReader {...props()} />);
        fireEvent.click(translateButton());
        await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
        await act(async () => { answer(translated(...SPRING)); await settle(); });
        expect(container.querySelector('span.blog-translation-inline')).toHaveTextContent('Spring is here');

        await act(async () => { useAppStore.setState({ translationTargetLanguage: 'zh-TW' }); await settle(); });
        expect(container.querySelector('.blog-translation-inline')).toBeNull();
        expect(translateButton()).toBeEnabled();
        expect(fetchMock).toHaveBeenCalledOnce();
    });

    it('reuses the late answer after leaving a post and coming back, without a second request', async () => {
        const stored: Record<string, string> = {};
        vi.mocked(persisted.getTranslations).mockImplementation(async () => ({ ...stored }));
        vi.mocked(persisted.putTranslations).mockImplementation(async (items) => { Object.assign(stored, items); });
        const { fetchMock, answer } = mockSlowFetch();
        const { container, rerender } = render(<BlogReader {...props()} />);
        fireEvent.click(translateButton());
        await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
        rerender(<BlogReader {...props(NEXT_POST)} />);
        rerender(<BlogReader {...props()} />);
        await act(async () => { answer(translated(...SPRING)); await settle(); });
        expect(stored).toEqual({ [KEY]: JSON.stringify(SPRING) });

        fireEvent.click(translateButton());
        await waitFor(() => expect(container.querySelector('span.blog-translation-inline')).toHaveTextContent('Spring is here'));
        expect(fetchMock).toHaveBeenCalledOnce();
    });

    /** A translate API that gives these answers in turn; each request's body is in `bodies`. */
    function mockAnswers(...answers: unknown[]) {
        const bodies: { service: string; paragraphs: string[]; target_language: string }[] = [];
        vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
            bodies.push(JSON.parse(String(init.body)));
            return answers[bodies.length - 1];
        }));
        return bodies;
    }
    const rerunButton = () => screen.findByRole('button', { name: i18n.t('translation.rerun') });
    const shownLines = (c: HTMLElement) =>
        Array.from(c.querySelectorAll('span.blog-translation-inline')).map((s) => s.textContent);

    it('shows a cached partial translation as partial and pays for nothing by itself', async () => {
        const bodies = mockAnswers();
        vi.mocked(persisted.getTranslations).mockResolvedValue({ [KEY]: JSON.stringify(['Spring is here', '']) });
        render(<BlogReader {...props()} />);
        fireEvent.click(translateButton());

        expect(await rerunButton()).toBeInTheDocument();
        expect(screen.getByRole('button', { name: i18n.t('translation.translatedPartial') })).toBeInTheDocument();
        expect(bodies).toHaveLength(0);
    });

    it('asks again only for the missing paragraphs and stores the whole translation', async () => {
        const bodies = mockAnswers(translated('Spring is here', ''), translated('Read more'));
        const { container } = render(<BlogReader {...props()} />);
        fireEvent.click(translateButton());
        fireEvent.click(await rerunButton());

        expect(await screen.findByRole('button', { name: i18n.t('translation.translated') })).toBeInTheDocument();
        expect(bodies.map((b) => b.paragraphs)).toEqual([['春が来た🌸', 'もっと見る'], ['もっと見る']]);
        expect(shownLines(container)).toEqual(SPRING);
        expect(put).toHaveBeenLastCalledWith({ [KEY]: JSON.stringify(SPRING) });
        expect(screen.queryByRole('button', { name: i18n.t('translation.rerun') })).toBeNull();
    });

    it('asks only for the missing paragraphs of a cached partial translation', async () => {
        const bodies = mockAnswers(translated('Read more'));
        vi.mocked(persisted.getTranslations).mockResolvedValue({ [KEY]: JSON.stringify(['Spring is here', '']) });
        const { container } = render(<BlogReader {...props()} />);
        fireEvent.click(translateButton());
        fireEvent.click(await rerunButton());

        await waitFor(() => expect(shownLines(container)).toEqual(SPRING));
        expect(bodies.map((b) => b.paragraphs)).toEqual([['もっと見る']]);
    });

    it('translates into the interface language when none is chosen, and only on a click', async () => {
        useAppStore.setState({ translationTargetLanguage: null });
        const bodies = mockAnswers(translated('春天來了🌸', '看更多'));
        try {
            const { container } = render(<BlogReader {...props()} />);
            await act(async () => { await i18n.changeLanguage('zh-TW'); await settle(); });
            expect(bodies).toHaveLength(0);

            fireEvent.click(screen.getByRole('button', { name: i18n.t('translation.translate') }));
            await waitFor(() => expect(shownLines(container)).toEqual(['春天來了🌸', '看更多']));
            expect(bodies.map((b) => b.target_language)).toEqual(['zh-TW']);
            expect(put).toHaveBeenLastCalledWith({
                'translation:blog:hinatazaka46:142:zh-TW': JSON.stringify(['春天來了🌸', '看更多']),
            });

            await act(async () => { await i18n.changeLanguage('yue'); await settle(); });
            expect(shownLines(container)).toEqual([]);
            expect(bodies).toHaveLength(1);
        } finally {
            await act(async () => { await i18n.changeLanguage('en'); });
        }
    });

    it('keeps the shown lines when asking again fails, and a click tries the missing ones again', async () => {
        const bodies = mockAnswers(
            translated('Spring is here', ''),
            { ok: false, status: 503, json: async () => ({ code: 'unavailable' }) },
            translated('Read more'),
        );
        const { container } = render(<BlogReader {...props()} />);
        fireEvent.click(translateButton());
        fireEvent.click(await rerunButton());
        const failed = await screen.findByRole('button', { name: i18n.t('translation.error.failed') });
        expect(shownLines(container)).toEqual(['Spring is here']);

        fireEvent.click(failed);
        await waitFor(() => expect(shownLines(container)).toEqual(SPRING));
        expect(bodies[2].paragraphs).toEqual(['もっと見る']);
    });

    it('treats an answer with no translated paragraph as a failure and stores nothing', async () => {
        mockAnswers(translated('', ''));
        render(<BlogReader {...props()} />);
        fireEvent.click(translateButton());

        expect(await screen.findByRole('button', { name: i18n.t('translation.error.failed') })).toBeInTheDocument();
        expect(put).not.toHaveBeenCalled();
    });

    it('keeps the same post number of two groups apart', async () => {
        const bodies = mockAnswers(translated(...SPRING), translated(...SPRING));
        const first = render(<BlogReader {...props()} />);
        fireEvent.click(translateButton());
        await waitFor(() => expect(bodies).toHaveLength(1));
        first.unmount();
        render(<BlogReader {...props({ serviceId: 'sakurazaka46' })} />);
        fireEvent.click(translateButton());
        await waitFor(() => expect(bodies).toHaveLength(2));

        expect(vi.mocked(persisted.getTranslations).mock.calls.flat(2)).toEqual([
            KEY, 'translation:blog:sakurazaka46:142:en',
        ]);
    });

    it('does not use a cached translation with another number of paragraphs', async () => {
        const bodies = mockAnswers(translated(...SPRING));
        vi.mocked(persisted.getTranslations).mockResolvedValue({ [KEY]: JSON.stringify(['Spring is here']) });
        const { container } = render(<BlogReader {...props()} />);
        fireEvent.click(translateButton());

        await waitFor(() => expect(shownLines(container)).toEqual(SPRING));
        expect(bodies).toHaveLength(1);
        expect(clientLog).toHaveBeenCalledWith('blog_fallback', { target: 'translation_cache', reason: 'unusable' });
    });

    it('sends the text of every <p> of the post', async () => {
        const bodies = mockAnswers(translated('Spring', 'Summer'));
        const html = '<p>春🌸</p><p>夏🌻</p>';
        const { container } = render(<BlogReader {...props({ content: { ...CONTENT, content: { html } } })} />);
        fireEvent.click(translateButton());

        await waitFor(() => expect(shownLines(container)).toEqual(['Spring', 'Summer']));
        expect(bodies[0].paragraphs).toEqual(['春🌸', '夏🌻']);
    });

    it('sends one request for two quick clicks', async () => {
        const { fetchMock } = mockSlowFetch();
        render(<BlogReader {...props()} />);
        fireEvent.click(translateButton());
        fireEvent.click(translateButton());
        await act(settle);
        expect(fetchMock).toHaveBeenCalledOnce();
    });
});

describe('BlogReader with no translation target', () => {
    const SPRING = ['Spring is here', 'Read more'];
    let fetchMock: ReturnType<typeof vi.fn>;

    const settle = () => new Promise<void>((r) => setTimeout(r, 0));
    const translateButton = () => screen.queryByRole('button', { name: i18n.t('translation.translate') });
    const hiddenLogs = () => vi.mocked(clientLog).mock.calls.filter(([event]) => event === 'translation_hidden');

    beforeEach(async () => {
        __resetTranslationHiddenLogForTests();
        vi.mocked(clientLog).mockClear();
        useAppStore.setState({ translationEnabled: true, translationTargetLanguage: null });
        vi.spyOn(persisted, 'getTranslations').mockResolvedValue({});
        vi.spyOn(persisted, 'putTranslations').mockResolvedValue(undefined);
        fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true, translations: SPRING }) });
        vi.stubGlobal('fetch', fetchMock);
        await i18n.changeLanguage('ja');
    });
    afterEach(async () => {
        // The reader is still mounted here.
        await act(async () => { await i18n.changeLanguage('en'); });
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        useAppStore.setState({ translationEnabled: false, translationTargetLanguage: null });
    });

    it('shows no Translate button under a Japanese interface with no language chosen, and asks for nothing', async () => {
        render(<BlogReader {...props()} />);
        await act(settle);
        expect(translateButton()).toBeNull();
        expect(persisted.getTranslations).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('a language chosen in Settings brings the button back, and is the one asked for', async () => {
        const { container } = render(<BlogReader {...props()} />);
        expect(translateButton()).toBeNull();

        act(() => { useAppStore.setState({ translationTargetLanguage: 'en' }); });
        fireEvent.click(translateButton()!);
        await waitFor(() => expect(container.querySelector('span.blog-translation-inline')).toHaveTextContent('Spring is here'));
        const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(JSON.parse(String(init.body))).toMatchObject({ type: 'blog_full', target_language: 'en' });
    });

    it('a change to a Japanese interface takes the shown translation and the button away', async () => {
        await i18n.changeLanguage('zh-TW');
        const { container } = render(<BlogReader {...props()} />);
        fireEvent.click(translateButton()!);
        await waitFor(() => expect(container.querySelector('span.blog-translation-inline')).toHaveTextContent('Spring is here'));

        await act(async () => { await i18n.changeLanguage('ja'); await settle(); });
        expect(container.querySelector('.blog-translation-inline')).toBeNull();
        expect(translateButton()).toBeNull();
        expect(screen.queryByRole('button', { name: i18n.t('translation.translated') })).toBeNull();
        expect(fetchMock).toHaveBeenCalledOnce();
    });

    it('logs the hidden button once per run, and only once a post is shown', () => {
        const first = render(<BlogReader {...props({ content: null, loading: true })} />);
        expect(hiddenLogs()).toEqual([]);
        first.rerender(<BlogReader {...props()} />);
        expect(hiddenLogs()).toEqual([['translation_hidden', { surface: 'blog', reason: 'no_target' }]]);
        first.unmount();
        render(<BlogReader {...props()} />);
        expect(hiddenLogs()).toHaveLength(1);
    });

    it.each<[string, () => void]>([
        ['translation is off', () => useAppStore.setState({ translationEnabled: false })],
        ['a language is chosen', () => useAppStore.setState({ translationTargetLanguage: 'zh-TW' })],
    ])('does not log it while %s', (_name, arrange) => {
        arrange();
        render(<BlogReader {...props()} />);
        expect(hiddenLogs()).toEqual([]);
    });
});

describe('BlogReader from the keyboard', () => {
    const PHOTOS = {
        ...CONTENT,
        content: {
            html: '<p>桜🌸<br><img src="https://example.com/a.jpg" alt="一枚目">'
                + '<a href="https://example.com/photo"><img src="https://example.com/b.jpg" alt="二枚目"></a>'
                + '<a href="https://example.com/more">もっと見る<img src="https://example.com/c.jpg" alt="三枚目"></a></p>',
        },
    };

    it('gives every photo a named tab stop', () => {
        render(<BlogReader {...props({ content: PHOTOS })} />);
        const photos = screen.getAllByRole('button', { name: 'Open photo' });
        expect(photos.map((p) => p.getAttribute('alt'))).toEqual(['一枚目', '二枚目', '三枚目']);
        for (const photo of photos) expect(photo).toHaveAttribute('tabindex', '0');
    });

    it('keeps a link around only a photo reachable: the link opens its page, the photo the viewer', async () => {
        const open = vi.spyOn(window, 'open').mockReturnValue(null);
        const user = userEvent.setup();
        render(<BlogReader {...props({ content: PHOTOS })} />);
        const [first, linked] = screen.getAllByRole('button', { name: 'Open photo' });
        first.focus();
        await user.tab();
        // Named by the photo's own alt, not by the photo's action.
        expect(screen.getByRole('link', { name: '二枚目' })).toHaveFocus();
        await user.keyboard('{Enter}');
        expect(open).toHaveBeenCalledWith('https://example.com/photo', '_blank', 'noopener,noreferrer');
        expect(screen.queryByTestId('photo-viewer')).toBeNull();

        await user.tab();
        expect(linked).toHaveFocus();
        await user.keyboard('{Enter}');
        expect(screen.getByTestId('photo-viewer')).toHaveTextContent('1');
        expect(open).toHaveBeenCalledTimes(1);
        open.mockRestore();
    });

    it('names a link around a photo with no alt by its address', () => {
        const noAlt = { ...CONTENT, content: { html: '<p><a href="https://example.com/photo"><img src="https://example.com/b.jpg"></a></p>' } };
        render(<BlogReader {...props({ content: noAlt })} />);
        expect(screen.getByRole('link', { name: 'https://example.com/photo' })).toBeInTheDocument();
    });

    it.each(['Enter', ' '])('opens the focused photo with %j', (key) => {
        render(<BlogReader {...props({ content: PHOTOS })} />);
        expect(fireEvent.keyDown(screen.getByAltText('二枚目'), { key })).toBe(false);
        expect(screen.getByTestId('photo-viewer')).toHaveTextContent('1');
    });

    it('keeps the photos operable when the search terms rebuild the post', () => {
        const { rerender } = render(<BlogReader {...props({ content: PHOTOS })} />);
        rerender(<BlogReader {...props({ content: PHOTOS, readingTerms: ['桜'], matchedTerms: ['桜'] })} />);
        expect(screen.getAllByRole('button', { name: 'Open photo' })).toHaveLength(3);
    });

    it('moves focus to the title once the post is shown, if nothing holds it', () => {
        const { rerender } = render(<BlogReader {...props({ content: null, loading: true })} />);
        expect(document.body).toHaveFocus();
        rerender(<BlogReader {...props()} />);
        expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
    });

    it('leaves focus on a control that holds it', () => {
        const { rerender } = render(<BlogReader {...props({ content: null, loading: true })} />);
        const back = screen.getByRole('button', { name: 'Back to latest blogs' });
        back.focus();
        rerender(<BlogReader {...props()} />);
        expect(back).toHaveFocus();
    });
});

describe('BlogReader search highlight', () => {
    const realScrollIntoView = Element.prototype.scrollIntoView;
    beforeAll(() => { Element.prototype.scrollIntoView = vi.fn(); });
    afterAll(() => { Element.prototype.scrollIntoView = realScrollIntoView; });

    // The check-1 payload of audit lead post-sanitize-search-highlight-markup-injection: the
    // server sanitizer keeps an <img> alt as escaped text that looks like markup.
    const HOSTILE = {
        ...CONTENT,
        content: {
            html: '<p>今日は桜を見に行きました。<img src="/api/blogs/image?service=hinatazaka46&amp;blog_id=142&amp;filename=img_0.jpg" alt="&gt;XSSTERM&lt;img src=x onerror=globalThis.__xss=1&gt;"/></p>',
        },
    };

    it('never turns attribute text into markup', () => {
        const { container } = render(
            <BlogReader {...props({ content: HOSTILE, searchQuery: '桜', matchedTerms: ['桜', 'XSSTERM'] })} />,
        );
        expect(container.querySelector('[onerror]')).toBeNull();
        const imgs = container.querySelectorAll('article img');
        expect(imgs).toHaveLength(1);
        expect(imgs[0].getAttribute('alt')).toBe('>XSSTERM<img src=x onerror=globalThis.__xss=1>');
        expect(Array.from(container.querySelectorAll('mark')).map((m) => m.textContent)).toEqual(['桜']);
    });

    it('keeps a forged mark in the post as text', () => {
        const forged = { ...CONTENT, content: { html: '<p>&lt;mark&gt;XSSTERM&lt;/mark&gt; 春</p>' } };
        const { container } = render(<BlogReader {...props({ content: forged })} />);
        expect(container.querySelector('mark')).toBeNull();
        expect(container.querySelector('article p')!.textContent).toBe('<mark>XSSTERM</mark> 春');
    });

    it('marks exact and reading matches with their classes', () => {
        const { container } = render(
            <BlogReader {...props({ searchQuery: '春', matchedTerms: ['春', 'もっと'], readingTerms: ['もっと'] })} />,
        );
        const marks = (selector: string) => Array.from(container.querySelectorAll(selector)).map((m) => m.textContent);
        expect(marks('mark.search-highlight:not(.reading)')).toEqual(['春']);
        expect(marks('mark.search-highlight.reading')).toEqual(['もっと']);
    });
});

describe('BlogReader links', () => {
    let open: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
        open = vi.spyOn(window, 'open').mockReturnValue(null);
        vi.mocked(clientLog).mockClear();
    });
    afterEach(() => open.mockRestore());

    const LINKS = {
        ...CONTENT,
        content: {
            html: '<p><a href="https://example.com/more">web</a> <a href="mailto:a@example.com">mail</a> '
                + '<a href="/api/blogs/image?service=hinatazaka46&amp;blog_id=1&amp;filename=img_0.jpg">local</a> '
                + '<a href="https://example.com/photo"><img src="/api/blogs/image?service=hinatazaka46&amp;blog_id=142&amp;filename=img_0.jpg" alt="photo"></a></p>',
        },
    };

    it('opens a web link in the browser and never navigates the window', () => {
        render(<BlogReader {...props({ content: LINKS })} />);
        expect(fireEvent.click(screen.getByRole('link', { name: 'web' }))).toBe(false);
        expect(open).toHaveBeenCalledWith('https://example.com/more', '_blank', 'noopener,noreferrer');
        expect(clientLog).toHaveBeenCalledWith('external_link', { surface: 'blog_post', outcome: 'opened' });
    });

    it('does nothing for a link that is not a web page', () => {
        // The sanitizer has already dropped the href of a mailto: link, so the anchor is inert;
        // a click must still never navigate the window.
        render(<BlogReader {...props({ content: LINKS })} />);
        expect(fireEvent.click(screen.getByText('mail'))).toBe(false);
        expect(open).not.toHaveBeenCalled();
        expect(clientLog).toHaveBeenCalledWith('external_link', { surface: 'blog_post', outcome: 'blocked', reason: 'invalid' });
    });

    it('leaves a link to the local image endpoint inert', () => {
        // Only <img src> may keep the app-relative cached-image URL; an anchor to it has no href
        // (it would resolve to a 404 on the official site), so a click opens nothing and never
        // navigates the window.
        render(<BlogReader {...props({ content: LINKS })} />);
        expect(screen.getByText('local')).not.toHaveAttribute('href');
        expect(fireEvent.click(screen.getByText('local'))).toBe(false);
        expect(open).not.toHaveBeenCalled();
    });

    it('opens the photo viewer for a linked image instead of the link', () => {
        render(<BlogReader {...props({ content: LINKS })} />);
        expect(fireEvent.click(screen.getByAltText('photo'))).toBe(false);
        expect(open).not.toHaveBeenCalled();
        expect(screen.getByTestId('photo-viewer')).toHaveTextContent('0');
        // The photos of one post are in reading order, not a timeline.
        expect(screen.getByTestId('photo-viewer')).toHaveAttribute('data-sequence', 'reading');
    });

    it('opens a middle-clicked web link in the browser', () => {
        render(<BlogReader {...props({ content: LINKS })} />);
        const event = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 });
        expect(fireEvent(screen.getByRole('link', { name: 'web' }), event)).toBe(false);
        expect(open).toHaveBeenCalledTimes(1);
    });
});

describe('BlogReader with a post that is not in the member\'s list', () => {
    const listed = (id: string) => ({ id, title: `春の日記 ${id} 🌸`, published_at: '2026-11-03T09:00:00Z', url: '', thumbnail: null, cached: true });

    it('offers no older / newer and no position while it fails, and both once it is loaded and listed', () => {
        const onNavigate = vi.fn();
        const failed = props({
            content: null, error: 'load_failed', onNavigate, currentIndex: -1, memberBlogs: [listed('143'), listed('141')],
        });
        const { rerender } = render(<BlogReader {...failed} />);
        expect(screen.getByRole('alert')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Older post/ })).toBeNull();
        expect(screen.queryByRole('button', { name: /Newer post/ })).toBeNull();
        expect(screen.queryByText(/^\d+\/\d+$/)).toBeNull();
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(onNavigate).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { name: 'Back to latest blogs' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();

        rerender(<BlogReader {...failed} content={CONTENT} error={null} currentIndex={1} memberBlogs={[listed('143'), listed('142'), listed('141')]} />);
        expect(screen.getByText('2/3')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: /Older post/ }));
        expect(onNavigate).toHaveBeenLastCalledWith(expect.objectContaining({ id: '141' }));
        fireEvent.click(screen.getByRole('button', { name: /Newer post/ }));
        expect(onNavigate).toHaveBeenLastCalledWith(expect.objectContaining({ id: '143' }));
    });
});
