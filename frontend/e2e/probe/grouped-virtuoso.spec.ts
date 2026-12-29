import { test, expect, type Page } from '@playwright/test'

// Pins how react-virtuoso's GroupedVirtuoso reports ranges and places rows under its
// sticky group header. The D2a chat timeline relies on these facts; a library upgrade
// that changes one fails here first. Probe list: 200 groups x 10 rows (60 px), headers
// 40 px, a 600 px viewport (src/features/messages/timeline/TimelineProbe.tsx).
//
// Facts 9-11: what the chat list's voice keeper relies on when the row of a playing voice is
// unmounted (MessageList, src/core/media/voiceKeeper.ts,
// src/features/messages/timeline/voiceReach.ts). Facts 7 and 8 are gone: they were about an
// `overscan` the list no longer sets.

// Fact 11 plays a sound without a click.
test.use({ launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] } })

const ROW = 60
const HEADER = 40
const VIEW = 600

interface Geometry { headerBottom: number | null; headerText: string | null; rowTop: number | null }

async function open(page: Page, initial?: number) {
  await page.goto(`/?view=timeline-probe${initial === undefined ? '' : `&initial=${initial}`}`)
  await expect(page.locator('[id^="row-"]').first()).toBeVisible({ timeout: 15000 })
}

function geometry(page: Page, rowId: string): Promise<Geometry> {
  return page.evaluate((id) => {
    const scroller = document.querySelector<HTMLElement>('[data-virtuoso-scroller]')!
    const header = scroller.querySelector<HTMLElement>('[data-testid="virtuoso-top-item-list"]')
    const row = document.getElementById(id)
    return {
      headerBottom: header ? header.getBoundingClientRect().bottom : null,
      headerText: header?.textContent ?? null,
      rowTop: row ? row.getBoundingClientRect().top : null,
    }
  }, rowId)
}

/** Distance of the row's top below the sticky header's bottom (null until both exist). */
async function belowHeader(page: Page, rowId: string): Promise<number | null> {
  const g = await geometry(page, rowId)
  return g.rowTop === null || g.headerBottom === null ? null : Math.round(g.rowTop - g.headerBottom)
}

function scrollTo(page: Page, location: Record<string, unknown>) {
  return page.evaluate((loc) => (window as unknown as { __probe: { scrollToIndex: (l: unknown) => void } }).__probe.scrollToIndex(loc), location)
}

function lastRange(page: Page): Promise<{ startIndex: number; endIndex: number }> {
  return page.evaluate(() => {
    const ranges = (window as unknown as { __probe: { ranges: { startIndex: number; endIndex: number }[] } }).__probe.ranges
    return ranges[ranges.length - 1]
  })
}

/** The list with 40 rows in each group: 2,400 px of rows under one header, three times the reach. */
async function openTallGroups(page: Page) {
  await page.goto('/?view=timeline-probe&perGroup=40')
  await expect(page.locator('[id^="row-"]').first()).toBeVisible({ timeout: 15000 })
}

interface Snapshot {
  scrollTop: number
  /** Text of the sticky group header. */
  header: string | null
  /** The mounted rows in list order; `top` and `bottom` are measured from the scroller's top edge. */
  rows: { index: number; top: number; bottom: number }[]
}

/**
 * Scroll by `stepPx`, `steps` times, and return the list before the first step and after each
 * one. Each snapshot is taken once the mounted rows and the header stayed the same for two
 * animation frames.
 */
function walk(page: Page, stepPx: number, steps: number): Promise<Snapshot[]> {
  return page.evaluate(async ([px, count]) => {
    const scroller = document.querySelector<HTMLElement>('[data-virtuoso-scroller]')!
    const rowsOf = () => Array.from(scroller.querySelectorAll<HTMLElement>('[id^="row-"]'))
    const headerOf = () => scroller.querySelector<HTMLElement>('[data-testid="virtuoso-top-item-list"]')?.textContent ?? null
    const frames = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    const settled = async () => {
      let before = ''
      for (let i = 0; i < 30; i += 1) {
        await frames()
        const now = `${headerOf()}|${rowsOf().map((el) => el.id).join(',')}`
        if (now === before) return
        before = now
      }
    }
    const snapshot = () => {
      const box = scroller.getBoundingClientRect()
      const rows = rowsOf().map((el) => {
        const rect = el.getBoundingClientRect()
        return { index: Number(el.id.slice('row-'.length)), top: rect.top - box.top, bottom: rect.bottom - box.top }
      })
      rows.sort((a, b) => a.index - b.index)
      return { scrollTop: scroller.scrollTop, header: headerOf(), rows }
    }
    await settled()
    const out = [snapshot()]
    for (let i = 0; i < count; i += 1) {
      scroller.scrollTop += px
      await settled()
      out.push(snapshot())
    }
    return out
  }, [stepPx, steps] as const)
}

