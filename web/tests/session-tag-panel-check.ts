import { expect } from 'vitest'
import type { Locator, Page } from '@playwright/test'

// The title bar's tag panel: ⋯ opens a tag's colour, rename and delete
// for every session; rows and the 系统 markers filter.
export async function checkTagPanel(
  page: Page,
  first: Locator,
  tags: Map<string, string[]>,
  colors: Map<string, string>,
) {
  const panel = page.getByTestId('session-tag-panel')
  const edit = page.getByTestId('session-tag-edit')
  const openPanel = async () => {
    await page.getByTestId('session-tag-filter').click()
    await panel.waitFor()
  }
  // the step's slide (Sheet `step`): deeper from the right, back from the left
  const slide = () =>
    page.evaluate(() =>
      document
        .querySelector('[data-sheet-step]')
        ?.getAnimations()
        .map((animation) => (animation as CSSAnimation).animationName)
        .join(','),
    )
  await openPanel()
  // ⋯ opens 编辑标签; back leaves without writing
  await panel.getByRole('button', { name: '编辑「待跟进」' }).click()
  await edit.waitFor()
  expect(await slide()).toBe('content-slide-forward')
  // and the sheet's height glides rather than jumps (the popup animates)
  expect(
    await edit.evaluate(
      (el) =>
        el
          .closest('[data-sheet-step]')!
          .parentElement!.parentElement!.getAnimations().length,
    ),
  ).toBeGreaterThan(0)
  await edit.getByRole('radio', { name: '红' }).click()
  await page.getByRole('button', { name: '返回' }).click()
  await panel.waitFor()
  expect(await slide()).toBe('content-slide-back')
  expect(colors.get('待跟进')).toBeUndefined()
  // name and colour are a draft until 完成, which saves both
  await panel.getByRole('button', { name: '编辑「复查」' }).click()
  await edit.getByRole('radio', { name: '紫' }).click()
  await edit.getByRole('radio', { name: '紫' }).press('ArrowRight')
  await edit.getByRole('textbox', { name: '名称' }).fill('复核')
  expect(colors.get('复查')).toBeUndefined()
  await page.getByRole('button', { name: '完成' }).click()
  await panel.waitFor()
  await expect.poll(() => tags.get('second')).toEqual(['复核'])
  expect(tags.get('first')).toEqual(['待跟进', '复核'])
  expect(colors.get('复核')).toBe('teal')
  await expect
    .poll(() =>
      first.locator('[data-user-tag="复核"]').getAttribute('data-color'),
    )
    .toBe('teal')
  // a row filters by its tag
  await panel.locator('[data-managed-tag="待跟进"] [aria-pressed]').click()
  await expect.poll(() => page.locator('[data-session]').count()).toBe(1)
  // 系统: the host's 可升级 marker filters too
  await openPanel()
  // the filtering row is the solid selection fill (docs/web-ux.md §3), its
  // pencil inside it; a touch-first device with a mouse still hovers (Tailwind
  // `hover:` and `.list-row:hover` on any-hover)
  const chosen = panel.locator('[data-managed-tag="待跟进"] .list-row')
  expect(await chosen.getAttribute('data-selected')).toBe('')
  const fill = () =>
    chosen.evaluate((el) => getComputedStyle(el).backgroundColor)
  expect(await fill()).toBe(
    await chosen.evaluate((el) => {
      const probe = document.createElement('i')
      probe.style.color = 'var(--row-selected)'
      el.parentElement!.append(probe)
      const color = getComputedStyle(probe).color
      probe.remove()
      return color
    }),
  )
  // hover rules sit under (any-hover: hover): CDP cannot emulate a touch
  // tablet with a mouse (hover:none yet any-hover:hover), so read the
  // sheets — each hover rule's enclosing media condition
  const hoverMedia = await page.evaluate(() => {
    const found: Record<string, string> = {}
    const wanted = ['.list-row:hover', '.hover\\:bg-current\\/10:hover']
    const walk = (rules: CSSRuleList) => {
      for (const rule of Array.from(rules)) {
        if (
          rule instanceof CSSStyleRule &&
          wanted.includes(rule.selectorText) &&
          !(rule.selectorText in found)
        ) {
          let parent = rule.parentRule
          while (parent && !(parent instanceof CSSMediaRule))
            parent = parent.parentRule
          found[rule.selectorText] =
            parent instanceof CSSMediaRule ? parent.conditionText : 'none'
        }
        if ('cssRules' in rule) walk((rule as CSSGroupingRule).cssRules)
      }
    }
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        walk(sheet.cssRules)
      } catch {
        // a cross-origin sheet: not ours
      }
    }
    return found
  })
  expect(hoverMedia).toEqual({
    '.list-row:hover': '(any-hover: hover)',
    '.hover\\:bg-current\\/10:hover': '(any-hover: hover)',
  })
  await panel
    .locator('[aria-pressed]:has([data-system-tag="system:upgrade"])')
    .click()
  await expect
    .poll(() =>
      page
        .locator('[data-session]')
        .evaluateAll((items) =>
          items.map((row) => (row as HTMLElement).dataset.session),
        ),
    )
    .toEqual(['other'])
  // delete is the page's last row and asks in place
  await openPanel()
  await panel.getByRole('button', { name: '编辑「复核」' }).click()
  await edit.getByRole('button', { name: '删除标签' }).click()
  await edit.getByText('从 2 个会话移除「复核」？').waitFor()
  await edit.getByRole('button', { name: '删除', exact: true }).click()
  await expect.poll(() => tags.get('first')).toEqual(['待跟进'])
  expect(tags.get('second')).toEqual([])
  await panel.getByRole('button', { name: '全部会话' }).click()
  await expect.poll(() => page.locator('[data-session]').count()).toBe(3)
}

