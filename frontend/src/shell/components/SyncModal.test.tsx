import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { LiveSyncModal, SyncModal, type SyncGateActions } from './SyncModal';
import { resetSyncProgressStore, setActiveProgress, setServiceProgress } from '../syncProgressStore';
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
        // The step line below has the number, so the title is the phase name alone.
        expect(screen.getByText('sync.phaseScanning')).toBeInTheDocument();
        expect(screen.queryByText('sync.phase')).toBeNull();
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

    describe('gate mode: a first sync that is not complete', () => {
        const gate = (over: Partial<SyncGateActions> = {}): SyncGateActions => ({
            onReport: vi.fn(), onSignIn: vi.fn(), onSignOut: vi.fn(), onQuit: vi.fn(),
            signInNeeded: false, checking: false, quit: 'idle', ...over,
        });
        /** The names of the buttons, in order. */
        const buttons = () => screen.getAllByRole('button').map((b) => b.textContent);
        const QUIET = ['sync.gate.signOut', 'sync.gate.quit'];
        // Handed over although the app does not: gate mode must not use them.
        const exits = { onClose: vi.fn(), onCancel: vi.fn() };

        it.each<SyncProgress>([
            baseProgress,
            { state: 'queued', phase: 'queued', queue_position: 1 },
        ])('offers neither Cancel nor Done while running ($state)', (syncProgress) => {
            render(<SyncModal {...exits} onRetry={vi.fn()} gate={gate()} syncProgress={syncProgress} />);
            expect(buttons()).toEqual(['reportFlow.menu', ...QUIET]);
        });

        it.each(['storage', 'network', 'rate_limited', 'server_error', 'sync_failed', 'start_failed', 'cancelled', 'sequence_partial', null])(
            'a failure (%s) offers Retry, Report, Sign out and Quit', (detail_code) => {
                const onRetry = vi.fn();
                const actions = gate();
                render(<SyncModal {...exits} onRetry={onRetry} gate={actions} syncProgress={{ state: 'error', detail_code }} />);
                expect(buttons()).toEqual(['reportFlow.menu', 'common.retry', ...QUIET]);
                fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
                expect(onRetry).toHaveBeenCalledOnce();
                fireEvent.click(screen.getByRole('button', { name: 'reportFlow.menu' }));
                expect(actions.onReport).toHaveBeenCalledOnce();
                fireEvent.click(screen.getByRole('button', { name: 'sync.gate.signOut' }));
                expect(actions.onSignOut).toHaveBeenCalledOnce();
                fireEvent.click(screen.getByRole('button', { name: 'sync.gate.quit' }));
                expect(actions.onQuit).toHaveBeenCalledOnce();
            });

        it.each(['session_expired', 'refresh_failed'])('an expired session (%s) offers Sign in again and no Retry', (detail_code) => {
            const actions = gate();
            render(<SyncModal {...exits} onRetry={vi.fn()} gate={actions} syncProgress={{ state: 'error', detail_code }} />);
            expect(buttons()).toEqual(['reportFlow.menu', 'sync.gate.signIn', ...QUIET]);
            fireEvent.click(screen.getByRole('button', { name: 'sync.gate.signIn' }));
            expect(actions.onSignIn).toHaveBeenCalledOnce();
        });

        it('offers Sign in again after any failure when only a login helps', () => {
            render(<SyncModal onRetry={vi.fn()} gate={gate({ signInNeeded: true })} syncProgress={{ state: 'error', detail_code: 'sequence_partial', failed: 1, total: 2 }} />);
            expect(buttons()).toEqual(['reportFlow.menu', 'sync.gate.signIn', ...QUIET]);
        });

        it.each<SyncProgress>([
            { ...baseProgress, state: 'complete', phase: 'complete', completed: 20, total: 20 },
            { state: 'idle' },
        ])('a run that ended without an error ($state) is not called complete, and can be tried again', (syncProgress) => {
            render(<SyncModal {...exits} onRetry={vi.fn()} gate={gate()} syncProgress={syncProgress} />);
            expect(screen.getByRole('dialog', { name: 'sync.gate.endedTitle' })).toBeInTheDocument();
            expect(screen.getByText('sync.gate.endedDetail')).toBeInTheDocument();
            expect(screen.queryByText('sync.incompleteTitle')).toBeNull();
            expect(screen.queryByText('sync.incompleteDetail')).toBeNull();
            expect(screen.queryByText('sync.complete')).toBeNull();
            expect(screen.queryByText('sync.syncComplete')).toBeNull();
            expect(screen.queryByText('100%')).toBeNull();
            expect(buttons()).toEqual(['reportFlow.menu', 'common.retry', ...QUIET]);
        });

        it('a run that left rooms out keeps their count', () => {
            render(<SyncModal onRetry={vi.fn()} gate={gate()} syncProgress={{ state: 'complete', phase: 'complete', detail: 'rooms line', detail_code: 'incomplete' }} />);
            expect(screen.getByTestId('sync-left-out')).toHaveTextContent('rooms line');
        });

        it('until the end of a run has been checked it waits, and says neither complete nor left out', () => {
            render(<SyncModal {...exits} onRetry={vi.fn()} gate={gate({ checking: true })} syncProgress={{ ...baseProgress, state: 'complete', phase: 'complete' }} />);
            expect(screen.getByRole('dialog', { name: 'sync.progress' })).toBeInTheDocument();
            expect(screen.getByText('sync.pleaseWait')).toBeInTheDocument();
            expect(screen.queryByText('sync.complete')).toBeNull();
            expect(screen.queryByText('sync.gate.endedTitle')).toBeNull();
            expect(buttons()).toEqual(['reportFlow.menu', ...QUIET]);
        });

        it('Retry moves the focus to the dialog, as the button goes', () => {
            render(<SyncModal onRetry={vi.fn()} gate={gate()} syncProgress={{ state: 'error', detail_code: 'network' }} />);
            const retry = screen.getByRole('button', { name: 'common.retry' });
            retry.focus();
            fireEvent.click(retry);
            expect(screen.getByRole('dialog')).toHaveFocus();
        });

        it('waiting has Report and the quiet row; waiting for a login has Sign in again', () => {
            const { rerender } = render(<LiveSyncModal screen={{ service: 'a', state: 'waiting' }} gate={gate()} onRetry={vi.fn()} />);
            expect(screen.getByRole('dialog', { name: 'sync.preparing' })).toBeInTheDocument();
            expect(buttons()).toEqual(['reportFlow.menu', ...QUIET]);
            rerender(<LiveSyncModal screen={{ service: 'a', state: 'sign_in' }} gate={gate()} onRetry={vi.fn()} />);
            expect(screen.getByText('sync.sessionExpired')).toBeInTheDocument();
            expect(buttons()).toEqual(['reportFlow.menu', 'sync.gate.signIn', ...QUIET]);
        });

        describe('a wait of some length', () => {
            beforeEach(() => { vi.useFakeTimers(); });
            afterEach(() => { vi.useRealTimers(); });
            const pass = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

            it('for the sign-in says what it waits for, after a moment', () => {
                render(<LiveSyncModal screen={{ service: 'a', state: 'waiting' }} signInPending gate={gate()} onRetry={vi.fn()} />);
                expect(screen.queryByText('sync.gate.signInPending')).toBeNull();
                pass(3_100);
                expect(screen.getByText('sync.gate.signInPending')).toBeInTheDocument();
                pass(10_000);
                expect(screen.getByText('sync.gate.signInPending')).toBeInTheDocument();
                expect(buttons()).toEqual(['reportFlow.menu', ...QUIET]);
            });

            it('for a start says nothing about the sign-in', () => {
                render(<LiveSyncModal screen={{ service: 'a', state: 'waiting' }} gate={gate()} onRetry={vi.fn()} />);
                pass(13_000);
                expect(screen.queryByText('sync.gate.signInPending')).toBeNull();
            });
        });

        it.each([[true, 'sync.gate.stallHint'], [false, 'sync.stallHint']])('a quiet sync (gate mode: %s) says %s', (gated, hint) => {
            vi.useFakeTimers();
            try {
                render(<SyncModal {...exits} gate={gated ? gate() : undefined} syncProgress={baseProgress} />);
                act(() => { vi.advanceTimersByTime(60_000); });
                expect(screen.getByText(hint)).toBeInTheDocument();
            } finally {
                vi.useRealTimers();
            }
        });

        describe('fed from the store it shows the group on show, not what was shown last', () => {
            const sequentialSyncInfo = { total: 2, currentIndex: 0, currentService: 'a', services: ['a', 'b'] };
            beforeEach(() => {
                setActiveProgress({ state: 'complete', phase: 'complete' });
                setServiceProgress({ a: { state: 'complete', phase: 'complete' }, b: { state: 'error', detail_code: 'network' } });
            });
            afterEach(resetSyncProgressStore);

            it('a failure in its own words', () => {
                render(<LiveSyncModal screen={{ service: 'b', state: 'failed' }} gate={gate()} onRetry={vi.fn()} />);
                expect(screen.getByText('sync.failedNetwork')).toBeInTheDocument();
                expect(buttons()).toEqual(['reportFlow.menu', 'common.retry', ...QUIET]);
            });

            it('a run that nothing is known about any more as a lost connection', () => {
                render(<LiveSyncModal screen={{ service: 'c', state: 'failed' }} gate={gate()} onRetry={vi.fn()} />);
                expect(screen.getByText('sync.lostConnection')).toBeInTheDocument();
                expect(buttons()).toEqual(['reportFlow.menu', 'common.retry', ...QUIET]);
            });

            it('between two groups of a sequence it waits, and Report stays', () => {
                render(<LiveSyncModal screen={{ service: 'a', state: 'running' }} sequentialSyncInfo={sequentialSyncInfo} gate={gate()} onRetry={vi.fn()} />);
                expect(screen.getByText('sync.pleaseWait')).toBeInTheDocument();
                expect(screen.queryByText('sync.gate.endedTitle')).toBeNull();
                expect(buttons()).toEqual(['reportFlow.menu', ...QUIET]);
            });
        });

        it('Quit is busy while it runs and says what to do when it is not possible', () => {
            const { rerender } = render(<SyncModal gate={gate({ quit: 'busy' })} syncProgress={baseProgress} />);
            expect(screen.getByRole('button', { name: 'sync.gate.quit' })).toHaveAttribute('aria-busy', 'true');
            expect(screen.getByText('sync.gate.quitHint')).toBeInTheDocument();
            rerender(<SyncModal gate={gate({ quit: 'unavailable' })} syncProgress={baseProgress} />);
            expect(screen.getByRole('button', { name: 'sync.gate.quit' })).not.toHaveAttribute('aria-busy');
            expect(screen.getByText('sync.gate.quitUnavailable')).toBeInTheDocument();
        });

        it('outside gate mode the dialog still has Cancel and Done, and none of these', () => {
            const { rerender } = render(<SyncModal {...exits} syncProgress={baseProgress} />);
            expect(buttons()).toEqual(['common.cancel']);
            rerender(<SyncModal {...exits} onRetry={vi.fn()} syncProgress={{ state: 'error', detail_code: 'network' }} />);
            expect(buttons()).toEqual(['common.done', 'common.retry']);
        });
    });
});
