import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CLIPBOARD_TIMEOUT_MS, writeClipboardText } from './clipboardText';

const writeText = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
    vi.useFakeTimers();
    writeText.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('writeClipboardText', () => {
    it('writes the text as given and leaves no timer behind', async () => {
        await expect(writeClipboardText('日向坂 🌸\n2')).resolves.toBe('copied');
        expect(writeText.mock.calls).toEqual([['日向坂 🌸\n2']]);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('a refused write is a failed copy', async () => {
        writeText.mockRejectedValue(new DOMException('no', 'NotAllowedError'));
        await expect(writeClipboardText('a')).resolves.toBe('failed');
        expect(vi.getTimerCount()).toBe(0);
    });

    it('no clipboard at all is a failed copy', async () => {
        vi.stubGlobal('navigator', {});
        await expect(writeClipboardText('a')).resolves.toBe('failed');
        expect(vi.getTimerCount()).toBe(0);
    });

    it('a clipboard that never answers times out after the limit, not before', async () => {
        writeText.mockReturnValue(new Promise<void>(() => {}));
        const settled = vi.fn();
        void writeClipboardText('a').then(settled);
        await vi.advanceTimersByTimeAsync(CLIPBOARD_TIMEOUT_MS - 1);
        expect(settled).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(settled).toHaveBeenCalledWith('timeout');
    });
});
