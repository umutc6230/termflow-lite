import { useEffect, useState } from 'react'
import type { SystemMeter } from '../../../../shared/ipc'
import { useSettingsStore } from '../../store/settingsStore'

/**
 * Sekme seridindeki anlik sistem gostergesi (Agent IDE): CPU, RAM ve disk doluluk yuzdesi.
 * Ana surec yalniz os/fs okur, surec taramasi yoktur; yine de pencere gizliyken yoklama durur.
 * Ayarlar > Agent IDE > "System meter" ile kapatilir.
 */
const POLL_MS = 2000

export function formatBytes(bytes: number): string {
  const gb = bytes / 1024 ** 3
  if (gb >= 10) return `${Math.round(gb)} GB`
  if (gb >= 1) return `${gb.toFixed(1)} GB`
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`
}

/** %80'den sonra sari, %92'den sonra kirmizi: goz ucuyla bakilan bir gostergede esik yeter. */
export function meterTone(percent: number | null): string {
  if (percent === null) return ''
  if (percent >= 92) return ' ide-meter-high'
  if (percent >= 80) return ' ide-meter-warn'
  return ''
}

function Item({ label, percent, title }: { label: string; percent: number | null; title: string }): React.JSX.Element {
  return (
    <span className={`ide-meter-item${meterTone(percent)}`} title={title}>
      <span className="ide-meter-label">{label}</span>
      <span className="ide-meter-value">{percent === null ? '--' : `${percent}%`}</span>
    </span>
  )
}

export function SystemMeterBar(): React.JSX.Element | null {
  const enabled = useSettingsStore((s) => s.settings.ide.systemMeter)
  const [meter, setMeter] = useState<SystemMeter | null>(null)

  useEffect(() => {
    if (!enabled) { setMeter(null); return }
    let cancelled = false
    const load = (): void => {
      if (document.hidden) return
      void window.termflow.system.meter().then((value) => { if (!cancelled) setMeter(value) }).catch(() => undefined)
    }
    load()
    const timer = window.setInterval(load, POLL_MS)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [enabled])

  if (!enabled || !meter) return null
  const diskTitle = meter.diskFreeBytes !== null && meter.diskTotalBytes !== null
    ? `Disk: ${formatBytes(meter.diskTotalBytes - meter.diskFreeBytes)} used of ${formatBytes(meter.diskTotalBytes)} (${formatBytes(meter.diskFreeBytes)} free)`
    : 'Disk usage is not available for this volume'
  return (
    <span className="ide-meter" aria-label="System usage">
      <Item label="CPU" percent={meter.cpuPercent} title="CPU across all cores, averaged over the last two seconds" />
      <Item label="RAM" percent={meter.memoryPercent} title={`Memory: ${formatBytes(meter.memoryUsedBytes)} used of ${formatBytes(meter.memoryTotalBytes)}`} />
      <Item label="DSK" percent={meter.diskPercent} title={diskTitle} />
    </span>
  )
}
