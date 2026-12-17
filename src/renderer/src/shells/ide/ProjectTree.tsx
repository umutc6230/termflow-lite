import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, CircleAlert, CircleCheck, CircleDot, Ellipsis, FolderClosed, FolderOpen, GitBranch, Link2, LoaderCircle, Moon, Pin, Plus } from 'lucide-react'
import type { WorktreeEntry } from '../../../../shared/ipc'
import { worktreeKey, type IdeSettings } from '../../../../shared/types'
import { BUILTIN_PROFILES, agentCliForProfile, availableProfiles } from '../../../../shared/profiles'
import { resolveDefaultProfileId, useSettingsStore } from '../../store/settingsStore'
import { useTerminalStore } from '../../store/terminalStore'
import { useToastStore } from '../../store/toastStore'
import { TabIcon } from '../../tabs/TabIcon'
import { useRepoRoots } from '../../useRepoRoots'
import { STATUSES, STATUS_LABELS, buildIdeTree, formatAge, groupWorktrees, mostUrgent, nestChildren, tabIdsInProject, type IdeProject, type IdeSession, type IdeTreeView, type IdeWorktree, type ProjectPr, type SessionState } from './ideTreeModel'
import { HiddenWorktreesDialog } from './HiddenWorktreesDialog'
import { WorktreeDetailsDialog, saveWorktreeMeta } from './WorktreeDetailsDialog'
import { WorkspaceBoard } from './WorkspaceBoard'
import { useIdePageStore } from './pages/idePageStore'
import { lastUsedTab, scopeMapEquals, useWorkspaceScopeStore } from './workspaceScope'
import { lastSeen } from '../../store/jumpPaletteStore'
import { IdeMenu, MenuItem } from './IdeMenu'
import { create } from 'zustand'
import { Cpu, MemoryStick } from 'lucide-react'
import { sessionState } from './ideTreeModel'
import { formatBytes } from './IdeStatusExtras'

/** Calisan ajan satirlari icin sekme basina CPU/RAM; tek tarama tum satirlara yeter. */
export type LoadLevel = 'ok' | 'warn' | 'high'
/** Satirdaki renk esikleri: CPU tum cekirdeklerin %'si, RAM bayt. Cubuk RAM'de 2 GB'yi dolu sayar. */
export function loadLevel(kind: 'cpu' | 'mem', value: number): { level: LoadLevel; fill: number } {
  const [warn, high, full] = kind === 'cpu' ? [30, 70, 100] : [600 * 1024 ** 2, 1.5 * 1024 ** 3, 2 * 1024 ** 3]
  return { level: value >= high ? 'high' : value >= warn ? 'warn' : 'ok', fill: Math.min(1, Math.max(0.04, value / full)) }
}

function UsageMeter({ kind, value }: { kind: 'cpu' | 'mem'; value: number }): React.JSX.Element {
  const { level, fill } = loadLevel(kind, value)
  const Icon = kind === 'cpu' ? Cpu : MemoryStick
  return (
    <span className={`ide-usage ide-usage-${level}`}>
      <Icon size={10} aria-hidden="true" />
      <span className="ide-usage-label">{kind === 'cpu' ? 'CPU' : 'RAM'}</span>
      <span className="ide-usage-value">{kind === 'cpu' ? `${value}%` : formatBytes(value)}</span>
      <span className="ide-usage-bar" aria-hidden="true"><span style={{ width: `${fill * 100}%` }} /></span>
    </span>
  )
}

const useTabResources = create<Record<string, { cpu: number; memory: number }>>(() => ({}))

/** Surec taramasi pahali: yalniz en az bir ajan calisirken 3 sn'de bir. */
function useAgentResourcePoll(): void {
  const working = useTerminalStore((s) => {
    const settings = useSettingsStore.getState().settings
    return s.tabs.some((tab) => sessionState(tab, agentCliForProfile(settings, tab.profileId), settings.agentHooks) === 'working')
  })
  useEffect(() => {
    if (!working) return
    let stale = false
    const load = (): void => {
      void window.termflow.system.resources().then((snap) => {
        if (!stale) useTabResources.setState(Object.fromEntries(snap.terminals.map((t) => [t.id, { cpu: t.cpu, memory: t.memory }])), true)
      }).catch(() => undefined)
    }
    load()
    const timer = window.setInterval(load, 3000)
    return () => { stale = true; window.clearInterval(timer) }
  }, [working])
}

const AGENT_NAMES: Record<string, string> = Object.fromEntries(BUILTIN_PROFILES.map((p) => [p.id, p.name]))
const GENERIC_TITLES = new Set([
  ...BUILTIN_PROFILES.map((p) => p.name.toLowerCase()),
  'terminal', 'powershell', 'command prompt', 'git bash', 'bash', 'zsh', 'fish', 'wsl', 'ubuntu', 'cmd'
])
const isGenericTitle = (title: string): boolean => GENERIC_TITLES.has(title.replace(/ \(\d+\)$/, '').trim().toLowerCase())
const STATE_LABELS: Record<SessionState, string> = { working: 'Working', 'needs-input': 'Needs input', done: 'Done', error: 'Error', idle: 'Idle' }
const DOT: Record<SessionState, string> = { working: 'ide-dot-working', 'needs-input': 'ide-dot-needs-input', error: 'ide-dot-error', done: 'ide-dot-done', idle: 'ide-dot-idle' }

