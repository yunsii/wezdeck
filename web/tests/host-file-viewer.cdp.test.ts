// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/host-file-sheet.tsx web/src/features/host-file-body.tsx
// covers: web/src/features/host-file-context.tsx web/src/features/mermaid-block.tsx
// covers: web/src/features/chat-markdown.tsx web/src/features/doc-code-block.tsx
// covers: web/src/components/ui/sheet.tsx
// covers: web/src/features/chat-tools.tsx web/src/components/ui/disclosure.tsx
// covers: web/src/features/code-lines.tsx web/src/features/code-review.tsx
// covers: native/wezdeck-host/session_file.go native/wezdeck-host/agent_agy.go
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import type { Browser, Locator, Page } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const token = process.env.WEZDECK_REMOTE_TOKEN || 'dev-client-token'
const attention = process.env.WEZDECK_TEST_ATTENTION ?? ''
const devicesFile = process.env.WEZDECK_TEST_DEVICES ?? ''
const room = process.env.WEZDECK_REMOTE_ROOM ?? ''
const roomQuery = room ? `&room=${room}` : ''

// The second diagram in design-plan.md: HTML labels survive mermaid's own
// sanitizer and sanitizeMermaidSvg (mermaid-block.tsx), and its injection
// probes (an onerror image, a javascript: link) neither stay nor run.
async function expectMermaidProbe(page: Page, sheet: Locator) {
  const probe = sheet.getByTestId('mermaid-svg').nth(1)
  await probe.waitFor({ timeout: 15_000 })
  const state = await probe.evaluate((box) => ({
    labels: box.querySelectorAll('foreignObject').length,
    bold: box.querySelector('foreignObject b')?.textContent ?? '',
    lineBreaks: box.querySelectorAll('foreignObject br').length,
    text: box.textContent,
    handlers: box.querySelectorAll('[onerror], [onclick], [onload]').length,
    jsLinks: [...box.querySelectorAll('a')].filter((a) =>
      /^\s*javascript:/i.test(a.getAttribute('href') ?? ''),
    ).length,
    scripts: box.querySelectorAll('script').length,
  }))
  expect(state.labels).toBeGreaterThanOrEqual(4)
  expect(state.bold).toBe('粗体标签')
  expect(state.lineBreaks).toBeGreaterThanOrEqual(1)
  for (const text of [
    '子图标题',
    '第二行',
    '中文长标签',
    '注入探针',
    '链接探针',
  ])
    expect(state.text).toContain(text)
  expect(state.handlers).toBe(0)
  expect(state.jsLinks).toBe(0)
  expect(state.scripts).toBe(0)
  await probe
    .getByText('链接探针')
    .click({ force: true })
    .catch(() => {})
  expect(
    await page.evaluate(
      () => (window as unknown as { __wdPwned?: number }).__wdPwned,
    ),
  ).toBeUndefined()
}

// A review comment on line 3 of the open code file waits in the sheet's
// tray (code-review.tsx).
async function commentOnLine(sheet: Locator, codeView: Locator) {
  await codeView.locator('[data-line="3"]').click()
  await codeView.locator('[data-review-write]').click()
  await codeView.getByRole('textbox').fill('模板字符串换成拼接')
  await codeView.locator('[data-review-add]').click()
  await codeView.locator('[data-review-comment]').waitFor()
  await expect
    .poll(() => sheet.getByTestId('review-tray').innerText())
    .toContain('1 条评论')
}

// Still waiting above the composer once the sheet closed: 发到会话 adds it
// to the draft and empties the tray.
async function sendReviewFromPage(page: Page) {
  // still waiting above the composer: 发到会话 adds it to the draft
  const tray = page.getByTestId('review-tray')
  await tray.locator('[data-review-send]').click()
  await expect
    .poll(() => page.locator('#session-composer').inputValue())
    .toContain('sample.ts:3')
  expect(await page.locator('#session-composer').inputValue()).toContain(
    '模板字符串换成拼接',
  )
  expect(await tray.count()).toBe(0)
}

