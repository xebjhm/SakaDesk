import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '../__tests__/mocks/server'
import App from './App'
import { AuthProvider } from './context/AuthContext'
import { useAppStore } from '../store/appStore'
import { persisted } from '../core/persistence/persisted'
import { resetUsageNotes, useUsageStore } from '../core/usage/usageStore'
import i18n from '../i18n'

const DUE = { available: true, on: false, invite: true, forget_waiting: false, unreadable: false }
const NOTE = { schema: 1, week: '2026-W53', id: null, version: '0.7.0', windows: '11', language: 'en', features: [], problems: [] }

describe('App usage invitation', () => {
  let accepted: string | null
  beforeEach(() => {
    accepted = '2024-01-01T00:00:00Z'
    vi.spyOn(persisted, 'getPref').mockImplementation(<T,>(key: string, fallback: T): T => {
      if (key === 'tos_accepted_at') return accepted as unknown as T
      if (key === 'language') return 'en' as unknown as T
      return fallback
    })
    useAppStore.setState({ selectedServices: ['hinatazaka46'], activeService: 'hinatazaka46' })
    server.use(
      http.get('/api/usage-notes/status', () => HttpResponse.json(DUE)),
      http.get('/api/usage-notes/preview', () => HttpResponse.json({ note: NOTE })),
      http.get('/api/usage-notes/sent', () => HttpResponse.json({ notes: [] })),
      http.post('/api/usage-notes/invite', () => HttpResponse.json({ ...DUE, invite: false })),
    )
  })
  afterEach(() => {
    act(() => resetUsageNotes())
    vi.restoreAllMocks()
  })

  it('"See what would be sent" opens Settings on the Privacy tab; the next opening starts on General', async () => {
    const user = userEvent.setup()
    render(<AuthProvider><App /></AuthProvider>)
    await user.click(await screen.findByRole('button', { name: i18n.t('usage.inviteSee') }))
    const dialog = await screen.findByRole('dialog', { name: i18n.t('settings.title') })
    expect(await within(dialog).findByRole('switch', { name: i18n.t('usage.label') })).not.toBeChecked()
    expect(await within(dialog).findByText('0.7.0')).toBeInTheDocument()

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByTestId('usage-invite')).toBeNull()
    // Its opener is gone: the focus is on the page, not lost.
    await waitFor(() => expect(document.getElementById('sd-main')).toHaveFocus())
    await user.click(screen.getByRole('button', { name: i18n.t('common.settings') }))
    await user.click(await screen.findByRole('menuitem', { name: i18n.t('common.settings') }))
    const again = await screen.findByRole('dialog', { name: i18n.t('settings.title') })
    expect(within(again).getByRole('button', { name: i18n.t('settings.tabGeneral') })).toHaveAttribute('aria-current', 'true')
  })

  it('does not show with the terms', async () => {
    accepted = null
    render(<AuthProvider><App /></AuthProvider>)
    await screen.findByRole('dialog')
    await waitFor(() => expect(useUsageStore.getState().status?.invite).toBe(true))
    // A hidden card has no role.
    expect(screen.queryByRole('region', { name: i18n.t('usage.inviteTitle') })).toBeNull()
  })

  it('without an address there is no card and no Privacy tab, and only the status is asked for', async () => {
    const asked = new Set<string>()
    server.use(http.all('/api/usage-notes/:route', ({ params }) => {
      asked.add(String(params.route))
      return HttpResponse.json({ ...DUE, available: false })
    }))
    const user = userEvent.setup()
    render(<AuthProvider><App /></AuthProvider>)
    await user.click(await screen.findByRole('button', { name: i18n.t('common.settings') }))
    await user.click(await screen.findByRole('menuitem', { name: i18n.t('common.settings') }))
    const dialog = await screen.findByRole('dialog', { name: i18n.t('settings.title') })
    await waitFor(() => expect(useUsageStore.getState().status?.available).toBe(false))
    expect(screen.queryByTestId('usage-invite')).toBeNull()
    expect(within(dialog).getByRole('button', { name: i18n.t('settings.tabGeneral') })).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: i18n.t('settings.tabPrivacy') })).toBeNull()
    expect([...asked]).toEqual(['status'])
  })
})