function StateIcon({ state }: { state: SessionState }): React.JSX.Element {
  if (state === 'working') return <LoaderCircle size={12} className="ide-state ide-state-working" aria-hidden="true" />
  if (state === 'needs-input') return <CircleDot size={12} className="ide-state ide-state-needs-input" aria-hidden="true" />
  if (state === 'error') return <CircleAlert size={12} className="ide-state ide-state-error" aria-hidden="true" />
  if (state === 'done') return <CircleCheck size={12} className="ide-state ide-state-done" aria-hidden="true" />
  return <span className="ide-state ide-state-idle" aria-hidden="true" />
}

/** Ayarlardaki agac gorunumu (Workspace options). */
export function treeViewOf(ide: IdeSettings): IdeTreeView {
  return {
    showClaude: ide.showClaudeWorktrees,
    showOther: ide.showOtherWorktrees,
    shown: ide.shownWorktrees,
    hideDefaultBranch: ide.hideDefaultBranch,
    hideDetached: ide.hideDetached,
    hideSleeping: ide.hideSleeping,
    sort: ide.sort
  }
}

export function saveIde(patch: Partial<IdeSettings>): void {
  void useSettingsStore.getState().update({ ide: { ...useSettingsStore.getState().settings.ide, ...patch } })
}

function openTerminalAt(path: string): void {
  const { settings, shells } = useSettingsStore.getState()
  useTerminalStore.getState().addTab(resolveDefaultProfileId(settings, shells), true, path)
}

/** Proje/worktree menusu: kurulu ajan ve ozel profiller (Claude Code, Codex...) o klasorde acilir. */
function ProfileItems({ path, onClose }: { path: string; onClose: () => void }): React.JSX.Element {
  const settings = useSettingsStore((s) => s.settings)
  return (
    <>
      {availableProfiles(settings.profiles, settings.installedAgents).map((p) => (
        <MenuItem key={p.id} onSelect={() => { onClose(); useTerminalStore.getState().addTab(p.id, true, path); useIdePageStore.getState().close() }}>
          <TabIcon shellId={p.id} />
          <span>{p.name}</span>
        </MenuItem>
      ))}
    </>
  )
}

/** Proje/worktree acilisi: Claude Code kuruluysa onunla, degilse varsayilan kabukla baslar. */
export function openProjectAt(path: string): void {
  const { settings } = useSettingsStore.getState()
  if (availableProfiles(settings.profiles, settings.installedAgents).some((p) => p.id === 'claude')) {
    useTerminalStore.getState().addTab('claude', true, path)
  } else openTerminalAt(path)
}

function folderName(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? path
}

function worktreeName(worktree: IdeWorktree): string {
  if (worktree.meta.name) return worktree.meta.name
  return worktree.primary ? worktree.branch ?? folderName(worktree.path) : folderName(worktree.path)
}

type TreeMenu =
  | { kind: 'project'; x: number; y: number; project: IdeProject }
  | { kind: 'worktree'; x: number; y: number; project: IdeProject; worktree: IdeWorktree }

