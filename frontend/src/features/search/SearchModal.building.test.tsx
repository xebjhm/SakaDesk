import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRef } from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import i18n from '../../i18n';
import { INLINE_TOAST_MS } from '../../core/common/useInlineToast';
import { useAppStore } from '../../store/appStore';
import { SearchModal, type SearchModalHandle } from './SearchModal';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
vi.mock('../../design/primitives', async (orig) => ({ ...(await orig<typeof import('../../design/primitives')>()), announce: vi.fn() }));
import { clientLog } from '../../utils/clientLog';
import { announce } from '../../design/primitives';

const BANNER = /Search index is still being generated/;
const answer = (extra: object = {}) => ({ query: 'おはよう', normalized_query: 'おはよう', total_count: 0, has_more: false, results: [], ...extra });
const json = (body: unknown) => Promise.resolve({ ok: true, status: 200, json: async () => body });

/** Stubs fetch: `status`, `search` and `rebuild` answer the n-th call (from 1) of their route. */
function stubFetch(
  status: (n: number) => unknown,
  search: (n: number) => unknown,
  rebuild: (n: number) => unknown = () => json({ status: 'started' }),
) {
  const calls = { status: 0, search: 0, rebuild: 0 };
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    if (url === '/api/search/rebuild') return rebuild(++calls.rebuild);
    if (url === '/api/search/status') return status(++calls.status);
    if (url.startsWith('/api/search?')) return search(++calls.search);
    return json({});
  }));
  return calls;
}

async function openDialog() {
  const ref = createRef<SearchModalHandle>();
  render(<SearchModal ref={ref} />);
  await act(async () => ref.current!.open());
  return screen.getByRole('combobox');
}

describe('SearchModal while the index is built', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    useAppStore.setState({ activeService: 'hinatazaka46', selectedServices: ['hinatazaka46'] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('follows a build that started after it opened, then clears the banner and searches again', async () => {
    let endBuild: () => void = () => {};
    const calls = stubFetch(
      (n) => (n === 1 ? json({ is_building: false }) : new Promise((resolve) => { endBuild = () => resolve(json({ is_building: false })); })),
      (n) => json(answer({ is_building: n === 1 })),
    );
    const input = await openDialog();
    fireEvent.change(input, { target: { value: 'おはよう' } });
    expect(await screen.findByText(BANNER)).toBeInTheDocument();
    await waitFor(() => expect(calls.status).toBe(2));
    await act(async () => endBuild());
    await waitFor(() => expect(screen.queryByText(BANNER)).toBeNull());
    await waitFor(() => expect(calls.search).toBe(2));
    expect(await screen.findByText('No results found')).toBeInTheDocument();
  });

  it('repeats the search once only when every search reports a new build', async () => {
    const calls = stubFetch(() => json({ is_building: false }), () => json(answer({ is_building: true })));
    const input = await openDialog();
    fireEvent.change(input, { target: { value: 'おはよう' } });
    await waitFor(() => expect(calls.search).toBe(2));
    await waitFor(() => expect(calls.status).toBe(3));
    await act(() => new Promise((r) => setTimeout(r, 400))); // past the debounce of a third search
    expect(calls.search).toBe(2);
    expect(screen.queryByText(BANNER)).toBeNull();
  });

  it.each([
    ['an HTTP 500', () => Promise.resolve({ ok: false, status: 500, json: async () => ({ code: 'internal_error' }) })],
    ['a lost connection', () => Promise.reject(new TypeError('offline'))],
  ])('keeps the banner and asks again after %s during a build', async (_name, failure) => {
    vi.useFakeTimers();
    const calls = stubFetch(
      (n) => (n === 1 ? json({ is_building: true }) : n === 2 ? failure() : json({ is_building: false })),
      () => json(answer()),
    );
    await openDialog();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText(BANNER)).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(calls.status).toBe(2);
    expect(screen.getByText(BANNER)).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(calls.status).toBe(3);
    expect(screen.queryByText(BANNER)).toBeNull();
  });

  it('shows a failed search as an error, not as no results', async () => {
    stubFetch(() => json({ is_building: false }), () => Promise.resolve({ ok: false, status: 500, json: async () => ({ code: 'search_failed' }) }));
    const input = await openDialog();
    fireEvent.change(input, { target: { value: 'おはよう ライブ' } });
    expect(await screen.findByText('Search failed. Try again.')).toBeInTheDocument();
    expect(screen.queryByText('No results found')).toBeNull();
  });
});

