import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { SyncModal } from './SyncModal';
import type { SyncProgress } from '../../features/messages/MessagesFeature';

// Mock i18n to return the key as-is (with interpolation params ignored)
const lang = vi.hoisted(() => ({ current: 'en' }));
vi.mock('../../i18n', () => ({
    useTranslation: () => ({
        t: (key: string) => key,
        i18n: { language: lang.current },
    }),
}));

// Mock service data so getServiceById returns a predictable displayName
vi.mock('../../data/services', () => ({
    getServiceById: (id: string) => ({ displayName: `Service-${id}` }),
}));

const baseProgress: SyncProgress = {
    state: 'running',
    phase: 'scanning',
    phase_name: 'Scanning',
    phase_number: 1,
    completed: 5,
    total: 20,
    elapsed_seconds: 30,
    eta_seconds: 90,
    speed: 2.5,
    speed_unit: 'groups',
};

describe('SyncModal', () => {
    it('renders without crashing', () => {
        render(<SyncModal syncProgress={baseProgress} />);
        expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    it('shows progress fraction', () => {
        render(<SyncModal syncProgress={baseProgress} />);
        // The component renders "completed / total" as "5 / 20"
        expect(screen.getByText('5 / 20')).toBeInTheDocument();
    });

    it('shows percentage', () => {
        render(<SyncModal syncProgress={baseProgress} />);
        // 5/20 = 25%
        expect(screen.getByText('25%')).toBeInTheDocument();
    });

    it('shows phase name via t() key for scanning phase', () => {
        render(<SyncModal syncProgress={baseProgress} />);
        // The header calls t('sync.phase', ...) which our mock returns as 'sync.phase'
        expect(screen.getByText('sync.phase')).toBeInTheDocument();
    });

    it('shows download phase with media warning', () => {
        const downloading: SyncProgress = {
            ...baseProgress,
            phase: 'downloading',
            phase_number: 3,
            completed: 100,
            total: 500,
        };
        render(<SyncModal syncProgress={downloading} />);
        // Phase 3 renders the media downloading warning
        expect(screen.getByText('sync.downloadingMedia')).toBeInTheDocument();
    });

    it('shows complete state', () => {
        const complete: SyncProgress = {
            ...baseProgress,
            state: 'complete',
            phase: 'complete',
            completed: 20,
            total: 20,
        };
        render(<SyncModal syncProgress={complete} />);
        expect(screen.getByText('sync.complete')).toBeInTheDocument();
        expect(screen.getByText('sync.syncComplete')).toBeInTheDocument();
    });

    it('renders the unresolved items as a list with member + date (no message ids)', () => {
        const withUnresolved: SyncProgress = {
            ...baseProgress,
            state: 'complete',
            phase: 'complete',
            completed: 45,
            total: 45,
            result: {
                members: 45, checked: 100, missing: 0, repaired: 0, failed: 0, still_missing: 0,
                unresolved: 2,
                unresolved_items: [
                    { member: '空野 ひかり', timestamp: '2020-06-04T10:56:36Z', media_type: 'video' },
                    { member: '花井 美咲', timestamp: '2022-07-30T08:18:01Z', media_type: 'video' },
                ],
            },
        };
        render(<SyncModal syncProgress={withUnresolved} />);
        expect(screen.getByText('空野 ひかり')).toBeInTheDocument();
        expect(screen.getByText('花井 美咲')).toBeInTheDocument();
        // A human date is shown (YYYY/MM/DD HH:mm), not the message id.
        expect(screen.getAllByText(/\d{4}\/\d{2}\/\d{2}/).length).toBeGreaterThanOrEqual(2);
    });

    it('hides the downloading-media warning once complete (phase_number may still be 3)', () => {
        // Regression: on completion the backend leaves phase_number at 3 (the
        // download phase). The "downloading media... do not close" warning must
        // not persist, or the modal looks stuck after it is actually done.
        const completeAfterDownload: SyncProgress = {
            ...baseProgress,
            state: 'complete',
            phase: 'complete',
            phase_number: 3,
            completed: 3,
            total: 3,
        };
        render(<SyncModal syncProgress={completeAfterDownload} />);
        expect(screen.getByText('sync.complete')).toBeInTheDocument();
        expect(screen.queryByText('sync.downloadingMedia')).not.toBeInTheDocument();
    });

    it('shows sequential sync counter', () => {
        render(
            <SyncModal
                syncProgress={baseProgress}
                sequentialSyncInfo={{
                    currentService: 'hinatazaka46',
                    currentIndex: 0,
                    total: 2,
                    services: ['hinatazaka46', 'sakurazaka46'],
                }}
            />,
        );
        // The counter text is: "{serviceName} ({currentIndex+1}/{total})"
        // With our mock: "Service-hinatazaka46 (1/2)"
        expect(screen.getByText(/Service-hinatazaka46/)).toBeInTheDocument();
        expect(screen.getByText(/1\/2/)).toBeInTheDocument();
    });

    it('does not show sequential counter when total is 1', () => {
        render(
            <SyncModal
                syncProgress={baseProgress}
                sequentialSyncInfo={{
                    currentService: 'hinatazaka46',
                    currentIndex: 0,
                    total: 1,
                    services: ['hinatazaka46'],
                }}
            />,
        );
        // The counter section is gated by total > 1
        expect(screen.queryByText(/1\/1/)).toBeNull();
    });

    it('shows detail text when present', () => {
        const withDetail: SyncProgress = {
            ...baseProgress,
            detail: 'Processing group Alpha',
        };
        render(<SyncModal syncProgress={withDetail} />);
        expect(screen.getByText(/Processing group Alpha/)).toBeInTheDocument();
    });

    it('shows detail with detail_extra', () => {
        const withExtra: SyncProgress = {
            ...baseProgress,
            detail: 'Fetching',
            detail_extra: '(page 3)',
        };
        render(<SyncModal syncProgress={withExtra} />);
        expect(screen.getByText(/Fetching \(page 3\)/)).toBeInTheDocument();
    });

    it('shows elapsed time and ETA', () => {
        render(<SyncModal syncProgress={baseProgress} />);
        // elapsed_seconds=30 => formatSyncTime => "00:30"
        expect(screen.getByText('00:30')).toBeInTheDocument();
        // eta_seconds=90 => formatSyncTime => "01:30"
        expect(screen.getByText('01:30')).toBeInTheDocument();
    });

    it('shows speed', () => {
        render(<SyncModal syncProgress={baseProgress} />);
        // speed=2.5, unit="groups" => the tile stacks "2.50" over "groups/s"
        expect(screen.getByText('2.50')).toBeInTheDocument();
        expect(screen.getByText('groups/s')).toBeInTheDocument();
    });

    it('shows fallback ETA when eta_seconds is null', () => {
        const noEta: SyncProgress = {
            ...baseProgress,
            eta_seconds: null,
        };
        render(<SyncModal syncProgress={noEta} />);
        expect(screen.getByText('--:--')).toBeInTheDocument();
    });

    it('shows phase dots for scanning, syncing, downloading', () => {
        render(<SyncModal syncProgress={baseProgress} />);
        // Phase dot labels use t() keys
        expect(screen.getByText('sync.scan')).toBeInTheDocument();
        expect(screen.getByText('sync.syncing')).toBeInTheDocument();
        expect(screen.getByText('sync.download')).toBeInTheDocument();
    });

    // SD-FE-GAP-B-08: the user must be able to leave a running sync.
    it('shows a Cancel button while running and calls onCancel', () => {
        const onCancel = vi.fn();
        render(<SyncModal syncProgress={baseProgress} onCancel={onCancel} />);
        const btn = screen.getByText('common.cancel');
        expect(btn).toBeInTheDocument();
        fireEvent.click(btn);
        expect(onCancel).toHaveBeenCalledTimes(1);
    });

    it('does not show a Cancel button once complete', () => {
        const complete: SyncProgress = { ...baseProgress, state: 'complete', phase: 'complete' };
        render(<SyncModal syncProgress={complete} onCancel={vi.fn()} onClose={vi.fn()} />);
        expect(screen.queryByText('common.cancel')).toBeNull();
        // The terminal state offers Done instead.
        expect(screen.getByText('common.done')).toBeInTheDocument();
    });

    it('offers Cancel while the sync waits in the backend queue (S1)', () => {
        const onCancel = vi.fn();
        render(<SyncModal syncProgress={{ state: 'queued', phase: 'queued', queue_position: 1 }} onCancel={onCancel} />);
        fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
        expect(onCancel).toHaveBeenCalledTimes(1);
    });

    it('does not claim all media is present when Verify skipped items for safety', () => {
        const withRejected: SyncProgress = {
            ...baseProgress,
            state: 'complete',
            phase: 'complete',
            completed: 45,
            total: 45,
            result: {
                members: 45, checked: 100, missing: 0, repaired: 0, failed: 0, still_missing: 0,
                unresolved: 0, rejected: 3,
            },
        };
        render(<SyncModal syncProgress={withRejected} />);
        expect(screen.queryByText('settings.verifyNoGaps')).not.toBeInTheDocument();
        expect(screen.getByText('settings.verifySummary')).toBeInTheDocument();
        expect(screen.getByTestId('sync-rejected')).toHaveTextContent('settings.verifyRejected');
    });

    it('still says all present when nothing was missing, unresolved or skipped', () => {
        const clean: SyncProgress = {
            ...baseProgress,
            state: 'complete',
            phase: 'complete',
            result: { members: 1, checked: 3, missing: 0, repaired: 0, failed: 0, still_missing: 0, unresolved: 0, rejected: 0 },
        };
        render(<SyncModal syncProgress={clean} />);
        expect(screen.getByText('settings.verifyNoGaps')).toBeInTheDocument();
        expect(screen.queryByTestId('sync-rejected')).not.toBeInTheDocument();
    });

    it.each([['en', '12,345'], ['de', '12.345']])('formats the item count with the UI language (%s)', (language, formatted) => {
        lang.current = language;
        try {
            render(<SyncModal syncProgress={{ ...baseProgress, total: 12345 }} />);
            expect(screen.getByText(`${formatted} sync.items`)).toBeInTheDocument();
        } finally {
            lang.current = 'en';
        }
    });

    describe('how a sync ended (audit SYNC-2, SYNC-3)', () => {
        const failed = (detail_code: string | null): SyncProgress => ({ state: 'error', detail: 'HTTP 503 private', detail_code });

        it.each([
            ['network', 'sync.failedNetwork'],
            ['server_error', 'sync.failedServer'],
            ['rate_limited', 'sync.failedBusy'],
            ['storage', 'sync.failedStorage'],
            ['lost_connection', 'sync.lostConnection'],
            ['start_failed', 'sync.failedToStart'],
            ['something_new', 'sync.failedGeneral'],
            [null, 'sync.failedGeneral'],
        ])('a failure (%s) says so in its own line, with try again and Done', (code, line) => {
            const onRetry = vi.fn();
            const onClose = vi.fn();
            render(<SyncModal syncProgress={failed(code)} onClose={onClose} onRetry={onRetry} onCancel={vi.fn()} />);
            expect(screen.getByText('sync.failedTitle')).toBeInTheDocument();
            expect(screen.getByText(line)).toBeInTheDocument();
            expect(screen.queryByText(/private/)).toBeNull();
            expect(screen.queryByText('sync.phase')).toBeNull();
            fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
            expect(onRetry).toHaveBeenCalledTimes(1);
            fireEvent.click(screen.getByRole('button', { name: 'common.done' }));
            expect(onClose).toHaveBeenCalledTimes(1);
        });

        it.each(['session_expired', 'refresh_failed', 'not_configured'])('offers no try again when it cannot help (%s)', (code) => {
            render(<SyncModal syncProgress={failed(code)} onClose={vi.fn()} onRetry={vi.fn()} />);
            expect(screen.queryByRole('button', { name: 'common.retry' })).toBeNull();
        });

        it('a stopped sync says stopped, not failed', () => {
            render(<SyncModal syncProgress={failed('cancelled')} onClose={vi.fn()} onRetry={vi.fn()} />);
            expect(screen.getByText('sync.stoppedTitle')).toBeInTheDocument();
            expect(screen.getByText('sync.stoppedDetail')).toBeInTheDocument();
            expect(screen.queryByRole('button', { name: 'common.retry' })).toBeNull();
        });

        it('a sequence with a failure and nothing left out says some did not finish, with try again and Done', () => {
            const onRetry = vi.fn();
            // As endSequence writes it: no count lines when the finished services left nothing out.
            render(<SyncModal onClose={vi.fn()} onRetry={onRetry} syncProgress={{
                state: 'error', detail_code: 'sequence_partial', failed: 1, total: 3, detail: '', detail_extra: '',
            }} />);
            expect(screen.getByText('sync.failedTitle')).toBeInTheDocument();
            expect(screen.getByText('sync.failedSomeGroups')).toBeInTheDocument();
            expect(screen.queryByText('sync.failedSomeGroupsLeftOut')).toBeNull();
            expect(screen.queryByTestId('sync-left-out')).toBeNull();
            expect(screen.getByRole('button', { name: 'common.done' })).toBeInTheDocument();
            fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
            expect(onRetry).toHaveBeenCalledTimes(1);
        });

        it('a sequence with a failure shows what the others left out, and does not say they are done', () => {
            render(<SyncModal onClose={vi.fn()} syncProgress={{
                state: 'error', detail_code: 'sequence_partial', failed: 1, total: 3, detail: '', detail_extra: 'files line',
            }} />);
            expect(screen.getByText('sync.failedSomeGroupsLeftOut')).toBeInTheDocument();
            expect(screen.queryByText('sync.failedSomeGroups')).toBeNull();
            expect(screen.getByTestId('sync-left-out')).toHaveTextContent('files line');
        });

        it('offers Done when nothing runs any more (idle), so the dialog is never a dead end', () => {
            render(<SyncModal onClose={vi.fn()} onCancel={vi.fn()} syncProgress={{ state: 'idle' }} />);
            expect(screen.getByRole('button', { name: 'common.done' })).toBeInTheDocument();
        });

        it('a sync that left something out shows the counts and never the complete wording', () => {
            render(<SyncModal onClose={vi.fn()} syncProgress={{
                ...baseProgress, state: 'complete', phase: 'complete', completed: 20, total: 20,
                detail: 'rooms line', detail_extra: 'files line', detail_code: 'incomplete',
            }} />);
            expect(screen.getByText('sync.incompleteTitle')).toBeInTheDocument();
            expect(screen.getByText('sync.incompleteDetail')).toBeInTheDocument();
            expect(screen.getByTestId('sync-left-out')).toHaveTextContent('rooms line');
            expect(screen.getByTestId('sync-left-out')).toHaveTextContent('files line');
            expect(screen.queryByText('sync.complete')).toBeNull();
            expect(screen.queryByText('sync.syncComplete')).toBeNull();
            expect(screen.queryByText('100%')).toBeNull();
        });
    });
});
