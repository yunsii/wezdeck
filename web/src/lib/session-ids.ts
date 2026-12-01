// WezDeck sessions (docs/session-identity.md): the host lists each Web row
// with `wd_session`, a stable id that survives /new, /clear, restarts and
// pending → real ids; the agent id is only the session's current chat. A
// session is named after its first chat, so a single-chat session keeps the
// id it always had. The Web keys rows, URLs, drafts and optimistic state on
// the session id: hostRead maps the ids in the replies that carry them, and
// the host resolves a session id in every request. `focus.session_id` stays
// an agent id (the local Runtime's 在终端中打开 needs the pane's own id).

const chatToSession = new Map<string, string>()
const sessions = new Set<string>()

/** A WezDeck session id the host has listed (not merely an agent id). */
export function isWDSessionId(id: string | undefined): id is string {
  return Boolean(id && sessions.has(id))
}

/** The session holding this agent id, when the host has said so. */
export function sessionIdFor(id: string): string
export function sessionIdFor(id: string | undefined): string | undefined
export function sessionIdFor(id: string | undefined) {
  if (!id) return id
  return chatToSession.get(id) ?? id
}

function remember(chat: unknown, session: unknown) {
  if (typeof session !== 'string' || !session) return
  sessions.add(session)
  if (typeof chat === 'string' && chat !== session) {
    chatToSession.set(chat, session)
  }
}

type Mutable = Record<string, unknown>

function asRecords(value: unknown): Array<Mutable> {
  return Array.isArray(value)
    ? value.filter((v): v is Mutable => Boolean(v) && typeof v === 'object')
    : []
}

function mapRecordSessionIds(records: unknown) {
  for (const rec of asRecords(records)) {
    if (typeof rec.session_id === 'string')
      rec.session_id = sessionIdFor(rec.session_id)
  }
}

/**
 * Rewrites agent ids to session ids in a host reply, in place. A detail read
 * of an earlier chat (`chat` in the request) keeps its agent id: it is that
 * chat, not the session's live row.
 */
export function mapSessionIds(
  action: string,
  args: Record<string, unknown>,
  result: unknown,
) {
  if (!result || typeof result !== 'object') return result
  const r = result as Mutable
  switch (action) {
    case 'sessions': {
      for (const card of asRecords(r.sessions)) {
        if (typeof card.wd_session !== 'string' || !card.wd_session) continue
        remember(card.id, card.wd_session)
        card.chat_id = card.id
        card.id = card.wd_session
      }
      for (const job of asRecords(r.creating_jobs)) {
        if (typeof job.session_id === 'string')
          job.session_id = sessionIdFor(job.session_id)
        if (typeof job.anchor_session_id === 'string') {
          job.anchor_session_id = sessionIdFor(job.anchor_session_id)
        }
      }
      // `from` stays the agent id a legacy URL may still show; `to` becomes
      // the session. A hop inside one session is no hop at all.
      if (Array.isArray(r.redirects)) {
        r.redirects = asRecords(r.redirects)
          .map((hop) => ({
            from: hop.from as string,
            to: sessionIdFor(hop.to as string),
          }))
          .filter((hop) => hop.to !== sessionIdFor(hop.from))
      }
      return r
    }
    case 'session': {
      const session = r.wd_session
      for (const chat of asRecords(r.chats)) remember(chat.id, session)
      if (
        typeof session === 'string' &&
        session &&
        typeof args.chat !== 'string'
      ) {
        remember(r.id, session)
        r.chat_id = r.id
        r.id = session
      }
      if (typeof r.replaced_by === 'string') {
        const next = sessionIdFor(r.replaced_by)
        if (next === r.id) delete r.replaced_by
        else r.replaced_by = next
      }
      mapRecordSessionIds(r.outbox)
      return r
    }
    case 'sent.list':
      mapRecordSessionIds(r.items)
      mapRecordSessionIds(r.records)
      return r
    case 'session.new.job':
    case 'session.open.job':
    case 'session.handoff.job':
      if (typeof r.session_id === 'string')
        r.session_id = sessionIdFor(r.session_id)
      return r
    default:
      return r
  }
}

/**
 * Moves an unsent draft saved under one of the session's agent ids (before
 * the Web keyed on sessions) to the session's own key, once.
 */
export function adoptChatDraft(session: string, keyOf: (id: string) => string) {
  if (!isWDSessionId(session) || typeof localStorage === 'undefined') return
  try {
    if (localStorage.getItem(keyOf(session)) !== null) return
    for (const [chat, owner] of chatToSession) {
      if (owner !== session) continue
      const value = localStorage.getItem(keyOf(chat))
      if (value === null) continue
      localStorage.setItem(keyOf(session), value)
      localStorage.removeItem(keyOf(chat))
      return
    }
  } catch {
    // Storage unavailable: the draft stays where it was.
  }
}

/** Test hook. */
export function resetSessionIds() {
  chatToSession.clear()
  sessions.clear()
}
