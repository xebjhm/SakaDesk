import * as api from './appStateApi';
import { clientLog, type ClientLogFields } from '../../utils/clientLog';
import { breadcrumbCode } from '../../utils/breadcrumbCode';

/** Breadcrumb fields for a failed app-state call: the error class, plus the HTTP status when the backend answered. */
function failureFields(err: unknown): ClientLogFields {
  return err instanceof api.AppStateHttpError
    ? { error_type: breadcrumbCode(err), error_code: err.status }
    : { error_type: breadcrumbCode(err) };
}

let prefs: Record<string, unknown> = {};
// True once one prefs read succeeded. Until then the cache may be empty although the
// backend holds saved values, so nothing in `pending` is sent: the backend replaces each
// key whole, and a value built on an empty cache would overwrite the saved one.
let prefsReady = false;
// Prefs reads started before the first success.
let prefsAttempts = 0;
// Whether to tell the user that the saved prefs cannot be read (see `prefsUnavailable`).
let prefsHeld = false;
const heldListeners = new Set<() => void>();
const pending: Record<string, unknown> = {};
// The newest value of every key written this run, sent or not. A later read may have
// started before such a write reached the backend, so these stay on top of its answer.
const localWrites: Record<string, unknown> = {};
let flushTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Keys whose written value is built from the saved one, or recorded by the app itself, not
 * chosen by the user: the app-state bundle, the celebrated milestones and the first-sync
 * mark. Written while the saved value was unknown they are incomplete, so the saved one wins.
 */
export const DERIVED_PREF_KEYS: ReadonlySet<string> = new Set([
  'sakadesk-app-state', 'celebrated_milestones', 'first_sync_celebrated_at',
]);

// SD-FE-STATE-04: exponential backoff between failed flushes so a transient
// backend hiccup (SQLite lock) doesn't drop write-once keys (tos_accepted_at,
// language, dismissed_update). Reset to base on any success.
const FLUSH_BASE_DELAY = 300;
const FLUSH_MAX_DELAY = 30_000;
let flushBackoff = FLUSH_BASE_DELAY;

function armFlush(delay: number): void {
  if (flushTimer || !prefsReady) return;
  flushTimer = setTimeout(flush, delay);
}

/** Take every pending write out of the queue. */
function takePending(): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const k of Object.keys(pending)) {
    patch[k] = pending[k];
    delete pending[k];
  }
  return patch;
}

/**
 * A prefs write failed (unreachable, or refused with a non-2xx answer): put its keys back
 * in `pending`, leave one `conv_write_failed` breadcrumb (codes and counts only) and retry
 * with backoff. A key with a newer value, queued or already sent, is not put back. A 4xx
 * answer would be the same every time, so it starts no retry timer: its keys go out with
 * the next write. (The backend refuses a patch as a whole, so a key it always refuses would
 * hold back the others; today it refuses only `memories_*` keys, which are never written here.)
 */
function requeueFailed(patch: Record<string, unknown>, err: unknown, phase: 'flush' | 'hide'): void {
  const keys = Object.keys(patch);
  for (const k of keys) {
    if (!(k in pending) && prefs[k] === patch[k]) pending[k] = patch[k];
  }
  console.warn('[persisted] prefs PATCH failed; re-queued', err);
  clientLog('conv_write_failed', { kind: 'prefs', phase, count: keys.length, ...failureFields(err) });
  flushBackoff = Math.min(flushBackoff * 2, FLUSH_MAX_DELAY);
  if (err instanceof api.AppStateHttpError && err.status >= 400 && err.status < 500) return;
  armFlush(flushBackoff);
}

function flush(): void {
  flushTimer = null;
  if (Object.keys(pending).length === 0) return;
  const patch = takePending();
  api.patchPrefs(patch)
    .then(() => {
      // Success — reset backoff. Any writes queued meanwhile flush on their
      // own debounce (setPref re-arms at the base delay).
      flushBackoff = FLUSH_BASE_DELAY;
    })
    .catch((err) => requeueFailed(patch, err, 'flush'));
}