describe('SearchModal while a failed build waits for its next try', () => {
  const waitingStatus = { is_building: false, detail_code: 'search_index_waiting', retry_in_s: 40 };
  const refused = () => Promise.resolve({ ok: false, status: 503, json: async () => ({ code: 'search_index_waiting' }) });
  const notice = () => screen.queryByText(i18n.t('search.indexWaiting'));
  const rebuildButton = () => screen.getByRole('button', { name: i18n.t('search.rebuildIndex') });
  const type = (input: HTMLElement) => fireEvent.change(input, { target: { value: 'おはよう' } });
  const pass = async (ms: number) => {
    await act(() => vi.advanceTimersByTimeAsync(ms));
    await act(() => vi.advanceTimersByTimeAsync(0)); // the answers to what an effect has asked
  };

  beforeEach(() => {
    vi.useFakeTimers();
    Element.prototype.scrollIntoView = vi.fn();
    useAppStore.setState({ activeService: 'hinatazaka46', selectedServices: ['hinatazaka46'] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('says so calmly, and repeats the refused search when the wait is over', async () => {
    const calls = stubFetch(
      (n) => json(n === 2 ? waitingStatus : { is_building: false }),
      (n) => (n === 1 ? refused() : json(answer())),
    );
    const input = await openDialog();
    await pass(0);
    expect(notice()).toBeNull();
    type(input);
    await pass(300);
    expect(notice()).toBeInTheDocument();
    expect(screen.queryByText(i18n.t('search.searchFailed'))).toBeNull();
    expect(screen.queryByText(i18n.t('search.noResults'))).toBeNull();
    await pass(39_000);
    expect(calls.search).toBe(1);
    await pass(1_000);
    expect(notice()).toBeNull();
    await pass(300);
    expect(calls.search).toBe(2);
    expect(screen.getByText(i18n.t('search.noResults'))).toBeInTheDocument();
  });

  it('shows the notice on opening, and keeps it while an older index still answers', async () => {
    stubFetch(() => json(waitingStatus), () => json(answer()));
    const input = await openDialog();
    await pass(0);
    expect(notice()).toBeInTheDocument();
    type(input);
    await pass(300);
    expect(notice()).toBeInTheDocument();
    expect(screen.getByText(i18n.t('search.noResults'))).toBeInTheDocument();
  });

  it('rebuilds on request, follows the build and searches again', async () => {
    let pressed = false;
    let checks = 0;
    const calls = stubFetch(
      () => json(pressed ? { is_building: ++checks === 1 } : waitingStatus),
      () => (pressed ? json(answer()) : refused()),
      () => { pressed = true; return json({ status: 'started' }); },
    );
    const input = await openDialog();
    type(input);
    await pass(300);
    fireEvent.click(rebuildButton());
    await pass(0);
    expect(calls.rebuild).toBe(1);
    expect(screen.getByText(BANNER)).toBeInTheDocument();
    expect(notice()).toBeNull();
    expect(input).toHaveFocus();
    await pass(3000);
    expect(screen.queryByText(BANNER)).toBeNull();
    await pass(300);
    expect(calls.search).toBe(2);
    expect(screen.getByText(i18n.t('search.noResults'))).toBeInTheDocument();
  });

  it('keeps the notice when the rebuild cannot be started', async () => {
    const calls = stubFetch(() => json(waitingStatus), refused, () => Promise.resolve({ ok: false, status: 500, json: async () => ({}) }));
    const input = await openDialog();
    type(input);
    await pass(300);
    fireEvent.click(rebuildButton());
    await pass(0);
    expect(calls.rebuild).toBe(1);
    expect(notice()).toBeInTheDocument();
    expect(rebuildButton()).toBeEnabled();
    expect(screen.getByText(i18n.t('search.rebuildFailed'))).toBeInTheDocument();
    await pass(INLINE_TOAST_MS);
    expect(screen.queryByText(i18n.t('search.rebuildFailed'))).toBeNull();
  });

  it('says nothing about a rebuild that fails after search was closed', async () => {
    let fail!: () => void;
    stubFetch(() => json(waitingStatus), refused, () => new Promise((_resolve, reject) => { fail = () => reject(new TypeError('offline')); }));
    const input = await openDialog();
    type(input);
    await pass(300);
    fireEvent.click(rebuildButton());
    await pass(0);
    vi.mocked(announce).mockClear();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fail();
    await pass(0);
    expect(clientLog).toHaveBeenCalledWith('dialog_load', { surface: 'search_status', outcome: 'error', reason: 'failed' });
    expect(announce).not.toHaveBeenCalled();
  });
});

describe('SearchModal when nothing is found', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    useAppStore.setState({ activeService: 'hinatazaka46', selectedServices: ['hinatazaka46'] });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('names "Include unread" while unread messages are left out, and only then', async () => {
    const unreadHint = i18n.t('search.noResultsUnreadHint', { option: i18n.t('search.includeUnread') });
    const plainHint = i18n.t('search.noResultsHint');
    stubFetch(() => json({ is_building: false }), () => json(answer()));
    const input = await openDialog();
    fireEvent.change(input, { target: { value: 'おはよう' } });
    expect(await screen.findByText(unreadHint)).toBeInTheDocument();
    expect(screen.queryByText(plainHint)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: i18n.t('search.filters') }));
    fireEvent.click(screen.getByLabelText(i18n.t('search.includeUnread')));
    expect(await screen.findByText(plainHint)).toBeInTheDocument();
    expect(screen.queryByText(unreadHint)).toBeNull();
  });

  it('keeps the plain hint for a search in blogs only', async () => {
    stubFetch(() => json({ is_building: false }), () => json(answer()));
    const input = await openDialog();
    fireEvent.click(screen.getByRole('button', { name: i18n.t('search.filters') }));
    fireEvent.click(screen.getByRole('button', { name: i18n.t('search.contentMessages') }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: i18n.t('search.contentBlogs') }));
    fireEvent.change(input, { target: { value: 'おはよう' } });
    expect(await screen.findByText(i18n.t('search.noResultsHint'))).toBeInTheDocument();
  });
});
