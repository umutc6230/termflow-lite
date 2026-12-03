import { useEffect, useRef, useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import { worktreeKey } from '../../../../../shared/types'
import { Markdown } from '../../../../../remote/src/markdown'
import { pathLabel } from '../../../sessionRail'
import { useSettingsStore } from '../../../store/settingsStore'
import { noteExcerpt, saveWorktreeMeta } from '../WorktreeDetailsDialog'

const SAVE_DELAY_MS = 600
type NoteMode = 'edit' | 'preview' | 'split'

/**
 * Worktree notu (PRD F4.3): worktree basina tek Markdown dosyasi, userData/notes altinda (projeye yazilmaz,
 * git status'ta gorunmez). Yazdikca kisa beklemeyle kaydedilir; sayfa kapanirken bekleyen yazim da kaydedilir.
 */
export function NotesPage({ cwd }: { cwd: string }): React.JSX.Element {
  const [text, setText] = useState<string | null>(null)
  const [state, setState] = useState<'saved' | 'saving' | 'error'>('saved')
  const [mode, setMode] = useState<NoteMode>('edit')
  const pending = useRef<string | null>(null)
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => {
    let stale = false
    setText(null)
    void window.termflow.notes.read(cwd).then((value) => {
      if (stale) return
      if (!value) {
        const legacy = useSettingsStore.getState().settings.ide.worktreeMeta[worktreeKey(cwd)]?.note
        if (legacy) {
          setText(legacy)
          void window.termflow.notes.write(cwd, legacy)
          return
        }
      }
      setText(value)
    })
    return () => { stale = true }
  }, [cwd])

  const flush = (): void => {
    window.clearTimeout(timer.current)
    const value = pending.current
    if (value === null) return
    pending.current = null
    setState('saving')
    void window.termflow.notes.write(cwd, value).then((ok) => {
      setState(ok ? 'saved' : 'error')
      if (ok) saveWorktreeMeta(cwd, { note: noteExcerpt(value) })
    }, () => setState('error'))
  }
  // Sayfa kapanirken ya da worktree degisirken yazilmamis metin kaybolmasin.
  useEffect(() => flush, [cwd])

  const onChange = (value: string): void => {
    setText(value)
    pending.current = value
    setState('saving')
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(flush, SAVE_DELAY_MS)
  }

  return (
    <div className="ide-page-body ide-notes">
      <div className="ide-notes-head">
        <strong title={cwd}>{pathLabel(cwd)}</strong>
        <div className="ide-segment" role="radiogroup" aria-label="Note view mode">
          {([['edit', 'Edit'], ['split', 'Split'], ['preview', 'Preview']] as const).map(([id, label]) => (
            <button key={id} role="radio" aria-checked={mode === id} className={mode === id ? 'ide-segment-on' : ''} onClick={() => setMode(id)}>{label}</button>
          ))}
        </div>
        <span className={`ide-notes-state${state === 'error' ? ' ide-notes-error' : ''}`} role="status">
          {state === 'saving' ? 'Saving...' : state === 'error' ? 'Could not save the note' : 'Saved'}
        </span>
      </div>
      {text === null ? (
        <div className="ide-page-empty"><LoaderCircle size={20} className="spin" /></div>
      ) : (
        <div className={mode === 'split' ? 'ide-notes-split' : 'ide-notes-single'}>
          {mode !== 'preview' && (
            <textarea
              className="ide-notes-editor"
              aria-label="Worktree notes (Markdown)"
              placeholder={'# Notes\n\nPlans, TODOs and findings for this worktree. Stored with TermFlow, not in the project.'}
              value={text}
              onChange={(e) => onChange(e.target.value)}
              onBlur={flush}
              spellCheck={false}
            />
          )}
          {mode !== 'edit' && (
            <div className="ide-notes-preview" aria-label="Markdown preview">
              <Markdown text={text.trim() ? text : '_No notes yet._'} />
            </div>
          )}
        </div>
      )}
    </div>
  )
}
