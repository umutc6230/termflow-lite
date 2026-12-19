import { ROW_HEIGHT, scmRows, scmWindow } from './scmWindow'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, CircleCheck, CircleDashed, CircleX, CloudUpload, FileDiff, GitMerge, GitPullRequest, LoaderCircle, Minus, MoreHorizontal, Plus, RefreshCw } from 'lucide-react'
import { mergeReadiness, type ScmAction, type ScmCheck, type ScmChecks, type ScmFile, type ScmPr, type ScmState } from '../../../../shared/ipc'
import { useTerminalStore } from '../../store/terminalStore'
import { useToastStore } from '../../store/toastStore'
import { IdeMenu, MenuItem, anchorOf, type MenuAnchor } from './IdeMenu'
import { useIdePageStore } from './pages/idePageStore'

/** Sag panelin izledigi klasor: aktif sekmenin worktree'si ya da klasoru (AgentsPanel ile ayni kural). */
export function useWorkspaceCwd(): string {
  return useTerminalStore((s) => {
    const active = s.tabs.find((t) => t.id === s.activeTabId)
    return active?.worktree?.path || active?.cwd || active?.launchCwd || ''
  })
}

/**
 * `fresh(dir)` is false once the panel has moved to another folder: a slow git/gh answer for the old repo
 * must not overwrite the new one after a quick tab switch.
 */
function useFresh(cwd: string): (dir: string) => boolean {
  const current = useRef(cwd)
  current.current = cwd
  return useCallback((dir: string) => current.current === dir, [])
}

/** Polling skips a hidden window (minimized, in the tray); focus brings it up to date. */
const idle = (): boolean => document.hidden

const staged = (f: ScmFile): boolean => f.index !== ' ' && f.index !== '?'
const unstaged = (f: ScmFile): boolean => f.work !== ' '
const letter = (code: string): string => (code === '?' ? 'U' : code)
const fail = (error: string): void => useToastStore.getState().show(error, 'error')

function FileRow({ file, code, action, onAction, cwd }: { file: ScmFile; code: string; action: 'stage' | 'unstage'; onAction: (a: ScmAction) => void; cwd: string }): React.JSX.Element {
  const shown = file.path.replace(/\/$/, '') // takip edilmeyen klasor `dir/` gelir
  const slash = shown.lastIndexOf('/')
  return (
    <li className="ide-scm-file" style={{ height: ROW_HEIGHT }}>
      <button className="ide-scm-name" onClick={() => useIdePageStore.getState().open('review', { cwd, file: file.path })} title={`${file.path}\nShow changes`}>
        {slash > 0 && <small>{shown.slice(0, slash + 1)}</small>}
        <span>{shown.slice(slash + 1)}</span>
      </button>
      {file.added !== undefined && (
        <span className="ide-scm-stat" aria-label={`${file.added} added, ${file.deleted ?? 0} deleted`}>
          {file.added > 0 && <span className="ide-review-add">+{file.added}</span>}
          {(file.deleted ?? 0) > 0 && <span className="ide-review-del">-{file.deleted}</span>}
        </span>
      )}
      <button className="ide-icon-btn ide-scm-act" onClick={() => onAction({ kind: action, paths: [file.path] })} title={action === 'stage' ? 'Stage' : 'Unstage'} aria-label={`${action === 'stage' ? 'Stage' : 'Unstage'} ${file.path}`}>
        {action === 'stage' ? <Plus size={13} /> : <Minus size={13} />}
      </button>
      <span className={`ide-scm-code ide-scm-${letter(code)}`}>{letter(code)}</span>
    </li>
  )
}

