// zod, configured once before any schema exists. jitless: zod v4 otherwise
// probes `Function('')` to decide whether to compile parsers, which is an
// eval under the console's CSP (security-headers.ts) — reported now, blocked
// once enforced. Import `z` from here, not from 'zod' (eslint enforces it).
import { z } from 'zod'

z.config({ jitless: true })

export { z }
