import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { StrictMode } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import i18n from '../../../../i18n';
import { getServiceDisplayName } from '../../../../data/services';
import type { RecapCoverVideo, RecapPayload } from '../api';
import { recapCase, slideOf, withSlide, type RecapCaseName } from '../__fixtures__/v8';
import { SLIDE_REGISTRY, showDurationMs } from '../slideRegistry';
import { Cover } from './Cover';
import { getAnnouncement } from '../../../../design/primitives/announcer';
import { objectPositionAt } from './kit/objpos';

vi.mock('../../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../../../utils/clientLog';

const SERVICE = 'hinatazaka46';

interface Opts { reducedMotion?: boolean; still?: boolean; paused?: boolean; onStart?: () => void; onPoster?: () => void; nickname?: string; showMs?: number; strict?: boolean }

function coverElement(recap: RecapPayload, opts: Opts = {}) {
    return (
        <Cover
            data={slideOf(recap, 'cover')}
            recap={recap}
            nickname={opts.nickname ?? 'ゆき🌙'}
            serviceId={SERVICE}
            reducedMotion={opts.reducedMotion ?? false}
            paused={opts.paused ?? false}
            still={opts.still ?? false}
            onStart={opts.onStart ?? (() => {})}
            onPoster={opts.onPoster}
            // What the player hands its gate: the registry time of every slide in the recap.
            showMs={opts.showMs ?? showDurationMs(recap.slides, SLIDE_REGISTRY)}
        />
    );
}

function renderCover(recap: RecapPayload, opts: Opts = {}) {
    const slide = coverElement(recap, opts);
    return render(opts.strict ? <StrictMode>{slide}</StrictMode> : slide);
}

const cover = (name: RecapCaseName, opts?: Opts) => renderCover(recapCase(name), opts);

const fallbacks = () => vi.mocked(clientLog).mock.calls
    .filter(([e, f]) => e === 'recap_play' && (f as { phase?: string }).phase === 'data_fallback').map(([, f]) => f);

beforeEach(async () => { vi.mocked(clientLog).mockClear(); await i18n.changeLanguage('zh-TW'); });

describe('Cover', () => {
    it('is registered as the gate', () => {
        expect(SLIDE_REGISTRY.cover?.component).toBe(Cover);
        expect(SLIDE_REGISTRY.cover?.gate).toBe(true);
    });

    it('names the group, the year and her, on plain paper', () => {
        cover('full_final');
        expect(screen.getByTestId('slide-frame')).toHaveAttribute('data-variant', 'paper');
        expect(screen.getByText(`${getServiceDisplayName(SERVICE)} ・ MEMORIES`)).toBeInTheDocument();
        expect(screen.getByTestId('cover-year')).toHaveTextContent(/^2026$/);
        expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('和 空野 ひかり\n走過的這一年');
    });

    it('sets her name in the title as Japanese text, never parsed as markup', () => {
        cover('full_final');
        const name = screen.getByTestId('cover-name');
        expect(name).toHaveAttribute('lang', 'ja');
        expect(name).toHaveClass('font-display');
        expect(name.textContent).toBe('空野 ひかり');
        const recap = recapCase('full_final');
        recap.member.name = '<b>海</b> 直';
        renderCover(recap);
        expect(screen.getAllByTestId('cover-name')[1].textContent).toBe('<b>海</b> 直');
        expect(screen.getAllByRole('heading', { level: 2 })[1].querySelector('b')).toBeNull();
    });

    it('counts the subscribed days plainly when every day of the span was subscribed', () => {
        cover('full_final');
        expect(screen.getByTestId('cover-period')).toHaveTextContent(/^1 月 1 日 — 12 月 8 日 ・ 342 天$/);
    });

    it('says "subscribed" when the span holds unsubscribed days (days_subscribed < span)', () => {
        cover('pronoun_notes');
        expect(screen.getByTestId('cover-period')).toHaveTextContent(/^1 月 1 日 — 10 月 11 日 ・ 訂閱 270 天$/);
    });

    it('flips to the subscribed form by days_subscribed alone', () => {
        const recap = recapCase('full_final');
        recap.period!.days_subscribed = 341;
        renderCover(recap);
        expect(screen.getByTestId('cover-period')).toHaveTextContent('訂閱 341 天');
    });

    it('groups the day count', () => {
        const recap = recapCase('full_final');
        recap.period = { ...recap.period!, start: '2024-01-01', end: '2026-12-08', days_subscribed: 1073 };
        renderCover(recap);
        expect(screen.getByTestId('cover-period')).toHaveTextContent('1,073 天');
    });

    it('closes with "until" when the subscription ended', () => {
        cover('full_final');
        expect(screen.getByTestId('cover-tail')).toHaveTextContent(/^這是到 12 月 8 日 為止，你們一起走過的日子。$/);
    });

    it('closes with "keeps growing" on a partial recap that has not ended', () => {
        cover('full_partial');
        expect(screen.getByTestId('cover-tail')).toHaveTextContent(/^到 12 月 31 日的晚安為止，這份回顧還會繼續長大。$/);
    });

    it('has no closing line on a final recap that has not ended', () => {
        cover('final_open');
        expect(screen.queryByTestId('cover-tail')).toBeNull();
        expect(screen.getByTestId('cover-period')).toBeInTheDocument();
    });

    it('draws neither period nor tail without a period', () => {
        const recap = recapCase('full_final');
        recap.period = null;
        renderCover(recap);
        expect(screen.queryByTestId('cover-period')).toBeNull();
        expect(screen.queryByTestId('cover-tail')).toBeNull();
    });

    it('starts the show from its one button, the only focusable thing on the slide', () => {
        const onStart = vi.fn();
        const { container } = cover('full_final', { onStart });
        const play = screen.getByRole('button', { name: '開始回顧' });
        expect(play).toHaveClass('pointer-events-auto', 'focus-visible:ring-2');
        fireEvent.click(play);
        expect(onStart).toHaveBeenCalledTimes(1);
        expect(container.querySelectorAll('button, a[href], input, select, textarea, [tabindex]')).toHaveLength(1);
    });

    it('offers Poster after ▶ in the tab order when it is given one, and calls it', () => {
        const onPoster = vi.fn();
        const { container } = cover('full_final', { onPoster });
        const focusable = Array.from(container.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex]'));
        const play = screen.getByRole('button', { name: '開始回顧' });
        const poster = screen.getByRole('button', { name: '海報' });
        // ▶ stays the first focusable control; Poster follows it.
        expect(focusable.indexOf(play)).toBe(0);
        expect(focusable.indexOf(poster)).toBe(1);
        expect(poster).toHaveClass('pointer-events-auto');
        fireEvent.click(poster);
        expect(onPoster).toHaveBeenCalledTimes(1);
    });

    it('offers no Poster without onPoster', () => {
        cover('full_final');
        expect(screen.queryByRole('button', { name: '海報' })).toBeNull();
        expect(screen.queryByTestId('cover-poster')).toBeNull();
    });

    it('estimates the show from the slides after the cover', () => {
        cover('full_final');
        expect(screen.getByTestId('cover-hint')).toHaveTextContent(/^約 2 分鐘 ・ 可隨時暫停$/);
    });

    it('estimates one minute for a short show', () => {
        cover('phrase_fallback');
        expect(screen.getByTestId('cover-hint')).toHaveTextContent(/^約 1 分鐘 ・ 可隨時暫停$/);
    });

    it('takes the estimate from the time the player hands it (the letter counts its fourteen seconds)', () => {
        const recap = recapCase('full_final');
        const timed = recap.slides.filter((s) => s.key !== 'cover');
        const letter = timed.find((s) => s.key === 'letter');
        // The registry's sum, not eight seconds a slide.
        expect(letter && SLIDE_REGISTRY.letter?.durationMs).toBeTruthy();
        expect(showDurationMs(recap.slides, SLIDE_REGISTRY)).toBeGreaterThan((timed.length - 1) * 8000 + 14000 - 1);
        renderCover(recap, { showMs: 120_001 });
        expect(screen.getByTestId('cover-hint')).toHaveTextContent(/^約 3 分鐘/);
    });

    it('says one minute when it is handed no time (outside the player)', () => {
        cover('full_final', { showMs: 0 });
        expect(screen.getByTestId('cover-hint')).toHaveTextContent(/^約 1 分鐘/);
    });

    it('draws a period it cannot count in the plain form and logs it once, even under StrictMode', () => {
        const recap = recapCase('full_final');
        recap.period = { ...recap.period!, start: 'soon' };
        renderCover(recap, { strict: true });
        expect(screen.getByTestId('cover-period')).toBeInTheDocument();
        expect(fallbacks()).toEqual([{ phase: 'data_fallback', key: 'cover', reason: 'bad_period' }]);
    });

    it('logs nothing for a period it can count', () => {
        cover('full_final', { strict: true });
        expect(fallbacks()).toEqual([]);
    });

    it('fills the photo column with her photo, fading into the text column', () => {
        cover('full_final');
        const photo = within(screen.getByTestId('cover-photo')).getByTestId('stage-photo');
        expect(photo).toHaveAttribute('alt', '');
        expect(screen.getByTestId('cover-photo')).toHaveClass('w-[560px]', 'h-[800px]', 'mask-recap-fade');
        expect(screen.queryByTestId('cover-panel')).toBeNull();
    });

    it('keeps the column as a tinted panel when there is no photo, and omits an empty film strip', () => {
        cover('standard');
        expect(screen.getByTestId('cover-panel')).toHaveClass('w-[560px]', 'h-[800px]', 'bg-recap-tint');
        expect(screen.queryByTestId('stage-photo')).toBeNull();
        expect(screen.queryByTestId('cover-film')).toBeNull();
    });

    it('lays out the film strip in month order, alternately tilted, captioned by month', () => {
        cover('full_final');
        const film = screen.getByTestId('cover-film');
        const figures = within(film).getAllByRole('figure');
        expect(figures).toHaveLength(7);
        expect(figures.map((f) => within(f).getByText(/月$/).textContent)).toEqual(['2月', '3月', '4月', '5月', '7月', '8月', '10月']);
        expect(figures[0].parentElement).toHaveClass('-rotate-[1.2deg]');
        expect(figures[1].parentElement).toHaveClass('rotate-[1deg]', 'translate-y-[3px]');
        expect(figures[2].parentElement).toHaveClass('-rotate-[1.2deg]');
        for (const f of figures) expect(within(f).getByTestId('stage-photo')).toHaveAttribute('alt', '');
    });

    it('caps a short film strip at 100 px per figure', () => {
        const recap = recapCase('full_final');
        const film = slideOf(recap, 'cover').film.slice(0, 1);
        renderCover(withSlide(recap, 'cover', { film }));
        const figures = within(screen.getByTestId('cover-film')).getAllByRole('figure');
        expect(figures).toHaveLength(1);
        expect(figures[0].parentElement).toHaveClass('max-w-[100px]');
    });

    it('reveals in order when it plays, and renders the final state when still or with reduced motion', () => {
        const { unmount } = cover('full_final');
        const animated = document.querySelectorAll('.animate-reveal');
        expect(animated.length).toBeGreaterThanOrEqual(5 + 7);
        unmount();
        const still = cover('full_final', { still: true });
        expect(document.querySelectorAll('.animate-reveal')).toHaveLength(0);
        still.unmount();
        cover('full_final', { reducedMotion: true });
        expect(document.querySelectorAll('.animate-reveal')).toHaveLength(0);
    });

    it('holds its reveal while paused', () => {
        cover('full_final', { paused: true });
        const animated = [...document.querySelectorAll<HTMLElement>('.animate-reveal')];
        expect(animated.length).toBeGreaterThan(0);
        for (const el of animated) expect(el.style.animationPlayState).toBe('paused');
    });

    it('speaks the UI language and carries no hard-coded narration', async () => {
        await i18n.changeLanguage('en');
        cover('full_partial');
        expect(screen.getByRole('button', { name: 'Start the recap' })).toBeInTheDocument();
        expect(screen.getByRole('heading', { level: 2 }).textContent).toContain('空野 ひかり');
        expect(screen.getByRole('heading', { level: 2 }).textContent).not.toContain('走過');
        expect(screen.getByTestId('cover-period')).toHaveTextContent('January 1 – December 8 · 342 days');
        expect(screen.getByTestId('cover-hint')).toHaveTextContent('About 2 minutes');
        expect(screen.getByTestId('cover-tail')).toHaveTextContent('December 31');
        expect(within(screen.getByTestId('cover-film')).getByText('Feb')).toBeInTheDocument();
        // No narration is lang="ja"; the cover carries none of her words, only her name.
        expect([...document.querySelectorAll('[lang="ja"]')].map((el) => el.getAttribute('data-testid'))).toEqual(['cover-name']);
    });
});

const VIDEO: RecapCoverVideo = { media_url: '/api/content/media/hinatazaka46/m/v70.mp4', start: 1.5, end: 6, focus: { x: 0.5, y: 0.35 }, message_id: 1, member_path: 'svc/messages/1 room' };
const withVideo = (patch: Partial<{ photo: null }> = {}, video: Partial<RecapCoverVideo> = {}) =>
    withSlide(recapCase('full_final'), 'cover', { video: { ...VIDEO, ...video }, ...patch });
const coverVideoLogs = () => vi.mocked(clientLog).mock.calls
    .filter(([e, f]) => e === 'recap_play' && (f as { phase?: string }).phase === 'cover_video').map(([, f]) => (f as { reason: string }).reason);
/** jsdom's media element keeps no time, size or duration: give one element its own. */
function fakeClock(el: HTMLVideoElement, size = { w: 1920, h: 1080 }, duration = 30) {
    let t = 0;
    Object.defineProperty(el, 'currentTime', { configurable: true, get: () => t, set: (v: number) => { t = v; } });
    Object.defineProperty(el, 'videoWidth', { configurable: true, get: () => size.w });
    Object.defineProperty(el, 'videoHeight', { configurable: true, get: () => size.h });
    Object.defineProperty(el, 'duration', { configurable: true, get: () => duration });
    return { at: () => t, set: (v: number) => { t = v; } };
}
const setVisibility = (state: DocumentVisibilityState) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    document.dispatchEvent(new Event('visibilitychange'));
};
const videoEl = () => screen.getByTestId('cover-video') as HTMLVideoElement;
/** The clip's first frame played: from here on the autoplaying clip carries its badge. */
const firstFrame = () => fireEvent.playing(videoEl());
/** A `play()` that settles when the test says so. */
function deferredPlay() {
    let reject: (err: unknown) => void = () => {};
    vi.mocked(HTMLMediaElement.prototype.play).mockImplementationOnce(() => new Promise<void>((_, r) => { reject = r; }));
    return { reject: (err: unknown) => reject(err) };
}

