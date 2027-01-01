import type { ReactElement } from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '../__tests__/mocks/server'
import App from './App'
import { AuthProvider, useAuth } from './context/AuthContext'
import { useAddedServices } from './hooks/useAddedServices'
import { useAppStore } from '../store/appStore'
import { persisted } from '../core/persistence/persisted'
import { getServiceDisplayName } from '../data/services'
import i18n from '../i18n'

const SVC = 'hinatazaka46'
const ADDED = 'sakurazaka46'
const BUNDLE = 'sakadesk-app-state'

// The main layout is not under test: a stub with the real group picker and the sync button's action.
vi.mock('../core/layout', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/layout')>()
  const { useState } = await import('react')
  const { useAppStore: store } = await import('../store/appStore')
  return {
    ...actual,
    Layout: ({ messagesContent }: { messagesContent: ReactElement<{ onSyncNow: () => void; signedIn?: boolean }> }) => {
      const [picking, setPicking] = useState(false)
      const selected = store((s) => s.selectedServices)
      return (
        <div data-testid="layout-stub" data-signed-in={String(messagesContent.props.signedIn)}>
          <button onClick={() => setPicking(true)}>stub-add</button>
          <button onClick={() => messagesContent.props.onSyncNow()}>stub-sync</button>
          {picking && <actual.AddServiceModal selectedServices={selected} onClose={() => setPicking(false)} />}
        </div>
      )
    },
  }
})

/** The state the window shows for the added group. */
function Probe() {
  const { isServiceConnected, isServiceDisconnected } = useAuth()
  const state = isServiceConnected(ADDED) ? 'connected' : isServiceDisconnected(ADDED) ? 'lost' : 'none'
  return <output data-testid="added-state">{state}</output>
}

const bundle = (selectedServices: string[], activeService = SVC) => JSON.stringify({
  state: { selectedServices, activeService, activeFeatures: { [activeService]: 'messages' } },
  version: 4,
})
const signedIn = () => ({ authenticated: true, expires_at: Math.floor(Date.now() / 1000) + 3600 })

/** The window's prefs cache; its delayed write queue never runs here. */
let cache: Record<string, unknown>
/**
 * The window keeps what the store writes only once the saved choices are applied. The store has the
 * same gate, but it stays open after the first test of the file (one module): a reset between tests
 * or an early sign-in status would then replace the saved bundle with an empty one.
 */
let keepsWrites: boolean
/** The backend: the bundle it has saved, the sign-ins it stores, and what it answers. */
let saved: string
let stored: Record<string, Record<string, unknown>>
let statusCalls: number
let statusFails: boolean
/** While set, the sign-in status waits for it before it answers. */
let statusHeld: Promise<void> | null
let refusedSaves: number
/** Every group a sync was asked for, alone or with others (a group that turns connected also starts by itself). */
let syncs: string[]

beforeEach(async () => {
  await i18n.changeLanguage('en')
  keepsWrites = false
  saved = bundle([SVC])
  cache = { tos_accepted_at: '2024-01-01T00:00:00Z', language: 'en', [BUNDLE]: saved }
  stored = { [SVC]: signedIn() }
  statusCalls = 0
  statusFails = false
  statusHeld = null
  refusedSaves = 0
  syncs = []
  vi.spyOn(persisted, 'getPref').mockImplementation(<T,>(key: string, fallback: T): T =>
    (key in cache ? (cache[key] as T) : fallback))
  vi.spyOn(persisted, 'setPref').mockImplementation((key, value) => { if (keepsWrites) cache[key] = value })
  useAppStore.setState({
    selectedServices: [], activeService: null, activeFeatures: {}, freshlyAddedService: null, initialSyncServices: {},
  })
  server.use(
    // Like the real one: a group outside the saved selection reads as not signed in (all count while none is selected).
    http.get('*/api/auth/status', async () => {
      statusCalls += 1
      if (statusHeld) await statusHeld
      if (statusFails) return new HttpResponse(null, { status: 503 })
      const { selectedServices } = (JSON.parse(saved) as { state: { selectedServices: string[] } }).state
      const services = Object.fromEntries([SVC, ADDED].map((s) =>
        [s, ((selectedServices.length === 0 || selectedServices.includes(s)) && stored[s]) || { authenticated: false }]))
      return HttpResponse.json({ services })
    }),
    http.get('*/api/app-state/prefs', () => HttpResponse.json(cache)),
    http.patch('*/api/app-state/prefs', async ({ request }) => {
      if (refusedSaves > 0) {
        refusedSaves -= 1
        return new HttpResponse(null, { status: 503 })
      }
      const patch = await request.json() as Record<string, unknown>
      if (typeof patch[BUNDLE] === 'string') saved = patch[BUNDLE]
      return HttpResponse.json({ ok: true })
    }),
    http.post('*/api/sync/start', ({ request }) => {
      syncs.push(new URL(request.url).searchParams.get('service') ?? '')
      return HttpResponse.json({ success: true })
    }),
    http.post('*/api/sync/start-all', async ({ request }) => {
      syncs.push(...(await request.json() as { services: string[] }).services)
      return HttpResponse.json({ sequence_id: 'seq1', results: {} })
    }),
    http.get('*/api/sync/queue', () => HttpResponse.json({ running: null, queued: [], sequence: null })),
  )
})

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 100)) })

