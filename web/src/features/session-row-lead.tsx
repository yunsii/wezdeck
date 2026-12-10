// The avatar a session row leads with: the repository with the agent as
// its corner mark (RowLeadContext 'repo', the default; repo-avatar.tsx), or
// the agent (AgentAvatar) where a demo asks for 'agent'. ChatRow and a folded group's header share it; a
// group's member rows keep the agent, the repo being the same for all.
import { AgentAvatar } from './agent-avatar'
import { RepoAvatar, useRepoLook, useRowLead } from './repo-avatar'
import type { SessionCard } from './session-card'
import type { ChatTone } from './session-chats'
import { CHAT_ROW_AVATAR } from './session-row-geometry'

export function RowLeadAvatar({
  session,
  repo,
  tone,
  unavailable,
}: {
  session: Pick<SessionCard, 'agent' | 'agent_profile' | 'backend'>
  repo: string
  tone: ChatTone
  unavailable?: string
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
      size={CHAT_ROW_AVATAR}
      tone={tone}
      unavailable={unavailable}
      {...agent}
    />
  ) : (
    <AgentAvatar
      size={CHAT_ROW_AVATAR}
      tone={tone}
      unavailable={unavailable}
      {...agent}
    />
  )
}
