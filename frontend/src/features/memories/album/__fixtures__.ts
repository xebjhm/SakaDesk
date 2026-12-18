import { memoryMessage, MEMBER_PATH } from '../__fixtures__/memories';
import type {
    AlbumColorsPayload, AlbumMembersPayload, AlbumMonthPayload, AlbumMonthSummary, AlbumMonthsPayload, NamedMemoryMessage,
} from '../types';

export { MEMBER_PATH };
export const UMIBE_PATH = '日向坂46/messages/12 海辺 しずく/40 海辺 しずく';
const ROOM = 'messages/34 空野 ひかり/58 空野 ひかり';

/** A picture of hers in `month` (`YYYY-MM`), id-keyed, naming her as the month payload does. */
export function photo(id: number, month: string, over: Partial<NamedMemoryMessage> = {}): NamedMemoryMessage {
    return {
        name: '空野 ひかり',
        person_key: `hinatazaka46|${ROOM}`,
        ...memoryMessage({
            id,
            room: ROOM,
            ts: `${month}-14T03:${String(id % 60).padStart(2, '0')}:00Z`,
            type: 'picture',
            text: null,
            media_url: `/api/content/media/hinatazaka46/${ROOM}/picture/${id}.jpg`,
            media_file: `${ROOM}/picture/${id}.jpg`,
        }),
        ...over,
    };
}

export function membersPayload(over: Partial<AlbumMembersPayload> = {}): AlbumMembersPayload {
    return {
        total: 12,
        members: [
            { member_path: MEMBER_PATH, member_id: '58', name: '空野 ひかり', avatar_url: null, count: 9 },
            { member_path: UMIBE_PATH, member_id: '40', name: '海辺 しずく', avatar_url: null, count: 3 },
        ],
        ...over,
    };
}

/** Test-only colour strings (runtime data in the app). */
export const CORAL = 'coral';

export function monthSummary(month: string, over: Partial<AlbumMonthSummary> = {}): AlbumMonthSummary {
    return {
        month,
        count: 4,
        cover: photo(1, month, { caption: 'あの日の空、%%%にも見せたかった' }),
        cover_rule: 'score',
        cover_color: CORAL,
        has_favorites: false,
        ...over,
    };
}

export function monthsPayload(months: AlbumMonthSummary[] = [monthSummary('2026-10'), monthSummary('2022-05', { cover_color: null })]): AlbumMonthsPayload {
    return { months };
}

export function monthPayload(month: string, over: Partial<AlbumMonthPayload> = {}): AlbumMonthPayload {
    return {
        month,
        items: [
            photo(1, month, { text: 'おはよう' }),
            photo(2, month, { favorited: true }),
            photo(3, month, { caption: '連写1' }),
            photo(4, month, { caption: '連写2' }),
            photo(5, month, { caption: '連写3' }),
            photo(6, month, { type: 'video', media_url: `/api/content/media/hinatazaka46/${ROOM}/video/6.mp4` }),
        ],
        bursts: [{ burst_id: 7, room: ROOM, ids: [3, 4, 5] }],
        ...over,
    };
}

export function colorsPayload(colors: AlbumColorsPayload['colors'] = { '2026-10': CORAL, '2022-05': null }): AlbumColorsPayload {
    return { colors };
}
