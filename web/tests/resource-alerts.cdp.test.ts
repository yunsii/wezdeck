// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/host-resource-alert.tsx web/src/features/host-resources.tsx web/src/features/host-resource-queries.ts web/src/features/wsl-process-load.tsx web/src/features/wsl-resource-trend.tsx web/src/features/console-shell.tsx
// covers: web/src/lib/resource-alerts.ts native/wezdeck-host/resource_push.go native/wezdeck-host/host_resources.go native/wezdeck-host/host_resource_history.go
// covers: web/src/features/wezdeck-processes.tsx native/wezdeck-host/wezdeck_processes.go
// covers: web/src/styles/deck.css web/src/features/disk-reclaim-control.tsx native/wezdeck-host/disk_reclaim.go
import { chromium } from '@playwright/test'
import type { BrowserContext, Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const stack = process.env.WEZDECK_TEST_STACK_DIR || ''
const shots = process.env.WEZDECK_RESOURCE_SHOTS || ''

async function assertResourceDetails(page: Page) {
  await assertUsedMeters(page)
  await assertDiskCap(page)
  await assertLastReclaim(page)
}

// A CLI shrink whose disk check failed, read fine by disk-guard afterwards:
// no task for this device, so the module shows the last run instead.
const lastReclaim = {
  phase: 'none',
  last: {
    origin: 'cli',
    kind: 'resize',
    phase: 'failed',
    failed_stage: 'checking_disk',
    error: 'the resized disk failed its check',
    updated_at: '2026-12-02T13:11:05+08:00',
  },
  disk: {
    heartbeat_at_ms: Date.parse('2026-12-02T13:20:00+08:00'),
    guest_size_bytes: 255 * 1024 ** 3,
    gap_bytes: 4 * 1024 ** 3,
  },
}

async function assertLastReclaim(page: Page) {
  const last = page.getByTestId('disk-reclaim-last')
  await last.waitFor()
  if (shots)
    await last
      .locator('xpath=..')
      .screenshot({ path: join(shots, 'disk-reclaim.png') })
  const text = await last.innerText()
  expect(text).toContain('缩容 · 命令行发起 · 失败于检查磁盘')
  expect(text).toContain('（之后磁盘读取正常）')
  // the disk read fine since, so the stale error is not repeated
  expect(text).not.toContain('the resized disk failed its check')
  expect(await page.getByTestId('disk-reclaim-gap').innerText()).toBe(
    '可压缩约 4 GiB，不值得为此重启',
  )
}

// 1007 GiB virtual cap above the 300 GiB host volume: shown as a warning.
async function assertDiskCap(page: Page) {
  const cap = page.getByTestId('wsl-disk-cap')
  expect(await cap.innerText()).toBe('虚拟盘上限 1007.0 GiB，超过所在磁盘容量')
  expect(await cap.getAttribute('class')).toContain('text-status-waiting')
}

async function assertUsedMeters(page: Page) {
  for (const id of [
    'system-disk',
    'wsl-disk',
    'wsl-headroom',
    'cpu',
    'memory',
    'swap',
  ]) {
    const meter = page.getByTestId(`resource-meter-${id}`)
    await meter.waitFor()
    const label = await meter.getAttribute('aria-label')
    expect(label).toContain('预警')
    expect(label).toContain('严重')
    expect(await meter.getByTestId('resource-current-marker').count()).toBe(1)
  }
  const usedPercent = async (id: string) =>
    page
      .getByTestId(`resource-meter-${id}`)
      .getByTestId('resource-current-fill')
      .evaluate((element) =>
        Number.parseFloat((element as HTMLElement).style.width),
      )
  expect(await usedPercent('system-disk')).toBeCloseTo(81.25)
  expect(await usedPercent('wsl-disk')).toBeCloseTo(92)
  expect(await usedPercent('wsl-headroom')).toBeCloseTo(78)
  expect(await usedPercent('wsl-disk')).toBeGreaterThan(
    await usedPercent('system-disk'),
  )
  expect(
    await page.getByTestId('resource-meter-wsl-headroom').innerText(),
  ).toContain('78.0%')
  expect(
    await page
      .getByTestId('resource-meter-system-disk')
      .getAttribute('aria-label'),
  ).toContain('预警 剩余 <10.0 GiB; 严重 剩余 ≤5.0 GiB')
  expect(
    await page
      .getByTestId('resource-meter-wsl-headroom')
      .getAttribute('aria-label'),
  ).toContain('预警 剩余 <10.0%; 严重 剩余 <5.0%')
  expect(
    await page.getByTestId('resource-meter-memory').getAttribute('aria-label'),
  ).toContain('预警 ≥85%; 严重 ≥93%')
  expect(await page.getByTestId('wsl-cpu-used').innerText()).toBe('81.2%')
  expect(await page.getByTestId('wsl-io-pressure').innerText()).toBe('2.4%')
  expect(await page.getByTestId('wsl-process-load').innerText()).toContain(
    'node',
  )
  expect(await page.getByTestId('wsl-process-load').innerText()).toContain(
    '83 ms',
  )
  expect(
    await page.getByTestId('wsl-trend-cpu').getAttribute('data-points'),
  ).toBe('2')
  await page.getByTestId('wsl-range-60').click()
  expect(
    await page.getByTestId('wsl-trend-cpu').getAttribute('data-points'),
  ).toBe('3')
  const cursor = page.getByTestId('wsl-trend-cursor')
  await cursor.focus()
  await page.keyboard.press('Home')
  expect(await page.getByTestId('wsl-trend-value-cpu').innerText()).toBe(
    '84.2%',
  )
}

// nothing on the resources page sticks out past its scroller
async function assertNoOverflow(page: Page) {
  const overflow = await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>('.vt-page')!
    const right = scroller.getBoundingClientRect().right
    return {
      width: scroller.clientWidth,
      scrollWidth: scroller.scrollWidth,
      elements: [...scroller.querySelectorAll<HTMLElement>('*')]
        .filter((element) => element.getBoundingClientRect().right > right + 1)
        .slice(0, 6)
        .map((element) =>
          `${element.tagName}.${element.className}`.slice(0, 100),
        ),
    }
  })
  expect(overflow.scrollWidth, JSON.stringify(overflow)).toBeLessThanOrEqual(
    overflow.width,
  )
}

