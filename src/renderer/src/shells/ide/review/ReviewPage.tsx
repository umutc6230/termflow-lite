import { Fragment, useEffect, useMemo, useState } from 'react'
import { Check, FileDiff, LoaderCircle, MessageSquarePlus, Pencil, RefreshCw, Send, Trash2, Undo2, X } from 'lucide-react'
import { pasteHandlers, useTerminalStore } from '../../../store/terminalStore'
import { useToastStore } from '../../../store/toastStore'
import { formatReviewPrompt, lineAnchor, parseUnifiedDiff, splitRows, type DiffFile, type DiffLine, type ReviewComment } from './diffModel'
import { useReviewStore } from './reviewStore'
import { CheckpointBar } from './CheckpointBar'
import { useIdePageStore } from '../pages/idePageStore'

type Layout = 'unified' | 'split'
const STATUS_LETTER: Record<DiffFile['status'], string> = { modified: 'M', added: 'A', deleted: 'D', renamed: 'R' }

/** Changes whenever the file's diff changes, so a re-edited file shows as unviewed again. */
const signature = (f: DiffFile): string => `+${f.additions}-${f.deletions}:${f.hunks.map((h) => h.header + h.lines.length).join('|')}`

const sameAnchor =(c: ReviewComment, path: string, line: DiffLine): boolean => {
  const a = lineAnchor(line)
  return c.path === path && c.line === a.line && c.side === a.side
}

/**
 * Review (PRD F4.1-F4.2, Orca diff): worktree degisiklikleri tek sutun / yan yana, satira Markdown yorum,
 * "Send to agent" tum yorumlari tek prompt olarak secilen sekmeye yapistirir (Enter'siz).
 * Base: bos = HEAD'e karsi (commit edilmemis), dal secilirse merge-base'e karsi (Change Base Ref).
 */
