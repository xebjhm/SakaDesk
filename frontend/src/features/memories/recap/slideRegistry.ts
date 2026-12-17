import type React from 'react';
import type { RecapOverview, RecapSlide, RecapSlideKey } from './api';
import type { SlideProps } from './slides/common';

export interface SlideEntry {
    // Each entry renders its own slide key's data; the registry is keyed by slide key.
    component: React.ComponentType<SlideProps<any>>;
    /** No auto-advance: the slide calls `onMediaEnd` when its playback ends. */
    waitsForMedia?: boolean;
}

/** The multi-member opening's slides (`Opening.tsx`): each renders the members overview. */
export type OpeningSlideKey = 'o1_stars' | 'o2_titles';

export interface OpeningSlide {
    key: OpeningSlideKey;
    data: RecapOverview;
}

/** Anything the story player can play: a member's recap slide or an opening slide. */
export type PlayerSlide = RecapSlide | OpeningSlide;

export type SlideRegistry = Partial<Record<PlayerSlide['key'], SlideEntry>>;

/** Every recap 2.0 slide key, in the order the backend serves them (spec §7). */
export const SLIDE_KEYS: RecapSlideKey[] = [
    'cover', 'first_words', 'her_day', 'year_map', 'months', 'you',
    'reminders', 'for_you', 'voice', 'letter', 'stars', 'sentence',
];

/**
 * The recap slides' renderers. A slide with no entry is skipped (and logged) by the player.
 * Empty until the recap 2.0 slides are built, one task each.
 */
export const SLIDE_REGISTRY: SlideRegistry = {};