function ownProcesses(now: number) {
  const item = (role: string, pid: number, rss: number) => ({
    role,
    pid,
    fds: 12,
    rss_mib: rss,
    threads: 27,
    level: 'ok',
  })
  return {
    sampled_at: now,
    level: 'ok',
    warn_fds: 1000,
    crit_fds: 4000,
    warn_rss_mib: 512,
    crit_rss_mib: 1024,
    items: [item('relay', 51, 55), item('local', 52, 44)],
  }
}

// The data changed on the host: reload once the persisted copy is past
// staleTime (2 s, query-provider.tsx) — a younger one is kept until the
// 30 s poll — and read the page with polls, since it paints that copy
// first and the refetch on mount lands a moment later (web-ux.md §7)
async function reloadFresh(page: Page) {
  await page.waitForTimeout(2_100)
  await page.reload()
}

// WezDeck's own process past its line (the local entry's socket leak,
// 2026-12-03): the banner names it, the resources page marks it; back to
// ok afterwards
async function assertOwnProcessAlert(
  page: Page,
  processes: ReturnType<typeof ownProcesses>,
) {
  const local = processes.items[1]
  processes.level = 'warn'
  Object.assign(local, { fds: 1200, level: 'warn' })
  await reloadFresh(page)
  const alert = page.getByTestId('global-resource-alert')
  await alert.waitFor()
  await expect
    .poll(() => alert.innerText())
    .toContain('WezDeck 本机入口：打开 1200 个文件，占用 44 MiB')
  const own = page.getByTestId('wezdeck-processes')
  await expect.poll(() => own.getAttribute('data-level')).toBe('warn')
  await expect.poll(() => own.innerText()).toContain('1200 个文件')
  processes.level = 'ok'
  Object.assign(local, { fds: 12, level: 'ok' })
}

function resourceHistory(now: number) {
  return [
    {
      sampled_at: now - 45 * 60_000,
      loadavg_1: 22,
      cpu_used_pct: 84.2,
      psi_cpu_some10: 31,
      psi_io_some10: 4,
      mem_used_pct: 50,
      swap_used_pct: 5,
      sample_duration_ms: 90,
    },
    {
      sampled_at: now - 10 * 60_000,
      loadavg_1: 10,
      cpu_used_pct: 51,
      psi_cpu_some10: 12,
      psi_io_some10: 1,
      mem_used_pct: 43,
      swap_used_pct: 5,
      sample_duration_ms: 83,
    },
    {
      sampled_at: now - 60_000,
      loadavg_1: 4,
      cpu_used_pct: 18.1,
      psi_cpu_some10: 2,
      psi_io_some10: 0.2,
      mem_used_pct: 42,
      swap_used_pct: 5,
      sample_duration_ms: 75,
    },
  ]
}