/** The app is up and has read the first sign-in status. */
async function start() {
  render(<AuthProvider><App /><Probe /></AuthProvider>)
  await screen.findByTestId('layout-stub')
  keepsWrites = true
  await waitFor(() => expect(statusCalls).toBe(1))
  await settle()
}

async function addWithPicker() {
  await userEvent.click(screen.getByText('stub-add'))
  const picker = await screen.findByRole('dialog', { name: i18n.t('addService.title') })
  await userEvent.click(within(picker).getByRole('button', { name: new RegExp(getServiceDisplayName(ADDED)) }))
}

/** What opening a search result of a group that is not on the rail does to the selection. */
function addFromSearch() {
  act(() => {
    const { selectedServices, setSelectedServices, setActiveService } = useAppStore.getState()
    setSelectedServices([...selectedServices, ADDED])
    setActiveService(ADDED)
  })
}

const connectPrompt = () => screen.findByRole('dialog', { name: i18n.t('login.connectPromptTitle') }, { timeout: 5000 })
const reads = (state: string, timeout = 1000) =>
  waitFor(() => expect(screen.getByTestId('added-state')).toHaveTextContent(state), { timeout })

// The backend hides a group that is not on the rail, so its stored sign-in shows only once the
// selection is saved. A login would replace that sign-in (one session per account).
describe('a group added while the app runs', () => {
  it('whose sign-in is still stored reads connected and is not asked to sign in (picker)', async () => {
    stored[ADDED] = signedIn()
    await start()
    await reads('none')
    await addWithPicker()
    await reads('connected')
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(useAppStore.getState().freshlyAddedService).toBeNull()
  })

  it('whose sign-in is still stored reads connected (search result)', async () => {
    stored[ADDED] = signedIn()
    await start()
    addFromSearch()
    await reads('connected')
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('reads as unknown, not as signed out, until a status has told', async () => {
    await start()
    let release = () => {}
    statusHeld = new Promise<void>((resolve) => { release = resolve })
    addFromSearch()
    await waitFor(() => expect(statusCalls).toBe(2))
    expect(screen.getByTestId('layout-stub')).toHaveAttribute('data-signed-in', 'undefined')
    release()
    await waitFor(() => expect(screen.getByTestId('layout-stub')).toHaveAttribute('data-signed-in', 'false'))
  })

  it('stays unknown when that status cannot be read', async () => {
    await start()
    statusFails = true
    addFromSearch()
    await waitFor(() => expect(statusCalls).toBe(2))
    await settle()
    expect(screen.getByTestId('layout-stub')).toHaveAttribute('data-signed-in', 'undefined')
  })

  it('whose session is known to be lost reads as signed out, also while its selection is not saved', async () => {
    await start()
    refusedSaves = 99
    server.use(http.get('*/api/auth/status', () => HttpResponse.json({
      services: { [SVC]: signedIn(), [ADDED]: { authenticated: false, token_expired: true, session_expired: true } },
    })))
    addFromSearch()
    await waitFor(() => expect(screen.getByTestId('layout-stub')).toHaveAttribute('data-signed-in', 'false'), { timeout: 6000 })
  })

  it('whose token is being renewed is not asked to sign in', async () => {
    stored[ADDED] = { authenticated: false, token_expired: true }
    await start()
    await addWithPicker()
    await waitFor(() => expect(statusCalls).toBe(2))
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('without a sign-in is asked to connect, once', async () => {
    await start()
    await addWithPicker()
    const dialog = await connectPrompt()
    expect(statusCalls).toBe(2)
    await userEvent.click(within(dialog).getByRole('button', { name: i18n.t('login.maybeLater') }))
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(useAppStore.getState().freshlyAddedService).toBeNull()
  })

  it('waits for a refused save to go through before it reads the status', async () => {
    stored[ADDED] = signedIn()
    await start()
    refusedSaves = 1
    await addWithPicker()
    await reads('connected', 5000)
    expect(statusCalls).toBe(2)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('is not asked to sign in when the selection could not be saved', async () => {
    stored[ADDED] = signedIn()
    await start()
    refusedSaves = 99
    await addWithPicker()
    await waitFor(() => expect(statusCalls).toBe(2), { timeout: 6000 })
    await settle()
    await reads('none')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('while the saved choices are unread is checked once they are loaded', async () => {
    useAppStore.setState({ selectedServices: [SVC] })
    const checkAuth = vi.fn(async () => ({ [ADDED]: signedIn() }))
    const { result, rerender } = renderHook(
      ({ prefsLoaded }) => useAddedServices({ ready: true, prefsLoaded, checkAuth }),
      { initialProps: { prefsLoaded: false } },
    )
    act(() => { useAppStore.setState({ selectedServices: [SVC, ADDED], freshlyAddedService: ADDED }) })
    await settle()
    expect(checkAuth).not.toHaveBeenCalled()
    rerender({ prefsLoaded: true })
    await waitFor(() => expect(checkAuth).toHaveBeenCalledTimes(1))
    await settle()
    expect(result.current.connectPromptService).toBeNull()
  })

  it('is not asked to sign in while its state is unknown', async () => {
    await start()
    statusFails = true
    await addWithPicker()
    await waitFor(() => expect(statusCalls).toBe(2))
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('the first-launch login steps', () => {
  it('leave out a group that is already signed in', async () => {
    saved = bundle([])
    cache[BUNDLE] = saved
    render(<AuthProvider><App /><Probe /></AuthProvider>)
    const card = await screen.findByTestId(`landing-card-${SVC}`)
    await waitFor(() => expect(statusCalls).toBe(1))
    await settle()
    keepsWrites = true
    await userEvent.click(card)
    await userEvent.click(screen.getByTestId(`landing-card-${ADDED}`))
    await userEvent.click(screen.getByRole('button', { name: i18n.t('landing.getStartedWith', { count: 2 }) }))
    const dialog = await connectPrompt()
    expect(dialog).toHaveTextContent(getServiceDisplayName(ADDED))
    expect(dialog).not.toHaveTextContent(getServiceDisplayName(SVC))
    await userEvent.click(within(dialog).getByRole('button', { name: i18n.t('login.maybeLater') }))
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('"Sync now" on a group the window shows without a sign-in', () => {
  beforeEach(() => {
    saved = bundle([SVC, ADDED], ADDED)
    cache[BUNDLE] = saved
  })
  const press = () => userEvent.click(screen.getByText('stub-sync'))

  it('opens the sign-in dialog of a group that was never signed in, and says nothing expired', async () => {
    await start()
    await press()
    expect(await screen.findByRole('dialog', { name: i18n.t('login.loginRequired') })).toBeInTheDocument()
    expect(syncs).not.toContain(ADDED)
  })

  it('opens the "sign in again" dialog of a lost login', async () => {
    stored[ADDED] = { authenticated: false, token_expired: true, session_expired: true }
    await start()
    await reads('lost')
    await press()
    expect(await screen.findByRole('dialog', { name: i18n.t('login.sessionExpired') })).toBeInTheDocument()
    expect(syncs).not.toContain(ADDED)
  })

  it('syncs when the backend has a working sign-in after all', async () => {
    await start()
    stored[ADDED] = signedIn()
    await press()
    await waitFor(() => expect(syncs).toContain(ADDED))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('syncs when the state cannot be read', async () => {
    await start()
    statusFails = true
    await press()
    await waitFor(() => expect(syncs).toContain(ADDED))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
