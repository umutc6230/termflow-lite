import { useEffect, useState, useSyncExternalStore } from 'react'
import type { PersistedSession, DelegatedTask } from '../../../shared/types'
import { stripAnsi, redactApiKeys } from '../../../shared/secretRedaction'
import { useTerminalStore } from '../store/terminalStore'
import { useSettingsStore } from '../store/settingsStore'
import { useToastStore } from '../store/toastStore'
import '../styles/desk.css'

let previous: PersistedSession | null = null
const snapshots = new Map<string,Promise<string>>()
const listeners = new Set<() => void>()
export function rememberSession(session: PersistedSession) {
  previous = session
  snapshots.clear()
  if (useSettingsStore.getState().settings.restoreScrollback) {
    for (const t of session.tabs) snapshots.set(t.id, window.termflow.scrollback.load(t.id)
      .then(text => text ? redactApiKeys(stripAnsi(text)).slice(-4000) : 'No saved output')
      .catch(() => 'Output unavailable'))
  }
  listeners.forEach(f => f())
}
const subscribe = (notify: () => void) => {
  listeners.add(notify)
  return () => { listeners.delete(notify) }
}

export function Recovery() {
  const session = useSyncExternalStore(subscribe, () => previous)
  const [open, setOpen] = useState(false)
  const [preview, setPreview] = useState<Record<string, string>>({})
  const [changes, setChanges] = useState<Record<string,string>>({})
  const tabIds = useTerminalStore(s => s.tabs.map(t => t.id).join(','))
  const tabs = tabIds.split(',')
  const settings = useSettingsStore(s => s.settings)
  useEffect(() => {
    if (!settings.restoreScrollback) { snapshots.clear(); setPreview({}) }
  }, [settings.restoreScrollback])
  useEffect(() => {
    const show = () => setOpen(true)
    window.addEventListener('termflow:recovery', show)
    return () => window.removeEventListener('termflow:recovery', show)
  }, [])
  useEffect(() => {
    if (session?.tabs.some(t => t.interrupted || t.previousExit)) {
      useToastStore.getState().show('An earlier session needs attention. Open Settings > Terminal > View previous session.', 'info')
    }
  }, [session])
  useEffect(() => {
    if (settings.uiMode !== 'ide') return
    let last = new Map<string, string>()
    let disposed = false
    const track = (list: DelegatedTask[]) => {
      if (disposed) return
      const issues = list.filter(t => ['failed','timeout'].includes(t.status) && last.has(t.id) && last.get(t.id) !== t.status)
      last = new Map(list.map(t => [t.id, t.status]))
      if (issues.length) useToastStore.getState().show(issues[0].label + ' needs attention. Open Delegated > Task center.', 'error')
    }
    void window.termflow.orchestration.tasks().then(track)
    const off = window.termflow.orchestration.onTasks(track)
    return () => { disposed = true; off() }
  }, [settings.uiMode])
  if (!open) return null
  return <div className="desk-shade" onKeyDown={e => { if (e.key === 'Escape') setOpen(false) }}>
    <section className="desk-window recovery-window" role="dialog" aria-modal="true" aria-label="Previous session">
      <header><h2>Previous session</h2><button autoFocus onClick={() => setOpen(false)}>Close</button></header>
      <main>
        {!session?.tabs.length && <p>No restored session. Enable session restore in Terminal settings for the next launch.</p>}
        {session?.tabs.map(t => <article key={t.id}>
          <strong>{t.title}</strong>
          <p>{t.cwd || 'Default directory'}</p>
          <p>{t.interrupted ? 'Interrupted' : t.resumeSession ? 'Agent session' : 'Terminal'} · {t.previousExit == null ? 'No exit code reported' : 'Last command exit ' + t.previousExit}</p>
          <div className="desk-row">
            {tabs.includes(t.id) && <button onClick={() => { useTerminalStore.getState().setActiveTab(t.id); setOpen(false) }}>Go to tab</button>}
            {t.cwd && <button onClick={async () => {
              const state = await window.termflow.git.scm(t.cwd!).catch(() => null)
              setChanges(old => ({ ...old, [t.id]: state ? state.files.map(f => f.index + f.work + ' ' + f.path).join('\n') || 'Working tree clean' : 'No Git working tree found' }))
            }}>Check local changes</button>}
            {settings.restoreScrollback && <button onClick={async () => {
              const text = await snapshots.get(t.id)
              setPreview(p => ({ ...p, [t.id]: text || 'No saved output' }))
            }}>View output</button>}
          </div>
          {changes[t.id] && <pre>{changes[t.id]}</pre>}
          {settings.restoreScrollback && preview[t.id] && <pre>{preview[t.id]}</pre>}
        </article>)}
      </main>
    </section>
  </div>
}