async function routeResources(
  context: BrowserContext,
  resource: Record<string, unknown>,
  history: ReturnType<typeof resourceHistory>,
) {
  await context.route('http://127.0.0.1:35791/**', async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    const args = JSON.parse(url.searchParams.get('args') ?? '{}') as {
      include_history?: boolean
    }
    const body =
      path === '/api/v1/health'
        ? {
            api_version: '1',
            instance_id: 'resource-alert-test',
            ready: true,
            uptime_ms: 60_000,
            capabilities: ['remote.read', 'wsl.status'],
            observed_at: new Date().toISOString(),
          }
        : path === '/api/v1/remote/host.resources'
          ? args.include_history
            ? { ...resource, history }
            : resource
          : path === '/api/v1/remote/disk.reclaim.status'
            ? lastReclaim
            : path === '/api/v1/wsl/status'
              ? { available: true, socket: '/tmp/test.sock', pid: 42 }
              : null
    if (!body) return route.abort()
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify(body),
    })
  })
}

describe.runIf(stack)('Global host resource alert', () => {
  it('stays visible across pages without covering the mobile tab bar', async () => {
    const browser = await chromium.launch()
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'zh-CN',
    })
    const now = Date.now()
    const resource = {
      sampled_at: now,
      system: {
        level: 'ok',
        mount: '/mnt/c',
        avail_bytes: 30 * 1024 ** 3,
        size_bytes: 160 * 1024 ** 3,
        warn_avail_gib: 10,
        crit_avail_gib: 5,
      },
      wsl: {
        level: 'ok',
        mount: '/mnt/d',
        avail_bytes: 24 * 1024 ** 3,
        size_bytes: 300 * 1024 ** 3,
        warn_avail_gib: 10,
        crit_avail_gib: 5,
      },
      headroom_pct: 22,
      warn_headroom_pct: 10,
      crit_headroom_pct: 5,
      vhdx_bytes: 240 * 1024 ** 3,
      guest_size_bytes: 1007 * 1024 ** 3,
      gap_bytes: 40 * 1024 ** 3,
      memory: {
        sampled_at: now,
        level: 'ok',
        used_pct: 42,
        total_mib: 44 * 1024,
        swap_used_pct: 0,
        swap_total_mib: 4096,
        warn_pct: 85,
        crit_pct: 93,
        swap_warn_pct: 70,
        swap_crit_pct: 90,
        pressure_axis: 'memory',
        loadavg_1: 1,
        load_level: 'ok',
        load_warn: 8,
        load_crit: 16,
        cpus: 20,
        cpu_used_pct: 81.2,
        psi_cpu_some10: 14.5,
        psi_io_some10: 2.4,
        psi_memory_some10: 0.8,
        sample_duration_ms: 83,
        top_cpu: [{ pid: 42, cpu_pct: 125.3, comm: 'node' }],
        top_memory: [{ pid: 43, memory_pct: 8.7, comm: 'tsgo' }],
      },
      processes: ownProcesses(now),
    }
    const history = resourceHistory(now)
    await routeResources(context, resource, history)
    const page = await context.newPage()
    const alert = page.getByTestId('global-resource-alert')
    try {
      if (shots) mkdirSync(shots, { recursive: true })
      await page.goto(`${base}/zh/console/sessions`)
      await page.getByTestId('keys-entry').waitFor({ timeout: 20_000 })
      expect(await alert.count()).toBe(0)

      resource.memory.level = 'crit'
      resource.memory.used_pct = 94
      await reloadFresh(page)
      await alert.waitFor({ timeout: 15_000 })
      await expect.poll(() => alert.getAttribute('data-level')).toBe('crit')
      await expect.poll(() => alert.innerText()).toContain('WSL 内存')
      if (shots)
        await page.screenshot({ path: join(shots, 'resource-desktop.png') })

      resource.memory.level = 'ok'
      resource.memory.load_level = 'warn'
      resource.memory.loadavg_1 = 12
      await page.setViewportSize({ width: 390, height: 844 })
      await page.waitForTimeout(2_100) // past staleTime, see reloadFresh
      await page.goto(`${base}/zh/console/collab`)
      await alert.waitFor({ timeout: 15_000 })
      // measured at rest: the strip slides open (global-banner.tsx)
      await page
        .locator('[data-testid=global-banner]:not([data-sliding])')
        .waitFor()
      if (shots)
        await page.screenshot({ path: join(shots, 'resource-mobile.png') })
      await expect.poll(() => alert.innerText()).toContain('WSL CPU 负载')
      const actionInsets = await alert.getByRole('link').evaluate((link) => {
        const banner = link.closest('[data-testid="global-resource-alert"]')!
        const button = link.getBoundingClientRect()
        const pill = link
          .querySelector('.deck-notice-action')!
          .getBoundingClientRect()
        const box = banner.getBoundingClientRect()
        return {
          top: button.top - box.top,
          bottom: box.bottom - button.bottom,
          right: box.right - button.right,
          height: button.height,
          visualHeight: pill.height,
        }
      })
      expect(actionInsets.top).toBeGreaterThanOrEqual(6)
      expect(actionInsets.bottom).toBeGreaterThanOrEqual(6)
      expect(actionInsets.right).toBeGreaterThanOrEqual(16)
      expect(actionInsets.height).toBeGreaterThanOrEqual(40)
      expect(actionInsets.visualHeight).toBeLessThanOrEqual(30)
      const bar = await alert.boundingBox()
      const tabs = await page.locator('.tabbar-vt').boundingBox()
      expect((bar?.y ?? 0) + (bar?.height ?? 0)).toBeLessThanOrEqual(
        tabs?.y ?? 0,
      )
      const radius = await page
        .locator('.tabbar-vt')
        .evaluate((el) => getComputedStyle(el).borderTopLeftRadius)
      // the shell's top row (global-banner.tsx); the tab bar stays square
      expect([bar?.y, radius]).toEqual([0, '0px'])
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true)
      await alert.getByRole('link').focus()
      await page.keyboard.press('Enter')
      await page.waitForURL('**/zh/console/host/resources#resource-cpu')
      await alert.waitFor()
      await expect
        .poll(() =>
          page.locator('#resource-cpu').evaluate((tile) => {
            const box = tile.getBoundingClientRect()
            return box.top >= 0 && box.top < innerHeight
          }),
        )
        .toBe(true)
      await assertResourceDetails(page)
      const previousThreshold = await page
        .getByTestId('resource-meter-system-disk')
        .locator('.relative > span')
        .first()
        .getAttribute('style')
      resource.system.warn_avail_gib = 12
      await reloadFresh(page)
      await page.getByTestId('resource-meter-system-disk').waitFor()
      // a reload paints the persisted copy first (web-ux.md §7 cache
      // tiers), then the refetch on mount brings the new threshold
      await expect
        .poll(() =>
          page
            .getByTestId('resource-meter-system-disk')
            .locator('.relative > span')
            .first()
            .getAttribute('style'),
        )
        .not.toBe(previousThreshold)
      await expect
        .poll(() =>
          page
            .getByTestId('resource-meter-system-disk')
            .getAttribute('aria-label'),
        )
        .toContain('预警 剩余 <12.0 GiB')
      await page.setViewportSize({ width: 1280, height: 800 })
      if (shots)
        await page.screenshot({
          path: join(shots, 'resource-thresholds-desktop.png'),
          fullPage: true,
        })
      await page.setViewportSize({ width: 390, height: 844 })
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true)
      if (shots)
        await page.screenshot({
          path: join(shots, 'resource-thresholds-mobile.png'),
          fullPage: true,
        })
      await page.getByTestId('resource-meter-swap').scrollIntoViewIfNeeded()
      expect(await page.getByTestId('resource-meter-swap').isVisible()).toBe(
        true,
      )
      if (shots)
        await page.screenshot({
          path: join(shots, 'resource-thresholds-mobile-bottom.png'),
        })
      await assertNoOverflow(page)

      resource.memory.level = 'ok'
      resource.memory.load_level = 'ok'
      resource.system.level = 'warn'
      await reloadFresh(page)
      await alert.waitFor()
      await expect.poll(() => alert.getAttribute('data-level')).toBe('warn')

      resource.system.level = 'ok'
      resource.memory.level = 'crit'
      resource.memory.used_pct = 50
      resource.memory.swap_used_pct = 95
      resource.memory.pressure_axis = 'swap'
      await reloadFresh(page)
      await alert.waitFor()
      await expect.poll(() => alert.innerText()).toContain('WSL 交换空间')

      resource.memory.level = 'ok'
      await assertOwnProcessAlert(page, resource.processes)

      resource.sampled_at = now - 14 * 60_000
      resource.memory.sampled_at = now - 91_000
      await reloadFresh(page)
      await alert.waitFor()
      await expect.poll(() => alert.getAttribute('data-level')).toBe('unknown')
    } finally {
      await context.close()
      await browser.close()
    }
  }, 90_000)
})
