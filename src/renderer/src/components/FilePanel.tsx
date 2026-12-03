import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Eye, EyeOff, File, FileCode, Folder, FolderOpen, MoreHorizontal, RefreshCw, X } from 'lucide-react'
import type { DirEntry, DirListing, FileFindResult } from '../../../shared/ipc'
import { useFilePanelStore } from '../store/filePanelStore'
import { useTerminalStore } from '../store/terminalStore'
import { useToastStore } from '../store/toastStore'
import { folderName, matchesFilter, opensInEditor, quotePath } from './filePanelModel'
import { IdeMenu, MenuItem, anchorOf, type MenuAnchor } from '../shells/ide/IdeMenu'
import { ContentSearch } from '../shells/ide/ContentSearch'

/** Opens a file: code and text in the editor, anything else in its default app (executables are only revealed). */
async function openFile(entry: DirEntry): Promise<void> {
  const ok = opensInEditor(entry.name)
    ? await window.termflow.system.openInEditor(entry.path, 1)
    : await window.termflow.system.openPath(entry.path)
  if (!ok) useToastStore.getState().show(`Could not open ${entry.name}.`, 'error')
}

interface MenuState {
  x: number
  y: number
  entry: DirEntry
}

/**
 * The files of the active tab's folder, docked on the right. It follows the
 * tab's working directory (shell integration reports every cd), reads one
 * folder level at a time and opens files on double click.
 */
