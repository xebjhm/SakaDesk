/**
 * The poster picker's sentence filter as the route matches it (`GET …/recap/{year}/sentences?q=`).
 *
 * @module pickerFilter
 */

/**
 * The placeholder her stored lines hold where the fan's nickname is shown. Some lines hold the
 * full-width form (`％％％`); the route matches on NFKC-folded text on both sides, so the
 * half-width form sent here finds either.
 */
const NICKNAME_PLACEHOLDER = '%%%';

/** The longest filter the sentences route accepts (after trimming), in UTF-16 code units. */
export const FILTER_MAX = 40;

/**
 * The filter as the route matches it: the fan's own (non-empty) nickname replaced by the
 * placeholder, cut to {@link FILTER_MAX} code units (a short nickname grows into `%%%`). The cut
 * falls on a code-point boundary: a surrogate pair (an emoji) that would be cut in half is
 * dropped whole, so the filter never holds a lone surrogate (`encodeURIComponent` throws on
 * one). A cut filter is a prefix of the intended one, so it finds more, never an error.
 */
export function storedFilter(query: string, nickname: string): string {
    const nick = nickname.trim();
    if (nick === '') return query;
    const full = query.split(nick).join(NICKNAME_PLACEHOLDER);
    if (full.length <= FILTER_MAX) return full;
    const last = full.charCodeAt(FILTER_MAX - 1);
    const splitsPair = last >= 0xd800 && last <= 0xdbff;
    return full.slice(0, splitsPair ? FILTER_MAX - 1 : FILTER_MAX);
}
