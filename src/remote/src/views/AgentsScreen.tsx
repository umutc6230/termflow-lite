import { useCallback, useEffect, useMemo, useState } from 'react'
import { Bell, Bookmark, Bot, ChevronRight, History, Play, RefreshCw } from 'lucide-react'
import { BUILTIN_PROFILES, agentCliForProfile } from '../../../shared/profiles'
import type { RemoteSavedCommand } from '../../../shared/remote'
import type { AgentEvent, AgentSession, AppSettings } from '../../../shared/types'
import { client, errorText, useRemote } from '../store'
import { profileName } from '../profiles'
import { timeAgo } from '../ui'
import { ContinueSheet } from './HistoryScreen'

/** The newest few here; the History screen lists them all. */
const RECENT = 5

// Olaylar katalogdaki her ajandan gelebilir; etiket yerlesik profillerden.
const AGENT_NAME: Record<string, string> = Object.fromEntries(BUILTIN_PROFILES.map((p) => [p.id, p.name]))
const ACTIVITY: Record<string, string> = { running: 'Working', waiting: 'Waiting for you', unread: 'New output', completed: 'Done', error: 'Failed' }
const EVENT_ATTENTION = new Set<AgentEvent['kind']>(['approval', 'question', 'error'])

/** Last folder of a path: the full path stays in the row's tooltip. */
const folderOf = (path?: string): string => (path ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? ''

export function AgentsScreen(): React.JSX.Element {
  const settings = useRemote((s) => s.settings)
  const shells = useRemote((s) => s.shells)
  const tabs = useRemote((s) => s.tabs)
  const setCurrentTab = useRemote((s) => s.setCurrentTab)
  const setScreen = useRemote((s) => s.setScreen)
  const toast = useRemote((s) => s.toast)
  const [sessions, setSessions] = useState<AgentSession[] | null>(null)
  const [warnings, setWarnings] = useState<string[]>([])
  const [saved, setSaved] = useState<RemoteSavedCommand[] | null>(null)
  const [events, setEvents] = useState<AgentEvent[]>([])
  const [resume, setResume] = useState<AgentSession | null>(null)
  const [loading, setLoading] = useState(false)

  // Each source fills in on its own: scanning agent sessions on disk can take
  // seconds and must not hold back the quick lists.
  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    const c = client()
    void c.call<RemoteSavedCommand[]>('saved.list').then(setSaved).catch(() => setSaved([]))
    void c.ipc<AgentEvent[]>('agent-events:list', 40).then((list) => setEvents(list.slice(-40).reverse())).catch(() => undefined)
    void c.ipc<string[]>('agent-sessions:warnings').then(setWarnings).catch(() => undefined)
    try {
      setSessions(await c.ipc<AgentSession[]>('agent-sessions:list', { limit: RECENT }))
    } catch (error) {
      toast(errorText(error), 'error')
    } finally {
      setLoading(false)
    }
  }, [toast])

  useEffect(() => { void load() }, [load])

  const agentTabs = useMemo(() => (settings ? tabs.filter((t) => agentCliForProfile(settings as AppSettings, t.profileId)) : []), [tabs, settings])

  const runSaved = async (item: RemoteSavedCommand): Promise<void> => {
    try {
      const tabId = await client().call<string>('saved.run', { id: item.id, ...useRemote.getState().termSize })
      toast(`Started "${item.name}"`)
      setCurrentTab(tabId)
    } catch (error) {
      toast(errorText(error), 'error')
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <h1 className="page-title">Agents</h1>
        <button className="icon-btn" onClick={() => void load()} aria-label="Refresh"><RefreshCw size={18} className={loading ? 'spin' : undefined} /></button>
      </div>

      <h3 className="home-label">Running now</h3>
      <div className="home-list">
        {agentTabs.length === 0 && <p className="ui-empty">No agent tab is open. Start one with <b>New tab</b> on Home.</p>}
        {agentTabs.map((tab) => (
          <button key={tab.id} className="home-row" onClick={() => setCurrentTab(tab.id)} title={tab.cwd}>
            <span className="home-icon"><Bot size={18} /></span>
            <span className="home-text">
              <strong>{folderOf(tab.cwd) || tab.title}</strong>
              <span><em className={`ui-pill ${tab.activity}`}>{ACTIVITY[tab.activity] ?? tab.activity}</em>{tab.title}</span>
            </span>
            <ChevronRight size={18} className="home-chevron" />
          </button>
        ))}
      </div>

      {events.some((e) => EVENT_ATTENTION.has(e.kind)) && (
        <>
          <h3 className="home-label">Needs attention</h3>
          <div className="home-list">
            {events.filter((e) => EVENT_ATTENTION.has(e.kind)).slice(0, 8).map((e) => (
              <button key={e.id} className="home-row" disabled={!tabs.some((t) => t.id === e.tabId)} onClick={() => setCurrentTab(e.tabId)}>
                <span className="home-icon ui-icon-bad"><Bell size={18} /></span>
                <span className="home-text"><strong>{e.title}</strong><span>{AGENT_NAME[e.agent] ?? e.agent} · {timeAgo(e.createdAt)}{e.detail ? ` · ${e.detail}` : ''}</span></span>
              </button>
            ))}
          </div>
        </>
      )}

      <h3 className="home-label">Saved commands</h3>
      {saved === null && <p className="ui-empty">Loading...</p>}
      {saved?.length === 0 && <p className="ui-empty">No saved commands yet. Save one on the computer to start it from here.</p>}
      {!!saved?.length && (
        <div className="home-list">
          {saved.map((item) => (
            <button key={item.id} className="home-row" onClick={() => void runSaved(item)}>
              <span className="home-icon"><Bookmark size={18} /></span>
              <span className="home-text"><strong>{item.name}</strong><span className="mono">{item.command}{item.profileId && settings ? ` · ${profileName(settings, shells, item.profileId)}` : ''}</span></span>
              <span className="ui-play"><Play size={16} /></span>
            </button>
          ))}
        </div>
      )}

      <div className="home-section-head">
        <h3 className="home-label">Recent sessions</h3>
        <button className="home-link" onClick={() => setScreen('history')}>All history</button>
      </div>
      {warnings.map((w, i) => <p key={i} className="ui-empty">{w}</p>)}
      {!sessions && <p className="ui-empty">Scanning sessions on the computer...</p>}
      {sessions?.length === 0 && <p className="ui-empty">No sessions found.</p>}
      {!!sessions?.length && (
        <div className="home-list">
          {sessions.map((s) => (
            <button key={`${s.agent}:${s.id}`} className="home-row" onClick={() => setResume(s)} title={s.cwd}>
              <span className="home-icon"><History size={18} /></span>
              <span className="home-text">
                <strong>{s.title || s.id}</strong>
                <span>{AGENT_NAME[s.agent]} · {timeAgo(s.updatedAt)}{s.cwd ? ` · ${folderOf(s.cwd)}` : ''}</span>
              </span>
              <ChevronRight size={18} className="home-chevron" />
            </button>
          ))}
        </div>
      )}

      {resume && settings && <ContinueSheet session={resume} settings={settings as AppSettings} onClose={() => setResume(null)} />}
    </div>
  )
}