describe('Cover: the ★ video (spec §6.4, Ref §B.0)', () => {
    beforeEach(() => {
        vi.mocked(HTMLMediaElement.prototype.play).mockClear();
        vi.mocked(HTMLMediaElement.prototype.pause).mockClear();
        vi.mocked(HTMLMediaElement.prototype.load).mockClear();
    });
    afterEach(() => { setVisibility('visible'); });

    it('draws no video and no badge without one', () => {
        cover('full_final');
        expect(screen.queryByTestId('cover-video')).toBeNull();
        expect(screen.queryByTestId('cover-video-badge')).toBeNull();
    });

    it('plays the served clip muted over the photo, which stays as its poster', () => {
        renderCover(recapCase('faces_ready'));   // ⟂R3 Task 7: its cover has a video
        const video = videoEl();
        expect(video.muted).toBe(true);
        expect(video).toHaveAttribute('playsinline');
        expect(video).toHaveAttribute('aria-hidden');
        expect(video).toHaveAttribute('tabindex', '-1');
        expect(video).not.toHaveAttribute('loop');
        expect(video.getAttribute('src')).toBe(slideOf(recapCase('faces_ready'), 'cover').video!.media_url);
        expect(screen.getByTestId('cover-video-box')).toHaveClass('mask-recap-fade');
        expect(within(screen.getByTestId('cover-photo')).getByTestId('stage-photo')).toBeInTheDocument();
        expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
    });

    it('fades in on its first frame, seeks to start, and loops [start, end)', () => {
        renderCover(withVideo());
        const video = videoEl();
        const clock = fakeClock(video);
        expect(video).toHaveClass('opacity-0');
        fireEvent.loadedMetadata(video);
        expect(clock.at()).toBe(1.5);
        expect(video.style.objectPosition).toBe(objectPositionAt(0.5, 0.35, 1920, 1080, 560, 800, 0.5, 0.4));
        fireEvent.playing(video);
        expect(video).toHaveClass('opacity-100');
        clock.set(5.9);
        fireEvent.timeUpdate(video);
        expect(clock.at()).toBe(5.9);
        clock.set(6.02);
        fireEvent.timeUpdate(video);
        expect(clock.at()).toBe(1.5);
        clock.set(4);
        fireEvent.ended(video);
        expect(clock.at()).toBe(1.5);
        fireEvent.playing(video);
        expect(coverVideoLogs()).toEqual(['playing']);
    });

    it('wraps at exactly end: the window is [start, end), so `end` itself is outside (>=)', () => {
        renderCover(withVideo());
        const clock = fakeClock(videoEl());
        clock.set(5.999);
        fireEvent.timeUpdate(videoEl());
        expect(clock.at()).toBe(5.999);
        clock.set(6);
        fireEvent.timeUpdate(videoEl());
        expect(clock.at()).toBe(1.5);
    });

    it('seeks back to start when it is found well before start (a play() after ended that went to 0)', () => {
        renderCover(withVideo());
        const clock = fakeClock(videoEl());
        clock.set(1.3);   // within a quarter second of start: a seek landing early, left alone
        fireEvent.timeUpdate(videoEl());
        expect(clock.at()).toBe(1.3);
        clock.set(0.5);
        fireEvent.timeUpdate(videoEl());
        expect(clock.at()).toBe(1.5);
    });

    it('on ended it plays again from start when it should run', () => {
        renderCover(withVideo());
        const clock = fakeClock(videoEl());
        vi.mocked(HTMLMediaElement.prototype.play).mockClear();
        clock.set(4);
        fireEvent.ended(videoEl());
        expect(clock.at()).toBe(1.5);
        expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
    });

    it('a refused play() after ended falls back to the photo', async () => {
        renderCover(withVideo());
        firstFrame();
        vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new DOMException('x', 'NotAllowedError'));
        fireEvent.ended(videoEl());
        await act(async () => {});
        expect(screen.queryByTestId('cover-video')).toBeNull();
        expect(screen.queryByTestId('cover-video-badge')).toBeNull();
        expect(coverVideoLogs()).toEqual(['playing', 'play_rejected']);
    });

    it('ended while the fan has paused it does not play it', () => {
        renderCover(withVideo());
        firstFrame();
        fireEvent.click(screen.getByRole('button', { name: '暫停影片' }));
        vi.mocked(HTMLMediaElement.prototype.play).mockClear();
        fireEvent.ended(videoEl());
        expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    });

    it('a clip that fails leaves the photo, drops the badge and is logged once', () => {
        renderCover(withVideo());
        firstFrame();
        fireEvent.error(videoEl());
        expect(screen.queryByTestId('cover-video')).toBeNull();
        expect(screen.queryByTestId('cover-video-badge')).toBeNull();
        expect(within(screen.getByTestId('cover-photo')).getByTestId('stage-photo')).toBeInTheDocument();
        expect(coverVideoLogs()).toEqual(['playing', 'media_error']);
    });

    it('a refused play() falls back too; an AbortError (a pause won the race) does not', async () => {
        vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new DOMException('x', 'AbortError'));
        const { unmount } = renderCover(withVideo());
        await act(async () => {});
        expect(screen.getByTestId('cover-video')).toBeInTheDocument();
        unmount();
        vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new DOMException('x', 'NotAllowedError'));
        renderCover(withVideo());
        await act(async () => {});
        expect(screen.queryByTestId('cover-video')).toBeNull();
        expect(coverVideoLogs()).toEqual(['play_rejected']);
    });

    it('an undecodable clip logs one line: NotSupportedError from play(), then error', async () => {
        vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new DOMException('x', 'NotSupportedError'));
        renderCover(withVideo());
        await act(async () => {});
        expect(screen.getByTestId('cover-video')).toBeInTheDocument();   // the error event reports it
        fireEvent.error(videoEl());
        expect(screen.queryByTestId('cover-video')).toBeNull();
        expect(coverVideoLogs()).toEqual(['media_error']);
    });

    it('an error, then a refused play(), logs only the first failure', async () => {
        const pending = deferredPlay();
        renderCover(withVideo());
        fireEvent.error(videoEl());
        await act(async () => { pending.reject(new DOMException('x', 'NotAllowedError')); });
        expect(coverVideoLogs()).toEqual(['media_error']);
    });

    it('autoplay: no badge until the first frame plays; then it stays through a pause and a hidden window', () => {
        renderCover(withVideo());
        expect(screen.queryByTestId('cover-video-badge')).toBeNull();
        firstFrame();
        expect(screen.getByTestId('cover-video-badge')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: '暫停影片' }));
        act(() => setVisibility('hidden'));
        expect(screen.getByTestId('cover-video-badge')).toBeInTheDocument();
    });

    it('autoplay: a clip that fails before its first frame never shows a badge', () => {
        renderCover(withVideo());
        expect(screen.queryByTestId('cover-video-badge')).toBeNull();
        fireEvent.error(videoEl());
        expect(screen.queryByTestId('cover-video-badge')).toBeNull();
        expect(within(screen.getByTestId('cover-photo')).getByTestId('stage-photo')).toBeInTheDocument();
    });

    it('reduced motion and still: no autoplay and no request; the badge offers Play at once', () => {
        for (const opts of [{ reducedMotion: true }, { still: true }]) {
            const { unmount } = renderCover(withVideo(), opts);
            expect(screen.queryByTestId('cover-video')).toBeNull();
            expect(screen.getByTestId('cover-video-badge')).toBeInTheDocument();
            fireEvent.click(screen.getByRole('button', { name: '播放影片' }));
            expect(screen.getByTestId('cover-video')).toBeInTheDocument();
            expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
            expect(screen.getByRole('button', { name: '暫停影片' })).toBeInTheDocument();
            unmount();
        }
        expect(coverVideoLogs()).toEqual(['reduced_motion', 'user_play', 'still', 'user_play']);
    });

    it('the badge pauses and plays it again; a paused cover holds it', () => {
        const recap = withVideo();
        const { rerender } = render(coverElement(recap));
        firstFrame();
        fireEvent.click(screen.getByRole('button', { name: '暫停影片' }));
        expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
        expect(screen.getByRole('button', { name: '播放影片' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: '播放影片' }));
        expect(coverVideoLogs()).toEqual(['playing', 'user_pause', 'user_play']);
        vi.mocked(HTMLMediaElement.prototype.pause).mockClear();
        rerender(coverElement(recap, { paused: true }));
        expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
    });

    it('a paused cover never calls play() at mount', () => {
        renderCover(withVideo(), { paused: true });
        expect(screen.getByTestId('cover-video')).toBeInTheDocument();
        expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    });

    it('a hidden window pauses it; showing the window plays it again', () => {
        renderCover(withVideo());
        vi.mocked(HTMLMediaElement.prototype.play).mockClear();
        act(() => setVisibility('hidden'));
        expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
        act(() => setVisibility('visible'));
        expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
    });

    it('fan pause, then a hidden and shown window: it stays paused', () => {
        renderCover(withVideo());
        firstFrame();
        fireEvent.click(screen.getByRole('button', { name: '暫停影片' }));
        vi.mocked(HTMLMediaElement.prototype.play).mockClear();
        act(() => setVisibility('hidden'));
        act(() => setVisibility('visible'));
        expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { name: '播放影片' })).toBeInTheDocument();
    });

    it('reduced motion turning on mid-visit stops it (no press yet) and is logged once', () => {
        const recap = withVideo();
        const { rerender } = render(coverElement(recap));
        firstFrame();
        vi.mocked(HTMLMediaElement.prototype.pause).mockClear();
        rerender(coverElement(recap, { reducedMotion: true }));
        rerender(coverElement(recap, { reducedMotion: true, paused: false }));
        expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
        expect(screen.getByRole('button', { name: '播放影片' })).toBeInTheDocument();
        expect(coverVideoLogs()).toEqual(['playing', 'reduced_motion']);
    });

    it('a changed clip starts over with a fresh element and fresh state', () => {
        const recap = withVideo();
        const { rerender } = render(coverElement(recap));
        const first = videoEl();
        firstFrame();
        expect(first).toHaveClass('opacity-100');
        vi.mocked(HTMLMediaElement.prototype.play).mockClear();
        rerender(coverElement(withVideo({}, { media_url: '/api/content/media/hinatazaka46/m/v71.mp4' })));
        const next = videoEl();
        expect(next).not.toBe(first);
        expect(next).toHaveClass('opacity-0');
        expect(next.getAttribute('src')).toBe('/api/content/media/hinatazaka46/m/v71.mp4');
        expect(screen.queryByTestId('cover-video-badge')).toBeNull();
        expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
    });

    it('a window that cannot play gives up quietly: end <= start', () => {
        renderCover(withVideo({}, { start: 6, end: 6 }));
        expect(screen.queryByTestId('cover-video')).toBeNull();
        expect(screen.queryByTestId('cover-video-badge')).toBeNull();
        expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
        expect(coverVideoLogs()).toEqual(['bad_window']);
    });

    it('a window that cannot play gives up quietly: start at or past the clip duration', () => {
        renderCover(withVideo());
        fakeClock(videoEl(), { w: 1920, h: 1080 }, 1.5);
        fireEvent.loadedMetadata(videoEl());
        expect(screen.queryByTestId('cover-video')).toBeNull();
        expect(screen.queryByTestId('cover-video-badge')).toBeNull();
        expect(coverVideoLogs()).toEqual(['bad_window']);
    });

    it('a clip whose picture cannot be decoded (no size at its metadata) fails as media_error, with no badge', () => {
        renderCover(withVideo());
        fakeClock(videoEl(), { w: 0, h: 0 });
        fireEvent.loadedMetadata(videoEl());
        expect(screen.queryByTestId('cover-video')).toBeNull();
        expect(screen.queryByTestId('cover-video-badge')).toBeNull();
        expect(within(screen.getByTestId('cover-photo')).getByTestId('stage-photo')).toBeInTheDocument();
        expect(coverVideoLogs()).toEqual(['media_error']);
    });

    it('reduced motion after the fan pressed Play keeps the clip and logs nothing for it', () => {
        const recap = withVideo();
        const { rerender } = render(coverElement(recap));
        firstFrame();
        fireEvent.click(screen.getByRole('button', { name: '暫停影片' }));
        fireEvent.click(screen.getByRole('button', { name: '播放影片' }));
        rerender(coverElement(recap, { reducedMotion: true }));
        expect(screen.getByRole('button', { name: '暫停影片' })).toBeInTheDocument();
        expect(coverVideoLogs()).toEqual(['playing', 'user_pause', 'user_play']);
    });

    it('a clip that fails while focus is elsewhere (the player\'s Close) leaves focus where it is', () => {
        render(
            <>
                {coverElement(withVideo())}
                <button type="button">elsewhere</button>
            </>,
        );
        firstFrame();
        const elsewhere = screen.getByRole('button', { name: 'elsewhere' });
        elsewhere.focus();
        fireEvent.error(videoEl());
        expect(screen.queryByTestId('cover-video-badge')).toBeNull();
        // Not moved to ▶: Enter must still close, not start the show.
        expect(document.activeElement).toBe(elsewhere);
    });

    it('a pressed clip that fails hands focus to ▶ and says so once', () => {
        const before = getAnnouncement().seq;
        renderCover(withVideo(), { reducedMotion: true });
        const play = screen.getByRole('button', { name: '播放影片' });
        play.focus();
        fireEvent.click(play);
        expect(document.activeElement).toBe(screen.getByRole('button', { name: '暫停影片' }));
        fireEvent.error(videoEl());
        expect(document.activeElement).toBe(screen.getByRole('button', { name: '開始回顧' }));
        expect(getAnnouncement().message).toBe('這段影片無法播放。');
        expect(getAnnouncement().seq).toBe(before + 1);
    });

    it('a clip that fails on its own, before any press, stays silent', () => {
        const before = getAnnouncement().seq;
        renderCover(withVideo());
        firstFrame();
        fireEvent.error(videoEl());
        expect(getAnnouncement().seq).toBe(before);
    });

    it('leaving the cover releases the clip', () => {
        const { unmount } = renderCover(withVideo());
        const video = videoEl();
        unmount();
        expect(video.hasAttribute('src')).toBe(false);
        expect(HTMLMediaElement.prototype.load).toHaveBeenCalled();
    });

    it('▶ comes before the video button in the tab order', () => {
        renderCover(withVideo());
        firstFrame();
        const start = screen.getByRole('button', { name: '開始回顧' });
        const pause = screen.getByRole('button', { name: '暫停影片' });
        expect(start.compareDocumentPosition(pause) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('without a photo the clip plays over the tinted panel', () => {
        renderCover(withVideo({ photo: null }));
        expect(screen.getByTestId('cover-panel')).toBeInTheDocument();
        expect(screen.getByTestId('cover-video')).toBeInTheDocument();
    });
});