function createSessionFixture() {
  const sessionId = `cdp-file-${Date.now().toString(36)}`
  const socketDir = mkdtempSync(join(tmpdir(), 'wd-file-tmux-'))
  const socket = join(socketDir, 'sock')
  const workDir = mkdtempSync(join(tmpdir(), 'wd-file-repo-'))
  const brainDir = join(
    homedir(),
    '.gemini',
    'antigravity-cli',
    'brain',
    sessionId,
  )
  const logsDir = join(brainDir, '.system_generated', 'logs')
  const artifactPath = join(brainDir, 'design-plan.md')
  const codePath = join(workDir, 'sample.ts')
  const tmux = (...args: Array<string>) =>
    execFileSync('tmux', ['-S', socket, ...args]).toString()

  mkdirSync(logsDir, { recursive: true })
  writeFileSync(
    codePath,
    [
      'export const first = 1',
      'export function greet(name: string) {',
      '  return `hello ${name}`',
      '}',
    ].join('\n'),
  )
  writeFileSync(
    artifactPath,
    [
      '# Remote Plan Viewer',
      '',
      '> Summary callout for testing fullscreen document typography.',
      '',
      '## 1. Architecture',
      '',
      '### 1.1 Wide Diagram',
      '',
      '```mermaid',
      'flowchart LR',
      '  A["Web PWA Fullscreen Reader"] --> B["Cloudflare HostRelay Durable Object"] --> C["WSL wezdeck-host session.file"] --> D["Local Artifact & Workspace Files"] --> E["Sanitized Markdown + Mermaid"]',
      '```',
      '',
      '| Column A | Column B | Column C | Column D |',
      '| --- | --- | --- | --- |',
      '| Alpha detail cell with longer descriptive text | Beta detail cell with longer descriptive text | Gamma detail cell | Delta detail cell |',
      '',
      // HTML labels must keep rendering through the extra sanitizer pass;
      // the last two labels are injection probes that must not execute
      '```mermaid',
      'flowchart TD',
      '  subgraph S["子图标题"]',
      '    P1["<b>粗体标签</b><br/>第二行"] --> P2["这是一个很长很长的中文长标签用于验证换行显示"]',
      '  end',
      '  P2 --> P3["<img src=x onerror=window.__wdPwned=1>注入探针"]',
      '  P3 --> P4["<a href=\'javascript:window.__wdPwned=2\'>链接探针</a>"]',
      '```',
      '',
      '```ts',
      'export const mode = "fullscreen"',
      '```',
      '',
      '## 2. Code Reference',
      '',
      `See [sample.ts](file://${codePath}#L2-L3) for details.`,
      '',
    ].join('\n'),
  )

  const transcriptLines = [
    JSON.stringify({
      type: 'USER_INPUT',
      content: '<USER_REQUEST>\nShow me the plan\n</USER_REQUEST>',
      created_at: '2026-11-27T16:40:00Z',
    }),
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      content: '',
      created_at: '2026-11-27T16:40:05Z',
      tool_calls: [
        {
          name: 'write_file',
          args: {
            Path: artifactPath,
            Content: '# Remote Plan Viewer\n',
            ArtifactMetadata: {
              UserFacing: true,
              RequestFeedback: true,
              Summary: 'Design proposal with Mermaid diagram and code link',
            },
          },
        },
      ],
    }),
    JSON.stringify({
      type: 'GENERIC',
      content: 'Created file.',
      created_at: '2026-11-27T16:40:06Z',
    }),
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      content: `Plan ready at [design-plan.md](file://${artifactPath}).`,
      created_at: '2026-11-27T16:40:07Z',
    }),
    // agents usually cite files as a bare path in inline code
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      content: `Edited \`${codePath}:2\` and left \`npm test\` as is.`,
      created_at: '2026-11-27T16:40:08Z',
    }),
  ]
  writeFileSync(
    join(logsDir, 'transcript_full.jsonl'),
    `${transcriptLines.join('\n')}\n`,
  )

  tmux('new-session', '-d', '-s', 'demo', '-c', workDir, 'cat')
  const pane = tmux('display-message', '-p', '-t', 'demo', '#{pane_id}').trim()
  tmux('set-option', '-p', '-t', pane, '@wezterm_pane_role', 'agent-cli:agy')
  writeFileSync(
    attention,
    JSON.stringify({
      entries: {
        [sessionId]: {
          session_id: sessionId,
          tmux_socket: socket,
          tmux_session: 'demo',
          tmux_pane: pane,
          status: 'done',
          ts: Date.now(),
          last_user_prompt: 'Show me the plan',
          agent_name: 'agy',
        },
      },
      recent: [],
    }),
  )

  return {
    sessionId,
    codePath,
    artifactPath,
    cleanup() {
      try {
        tmux('kill-server')
      } catch {
        // already stopped
      }
      rmSync(brainDir, { recursive: true, force: true })
      rmSync(workDir, { recursive: true, force: true })
      rmSync(socketDir, { recursive: true, force: true })
    },
  }
}

