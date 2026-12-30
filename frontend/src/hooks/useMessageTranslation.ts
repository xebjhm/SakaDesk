import { useState, useCallback, useEffect, useRef } from 'react';
import { useTranslation } from '../i18n';
import { aiErrorKey } from '../i18n/aiError';
import { persisted } from '../core/persistence/persisted';
import * as api from '../core/persistence/appStateApi';
import { loadCachedTranslation, readCachedTranslation } from '../core/persistence/translationLoader';
import { useAppStore } from '../store/appStore';
import { clientLog } from '../utils/clientLog';
import { breadcrumbCode } from '../utils/breadcrumbCode';
import { noteUse } from '../core/usage/usageStore';

type TranslationState = 'idle' | 'loading' | 'done' | 'error';

interface UseMessageTranslationReturn {
    translation: string | null;
    /**
     * The language `translation` is in: the target, or `storedLanguage` for an older stored one.
     * Undefined only when the hook mounted with no target and has shown nothing since.
     */
    language: string | undefined;
    state: TranslationState;
    trigger: () => Promise<void>;
    /** Re-translate: clears cache and calls API fresh */
    retrigger: () => Promise<void>;
    error: string | null;
    clear: () => void;
}

/**
 * Backend app-state cache key: `translation:{type}:{service}:{id}:{lang}`. Message ids are unique
 * per service only, so the service is part of the key (Memories mixes groups in one list).
 */
export function getCacheKey(
    type: 'message',
    service: string,
    contentId: string | number,
    targetLanguage: string,
): string {
    return `translation:${type}:${service}:${contentId}:${targetLanguage}`;
}

/** The key used before the service was added (`translation:{type}:{id}:{lang}`), read as a fallback only. */
export function getLegacyCacheKey(type: 'message', contentId: string | number, targetLanguage: string): string {
    return `translation:${type}:${contentId}:${targetLanguage}`;
}

/** At most this many settled legacy keys are remembered (least recently settled dropped first). */
export const SETTLED_LEGACY_MAX = 2000;

/**
 * Legacy keys whose lookup has **settled** this session (a miss, or a hit re-saved under the new
 * key): never asked for again, so a remounting bubble costs one key, not two. A key is marked
 * only once its answer is in; until then every mount asks again, and `loadCachedTranslation`
 * joins a lookup already queued or in flight, so a remount (StrictMode, a quick virtualised
 * scroll) still costs one request. Bounded as an LRU of {@link SETTLED_LEGACY_MAX} keys.
 */
const settledLegacy = new Map<string, true>();

function markLegacySettled(key: string): void {
    settledLegacy.delete(key);
    settledLegacy.set(key, true);
    if (settledLegacy.size > SETTLED_LEGACY_MAX) {
        const oldest = settledLegacy.keys().next().value;
        if (oldest !== undefined) settledLegacy.delete(oldest);
    }
}

/**
 * The legacy key's cached value (shared with any lookup of it already in flight). A miss marks
 * the key settled; a failed lookup leaves it unsettled (asked again later) and reads as a miss.
 */
async function lookupLegacy(legacyKey: string): Promise<string | undefined> {
    try {
        const value = await loadCachedTranslation(legacyKey);
        if (!value) markLegacySettled(legacyKey);
        return value;
    } catch {
        return undefined;
    }
}

/**
 * A legacy hit was shown: log `translation_legacy_reuse` and re-save it under the new key. The
 * key is settled only once the re-save succeeded; a failure logs
 * `translation_legacy_resave_failed` and leaves it to be read again.
 */
function adoptLegacy(cacheKey: string, legacyKey: string, value: string): void {
    clientLog('translation_legacy_reuse', { count: 1 });
    persisted.putTranslations({ [cacheKey]: value })
        .then(() => markLegacySettled(legacyKey))
        .catch((err: unknown) => {
            clientLog('translation_legacy_resave_failed', { error_type: breadcrumbCode(err) });
        });
}

/** A stored translation, and whether it came from the legacy key. */
interface StoredTranslation { value: string; legacy: boolean }

/** Reads the stored translation under `key`, else under its unsettled legacy key. Never rejects, never writes. */
async function lookupOlder(key: string, legacyKey: string): Promise<StoredTranslation | undefined> {
    // Both keys are queued at once, so they share the batch of the bubble's own lookup.
    const current = loadCachedTranslation(key).catch(() => undefined);
    const legacy = legacyKey && !settledLegacy.has(legacyKey) ? lookupLegacy(legacyKey) : undefined;
    const value = await current;
    if (value) return { value, legacy: false };
    const old = await legacy;
    return old ? { value: old, legacy: true } : undefined;
}

/** A request that could not start: a message cannot be translated without its member folder, or with no target language. */
function logTranslateSkipped(messageId: number | undefined, reason: 'no_member_path' | 'no_target'): void {
    clientLog('chat_load', { outcome: 'translate_skipped', reason, ...(messageId ? { message_id: messageId } : {}) });
}

