// The repository looks the host sends with each `sessions` reply
// (`repo_looks`, native/wezdeck-host/repo_look.go: label → {icon hash,
// text, colour}) and each `repos` reply (a repo's `look`, for repos with no
// session on screen — 新会话, 我的 › 仓库). Every repo avatar reads here. The icon's bytes come once per hash from `repo.icon` and
// stay in the persisted query cache, so a poll never carries an image.
import { useQuery } from '@tanstack/react-query'
import { createContext, useContext } from 'react'

import { hostRead } from '#/lib/runtime-client'
import type { SessionsReply } from './session-delete-state'

/** how a repository looks: its own icon, or a configured icon / label /
 *  colour (by display name); unset fields fall back to the name */
export type RepoLook = {
  icon?: string
  text?: string
  color?: string
  /** config (repos.json / an upload), repo (found in it) or text (the
   *  name even where the repo has an icon); host only */
  icon_source?: 'config' | 'repo' | 'text'
}

/** fixed looks with icon URLs (交互调试's demo); unset = the host's */
export const RepoLooksContext = createContext<Record<string, RepoLook> | null>(
  null,
)

const EMPTY: Record<string, RepoLook> = {}
const pickLooks = (reply: SessionsReply) => reply.repo_looks ?? EMPTY

type ReposReply = { repos: Array<{ label: string; look?: RepoLook }> }
const pickRepoLooks = (reply: ReposReply) => {
  const out: Record<string, RepoLook> = {}
  for (const repo of reply.repos) if (repo.look) out[repo.label] = repo.look
  return out
}

// read-only: useSessions / useRepositories fetch; an avatar never starts one
function useHostRepoLooks(enabled: boolean) {
  const sessions = useQuery({
    queryKey: ['remote', 'sessions'],
    queryFn: () => hostRead('sessions', {}) as Promise<SessionsReply>,
    select: pickLooks,
    enabled: false,
    subscribed: enabled,
  })
  const repos = useQuery({
    queryKey: ['remote', 'repos'],
    queryFn: () => hostRead('repos', {}) as Promise<ReposReply>,
    select: pickRepoLooks,
    enabled: false,
    subscribed: enabled,
  })
  return [sessions.data ?? EMPTY, repos.data ?? EMPTY] as const
}

function useRepoIconUrl(hash: string | undefined) {
  const { data } = useQuery({
    queryKey: ['remote', 'repo-icon', hash ?? ''],
    queryFn: async () => {
      const r = (await hostRead('repo.icon', { hash })) as {
        mime: string
        data: string
      }
      return `data:${r.mime};base64,${r.data}`
    },
    enabled: !!hash,
    // a hash names its bytes: never stale
    staleTime: Infinity,
  })
  return data
}

export function useRepoLook(repo: string): RepoLook {
  const fixed = useContext(RepoLooksContext)
  const [fromSessions, fromRepos] = useHostRepoLooks(fixed === null)
  const pick = (from: Record<string, RepoLook>) =>
    from[repo] as RepoLook | undefined
  const look =
    (fixed ? pick(fixed) : (pick(fromSessions) ?? pick(fromRepos))) ??
    EMPTY_LOOK
  const url = useRepoIconUrl(fixed ? undefined : look.icon)
  return fixed ? look : { ...look, icon: url }
}
const EMPTY_LOOK: RepoLook = {}
