import type { Page } from '@playwright/test'

/**
 * Wait until React owns the page (`<html data-hydrated>`, routes/__root.tsx)
 * before typing or pressing keys: a server-rendered control is visible and
 * clickable early, but a fill or key sent before hydration is lost.
 */
export async function hydrated(page: Page, timeout = 15_000) {
  await page
    .locator('html[data-hydrated]')
    .waitFor({ state: 'attached', timeout })
}
