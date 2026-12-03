// Tab return to 会话 on a phone: the list keeps its offset in one pass and
// nothing else scrolls it (session-stable.cdp.test.ts).
import type { Page } from '@playwright/test'
import { expect } from 'vitest'

/**
 * A tab away and back: the other page starts at its top (the router copied
 * the list's offset onto it), and every frame the list shows is at its saved
 * offset with 会话 lit (the offset used to land on the leaving page, clamped,
 * and the tab bar followed a commit late).
 */
export async function tabSwitchKeepsListAndTopsOthers(page: Page) {
  // short enough that 我的 scrolls too (it did on a 347 × 714 phone)
  await page.setViewportSize({ width: 347, height: 560 })
  await page.addStyleTag({
    content: '[data-testid=session-chats] { padding-bottom: 3000px; }',
  })
  const top = () =>
    page.evaluate(() => document.querySelector('.vt-page')?.scrollTop ?? -1)
  await page.evaluate(() => {
    document.querySelector('.vt-page')!.scrollTop = 400
  })
  await expect.poll(top).toBe(400)
  await page.getByRole('link', { name: '我的' }).last().click()
  await page.waitForURL('**/console/me')
  expect(await top()).toBe(0)
  await page.evaluate(() => {
    const frames: Array<string> = []
    Object.assign(window, { __tabFrames: frames })
    const started = performance.now()
    const sample = () => {
      if (document.querySelector('[data-testid=session-chats]'))
        frames.push(
          `${document.querySelector('.vt-page')?.scrollTop} ${document.querySelector('nav a[aria-current=page]')?.getAttribute('href')?.split('/').pop()}`,
        )
      if (performance.now() - started < 1_500) requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  })
  await page.getByRole('link', { name: '会话' }).last().click()
  await page.waitForTimeout(1_600)
  const frames = await page.evaluate(
    () => (window as unknown as { __tabFrames: Array<string> }).__tabFrames,
  )
  expect(frames.length).toBeGreaterThan(3)
  expect([...new Set(frames)]).toEqual(['400 sessions'])
  await tabSwitchLeavesRecentRowOffScreen(page)
}

/** returning to 会话 must not scroll the last-opened row back into view:
 * that reveal is for a cold launch, and it fought the restore on every tab
 * return in 全部, where the row is often off screen (2026-12-03) */
async function tabSwitchLeavesRecentRowOffScreen(page: Page) {
  await page.addStyleTag({
    content: '[data-testid=session-chats] { padding-top: 2000px; }',
  })
  await page.evaluate(() => {
    document.querySelector('.vt-page')!.scrollTop = 0
  })
  const top = () =>
    page.evaluate(() => document.querySelector('.vt-page')?.scrollTop ?? -1)
  await expect.poll(top).toBe(0)
  await page.getByRole('link', { name: '我的' }).last().click()
  await page.waitForURL('**/console/me')
  await page.evaluate(() => {
    const frames: Array<number> = []
    Object.assign(window, { __recentFrames: frames })
    const started = performance.now()
    const read = () => {
      if (document.querySelector('[data-testid=session-chats]'))
        frames.push(document.querySelector('.vt-page')?.scrollTop ?? -1)
    }
    // scroll events too: a reveal and the restore pulling it back can land
    // between two animation frames
    document.addEventListener('scroll', read, { capture: true })
    const sample = () => {
      read()
      if (performance.now() - started < 1_500) requestAnimationFrame(sample)
      else document.removeEventListener('scroll', read, { capture: true })
    }
    requestAnimationFrame(sample)
  })
  await page.getByRole('link', { name: '会话' }).last().click()
  await page.waitForTimeout(1_600)
  const frames = await page.evaluate(
    () =>
      (window as unknown as { __recentFrames: Array<number> }).__recentFrames,
  )
  expect(frames.length).toBeGreaterThan(3)
  expect([...new Set(frames)]).toEqual([0])
}
