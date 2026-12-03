import { useEffect, useState } from 'react'
import { GitBranch, KeyRound, LoaderCircle, RefreshCw, Search, Trash2 } from 'lucide-react'
import type { LinearFilter, LinearIssue } from '../../../../../shared/ipc'
import { relativeTime } from '../../../components/AgentSessions'
import { useToastStore } from '../../../store/toastStore'

const KEY_ID = 'linear'
const FILTERS: { id: LinearFilter; label: string }[] = [{ id: 'open', label: 'Open' }, { id: 'mine', label: 'Assigned to me' }, { id: 'done', label: 'Done' }]

/**
 * Linear issues on the Tasks page (Conductor parity). The personal API key is saved encrypted in the
 * provider secret store and never comes back to this page; "Start worktree" uses Linear's branch name.
 */
export function LinearTasks({ onStart }: { onStart: (branch: string) => void }): React.JSX.Element {
  const [hasKey, setHasKey] = useState<boolean | null>(null)
  const [key, setKey] = useState('')
  const [filter, setFilter] = useState<LinearFilter>('open')
  const [search, setSearch] = useState('')
  const [rows, setRows] = useState<LinearIssue[] | null>(null)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [confirmRemove, setConfirmRemove] = useState(false)

  useEffect(() => { void window.termflow.providerSecrets.has(KEY_ID).then(setHasKey) }, [])

  useEffect(() => {
    if (!hasKey) return
    let stale = false
    setRows(null)
    setError('')
    const timer = window.setTimeout(() => {
      window.termflow.providerSecrets.linearIssues(filter, search)
        .then((r) => { if (!stale) setRows(r) })
        .catch((e: Error) => { if (!stale) { setRows([]); setError(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')) } })
    }, 300)
    return () => { stale = true; window.clearTimeout(timer) }
  }, [hasKey, filter, search, reload])

  const saveKey = async (): Promise<void> => {
    if (!key.trim()) return
    try {
      await window.termflow.providerSecrets.set(KEY_ID, key.trim())
      setKey('')
      setHasKey(true)
    } catch {
      useToastStore.getState().show('Could not save the key.', 'error')
    }
  }
  const removeKey = async (): Promise<void> => {
    setConfirmRemove(false)
    await window.termflow.providerSecrets.delete(KEY_ID)
    setHasKey(false)
    setRows(null)
  }

  if (hasKey === null) return <div className="ide-note"><LoaderCircle size={14} className="spin" /></div>
  if (!hasKey) {
    return (
      <div className="ide-scm-empty ide-linear-key">
        <p>Paste a Linear personal API key (Linear: Settings, Security & access, Personal API keys). It is stored encrypted on this computer and only used to read issues.</p>
        <div className="ide-tasks-bar">
          <input className="settings-input" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void saveKey() }} placeholder="lin_api_..." aria-label="Linear API key" spellCheck={false} />
          <button className="settings-btn settings-btn-primary" disabled={!key.trim()} onClick={() => void saveKey()}><KeyRound size={12} /> Save key</button>
        </div>
      </div>
    )
  }

  return (
    <>
      <div className="ide-tasks-bar">
        <div className="ide-segment" role="radiogroup" aria-label="Filter">
          {FILTERS.map((f) => <button key={f.id} role="radio" aria-checked={filter === f.id} className={filter === f.id ? 'ide-segment-on' : ''} onClick={() => setFilter(f.id)}>{f.label}</button>)}
        </div>
        <label className="ide-search ide-tasks-search"><Search size={12} /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search title or description" aria-label="Search Linear issues" /></label>
        <button className="ide-icon-btn" onClick={() => setReload((n) => n + 1)} title="Refresh" aria-label="Refresh Linear issues"><RefreshCw size={14} /></button>
        <button className="ide-icon-btn" onClick={() => setConfirmRemove(true)} title="Remove the Linear API key" aria-label="Remove Linear API key"><Trash2 size={14} /></button>
      </div>
      {confirmRemove && (
        <div className="ide-checkpoint-confirm" role="alertdialog" aria-label="Confirm removing the Linear API key">
          <span>Remove the Linear API key from this computer? You will need to paste it again to see issues.</span>
          <div>
            <button className="settings-btn" onClick={() => setConfirmRemove(false)}>Cancel</button>
            <button className="settings-btn settings-btn-danger" onClick={() => void removeKey()}>Remove</button>
          </div>
        </div>
      )}
      {error && <div className="ide-note ide-note-error">{error}</div>}
      {rows === null && !error && <div className="ide-note"><LoaderCircle size={14} className="spin" /> Loading Linear issues...</div>}
      {rows && rows.length === 0 && !error && <div className="ide-note">Nothing here.</div>}
      {rows && rows.length > 0 && (
        <table className="ide-table" aria-label="Linear issues">
          <thead><tr><th>ID</th><th>Title</th><th>Assignee</th><th>Status</th><th>Updated</th><th /></tr></thead>
          <tbody>
            {rows.map((issue) => (
              <tr key={issue.id}>
                <td className="ide-table-id">{issue.id}</td>
                <td>
                  <button className="ide-table-title" onClick={() => issue.url && void window.termflow.system.openExternal(issue.url)} title={issue.url}>{issue.title}</button>
                  {issue.priority && issue.priority !== 'No priority' && <span className="ide-table-chip">{issue.priority}</span>}
                  {issue.labels.map((l) => <span key={l} className="ide-table-chip">{l}</span>)}
                </td>
                <td>{issue.assignee || '-'}</td>
                <td>{issue.state}</td>
                <td>{issue.updatedAt ? relativeTime(Date.parse(issue.updatedAt)) : ''}</td>
                <td><button className="settings-btn settings-btn-small" disabled={!issue.branch} onClick={() => onStart(issue.branch)} title={issue.branch}><GitBranch size={12} /> Start worktree</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  )
}
