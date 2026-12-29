import { test, expect, type Page } from '@playwright/test'

// Pins how react-virtuoso's GroupedVirtuoso reports ranges and places rows under its
// sticky group header. The D2a chat timeline relies on these facts; a library upgrade
// that changes one fails here first. Probe list: 200 groups x 10 rows (60 px), headers
// 40 px, a 600 px viewport (src/features/messages/timeline/TimelineProbe.tsx).
//
// Facts 7-10: which rows it keeps mounted for `overscan`. The chat list sets it while a voice
// plays, so that the voice's row stays mounted behind the scroll (MessageList,
// src/features/messages/timeline/voiceReach.ts).

const ROW = 60
const HEADER = 40
const VIEW = 600
/** A group of the default list: its header and ten rows. */
const GROUP = HEADER + 10 * ROW
/** PLAYING_VOICE_REACH_PX (src/features/messages/timeline/voiceReach.ts), which `keepBehindScroll(true)` asks the list for. */
const REACH = 800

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

/** Give the list the chat list's `overscan` for a room with a playing voice (true) or 0 (false). */
function keepBehindScroll(page: Page, on: boolean) {
  return page.evaluate((value) => (window as unknown as { __probe: { keepBehindScroll: (on: boolean) => void } }).__probe.keepBehindScroll(value), on)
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
/** The group whose header is stuck on top. */
const stickyGroup = (s: Snapshot) => Number((s.header ?? '').slice('Group '.length))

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

  test('7: switching overscan between 0 and { main: 0, reverse: 800 } at rest mounts, unmounts and moves nothing', async ({ page }) => {
    test.setTimeout(60000)
    await open(page)
    // At rest at the top, after a scroll down, and after a scroll back up.
    for (const [stepPx, steps] of [[0, 0], [20, 75], [-20, 20]]) {
      const walked = await walk(page, stepPx, steps)
      const before = walked[walked.length - 1]
      await keepBehindScroll(page, true)
      expect((await walk(page, 0, 0))[0]).toEqual(before)
      await keepBehindScroll(page, false)
      expect((await walk(page, 0, 0))[0]).toEqual(before)
    }
  })

  test('8: with { main: 0, reverse: 800 } a scroll down keeps the rows of the sticky header\'s group up to 800 px above the view', async ({ page }) => {
    test.setTimeout(60000)
    await openTallGroups(page)
    await keepBehindScroll(page, true)
    const walked = await walk(page, 20, 100)
    const end = walked[walked.length - 1]
    expect(end.scrollTop).toBe(2000)
    expect(end.header).toBe('Group 0')
    for (const s of walked) {
      // The list picks its rows again within one row height of scrolling.
      expect(above(s)).toBeLessThan(REACH + ROW)
      // Nothing extra ahead of the scroll.
      expect(below(s)).toBeLessThanOrEqual(0)
    }
    expect(above(end)).toBeGreaterThan(600)
  })

  test('8, mirrored: a scroll up keeps the rows up to 800 px below the view, across groups', async ({ page }) => {
    test.setTimeout(60000)
    await open(page)
    await scrollTo(page, { index: 1005, align: 'start', behavior: 'auto' })
    await expect.poll(() => belowHeader(page, 'row-1005'), { timeout: 3000 }).toBe(0)
    await keepBehindScroll(page, true)
    const walked = await walk(page, -20, 110)
    const end = walked[walked.length - 1]
    expect(walked[0].scrollTop - end.scrollTop).toBe(2200)
    for (const s of walked) {
      // Scrolling up, the list picks its rows again once the first one starts below the sticky header.
      expect(below(s)).toBeLessThan(REACH + ROW + HEADER)
      expect(above(s)).toBeLessThanOrEqual(0)
    }
    expect(below(end)).toBeGreaterThan(600)
    // The view ends in the group after the sticky header's at the latest; the kept rows reach a later one.
    expect(Math.floor(end.rows[end.rows.length - 1].index / 10)).toBeGreaterThanOrEqual(stickyGroup(end) + 2)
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

  test('10: with { main: 0, reverse: 800 } too, no row of a group before the sticky header\'s is mounted', async ({ page }) => {
    test.setTimeout(60000)
    await open(page)
    await keepBehindScroll(page, true)
    const walked = await walk(page, 20, 110)
    expect(stickyGroup(walked[walked.length - 1])).toBe(3)
    // Above the view the rows are kept back to the first row of the sticky header's group, and no further.
    for (const s of walked) expect(s.rows[0].index).toBe(stickyGroup(s) * 10)
    // So never the 800 px asked for: a group's first row ends 100 px into its 640 px.
    const furthest = Math.max(...walked.map(above))
    expect(furthest).toBeGreaterThan(400)
    expect(furthest).toBeLessThan(GROUP - HEADER - ROW)
  })
})
