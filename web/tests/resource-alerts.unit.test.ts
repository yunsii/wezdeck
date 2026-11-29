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
})
