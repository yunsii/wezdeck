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
) {
  rows.find((row) => row.id === 'second')!.status = 'idle'
  tags.set('second', ['待跟进'])
  await page.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange')),
  )
  await page.getByTestId('session-tag-filter').click()
  await page.getByRole('button', { name: '编辑「待跟进」' }).click()
  // the switch writes at once: leaving by the back arrow keeps it
  await page.getByRole('switch', { name: '显示在收件箱' }).click()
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