/**
 * Wait before each retry of a failed prefs load (see `persisted.retryPrefs`): one retry
 * after each delay, about six minutes in all, then one every PREFS_RETRY_MAX_MS until a
 * read succeeds.
 */
export const PREFS_RETRY_DELAYS_MS: readonly number[] = [
  500, 1000, 2000, 5000, 15000, 30000, 60000, 60000, 60000, 60000, 60000,
];
export const PREFS_RETRY_MAX_MS = 5 * 60_000;
/** The window becoming visible retries at once, but not sooner than this after the last read. */
export const PREFS_RETRY_MIN_GAP_MS = 5000;

/**
 * Store a loaded prefs answer. The first one opens the write queue: a value the user chose
 * while the read was failing wins over the saved one and is sent; for a key of
 * DERIVED_PREF_KEYS the saved value wins, unless the backend has none. On a later answer,
 * what was written this run stays on top (see `localWrites`).
 */
function acceptPrefs(loaded: Record<string, unknown>): void {
  if (prefsReady) {
    prefs = { ...loaded, ...localWrites };
    return;
  }
  let dropped = 0;
  for (const k of Object.keys(pending)) {
    if (k in loaded && DERIVED_PREF_KEYS.has(k)) { delete pending[k]; delete localWrites[k]; dropped += 1; }
  }
  const held = Object.keys(pending).length;
  prefs = { ...loaded, ...pending };
  prefsReady = true;
  setPrefsHeld(false);
  if (prefsAttempts > 1) clientLog('conv_hydrate_recovered', { kind: 'prefs', count: prefsAttempts, written: held, dropped });
  if (held > 0) armFlush(FLUSH_BASE_DELAY);
}

function setPrefsHeld(held: boolean): void {
  if (prefsHeld === held) return;
  prefsHeld = held;
  heldListeners.forEach((fn) => fn());
}

/**
 * One prefs read. A failure (unreachable, non-2xx, or a body that is not a JSON object) is
 * logged (not with `quiet`) and leaves the cache as it is. Never rejects; true once the saved
 * values are loaded.
 */
async function readPrefs(phase: 'start' | 'background', quiet = false): Promise<boolean> {
  if (!prefsReady) prefsAttempts += 1;
  try {
    const loaded: unknown = await api.getPrefs();
    if (typeof loaded !== 'object' || loaded === null || Array.isArray(loaded)) {
      throw new SyntaxError('prefs answer is not an object');
    }
    acceptPrefs(loaded as Record<string, unknown>);
  } catch (err) {
    if (!quiet) clientLog('conv_hydrate_retry', { kind: 'prefs', index: prefsAttempts, phase, ...failureFields(err) });
    // From the second failure: a first one that heals half a second later is not worth a line.
    if (!prefsReady && prefsAttempts >= 2) setPrefsHeld(true);
  }
  return prefsReady;
}

// Eager-loaded cache of ALL per-conversation app-state rows (read_state/
// scroll/background). This set is small (a few hundred tiny rows total), so
// unlike the translation cache (which stays lazy/async — it's large), it is
// hydrated in full at startup to give synchronous getConv/setConv reads,
// matching the prefs cache pattern above.
let convCache: Record<string, Record<string, unknown>> = {};
// True only after the latest hydration GET succeeded. Until then (still loading,
// or the GET failed and the cache fell back to {}) getConv cannot tell a missing
// row from an unread one, so callers that write a row derived from its current
// value (the popup's heard bridge) must wait for this flag.
let convReady = false;

/**
 * Wait before each retry of a failed conversation-cache load: one retry after
 * each delay, so 1 + length attempts in all. A transient backend hiccup (SQLite
 * lock, slow first start) must not leave the cache unready for the session,
 * which would stop read progress from being saved (see saveReadState).
 */
