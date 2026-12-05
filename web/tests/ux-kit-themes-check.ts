import { expect } from 'vitest'
import type { Page } from '@playwright/test'

export async function checkKitInBothThemes(page: Page, base: string) {
  // 界面规范组件 in both themes side by side, whatever the page's
  // (ThemeScope, deck.css data-deck-theme): each copy's selected row is
  // its own theme's fill, and the two sit in one row once the stage is
  // wide enough (@2xl)
  await page.setViewportSize({ width: 1400, height: 900 })
  await page.goto(`${base}/zh/console/me/interactions#ux-kit`)
  const kit = page.getByTestId('ux-kit')
  await kit.waitFor()
  const copies = await kit.evaluate((el) =>
    Array.from(el.querySelectorAll<HTMLElement>('[data-deck-theme]')).map(
      (scope) => {
        const row = scope.querySelector('.list-row[data-selected]')!
        const box = scope.getBoundingClientRect()
        return {
          theme: scope.dataset.deckTheme,
          fill: getComputedStyle(row).backgroundColor,
          top: Math.round(box.top),
        }
      },
    ),
  )
  expect(copies.map((copy) => [copy.theme, copy.fill])).toEqual([
    ['light', 'rgb(70, 83, 199)'],
    ['dark', 'rgb(47, 80, 121)'],
  ])
  expect(copies[0].top).toBe(copies[1].top)
}
