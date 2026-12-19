import { describe, it, expect, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useDocumentVisible } from './useDocumentVisible';

const setVisibility = (state: DocumentVisibilityState) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    document.dispatchEvent(new Event('visibilitychange'));
};
afterEach(() => { setVisibility('visible'); });

describe('useDocumentVisible', () => {
    it('follows visibilitychange', () => {
        const { result } = renderHook(() => useDocumentVisible());
        expect(result.current).toBe(true);
        act(() => setVisibility('hidden'));
        expect(result.current).toBe(false);
        act(() => setVisibility('visible'));
        expect(result.current).toBe(true);
    });
});
