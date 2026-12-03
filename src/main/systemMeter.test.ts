import { describe, expect, it } from 'vitest'
import { cpuPercentBetween, cpuSample, readSystemMeter } from './systemMeter'
import { tmpdir } from 'os'

const times = (user: number, idle: number): ReturnType<typeof cpuSample> =>
  cpuSample([{ model: '', speed: 0, times: { user, nice: 0, sys: 0, idle, irq: 0 } }])

describe('cpu percent', () => {
  it('is the busy share between two samples', () => {
    expect(cpuPercentBetween(times(0, 0), times(25, 75))).toBe(25)
    expect(cpuPercentBetween(times(10, 10), times(10, 110))).toBe(0)
  })

  it('returns null when no time passed, instead of dividing by zero', () => {
    expect(cpuPercentBetween(times(10, 10), times(10, 10))).toBeNull()
  })

  it('never reports outside 0-100 even if the counters jump backwards', () => {
    const value = cpuPercentBetween(times(0, 50), times(100, 0))
    expect(value).not.toBeNull()
    expect(value).toBeGreaterThanOrEqual(0)
    expect(value).toBeLessThanOrEqual(100)
  })
})

describe('readSystemMeter', () => {
  it('reports memory in range and does not throw on an unreadable path', async () => {
    const meter = await readSystemMeter(tmpdir())
    expect(meter.memoryTotalBytes).toBeGreaterThan(0)
    expect(meter.memoryPercent).toBeGreaterThanOrEqual(0)
    expect(meter.memoryPercent).toBeLessThanOrEqual(100)

    const missing = await readSystemMeter('Z:\\yok-boyle-bir-birim')
    expect(missing.diskPercent).toBeNull()
    expect(missing.memoryTotalBytes).toBeGreaterThan(0)
  })
})
