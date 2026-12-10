// The session header's 28 px avatar. The detail reply has no `backend`
// (the gateway a codex session talks to), so it reads the list's card.
import { AgentAvatar } from './agent-avatar'
import { useUnavailableProfile } from './agent-profiles'
import { useSessions } from './console-sessions'

export function HeaderAvatar({
  id,
  agent,
  profile,
}: {
  id: string
  agent: string
  profile?: string
}) {
  const unavailable = useUnavailableProfile(profile)
  const backend = useSessions().data?.sessions.find(
    (row) => row.id === id,
  )?.backend
  return (
    <AgentAvatar
      agent={agent}
      profile={profile}
      backend={backend}
      size={28}
      unavailable={unavailable ? (unavailable.note ?? '') : undefined}
    />
  )
}
