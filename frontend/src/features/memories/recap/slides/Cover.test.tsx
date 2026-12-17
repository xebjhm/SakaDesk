import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { StrictMode } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import i18n from '../../../../i18n';
import { getServiceDisplayName } from '../../../../data/services';
import type { RecapCoverVideo, RecapPayload } from '../api';
import { recapCase, slideOf, withSlide, type RecapCaseName } from '../__fixtures__/v7';
import { SLIDE_REGISTRY, showDurationMs } from '../slideRegistry';
import { Cover } from './Cover';
import { objectPositionAt } from './kit/objpos';

vi.mock('../../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../../../utils/clientLog';

const SERVICE = 'hinatazaka46';

interface Opts { reducedMotion?: boolean; still?: boolean; paused?: boolean; onStart?: () => void; nickname?: string; showMs?: number; strict?: boolean }

function renderCover(recap: RecapPayload, opts: Opts = {}) {
    const slide = (
        <Cover
            data={slideOf(recap, 'cover')}
            recap={recap}
            nickname={opts.nickname ?? 'ゆき🌙'}
            serviceId={SERVICE}
            reducedMotion={opts.reducedMotion ?? false}
            paused={opts.paused ?? false}
            still={opts.still ?? false}
            onStart={opts.onStart ?? (() => {})}
            // What the player hands its gate: the registry time of every slide in the recap.
            showMs={opts.showMs ?? showDurationMs(recap.slides, SLIDE_REGISTRY)}
        />
    );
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

const VIDEO: RecapCoverVideo = { media_url: '/api/content/media/hinatazaka46/m/v70.mp4', start: 1.5, end: 6, focus: { x: 0.5, y: 0.35 } };
const withVideo = (patch: Partial<{ photo: null }> = {}) => withSlide(recapCase('full_final'), 'cover', { video: VIDEO, ...patch });
const coverVideoLogs = () => vi.mocked(clientLog).mock.calls
    .filter(([e, f]) => e === 'recap_play' && (f as { phase?: string }).phase === 'cover_video').map(([, f]) => (f as { reason: string }).reason);
/** jsdom's media element keeps no time or size: give one element its own. */
function fakeClock(el: HTMLVideoElement, size = { w: 1920, h: 1080 }) {
    let t = 0;
    Object.defineProperty(el, 'currentTime', { configurable: true, get: () => t, set: (v: number) => { t = v; } });
    Object.defineProperty(el, 'videoWidth', { configurable: true, get: () => size.w });
    Object.defineProperty(el, 'videoHeight', { configurable: true, get: () => size.h });
    return { at: () => t, set: (v: number) => { t = v; } };
}
const setVisibility = (state: DocumentVisibilityState) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    document.dispatchEvent(new Event('visibilitychange'));
};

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
        const video = screen.getByTestId('cover-video') as HTMLVideoElement;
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
        const video = screen.getByTestId('cover-video') as HTMLVideoElement;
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

    it('a clip that fails leaves the photo, drops the badge and is logged once', () => {
        renderCover(withVideo());
        fireEvent.error(screen.getByTestId('cover-video'));
        expect(screen.queryByTestId('cover-video')).toBeNull();
        expect(screen.queryByTestId('cover-video-badge')).toBeNull();
        expect(within(screen.getByTestId('cover-photo')).getByTestId('stage-photo')).toBeInTheDocument();
        expect(coverVideoLogs()).toEqual(['media_error']);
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

    it('reduced motion and still: no autoplay and no request; the badge offers Play', () => {
        for (const opts of [{ reducedMotion: true }, { still: true }]) {
            const { unmount } = renderCover(withVideo(), opts);
            expect(screen.queryByTestId('cover-video')).toBeNull();
            fireEvent.click(screen.getByRole('button', { name: '播放影片' }));
            expect(screen.getByTestId('cover-video')).toBeInTheDocument();
            expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
            expect(screen.getByRole('button', { name: '暫停影片' })).toBeInTheDocument();
            unmount();
        }
        expect(coverVideoLogs()).toEqual(['reduced_motion', 'user_play', 'still', 'user_play']);
    });

    it('the badge pauses and plays it again; a paused cover holds it', () => {
        const { rerender } = renderCover(withVideo());
        fireEvent.click(screen.getByRole('button', { name: '暫停影片' }));
        expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
        expect(screen.getByRole('button', { name: '播放影片' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: '播放影片' }));
        expect(coverVideoLogs()).toEqual(['user_pause', 'user_play']);
        vi.mocked(HTMLMediaElement.prototype.pause).mockClear();
        const recap = withVideo();
        rerender(<Cover data={slideOf(recap, 'cover')} recap={recap} nickname="ゆき🌙" serviceId={SERVICE} reducedMotion={false} paused still={false} onStart={() => {}} />);
        expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
    });

    it('a hidden window pauses it; showing the window plays it again', () => {
        renderCover(withVideo());
        vi.mocked(HTMLMediaElement.prototype.play).mockClear();
        act(() => setVisibility('hidden'));
        expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
        act(() => setVisibility('visible'));
        expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
    });

    it('leaving the cover releases the clip', () => {
        const { unmount } = renderCover(withVideo());
        const video = screen.getByTestId('cover-video');
        unmount();
        expect(video.hasAttribute('src')).toBe(false);
        expect(HTMLMediaElement.prototype.load).toHaveBeenCalled();
    });

    it('▶ comes before the video button in the tab order', () => {
        renderCover(withVideo());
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
