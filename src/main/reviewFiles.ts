// Review page file edits (Conductor "edit files in diffs"): read, save and revert one file of a
// worktree. Paths are relative to the repository root and may never leave it.

import { execFile } from 'child_process'
import { existsSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'fs'
import { dirname, isAbsolute, resolve, sep } from 'path'
import { promisify } from 'util'
import type { ReviewFileOutcome } from '../shared/ipc'

const execFileAsync = promisify(execFile)
const MAX_EDIT_BYTES = 2 * 1024 * 1024
const CR = '\r'
const LF = '\n'
const CRLF = '\r\n'
const NUL = '\0'

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, windowsHide: true, timeout: 15000, maxBuffer: 4 * 1024 * 1024 })
  return stdout
}

/** Absolute path of `rel` inside the repository of `cwd`, or null when it escapes the root. */
export async function resolveInRepo(cwd: unknown, rel: unknown): Promise<{ root: string; abs: string } | null> {
  if (typeof cwd !== 'string' || typeof rel !== 'string' || !rel || !isAbsolute(cwd) || !existsSync(cwd) || !statSync(cwd).isDirectory()) return null
  const root = realpathSync.native(resolve((await git(cwd, ['rev-parse', '--show-toplevel'])).trim()))
  const abs = resolve(root, rel)
  // Windows paths ignore case: ".GIT" is the same folder as ".git".
  const fold = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p)
  if (!fold(abs).startsWith(fold(root + sep)) || abs.split(sep).some((part) => fold(part) === '.git')) return null
  // A symlink inside the repo may point outside it: check where the path really lands.
  let probe = abs
  while (!existsSync(probe) && dirname(probe) !== probe) probe = dirname(probe)
  const real = realpathSync.native(probe)
  return fold(real) === fold(root) || fold(real).startsWith(fold(root + sep)) ? { root, abs } : null
}

const fail = (error: unknown): ReviewFileOutcome => ({ ok: false, error: (error as Error).message?.split('\n')[0] || 'Failed.' })

export async function readReviewFile(cwd: unknown, rel: unknown): Promise<ReviewFileOutcome> {
  try {
    const at = await resolveInRepo(cwd, rel)
    if (!at) return { ok: false, error: 'Invalid path.' }
    if (statSync(at.abs).size > MAX_EDIT_BYTES) return { ok: false, error: 'The file is too large to edit here.' }
    const buffer = readFileSync(at.abs)
    if (buffer.includes(0)) return { ok: false, error: 'Binary file.' }
    return { ok: true, text: buffer.toString('utf8') }
  } catch (error) {
    return fail(error)
  }
}

export async function writeReviewFile(cwd: unknown, rel: unknown, text: unknown): Promise<ReviewFileOutcome> {
  try {
    const at = await resolveInRepo(cwd, rel)
    if (!at || typeof text !== 'string' || Buffer.byteLength(text) > MAX_EDIT_BYTES) return { ok: false, error: 'Invalid file.' }
    if (!existsSync(at.abs)) return { ok: false, error: 'The file no longer exists.' }
    // The editor hands back LF; a CRLF file would otherwise show every line as changed.
    const crlf = readFileSync(at.abs, 'utf8').includes(CRLF) && !text.includes(CR)
    writeFileSync(at.abs, crlf ? text.split(LF).join(CRLF) : text, 'utf8')
    return { ok: true }
  } catch (error) {
    return fail(error)
  }
}

/** Back to HEAD: tracked files are restored (index and worktree), files new since HEAD are deleted. */
export async function revertReviewFile(cwd: unknown, rel: unknown): Promise<ReviewFileOutcome> {
  try {
    const at = await resolveInRepo(cwd, rel)
    if (!at) return { ok: false, error: 'Invalid path.' }
    const path = at.abs.slice(at.root.length + 1).split(sep).join('/')
    // A rename (git mv) shows up under its new name; reverting it must bring the old file back too.
    const status = (await git(at.root, ['diff', '-M', '--name-status', '-z', 'HEAD']).catch(() => '')).split(NUL)
    const renameAt = status.findIndex((item, i) => item.startsWith('R') && status[i + 2] === path)
    const renamedFrom = renameAt >= 0 ? status[renameAt + 1] : ''
    const inHead = await git(at.root, ['cat-file', '-e', `HEAD:${path}`]).then(() => true, () => false)
    if (inHead) {
      await git(at.root, ['restore', '--source=HEAD', '--staged', '--worktree', '--', path])
    } else {
      await git(at.root, ['rm', '--cached', '-q', '--ignore-unmatch', '--', path])
      if (existsSync(at.abs)) unlinkSync(at.abs)
    }
    if (renamedFrom) await git(at.root, ['restore', '--source=HEAD', '--staged', '--worktree', '--', renamedFrom])
    return { ok: true }
  } catch (error) {
    return fail(error)
  }
}
