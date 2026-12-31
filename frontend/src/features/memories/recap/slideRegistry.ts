import type React from 'react';
import { DAY_NIGHT_FROM } from '../../../design/tokens/recap';
import type { RecapOverview, RecapSlide, RecapSlideKey, SlideDataOf } from './api';
import { letterDurationMs, letterNotes } from './recapCopy';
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
    /**
     * The slide is dark (white ink): the whole progress bar and the player's buttons take their
     * light-on-dark look. One of three cases: see {@link darkSpan} for a paper slide whose ground
     * turns dark in part, and neither for a paper slide (dark ink on the whole top band).
     */
    dark?: boolean | ((data: D) => boolean);
    /**
     * The share of the stage's width (from, to) whose top band is dark although the slide is not
     * `dark` (her_day's night side): each progress segment whose centre lies in it, and the Pause /
     * Close group when its centre (0.93) does, take the light-on-dark look; the rest stay as on
     * paper. Ignored on a `dark` slide (the whole width is dark).
     */
    darkSpan?: readonly [number, number];
    /**
     * The cover: no timer, no progress bar, no step zones. The player waits for the slide's own
     * ▶ (`onStart`), Space or →; ← does nothing there.
     */
    gate?: boolean;
    /**
     * The messages the slide shows, in the order it shows them (one for her closing line, the
     * voice pick or the cover; several for the months, her words to the fan, the ★ wall): the
     * player offers "View in chat" for them, straight to the message when there is one, through
     * a list when there are several. A slide of counts alone (her day) has no `jump`.
     */
    jump?: (data: D) => SlideJump | readonly (SlideJump | null)[] | null;
}

/**
 * A message a slide can open in her chat: its id in the room at `member_path` (the chat path).
 * `date` (served `YYYY-MM-DD`) and `text` (her words, with the nickname placeholder; null or
 * absent for a photo, a clip or a voice message) name it in the list of a slide with several.
 */
export interface SlideJump {
    message_id: number | null;
    member_path: string | null;
    date?: string | null;
    text?: string | null;
}

/** A jump the chat can open: `SlideJump` with its message. */
export type SlideJumpTarget = SlideJump & { message_id: number; member_path: string };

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

/**
 * The share of the stage's width whose top band is dark: `[0, 1]` for a dark slide, the entry's
 * `darkSpan` for a paper slide that turns dark in part, else `null` (all paper).
 */
export function slideDarkSpan(slide: PlayerSlide, registry: SlideRegistry): readonly [number, number] | null {
    if (slideIsDark(slide, registry)) return [0, 1];
    return entryOf(slide, registry)?.darkSpan ?? null;
}

const isTarget = (j: SlideJump | null): j is SlideJumpTarget =>
    j !== null && typeof j.message_id === 'number' && j.message_id > 0 && typeof j.member_path === 'string' && j.member_path !== '';

/**
 * The messages the player's "View in chat" offers for `slide`, in the slide's order: every entry
 * of the registry's `jump` that names a message (a piece without one is left out), each message
 * once. Empty when the slide has none.
 */
export function slideJumps(slide: PlayerSlide, registry: SlideRegistry): SlideJumpTarget[] {
    const named = entryOf(slide, registry)?.jump?.(slide.data) ?? null;
    const list: readonly (SlideJump | null)[] = named === null ? [] : Array.isArray(named) ? named : [named as SlideJump];
    const seen = new Set<string>();
    return list.filter(isTarget).filter((j) => {
        const key = `${j.member_path}\u0000${j.message_id}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

/** Every recap 2.0 slide key, in the order the backend serves them (spec §7). */
export const SLIDE_KEYS: RecapSlideKey[] = [
    'cover', 'first_words', 'her_day', 'year_map', 'months', 'you',
    'reminders', 'for_you', 'voice', 'letter', 'stars', 'sentence',
];

/**
 * The recap slides' renderers. A slide with no entry is skipped (and logged) by the player.
 * It holds every slide key of the payload, with its component, its duration, whether it is dark (`dark`, `darkSpan`), whether it is the gate and the messages it shows (`jump`).
 */
export const SLIDE_REGISTRY: SlideRegistry = {
    // What the cover shows: the ★ clip when one plays over the photo, else the photo.
    cover: { component: Cover, gate: true, jump: (d) => d.video ?? d.photo },
    first_words: { component: FirstWords, jump: (d) => d },
    // The day sky turns to night from DAY_NIGHT_FROM: the chrome over that side takes its light form.
    her_day: { component: HerDay, darkSpan: [DAY_NIGHT_FROM, 1] },
    year_map: { component: YearMap, jump: (d) => d.pins.map((p) => ({ ...p, text: p.quote })) },
    // Each month in turn (at most twelve), then the grid: the slide's own clock reads the same constants.
    months: {
        component: Months,
        durationMs: (d) => monthsDurationMs(d.cells.length),
        // A month's line, or its photo when it has no line.
        jump: (d) => d.cells.map((c) => c.line ?? c.photo),
    },
    you: { component: You, jump: (d) => [...d.bubbles, d.only_name] },
    reminders: { component: Reminders, jump: (d) => d.cards },
    for_you: { component: ForYou, jump: (d) => d.items.map((i) => ({ ...i.photo, text: i.caption || null })) },
    // Eight seconds unless the reader answers the call; then it waits for the audio (onHoldForMedia).
    voice: { component: Voice, dark: true, jump: (d) => d.pick },
    // Fourteen seconds to read a letter; the default eight for two or three short notes.
    // The letter itself; without one, the notes the slide shows.
    letter: { component: Letter, durationMs: letterDurationMs, jump: (d) => (d.mode === 'letter' ? d : letterNotes(d).notes) },
    stars: { component: Stars, jump: (d) => [...d.photos, ...d.texts] },
    // The closing picture: white text on her photo, so the player's chrome takes its light form.
    // Her line when the slide shows one; in phrase mode (no single message) the picture behind it.
    sentence: { component: Sentence, dark: true, jump: (d) => (d.mode === 'sentence' ? d.sentence : d.photo) },
};
