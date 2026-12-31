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
import { SLIDE_KEYS, SLIDE_REGISTRY, slideJumps, type SlideRegistry } from './slideRegistry';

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

const ids = (key: RecapSlideKey, data: unknown) =>
    slideJumps({ key, data } as Parameters<typeof slideJumps>[0], SLIDE_REGISTRY).map((j) => j.message_id);

describe('slideJumps: the messages a slide shows', () => {
    it('the voice slide names its pick, the closing slide her line, first words their message', () => {
        const voice = dataOf('voice');
        expect(slideJumps({ key: 'voice', data: voice }, SLIDE_REGISTRY)).toMatchObject([
            { message_id: voice.pick.message_id, member_path: voice.pick.member_path },
        ]);
        const sentence = dataOf('sentence');
        const line = sentence.mode === 'sentence' ? sentence.sentence : sentence.photo;
        expect(ids('sentence', sentence)).toEqual([line.message_id]);
        const first = dataOf('first_words');
        expect(slideJumps({ key: 'first_words', data: first }, SLIDE_REGISTRY)).toMatchObject([
            { message_id: first.message_id, member_path: first.member_path, text: first.text, date: first.date },
        ]);
    });

    it('the cover names what it shows: the ★ clip when one plays, else the photo', () => {
        const cover = dataOf('cover');
        expect(cover.photo).not.toBeNull();
        expect(ids('cover', { ...cover, video: null })).toEqual([cover.photo!.message_id]);
        const video = { media_url: '/x.mp4', start: 0, end: 5, focus: { x: 0.5, y: 0.5 }, message_id: 70, member_path: cover.photo!.member_path };
        expect(ids('cover', { ...cover, video })).toEqual([70]);
        expect(ids('cover', { photo: null, video: null, film: [] })).toEqual([]);
    });

    it('the phrase closing (no single message) names the picture behind it', () => {
        const sentence = dataOf('sentence');
        const phrase: SlideDataOf<'sentence'> = {
            mode: 'phrase', phrase_count: 12, photo: sentence.photo, chosen_by_fan: false,
            sentence: { text: 'またね', date: null, message_id: null, member_path: null, favorited: false },
        };
        expect(ids('sentence', phrase)).toEqual([sentence.photo.message_id]);
    });

    it('a slide with several lists them in its order: pins with a message, a month\'s line or photo, bubbles, cards, gifts, ★ tiles', () => {
        const map = dataOf('year_map');
        expect(ids('year_map', map)).toEqual([...new Set(map.pins.filter((p) => p.message_id !== null).map((p) => p.message_id))]);
        const months = dataOf('months');
        expect(ids('months', months)).toEqual([...new Set(months.cells.map((c) => (c.line ?? c.photo)?.message_id).filter((v) => v != null))]);
        const you = dataOf('you');
        expect(ids('you', you).slice(0, you.bubbles.length)).toEqual(you.bubbles.map((b) => b.message_id));
        const reminders = dataOf('reminders');
        expect(ids('reminders', reminders)).toEqual(reminders.cards.map((c) => c.message_id));
        const forYou = dataOf('for_you');
        expect(ids('for_you', forYou)).toEqual(forYou.items.map((i) => i.photo.message_id));
        const stars = dataOf('stars');
        expect(ids('stars', stars)).toEqual([...new Set([...stars.photos, ...stars.texts].map((x) => x.message_id))]);
    });

    it('the letter names itself; a notes slide names the notes it shows', () => {
        const letter = dataOf('letter');
        if (letter.mode !== 'letter') throw new Error('full_final has a letter');
        expect(ids('letter', letter)).toEqual([letter.message_id]);
        const note = (message_id: number, date: string) => ({ text: `n${message_id}`, date, message_id, member_path: letter.member_path });
        const notes = { mode: 'notes' as const, notes: [note(3, '2026-09-01'), note(1, '2026-02-01'), note(2, '2026-05-01'), note(4, '2026-01-01')] };
        // the slide caps at three served, in date order
        expect(ids('letter', notes)).toEqual([1, 2, 3]);
    });

    it('her day shows counts only: no jump', () => {
        expect(SLIDE_REGISTRY.her_day?.jump).toBeUndefined();
    });

    it('leaves out a piece without a message, a bad id or an empty room, and lists a message once', () => {
        const piece = (message_id: number | null, member_path: string | null) => ({ message_id, member_path });
        const registry: SlideRegistry = {
            ...fakeRegistry(SLIDE_KEYS),
            voice: { component: () => null, jump: () => [piece(5, 'a'), null, piece(null, null), piece(0, 'a'), piece(6, ''), piece(5, 'a'), piece(5, 'b')] },
        };
        expect(slideJumps({ key: 'voice', data: dataOf('voice') }, registry)).toEqual([piece(5, 'a'), piece(5, 'b')]);
    });

    it('a quiet pin and a pin of a day without a best line name no message', () => {
        const map = dataOf('year_map');
        const pins = [
            { date: '2026-03-20', kind: 'quiet' as const, quote: null, message_id: null, member_path: null },
            { date: '2026-03-21', kind: 'top_day' as const, quote: null, n: 3, message_id: null, member_path: null },
        ];
        expect(ids('year_map', { ...map, pins })).toEqual([]);
    });
});

