// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/session-skills.tsx
// covers: web/src/features/composer-complete.tsx web/src/features/composer-picker.tsx
// covers: web/src/features/skill-complete.ts
// covers: web/src/features/console-interactions-skills.tsx
import { chromium } from '@playwright/test'
import type { Browser, Locator, Page } from '@playwright/test'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

// 交互调试 › 能力与 / 补全 (sample data): the 能力 chip opens the sheet by
// origin, a tap drafts the skill; typing / completes from the keyboard.
const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'

const memberRowLayout = (row: Locator) =>
  row.evaluate((el) => {
    const name = el.querySelector('[data-contact-name]')!
    const email = el.querySelector('[data-contact-email]')!
    const bounds = el.getBoundingClientRect()
    const parts = [
      ...el.querySelectorAll(
        '[data-contact-name], [data-contact-default-name], [data-contact-department], [data-contact-email]',
      ),
    ].map((part) => part.getBoundingClientRect())
    return {
      nameY: name.getBoundingClientRect().y,
      emailY: email.getBoundingClientRect().y,
      overflow: el.scrollWidth > el.clientWidth + 1,
      topGap: Math.min(...parts.map((part) => part.top)) - bounds.top,
      bottomGap: bounds.bottom - Math.max(...parts.map((part) => part.bottom)),
    }
  })

// Every row spans the list, so the right-hand kind labels share one edge.
const rowEdges = (list: Locator) =>
  list.locator('[role=option]').evaluateAll((els) =>
    els.map((el) => {
      const label = el.querySelector(
        ':scope > span:first-child > span:last-child',
      )!
      return `${Math.round(el.getBoundingClientRect().width)}:${Math.round(label.getBoundingClientRect().right)}`
    }),
  )

