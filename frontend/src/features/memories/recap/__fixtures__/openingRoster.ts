/** A multi-member overview of any size for the gallery's opening pages. Invented names only. */
import type { RecapOverview, RecapOverviewMember } from '../api';
import { overviewFixture } from './v8';

/** The role titles in the backend's order (`TITLE_ORDER` in `recap.py`): at most one member each. */
const TITLE_KEYS = [
    'recap.titles.morning', 'recap.titles.nickname', 'recap.titles.longest', 'recap.titles.voice',
    'recap.titles.night', 'recap.titles.photos', 'recap.titles.first',
] as const;

const NAMED = ['空野 ひかり', '海辺 しずく', '月丘 みのり', '雲井 つばさ', '森川 つむぎ'] as const;

/**
 * `count` members in star order: the first seven are full-tier and hold one title each (as many
 * as there are), the first is the oshi, the third sent the year's first message; every fifth
 * member from the eighth on has no recap. `null`: the contract fixture's own overview.
 */
export function openingRoster(count: number | null): RecapOverview {
    const base = overviewFixture();
    if (count === null) return base;
    const members: RecapOverviewMember[] = Array.from({ length: count }, (_, i) => {
        const id = String(300 + i);
        const name = NAMED[i] ?? `メンバー${i + 1}`;
        const none = i >= TITLE_KEYS.length && i % 5 === 2;
        const tier: RecapOverviewMember['tier'] = none ? 'none' : i < TITLE_KEYS.length ? 'full' : 'standard';
        return {
            member_path: `日向坂46/messages/${id} ${name}/${id} ${name}`,
            member_id: id,
            name,
            tier,
            oshi: i === 0,
            title_key: i < TITLE_KEYS.length ? TITLE_KEYS[i] : null,
        };
    });
    return {
        ...base,
        members,
        opening: {
            star_order: members.map((m) => m.member_id),
            first_message: { member_id: members[Math.min(2, count - 1)].member_id, ts: `${base.year - 1}-12-31T15:00:07Z` },
            oyasumi_total: null,
        },
    };
}
