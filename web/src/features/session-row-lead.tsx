// The avatar a session row leads with: the repository with the agent as
// its corner mark (RowLeadContext 'repo', the default; repo-avatar.tsx), or
// the agent (AgentAvatar) where a demo asks for 'agent'. ChatRow, a folded group's header and a
// group's member rows share it (the members showed the agent alone until
// 2026-12-16: a group can span repositories now, and one list read two ways).
import { AgentAvatar } from './agent-avatar'
import { RepoAvatar, useRepoLook, useRowLead } from './repo-avatar'
import type { SessionCard } from './session-card'
import { rowRepoLabel } from './session-chats'
import type { ChatTone } from './session-chats'
import { CHAT_ROW_AVATAR } from './session-row-geometry'

export function RowLeadAvatar({
  session,
  repo,
  tone,
  unavailable,
  size = CHAT_ROW_AVATAR,
}: {
  session: Pick<SessionCard, 'agent' | 'agent_profile' | 'backend'>
  repo: string
  tone: ChatTone
  unavailable?: string
  size?: number
}) {
  const lead = useRowLead()
  const look = useRepoLook(repo)
  const agent = {
    agent: session.agent,
    profile: session.agent_profile,
    backend: session.backend,
  }
  return lead === 'repo' ? (
    <RepoAvatar
      repo={repo}
      {...look}
      size={size}
      tone={tone}
      unavailable={unavailable}
      {...agent}
    />
  ) : (
    <AgentAvatar size={size} tone={tone} unavailable={unavailable} {...agent} />
  )
}

/** a session's avatar off the list (detail header, info sheet): the lead
 *  its row has, without the turn status; the agent until the card lands */
export function SessionAvatar({
  card,
  agent,
  profile,
  size,
  unavailable,
}: {
  card?: SessionCard
  agent?: string
  profile?: string
  size: number
  unavailable?: string
}) {
  return card ? (
    <RowLeadAvatar
      session={card}
      repo={rowRepoLabel(card)}
      tone="idle"
      size={size}
      unavailable={unavailable}
    />
  ) : (
    <AgentAvatar
      agent={agent}
      profile={profile}
      size={size}
      unavailable={unavailable}
    />
  )
}

/** a repository with the agent that would run in it (新会话, the creating
 *  row, 我的 › 仓库): the repo avatar with the agent's corner mark */
export function RepoLeadAvatar({
  repo,
  profile,
  size,
  tone = 'idle',
}: {
  repo: string
  profile?: string
  size: number
  tone?: ChatTone
}) {
  const look = useRepoLook(repo)
  return (
    <RepoAvatar
      repo={repo}
      {...look}
      size={size}
      tone={tone}
      profile={profile || undefined}
    />
  )
}

/** the repository alone, no marks (a repository picker's option) */
export function RepoIcon({ repo, size = 24 }: { repo: string; size?: number }) {
  const look = useRepoLook(repo)
  return <RepoAvatar repo={repo} {...look} size={size} tone="idle" />
}
