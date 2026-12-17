/**
 * Stand-in slide renderers for player and entry tests: each shows its key and the props the
 * player hands it, so the player's behaviour is tested apart from any real slide.
 */
import React from 'react';
import type { RecapSlideKey } from '../api';
import type { SlideProps } from '../slides/common';
// Type-only, so a `vi.mock('./slideRegistry')` factory can build its registry from this module.
import type { SlideRegistry } from '../slideRegistry';

/** A slide that renders the resolved nickname, with the pause and motion state as attributes. */
export function fakeSlide(key: string): React.FC<SlideProps<unknown>> {
    const Fake: React.FC<SlideProps<unknown>> = ({ nickname, paused, reducedMotion }) => (
        <p data-testid={`fake-${key}`} data-paused={String(paused)} data-reduced-motion={String(reducedMotion)}>
            {nickname}
        </p>
    );
    Fake.displayName = `FakeSlide(${key})`;
    return Fake;
}

/** A registry with a fake renderer for each of `keys`. */
export function fakeRegistry(keys: readonly RecapSlideKey[]): SlideRegistry {
    return Object.fromEntries(keys.map((key) => [key, { component: fakeSlide(key) }]));
}