/** Proje > worktree > oturum agaci (PRD F1.2, Orca 4.9). Durumlar store'dan canli turetilir. */
export function ProjectTree({ onNewWorktree }: { onNewWorktree: (repoRoot: string) => void }): React.JSX.Element {
  useAgentResourcePoll()
  const tabs = useTerminalStore((s) => s.tabs)
  const activeTabId = useTerminalStore((s) => s.activeTabId)
  const settings = useSettingsStore((s) => s.settings)
  const repoRoots = useRepoRoots(tabs)
  const [worktrees, setWorktrees] = useState<Map<string, WorktreeEntry[]>>(new Map())
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [menu, setMenu] = useState<TreeMenu | null>(null)
  const [hiddenFor, setHiddenFor] = useState<string | null>(null)
  const [details, setDetails] = useState<{ project: IdeProject; worktree: IdeWorktree } | null>(null)
  const [removing, setRemoving] = useState<IdeProject | null>(null)
  const [boardOpen, setBoardOpen] = useState(false)
  const [now, setNow] = useState(Date.now())
  const [query, setQuery] = useState('')

  // Conductor: sessions are in sight. A project expands once when it first has a session; collapsing it later sticks.
  const autoExpanded = useRef(new Set<string>())
  const tree = useMemo(() => buildIdeTree({
    projects: settings.ide.projects,
    worktrees,
    repoRoots,
    tabs,
    activeTabId,
    agentOf: (tab) => agentCliForProfile(settings, tab.profileId),
    hooked: settings.agentHooks,
    view: treeViewOf(settings.ide),
    meta: settings.ide.worktreeMeta
  }), [settings, worktrees, repoRoots, tabs, activeTabId])

  // Group by PR: proje basina tek `gh pr list` (worktree basina degil); yalniz bu gruplama seciliyken.
  const [prs, setPrs] = useState<Map<string, ProjectPr[]>>(new Map())
  const projectRoots = settings.ide.projects.join('|')
  useEffect(() => {
    if (settings.ide.groupBy !== 'pr') return
    let cancelled = false
    void Promise.all(settings.ide.projects.map(async (root) => [root, await window.termflow.github.pullRequests('', root).catch(() => [])] as const))
      .then((entries) => { if (!cancelled) setPrs(new Map(entries)) })
    return () => { cancelled = true }
  }, [settings.ide.groupBy, projectRoots]) // eslint-disable-line react-hooks/exhaustive-deps

  // Worktree listeleri: proje ya da sekme worktree'leri degisince ve pencere odaklaninca yenilenir.
  const rootsKey = JSON.stringify([tree.map((p) => p.root), tabs.map((t) => t.worktree?.path ?? '')])
  useEffect(() => {
    let cancelled = false
    const load = async (): Promise<void> => {
      if (document.hidden) return
      const [roots] = JSON.parse(rootsKey) as [string[], string[]]
      const entries = await Promise.all(
        roots.map(async (root) => [root, await window.termflow.worktree.list(root).catch(() => [])] as const)
      )
      if (!cancelled) setWorktrees(new Map(entries))
    }
    void load()
    window.addEventListener('focus', load)
    return () => { cancelled = true; window.removeEventListener('focus', load) }
  }, [rootsKey])

  // "6m" yaslari dakikada bir tazelenir.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])

  // Conductor: sessions are in sight. A project expands once when it first has a session; collapsing it later sticks.
  useEffect(() => {
    const withSessions = tree.filter((p) => p.worktrees.some((w) => w.sessions.length > 0) && !autoExpanded.current.has(p.root)).map((p) => p.root)
    if (withSessions.length === 0) return
    for (const root of withSessions) autoExpanded.current.add(root)
    setExpanded((prev) => new Set([...prev, ...withSessions]))
  }, [tree])

  // "Reveal active workspace" (alt cubuk): aktif oturumun projesini acip ona kaydir; projede degilse soyle.
  useEffect(() => {
    const reveal = (): void => {
      const owner = tree.find((p) => p.worktrees.some((w) => w.sessions.some((s) => s.active)))
      if (!owner) { useToastStore.getState().show('The active terminal is not in any project.', 'info'); return }
      if (!useSettingsStore.getState().settings.ide.sidebarOpen) saveIde({ sidebarOpen: true })
      setExpanded((prev) => (prev.has(owner.root) ? prev : new Set(prev).add(owner.root)))
      requestAnimationFrame(() => {
        const active = document.querySelector<HTMLElement>('.ide-tree .ide-tree-active')
        active?.scrollIntoView({ block: 'center' })
        active?.focus()
      })
    }
    const board = (): void => setBoardOpen(true)
    window.addEventListener('termflow:ide-reveal', reveal)
    window.addEventListener('termflow:ide-board', board)
    return () => {
      window.removeEventListener('termflow:ide-reveal', reveal)
      window.removeEventListener('termflow:ide-board', board)
    }
  }, [tree])

  const toggle = (key: string): void => setExpanded((prev) => {
    const next = new Set(prev)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })

  /** Proje adina tiklaninca (acma/kapama yalniz ok ikonunda): sekme seridi projenin tum terminallerini gosterir; aktif sekme projede degilse en son bakilan acilir. */
  const openProject = (project: IdeProject): void => {
    useIdePageStore.getState().close()
    const ids = project.worktrees.flatMap((w) => w.sessions.map((s) => s.tabId))
    if (ids.length === 0) { openProjectAt(project.root); return }
    if (ids.includes(activeTabId ?? '')) return
    const last = lastUsedTab(ids, lastSeen)
    if (last) useTerminalStore.getState().setActiveTab(last)
  }

  /** Worktree'ye tiklaninca: oturumu varsa ilkine gider, yoksa o klasorde yeni sekme acar. */
  const openWorktree = (worktree: IdeWorktree): void => {
    useIdePageStore.getState().close()
    if (worktree.meta.sleeping) saveWorktreeMeta(worktree.path, { sleeping: undefined })
    // Orca: worktree'nin kendi sekmelerine don (en son bakilan); terminali hic yoksa bir tane ac.
    const last = lastUsedTab(worktree.sessions.map((s) => s.tabId), lastSeen)
    if (last) useTerminalStore.getState().setActiveTab(last)
    else openProjectAt(worktree.path)
  }

  // Sekme -> proje eslemesi: IDE sekme seridi yalniz etkin projenin sekmelerini (tum worktree'ler) gosterir.
  useEffect(() => {
    const byTab = new Map<string, string>()
    for (const project of tree) for (const worktree of project.worktrees) for (const session of worktree.sessions) byTab.set(session.tabId, project.root)
    const store = useWorkspaceScopeStore.getState()
    if (!scopeMapEquals(store.byTab, byTab)) store.set(byTab)
  }, [tree])

  // Yukari/asagi ok: agac satirlari arasinda odak (role=tree).
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-tree-row]')]
    const index = rows.indexOf(document.activeElement as HTMLElement)
    const next = rows[Math.max(0, Math.min(rows.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1)))]
    if (next) { next.focus(); e.preventDefault() }
  }

  if (tree.length === 0) {
    return (
      <div className="ide-tree-empty">
        <p>Add a project folder to see its worktrees and agents here.</p>
        <button className="settings-btn" onClick={() => void addProject()}><Plus size={13} /> Add project folder</button>
      </div>
    )
  }

  const compact = settings.ide.cardLayout === 'compact'
  const hiddenProject = tree.find((p) => p.root === hiddenFor) ?? null
  const worktreeMenu = (project: IdeProject) => (e: React.MouseEvent, worktree: IdeWorktree): void => {
    e.preventDefault()
    setMenu({ kind: 'worktree', x: e.clientX, y: e.clientY, project, worktree })
  }
  const overlays = (
    <>
      {menu && <TreeContextMenu menu={menu} onClose={() => setMenu(null)} onShowHidden={(root) => setHiddenFor(root)} onDetails={(project, worktree) => setDetails({ project, worktree })} onOpen={openWorktree} onRemove={(project) => setRemoving(project)} />}
      {removing && <RemoveProjectDialog project={removing} onClose={() => setRemoving(null)} />}
      {hiddenProject && <HiddenWorktreesDialog project={hiddenProject} onClose={() => setHiddenFor(null)} />}
      {details && <WorktreeDetailsDialog project={details.project} worktree={details.worktree} onClose={() => setDetails(null)} />}
      {boardOpen && <WorkspaceBoard projects={tree} onOpen={openWorktree} onClose={() => setBoardOpen(false)} />}
    </>
  )

  // Group by Status / PR / None (Workspace options): proje basliksiz duz kartlar, kartta proje adi.
  if (settings.ide.groupBy !== 'project') {
    return (
      <div className={`ide-tree${compact ? ' ide-tree-compact' : ''}`} role="tree" aria-label="Projects" onKeyDown={onKeyDown}>
        {groupWorktrees(tree, settings.ide.groupBy, prs).map((group) => (
          <div key={group.label || 'all'} role="group" aria-label={group.label || 'Workspaces'} className="ide-tree-group">
            {group.label && <div className="ide-tree-group-head">{group.label}<span className="ide-count">{group.items.length}</span></div>}
            {group.items.map(({ project, worktree }) => (
              <WorktreeCard key={worktree.path} worktree={worktree} projectLabel={project.label} nested={new Map()} now={now} onOpen={openWorktree} onMenu={worktreeMenu(project)} />
            ))}
          </div>
        ))}
        {overlays}
      </div>
    )
  }

  // Conductor: pinned worktrees sit in their own group on top and leave their project's list.
  const pinned = tree.flatMap((project) => project.worktrees.filter((w) => w.meta.pinned && !w.primary).map((worktree) => ({ project, worktree })))
  const unpinned = pinned.length ? tree.map((p) => ({ ...p, worktrees: p.worktrees.filter((w) => !(w.meta.pinned && !w.primary)) })) : tree
  const q = query.trim().toLowerCase()
  const projects = q ? filterTree(unpinned, q) : unpinned

  return (
    <div className={`ide-tree${compact ? ' ide-tree-compact' : ''}`} role="tree" aria-label="Projects" onKeyDown={onKeyDown}>
      <input className="ide-tree-search" type="search" placeholder="Search sessions..." aria-label="Search sessions" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') setQuery('') }} />
      {pinned.length > 0 && (
        <div role="group" aria-label="Pinned" className="ide-tree-group">
          <div className="ide-tree-group-head">Pinned<span className="ide-count">{pinned.length}</span></div>
          {pinned.map(({ project, worktree }) => (
            <WorktreeCard key={worktree.path} worktree={worktree} projectLabel={project.label} nested={new Map()} now={now} onOpen={openWorktree} onMenu={worktreeMenu(project)} />
          ))}
        </div>
      )}
      {projects.map((project) => {
        const isCollapsed = !expanded.has(project.root)
        const urgent = mostUrgent(project.worktrees.flatMap((w) => w.sessions))
        return (
          <div key={project.root} role="treeitem" aria-expanded={!isCollapsed} aria-label={project.label} className="ide-tree-project-wrap">
            <div className="ide-tree-project-row">
              <button className="ide-icon-btn ide-tree-toggle" onClick={() => toggle(project.root)} title={isCollapsed ? 'Expand' : 'Collapse'} aria-label={isCollapsed ? `Expand ${project.label}` : `Collapse ${project.label}`}>
                {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
              </button>
              <button data-tree-row className="ide-tree-project" title={project.root} onClick={() => openProject(project)}>
                {isCollapsed ? <FolderClosed size={15} aria-hidden="true" /> : <FolderOpen size={15} aria-hidden="true" />}
                <span className="ide-tree-label">{project.label}</span>
                {isCollapsed && urgent && <StateIcon state={urgent} />}
              </button>
              <span className="ide-row-actions">
                <button className="ide-icon-btn" onClick={(e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); setMenu({ kind: 'project', x: r.left, y: r.bottom + 2, project }) }} onMouseDown={(e) => e.stopPropagation()} title="Project actions" aria-label={`${project.label} actions`}>
                  <Ellipsis size={13} />
                </button>
                <button className="ide-icon-btn" onClick={() => onNewWorktree(project.root)} title="New worktree" aria-label={`New worktree in ${project.label}`}><Plus size={13} /></button>
              </span>
            </div>
            {!isCollapsed && (
              <ProjectCards
                project={project}
                now={now}
                showPrimary={!settings.ide.hideDefaultBranch || project.worktrees.some((w) => w.primary)}
                onOpen={openWorktree}
                onMenu={worktreeMenu(project)}
              />
            )}
          </div>
        )
      })}
      {overlays}
    </div>
  )
}

