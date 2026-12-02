import { useQuery } from '@tanstack/react-query'

import { hostRead } from '#/lib/runtime-client'
import { agentLabel } from './agent-avatar'

export type AgentProfile = {
  id: string
  label: string
  default?: boolean
  configured?: boolean
  model?: string
  model_override?: string
  default_model?: string
  masked_key?: string
  note?: string
  disabled?: boolean
  /** auto | full-access; absent follows the machine default */
  permission?: string
  /** Kimi / Claude Code /status parity (from kimi.env; never raw secrets). */
  base_url?: string
  effort_level?: string
  auto_compact_window?: string
  max_context_tokens?: string
  auto_mode_server?: string
  opus_model?: string
  sonnet_model?: string
  haiku_model?: string
  fable_model?: string
  subagent_model?: string
}

export function agentProfileLabel(profiles: Array<AgentProfile>, id: string) {
  return (
    profiles.find((profile) => profile.id === id)?.label || agentLabel('', id)
  )
}

export function useAgentProfiles() {
  return useQuery({
    queryKey: ['remote', 'agent.profiles'],
    queryFn: async () =>
      (await hostRead('agent.profiles', {})) as {
        profiles: Array<AgentProfile>
        default: string
        machine_default: string
        system_override: string
        /** shared.env MANAGED_AGENT_PERMISSION_PROFILE ('' = CLI base config) */
        permission_default?: string
      },
    staleTime: 30_000,
  })
}

export function useUnavailableProfile(id?: string) {
  const profiles = useAgentProfiles()
  const rows = profiles.data?.profiles
  return Array.isArray(rows)
    ? rows.find((profile) => profile.id === id && profile.disabled)
    : undefined
}
