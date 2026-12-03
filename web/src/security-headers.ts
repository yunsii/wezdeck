// Defence in depth for the console, which holds a device key that can sign
// any host write: no framing (clickjacking), no plugins, no <base> or form
// hijack, HTTPS only. Scripts: every inline script SSR emits carries a
// per-request nonce (router.tsx ssr.nonce), and `script-src 'self'
// 'nonce-…'` is enforced since 2026-12-03 (report-only from 12-01 logged no
// violation): an injected script does not run, and a blocked one still
// reports to /relay/csp-report (category=relay event=csp_violation).
// Static files (public/_headers) get the static set only — no nonce there.
// The two CSP values are separate headers, and a browser applies both.
export const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy':
    "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'",
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'strict-transport-security': 'max-age=31536000',
}

/** Internal request header carrying the nonce from server.ts to the router. */
export const CSP_NONCE_HEADER = 'x-wezdeck-csp-nonce'
export const CSP_REPORT_PATH = '/relay/csp-report'

export function createCspNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return btoa(String.fromCharCode(...bytes))
}

export function scriptPolicy(nonce: string): string {
  return `script-src 'self' 'nonce-${nonce}'; report-uri ${CSP_REPORT_PATH}; report-to csp`
}

export function withSecurityHeaders(
  response: Response,
  nonce?: string,
): Response {
  const type = response.headers.get('content-type') ?? ''
  if (!type.includes('text/html')) return response
  const secured = new Response(response.body, response)
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    secured.headers.set(name, value)
  }
  if (nonce) {
    secured.headers.append('content-security-policy', scriptPolicy(nonce))
    secured.headers.set('reporting-endpoints', `csp="${CSP_REPORT_PATH}"`)
  }
  return secured
}

/**
 * The request the SSR handler sees: a fresh nonce in CSP_NONCE_HEADER (any
 * value the client sent under that name is dropped first).
 */
export function withCspNonce(request: Request): {
  request: Request
  nonce: string
} {
  const nonce = createCspNonce()
  const headers = new Headers(request.headers)
  headers.set(CSP_NONCE_HEADER, nonce)
  return { request: new Request(request, { headers }), nonce }
}
