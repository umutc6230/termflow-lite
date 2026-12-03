import { useEffect, useMemo, useState } from 'react'
import { Bot, Camera, ChevronRight, GitPullRequest, History, Mic, Monitor, Plus, Sparkles, SquareTerminal } from 'lucide-react'
import { agentCliForProfile } from '../../../shared/profiles'
import type { GitHubTask } from '../../../shared/ipc'
import type { AgentKind, AgentSession, AppSettings } from '../../../shared/types'
import type { AgentUsage } from '../../../shared/usage'
import { client, useRemote } from '../store'
import { NewTabSheet } from './NewTabSheet'

const AGENT_NAME: Record<AgentKind, string> = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode' }
const ACTIVITY: Record<string, string> = { running: 'Working', waiting: 'Waiting for you', unread: 'New output', completed: 'Done', error: 'Failed' }
const DAY = 24 * 60 * 60 * 1000
const PLATFORM: Record<string, string> = { win32: 'Windows', linux: 'Linux', darwin: 'macOS' }

/** Folder name for a tab's place, tolerating both separators. */
function folderName(path?: string): string {
  return (path ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? ''
}

function greeting(now = new Date()): string {
  const h = now.getHours()
  return h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
}

/** "in 2h 10m" / "in 3d" until a usage window resets. */
function resetsIn(at: number, now = Date.now()): string {
  const m = Math.max(0, Math.round((at - now) / 60_000))
  if (m >= 1440) return `${Math.round(m / 1440)}d`
  if (m >= 60) return `${Math.floor(m / 60)}h ${m % 60}m`
  return `${m}m`
}

/**
 * Phone home screen: the computer at a glance (one hero card), Claude Desktop, where to pick up,
 * a shortcut grid and how much of each agent's limit is left. Every item leads into an existing screen.
 */
export function HomeScreen(): React.JSX.Element {
  const settings = useRemote((s) => s.settings) as AppSettings | null
  const tabs = useRemote((s) => s.tabs)
  const connection = useRemote((s) => s.connection)
  const computer = useRemote((s) => s.computer)
  const platform = useRemote((s) => s.platform)
  const home = useRemote((s) => s.home)
  const desktopActiveTabId = useRemote((s) => s.desktopActiveTabId)
  const setScreen = useRemote((s) => s.setScreen)
  const setCurrentTab = useRemote((s) => s.setCurrentTab)
  const [sessions, setSessions] = useState<AgentSession[] | null>(null)
  const [usage, setUsage] = useState<AgentUsage[]>([])
  const [tasks, setTasks] = useState<GitHubTask[] | null>(null)
  const [claude, setClaude] = useState<{ running: boolean } | null>(null)
  const [newTab, setNewTab] = useState(false)

  // Each source fills in on its own; a slow session scan must not hold back the rest.
  useEffect(() => {
    const c = client()
    void c.ipc<AgentSession[]>('agent-sessions:list', { limit: 200 }).then(setSessions).catch(() => setSessions([]))
    void c.ipc<AgentUsage[]>('usage:get').then(setUsage).catch(() => undefined)
    void c.call<{ running: boolean }>('claude.status').then(setClaude).catch(() => undefined)
    const active = tabs.find((t) => t.id === desktopActiveTabId) ?? tabs[0]
    const cwd = active?.worktree?.repoRoot || active?.cwd || ''
    void c.ipc<GitHubTask[]>('github:tasks', 'prs', 'mine', '', '', cwd || undefined).then(setTasks).catch(() => setTasks(null))
    // Once per visit: the lists are snapshots, the live state comes from the tabs.
  }, [])

  const agentTabs = useMemo(() => (settings ? tabs.filter((t) => agentCliForProfile(settings, t.profileId)) : []), [tabs, settings])
  const working = agentTabs.filter((t) => t.activity === 'running' || t.activity === 'waiting').length
  const recentSessions = sessions?.filter((s) => s.updatedAt > Date.now() - 30 * DAY).length
  const desktopSessions = sessions?.filter((s) => s.agent === 'claude' && s.app === 'desktop' && s.updatedAt > Date.now() - DAY).length
  // Resume: the desktop's own tab first, then agents that need you, then the rest.
  const rank = (activity: string): number => (activity === 'waiting' ? 0 : activity === 'running' ? 1 : 2)
  const resume = [...agentTabs].sort((a, b) => Number(b.id === desktopActiveTabId) - Number(a.id === desktopActiveTabId) || rank(a.activity) - rank(b.activity)).slice(0, 3)
  const user = folderName(home)
  const status = connection === 'online' ? 'Connected' : connection === 'connecting' ? 'Connecting' : 'Offline'

  const openTab = (id: string): void => { setCurrentTab(id); setScreen('terminal') }

  const shortcuts: { label: string; icon: React.JSX.Element; go(): void; badge?: number }[] = [
    { label: 'New tab', icon: <Plus size={20} />, go: () => setNewTab(true) },
    { label: 'Terminal', icon: <SquareTerminal size={20} />, go: () => setScreen('terminal') },
    { label: 'Agents', icon: <Bot size={20} />, go: () => setScreen('agents') },
    { label: 'History', icon: <History size={20} />, go: () => setScreen('history') },
    { label: 'PC camera', icon: <Camera size={20} />, go: () => setScreen('pc-camera') },
    { label: 'PC mic', icon: <Mic size={20} />, go: () => setScreen('pc-microphone') },
    { label: 'Screen', icon: <Monitor size={20} />, go: () => setScreen('desktop') },
    { label: 'Pull requests', icon: <GitPullRequest size={20} />, go: () => setScreen('project'), badge: tasks?.length || undefined }
  ]

  return (
    <div className="page home">
      <p className="home-greet">{greeting()}</p>
      <h1 className="home-title">{user || 'Welcome back'}</h1>

      <button className="home-hero" onClick={() => setScreen('workspaces')}>
        <span className="home-hero-top">
          <span className="home-hero-icon"><Monitor size={20} /></span>
          <span className="home-text">
            <strong>{computer || `${PLATFORM[platform] ?? 'Your'} computer`}</strong>
            <span><i className={`home-dot ${connection}`} />{status}{platform ? ` · ${PLATFORM[platform] ?? platform}` : ''}</span>
          </span>
          <ChevronRight size={18} className="home-chevron" />
        </span>
        <span className="home-hero-stats">
          <span><strong>{working}</strong><small>Agents working</small></span>
          <span><strong>{tabs.length}</strong><small>Open tabs</small></span>
          <span><strong>{recentSessions ?? '–'}</strong><small>Sessions · 30d</small></span>
        </span>
      </button>

      <button className="home-claude" onClick={() => setScreen('claude-desktop')}>
        <span className="home-claude-icon"><Sparkles size={20} /></span>
        <span className="home-text">
          <strong>Claude Desktop</strong>
          <span><i className={`home-dot ${claude === null ? '' : claude.running ? 'online' : 'offline'}`} />
            {claude === null ? 'Checking...' : claude.running ? `Open · ${desktopSessions ?? 0} session${desktopSessions === 1 ? '' : 's'} today` : 'Closed · tap to start'}</span>
        </span>
        <ChevronRight size={18} className="home-chevron" />
      </button>

      <div className="home-section-head">
        <h3 className="home-label">Pick up where you left off</h3>
        <button className="home-link" onClick={() => setScreen('history')}>All</button>
      </div>
      <div className="home-list">
        {resume.length === 0
          ? (
            <button className="home-row" onClick={() => setScreen('history')}>
              <span className="home-icon"><History size={18} /></span>
              <span className="home-text"><strong>No agent open</strong><span>Continue a saved conversation</span></span>
              <ChevronRight size={18} className="home-chevron" />
            </button>
          )
          : resume.map((tab) => (
            <button key={tab.id} className="home-row" onClick={() => openTab(tab.id)}>
              <span className="home-icon"><SquareTerminal size={18} /></span>
              <span className="home-text">
                <strong>{tab.worktree?.branch || folderName(tab.cwd) || tab.title}</strong>
                <span><i className={`dot ${tab.activity}`} />{tab.title} · {ACTIVITY[tab.activity] ?? tab.activity}</span>
              </span>
              <ChevronRight size={18} className="home-chevron" />
            </button>
          ))}
      </div>

      <h3 className="home-label">Shortcuts</h3>
      <div className="home-grid">
        {shortcuts.map((s) => (
          <button key={s.label} className="home-tile" onClick={s.go}>
            <span className="home-tile-icon">{s.icon}{s.badge ? <b className="home-badge">{s.badge}</b> : null}</span>
            <span>{s.label}</span>
          </button>
        ))}
      </div>

      {usage.length > 0 && (
        <>
          <h3 className="home-label">Limits left</h3>
          <div className="home-list">
            {usage.map((item) => (
              <div key={item.agent} className="home-usage">
                <strong>{AGENT_NAME[item.agent] ?? item.agent}</strong>
                {item.windows.map((w) => {
                  const used = Math.min(100, Math.max(0, w.usedPercent))
                  const left = Math.round(100 - used)
                  const level = used >= 95 ? 'bad' : used >= 80 ? 'warn' : 'ok'
                  return (
                    <span key={w.label} className="home-bar" title={`${Math.round(used)}% used`}>
                      <em>{w.label}</em>
                      {/* The bar shows what is LEFT, so it matches the number next to it. */}
                      <span className="home-track"><span className={`home-fill ${level}`} style={{ width: `${left}%` }} /></span>
                      <b className={level}>{left}%</b>
                      <small>{w.resetsAt > Date.now() ? `resets in ${resetsIn(w.resetsAt)}` : ''}</small>
                    </span>
                  )
                })}
              </div>
            ))}
          </div>
        </>
      )}

      {newTab && <NewTabSheet onClose={() => setNewTab(false)} />}
    </div>
  )
}
