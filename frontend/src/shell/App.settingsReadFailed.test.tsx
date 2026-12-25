import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '../__tests__/mocks/server'
import App from './App'
import { AuthProvider } from './context/AuthContext'
import { useAppStore } from '../store/appStore'
import { persisted } from '../core/persistence/persisted'
import i18n from '../i18n'

// The settings could not be read: the Settings dialog still opens, says so and reads them again.
describe('App settings that cannot be read', () => {
  beforeEach(() => {
    vi.spyOn(persisted, 'getPref').mockImplementation(<T,>(key: string, fallback: T): T => {
      if (key === 'tos_accepted_at') return '2024-01-01T00:00:00Z' as unknown as T
      if (key === 'language') return 'en' as unknown as T
      return fallback
    })
    useAppStore.setState({ selectedServices: ['hinatazaka46'], activeService: 'hinatazaka46' })
  })
  afterEach(() => { vi.restoreAllMocks() })

  it('opens Settings with the reason, and "try again" brings the settings', async () => {
    let fail = true
    server.use(http.get('/api/settings', () => (fail
      ? new HttpResponse(null, { status: 500 })
      : HttpResponse.json({ output_dir: 'D:/保存先🌸', is_configured: true }))))
    const user = userEvent.setup()
    render(<AuthProvider><App /></AuthProvider>)
    await user.click(await screen.findByRole('button', { name: i18n.t('common.settings') }))
    await user.click(await screen.findByRole('menuitem', { name: i18n.t('common.settings') }))
    const dialog = await screen.findByRole('dialog', { name: i18n.t('settings.title') })
    expect(await within(dialog).findByText(i18n.t('settings.readFailed'))).toBeInTheDocument()

    fail = false
    await user.click(within(dialog).getByRole('button', { name: i18n.t('loading.retry') }))
    expect(await screen.findByRole('switch', { name: i18n.t('settings.closeToTray') })).toBeInTheDocument()
    expect(screen.queryByText(i18n.t('settings.readFailed'))).toBeNull()
  })
})