// 显示在收件箱: an idle session with the tag rests in 收件箱's 待跟进 group
// (session-views.ts `follow`), and the panel marks the tag
export async function checkInboxTag(
  page: Page,
  rows: Array<{ id: string; status: string }>,
  tags: Map<string, string[]>,
  inbox: Array<string>,
  inboxDelays: Array<number>,
) {
  rows.find((row) => row.id === 'second')!.status = 'idle'
  tags.set('second', ['待跟进'])
  await page.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange')),
  )
  await page.getByTestId('session-tag-filter').click()
  await page.getByRole('button', { name: '编辑「待跟进」' }).click()
  // the switch writes at once: leaving by the back arrow keeps it
  // a press that drifts two pixels, like a real finger or pen: in a sheet
  // the drawer took it as a swipe and the switch never flipped (span switch)
  // measured once the step's slide and height glide are over
  const inboxSwitch = page.getByRole('switch', { name: '显示在收件箱' })
  await settled(page, '[data-testid=session-tag-edit]')
  const box = await inboxSwitch.boundingBox()
  if (!box) throw new Error('inbox switch has no box')
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await page.mouse.move(center.x, center.y)
  await page.mouse.down()
  await page.mouse.move(center.x + 2, center.y + 2, { steps: 2 })
  await page.mouse.up()
  await expect.poll(() => [...inbox]).toEqual(['待跟进'])
  // two quick flips (off, then on), the first write's reply slow: its older
  // state (off) must not flip the switch back once the second is on screen
  await expect.poll(() => inboxSwitch.getAttribute('aria-checked')).toBe('true')
  await page.waitForTimeout(100)
  inboxDelays.push(900, 0)
  await inboxSwitch.click()
  await inboxSwitch.click()
  const seen = new Set<string | null>()
  for (let i = 0; i < 14; i++) {
    seen.add(await inboxSwitch.getAttribute('aria-checked'))
    await page.waitForTimeout(100)
  }
  expect([...seen]).toEqual(['true'])
  await expect.poll(() => [...inbox]).toEqual(['待跟进'])
  await page.getByRole('button', { name: '返回' }).click()
  await page.locator('[data-managed-tag="待跟进"] [data-inbox-tag]').waitFor()
  await page.keyboard.press('Escape')
  const tabs = page.getByTestId('session-view-tabs').first()
  await tabs.locator('[data-view=inbox]').click()
  await expect
    .poll(() =>
      page
        .locator('[data-session="second"]')
        .evaluate((el) =>
          el.closest('[data-section]')?.getAttribute('data-section'),
        )
        .catch(() => null),
    )
    .toBe('follow')
  // not in the badge: nothing else waits, so 收件箱 shows no count
  expect(
    await tabs.locator('[data-view=inbox]').getAttribute('data-count'),
  ).toBe('0')
  await tabs.locator('[data-view=all]').click()
}

// wide, the sheet is a centred dialog: a drag down on it does not close it
// (sheet.tsx stopSwipeWhenWide). Last in its scenario: the wide layout
// leaves the page in its split.
export async function checkWideSheetHolds(page: Page) {
  await page.setViewportSize({ width: 1292, height: 866 })
  await page.getByTestId('session-tag-filter').first().click({ timeout: 5000 })
  const title = page.getByRole('heading', { name: '标签', exact: true })
  await title.waitFor({ timeout: 5000 })
  await settled(
    page,
    '[data-testid=session-tag-filter-list], [data-sheet-step]',
  )
  const head = (await title.boundingBox())!
  await page.mouse.move(head.x + 4, head.y + head.height / 2)
  await page.mouse.down()
  await page.mouse.move(head.x + 4, head.y + 260, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(500)
  expect(await title.isVisible()).toBe(true)
  await page.keyboard.press('Escape')
}

/** the sheet holding `selector` runs no animation (open, step, height) */
async function settled(page: Page, selector: string) {
  await page.waitForFunction(
    (sel) => {
      const sheet = document.querySelector(sel)?.closest('[data-deck]')
      return (
        !!sheet &&
        sheet
          .getAnimations({ subtree: true })
          .every(
            (animation) =>
              animation.effect?.getComputedTiming().iterations === Infinity,
          ) &&
        !sheet.hasAttribute('data-starting-style')
      )
    },
    selector,
    { timeout: 5000 },
  )
  await page.waitForTimeout(50)
}
