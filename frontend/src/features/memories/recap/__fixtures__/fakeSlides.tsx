/**
 * Stand-in slide renderers for player and entry tests: each shows its key and the props the
 * player hands it, so the player's behaviour is tested apart from any real slide.
 */
import React from 'react';
import type { RecapSlideKey } from '../api';
import type { SlideProps } from '../slides/common';
// Type-only, so a `vi.mock('./slideRegistry')` factory can build its registry from this module.
import type { SlideEntry, SlideRegistry } from '../slideRegistry';

/** The resolved nickname, with the pause, motion, still and service state and the callbacks handed as attributes. */
const probe = <D,>(slideKey: string, { nickname, paused, reducedMotion, still, serviceId, onStart, onPoster, onHoldForMedia, onMediaEnd }: SlideProps<D>) => (
    <p
        data-callbacks={[onStart && 'start', onPoster && 'poster', onHoldForMedia && 'hold', onMediaEnd && 'end'].filter(Boolean).join(' ')}
        data-testid={`fake-${slideKey}`}
        data-paused={String(paused)}
        data-reduced-motion={String(reducedMotion)}
        data-still={String(still)}
        data-service={serviceId}
    >
        {nickname}
    </p>
);

/** A plain timed slide. */
export function fakeSlide<D = unknown>(key: string): React.FC<SlideProps<D>> {
    const Fake: React.FC<SlideProps<D>> = (props) => probe(key, props);
    Fake.displayName = `FakeSlide(${key})`;
    return Fake;
}

/** A gate (the cover): its own ▶ button, named "start", calls `onStart`; a "poster" button calls `onPoster` when given. */
export function fakeGate<D = unknown>(key: string): React.FC<SlideProps<D>> {
    const Fake: React.FC<SlideProps<D>> = (props) => (
        <>
            {probe(key, props)}
            <button type="button" className="pointer-events-auto" onClick={props.onStart}>start</button>
            {props.onPoster && <button type="button" className="pointer-events-auto" onClick={props.onPoster}>poster</button>}
        </>
    );
    Fake.displayName = `FakeGate(${key})`;
    return Fake;
}

/** A slide with media on demand: "hold" asks the player to wait (no reason: the default `media`), "ended" reports the end. */
export function fakeMediaSlide<D = unknown>(key: string): React.FC<SlideProps<D>> {
    const Fake: React.FC<SlideProps<D>> = (props) => (
        <>
            {probe(key, props)}
            <button type="button" className="pointer-events-auto" onClick={() => props.onHoldForMedia?.()}>hold</button>
            <button type="button" className="pointer-events-auto" onClick={props.onMediaEnd}>ended</button>
        </>
    );
    Fake.displayName = `FakeMediaSlide(${key})`;
    return Fake;
}

/**
 * A registry with a fake renderer for each of `keys`. Built with `Object.fromEntries`, which is
 * untyped, so the per-key data types are not checked here (the fakes read no data). As in the
 * real registry, `cover` is the gate; the others run on the default duration (the real months
 * and letter entries time themselves; a test that needs that names it in `overrides`).
 * `overrides` replaces or extends single entries (a duration, a dark flag, a media slide).
 */
export function fakeRegistry(
    keys: readonly RecapSlideKey[],
    overrides: Partial<Record<RecapSlideKey, Partial<SlideEntry<unknown>>>> = {},
): SlideRegistry {
    return Object.fromEntries(keys.map((key) => {
        const base: SlideEntry<unknown> = key === 'cover' ? { component: fakeGate(key), gate: true } : { component: fakeSlide(key) };
        return [key, { ...base, ...overrides[key] }];
    }));
}
