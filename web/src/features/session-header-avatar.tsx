// The session header's 28 px avatar: the same lead as the session's list
// row (session-row-lead.tsx), without the turn status. The detail reply has
// no repo look or `backend`, so it reads the list's card.
import { useUnavailableProfile } from './agent-profiles'
import { useSessions } from './console-sessions'
import { SessionAvatar } from './session-row-lead'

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
  const card = useSessions().data?.sessions.find((row) => row.id === id)
  return (
    <SessionAvatar
      card={card}
      agent={agent}
      profile={profile}
      size={28}
      unavailable={unavailable ? (unavailable.note ?? '') : undefined}
    />
  )
}
