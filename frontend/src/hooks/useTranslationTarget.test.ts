import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import i18n from '../i18n';
import { useAppStore } from '../store/appStore';
import { clientLog } from '../utils/clientLog';
import {
    __resetTranslationHiddenLogForTests, defaultTranslationTarget, logTranslationHidden,
    useFormerTranslationTarget, useTranslationTarget,
} from './useTranslationTarget';

vi.mock('../utils/clientLog', () => ({ clientLog: vi.fn() }));

describe('translation target (AI-10)', () => {
    afterEach(async () => {
        await act(async () => { await i18n.changeLanguage('en'); });
        useAppStore.setState({ translationTargetLanguage: null });
    });

    it.each(['en', 'zh-TW', 'zh-CN', 'yue'])('is the interface language when none is chosen: %s', (lang) => {
        expect(defaultTranslationTarget(lang)).toBe(lang);
    });

    it.each(['fr', undefined])('stays English when the interface language cannot be a target: %s', (lang) => {
        expect(defaultTranslationTarget(lang)).toBe('en');
    });

    it('is none under a Japanese interface', () => {
        expect(defaultTranslationTarget('ja')).toBeUndefined();
    });

    it('follows a language change, and the user\'s own choice wins', async () => {
        useAppStore.setState({ translationTargetLanguage: null });
        const { result } = renderHook(() => useTranslationTarget());
        await act(async () => { await i18n.changeLanguage('zh-TW'); });
        expect(result.current).toBe('zh-TW');
        act(() => { useAppStore.setState({ translationTargetLanguage: 'yue' }); });
        expect(result.current).toBe('yue');
    });

    it('a Japanese interface has no target until a language is chosen, and none again once it is cleared', async () => {
        useAppStore.setState({ translationTargetLanguage: null });
        const { result } = renderHook(() => useTranslationTarget());
        await act(async () => { await i18n.changeLanguage('ja'); });
        expect(result.current).toBeUndefined();
        act(() => { useAppStore.setState({ translationTargetLanguage: 'zh-TW' }); });
        expect(result.current).toBe('zh-TW');
        act(() => { useAppStore.setState({ translationTargetLanguage: null }); });
        expect(result.current).toBeUndefined();
    });

    it('older English translations count only while no target is chosen and English is not in force', async () => {
        const { result } = renderHook(() => useFormerTranslationTarget());
        expect(result.current).toBeUndefined();
        await act(async () => { await i18n.changeLanguage('zh-TW'); });
        expect(result.current).toBe('en');
        act(() => { useAppStore.setState({ translationTargetLanguage: 'zh-TW' }); });
        expect(result.current).toBeUndefined();
    });

    it('older English translations do not count under a Japanese interface, chosen language or not', async () => {
        const { result } = renderHook(() => useFormerTranslationTarget());
        await act(async () => { await i18n.changeLanguage('ja'); });
        expect(result.current).toBeUndefined();
        act(() => { useAppStore.setState({ translationTargetLanguage: 'zh-TW' }); });
        expect(result.current).toBeUndefined();
    });
});

describe('the hidden Translate control breadcrumb', () => {
    beforeEach(() => {
        __resetTranslationHiddenLogForTests();
        vi.mocked(clientLog).mockClear();
    });

    it('is logged once per surface, with codes only', () => {
        logTranslationHidden('message');
        logTranslationHidden('message');
        logTranslationHidden('blog');
        logTranslationHidden('blog');
        expect(vi.mocked(clientLog).mock.calls).toEqual([
            ['translation_hidden', { surface: 'message', reason: 'no_target' }],
            ['translation_hidden', { surface: 'blog', reason: 'no_target' }],
        ]);
    });
});