describe('RecapPlayer: View in chat', () => {
    const FAKE = fakeRegistry(SLIDE_KEYS);
    const withJump: SlideRegistry = {
        ...FAKE,
        voice: { ...FAKE.voice!, jump: SLIDE_REGISTRY.voice!.jump },
        reminders: { ...FAKE.reminders!, jump: SLIDE_REGISTRY.reminders!.jump },
    };
    const player = (recap: RecapPayload, registry: SlideRegistry) => (
        <RecapPlayer registry={registry} recap={recap} nickname="ゆき" serviceId="hinatazaka46" onClose={() => {}} />
    );
    const paused = () => screen.getByTestId('fake-reminders').getAttribute('data-paused');

    it('offers the shared control on a slide about one message and opens her chat at it', async () => {
        const recap = recapOf(['voice', 'first_words']);
        render(player(recap, withJump));
        const pick = dataOf('voice').pick;
        const jump = within(screen.getByTestId('recap-controls')).getByRole('button', { name: 'View in chat' });
        expect(jump).not.toHaveAttribute('aria-haspopup');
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

    it('a slide with several messages opens a list, holds the slide meanwhile, and a row opens her chat at its message', async () => {
        const recap = recapOf(['reminders', 'first_words']);
        const cards = dataOf('reminders').cards;
        render(player(recap, withJump));
        const jump = screen.getByTestId('recap-jump');
        expect(jump).toHaveAttribute('aria-haspopup', 'menu');
        expect(jump).toHaveAttribute('aria-expanded', 'false');
        expect(paused()).toBe('false');
        await userEvent.click(jump);
        expect(jump).toHaveAttribute('aria-expanded', 'true');
        expect(paused()).toBe('true');
        const rows = within(screen.getByRole('menu', { name: 'View in chat' })).getAllByRole('menuitem');
        expect(rows).toHaveLength(cards.length);
        // her words with the nickname in place of the placeholder, never the raw code
        for (const row of rows) expect(row.textContent).not.toContain('%%%');
        expect(jumpToChat).not.toHaveBeenCalled();
        await userEvent.click(rows[1]);
        expect(jumpToChat).toHaveBeenCalledTimes(1);
        expect(jumpToChat).toHaveBeenCalledWith(
            { service: 'hinatazaka46', member_path: cards[1].member_path, id: cards[1].message_id },
            recap.member.name,
            'recap',
        );
    });

    it('closing the list resumes a slide it paused, and leaves a slide the fan paused alone', async () => {
        render(player(recapOf(['reminders', 'first_words']), withJump));
        const jump = screen.getByTestId('recap-jump');
        await userEvent.click(jump);
        expect(paused()).toBe('true');
        await userEvent.click(jump);
        expect(screen.queryByRole('menu')).toBeNull();
        expect(paused()).toBe('false');

        await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
        expect(paused()).toBe('true');
        await userEvent.click(jump);
        await userEvent.click(jump);
        expect(paused()).toBe('true');
    });
});
