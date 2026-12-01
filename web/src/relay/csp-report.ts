// /relay/csp-report: where browsers send Content-Security-Policy violations
// (security-headers.ts, report-uri / report-to). No token — browsers send
// these on their own — so it never touches the relay object, reads at most
// 8 KB, and logs only the directive and where the blocked script came from
// (origin + path, no query): enough to tell a missing nonce from an attack
// before the policy is enforced. Cloudflare's per-IP rate limit covers abuse.
import { logRelayEvent } from './auth'

const MAX_BODY = 8 * 1024

function shortUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw) return ''
  try {
    const u = new URL(raw)
    return `${u.origin}${u.pathname}`.slice(0, 200)
  } catch {
    // 'inline', 'eval', 'self' and other keywords
    return raw.slice(0, 40)
  }
}

type Violation = Record<string, unknown>

// report-uri sends {"csp-report": {...kebab-case}}; report-to sends
// [{type: "csp-violation", body: {...camelCase}}]
function violations(payload: unknown): Array<Violation> {
  if (Array.isArray(payload)) {
    return payload
      .filter((r) => r && typeof r === 'object' && r.type === 'csp-violation')
      .map((r) => (r.body ?? {}) as Violation)
  }
  if (payload && typeof payload === 'object' && 'csp-report' in payload) {
    return [(payload as { 'csp-report': Violation })['csp-report']]
  }
  return []
}

export async function cspReportFetch(request: Request): Promise<Response> {
  if (request.method !== 'POST') return new Response(null, { status: 405 })
  const length = Number(request.headers.get('content-length') ?? '0')
  if (length > MAX_BODY) return new Response(null, { status: 413 })
  let payload: unknown
  try {
    const text = await request.text()
    if (text.length > MAX_BODY) return new Response(null, { status: 413 })
    payload = JSON.parse(text)
  } catch {
    return new Response(null, { status: 400 })
  }
  for (const v of violations(payload).slice(0, 10)) {
    logRelayEvent('csp_violation', {
      directive: String(
        v.effectiveDirective ?? v['effective-directive'] ?? '',
      ).slice(0, 40),
      blocked: shortUrl(v.blockedURL ?? v['blocked-uri']),
      source: shortUrl(v.sourceFile ?? v['source-file']),
      line: Number(v.lineNumber ?? v['line-number'] ?? 0) || undefined,
      page: shortUrl(v.documentURL ?? v['document-uri']),
      disposition: String(v.disposition ?? '').slice(0, 10),
    })
  }
  return new Response(null, { status: 204 })
}
