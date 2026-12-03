// Ust cubuktaki anlik RAM / CPU / disk gostergesi (Agent IDE).
// Surec tablosu taramaz, hicbir sey spawn etmez: yalniz os/fs cagrilari, boylece
// saniyede bir yoklamak bedava. Resource Manager'in agir PowerShell taramasindan ayridir.

import { cpus, freemem, totalmem } from 'os'
import { statfs } from 'fs/promises'

import type { SystemMeter } from '../shared/ipc'

interface CpuSample { idle: number; total: number }

let previous: CpuSample | null = null

export function cpuSample(now = cpus()): CpuSample {
  let idle = 0
  let total = 0
  for (const cpu of now) {
    for (const [kind, value] of Object.entries(cpu.times)) {
      total += value
      if (kind === 'idle') idle += value
    }
  }
  return { idle, total }
}

/** Iki ornek arasindaki CPU yuzdesi; zaman ilerlememisse null (sifira bolme yok). */
export function cpuPercentBetween(before: CpuSample, after: CpuSample): number | null {
  const total = after.total - before.total
  if (total <= 0) return null
  const busy = total - (after.idle - before.idle)
  return clampPercent((busy / total) * 100)
}

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, Math.round(value)))
}

/** Gostergenin bir karesi. `path` disk olcumunun hangi birimden alinacagini soyler. */
export async function readSystemMeter(path: string): Promise<SystemMeter> {
  const total = totalmem()
  const used = total - freemem()
  const sample = cpuSample()
  const cpuPercent = previous ? cpuPercentBetween(previous, sample) : null
  previous = sample

  let diskPercent: number | null = null
  let diskFreeBytes: number | null = null
  let diskTotalBytes: number | null = null
  try {
    const stats = await statfs(path)
    const size = stats.blocks * stats.bsize
    const free = stats.bavail * stats.bsize
    if (size > 0) {
      diskTotalBytes = size
      diskFreeBytes = free
      diskPercent = clampPercent(((size - free) / size) * 100)
    }
  } catch {
    // Ag suruculeri ve bazi birimlerde statfs yok; gosterge o alani bos birakir.
  }

  return {
    memoryPercent: total > 0 ? clampPercent((used / total) * 100) : 0,
    memoryUsedBytes: used,
    memoryTotalBytes: total,
    cpuPercent,
    diskPercent,
    diskFreeBytes,
    diskTotalBytes
  }
}