export const CONV_HYDRATE_RETRY_DELAYS_MS: readonly number[] = [500, 1000, 2000];

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Background retry schedule after the foreground load gave up: the wait before
 * retry i is CONV_BACKGROUND_RETRY_DELAYS_MS[i], and every retry past the end of
 * the list waits CONV_BACKGROUND_RETRY_MAX_MS. Retries continue until one succeeds.
 */
export const CONV_BACKGROUND_RETRY_DELAYS_MS: readonly number[] = [5000, 15000, 30000];
export const CONV_BACKGROUND_RETRY_MAX_MS = 60000;

const readyListeners = new Set<() => void>();
let backgroundRetrying = false;
// Every conversation-cache load attempt this session, foreground and background.
let totalAttempts = 0;

/** Store a loaded cache and, on the not-ready to ready transition, run each listener once. */
function markReady(cache: Record<string, Record<string, unknown>>): void {
  const wasReady = convReady;
  convCache = cache;
  convReady = true;
  if (!wasReady) readyListeners.forEach((fn) => { try { fn(); } catch { /* listener errors never break hydration */ } });
}

/** Keep loading the cache with backoff until it is ready; one loop at a time. */
async function backgroundRetry(): Promise<void> {
  if (backgroundRetrying) return;
  backgroundRetrying = true;
  try {
    for (let i = 0; !convReady; i++) {
      await wait(CONV_BACKGROUND_RETRY_DELAYS_MS[i] ?? CONV_BACKGROUND_RETRY_MAX_MS);
      if (convReady) break; // a foreground load (e.g. migration) succeeded meanwhile
      totalAttempts += 1;
      try {
        markReady(await api.getAllConversations());
        clientLog('conv_hydrate_recovered', { count: totalAttempts });
      } catch (err) {
        clientLog('conv_hydrate_retry', { index: totalAttempts, phase: 'background', ...failureFields(err) });
      }
    }
  } finally {
    backgroundRetrying = false;
  }
}

/**
 * Load every conversation row into the cache, retrying with backoff
 * (CONV_HYDRATE_RETRY_DELAYS_MS). Each retry logs `conv_hydrate_retry` and a
 * final failure `conv_hydrate_failed` (error class and HTTP status only). On
 * final failure:
 * - If the cache was already ready (an earlier load succeeded, e.g. the refresh
 *   after a migration), the existing cache is KEPT and stays ready. The log
 *   carries `phase: 'refresh'`, no background loop is started.
 * - If the cache was never ready, it is empty and not ready, and a background
 *   loop keeps retrying (CONV_BACKGROUND_RETRY_DELAYS_MS, then every
 *   CONV_BACKGROUND_RETRY_MAX_MS), logging `conv_hydrate_retry` with
 *   `phase: 'background'` per failure and `conv_hydrate_recovered` on success.
 * When the cache goes from not ready to ready, the listeners registered with
 * onConversationsReady run once. Never rejects.
 */
async function hydrateConversations(): Promise<void> {
  const attempts = CONV_HYDRATE_RETRY_DELAYS_MS.length + 1;
  for (let attempt = 1; ; attempt++) {
    totalAttempts += 1;
    try {
      markReady(await api.getAllConversations());
      return;
    } catch (err) {
      if (attempt >= attempts) {
        if (convReady) {
          // Keep the loaded cache: a failed refresh must not wipe good rows.
          clientLog('conv_hydrate_failed', { count: attempts, phase: 'refresh', ...failureFields(err) });
          return;
        }
        convCache = {};
        convReady = false;
        clientLog('conv_hydrate_failed', { count: attempts, ...failureFields(err) });
        void backgroundRetry();
        return;
      }
      clientLog('conv_hydrate_retry', { index: attempt, ...failureFields(err) });
      await wait(CONV_HYDRATE_RETRY_DELAYS_MS[attempt - 1]);
    }
  }
}

