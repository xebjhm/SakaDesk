import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

// Import translation files
import en from './locales/en.json';
import ja from './locales/ja.json';
import zhCN from './locales/zh-CN.json';
import zhTW from './locales/zh-TW.json';
import yue from './locales/yue.json';

// Supported languages with their display names
export const SUPPORTED_LANGUAGES = {
    en: { name: 'English', nativeName: 'English' },
    ja: { name: 'Japanese', nativeName: '日本語' },
    'zh-CN': { name: 'Simplified Chinese', nativeName: '简体中文' },
    'zh-TW': { name: 'Traditional Chinese', nativeName: '繁體中文' },
    yue: { name: 'Cantonese', nativeName: '廣東話' },
} as const;

export type SupportedLanguage = keyof typeof SUPPORTED_LANGUAGES;

// Resources object with all translations
const resources = {
    en: { translation: en },
    ja: { translation: ja },
    'zh-CN': { translation: zhCN },
    'zh-TW': { translation: zhTW },
    yue: { translation: yue },
};

/**
 * The app language for a system language tag (BCP 47, any case); undefined when there is none.
 * Chinese follows the script when the tag names one (Hant → zh-TW, Hans → zh-CN), else the region:
 * Taiwan and Macau → zh-TW, Hong Kong → yue, anything else (and bare `zh`) → zh-CN.
 */
export function matchLanguage(tag: string): SupportedLanguage | undefined {
    const [primary, ...subtags] = tag.toLowerCase().split('-');
    if (primary === 'en' || primary === 'ja' || primary === 'yue') return primary;
    if (primary !== 'zh') return undefined;
    if (subtags.includes('hant')) return 'zh-TW';
    if (subtags.includes('hans')) return 'zh-CN';
    if (subtags.includes('tw') || subtags.includes('mo')) return 'zh-TW';
    return subtags.includes('hk') ? 'yue' : 'zh-CN';
}

// Initial language is resolved synchronously from the browser locale (or the
// hard default 'en') here. The persisted user choice, and — if the user has
// none — the installer/settings.json language, are applied later by App.tsx's
// single ordered post-hydrate decision (after prefs are hydrated from the
// backend app-state store; see App.tsx). This module MUST NOT also apply
// /api/settings asynchronously: doing so raced App.tsx's apply and could flip
// the language back and forth on startup (whichever fetch resolved last won).
const initialLng = matchLanguage(navigator.language) ?? 'en';

// Initialize i18next — no LanguageDetector (it caches fallback 'en' to localStorage
// before we can check the installer setting, blocking the settings fetch entirely).
i18n
    .use(initReactI18next)
    .init({
        resources,
        lng: initialLng,
        fallbackLng: 'en',
        debug: process.env.NODE_ENV === 'development',

        interpolation: {
            escapeValue: false,
        },
    });

export default i18n;

// Re-export for convenience
export { useTranslation, Trans } from 'react-i18next';
