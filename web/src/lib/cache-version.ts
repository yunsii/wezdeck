// The on-disk query cache's version (lib/query-provider). Restoring a cache
// written under another version drops it whole, so bump this only when what
// was persisted can no longer be read by this build: a persisted reply
// (session list, conversation, collab reads…) renamed or retyped a field, or
// the conversation merge (lib/session-cache) changed meaning. An added field
// or any other code change keeps it — the cache is refreshed after it opens.
// tests/cache-version.unit.test.ts flags edits to the session shapes so the
// question gets asked. (Until 2026-12-03 the version was a hash of the whole
// runtime contract, which wiped every cached conversation on most releases.)
export const CACHE_VERSION = 'v1'