/** How far the mounted row furthest above the view ends above the scroller's top edge (0 or less: no row is wholly above it). */
const above = (s: Snapshot) => Math.max(...s.rows.map((row) => -row.bottom))
/** How far the mounted row furthest below the view starts below the scroller's bottom edge (0 or less: no row is wholly below it). */
const below = (s: Snapshot) => Math.max(...s.rows.map((row) => row.top - VIEW))

test.describe('GroupedVirtuoso 4.18 semantics', () => {
  test('1: the sticky group header lives inside the scroller', async ({ page }) => {
    await open(page)
    const g = await geometry(page, 'row-0')
    expect(g.headerBottom).not.toBeNull()
    expect(g.headerText).toBe('Group 0')
  })

  test('2+3: scrollToIndex uses item indices, lands below the header; ranges are item indices', async ({ page }) => {
    await open(page)
    await scrollTo(page, { index: 1005, align: 'start', behavior: 'auto' })
    await expect.poll(() => belowHeader(page, 'row-1005'), { timeout: 3000 }).toBe(0)
    expect((await geometry(page, 'row-1005')).headerText).toBe('Group 100')
    await expect.poll(async () => (await lastRange(page)).startIndex, { timeout: 3000 }).toBeGreaterThanOrEqual(1004)
    const range = await lastRange(page)
    expect(range.startIndex).toBeLessThanOrEqual(1005)
    expect(range.endIndex).toBeGreaterThan(1005)
    expect(range.endIndex).toBeLessThan(2000)
  })

  test('4: scrollToIndex({groupIndex}) lands the group\'s first row below its own header', async ({ page }) => {
    await open(page)
    await scrollTo(page, { groupIndex: 50, align: 'start', behavior: 'auto' })
    await expect.poll(() => belowHeader(page, 'row-500'), { timeout: 3000 }).toBe(0)
    expect((await geometry(page, 'row-500')).headerText).toBe('Group 50')
  })

  test('5: a numeric initialTopMostItemIndex is an item index', async ({ page }) => {
    await open(page, 1005)
    await expect.poll(() => belowHeader(page, 'row-1005'), { timeout: 3000 }).toBe(0)
  })

  test('6: offset shifts the landing by -offset px', async ({ page }) => {
    await open(page)
    await scrollTo(page, { index: 1005, align: 'start', behavior: 'auto', offset: -300 })
    await expect.poll(() => belowHeader(page, 'row-1005'), { timeout: 3000 }).toBe(300)
  })

  test('9: with overscan 0 the same scrolls leave no mounted row further outside the view than a row and a header', async ({ page }) => {
    test.setTimeout(60000)
    await openTallGroups(page)
    for (const s of await walk(page, 20, 100)) expect(Math.max(above(s), below(s))).toBeLessThan(ROW + HEADER)

    await open(page)
    await scrollTo(page, { index: 1005, align: 'start', behavior: 'auto' })
    await expect.poll(() => belowHeader(page, 'row-1005'), { timeout: 3000 }).toBe(0)
    for (const s of await walk(page, -20, 110)) expect(Math.max(above(s), below(s))).toBeLessThan(ROW + HEADER)
  })

  test('10: getState gives the sizes of rows and headers together, and places unmounted rows of other groups too', async ({ page }) => {
    test.setTimeout(60000)
    await open(page)
    const distance = (index: number) => page.evaluate((i) => (window as unknown as { __probe: { distance: (i: number) => number | null } }).__probe.distance(i), index)
    // Down over more than three groups: every row on the way gets measured.
    const down = await walk(page, 200, 10)
    const end = down[down.length - 1]
    expect(end.scrollTop).toBe(2000)
    for (const row of end.rows) expect(await distance(row.index)).toBe(Math.max(-row.bottom, row.top - VIEW))
    // Row 0 (first of group 0) ends at 100 px, row 15 (group 1) at 1040 px; neither is mounted.
    expect(end.rows[0].index).toBeGreaterThan(15)
    expect(await distance(0)).toBe(1900)
    expect(await distance(15)).toBe(2000 - (2 * HEADER + 16 * ROW))

    // Back at the top, row 25 (group 2) is below the view.
    const up = await walk(page, -200, 10)
    expect(up[up.length - 1].scrollTop).toBe(0)
    expect(await distance(25)).toBe(3 * HEADER + 25 * ROW - VIEW)
  })

  test('11: a sounding <audio> with a volume graph plays on when it is moved inside the document, and is paused when left outside it', async ({ page }) => {
    test.setTimeout(60000)
    // An empty page of this origin, without the app.
    await page.route('**/voice-move', (route) => route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><div id="list"><div id="row"><audio id="voice" preload="auto"></audio></div></div><div id="holder" hidden></div>',
    }))
    await page.goto('/voice-move')
    await page.evaluate(async () => {
      // A 60 s tone, 8 kHz mono 16 bit.
      const rate = 8000, count = rate * 60
      const view = new DataView(new ArrayBuffer(44 + count * 2))
      const text = (at: number, s: string) => { for (let i = 0; i < s.length; i += 1) view.setUint8(at + i, s.charCodeAt(i)) }
      text(0, 'RIFF'); view.setUint32(4, 36 + count * 2, true); text(8, 'WAVEfmt '); view.setUint32(16, 16, true)
      view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true)
      view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, 'data'); view.setUint32(40, count * 2, true)
      for (let i = 0; i < count; i += 1) view.setInt16(44 + i * 2, Math.sin((i * 2 * Math.PI * 440) / rate) * 12000, true)
      const audio = document.getElementById('voice') as HTMLAudioElement
      const pauses: string[] = []
      audio.addEventListener('pause', () => pauses.push('pause'))
      audio.src = URL.createObjectURL(new Blob([view.buffer], { type: 'audio/wav' }))
      const context = new AudioContext()
      const gain = context.createGain()
      gain.gain.value = 2
      const analyser = context.createAnalyser()
      context.createMediaElementSource(audio).connect(gain)
      gain.connect(analyser)
      analyser.connect(context.destination)
      ;(window as unknown as { __voice: unknown }).__voice = { audio, analyser, pauses }
      await context.resume()
      await audio.play()
    })
    const read = () => page.evaluate(() => {
      const { audio, analyser, pauses } = (window as unknown as { __voice: { audio: HTMLAudioElement; analyser: AnalyserNode; pauses: string[] } }).__voice
      const samples = new Float32Array(analyser.fftSize)
      analyser.getFloatTimeDomainData(samples)
      return { paused: audio.paused, time: audio.currentTime, rate: audio.playbackRate, level: Math.max(...samples.map(Math.abs)), pauses: pauses.length }
    })
    /** It advances by half a second from here on, with a signal behind the gain, and was never paused. */
    const expectSounding = async () => {
      const from = (await read()).time
      await expect.poll(async () => (await read()).time - from, { timeout: 15000 }).toBeGreaterThan(0.5)
      await expect.poll(async () => (await read()).level, { timeout: 5000 }).toBeGreaterThan(0.3)
      expect(await read()).toMatchObject({ paused: false, pauses: 0 })
    }
    // A cold audio path may take a while to start: nothing is moved before the voice really advances.
    await expectSounding()

    await page.evaluate(() => {
      const { audio } = (window as unknown as { __voice: { audio: HTMLAudioElement } }).__voice
      audio.playbackRate = 1.5
      document.getElementById('holder')!.appendChild(audio)
      document.getElementById('row')!.remove()
    })
    await expectSounding()

    await page.evaluate(() => {
      const { audio } = (window as unknown as { __voice: { audio: HTMLAudioElement } }).__voice
      const row = document.createElement('div')
      row.innerHTML = '<audio></audio>'
      document.getElementById('list')!.appendChild(row)
      row.firstElementChild!.after(audio)
    })
    await expectSounding()
    expect((await read()).rate).toBe(1.5)

    // Left out of the document it is paused: the move must be one step.
    await page.evaluate(() => { (window as unknown as { __voice: { audio: HTMLAudioElement } }).__voice.audio.remove() })
    await expect.poll(async () => (await read()).paused, { timeout: 5000 }).toBe(true)
  })
})
