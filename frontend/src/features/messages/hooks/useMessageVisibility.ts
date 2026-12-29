/**
 * Shared visibility registry for message panels inside the virtualized message
 * list. Panels (transcription/translation) register a collapse callback keyed
 * by messageId; MessageList calls the callbacks of every message it does not
 * name each time it resolves which rows the user sees. It names the rows of
 * the list's range from the first one in view on: a mounted row before that
 * is hidden behind the sticky date header, and its panels are collapsed.
 *
 * From the moment a voice plays in the room the list keeps rows mounted
 * outside its box and follows scrolls, until no voice plays and no row is
 * kept outside any more. For as long as that lasts it names every row of its
 * range, so no mounted row is told to collapse: neither a row kept outside
 * the box nor a row behind the date header. A panel then ends with its row,
 * when the list unmounts it (a panel keeps its state in its row, and
 * unsubscribes on unmount).
 *
 * This replaces IntersectionObserver-based detection, which does not reliably
 * fire on container scrolls inside react-virtuoso.
 */

import { useEffect } from 'react';

type CollapseFn = () => void;

const registry = new Map<number, Set<CollapseFn>>();

function register(messageId: number, fn: CollapseFn): () => void {
    let set = registry.get(messageId);
    if (!set) {
        set = new Set();
        registry.set(messageId, set);
    }
    set.add(fn);
    return () => {
        const current = registry.get(messageId);
        if (!current) return;
        current.delete(fn);
        if (current.size === 0) registry.delete(messageId);
    };
}

/**
 * Called by MessageList one frame after each rangeChanged event, and after a
 * scroll that changed which rows are in view while the list follows scrolls.
 * Collapses the panels of every registered messageId that is not in `keepIds`.
 */
export function notifyVisibleMessages(keepIds: ReadonlySet<number>): void {
    for (const [id, callbacks] of registry) {
        if (!keepIds.has(id)) {
            for (const cb of callbacks) cb();
        }
    }
}

/**
 * Subscribe a panel to out-of-view notifications. Active only while
 * `enabled` is true (typically while the panel is expanded) and a messageId
 * is available. Unsubscribes automatically on unmount or when enabled flips.
 */
export function useCollapseOnOutOfView(
    messageId: number | undefined,
    enabled: boolean,
    onCollapse: CollapseFn,
): void {
    useEffect(() => {
        if (!enabled || messageId === undefined) return;
        return register(messageId, onCollapse);
    }, [enabled, messageId, onCollapse]);
}
