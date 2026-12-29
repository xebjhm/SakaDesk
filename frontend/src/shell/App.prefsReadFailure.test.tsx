import { describe, it, expect } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { server } from '../__tests__/mocks/server'
import App from './App'
import { AuthProvider } from './context/AuthContext'
import { useAppStore } from '../store/appStore'

const FAVORITES = { hinatazaka46: ['架空 花🌸', '架空 海'] }
/** The saved favourites, then the one clicked while the read failed. */
const KEPT_FAVORITES = { hinatazaka46: [...FAVORITES.hinatazaka46, '架空 空'] }
const SAVED = {
  tos_accepted_at: '2024-01-01T00:00:00Z',
  language: 'en',
  'sakadesk-app-state': JSON.stringify({
    state: { selectedServices: ['hinatazaka46'], activeService: 'hinatazaka46', favorites: FAVORITES },
    version: 4,
  }),
}

/** The favourites inside a prefs write; undefined when the write does not hold the bundle. */
const favoritesOf = (write: unknown): unknown => {
  const bundle = (write as Record<string, unknown>)['sakadesk-app-state']
  return typeof bundle === 'string' ? JSON.parse(bundle).state.favorites : undefined
}

// The preferences bundle is replaced whole by each write, so a start whose read failed must
// write nothing: the store holds defaults, not the user's choices. A favourite clicked meanwhile
// is added to the saved ones once the read succeeds. One test per file: the persistence modules
// keep their state for the page's life.
describe('App start with a failed preferences read', () => {
  it('writes nothing while the read fails, then loads the saved choices and keeps a favourite clicked meanwhile', async () => {
    let failing = true
    let reads = 0
    const prefsWrites: unknown[] = []
    const settingsWrites: unknown[] = []
    server.use(
      http.get('*/api/app-state/prefs', () => {
        reads += 1
        return failing ? new HttpResponse(null, { status: 500 }) : HttpResponse.json(SAVED)
      }),
      http.patch('*/api/app-state/prefs', async ({ request }) => {
        prefsWrites.push(await request.json())
        return HttpResponse.json({ ok: true })
      }),
      http.post('*/api/settings', async ({ request }) => {
        settingsWrites.push(await request.json())
        return HttpResponse.json({})
      }),
    )
    render(<AuthProvider><App /></AuthProvider>)

    // Today's appearance after a failed read: the terms dialog.
    await screen.findByText(/tos\.acceptAndContinue|Accept and Continue/i)
    // What the sign-in status, the end of the start-up sync and a click do to the store.
    useAppStore.getState().setActiveService('sakurazaka46')
    useAppStore.getState().removeInitialSyncService('hinatazaka46')
    useAppStore.getState().toggleFavorite('hinatazaka46', '架空 空')
    // Retries at 0.5 s and 1.5 s: longer than the 0.3 s and 1 s write debounces.
    await waitFor(() => expect(reads).toBeGreaterThanOrEqual(3), { timeout: 5000 })
    expect(prefsWrites).toEqual([])
    expect(settingsWrites).toEqual([])

    failing = false
    await waitFor(() => expect(screen.getByText('Test Member')).toBeInTheDocument(), { timeout: 6000 })
    expect(screen.queryByText(/tos\.acceptAndContinue|Accept and Continue/i)).not.toBeInTheDocument()
    expect(useAppStore.getState().favorites).toEqual(KEPT_FAVORITES)
    expect(useAppStore.getState().selectedServices).toEqual(['hinatazaka46'])
    expect(useAppStore.getState().activeService).toBe('hinatazaka46')
    // The kept favourite goes to the backend with the bundle.
    await waitFor(() => expect(prefsWrites.map(favoritesOf)).toContainEqual(KEPT_FAVORITES), { timeout: 5000 })
  }, 20_000)
})