/** `embedded`: Agent IDE sag panelinin Explorer sekmesi; her zaman acik, kapatma dugmesi yok. */
export function FilePanel({ embedded = false }: { embedded?: boolean } = {}): React.JSX.Element | null {
  const open = useFilePanelStore((s) => s.open) || embedded
  const showHidden = useFilePanelStore((s) => s.showHidden)
  const filter = useFilePanelStore((s) => s.filter)
  const revision = useFilePanelStore((s) => s.revision)
  const cwd = useTerminalStore((s) => {
    const tab = s.tabs.find((t) => t.id === s.activeTabId)
    return tab?.cwd || tab?.worktree?.path || tab?.launchCwd || ''
  })
  const activeTabId = useTerminalStore((s) => s.activeTabId)
  const [selected, setSelected] = useState('')
  const [menu, setMenu] = useState<MenuState | null>(null)
  // Agent IDE Explorer (PRD 4.9): `...` menusu ve Names | Contents.
  const [moreMenu, setMoreMenu] = useState<MenuAnchor | null>(null)
  const [mode, setMode] = useState<'names' | 'contents'>('names')
  const [findResult, setFindResult] = useState<FileFindResult | null>(null)
  const findReq = useRef(0)
  const trimmedFilter = filter.trim()

  useEffect(() => {
    if (!cwd || !trimmedFilter) { setFindResult(null); return }
    const req = ++findReq.current
    const timer = window.setTimeout(() => {
      void window.termflow.files.find(cwd, trimmedFilter, showHidden)
        .then((res) => { if (req === findReq.current) setFindResult(res) })
        .catch(() => { if (req === findReq.current) setFindResult({ entries: [], truncated: false }) })
    }, 150)
    return () => { window.clearTimeout(timer) }
  }, [cwd, trimmedFilter, showHidden, revision])

  if (!open) return null
  const store = useFilePanelStore.getState()

  const menuAction = (action: () => void | Promise<unknown>): (() => void) => () => {
    setMenu(null)
    void action()
  }
  const copyPath = async (entry: DirEntry): Promise<void> => {
    if (await window.termflow.clipboard.writeText(entry.path)) useToastStore.getState().show('Path copied.', 'success')
  }
  // Typed into the active terminal without Enter.
  const insertPath = (entry: DirEntry): void => {
    if (activeTabId) window.termflow.pty.write(activeTabId, `${quotePath(entry.path)} `)
  }

  return (
    <aside className={embedded ? 'file-panel file-panel-embedded' : 'file-panel'} aria-label="Files">
      <header className="file-panel-head">
        <span className="file-panel-title" title={cwd}>{cwd ? folderName(cwd) : 'Files'}</span>
        {!embedded && <button className="file-panel-icon" onClick={() => store.setShowHidden(!showHidden)} title={showHidden ? 'Hide hidden files' : 'Show hidden files (.git, node_modules, dotfiles)'} aria-pressed={showHidden}>
          {showHidden ? <Eye size={13} /> : <EyeOff size={13} />}
        </button>}
        <button className="file-panel-icon" onClick={() => store.refresh()} title="Refresh" aria-label="Refresh"><RefreshCw size={13} /></button>
        {embedded && <button className="file-panel-icon" onClick={(e) => setMoreMenu(moreMenu ? null : anchorOf(e.currentTarget))} title="More actions" aria-label="Explorer actions" aria-haspopup="menu"><MoreHorizontal size={13} /></button>}
        {!embedded && <button className="file-panel-icon" onClick={() => store.hide()} title="Close (Ctrl+Shift+E)" aria-label="Close files"><X size={13} /></button>}
      </header>
      {moreMenu && (
        <IdeMenu anchor={moreMenu} label="Explorer actions" onClose={() => setMoreMenu(null)}>
          <MenuItem checked={showHidden} onSelect={() => { setMoreMenu(null); store.setShowHidden(!showHidden) }}>Show Dotfiles (.git, node_modules)</MenuItem>
          <div className="ctx-menu-divider" />
          <MenuItem onSelect={() => { setMoreMenu(null); if (cwd) void window.termflow.system.openInEditor(cwd, 1) }}>Open in Editor</MenuItem>
          <MenuItem onSelect={() => { setMoreMenu(null); if (cwd) void window.termflow.system.openPath(cwd) }}>Open in File Explorer</MenuItem>
        </IdeMenu>
      )}
      {embedded && (
        <div className="ide-segment ide-explorer-mode" role="radiogroup" aria-label="Search mode">
          {(['names', 'contents'] as const).map((m) => (
            <button key={m} role="radio" aria-checked={mode === m} className={mode === m ? 'ide-segment-on' : ''} onClick={() => setMode(m)}>{m === 'names' ? 'Names' : 'Contents'}</button>
          ))}
        </div>
      )}
      {mode === 'contents' ? <ContentSearch cwd={cwd} /> : <>
      <input
        className="file-panel-filter"
        value={filter}
        placeholder={embedded ? "Find files" : "Filter files"}
        aria-label="Filter files"
        spellCheck={false}
        onChange={(e) => store.setFilter(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape') store.setFilter('') }}
      />
      <div className="file-panel-tree" role={trimmedFilter && cwd ? 'listbox' : 'tree'} aria-label={cwd}>
        {!cwd ? (
          <div className="file-panel-note">This tab has no folder yet.</div>
        ) : trimmedFilter ? (
          findResult === null ? (
            <div className="file-panel-note">Searching...</div>
          ) : findResult.entries.length === 0 ? (
            <div className="file-panel-note">No matches.</div>
          ) : (
            <>
              {findResult.entries.map((item) => {
                const Icon = opensInEditor(item.name) ? FileCode : File
                const entry: DirEntry = { name: item.name, path: item.path, isDirectory: false }
                const slash = item.relPath.lastIndexOf('/')
                const dirLabel = slash > 0 ? item.relPath.slice(0, slash) : ''
                return (
                  <button
                    key={item.path}
                    className={`file-row${selected === item.path ? ' file-row-selected' : ''}`}
                    style={{ paddingLeft: 8 }}
                    role="option"
                    aria-selected={selected === item.path}
                    title={item.path}
                    onClick={() => setSelected(item.path)}
                    onDoubleClick={() => void openFile(entry)}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void openFile(entry) } }}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      setSelected(item.path)
                      setMenu({ x: e.clientX, y: e.clientY, entry })
                    }}
                  >
                    <Icon size={14} className="file-row-icon" />
                    <span className="file-row-name">{item.name}</span>
                    {dirLabel && <span className="file-find-dir">{dirLabel}</span>}
                  </button>
                )
              })}
              {findResult.truncated && <div className="file-panel-note">Showing the first {findResult.entries.length} matches.</div>}
            </>
          )
        ) : (
          <FolderLevel path={cwd} depth={0} selected={selected} onSelect={setSelected} onMenu={setMenu} />
        )}
      </div>
      </>}
      {menu && (
        <IdeMenu anchor={{ left: menu.x, right: menu.x, top: menu.y, bottom: menu.y }} label="File actions" onClose={() => setMenu(null)} width={220}>
          {!menu.entry.isDirectory && <MenuItem onSelect={menuAction(() => openFile(menu.entry))}>Open</MenuItem>}
          <MenuItem onSelect={menuAction(() => window.termflow.system.revealInFolder(menu.entry.path))}>Reveal in Explorer</MenuItem>
          <MenuItem onSelect={menuAction(() => copyPath(menu.entry))}>Copy path</MenuItem>
          <MenuItem disabled={!activeTabId} onSelect={menuAction(() => insertPath(menu.entry))}>
            Insert path into terminal
          </MenuItem>
        </IdeMenu>
      )}
    </aside>
  )
}

