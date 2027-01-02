// frontend/e2e/fixtures/entry.ts
import { expect, type Page } from '@playwright/test'
import type { FirstSyncStatus } from '../../src/shell/firstSyncGate'
import { pinBlogs } from './blogs'

// The entry flow on mocked APIs: ToS, landing, login, setup and the first sync.
// Login tokens are single-session: EVERY /api/auth/** request is answered here, and any
// auth path this file does not know is aborted, so no test can reach the real login.
//
// The sync answers follow one state, as in the backend: start-all makes a sequence, a run ends when
// a test ends its `progress`, and a completed run completes the group's first sync.

export const ALL_SERVICES = ['nogizaka46', 'sakurazaka46', 'hinatazaka46', 'yodel'] as const

export const RUNNING = {
  state: 'running', phase: 'scanning', phase_name: 'Scanning', phase_number: 1, completed: 5, total: 20,
  elapsed_seconds: 30, eta_seconds: 90, speed: 2.5, speed_unit: 'groups', detail: 'Fixture detail',
}
export const MEDIA = { ...RUNNING, phase: 'downloading', phase_name: 'Downloading', phase_number: 3, completed: 100, total: 500, speed_unit: 'files' }
export const COMPLETE = {
  state: 'complete', phase: 'complete', phase_number: 3, completed: 20, total: 20,
  elapsed_seconds: 60, speed: 2.5, speed_unit: 'groups',
}
/** Files an earlier run had under way, saved before anything new: 60 of 100 were already there. */
export const RESUMING = {
  ...RUNNING, phase: 'resuming', phase_name: 'Resuming', completed: 60, total: 100, resumed: 60,
  eta_seconds: null, eta_reason: 'warming_up', speed_unit: 'files',
}
/** A run that ended with this error code. */
export const failed = (code: string) => ({ state: 'error', phase: 'error', phase_name: 'Error', phase_number: 1, completed: 5, total: 20, error_code: code })

export interface EntryState {
  /** Services /api/auth/status reports as logged in; a successful login adds its service. */
  authed: Set<string>
  /** Groups whose session ended: /api/auth/status says so until they log in again. */
  expired: Set<string>
  /** Groups whose token is being renewed: signed in, but they cannot sync just now. */
  renewing: Set<string>
  /** Status POST /api/auth/login answers (200, or e.g. 500 for a failed login). */
  loginStatus: number
  /** What /api/auth/geo-availability answers for Yodel. */
  geoBlocked: boolean
  /** Services a login was POSTed for, in order. */
  loginCalls: string[]
  /** Services a sign-out (POST /api/auth/logout) was sent for, in order. */
  logouts: string[]
  /** What /api/auth/browser answers: whether Google Chrome is installed (null: not known). */
  chrome: boolean | null
  settings: Record<string, unknown>
  /** Bodies of POST /api/settings, in order. */
  settingsSaves: Record<string, unknown>[]
  /** Status POST /api/settings answers (500 shows the App error toast). */
  settingsSaveStatus: number
  /** The folder POST /api/settings/select-folder returns (the native picker is never opened in e2e). */
  pickedFolder: string
  /** Free bytes /api/settings/free-space answers (null: the drive cannot be read). */
  freeBytes: number | null
  /** /api/sync/first-status per service. A run that ends in `complete` turns `pending` into `complete`, unless the group is in `staysPending`. */
  firstStatus: Record<string, FirstSyncStatus>
  /** Groups whose run leaves a room out: it ends in `complete`, and the first sync is still pending. */
  staysPending: Set<string>
  /** The output folder cannot be found: every status is `folder_missing` and every sync start is refused. */
  folderMissing: boolean
  /** /api/sync/progress per service (idle when missing); tests change it to move a sync on or to end it. A start after an ended run sets it to RUNNING. */
  progress: Record<string, Record<string, unknown>>
  /** Services a sync was started for (POST /api/sync/start and /start-all), in order. */
  syncStarts: string[]
  /** Bodies of POST /api/sync/start-all, in order. */
  startAll: { services: string[]; blocking: boolean }[]
  /** Services POST /api/sync/start was sent for, in order. */
  starts: string[]
  /** The sequence POST /api/sync/start-all queued; GET /api/sync/queue reports it from `progress`. */
  sequence: { id: string; services: string[]; blocking: boolean; cancelled?: boolean } | null
  /** The app was quit and opened again: the backend forgets its queue and every run. */
  restartBackend: () => void
  /** How many times POST /api/app/quit was sent. */
  quits: number
  /** Status POST /api/app/quit answers (202, or 503 when the backend cannot quit the app). */
  quitStatus: number
  /** Bodies of non-GET /api/app-state/prefs requests, in order. */
  prefsPosts: Record<string, unknown>[]
}

