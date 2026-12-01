// Defence in depth for the console, which holds a device key that can sign
// any host write: no framing (clickjacking), no plugins, no <base> or form
// hijack, HTTPS only. script-src is not restricted yet: SSR hydration emits
// inline scripts, so that needs nonces first (docs/diagnostics.md open
// questions).
export const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy':
    "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'",
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'strict-transport-security': 'max-age=31536000',
}

export function withSecurityHeaders(response: Response): Response {
  const type = response.headers.get('content-type') ?? ''
  if (!type.includes('text/html')) return response
  const secured = new Response(response.body, response)
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    secured.headers.set(name, value)
  }
  return secured
}
