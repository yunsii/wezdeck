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
}

export type SearchReply = {
  items: Array<SearchItem>
  total: number
  indexing: boolean
  indexed_at: number
}

export type SearchDetail = SearchItem & {
  tasks: Array<{ text: string; at?: number }>
  task_kind?: 'titles' | 'prompts'
}
