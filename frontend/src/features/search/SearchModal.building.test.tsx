import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRef } from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { useAppStore } from '../../store/appStore';
import { SearchModal, type SearchModalHandle } from './SearchModal';

const BANNER = /Search index is still being generated/;
const answer = (extra: object = {}) => ({ query: 'おはよう', normalized_query: 'おはよう', total_count: 0, has_more: false, results: [], ...extra });
const json = (body: unknown) => Promise.resolve({ ok: true, status: 200, json: async () => body });

/** Stubs fetch: `status` and `search` answer the n-th call (from 1) of their route. */
function stubFetch(status: (n: number) => unknown, search: (n: number) => unknown) {
  const calls = { status: 0, search: 0 };
  vi.stubGlobal('fetch', vi.fn((url: string) => {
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