/**
 * Ana checkout karti; diger worktree'ler "N child" ile icinde acilir. Orca gibi yalniz etkin grup (aktif oturumu
 * iceren) cerceveli kart, digerleri duz.
 */
function ProjectCards({ project, now, showPrimary, onOpen, onMenu }: {
  project: IdeProject
  now: number
  showPrimary: boolean
  onOpen: (worktree: IdeWorktree) => void
  onMenu: (e: React.MouseEvent, worktree: IdeWorktree) => void
}): React.JSX.Element {
  const primary = project.worktrees.find((w) => w.primary)
  const children = project.worktrees.filter((w) => !w.primary)
  const nested = nestChildren(children)
  const top = nested.get('') ?? []
  const [childrenOpen, setChildrenOpen] = useState(true)
  const hiddenProps = useSettingsStore((s) => s.settings.ide.hiddenProps)
  const groupActive = project.worktrees.some(isActive)
  const childCards = top.map((worktree) => <WorktreeCard key={worktree.path} worktree={worktree} nested={nested} now={now} onOpen={onOpen} onMenu={onMenu} />)
  if (!primary || !showPrimary) return <div role="group" className="ide-card-stack">{childCards}</div>
  return (
    <div role="group" className={`ide-card${groupActive ? ' ide-card-on' : ''}`}>
      <WorktreeHeader worktree={primary} onOpen={() => onOpen(primary)} onMenu={(e) => onMenu(e, primary)} />
      <WorktreeExtras worktree={primary} />
      {children.length > 0 && (
        <button className="ide-child-chip" onClick={() => setChildrenOpen((v) => !v)} aria-expanded={childrenOpen}>
          <GitBranch size={11} /> {children.length} {children.length === 1 ? 'child' : 'children'} {childrenOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
        </button>
      )}
      {!hiddenProps.includes('sessions') && primary.sessions.map((session) => <SessionRow key={session.tabId} session={session} worktree={primary} now={now} onMenu={(e) => onMenu(e, primary)} />)}
      {childrenOpen && childCards}
    </div>
  )
}

const isActive = (w: IdeWorktree): boolean => w.sessions.some((s) => s.active)

/** Sidebar search: a project/worktree whose name matches stays whole; otherwise only matching sessions remain. */
export function filterTree(projects: IdeProject[], q: string): IdeProject[] {
  const hit = (s: string | null | undefined): boolean => Boolean(s && s.toLowerCase().includes(q))
  return projects.flatMap((p) => {
    if (hit(p.label)) return [p]
    const worktrees = p.worktrees.flatMap((w) => {
      if (hit(w.branch) || hit(w.path.split(/[\\/]/).pop())) return [w]
      const sessions = w.sessions.filter((s) => hit(s.title) || hit(s.agent))
      return sessions.length ? [{ ...w, sessions }] : []
    })
    return worktrees.length ? [{ ...p, worktrees }] : []
  })
}

/** Alt worktree karti; Change Parent ile altina baglananlar icinde (nestChildren). */
function WorktreeCard({ worktree, nested, now, onOpen, onMenu, projectLabel }: {
  worktree: IdeWorktree
  nested: Map<string, IdeWorktree[]>
  now: number
  onOpen: (worktree: IdeWorktree) => void
  onMenu: (e: React.MouseEvent, worktree: IdeWorktree) => void
  /** Group by Status / None: kartin hangi projeden oldugu. */
  projectLabel?: string
}): React.JSX.Element {
  const hiddenProps = useSettingsStore((s) => s.settings.ide.hiddenProps)
  const kids = nested.get(worktreeKey(worktree.path)) ?? []
  return (
    <div role="group" className={`ide-card ide-card-child${isActive(worktree) ? ' ide-card-on' : ''}${worktree.meta.sleeping ? ' ide-card-sleeping' : ''}`}>
      <WorktreeHeader worktree={worktree} projectLabel={projectLabel} onOpen={() => onOpen(worktree)} onMenu={(e) => onMenu(e, worktree)} />
      <WorktreeExtras worktree={worktree} />
      {!hiddenProps.includes('sessions') && worktree.sessions.map((session) => <SessionRow key={session.tabId} session={session} worktree={worktree} now={now} onMenu={(e) => onMenu(e, worktree)} />)}
      {kids.map((kid) => <WorktreeCard key={kid.path} worktree={kid} nested={nested} now={now} onOpen={onOpen} onMenu={onMenu} />)}
    </div>
  )
}

type DiffTotals = { added: number; deleted: number }
/** Last `git status` totals per folder, shared by every row showing it so a folder is read once per period. */
const diffCache = new Map<string, { at: number; value: DiffTotals | null }>()
const DIFF_TTL = 15000

/** Sum of the working tree's +/- lines (Conductor's sidebar badge); null when clean or not a repo. */
export function diffTotals(files: readonly { added?: number; deleted?: number }[]): DiffTotals | null {
  const added = files.reduce((n, f) => n + (f.added ?? 0), 0)
  const deleted = files.reduce((n, f) => n + (f.deleted ?? 0), 0)
  return added || deleted ? { added, deleted } : null
}

function useDiffTotals(path: string): DiffTotals | null {
  const [value, setValue] = useState<DiffTotals | null>(() => diffCache.get(path)?.value ?? null)
  useEffect(() => {
    let alive = true
    const read = (): void => {
      if (document.hidden) return
      const hit = diffCache.get(path)
      if (hit && Date.now() - hit.at < DIFF_TTL) { setValue(hit.value); return }
      diffCache.set(path, { at: Date.now(), value: hit?.value ?? null })
      void window.termflow.git.scm(path).then((s) => {
        const next = s ? diffTotals(s.files) : null
        diffCache.set(path, { at: Date.now(), value: next })
        if (alive) setValue(next)
      }).catch(() => undefined)
    }
    read()
    const timer = window.setInterval(read, DIFF_TTL)
    return () => { alive = false; window.clearInterval(timer) }
  }, [path])
  return value
}

function WorktreeHeader({ worktree, projectLabel, onOpen, onMenu }: { worktree: IdeWorktree; projectLabel?: string; onOpen: () => void; onMenu: (e: React.MouseEvent) => void }): React.JSX.Element {
  const name = worktreeName(worktree)
  const state = mostUrgent(worktree.sessions) ?? (worktree.sessions.length ? 'idle' : null)
  const diff = useDiffTotals(worktree.path)
  const branchName = worktree.branch ?? (worktree.detached ? 'detached HEAD' : 'no branch')
  // The name is often the branch itself: the second line then names the folder instead of repeating it.
  const branch = branchName === name ? folderName(worktree.path) : branchName
  return (
    <button data-tree-row role="treeitem" aria-label={name} className="ide-tree-worktree" title={worktree.path} onClick={onOpen} onContextMenu={onMenu}>
      <span className="ide-tree-worktree-line">
        <span className={`ide-dot ${state ? DOT[state] : 'ide-dot-none'}`} aria-hidden="true" />
        <span className="ide-tree-label ide-tree-name">{name}</span>
        {worktree.meta.pinned && <Pin size={11} className="ide-meta-icon" aria-label="Pinned" />}
        {worktree.meta.sleeping && <Moon size={11} className="ide-meta-icon" aria-label="Sleeping" />}
        {worktree.meta.status && <span className={`ide-status ide-status-${worktree.meta.status}`}>{STATUS_LABELS[worktree.meta.status]}</span>}
        {worktree.primary && <span className="ide-badge">primary</span>}
        {diff && (
          <span className="ide-diff-badge" aria-label={`${diff.added} lines added, ${diff.deleted} deleted`}>
            <span className="ide-review-add">+{diff.added}</span><span className="ide-review-del">-{diff.deleted}</span>
          </span>
        )}
      </span>
      <span className="ide-tree-branch">{projectLabel ? `${projectLabel} - ${branch}` : branch}</span>
    </button>
  )
}

/** Kartta not ve bagli is (Show properties ile gizlenebilir); baslik dugmesinin disinda, ic ice dugme olmasin. */
function WorktreeExtras({ worktree }: { worktree: IdeWorktree }): React.JSX.Element | null {
  const hiddenProps = useSettingsStore((s) => s.settings.ide.hiddenProps)
  const { note, link } = worktree.meta
  const showNote = note && !hiddenProps.includes('note')
  const showLink = link && !hiddenProps.includes('link')
  if (!showNote && !showLink) return null
  const url = link && /^https?:\/\//i.test(link) ? link : ''
  return (
    <div className="ide-tree-extras">
      {showLink && (url
        ? <button className="ide-link-chip" onClick={() => void window.termflow.system.openExternal(url)} title={url}><Link2 size={11} />{link.replace(/^https?:\/\/(www\.)?/i, '')}</button>
        : <span className="ide-link-chip"><Link2 size={11} />{link}</span>)}
      {showNote && <p className="ide-tree-note" title={note}>{note}</p>}
    </div>
  )
}

function SessionRow({ session, worktree, now, onMenu }: { session: IdeSession; worktree: IdeWorktree; now: number; onMenu: (e: React.MouseEvent) => void }): React.JSX.Element {
  const diff = useDiffTotals(worktree.path)
  const profileId = useTerminalStore((s) => s.tabs.find((t) => t.id === session.tabId)?.profileId ?? '')
  // Conductor: a session that finished or waits while you were elsewhere stays bold with a dot until opened.
  const unread = useTerminalStore((s) => Boolean(s.tabs.find((t) => t.id === session.tabId)?.attention)) && !session.active
  const estimated = useTerminalStore((s) => !!session.agent && session.state === 'working' &&
    !s.tabs.find((tab) => tab.id === session.tabId)?.agentHook)
  const usage = useTabResources((s) => (session.agent && session.state === 'working' ? s[session.tabId] : undefined))
  const who = session.agent ? AGENT_NAMES[session.agent] ?? session.agent : session.title
  // Conductor: the row names the work (tab title); the state is the icon. Generic titles keep "State - Agent".
  const named = Boolean(session.title && !isGenericTitle(session.title))
  const label = named ? session.title : session.agent ? `${STATE_LABELS[session.state]} - ${who}` : who
  return (
    <button
      data-tree-row
      role="treeitem"
      aria-selected={session.active}
      aria-label={`${label}, ${formatAge(session.since, now)}`}
      className={`ide-tree-session ide-session-${session.state}${session.active ? ' ide-tree-active' : ''}${unread ? ' ide-tree-unread' : ''}`}
      onClick={() => { useTerminalStore.getState().setActiveTab(session.tabId); useIdePageStore.getState().close() }}
      onContextMenu={onMenu}
      title={estimated ? session.title + ' - Activity estimated from terminal output' : session.title}
    >
      <span className="ide-session-line">
        {session.state === 'idle' ? <TabIcon shellId={profileId} /> : <StateIcon state={session.state} />}
        <span className="ide-tree-label">{label}</span>
        {unread && <span className="ide-tree-unread-dot" aria-label="Unread" />}
      </span>
      {/* Zed: second line = where it runs, what it changed, how long ago. */}
      <span className="ide-session-meta">
        <GitBranch size={10} aria-hidden="true" />
        <span className="ide-session-wt">{worktreeName(worktree)}</span>
        {diff && <><span className="ide-review-add">+{diff.added}</span><span className="ide-review-del">-{diff.deleted}</span></>}
        <span className="ide-tree-age">{formatAge(session.since, now)}</span>
      </span>
      {usage && (
        <span className="ide-session-usage" title={`This agent and its child processes: CPU ${usage.cpu}% of all cores, RAM ${formatBytes(usage.memory)} working set. Updates every 3 s.`}>
          <UsageMeter kind="cpu" value={usage.cpu} />
          <UsageMeter kind="mem" value={usage.memory} />
        </span>
      )}
    </button>
  )
}

/** Projeyi listeden kaldirir ve altindaki tum terminalleri (kabuk + ajan) kapatir. */
export function removeProject(root: string): void {
  const store = useTerminalStore.getState()
  for (const id of tabIdsInProject(store.tabs, root)) store.closeTab(id)
  const ide = useSettingsStore.getState().settings.ide
  saveIde({ projects: ide.projects.filter((p) => p !== root) })
}

/** Kaldirma onayi (native confirm yok): kac terminalin kapanacagini soyler. */
function RemoveProjectDialog({ project, onClose }: { project: IdeProject; onClose: () => void }): React.JSX.Element {
  const tabs = useTerminalStore((s) => s.tabs)
  const count = tabIdsInProject(tabs, project.root).length
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { ref.current?.focus() }, [])
  return (
    <div className="settings-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={ref} className="ide-dialog" role="alertdialog" aria-modal="true" aria-labelledby="remove-project-title" tabIndex={-1}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }}>
        <header className="ide-dialog-head">
          <div>
            <h2 id="remove-project-title">Remove project?</h2>
            <span>{project.label}</span>
          </div>
        </header>
        <section>
          <p className="ide-dialog-note">
            {count
              ? `${count} terminal${count > 1 ? 's' : ''} in this project (shells and agents) will be closed. Unsaved work in them is lost.`
              : 'This project has no open terminals.'}
          </p>
          <p className="ide-dialog-note">The folder stays on disk; only the entry in this list is removed.</p>
          <div className="ide-dialog-row">
            <button className="settings-btn" onClick={onClose}>Cancel</button>
            <button className="settings-btn settings-btn-danger" onClick={() => { removeProject(project.root); onClose() }}>
              {count ? `Remove and close ${count}` : 'Remove'}
            </button>
          </div>
        </section>
      </div>
    </div>
  )
}

