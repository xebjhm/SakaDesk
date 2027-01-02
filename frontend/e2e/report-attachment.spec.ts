// frontend/e2e/report-attachment.spec.ts
import { test, expect } from '@playwright/test'
import { pinEntry } from './fixtures/entry'
import { TZ } from './fixtures/bigRoom'

// "Report a problem or idea" with the diagnostics, from the rail menu to the report shown before
// anything is done with it. The app itself runs on mocked APIs (fixtures/entry.ts), but
// POST /api/report/preview is NOT mocked: the backend builds and scrubs the diagnostics, from its
// own data dir (CI makes a throwaway one). No report receiver exists, so there is nothing to send.

const H = 'hinatazaka46'

test.use({ timezoneId: TZ, viewport: { width: 1280, height: 800 } })

test('a problem report shows the diagnostics before anything is done with it, and can go without them', async ({ page }) => {
  await pinEntry(page, { tosAccepted: true, tourSeen: true, configured: true, services: [H], authed: [H] })
  await page.goto('/')
  await expect(page.locator('nav[aria-label="Groups"]')).toBeVisible({ timeout: 15000 })

  await page.getByTitle('Settings', { exact: true }).click()
  await page.getByText('Report a problem or idea', { exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'What would you like to tell us?', exact: true })
  const attach = dialog.getByRole('checkbox', { name: 'Attach diagnostics' })
  await expect(dialog.getByRole('radio', { name: 'A problem' })).toBeChecked()
  await expect(attach).toBeChecked()
  await dialog.getByRole('textbox', { name: 'What happened?' }).fill('The list stayed empty after a sync.')

  /** Goes to step two and returns what the backend said became of the diagnostics. */
  const next = async () => {
    const answered = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/report/preview')
    await dialog.getByRole('button', { name: 'Next', exact: true }).click()
    const res = await answered
    expect(res.status()).toBe(200)
    const body = (await res.json()) as { attachment: string }
    return body.attachment
  }

  // The count of older lines left out depends on what the server has logged: both sentences start alike.
  const attachedLine = dialog.getByText(/^Diagnostics are attached\./)
  const preview = dialog.getByTestId('report-preview')

  expect(
    await next(),
    'the backend could not attach the diagnostics (`unavailable`): see report_attachment_failed or ' +
      'the redaction lines in its log, and start it on a throwaway SAKADESK_DATA_DIR',
  ).toBe('attached')
  await expect(attachedLine).toBeVisible()
  await expect(preview).toContainText('This PC and sync')

  await dialog.getByRole('button', { name: 'Back', exact: true }).click()
  await attach.uncheck()
  expect(await next()).toBe('none')
  await expect(preview).toContainText('The list stayed empty after a sync.')
  await expect(preview).not.toContainText('This PC and sync')
  await expect(attachedLine).toHaveCount(0)
})
