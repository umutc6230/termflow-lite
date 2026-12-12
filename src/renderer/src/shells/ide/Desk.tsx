import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Activity, Archive, ArrowLeftRight, Bell, FolderOpen, GitBranch, Inbox, ListChecks, Settings2, Trash2, X } from 'lucide-react'
import { TARGET_DEFAULT_PERMISSION, type DelegatedTask as Task, type OrchestrationTarget } from '../../../../shared/types'
import { defaults, overlap, usage, summary, exhausted, type DeskAction, type DeskResult, type ProjectPlan } from '../../../../shared/desk'
import { useTerminalStore } from '../../store/terminalStore'
import { useSettingsStore } from '../../store/settingsStore'

const pages = { Inbox, Compare: ArrowLeftRight, Conflicts: GitBranch, Timeline: ListChecks, Alerts: Bell, Health: Activity, Project: Settings2, Cleanup: Trash2, Archive }
type Page = keyof typeof pages
const active = (t: Task) => t.status === 'queued' || t.status === 'running'
const money = (n?: number) => n == null ? 'Unreported' : '$' + n.toFixed(4)
const elapsed = (t: Task) => t.startedAt ? Math.round(((t.finishedAt || Date.now()) - t.startedAt) / 1000) + 's' : 'Waiting'
const api = window.termflow.orchestration
const ask = (action: DeskAction): Promise<DeskResult> => api.desk(action).catch((e: Error) => ({ error: e.message }))
const nameOf = (path: string) => path.split(/[/\\]/).pop() || path

