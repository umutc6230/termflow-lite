import { useEffect, useRef, useState } from 'react'
import { Bot, Files, GitBranch, ListChecks, Network, PanelRight } from 'lucide-react'
import type { IdeRightTab } from '../../../../shared/types'
import { useSettingsStore } from '../../store/settingsStore'
import { FilePanel } from '../../components/FilePanel'
import { AgentsPanel } from './AgentsPanel'
import { DelegatedPanel } from './DelegatedPanel'
import { ChecksPanel, PrBar, SourceControlPanel, useChangeCount } from './ScmPanel'
import { ResizeHandle } from './ResizeHandle'
import { RunPane } from './RunPane'

const TABS: { id: IdeRightTab; name: string; label: string; icon: React.JSX.Element }[] = [
  { id: 'explorer', name: 'Files', label: 'Explorer (Ctrl+Shift+E)', icon: <Files size={14} /> },
  { id: 'scm', name: 'Changes', label: 'Source Control (Ctrl+Shift+G)', icon: <GitBranch size={14} /> },
  { id: 'checks', name: 'Checks', label: 'Checks (Ctrl+Shift+K)', icon: <ListChecks size={14} /> },
  { id: 'agents', name: 'Agents', label: 'Agents (Ctrl+Shift+A)', icon: <Bot size={14} /> },
  { id: 'delegated', name: 'Delegated', label: 'Delegated tasks (Ctrl+Shift+D)', icon: <Network size={14} /> }
]

/** Below this panel width the tabs show icons only; above it text only, like Conductor. */
const LABEL_MIN_WIDTH = 300

/** Compact tab badge text so large change counts never overflow narrow or wide tabs. */
export function formatTabCount(count: number): string {
  if (count <= 0) return ''
  return count > 99 ? '99+' : String(count)
}

/**
 * Agent IDE sag paneli (PRD 4.3, F1.4). Conductor duzeni: ustte PR seridi (durum + Merge),
 * altinda yazili sekmeler ve Changes sayaci; dar panelde yalniz ikon.
 */
export function RightPanel(): React.JSX.Element {
  const ide = useSettingsStore((s) => s.settings.ide)
  const changes = useChangeCount(ide.rightTab === 'scm')
  const save = (patch: Partial<typeof ide>): void => {
    void useSettingsStore.getState().update({ ide: { ...useSettingsStore.getState().settings.ide, ...patch } })
  }
  const asideRef = useRef<HTMLElement>(null)
  const [renderedWidth, setRenderedWidth] = useState(ide.rightWidth)
  useEffect(() => {
    const el = asideRef.current
    if (!el || typeof ResizeObserver === 'undefined') { setRenderedWidth(ide.rightWidth); return }
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width
      if (w && w > 0) setRenderedWidth(w)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [ide.rightWidth])
  const labels = renderedWidth >= LABEL_MIN_WIDTH
  return (
    <aside ref={asideRef} className="ide-right" style={{ width: ide.rightWidth }} aria-label="Workspace panel">
      <ResizeHandle edge="left" width={ide.rightWidth} min={220} max={560} label="Resize workspace panel" onChange={(rightWidth) => save({ rightWidth })} />
      <div className={`ide-right-top${window.termflow?.system.platform === 'win32' ? ' ide-right-top-win' : ''}`}>
        <button className="ide-icon-btn ide-icon-on" onClick={() => save({ rightOpen: false })} title="Hide right panel" aria-label="Hide workspace panel"><PanelRight size={15} /></button>
      </div>
      <PrBar />
      <div className={`ide-right-tabs${labels ? ' ide-right-tabs-labels' : ''}`} role="tablist" aria-label="Workspace panel">
        {TABS.map((tab) => {
          const count = tab.id === 'scm' && changes && changes > 0 ? changes : 0
          const tabClasses = [
            'ide-right-tab',
            ide.rightTab === tab.id ? 'ide-right-tab-on' : '',
            count > 0 ? 'ide-right-tab-has-count' : ''
          ].filter(Boolean).join(' ')
          const tabTitle = count > 0 ? `${tab.label} - ${count} changes` : tab.label
          return (
            <button
              key={tab.id}
              role="tab"
              aria-selected={ide.rightTab === tab.id}
              aria-label={tab.name}
              title={tabTitle}
              className={tabClasses}
              onClick={() => save({ rightTab: tab.id })}
            >
              {labels ? <span>{tab.name}</span> : tab.icon}
              {count > 0 ? <span className="ide-right-tab-count">{formatTabCount(count)}</span> : null}
            </button>
          )
        })}
      </div>
      <div className="ide-right-body" role="tabpanel">
        {ide.rightTab === 'explorer' ? <FilePanel embedded /> : ide.rightTab === 'agents' ? <AgentsPanel /> : ide.rightTab === 'delegated' ? <DelegatedPanel /> : ide.rightTab === 'scm' ? <SourceControlPanel /> : <ChecksPanel />}
      </div>
      <RunPane />
    </aside>
  )
}
