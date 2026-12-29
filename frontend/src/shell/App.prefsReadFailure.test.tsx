import { describe, it, expect } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { server } from '../__tests__/mocks/server'
import App from './App'
import { AuthProvider } from './context/AuthContext'
import { useAppStore } from '../store/appStore'

const FAVORITES = { hinatazaka46: ['架空 花🌸', '架空 海'] }
const SAVED = {
  tos_accepted_at: '2024-01-01T00:00:00Z',
  language: 'en',
  'sakadesk-app-state': JSON.stringify({
    state: { selectedServices: ['hinatazaka46'], activeService: 'hinatazaka46', favorites: FAVORITES },
    version: 4,
  }),
}

// The preferences bundle is replaced whole by each write, so a start whose read failed must
// write nothing: the store holds defaults, not the user's choices. One test per file: the
// persistence modules keep their state for the page's life.
describe('App start with a failed preferences read', () => {
  it('writes nothing while the read fails, then loads the saved choices', async () => {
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
    expect(useAppStore.getState().favorites).toEqual(FAVORITES)
    expect(useAppStore.getState().selectedServices).toEqual(['hinatazaka46'])
    expect(useAppStore.getState().activeService).toBe('hinatazaka46')
  }, 20_000)
})
