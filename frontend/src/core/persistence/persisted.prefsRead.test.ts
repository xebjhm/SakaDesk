import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));

const BUNDLE = 'sakadesk-app-state';
const SAVED = { [BUNDLE]: '{"state":{"favorites":{"hinatazaka46":["架空 花🌸"]}},"version":4}', language: 'ja' };

type Answer = { status: number; body?: unknown } | Error | 'malformed';

const respond = (answer: Answer): Promise<Response> => {
  if (answer instanceof Error) return Promise.reject(answer);
  if (answer === 'malformed') {
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.reject(new SyntaxError('bad json')) } as Response);
  }
  const { status, body = {} } = answer;
  return Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(body) } as Response);
};

/** Fresh modules on a stubbed fetch. The last answer of each list repeats. */
async function setup(reads: Answer[], writes: Answer[] = [{ status: 200 }]) {
  const patches: Array<{ body: Record<string, unknown>; keepalive: boolean }> = [];
  let readCount = 0;
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    // A backend that has not taken over the old localStorage values yet.
    if (url.endsWith('/migrate')) return respond({ status: 200, body: { migrated: false } });
    if (url.endsWith('/conversation-all')) return respond({ status: 200 });
    if (init?.method === 'PATCH') {
      const answer = writes[Math.min(patches.length, writes.length - 1)];
      patches.push({ body: JSON.parse(init.body as string), keepalive: init.keepalive === true });
      return respond(answer);
    }
    const answer = reads[Math.min(readCount, reads.length - 1)];
    readCount += 1;
    return respond(answer);
  }));
  const { persisted, PREFS_RETRY_DELAYS_MS, PREFS_RETRY_MAX_MS, PREFS_RETRY_MIN_GAP_MS } = await import('./persisted');
  const { clientLog } = await import('../../utils/clientLog');
  vi.mocked(clientLog).mockClear();
  return { persisted, delays: PREFS_RETRY_DELAYS_MS, slowMs: PREFS_RETRY_MAX_MS, gapMs: PREFS_RETRY_MIN_GAP_MS, log: vi.mocked(clientLog), patches, readCount: () => readCount };
}

/** Every retry loop started by a test: its visibility listener must not outlive the test. */
const cancels: Array<() => void> = [];

