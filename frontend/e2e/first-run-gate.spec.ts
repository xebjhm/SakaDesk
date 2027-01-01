// frontend/e2e/first-run-gate.spec.ts
import { test, expect, type Locator, type Page } from '@playwright/test'
import { pinEntry, failed, COMPLETE, MEDIA, RESUMING, RUNNING, type EntryOptions, type EntryState } from './fixtures/entry'
import { TZ } from './fixtures/bigRoom'

// The first-run gate: while a signed-in group's first sync is not complete, the app does not open.
// Each test is one way into or out of that state. Every sync, auth and quit call is mocked
// (fixtures/entry.ts); a test moves a sync on by changing `state.progress`.

const H = 'hinatazaka46'
const S = 'sakurazaka46'
const SLOW = { timeout: 15000 }

test.use({ timezoneId: TZ, viewport: { width: 1280, height: 800 } })

/** The group rail stands for the whole app. By CSS: a role query would miss one that is only hidden behind a dialog. */
const rail = (page: Page) => page.locator('nav[aria-label="Groups"]')
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true })
const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true })

/** Accepted terms, a configured app and one signed-in group whose first sync is not complete. */
const pinPending = (page: Page, opts: EntryOptions = {}) =>
  pinEntry(page, {
    tosAccepted: true, tourSeen: true, configured: true, services: [H], authed: [H], firstStatus: { [H]: 'pending' }, ...opts,
  })

/** No app behind the dialog, and no button that would leave it for the app. Call it once the dialog is there. */
async function expectNoWayPast(page: Page) {
  await expect(page.getByTestId('entry-backdrop')).toBeVisible()
  await expect(rail(page)).toHaveCount(0)
  for (const name of ['Done', 'Cancel']) await expect(button(page, name)).toHaveCount(0)
}

/** The sync dialog with the numbers of a running sync. */
async function expectHeld(page: Page) {
  await expect(dialog(page, 'Scanning Groups').getByText('5 / 20')).toBeVisible(SLOW)
  await expectNoWayPast(page)
}

async function expectOpen(page: Page) {
  await expect(rail(page)).toBeVisible(SLOW)
  await expect(page.getByRole('dialog')).toHaveCount(0)
}

const expectFeature = (page: Page, name: string) =>
  expect(button(page.getByRole('navigation', { name: 'Features' }), name)).toHaveAttribute('aria-current', 'page')

/** Opens the app on a first sync that runs. */
async function openRunning(page: Page, state: EntryState) {
  state.progress[H] = RUNNING
  await page.goto('/')
  await expectHeld(page)
  expect(state.startAll).toEqual([{ services: [H], blocking: true }])
}

/** Every request that the page has sent by now has reached its mock: requests are answered in order. */
const requestsSettled = (page: Page) => page.evaluate(async () => { await fetch('/api/auth/browser') })

/** Lets the run of a group end, and waits for the first-sync status that the app reads after it. */
async function endRun(page: Page, state: EntryState, service: string, end: Record<string, unknown>) {
  const reread = page.waitForRequest((req) => new URL(req.url()).pathname === '/api/sync/first-status', SLOW)
  state.progress[service] = end
  await (await reread).response()
}

const FAILED = "Sync didn't finish"

/** Lets the first sync that runs end with this error code. */
async function failRun(page: Page, state: EntryState, code: string) {
  await endRun(page, state, H, failed(code))
  const ended = dialog(page, FAILED)
  await expect(ended).toBeVisible(SLOW)
  await expectNoWayPast(page)
  return ended
}

/** Opens the app on a first sync and lets it end with this error code. */
async function openFailed(page: Page, state: EntryState, code: string) {
  await openRunning(page, state)
  return failRun(page, state, code)
}

/** From now on, each page remembers whether the app was ever there, however briefly. */
const watchRail = (page: Page) =>
  page.addInitScript(() => {
    const w = window as unknown as { __railSeen: boolean }
    w.__railSeen = false
    new MutationObserver(() => {
      if (document.querySelector('nav[aria-label="Groups"]')) w.__railSeen = true
    }).observe(document, { childList: true, subtree: true })
  })
const railSeen = (page: Page) => page.evaluate(() => (window as unknown as { __railSeen: boolean }).__railSeen)

