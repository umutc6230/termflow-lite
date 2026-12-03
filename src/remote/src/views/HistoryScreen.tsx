import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowRightLeft, Bot, ChevronLeft, ChevronRight, History, RefreshCw } from 'lucide-react'
import { agentProfileOptions } from '../../../shared/profiles'
import type { AgentKind, AgentPermissionMode, AgentSession, AppSettings } from '../../../shared/types'
import { client, errorText, useRemote } from '../store'
import { Empty, Group, Row, Select, Sheet, timeAgo } from '../ui'

const AGENT_NAME: Record<AgentKind, string> = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode' }
/** The desktop caps the list here (MAX_SESSIONS); Claude Code itself keeps about 30 days. */
const ALL_SESSIONS = 1000
const PAGE = 50
/** Launch commands longer than this are refused by the desktop (validLaunchCommand). */
const MAX_PROMPT = 8000

const folderName = (path?: string): string => (path ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? ''

/** "Today", "Yesterday" or the date, for grouping the list by day. */
export function dayLabel(time: number, now = Date.now()): string {
  const day = (t: number): number => new Date(t).setHours(0, 0, 0, 0)
  const diff = Math.round((day(now) - day(time)) / 86_400_000)
  if (diff <= 0) return 'Today'
  if (diff === 1) return 'Yesterday'
  return new Date(time).toLocaleDateString(undefined, { weekday: diff < 7 ? 'long' : undefined, day: 'numeric', month: 'short', year: new Date(time).getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric' })
}

/** Sessions matching the agent chip and the words typed (title, folder or id), grouped by day, newest first. */
export function filterSessions(sessions: readonly AgentSession[], agent: AgentKind | 'all', query: string, now = Date.now()): { label: string; items: AgentSession[] }[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const groups: { label: string; items: AgentSession[] }[] = []
  for (const session of [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)) {
    if (agent !== 'all' && session.agent !== agent) continue
    const haystack = `${session.title} ${session.cwd ?? ''} ${session.id}`.toLowerCase()
    if (!words.every((word) => haystack.includes(word))) continue
    const label = dayLabel(session.updatedAt, now)
    const last = groups.at(-1)
    if (last?.label === label) last.items.push(session)
    else groups.push({ label, items: [session] })
  }
  return groups
}

/** Every agent session on the computer: search, then continue one with any agent. */
export function HistoryScreen(): React.JSX.Element {
  const settings = useRemote((s) => s.settings)
  const setScreen = useRemote((s) => s.setScreen)
  const toast = useRemote((s) => s.toast)
  const [sessions, setSessions] = useState<AgentSession[] | null>(null)
  const [warnings, setWarnings] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [query, setQuery] = useState('')
  const [agent, setAgent] = useState<AgentKind | 'all'>('all')
  const [shown, setShown] = useState(PAGE)
  const [selected, setSelected] = useState<AgentSession | null>(null)

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    const c = client()
    try {
      setSessions(await c.ipc<AgentSession[]>('agent-sessions:list', { limit: ALL_SESSIONS }))
      setWarnings(await c.ipc<string[]>('agent-sessions:warnings'))
    } catch (error) {
      toast(errorText(error), 'error')
      setSessions((current) => current ?? [])
    } finally {
      setLoading(false)
    }
  }, [toast])

  useEffect(() => { void load() }, [load])
  useEffect(() => setShown(PAGE), [query, agent])

  const groups = useMemo(() => filterSessions(sessions ?? [], agent, query), [sessions, agent, query])
  const total = groups.reduce((sum, group) => sum + group.items.length, 0)
  // Show the first `shown` sessions, keeping their day headings.
  let budget = shown
  const visible = groups.flatMap((group) => {
    if (budget <= 0) return []
    const items = group.items.slice(0, budget)
    budget -= items.length
    return [{ ...group, items }]
  })

  return (
    <div className="page">
      <div className="page-head">
        <button className="icon-btn" onClick={() => setScreen('agents')} aria-label="Back"><ChevronLeft size={22} /></button>
        <h1 className="page-title history-title"><History size={20} /> History</h1>
        <button className="icon-btn" onClick={() => void load()} aria-label="Refresh"><RefreshCw size={18} className={loading ? 'spin' : undefined} /></button>
      </div>
      <input className="input history-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search title, folder or id" aria-label="Search sessions" />
      <div className="chips">
        {(['all', 'claude', 'codex', 'opencode'] as const).map((a) => (
          <button key={a} className={agent === a ? 'chip on' : 'chip'} onClick={() => setAgent(a)}>{a === 'all' ? 'All' : AGENT_NAME[a]}</button>
        ))}
      </div>
      {warnings.map((w, i) => <p key={i} className="page-note warn">{w}</p>)}
      {sessions === null && <Group><Row label="Scanning sessions on the computer..." /></Group>}
      {sessions !== null && <p className="page-note">{total} session{total === 1 ? '' : 's'}{query || agent !== 'all' ? ` of ${sessions.length}` : ''}</p>}
      {sessions !== null && total === 0 && <Empty icon={<Bot size={24} />} title="No sessions found" text={query ? 'Try other words.' : undefined} />}
      {visible.map((group) => (
        <Group key={group.label} title={group.label}>
          {group.items.map((s) => (
            <Row key={`${s.agent}:${s.id}`} label={s.title || s.id} hint={`${AGENT_NAME[s.agent]} · ${timeAgo(s.updatedAt)}${s.cwd ? ` · ${folderName(s.cwd)}` : ''}`} onClick={() => setSelected(s)}>
              <ChevronRight size={16} />
            </Row>
          ))}
        </Group>
      ))}
      {total > shown && <div className="form-actions"><button className="btn" onClick={() => setShown((n) => n + PAGE)}>Show more ({total - shown})</button></div>}

      {selected && settings && <ContinueSheet session={selected} settings={settings as AppSettings} onClose={() => setSelected(null)} />}
    </div>
  )
}

/**
 * Continue a past session in a new tab. The same agent resumes the conversation itself;
 * another agent starts with a handover prompt built from the last messages, shown here first.
 */
export function ContinueSheet({ session, settings, onClose }: { session: AgentSession; settings: AppSettings; onClose(): void }): React.JSX.Element {
  const setCurrentTab = useRemote((s) => s.setCurrentTab)
  const toast = useRemote((s) => s.toast)
  // Same agent first: that is the real resume.
  const options = useMemo(() => {
    const all = agentProfileOptions(settings)
    return [...all.filter((o) => o.agent === session.agent), ...all.filter((o) => o.agent !== session.agent)]
  }, [settings, session.agent])
  const initial = options.find((o) => o.id === session.profileId) ?? options[0]
  const [targetId, setTargetId] = useState(initial?.id ?? '')
  const [permission, setPermission] = useState<AgentPermissionMode>(settings.defaultAgentPermissionMode)
  const [prompt, setPrompt] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const target = options.find((o) => o.id === targetId)
  const handover = target ? target.agent !== session.agent : false

  const pick = (id: string): void => {
    setTargetId(id)
    setPrompt(null)
  }

  const run = async (action: () => Promise<void>): Promise<void> => {
    setBusy(true)
    try {
      await action()
    } catch (error) {
      toast(errorText(error), 'error')
    } finally {
      setBusy(false)
    }
  }

  const resume = (): Promise<void> => run(async () => {
    const tabId = await client().call<string>('agent.resume', { profileId: targetId, session: { agent: session.agent, id: session.id }, cwd: session.cwd, permissionMode: permission, ...useRemote.getState().termSize })
    setCurrentTab(tabId)
    onClose()
  })

  const prepare = (): Promise<void> => run(async () => {
    setPrompt((await client().ipc<string>('agent-sessions:handover', { agent: session.agent, id: session.id })).slice(0, MAX_PROMPT))
  })

  const startHandover = (): Promise<void> => run(async () => {
    const text = (prompt ?? '').trim()
    if (!text) throw new Error('The handover prompt is empty.')
    const tabId = await client().call<string>('tab.open', { profileId: targetId, cwd: session.cwd, launchCommand: text, permissionMode: permission, ...useRemote.getState().termSize })
    setCurrentTab(tabId)
    onClose()
  })

  return (
    <Sheet title="Continue session" onClose={onClose}>
      <p className="sheet-note"><strong>{session.title || session.id}</strong></p>
      <p className="sheet-note">{AGENT_NAME[session.agent]} · {timeAgo(session.updatedAt)}</p>
      <p className="sheet-note mono">{session.cwd ?? 'No folder recorded'}</p>
      {options.length === 0
        ? <p className="form-error">No agent profile is set up on the computer.</p>
        : (
          <>
            <label className="field inline">
              <span>Continue with</span>
              <Select label="Continue with" value={targetId} options={options.map((o) => ({ value: o.id, label: o.agent === session.agent ? o.name : `${o.name} (handover)` }))} onChange={pick} />
            </label>
            <label className="field inline">
              <span>Permissions</span>
              <Select<AgentPermissionMode> label="Permissions" value={permission} options={[{ value: 'safe', label: 'Safe' }, { value: 'workspace', label: 'Workspace' }, { value: 'edits', label: 'Edits' }, { value: 'full', label: 'Full access' }]} onChange={setPermission} />
            </label>
            {handover && (
              <p className="sheet-note"><ArrowRightLeft size={13} /> {target?.name} cannot open a {AGENT_NAME[session.agent]} conversation. It starts with a summary of the last messages instead; you can edit it before starting.</p>
            )}
            {handover && prompt !== null && (
              <textarea className="input history-prompt" value={prompt} maxLength={MAX_PROMPT} onChange={(e) => setPrompt(e.target.value)} rows={8} aria-label="Handover prompt" />
            )}
            <div className="form-actions">
              {!handover && <button className="btn primary" disabled={busy || !target} onClick={() => void resume()}>{busy ? 'Starting...' : 'Resume in a new tab'}</button>}
              {handover && prompt === null && <button className="btn primary" disabled={busy} onClick={() => void prepare()}>{busy ? 'Reading the session...' : 'Prepare handover'}</button>}
              {handover && prompt !== null && <button className="btn primary" disabled={busy || !prompt.trim()} onClick={() => void startHandover()}>{busy ? 'Starting...' : `Start ${target?.name}`}</button>}
            </div>
          </>
        )}
    </Sheet>
  )
}
