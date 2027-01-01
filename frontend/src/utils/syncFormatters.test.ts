import { describe, it, expect } from 'vitest'
import type { SyncProgress } from '../features/messages/MessagesFeature'
import {
    formatSyncTime,
    formatSyncSpeed,
    formatSyncSpeedParts,
    getSyncPhaseName,
    getSyncUnitLabel,
    getSyncDetail,
    isSyncActive,
    formatSyncEta,
} from './syncFormatters'

const mockT = (key: string): string => key

const makeSyncProgress = (overrides: Partial<SyncProgress> = {}): SyncProgress => ({
    state: 'running',
    ...overrides,
})

describe('syncFormatters', () => {
    describe('formatSyncTime', () => {
        it('should return 00:00 for undefined', () => {
            expect(formatSyncTime(undefined)).toBe('00:00')
        })

        it('should return 00:00 for 0', () => {
            expect(formatSyncTime(0)).toBe('00:00')
        })

        it('should return 00:00 for negative values', () => {
            expect(formatSyncTime(-5)).toBe('00:00')
        })

        it('should format seconds under a minute as MM:SS', () => {
            expect(formatSyncTime(45)).toBe('00:45')
        })

        it('should format minutes and seconds as MM:SS', () => {
            expect(formatSyncTime(65)).toBe('01:05')
        })

        it('should format hours as H:MM:SS', () => {
            expect(formatSyncTime(3661)).toBe('1:01:01')
        })

        it('should pad minutes and seconds in H:MM:SS format', () => {
            expect(formatSyncTime(3600)).toBe('1:00:00')
        })
    })

    describe('formatSyncSpeed', () => {
        it('should return empty string for null', () => {
            expect(formatSyncSpeed(null, 'files')).toBe('')
        })

        it('should return empty string for undefined', () => {
            expect(formatSyncSpeed(undefined, 'files')).toBe('')
        })

        it('should return empty string for 0', () => {
            expect(formatSyncSpeed(0, 'files')).toBe('')
        })

        it('should return empty string for negative values', () => {
            expect(formatSyncSpeed(-1, 'files')).toBe('')
        })

        it('should use 2 decimal places when speed < 10', () => {
            expect(formatSyncSpeed(5.678, 'files')).toBe('5.68 files/s')
        })

        it('should use 1 decimal place when speed >= 10', () => {
            expect(formatSyncSpeed(12.345, 'files')).toBe('12.3 files/s')
        })

        it('should use the provided unit string', () => {
            expect(formatSyncSpeed(3.5, 'msgs')).toBe('3.50 msgs/s')
        })
    })

    describe('getSyncPhaseName', () => {
        it('should return localized name for known phases', () => {
            expect(getSyncPhaseName(makeSyncProgress({ phase: 'scanning' }), mockT)).toBe(
                'sync.phaseScanning',
            )
            expect(getSyncPhaseName(makeSyncProgress({ phase: 'discovering' }), mockT)).toBe(
                'sync.phaseDiscovering',
            )
            expect(getSyncPhaseName(makeSyncProgress({ phase: 'syncing' }), mockT)).toBe(
                'sync.phaseSyncing',
            )
            expect(getSyncPhaseName(makeSyncProgress({ phase: 'downloading' }), mockT)).toBe(
                'sync.phaseDownloading',
            )
        })

        it('should fall back to phase_name for unknown phases', () => {
            expect(
                getSyncPhaseName(
                    makeSyncProgress({ phase: 'unknown', phase_name: 'Custom Phase' }),
                    mockT,
                ),
            ).toBe('Custom Phase')
        })

        it('should fall back to sync.starting when no phase or phase_name', () => {
            expect(getSyncPhaseName(makeSyncProgress({}), mockT)).toBe('sync.starting')
        })

        it('should fall back to sync.starting when phase is empty string', () => {
            expect(getSyncPhaseName(makeSyncProgress({ phase: '' }), mockT)).toBe('sync.starting')
        })
    })

    describe('getSyncUnitLabel', () => {
        it('should return sync.members for phase_number 2', () => {
            expect(getSyncUnitLabel(makeSyncProgress({ phase_number: 2 }), mockT)).toBe(
                'sync.members',
            )
        })

        it('should return sync.files for phase_number 3', () => {
            expect(getSyncUnitLabel(makeSyncProgress({ phase_number: 3 }), mockT)).toBe(
                'sync.files',
            )
        })

        it('counts files while resuming, although it is part of step 1', () => {
            const resuming = makeSyncProgress({ phase: 'resuming', phase_number: 1 })
            expect(getSyncUnitLabel(resuming, mockT)).toBe('sync.files')
            expect(getSyncPhaseName(resuming, mockT)).toBe('sync.phaseResuming')
        })

        it('should return sync.items for phase_number 1', () => {
            expect(getSyncUnitLabel(makeSyncProgress({ phase_number: 1 }), mockT)).toBe(
                'sync.items',
            )
        })

        it('should return sync.items when phase_number is undefined', () => {
            expect(getSyncUnitLabel(makeSyncProgress({}), mockT)).toBe('sync.items')
        })
    })
})

