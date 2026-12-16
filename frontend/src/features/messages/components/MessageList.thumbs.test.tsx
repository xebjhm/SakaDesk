import { describe, it, expect, vi, beforeEach } from 'vitest';
import { buildTimeline } from '../timeline/buildTimeline';
import { renderList } from '../../../__tests__/messageListHelpers';
import type { Message } from '../../../types';

// Last thumbnail width and media box each bubble was given, by message id (the list may render more than once).
const { thumbs, boxes, columnBox } = vi.hoisted(() => ({
    thumbs: new Map<number, number | undefined>(),
    boxes: new Map<number, unknown>(),
    columnBox: { current: { width: 320, height: 500 } },
}));
vi.mock('react-virtuoso', async () => (await import('../../../__tests__/virtuosoMock')).virtuosoMock);
vi.mock('../hooks/useChatScroll', () => ({ useChatScroll: () => ({ initialTopMostItemIndex: 0, handleRangeChanged: () => {} }) }));
vi.mock('./MessageBubble', () => ({
    MessageBubble: (p: { message: { id: number }; mediaThumbWidth?: number; mediaBox?: unknown }) => {
        thumbs.set(p.message.id, p.mediaThumbWidth);
        boxes.set(p.message.id, p.mediaBox);
        return null;
    },
}));
vi.mock('../hooks/useChatMediaBox', () => ({ useChatMediaBox: () => columnBox.current }));

const pic = (id: number, file: string): Message => ({
    id, timestamp: `2026-01-0${id}T00:00:00Z`, type: 'picture', is_favorite: false, content: null,
    media_file: file, width: 800, height: 600,
} as Message);

describe('MessageList chat thumbnails (UI health #8)', () => {
    beforeEach(() => {
        thumbs.clear();
        boxes.clear();
        columnBox.current = { width: 320, height: 500 };
        Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true });
    });

    it('asks pictures for the pre-generated thumbnail when it covers their box; GIFs keep the original', () => {
        renderList({ timeline: buildTimeline([pic(1, 'p/1.jpg'), pic(2, 'p/2.gif')], []) });
        expect(thumbs.get(1)).toBe(480);
        expect(thumbs.has(2)).toBe(true);
        expect(thumbs.get(2)).toBeUndefined();
    });

    it('at a device pixel ratio of 2 the thumbnail no longer covers the box, so the original is used', () => {
        Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });
        renderList({ timeline: buildTimeline([pic(1, 'p/1.jpg')], []) });
        expect(thumbs.has(1)).toBe(true);
        expect(thumbs.get(1)).toBeUndefined();
    });
});

describe('MessageList chat media box (photos grow with the chat column)', () => {
    beforeEach(() => {
        thumbs.clear();
        boxes.clear();
        Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true });
    });

    it('hands every bubble the box for the chat column', () => {
        columnBox.current = { width: 480, height: 750 };
        renderList({ timeline: buildTimeline([pic(1, 'p/1.jpg')], []) });
        expect(boxes.get(1)).toEqual({ width: 480, height: 750 });
    });

    it('picks the thumbnail for the photo at its size in that box', () => {
        // 1600×1200 fits 480×360: the 480 thumbnail still covers it at 100 %…
        columnBox.current = { width: 480, height: 750 };
        renderList({ timeline: buildTimeline([{ ...pic(1, 'p/1.jpg'), width: 1600, height: 1200 }], []) });
        expect(thumbs.get(1)).toBe(480);
    });

    it('keeps the original when the larger box needs more than the thumbnail', () => {
        // …but 768×1024 fits 480×640, taller than the 480 thumbnail.
        columnBox.current = { width: 480, height: 750 };
        renderList({ timeline: buildTimeline([{ ...pic(1, 'p/1.jpg'), width: 768, height: 1024 }], []) });
        expect(thumbs.has(1)).toBe(true);
        expect(thumbs.get(1)).toBeUndefined();
    });
});
