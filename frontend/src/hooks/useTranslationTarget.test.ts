import { describe, it, expect, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import i18n from '../i18n';
import { useAppStore } from '../store/appStore';
import { defaultTranslationTarget, useFormerTranslationTarget, useTranslationTarget } from './useTranslationTarget';

describe('translation target (AI-10)', () => {
    afterEach(async () => {
        await act(async () => { await i18n.changeLanguage('en'); });
        useAppStore.setState({ translationTargetLanguage: null });
    });

    it.each(['en', 'zh-TW', 'zh-CN', 'yue'])('is the interface language when none is chosen: %s', (lang) => {
        expect(defaultTranslationTarget(lang)).toBe(lang);
    });

    it.each(['ja', 'fr', undefined])('stays English when the interface language cannot be a target: %s', (lang) => {
        expect(defaultTranslationTarget(lang)).toBe('en');
    });

    it('follows a language change, and the user\'s own choice wins', async () => {
        useAppStore.setState({ translationTargetLanguage: null });
        const { result } = renderHook(() => useTranslationTarget());
        await act(async () => { await i18n.changeLanguage('zh-TW'); });
        expect(result.current).toBe('zh-TW');
        act(() => { useAppStore.setState({ translationTargetLanguage: 'yue' }); });
        expect(result.current).toBe('yue');
    });

    it('older English translations count only while no target is chosen and English is not in force', async () => {
        const { result } = renderHook(() => useFormerTranslationTarget());
        expect(result.current).toBeUndefined();
        await act(async () => { await i18n.changeLanguage('zh-TW'); });
        expect(result.current).toBe('en');
        act(() => { useAppStore.setState({ translationTargetLanguage: 'zh-TW' }); });
        expect(result.current).toBeUndefined();
    });
});
