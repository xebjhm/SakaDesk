import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { StrictMode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

vi.mock('../../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
const audio = vi.hoisted(() => ({ made: [] as Array<import('../__fixtures__/fakeAudio').FakeAudio>, order: [] as string[] }));
vi.mock('../../shared/clipSequencer', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../shared/clipSequencer')>();
    const { FakeAudio } = await import('../__fixtures__/fakeAudio');
    return {
        ...actual,
        createAudioElement: () => {
            const a = new FakeAudio();
            const play = a.play.bind(a);
            a.play = () => {
                audio.order.push('play');
                return play();
            };
            audio.made.push(a);
            return a as unknown as HTMLAudioElement;
        },
    };
});
import { clientLog } from '../../../../utils/clientLog';
import i18n from '../../../../i18n';
import type { RecapPayload, VoiceData } from '../api';
import { recapCase, slideOf, withSlide, type RecapCaseName } from '../__fixtures__/v8';
import { GALLERY_VARIANTS } from '../__fixtures__/galleryVariants';
import { SLIDE_REGISTRY, type SlideRegistry } from '../slideRegistry';
import { RecapPlayer, STILL_CLASS } from '../RecapPlayer';
import { useVoicePlayback } from '../../shared/voicePlayback';
import { SlideCallAt } from './kit/callShot';
import { FAILED_LINGER_MS, VOICE_PLAYBACK_KEY, Voice } from './Voice';

interface Opts {
    reducedMotion?: boolean; still?: boolean; paused?: boolean;
    onHoldForMedia?: () => void; onMediaEnd?: () => void;
}

const slide = (recap: RecapPayload, opts: Opts = {}) => (
    <Voice
        data={slideOf(recap, 'voice')}
        recap={recap}
        nickname="ゆき"
        serviceId="hinatazaka46"
        reducedMotion={opts.reducedMotion ?? false}
        paused={opts.paused ?? false}
        still={opts.still ?? false}
        onHoldForMedia={opts.onHoldForMedia ?? (() => {})}
        onMediaEnd={opts.onMediaEnd ?? (() => {})}
    />
);
const renderVoice = (recap: RecapPayload, opts: Opts = {}) => render(slide(recap, opts));
const voice = (name: RecapCaseName, opts?: Opts) => renderVoice(recapCase(name), opts);
const withVoice = (patch: Partial<VoiceData>, name: RecapCaseName = 'full_final') => withSlide(recapCase(name), 'voice', patch);
const withPick = (patch: Partial<VoiceData['pick']>) => {
    const recap = recapCase('full_final');
    return withSlide(recap, 'voice', { pick: { ...slideOf(recap, 'voice').pick, ...patch } });
};

const answer = () => screen.getByTestId('voice-answer');
const decline = () => screen.getByTestId('voice-decline');
const hint = () => screen.getByTestId('voice-hint').textContent;
const playLogs = () => vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'recap_play').map(([, f]) => f);
const fallbacks = () => playLogs().filter((f) => f?.phase === 'data_fallback').map((f) => f?.reason);
const last = () => audio.made[audio.made.length - 1];
/**
 * Blocked the design system's way: still a focusable button (not native `disabled`), `aria-disabled`,
 * its reason as its description and title; a press does nothing (each test checks what it would do).
 */
function expectBlocked(b: HTMLElement, reason: string) {
    expect(b).not.toHaveAttribute('disabled');
    expect(b).toHaveAttribute('aria-disabled', 'true');
    expect(b).not.toHaveAttribute('tabindex');
    expect(b).toHaveAccessibleDescription(reason);
    expect(b).toHaveAttribute('title', reason);
}
function expectLive(b: HTMLElement) {
    expect(b).not.toHaveAttribute('disabled');
    expect(b).not.toHaveAttribute('aria-disabled');
    expect(b).not.toHaveAttribute('title');
}
const PAUSED = '回顧暫停中。';
const CANNOT = '這一通現在無法播放。';

/**
 * Makes every `play()` from now on stay pending until the test settles it, as a browser does while
 * the audio loads. `abort(i)` rejects play `i` as a browser does when `pause()` comes first.
 */
async function pendingPlays() {
    const { FakeAudio } = await import('../__fixtures__/fakeAudio');
    const plays: Array<{ resolve: () => void; reject: (e: unknown) => void }> = [];
    const spy = vi.spyOn(FakeAudio.prototype, 'play').mockImplementation(function (this: { playCalls: number; paused: boolean }) {
        this.playCalls += 1;
        this.paused = false;
        return new Promise<void>((resolve, reject) => { plays.push({ resolve, reject }); });
    });
    const abort = (i: number) => act(async () => {
        plays[i].reject(Object.assign(new Error('The play() request was interrupted by a call to pause().'), { name: 'AbortError' }));
        await Promise.resolve();
    });
    const resolve = (i: number) => act(async () => { plays[i].resolve(); await Promise.resolve(); });
    return { plays, spy, abort, resolve };
}

/** Lets a `play()` promise settle. */
const flush = () => act(async () => { await Promise.resolve(); });

