/**
 * The personal year poster's payload (`GET /api/memories/{service}/recap/{year}/personal`,
 * `backend/services/memories/recap_personal.py`). Dates are JST calendar dates `YYYY-MM-DD`.
 * Member ids are strings, as in the members overview.
 */
import { pollJson, type PollResult } from '../../../../utils/pollJson';
import { RECAP_TIMEOUT_MS, type RecapPhase } from '../api';

export type PersonalKind =
    | 'first_of_year' | 'began' | 'anniv' | 'letter_first' | 'letter_n' | 'letter_longest' | 'letter_month'
    | 'voice_hour' | 'count' | 'birthday' | 'moment';

export interface PersonalMember {
    member_id: string;
    name: string;
}

export interface PersonalNote {
    key: 'counted_from' | 'letter_longest' | 'letter_month' | 'birthday';
    /** `counted_from` only: the members' shared start date. */
    date?: string;
}

export interface PersonalEntry {
    date: string;
    /** `letter_month`: drawn as its month (the date is the 1st). */
    month_only: boolean;
    kind: PersonalKind;
    /** The line's key: `first_of_year.newyear`, `began`, `anniv.years`, `count.messages`, … */
    key: string;
    n: number | null;
    /** Ascending member id; empty for `letter_month`. */
    members: PersonalMember[];
    note: PersonalNote | null;
}

export interface RecapPersonal {
    year: number;
    phase: RecapPhase;
    /** At least four entries: the card and the opening's button are drawn only then. */
    offered: boolean;
    /** Members who sent the fan at least one message in the year. */
    people: number;
    single: PersonalMember | null;
    /** In date order; empty when not offered. */
    entries: PersonalEntry[];
    footer: { people: number; letters: number; oyasumi: number };
}

/** The personal year poster of one service and year (latest call wins). */
export function fetchPersonal(service: string, year: number, signal?: AbortSignal): Promise<PollResult<RecapPersonal>> {
    const url = `/api/memories/${encodeURIComponent(service)}/recap/${year}/personal`;
    return pollJson<RecapPersonal>('recap_personal', url, { timeoutMs: RECAP_TIMEOUT_MS, signal, replace: true });
}