test.describe('start-up', () => {
  test('a reload while the first sync runs shows the sync dialog again and starts nothing new', async ({ page }) => {
    await watchRail(page)
    const state = await pinPending(page)
    await openRunning(page, state)

    await page.reload()
    await expectHeld(page)
    // A start would be sent before the queue is read once more.
    await page.waitForResponse((res) => new URL(res.url()).pathname === '/api/sync/queue')
    await expectHeld(page)
    expect(state.startAll).toHaveLength(1)
    expect(state.starts).toEqual([])
    expect(await railSeen(page)).toBe(false)

    // The run it took over is followed to its end.
    state.progress[H] = COMPLETE
    await expectOpen(page)
    expect(await railSeen(page)).toBe(true)
    expect(state.startAll).toHaveLength(1)
  })

  test('opened again after a quit, with nothing running: a blocking sync starts by itself', async ({ page }) => {
    await watchRail(page)
    const state = await pinPending(page)
    await openRunning(page, state)

    await page.goto('about:blank')
    state.restartBackend()
    await page.goto('/')
    await expectHeld(page)
    expect(state.startAll).toEqual([{ services: [H], blocking: true }, { services: [H], blocking: true }])
    expect(state.starts).toEqual([])
    expect(await railSeen(page)).toBe(false)
  })

  test('an established install opens the app at once and syncs in the background', async ({ page }) => {
    const state = await pinPending(page, { firstStatus: { [H]: 'complete' } })
    state.progress[H] = RUNNING
    await page.goto('/')
    await expectOpen(page)
    await expect.poll(() => state.startAll).toEqual([{ services: [H], blocking: false }])
    // The progress of the running background sync has been read by now: it holds nothing.
    await page.waitForResponse((res) => new URL(res.url()).pathname === '/api/sync/progress')
    await expectOpen(page)
    await expect(page.getByTestId('entry-backdrop')).toHaveCount(0)
    expect(state.startAll).toHaveLength(1)
    expect(state.starts).toEqual([])
  })

  test('two groups, one signed in: only that one is synced, then the app opens on its Messages', async ({ page }) => {
    await watchRail(page)
    const state = await pinPending(page, { services: [H, S], feature: 'blogs' })
    await openRunning(page, state)
    expect(await railSeen(page)).toBe(false)

    state.progress[H] = COMPLETE
    await expectOpen(page)
    await expectFeature(page, 'Messages')
    expect(state.startAll).toEqual([{ services: [H], blocking: true }])
    expect(state.starts).toEqual([])
  })
})

