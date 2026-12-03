import { useEffect, useRef, useState } from 'react'
import { History, RotateCcw, Save, Trash2 } from 'lucide-react'
import type { Checkpoint } from '../../../../../shared/ipc'
import { useToastStore } from '../../../store/toastStore'

const when = (ms: number): string => (ms ? new Date(ms).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }) : '')

/**
 * Checkpoints (Conductor parity): a snapshot is taken before every agent turn and on demand;
 * Restore puts the working tree back and first saves a "Before restore" checkpoint to undo it.
 * Restore and Delete both ask first: a deleted checkpoint cannot be brought back.
 */
export function CheckpointBar({ cwd, onRestored }: { cwd: string; onRestored: () => void }): React.JSX.Element {
  const [list, setList] = useState<Checkpoint[]>([])
  const [open, setOpen] = useState(false)
  const [confirm, setConfirm] = useState<{ cp: Checkpoint; kind: 'restore' | 'delete' } | null>(null)
  const [busy, setBusy] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)
  const toast = useToastStore.getState().show
  const load = (): void => { void window.termflow.checkpoint.list(cwd).then(setList) }
  useEffect(load, [cwd, open])

  // Click outside or Escape closes the list; Escape here must not also close the whole Review page.
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => { if (!boxRef.current?.contains(e.target as Node)) { setOpen(false); setConfirm(null) } }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopImmediatePropagation()
      if (confirm) setConfirm(null)
      else setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey, true) }
  }, [open, confirm])

  const create = async (): Promise<void> => {
    setBusy(true)
    const result = await window.termflow.checkpoint.create(cwd, 'Manual checkpoint')
    setBusy(false)
    if (result.ok) { toast('Checkpoint saved.', 'success'); load() } else toast(result.error ?? 'Could not save a checkpoint.', 'error')
  }
  const restore = async (cp: Checkpoint): Promise<void> => {
    setConfirm(null)
    setBusy(true)
    const result = await window.termflow.checkpoint.restore(cwd, cp.sha)
    setBusy(false)
    if (!result.ok) { toast(result.error ?? 'Restore failed.', 'error'); return }
    toast('Files restored. A "Before restore" checkpoint lets you undo this.', 'success')
    load()
    onRestored()
  }
  const remove = async (cp: Checkpoint): Promise<void> => {
    setConfirm(null)
    setBusy(true)
    const result = await window.termflow.checkpoint.remove(cwd, cp.ref)
    setBusy(false)
    if (!result.ok) toast(result.error ?? 'Could not delete the checkpoint.', 'error')
    load()
  }

  return (
    <div className="ide-checkpoints" ref={boxRef}>
      <button className="settings-btn" onClick={() => setOpen((v) => !v)} aria-expanded={open} title="Snapshots taken before each agent turn">
        <History size={13} /> Checkpoints{list.length ? ` (${list.length})` : ''}
      </button>
      <button className="ide-icon-btn" disabled={busy} onClick={() => void create()} title="Save a checkpoint now" aria-label="Save a checkpoint now"><Save size={14} /></button>
      {open && (
        <div className="ide-checkpoints-pop" role="dialog" aria-label="Checkpoints">
          {list.length === 0 && <div className="ide-note">No checkpoints yet. One is saved before every agent turn.</div>}
          <ul>
            {list.map((cp) => (
              <li key={cp.ref}>
                <span className="ide-checkpoint-label" title={cp.sha}>{cp.label}</span>
                <span className="ide-checkpoint-time">{when(cp.createdAt)}</span>
                <button className="ide-icon-btn" disabled={busy} onClick={() => setConfirm({ cp, kind: 'restore' })} title="Restore files to this checkpoint" aria-label={`Restore ${cp.label}`}><RotateCcw size={13} /></button>
                <button className="ide-icon-btn" disabled={busy} onClick={() => setConfirm({ cp, kind: 'delete' })} title="Delete checkpoint" aria-label={`Delete ${cp.label}`}><Trash2 size={13} /></button>
              </li>
            ))}
          </ul>
          {confirm && (
            <div className="ide-checkpoint-confirm" role="alertdialog" aria-label={confirm.kind === 'restore' ? 'Confirm restore' : 'Confirm delete'}>
              <span>
                {confirm.kind === 'restore'
                  ? `Restore all files to "${confirm.cp.label}" (${when(confirm.cp.createdAt)})? Ignored files are not touched.`
                  : `Delete the checkpoint "${confirm.cp.label}" (${when(confirm.cp.createdAt)})? It cannot be brought back.`}
              </span>
              <div>
                <button className="settings-btn" onClick={() => setConfirm(null)}>Cancel</button>
                {confirm.kind === 'restore'
                  ? <button className="settings-btn settings-btn-primary" onClick={() => void restore(confirm.cp)}>Restore</button>
                  : <button className="settings-btn settings-btn-danger" onClick={() => void remove(confirm.cp)}>Delete</button>}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