interface LevelProps {
  path: string
  depth: number
  selected: string
  onSelect(path: string): void
  onMenu(menu: MenuState): void
}

/** One folder's entries; expanded subfolders render their own level below their row. */
function FolderLevel({ path, depth, selected, onSelect, onMenu }: LevelProps): React.JSX.Element {
  const showHidden = useFilePanelStore((s) => s.showHidden)
  const revision = useFilePanelStore((s) => s.revision)
  const filter = useFilePanelStore((s) => s.filter)
  const expanded = useFilePanelStore((s) => s.expanded)
  const [listing, setListing] = useState<DirListing | null | undefined>(undefined)
  const latest = useRef(0)

  useEffect(() => {
    // Only the newest request may answer, so a quick cd never shows an old folder.
    const request = ++latest.current
    void window.termflow.files.list(path, showHidden).then((result) => {
      if (request === latest.current) setListing(result)
    })
  }, [path, showHidden, revision])

  const indent = { paddingLeft: 8 + depth * 14 }
  if (listing === undefined) return <div className="file-panel-note" style={indent}>Loading...</div>
  if (listing === null) return <div className="file-panel-note" style={indent}>Cannot read this folder.</div>
  const entries = listing.entries.filter((e) => matchesFilter(e.name, e.isDirectory, filter))
  if (entries.length === 0) return <div className="file-panel-note" style={indent}>{listing.entries.length ? 'No matches.' : 'Empty folder.'}</div>

  return (
    <>
      {entries.map((entry) => {
        const isOpen = entry.isDirectory && expanded.has(entry.path)
        const Icon = entry.isDirectory ? (isOpen ? FolderOpen : Folder) : opensInEditor(entry.name) ? FileCode : File
        const activate = (): void => {
          if (entry.isDirectory) useFilePanelStore.getState().toggleExpanded(entry.path)
          else void openFile(entry)
        }
        return (
          <div key={entry.path} role="none">
            <button
              className={`file-row${selected === entry.path ? ' file-row-selected' : ''}${entry.isDirectory ? ' file-row-dir' : ''}`}
              style={indent}
              role="treeitem"
              aria-expanded={entry.isDirectory ? isOpen : undefined}
              aria-selected={selected === entry.path}
              title={entry.path}
              onClick={() => {
                onSelect(entry.path)
                // A folder opens with one click; a file waits for the double click.
                if (entry.isDirectory) useFilePanelStore.getState().toggleExpanded(entry.path)
              }}
              onDoubleClick={() => { if (!entry.isDirectory) void openFile(entry) }}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); activate() } }}
              onContextMenu={(e) => {
                e.preventDefault()
                onSelect(entry.path)
                onMenu({ x: e.clientX, y: e.clientY, entry })
              }}
            >
              <span className="file-row-chevron">{entry.isDirectory ? (isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />) : null}</span>
              <Icon size={14} className="file-row-icon" />
              <span className="file-row-name">{entry.name}</span>
            </button>
            {isOpen && <FolderLevel path={entry.path} depth={depth + 1} selected={selected} onSelect={onSelect} onMenu={onMenu} />}
          </div>
        )
      })}
      {listing.truncated && <div className="file-panel-note" style={indent}>Showing the first {listing.entries.length} entries.</div>}
    </>
  )
}
