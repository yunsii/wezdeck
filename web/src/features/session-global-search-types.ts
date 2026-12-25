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
  /** 让 agent 找: why the agent picked it */
  why?: string
}

export type SearchReply = {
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

/** the agent search on screen: its question, then its job */
export type AskState = {
  q: string
  started: number
  job?: AskJob
  error?: string
}
