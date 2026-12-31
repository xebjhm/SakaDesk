import { describe, it, expect, vi } from 'vitest';
import { messages, renderList } from '../../../__tests__/messageListHelpers';
import { buildTimeline } from '../timeline/buildTimeline';
import type { Letter } from '../letters';

vi.mock('react-virtuoso', async () => (await import('../../../__tests__/virtuosoMock')).virtuosoMock);
vi.mock('../hooks/useChatScroll', () => ({
    useChatScroll: () => ({ initialTopMostItemIndex: 0, handleRangeChanged: vi.fn() }),
}));
vi.mock('./MessageBubble', () => ({ MessageBubble: () => <span /> }));

describe('MessageList jump wiring', () => {
    it('jumps once to a present target and consumes it', () => {
        const onJumpToMessage = vi.fn();
        const onTargetMessageConsumed = vi.fn();
        renderList({ targetMessageId: 2, onJumpToMessage, onTargetMessageConsumed });
        expect(onJumpToMessage).toHaveBeenCalledTimes(1);
        expect(onJumpToMessage).toHaveBeenCalledWith(2);
        expect(onTargetMessageConsumed).toHaveBeenCalledTimes(1);
    });

    it('ignores a target that is not in the list', () => {
        const onJumpToMessage = vi.fn();
        const onTargetMessageConsumed = vi.fn();
        renderList({ targetMessageId: 99, onJumpToMessage, onTargetMessageConsumed });
        expect(onJumpToMessage).not.toHaveBeenCalled();
        expect(onTargetMessageConsumed).not.toHaveBeenCalled();
    });

    it('jumps once to a sent letter in the timeline and consumes it', () => {
        const letter: Letter = { id: 7, text: 'x', created_at: '2024-01-01T00:00:00Z', image_url: null, width: null, height: null };
        const onJumpToLetter = vi.fn();
        const onTargetLetterConsumed = vi.fn();
        renderList({ timeline: buildTimeline(messages, [letter]), targetLetterId: 7, onJumpToLetter, onTargetLetterConsumed });
        expect(onJumpToLetter).toHaveBeenCalledTimes(1);
        expect(onJumpToLetter).toHaveBeenCalledWith(7);
        expect(onTargetLetterConsumed).toHaveBeenCalledTimes(1);
    });

    it('waits for a letter that is not in the timeline yet', () => {
        const onJumpToLetter = vi.fn();
        const onTargetLetterConsumed = vi.fn();
        renderList({ targetLetterId: 7, onJumpToLetter, onTargetLetterConsumed });
        expect(onJumpToLetter).not.toHaveBeenCalled();
        expect(onTargetLetterConsumed).not.toHaveBeenCalled();
    });

    it('highlights only the flashed row', () => {
        const { container } = renderList({ highlightedRowKey: 'msg-2' });
        expect(container.querySelector('#msg-2')?.className).toContain('animate-landing');
        expect(container.querySelector('#msg-2')?.className).not.toContain('bg-group-subtle');
        expect(container.querySelector('#msg-1')?.className).not.toContain('animate-landing');
        expect(container.querySelector('#msg-3')?.className).not.toContain('animate-landing');
    });
});
