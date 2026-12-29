import type { ComponentProps } from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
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

// The main layout is not under test: a stub keeps its data fetches from outliving the test. It can open Settings.
vi.mock('../core/layout', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../core/layout')>()),
  Layout: ({ onOpenSettings }: { onOpenSettings: () => void }) => (
    <div data-testid="layout-stub"><button onClick={onOpenSettings}>stub-settings</button></div>
  ),
}))

// Settings: only its two sync actions, which close it as the real one does.
type SettingsActions = Pick<ComponentProps<typeof import('./components/SettingsModal').SettingsModal>,
  'activeService' | 'onVerifyAndFix' | 'onDeepResync' | 'onClose'>
vi.mock('./components/SettingsModal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./components/SettingsModal')>()),
  SettingsModal: ({ activeService, onVerifyAndFix, onDeepResync, onClose }: SettingsActions) => (
    <div>
      <button onClick={() => { onVerifyAndFix(activeService); onClose() }}>stub-verify</button>
      <button onClick={() => { onDeepResync(activeService); onClose() }}>stub-deep-resync</button>
    </div>
  ),
}))

// The end of a running sync with an expired session, as the real hook reports it: it marks the
// service and names it for the dialog. Verify and Deep re-sync are only noted in `asked`; the test
// ends them with `expire`. Everything else is the real hook.
const { sync } = vi.hoisted(() => ({
  sync: { expire: (_service: string): void => {}, asked: [] as string[] },
}))
vi.mock('./hooks/useSync', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./hooks/useSync')>()
  const { useCallback, useState } = await import('react')
  return {
    ...actual,
    useSync: (args: Parameters<typeof actual.useSync>[0]) => {
      const real = actual.useSync(args)
      const [expired, setExpired] = useState<string | null>(null)
      const clearSessionExpired = useCallback(() => setExpired(null), [])
      sync.expire = (service) => {
        args.markServiceDisconnected?.(service, 'Session expired')
        setExpired(service)
      }
      const startSync: typeof real.startSync = async (blocking, service, forceResync) => {
        if (forceResync) sync.asked.push(`deep-resync ${service}`)
        else await real.startSync(blocking, service)
      }
      const verifyAndFix: typeof real.verifyAndFix = async (service) => { sync.asked.push(`verify ${service}`) }
      return { ...real, startSync, verifyAndFix, sessionExpiredService: expired, clearSessionExpired }
    },
  }
})

const PREFS: Record<string, unknown> = {
  tos_accepted_at: '2024-01-01T00:00:00Z',
  language: 'en',
  'sakadesk-app-state': JSON.stringify({
    state: { selectedServices: [SVC], activeService: SVC, activeFeatures: { [SVC]: 'messages' } },
    version: 4,
  }),
}

const LOST = { authenticated: false, token_expired: true, session_expired: true }
const RENEWING = { authenticated: false, token_expired: true }
const signedIn = () => ({ authenticated: true, expires_at: Math.floor(Date.now() / 1000) + 3600 })

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => { resolve = r })
  return { promise, resolve }
}

/** The state the window shows for the group. */
function Probe() {
  const { isServiceConnected, isServiceDisconnected, isServiceRenewing } = useAuth()
  const state = isServiceConnected(SVC) ? 'connected' : isServiceRenewing(SVC) ? 'renewing' : isServiceDisconnected(SVC) ? 'lost' : 'none'
  return <output data-testid="login-state">{state}</output>
}

let statusGate: ReturnType<typeof deferred>
let prefsGate: ReturnType<typeof deferred>
let statusAnswered: number
let status: Record<string, unknown>

beforeEach(async () => {
  await i18n.changeLanguage('en')
  statusGate = deferred()
  prefsGate = deferred()
  statusAnswered = 0
  status = LOST
  sync.asked = []
  // The cache outlives a test (one module for the file), so each start reads the same saved values.
  vi.spyOn(persisted, 'getPref').mockImplementation(<T,>(key: string, fallback: T): T =>
    (key in PREFS ? (PREFS[key] as T) : fallback))
  useAppStore.setState({ selectedServices: [], activeService: null, activeFeatures: {} })
  server.use(
    http.get('*/api/auth/status', async () => {
      await statusGate.promise
      statusAnswered += 1
      return HttpResponse.json({ services: { [SVC]: status } })
    }),
    http.get('*/api/app-state/prefs', async () => {
      await prefsGate.promise
      return HttpResponse.json(PREFS)
    }),
    http.post('*/api/auth/login', () => HttpResponse.json({ status: 'ok' })),
  )
})

