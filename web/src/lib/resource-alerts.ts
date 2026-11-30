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
}

export type ResourceAlert = {
  source: 'system-disk' | 'wsl-disk' | 'memory' | 'swap' | 'cpu' | 'monitor'
  level: 'warn' | 'crit' | 'unknown'
  value?: number
  cpus?: number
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

  const rank = { crit: 2, warn: 1, unknown: 0 }
  return alerts.sort((a, b) => rank[b.level] - rank[a.level])
}
