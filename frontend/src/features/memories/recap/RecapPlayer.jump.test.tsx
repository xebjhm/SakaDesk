import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../../i18n';

vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
vi.mock('../shared/jumpToChat', () => ({ jumpToChat: vi.fn() }));
import { jumpToChat } from '../shared/jumpToChat';
import type { RecapPayload, RecapSlideKey, SlideDataOf } from './api';
import { recapCase } from './__fixtures__/v8';
import { fakeRegistry } from './__fixtures__/fakeSlides';
import { RecapPlayer } from './RecapPlayer';
import { SLIDE_KEYS, SLIDE_REGISTRY, slideJump, type SlideRegistry } from './slideRegistry';

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => { vi.mocked(jumpToChat).mockClear(); });

function recapOf(keys: readonly RecapSlideKey[]): RecapPayload {
    const r = recapCase('full_final');
    r.slides = keys.map((k) => {
        const s = r.slides.find((x) => x.key === k);
        if (!s) throw new Error(`full_final has no ${k}`);
        return s;
    });
    return r;
}
const dataOf = <K extends RecapSlideKey>(key: K): SlideDataOf<K> =>
    recapCase('full_final').slides.find((s) => s.key === key)!.data as SlideDataOf<K>;

describe('slideJump: the one message a slide is about', () => {
    it('the voice slide names its pick, the closing slide her line, the cover its photo', () => {
        const voice = dataOf('voice');
        expect(slideJump({ key: 'voice', data: voice }, SLIDE_REGISTRY)).toMatchObject({
            message_id: voice.pick.message_id, member_path: voice.pick.member_path,
        });
        const sentence = dataOf('sentence');
        const line = sentence.mode === 'sentence' ? sentence.sentence : sentence.photo;
        expect(slideJump({ key: 'sentence', data: sentence }, SLIDE_REGISTRY)).toMatchObject({
            message_id: line.message_id, member_path: line.member_path,
        });
        const cover = { ...dataOf('cover'), video: null };
        expect(slideJump({ key: 'cover', data: cover }, SLIDE_REGISTRY)?.message_id ?? null).toBe(cover.photo?.message_id ?? null);
    });

    it('a cover that plays the ★ clip over its photo has no jump (the clip names no message)', () => {
        const cover = dataOf('cover');
        const video = { media_url: '/x.mp4', start: 0, end: 5, focus: { x: 0.5, y: 0.5 } };
        expect(cover.photo).not.toBeNull();
        expect(slideJump({ key: 'cover', data: { ...cover, video } }, SLIDE_REGISTRY)).toBeNull();
    });

    it('the phrase closing (no single message) names the picture behind it', () => {
        const sentence = dataOf('sentence');
        const phrase: SlideDataOf<'sentence'> = {
            mode: 'phrase', phrase_count: 12, photo: sentence.photo, chosen_by_fan: false,
            sentence: { text: 'またね', date: null, message_id: null, member_path: null, favorited: false },
        };
        expect(slideJump({ key: 'sentence', data: phrase }, SLIDE_REGISTRY)).toMatchObject({ message_id: sentence.photo.message_id });
    });

    it.each(['first_words', 'her_day', 'year_map', 'months', 'you', 'reminders', 'for_you', 'letter', 'stars'] as const)(
        'the %s slide names no single message',
        (key) => {
            expect(SLIDE_REGISTRY[key]?.jump).toBeUndefined();
        },
    );

    it('a cover without a photo, or a target without an id or a room, is no jump', () => {
        expect(slideJump({ key: 'cover', data: { photo: null, video: null, film: [] } }, SLIDE_REGISTRY)).toBeNull();
        const registry: SlideRegistry = { ...fakeRegistry(SLIDE_KEYS), voice: { component: () => null, jump: () => ({ message_id: 0, member_path: 'x' }) } };
        expect(slideJump({ key: 'voice', data: dataOf('voice') }, registry)).toBeNull();
        registry.voice = { component: () => null, jump: () => ({ message_id: 5, member_path: '' }) };
        expect(slideJump({ key: 'voice', data: dataOf('voice') }, registry)).toBeNull();
    });
});

describe('RecapPlayer: View in chat', () => {
    const FAKE = fakeRegistry(SLIDE_KEYS);
    const withJump: SlideRegistry = { ...FAKE, voice: { ...FAKE.voice!, jump: SLIDE_REGISTRY.voice!.jump } };
    const player = (recap: RecapPayload, registry: SlideRegistry) => (
        <RecapPlayer registry={registry} recap={recap} nickname="ゆき" serviceId="hinatazaka46" onClose={() => {}} />
    );

    it('offers the shared control on a slide about one message and opens her chat at it', async () => {
        const recap = recapOf(['voice', 'first_words']);
        render(player(recap, withJump));
        const pick = dataOf('voice').pick;
        const jump = within(screen.getByTestId('recap-controls')).getByRole('button', { name: 'View in chat' });
        await userEvent.click(jump);
        expect(jumpToChat).toHaveBeenCalledTimes(1);
        expect(jumpToChat).toHaveBeenCalledWith(
            { service: 'hinatazaka46', member_path: pick.member_path, id: pick.message_id },
            recap.member.name,
            'recap',
        );
        // The slide did not step: the click never reached a step zone.
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-slide', 'voice');
    });

    it('a slide that names no message has no jump, and the control leaves with the slide', () => {
        render(player(recapOf(['voice', 'first_words']), withJump));
        expect(screen.getByTestId('recap-jump')).toBeInTheDocument();
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-slide', 'first_words');
        expect(screen.queryByTestId('recap-jump')).toBeNull();
    });
});
