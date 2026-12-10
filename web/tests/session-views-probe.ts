// Probes for the 会话 list's 收件箱 · 进行中 · 全部 views (session-nav.cdp).
import type { Page } from '@playwright/test'

/** the list's sections as [section, row count], top to bottom */
export const sectionCounts = (page: Page) =>
  page
    .locator('[data-testid=session-chats] [data-list-section]')
    .evaluateAll((sections) =>
      sections.map((section) => [
        (section as HTMLElement).dataset.listSection,
        (section as HTMLElement).dataset.count,
      ]),
    )

/** the list's rows as [band, session id], top to bottom */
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

/** Tap a session row on a phone and return the rows carrying the mark
 * (`.session-selection`) as the click left the page's handlers — before the
 * push's View Transition snapshots the list. The mark must already be on the
 * tapped row there (it used to move only on the way back). */
export async function tintAtTap(page: Page, id: string) {
  await page.evaluate(() => {
    window.addEventListener(
      'click',
      () => {
        ;(window as unknown as { __tint?: Array<string> }).__tint = [
          ...document.querySelectorAll<HTMLElement>(
            '[data-testid=session-chats] [data-session]',
          ),
        ]
          .filter((row) => row.querySelector('.session-selection'))
          .map((row) => row.dataset.session ?? '')
      },
      { once: true },
    )
  })
  await page
    // not the copy closing in its old section
    .locator(
      `[data-testid=session-chats] li:not([data-leaving]) [data-session="${id}"]`,
    )
    .click()
  await page.waitForURL(`**/console/sessions/${id}`)
  return page.evaluate(
    () => (window as unknown as { __tint?: Array<string> }).__tint,
  )
}