/** Renders the slide with spies and answers the call. */
async function answered(recap: RecapPayload = recapCase('full_final'), opts: Opts = {}) {
    const onHoldForMedia = vi.fn(() => { audio.order.push('hold'); });
    const onMediaEnd = vi.fn();
    const view = renderVoice(recap, { ...opts, onHoldForMedia, onMediaEnd });
    fireEvent.click(answer());
    await flush();
    return { ...view, onHoldForMedia, onMediaEnd, audio: last() };
}

beforeEach(async () => {
    await i18n.changeLanguage('zh-TW');
    vi.mocked(clientLog).mockClear();
    audio.made.length = 0;
    audio.order.length = 0;
    useVoicePlayback.setState({ playing: null, handle: null });
});
afterEach(() => { vi.useRealTimers(); });

describe('Voice: what it says', () => {
    it('is registered as a dark timed slide on the default duration', () => {
        expect(SLIDE_REGISTRY.voice?.component).toBe(Voice);
        expect(SLIDE_REGISTRY.voice?.dark).toBe(true);
        expect(SLIDE_REGISTRY.voice?.gate).toBeFalsy();
        expect(SLIDE_REGISTRY.voice?.durationMs).toBeUndefined();
    });

    it('draws the served minutes, the calls, the night line and the longest call on the night ground', () => {
        voice('full_final');
        expect(screen.getByTestId('slide-frame')).toHaveAttribute('data-variant', 'night');
        expect(screen.getByText('第二章 ・ 聲音')).toBeInTheDocument();
        const minutes = screen.getByTestId('voice-minutes');
        // The number and its unit, a space between them for a screen reader.
        expect(minutes.textContent).toBe('7 分鐘');
        expect(screen.getByTestId('voice-minutes-number')).toHaveClass('text-stage-170');
        expect(screen.getByRole('heading').textContent).toBe('這一年，她打給你 6 次。');
        expect(screen.getAllByTestId('voice-clause')).toHaveLength(2);
        // All six came at night: said directly.
        expect(screen.getByTestId('voice-night').textContent).toBe('每一通，都在晚上 10 點到凌晨 4 點之間。');
        expect(screen.getByTestId('voice-longest').textContent).toBe('最長的一通：3 月 20 日，1 分 5 秒。');
        expect(fallbacks()).toEqual([]);
    });

    it('when some of the calls came at night, it counts them', () => {
        renderVoice(GALLERY_VARIANTS['v-voice-pick-longest']());
        expect(screen.getByTestId('voice-night').textContent).toBe('其中 5 次，在晚上 10 點到凌晨 4 點之間。');
    });

    it('the call card: her avatar or initial in the rings, her name in her language, the status, the hint', () => {
        voice('full_final');
        const name = screen.getByTestId('voice-name');
        expect(name).toHaveAttribute('lang', 'ja');
        expect(name.textContent).toBe('空野 ひかり');
        // No avatar is served: the initial at the avatar's size.
        const avatar = screen.getByTestId('voice-avatar');
        expect(avatar.querySelector('img')).toBeNull();
        expect(avatar.firstElementChild).toHaveClass('h-[190px]', 'w-[190px]');
        expect(screen.getByTestId('voice-status').textContent).toBe('來電 ・ 3 月 20 日 23:30 ・ 1 分 5 秒');
        expect(hint()).toBe('按接聽鍵，再接一次最長的那一通');
    });

    it('draws the avatar when one is served', () => {
        renderVoice(GALLERY_VARIANTS['v-voice-fullest']());
        expect(screen.getByTestId('voice-avatar').querySelector('img')).toHaveAttribute('alt', '');
    });

    it('the hint names the reader\'s ★ when the pick is starred', () => {
        voice('shift_resubscribed');
        expect(hint()).toBe('按接聽鍵，再接一次你收藏的那一通');
        expect(screen.getByTestId('voice-status').textContent).toBe('來電 ・ 4 月 25 日 12:00 ・ 1 分 10 秒');
    });

    it('leaves the night line out when it is not served, and never says "0"', () => {
        voice('shift_resubscribed');
        expect(screen.queryByTestId('voice-night')).toBeNull();
        expect(fallbacks()).toEqual([]);
    });

    it('a served 0 night count draws no line and leaves a breadcrumb', () => {
        renderVoice(withVoice({ night_count: 0 }));
        expect(screen.queryByTestId('voice-night')).toBeNull();
        expect(screen.getByTestId('slide-frame').textContent).not.toMatch(/其中 0/);
        expect(fallbacks()).toEqual(['bad_night']);
    });

    it('logs each breadcrumb once per visit, even under StrictMode (development)', () => {
        render(<StrictMode>{slide(withVoice({ night_count: 0 }))}</StrictMode>);
        expect(fallbacks()).toEqual(['bad_night']);
    });

    it('without a time of day the status leaves it out, with a breadcrumb', () => {
        // Outside the contract (the backend always serves a clock), so built here rather than a variant.
        renderVoice(withPick({ time: null as unknown as string }));
        expect(screen.getByTestId('voice-status').textContent).toBe('來電 ・ 3 月 20 日 ・ 1 分 5 秒');
        expect(fallbacks()).toEqual(['no_time']);
    });

    it('steps the minutes numeral down so it stays in its column', () => {
        renderVoice(GALLERY_VARIANTS['v-voice-minutes-99999']());
        expect(screen.getByTestId('voice-minutes').textContent).toBe('99,999 分鐘');
        expect(screen.getByTestId('voice-minutes-number')).toHaveClass('text-stage-132');
    });

    it('a long call reads in hours, a short one in seconds', () => {
        const { unmount } = renderVoice(GALLERY_VARIANTS['v-voice-longest-hour']());
        expect(screen.getByTestId('voice-longest').textContent).toBe('最長的一通：3 月 20 日，1 小時 2 分 5 秒。');
        unmount();
        renderVoice(GALLERY_VARIANTS['v-voice-longest-short']());
        expect(screen.getByTestId('voice-longest').textContent).toBe('最長的一通：3 月 20 日，48 秒。');
    });

    it('narration follows the UI language; her name does not', async () => {
        await i18n.changeLanguage('en');
        voice('full_final');
        expect(screen.getByRole('heading').textContent).toBe('Over the year, she called you 6 times.');
        expect(screen.getByTestId('voice-minutes').textContent).toBe('7 minutes');
        expect(screen.getByTestId('voice-night').textContent).toBe('Every one of them came between 10 p.m. and 4 a.m.');
        expect(screen.getByTestId('voice-longest').textContent).toBe('The longest call: March 20, 1 minute 5 seconds.');
        expect(screen.getByTestId('voice-status').textContent).toBe('Call · March 20, 23:30 · 1 min 5 sec');
        expect(screen.getByTestId('voice-name').textContent).toBe('空野 ひかり');
        expect(answer()).toHaveAccessibleName('Answer');
        expect(decline()).toHaveAccessibleName('Not now');
        expect(hint()).toBe('The longest call. Press answer to hear it again.');
    });

    it('in Japanese the narration names no subject', async () => {
        await i18n.changeLanguage('ja');
        voice('full_final');
        expect(screen.getByRole('heading').textContent).toBe('この一年、6回の電話がありました。');
        expect(screen.getByTestId('slide-frame').textContent).not.toMatch(/彼女/);
    });
});

