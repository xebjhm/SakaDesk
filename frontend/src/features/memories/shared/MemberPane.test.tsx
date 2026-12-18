import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../../i18n';
import { MEMBER_PANE_MIN_REM, MEMBER_PANE_WIDTH, MemberPane, type MemberPaneItem } from './MemberPane';
import { memberPaneStatus } from './memberPaneStatus';

beforeAll(async () => { await i18n.changeLanguage('en'); });

const items: MemberPaneItem[] = [
    { key: 'a', memberPath: '日向坂46/messages/34 空野 ひかり/58 空野 ひかり', name: '空野 ひかり', avatarUrl: '/api/content/media/hinatazaka46/a.jpg', oshi: true, trailing: <span>12</span> },
    { key: 'b', memberPath: '日向坂46/messages/1 海辺 しずく/1 海辺 しずく', name: '海辺 しずく' },
];

describe('MemberPane', () => {
    it('marks the oshi in the oshi tone, never the group accent', () => {
        render(<MemberPane items={items} selectedKey="b" onSelect={() => {}} />);
        const marker = screen.getByTestId('member-pane-oshi');
        expect(marker.getAttribute('class')).toMatch(/semantic-oshi/);
        expect(marker.getAttribute('class')).not.toMatch(/accent/);
        expect(screen.getAllByTestId('member-pane-oshi')).toHaveLength(1);
    });

    it('keeps the name on its own line and puts the trailing detail below it (D1, N2)', () => {
        render(
            <MemberPane
                items={[{ key: 'c', name: '高井 俐香', oshi: true, trailing: '1 hour 1 min' }]}
                selectedKey={null}
                onSelect={() => {}}
            />,
        );
        const name = screen.getByTestId('member-pane-name');
        const line = screen.getByTestId('member-pane-name-line');
        const trailing = screen.getByTestId('member-pane-trailing');
        // The name line holds the name and the heart only; the trailing is not on it.
        expect(line.contains(name)).toBe(true);
        expect(line.contains(screen.getByTestId('member-pane-oshi'))).toBe(true);
        expect(line.contains(trailing)).toBe(false);
        // Name and detail stack in one column beside the avatar.
        expect(line.parentElement).toBe(trailing.parentElement);
        expect(line.parentElement).toHaveClass('flex-col', 'min-w-0', 'flex-1');
        expect(name).toHaveClass('min-w-0', 'truncate');
        expect(name).toHaveAttribute('title', '高井 俐香');
        // The detail line is the point of the row: it wraps, never ends in an ellipsis.
        expect(trailing).toHaveClass('min-w-0', 'break-words', 'break-keep');
        expect(trailing).not.toHaveClass('truncate');
        expect(trailing).toHaveAttribute('title', '1 hour 1 min');
    });

    it('wraps a long detail line (and the all row\'s total) instead of cutting it, in both variants', () => {
        for (const variant of ['stack', 'rail'] as const) {
            const { unmount } = render(
                <MemberPane
                    variant={variant}
                    items={[{ key: 'a', name: '空野 ひかり', trailing: 'ボイス合計 2時間 30分' }]}
                    selectedKey={null}
                    onSelect={() => {}}
                    allLabel="全員"
                    allTrailing="ボイス合計 10時間"
                />,
            );
            for (const el of [screen.getByTestId('member-pane-trailing'), screen.getByTestId('member-pane-all-trailing')]) {
                expect(el).not.toHaveClass('truncate');
                expect(el).toHaveClass('break-words');
            }
            unmount();
        }
    });

    it('stacks the all row the same way, so 「全員」 never truncates beside its total (N2)', () => {
        render(<MemberPane items={items} selectedKey={null} onSelect={() => {}} allLabel="全員" allTrailing="7 小時 59 分" />);
        const label = screen.getByTestId('member-pane-all-label');
        const total = screen.getByTestId('member-pane-all-trailing');
        expect(label.parentElement).toBe(total.parentElement);
        expect(label.parentElement).toHaveClass('flex-col');
        expect(total).toHaveAttribute('title', '7 小時 59 分');
    });

    it('wraps the all row\'s label instead of cutting it like a name (「すべてのお気に入り」 at 960)', () => {
        render(<MemberPane items={items} selectedKey={null} onSelect={() => {}} allLabel="すべてのお気に入り" />);
        const label = screen.getByTestId('member-pane-all-label');
        expect(label).not.toHaveClass('truncate');
        expect(label).toHaveClass('min-w-0', 'break-words');
    });

    it('at its minimum width the name line still fits a five-character name and the heart (N2)', () => {
        // 960 x 640 is the smallest window; the pane then gets its clamp minimum.
        expect(MEMBER_PANE_WIDTH).toBe(`w-[clamp(${MEMBER_PANE_MIN_REM}rem,24%,15rem)]`);
        const rem = 16;
        const body = 14; // --ds-font-body-size
        const pane = MEMBER_PANE_MIN_REM * rem;
        // nav p-2 (2 x 8), a scrollbar (8), row px-3 (2 x 12), avatar (32), gap-3 (12).
        const nameLine = pane - 16 - 8 - 24 - 32 - 12;
        // 「正源司 陽子」: five CJK glyphs and a space, then gap-1 (4) and the 14 px heart.
        const longName = 5 * body + body / 3 + 4 + 14;
        expect(nameLine).toBeGreaterThanOrEqual(longName);
    });

    it('fires onSelect with the item and marks the selected row', async () => {
        const onSelect = vi.fn();
        render(<MemberPane items={items} selectedKey="a" onSelect={onSelect} />);
        expect(screen.getByRole('button', { name: /空野 ひかり/ })).toHaveAttribute('aria-current', 'true');
        expect(screen.getByRole('button', { name: /海辺 しずく/ })).not.toHaveAttribute('aria-current');
        await userEvent.click(screen.getByRole('button', { name: /海辺 しずく/ }));
        expect(onSelect).toHaveBeenCalledWith('b');
    });

    it('shows the all row first when asked and selects it with a null key', async () => {
        const onSelect = vi.fn();
        render(<MemberPane items={items} selectedKey={null} onSelect={onSelect} allLabel="Everyone" />);
        const rows = screen.getAllByRole('button');
        expect(rows[0]).toHaveTextContent('Everyone');
        expect(rows[0]).toHaveAttribute('aria-current', 'true');
        await userEvent.click(screen.getByRole('button', { name: /海辺/ }));
        await userEvent.click(rows[0]);
        expect(onSelect).toHaveBeenLastCalledWith(null);
    });

    it('resizes the avatar through the avatar route and marks names as Japanese', () => {
        render(<MemberPane items={items} selectedKey={null} onSelect={() => {}} />);
        const img = screen.getByRole('button', { name: /空野/ }).querySelector('img');
        expect(img?.getAttribute('src')).toMatch(/^\/api\/content\/avatar\/hinatazaka46\/a\.jpg\?w=\d+$/);
        expect(screen.getByText('空野 ひかり')).toHaveAttribute('lang', 'ja');
        expect(screen.getByText('12')).toBeInTheDocument();
    });

    it('never shows a trailing 0 (a person or the all row without items shows no number)', () => {
        render(
            <MemberPane
                items={[{ key: 'z', name: '二部 ひな', trailing: 0 }, { key: 'y', name: '海辺 しずく', trailing: 3 }]}
                selectedKey={null}
                onSelect={() => {}}
                allLabel="All"
                allTrailing={0}
            />,
        );
        expect(screen.getByRole('button', { name: /二部 ひな/ }).textContent).not.toContain('0');
        expect(screen.getByRole('button', { name: /All/ }).textContent).not.toContain('0');
        expect(screen.getByRole('button', { name: /海辺 しずく/ })).toHaveTextContent('3');
    });

    describe('loading and error states (F25)', () => {
        afterEach(() => { vi.useRealTimers(); });

        it('draws six skeleton rows only after the reveal delay, under a labelled status; the all row stays', () => {
            vi.useFakeTimers();
            render(<MemberPane items={[]} selectedKey={null} onSelect={() => {}} allLabel="全員" status="loading" />);
            expect(screen.getByTestId('member-pane-all-label')).toHaveTextContent('全員');
            act(() => { vi.advanceTimersByTime(199); });
            expect(screen.queryAllByTestId('member-pane-skeleton-row')).toHaveLength(0);
            act(() => { vi.advanceTimersByTime(1); });
            const region = screen.getByRole('status', { name: 'Loading…' });
            const rows = within(region).getAllByTestId('member-pane-skeleton-row');
            expect(rows).toHaveLength(6);
            const circle = rows[0].querySelector('[data-skeleton]');
            expect(circle).toHaveClass('h-8', 'w-8', 'rounded-pill');
            expect(rows[0].querySelectorAll('[data-skeleton]')).toHaveLength(2);
        });

        it('an error shows the members error line below the all row, with Retry calling onRetry', async () => {
            const onRetry = vi.fn();
            render(<MemberPane items={[]} selectedKey={null} onSelect={() => {}} allLabel="全員" status="error" onRetry={onRetry} />);
            const alert = screen.getByRole('alert');
            expect(alert).toHaveTextContent("Couldn't load the members");
            expect(alert).toHaveAttribute('data-kind', 'error');
            // Below the all row.
            const all = screen.getByTestId('member-pane-all-label').closest('button')!;
            expect(all.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
            await userEvent.click(within(alert).getByRole('button'));
            expect(onRetry).toHaveBeenCalledTimes(1);
        });

        it('a timeout uses the timeout copy, never the error copy', () => {
            render(<MemberPane items={[]} selectedKey={null} onSelect={() => {}} status="timeout" onRetry={() => {}} />);
            const alert = screen.getByRole('alert');
            expect(alert).toHaveAttribute('data-kind', 'timeout');
            expect(alert).toHaveTextContent('This is taking longer than usual');
            expect(alert).not.toHaveTextContent("Couldn't load the members");
            expect(within(alert).getByRole('button')).toBeInTheDocument();
        });

        it('maps a members query onto the pane status (a timeout keeps its own state)', () => {
            expect(memberPaneStatus({ status: 'loading', failure: null })).toBe('loading');
            expect(memberPaneStatus({ status: 'ready', failure: null })).toBe('ready');
            expect(memberPaneStatus({ status: 'error', failure: 'error' })).toBe('error');
            expect(memberPaneStatus({ status: 'error', failure: 'timeout' })).toBe('timeout');
        });

        it('renders CJK names once ready, with no status or alert', () => {
            render(<MemberPane items={items} selectedKey={null} onSelect={() => {}} status="ready" />);
            expect(screen.getAllByTestId('member-pane-name').map((n) => n.textContent)).toEqual(['空野 ひかり', '海辺 しずく']);
            expect(screen.queryByRole('status')).toBeNull();
            expect(screen.queryByRole('alert')).toBeNull();
        });
    });

    it('the rail variant puts the count at the right edge and marks the selected row with an accent bar on a white tile', () => {
        render(
            <MemberPane
                variant="rail"
                items={[
                    { key: 'a', name: '空野 ひかり', oshi: true, trailing: '35 / 43' },
                    { key: 'b', name: '海辺 しずく', trailing: '12 / 43' },
                ]}
                selectedKey="a"
                onSelect={vi.fn()}
            />,
        );
        const row = screen.getByRole('button', { name: /空野 ひかり/ });
        expect(row).toHaveAttribute('aria-current', 'true');
        expect(row).toHaveClass('bg-card');
        expect(row.querySelector('[data-rail-bar]')).toHaveClass('bg-accent');
        const trailing = within(row).getByText('35 / 43');
        // From lg the count sits at the row's right edge, on the name's line while both fit.
        expect(trailing).toHaveClass('lg:ml-auto', 'lg:shrink-0', 'tabular-nums');
        expect(trailing.parentElement).toHaveClass('lg:flex-row', 'lg:flex-wrap', 'lg:items-center');
        // The oshi heart keeps its semantic pink.
        expect(row.querySelector('.fill-semantic-oshi')).not.toBeNull();
    });

    it('the rail variant puts the count under the name below lg, so a name is never cut for a number', () => {
        render(
            <MemberPane
                variant="rail"
                allLabel="全員"
                allTrailing="1,204"
                items={[{ key: 'a', name: '空野 ひかり', oshi: true, trailing: '35 / 43' }]}
                selectedKey="a"
                onSelect={vi.fn()}
            />,
        );
        const row = screen.getByRole('button', { name: /空野 ひかり/ });
        const trailing = within(row).getByTestId('member-pane-trailing');
        const line = within(row).getByTestId('member-pane-name-line');
        // Below lg: a column, the name line (name, then the heart) first and the count on its own quiet line.
        expect(trailing.parentElement).toHaveClass('flex-col');
        expect(line.parentElement).toBe(trailing.parentElement);
        expect(line.contains(trailing)).toBe(false);
        expect(line.firstElementChild).toHaveAttribute('data-testid', 'member-pane-name');
        expect(within(line).getByTestId('member-pane-oshi')).toBe(line.lastElementChild);
        expect(trailing).toHaveClass('text-small', 'text-secondary');
        expect(trailing).not.toHaveClass('ml-auto');
        // The all row follows the same arrangement.
        const all = screen.getByTestId('member-pane-all-trailing');
        expect(all.parentElement).toHaveClass('flex-col', 'lg:flex-row');
        expect(all).toHaveClass('lg:ml-auto');
    });

    it('from lg the rail never cuts a long name for the count: the count drops under the name instead', () => {
        render(
            <MemberPane
                variant="rail"
                items={[{ key: 'a', name: '空野ひかりみのり', oshi: true, trailing: '35 / 43' }]}
                selectedKey="a"
                onSelect={vi.fn()}
            />,
        );
        const row = screen.getByRole('button', { name: /空野ひかりみのり/ });
        const line = within(row).getByTestId('member-pane-name-line');
        const trailing = within(row).getByTestId('member-pane-trailing');
        // the row wraps: the name line keeps its whole width (up to the row's), the count goes under it
        expect(line.parentElement).toHaveClass('lg:flex-wrap');
        expect(line).toHaveClass('lg:shrink-0', 'lg:max-w-full');
        // a name truncates only when it alone is wider than the row
        expect(within(line).getByTestId('member-pane-name')).toHaveClass('min-w-0', 'truncate');
        expect(trailing).toHaveClass('lg:shrink-0');
    });

    it('the rail variant keeps the selected row on its card ground on hover', () => {
        render(<MemberPane variant="rail" items={[{ key: 'a', name: '空野 ひかり' }, { key: 'b', name: '海辺 しずく' }]} selectedKey="a" onSelect={vi.fn()} />);
        expect(screen.getByRole('button', { name: /空野 ひかり/ })).toHaveClass('hover:bg-card');
        expect(screen.getByRole('button', { name: /海辺 しずく/ })).not.toHaveClass('hover:bg-card');
    });
});
