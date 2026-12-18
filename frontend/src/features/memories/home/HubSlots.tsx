import React from 'react';
import type { MemoriesRoute } from '../MemoriesFeature';
import { CapsuleResurface } from '../capsule/CapsuleResurface';
import type { HubPayload } from '../types';

interface HubSlotsProps {
    service: string;
    /** 時光膠囊 (spec 14.4), drawn below the wrapped content; null hides it. */
    capsule: HubPayload['capsule'];
    go: (next: MemoriesRoute) => void;
    /** What the capsule note sits under (the home passes nothing: the note follows the today row). */
    children?: React.ReactNode;
}

/**
 * The wave-4 slot of the hub: the resurfaced capsule note (only when the hub has one), after the
 * content it wraps. The 同じ時刻 line lives in the home's page header (`MemoriesHome`).
 */
export const HubSlots: React.FC<HubSlotsProps> = ({ capsule, go, children }) => (
    <>
        {children}
        {capsule && <CapsuleResurface item={capsule} go={go} />}
    </>
);