const start = () => render(<AuthProvider><App /><Probe /></AuthProvider>)
const prompt = () => screen.findByRole('dialog', { name: i18n.t('login.sessionExpired') })
const press = async (dialog: HTMLElement, key: string) =>
  userEvent.click(within(dialog).getByRole('button', { name: i18n.t(key) }))
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 100)) })
const noDialog = async () => {
  await settle()
  expect(screen.queryByRole('dialog')).toBeNull()
}

/** The backend's status changes and the window reads it again (it becomes visible). */
async function statusBecomes(next: Record<string, unknown>, shown: string) {
  status = next
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  await waitFor(() => expect(screen.getByTestId('login-state')).toHaveTextContent(shown))
}

/** A lost login, and its dialog opened by the desktop "log in again" toast. */
async function startLost() {
  start()
  prefsGate.resolve()
  statusGate.resolve()
  await screen.findByTestId('layout-stub')
  await waitFor(() => expect(screen.getByTestId('login-state')).toHaveTextContent('lost'))
  act(() => { window.__sakadeskOpenLogin!(SVC) })
  return prompt()
}

// Messages on disk stay readable without a login, whichever start-up step ends last.
describe('a lost login at start does not cover Messages with a dialog', () => {
  it('when the sign-in status ends last', async () => {
    start()
    prefsGate.resolve()
    await waitFor(() => expect(useAppStore.getState().activeService).toBe(SVC))
    statusGate.resolve()
    expect(await screen.findByTestId('layout-stub')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('login-state')).toHaveTextContent('lost'))
    await noDialog()
  })

  it('when the saved choices end last', async () => {
    start()
    statusGate.resolve()
    await waitFor(() => expect(statusAnswered).toBe(1))
    prefsGate.resolve()
    expect(await screen.findByTestId('layout-stub')).toBeInTheDocument()
    expect(screen.getByTestId('login-state')).toHaveTextContent('lost')
    await noDialog()
  })
})

describe('one prompt per lost login', () => {
  it('stays closed once closed, also when the group renews for a while and is lost again', async () => {
    await press(await startLost(), 'common.cancel')
    await noDialog()
    await statusBecomes(RENEWING, 'renewing')
    await statusBecomes(LOST, 'lost')
    await noDialog()
  })

  it('stays closed after leaving the view and coming back', async () => {
    await press(await startLost(), 'common.cancel')
    await noDialog()
    act(() => { useAppStore.getState().setActiveFeature(SVC, 'blogs') })
    await noDialog()
    act(() => { useAppStore.getState().setActiveFeature(SVC, 'messages') })
    await noDialog()
  })

  it('a sync that finds the same lost login while the dialog is open adds no second dialog', async () => {
    await startLost()
    act(() => { sync.expire(SVC) })
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    await press(await prompt(), 'common.cancel')
    await noDialog()
  })

  it('a running sync that reports the lost login after the dialog was closed does not ask again', async () => {
    await press(await startLost(), 'common.cancel')
    await noDialog()
    act(() => { sync.expire(SVC) })
    await noDialog()
  })

  it('no dialog is left after a successful sign-in, although both the status and a sync asked', async () => {
    await startLost()
    act(() => { sync.expire(SVC) })
    status = signedIn()
    await press(await prompt(), 'common.login')
    await waitFor(() => expect(screen.getByTestId('login-state')).toHaveTextContent('connected'), { timeout: 5000 })
    await noDialog()
  }, 15_000)

  it('closes by itself when the backend recovers the login, and asks again when it is lost anew', async () => {
    await startLost()
    await statusBecomes(signedIn(), 'connected')
    await noDialog()
    act(() => { sync.expire(SVC) })
    expect(await prompt()).toBeInTheDocument()
  })

  // Closing the dialog is not final: a sync the user starts themselves may ask to sign in again.
  it.each([
    ['Verify', 'stub-verify', `verify ${SVC}`],
    ['Deep re-sync', 'stub-deep-resync', `deep-resync ${SVC}`],
  ])('asks again after it was closed when %s finds the login lost', async (_name, button, asked) => {
    await press(await startLost(), 'common.cancel')
    await noDialog()
    await userEvent.click(screen.getByRole('button', { name: 'stub-settings' }))
    await userEvent.click(await screen.findByRole('button', { name: button }))
    expect(sync.asked).toEqual([asked])
    await noDialog()
    act(() => { sync.expire(SVC) })
    expect(await prompt()).toBeInTheDocument()
  })

  // Closing the dialog counts for that lost login only: once the login works again, the next loss asks anew.
  it('asks again after it was closed when the login works again and is then lost anew', async () => {
    await press(await startLost(), 'common.cancel')
    await noDialog()
    await statusBecomes(signedIn(), 'connected')
    await noDialog()
    act(() => { sync.expire(SVC) })
    expect(await prompt()).toBeInTheDocument()
  })
})