describe('Voice: the buttons', () => {
    it('are two real buttons above the step zones, named by what they do, with the design system\'s focus ring', () => {
        voice('full_final');
        expect(answer().tagName).toBe('BUTTON');
        expect(answer()).toHaveAccessibleName('接聽');
        // While it rings the left button declines the call.
        expect(decline()).toHaveAccessibleName('稍後');
        for (const b of [answer(), decline()]) {
            expect(b).toHaveClass('pointer-events-auto', 'h-[72px]', 'w-[72px]', 'focus-visible:ring-2');
            // The design system's hover and pressed states, and no lift or shrink under reduced motion.
            expect(b).toHaveClass('hover:brightness-106', 'active:scale-97', 'active:brightness-94', 'motion-reduce:active:scale-100');
            expectLive(b);
        }
        // Fixed meaning: answer is success, decline is danger, never the group's colour.
        expect(answer()).toHaveClass('bg-status-success');
        expect(decline()).toHaveClass('bg-status-danger');
        expect(answer().className).not.toMatch(/bg-accent|bg-recap-heat/);
        expect(decline().className).not.toMatch(/bg-accent|bg-recap-heat/);
    });

    it('once answered, the left button hangs up', async () => {
        await answered();
        expect(decline()).toHaveAccessibleName('掛斷');
        await i18n.changeLanguage('en');
        expect(decline()).toHaveAccessibleName('Hang up');
    });

    it('while the player is paused they stay reachable, say why, and do nothing', () => {
        const onHoldForMedia = vi.fn();
        const onMediaEnd = vi.fn();
        voice('full_final', { paused: true, onHoldForMedia, onMediaEnd });
        expectBlocked(answer(), PAUSED);
        expectBlocked(decline(), PAUSED);
        fireEvent.click(answer());
        fireEvent.click(decline());
        expect(onHoldForMedia).not.toHaveBeenCalled();
        expect(onMediaEnd).not.toHaveBeenCalled();
        expect(audio.made).toHaveLength(0);
    });

    // `still` only means the entrance is at its final frame (the player sets it on a step taken while
    // paused, and keeps it after the resume): it never blocks a press, the Tab order or a reason.
    it('drawn still and not paused, they work as without still', async () => {
        const onHoldForMedia = vi.fn();
        const onMediaEnd = vi.fn();
        voice('full_final', { still: true, onHoldForMedia, onMediaEnd });
        for (const b of [answer(), decline()]) {
            expectLive(b);
            expect(b).not.toHaveAttribute('tabindex');
            expect(b).toHaveClass('pointer-events-auto');
        }
        fireEvent.click(answer());
        await flush();
        expect(onHoldForMedia).toHaveBeenCalledTimes(1);
        expect(audio.made).toHaveLength(1);
        expect(last().playCalls).toBe(1);
        fireEvent.click(decline());
        expect(onMediaEnd).toHaveBeenCalledTimes(1);
    });

    it('drawn still and paused, they are blocked with the paused reason, as without still', () => {
        voice('full_final', { still: true, paused: true });
        expectBlocked(answer(), PAUSED);
        expectBlocked(decline(), PAUSED);
    });
});

