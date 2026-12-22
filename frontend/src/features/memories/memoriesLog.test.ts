import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../utils/clientLog';
import {
    MEMORIES_PAGES, MEMORIES_PAGE_CODES, MEMORIES_VIEWS, MEMORIES_LOAD_SURFACES, MEMORIES_TOGGLES, MEMORIES_SKIP_REASONS, MEMORIES_TOGGLE_REASONS,
    RECAP_LOAD_TARGETS, RECAP_LOAD_OUTCOMES, RECAP_LOAD_SURFACES, RECAP_LOAD_REASONS, RECAP_PLAY_PHASES, RECAP_POSTER_PHASES, RECAP_POSTER_SURFACES, RECAP_POSTER_REASONS, RECAP_POSTER_OUTCOMES, RECAP_HOLD_REASONS,
    RECAP_STEP_REASONS, RECAP_COVER_VIDEO_REASONS, RECAP_LAYOUT_REASONS, RECAP_LAYOUT_FALLBACKS, RECAP_OPENING_PHASES, RECAP_OPENING_SKIP_REASONS, logMemoriesPage,
    RECAP_PERSONAL_PHASES, RECAP_PERSONAL_SURFACES, RECAP_PERSONAL_REASONS, RECAP_PERSONAL_SKIP_REASONS, RECAP_PERSONAL_LOAD_REASONS, RECAP_PERSONAL_OUTCOMES,
    MEMORIES_RADIO_PHASES, MEMORIES_RADIO_REASONS, MEMORIES_RADIO_OUTCOMES,
    MEMORIES_GACHA_PHASES, MEMORIES_GACHA_REFUSALS, MEMORIES_GACHA_OUTCOMES,
    MEMORIES_CAPSULE_PHASES, MEMORIES_CAPSULE_OUTCOMES, MEMORIES_CAPSULE_ERROR_CODES,
    logMemoriesRadio, logMemoriesGacha, logMemoriesCapsule, logRecapPoster,
    NOTIFY_OPEN_MEMORIES_PAGES, NOTIFY_OPEN_MEMORIES_REASONS,
} from './memoriesLog';
import { ALBUM_KINDS, CAPSULE_ANCHOR_KINDS, GACHA_RARITIES, GACHA_REASONS, RADIO_PROGRAMS } from './types';
import { RECAP_FACES, RECAP_POSTER_STYLES } from './recap/api';

/** The backend posts every value in this fixture (`test_client_log_api.py`). */
const FIXTURE = resolve(__dirname, '../../../../backend/tests/fixtures/memories_log_codes.json');
const CODE = /^[a-z0-9_]{1,40}$/;

