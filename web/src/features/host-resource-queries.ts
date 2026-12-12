import type {
  AutoDormantStatus,
  InotifyUsage,
  WezdeckProcesses,
} from '#/lib/resource-alerts'
import { useQuery } from '@tanstack/react-query'

import { hostRead } from '#/lib/runtime-client'
import { useDeviceState } from './device-state'
import { useConsoleMode, useRemoteState } from './console-mode'

export type Volume = {
  mount: string
  level: string
  avail_bytes: number
  size_bytes: number
  warn_avail_gib: number
  crit_avail_gib: number
}

export type ResourceHistorySample = {
  sampled_at: number
  loadavg_1: number
  cpu_used_pct: number
  psi_cpu_some10: number
  psi_io_some10: number
  mem_used_pct: number
  swap_used_pct: number
  sample_duration_ms: number
}

export type Resources = {
  sampled_at: number
  system: Volume
  wsl: Volume
  headroom_pct: number
  warn_headroom_pct: number
  crit_headroom_pct: number
  vhdx_bytes: number
  guest_used_bytes: number
  /** ext4 size inside WSL = virtual disk cap; older hosts omit it. */
  guest_size_bytes?: number
  gap_bytes: number
  memory: {
    sampled_at: number
    level: string
    used_pct: number
    total_mib: number
    swap_used_pct: number
    swap_total_mib: number
    warn_pct: number
    crit_pct: number
    swap_warn_pct: number
    swap_crit_pct: number
    pressure_axis: string
    loadavg_1: number
    loadavg_5: number
    load_level: string
    load_warn: number
    load_crit: number
    cpus: number
    cpu_used_pct?: number
    psi_cpu_some10?: number
    psi_io_some10?: number
    psi_memory_some10?: number
    sample_duration_ms?: number
    top_cpu?: Array<{ pid: number; cpu_pct: number; comm: string }>
    top_memory?: Array<{ pid: number; memory_pct: number; comm: string }>
  }
  history?: ResourceHistorySample[]
  /** older hosts omit it */
  processes?: WezdeckProcesses
  /** older hosts omit it */
  inotify?: InotifyUsage
  /** older hosts omit it */
  auto_dormant?: AutoDormantStatus
}

export type Candidate = {
  label: string
  path: string
  bytes: number
  kind: string
  count?: number
  volume: 'system' | 'wsl'
}

type CandidateReply = { items: Array<Candidate>; partial: boolean }

export function useHostResourceQueries(showCandidates: boolean) {
  const mode = useConsoleMode()
  const remote = useRemoteState()
  const device = useDeviceState()
  const reachable =
    mode === 'local' ||
    ((remote.mode === 'websocket' || remote.mode === 'webrtc') &&
      device.state === 'approved')
  const resources = useQuery({
    queryKey: ['host.resources', 'history'],
    queryFn: async () =>
      (await hostRead('host.resources', {
        include_history: true,
      })) as Partial<Resources>,
    enabled: reachable,
    refetchInterval: 30_000,
    retry: false,
  })
  const candidates = useQuery({
    queryKey: ['host.disk.candidates'],
    queryFn: async () =>
      (await hostRead('host.disk.candidates')) as CandidateReply,
    enabled: reachable && showCandidates,
    staleTime: 60_000,
    retry: false,
  })
  return { resources, candidates }
}
