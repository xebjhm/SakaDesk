import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { markedTextAt, onCopyTextRequest, requestCopyText, textToCopy, writeTextToClipboard } from './copyText';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn(), breadcrumbCode: () => 'Error' }));
import { clientLog } from '../../utils/clientLog';

const holderWith = (html: string): HTMLElement => {
    document.body.innerHTML = html;
    return document.querySelector('[data-message-text]') as HTMLElement;
};
const select = (node: Node, start: number, end: number) => {
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    const picked = window.getSelection()!;
    picked.removeAllRanges();
    picked.addRange(range);
};

beforeEach(() => vi.mocked(clientLog).mockClear());
afterEach(() => { window.getSelection()?.removeAllRanges(); document.body.innerHTML = ''; });

describe('textToCopy', () => {
    it('is the whole text as shown when nothing is selected', () => {
        const holder = holderWith('<p data-message-text>  ひなさん、おはよう  </p>');
        expect(textToCopy(holder)).toEqual({ text: 'ひなさん、おはよう', selection: false });
    });

    it('is the selection when it touches the holder', () => {
        const holder = holderWith('<p data-message-text>おはよう、またね</p>');
        select(holder.firstChild!, 0, 4);
        expect(textToCopy(holder)).toEqual({ text: 'おはよう', selection: true });
    });

    it('ignores a selection made somewhere else', () => {
        const holder = holderWith('<p data-message-text>おはよう</p><p id="other">べつ</p>');
        select(document.getElementById('other')!.firstChild!, 0, 2);
        expect(textToCopy(holder)).toEqual({ text: 'おはよう', selection: false });
    });

    it('copies every line of a group, one per line, without what is not marked', () => {
        const holder = holderWith(
            '<div data-message-text-group>'
            + '<div><span>0:01</span><span data-message-text>いち</span></div>'
            + '<div><span>0:05</span><span data-message-text>に</span></div></div>',
        );
        expect(textToCopy(holder)).toEqual({ text: 'いち\nに', selection: false });
    });

    it('takes an explicit whole text over the holder', () => {
        expect(textToCopy(null, ' 訳文 ')).toEqual({ text: '訳文', selection: false });
    });
});

describe('markedTextAt', () => {
    it('finds the marked text around the target, or null', () => {
        document.body.innerHTML = '<p data-message-text><a id="in">x</a></p><b id="out">y</b>';
        expect(markedTextAt(document.getElementById('in'))).toBe(document.querySelector('p'));
        expect(markedTextAt(document.getElementById('out'))).toBeNull();
        expect(markedTextAt(null)).toBeNull();
    });
});

describe('requestCopyText', () => {
    it('hands the request to the host, and drops it with a breadcrumb when there is none', () => {
        const host = vi.fn();
        const off = onCopyTextRequest(host);
        requestCopyText({ text: 'a', surface: 'message', selection: false });
        expect(host).toHaveBeenCalledWith({ text: 'a', surface: 'message', selection: false });
        off();
        requestCopyText({ text: 'a', surface: 'message', selection: false });
        expect(host).toHaveBeenCalledTimes(1);
        expect(clientLog).toHaveBeenCalledWith('media_playback', { phase: 'copy', kind: 'text', surface: 'message', outcome: 'no_host' });
    });

    it('does nothing for empty text', () => {
        const host = vi.fn();
        const off = onCopyTextRequest(host);
        requestCopyText({ text: '', surface: 'message', selection: false });
        expect(host).not.toHaveBeenCalled();
        off();
    });
});

describe('writeTextToClipboard', () => {
    it('writes the text and logs codes only', async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
        await expect(writeTextToClipboard({ text: 'ひみつ', surface: 'translation', selection: true })).resolves.toBe(true);
        expect(writeText).toHaveBeenCalledWith('ひみつ');
        expect(clientLog).toHaveBeenCalledWith('media_playback', { phase: 'copy', kind: 'text_selection', surface: 'translation', outcome: 'copied' });
        expect(JSON.stringify(vi.mocked(clientLog).mock.calls)).not.toContain('ひみつ');
    });

    it('reports a refused clipboard', async () => {
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockRejectedValue(new Error('no')) }, configurable: true });
        await expect(writeTextToClipboard({ text: 'a', surface: 'message', selection: false })).resolves.toBe(false);
        expect(clientLog).toHaveBeenCalledWith('media_playback', { phase: 'copy', kind: 'text', surface: 'message', outcome: 'failed', error_type: 'Error' });
    });
});
