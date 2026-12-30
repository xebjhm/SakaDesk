import { useTranslation } from '../i18n';
import { useAppStore } from '../store/appStore';
import { clientLog } from '../utils/clientLog';

/** The languages a translation can be made in. The source is Japanese, so Japanese is not one. */
export const TRANSLATION_TARGETS = ['en', 'zh-TW', 'zh-CN', 'yue'] as const;

/** The interface language the messages and blogs are written in. */
const SOURCE_LANGUAGE = 'ja';

/**
 * The target used when the user has chosen none: the interface language when it is one of
 * {@link TRANSLATION_TARGETS}. A Japanese interface has none (the messages and blogs are Japanese
 * already): undefined. Any other value gets English, the language the interface is then shown in.
 */
export function defaultTranslationTarget(interfaceLanguage: string | undefined): string | undefined {
    if (interfaceLanguage === SOURCE_LANGUAGE) return undefined;
    return TRANSLATION_TARGETS.find((code) => code === interfaceLanguage) ?? 'en';
}

/** What a translation was made in while no target was chosen, before the interface language was used. */
const FORMER_DEFAULT_TARGET = 'en';

/**
 * The language of older stored translations to show while the user has chosen no target and none
 * is stored in the language in force: those made under the former default, English. Undefined once
 * a target is chosen, when English is the language in force anyway, and when no language is in
 * force (a Japanese interface): no translation is shown there.
 */
export function useFormerTranslationTarget(): string | undefined {
    const { i18n } = useTranslation();
    const chosen = useAppStore((s) => s.translationTargetLanguage);
    const inForce = defaultTranslationTarget(i18n.language);
    if (chosen || !inForce || inForce === FORMER_DEFAULT_TARGET) return undefined;
    return FORMER_DEFAULT_TARGET;
}

/**
 * The language translations are made in: the user's choice, else {@link defaultTranslationTarget}.
 * Undefined when there is none: no Translate control is shown, nothing is asked for and no stored
 * translation is shown.
 */
export function useTranslationTarget(): string | undefined {
    const { i18n } = useTranslation();
    const chosen = useAppStore((s) => s.translationTargetLanguage);
    // `||`: an empty string is "none chosen" too.
    return chosen || defaultTranslationTarget(i18n.language);
}

/** Where a Translate control stands: a message bubble (chat and Memories) or the blog reader. */
export type TranslateSurface = 'message' | 'blog';

const loggedHidden = new Set<TranslateSurface>();

/**
 * The Translate control of `surface` is not shown because there is no target. Logged once per
 * surface and run: a room can hold hundreds of bubbles.
 */
export function logTranslationHidden(surface: TranslateSurface): void {
    if (loggedHidden.has(surface)) return;
    loggedHidden.add(surface);
    clientLog('translation_hidden', { surface, reason: 'no_target' });
}

/** Test-only: forget which surfaces were logged. */
export function __resetTranslationHiddenLogForTests(): void {
    loggedHidden.clear();
}