test.describe('no group signed in', () => {
  const noMessagesOnDisk = (page: Page) =>
    page.route('**/api/content/groups*', (route) => route.fulfill({ json: { groups: [], last_sync: {} } }))

  /** In the login dialog of a group that was never signed in, opened from the app. */
  async function signIn(page: Page) {
    await button(dialog(page, 'Login Required'), 'Login').click()
  }

  /** A first launch up to the app, with the sign-in skipped and nothing on disk. */
  async function skipSignIn(page: Page) {
    const state = await pinEntry(page, { tosAccepted: true, tourSeen: true })
    await noMessagesOnDisk(page)
    state.progress[H] = RUNNING
    await page.goto('/')
    await page.getByRole('button', { name: /日向坂46/ }).click()
    await page.getByRole('button', { name: /^Get Started/ }).click()
    await button(dialog(page, 'Connect Your Account?'), 'Maybe Later').click()
    const setup = dialog(page, 'Welcome to SakaDesk')
    await button(setup, 'Browse').click()
    await expect(setup.getByLabel('Output Folder Path')).toHaveValue(state.pickedFolder)
    await button(setup, 'Start Using SakaDesk').click()
    await expectOpen(page)
    await expectFeature(page, 'Blogs')
    expect(state.startAll).toEqual([])
    return state
  }

  // PRODUCT-GAP: the Messages icon opens the login dialog, not the signed-out empty state that the
  // list has for this. This pins what the app does now; the owner has not decided about it.
  test('a skipped sign-in, then the Messages icon: its login leads to the sync dialog, then to Messages', async ({ page }) => {
    const state = await skipSignIn(page)
    await button(page.getByRole('navigation', { name: 'Features' }), 'Messages').click()
    await signIn(page)
    await expectHeld(page)
    expect(state.loginCalls).toEqual([H])
    expect(state.startAll).toEqual([{ services: [H], blocking: true }])

    state.progress[H] = COMPLETE
    await expectOpen(page)
    await expectFeature(page, 'Messages')
    expect(state.startAll).toHaveLength(1)
    expect(state.starts).toEqual([])
  })

  test('a skipped sign-in, then the menu of the group: its login leads to the sync dialog', async ({ page }) => {
    const state = await skipSignIn(page)
    await button(rail(page), '日向坂46').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Connect Account' }).click()
    await signIn(page)
    await expectHeld(page)
    expect(state.loginCalls).toEqual([H])
    expect(state.startAll).toEqual([{ services: [H], blocking: true }])
    expect(state.starts).toEqual([])
  })

  test('the empty Messages list offers the sign-in, which leads to the sync dialog', async ({ page }) => {
    const state = await pinPending(page, { authed: [] })
    await noMessagesOnDisk(page)
    state.progress[H] = RUNNING
    await page.goto('/')
    await expectOpen(page)
    const connect = button(page, 'Connect Account')
    await expect(connect).toBeVisible(SLOW)
    expect(state.startAll).toEqual([])

    await connect.click()
    await signIn(page)
    await expectHeld(page)
    expect(state.startAll).toEqual([{ services: [H], blocking: true }])
    expect(state.starts).toEqual([])
  })

  test('Chrome missing: the login says so, with a link, before Connect is pressed', async ({ page }) => {
    const state = await pinEntry(page, { tosAccepted: true, chrome: false })
    await page.goto('/')
    await page.getByRole('button', { name: /日向坂46/ }).click()
    await page.getByRole('button', { name: /^Get Started/ }).click()
    const login = dialog(page, 'Connect Your Account?')
    await expect(login.getByText("Signing in uses Google Chrome, which doesn't seem to be on this PC yet. Installing it first should help.")).toBeVisible()
    await expect(button(login, 'Get Google Chrome')).toBeVisible()
    // The check can be wrong, so it holds nothing back.
    await expect(button(login, 'Connect Account')).toBeEnabled()
    expect(state.loginCalls).toEqual([])
  })
})

test.describe('while it runs', () => {
  test('a resumed sync says what was saved last time', async ({ page }) => {
    const state = await pinPending(page)
    state.progress[H] = RESUMING
    await page.goto('/')
    const sync = dialog(page, 'Continuing from last time')
    await expect(sync.getByText('60 / 100')).toBeVisible(SLOW)
    await expect(sync.getByText('60 files from last time are already saved.')).toBeVisible()
    await expect(sync.getByTestId('sync-overall-step')).toHaveText('Step 1 of 3')
    await expectNoWayPast(page)
  })

  const IN_TRAY = 'You can close the window; SakaDesk carries on from the tray.'
  const KEEP_OPEN = 'It is best to leave the window open; minimizing it is fine.'
  for (const [closeToTray, shown, absent] of [[true, IN_TRAY, KEEP_OPEN], [false, KEEP_OPEN, IN_TRAY]] as const) {
    test(`the media phase says what closing the window does, close to tray ${closeToTray ? 'on' : 'off'}`, async ({ page }) => {
      const state = await pinPending(page)
      state.settings.close_to_tray = closeToTray
      state.progress[H] = MEDIA
      await page.goto('/')
      const sync = dialog(page, 'Downloading Media')
      await expect(sync.getByTestId('sync-media-warning')).toContainText(shown, SLOW)
      await expect(sync.getByText(absent)).toHaveCount(0)
      await expectNoWayPast(page)
    })
  }

  test('Sign out of this group, confirmed, stops the sync and opens the app', async ({ page }) => {
    const state = await pinPending(page)
    await openRunning(page, state)
    await button(dialog(page, 'Scanning Groups'), 'Sign out of this group').click()
    const question = dialog(page, 'Sign out of 日向坂46?')
    await expect(question).toBeVisible()
    expect(state.logouts).toEqual([])
    await button(question, 'Sign out of this group').click()
    await expectOpen(page)
    expect(state.logouts).toEqual([H])
    expect(state.sequence?.cancelled).toBe(true)
    expect(state.startAll).toHaveLength(1)
  })
})