describe('Voice: nothing sounds without a press', () => {
    it('makes no audio on entry, when still or when paused', () => {
        const a = voice('full_final');
        a.unmount();
        const b = voice('full_final', { still: true });
        b.unmount();
        voice('full_final', { paused: true });
        expect(audio.made).toHaveLength(0);
        expect(useVoicePlayback.getState().playing).toBeNull();
    });

    it('without a media URL: answer disabled, the hint says so, nothing is made, decline moves on', () => {
        const onMediaEnd = vi.fn();
        renderVoice(GALLERY_VARIANTS['v-voice-no-media'](), { onMediaEnd });
        // The reason is the hint already on screen.
        expectBlocked(answer(), CANNOT);
        expect(answer().getAttribute('aria-describedby')).toBe(screen.getByTestId('voice-hint').id);
        expectLive(decline());
        expect(hint()).toBe(CANNOT);
        expect(fallbacks()).toEqual(['no_media']);
        fireEvent.click(answer());
        expect(audio.made).toHaveLength(0);
        fireEvent.click(decline());
        expect(onMediaEnd).toHaveBeenCalledTimes(1);
    });
});

describe('Voice: answering the call', () => {
    it('holds the player first, then plays the pick\'s audio, claims the voice and logs it', async () => {
        const { onHoldForMedia, audio: a } = await answered();
        expect(onHoldForMedia).toHaveBeenCalledTimes(1);
        expect(audio.order).toEqual(['hold', 'play']);
        expect(a.src).toBe(slideOf(recapCase('full_final'), 'voice').pick.media_url);
        expect(a.paused).toBe(false);
        expect(useVoicePlayback.getState().playing).toBe(VOICE_PLAYBACK_KEY);
        expect(VOICE_PLAYBACK_KEY).toBe('recap|voice');
        expect(answer()).toHaveAccessibleName('暫停');
        expect(hint()).toBe('通話中');
        expect(playLogs()).toContainEqual(expect.objectContaining({ phase: 'voice_start', key: 'voice', reason: 'longest' }));
        expect(playLogs()).toContainEqual(expect.objectContaining({ phase: 'voice_clip', key: 'voice', index: 0 }));
        // Never a URL, a path or a name in the log.
        expect(JSON.stringify(vi.mocked(clientLog).mock.calls)).not.toMatch(/api|m4a|空野|ひかり/);
    });

    it('moves the quiet bar with the audio\'s time', async () => {
        const { audio: a } = await answered();
        act(() => a.tick(13));
        expect((screen.getByTestId('voice-progress').firstElementChild as HTMLElement).style.width).toBe('20%');
    });

    it('marks the quiet bar and the call buttons for the High Contrast rules', async () => {
        await answered();
        const bar = screen.getByTestId('voice-progress');
        expect(bar).toHaveAttribute('data-voice-progress');
        // The played part is the bar's only child (the rule colours `[data-voice-progress] > *`).
        expect(bar.childElementCount).toBe(1);
        expect(screen.getByTestId('voice-answer')).toHaveAttribute('data-call-button');
        expect(screen.getByTestId('voice-decline')).toHaveAttribute('data-call-button');
    });

    it('the end of the audio calls onMediaEnd once, releases the voice and shows the call ended', async () => {
        const { onMediaEnd, audio: a } = await answered();
        act(() => a.fire('ended'));
        act(() => a.fire('ended'));
        expect(onMediaEnd).toHaveBeenCalledTimes(1);
        expect(useVoicePlayback.getState().playing).toBeNull();
        expect(hint()).toBe('通話結束');
        expectBlocked(answer(), '通話結束');
        expectBlocked(decline(), '通話結束');
        expect(playLogs()).toContainEqual(expect.objectContaining({ phase: 'voice_end', key: 'voice' }));
    });

    it('the reader\'s pause pauses the audio and keeps the hold; continue plays on from there', async () => {
        const { onHoldForMedia, onMediaEnd, audio: a } = await answered();
        fireEvent.click(answer());
        expect(a.paused).toBe(true);
        expect(answer()).toHaveAccessibleName('繼續');
        expect(hint()).toBe('已暫停');
        a.currentTime = 20;
        fireEvent.click(answer());
        await flush();
        expect(a.paused).toBe(false);
        expect(a.currentTime).toBe(20);
        expect(answer()).toHaveAccessibleName('暫停');
        expect(onHoldForMedia).toHaveBeenCalledTimes(1);
        expect(onMediaEnd).not.toHaveBeenCalled();
        expect(audio.made).toHaveLength(1);
    });

    it('the player\'s pause pauses the audio and disables the buttons; its resume plays on', async () => {
        const { rerender, onMediaEnd, onHoldForMedia, audio: a } = await answered();
        rerender(slide(recapCase('full_final'), { paused: true, onMediaEnd, onHoldForMedia }));
        expect(a.paused).toBe(true);
        expectBlocked(answer(), PAUSED);
        expectBlocked(decline(), PAUSED);
        rerender(slide(recapCase('full_final'), { paused: false, onMediaEnd, onHoldForMedia }));
        await flush();
        expect(a.paused).toBe(false);
        expect(onHoldForMedia).toHaveBeenCalledTimes(1);
    });

    it('a call the reader paused stays paused through the player\'s pause and resume', async () => {
        const { rerender, onMediaEnd, onHoldForMedia, audio: a } = await answered();
        fireEvent.click(answer());
        const plays = a.playCalls;
        rerender(slide(recapCase('full_final'), { paused: true, onMediaEnd, onHoldForMedia }));
        rerender(slide(recapCase('full_final'), { paused: false, onMediaEnd, onHoldForMedia }));
        await flush();
        expect(a.paused).toBe(true);
        expect(a.playCalls).toBe(plays);
        expect(answer()).toHaveAccessibleName('繼續');
    });

    it('decline stops the audio, releases the voice and calls onMediaEnd once', async () => {
        const { onMediaEnd, audio: a } = await answered();
        fireEvent.click(decline());
        expect(a.paused).toBe(true);
        expect(a.src).toBe('');
        expect(onMediaEnd).toHaveBeenCalledTimes(1);
        expect(useVoicePlayback.getState().playing).toBeNull();
        expect(playLogs()).toContainEqual(expect.objectContaining({ phase: 'voice_end', key: 'voice', reason: 'declined' }));
        act(() => a.fire('ended'));
        expect(onMediaEnd).toHaveBeenCalledTimes(1);
    });

    it('decline while ringing moves on without making any audio', () => {
        const onMediaEnd = vi.fn();
        voice('full_final', { onMediaEnd });
        fireEvent.click(decline());
        expect(onMediaEnd).toHaveBeenCalledTimes(1);
        expect(audio.made).toHaveLength(0);
        expect(playLogs()).toContainEqual(expect.objectContaining({ phase: 'skip', key: 'voice', reason: 'declined' }));
    });

    it('a load error says so plainly, disables answer, and ends the hold once after a moment', async () => {
        vi.useFakeTimers();
        const { onMediaEnd, audio: a } = await answered();
        act(() => a.fire('error'));
        act(() => a.fire('error'));
        expect(hint()).toBe(CANNOT);
        expectBlocked(answer(), CANNOT);
        expectLive(decline());
        expect(useVoicePlayback.getState().playing).toBeNull();
        expect(playLogs()).toContainEqual(expect.objectContaining({ phase: 'voice_error', key: 'voice', reason: 'media_error' }));
        expect(onMediaEnd).not.toHaveBeenCalled();
        act(() => { vi.advanceTimersByTime(FAILED_LINGER_MS); });
        expect(onMediaEnd).toHaveBeenCalledTimes(1);
        act(() => { vi.advanceTimersByTime(FAILED_LINGER_MS * 3); });
        expect(onMediaEnd).toHaveBeenCalledTimes(1);
    });

    it('decline during that moment ends it at once, and only once', async () => {
        vi.useFakeTimers();
        const { onMediaEnd, audio: a } = await answered();
        act(() => a.fire('error'));
        fireEvent.click(decline());
        expect(onMediaEnd).toHaveBeenCalledTimes(1);
        act(() => { vi.advanceTimersByTime(FAILED_LINGER_MS * 2); });
        expect(onMediaEnd).toHaveBeenCalledTimes(1);
    });

    it('a play() that rejects is an error path, not an unhandled rejection', async () => {
        vi.useFakeTimers();
        const onMediaEnd = vi.fn();
        renderVoice(recapCase('full_final'), { onMediaEnd });
        // The element is made on the press: make its play() reject from the start.
        const proto = (await import('../__fixtures__/fakeAudio')).FakeAudio.prototype;
        const spy = vi.spyOn(proto, 'play').mockImplementation(function (this: { playCalls: number }) {
            this.playCalls += 1;
            return Promise.reject(new Error('NotAllowedError'));
        });
        fireEvent.click(answer());
        await flush();
        spy.mockRestore();
        expect(playLogs()).toContainEqual(expect.objectContaining({ phase: 'voice_error', key: 'voice', reason: 'play_rejected' }));
        expect(hint()).toBe('這一通現在無法播放。');
        act(() => { vi.advanceTimersByTime(FAILED_LINGER_MS); });
        expect(onMediaEnd).toHaveBeenCalledTimes(1);
    });

    it('another voice taking the claim stops the call and ends the hold once', async () => {
        const { onMediaEnd, audio: a } = await answered();
        act(() => useVoicePlayback.getState().play('radio', { stop: () => {}, fadeOut: async () => {} }));
        expect(a.paused).toBe(true);
        expect(onMediaEnd).toHaveBeenCalledTimes(1);
        expect(useVoicePlayback.getState().playing).toBe('radio');
        expect(playLogs()).toContainEqual(expect.objectContaining({ phase: 'voice_end', key: 'voice', reason: 'preempted' }));
        expect(hint()).toBe('通話結束');
    });

    it('leaving the slide stops the audio and releases the claim without calling the player back', async () => {
        const { unmount, onMediaEnd, audio: a } = await answered();
        unmount();
        expect(a.paused).toBe(true);
        expect(a.src).toBe('');
        expect(useVoicePlayback.getState().playing).toBeNull();
        act(() => a.fire('ended'));
        act(() => a.fire('error'));
        expect(onMediaEnd).not.toHaveBeenCalled();
    });

    it('an error after the call has started fails it the same way, once', async () => {
        vi.useFakeTimers();
        const { onMediaEnd, audio: a } = await answered();
        expect(playLogs()).toContainEqual(expect.objectContaining({ phase: 'voice_clip', key: 'voice', index: 0 }));
        act(() => a.tick(20));
        act(() => a.fire('error'));
        expect(a.paused).toBe(true);
        expect(a.src).toBe('');
        expect(hint()).toBe(CANNOT);
        expect(useVoicePlayback.getState().playing).toBeNull();
        expect(playLogs().filter((f) => f?.phase === 'voice_error')).toEqual([expect.objectContaining({ reason: 'media_error' })]);
        act(() => a.fire('ended'));
        act(() => { vi.advanceTimersByTime(FAILED_LINGER_MS); });
        expect(onMediaEnd).toHaveBeenCalledTimes(1);
        expect(playLogs().filter((f) => f?.phase === 'voice_end')).toEqual([]);
    });

    it('the player pausing during the wait after a failure still ends the hold once (the player keeps it for its resume)', async () => {
        vi.useFakeTimers();
        const { rerender, onMediaEnd, onHoldForMedia, audio: a } = await answered();
        act(() => a.fire('error'));
        rerender(slide(recapCase('full_final'), { paused: true, onMediaEnd, onHoldForMedia }));
        expectBlocked(decline(), PAUSED);
        expectBlocked(answer(), CANNOT);
        fireEvent.click(decline());
        expect(onMediaEnd).not.toHaveBeenCalled();
        act(() => { vi.advanceTimersByTime(FAILED_LINGER_MS); });
        expect(onMediaEnd).toHaveBeenCalledTimes(1);
        rerender(slide(recapCase('full_final'), { paused: false, onMediaEnd, onHoldForMedia }));
        act(() => { vi.advanceTimersByTime(FAILED_LINGER_MS); });
        expect(onMediaEnd).toHaveBeenCalledTimes(1);
        expect(audio.made).toHaveLength(1);
    });

    describe('while play() is still pending', () => {
        it('the reader pauses and continues before the browser aborts it: the aborted play starts again, no error', async () => {
            const p = await pendingPlays();
            const onMediaEnd = vi.fn();
            renderVoice(recapCase('full_final'), { onMediaEnd });
            fireEvent.click(answer());
            const a = last();
            expect(a.playCalls).toBe(1);
            fireEvent.click(answer()); // the reader's pause: the browser will abort the pending play
            expect(a.paused).toBe(true);
            expect(answer()).toHaveAccessibleName('繼續');
            fireEvent.click(answer()); // continue, while the first play is still pending: not a second play yet
            expect(a.playCalls).toBe(1);
            await p.abort(0);
            expect(a.playCalls).toBe(2);
            await p.resolve(1);
            p.spy.mockRestore();
            expect(a.paused).toBe(false);
            expect(playLogs().filter((f) => f?.phase === 'voice_error')).toEqual([]);
            expect(playLogs().filter((f) => f?.phase === 'voice_clip')).toHaveLength(1);
            expect(onMediaEnd).not.toHaveBeenCalled();
            expect(audio.made).toHaveLength(1);
        });

        it('a second press is the reader\'s pause, not a second call; the aborted play is not an error', async () => {
            const p = await pendingPlays();
            const onHoldForMedia = vi.fn();
            renderVoice(recapCase('full_final'), { onHoldForMedia });
            fireEvent.click(answer());
            fireEvent.click(answer());
            await p.abort(0);
            p.spy.mockRestore();
            expect(audio.made).toHaveLength(1);
            expect(onHoldForMedia).toHaveBeenCalledTimes(1);
            expect(last().playCalls).toBe(1);
            expect(last().paused).toBe(true);
            expect(hint()).toBe('已暫停');
            expect(playLogs().filter((f) => f?.phase === 'voice_error' || f?.phase === 'voice_start')).toEqual([
                expect.objectContaining({ phase: 'voice_start' }),
            ]);
        });

        it('the player pauses and resumes: the aborted play is dropped and a new one starts on resume', async () => {
            const p = await pendingPlays();
            const onMediaEnd = vi.fn();
            const onHoldForMedia = vi.fn();
            const { rerender } = renderVoice(recapCase('full_final'), { onMediaEnd, onHoldForMedia });
            fireEvent.click(answer());
            const a = last();
            rerender(slide(recapCase('full_final'), { paused: true, onMediaEnd, onHoldForMedia }));
            expect(a.paused).toBe(true);
            await p.abort(0);
            expect(a.playCalls).toBe(1);
            rerender(slide(recapCase('full_final'), { paused: false, onMediaEnd, onHoldForMedia }));
            expect(a.playCalls).toBe(2);
            await p.resolve(1);
            p.spy.mockRestore();
            expect(a.paused).toBe(false);
            expect(hint()).toBe('通話中');
            expect(playLogs().filter((f) => f?.phase === 'voice_error')).toEqual([]);
            expect(playLogs().filter((f) => f?.phase === 'voice_clip')).toHaveLength(1);
        });

        it('the player pauses and resumes before the abort lands: the abort restarts it once', async () => {
            const p = await pendingPlays();
            const onMediaEnd = vi.fn();
            const onHoldForMedia = vi.fn();
            const { rerender } = renderVoice(recapCase('full_final'), { onMediaEnd, onHoldForMedia });
            fireEvent.click(answer());
            const a = last();
            rerender(slide(recapCase('full_final'), { paused: true, onMediaEnd, onHoldForMedia }));
            rerender(slide(recapCase('full_final'), { paused: false, onMediaEnd, onHoldForMedia }));
            expect(a.playCalls).toBe(1);
            await p.abort(0);
            expect(a.playCalls).toBe(2);
            await p.resolve(1);
            p.spy.mockRestore();
            expect(playLogs().filter((f) => f?.phase === 'voice_error')).toEqual([]);
            expect(onMediaEnd).not.toHaveBeenCalled();
        });
    });

    it('under StrictMode one press makes one call, and leaving releases it', async () => {
        const onMediaEnd = vi.fn();
        const onHoldForMedia = vi.fn();
        const { unmount } = render(<StrictMode>{slide(recapCase('full_final'), { onMediaEnd, onHoldForMedia })}</StrictMode>);
        expect(audio.made).toHaveLength(0);
        fireEvent.click(answer());
        await flush();
        expect(audio.made).toHaveLength(1);
        expect(onHoldForMedia).toHaveBeenCalledTimes(1);
        unmount();
        expect(audio.made[0].paused).toBe(true);
        expect(useVoicePlayback.getState().playing).toBeNull();
        expect(onMediaEnd).not.toHaveBeenCalled();
    });
});

