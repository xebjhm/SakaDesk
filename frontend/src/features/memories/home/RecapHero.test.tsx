import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../../i18n';

vi.mock('./usePersonalOffer', () => ({ usePersonalOffer: vi.fn() }));
vi.mock('./useRecapFan', () => ({ useRecapFan: vi.fn(() => []) }));
import { usePersonalOffer } from './usePersonalOffer';
import { useRecapFan } from './useRecapFan';
import { RecapHero } from './RecapHero';

beforeAll(async () => { await i18n.changeLanguage('zh-TW'); });
beforeEach(() => {
    vi.mocked(usePersonalOffer).mockReturnValue({ offered: false, title: null, people: null, open: null });
    vi.mocked(useRecapFan).mockReturnValue([]);
});

const partial = { kind: 'open', year: 2026, partial: true } as const;
const whole = { kind: 'open', year: 2026, partial: false } as const;

describe('RecapHero', () => {
    it('is a paper tile with the eyebrow, the year as a figure and the primary Start button', async () => {
        const onOpenRecap = vi.fn();
        render(<RecapHero service="hinatazaka46" recap={partial} onOpenRecap={onOpenRecap} go={vi.fn()} />);
        const hero = screen.getByTestId('memories-recap-hero');
        expect(hero.querySelector('.bg-card.border-memories-paper')).not.toBeNull();
        expect(hero).toHaveTextContent('年度回顧 ・ 到 1 月 31 日');
        expect(hero.querySelector('[data-figure-numeral]')).toHaveTextContent('2026');
        await userEvent.click(screen.getByRole('button', { name: '開始回顧' }));
        expect(onOpenRecap).toHaveBeenCalledWith(2026);
    });

    it('without an offer shows the recap’s slope line, no people line and no My year link', () => {
        render(<RecapHero service="hinatazaka46" recap={partial} onOpenRecap={vi.fn()} go={vi.fn()} />);
        expect(screen.getByTestId('memories-recap-hero-line')).toHaveTextContent('走在同一條坡道上的一年');
        // The mock's 30 px semibold serif: the display size (32 px) is the nearest token.
        expect(screen.getByTestId('memories-recap-hero-line')).toHaveClass('font-display', 'text-display', 'font-semibold');
        expect(screen.queryByTestId('memories-recap-hero-people')).toBeNull();
        expect(screen.queryByRole('button', { name: /我的年表/ })).toBeNull();
    });

    it('a group that does not walk the slope reads the "together" line instead', () => {
        render(<RecapHero service="yodel" recap={partial} onOpenRecap={vi.fn()} go={vi.fn()} />);
        expect(screen.getByTestId('memories-recap-hero-line')).toHaveTextContent(/^一起走過的一年$/);
        expect(screen.getByTestId('memories-recap-hero-line')).not.toHaveTextContent('坡道');
    });

    it('with an offer draws only the title’s last row as the line, the people line and the My year link', async () => {
        const openPersonal = vi.fn();
        vi.mocked(usePersonalOffer).mockReturnValue({
            offered: true, people: 5, open: openPersonal,
            title: [[{ text: '和 5 個人，' }], [{ text: '走在同一條坡道上的一年' }]],
        });
        render(<RecapHero service="hinatazaka46" recap={partial} onOpenRecap={vi.fn()} go={vi.fn()} />);
        expect(screen.getByTestId('memories-recap-hero-line')).toHaveTextContent(/^走在同一條坡道上的一年$/);
        expect(screen.getByTestId('memories-recap-hero-people')).toHaveTextContent('和 5 個人 ・ 到目前為止');
        await userEvent.click(screen.getByRole('button', { name: /我的年表/ }));
        expect(openPersonal).toHaveBeenCalledOnce();
    });

    it('a finished year drops "so far"', () => {
        vi.mocked(usePersonalOffer).mockReturnValue({ offered: true, people: 5, open: vi.fn(), title: [[{ text: '和 5 個人，' }], [{ text: '走在同一條坡道上的一年' }]] });
        render(<RecapHero service="hinatazaka46" recap={whole} onOpenRecap={vi.fn()} go={vi.fn()} />);
        expect(screen.getByTestId('memories-recap-hero-people')).toHaveTextContent(/^和 5 個人$/);
    });

    it('one person: the people line is her name from the title’s first row, in Japanese', () => {
        vi.mocked(usePersonalOffer).mockReturnValue({
            offered: true, people: 1, open: vi.fn(),
            title: [[{ text: '和 ' }, { text: '空野 ひかり', name: true }, { text: '，' }], [{ text: '走在同一條坡道上的一年' }]],
        });
        render(<RecapHero service="hinatazaka46" recap={partial} onOpenRecap={vi.fn()} go={vi.fn()} />);
        const people = screen.getByTestId('memories-recap-hero-people');
        expect(people).toHaveTextContent(/^和 空野 ひかり$/);
        expect(within(people).getByText('空野 ひかり')).toHaveAttribute('lang', 'ja');
    });

    it('fans the photos in a decorative block hidden below lg, tilted by index, labelled by month', () => {
        vi.mocked(useRecapFan).mockReturnValue([
            { month: '2026-03', cover: { id: 1 } }, { month: '2026-05', cover: { id: 2 } },
        ] as never);
        render(<RecapHero service="hinatazaka46" recap={partial} onOpenRecap={vi.fn()} go={vi.fn()} />);
        const fan = screen.getByTestId('memories-recap-fan');
        expect(fan).toHaveClass('hidden', 'lg:flex');
        expect(fan).toHaveAttribute('aria-hidden', 'true');
        expect(fan.querySelectorAll('[data-testid="photo-card"]')).toHaveLength(2);
        expect(fan).toHaveTextContent('3月');
    });

    it('has no fan block without photos', () => {
        render(<RecapHero service="hinatazaka46" recap={partial} onOpenRecap={vi.fn()} go={vi.fn()} />);
        expect(screen.queryByTestId('memories-recap-fan')).toBeNull();
    });
});
