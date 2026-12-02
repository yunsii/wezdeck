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
