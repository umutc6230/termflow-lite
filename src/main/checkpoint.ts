// Checkpoints (Conductor parity): a snapshot of the whole working tree (tracked + untracked,
// not ignored) stored as a commit under refs/termflow/checkpoints/<worktree key>/. Creating one
// never touches the user's index, branch or files; restoring rewrites only the working tree.

import { execFile } from 'child_process'
import { createHash } from 'crypto'
import { existsSync, mkdtempSync, rmSync, statSync, unlinkSync } from 'fs'
import { tmpdir } from 'os'
import { isAbsolute, join, resolve, sep } from 'path'
import { promisify } from 'util'
import type { Checkpoint, CheckpointOutcome } from '../shared/ipc'

const execFileAsync = promisify(execFile)

async function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, env: env ?? process.env, windowsHide: true, timeout: 60000, maxBuffer: 32 * 1024 * 1024 })
  return stdout
}

const usable = (cwd: unknown): cwd is string => typeof cwd === 'string' && isAbsolute(cwd) && existsSync(cwd) && statSync(cwd).isDirectory()

async function rootOf(cwd: string): Promise<string> {
  return (await git(cwd, ['rev-parse', '--show-toplevel'])).trim()
}

const MAX_CHECKPOINTS = 50
let lastTimestamp = 0
/** One namespace per worktree: refs are shared by all worktrees of a repository. */
const prefixFor = (root: string): string =>
  `refs/termflow/checkpoints/${createHash('sha1').update(resolve(root).toLowerCase()).digest('hex').slice(0, 12)}/`

function nextCheckpointId(): number {
  const ts = Math.max(Date.now(), lastTimestamp + 1)
  lastTimestamp = ts
  return ts
}

async function snapshot(root: string, message: string): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'tf-cp-'))
  const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index') }
  try {
    const head = (await git(root, ['rev-parse', '--verify', '-q', 'HEAD']).catch(() => '')).trim()
    if (head) await git(root, ['read-tree', head], env)
    await git(root, ['add', '-A', '--', '.'], env)
    const tree = (await git(root, ['write-tree'], env)).trim()
    const args = ['-c', 'user.name=TermFlow', '-c', 'user.email=checkpoint@termflow.local', 'commit-tree', tree, '-m', message]
    if (head) args.push('-p', head)
    return (await git(root, args)).trim()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export async function createCheckpoint(cwd: string, label: string): Promise<CheckpointOutcome> {
  if (!usable(cwd)) return { ok: false, error: 'Folder not found.' }
  try {
    const root = await rootOf(cwd)
    const sha = await snapshot(root, (label || 'Checkpoint').slice(0, 200))
    await git(root, ['update-ref', `${prefixFor(root)}${nextCheckpointId()}`, sha])
    // One per agent turn adds up in .git; anything older than the list shows is dropped.
    const refs = (await git(root, ['for-each-ref', '--sort=-refname', '--format=%(refname)', prefixFor(root)])).split(/\r?\n/).filter(Boolean)
    for (const ref of refs.slice(MAX_CHECKPOINTS)) await git(root, ['update-ref', '-d', ref]).catch(() => undefined)
    return { ok: true, sha }
  } catch (error) {
    return { ok: false, error: (error as Error).message.split('\n')[0] || 'git failed.' }
  }
}

export async function listCheckpoints(cwd: string): Promise<Checkpoint[]> {
  if (!usable(cwd)) return []
  try {
    const root = await rootOf(cwd)
    const out = await git(root, ['for-each-ref', '--sort=-refname', `--count=${MAX_CHECKPOINTS}`, '--format=%(refname)%1f%(objectname)%1f%(contents:subject)', prefixFor(root)])
    return out.split(/\r?\n/).filter(Boolean).map((line) => {
      const [ref = '', sha = '', label = ''] = line.split('\x1f')
      return { ref, sha, label, createdAt: Number(ref.split('/').at(-1)) || 0 }
    })
  } catch {
    return []
  }
}

const files = async (root: string, sha: string): Promise<string[]> =>
  (await git(root, ['ls-tree', '-r', '-z', '--name-only', sha])).split('\0').filter(Boolean)

/** Restores the working tree to a checkpoint. A "Before restore" checkpoint is taken first, so it can be undone. */
export async function restoreCheckpoint(cwd: string, sha: string): Promise<CheckpointOutcome> {
  if (!usable(cwd) || typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) return { ok: false, error: 'Invalid checkpoint.' }
  try {
    const root = await rootOf(cwd)
    if (!(await listCheckpoints(root)).some((c) => c.sha === sha)) return { ok: false, error: 'Checkpoint not found.' }
    const backup = await createCheckpoint(root, 'Before restore')
    if (!backup.ok) return backup
    const keep = new Set(await files(root, sha))
    const rootAbs = resolve(root) + sep
    for (const path of await files(root, backup.sha!)) {
      if (keep.has(path)) continue
      const abs = resolve(root, path)
      if (abs.startsWith(rootAbs)) try { unlinkSync(abs) } catch { /* already gone */ }
    }
    if (keep.size > 0) await git(root, ['restore', `--source=${sha}`, '--worktree', '--', ':/'])
    return { ok: true, sha: backup.sha }
  } catch (error) {
    return { ok: false, error: (error as Error).message.split('\n')[0] || 'git failed.' }
  }
}

export async function deleteCheckpoint(cwd: string, ref: string): Promise<CheckpointOutcome> {
  if (!usable(cwd) || typeof ref !== 'string') return { ok: false, error: 'Invalid checkpoint.' }
  try {
    const root = await rootOf(cwd)
    if (!ref.startsWith(prefixFor(root)) || !/^[\w/]+$/.test(ref)) return { ok: false, error: 'Invalid checkpoint.' }
    await git(root, ['update-ref', '-d', ref])
    return { ok: true }
  } catch (error) {
    return { ok: false, error: (error as Error).message.split('\n')[0] || 'git failed.' }
  }
}