describe('Skills and / completion', () => {
  let browser: Browser
  let page: Page
  beforeAll(async () => {
    browser = await chromium.launch()
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      locale: 'zh-CN',
    })
    page = await context.newPage()
    await page.goto(`${base}/zh/console/me/interactions#skills`)
    await page.getByTestId('skills-demo').waitFor({ timeout: 20_000 })
  })
  beforeEach(async () => {
    // All cases share one controlled demo input. Do not let the previous
    // completion become the next case's prefix while React is settling.
    const input = page.getByTestId('skills-demo-input')
    await input.click()
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.press('Backspace')
    await expect.poll(() => input.inputValue()).toBe('')
  })
  afterAll(async () => {
    await browser.close()
  })

  it('completes / from the keyboard', async () => {
    const input = page.getByTestId('skills-demo-input')
    await input.click()
    await page.keyboard.type('/')
    const list = page.getByTestId('composer-completions')
    await list.waitFor({ timeout: 5_000 })
    // Claude: its own commands first, then the skills
    expect(await list.locator('[role=option]').first().innerText()).toContain(
      '/compact',
    )
    expect(new Set(await rowEdges(list)).size).toBe(1)
    await page.keyboard.type('rev')
    const options = list.locator('[role=option]')
    await expect
      .poll(async () => (await options.first().innerText()).split('\n')[0])
      .toContain('/adversarial-review')
    expect(await input.getAttribute('role')).toBe('combobox')
    // ↓ moves to the next match, Tab picks it with a trailing space
    await page.keyboard.press('ArrowDown')
    expect(await options.nth(1).getAttribute('aria-selected')).toBe('true')
    await page.keyboard.press('Tab')
    expect(await input.inputValue()).toBe('/code-review ')
    expect(await list.count()).toBe(0)
    // a path is not a command: no list
    await page.keyboard.type('src/lib')
    expect(await list.count()).toBe(0)
  })

  it('keeps completing after earlier text and highlights the matching part', async () => {
    const input = page.getByTestId('skills-demo-input')
    await input.fill('请检查 ')
    await input.click()
    await page.keyboard.type('/review')
    const list = page.getByTestId('composer-completions')
    await list.waitFor({ timeout: 5_000 })
    const first = list.locator('[role=option]').first()
    expect(await first.innerText()).toContain('/adversarial-review')
    expect(await first.locator('mark').allInnerTexts()).toEqual([
      'review',
      'review',
    ])
    await page.keyboard.press('Tab')
    expect(await input.inputValue()).toBe('请检查 /adversarial-review ')
  })

  it('uses @ for Web skill lookup while inserting the agent trigger', async () => {
    const input = page.getByTestId('skills-demo-input')
    await input.fill('请 @rev')
    await input.click()
    const list = page.getByTestId('composer-completions')
    await list.waitFor({ timeout: 5_000 })
    expect(await list.locator('[role=option]').first().innerText()).toContain(
      '@adversarial-review',
    )
    await page.keyboard.press('Tab')
    expect(await input.inputValue()).toBe('请 /adversarial-review ')
  })

  it('shows member details only in suggestions and inserts the name', async () => {
    const input = page.getByTestId('skills-demo-input')
    await input.fill('请找 @ali')
    await input.click()
    const list = page.getByTestId('composer-completions')
    await list.waitFor({ timeout: 5_000 })
    expect(await list.innerText()).toContain('alice@example.com')
    expect(await list.innerText()).toContain('Engineering')
    await page.keyboard.press('Tab')
    expect(await input.inputValue()).toBe('请找 @Alice ')
    expect(await input.inputValue()).not.toContain('alice@example.com')
  })

  it('keeps a member found by default name and inserts the English name', async () => {
    const input = page.getByTestId('skills-demo-input')
    await input.fill('请找 @爱丽丝')
    await input.click()
    const list = page.getByTestId('composer-completions')
    await list.waitFor({ timeout: 5_000 })
    const member = list.getByRole('option').first()
    expect(await member.innerText()).toContain('@Alice')
    expect(
      await member.locator('[data-contact-default-name] mark').innerText(),
    ).toBe('爱丽丝')
    await page.keyboard.press('Tab')
    expect(await input.inputValue()).toBe('请找 @Alice ')
  })

  it('keeps member details on one line when wide and wraps only when needed', async () => {
    const wide = await browser.newPage({
      viewport: { width: 1200, height: 800 },
    })
    try {
      await wide.goto(`${base}/zh/console/me/interactions#skills`)
      const input = wide.getByTestId('skills-demo-input')
      await input.fill('@ali')
      const list = wide.getByTestId('composer-completions')
      await list.waitFor()
      const row = list.getByRole('option').first()
      await list.evaluate((el) => {
        el.parentElement!.style.width = '600px'
      })
      const wideLayout = await memberRowLayout(row)
      expect(Math.abs(wideLayout.nameY - wideLayout.emailY)).toBeLessThan(2)
      expect(wideLayout.overflow).toBe(false)
      expect(Math.abs(wideLayout.topGap - wideLayout.bottomGap)).toBeLessThan(2)
      await list.evaluate((el) => {
        el.parentElement!.style.width = '220px'
      })
      const narrowLayout = await memberRowLayout(row)
      expect(narrowLayout.emailY).toBeGreaterThan(narrowLayout.nameY)
      expect(narrowLayout.overflow).toBe(false)
      expect(
        Math.abs(narrowLayout.topGap - narrowLayout.bottomGap),
      ).toBeLessThan(2)
    } finally {
      await wide.close()
    }
  })

  it('floats above the input and scrolls the selected option into view', async () => {
    const touch = await browser.newPage({
      viewport: { width: 390, height: 640 },
      hasTouch: true,
    })
    try {
      await touch.goto(`${base}/zh/console/me/interactions#skills`)
      const input = touch.getByTestId('skills-demo-input')
      await input.evaluate((el) => el.scrollIntoView({ block: 'end' }))
      await input.tap()
      const before = await input.boundingBox()
      await touch.keyboard.type('/')
      const list = touch.getByTestId('composer-completions')
      await list.waitFor()
      const panel = (await list.boundingBox())!
      expect(await input.boundingBox()).toEqual(before)
      expect(panel.y).toBeGreaterThanOrEqual(0)
      expect(panel.y + panel.height).toBeLessThan(before!.y)
      await touch.keyboard.press('ArrowUp')
      const option = list.getByRole('option', { selected: true })
      const selected = (await option.boundingBox())!
      expect(selected.y).toBeGreaterThanOrEqual(panel.y)
      expect(selected.y + selected.height).toBeLessThanOrEqual(
        panel.y + panel.height,
      )
      expect(await list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
      const value = (await option.innerText()).split('\n')[0]
      await option.tap()
      await expect.poll(() => input.inputValue()).toBe(`${value} `)
      await list.waitFor({ state: 'detached' })
      expect(await input.evaluate((el) => document.activeElement === el)).toBe(
        true,
      )
    } finally {
      await touch.close()
    }
  })

  it('Esc closes the list for that token only', async () => {
    const input = page.getByTestId('skills-demo-input')
    await input.fill('')
    await page.keyboard.type('/bra')
    const list = page.getByTestId('composer-completions')
    await list.waitFor({ timeout: 5_000 })
    await page.keyboard.press('Escape')
    expect(await list.count()).toBe(0)
    await page.keyboard.type('i')
    await list.waitFor({ timeout: 5_000 })
    await page.keyboard.press('Enter')
    expect(await input.inputValue()).toBe('/brainstorm ')
  })

  it('the chip opens the sheet by origin; a tap drafts the skill', async () => {
    const input = page.getByTestId('skills-demo-input')
    await input.fill('')
    const chip = page.getByTestId('skills-chip')
    expect((await chip.innerText()).replace(/\s+/g, ' ')).toBe('能力 6')
    await chip.click()
    const sheet = page.getByTestId('skills-sheet')
    await sheet.waitFor({ timeout: 5_000 })
    // the body lines up with the title, not with the sheet's edge
    const edges = await sheet.evaluate((el) => {
      const left = (q: string) =>
        el.querySelector(q)!.getBoundingClientRect().left
      return {
        sheet: el.getBoundingClientRect().left,
        title: left('h2'),
        text: left('[data-testid=skills-body] p'),
        search: left('[data-testid=skills-body] input'),
      }
    })
    expect(edges.title - edges.sheet).toBeGreaterThan(8)
    expect(Math.abs(edges.text - edges.title)).toBeLessThan(1)
    expect(Math.abs(edges.search - edges.title)).toBeLessThan(1)
    const text = (await sheet.innerText()).replace(/\s+/g, ' ')
    for (const group of [
      '命令 · 8',
      'WezDeck · 2',
      '本仓库 · 1',
      '用户级 · 1',
      '插件 · 1',
      '内置 · 1',
    ])
      expect(text).toContain(group)
    await sheet.getByRole('searchbox').fill('日志')
    await expect.poll(async () => sheet.locator('[data-skill]').count()).toBe(1)
    await sheet.locator('[data-skill=coco-logs]').click()
    await expect.poll(() => sheet.isVisible()).toBe(false)
    expect(await input.inputValue()).toBe('/coco-logs ')
  })
})
