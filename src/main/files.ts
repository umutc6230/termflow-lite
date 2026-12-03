// Directory listing for the file panel: one level per call, so a big tree is
// only read where the user opens it. Read-only; opening a file goes through
// the existing system:open-path / open-in-editor handlers, which never run
// executables.

import { execFile } from 'child_process'
import { readdir, stat } from 'fs/promises'
import { isAbsolute, join } from 'path'
import { promisify } from 'util'
import type { DirEntry, DirListing, FileFindEntry, FileFindResult } from '../shared/ipc'

const exec = promisify(execFile)

/** Entries shown per folder; the rest is reported as truncated. */
export const MAX_ENTRIES = 500

const HEAVY = new Set(['.git', 'node_modules', '$RECYCLE.BIN', 'System Volume Information'])

/** Dotfiles and heavy folders stay out of the list unless "show hidden" is on. */
export function isHiddenName(name: string): boolean {
  return name.startsWith('.') || HEAVY.has(name)
}

/** Folders first, then a natural, case-insensitive name order ("file2" before "file10"). */
export function sortEntries(entries: DirEntry[]): DirEntry[] {
  return [...entries].sort((a, b) => (a.isDirectory === b.isDirectory ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) : a.isDirectory ? -1 : 1))
}

async function isDirectoryPath(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

/** One folder's entries, or null if it is not a readable absolute folder. */
export async function listDirectory(dir: string, showHidden: boolean): Promise<DirListing | null> {
  if (!dir || dir.length > 8192 || !isAbsolute(dir)) return null
  let dirents
  try {
    dirents = await readdir(dir, { withFileTypes: true })
  } catch {
    return null
  }
  const visible = dirents.filter((d) => showHidden || !isHiddenName(d.name))
  const entries = await Promise.all(visible.map(async (d): Promise<DirEntry> => {
    const path = join(dir, d.name)
    // Symlinks and junctions count as folders when they point at one.
    const isDirectory = d.isDirectory() || (d.isSymbolicLink() && (await isDirectoryPath(path)))
    return { name: d.name, path, isDirectory }
  }))
  const sorted = sortEntries(entries)
  return { path: dir, entries: sorted.slice(0, MAX_ENTRIES), truncated: sorted.length > MAX_ENTRIES, hidden: dirents.length - visible.length }
}

const MAX_FIND_RESULTS = 100
const MAX_WALK_FILES = 5000

async function gitRelFiles(dir: string): Promise<string[] | null> {
  try {
    const { stdout } = await exec('git', ['-C', dir, 'ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
      encoding: 'buffer',
      timeout: 5000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true
    })
    return stdout.toString('utf8').split('\0').filter(Boolean)
  } catch {
    return null
  }
}

async function walkRelFiles(dir: string, showHidden: boolean): Promise<string[]> {
  const out: string[] = []
  const queue: { abs: string; rel: string }[] = [{ abs: dir, rel: '' }]
  while (queue.length > 0 && out.length < MAX_WALK_FILES) {
    const next = queue.shift()!
    let dirents
    try {
      dirents = await readdir(next.abs, { withFileTypes: true })
    } catch {
      continue
    }
    for (const d of dirents) {
      if (HEAVY.has(d.name)) continue
      if (!showHidden && d.name.startsWith('.')) continue
      const rel = next.rel ? `${next.rel}/${d.name}` : d.name
      if (d.isDirectory()) {
        queue.push({ abs: join(next.abs, d.name), rel })
      } else if (d.isFile()) {
        out.push(rel)
        if (out.length >= MAX_WALK_FILES) break
      }
    }
  }
  return out
}

/** Recursive file search inside `dir`: git-aware where available, ranking basename matches first. */
export async function findFiles(dir: string, query: string, showHidden: boolean): Promise<FileFindResult> {
  const q = query.trim().toLowerCase()
  if (!dir || dir.length > 8192 || !isAbsolute(dir) || !q) return { entries: [], truncated: false }
  const raw = (await gitRelFiles(dir)) ?? (await walkRelFiles(dir, showHidden))
  const matches: { relPath: string; name: string; nameHit: boolean; prefixHit: boolean }[] = []
  for (const rawRel of raw) {
    const relPath = rawRel.replace(/\\/g, '/')
    const segments = relPath.split('/')
    if (segments.some((s) => HEAVY.has(s))) continue
    if (!showHidden && segments.some((s) => s.startsWith('.'))) continue
    if (!relPath.toLowerCase().includes(q)) continue
    const name = segments[segments.length - 1] || relPath
    const lowerName = name.toLowerCase()
    matches.push({ relPath, name, nameHit: lowerName.includes(q), prefixHit: lowerName.startsWith(q) })
  }
  matches.sort((a, b) => {
    if (a.nameHit !== b.nameHit) return a.nameHit ? -1 : 1
    if (a.prefixHit !== b.prefixHit) return a.prefixHit ? -1 : 1
    if (a.relPath.length !== b.relPath.length) return a.relPath.length - b.relPath.length
    return a.relPath.localeCompare(b.relPath, undefined, { numeric: true, sensitivity: 'base' })
  })
  const entries: FileFindEntry[] = matches.slice(0, MAX_FIND_RESULTS).map((m) => ({
    name: m.name,
    relPath: m.relPath,
    path: join(dir, m.relPath)
  }))
  return { entries, truncated: matches.length > MAX_FIND_RESULTS }
}
