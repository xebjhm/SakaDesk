import type { ReactElement } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '../__tests__/mocks/server'
import App from './App'
import { AuthProvider, useAuth } from './context/AuthContext'
import { useAppStore } from '../store/appStore'
import { persisted } from '../core/persistence/persisted'
import i18n from '../i18n'

const SVC = 'hinatazaka46'
const OTHER = 'sakurazaka46'

// The main layout is not under test: a stub with the action of "Sync now" and the sign-in prop Messages gets.
vi.mock('../core/layout', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../core/layout')>()),
  Layout: ({ messagesContent }: { messagesContent: ReactElement<{ onSyncNow: () => void; signInUnreadable?: boolean; signedIn?: boolean; onSignIn: () => void }> }) => (
    <>
    <button
      data-testid="layout-stub"
      data-sign-in-unreadable={String(messagesContent.props.signInUnreadable)}
      data-signed-in={String(messagesContent.props.signedIn)}
      onClick={() => messagesContent.props.onSyncNow()}
    >stub-sync</button>
    <button onClick={() => messagesContent.props.onSignIn()}>stub-sign-in</button>
    </>
  ),
}))
vi.mock('../pages/LandingPage', () => ({
  LandingPage: ({ onComplete }: { onComplete: (services: string[]) => void }) => (
    <button onClick={() => onComplete([SVC])}>stub-choose</button>
  ),
}))

const bundle = (selectedServices: string[]) => JSON.stringify({
  state: { selectedServices, activeService: selectedServices[0] ?? null, activeFeatures: { [SVC]: 'messages' } },
  version: 4,
})
const UNAVAILABLE = { authenticated: false, token_expired: true, store_unavailable: true }

function Probe() {
  const { isServiceConnected, isServiceRenewing, isStoreUnavailable } = useAuth()
  const state = isServiceConnected(SVC) ? 'connected' : isServiceRenewing(SVC) ? 'renewing' : isStoreUnavailable(SVC) ? 'unavailable' : 'none'
  return <output data-testid="login-state">{state}</output>
}

let prefs: Record<string, unknown>
let status: Record<string, unknown>
let otherStatus: Record<string, unknown> | null
let syncs: number
let clock: { mockRestore: () => void } | null = null

beforeEach(async () => {
  await i18n.changeLanguage('en')
  prefs = { tos_accepted_at: '2024-01-01T00:00:00Z', language: 'en', 'sakadesk-app-state': bundle([SVC]) }
  status = UNAVAILABLE
  otherStatus = null
  syncs = 0
  vi.spyOn(persisted, 'getPref').mockImplementation(<T,>(key: string, fallback: T): T =>
    (key in prefs ? (prefs[key] as T) : fallback))
  useAppStore.setState({ selectedServices: [], activeService: null, activeFeatures: {} })
  server.use(
    http.get('*/api/auth/status', () => HttpResponse.json({
      services: { [SVC]: status, ...(otherStatus ? { [OTHER]: otherStatus } : {}) },
    })),
    http.get('*/api/app-state/prefs', () => HttpResponse.json(prefs)),
    http.patch('*/api/app-state/prefs', () => HttpResponse.json({ ok: true })),
    http.post('*/api/auth/login', () => {
      status = { authenticated: true, expires_at: Math.floor(Date.now() / 1000) + 3600 }
      return HttpResponse.json({ status: 'ok' })
    }),
    http.post('*/api/sync/start', () => {
      syncs += 1
      return HttpResponse.json({ success: true })
    }),
    http.post('*/api/sync/start-all', () => HttpResponse.json({ sequence_id: 'seq1', results: {} })),
    http.get('*/api/sync/queue', () => HttpResponse.json({ running: null, queued: [], sequence: null })),
  )
})
afterEach(() => {
  clock?.mockRestore()
  clock = null
})

const start = () => render(<AuthProvider><App /><Probe /></AuthProvider>)
const shows = (state: string) => waitFor(() => expect(screen.getByTestId('login-state')).toHaveTextContent(state), { timeout: 5000 })

/** The first re-check (a minute later) still finds the store out of reach. */
async function outageLasts() {
  const real = Date.now
  clock = vi.spyOn(Date, 'now').mockImplementation(() => real() + 65_000)
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  await shows('unavailable')
}

describe('the stored sign-in cannot be read', () => {
  it('never opens a dialog by itself', async () => {
    start()
    await screen.findByTestId('layout-stub')
    await shows('renewing')
    await outageLasts()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('"Sync now" asks for a sign-in once it lasts, and that sign-in connects the group', async () => {
    start()
    const syncNow = await screen.findByTestId('layout-stub')
    await shows('renewing')
    await outageLasts()
    await userEvent.click(syncNow)
    // Whether there was a sign-in is unknown: not "your session has expired".
    const dialog = await screen.findByRole('dialog', { name: i18n.t('login.loginRequired') })
    expect(syncs).toBe(0)
    await userEvent.click(within(dialog).getByRole('button', { name: i18n.t('common.login') }))
    await shows('connected')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: i18n.t('login.loginRequired') })).toBeNull())
  }, 15_000)

  it('Messages is not told that the group is signed out, as that is unknown', async () => {
    start()
    const layout = await screen.findByTestId('layout-stub')
    await shows('renewing')
    expect(layout).toHaveAttribute('data-signed-in', 'undefined')
  })

  it('a group that is signed out is told so to Messages, which can open its sign-in', async () => {
    status = { authenticated: false }
    start()
    expect(await screen.findByTestId('layout-stub')).toHaveAttribute('data-signed-in', 'false')
    await userEvent.click(screen.getByText('stub-sign-in'))
    expect(await screen.findByRole('dialog', { name: i18n.t('login.loginRequired') })).toBeInTheDocument()
  })

  it('the first launch keeps its sign-in step', async () => {
    prefs['sakadesk-app-state'] = bundle([])
    start()
    await shows('renewing')
    await userEvent.click(await screen.findByText('stub-choose'))
    expect(await screen.findByRole('dialog', { name: i18n.t('login.connectPromptTitle') })).toBeInTheDocument()
  })
})

describe('Messages is told that the stored sign-in of the open group cannot be read', () => {
  const signedIn = () => ({ authenticated: true, expires_at: Math.floor(Date.now() / 1000) + 3600 })
  const told = (value: 'true' | 'false') =>
    waitFor(() => expect(screen.getByTestId('layout-stub')).toHaveAttribute('data-sign-in-unreadable', value))

  it('when the status says so', async () => {
    start()
    await screen.findByTestId('layout-stub')
    await told('true')
  })

  it('not when the group is signed in', async () => {
    status = signedIn()
    start()
    await screen.findByTestId('layout-stub')
    await shows('connected')
    await told('false')
  })

  it('not when only another group is affected, until that group is opened', async () => {
    prefs['sakadesk-app-state'] = bundle([SVC, OTHER])
    status = signedIn()
    otherStatus = UNAVAILABLE
    start()
    await screen.findByTestId('layout-stub')
    await shows('connected')
    await told('false')
    act(() => { useAppStore.getState().setActiveService(OTHER) })
    await told('true')
  })
})
