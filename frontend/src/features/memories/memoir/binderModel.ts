/** Pure helpers of the memoir and its binder (kept out of the component files for fast refresh). */
import { useTranslation } from '../../../i18n';
import type { BinderCard, BinderShelfKey } from '../types';
import type { CopyRef } from './cardCopy';

/** Shelf order (`cards.SHELVES`): the payload already follows it; this keeps it if it ever does not. */
export const SHELVES: readonly BinderShelfKey[] = [
    'first', 'anniversary', 'numbers', 'special', 'records', 'moments', 'you', 'change', 'graduation',
];

/** `YYYY-MM-DD` as a short numeric date in the UI language ("2024/9/14"), or the raw string. */
export function formatCardDate(day: string, lang: string): string {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
    if (!m) return day;
    const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    return new Intl.DateTimeFormat(lang, { year: 'numeric', month: 'numeric', day: 'numeric', timeZone: 'UTC' }).format(date);
}

/** Renders a copy reference. */
export function useCopy(): (ref: CopyRef) => string {
    const { t } = useTranslation();
    return (ref) => t(ref.key, ref.params);
}

/**
 * The voice chip's copy for `seconds`: 「声 {{h}}時間{{m}}分」, minutes only under an hour, hours
 * only on the hour, and null (hidden) under a minute or without a value, so it never reads 「0分」.
 */
export function voiceChip(seconds: number | null): CopyRef | null {
    if (!seconds || seconds < 60) return null;
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    if (!h) return { key: 'memories.memoir.chipVoiceMinutes', params: { m } };
    if (!m) return { key: 'memories.memoir.chipVoiceHours', params: { h } };
    return { key: 'memories.memoir.chipVoice', params: { h, m } };
}

/**
 * Days left until a locked anniversary card is earned (spec 3.2 "days to go"): the card's own
 * day progress (`backend/services/memories/cards.py` `_anniversary_cards`: `current` = today's
 * day number while she is still reaching the fan, `target` = the anniversary's, both in days for
 * `anniv.dN` and `anniv.yN`; `progress` is null once she has graduated or the subscription has
 * ended, as the card can no longer be earned). Null for any other card, an earned one, one
 * without progress, or one already at its target. Only the anniversaries have a date known in
 * advance.
 */
export function daysToGo(card: BinderCard): number | null {
    if (card.earned || !card.progress || !card.key.startsWith('anniv.')) return null;
    const left = card.progress.target - card.progress.current;
    return left > 0 ? left : null;
}