let loggedOlderShown = false;
/** Logged once per run: a room can hold hundreds of such bubbles. */
function logOlderShown(): void {
    if (loggedOlderShown) return;
    loggedOlderShown = true;
    clientLog('translation_legacy_reuse', { reason: 'former_language' });
}

/** Test-only: forget which legacy keys were settled. */
export function __resetLegacyTranslationKeysForTests(): void {
    settledLegacy.clear();
    loggedOlderShown = false;
}

/** Test-only: whether a legacy key is remembered as settled. */
export function __isLegacyKeySettledForTests(key: string): boolean {
    return settledLegacy.has(key);
}

/**
 * Hook for translating a single message.
 * Manages the backend translation cache (app-state `translation_cache`) and API calls.
 *
 * With `storedLanguage`, a message that has nothing stored in `targetLanguage` shows its stored
 * translation in that language (`language` says which one is shown). It is only read, never
 * requested, and stays under its own language's key; `retrigger()` makes the target's version.
 *
 * With no `targetLanguage` nothing is read, shown or requested (not in `storedLanguage` either):
 * `trigger()` and `retrigger()` send nothing and log `translate_skipped` (reason `no_target`).
 * Stored translations stay stored.
 */
export function useMessageTranslation(params: {
    service: string | undefined;
    messageId: number | undefined;
    memberPath: string | undefined;
    targetLanguage: string | undefined;
    storedLanguage?: string;
    contextMessageIds?: number[];
    userNickname?: string;
}): UseMessageTranslationReturn {
    const { service, messageId, memberPath, targetLanguage, storedLanguage, contextMessageIds, userNickname } = params;
    const { t } = useTranslation();

    const cacheKey = messageId && service && targetLanguage
        ? getCacheKey('message', service, messageId, targetLanguage)
        : '';
    // Translations cached before the key carried the service were made in the chat of the group
    // on screen, so only a message of the active group may reuse one (it is then re-saved under
    // the new key, logged `translation_legacy_reuse`; a failed re-save logs
    // `translation_legacy_resave_failed`); another group's message with the same id never does.
    const activeService = useAppStore((s) => s.activeService);
    const legacyKey = messageId && service && targetLanguage && service === activeService
        ? getLegacyCacheKey('message', messageId, targetLanguage)
        : '';
    const olderLanguage = storedLanguage && storedLanguage !== targetLanguage ? storedLanguage : '';
    const olderKey = cacheKey && olderLanguage && messageId && service
        ? getCacheKey('message', service, messageId, olderLanguage)
        : '';
    const olderLegacyKey = legacyKey && olderLanguage && messageId
        ? getLegacyCacheKey('message', messageId, olderLanguage)
        : '';

    // The backend cache read is async, so we can't populate these synchronously
    // at mount like the old localStorage version did. Start empty/idle and let
    // the effect below fetch the cached value (a brief original->translated
    // flash for already-cached messages is acceptable).
    const [translation, setTranslation] = useState<string | null>(null);
    const [language, setLanguage] = useState(targetLanguage);
    const [state, setState] = useState<TranslationState>('idle');
    const [error, setError] = useState<string | null>(null);

    // The key a new translation was last asked for: from then on `trigger()` (the retry after a
    // failure) no longer settles for the older language's one.
    const askedKey = useRef('');

    // Bumped by each API request, retrigger and clear, so an answer still pending
    // when one of them runs cannot overwrite the newer state.
    const localGen = useRef(0);
    // The key on screen now: an answer for another message or language is not shown.
    const shownKey = useRef(cacheKey);

    /** Shows a stored translation in the older language; a legacy one moves to that language's own key. */
    const showOlder = useCallback((older: StoredTranslation) => {
        setTranslation(older.value);
        setLanguage(olderLanguage);
        setState('done');
        logOlderShown();
        if (older.legacy) adoptLegacy(olderKey, olderLegacyKey, older.value);
    }, [olderLanguage, olderKey, olderLegacyKey]);

    // Re-sync state when cacheKey changes (e.g., target language or provider changed)
    useEffect(() => {
        let cancelled = false;
        shownKey.current = cacheKey;
        const gen = localGen.current;
        setTranslation(null);
        setState('idle');
        setError(null);
        if (cacheKey) {
            // The legacy key goes in the same batch as the new key (one request) until its lookup
            // has settled, and its answer is used only when the new key misses.
            const askLegacy = Boolean(legacyKey) && !settledLegacy.has(legacyKey);
            const legacyLookup = askLegacy ? lookupLegacy(legacyKey) : Promise.resolve(undefined);
            const olderLookup = olderKey ? lookupOlder(olderKey, olderLegacyKey) : undefined;
            // Batched with the lookups of every other bubble mounting now.
            loadCachedTranslation(cacheKey).then(async (cached) => {
                let value = cached;
                let fromLegacy = false;
                if (!value && askLegacy) {
                    value = await legacyLookup;
                    fromLegacy = Boolean(value);
                }
                const older = value ? undefined : await olderLookup;
                // Checked before the re-save, so a stale legacy value never overwrites a fresh
                // one; an unused legacy hit stays unsettled, so the next mount reads it again.
                if (cancelled || gen !== localGen.current) return;
                if (older) {
                    showOlder(older);
                    return;
                }
                if (!value) return;
                setTranslation(value);
                setLanguage(targetLanguage);
                setState('done');
                if (fromLegacy) adoptLegacy(cacheKey, legacyKey, value);
            }).catch(() => {/* stay idle; trigger() will fall back to the API */});
        }
        return () => { cancelled = true; };
    }, [cacheKey, legacyKey, olderKey, olderLegacyKey, targetLanguage, showOlder]);

    // Shared fetch+persist path for both trigger (cache-miss) and retrigger (forced).
    const doTranslate = useCallback(async () => {
        if (!targetLanguage) {
            logTranslateSkipped(messageId, 'no_target');
            return;
        }
        if (!service || !messageId || !memberPath) {
            logTranslateSkipped(messageId, 'no_member_path');
            return;
        }
        noteUse('translation');
        askedKey.current = cacheKey;
        // A cached lookup still pending from mount must not replace this fresh result.
        localGen.current += 1;
        const gen = localGen.current;
        const isCurrent = () => shownKey.current === cacheKey && localGen.current === gen;

        setState('loading');
        setError(null);
        try {
            const res = await fetch('/api/translation/translate', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    type: 'message',
                    message_id: messageId,
                    service,
                    member_path: memberPath,
                    context_message_ids: contextMessageIds,
                    target_language: targetLanguage,
                    user_nickname: userNickname || undefined,
                }),
            });

            if (!res.ok) {
                const body = await res.json().catch(() => ({}));
                const err = new Error(body.detail || `Request failed: ${res.status}`);
                (err as Error & { code?: string }).code = body.code;
                throw err;
            }

            const data = await res.json();
            if (data.ok) {
                if (isCurrent()) {
                    setTranslation(data.translation);
                    setLanguage(targetLanguage);
                    setState('done');
                }
                // Kept even when no longer shown: it is paid for, and stored under its own key.
                persisted.putTranslations({ [cacheKey]: data.translation }).catch(() => {});
            } else {
                throw new Error('Translation returned not ok');
            }
        } catch (e) {
            if (!isCurrent()) return;
            setState('error');
            // Localized, actionable message keyed off the backend error code.
            setError(t(aiErrorKey((e as Error & { code?: string })?.code)));
        }
    }, [service, messageId, memberPath, targetLanguage, contextMessageIds, userNickname, cacheKey, t]);

    const trigger = useCallback(async () => {
        if (!targetLanguage) {
            logTranslateSkipped(messageId, 'no_target');
            return;
        }
        if (!service || !messageId || !memberPath) {
            logTranslateSkipped(messageId, 'no_member_path');
            return;
        }
        noteUse('translation');
        const gen = localGen.current;
        const isCurrent = () => shownKey.current === cacheKey && localGen.current === gen;
        const cachedValue = await readCachedTranslation(cacheKey, 'trigger');
        // Another message or language is shown, or a newer request runs: nothing to show or pay for.
        if (!isCurrent()) return;
        if (cachedValue) {
            setTranslation(cachedValue);
            setLanguage(targetLanguage);
            setState('done');
            return;
        }
        // A translation cached under the legacy key is reused (joining a lookup still in flight)
        // rather than paid for again.
        if (legacyKey && !settledLegacy.has(legacyKey)) {
            const legacy = await lookupLegacy(legacyKey);
            if (!isCurrent()) return;
            if (legacy) {
                setTranslation(legacy);
                setLanguage(targetLanguage);
                setState('done');
                adoptLegacy(cacheKey, legacyKey, legacy);
                return;
            }
        }
        // The same for an older language's translation the mount lookup has not shown (a click before
        // its answer, or after it failed), until a new one was asked for.
        if (olderKey && askedKey.current !== cacheKey) {
            const older = await lookupOlder(olderKey, olderLegacyKey);
            if (!isCurrent()) return;
            if (older) {
                showOlder(older);
                return;
            }
        }
        await doTranslate();
    }, [service, messageId, memberPath, targetLanguage, cacheKey, legacyKey, olderKey, olderLegacyKey, showOlder, doTranslate]);

    const retrigger = useCallback(async () => {
        // No single-key delete endpoint; doTranslate() below overwrites the
        // cache entry once the fresh translation comes back, so there's
        // nothing to explicitly clear first — just reset local state.
        localGen.current += 1;
        setTranslation(null);
        await doTranslate();
    }, [doTranslate]);

    const clear = useCallback(() => {
        localGen.current += 1;
        setTranslation(null);
        setState('idle');
        setError(null);
    }, []);

    return { translation, language, state, trigger, retrigger, error, clear };
}

/**
 * Clear all translation cache entries from the backend translation cache.
 */
/** Clears the stored translations; rejects when the backend refuses or is unreachable. */
export async function clearTranslationCache(): Promise<void> {
    await api.clearTranslations();
}
