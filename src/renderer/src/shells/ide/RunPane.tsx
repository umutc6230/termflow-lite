import { useEffect, useState } from 'react'
import { ChevronDown, ChevronUp, Play, SquareTerminal } from 'lucide-react'
import type { ProjectTask } from '../../../../shared/ipc'
import { resolveDefaultProfileId, useSettingsStore } from '../../store/settingsStore'
import { useTerminalStore } from '../../store/terminalStore'
import { useIdePageStore } from './pages/idePageStore'
import { useWorkspaceCwd } from './ScmPanel'

/** The script Conductor's "Start Dev" would run: dev, then start/serve, else the first one found. */
export function pickRunTask(tasks: readonly ProjectTask[]): ProjectTask | undefined {
  const score = (t: ProjectTask): number => {
    // The label only: every npm command contains "run".
    const name = t.label.toLowerCase()
    return /\bdev\b/.test(name) ? 0 : /\b(start|serve)\b/.test(name) ? 1 : 2
  }
  return [...tasks].sort((a, b) => score(a) - score(b))[0]
}

/**
 * Bottom of the right panel (Conductor "Run / Terminal"): start the workspace's dev script or open a shell there.
 * shortcut: both open a normal terminal tab in the main area instead of a terminal embedded in this pane;
 * embed one if people want to keep the agent chat and the dev server visible side by side.
 */
export function RunPane(): React.JSX.Element {
  const cwd = useWorkspaceCwd()
  const [view, setView] = useState<'run' | 'terminal'>('run')
  const [open, setOpen] = useState(true)
  const [tasks, setTasks] = useState<ProjectTask[]>([])
  const [taskId, setTaskId] = useState('')

  useEffect(() => {
    setTasks([])
    if (!cwd) return
    let alive = true
    void window.termflow.project.detect(cwd).then((info) => { if (alive) setTasks(info?.tasks ?? []) }).catch(() => undefined)
    return () => { alive = false }
  }, [cwd])
  const task = tasks.find((t) => t.id === taskId) ?? pickRunTask(tasks)

  const openTab = (command?: string): void => {
    const { settings, shells } = useSettingsStore.getState()
    useTerminalStore.getState().addTab(resolveDefaultProfileId(settings, shells), true, cwd, command)
    useIdePageStore.getState().close()
  }

  return (
    <section className={`ide-run${open ? '' : ' ide-run-closed'}`} aria-label="Run and terminal">
      <div className="ide-run-tabs" role="tablist">
        <button role="tab" aria-selected={view === 'run'} className={view === 'run' ? 'ide-run-tab ide-run-tab-on' : 'ide-run-tab'} onClick={() => { setView('run'); setOpen(true) }}>Run</button>
        <button role="tab" aria-selected={view === 'terminal'} className={view === 'terminal' ? 'ide-run-tab ide-run-tab-on' : 'ide-run-tab'} onClick={() => { setView('terminal'); setOpen(true) }}>Terminal</button>
        <button className="ide-icon-btn ide-run-toggle" onClick={() => setOpen(!open)} title={open ? 'Collapse' : 'Expand'} aria-label={open ? 'Collapse run pane' : 'Expand run pane'} aria-expanded={open}>
          {open ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
        </button>
      </div>
      {open && (
        <div className="ide-run-body" role="tabpanel">
          {!cwd && <p className="ide-note">Open a workspace to run it.</p>}
          {cwd && view === 'run' && (task
            ? (
              <>
                <button className="ide-run-play" onClick={() => openTab(task.command)} title={`Run "${task.command}" in a new terminal tab`} aria-label={`Run ${task.label}`}><Play size={22} /></button>
                {tasks.length > 1
                  ? (
                    <select className="settings-input ide-run-select" value={task.id} onChange={(e) => setTaskId(e.target.value)} aria-label="Script to run">
                      {tasks.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                    </select>
                  )
                  : <code className="ide-run-cmd">{task.command}</code>}
                <p>Test your changes here.</p>
              </>
            )
            : <p className="ide-note">No dev script found in this workspace (package.json, Python, Cargo, Go).</p>)}
          {cwd && view === 'terminal' && (
            <>
              <button className="settings-btn ide-run-shell" onClick={() => openTab()}><SquareTerminal size={14} /> New terminal here</button>
              <p title={cwd}>{cwd}</p>
            </>
          )}
        </div>
      )}
    </section>
  )
}