function FileGroup({ title, files, action, tree, onAction, cwd }: { title: string; files: ScmFile[]; action: 'stage' | 'unstage'; tree: boolean; onAction: (a: ScmAction) => void; cwd: string }): React.JSX.Element | null {
  const [open, setOpen] = useState(true)
  const list = useRef<HTMLUListElement>(null)
  const rows = useMemo(() => scmRows(files, tree), [files, tree])
  const count = rows.length
  const [[offset, height], setViewport] = useState([0, 720])
  const [start, end] = scmWindow(count, offset, height)
  useLayoutEffect(() => {
    const ul = list.current
    const viewport = ul?.closest<HTMLElement>('.ide-scm-lists')
    if (!ul || !viewport || count <= 100) return
    const measure = (): void => {
      const top = viewport.getBoundingClientRect().top - ul.getBoundingClientRect().top
      const size = viewport.clientHeight
      setViewport((old) => old[0] === top && old[1] === size ? old : [top, size])
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(viewport)
    // Expanding the staged group moves the second list without resizing its viewport.
    for (const child of viewport.children) observer.observe(child)
    viewport.addEventListener('scroll', measure, { passive: true })
    return () => {
      observer.disconnect()
      viewport.removeEventListener('scroll', measure)
    }
  }, [open, count, action])
  if (!files.length) return null
  return (
    <section className="ide-scm-group">
      <div className="ide-scm-group-head">
        <button onClick={() => setOpen(!open)} aria-expanded={open}>{open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}{title}</button>
        <button className="ide-icon-btn" onClick={() => onAction({ kind: action, paths: files.map((f) => f.path) })} title={action === 'stage' ? 'Stage all' : 'Unstage all'} aria-label={action === 'stage' ? 'Stage all changes' : 'Unstage all changes'}>
          {action === 'stage' ? <Plus size={13} /> : <Minus size={13} />}
        </button>
        <span className="ide-count">{files.length}</span>
      </div>
      {open && (
        <ul ref={list} style={{ paddingTop: start * ROW_HEIGHT, paddingBottom: (count - end) * ROW_HEIGHT }}>
          {rows.slice(start, end).map((file, i) => typeof file === 'string'
            ? <li key={`dir:${start + i}`} className="ide-scm-dir" title={file} style={{ height: ROW_HEIGHT, boxSizing: 'border-box', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{file}</li>
            : <FileRow key={file.path} file={file} code={action === 'stage' ? file.work : file.index} action={action} onAction={onAction} cwd={cwd} />
          )}
        </ul>
      )}
    </section>
  )
}

/** Sag panel "Source Control" (PRD 4.9, F2.3). Diff goruntuleyici Faz 4; dosyaya tiklamak VS Code'da acar. */
export function SourceControlPanel(): React.JSX.Element {
  const cwd = useWorkspaceCwd()
  const [state, setState] = useState<ScmState | null | undefined>(undefined)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState('')
  const [tree, setTree] = useState(false)
  const [commitsOpen, setCommitsOpen] = useState(false)
  const [menu, setMenu] = useState<MenuAnchor | null>(null)

  const fresh = useFresh(cwd)
  const refresh = useCallback((): void => {
    if (!cwd) { setState(null); return }
    void window.termflow.git.scm(cwd).then((s) => { if (fresh(cwd)) setState(s) }).catch(() => { if (fresh(cwd)) setState(null) })
  }, [cwd, fresh])

  useEffect(() => {
    setState(undefined)
    refresh()
    // Ajanlar dosya degistirirken panel canli kalsin; yalniz panel acikken.
    const timer = window.setInterval(() => { if (!idle()) refresh() }, 4000)
    window.addEventListener('focus', refresh)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', refresh) }
  }, [refresh])
  // The tab badge reads this instead of polling git a second time while the panel is open.
  useEffect(() => { if (state !== undefined) useScmCount.getState().set(state ? state.files.length : null) }, [state])

  const act = async (action: ScmAction, label = action.kind): Promise<boolean> => {
    setBusy(label)
    const result = await window.termflow.git.scmRun(cwd, action).catch(() => ({ ok: false as const, error: 'Git command failed.' }))
    setBusy('')
    if (!result.ok) fail(result.error)
    refresh()
    return result.ok
  }

  const commit = async (): Promise<void> => {
    if (await act({ kind: 'commit', message })) setMessage('')
  }

  if (state === undefined) return <div className="ide-agents"><div className="ide-note"><LoaderCircle size={14} className="spin" /> Reading repository...</div></div>
  if (!state) return <div className="ide-agents"><div className="ide-note">The active workspace is not a git repository.</div></div>

  const stagedFiles = state.files.filter(staged)
  const changes = state.files.filter(unstaged)
  const canCommit = Boolean(message.trim()) && stagedFiles.length > 0 && !busy
  return (
    <div className="ide-agents ide-scm">
      <div className="ide-panel-head">
        <div>
          <strong>Source Control</strong>
          <span className="ide-scm-branch" title={state.upstream ? `${state.branch} -> ${state.upstream}` : state.branch}>
            {state.branch}{state.upstream && <> {'->'} {state.upstream}</>}
            {state.behind > 0 && <> <ArrowDown size={11} />{state.behind}</>}
            {state.ahead > 0 && <> <ArrowUp size={11} />{state.ahead}</>}
          </span>
        </div>
        <button className="ide-icon-btn" onClick={() => useIdePageStore.getState().open('review', { cwd })} title="Review changes (diff, comments)" aria-label="Review changes"><FileDiff size={14} /></button>
        <button className="ide-icon-btn" onClick={() => void act({ kind: 'create-pr' })} disabled={Boolean(busy)} title="Create pull request (gh)" aria-label="Create PR"><GitPullRequest size={14} /></button>
        <button className="ide-icon-btn" onClick={(e) => setMenu(menu ? null : anchorOf(e.currentTarget))} title="More actions" aria-label="Source control actions" aria-haspopup="menu"><MoreHorizontal size={14} /></button>
      </div>
      {menu && (
        <IdeMenu anchor={menu} label="Source control actions" onClose={() => setMenu(null)}>
          <MenuItem checked={tree} onSelect={() => { setMenu(null); setTree(!tree) }}>View as Tree</MenuItem>
          <MenuItem onSelect={() => { setMenu(null); refresh() }}>Refresh</MenuItem>
          <MenuItem onSelect={() => { setMenu(null); void act({ kind: 'fetch' }) }}>Fetch</MenuItem>
        </IdeMenu>
      )}
      {/* Conductor order: what changed first, the commit box under it. */}
      <div className="ide-scm-lists">
        {state.files.length === 0 && <div className="ide-note">No changes in the working tree.</div>}
        <FileGroup title="Staged Changes" files={stagedFiles} action="unstage" tree={tree} onAction={(a) => void act(a)} cwd={cwd} />
        <FileGroup title="Changes" files={changes} action="stage" tree={tree} onAction={(a) => void act(a)} cwd={cwd} />
      </div>
      <textarea
        className="ide-scm-message"
        placeholder={`Message (Ctrl+Enter to commit on "${state.branch}")`}
        value={message}
        rows={2}
        onChange={(e) => setMessage(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && e.ctrlKey && canCommit) { e.preventDefault(); void commit() } }}
        aria-label="Commit message"
      />
      <div className="ide-scm-actions">
        <button className="settings-btn settings-btn-primary" disabled={!canCommit} onClick={() => void commit()} title={stagedFiles.length === 0 ? 'Stage changes first' : 'Commit staged changes'}>
          {busy === 'commit' ? <LoaderCircle size={13} className="spin" /> : null} Commit
        </button>
        {state.upstream && state.behind > 0 && (
          <button className="settings-btn" disabled={Boolean(busy)} onClick={() => void act({ kind: 'pull' })} title={`Pull ${state.behind} commit(s) from ${state.upstream} (fast-forward only)`}>
            {busy === 'pull' ? <LoaderCircle size={13} className="spin" /> : <ArrowDown size={13} />} Pull {state.behind}
          </button>
        )}
        {(!state.upstream || state.ahead > 0) && state.branch !== 'HEAD' && (
          <button className="settings-btn" disabled={Boolean(busy)} onClick={() => void act({ kind: 'push' })}>
            {busy === 'push' ? <LoaderCircle size={13} className="spin" /> : <CloudUpload size={13} />} {state.upstream ? `Push ${state.ahead}` : 'Publish Branch'}
          </button>
        )}
      </div>
      <section className="ide-scm-group ide-scm-commits">
        <div className="ide-scm-group-head">
          <button onClick={() => setCommitsOpen(!commitsOpen)} aria-expanded={commitsOpen}>{commitsOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}COMMITS</button>
        </div>
        {commitsOpen && (
          <ul>
            {state.commits.length === 0 && <li className="ide-note">No commits yet.</li>}
            {state.commits.map((c) => (
              <li key={c.hash} className="ide-scm-commit" title={`${c.hash} by ${c.author}, ${c.when}`}>
                <span>{c.subject}</span><small>{c.when}</small>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

/** Last changed-file count, written by whichever side is reading git: the open Changes panel or the badge. */
const useScmCount = create<{ count: number | null; set(count: number | null): void }>()((set) => ({ count: null, set: (count) => set({ count }) }))

/**
 * Changed-file count of the active workspace, for the right panel's "Changes" tab badge. `panelOpen`: the
 * Changes panel already polls the same `git status`, so the badge takes its number instead of a second poll.
 */
export function useChangeCount(panelOpen = false): number | null {
  const cwd = useWorkspaceCwd()
  const count = useScmCount((s) => s.count)
  const setCount = useScmCount((s) => s.set)
  useEffect(() => {
    if (!cwd) { setCount(null); return }
    if (panelOpen) return
    let alive = true
    const read = (): void => { void window.termflow.git.scm(cwd).then((s) => { if (alive) setCount(s ? s.files.length : null) }).catch(() => undefined) }
    read()
    const timer = window.setInterval(() => { if (!idle()) read() }, 5000)
    return () => { alive = false; window.clearInterval(timer) }
  }, [cwd, panelOpen, setCount])
  return count
}

const METHODS: { id: 'squash' | 'merge' | 'rebase'; label: string }[] = [
  { id: 'squash', label: 'Squash and merge' },
  { id: 'merge', label: 'Create a merge commit' },
  { id: 'rebase', label: 'Rebase and merge' }
]

/**
 * PR bar on top of the right panel (Conductor parity): PR number, one-line readiness from checks,
 * conflicts and review, and Merge behind an in-app confirmation. Hidden when the branch has no PR.
 */
export function PrBar(): React.JSX.Element | null {
  const cwd = useWorkspaceCwd()
  const [pr, setPr] = useState<ScmPr | null>(null)
  const [checks, setChecks] = useState<ScmCheck[]>([])
  const [confirm, setConfirm] = useState(false)
  const [method, setMethod] = useState<'squash' | 'merge' | 'rebase'>('squash')
  const [busy, setBusy] = useState(false)

  const fresh = useFresh(cwd)
  const refresh = useCallback((): void => {
    if (!cwd) { setPr(null); return }
    void window.termflow.git.pr(cwd).then((next) => {
      if (!fresh(cwd)) return
      setPr(next)
      if (next && next.state === 'OPEN') void window.termflow.git.checks(cwd).then((c) => { if (fresh(cwd)) setChecks(c.checks) })
    })
  }, [cwd, fresh])
  useEffect(() => {
    setPr(null)
    setChecks([])
    // A merge confirmation belongs to the PR it was opened for.
    setConfirm(false)
    refresh()
    const timer = window.setInterval(() => { if (!idle()) refresh() }, 30000)
    return () => window.clearInterval(timer)
  }, [refresh])

  useEffect(() => {
    if (!confirm) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setConfirm(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [confirm])

  if (!pr) return null
  const ready = mergeReadiness(pr, checks)
  const merge = async (): Promise<void> => {
    setBusy(true)
    const result = await window.termflow.git.scmRun(cwd, { kind: 'merge', method })
    setBusy(false)
    setConfirm(false)
    if (result.ok) useToastStore.getState().show(`Pull request #${pr.number} merged.`, 'success')
    else fail(result.error)
    refresh()
  }
  return (
    <div className="ide-prbar">
      <div className="ide-prbar-row">
        <button className="ide-prbar-num" onClick={() => void window.termflow.system.openExternal(pr.url)} title={`${pr.title}\nOpen on GitHub`}>
          <GitPullRequest size={13} />#{pr.number}
        </button>
        <span className={`ide-prbar-state ide-prbar-${ready.tone}`} title={pr.title}>
          {ready.tone === 'ok' ? <CircleCheck size={13} /> : ready.tone === 'bad' ? <CircleX size={13} /> : ready.tone === 'wait' ? <CircleDashed size={13} /> : <GitMerge size={13} />}
          {ready.label}
        </span>
        {pr.state === 'OPEN' && (
          <button className={`settings-btn${ready.canMerge ? ' settings-btn-primary' : ''} ide-prbar-merge`} disabled={busy || !ready.canMerge} onClick={() => setConfirm(true)} title={ready.canMerge ? 'Merge this pull request' : ready.label}>
            <GitMerge size={13} /> Merge
          </button>
        )}
      </div>
      {confirm && (
        <div className="ide-checkpoint-confirm" role="alertdialog" aria-label="Confirm merge">
          <span>Merge #{pr.number} "{pr.title}" on GitHub? The branch is kept.</span>
          <select className="settings-input" value={method} onChange={(e) => setMethod(e.target.value as typeof method)} aria-label="Merge method">
            {METHODS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
          <div>
            <button className="settings-btn" onClick={() => setConfirm(false)}>Cancel</button>
            <button className="settings-btn settings-btn-primary" disabled={busy} onClick={() => void merge()}>{busy ? <LoaderCircle size={13} className="spin" /> : null} Merge</button>
          </div>
        </div>
      )}
    </div>
  )
}

const CHECK_ICON: Record<string, React.JSX.Element> = {
  SUCCESS: <CircleCheck size={14} className="ide-check-ok" />,
  FAILURE: <CircleX size={14} className="ide-check-fail" />,
  ERROR: <CircleX size={14} className="ide-check-fail" />,
  CANCELLED: <CircleX size={14} className="ide-check-fail" />
}

/** Sag panel "Checks" (PRD 4.9, F2.4): aktif dalin PR check'leri; PR yoksa Publish Branch. */
export function ChecksPanel(): React.JSX.Element {
  const cwd = useWorkspaceCwd()
  const [checks, setChecks] = useState<ScmChecks | null>(null)
  const [upstream, setUpstream] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const fresh = useFresh(cwd)
  const refresh = useCallback((): void => {
    setChecks(null)
    if (!cwd) { setChecks({ pr: false, checks: [] }); return }
    void window.termflow.git.checks(cwd).then((c) => { if (fresh(cwd)) setChecks(c) })
    void window.termflow.git.scm(cwd).then((s) => { if (fresh(cwd)) setUpstream(s ? s.upstream : null) })
  }, [cwd, fresh])
  useEffect(refresh, [refresh])

  const publish = async (): Promise<void> => {
    setBusy(true)
    const result = await window.termflow.git.scmRun(cwd, { kind: 'push' })
    setBusy(false)
    if (!result.ok) fail(result.error)
    refresh()
  }

  return (
    <div className="ide-agents">
      <div className="ide-panel-head">
        <div><strong>Checks</strong><span>Pull request checks for the active branch</span></div>
        <button className="ide-icon-btn" onClick={refresh} title="Refresh" aria-label="Refresh checks"><RefreshCw size={14} /></button>
      </div>
      {!checks && <div className="ide-note"><LoaderCircle size={14} className="spin" /> Loading checks...</div>}
      {checks?.error && <div className="ide-note ide-note-error">{checks.error}</div>}
      {checks && !checks.error && !checks.pr && (
        <div className="ide-scm-empty">
          <p>{upstream === '' ? 'This branch has no upstream yet. Publish it, then open a pull request to see its checks.' : 'No pull request for this branch yet.'}</p>
          {upstream === '' && <button className="settings-btn" disabled={busy} onClick={() => void publish()}>{busy ? <LoaderCircle size={13} className="spin" /> : <CloudUpload size={13} />} Publish Branch</button>}
        </div>
      )}
      {checks?.pr && checks.checks.length === 0 && <div className="ide-note">No checks reported on this pull request.</div>}
      {checks?.pr && checks.checks.length > 0 && (
        <ul className="ide-session-list">
          {checks.checks.map((check) => (
            <li key={`${check.workflow}/${check.name}`}>
              <button className="ide-check-row" onClick={() => check.link && void window.termflow.system.openExternal(check.link)} title={check.link || check.state}>
                {CHECK_ICON[check.state] ?? <CircleDashed size={14} className="ide-check-wait" />}
                <span>{check.workflow ? `${check.workflow} / ${check.name}` : check.name}</span>
                <small>{check.state.toLowerCase()}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
