// frontend/src/core/common/SyncProgressPanel.test.tsx
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import i18n from '../../i18n';
import { SyncProgressPanel } from './SyncProgressPanel';
import type { SyncProgress } from '../../features/messages/MessagesFeature';

beforeAll(async () => { await i18n.changeLanguage('en'); });

const RUNNING: SyncProgress = {
    state: 'running', phase: 'syncing', phase_number: 2, completed: 5, total: 20,
    elapsed_seconds: 30, eta_seconds: 90, speed: 2.5, speed_unit: 'members', detail: 'Fixture detail',
};

describe('SyncProgressPanel', () => {
    it('shows the count, the percent and a named progress bar filled with the expressive progress', () => {
        render(<SyncProgressPanel progress={RUNNING} />);
        expect(screen.getByText('5 / 20')).toBeInTheDocument();
        expect(screen.getByText('25%')).toBeInTheDocument();
        const bar = screen.getByRole('progressbar', { name: 'Sync progress' });
        expect(bar).toHaveAttribute('aria-valuenow', '25');
        const fill = bar.firstElementChild as HTMLElement;
        expect(fill).toHaveClass('bg-expressive-progress');
        expect(fill.style.width).toBe('25%');
    });

    it('formats the counts in the UI language (H Decision 9)', () => {
        const spy = vi.spyOn(Number.prototype, 'toLocaleString');
        try {
            render(<SyncProgressPanel progress={{ ...RUNNING, completed: 1500, total: 3000 }} />);
            expect(spy).toHaveBeenCalled();
            for (const call of spy.mock.calls) expect(call[0]).toBe('en');
        } finally {
            spy.mockRestore();
        }
    });

    it('shows the detail row only while running', () => {
        const { rerender } = render(<SyncProgressPanel progress={RUNNING} />);
        expect(screen.getByText('Fixture detail').closest('div')).toHaveClass('bg-accent-subtle');
        rerender(<SyncProgressPanel progress={{ ...RUNNING, state: 'complete', phase: 'complete' }} />);
        expect(screen.queryByText('Fixture detail')).toBeNull();
    });

    it('the media phase row is a semantic warning', () => {
        render(<SyncProgressPanel progress={{ ...RUNNING, phase: 'downloading', phase_number: 3 }} />);
        const row = screen.getByText(/^Saving photos, videos and voice\./).closest('div') as HTMLElement;
        expect(row).toHaveClass('bg-semantic-warning-subtle', 'text-semantic-warning');
    });

    it('marks done, current and pending phase steps', () => {
        render(<SyncProgressPanel progress={RUNNING} />);
        const dot = (label: string) => screen.getByText(label).closest('li')!.querySelector('span[aria-hidden="true"]');
        expect(dot('Scan')).toHaveClass('bg-status-success');
        expect(screen.getByText('Syncing...').closest('li')).toHaveAttribute('aria-current', 'step');
        expect(dot('Syncing...')).toHaveClass('bg-accent', 'ring-4', 'ring-accent-subtle');
        expect(screen.getByText('Syncing...')).toHaveClass('text-accent-strong');
        expect(dot(i18n.t('sync.download'))).toHaveClass('bg-control-off');
    });

    it('does not rely on colour alone: a check on done steps and a status string on each', () => {
        render(<SyncProgressPanel progress={RUNNING} />);
        const li = (label: string) => screen.getByText(label).closest('li')!;
        expect(li('Scan').querySelector('svg')).not.toBeNull();
        expect(li('Scan').querySelector('.sr-only')).toHaveTextContent('Done');
        expect(li('Syncing...').querySelector('.sr-only')).toHaveTextContent('Current step');
        expect(li('Syncing...').querySelector('svg')).toBeNull();
        expect(li(i18n.t('sync.download')).querySelector('.sr-only')).toHaveTextContent('Pending');
    });

    it('stacks each stat as a number over its unit so a long unit cannot make a tile taller', () => {
        render(<SyncProgressPanel progress={{ ...RUNNING, speed: 12.345, speed_unit: 'ファイル' }} />);
        const unit = screen.getByText('ファイル/s');
        expect(unit).toHaveClass('text-caption', 'text-secondary');
        const value = screen.getByText('12.3');
        expect(value).toHaveClass('text-title');
        expect(value.parentElement).toBe(unit.parentElement);
    });

    it('exposes the count as the progressbar value text', () => {
        render(<SyncProgressPanel progress={RUNNING} />);
        expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuetext', '5 / 20');
    });

    it('a finished sync with a zero total still shows 0% (only a running or queued sync scans)', () => {
        render(<SyncProgressPanel progress={{ ...RUNNING, state: 'complete', phase: 'complete', total: 0, completed: 0 }} />);
        expect(screen.getByText('0%')).toBeInTheDocument();
        expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');
    });

    it('discovering counts as the scan step being current', () => {
        render(<SyncProgressPanel progress={{ ...RUNNING, phase: 'discovering' }} />);
        expect(screen.getByText('Scan').closest('li')).toHaveAttribute('aria-current', 'step');
    });

    // S2 (spec 2026-11-10): honest progress.
    it('shows the run elapsed, which does not reset per phase', () => {
        render(<SyncProgressPanel progress={{ ...RUNNING, elapsed_seconds: 5, run_elapsed_seconds: 125 }} />);
        expect(screen.getByText('02:05')).toBeInTheDocument();
    });

    it('shows a dash when the phase cannot be estimated and "Estimating…" while warming up', () => {
        const { rerender } = render(<SyncProgressPanel progress={{ ...RUNNING, eta_seconds: null, eta_reason: 'not_estimable' }} />);
        expect(screen.getByText('—')).toBeInTheDocument();
        rerender(<SyncProgressPanel progress={{ ...RUNNING, phase: 'downloading', phase_number: 3, eta_seconds: null, eta_reason: 'warming_up' }} />);
        expect(screen.getByText('Estimating…')).toBeInTheDocument();
    });

    it('counts failed downloads next to the media warning', () => {
        render(<SyncProgressPanel progress={{ ...RUNNING, phase: 'downloading', phase_number: 3, failed: 2 }} />);
        expect(screen.getByText(/· 2 failed/)).toBeInTheDocument();
    });

    it('a queued sync shows its place in line in the detail row', () => {
        render(<SyncProgressPanel progress={{ state: 'queued', phase: 'queued', queue_position: 2 }} />);
        expect(screen.getByText('Waiting for another sync to finish (#2 in line)')).toBeInTheDocument();
    });
});

