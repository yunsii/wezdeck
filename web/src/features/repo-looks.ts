// The repository looks the host sends with each `sessions` reply
// (`repo_looks`, native/wezdeck-host/repo_look.go): label → {icon hash,
// text, colour}. The icon's bytes come once per hash from `repo.icon` and
// stay in the persisted query cache, so a poll never carries an image.
import { useQuery } from '@tanstack/react-query'
import { createContext, useContext } from 'react'

import { hostRead } from '#/lib/runtime-client'
import type { SessionsReply } from './session-delete-state'

/** how a repository looks: its own icon, or a configured icon / label /
 *  colour (by display name); unset fields fall back to the name */
export type RepoLook = { icon?: string; text?: string; color?: string }

/** fixed looks with icon URLs (交互调试's demo); unset = the host's */
export const RepoLooksContext = createContext<Record<string, RepoLook> | null>(
  null,
)

const EMPTY: Record<string, RepoLook> = {}
const pickLooks = (reply: SessionsReply) => reply.repo_looks ?? EMPTY

function useHostRepoLooks(enabled: boolean) {
  const { data } = useQuery({
    queryKey: ['remote', 'sessions'],
    queryFn: () => hostRead('sessions', {}) as Promise<SessionsReply>,
    select: pickLooks,
    enabled: false,
    // read-only: useSessions fetches; a row never starts a request
    subscribed: enabled,
  })
  return data ?? EMPTY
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
  const host = useHostRepoLooks(fixed === null)
  const look = (fixed ?? host)[repo] ?? EMPTY_LOOK
  const url = useRepoIconUrl(fixed ? undefined : look.icon)
  return fixed ? look : { ...look, icon: url }
}
const EMPTY_LOOK: RepoLook = {}
