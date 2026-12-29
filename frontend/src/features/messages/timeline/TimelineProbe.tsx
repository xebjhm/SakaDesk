import React, { useEffect, useMemo, useRef, useState } from 'react';
import { GroupedVirtuoso, type GroupedVirtuosoHandle, type IndexLocationWithAlign, type ListRange } from 'react-virtuoso';
import { KEEP_BEHIND_SCROLL } from './voiceReach';

const GROUPS = 200;
const PER_GROUP = 10;

interface ProbeWindow extends Window {
    __probe?: {
        ranges: ListRange[];
        scrollToIndex: (location: IndexLocationWithAlign) => void;
        keepBehindScroll: (on: boolean) => void;
    };
}

/**
 * Dev-only harness for e2e/probe/grouped-virtuoso.spec.ts: a fixed-size GroupedVirtuoso
 * (200 groups x 10 rows, rows 60 px, headers 40 px, 600 px tall). `?initial=N` sets
 * initialTopMostItemIndex, `?perGroup=N` the rows of each group. Exposes `window.__probe`; its
 * `keepBehindScroll(on)` switches the list's `overscan` between 0 and the value the chat list
 * sets while a voice plays (KEEP_BEHIND_SCROLL), as MessageList does.
 */
export const TimelineProbe: React.FC = () => {
    const ref = useRef<GroupedVirtuosoHandle>(null);
    const ranges = useRef<ListRange[]>([]);
    const [initial] = useState(() => {
        const value = new URLSearchParams(window.location.search).get('initial');
        return value === null ? undefined : Number(value);
    });
    const [perGroup] = useState(() => {
        const value = new URLSearchParams(window.location.search).get('perGroup');
        return value === null ? PER_GROUP : Number(value);
    });
    const [keepBehind, setKeepBehind] = useState(false);
    const groupCounts = useMemo(() => Array.from({ length: GROUPS }, () => perGroup), [perGroup]);
    useEffect(() => {
        (window as ProbeWindow).__probe = {
            ranges: ranges.current,
            scrollToIndex: (location) => ref.current?.scrollToIndex(location),
            keepBehindScroll: setKeepBehind,
        };
    }, []);
    return (
        <div style={{ height: 600, width: 400 }}>
            <GroupedVirtuoso
                ref={ref}
                style={{ height: '100%' }}
                groupCounts={groupCounts}
                // Omit the prop rather than pass `undefined`: Virtuoso forwards any present key, and
                // `initialTopMostItemIndex={undefined}` throws "reading 'index'" (4.18.1).
                {...(initial === undefined ? {} : { initialTopMostItemIndex: initial })}
                overscan={keepBehind ? KEEP_BEHIND_SCROLL : 0}
                groupContent={(g) => <div id={`group-${g}`} style={{ height: 40 }}>Group {g}</div>}
                itemContent={(i) => <div id={`row-${i}`} style={{ height: 60 }}>Item {i}</div>}
                rangeChanged={(range) => { ranges.current.push(range); }}
            />
        </div>
    );
};