test.describe('a first sync that fails', () => {
  test('network: nothing starts again by itself; Retry sends a new blocking start', async ({ page }) => {
    const state = await pinPending(page)
    const ended = await openFailed(page, state, 'network')
    await expect(ended.getByText('The connection was interrupted. Please check your internet and try again.')).toBeVisible()
    await requestsSettled(page)
    expect(state.startAll).toHaveLength(1)

    await button(ended, 'Retry').click()
    await expectHeld(page)
    expect(state.startAll).toEqual([{ services: [H], blocking: true }, { services: [H], blocking: true }])
    expect(state.starts).toEqual([])
    state.progress[H] = COMPLETE
    await expectOpen(page)
  })

  test('a run that leaves a room out ends with the group still locked: Retry, and no start by itself', async ({ page }) => {
    const state = await pinPending(page)
    state.staysPending.add(H)
    await openRunning(page, state)
    await endRun(page, state, H, COMPLETE)
    const ended = dialog(page, 'Synced, with some left for next time')
    await expect(button(ended, 'Retry')).toBeVisible(SLOW)
    await expectNoWayPast(page)
    await requestsSettled(page)
    expect(state.startAll).toHaveLength(1)

    state.staysPending.delete(H)
    await button(ended, 'Retry').click()
    await expectHeld(page)
    expect(state.startAll).toEqual([{ services: [H], blocking: true }, { services: [H], blocking: true }])
    state.progress[H] = COMPLETE
    await expectOpen(page)
    expect(state.starts).toEqual([])
  })

  test('a reload on the failure starts the sync once more; when that fails too, Retry is there again', async ({ page }) => {
    const state = await pinPending(page)
    await openFailed(page, state, 'network')
    await page.reload()
    await expectHeld(page)
    expect(state.startAll).toHaveLength(2)

    const again = await failRun(page, state, 'network')
    await expect(button(again, 'Retry')).toBeVisible()
    await requestsSettled(page)
    expect(state.startAll).toEqual([{ services: [H], blocking: true }, { services: [H], blocking: true }])
    expect(state.starts).toEqual([])
  })

  test('network: Report opens the report dialog, and closing it returns to the failure', async ({ page }) => {
    const state = await pinPending(page)
    const ended = await openFailed(page, state, 'network')
    await button(ended, 'Report a problem or idea').click()
    const report = dialog(page, 'What would you like to tell us?')
    await expect(report).toBeVisible()
    await expect(rail(page)).toHaveCount(0)
    await button(report, 'Close').click()
    await expect(report).toHaveCount(0)
    await expect(button(ended, 'Retry')).toBeVisible()
  })

  test('network: Sign out of this group, confirmed, opens the app', async ({ page }) => {
    const state = await pinPending(page)
    const ended = await openFailed(page, state, 'network')
    await button(ended, 'Sign out of this group').click()
    await button(dialog(page, 'Sign out of 日向坂46?'), 'Sign out of this group').click()
    await expectOpen(page)
    expect(state.logouts).toEqual([H])
    expect(state.startAll).toHaveLength(1)
  })

  test('network: Quit asks the app to quit, and says how to close it when that is not possible', async ({ page }) => {
    const state = await pinPending(page)
    const ended = await openFailed(page, state, 'network')
    const unavailable = ended.getByText('Please close SakaDesk from the tray icon.')
    state.quitStatus = 503
    await button(ended, 'Quit SakaDesk').click()
    await expect(unavailable).toBeVisible()
    expect(state.quits).toBe(1)

    state.quitStatus = 202
    const answered = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/app/quit')
    await button(ended, 'Quit SakaDesk').click()
    expect((await answered).status()).toBe(202)
    await requestsSettled(page)
    // Busy until the app closes: the answer was not taken for a failure.
    await expect(ended.getByTestId('sync-gate-quiet').locator('button[aria-busy="true"]')).toHaveCount(1)
    await expect(unavailable).toHaveCount(0)
    expect(state.quits).toBe(2)
    await expect(rail(page)).toHaveCount(0)
  })

  test('storage: names the full disk; the ways forward are there, Done and Cancel are not', async ({ page }) => {
    const state = await pinPending(page)
    const ended = await openFailed(page, state, 'storage')
    await expect(ended.getByText("Some files couldn't be saved because the disk is full. Please free some space, then try again.")).toBeVisible()
    for (const name of ['Retry', 'Report a problem or idea', 'Sign out of this group', 'Quit SakaDesk']) {
      await expect(button(ended, name)).toBeEnabled()
    }
  })

  test('the session expires: the login opens over the backdrop, and a new login starts the sync again', async ({ page }) => {
    const state = await pinPending(page)
    await openRunning(page, state)
    state.expired.add(H)
    state.progress[H] = failed('session_expired')
    const login = dialog(page, 'Session Expired')
    await expect(login).toBeVisible(SLOW)
    await expect(page.getByTestId('entry-backdrop')).toBeVisible()
    await expect(rail(page)).toHaveCount(0)
    expect(state.startAll).toHaveLength(1)

    await button(login, 'Login').click()
    await expectHeld(page)
    expect(state.loginCalls).toEqual([H])
    expect(state.startAll).toEqual([{ services: [H], blocking: true }, { services: [H], blocking: true }])
    expect(state.starts).toEqual([])
  })

  test('opened again with an expired session: Sign in again for that group, and its login starts the sync', async ({ page }) => {
    const state = await pinPending(page)
    state.progress[H] = RUNNING
    state.expired.add(H)
    await page.goto('/')
    const ended = dialog(page, FAILED)
    await expect(button(ended, 'Sign in again')).toBeVisible(SLOW)
    await expect(button(ended, 'Retry')).toHaveCount(0)
    await expectNoWayPast(page)
    await requestsSettled(page)
    expect(state.startAll).toEqual([])

    await button(ended, 'Sign in again').click()
    const login = dialog(page, 'Session Expired')
    await expect(login).toContainText('日向坂46')
    await button(login, 'Login').click()
    await expectHeld(page)
    expect(state.loginCalls).toEqual([H])
    expect(state.startAll).toEqual([{ services: [H], blocking: true }])
    expect(state.starts).toEqual([])
  })

  test('two groups still locked: Sign in again means the expired one, not the active one that waits for its token', async ({ page }) => {
    const state = await pinPending(page, { services: [H, S], authed: [H, S], firstStatus: { [H]: 'pending', [S]: 'pending' } })
    state.progress[S] = RUNNING
    state.renewing.add(H)
    state.expired.add(S)
    await page.goto('/')
    const ended = dialog(page, FAILED)
    await expect(button(ended, 'Sign in again')).toBeVisible(SLOW)
    await expectNoWayPast(page)
    expect(state.startAll).toEqual([])

    await button(ended, 'Sign in again').click()
    const login = dialog(page, 'Session Expired')
    await expect(login).toContainText('櫻坂46')
    await button(login, 'Login').click()
    await expectHeld(page)
    expect(state.loginCalls).toEqual([S])
    expect(state.startAll).toEqual([{ services: [S], blocking: true }])

    // That group is done, and the other one still holds the screen.
    await endRun(page, state, S, COMPLETE)
    await expect(dialog(page, 'Getting ready to sync…')).toBeVisible(SLOW)
    await expectNoWayPast(page)
    expect(state.startAll).toHaveLength(1)
  })

  test('one of two locked groups expires and the other completes: Sign in again means the expired one', async ({ page }) => {
    const state = await pinPending(page, { services: [H, S], authed: [H, S], firstStatus: { [H]: 'pending', [S]: 'pending' } })
    state.progress[H] = RUNNING
    state.progress[S] = RUNNING
    await page.goto('/')
    await expectHeld(page)
    // The backend's order, not the rail's.
    const chip = page.getByTestId('sync-service-chip')
    await expect(chip).toContainText('櫻坂46 (1/2)')
    state.expired.add(S)
    state.progress[S] = failed('session_expired')
    await expect(chip).toContainText('日向坂46 (2/2)', SLOW)
    state.progress[H] = COMPLETE

    const ended = dialog(page, FAILED)
    await expect(ended).toBeVisible(SLOW)
    await expectNoWayPast(page)
    await button(ended, 'Sign in again').click()
    const login = dialog(page, 'Session Expired')
    await expect(login).toContainText('櫻坂46')
    await button(login, 'Login').click()
    await expectHeld(page)
    expect(state.loginCalls).toEqual([S])
    expect(state.startAll).toHaveLength(2)
    expect(state.startAll[1]).toEqual({ services: [S], blocking: true })

    state.progress[S] = COMPLETE
    await expectOpen(page)
  })
})

