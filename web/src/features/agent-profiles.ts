import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { trace } from '#/lib/client-trace'
import type { AgentLogin } from '#/lib/resource-alerts'
import { hostRead, hostWrite } from '#/lib/runtime-client'
import { agentLabel } from './agent-avatar'

/** one usage window (native/wezdeck-host/agent_quota.go) */
export type AgentQuotaWindow = {
  /** 5h · 1d · 7d · 30d · total */
  window: string
  used_percent: number
  /** unix seconds */
  resets_at?: number
}

/** remaining quota, only on agent.profiles {quota: true} */
export type AgentQuota = {
  source: 'statusline' | 'gateway' | 'transcript'
  at?: number
  windows?: Array<AgentQuotaWindow>
  remaining_usd?: number
  today_usd?: number
  today_requests?: number
  plan?: string
  /** the gateway's usage query failed */
  error?: string
  /** the newest turn ended on this API error */
  last_error?: string
  last_error_at?: number
  last_error_quota?: boolean
}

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
  /** full-access, or absent / auto = auto */
  permission?: string
  /** per-repository overrides keyed by canonical main repo root */
  repo_permissions?: Record<string, 'auto' | 'full-access'>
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
  quota?: AgentQuota
  /** only with {quota: true}, claude only */
  login?: AgentLogin
}

export type AgentProfilesData = {
  profiles: Array<AgentProfile>
  default: string
  machine_default: string
  system_override: string
}

const profilesKey = ['remote', 'agent.profiles'] as const

export function agentProfileLabel(profiles: Array<AgentProfile>, id: string) {
  return (
    profiles.find((profile) => profile.id === id)?.label || agentLabel('', id)
  )
}

export function useAgentProfiles() {
  return useQuery({
    queryKey: profilesKey,
    queryFn: async () =>
      (await hostRead('agent.profiles', {})) as AgentProfilesData,
    staleTime: 30_000,
  })
}

/**
 * The same list with each profile's remaining quota (我的 › 智能体 only: the
 * host may ask the sub2api gateway, cached 60 s there). Its key sits under
 * the plain list's, so a settings write refreshes both.
 */
export function useAgentQuotas() {
  return useQuery({
    queryKey: [...profilesKey, 'quota'],
    queryFn: async () =>
      (await hostRead('agent.profiles', { quota: true })) as AgentProfilesData,
    staleTime: 60_000,
    refetchInterval: 60_000,
  })
}

type ProfileWrite = {
  action: 'agent.profile.model' | 'agent.profile.settings' | 'repo.agent.set'
  args: Record<string, unknown>
  /** the intended state, applied to every cached profile list at once */
  patch: (data: AgentProfilesData) => AgentProfilesData
  /** what failed, for the rollback toast */
  failure: string
}

/** patch one profile's fields */
export function patchProfile(id: string, fields: Partial<AgentProfile>) {
  return (data: AgentProfilesData): AgentProfilesData => ({
    ...data,
    profiles: data.profiles.map((profile) =>
      profile.id === id ? { ...profile, ...fields } : profile,
    ),
  })
}

/** patch one repository override on a profile (empty string clears it) */
export function patchProfileRepoPermission(
  id: string,
  repo: string,
  permission: '' | 'auto' | 'full-access',
) {
  return (data: AgentProfilesData): AgentProfilesData => ({
    ...data,
    profiles: data.profiles.map((profile) => {
      if (profile.id !== id) return profile
      const next: Record<string, 'auto' | 'full-access'> = {
        ...(profile.repo_permissions ?? {}),
      }
      if (!permission) delete next[repo]
      else next[repo] = permission
      return {
        ...profile,
        repo_permissions: Object.keys(next).length > 0 ? next : undefined,
      }
    }),
  })
}

/** the system default: '' falls back to the machine setting */
export function patchSystemDefault(override: string) {
  return (data: AgentProfilesData): AgentProfilesData => {
    const active = override || data.machine_default
    return {
      ...data,
      system_override: override,
      default: active,
      profiles: data.profiles.map((profile) => ({
        ...profile,
        default: profile.id === active,
      })),
    }
  }
}

/**
 * Agent settings writes, optimistic (docs/web-motion.md "Optimistic writes"):
 * the intent lands in the cached lists at once, a failure restores them and
 * toasts, `web-write` traces both outcomes, the lists revalidate after.
 */
export function useProfileWrite() {
  const client = useQueryClient()
  const { t } = useLingui()
  return useMutation({
    mutationFn: ({ action, args }: ProfileWrite) => hostWrite(action, args),
    onMutate: async ({ patch }) => {
      await client.cancelQueries({ queryKey: profilesKey })
      const previous = client.getQueriesData<AgentProfilesData>({
        queryKey: profilesKey,
      })
      client.setQueriesData<AgentProfilesData>(
        { queryKey: profilesKey },
        (data) => (data ? patch(data) : data),
      )
      return { previous }
    },
    onSuccess: (_, { action, args }) => {
      trace('web-write', {
        action,
        profile: args.profile ?? '',
        stage: 'host-accepted',
      })
    },
    onError: (error, { action, args, failure }, context) => {
      for (const [key, data] of context?.previous ?? [])
        client.setQueryData(key, data)
      trace('web-write', {
        action,
        profile: args.profile ?? '',
        stage: 'failed',
      })
      const reason = error instanceof Error ? error.message : String(error)
      toast.error(t`${failure}: ${reason}`)
    },
    onSettled: (_, __, { action }) => {
      void client.invalidateQueries({ queryKey: profilesKey })
      if (action === 'repo.agent.set')
        void client.invalidateQueries({ queryKey: ['remote', 'repos'] })
    },
  })
}

export function useUnavailableProfile(id?: string) {
  const profiles = useAgentProfiles()
  const rows = profiles.data?.profiles
  return Array.isArray(rows)
    ? rows.find((profile) => profile.id === id && profile.disabled)
    : undefined
}
