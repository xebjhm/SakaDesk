/**
 * What `Opening` hands its last slide for the personal year poster (posters spec §4.4): the key of
 * its last slide, the action (null when the poster is not offered) and the poster's title
 * (`personalTitle`, as the entry card draws it). The story player hands callbacks only to the
 * gate slide, so `OpeningPersonalButton` (`OpeningPersonal.tsx`) reads them from here.
 */
import { createContext } from 'react';
import type { Part } from './personalCopy';

export interface OpeningPersonalValue {
    lastKey: string | null;
    onPersonal: (() => void) | null;
    title: Part[][] | null;
}

export const OpeningPersonalContext = createContext<OpeningPersonalValue>({ lastKey: null, onPersonal: null, title: null });
