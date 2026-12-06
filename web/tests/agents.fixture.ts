import type { Browser, BrowserContext, Page } from '@playwright/test'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'

/** how late the mocked host answers a settings write */
export const WRITE_DELAY_MS = 600

type MockProfileSettings = {
  note: string
  disabled: boolean
  permission?: string
  repo_permissions?: Record<string, 'auto' | 'full-access'>
}

function mergeRepoPermission(
  existing: Record<string, 'auto' | 'full-access'> | undefined,
  patch: { repo: string; permission: string } | undefined,
) {
  const next: Record<string, 'auto' | 'full-access'> = { ...(existing ?? {}) }
  if (patch) {
    if (!patch.permission) delete next[patch.repo]
    else if (patch.permission === 'auto' || patch.permission === 'full-access')
      next[patch.repo] = patch.permission
  }
  return Object.keys(next).length > 0 ? next : undefined
}

export async function pageWithProfiles(
  browser: Browser,
  width: number,
  kimiConfigured = false,
  repoSettingsError = false,
  multipleRepos = false,
) {
  const context: BrowserContext = await browser.newContext({
    viewport: { width, height: 850 },
    locale: 'zh-CN',
    permissions: ['clipboard-read', 'clipboard-write'],
  })
  const writes: Array<{ profile: string; model: string }> = []
  const settingsWrites: Array<{
    profile: string
    note: string
    disabled: boolean
    permission?: string
    repo_permission?: { repo: string; permission: string }
  }> = []
  const repoWrites: Array<{
    scope?: string
    repo?: string
    repos?: Array<string>
    profile: string
  }> = []
  const repoProfiles: Record<string, string> = {}
  let systemOverride = ''
  const settings: Record<string, MockProfileSettings> = {
    claude: { note: '当前不可用', disabled: true },
    claude_sub2api: { note: '当前不可用', disabled: true },
    grok: {
      note: '不能自动处理用户消息队列，不建议在交互场景下使用',
      disabled: false,
    },
  }
  let codexModel = ''
  let quotaReads = 0
  await context.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url())
    const json = (body: unknown) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify(body),
      })
    if (url.pathname === '/api/v1/health')
      return json({
        api_version: '1',
        instance_id: 'agents-test',
        ready: true,
        capabilities: ['remote.read', 'remote.write'],
        observed_at: new Date().toISOString(),
      })
    if (url.pathname === '/api/v1/remote/agent.profiles') {
      const args = JSON.parse(url.searchParams.get('args') || '{}') as {
        quota?: boolean
      }
      quotaReads += args.quota ? 1 : 0
      const quota = args.quota ? mockQuotas() : {}
      return json({
        v: 1,
        ok: true,
        default: systemOverride || 'codex',
        machine_default: 'codex',
        system_override: systemOverride,
        profiles: [
          { id: 'claude', label: 'Claude', ...settings.claude },
          {
            id: 'claude_sub2api',
            label: 'Claude · sub2api',
            configured: true,
            default_model: 'gateway-model',
            masked_key: '••••••••1234',
            ...settings.claude_sub2api,
          },
          {
            id: 'claude_kimi',
            label: 'Claude · Kimi',
            configured: kimiConfigured,
            model: kimiConfigured ? 'kimi-k3[1m]' : '',
            masked_key: kimiConfigured ? '••••••••5678' : '',
          },
          {
            id: 'codex',
            label: 'Codex',
            default: !systemOverride,
            default_model: 'gpt-6.2-sol',
            model_override: codexModel,
            ...settings.codex,
          },
          {
            id: 'grok',
            label: 'Grok',
            default_model: 'grok-4.5',
            ...settings.grok,
            default: systemOverride === 'grok',
          },
          { id: 'agy', label: 'Antigravity', ...settings.agy },
        ].map((profile) =>
          profile.id in quota
            ? { ...profile, quota: quota[profile.id] }
            : profile,
        ),
      })
    }
    if (url.pathname === '/api/v1/remote/repos')
      return json({
        v: 1,
        ok: true,
        settings_error: repoSettingsError,
        repos: (multipleRepos
          ? ['/home/test/example', '/home/test/other']
          : ['/home/test/example']
        ).map((root) => ({
          root,
          label: root.split('/').at(-1),
          agent_profile: repoProfiles[root] || systemOverride || 'codex',
          system_agent_profile: systemOverride || 'codex',
          agent_source: repoProfiles[root] ? 'repo' : 'system',
        })),
      })
    if (url.pathname === '/api/v1/remote/sessions')
      return json({ v: 1, ok: true, sessions: [], creating_jobs: [] })
    if (url.pathname === '/api/v1/remote/repo.agent.set') {
      const body = route.request().postDataJSON() as {
        scope?: string
        repo?: string
        repos?: Array<string>
        profile: string
      }
      repoWrites.push(body)
      if (body.scope === 'system') systemOverride = body.profile
      else
        for (const root of body.repos || (body.repo ? [body.repo] : [])) {
          repoProfiles[root] = body.profile
        }
      return json({ v: 1, ok: true })
    }
    // the host answers writes late, so a state seen sooner is the page's own
    // optimistic one; a note of "__fail__" is refused to exercise rollback
    const slowly = () =>
      new Promise((resolve) => setTimeout(resolve, WRITE_DELAY_MS))
    if (url.pathname === '/api/v1/remote/agent.profile.model') {
      await slowly()
      const body = route.request().postDataJSON() as {
        profile: string
        model: string
      }
      writes.push(body)
      codexModel = body.model
      return json({ v: 1, ok: true })
    }
    if (url.pathname === '/api/v1/remote/agent.profile.settings') {
      const body = route.request().postDataJSON() as {
        profile: string
        note: string
        disabled: boolean
        permission?: string
        repo_permission?: { repo: string; permission: string }
      }
      await slowly()
      settingsWrites.push(body)
      if (body.note === '__fail__')
        return route.fulfill({
          status: 500,
          contentType: 'application/json',
          headers: { 'access-control-allow-origin': '*' },
          body: JSON.stringify({ ok: false, error: 'disk full' }),
        })
      const existing =
        body.profile in settings ? settings[body.profile] : undefined
      settings[body.profile] = {
        note: body.note,
        disabled: body.disabled,
        permission: body.permission ?? existing?.permission,
        repo_permissions: mergeRepoPermission(
          existing?.repo_permissions,
          body.repo_permission,
        ),
      }
      return json({ v: 1, ok: true })
    }
    return route.abort()
  })
  const page: Page = await context.newPage()
  for (let attempt = 0; attempt < 3; attempt++) {
    await page.goto(`${base}/zh/console/me/agents`)
    try {
      await page
        .locator('[data-agent-profile=codex]')
        .waitFor({ timeout: 6_000 })
      break
    } catch (error) {
      if (attempt === 2) throw error
    }
  }
  return {
    context,
    page,
    writes,
    settingsWrites,
    repoWrites,
    quotaReads: () => quotaReads,
  }
}

/** what agent_quota.go answers for {quota: true} */
function mockQuotas(): Record<string, unknown> {
  const now = Math.floor(Date.now() / 1000)
  return {
    codex: {
      source: 'statusline',
      at: now,
      windows: [
        { window: '5h', used_percent: 20, resets_at: now + 3600 },
        { window: '7d', used_percent: 82, resets_at: now + 86_400 },
      ],
    },
    claude_sub2api: {
      source: 'gateway',
      at: now,
      plan: 'team',
      today_requests: 3,
      today_usd: 0.2,
      last_error: 'API Error: 403 No active subscription found for this group',
      last_error_at: now - 3600,
      last_error_quota: true,
    },
  }
}
