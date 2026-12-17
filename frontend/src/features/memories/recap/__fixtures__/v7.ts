/**
 * Typed loader over the v7 contract fixture (`contract/recap_v7.json`, real backend output on
 * synthetic archives). Tests build their payloads from these cases instead of hand-written
 * ones, so a slide is always tested against data the backend really serves; `contract.test.ts`
 * checks the JSON against the types this loader casts to.
 */
import fixture from './contract/recap_v7.json';
import type { RecapOverview, RecapPayload, RecapSlideKey, RecapYears, SlideDataOf } from '../api';

export type RecapCaseName = keyof typeof fixture.member_recaps;

const CASES = fixture.member_recaps as unknown as Record<RecapCaseName, RecapPayload>;

/** Every case of the fixture, in file order. */
export const RECAP_CASES = Object.keys(CASES) as RecapCaseName[];

/** A fresh deep copy of one case, safe to mutate. */
export function recapCase(name: RecapCaseName): RecapPayload {
    return structuredClone(CASES[name]);
}

/** The data of the recap's slide `key`; throws when the recap has no such slide. */
export function slideOf<K extends RecapSlideKey>(recap: RecapPayload, key: K): SlideDataOf<K> {
    const slide = recap.slides.find((s) => s.key === key);
    if (!slide) throw new Error(`recap has no ${key} slide`);
    return slide.data as SlideDataOf<K>;
}

/** A copy of `recap` whose slide `key` has `patch` merged into its data; throws when absent. */
export function withSlide<K extends RecapSlideKey>(
    recap: RecapPayload, key: K, patch: Partial<SlideDataOf<K>>,
): RecapPayload {
    const copy = structuredClone(recap);
    const slide = copy.slides.find((s) => s.key === key);
    if (!slide) throw new Error(`recap has no ${key} slide`);
    slide.data = { ...slide.data, ...patch } as typeof slide.data;
    return copy;
}

/** A fresh copy of the members overview. */
export function overviewFixture(): RecapOverview {
    return structuredClone(fixture.overview as RecapOverview);
}

/** A fresh copy of the years shelf. */
export function yearsFixture(): RecapYears {
    return structuredClone(fixture.years as RecapYears);
}
