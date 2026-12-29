import { useTranslation } from '../i18n';
import { useAppStore } from '../store/appStore';

/** The languages a translation can be made in. The source is Japanese, so Japanese is not one. */
export const TRANSLATION_TARGETS = ['en', 'zh-TW', 'zh-CN', 'yue'] as const;

/**
 * The target used when the user has chosen none: the interface language. A Japanese interface
 * has no useful one (the messages are Japanese already), so it keeps English.
 */
export function defaultTranslationTarget(interfaceLanguage: string | undefined): string {
    return TRANSLATION_TARGETS.find((code) => code === interfaceLanguage) ?? 'en';
}

/** What a translation was made in while no target was chosen, before the interface language was used. */
const FORMER_DEFAULT_TARGET = 'en';

/**
 * The language of older stored translations to show while the user has chosen no target and none
 * is stored in the language in force: those made under the former default, English. Undefined once
 * a target is chosen, or when English is the language in force anyway.
 */
export function useFormerTranslationTarget(): string | undefined {
    const { i18n } = useTranslation();
    const chosen = useAppStore((s) => s.translationTargetLanguage);
    if (chosen || defaultTranslationTarget(i18n.language) === FORMER_DEFAULT_TARGET) return undefined;
    return FORMER_DEFAULT_TARGET;
}

/** The language translations are made in: the user's choice, else {@link defaultTranslationTarget}. */
export function useTranslationTarget(): string {
    const { i18n } = useTranslation();
    const chosen = useAppStore((s) => s.translationTargetLanguage);
    // `||`: an empty string is "none chosen" too.
    return chosen || defaultTranslationTarget(i18n.language);
}
