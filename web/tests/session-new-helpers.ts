// Helpers for session-new.cdp.test.ts (kept apart for its line budget).
import { execFileSync } from 'node:child_process'
import type { Locator, Page } from '@playwright/test'
import { expect } from 'vitest'

/** a throwaway repository with one empty commit */
export function initTestRepo(repo: string) {
  execFileSync('git', ['init', '-q', repo])
  execFileSync(
    'git',
    ['-C', repo, 'commit', '-q', '--allow-empty', '-m', 'init'],
    {
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@t',
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@t',
      },
    },
  )
}

/** fold the open group whose header shows `place`: its row then leads with
 *  the repository's own icon (host repo_look.go found it; the bytes came
 *  via repo.icon), named for AT — then open it again */
export async function checkFoldedRepoIcon(
  page: Page,
  place: Locator,
  repo: string,
) {
  await page
    .getByTestId('chat-group-toggle')
    .filter({ has: place })
    .first()
    .click()
  const avatar = page
    .locator(`[data-testid=repo-avatar][data-repo="${repo}"]`)
    .first()
  await avatar.waitFor({ timeout: 5_000 })
  expect(await avatar.getAttribute('aria-label')).toContain(repo)
  await expect
    .poll(() => avatar.locator('img').getAttribute('src'), { timeout: 10_000 })
    .toMatch(/^data:image\/svg\+xml;base64,/)
  await page
    .getByTestId('chat-group-toggle')
    .filter({ has: avatar })
    .first()
    .click()
  await place.waitFor({ timeout: 5_000 })
}
