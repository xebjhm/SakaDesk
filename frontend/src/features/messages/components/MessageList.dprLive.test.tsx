import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, render } from '@testing-library/react';
import { VirtuosoMockContext } from 'react-virtuoso';
import { MessageList } from './MessageList';
import { buildTimeline } from '../timeline/buildTimeline';
import type { Message } from '../../../types';

// The real GroupedVirtuoso (MessageList.thumbs.test.tsx uses a stand-in): rows must follow a
// display-scale change while the room stays open, not only when it is reopened.
const { thumbs } = vi.hoisted(() => ({ thumbs: [] as (number | undefined)[] }));
vi.mock('../hooks/useChatScroll', () => ({ useChatScroll: () => ({ initialTopMostItemIndex: 0, handleRangeChanged: () => {} }) }));
vi.mock('./MessageBubble', () => ({
    MessageBubble: (p: { mediaThumbWidth?: number }) => { thumbs.push(p.mediaThumbWidth); return <div />; },
}));
vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));

const photo = {
    id: 1, timestamp: '2026-01-01T00:00:00Z', type: 'picture', is_favorite: false, content: null,
    media_file: 'p/1.jpg', width: 1024, height: 767,
} as Message;

function setRatio(value: number) {
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, writable: true, value });
}

describe('MessageList thumbnails on a live display-scale change (acceptance F-4)', () => {
    const original = window.devicePixelRatio;
    afterEach(() => {
        setRatio(original);
        delete (window as { matchMedia?: unknown }).matchMedia; // jsdom has none of its own
    });

    it('switches an open room from the 480 px thumbnail to the original at 150 % → 200 %', () => {
        const listeners = new Set<() => void>();
        Object.defineProperty(window, 'matchMedia', {
            configurable: true, writable: true,
            value: () => ({
                matches: true,
                addEventListener: (_: string, fn: () => void) => listeners.add(fn),
                removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
            }),
        });
        setRatio(1.5);
        render(
            <VirtuosoMockContext.Provider value={{ viewportHeight: 600, itemHeight: 100 }}>
                <MessageList memberId="room" timeline={buildTimeline([photo], [])} getSenderInfo={() => ({ name: 'n' })}
                    isUnread={() => false} onReveal={vi.fn()} onLongPress={vi.fn()} />
            </VirtuosoMockContext.Provider>,
        );
        expect(thumbs[thumbs.length - 1]).toBe(480);

        setRatio(2);
        act(() => [...listeners].forEach(fn => fn()));
        expect(thumbs[thumbs.length - 1]).toBeUndefined();
    });
});