/** Every code value the Memories and recap breadcrumbs can send, keyed `event.field`. */
function emitted(): Record<string, string[]> {
    return {
        'memories_page.target': MEMORIES_PAGES.map((p) => MEMORIES_PAGE_CODES[p]),
        'memories_load.target': [...MEMORIES_VIEWS],
        'memories_load.outcome': ['ok', 'error', 'timeout'],
        'memories_load.surface': [...MEMORIES_LOAD_SURFACES],
        'memories_jump.target': [...MEMORIES_VIEWS],
        'memories_toggle.target': [...MEMORIES_TOGGLES],
        'memories_toggle.outcome': ['on', 'off'],
        'memories_toggle.kind': [...ALBUM_KINDS, ...RADIO_PROGRAMS],
        'memories_toggle.reason': [...MEMORIES_TOGGLE_REASONS],
        'memories_skip.target': [...MEMORIES_VIEWS],
        'memories_skip.reason': [...MEMORIES_SKIP_REASONS],
        'memories_radio.phase': [...MEMORIES_RADIO_PHASES],
        'memories_radio.kind': [...RADIO_PROGRAMS],
        'memories_radio.reason': [...MEMORIES_RADIO_REASONS],
        'memories_radio.outcome': [...MEMORIES_RADIO_OUTCOMES],
        'memories_gacha.phase': [...MEMORIES_GACHA_PHASES],
        'memories_gacha.kind': [...GACHA_RARITIES],
        'memories_gacha.reason': [...GACHA_REASONS, ...MEMORIES_GACHA_REFUSALS],
        'memories_gacha.outcome': [...MEMORIES_GACHA_OUTCOMES],
        'memories_capsule.phase': [...MEMORIES_CAPSULE_PHASES],
        'memories_capsule.kind': [...CAPSULE_ANCHOR_KINDS],
        'memories_capsule.outcome': [...MEMORIES_CAPSULE_OUTCOMES],
        'memories_capsule.error_code': [...MEMORIES_CAPSULE_ERROR_CODES],
        'recap_load.target': [...RECAP_LOAD_TARGETS],
        'recap_load.outcome': [...RECAP_LOAD_OUTCOMES],
        'recap_load.surface': [...RECAP_LOAD_SURFACES],
        'recap_load.kind': [...RECAP_FACES],
        'recap_load.reason': [...RECAP_LOAD_REASONS],
        'recap_play.phase': [...RECAP_PLAY_PHASES],
        // The reasons kept as `as const` lists (the hold, the step, the cover clip, the sentence's side; `media` is both a
        // hold and a step reason, listed once); other recap_play reasons are free codes. So this key is not the whole set:
        // the player and the slides also emit not_built, gate, declined, left and the fallback reasons.
        'recap_play.reason': [...new Set([...RECAP_HOLD_REASONS, ...RECAP_STEP_REASONS, ...RECAP_COVER_VIDEO_REASONS, ...RECAP_LAYOUT_REASONS])],
        // Why the side rule did not decide (`layout`); the other recap_play fallbacks are free codes.
        'recap_play.fallback': [...RECAP_LAYOUT_FALLBACKS],
        'recap_poster.phase': [...RECAP_POSTER_PHASES],
        'recap_poster.surface': [...RECAP_POSTER_SURFACES],
        'recap_poster.style': [...RECAP_POSTER_STYLES],
        'recap_poster.reason': [...RECAP_POSTER_REASONS],
        'recap_poster.outcome': [...RECAP_POSTER_OUTCOMES],
        'recap_opening.phase': [...RECAP_OPENING_PHASES],
        'recap_opening.reason': [...RECAP_OPENING_SKIP_REASONS],
        'recap_personal.phase': [...RECAP_PERSONAL_PHASES],
        'recap_personal.surface': [...RECAP_PERSONAL_SURFACES],
        'recap_personal.reason': [...RECAP_PERSONAL_REASONS, ...RECAP_PERSONAL_SKIP_REASONS, ...RECAP_PERSONAL_LOAD_REASONS],
        'recap_personal.outcome': [...RECAP_PERSONAL_OUTCOMES],
        'notify_open_memories.target': NOTIFY_OPEN_MEMORIES_PAGES.map((p) => MEMORIES_PAGE_CODES[p]),
        'notify_open_memories.reason': [...NOTIFY_OPEN_MEMORIES_REASONS],
    };
}