describe('Voice: motion', () => {
    const rings = () => screen.getAllByTestId('voice-ring');

    it('rings and the answer pulse run while it rings', () => {
        voice('full_final');
        for (const r of rings()) expect(r).toHaveClass('animate-recap-ring');
        expect(answer()).toHaveClass('animate-recap-pulse');
    });

    it('hold on the player\'s pause', () => {
        voice('full_final', { paused: true });
        for (const r of rings()) expect(r.style.animationPlayState).toBe('paused');
        expect(answer().style.animationPlayState).toBe('paused');
    });

    // A looping ambience: it follows the player's pause and reduced motion, not `still`.
    it.each([
        [false, 'running'],
        [true, 'paused'],
    ] as const)('under still they ring on, and hold on the player\'s pause (paused %s)', (paused, playState) => {
        voice('full_final', { still: true, paused });
        for (const r of rings()) {
            expect(r).toHaveClass('animate-recap-ring');
            expect(r.style.animationPlayState).toBe(playState);
        }
        expect(answer()).toHaveClass('animate-recap-pulse');
        expect(answer().style.animationPlayState).toBe(playState);
    });

    it('are drawn at rest under reduced motion', () => {
        voice('full_final', { reducedMotion: true });
        for (const r of rings()) expect(r.className).not.toMatch(/animate-/);
        expect(answer().className).not.toMatch(/animate-/);
    });

    it('stop once the call is answered', async () => {
        await answered();
        expect(screen.queryAllByTestId('voice-ring')).toHaveLength(0);
        expect(answer().className).not.toMatch(/animate-/);
    });
});

