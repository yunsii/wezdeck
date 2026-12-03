// Probes for the 会话 list's 收件箱 · 进行中 · 全部 views (session-nav.cdp).
import type { Page } from '@playwright/test'

/** each tab's [view, count]: counts are the queues' live rows */
export const tabCounts = (page: Page) =>
  page
    .getByTestId('session-view-tabs')
    .locator('[data-view]')
    .evaluateAll((tabs) =>
      tabs.map((tab) => [
        (tab as HTMLElement).dataset.view,
        (tab as HTMLElement).dataset.count ?? '',
      ]),
    )

/** each tab's width (a count change must not move the row of tabs) */
export const tabWidths = (page: Page) =>
  page
    .getByTestId('session-view-tabs')
    .locator('[data-view]')
    .evaluateAll((tabs) => tabs.map((t) => t.getBoundingClientRect().width))

/** a view's rows as [section, session id], top to bottom */
export const queueIds = (page: Page) =>
  page
    .locator('[data-testid=session-chats] li[data-section]')
    .evaluateAll((rows) =>
      rows.map((row) => [
        (row as HTMLElement).dataset.section,
        row.querySelector<HTMLElement>('[data-session]')?.dataset.session,
      ]),
    )

/**
 * One-finger sideways drags over a list body (view-swipe.tsx), each
 * `[x, dx, dy?]` in eight moves, 60 px into it; `area` its test id.
 */
export async function swipeArea(
  page: Page,
  area: string,
  ...drags: Array<[number, number, number?]>
) {
  const box = await page.getByTestId(area).boundingBox()
  if (!box) throw new Error(`${area} has no box`)
  const cdp = await page.context().newCDPSession(page)
  const send = (type: string, touchPoints: Array<object>) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints } as never)
  for (const [x, dx, dy = 0] of drags) {
    const at = (step: number) => [
      { x: x + (dx * step) / 8, y: box.y + 60 + (dy * step) / 8 },
    ]
    await send('touchStart', at(0))
    for (let step = 1; step <= 8; step++) await send('touchMove', at(step))
    await send('touchEnd', [])
  }
  await cdp.detach()
}

/** swipeArea over the 会话 list */
export const swipeList = (
  page: Page,
  ...drags: Array<[number, number, number?]>
) => swipeArea(page, 'session-view-swipe', ...drags)