test.describe('the save folder is missing', () => {
  const MISSING = "The save folder can't be found"

  test('Retry says when it is still missing, and opens the app once it is back', async ({ page }) => {
    const state = await pinPending(page, { firstStatus: { [H]: 'complete' }, folderMissing: true })
    await page.goto('/')
    const screen = dialog(page, MISSING)
    await expect(screen).toBeVisible(SLOW)
    await expectNoWayPast(page)
    for (const name of ['Retry', 'Choose another folder', 'Report a problem or idea', 'Quit SakaDesk']) {
      await expect(button(screen, name)).toBeEnabled()
    }
    await button(screen, 'Retry').click()
    await expect(screen.getByText("The folder doesn't seem to be available yet. Please try again in a moment.")).toBeVisible()
    await expect(rail(page)).toHaveCount(0)
    expect(state.startAll).toEqual([])

    state.folderMissing = false
    await button(screen, 'Retry').click()
    await expectOpen(page)
    await expect.poll(() => state.startAll).toEqual([{ services: [H], blocking: false }])
  })

  test('it goes while the first sync runs: the folder screen, and the sync starts again once it is back', async ({ page }) => {
    const state = await pinPending(page)
    await openRunning(page, state)
    state.folderMissing = true
    await endRun(page, state, H, failed('folder_missing'))
    const screen = dialog(page, MISSING)
    await expect(screen).toBeVisible(SLOW)
    await expect(page.getByRole('dialog')).toHaveCount(1)
    await expectNoWayPast(page)
    await requestsSettled(page)
    expect(state.startAll).toHaveLength(1)

    state.folderMissing = false
    await button(screen, 'Retry').click()
    await expectHeld(page)
    expect(state.startAll).toEqual([{ services: [H], blocking: true }, { services: [H], blocking: true }])
    expect(state.starts).toEqual([])
  })

  test('a start that is refused for it shows the folder screen, and the sync starts once it is back', async ({ page }) => {
    const state = await pinPending(page)
    const ended = await openFailed(page, state, 'network')
    await requestsSettled(page)
    state.folderMissing = true
    await button(ended, 'Retry').click()
    const screen = dialog(page, MISSING)
    await expect(screen).toBeVisible(SLOW)
    await expect(page.getByRole('dialog')).toHaveCount(1)
    await expectNoWayPast(page)
    await requestsSettled(page)
    // The refused one is the second; no other follows while the folder is missing.
    expect(state.startAll).toHaveLength(2)

    state.folderMissing = false
    await button(screen, 'Retry').click()
    await expectHeld(page)
    expect(state.startAll).toHaveLength(3)
    expect(state.startAll[2]).toEqual({ services: [H], blocking: true })
    expect(state.starts).toEqual([])
  })

  test('another, empty folder is saved and is a first sync', async ({ page }) => {
    const state = await pinPending(page, { firstStatus: { [H]: 'complete' }, folderMissing: true })
    state.progress[H] = RUNNING
    await page.goto('/')
    const screen = dialog(page, MISSING)
    await expect(screen).toBeVisible(SLOW)
    state.folderMissing = false
    state.firstStatus[H] = 'pending'
    await button(screen, 'Choose another folder').click()
    await expectHeld(page)
    expect(state.settingsSaves).toContainEqual({ output_dir: state.pickedFolder })
    expect(state.startAll).toEqual([{ services: [H], blocking: true }])
  })
})

