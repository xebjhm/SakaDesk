import { describe, it, expect, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '../__tests__/mocks/server'
import App from './App'
import { AuthProvider } from './context/AuthContext'
import { useAppStore } from '../store/appStore'
import i18n from '../i18n'

vi.mock('../core/layout', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../core/layout')>()),
  Layout: () => <div data-testid="layout-stub" />,
}))

const BUNDLE = 'sakadesk-app-state'

// A first launch (nothing saved, not migrated) whose first reads fail: what the new user did
// meanwhile must survive the recovery. One test per file: the persistence modules keep their state.
describe('App: a new user whose first preferences reads failed', () => {
  it('does not ask for the terms again, and saves the groups picked meanwhile', async () => {
    let failing = true
    const saved: Record<string, unknown> = {}
    server.use(
      http.get('*/api/app-state/prefs', () =>
        failing ? new HttpResponse(null, { status: 500 }) : HttpResponse.json({ ...saved })),
      http.patch('*/api/app-state/prefs', async ({ request }) => {
        Object.assign(saved, await request.json())
        return HttpResponse.json({ ok: true })
      }),
      http.get('*/api/app-state/migrate', () => HttpResponse.json({ migrated: false })),
      http.post('*/api/app-state/migrate', () => HttpResponse.json({ ok: true })),
    )
    render(<AuthProvider><App /></AuthProvider>)

    await userEvent.click(await screen.findByRole('checkbox'))
    await userEvent.click(screen.getByRole('button', { name: i18n.t('tos.acceptAndContinue') }))
    act(() => {
      useAppStore.getState().setSelectedServices(['hinatazaka46'])
      useAppStore.getState().setActiveService('hinatazaka46')
    })
    expect(await screen.findByTestId('layout-stub')).toBeInTheDocument()
    expect(saved).toEqual({})

    failing = false
    await waitFor(() => expect(saved).toHaveProperty(BUNDLE), { timeout: 8000 })
    expect(JSON.parse(saved[BUNDLE] as string).state.selectedServices).toEqual(['hinatazaka46'])
    expect(saved).toHaveProperty('tos_accepted_at')
    expect(screen.getByTestId('layout-stub')).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).toBeNull()
  }, 20_000)
})
