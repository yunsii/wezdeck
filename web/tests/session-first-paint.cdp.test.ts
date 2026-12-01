// tier: core — a hard cross-cutting scenario; runs in every full gate (docs/remote-access.md "Testing locally")
// covers: web/src/features/session-split.tsx
import { chromium } from '@playwright/test'
import type { Browser } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// The first paint of a session page (server HTML, before scripts run): on a
// desk the list column is already there beside the conversation — it used
// to paint the phone layout (no list) until hydration swapped in the split
// (a refresh showed the conversation alone, then the list popped in).
const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'

describe('Session page first paint', () => {
  let browser: Browser
  beforeAll(async () => {
    browser = await chromium.launch()
  })
  afterAll(async () => {
    await browser.close()
  })

  const paint = async (width: number) => {
    const context = await browser.newContext({
      viewport: { width, height: 800 },
      locale: 'zh-CN',
      javaScriptEnabled: false,
    })
    const page = await context.newPage()
    await page.goto(`${base}/zh/console/sessions/some-session`)
    const state = await page.evaluate(() => {
      const shown = (el: Element | null) =>
        Boolean(el && (el as HTMLElement).offsetWidth > 0)
      return {
        list: shown(
          document.querySelector('[data-testid=session-list-column]'),
        ),
        listTitle: [...document.querySelectorAll('h1')].some((el) => {
          const rect = el.getBoundingClientRect()
          return el.textContent.trim() === '会话' && rect.width > 20
        }),
        // the conversation (the pane is display: contents on a phone)
        pane: shown(document.querySelector('[data-testid=session-header]')),
      }
    })
    await context.close()
    return state
  }

  it('desk: the list column paints with the conversation', async () => {
    expect(await paint(1280)).toEqual({
      list: true,
      listTitle: true,
      pane: true,
    })
  })

  it('phone: the conversation alone, no list behind it', async () => {
    expect(await paint(390)).toEqual({
      list: false,
      listTitle: false,
      pane: true,
    })
  })

  it('keeps the desktop toolbar in place through hydration', async () => {
    const bounds = async (javaScriptEnabled: boolean) => {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        locale: 'zh-CN',
        javaScriptEnabled,
      })
      const page = await context.newPage()
      await page.goto(`${base}/zh/console/sessions/some-session`)
      await page
        .locator(
          javaScriptEnabled
            ? '[data-testid=split-head]'
            : '[data-testid=sticky-bar]',
        )
        .waitFor()
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      const result = await page.evaluate((scriptsEnabled) => {
        const head = document.querySelector(
          scriptsEnabled
            ? '[data-testid=split-head]'
            : '[data-testid=sticky-bar]',
        )
        const style = getComputedStyle(head!)
        return {
          surface: [
            style.backgroundColor,
            style.backdropFilter,
            getComputedStyle(head!.parentElement!).backgroundColor,
          ],
          controls: [
            'h1:not(.sr-only)',
            '[data-testid=chat-search]',
            '[data-testid=terminal-windows-button]',
            '[data-testid=new-session]',
          ].map((selector) => {
            const rect = document
              .querySelector(selector)
              ?.getBoundingClientRect()
            return rect
              ? [rect.x, rect.y, rect.width, rect.height].map(Math.round)
              : null
          }),
        }
      }, javaScriptEnabled)
      await context.close()
      return result
    }
    const initial = await bounds(false)
    expect(initial.surface).toEqual([
      'rgba(0, 0, 0, 0)',
      'none',
      'rgb(255, 255, 255)',
    ])
    expect(initial).toEqual(await bounds(true))
  })

  it.each([false, true])(
    'aligns list and detail headers with JavaScript %s',
    async (javaScriptEnabled) => {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        locale: 'zh-CN',
        javaScriptEnabled,
      })
      const page = await context.newPage()
      await page.goto(`${base}/zh/console/sessions/some-session`)
      const list = page.locator(
        javaScriptEnabled
          ? '[data-testid=split-head]'
          : '[data-testid=sticky-bar]',
      )
      await list.waitFor()
      const listBox = await list.boundingBox()
      const detailBox = await page.getByTestId('session-header').boundingBox()
      expect(listBox).toBeTruthy()
      expect(detailBox).toBeTruthy()
      expect(detailBox!.y).toBe(listBox!.y)
      expect(detailBox!.height).toBe(listBox!.height)
      await context.close()
    },
  )
})