export const persisted = {
  /**
   * Load the saved prefs (one read). Resolves true once they are loaded, false when no read
   * has succeeded yet: getPref then answers fallbacks and writes are held, not sent. Never rejects.
   */
  hydratePrefs(): Promise<boolean> {
    return readPrefs('start');
  },
  /**
   * After hydratePrefs() resolved false: read again on the PREFS_RETRY_DELAYS_MS schedule,
   * then every PREFS_RETRY_MAX_MS, and when the window becomes visible (at most once per
   * PREFS_RETRY_MIN_GAP_MS), until a read succeeds; then call `onLoaded` once. Slowing down
   * logs one `conv_hydrate_failed`, the slow reads log nothing, and the success logs
   * `conv_hydrate_recovered`. Returns a function that cancels.
   */
  retryPrefs(onLoaded: () => void): () => void {
    let stopped = false;
    let reading = false;
    let failures = 0;
    let lastReadAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = (): void => {
      timer = setTimeout(() => { void attempt(); }, PREFS_RETRY_DELAYS_MS[failures] ?? PREFS_RETRY_MAX_MS);
    };
    const onVisibility = (): void => {
      if (document.visibilityState !== 'visible' || reading) return;
      if (Date.now() - lastReadAt >= PREFS_RETRY_MIN_GAP_MS) void attempt();
    };
    const stop = (): void => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
    const attempt = async (): Promise<void> => {
      clearTimeout(timer);
      reading = true;
      lastReadAt = Date.now();
      const loaded = prefsReady || await readPrefs('background', failures >= PREFS_RETRY_DELAYS_MS.length);
      reading = false;
      if (stopped) return;
      if (loaded) {
        stop();
        onLoaded();
        return;
      }
      failures += 1;
      if (failures === PREFS_RETRY_DELAYS_MS.length) {
        clientLog('conv_hydrate_failed', { kind: 'prefs', count: prefsAttempts, phase: 'background' });
      }
      schedule();
    };
    document.addEventListener('visibilitychange', onVisibility);
    schedule();
    return stop;
  },
  /** True once the saved prefs were read. Until then getPref answers fallbacks and writes are held. */
  prefsReady(): boolean {
    return prefsReady;
  },
  /** True while the saved prefs cannot be read (two reads or more failed, none succeeded): writes are held. */
  prefsUnavailable(): boolean {
    return prefsHeld;
  },
  /** Run `listener` whenever prefsUnavailable() changes. Returns an unsubscribe function. */
  onPrefsUnavailableChange(listener: () => void): () => void {
    heldListeners.add(listener);
    return () => { heldListeners.delete(listener); };
  },
  getPref<T>(key: string, fallback: T): T {
    return (key in prefs ? (prefs[key] as T) : fallback);
  },
  setPref(key: string, value: unknown): void {
    prefs[key] = value; pending[key] = value; localWrites[key] = value;
    armFlush(FLUSH_BASE_DELAY);
  },
  // SD-FE-STATE-03: synchronously send any pending prefs writes so the
  // "change something → close the window" pattern doesn't lose the final
  // debounced write. Called from a pagehide/visibilitychange handler; uses a
  // keepalive request that survives the JS context teardown on close. The window may
  // only be hidden, so a request that fails is re-queued like any other failed write.
  // Writes held because no prefs read has succeeded yet stay held.
  flushNow(): void {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    const count = Object.keys(pending).length;
    if (count === 0) return;
    if (!prefsReady) {
      clientLog('conv_write_failed', { kind: 'prefs', phase: 'hide', count, reason: 'not_loaded' });
      return;
    }
    const patch = takePending();
    api.patchPrefsBeacon(patch).catch((err) => requeueFailed(patch, err, 'hide'));
  },
  getConversation: api.getConversation,
  setConversation: api.patchConversation,
  hydrateConversations,
  /**
   * Run `listener` each time the conversation cache goes from not ready to ready
   * (a listener added while already ready is not called). Returns an unsubscribe function.
   */
  onConversationsReady(listener: () => void): () => void {
    readyListeners.add(listener);
    return () => { readyListeners.delete(listener); };
  },
  /** True once the conversation cache loaded successfully (see convReady). */
  conversationsReady(): boolean {
    return convReady;
  },
  getConv<T = Record<string, unknown>>(key: string, fallback: T): T {
    return (key in convCache ? (convCache[key] as unknown as T) : fallback);
  },
  /** `onSettled` hears once, when the write is answered, whether the backend stored it. */
  setConv(key: string, patch: Record<string, unknown>, onSettled?: (stored: boolean) => void): void {
    convCache[key] = { ...(convCache[key] || {}), ...patch };
    // The cache is already updated; a refused write is logged (no key: it holds a path).
    api.patchConversation(key, patch).then(() => true, (err) => {
      clientLog('conv_write_failed', failureFields(err));
      return false;
    }).then(onSettled);
  },
  // SD-FE-STATE-03: keepalive conversation write for the close-flush path (scroll
  // position, read state). The plain setConv above uses a non-keepalive PATCH
  // that is abandoned when pywebview tears down the JS context on close.
  setConvBeacon(key: string, patch: Record<string, unknown>): void {
    convCache[key] = { ...(convCache[key] || {}), ...patch };
    api.patchConversationBeacon(key, patch);
  },
  getTranslations: api.getTranslations,
  putTranslations: api.patchTranslations,
  migrateOnce,
};

