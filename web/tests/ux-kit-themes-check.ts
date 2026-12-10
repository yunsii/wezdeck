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
        // the open-row tint of this copy's theme (docs/web-ux.md §3)
        const probe = document.createElement('i')
        probe.style.backgroundColor =
          'color-mix(in srgb, var(--list-row-accent) var(--row-tint-open), transparent)'
        row.parentElement!.append(probe)
        const tint = getComputedStyle(probe).backgroundColor
        probe.remove()
        return {
          theme: scope.dataset.deckTheme,
          fill: getComputedStyle(row).backgroundColor,
          tint,
          top: Math.round(box.top),
        }
      },
    ),
  )
  expect(copies.map((copy) => copy.theme)).toEqual(['light', 'dark'])
  for (const copy of copies) expect(copy.fill).toBe(copy.tint)
  // each copy paints its own theme's tint
  expect(copies[0].fill).not.toBe(copies[1].fill)
  expect(copies[0].top).toBe(copies[1].top)
}
