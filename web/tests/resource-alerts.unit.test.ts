import { describe, expect, it } from 'vitest'
import { resourceAlerts } from '#/lib/resource-alerts'
import type { ResourceSnapshot } from '#/lib/resource-alerts'

const now = 1_800_000_000_000

function snapshot(): ResourceSnapshot {
  return {
    sampled_at: now,
    system: { level: 'ok', avail_bytes: 30 * 1024 ** 3 },
    wsl: { level: 'ok', avail_bytes: 30 * 1024 ** 3 },
    memory: {
      sampled_at: now,
      level: 'ok',
      used_pct: 40,
      swap_used_pct: 0,
      pressure_axis: 'memory',
      loadavg_1: 1,
      load_level: 'ok',
      cpus: 20,
    },
  }
}

describe('global resource alerts', () => {
  it('degrades when an older host omits resource fields', () => {
    expect(resourceAlerts({}, now)).toEqual([])
    expect(
      resourceAlerts(
        { sampled_at: now, system: { level: 'warn', avail_bytes: 10 } },
        now,
      ),
    ).toEqual([{ source: 'system-disk', level: 'warn', value: 10 }])
  })
  it('shows the most severe live signal first without treating stale values as current', () => {
    const data = snapshot()
    data.wsl = { level: 'warn', avail_bytes: 8 * 1024 ** 3 }
    data.memory.level = 'crit'
    data.memory.used_pct = 94
    data.memory.loadavg_1 = 17
    data.memory.load_level = 'crit'
    expect(
      resourceAlerts(data, now).map(({ source, level }) => [source, level]),
    ).toEqual([
      ['memory', 'crit'],
      ['cpu', 'crit'],
      ['wsl-disk', 'warn'],
    ])
    data.memory.sampled_at = now - 91_000
    expect(resourceAlerts(data, now).map(({ source }) => source)).toEqual([
      'wsl-disk',
      'monitor',
    ])
    data.sampled_at = now - 14 * 60_000
    expect(
      resourceAlerts(data, now).every(({ level }) => level === 'unknown'),
    ).toBe(true)
  })

  it('names swap when it is the pressure source', () => {
    const data = snapshot()
    data.memory.level = 'crit'
    data.memory.used_pct = 50
    data.memory.swap_used_pct = 95
    data.memory.pressure_axis = 'swap'
    expect(resourceAlerts(data, now)[0]).toMatchObject({
      source: 'swap',
      level: 'crit',
      value: 95,
    })
  })

  it('raises the worst WezDeck process', () => {
    const data = snapshot()
    expect(resourceAlerts(data, now)).toEqual([])
    const item = (role: string, fds: number, level: string) => ({
      role,
      pid: fds,
      fds,
      rss_mib: 44,
      threads: 27,
      level,
    })
    data.processes = {
      sampled_at: now,
      level: 'warn',
      warn_fds: 1000,
      crit_fds: 4000,
      warn_rss_mib: 512,
      crit_rss_mib: 1024,
      items: [item('relay', 9, 'ok'), item('local', 1200, 'warn')],
    }
    expect(resourceAlerts(data, now)).toEqual([
      {
        source: 'wezdeck',
        level: 'warn',
        value: 1200,
        role: 'local',
        rssMiB: 44,
      },
    ])
    data.processes.level = 'ok'
    expect(resourceAlerts(data, now)).toEqual([])
  })

  it('warns before the Claude login ends and after', () => {
    const data = snapshot()
    const left = 60 * 3_600_000
    const end = now + left + 72 * 3_600_000
    data.agent_login = {
      agent: 'claude',
      ends_from: now + left,
      expires_at: end,
      level: 'ok',
    }
    expect(resourceAlerts(data, now)).toEqual([])
    data.agent_login.level = 'warn'
    const alert = { source: 'agent-login', agent: 'claude' }
    expect(resourceAlerts(data, now)).toEqual([
      { ...alert, level: 'warn', value: left, expired: false },
    ])
    data.agent_login.level = 'expired'
    expect(resourceAlerts(data, end + 1)).toContainEqual(
      expect.objectContaining({ ...alert, level: 'crit', expired: true }),
    )
  })

  it('names the program holding the most inotify instances', () => {
    const data = snapshot()
    data.inotify = {
      sampled_at: now,
      level: 'ok',
      used: 60,
      limit: 128,
      warn_pct: 80,
      crit_pct: 95,
      top: [{ comm: 'agy', processes: 4, instances: 28 }],
    }
    expect(resourceAlerts(data, now)).toEqual([])
    data.inotify.level = 'warn'
    data.inotify.used = 120
    data.inotify.top = [
      { comm: 'agy', processes: 9, instances: 63 },
      { comm: 'claude', processes: 39, instances: 39 },
    ]
    expect(resourceAlerts(data, now)).toEqual([
      {
        source: 'inotify',
        level: 'warn',
        value: 120,
        limit: 128,
        comm: 'agy',
        processes: 9,
        instances: 63,
      },
    ])
  })
})