describe('Voice: the gallery\'s fixed call states (dev only)', () => {
    it.each([
        ['playing', '通話中', '暫停'],
        ['paused', '已暫停', '繼續'],
        ['ended', '通話結束', '接聽'],
        ['failed', '這一通現在無法播放。', '接聽'],
    ] as const)('draws %s without making any audio', (state, text, label) => {
        render(<SlideCallAt.Provider value={state}>{slide(recapCase('full_final'))}</SlideCallAt.Provider>);
        expect(hint()).toBe(text);
        expect(answer()).toHaveAccessibleName(label);
        // The only inert case: a frozen picture of a state the audio never produced.
        expect(answer()).toHaveAttribute('tabindex', '-1');
        expect(decline()).toHaveAttribute('tabindex', '-1');
        expect(answer()).not.toHaveClass('pointer-events-auto');
        fireEvent.click(answer());
        fireEvent.click(decline());
        expect(audio.made).toHaveLength(0);
    });
});

describe('Voice in the player', () => {
    const registry: SlideRegistry = { voice: SLIDE_REGISTRY.voice, stars: SLIDE_REGISTRY.stars };
    const recap = () => {
        const r = recapCase('full_final');
        r.slides = r.slides.filter((s) => s.key === 'voice' || s.key === 'stars');
        return r;
    };
    const stage = () => screen.getByTestId('recap-stage');

    it('a press on answer holds the slide: it neither steps nor pauses, and the timer stops', async () => {
        vi.useFakeTimers();
        render(<RecapPlayer registry={registry} recap={recap()} nickname="ゆき" serviceId="hinatazaka46" onClose={() => {}} />);
        act(() => { vi.advanceTimersByTime(2000); });
        fireEvent.click(answer());
        await act(async () => { await Promise.resolve(); });
        expect(stage()).toHaveAttribute('data-slide', 'voice');
        expect(stage()).toHaveAttribute('data-paused', 'false');
        expect(playLogs()).toContainEqual(expect.objectContaining({ phase: 'media_hold', key: 'voice' }));
        act(() => { vi.advanceTimersByTime(60_000); });
        expect(stage()).toHaveAttribute('data-slide', 'voice');
        // Space and Enter on the focused button are the button's own.
        answer().focus();
        expect(fireEvent.keyDown(answer(), { key: ' ' })).toBe(true);
        expect(fireEvent.keyDown(answer(), { key: 'Enter' })).toBe(true);
        expect(stage()).toHaveAttribute('data-paused', 'false');
        expect(stage()).toHaveAttribute('data-slide', 'voice');
        act(() => last().fire('ended'));
        expect(stage()).toHaveAttribute('data-slide', 'stars');
    });

    it('Space on a call button the pause has blocked still resumes the recap', async () => {
        vi.useFakeTimers();
        render(<RecapPlayer registry={registry} recap={recap()} nickname="ゆき" serviceId="hinatazaka46" onClose={() => {}} />);
        fireEvent.click(answer());
        await act(async () => { await Promise.resolve(); });
        // Space at the page pauses the recap; the call buttons are blocked, and say why.
        fireEvent.keyDown(document.body, { key: ' ' });
        expect(stage()).toHaveAttribute('data-paused', 'true');
        expect(answer()).toHaveAttribute('aria-disabled', 'true');
        answer().focus();
        expect(document.activeElement).toBe(answer());
        expect(fireEvent.keyDown(answer(), { key: ' ' })).toBe(false);
        expect(stage()).toHaveAttribute('data-paused', 'false');
        expect(last().paused).toBe(false);
    });

    it('after a step taken while paused, the call is blocked with a reason, then answers once the recap resumes', async () => {
        vi.useFakeTimers();
        const order = () => {
            const r = recapCase('full_final');
            r.slides = [...r.slides.filter((s) => s.key === 'stars'), ...r.slides.filter((s) => s.key === 'voice')];
            return r;
        };
        render(<RecapPlayer registry={registry} recap={order()} nickname="ゆき" serviceId="hinatazaka46" onClose={() => {}} />);
        expect(stage()).toHaveAttribute('data-slide', 'stars');
        fireEvent.keyDown(document.body, { key: ' ' });
        expect(stage()).toHaveAttribute('data-paused', 'true');
        fireEvent.keyDown(document.body, { key: 'ArrowRight' });
        expect(stage()).toHaveAttribute('data-slide', 'voice');
        // Reachable and explained while paused.
        expectBlocked(answer(), PAUSED);
        answer().focus();
        expect(document.activeElement).toBe(answer());
        // Space on the blocked button resumes the recap; the call can then be answered.
        fireEvent.keyDown(answer(), { key: ' ' });
        expect(stage()).toHaveAttribute('data-paused', 'false');
        expectLive(answer());
        fireEvent.click(answer());
        await act(async () => { await Promise.resolve(); });
        expect(audio.made).toHaveLength(1);
        expect(last().playCalls).toBe(1);
        expect(playLogs()).toContainEqual(expect.objectContaining({ phase: 'media_hold', key: 'voice' }));
        act(() => { vi.advanceTimersByTime(60_000); });
        expect(stage()).toHaveAttribute('data-slide', 'voice');
    });

    it('reached by a paused step, its entrances stand at their end while its rings keep their own stagger', async () => {
        // The selector the still class really compiles to (tailwind.config.js), run on the slide.
        const postcss = (await import('postcss')).default;
        const tailwind = (await import('tailwindcss')).default;
        // @ts-expect-error -- the Tailwind config is plain JS without type declarations
        const config = (await import('../../../../../tailwind.config.js')).default;
        const css = await postcss([tailwind({ ...config, content: [{ raw: `<div class="${STILL_CLASS}"></div>` }], corePlugins: { preflight: false } })])
            .process('@tailwind utilities', { from: undefined });
        const rules: string[] = [];
        css.root.walkRules((rule) => { if (rule.toString().includes('animation-delay: -1000s !important')) rules.push(rule.selector); });
        expect(rules).toHaveLength(1);
        // `.<the still class> <descendants>`: keep the descendant part, scoped to the still wrapper.
        const descendants = rules[0].slice(rules[0].indexOf(' ') + 1);

        const order = () => {
            const r = recapCase('full_final');
            r.slides = [...r.slides.filter((s) => s.key === 'stars'), ...r.slides.filter((s) => s.key === 'voice')];
            return r;
        };
        render(<RecapPlayer registry={registry} recap={order()} nickname="ゆき" serviceId="hinatazaka46" onClose={() => {}} />);
        fireEvent.keyDown(document.body, { key: ' ' });
        fireEvent.keyDown(document.body, { key: 'ArrowRight' });
        const wrapper = screen.getByTestId('slide-voice');
        expect(wrapper).toHaveAttribute('data-still', 'true');
        expect(wrapper).toHaveClass(STILL_CLASS);
        const forced = new Set(wrapper.querySelectorAll(descendants));
        // The ambience keeps its staggered delay, so the two rings never run as one.
        const ringEls = screen.getAllByTestId('voice-ring');
        expect(ringEls.map((r) => r.style.animationDelay)).toEqual(['0ms', '1300ms']);
        for (const r of ringEls) expect(forced.has(r)).toBe(false);
        expect(forced.has(answer())).toBe(false);
        // Everything else (the frame and its entrances) is drawn at its end.
        expect(forced.has(screen.getByTestId('slide-frame'))).toBe(true);
        expect(forced.has(screen.getByTestId('voice-name'))).toBe(true);
    });

    it('unanswered, it plays its eight seconds like any slide', () => {
        vi.useFakeTimers();
        render(<RecapPlayer registry={registry} recap={recap()} nickname="ゆき" serviceId="hinatazaka46" onClose={() => {}} />);
        act(() => { vi.advanceTimersByTime(8100); });
        expect(stage()).toHaveAttribute('data-slide', 'stars');
        expect(audio.made).toHaveLength(0);
    });
});
