// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/me-repository-look.tsx web/src/features/me-repositories.tsx
// covers: web/src/features/repo-looks.ts web/src/features/session-row-lead.tsx
// covers: native/wezdeck-host/repo_look_write.go
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import { expect, it } from 'vitest'

import { pageWithProfiles } from './agents.fixture'
import { hydrated } from './hydrated'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="#be123c"/></svg>'

// 我的 › 仓库: the row's avatar opens its editor; text + colour, then an
// upload, then back to the repo's own — each a repo.look.set the next repos
// reply shows (a mocked host keeps the look the way repo_look_write.go does)
it('edits a repository avatar from 我的 › 仓库', async () => {
  const browser = await chromium.launch()
  const { context, page } = await pageWithProfiles(browser, 1440)
  const writes: Array<Record<string, string>> = []
  let look: {
    icon?: string
    text?: string
    color?: string
    icon_source?: string
  } = {}
  try {
    await context.route(
      '**/api/v1/remote/{repos,repo.look.set,repo.icon}*',
      (route) => {
        const url = new URL(route.request().url())
        const json = (body: unknown) =>
          route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: { 'access-control-allow-origin': '*' },
            body: JSON.stringify(body),
          })
        if (url.pathname.endsWith('/repo.look.set')) {
          const body = route.request().postDataJSON() as Record<string, string>
          writes.push(body)
          look = {
            text: body.text || undefined,
            color: body.color || undefined,
            ...(body.icon === 'upload'
              ? { icon: 'up1', icon_source: 'config' }
              : body.icon === 'text'
                ? { icon_source: 'text' }
                : body.icon === 'keep' && look.icon
                  ? { icon: look.icon, icon_source: look.icon_source }
                  : {}),
          }
          return json({ v: 1, ok: true })
        }
        if (url.pathname.endsWith('/repo.icon'))
          return json({
            ok: true,
            mime: 'image/svg+xml',
            data: Buffer.from(SVG).toString('base64'),
          })
        return json({
          v: 1,
          ok: true,
          repos: [
            {
              root: '/home/test/example',
              label: 'example',
              agent_profile: 'codex',
              system_agent_profile: 'codex',
              agent_source: 'system',
              ...(Object.keys(look).length ? { look } : {}),
            },
          ],
        })
      },
    )
    await page.goto(`${base}/zh/console/me/repositories`)
    const row = page.getByTestId('repositories-page').getByRole('listitem')
    const avatar = row.getByTestId('repo-avatar').first()
    await avatar.waitFor()
    expect(await avatar.getAttribute('data-repo')).toBe('example')
    await hydrated(page)

    // keyboard: the avatar is a button
    await row.getByTestId('repo-look-open').focus()
    await page.keyboard.press('Enter')
    const sheet = page.getByTestId('repo-look-sheet')
    await sheet.waitFor()
    // nothing configured: the repo's own is the choice; the text field is
    // the one form size (44 px, Input's field look)
    expect(
      await sheet.getByTestId('repo-look-auto').getAttribute('aria-checked'),
    ).toBe('true')
    expect(
      await sheet
        .getByTestId('repo-look-text')
        .evaluate((el) => Math.round(el.getBoundingClientRect().height)),
    ).toBeGreaterThanOrEqual(44)
    await sheet.getByTestId('repo-look-text').fill('示例仓库')
    await sheet.getByRole('radio', { name: '#be123c' }).click()
    await sheet.getByTestId('repo-look-save').click()
    await expect.poll(() => sheet.count()).toBe(0)
    expect(writes.at(-1)).toMatchObject({
      repo: '/home/test/example',
      text: '示例仓库',
      color: '#be123c',
      icon: 'auto',
    })
    await expect.poll(() => avatar.innerText()).toBe('示例\n仓库')

    // upload an icon: it shows on the row
    const file = join(tmpdir(), `repo-look-${process.pid}.svg`)
    writeFileSync(file, SVG)
    await row.getByTestId('repo-look-open').click()
    await sheet.waitFor()
    await sheet.locator('input[type=file]').setInputFiles(file)
    await expect
      .poll(() => sheet.getByTestId('repo-avatar').locator('img').count())
      .toBe(1)
    await sheet.getByTestId('repo-look-save').click()
    await expect.poll(() => sheet.count()).toBe(0)
    expect(writes.at(-1)).toMatchObject({
      icon: 'upload',
      icon_mime: 'image/svg+xml',
    })
    await expect
      .poll(() => avatar.locator('img').getAttribute('src'))
      .toMatch(/^data:image\/svg\+xml;base64,/)

    // text only: no icon, the name in two lines, chosen when reopened
    await row.getByTestId('repo-look-open').click()
    await sheet.waitFor()
    expect(
      await sheet.getByTestId('repo-look-upload').getAttribute('aria-checked'),
    ).toBe('true')
    await sheet.getByTestId('repo-look-text-mode').click()
    await sheet.getByTestId('repo-look-save').click()
    await expect.poll(() => sheet.count()).toBe(0)
    expect(writes.at(-1)).toMatchObject({ icon: 'text' })
    await expect.poll(() => avatar.locator('img').count()).toBe(0)
    await row.getByTestId('repo-look-open').click()
    await sheet.waitFor()
    expect(
      await sheet
        .getByTestId('repo-look-text-mode')
        .getAttribute('aria-checked'),
    ).toBe('true')

    // back to the repo's own: the text-only choice is dropped
    await sheet.getByTestId('repo-look-auto').click()
    await sheet.getByTestId('repo-look-save').click()
    await expect.poll(() => sheet.count()).toBe(0)
    expect(writes.at(-1)).toMatchObject({ icon: 'auto' })
    await expect.poll(() => avatar.locator('img').count()).toBe(0)
  } finally {
    await context.close()
    await browser.close()
  }
}, 60_000)