// Loading UX L6 (F16): before totals arrive the panel scans, never "0 / 0 · 0 %".
describe('SyncProgressPanel scanning', () => {
    const SCANNING: SyncProgress = { state: 'running', phase: 'scanning', phase_number: 1, completed: 0, total: 0, detail: 'Fixture detail' };
    afterEach(() => { vi.useRealTimers(); });

    it('a running sync with no total shows "getting ready" and an indeterminate bar, not 0 / 0 or 0%', () => {
        render(<SyncProgressPanel progress={SCANNING} />);
        expect(screen.getByText('Getting ready to sync…')).toBeInTheDocument();
        const bar = screen.getByRole('progressbar', { name: 'Sync progress' });
        expect(bar).not.toHaveAttribute('aria-valuenow');
        expect(screen.queryByText('0 / 0')).toBeNull();
        expect(screen.queryByText('0%')).toBeNull();
        expect(screen.getByTestId('sync-progress-fill')).toHaveClass('animate-progress-indeterminate', 'motion-reduce:animate-none');
    });

    it('a queued sync with no total is indeterminate too', () => {
        render(<SyncProgressPanel progress={{ state: 'queued', phase: 'queued', queue_position: 1 }} />);
        expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
        expect(screen.queryByText('0%')).toBeNull();
    });

    it('explains a long scan at 10 s (in Japanese too)', async () => {
        vi.useFakeTimers();
        await i18n.changeLanguage('ja');
        try {
            render(<SyncProgressPanel progress={SCANNING} />);
            expect(screen.getByText('同期の準備中…')).toBeInTheDocument();
            act(() => { vi.advanceTimersByTime(9999); });
            expect(screen.queryByText('新しいメッセージを確認しています。メッセージが多いと少し時間がかかります。')).toBeNull();
            act(() => { vi.advanceTimersByTime(1); });
            expect(screen.getByText('新しいメッセージを確認しています。メッセージが多いと少し時間がかかります。')).toHaveClass('text-small', 'text-secondary');
        } finally {
            await i18n.changeLanguage('en');
        }
    });

    it('switches to the determinate bar with the numbers once the total arrives', () => {
        const { rerender } = render(<SyncProgressPanel progress={SCANNING} />);
        rerender(<SyncProgressPanel progress={RUNNING} />);
        expect(screen.queryByText('Getting ready to sync…')).toBeNull();
        expect(screen.getByText('5 / 20')).toBeInTheDocument();
        expect(screen.getByText('25%')).toBeInTheDocument();
        const bar = screen.getByRole('progressbar', { name: 'Sync progress' });
        expect(bar).toHaveAttribute('aria-valuenow', '25');
        expect(bar).toHaveAttribute('aria-valuetext', '5 / 20');
        expect(screen.getByTestId('sync-progress-fill').style.width).toBe('25%');
    });

    it('the row spinners are the decorative Spinner next to their phase text', () => {
        const { rerender } = render(<SyncProgressPanel progress={RUNNING} />);
        const detail = screen.getByTestId('sync-detail').querySelector('svg');
        expect(detail).toHaveAttribute('data-spinner');
        expect(detail).toHaveAttribute('aria-hidden', 'true');
        rerender(<SyncProgressPanel progress={{ ...RUNNING, phase: 'downloading', phase_number: 3 }} />);
        expect(screen.getByTestId('sync-media-warning').querySelector('svg')).toHaveAttribute('data-spinner');
    });

    // Fix round 1: what the backend sends. scanning starts at total 0; a later phase can report
    // total 0 when there is nothing to do (start_phase('syncing'|'downloading', ..., 0, ...)).
    it.each([
        ['syncing', 2],
        ['downloading', 3],
        ['verifying', 1],
        ['repairing', 2],
    ])('a running %s phase with total 0 is not scanning, and never reads "N / 0 · 0%"', (phase, phaseNumber) => {
        // Fix round 2 (R4): verifying counts members with total 0; show the count over an indeterminate bar.
        render(<SyncProgressPanel progress={{ ...SCANNING, phase, phase_number: phaseNumber, completed: 3 }} />);
        expect(screen.queryByText('Getting ready to sync…')).toBeNull();
        const bar = screen.getByRole('progressbar', { name: 'Sync progress' });
        expect(bar).not.toHaveAttribute('aria-valuenow');
        expect(bar).toHaveAttribute('aria-valuetext', '3');
        expect(screen.getByTestId('sync-count')).toHaveTextContent(/^3$/);
        expect(screen.queryByText(/\/ 0/)).toBeNull();
        expect(screen.queryByText(/%/)).toBeNull();
    });

    it('a large verify count keeps its CJK-locale grouping and stays indeterminate', async () => {
        await i18n.changeLanguage('ja');
        try {
            render(<SyncProgressPanel progress={{ ...SCANNING, phase: 'verifying', completed: 12345 }} />);
            expect(screen.getByTestId('sync-count')).toHaveTextContent((12345).toLocaleString());
            expect(screen.queryByText('同期の準備中…')).toBeNull();
        } finally {
            await i18n.changeLanguage('en');
        }
    });

    it('discovering with total 0 is still scanning', () => {
        render(<SyncProgressPanel progress={{ ...SCANNING, phase: 'discovering' }} />);
        expect(screen.getByText('Getting ready to sync…')).toBeInTheDocument();
    });

    it('a queued wait never gets the "checking for new messages" line, even after 10 s', () => {
        vi.useFakeTimers();
        render(<SyncProgressPanel progress={{ state: 'queued', phase: 'queued', queue_position: 2 }} />);
        act(() => { vi.advanceTimersByTime(10_000); });
        expect(screen.queryByText('Checking for new messages. A large archive takes a little longer.')).toBeNull();
        expect(screen.getByText('Waiting for another sync to finish (#2 in line)')).toBeInTheDocument();
    });
});

