// covers: web/src/security-headers.ts web/src/server.ts web/public/_headers
// covers: web/src/relay/csp-report.ts web/src/router.tsx
import { afterEach, describe, expect, it, vi } from 'vitest'

import { cspReportFetch } from '#/relay/csp-report'
import {
  CSP_NONCE_HEADER,
  SECURITY_HEADERS,
  withCspNonce,
  withSecurityHeaders,
} from '#/security-headers'

describe('console security headers', () => {
  it('locks framing, plugins, base and form targets on HTML pages', async () => {
    const page = withSecurityHeaders(
      new Response('<!doctype html><p>hi</p>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8', 'x-keep': '1' },
      }),
    )
    expect(page.headers.get('content-security-policy')).toContain(
      "frame-ancestors 'none'",
    )
    expect(page.headers.get('x-frame-options')).toBe('DENY')
    expect(page.headers.get('x-keep')).toBe('1')
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('hi')
  })

  it('leaves non-HTML responses alone', () => {
    const json = withSecurityHeaders(
      Response.json({ ok: true }, { headers: { 'x-keep': '1' } }),
    )
    expect(json.headers.get('content-security-policy')).toBeNull()
  })

  it('static files get the same set (public/_headers)', async () => {
    const { readFile } = await import('node:fs/promises')
    const headers = await readFile(
      new URL('../public/_headers', import.meta.url),
      'utf8',
    )
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      const line = headers
        .split('\n')
        .find((l) => l.trim().toLowerCase().startsWith(`${name}:`))
      expect(line?.split(': ').slice(1).join(': ').trim(), name).toBe(value)
    }
  })
})

describe('script-src nonce (enforced)', () => {
  it("blocks scripts without this response's nonce and reports them", () => {
    const page = withSecurityHeaders(
      new Response('<p>hi</p>', { headers: { 'content-type': 'text/html' } }),
      'abc123==',
    )
    // two policies on one header: the static set and the script policy
    const policy = page.headers.get('content-security-policy') ?? ''
    expect(policy).toContain("frame-ancestors 'none'")
    expect(policy).toContain("script-src 'self' 'nonce-abc123=='")
    expect(policy).toContain('report-uri /relay/csp-report')
    expect(page.headers.get('content-security-policy-report-only')).toBeNull()
    expect(page.headers.get('reporting-endpoints')).toBe(
      'csp="/relay/csp-report"',
    )
  })

  it('leaves the static set alone without a nonce', () => {
    const page = withSecurityHeaders(
      new Response('<p>hi</p>', { headers: { 'content-type': 'text/html' } }),
    )
    expect(page.headers.get('content-security-policy')).not.toContain('nonce')
  })

  it("hands the SSR handler a fresh nonce, never the client's", () => {
    const forged = new Request('https://wezdeck.example/zh/console', {
      headers: { [CSP_NONCE_HEADER]: 'attacker', accept: 'text/html' },
    })
    const a = withCspNonce(forged)
    const b = withCspNonce(forged)
    expect(a.request.headers.get(CSP_NONCE_HEADER)).toBe(a.nonce)
    expect(a.nonce).not.toBe('attacker')
    expect(a.nonce).not.toBe(b.nonce)
    expect(a.nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/)
    expect(a.request.headers.get('accept')).toBe('text/html')
  })
})

describe('/relay/csp-report', () => {
  afterEach(() => vi.restoreAllMocks())

  const post = (body: unknown, type = 'application/csp-report') =>
    cspReportFetch(
      new Request('https://wezdeck.example/relay/csp-report', {
        method: 'POST',
        headers: { 'content-type': type },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
    )

  it('logs report-uri and report-to violations without query strings', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    expect(
      (
        await post({
          'csp-report': {
            'effective-directive': 'script-src-elem',
            'blocked-uri': 'inline',
            'source-file': 'https://wezdeck.example/zh/console?token=secret',
            'line-number': 3,
          },
        })
      ).status,
    ).toBe(204)
    await post(
      [
        {
          type: 'csp-violation',
          body: {
            effectiveDirective: 'script-src-elem',
            blockedURL: 'https://evil.example/x.js?k=1',
            documentURL: 'https://wezdeck.example/zh/console/sessions',
          },
        },
        { type: 'deprecation', body: {} },
      ],
      'application/reports+json',
    )
    const rows = log.mock.calls.map(([line]) => JSON.parse(String(line)))
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      event: 'csp_violation',
      blocked: 'inline',
      source: 'https://wezdeck.example/zh/console',
      line: 3,
    })
    expect(rows[1].blocked).toBe('https://evil.example/x.js')
    expect(JSON.stringify(rows)).not.toContain('secret')
  })

  it('refuses non-POST, oversized and malformed bodies', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const get = await cspReportFetch(
      new Request('https://wezdeck.example/relay/csp-report'),
    )
    expect(get.status).toBe(405)
    expect((await post('x'.repeat(9000))).status).toBe(413)
    expect((await post('{not json')).status).toBe(400)
  })
})