function becomeVisible() {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  cancels.splice(0).forEach((cancel) => cancel());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a failed prefs read never unlocks writing', () => {
  it.each<[string, Answer]>([
    ['a network error', new TypeError('Failed to fetch')],
    ['a 500 answer', { status: 500, body: { detail: 'db' } }],
    ['a malformed body', 'malformed'],
    ['a body that is not an object', { status: 200, body: null }],
  ])('%s: resolves false, and no write is sent by the debounce or on hide', async (_name, answer) => {
    const { persisted, patches, log } = await setup([answer]);
    expect(await persisted.hydratePrefs()).toBe(false);
    expect(persisted.prefsReady()).toBe(false);
    persisted.setPref(BUNDLE, 'defaults');
    await vi.advanceTimersByTimeAsync(60_000);
    persisted.flushNow();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(patches).toEqual([]);
    expect(log).toHaveBeenCalledWith('conv_hydrate_retry', expect.objectContaining({ kind: 'prefs', index: 1 }));
    expect(log).toHaveBeenCalledWith('conv_write_failed', { kind: 'prefs', phase: 'hide', count: 1, reason: 'not_loaded' });
  });

  it('an empty answer is a successful read: writes are sent', async () => {
    const { persisted, patches } = await setup([{ status: 200, body: {} }]);
    expect(persisted.prefsReady()).toBe(false);
    expect(await persisted.hydratePrefs()).toBe(true);
    expect(persisted.prefsReady()).toBe(true);
    persisted.setPref('language', 'ja');
    await vi.advanceTimersByTimeAsync(300);
    expect(patches.map((p) => p.body)).toEqual([{ language: 'ja' }]);
  });

  it('retries with backoff; a later success loads the saved bundle over a held one', async () => {
    const { persisted, patches, log, delays } = await setup([{ status: 500 }, { status: 503 }, { status: 200, body: SAVED }]);
    await persisted.hydratePrefs();
    const onLoaded = vi.fn();
    cancels.push(persisted.retryPrefs(onLoaded));
    persisted.setPref(BUNDLE, 'defaults');
    persisted.setPref('voice_volume', '0.4'); // the backend has no value for this key

    await vi.advanceTimersByTimeAsync(delays[0]);
    expect(onLoaded).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(delays[1]);
    expect(onLoaded).toHaveBeenCalledTimes(1);
    expect(persisted.getPref(BUNDLE, null)).toBe(SAVED[BUNDLE]);
    expect(persisted.getPref('language', 'en')).toBe('ja');
    expect(log).toHaveBeenCalledWith('conv_hydrate_recovered', { kind: 'prefs', count: 3, written: 1, dropped: 1 });

    await vi.advanceTimersByTimeAsync(300);
    expect(patches.map((p) => p.body)).toEqual([{ voice_volume: '0.4' }]);
  });

  it('a value the user changed meanwhile wins over the saved one, and is sent; the rest takes the saved values', async () => {
    const saved = { ...SAVED, video_volume: '0.8', celebrated_milestones: { 'room🌸': ['m100'] }, first_sync_celebrated_at: '2024-01-01' };
    const { persisted, patches, delays } = await setup([{ status: 500 }, { status: 200, body: saved }]);
    await persisted.hydratePrefs();
    cancels.push(persisted.retryPrefs(vi.fn()));
    persisted.setPref('language', 'yue');
    // Built on the empty cache by the app itself, not chosen: the saved values stay.
    persisted.setPref('celebrated_milestones', {});
    persisted.setPref('first_sync_celebrated_at', '2026-01-01');
    await vi.advanceTimersByTimeAsync(delays[0]);
    expect(persisted.getPref('language', 'en')).toBe('yue');
    expect(persisted.getPref('video_volume', null)).toBe('0.8');
    expect(persisted.getPref('celebrated_milestones', null)).toEqual(saved.celebrated_milestones);
    expect(persisted.getPref('first_sync_celebrated_at', null)).toBe('2024-01-01');
    await vi.advanceTimersByTimeAsync(300);
    expect(patches.map((p) => p.body)).toEqual([{ language: 'yue' }]);
  });

  it('is reported from the second failure until a read succeeds', async () => {
    const { persisted, delays } = await setup([{ status: 500 }, { status: 500 }, { status: 200, body: SAVED }]);
    const changed = vi.fn();
    const unsubscribe = persisted.onPrefsUnavailableChange(changed);
    await persisted.hydratePrefs();
    cancels.push(persisted.retryPrefs(vi.fn()));
    expect(persisted.prefsUnavailable()).toBe(false);
    await vi.advanceTimersByTimeAsync(delays[0]);
    expect(persisted.prefsUnavailable()).toBe(true);
    await vi.advanceTimersByTimeAsync(delays[1]);
    expect(persisted.prefsUnavailable()).toBe(false);
    expect(changed).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it('slows down after the schedule but never gives up: a much later read still opens writing', async () => {
    const { persisted, patches, log, delays, slowMs, readCount } = await setup([
      ...Array.from({ length: 15 }, (): Answer => ({ status: 500 })),
      { status: 200, body: SAVED },
    ]);
    await persisted.hydratePrefs();
    const onLoaded = vi.fn();
    cancels.push(persisted.retryPrefs(onLoaded));
    await vi.advanceTimersByTimeAsync(delays.reduce((a, b) => a + b, 0));
    const fast = delays.length + 1;
    expect(readCount()).toBe(fast);
    const logged = log.mock.calls.length;
    expect(log.mock.calls[logged - 1]).toEqual(['conv_hydrate_failed', { kind: 'prefs', count: fast, phase: 'background' }]);

    await vi.advanceTimersByTimeAsync(slowMs - 1);
    expect(readCount()).toBe(fast); // slow pace: nothing before the capped delay
    await vi.advanceTimersByTimeAsync(3 * slowMs + 1);
    expect(readCount()).toBe(16);
    expect(onLoaded).toHaveBeenCalledTimes(1);
    expect(log.mock.calls.slice(logged)).toEqual([
      ['conv_hydrate_recovered', { kind: 'prefs', count: 16, written: 0, dropped: 0 }],
    ]);

    persisted.setPref('language', 'yue');
    await vi.advanceTimersByTimeAsync(300);
    expect(patches.map((p) => p.body)).toEqual([{ language: 'yue' }]);
    await vi.advanceTimersByTimeAsync(10 * slowMs);
    expect(readCount()).toBe(16); // done: no more reads
  });

  it('reads again when the window becomes visible, but not in quick succession', async () => {
    const { persisted, delays, gapMs, readCount } = await setup([{ status: 500 }]);
    await persisted.hydratePrefs();
    cancels.push(persisted.retryPrefs(vi.fn()));
    await vi.advanceTimersByTimeAsync(delays.reduce((a, b) => a + b, 0));
    const before = readCount();
    for (let i = 0; i < 5; i++) becomeVisible();
    await vi.advanceTimersByTimeAsync(0);
    expect(readCount()).toBe(before); // a read has just failed
    await vi.advanceTimersByTimeAsync(gapMs);
    for (let i = 0; i < 5; i++) becomeVisible();
    await vi.advanceTimersByTimeAsync(0);
    expect(readCount()).toBe(before + 1);
  });

  it('a cancelled retry reads no more', async () => {
    const { persisted, readCount } = await setup([{ status: 500 }]);
    await persisted.hydratePrefs();
    const onLoaded = vi.fn();
    persisted.retryPrefs(onLoaded)();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(readCount()).toBe(1);
    expect(onLoaded).not.toHaveBeenCalled();
  });

  it('a failed read after a good one keeps the loaded values', async () => {
    const { persisted } = await setup([{ status: 200, body: SAVED }, { status: 500 }]);
    await persisted.hydratePrefs();
    expect(await persisted.hydratePrefs()).toBe(true);
    expect(persisted.getPref('language', 'en')).toBe('ja');
  });
});

describe('a second read never drops what was written this run', () => {
  it('a recovery on a backend not migrated yet keeps the held keys, and sends them', async () => {
    // The first read fails, the retry and the read after the migration find an empty store.
    const { persisted, patches, delays, readCount } = await setup([{ status: 500 }, { status: 200, body: {} }]);
    await persisted.hydratePrefs();
    persisted.setPref('tos_accepted_at', '2026-01-01T00:00:00Z');
    let seen: unknown;
    cancels.push(persisted.retryPrefs(() => {
      void persisted.migrateOnce().then(() => { seen = persisted.getPref('tos_accepted_at', null); });
    }));
    await vi.advanceTimersByTimeAsync(delays[0]);
    expect(readCount()).toBe(3);
    expect(patches).toEqual([]); // the held key is not on the backend yet
    expect(seen).toBe('2026-01-01T00:00:00Z');
    await vi.advanceTimersByTimeAsync(300);
    expect(patches.map((p) => p.body)).toEqual([{ tos_accepted_at: '2026-01-01T00:00:00Z' }]);
  });

  it('keeps a value whose write is still on its way', async () => {
    const { persisted } = await setup([{ status: 200, body: { language: 'en' } }]);
    await persisted.hydratePrefs();
    vi.mocked(fetch).mockImplementationOnce(() => new Promise<Response>(() => {}));
    persisted.setPref('language', 'ja');
    await vi.advanceTimersByTimeAsync(300); // the PATCH never answers
    await persisted.hydratePrefs();
    expect(persisted.getPref('language', '')).toBe('ja');
  });
});

describe('a refused prefs write is not saved', () => {
  it('a 500 keeps the change pending, logs the status only, and sends it again', async () => {
    const { persisted, patches, log } = await setup([{ status: 200, body: {} }], [{ status: 500 }, { status: 200 }]);
    await persisted.hydratePrefs();
    persisted.setPref('nickname_note', '花火🎆');
    await vi.advanceTimersByTimeAsync(300);
    expect(patches).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(600);
    expect(patches.map((p) => p.body)).toEqual([{ nickname_note: '花火🎆' }, { nickname_note: '花火🎆' }]);
    expect(log.mock.calls).toEqual([
      ['conv_write_failed', { kind: 'prefs', phase: 'flush', count: 1, error_type: 'appstatehttperror', error_code: 500 }],
    ]);
  });

  it('a 4xx is not retried on a timer; the change goes out with the next write', async () => {
    const { persisted, patches } = await setup([{ status: 200, body: {} }], [{ status: 400 }, { status: 200 }]);
    await persisted.hydratePrefs();
    persisted.setPref('language', 'ja');
    await vi.advanceTimersByTimeAsync(600_000);
    expect(patches).toHaveLength(1);
    persisted.setPref('dismissed_update', '9.9.9');
    await vi.advanceTimersByTimeAsync(300);
    expect(patches[1].body).toEqual({ language: 'ja', dismissed_update: '9.9.9' });
  });
});

describe('the last write on hide', () => {
  it.each<[string, Answer, Record<string, unknown>]>([
    ['a rejected request', new TypeError('Failed to fetch'), { error_type: 'typeerror' }],
    ['a refused request', { status: 500 }, { error_type: 'appstatehttperror', error_code: 500 }],
  ])('%s is logged as failed, and the change is sent again while the app lives on', async (_name, answer, fields) => {
    const { persisted, patches, log } = await setup([{ status: 200, body: {} }], [answer, { status: 200 }]);
    await persisted.hydratePrefs();
    persisted.setPref('tos_accepted_at', '2026-01-01T00:00:00Z');
    persisted.flushNow();
    expect(patches).toEqual([{ body: { tos_accepted_at: '2026-01-01T00:00:00Z' }, keepalive: true }]); // sent synchronously
    await vi.advanceTimersByTimeAsync(600);
    expect(patches[1]).toEqual({ body: { tos_accepted_at: '2026-01-01T00:00:00Z' }, keepalive: false });
    expect(log.mock.calls).toEqual([['conv_write_failed', { kind: 'prefs', phase: 'hide', count: 1, ...fields }]]);
  });

  it('a late failure does not bring back a value that a newer, saved write replaced', async () => {
    const { persisted, patches } = await setup([{ status: 200, body: {} }]);
    await persisted.hydratePrefs();
    let rejectHide!: (e: Error) => void;
    vi.mocked(fetch).mockImplementationOnce(() => new Promise<Response>((_, reject) => { rejectHide = reject; }));
    persisted.setPref('language', 'ja');
    persisted.flushNow();
    persisted.setPref('language', 'yue');
    await vi.advanceTimersByTimeAsync(300);
    rejectHide(new Error('late'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(patches.map((p) => p.body)).toEqual([{ language: 'yue' }]);
  });
});