describe('memoriesLog codes', () => {
    beforeEach(() => { vi.mocked(clientLog).mockClear(); });

    it('matches the fixture the backend allowlist test posts', () => {
        const fixture = JSON.parse(readFileSync(FIXTURE, 'utf-8')) as Record<string, string[]>;
        expect(fixture).toEqual(emitted());
    });

    it('names a recap hold\'s reason by a code: media (the voice call) or scroll (the letter)', () => {
        // In the fixture (`recap_play.reason`), and each must pass the code pattern.
        expect([...RECAP_HOLD_REASONS]).toEqual(['media', 'scroll']);
        for (const reason of RECAP_HOLD_REASONS) expect(CODE.test(reason)).toBe(true);
    });

    it('names why the player stepped by a code (phase step)', () => {
        expect([...RECAP_STEP_REASONS]).toEqual(['auto', 'key', 'click', 'media', 'start', 'error']);
        for (const reason of RECAP_STEP_REASONS) expect(CODE.test(reason)).toBe(true);
    });

    it('names the cover clip\'s reason by a code (phase cover_video)', () => {
        // In the fixture (`recap_play.reason`), and each must pass the code pattern.
        expect(RECAP_PLAY_PHASES).toContain('cover_video');
        expect([...RECAP_COVER_VIDEO_REASONS]).toEqual(['playing', 'media_error', 'play_rejected', 'bad_window', 'reduced_motion', 'still', 'user_pause', 'user_play']);
        for (const reason of RECAP_COVER_VIDEO_REASONS) expect(CODE.test(reason)).toBe(true);
    });

    it('names the closing sentence\'s side and why the rule did not decide by codes (phase layout)', () => {
        expect(RECAP_PLAY_PHASES).toContain('layout');
        expect([...RECAP_LAYOUT_REASONS]).toEqual(['text_right', 'text_left']);
        expect([...RECAP_LAYOUT_FALLBACKS]).toEqual(['no_face', 'no_size', 'portrait']);
        for (const code of [...RECAP_LAYOUT_REASONS, ...RECAP_LAYOUT_FALLBACKS]) expect(CODE.test(code)).toBe(true);
    });

    it('names the year poster page\'s decisions by codes (R4), without the 1.0 skip and replay', () => {
        expect([...RECAP_POSTER_PHASES]).toEqual([
            'open', 'close', 'layout', 'swap', 'pick', 'reset', 'choice_failed', 'save', 'save_failed', 'font_fallback', 'soft_failed',
            'photo_wait', 'picker_failed', 'photo_error', 'choice_decided', 'choice_unapplied', 'style', 'no_poster', 'save_released', 'flush',
            'photo_unshown', 'save_recapture',
        ]);
        logRecapPoster('style', { style: 'year_map', member_id: '58' });
        expect(vi.mocked(clientLog)).toHaveBeenLastCalledWith('recap_poster', { phase: 'style', style: 'year_map', member_id: '58' });
        // @ts-expect-error a style outside the vocabulary
        logRecapPoster('style', { style: 'collage' });
        logRecapPoster('picker_failed', { reason: 'sentence', error_code: 'timeout', count: 3, member_id: '58' });
        expect(vi.mocked(clientLog)).toHaveBeenLastCalledWith('recap_poster', {
            phase: 'picker_failed', reason: 'sentence', error_code: 'timeout', count: 3, member_id: '58',
        });
        expect([...RECAP_POSTER_OUTCOMES]).toEqual(['handed_off', 'settled', 'gave_up', 'cancelled', 'stored', 'not_stored', 'unknown', 'clean', 'failed']);
        // The saved variant rides on `save` as booleans.
        logRecapPoster('save', { outcome: 'handed_off', soft: true, nickname_shown: false, member_id: '58' });
        expect(vi.mocked(clientLog)).toHaveBeenLastCalledWith('recap_poster', {
            phase: 'save', outcome: 'handed_off', soft: true, nickname_shown: false, member_id: '58',
        });
        // @ts-expect-error the variant is a boolean, never a value
        logRecapPoster('save', { nickname_shown: 'ゆき' });
        // @ts-expect-error an outcome outside the vocabulary
        logRecapPoster('photo_wait', { outcome: 'something_else' });
        logRecapPoster('photo_wait', { outcome: 'gave_up', count: 4, member_id: '58' });
        expect(vi.mocked(clientLog)).toHaveBeenLastCalledWith('recap_poster', { phase: 'photo_wait', outcome: 'gave_up', count: 4, member_id: '58' });
        expect([...RECAP_POSTER_SURFACES]).toEqual(['end', 'cover']);
        expect([...RECAP_POSTER_REASONS]).toEqual([
            'vertical_right', 'vertical_left', 'horizontal', 'covers_face', 'paper', 'sentence', 'photo', 'render_failed', 'encode_failed', 'write_failed',
            'photo_unreadable', 'paper_unfit', 'text_unfit', 'choice_changed',
        ]);
        logRecapPoster('layout', { reason: 'paper_unfit', member_id: '58' });
        expect(vi.mocked(clientLog)).toHaveBeenLastCalledWith('recap_poster', { phase: 'layout', reason: 'paper_unfit', member_id: '58' });
        logRecapPoster('layout', { reason: 'vertical_left', size: 24, member_id: '58' });
        expect(vi.mocked(clientLog)).toHaveBeenLastCalledWith('recap_poster', { phase: 'layout', reason: 'vertical_left', size: 24, member_id: '58' });
        // @ts-expect-error a reason outside the vocabulary
        logRecapPoster('swap', { reason: 'something_else' });
        // @ts-expect-error never a text field
        logRecapPoster('save', { text: 'x' });
    });

    it('only emits values the backend code pattern accepts', () => {
        for (const [field, values] of Object.entries(emitted())) {
            for (const value of values) expect({ field, value: CODE.test(value) }).toEqual({ field, value: true });
        }
    });

    it('logs On This Day as a snake_case page code', () => {
        logMemoriesPage('onThisDay');
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_page', { target: 'on_this_day' });
    });

    it('adds the fun-wave pages, views, toggles and skip reasons', () => {
        expect(MEMORIES_PAGES).toEqual(expect.arrayContaining(['radio', 'gacha', 'calendar', 'day']));
        expect(['radio', 'gacha', 'calendar', 'day'].map((p) => MEMORIES_PAGE_CODES[p as keyof typeof MEMORIES_PAGE_CODES]))
            .toEqual(['radio', 'gacha', 'calendar', 'day']);
        expect(MEMORIES_VIEWS).toEqual(expect.arrayContaining([
            'radio', 'radio_members', 'radio_program', 'radio_cassettes', 'gacha', 'calendar', 'calendar_months',
            'capsule', 'capsule_due', 'same_time', 'day24', 'then_now',
        ]));
        expect(MEMORIES_TOGGLES).toEqual(expect.arrayContaining([
            'radio_program', 'cassette', 'sleep_timer', 'then_now', 'calendar_member', 'album_cover',
        ]));
        // r4: the あの日と今日 day / first-week mode pills are gone
        expect(MEMORIES_TOGGLES).not.toContain('then_now_mode');
        // r4 B1: the day view's 歷年同一天 mode
        expect(MEMORIES_VIEWS).toContain('day_years');
        expect(MEMORIES_TOGGLES).toContain('day_years');
        expect(NOTIFY_OPEN_MEMORIES_PAGES.map((p) => MEMORIES_PAGE_CODES[p])).toEqual(['on_this_day', 'memoir', 'recap']);
        expect(NOTIFY_OPEN_MEMORIES_REASONS).toEqual(['malformed', 'unknown_service', 'onboarding']);
        expect(MEMORIES_SKIP_REASONS).toContain('card_missing');
        expect(MEMORIES_SKIP_REASONS).toEqual(expect.arrayContaining([
            'transcript_missing', 'pull_missing', 'day24_thin', 'note_empty', 'same_time_none',
        ]));
        expect(MEMORIES_RADIO_PHASES).toEqual(['play', 'track', 'track_error', 'pause', 'resume', 'sleep_set', 'sleep_fade', 'end']);
        expect(MEMORIES_GACHA_PHASES).toEqual(['open', 'pull', 'reveal', 'refused', 'favorite', 'context']);
        expect(MEMORIES_CAPSULE_PHASES).toEqual(['open', 'save', 'delete', 'failed', 'resurface_open']);
    });

    it('logs the radio, gacha and capsule events with their phase and fields', () => {
        logMemoriesRadio('track', { kind: 'oyasumi', index: 2, count: 9 });
        expect(vi.mocked(clientLog)).toHaveBeenLastCalledWith('memories_radio', { phase: 'track', kind: 'oyasumi', index: 2, count: 9 });
        logMemoriesRadio('track_error', { kind: 'chrono', index: 0, reason: 'media_error' });
        expect(vi.mocked(clientLog)).toHaveBeenLastCalledWith('memories_radio', { phase: 'track_error', kind: 'chrono', index: 0, reason: 'media_error' });
        logMemoriesGacha('reveal', { kind: 'sr', reason: 'midnight', index: 1, message_id: 42 });
        expect(vi.mocked(clientLog)).toHaveBeenLastCalledWith('memories_gacha', { phase: 'reveal', kind: 'sr', reason: 'midnight', index: 1, message_id: 42 });
        logMemoriesGacha('refused', { reason: 'no_pulls_left' });
        expect(vi.mocked(clientLog)).toHaveBeenLastCalledWith('memories_gacha', { phase: 'refused', reason: 'no_pulls_left' });
        logMemoriesCapsule('save', { kind: 'card', outcome: 'created', count: 1 });
        expect(vi.mocked(clientLog)).toHaveBeenLastCalledWith('memories_capsule', { phase: 'save', kind: 'card', outcome: 'created', count: 1 });
        logMemoriesCapsule('failed', { kind: 'day', error_code: 'bad_note' });
        expect(vi.mocked(clientLog)).toHaveBeenLastCalledWith('memories_capsule', { phase: 'failed', kind: 'day', error_code: 'bad_note' });
    });

    it('gives the capsule logger no field that could carry the note body', () => {
        // @ts-expect-error the body (the fan's own words) is never a log field
        logMemoriesCapsule('save', { body: 'x' });
        // @ts-expect-error nor any free text
        logMemoriesCapsule('save', { text: 'x' });
        expect(true).toBe(true);
    });
});
