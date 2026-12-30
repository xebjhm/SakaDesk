import { describe, it, expect, beforeAll } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import i18n from '../../../../i18n';
import { PosterFoot } from './PosterFoot';

const BASE = { year: 2026, serviceId: 'hinatazaka46', memberName: '空野 ひかり', nickname: 'ゆき', showNickname: true, detail: null };

beforeAll(async () => { await i18n.changeLanguage('zh-TW'); });

describe('PosterFoot', () => {
    it('draws the year line with the nickname, her name, the detail, the bars and the tagline', () => {
        render(<PosterFoot {...BASE} tone="paper" detail="5月24日" weekly={Array.from({ length: 53 }, (_, i) => i)} />);
        const foot = screen.getByTestId('poster-foot');
        expect(foot).toHaveTextContent('2026');
        expect(foot).toHaveTextContent('ゆき');
        expect(foot).toHaveTextContent('空野 ひかり');
        expect(screen.getByTestId('poster-date')).toHaveTextContent('5月24日');
        // The saved image keeps the width measured on screen, which display scaling may make too narrow.
        expect(screen.getByTestId('poster-date')).toHaveClass('whitespace-nowrap');
        expect(screen.getAllByTestId('poster-bar')).toHaveLength(53);
        expect(foot).toHaveTextContent('SakaDesk');
    });

    it('says "the same slope" for a 坂 group and "walked together" for any other group', () => {
        const { unmount } = render(<PosterFoot {...BASE} tone="paper" weekly={null} />);
        expect(screen.getByTestId('poster-foot')).toHaveTextContent(i18n.t('recap.poster.tagline'));
        unmount();
        render(<PosterFoot {...BASE} serviceId="yodel" tone="paper" weekly={null} />);
        const foot = screen.getByTestId('poster-foot');
        expect(foot).toHaveTextContent('一緒に歩いた一年');
        expect(foot.textContent).not.toContain(i18n.t('recap.poster.tagline'));
    });

    it('draws each tagline as the same Japanese line in any locale: lang="ja", the same text and class', async () => {
        await act(async () => { await i18n.changeLanguage('en'); });
        try {
            const { unmount } = render(<PosterFoot {...BASE} tone="paper" weekly={null} />);
            const slope = screen.getByText('同じ坂道を歩いた一年');
            expect(slope).toHaveAttribute('lang', 'ja');
            unmount();
            render(<PosterFoot {...BASE} serviceId="yodel" tone="paper" weekly={null} />);
            const together = screen.getByText('一緒に歩いた一年');
            expect(together).toHaveAttribute('lang', 'ja');
            expect(together.className).toBe(slope.className);
        } finally {
            await act(async () => { await i18n.changeLanguage('zh-TW'); });
        }
    });

    it('draws no bars and no detail when given none, and no "with" line for a hidden nickname or the fallback word', () => {
        render(<PosterFoot {...BASE} tone="dark" weekly={null} showNickname={false} />);
        expect(screen.queryByTestId('poster-bars')).toBeNull();
        expect(screen.queryByTestId('poster-date')).toBeNull();
        expect(screen.getByTestId('poster-foot').textContent).not.toContain('ゆき');
    });
});