async function collectAnimatedLayerReasons(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  const layers = new Map<
    string,
    { width: number; height: number; backendNodeId?: number }
  >()
  cdp.on(
    'LayerTree.layerTreeDidChange',
    (ev: {
      layers?: Array<{
        layerId: string
        width: number
        height: number
        backendNodeId?: number
      }>
    }) => {
      layers.clear()
      for (const l of ev.layers ?? []) layers.set(l.layerId, l)
    },
  )
  await cdp.send('LayerTree.enable')
  await page.waitForTimeout(80)
  const animated: Array<{
    layerId: string
    node?: string
    reasons: Array<string>
  }> = []
  for (const [layerId, info] of layers) {
    try {
      const { compositingReasonIds } = (await cdp.send(
        'LayerTree.compositingReasons',
        { layerId },
      )) as { compositingReasonIds: Array<string> }
      const hit = compositingReasonIds.filter(
        (r) =>
          r === 'ActiveOpacityAnimation' || r === 'ActiveTransformAnimation',
      )
      if (hit.length > 0) {
        let node: string | undefined
        if (info.backendNodeId) {
          try {
            const desc = (await cdp.send('DOM.describeNode', {
              backendNodeId: info.backendNodeId,
            })) as {
              node: { nodeName: string; attributes?: Array<string> }
            }
            const attrs = desc.node.attributes ?? []
            const clsIdx = attrs.indexOf('class')
            const cls = clsIdx >= 0 ? attrs[clsIdx + 1] : ''
            node = `${desc.node.nodeName.toLowerCase()}${cls ? `.${cls.slice(0, 60)}` : ''}`
          } catch {
            // Best-effort node description
          }
        }
        animated.push({ layerId, node, reasons: hit })
      }
    } catch {
      // Layer detached while iterating
    }
  }
  await cdp.detach()
  return animated
}

