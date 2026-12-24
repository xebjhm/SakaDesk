import { describe, it, expect, beforeEach, vi } from 'vitest';
import { StrictMode } from 'react';
import { render, screen } from '@testing-library/react';
import i18n from '../../../../i18n';
import type { RecapPayload } from '../api';
import { recapCase, slideOf, withSlide, type RecapCaseName } from '../__fixtures__/v8';
import { SLIDE_REGISTRY } from '../slideRegistry';
import { FirstWords } from './FirstWords';

vi.mock('../../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../../../utils/clientLog';

interface Opts { reducedMotion?: boolean; still?: boolean; paused?: boolean; nickname?: string; strict?: boolean }

function renderFirst(recap: RecapPayload, opts: Opts = {}) {
    const slide = (
        <FirstWords
            data={slideOf(recap, 'first_words')}
            recap={recap}
            nickname={opts.nickname ?? 'ゆき🌙'}
            serviceId="hinatazaka46"
            reducedMotion={opts.reducedMotion ?? false}
            paused={opts.paused ?? false}
            still={opts.still ?? false}
            onHoldForMedia={() => {}}
            onMediaEnd={() => {}}
        />
    );
    return render(opts.strict ? <StrictMode>{slide}</StrictMode> : slide);
}

const first = (name: RecapCaseName, opts?: Opts) => renderFirst(recapCase(name), opts);
const withText = (text: string) => withSlide(recapCase('full_final'), 'first_words', { text });
const bubbleText = () => screen.getByTestId('memory-text');

const fallbacks = () => vi.mocked(clientLog).mock.calls
    .filter(([e, f]) => e === 'recap_play' && (f as { phase?: string }).phase === 'data_fallback').map(([, f]) => f);

beforeEach(async () => { vi.mocked(clientLog).mockClear(); await i18n.changeLanguage('zh-TW'); });

describe('FirstWords', () => {
    it('is registered as a timed slide on the default duration', () => {
        expect(SLIDE_REGISTRY.first_words?.component).toBe(FirstWords);
        expect(SLIDE_REGISTRY.first_words?.gate).toBeFalsy();
        expect(SLIDE_REGISTRY.first_words?.durationMs).toBeUndefined();
        expect(SLIDE_REGISTRY.first_words?.dark).toBeFalsy();
    });

    it('shows her first words as she wrote them, lang="ja", the nickname in place and marked', () => {
        first('full_final');
        expect(screen.getByTestId('slide-frame')).toHaveAttribute('data-variant', 'warm');
        const her = bubbleText();
        expect(her).toHaveAttribute('lang', 'ja');
        expect(her).toHaveClass('font-reading');
        // Japanese breaks between phrases, never inside the nickname.
        expect(her).toHaveClass('phrase-break', 'text-pretty', '[&_.underline]:whitespace-nowrap');
        expect(her).toHaveTextContent('あけましておめでとう🎍ゆき🌙、今年もよろしくね！');
        expect(her.querySelector('.underline')).toHaveTextContent('ゆき🌙');
    });

    it('dates the line: the day as a numeral, the JST time beside it and under the bubble', () => {
        first('shift_resubscribed');
        expect(screen.getByTestId('first-date')).toHaveTextContent(/^2 月 1 日\s*7:10$/);
        expect(screen.getByTestId('first-time')).toHaveTextContent(/^7:10$/);
        expect(screen.getByTestId('first-stamp')).toHaveTextContent(/^2\/1\s7:10$/);
    });

    it('titles a New Year line with the year', () => {
        first('full_final');
        expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('2026 年，\n她對你說的第一句話。');
    });

    it('titles any other first line as the fan\'s first (new_year false)', () => {
        first('shift_resubscribed');
        expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('這一年，\n你收到她的第一句話。');
        renderFirst(withSlide(recapCase('full_final'), 'first_words', { new_year: false }));
        expect(screen.getAllByRole('heading', { level: 2 })[1].textContent).toBe('這一年，\n你收到她的第一句話。');
    });

    it('counts her messages from that line to the period\'s end, grouped', () => {
        first('full_final');
        expect(screen.getByTestId('first-sub').textContent).toBe('從這一句開始，到 12 月 8 日，\n她一共傳了 224 則。');
    });

    it('groups a large count', () => {
        first('shift_resubscribed');
        expect(screen.getByTestId('first-sub')).toHaveTextContent('她一共傳了 1,215 則。');
    });

    it('leaves the count line out without a period', () => {
        const recap = recapCase('full_final');
        recap.period = null;
        renderFirst(recap);
        expect(screen.queryByTestId('first-sub')).toBeNull();
        expect(bubbleText()).toBeInTheDocument();
    });

    it.each([
        ['twelve wide', 'あいうえおかきくけこさし', 46],
        ['thirteen wide', 'あいうえおかきくけこさしす', 38],
        ['thirty wide', 'あ'.repeat(30), 38],
        ['thirty-one wide', 'あ'.repeat(31), 30],
        ['fifty-six wide', 'あ'.repeat(56), 30],
        ['fifty-seven wide', 'あ'.repeat(57), 22],
    ])('sizes the bubble by her drawn length: %s → %i', (_label, text, size) => {
        renderFirst(withText(text));
        expect(bubbleText()).toHaveClass(`text-stage-${size}`);
    });

    it('measures the nickname as drawn, never the raw placeholder', () => {
        // 10 + the nickname: 2 wide → 12 (46); 5 wide → 15 (38). The raw string is 13 either way.
        const recap = withText('%%%あいうえおかきくけこ');
        const { unmount } = renderFirst(recap, { nickname: 'ゆき' });
        expect(bubbleText()).toHaveClass('text-stage-46');
        unmount();
        renderFirst(recap, { nickname: 'ゆきちゃん' });
        expect(bubbleText()).toHaveClass('text-stage-38');
    });

    it('a very short line still sits in the bubble at the largest step', () => {
        first('two_forms', { nickname: 'ゆき' });
        expect(bubbleText()).toHaveTextContent('ゆきー！');
        expect(bubbleText()).toHaveClass('text-stage-46');
        expect(screen.getByTestId('first-bubble')).toHaveClass('rounded-recap-bubble', 'shadow-recap-card');
    });

    it('shows her name beside the avatar, falling back to the initial without a picture', () => {
        first('full_final');
        expect(screen.getByTestId('first-who')).toHaveTextContent('空野 ひかり');
        // Her name is Japanese text: its kanji take the Japanese forms in a Chinese UI.
        expect(screen.getByTestId('first-name')).toHaveAttribute('lang', 'ja');
        expect(screen.getByTestId('first-who').querySelector('img')).toBeNull();
        const recap = recapCase('full_final');
        recap.member.avatar_url = '/api/content/avatar.jpg';
        renderFirst(recap);
        const img = screen.getAllByTestId('first-who')[1].querySelector('img');
        expect(img).toHaveAttribute('src', '/api/content/avatar.jpg');
        expect(img).toHaveAttribute('alt', '');
    });

    it('scales the bubble in from its tail corner when it plays; final at once when still or reduced', () => {
        const { unmount } = first('full_final');
        expect(screen.getByTestId('first-bubble')).toHaveClass('animate-fan-in', 'origin-bottom-left');
        unmount();
        const still = first('full_final', { still: true });
        expect(screen.getByTestId('first-bubble')).not.toHaveClass('animate-fan-in');
        still.unmount();
        first('full_final', { reducedMotion: true });
        expect(screen.getByTestId('first-bubble')).not.toHaveClass('animate-fan-in');
    });

    it('holds the bubble\'s motion while paused', () => {
        first('full_final', { paused: true });
        expect(screen.getByTestId('first-bubble').style.animationPlayState).toBe('paused');
    });

    it('has nothing focusable', () => {
        const { container } = first('full_final');
        expect(container.querySelectorAll('button, a[href], input, select, textarea, [tabindex]')).toHaveLength(0);
    });

    it('speaks the UI language while her words stay as written', async () => {
        await i18n.changeLanguage('en');
        first('shift_resubscribed');
        expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Her first words of the year\nto reach you.');
        expect(screen.getByTestId('first-date')).toHaveTextContent(/^Feb 1\s*7:10$/);
        expect(screen.getByTestId('first-sub')).toHaveTextContent('From this one to December 8, she sent 1,215 messages.');
        expect(bubbleText()).toHaveTextContent('おはよう☀️今日はレッスンの日だったよ😊');
        expect(screen.getByTestId('first-sub')).not.toHaveAttribute('lang');
    });

    it('draws a date it cannot read as served and logs it once, even under StrictMode', () => {
        renderFirst(withSlide(recapCase('full_final'), 'first_words', { date: 'soon' }), { strict: true });
        expect(fallbacks()).toEqual([{ phase: 'data_fallback', key: 'first_words', reason: 'bad_date' }]);
    });

    it('logs nothing for a date it can read', () => {
        first('full_final', { strict: true });
        expect(fallbacks()).toEqual([]);
    });
});
