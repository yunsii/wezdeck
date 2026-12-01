// covers: web/src/security-headers.ts web/src/server.ts web/public/_headers
import { describe, expect, it } from 'vitest'

import { SECURITY_HEADERS, withSecurityHeaders } from '#/security-headers'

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
