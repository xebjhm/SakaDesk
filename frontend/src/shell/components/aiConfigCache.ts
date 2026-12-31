/**
 * What the backend has stored for the AI features (`GET /api/translation/config`), kept for the
 * session so that reopening Settings shows the values at once. It is written only from an answer
 * of the backend, never from a change still being saved.
 */
export interface StoredAiConfig {
    provider: string | null;
    model: string | null;
    hasApiKey: boolean;
    /** "AIza...xQ", for the key field's placeholder. */
    apiKeyMasked: string | null;
    targetLang: string | null;
}

let stored: StoredAiConfig | null = null;

/** The stored config as last read, or null when it is not known. */
export function getStoredAiConfig(): StoredAiConfig | null {
    return stored;
}

/** Remember the stored config; null forgets it, so the next open reads it before showing it. */
export function setStoredAiConfig(config: StoredAiConfig | null): void {
    stored = config;
}

/** An AI config request without an answer for this long is given up, so it cannot hold the ones after it. */
const REQUEST_LIMIT_MS = 15_000;

/** A signal that aborts one request after the time limit. */
export function aiRequestLimit(): AbortSignal {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), REQUEST_LIMIT_MS);
    return controller.signal;
}

let saves: Promise<void> = Promise.resolve();

/** Run a save of the AI config after those before it. `save` handles its own failure. */
export function queueAiSave(save: () => Promise<void>): void {
    saves = saves.then(save);
}

/** Resolves when every save queued so far has ended, also one from a tab that is closed by now. */
export function aiSavesSettled(): Promise<void> {
    return saves;
}

/** Read the stored config. Rejects when the backend refuses or cannot be reached. */
export async function readAiConfig(): Promise<StoredAiConfig> {
    const res = await fetch('/api/translation/config', { signal: aiRequestLimit() });
    if (!res.ok) throw new Error('config refused');
    const data = await res.json();
    return {
        provider: data.provider ?? null,
        model: data.model ?? null,
        hasApiKey: data.has_api_key ?? false,
        apiKeyMasked: data.api_key_masked ?? null,
        targetLang: data.target_language ?? null,
    };
}

/** The model setting that lets the app choose; its label names the model it stands for now. */
export const AUTO_MODEL = 'auto';

/** The models offered, by provider. */
export type AiModels = Record<string, { id: string; label: string }[]>;

/**
 * Read the models offered. Answers at once with the last known list; with `refresh`, a list older
 * than a day is first read again from the provider. Rejects when the backend cannot be reached.
 */
export async function readAiModels(refresh = false): Promise<AiModels> {
    const res = await fetch(`/api/translation/models${refresh ? '?refresh=true' : ''}`, { signal: aiRequestLimit() });
    if (!res.ok) throw new Error('models refused');
    return await res.json();
}