export function Desk({tasks, close}: {tasks: Task[]; close: () => void}) {
  const terminals = useTerminalStore.getState()
  const shells = useSettingsStore(s => s.shells)
  const settings = useSettingsStore(s => s.settings)
  const permission = (a: OrchestrationTarget) => settings.orchestration.targets[a.id]?.permissionMode ??
    TARGET_DEFAULT_PERMISSION[a.id] ?? (settings.orchestration.permissionMode === 'inherit' ? settings.defaultAgentPermissionMode : settings.orchestration.permissionMode)
  function available(a: OrchestrationTarget) {
    if (!a.enabled || !a.installed || a.hasCredential === false) return false
    const mode = permission(a)
    return mode === 'full' || (mode !== 'safe' && (['claude','gemini','qwen'].includes(a.agent) ||
      (a.agent === 'codex' && window.termflow.system.platform !== 'win32')))
  }
  const current = terminals.tabs.find(t => t.id === terminals.activeTabId)
  const [root, setRoot] = useState(tasks.find(t => t.repoRoot === current?.cwd)?.repoRoot || tasks[0]?.repoRoot || current?.cwd || current?.launchCwd || '')
  const [page, setPage] = useState<Page>('Inbox')
  const [agents, setAgents] = useState<OrchestrationTarget[]>([])
  const [details, setDetails] = useState<DeskResult>({})
  const [plan, setPlan] = useState<ProjectPlan>(defaults)
  const [live, setLive] = useState<Record<string,string[]>>({})
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [compose, setCompose] = useState(false)
  const [prompt, setPrompt] = useState('')
  const [target, setTarget] = useState('')
  const [model, setModel] = useState('')
  const [other, setOther] = useState<string[]>([])
  const [check, setCheck] = useState('')
  const [after, setAfter] = useState('')
  const [diffs, setDiffs] = useState<Record<string,string>>({})
  const [lines, setLines] = useState<Record<string,string>>({})
  const [sizes, setSizes] = useState<Record<string,DeskResult>>({})
  const [confirm, setConfirm] = useState('')
  const [reload, setReload] = useState(0)
  const [tests, setTests] = useState<Record<string,string>>({})
  const project = tasks.filter(t => t.repoRoot === root)
  const visible = project.filter(t => t.mark !== 'archived')
  const ready = agents.filter(available)
  const issues = visible.filter(t => t.status === 'failed' || t.status === 'timeout')
  const conflicts = visible.flatMap((a,i) => visible.slice(i+1).flatMap(b => {
    const files = overlap(a,b,live)
    return files.length ? [{a,b,files}] : []
  }))
  const runningIds = project.filter(t => t.status === 'running').map(t => t.id).join(',')
  const totals = usage(details.charges ?? [], Date.now())
  const nearing = !!details.plan && ((details.plan.daily > 0 && totals.daily >= details.plan.daily * .8) ||
    (details.plan.monthly > 0 && totals.monthly >= details.plan.monthly * .8) ||
    (details.plan.minutes > 0 && totals.ms >= details.plan.minutes * 48000))
  const limit = exhausted(details.plan ?? defaults, details.charges ?? [], Date.now())
  const alertCount = issues.length + conflicts.length + (details.paused?.length || 0) + Number(!!limit || nearing)
  const roots = [...new Set([root, current?.cwd, ...tasks.map(t => t.repoRoot)].filter(Boolean) as string[])]
  useEffect(() => { void api.targets().then(setAgents) }, [reload])
  useEffect(() => {
    setConfirm('')
    setCompose(false)
    setMessage('')
    setDetails({})
    setPlan(defaults)
  }, [root])
  useEffect(() => {
    if (!root) return
    let stale = false
    void ask({ kind:'plan', cwd:root }).then(result => {
      if (stale) return
      if (result.root && result.root !== root) { setRoot(result.root); return }
      setDetails(result)
      if (result.plan) setPlan(p => details.root === root ? p : result.plan!)
    })
    return () => { stale = true }
  }, [root, tasks, reload])
  useEffect(() => {
    setLive({})
    if (!runningIds) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      const result = await ask({ kind:'live', ids:runningIds.split(',') })
      if (!stopped) { setLive(result.files || {}); timer = setTimeout(poll, 5000) }
    }
    void poll()
    return () => { stopped = true; clearTimeout(timer) }
  }, [runningIds])
  const choose = (next: Page) => { setPage(next); setCompose(false); setMessage(''); setConfirm('') }
  async function command(action: DeskAction, success = '') {
    setBusy(true)
    const result = await ask(action)
    setMessage(result.error || success)
    setBusy(false)
    setReload(i => i+1)
    return result
  }
  function draft(t?: Task, handoff = false) {
    setTarget(handoff ? ready.find(a => a.id !== t?.target)?.id || '' : t?.target || plan.target || ready[0]?.id || '')
    setModel(handoff ? '' : t ? (t.model || '') : plan.model)
    setPrompt(t?.prompt === '[Expired]' ? '' : t?.prompt || '')
    setCheck(t?.checkCommand || '')
    setAfter(t?.status === 'done' && t.commit ? t.id : '')
    setOther([])
    setMessage('')
    setCompose(true)
  }
  async function inspect(t: Task) {
    if (diffs[t.id]) { setDiffs(d => ({ ...d, [t.id]: '' })); return }
    const result = await ask({kind:'inspect', id:t.id})
    setDiffs(d => ({ ...d, [t.id]:result.diff || result.error || 'No diff' }))
  }
  function card(t: Task) {
    const parent = project.find(p => p.id === t.after)
    const chain = [t]
    let ancestor = parent
    while (ancestor && chain.length < project.length && !chain.includes(ancestor)) {
      chain.unshift(ancestor)
      ancestor = project.find(p => p.id === chain[0].after)
    }
    return <article key={t.id}>
      <div className="desk-row"><strong>{t.label}</strong><span>{t.model || 'CLI default'}</span><span>{t.mode}</span><small>{t.id}</small></div>
      {page !== 'Compare' && <h3>{t.prompt.slice(0,240)}</h3>}
      <p className={t.status === 'failed' ? 'desk-error' : ''}>{summary(t)} {t.mark === 'accepted' && ' · Accepted'}</p>
      <p>{elapsed(t)} · {t.cost == null ? 'Cost unreported' : money(t.cost)} · {t.changedFiles.length} {t.changedFiles.length === 1 ? 'file' : 'files'} · {t.check ? 'Check exit ' + t.check.code : 'No check result'}</p>
      {t.after && <p>Depends on {t.after} {parent?.label}</p>}
      {t.from && <p>Quota handoff from {t.from}</p>}
      {t.lastMessage && <details><summary>Agent response</summary><pre>{t.lastMessage}</pre></details>}
      {t.check && <details><summary>Check output</summary><pre>{t.check.output || 'No output'}</pre></details>}
      <div className="desk-row">
        {t.commit && <button onClick={() => void inspect(t)}>{diffs[t.id] ? 'Hide diff' : 'View diff'}</button>}
        {active(t) ? <button onClick={() => void api.cancel(t.id)}>Stop</button> : <>
          {t.status === 'done' && t.mark !== 'accepted' && <button onClick={() => void command({ kind:'mark', id:t.id, mark:'accepted' }, 'Accepted for review. No changes applied to your checkout.')}>Accept</button>}
          {t.commit && <button onClick={async () => {
            await window.termflow.clipboard.writeText('git cherry-pick ' + chain.map(c => c.commit).join(' '))
            setMessage('Copied Git command. Review before running in your checkout.')
          }}>Copy apply{chain.length > 1 ? ' chain' : ''}</button>}
          <button onClick={() => draft(t)}>{t.status === 'done' ? 'Follow up' : 'Retry'}</button>
          <button onClick={() => draft(t,true)}>Hand off</button>
          <button onClick={() => void command({kind:'mark',id:t.id,mark:t.mark === 'archived' ? 'open' : 'archived'})}>{t.mark === 'archived' ? 'Restore' : 'Archive'}</button>
        </>}
      </div>
      {diffs[t.id] && <pre>{diffs[t.id]}</pre>}
    </article>
  }
  const options = ready.map(a => <option key={a.id} value={a.id}>{a.label} ({permission(a)})</option>)
  const waiting = visible.filter(t => active(t) || (t.status === 'done' && t.mark !== 'accepted'))
  const groups = [...new Set(project.map(t => t.group).filter(Boolean))]
  const archived = project.filter(t => t.mark === 'archived')
  const cleanable = project.filter(t => !active(t) && t.worktreePath)
  const view = createPortal(<div className="desk-shade" onKeyDown={e => {
    if (e.key === 'Escape') { e.stopPropagation(); if (compose) setCompose(false); else close() }
  }}>
    <section className="desk-window" role="dialog" aria-label="Task center" aria-modal="true">
      <header>
        <h2>Task center</h2>
        <select disabled={busy} aria-label="Project" value={root} title={root} onChange={e => setRoot(e.target.value)}>
          {!root && <option value="">Choose a project</option>}
          {roots.map(r => <option key={r} value={r}>{roots.filter(x => nameOf(x) === nameOf(r)).length > 1 ? r : nameOf(r)}</option>)}
        </select>
        <button title="Choose folder" aria-label="Choose folder" onClick={async () => {
          const path = await window.termflow.dialog.openDir()
          if (path) setRoot(path)
        }}><FolderOpen size={16}/></button>
        <button className="desk-primary" disabled={!details.root || busy} onClick={() => draft()}>New task</button>
        <button autoFocus onClick={close} aria-label="Close task center"><X size={16}/></button>
      </header>
      <div className="desk-body">
        <nav>{(Object.keys(pages) as Page[]).map(key => {
          const Icon = pages[key]
          const count = key === 'Alerts' ? alertCount : key === 'Inbox' ? waiting.length : key === 'Conflicts' ? conflicts.length : 0
          return <button key={key} aria-pressed={!compose && page === key} onClick={() => choose(key)}><Icon size={15}/>{key}{count > 0 && <small>{count}</small>}</button>
        })}</nav>
        <main key={compose ? 'new' : page}>
          <div className="desk-row"><h2>{compose ? 'New task' : page}</h2><span>{nameOf(root)}</span></div>
          {!settings.orchestration.enabled && <p>Enable Orchestration in Settings to start tasks.</p>}
          {message && <p role="status">{message}</p>}
          {details.error && <p className="desk-error">{details.error}</p>}
          {nearing && !limit && <p>At least 80% of a project limit has been used.</p>}
          {limit && <p className="desk-error">{limit}</p>}
          {compose ? <form onSubmit={async e => {
            e.preventDefault()
            if (busy) return
            const result = await command({kind:'launch', cwd:root, targets:[target,...other], prompt, check, after:after || undefined, model})
            if (result.ids?.length) { setCompose(false); setPage(other.length ? 'Compare' : 'Inbox') }
          }}>
            <label>Instructions<textarea required maxLength={20000} value={prompt} onChange={e => setPrompt(e.target.value)} /></label>
            <div className="desk-grid">
              <label>Agent<select aria-label="Agent" required value={target} onChange={e => { setTarget(e.target.value); setModel(''); setOther([]) }}><option value="">Select agent</option>{options}</select></label>
              <label>Model for primary agent<input value={model} placeholder="CLI default" onChange={e => setModel(e.target.value)}/></label>
            </div>
            <label>Start after<select value={after} onChange={e => setAfter(e.target.value)}><option value="">Current HEAD</option>
              {project.filter(t => active(t) || t.status === 'done' && t.commit).map(t => <option key={t.id} value={t.id}>{t.id} · {t.prompt.slice(0,72)}</option>)}
            </select></label>
            <label>Verification command<input placeholder="Optional, e.g. npm test" value={check} onChange={e => setCheck(e.target.value)}/></label>
            <p>Runs as a local shell command in each checkout. Only enter commands you trust.</p>
            <h3>Compare with up to two more agents</h3>
            <div className="desk-row">{ready.filter(a => a.id !== target).map(a => <label key={a.id} className="desk-choice"><input type="checkbox" checked={other.includes(a.id)} disabled={other.length >= 2 && !other.includes(a.id)}
              onChange={e => setOther(e.target.checked ? [...other,a.id] : other.filter(id => id !== a.id))}/>{a.label}</label>)}</div>
            <p>Each agent starts from the same commit in a separate checkout. Local uncommitted edits are excluded.</p>
            <div className="desk-row"><button className="desk-primary" disabled={busy || !!limit || !settings.orchestration.enabled || !ready.some(a => a.id === target) || !prompt.trim()} type="submit">{other.length ? 'Run comparison' : 'Queue task'}</button>
              <button type="button" onClick={() => setCompose(false)}>Cancel</button></div>
          </form> : <>
          {page === 'Inbox' && <>
            <p>{waiting.length} active or awaiting review · {issues.length} need attention</p>
            {!project.length && <p>Choose a Git project and queue a task. Completed changes stay in separate worktrees until you apply them.</p>}
            {visible.map(card)}
          </>}
          {page === 'Archive' && (archived.length ? archived.map(card) : <p>No archived tasks. Archiving keeps the checkout and its commit.</p>)}
          {page === 'Compare' && <>
            {!groups.length && <p>Choose additional agents in New task to compare the same instructions and checks.</p>}
            {groups.map(group => {
              const runs = project.filter(t => t.group === group)
              return <section key={group}>
                <h3>{runs[0].prompt.slice(0,100)}</h3>
                <p>Base {runs[0].base?.slice(0,10)} · {runs[0].checkCommand || 'No verification command'}</p>
                <div className="desk-grid">{runs.map(card)}</div>
              </section>
            })}
          </>}
          {(page === 'Conflicts' || page === 'Alerts') && <>
            {page === 'Alerts' && <>
              {!!details.paused?.length && <p>Paused after repeated failures: {details.paused.join(', ')}. Reset in Health.</p>}
              {!alertCount && <p>No failures, budget limits or overlapping files.</p>}
              {issues.map(card)}
            </>}
            {page === 'Conflicts' && <p>Files changed by multiple tasks. Shared files may merge cleanly. Active checkouts refresh every 5 seconds.</p>}
            {!conflicts.length && page === 'Conflicts' && <p>No overlapping files detected.</p>}
            {conflicts.map(({a,b,files}) => <article key={a.id+b.id}>
              <strong>{a.label} · {b.label}</strong><pre>{files.join('\n')}</pre>
              {a.commit && b.commit && <button disabled={busy} onClick={async () => {
                const result = await command({kind:'lines',left:a.id,right:b.id})
                setLines(old => ({ ...old, [a.id+b.id]: result.lines?.join('\n') || result.error || 'No shared text ranges. Review binary files and renames separately.' }))
              }}>Check overlapping lines</button>}
              {lines[a.id+b.id] && <pre>{lines[a.id+b.id]}</pre>}
              <div className="desk-grid">{[a,b].map(card)}</div>
            </article>)}
          </>}
          {page === 'Timeline' && <>
            <p>Delegated Git changes by completion time</p>
            {project.filter(t => t.commit).sort((a,b) => (b.finishedAt || 0)-(a.finishedAt || 0)).map(t =>
              <article key={t.id}><strong>{new Date(t.finishedAt || t.createdAt).toLocaleString()} · {t.label}</strong>
                <p>{t.branch} · {t.commit?.slice(0,10)}</p><pre>{t.diffStat}</pre>
                <button onClick={() => void inspect(t)}>Toggle diff</button>{diffs[t.id] && <pre>{diffs[t.id]}</pre>}
              </article>)}
          </>}
          {page === 'Health' && <>
            <div className="desk-row"><button onClick={() => setReload(n => n+1)}>Refresh</button>
              <button onClick={() => { close(); useSettingsStore.getState().openSettings('orchestration') }}>Permissions</button>
            </div>
            <p>Test runs a real verification task in a temporary repository and may incur usage charges.</p>
            {agents.map(a => <article key={a.id}><div className="desk-row"><strong>{a.label}</strong>
              <span>{!a.installed ? 'CLI missing' : !a.enabled ? 'Disabled' : a.hasCredential === false ? 'Missing key' : available(a) ? 'Installed' : 'Blocked by permissions'} · {permission(a)}</span>
              {ready.includes(a) && <button disabled={busy} onClick={async () => {
                setBusy(true)
                try {
                  const result = await api.test(a.id,a.model || '')
                  setTests(old => ({...old, [a.id]: result.ok ? 'Verified in ' + result.latencyMs + ' ms' : result.error || 'Test failed'}))
                } catch { setMessage('Unable to test agent') } finally { setBusy(false) }
              }}>Test</button>}
              {details.paused?.includes(a.id) && <button onClick={() => void command({kind:'reset',cwd:root,target:a.id},'Retries enabled')}>Reset failures</button>}
            </div><p>{tests[a.id] || a.model}</p></article>)}
          </>}
          {page === 'Project' && <>
            <p>Today {money(totals.daily)} · {Math.ceil(totals.ms/60000)} min · Month {money(totals.monthly)} · {totals.unknown} unpriced runs</p>
            <div className="desk-row">{[...totals.agents].map(([agent,cost]) => <span key={agent}>{agent} {money(cost)}</span>)}</div>
            <h3>Limits for delegated tasks</h3>
            <div className="desk-grid">{(['daily','monthly','minutes'] as const).map((field,i) =>
              <label key={field}>{['Daily USD','Monthly USD','Daily minutes'][i]}
                <input type="number" min="0" step="any" value={plan[field]} onChange={e => setPlan({...plan,[field]:Number(e.target.value)})}/>
              </label>)}</div>
            <p>Zero disables a limit. Only reported costs count. Active runs can exceed a limit. New runs stop once it is reached.</p>
            <h3>Workspace defaults</h3>
            <div className="desk-grid">
              <label>Agent<select value={plan.target} onChange={e => setPlan({...plan,target:e.target.value,model:''})}><option value="">First available</option>{options}</select></label>
              <label>Model<input value={plan.model} onChange={e => setPlan({...plan,model:e.target.value})}/></label>
              <label>Shell<select value={plan.shell} onChange={e => setPlan({...plan,shell:e.target.value})}><option value="">System default</option>{shells.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
              <label>Layout<select value={plan.panes} onChange={e => setPlan({...plan,panes:Number(e.target.value) as 1|2|4})}>{[1,2,4].map(n => <option key={n} value={n}>{n} terminal{n>1?'s':''}</option>)}</select></label>
            </div>
            <label>Automatic quota handoff<select value={plan.backup} onChange={e => setPlan({...plan,backup:e.target.value})}><option value="">Off</option>{options}</select></label>
            <p>When a quota error is detected, retry once with this agent. The original prompt and check are reused in a fresh checkout. Partial edits stay in the first checkout.</p>
            <div className="desk-row">
              <button className="desk-primary" disabled={!details.root || busy} onClick={() => void command({kind:'plan',cwd:root,plan},'Project defaults saved')}>Save project</button>
              <button disabled={!details.root || !shells.length} onClick={() => {
                terminals.openProject(root,shells.find(s => s.id === plan.shell)?.id || shells[0].id,plan.panes)
                close()
              }}>Open layout</button>
            </div>
          </>}
          {page === 'Cleanup' && <>
            <p>Inspect finished worktrees before removal. Deleting removes the checkout and its branch, including unapplied work.</p>
            {!cleanable.length && <p>No finished worktrees in this project.</p>}
            {cleanable.map(t => {
              const info = sizes[t.id]
              return <article key={t.id}><strong>{t.label} · {t.mark || 'Unreviewed'}</strong>
                <p>{t.worktreePath}</p>
                {info?.bytes != null && <p>{(info.bytes/1048576).toFixed(2)} MB · {info.files?.[t.id]?.length || 0} local changes</p>}
                <div className="desk-row"><button disabled={busy} onClick={async () => {
                  const result = await command({kind:'inspect',id:t.id,size:true})
                  setSizes(old => ({...old,[t.id]:result}))
                }}>Measure</button>
                {info?.bytes != null && <button disabled={busy} className="desk-error" onClick={async () => {
                  if (confirm !== t.id) { setConfirm(t.id); return }
                  setBusy(true)
                  try {
                    const result = await api.discard(t.id)
                    setMessage(result.ok ? 'Worktree removed' : result.error || 'Removal failed')
                  } finally { setBusy(false); setConfirm('') }
                }}>{confirm === t.id ? 'Delete worktree and branch' : 'Remove'}</button>}
                {confirm === t.id && <button onClick={() => setConfirm('')}>Cancel</button>}</div>
              </article>
            })}
          </>}
          </>}
        </main>
      </div>
    </section>
  </div>, document.body)
  return view
}