export interface EntryOptions {
  /** ToS already accepted (default false: first launch). */
  tosAccepted?: boolean
  /** Services selected at start (default none: the landing page). */
  services?: string[]
  /** Output folder already set (default false: the setup wizard shows). */
  configured?: boolean
  /** Services logged in at start. */
  authed?: string[]
  /** First-sync status per service. Default: `complete` for a service logged in on a configured app, else `pending`. */
  firstStatus?: Record<string, FirstSyncStatus>
  /** The output folder cannot be found (default false). */
  folderMissing?: boolean
  /** Whether Google Chrome is installed (default true; null: not known). */
  chrome?: boolean | null
  /** Free bytes on the chosen drive (default 50 GB; null: not known). */
  freeBytes?: number | null
  /** Feature open at start for every service (default messages). */
  feature?: 'messages' | 'blogs'
  /** The feature tour was seen before: it neither starts after the setup nor is offered (default false). */
  tourSeen?: boolean
}

const TOTAL_BYTES = 500 * 1024 ** 3
/** `LOW_FREE_BYTES` in backend/services/output_dir_policy.py. */
const LOW_FREE_BYTES = 2 * 1024 ** 3

let sequenceCounter = 0

export async function pinEntry(page: Page, opts: EntryOptions = {}): Promise<EntryState> {
  // Content, blog, media and conversation routes; registered first so the routes below win.
  await pinBlogs(page)
  const services = opts.services ?? []
  const authedAtStart = opts.authed ?? []
  // Services the backend has a run of: only these show their `progress`.
  const known = new Set<string>()
  const state: EntryState = {
    authed: new Set(authedAtStart),
    expired: new Set(),
    renewing: new Set(),
    loginStatus: 200,
    geoBlocked: false,
    loginCalls: [],
    logouts: [],
    chrome: opts.chrome === undefined ? true : opts.chrome,
    settings: {
      output_dir: opts.configured ? '/fixture/out' : '',
      auto_sync_enabled: false,
      adaptive_sync_enabled: false,
      sync_interval_minutes: 15,
      is_configured: opts.configured ?? false,
      incoming_call_enabled: false,
      notifications_enabled: false,
      close_to_tray: true,
    },
    settingsSaves: [],
    settingsSaveStatus: 200,
    pickedFolder: 'C:\\SakaDesk-データ',
    freeBytes: opts.freeBytes === undefined ? 50 * 1024 ** 3 : opts.freeBytes,
    firstStatus: {
      ...Object.fromEntries(ALL_SERVICES.map((s): [string, FirstSyncStatus] =>
        [s, opts.configured && authedAtStart.includes(s) ? 'complete' : 'pending'])),
      ...opts.firstStatus,
    },
    staysPending: new Set(),
    folderMissing: opts.folderMissing ?? false,
    progress: {},
    syncStarts: [],
    startAll: [],
    starts: [],
    sequence: null,
    restartBackend: () => {
      known.clear()
      state.sequence = null
    },
    quits: 0,
    quitStatus: 202,
    prefsPosts: [],
  }

  await page.route('**/api/app-state/prefs', (route) => {
    if (route.request().method() !== 'GET') {
      const raw = route.request().postData()
      if (raw) {
        try { state.prefsPosts.push(JSON.parse(raw)) } catch { /* not JSON: nothing to record */ }
      }
      return route.fulfill({ status: 204 })
    }
    return route.fulfill({
      json: {
        language: 'en',
        ...(opts.tosAccepted ? { tos_accepted_at: '2026-01-01T00:00:00Z' } : {}),
        ...(opts.tourSeen ? { tour_seen_at: '2026-01-01T00:00:00Z' } : {}),
        'sakadesk-app-state': JSON.stringify({
          state: {
            selectedServices: services,
            activeService: services[0] ?? null,
            activeFeatures: Object.fromEntries(services.map((s) => [s, opts.feature ?? 'messages'])),
          },
          version: 4,
        }),
      },
    })
  })

  // Auth: the catch-all first (later routes win), then the paths the app uses.
  await page.route('**/api/auth/**', (route) => route.abort('blockedbyclient'))
  // A group that is simply signed in has no expiry here: this is real time, which a spec with a fixed
  // clock must not get. An expired token has one, and the login after it another: the app takes such
  // a group as signed in again only when its token is a new one.
  const pinnedAt = Math.floor(Date.now() / 1000)
  const expiresAt = new Map<string, number>()
  const authOf = (service: string) => {
    const expiredToken = { authenticated: false, token_expired: true, expires_at: pinnedAt - 60 }
    if (state.expired.has(service)) return { ...expiredToken, session_expired: true }
    if (state.renewing.has(service)) return expiredToken
    const expires = expiresAt.get(service)
    return { authenticated: state.authed.has(service), ...(expires !== undefined ? { expires_at: expires } : {}) }
  }
  await page.route((url) => url.pathname === '/api/auth/status', (route) =>
    route.fulfill({ json: { services: Object.fromEntries(ALL_SERVICES.map((s) => [s, authOf(s)])) } }),
  )
  await page.route((url) => url.pathname === '/api/auth/browser', (route) => route.fulfill({ json: { chrome: state.chrome } }))
  await page.route((url) => url.pathname === '/api/auth/logout', (route) => {
    const service = new URL(route.request().url()).searchParams.get('service') ?? ''
    state.logouts.push(service)
    state.authed.delete(service)
    state.expired.delete(service)
    return route.fulfill({ json: { status: 'ok', service } })
  })
  await page.route((url) => url.pathname === '/api/auth/login', (route) => {
    const service = new URL(route.request().url()).searchParams.get('service') ?? ''
    state.loginCalls.push(service)
    if (state.loginStatus !== 200) return route.fulfill({ status: state.loginStatus, json: { detail: 'pinned failure' } })
    state.authed.add(service)
    if (state.expired.delete(service)) expiresAt.set(service, Math.floor(Date.now() / 1000) + 3600)
    return route.fulfill({ json: { status: 'ok', service, stored: true } })
  })
  await page.route((url) => url.pathname === '/api/auth/geo-availability', (route) =>
    route.fulfill({ json: { blocked: state.geoBlocked } }),
  )
  await page.route((url) => url.pathname === '/api/auth/refresh-if-needed', (route) =>
    route.fulfill({ json: { refreshed: false } }),
  )

  await page.route((url) => url.pathname === '/api/settings', (route) => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as Record<string, unknown>
      state.settingsSaves.push(body)
      if (state.settingsSaveStatus !== 200) return route.fulfill({ status: state.settingsSaveStatus, json: { detail: 'pinned failure' } })
      Object.assign(state.settings, body)
      if (typeof body.output_dir === 'string' && body.output_dir) state.settings.is_configured = true
    }
    return route.fulfill({ json: state.settings })
  })
  await page.route((url) => url.pathname === '/api/settings/free-space', (route) =>
    route.fulfill({
      json: {
        path: new URL(route.request().url()).searchParams.get('path') ?? state.settings.output_dir,
        free_bytes: state.freeBytes,
        total_bytes: state.freeBytes === null ? null : TOTAL_BYTES,
        low: state.freeBytes !== null && state.freeBytes < LOW_FREE_BYTES,
      },
    }),
  )
  // The endpoint is gone: a request for it fails the test, whatever else the test checks.
  await page.route((url) => url.pathname === '/api/settings/fresh', (route) => {
    expect.soft(route.request().url(), 'the app asked for the removed /api/settings/fresh').toBe('')
    return route.fulfill({ status: 404, json: { detail: 'Not Found' } })
  })
  await page.route((url) => url.pathname === '/api/settings/select-folder', (route) =>
    route.fulfill({ json: { path: state.pickedFolder } }),
  )

  // A setup without a sign-in starts or stops the blog backup at once; reads of it go on as before.
  await page.route((url) => url.pathname.startsWith('/api/blogs/backup/'), (route) =>
    route.request().method() === 'POST' ? route.fulfill({ json: { status: 'ok' } }) : route.fallback(),
  )
  await page.route((url) => url.pathname === '/api/app/quit', (route) => {
    state.quits += 1
    return state.quitStatus === 202
      ? route.fulfill({ status: 202, json: { status: 'quitting' } })
      : route.fulfill({ status: state.quitStatus, json: { detail: 'Quit is not available.', code: 'quit_unavailable' } })
  })

  await page.route((url) => url.pathname === '/api/sync/first-status', (route) => {
    for (const s of known) {
      if (state.progress[s]?.state === 'complete' && state.firstStatus[s] === 'pending' && !state.staysPending.has(s)) state.firstStatus[s] = 'complete'
    }
    return route.fulfill({
      json: {
        configured: state.settings.is_configured,
        folder_missing: state.folderMissing,
        services: Object.fromEntries(Object.entries(state.firstStatus).map(([s, status]) =>
          [s, { status: state.folderMissing ? 'folder_missing' : status, left_out_rooms: 0 }])),
      },
    })
  })
  // Like the backend queue, a service that is already queued or running is not started again
  // (the app may ask twice, e.g. the start-up sync and the first-login sync of a new group).
  const ended = (service: string) => ['complete', 'error'].includes(String(state.progress[service]?.state))
  const startOnce = (service: string) => {
    const active = known.has(service) && !ended(service)
    if (active) return true
    // A new run does not begin with the end of the one before.
    if (known.has(service)) state.progress[service] = RUNNING
    known.add(service)
    state.syncStarts.push(service)
    return false
  }
  const folderMissing = { status: 409, json: { detail: 'output folder missing', code: 'folder_missing' } }
  await page.route((url) => url.pathname === '/api/sync/start', (route) => {
    const service = new URL(route.request().url()).searchParams.get('service') ?? ''
    state.starts.push(service)
    if (state.folderMissing) return route.fulfill(folderMissing)
    return route.fulfill({ json: { status: startOnce(service) ? 'already_queued' : 'started' } })
  })
  // The app queues every multi-service / start-up sync as one backend sequence and follows it
  // via /api/sync/queue (since the sync coordinator). Services run in the backend's fixed order.
  await page.route((url) => url.pathname === '/api/sync/start-all', (route) => {
    const body = route.request().postDataJSON() as { services: string[]; blocking: boolean }
    state.startAll.push(body)
    if (state.folderMissing) return route.fulfill(folderMissing)
    const ordered = ALL_SERVICES.filter((s) => body.services.includes(s))
    ordered.forEach(startOnce)
    state.sequence = { id: `seq-${++sequenceCounter}`, services: ordered, blocking: body.blocking }
    return route.fulfill({ json: { sequence_id: state.sequence.id, results: {} } })
  })
  await page.route((url) => url.pathname === '/api/sync/queue', (route) => {
    const seq = state.sequence
    if (!seq) return route.fulfill({ json: { running: null, queued: [], sequence: null } })
    const completed = seq.services.filter((s) => state.progress[s]?.state === 'complete')
    const failures = seq.services.filter((s) => state.progress[s]?.state === 'error')
    const current = seq.services.findIndex((s) => !ended(s))
    const done = current === -1 || seq.cancelled
    return route.fulfill({
      json: {
        running: done ? null : { service: seq.services[current], kind: 'sync', origin: 'api' },
        queued: [],
        sequence: {
          id: seq.id,
          services: seq.services,
          current_index: done ? Math.max(seq.services.length - 1, 0) : current,
          blocking: seq.blocking,
          state: seq.cancelled ? 'cancelled' : done ? 'complete' : 'running',
          completed,
          failed: failures,
          error_codes: Object.fromEntries(failures.map((s) => [s, state.progress[s].error_code ?? 'sync_failed'])),
          left_out: { rooms: completed.filter((s) => state.staysPending.has(s)).length, files: 0 },
        },
      },
    })
  })
  await page.route((url) => url.pathname === '/api/version', (route) =>
    route.fulfill({
      json: { current_version: '0.0.0', latest_version: null, update_available: false, release_url: null, error: null, upgrade_supported: false },
    }),
  )
  await page.route('**/api/sync/cancel*', (route) => {
    const query = new URL(route.request().url()).searchParams
    const service = query.get('service')
    if (service) known.delete(service)
    else if (state.sequence && state.sequence.id === query.get('sequence')) {
      state.sequence.cancelled = true
      state.sequence.services.forEach((s) => known.delete(s))
    }
    return route.fulfill({ json: { status: 'cancelled' } })
  })
  await page.route('**/api/sync/progress*', (route) => {
    const service = new URL(route.request().url()).searchParams.get('service') ?? ''
    // Like the backend, a service no sync was started for is idle: the app follows a sync that is
    // already running instead of starting one, so a progress set up front must not show before the start.
    const started = known.has(service)
    return route.fulfill({ json: (started && state.progress[service]) || { state: 'idle' } })
  })
  await page.route('**/api/profile**', (route) => route.fulfill({ json: {} }))
  return state
}