test.describe('a small, scaled window', () => {
  // A 1366 x 768 display at 150 % scaling: 911 x 512 CSS pixels, each 1.5 device pixels wide.
  const SIZE = { width: 911, height: 512 }
  test.use({ viewport: SIZE, deviceScaleFactor: 1.5 })

  /**
   * What keeps the user from pressing this element of a dialog; null when nothing does. It scrolls
   * only what a user can scroll: the nearest box around it with `overflow-y: auto` or `scroll`.
   * Playwright's own scrolling would also move a box that merely clips (`overflow: hidden`).
   */
  const obstacle = (action: Locator) => action.evaluate((el) => {
    const frame = el.closest('[role="dialog"]')!
    let scroller = el.parentElement
    while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) {
      scroller = scroller === frame ? null : scroller.parentElement
    }
    if (scroller) {
      const [inner, outer] = [el.getBoundingClientRect(), scroller.getBoundingClientRect()]
      scroller.scrollTop += (inner.top + inner.bottom - outer.top - outer.bottom) / 2
    }
    const at = el.getBoundingClientRect()
    // Half a pixel for rounding at 1.5 device pixels.
    const inside = (box: DOMRect) =>
      at.top >= box.top - 0.5 && at.left >= box.left - 0.5 && at.bottom <= box.bottom + 0.5 && at.right <= box.right + 0.5
    if (!inside(frame.getBoundingClientRect())) return 'cut off by the dialog'
    if (scroller && !inside(scroller.getBoundingClientRect())) return 'cut off by the scrolling part'
    const hit = document.elementFromPoint((at.left + at.right) / 2, (at.top + at.bottom) / 2)
    return el.contains(hit) ? null : 'covered by something else'
  })

  /** The dialog fits the window and cuts nothing off, and the user can get to each of these. */
  async function expectReachable(page: Page, box: Locator, parts: Record<string, Locator>) {
    await expect(rail(page)).toHaveCount(0)
    // Polled: the dialog opens with a short animation.
    await expect.poll(async () => {
      const at = await box.boundingBox()
      return !!at && at.x >= -0.5 && at.y >= -0.5 && at.x + at.width <= SIZE.width + 0.5 && at.y + at.height <= SIZE.height + 0.5
    }, { message: 'the dialog fits the window' }).toBe(true)
    // The dialog itself clips what does not fit. A pixel for rounding.
    await expect.poll(() => box.evaluate((el) => el.scrollHeight - el.clientHeight), { message: 'height that the dialog cuts off' }).toBeLessThanOrEqual(1)
    for (const [name, part] of Object.entries(parts)) {
      await expect.poll(() => obstacle(part), { message: `what keeps the user from "${name}"` }).toBeNull()
    }
  }
  const buttons = (scope: Locator, names: string[]) => Object.fromEntries(names.map((name) => [name, button(scope, name)]))

  test('the running and the failed first sync', async ({ page }) => {
    const state = await pinPending(page)
    state.progress[H] = MEDIA
    await page.goto('/')
    const running = dialog(page, 'Downloading Media')
    await expect(running.getByText('100 / 500')).toBeVisible(SLOW)
    const always = ['Report a problem or idea', 'Sign out of this group', 'Quit SakaDesk']
    await expectReachable(page, running, { 'the step line': running.getByTestId('sync-overall-step'), ...buttons(running, always) })

    const ended = await failRun(page, state, 'storage')
    await expectReachable(page, ended, buttons(ended, ['Retry', ...always]))
  })

  test('the missing save folder', async ({ page }) => {
    await pinPending(page, { firstStatus: { [H]: 'complete' }, folderMissing: true })
    await page.goto('/')
    const screen = dialog(page, "The save folder can't be found")
    await expect(screen).toBeVisible(SLOW)
    await expectReachable(page, screen, buttons(screen, ['Retry', 'Choose another folder', 'Report a problem or idea', 'Quit SakaDesk']))
  })

  test('the folder setup with what to know before the start', async ({ page }) => {
    await pinEntry(page, { tosAccepted: true, tourSeen: true, services: [H], authed: [H] })
    await page.goto('/')
    const setup = dialog(page, 'Welcome to SakaDesk')
    await expect(setup).toBeVisible(SLOW)
    await button(setup, 'Browse').click()
    await expect(setup.getByRole('heading', { name: 'Before you start' })).toBeVisible()
    const space = setup.getByText('Free on this drive: 50.0 GB')
    await expect(space).toBeVisible()
    await expectReachable(page, setup, {
      ...buttons(setup, ['Browse', 'Start Using SakaDesk']), 'the free space': space, 'the blog backup': setup.getByRole('checkbox'),
    })
  })
})