// What a new user is told while it runs (first-run plan).
describe('SyncProgressPanel expectations', () => {
    const MEDIA: SyncProgress = { ...RUNNING, phase: 'downloading', phase_number: 3 };
    const RESUMING: SyncProgress = { ...RUNNING, phase: 'resuming', phase_number: 1, completed: 70, total: 100, resumed: 60, failed: 0 };
    const step = () => screen.queryByTestId('sync-overall-step')?.textContent ?? null;
    const line = () => screen.queryByTestId('sync-phase-line')?.textContent ?? null;

    it.each([['scanning', 1], ['discovering', 1], ['resuming', 1], ['syncing', 2], ['downloading', 3]])(
        'the %s phase is step %i of 3', (phase, number) => {
            render(<SyncProgressPanel progress={{ ...RUNNING, phase, phase_number: number }} />);
            expect(step()).toBe(`Step ${number} of 3`);
        });

    it.each<SyncProgress>([
        { ...RUNNING, phase: 'verifying', phase_number: 1 },
        { ...RUNNING, phase: 'repairing', phase_number: 2 },
        { ...RUNNING, state: 'complete', phase: 'complete', phase_number: 3 },
        { state: 'queued', phase: 'queued', queue_position: 1 },
    ])('names no step for $phase', (progress) => {
        render(<SyncProgressPanel progress={progress} />);
        expect(step()).toBeNull();
        expect(line()).toBeNull();
    });

    it('resuming tells how many files are kept, without adding them to the count, and is the first step', () => {
        render(<SyncProgressPanel progress={RESUMING} />);
        expect(line()).toBe('60 files from last time are already saved.');
        expect(screen.getByText('70 / 100')).toBeInTheDocument();
        expect(screen.getByText('Scan').closest('li')).toHaveAttribute('aria-current', 'step');
        expect(screen.getByText('Syncing...').closest('li')).not.toHaveAttribute('aria-current');
    });

    it('a full bar while resuming does not say that everything is done', () => {
        render(<SyncProgressPanel progress={{ ...RESUMING, completed: 100 }} />);
        expect(line()).toBe('60 files from last time are already saved.');
        expect(screen.queryByTestId('sync-media-warning')).toBeNull();
    });

    it('says nothing about kept files when there are none, and keeps the room for the line', () => {
        render(<SyncProgressPanel progress={{ ...RESUMING, resumed: 0 }} />);
        expect(line()).toBe('');
        expect(screen.getByTestId('sync-phase-line')).toHaveClass('min-h-10');
    });

    it('the text phase says why there is no time left yet', () => {
        render(<SyncProgressPanel progress={RUNNING} />);
        expect(line()).toBe(i18n.t('sync.textPhaseNote'));
    });

    it('the text phase shows how many messages were read while one conversation is still open', () => {
        render(<SyncProgressPanel progress={{ ...RUNNING, completed: 0, read: 9928 }} />);
        expect(line()).toBe('9,928 messages read so far. The time left can be shown once this step is done.');
        expect(screen.getByTestId('sync-phase-line')).toHaveClass('min-h-10');
    });

    it('the media notice follows the phase, not its number', () => {
        const { rerender } = render(<SyncProgressPanel progress={{ ...MEDIA, phase_number: undefined }} />);
        expect(screen.getByTestId('sync-media-warning')).toBeInTheDocument();
        rerender(<SyncProgressPanel progress={{ ...MEDIA, phase: 'repairing' }} />);
        expect(screen.queryByTestId('sync-media-warning')).toBeNull();
    });

    it('shows what to expect only when asked to', () => {
        const { rerender } = render(<SyncProgressPanel progress={RUNNING} />);
        expect(screen.queryByTestId('before-you-start-sync')).toBeNull();
        rerender(<SyncProgressPanel progress={RUNNING} showExpectations />);
        expect(screen.getByTestId('before-you-start-sync')).toHaveTextContent(i18n.t('setup.before.takesTime'));
    });
});

describe('SyncProgressPanel stall hint', () => {
    afterEach(() => { vi.useRealTimers(); });

    it('says so politely below the bar once a running sync has been quiet', () => {
        vi.useFakeTimers();
        const { container } = render(<SyncProgressPanel progress={RUNNING} />);
        const region = container.querySelector('[aria-live="polite"]');
        expect(region).toBeEmptyDOMElement();
        act(() => { vi.advanceTimersByTime(60_000); });
        expect(region).toHaveTextContent(i18n.t('sync.stallHint'));
    });

    it('speaks of reporting only where the screen offers it', () => {
        vi.useFakeTimers();
        const { rerender } = render(<SyncProgressPanel progress={RUNNING} canReport />);
        act(() => { vi.advanceTimersByTime(60_000); });
        expect(screen.getByText(i18n.t('sync.gate.stallHint'))).toHaveTextContent(/report/);
        rerender(<SyncProgressPanel progress={RUNNING} />);
        expect(screen.getByText(i18n.t('sync.stallHint'))).not.toHaveTextContent(/report/);
    });
});