export function ReviewPage({ cwd, initialFile, initialBase }: { cwd: string; initialFile?: string; initialBase?: string }): React.JSX.Element {
  const [base, setBase] = useState(initialBase ?? '')
  useEffect(() => { if (initialBase !== undefined) setBase(initialBase) }, [initialBase])
  const [refs, setRefs] = useState<string[]>([])
  const [layout, setLayout] = useState<Layout>('unified')
  const [files, setFiles] = useState<DiffFile[] | null>(null)
  const [error, setError] = useState('')
  const [truncated, setTruncated] = useState(false)
  const [selected, setSelected] = useState(initialFile ?? '')
  // Another file chip clicked while Review is already open.
  useEffect(() => { if (initialFile) setSelected(initialFile) }, [initialFile])
  const [reload, setReload] = useState(0)
  const [root, setRoot] = useState(cwd)
  const [draft, setDraft] = useState<{ path: string; line: number; side: 'old' | 'new'; code: string; text: string } | null>(null)
  const comments = useReviewStore((s) => s.byCwd[cwd]) ?? []
  const tabs = useTerminalStore((s) => s.tabs)
  const activeTabId = useTerminalStore((s) => s.activeTabId)
  const [target, setTarget] = useState('')
  const viewed = useReviewStore((s) => s.viewed[cwd]) ?? {}
  const [edit, setEdit] = useState<{ path: string; original: string; text: string; saving?: boolean; confirmDiscard?: boolean; pendingPath?: string } | null>(null)
  const [confirmRevert, setConfirmRevert] = useState('')
  const toast = useToastStore.getState().show

  useEffect(() => {
    if (!confirmRevert) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setConfirmRevert('')
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [confirmRevert])

  const startEdit = async (path: string): Promise<void> => {
    const result = await window.termflow.git.readFile(cwd, path)
    if (result.ok) {
      const content = result.text ?? ''
      setEdit({ path, original: content, text: content })
    } else toast(result.error ?? 'Could not open the file.', 'error')
  }
  const cancelEdit = (): void => {
    setEdit((cur) => {
      if (!cur) return null
      return cur.text !== cur.original ? { ...cur, confirmDiscard: true, pendingPath: undefined } : null
    })
  }
  const selectFile = (nextPath: string): void => {
    if (nextPath === selected) return
    if (edit && edit.text !== edit.original) {
      setEdit({ ...edit, confirmDiscard: true, pendingPath: nextPath })
      return
    }
    setSelected(nextPath)
    setDraft(null)
    setEdit(null)
    setConfirmRevert('')
  }
  const saveEdit = async (): Promise<void> => {
    if (!edit) return
    setEdit({ ...edit, saving: true })
    const result = await window.termflow.git.writeFile(cwd, edit.path, edit.text)
    if (!result.ok) { setEdit({ ...edit, saving: false }); toast(result.error ?? 'Could not save.', 'error'); return }
    setEdit(null)
    setReload((n) => n + 1)
  }
  const revert = async (path: string): Promise<void> => {
    setConfirmRevert('')
    const result = await window.termflow.git.revertFile(cwd, path)
    if (result.ok) { toast(`${path} reverted to HEAD.`, 'success'); setReload((n) => n + 1) } else toast(result.error ?? 'Revert failed.', 'error')
  }

  useEffect(() => { void window.termflow.git.refs(cwd).then(setRefs) }, [cwd])

  useEffect(() => {
    let stale = false
    setFiles(null)
    setError('')
    void window.termflow.git.diff(cwd, base).then((result) => {
      if (stale) return
      const parsed = parseUnifiedDiff(result.text)
      setFiles(parsed)
      setTruncated(Boolean(result.truncated))
      setRoot(result.root || cwd)
      setError(result.error ?? '')
      setSelected((current) => (parsed.some((f) => f.path === current) ? current : parsed[0]?.path ?? ''))
    })
    return () => { stale = true }
  }, [cwd, base, reload])

  // Hedef: once bu worktree'de calisan sekmeler, sonra digerleri; varsayilan bu klasordeki aktif ya da ilk sekme.
  const targets = useMemo(() => {
    const here = (cwdOf: string): boolean => cwdOf.replace(/\\/g, '/').toLowerCase() === cwd.replace(/\\/g, '/').toLowerCase()
    return [...tabs].sort((a, b) => Number(here(b.worktree?.path || b.cwd || b.launchCwd || '')) - Number(here(a.worktree?.path || a.cwd || a.launchCwd || '')))
  }, [tabs, cwd])
  const targetId = targets.some((t) => t.id === target) ? target : (targets.find((t) => t.id === activeTabId)?.id ?? targets[0]?.id ?? '')

  const file = files?.find((f) => f.path === selected)
  const add = (line: DiffLine): void => {
    if (!file) return
    setDraft({ path: file.path, ...lineAnchor(line), code: line.text, text: '' })
  }
  const saveDraft = (): void => {
    if (!draft || !draft.text.trim()) return
    useReviewStore.getState().add(cwd, { path: draft.path, line: draft.line, side: draft.side, code: draft.code, body: draft.text })
    setDraft(null)
  }

  const send = (): void => {
    if (comments.length === 0 || !targetId) return
    const prompt = formatReviewPrompt(comments, base || undefined)
    const paste = pasteHandlers.get(targetId)
    if (!paste || !paste(prompt)) {
      // Plain shell: pasting would run every line; the user can paste into the agent themselves.
      void window.termflow.clipboard.writeText(prompt)
      useToastStore.getState().show('This tab is not an agent prompt, so the comments were copied to the clipboard instead.', 'info')
      return
    }
    useReviewStore.getState().clear(cwd)
    useTerminalStore.getState().setActiveTab(targetId)
    useIdePageStore.getState().close()
    useToastStore.getState().show(`${comments.length} review comment${comments.length === 1 ? '' : 's'} pasted. Press Enter in the tab to send.`, 'success')
  }

  const lineComments = (line: DiffLine): React.ReactNode => {
    if (!file) return null
    const here = comments.filter((c) => sameAnchor(c, file.path, line))
    const a = lineAnchor(line)
    const editing = Boolean(draft && draft.path === file.path && draft.line === a.line && draft.side === a.side)
    if (here.length === 0 && !editing) return null
    return (
      <div className="ide-review-thread">
        {here.map((c) => (
          <div key={c.id} className="ide-review-comment">
            <textarea aria-label="Review comment" value={c.body} onChange={(e) => useReviewStore.getState().update(cwd, c.id, e.target.value)} rows={Math.max(2, Math.min(6, c.body.split('\n').length))} />
            <button className="ide-icon-btn" onClick={() => useReviewStore.getState().remove(cwd, c.id)} title="Delete comment" aria-label="Delete comment"><Trash2 size={12} /></button>
          </div>
        ))}
        {editing && draft && (
          <div className="ide-review-comment ide-review-draft">
            <textarea
              autoFocus
              aria-label="New review comment"
              placeholder="Comment (Markdown). Ctrl+Enter to add, Escape to cancel"
              value={draft.text}
              onChange={(e) => setDraft((d) => (d ? { ...d, text: e.target.value } : null))}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveDraft() }
                if (e.key === 'Escape') { e.stopPropagation(); setDraft(null) }
              }}
              rows={3}
            />
            <div className="ide-review-draft-actions">
              <button className="settings-btn" onClick={() => setDraft(null)}>Cancel</button>
              <button className="settings-btn settings-btn-primary" disabled={!draft.text.trim()} onClick={saveDraft}>Add comment</button>
            </div>
          </div>
        )}
      </div>
    )
  }

  const gutter = (line: DiffLine | undefined, no: number | undefined): React.ReactNode => (
    line
      ? <button className="ide-review-no" onClick={() => add(line)} title="Add a comment on this line" aria-label={`Comment on line ${no ?? ''}`}>{no ?? ''}<MessageSquarePlus size={11} /></button>
      : <span className="ide-review-no" />
  )

  return (
    <div className="ide-page-body ide-review">
      <div className="ide-tasks-bar">
        <label className="ide-review-base">Compare with
          <select className="settings-input" value={base} onChange={(e) => setBase(e.target.value)} aria-label="Base ref">
            <option value="">HEAD (uncommitted changes)</option>
            {refs.map((ref) => <option key={ref} value={ref}>{ref}</option>)}
          </select>
        </label>
        <div className="ide-segment" role="radiogroup" aria-label="Diff layout">
          {(['unified', 'split'] as const).map((l) => <button key={l} role="radio" aria-checked={layout === l} className={layout === l ? 'ide-segment-on' : ''} onClick={() => setLayout(l)}>{l === 'unified' ? 'Unified' : 'Side by side'}</button>)}
        </div>
        <button className="ide-icon-btn" onClick={() => setReload((n) => n + 1)} title="Refresh" aria-label="Refresh diff"><RefreshCw size={14} /></button>
        {files && files.length > 0 && <span className="ide-review-progress">{files.filter((f) => viewed[f.path] === signature(f)).length}/{files.length} viewed</span>}
        <CheckpointBar cwd={cwd} onRestored={() => setReload((n) => n + 1)} />
      </div>
      {error && <div className="ide-note ide-note-error" role="alert">{error}</div>}
      {truncated && <div className="ide-note">The diff is large; only part of it is shown.</div>}
      {files === null ? (
        <div className="ide-page-empty"><LoaderCircle size={20} className="spin" /></div>
      ) : files.length === 0 ? (
        <div className="ide-page-empty"><FileDiff size={28} /><strong>No changes</strong><span>{base ? `Nothing differs from ${base}.` : 'The working tree matches HEAD.'}</span></div>
      ) : (
        <div className="ide-review-main">
          <ul className="ide-review-files" role="listbox" aria-label="Changed files">
            {files.map((f) => (
              <li key={f.path} role="option" aria-selected={f.path === selected}>
                <button className={`${f.path === selected ? 'ide-review-file-on' : ''}${viewed[f.path] === signature(f) ? ' ide-review-file-viewed' : ''}`} onClick={() => selectFile(f.path)} title={f.oldPath ? `${f.oldPath} -> ${f.path}` : f.path}>
                  {viewed[f.path] === signature(f) && <Check size={11} aria-label="Viewed" />}
                  <span className={`ide-review-status ide-review-status-${f.status}`}>{STATUS_LETTER[f.status]}</span>
                  <span className="ide-review-file-name">{f.path}</span>
                  {comments.some((c) => c.path === f.path) && <MessageSquarePlus size={11} aria-label="Has comments" />}
                  <span className="ide-review-add">+{f.additions}</span><span className="ide-review-del">-{f.deletions}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="ide-review-diff" aria-label={file ? `Diff of ${file.path}` : 'Diff'}>
            {file && (
              <>
                <div className="ide-review-diff-head">
                  <strong>{file.oldPath ? `${file.oldPath} -> ${file.path}` : file.path}</strong>
                  <label className="ide-review-viewed">
                    <input type="checkbox" checked={viewed[file.path] === signature(file)} onChange={(e) => useReviewStore.getState().setViewed(cwd, file.path, e.target.checked ? signature(file) : null)} /> Viewed
                  </label>
                  {!base && file.status !== 'deleted' && !file.binary && (
                    <button className="settings-btn" disabled={edit?.path === file.path} onClick={() => void startEdit(file.path)} title="Edit this file here"><Pencil size={12} /> Edit</button>
                  )}
                  {!base && <button className="settings-btn" onClick={() => setConfirmRevert(file.path)} title="Discard this file's changes"><Undo2 size={12} /> Revert</button>}
                  <button className="settings-btn" onClick={() => void window.termflow.system.openInEditor(`${root}/${file.path}`, 1)}>Open in editor</button>
                </div>
                {confirmRevert === file.path && (
                  <div className="ide-checkpoint-confirm" role="alertdialog" aria-label="Confirm revert">
                    <span>Discard all changes to {file.path}?{file.status === 'added' ? ' The new file is deleted.' : ''} A checkpoint is the only way back.</span>
                    <div>
                      <button className="settings-btn" onClick={() => setConfirmRevert('')}>Cancel</button>
                      <button className="settings-btn settings-btn-primary" onClick={() => void revert(file.path)}>Revert</button>
                    </div>
                  </div>
                )}
                {edit?.path === file.path && (
                  <div className="ide-review-editor">
                    <textarea
                      aria-label={`Edit ${file.path}`}
                      spellCheck={false}
                      value={edit.text}
                      onChange={(e) => setEdit({ ...edit, text: e.target.value, confirmDiscard: false })}
                      onKeyDown={(e) => {
                        if (e.key === 's' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void saveEdit() }
                        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelEdit() }
                        if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
                          e.preventDefault()
                          const el = e.currentTarget
                          const start = el.selectionStart
                          const end = el.selectionEnd
                          const next = edit.text.slice(0, start) + '  ' + edit.text.slice(end)
                          setEdit({ ...edit, text: next, confirmDiscard: false })
                          requestAnimationFrame(() => { el.selectionStart = el.selectionEnd = start + 2 })
                        }
                      }}
                    />
                    {edit.confirmDiscard && (
                      <div className="ide-checkpoint-confirm" role="alertdialog" aria-label="Discard unsaved edits">
                        <span>Discard unsaved edits to {edit.path}?</span>
                        <div>
                          <button className="settings-btn" onClick={() => setEdit({ ...edit, confirmDiscard: false, pendingPath: undefined })}>Keep editing</button>
                          <button className="settings-btn settings-btn-danger" onClick={() => {
                            const nextPath = edit.pendingPath
                            setEdit(null)
                            if (nextPath) { setSelected(nextPath); setDraft(null); setConfirmRevert('') }
                          }}>Discard</button>
                        </div>
                      </div>
                    )}
                    <div className="ide-review-draft-actions">
                      <span>Ctrl+S to save, Escape to cancel</span>
                      <button className="settings-btn" onClick={cancelEdit}>Cancel</button>
                      <button className="settings-btn settings-btn-primary" disabled={edit.saving} onClick={() => void saveEdit()}>Save</button>
                    </div>
                  </div>
                )}
                {file.binary && <div className="ide-note">Binary file, no text diff.</div>}
                {!file.binary && file.hunks.length === 0 && <div className="ide-note">{file.status === 'renamed' ? 'Renamed without content changes.' : 'Empty file.'}</div>}
                {file.hunks.map((hunk, h) => (
                  <div key={h} className={`ide-review-hunk ide-review-${layout}`}>
                    <div className="ide-review-hunk-head">{hunk.header}</div>
                    {layout === 'unified'
                      ? hunk.lines.map((line, i) => (
                        <Fragment key={i}>
                          <div className={`ide-review-row ide-review-${line.kind}`}>
                            {gutter(line, line.oldNo)}
                            <span className="ide-review-no ide-review-no-new">{line.newNo ?? ''}</span>
                            <code>{line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}{line.text}</code>
                          </div>
                          {lineComments(line)}
                        </Fragment>
                      ))
                      : splitRows(hunk).map((row, i) => (
                        <Fragment key={i}>
                          <div className="ide-review-row">
                            <div className={`ide-review-side ide-review-${row.left ? row.left.kind : 'empty'}`}>{gutter(row.left, row.left?.oldNo)}<code>{row.left?.text ?? ''}</code></div>
                            <div className={`ide-review-side ide-review-${row.right ? row.right.kind : 'empty'}`}>{gutter(row.right === row.left ? undefined : row.right, row.right?.newNo)}<code>{row.right?.text ?? ''}</code></div>
                          </div>
                          {row.left && lineComments(row.left)}
                          {row.right && row.right !== row.left && lineComments(row.right)}
                        </Fragment>
                      ))}
                  </div>
                ))}
              </>
            )}
          </div>
        </div>
      )}
      <div className="ide-review-footer">
        <span>{comments.length === 0 ? 'Click a line number to comment.' : `${comments.length} comment${comments.length === 1 ? '' : 's'}`}</span>
        {comments.length > 0 && <button className="settings-btn" onClick={() => useReviewStore.getState().clear(cwd)}><X size={13} /> Clear</button>}
        <select className="settings-input" value={targetId} onChange={(e) => setTarget(e.target.value)} aria-label="Send to tab" disabled={targets.length === 0}>
          {targets.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
        </select>
        <button className="settings-btn settings-btn-primary" disabled={comments.length === 0 || targets.length === 0} onClick={send} title="Add comments to chat or paste into tab as one prompt (Enter is not pressed)">
          <Send size={13} /> Send to agent
        </button>
      </div>
    </div>
  )
}
