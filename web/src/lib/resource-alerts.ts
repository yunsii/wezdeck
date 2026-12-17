/** WezDeck's own long-running processes (wezdeck_processes.go) */
export type WezdeckProcesses = {
  sampled_at: number
  level: string
  warn_fds: number
  crit_fds: number
  warn_rss_mib: number
  crit_rss_mib: number
  items: Array<{
    role: string
    pid: number
    fds: number
    rss_mib: number
    threads: number
    level: string
  }>
}

/** inotify instances per user (inotify_usage.go): the cap is a count of
 * instances, not open files, so `ulimit -n` cannot see it */
export type InotifyUsage = {
  sampled_at: number
  level: string
  used: number
  limit: number
  warn_pct: number
  crit_pct: number
  top: Array<{ comm: string; processes: number; instances: number }>
}

/** sessions the relay put to sleep under pressure (session_auto_dormant.go) */
export type AutoDormantStatus = {
  enabled: boolean
  /** ok | tight | critical */
  tier: string
  reasons?: string
  config: {
    inotify_tight_pct: number
    inotify_crit_pct: number
    psi_tight: number
    psi_crit: number
    tight_idle_min: number
    critical_idle_min: number
  }
  recent: Array<{
    id: string
    title?: string
    agent?: string
    tier: string
    reasons: string
    idle_min: number
    score: number
    inotify: number
    rss_mib: number
    at: number
  }>
}

/** the Claude subscription login's end (agent_login.go) */
export type AgentLogin = {
  agent: string
  /** unix ms: it may end any time from here */
  ends_from: number
  /** unix ms: it has ended by here */
  expires_at: number
  /** ok | warn | crit | expired */
  level: string
}

export type ResourceSnapshot = {
  sampled_at: number
  system: { level: string; avail_bytes: number }
  wsl: { level: string; avail_bytes: number }
  memory: {
    sampled_at: number
    level: string
    used_pct: number
    swap_used_pct: number
    pressure_axis: string
    loadavg_1: number
    loadavg_5?: number
    load_level: string
    cpus: number
  }
  /** older hosts omit it */
  processes?: WezdeckProcesses
  /** older hosts omit it */
  inotify?: InotifyUsage
  /** absent when no login with a known end */
  agent_login?: AgentLogin
}

export type ResourceAlert = {
  source:
    | 'system-disk'
    | 'wsl-disk'
    | 'memory'
    | 'swap'
    | 'cpu'
    | 'wezdeck'
    | 'inotify'
    | 'agent-login'
    | 'monitor'
  level: 'warn' | 'crit' | 'unknown'
  value?: number
  cpus?: number
  /** wezdeck: the worst process's role and memory (value = its open files) */
  role?: string
  rssMiB?: number
  /** inotify: value = instances used; the cap and the biggest program */
  limit?: number
  comm?: string
  processes?: number
  instances?: number
  /** agent-login: value = ms until it may end, when fetched */
  agent?: string
  expired?: boolean
}

const diskFreshMs = 13 * 60_000
const memoryFreshMs = 90_000

export function resourceAlerts(
  data: ResourceSnapshot | Partial<ResourceSnapshot> | undefined,
  now: number,
): ResourceAlert[] {
  if (!data) return []
  const alerts: ResourceAlert[] = []
  const sampledAt = data.sampled_at ?? 0
  if (sampledAt > 0 && now - sampledAt < diskFreshMs) {
    for (const [source, volume] of [
      ['system-disk', data.system],
      ['wsl-disk', data.wsl],
    ] as const) {
      if (volume?.level === 'warn' || volume?.level === 'crit')
        alerts.push({
          source,
          level: volume.level,
          value: volume.avail_bytes,
        })
    }
  } else if (sampledAt > 0) {
    alerts.push({ source: 'monitor', level: 'unknown' })
  }

  if (data.memory?.sampled_at && now - data.memory.sampled_at < memoryFreshMs) {
    if (data.memory.level === 'warn' || data.memory.level === 'crit')
      alerts.push({
        source: data.memory.pressure_axis === 'swap' ? 'swap' : 'memory',
        level: data.memory.level,
        value:
          data.memory.pressure_axis === 'swap'
            ? data.memory.swap_used_pct
            : data.memory.used_pct,
      })
    const load = data.memory.loadavg_1
    if (data.memory.load_level === 'warn' || data.memory.load_level === 'crit')
      alerts.push({
        source: 'cpu',
        level: data.memory.load_level,
        value: load,
        cpus: data.memory.cpus,
      })
  } else if (data.memory?.sampled_at) {
    alerts.push({ source: 'monitor', level: 'unknown' })
  }

  // sampled with the snapshot itself: fresh whenever the snapshot is
  const processes = data.processes
  if (processes?.level === 'warn' || processes?.level === 'crit') {
    const rankOf = (level: string) =>
      level === 'crit' ? 2 : level === 'warn' ? 1 : 0
    const worst = [...processes.items]
      .sort((a, b) => rankOf(b.level) - rankOf(a.level) || b.fds - a.fds)
      .at(0)
    alerts.push({
      source: 'wezdeck',
      level: processes.level,
      value: worst?.fds,
      role: worst?.role,
      rssMiB: worst?.rss_mib,
    })
  }

  const inotify = data.inotify
  if (inotify?.level === 'warn' || inotify?.level === 'crit') {
    const top = inotify.top.at(0)
    alerts.push({
      source: 'inotify',
      level: inotify.level,
      value: inotify.used,
      limit: inotify.limit,
      comm: top?.comm,
      processes: top?.processes,
      instances: top?.instances,
    })
  }

  const login = data.agent_login
  if (login && login.level !== 'ok')
    alerts.push({
      source: 'agent-login',
      level: login.level === 'warn' ? 'warn' : 'crit',
      value: login.ends_from - now,
      agent: login.agent,
      expired: login.level === 'expired',
    })

  const rank = { crit: 2, warn: 1, unknown: 0 }
  return alerts.sort((a, b) => rank[b.level] - rank[a.level])
}