function TreeContextMenu({ menu, onClose, onShowHidden, onDetails, onOpen, onRemove }: {
  menu: TreeMenu
  onClose: () => void
  onShowHidden: (root: string) => void
  onDetails: (project: IdeProject, worktree: IdeWorktree) => void
  onOpen: (worktree: IdeWorktree) => void
  onRemove: (project: IdeProject) => void
}): React.JSX.Element {
  const act = (fn: () => void) => (): void => { fn(); onClose() }
  const copy = (text: string, what: string): void => {
    void navigator.clipboard.writeText(text).then(() => useToastStore.getState().show(`${what} copied`, 'success')).catch(() => undefined)
  }
  const anchor = { left: menu.x, right: menu.x, top: menu.y, bottom: menu.y }
  if (menu.kind === 'project') {
    const { project } = menu
    return (
      <IdeMenu anchor={anchor} label={`${project.label} actions`} onClose={onClose} width={235}>
        <MenuItem onSelect={act(() => { openTerminalAt(project.root); useIdePageStore.getState().close() })}>New Terminal Here</MenuItem>
        <ProfileItems path={project.root} onClose={onClose} />
        <MenuItem onSelect={act(() => void window.termflow.system.openInEditor(project.root, 1))}>Open in Editor</MenuItem>
        <MenuItem onSelect={act(() => void window.termflow.system.openPath(project.root))}>Open in File Explorer</MenuItem>
        <MenuItem onSelect={act(() => onShowHidden(project.root))}>
          Show hidden worktrees{project.hidden.length ? ` (${project.hidden.length})` : ''}
        </MenuItem>
        <div className="ctx-menu-divider" />
        <MenuItem danger onSelect={act(() => onRemove(project))}>Remove Project</MenuItem>
      </IdeMenu>
    )
  }
  const { project, worktree } = menu
  const sessionIds = worktree.sessions.map((s) => s.tabId)
  const parent = worktree.meta.parent ? project.worktrees.find((w) => worktreeKey(w.path) === worktreeKey(worktree.meta.parent ?? '')) : undefined
  // Sleep (Orca): terminalleri kapatir, kart "uyuyor" olur; tiklayinca uyanir. Kapatma onayi sekme basina.
  const sleep = (): void => {
    for (const id of sessionIds) useTerminalStore.getState().requestCloseTab(id)
    saveWorktreeMeta(worktree.path, { sleeping: true })
  }
  const shownWorktrees = useSettingsStore.getState().settings.ide.shownWorktrees
  const wtKey = worktreeKey(worktree.path)
  return (
    <IdeMenu anchor={anchor} label="Workspace actions" onClose={onClose} width={240}>
      <div className="ctx-menu-section" role="presentation">Workspace</div>
      <MenuItem onSelect={act(() => onDetails(project, worktree))}>Update...</MenuItem>
      <MenuItem onSelect={act(() => saveWorktreeMeta(worktree.path, { pinned: !worktree.meta.pinned || undefined }))}>{worktree.meta.pinned ? 'Unpin' : 'Pin'}</MenuItem>
      {!worktree.primary && (worktree.meta.sleeping
        ? <MenuItem onSelect={act(() => onOpen(worktree))}>Wake</MenuItem>
        : <MenuItem onSelect={act(sleep)}>Sleep</MenuItem>)}
      {parent && <MenuItem onSelect={act(() => onOpen(parent))}>Open Parent</MenuItem>}
      {!worktree.primary && <MenuItem onSelect={act(() => onDetails(project, worktree))}>Change Parent...</MenuItem>}
      <div className="ctx-menu-section" role="presentation">Move to status</div>
      {STATUSES.map((status) => (
        <MenuItem key={status} checked={worktree.meta.status === status} onSelect={act(() => saveWorktreeMeta(worktree.path, { status: worktree.meta.status === status ? undefined : status }))}>
          {STATUS_LABELS[status]}
        </MenuItem>
      ))}
      <div className="ctx-menu-divider" />
      <MenuItem onSelect={act(() => { openTerminalAt(worktree.path); useIdePageStore.getState().close() })}>New Terminal Here</MenuItem>
      <ProfileItems path={worktree.path} onClose={onClose} />
      <MenuItem onSelect={act(() => useIdePageStore.getState().open('review', { cwd: worktree.path }))}>Review Changes</MenuItem>
      <MenuItem onSelect={act(() => useIdePageStore.getState().open('notes', { cwd: worktree.path }))}>Open Notes</MenuItem>
      <MenuItem onSelect={act(() => void window.termflow.system.openInEditor(worktree.path, 1))}>Open in Editor</MenuItem>
      <MenuItem onSelect={act(() => void window.termflow.system.openPath(worktree.path))}>Open in File Explorer</MenuItem>
      <MenuItem onSelect={act(() => copy(worktree.path, 'Path'))}>Copy Path</MenuItem>
      <MenuItem onSelect={act(() => copy(worktreeName(worktree), 'Worktree name'))}>Copy Worktree Name</MenuItem>
      {sessionIds.length > 0 && (
        <MenuItem onSelect={act(() => { for (const id of sessionIds) useTerminalStore.getState().markAttention(id, 'done') })}>Mark Unread</MenuItem>
      )}
      {shownWorktrees.some((p) => worktreeKey(p) === wtKey) && (
        <MenuItem onSelect={act(() => {
          const ide = useSettingsStore.getState().settings.ide
          saveIde({ shownWorktrees: ide.shownWorktrees.filter((p) => worktreeKey(p) !== wtKey) })
        })}>Hide from Sidebar</MenuItem>
      )}
      {!worktree.primary && (
        <>
          <div className="ctx-menu-divider" />
          <MenuItem danger onSelect={act(() => useTerminalStore.setState({ pendingWorktreeCleanup: { path: worktree.path, branch: worktree.branch ?? '', repoRoot: project.root, createdByApp: true } }))}>
            Delete Worktree...
          </MenuItem>
        </>
      )}
    </IdeMenu>
  )
}

/** Klasor sec, depo kokune cevir, listeye ekle. */
export async function addProject(): Promise<void> {
  const picked = await window.termflow.dialog.openDir()
  if (!picked) return
  const root = (await window.termflow.worktree.repoInfo(picked).catch(() => null))?.root ?? picked
  const ide = useSettingsStore.getState().settings.ide
  if (ide.projects.some((p) => worktreeKey(p) === worktreeKey(root))) { useToastStore.getState().show('This project is already in the list.', 'info'); return }
  saveIde({ projects: [...ide.projects, root] })
}
