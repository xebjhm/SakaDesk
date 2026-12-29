import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { act, render } from '@testing-library/react';
import i18n from '../../i18n';
import { clientLog } from '../../utils/clientLog';
import { VoicePlayer } from './VoicePlayer';
import { VideoPlayer } from './VideoPlayer';
import { createVoiceKeeper, VoiceKeeperContext } from './voiceKeeper';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));

const setPaused = (el: HTMLMediaElement, value: boolean) => Object.defineProperty(el, 'paused', { configurable: true, value });

const VOICE = '/api/content/media/hinatazaka46/声.m4a';
const VOICE_2 = '/api/content/media/hinatazaka46/声2.m4a';
const VIDEO = '/api/content/media/hinatazaka46/動画.mp4';

/**
 * The media elements in document order, each with its own `pause` spy. jsdom's `paused` is always
 * true, so it is modelled here: false from the `play` event (see `fire`) until `pause()`.
 */
function players(container: HTMLElement) {
    return [...container.querySelectorAll<HTMLMediaElement>('audio, video')].map((el) => {
        setPaused(el, true);
        el.pause = vi.fn(() => setPaused(el, true));
        return el;
    });
}
const fire = (el: HTMLMediaElement, type: string) => act(() => {
    setPaused(el, type !== 'play');
    el.dispatchEvent(new Event(type));
});

describe('one chat player at a time (FEMM-8)', () => {
    beforeAll(async () => { await i18n.changeLanguage('en'); });
    beforeEach(() => { vi.mocked(clientLog).mockClear(); });

    it.each([
        ['a second voice pauses the first', <VoicePlayer key="a" src={VOICE} />, <VoicePlayer key="b" src={VOICE_2} />],
        ['a video pauses a voice', <VoicePlayer key="a" src={VOICE} />, <VideoPlayer key="b" src={VIDEO} />],
        ['a voice pauses a video', <VideoPlayer key="a" src={VIDEO} />, <VoicePlayer key="b" src={VOICE} />],
        ['the gallery player pauses a bubble', <VoicePlayer key="a" src={VOICE} />, <VoicePlayer key="b" src={VOICE_2} variant="gallery" viewerMode />],
    ])('%s', (_name, first, second) => {
        const { container } = render(<>{first}{second}</>);
        const [a, b] = players(container);
        fire(a, 'play');
        expect(a.pause).not.toHaveBeenCalled();
        fire(b, 'play');
        expect(a.pause).toHaveBeenCalledTimes(1);
        expect(b.pause).not.toHaveBeenCalled();
        expect(clientLog).toHaveBeenCalledWith('media_playback', expect.objectContaining({ phase: 'play', outcome: 'paused_other' }));
    });

    it.each(['pause', 'ended'])('leaves a player alone that already stopped (%s)', (stopped) => {
        const { container } = render(<><VoicePlayer src={VOICE} /><VoicePlayer src={VOICE_2} /></>);
        const [a, b] = players(container);
        fire(a, 'play');
        // `paused` stays false here, so only the event itself can have given the place up.
        act(() => { a.dispatchEvent(new Event(stopped)); });
        fire(b, 'play');
        expect(a.pause).not.toHaveBeenCalled();
        expect(clientLog).not.toHaveBeenCalledWith('media_playback', expect.objectContaining({ outcome: 'paused_other' }));
        fire(a, 'play'); // the rule is at work: b is the one playing now
        expect(b.pause).toHaveBeenCalledTimes(1);
    });

    it('leaves a player alone that something else has just paused (Memories\' coordinator), before its pause event', () => {
        const { container } = render(<><VoicePlayer src={VOICE} /><VoicePlayer src={VOICE_2} /></>);
        const [a, b] = players(container);
        fire(a, 'play');
        a.pause();
        fire(b, 'play');
        expect(a.pause).toHaveBeenCalledTimes(1);
        expect(clientLog).not.toHaveBeenCalledWith('media_playback', expect.objectContaining({ outcome: 'paused_other' }));
        fire(a, 'play');
        expect(b.pause).toHaveBeenCalledTimes(1);
    });

    it('forgets a player that was unmounted', () => {
        const { container, rerender } = render(<><VoicePlayer key="a" src={VOICE} /><VoicePlayer key="b" src={VOICE_2} /></>);
        const [a, b] = players(container);
        fire(a, 'play');
        rerender(<><VoicePlayer key="b" src={VOICE_2} /><VideoPlayer key="c" src={VIDEO} /></>);
        vi.mocked(a.pause).mockClear();
        setPaused(a, false); // so only the clean-up on unmount can keep it out
        fire(b, 'play');
        expect(a.pause).not.toHaveBeenCalled();
        fire(container.querySelector('video')!, 'play'); // the rule is at work for those that stay
        expect(b.pause).toHaveBeenCalledTimes(1);
    });

    describe('a voice that plays on without its row (voiceKeeper)', () => {
        /** A held voice whose row was unmounted, and a second player `b` beside it. */
        function heldBeside() {
            const holder = document.createElement('div');
            document.body.appendChild(holder);
            const list = { distance: 0 };
            const keeper = createVoiceKeeper({
                holder: () => holder, shownRoom: () => 'room', hasRow: () => true, isRowMounted: () => false,
                distance: () => list.distance, reachPx: 800,
            });
            keeper.open('room');
            const ui = (withRow: boolean) => (
                <VoiceKeeperContext.Provider value={keeper}>
                    {withRow && <div id="msg-1"><VoicePlayer src={VOICE} /></div>}
                    <VideoPlayer src={VIDEO} />
                </VoiceKeeperContext.Provider>
            );
            const { container, rerender } = render(ui(true));
            const [a, b] = players(container);
            fire(a, 'play');
            rerender(ui(false));
            expect(a.parentElement).toBe(holder);
            vi.mocked(clientLog).mockClear();
            return { a, b, keeper, list, holder };
        }

        it('is paused when another player starts', () => {
            const { a, b, keeper, holder } = heldBeside();
            fire(b, 'play');
            expect(a.pause).toHaveBeenCalledTimes(1);
            expect(clientLog).toHaveBeenCalledWith('media_playback', expect.objectContaining({ outcome: 'paused_other' }));
            act(() => { a.dispatchEvent(new Event('pause')); });
            expect(keeper.holds()).toBe(false);
            holder.remove();
        });

        it('is forgotten once the keeper stopped it', () => {
            const { a, b, keeper, list, holder } = heldBeside();
            list.distance = 801;
            keeper.check();
            vi.mocked(a.pause).mockClear();
            setPaused(a, false); // so only the keeper's own clean-up can keep it out
            fire(b, 'play');
            expect(a.pause).not.toHaveBeenCalled();
            holder.remove();
        });
    });
});