describe.runIf(attention && devicesFile)(
  'Host file / Artifact viewer over relay',
  () => {
    let browser: Browser | undefined
    let fixture: ReturnType<typeof createSessionFixture> | undefined

    beforeAll(async () => {
      fixture = createSessionFixture()
      browser = await chromium.launch()
    })

    afterAll(async () => {
      await browser?.close()
      fixture?.cleanup()
    })

    it('opens fullscreen viewer on desktop, fits wide Mermaid diagram without overflow, follows nested link, and quotes', async () => {
      if (!browser || !fixture) throw new Error('fixture not ready')
      const viewport = { width: 1280, height: 800 }
      const context = await browser.newContext({ viewport, locale: 'zh-CN' })
      const page = await context.newPage()
      await page.goto(
        `${base}/zh/console/sessions/${fixture.sessionId}?remote=1#pair=${encodeURIComponent(token)}${roomQuery}`,
      )

      const card = page.getByTestId('artifact-card')
      await card.waitFor({ timeout: 20_000 })
      expect(await card.innerText()).toContain('design-plan.md')
      expect(await card.innerText()).toContain(
        'Design proposal with Mermaid diagram and code link',
      )

      await page.getByTestId('host-file-link').first().waitFor({
        timeout: 10_000,
      })

      // Track unexpected layout shifts and main-thread longtasks across the
      // full modal lifecycle (open -> nested code hop -> back -> close).
      await page.evaluate(() => {
        const w = window as unknown as {
          __wdCls?: number
          __wdClsSources?: Array<string>
          __wdMaxLongtask?: number
        }
        w.__wdCls = 0
        w.__wdClsSources = []
        w.__wdMaxLongtask = 0
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries() as Array<
            PerformanceEntry & {
              hadRecentInput?: boolean
              value?: number
              sources?: Array<{ node?: Element | null }>
            }
          >) {
            if (!entry.hadRecentInput && entry.value) {
              w.__wdCls = (w.__wdCls ?? 0) + entry.value
              for (const s of entry.sources ?? []) {
                const el = s.node
                if (el) {
                  w.__wdClsSources?.push(
                    `${el.tagName.toLowerCase()}[${el.getAttribute('data-testid') || el.className.toString().slice(0, 40)}]`,
                  )
                }
              }
            }
          }
        }).observe({ type: 'layout-shift', buffered: false })
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            w.__wdMaxLongtask = Math.max(w.__wdMaxLongtask ?? 0, entry.duration)
          }
        }).observe({ type: 'longtask', buffered: false })
      })

      await card.getByTestId('artifact-open').click()
      const sheet = page.getByTestId('host-file-sheet')
      await sheet.waitFor({ timeout: 10_000 })

      const sheetBox = await sheet.boundingBox()
      expect(sheetBox).not.toBeNull()
      expect(sheetBox!.width).toBeGreaterThanOrEqual(viewport.width - 2)
      expect(sheetBox!.height).toBeGreaterThanOrEqual(viewport.height - 2)

      await sheet.getByTestId('host-file-markdown').waitFor({ timeout: 15_000 })
      const mermaidBox = sheet.getByTestId('mermaid-svg').first()
      await mermaidBox.waitFor({ timeout: 15_000 })
      expect(await mermaidBox.locator('svg').count()).toBe(1)

      await expectMermaidProbe(page, sheet)

      // Allow the 200 ms enter glide to settle and assert zero lingering
      // animated GPU layers remain on the viewer or title bar.
      await page.waitForTimeout(260)
      expect(await collectAnimatedLayerReasons(page)).toEqual([])

      const metrics = await page.evaluate(() => {
        const s = document.querySelector('[data-testid="host-file-sheet"]')!
        const scroller = s.querySelector<HTMLElement>('.overflow-y-auto')!
        const mWrap = s.querySelector('[data-testid="mermaid-svg"]')!
        const svg = mWrap.querySelector('svg')!
        const h1 = s.querySelector('article h1')
        const h2 = s.querySelector('article h2')
        const h3 = s.querySelector('article h3')
        return {
          sheetOverflow: s.scrollWidth - s.clientWidth,
          scrollerTop: scroller.getBoundingClientRect().top,
          svgWidth: svg.getBoundingClientRect().width,
          wrapWidth: mWrap.getBoundingClientRect().width,
          h1Size: h1 ? parseFloat(getComputedStyle(h1).fontSize) : 0,
          h2Size: h2 ? parseFloat(getComputedStyle(h2).fontSize) : 0,
          h3Size: h3 ? parseFloat(getComputedStyle(h3).fontSize) : 0,
        }
      })
      expect(metrics.sheetOverflow).toBeLessThanOrEqual(1)
      expect(Number.isInteger(metrics.scrollerTop)).toBe(true)
      expect(metrics.scrollerTop).toBeGreaterThanOrEqual(64)
      expect(metrics.svgWidth).toBeGreaterThan(100)
      expect(metrics.svgWidth).toBeLessThanOrEqual(metrics.wrapWidth + 1)
      expect(metrics.h1Size).toBeGreaterThan(metrics.h2Size)
      expect(metrics.h2Size).toBeGreaterThan(metrics.h3Size)

      const openStats = await page.evaluate(() => {
        const w = window as unknown as {
          __wdCls?: number
          __wdClsSources?: Array<string>
          __wdMaxLongtask?: number
        }
        const sheetShifted = (w.__wdClsSources ?? []).some((s) =>
          s.includes('host-file-sheet'),
        )
        // Reset CLS window before the nested code file hop -> back -> close
        // (Mermaid's intrinsic async SVG height only happens during markdown load).
        w.__wdCls = 0
        w.__wdClsSources = []
        return { sheetShifted }
      })
      expect(openStats.sheetShifted).toBe(false)

      await sheet.getByTestId('host-file-link').click()
      const codeView = sheet.getByTestId('host-file-code')
      await codeView.waitFor({ timeout: 15_000 })
      expect(
        await codeView
          .locator('[data-line="2"][data-highlighted="true"]')
          .count(),
      ).toBe(1)
      expect(
        await codeView
          .locator('[data-line="3"][data-highlighted="true"]')
          .count(),
      ).toBe(1)
      await commentOnLine(sheet, codeView)

      await sheet.getByRole('button', { name: '返回' }).click()
      await sheet.getByTestId('host-file-markdown').waitFor({ timeout: 10_000 })
      await sheet.getByTestId('host-file-quote').click()
      await sheet.waitFor({ state: 'hidden', timeout: 5_000 })
      await expect
        .poll(() => page.locator('#session-composer').inputValue())
        .toContain('design-plan.md')
      await sendReviewFromPage(page)

      const motionStats = await page.evaluate(() => {
        const w = window as unknown as {
          __wdCls?: number
          __wdClsSources?: Array<string>
          __wdMaxLongtask?: number
        }
        return {
          cls: w.__wdCls ?? 0,
          clsSources: w.__wdClsSources ?? [],
          maxLongtask: w.__wdMaxLongtask ?? 0,
        }
      })
      expect(motionStats.clsSources).toEqual([])
      expect(motionStats.cls).toBeLessThan(0.001)
      expect(motionStats.maxLongtask).toBeLessThan(180)

      await context.close()
    }, 60_000)

    it('renders fullscreen on mobile (390x844) with zero Mermaid or document horizontal overflow, and links inline-code paths', async () => {
      if (!browser || !fixture) throw new Error('fixture not ready')
      const viewport = { width: 390, height: 844 }
      const context = await browser.newContext({ viewport, locale: 'zh-CN' })
      const page = await context.newPage()
      await page.goto(
        `${base}/zh/console/sessions/${fixture.sessionId}?remote=1#pair=${encodeURIComponent(token)}${roomQuery}`,
      )

      const card = page.getByTestId('artifact-card')
      await card.waitFor({ timeout: 20_000 })
      // a file cited as a bare path in inline code is a host file link too;
      // prose code next to it stays plain
      const inlinePath = page.locator(
        `[data-testid="host-file-link"][data-host-file="${fixture.codePath}"]`,
      )
      await inlinePath.waitFor({ timeout: 10_000 })
      expect(await inlinePath.innerText()).toContain('sample.ts:2')
      expect(await page.locator('code', { hasText: 'npm test' }).count()).toBe(
        1,
      )
      // a changed-file chip under a tool run opens that file, without
      // folding the run open
      const chip = page.locator(`[data-tool-file="${fixture.artifactPath}"]`)
      await chip.waitFor({ timeout: 10_000 })
      await chip.click()
      const chipSheet = page.getByTestId('host-file-sheet')
      await chipSheet.waitFor({ timeout: 10_000 })
      expect(await chipSheet.innerText()).toContain('design-plan.md')
      await page.keyboard.press('Escape')
      await chipSheet.waitFor({ state: 'hidden', timeout: 5_000 })
      expect(await page.locator('.tool-run [data-panel-open]').count()).toBe(0)

      await card.getByTestId('artifact-open').click()

      const sheet = page.getByTestId('host-file-sheet')
      await sheet.waitFor({ timeout: 10_000 })
      await sheet
        .getByTestId('mermaid-svg')
        .first()
        .waitFor({ timeout: 15_000 })

      const mobileMetrics = await page.evaluate(() => {
        const s = document.querySelector('[data-testid="host-file-sheet"]')!
        const sRect = s.getBoundingClientRect()
        const mWrap = s.querySelector('[data-testid="mermaid-svg"]')!
        const svg = mWrap.querySelector('svg')!
        return {
          sheetWidth: sRect.width,
          sheetHeight: sRect.height,
          sheetOverflow: s.scrollWidth - s.clientWidth,
          svgWidth: svg.getBoundingClientRect().width,
          wrapWidth: mWrap.getBoundingClientRect().width,
        }
      })
      expect(mobileMetrics.sheetWidth).toBeGreaterThanOrEqual(
        viewport.width - 2,
      )
      expect(mobileMetrics.sheetHeight).toBeGreaterThanOrEqual(
        viewport.height - 2,
      )
      expect(mobileMetrics.sheetOverflow).toBeLessThanOrEqual(1)
      expect(mobileMetrics.svgWidth).toBeGreaterThan(100)
      expect(mobileMetrics.svgWidth).toBeLessThanOrEqual(
        mobileMetrics.wrapWidth + 1,
      )

      await context.close()
    }, 60_000)
  },
)