// One-time migration of pre-existing browser localStorage state into the
// backend app-state store, so upgrading users keep ToS/read-state/scroll/
// background/translation-cache on first run of a build that switched to
// backend-persisted app state. Safe to call on every startup: it checks
// the backend "migrated" flag first and is a no-op once that flag is set.
//
// NOTE: read_state_/bg_settings_ keys carry a conversation PATH, but
// sakadesk_scroll_ carries a numeric MEMBER ID — these cannot be merged
// into a single unified row. Instead each per-conversation localStorage
// key is mirrored verbatim into `conversations`: the row key is the full
// original localStorage key, and the value is `{ value: <raw string> }`.
export async function migrateOnce(): Promise<void> {
  let already = true;
  try {
    already = (await api.getMigrated()).migrated;
  } catch {
    return; // backend not reachable yet — skip; retry next launch (flag stays false)
  }
  if (already) return;

  const migratedPrefs: Record<string, unknown> = {};
  const scalarMap: Record<string, string> = {
    tos_accepted_at: 'tos_accepted_at',
    'sakadesk-language': 'language',
    sakadesk_dismissed_update: 'dismissed_update',
    'sakadesk-app-state': 'sakadesk-app-state',
  };
  for (const [lsKey, prefKey] of Object.entries(scalarMap)) {
    const v = localStorage.getItem(lsKey);
    if (v !== null) migratedPrefs[prefKey] = v;
  }

  const conversations: Record<string, { value: string }> = {};
  const translations: Record<string, string> = {};
  const CONV_PREFIXES = ['read_state_', 'sakadesk_scroll_', 'bg_settings_'];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k === null) continue;
    const v = localStorage.getItem(k);
    if (v === null) continue;
    if (CONV_PREFIXES.some((p) => k.startsWith(p))) {
      conversations[k] = { value: v }; // key = full original localStorage key; raw string preserved
    } else if (k.startsWith('translation:')) {
      translations[k] = v; // full key preserved (all translation types, not just 'message')
    }
  }

  try {
    await api.postMigrate({ prefs: migratedPrefs, conversations, translations });
    await persisted.hydratePrefs();
    await persisted.hydrateConversations(); // migration wrote conversation rows; refresh the cache
  } catch (err) {
    // Leave unmigrated; a later launch retries.
    clientLog('conv_write_failed', { kind: 'migrate', ...failureFields(err) });
  }
}
