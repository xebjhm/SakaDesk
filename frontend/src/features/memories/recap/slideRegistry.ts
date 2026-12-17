import type React from 'react';
import type { RecapOverview, RecapSlide, RecapSlideKey, SlideDataOf } from './api';
import { letterDurationMs } from './recapCopy';
import type { SlideProps } from './slides/common';
import { Cover } from './slides/Cover';
import { FirstWords } from './slides/FirstWords';
import { ForYou } from './slides/ForYou';
import { HerDay } from './slides/HerDay';
import { Letter } from './slides/Letter';
import { Months } from './slides/Months';
import { monthsDurationMs } from './slides/kit/monthsClock';
import { Reminders } from './slides/Reminders';
import { Sentence } from './slides/Sentence';
import { Stars } from './slides/Stars';
import { Voice } from './slides/Voice';
import { YearMap } from './slides/YearMap';
import { You } from './slides/You';

/** How long a slide shows when its entry names no duration (spec §3). */
export const DEFAULT_SLIDE_MS = 8000;

/**
 * How the player plays one slide key. `D` is that key's data; the registry is keyed by slide
 * key, so an entry only ever sees its own key's data.
 */
export interface SlideEntry<D> {
    component: React.ComponentType<SlideProps<D>>;
    /** Time on screen before the player moves on; a function reads the slide's data. Default {@link DEFAULT_SLIDE_MS}. */
    durationMs?: number | ((data: D) => number);
    /** The slide is dark (white ink): the progress bar and the player's buttons take their light-on-dark look. */
    dark?: boolean | ((data: D) => boolean);
    /**
     * The cover: no timer, no progress bar, no step zones. The player waits for the slide's own
     * ▶ (`onStart`), Space or →; ← does nothing there.
     */
    gate?: boolean;
}

/** The multi-member opening's slides (`Opening.tsx`): each renders the members overview. */
export type OpeningSlideKey = 'o1_stars' | 'o2_titles';

export interface OpeningSlide {
    key: OpeningSlideKey;
    data: RecapOverview;
}

/** Anything the story player can play: a member's recap slide or an opening slide. */
export type PlayerSlide = RecapSlide | OpeningSlide;

/** The data of the player slide `K`. */
export type PlayerSlideData<K extends PlayerSlide['key']> = K extends RecapSlideKey ? SlideDataOf<K> : OpeningSlide['data'];

/** Each key's entry is typed by that key's data, so a renderer registered under the wrong key is a type error. */
export type SlideRegistry = { [K in PlayerSlide['key']]?: SlideEntry<PlayerSlideData<K>> };

/**
 * The entry for `slide`, typed for the slide's own data. TypeScript cannot correlate the union
 * `slide.key` with `registry[slide.key]` (each key has its own data type), so this is the one
 * place that casts; it is sound because the registry is keyed by slide key.
 */
export function entryOf(slide: PlayerSlide, registry: SlideRegistry): SlideEntry<PlayerSlide['data']> | undefined {
    return registry[slide.key] as SlideEntry<PlayerSlide['data']> | undefined;
}

/**
 * The slide's time on screen in ms, or `null` for a gate (it waits for the viewer). A slide
 * with no entry has no time either: the player never plays it.
 */
export function slideDurationMs(slide: PlayerSlide, registry: SlideRegistry): number | null {
    const entry = entryOf(slide, registry);
    if (!entry || entry.gate) return null;
    const { durationMs } = entry;
    if (durationMs === undefined) return DEFAULT_SLIDE_MS;
    return typeof durationMs === 'function' ? durationMs(slide.data) : durationMs;
}

/**
 * How long `slides` show when played through `registry`: the sum of their durations (a gate and
 * a slide with no entry count nothing). The cover's length hint reads it, so the estimate is
 * the player's own clock (a letter's fourteen seconds included), not a guess per slide.
 */
export function showDurationMs(slides: readonly PlayerSlide[], registry: SlideRegistry): number {
    return slides.reduce((sum, slide) => sum + (slideDurationMs(slide, registry) ?? 0), 0);
}

/** Whether the slide is dark (white ink on a dark ground). */
export function slideIsDark(slide: PlayerSlide, registry: SlideRegistry): boolean {
    const dark = entryOf(slide, registry)?.dark;
    return typeof dark === 'function' ? dark(slide.data) : !!dark;
}

/** Every recap 2.0 slide key, in the order the backend serves them (spec §7). */
export const SLIDE_KEYS: RecapSlideKey[] = [
    'cover', 'first_words', 'her_day', 'year_map', 'months', 'you',
    'reminders', 'for_you', 'voice', 'letter', 'stars', 'sentence',
];

/**
 * The recap slides' renderers. A slide with no entry is skipped (and logged) by the player.
 * The recap 2.0 slides are added one task each.
 */
export const SLIDE_REGISTRY: SlideRegistry = {
    cover: { component: Cover, gate: true },
    first_words: { component: FirstWords },
    her_day: { component: HerDay },
    year_map: { component: YearMap },
    // Each month in turn (at most twelve), then the grid: the slide's own clock reads the same constants.
    months: { component: Months, durationMs: (d) => monthsDurationMs(d.cells.length) },
    you: { component: You },
    reminders: { component: Reminders },
    for_you: { component: ForYou },
    // Eight seconds unless the reader answers the call; then it waits for the audio (onHoldForMedia).
    voice: { component: Voice, dark: true },
    // Fourteen seconds to read a letter; the default eight for two or three short notes.
    letter: { component: Letter, durationMs: letterDurationMs },
    stars: { component: Stars },
    // The closing picture: white text on her photo, so the player's chrome takes its light form.
    sentence: { component: Sentence, dark: true },
};