describe('getSyncDetail', () => {
    const t = (k: string) => (k === 'sync.scanningHistory' ? 'SCAN' : k)
    it('returns detail or fallback without a code', () => {
        expect(getSyncDetail({ state: 'running', detail: '風間 花音 (3)' }, t, 'FALLBACK')).toBe('風間 花音 (3)')
        expect(getSyncDetail({ state: 'running' }, t, 'FALLBACK')).toBe('FALLBACK')
    })
    it('prefixes the localized scanning text', () => {
        expect(getSyncDetail({ state: 'running', detail: '日向坂46', detail_code: 'scanning_history' }, t, 'F')).toBe('SCAN · 日向坂46')
        expect(getSyncDetail({ state: 'running', detail_code: 'scanning_history' }, t, 'F')).toBe('SCAN')
    })
})

describe('formatSyncSpeedParts', () => {
    it('splits the number from the unit', () => {
        expect(formatSyncSpeedParts(12.345, 'ファイル')).toEqual({ value: '12.3', unit: 'ファイル/s' })
    })

    it('is empty for no speed', () => {
        expect(formatSyncSpeedParts(0, 'files')).toEqual({ value: '', unit: '' })
    })
})

// S1/S2 (spec 2026-11-10)
describe('queue and ETA helpers', () => {
    it('a queued sync counts as active, a finished one does not', () => {
        expect(isSyncActive({ state: 'queued' })).toBe(true)
        expect(isSyncActive({ state: 'running' })).toBe(true)
        expect(isSyncActive({ state: 'complete' })).toBe(false)
        expect(isSyncActive(undefined)).toBe(false)
    })
    it('names the queued phase and its place in line', () => {
        const t = (k: string, o?: Record<string, unknown>) => (o ? `${k}:${o.position}` : k)
        expect(getSyncPhaseName({ state: 'queued', phase: 'queued' }, t)).toBe('sync.phaseQueued')
        expect(getSyncDetail({ state: 'queued', queue_position: 3 }, t, 'F')).toBe('sync.queuedDetail:3')
        expect(getSyncDetail({ state: 'queued' }, t, 'F')).toBe('sync.queuedDetail:1')
    })
    it('formats the ETA by its reason', () => {
        expect(formatSyncEta({ state: 'running', eta_seconds: 90 }, mockT)).toBe('01:30')
        expect(formatSyncEta({ state: 'running', eta_seconds: null, eta_reason: 'not_estimable' }, mockT)).toBe('—')
        expect(formatSyncEta({ state: 'running', eta_seconds: null, eta_reason: 'warming_up' }, mockT)).toBe('time.etaEstimating')
        expect(formatSyncEta({ state: 'running' }, mockT)).toBe('--:--')
    })
})
