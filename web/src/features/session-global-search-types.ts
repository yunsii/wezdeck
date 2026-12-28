export type SearchItem = {
  key: string
  id: string
  agent: string
  profile: string
  worktree: string
  repo_label: string
  title?: string
  prompt?: string
  matched_task?: string
  task_count: number
  at: number
  open: boolean
  can_resume: boolean
  /** the WezDeck session (one result per session) and its matched chats */
  session?: string
  chats?: number
  /** the session is open, but on another chat than this one */
  earlier?: boolean
  /** 让 agent 找: why the agent picked it */
  why?: string
}

export type SearchReply = {
  /** the query these rows answer (set by the page) */
  q?: string
  items: Array<SearchItem>
  total: number
  /** no row held every term: rows holding most of them */
  partial?: boolean
  indexing: boolean
  indexed_at: number
}

export type SearchDetail = SearchItem & {
  tasks: Array<{ text: string; at?: number }>
  task_kind?: 'titles' | 'prompts'
  /** an earlier chat of a running session: it can continue in a new one */
  can_fork?: boolean
}

/** 让 agent 找 (session.search.ask): the host's job */
export type AskJob = {
  job: string
  stage: 'running' | 'done' | 'failed'
  items?: Array<SearchItem>
  candidates: number
  provider?: string
  error?: string
  created_at: number
  ms?: number
}

/** one line of 最近搜索 (session-search-store.ts), kept on this device */
export type SearchRecent = {
  kind: 'word' | 'agent'
  q: string
  at: number
  /** agent only: the host's job, how it stands, how many it found */
  job?: string
  stage?: AskJob['stage']
  n?: number
  error?: string
  /** when the host found the answer (earlier than `at` when reused) */
  answered?: number
  /** its answer was on screen */
  seen?: boolean
}
