import { execFile } from 'child_process'
import { promisify } from 'util'
import { dirname, join } from 'path'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { lstat, readdir } from 'fs/promises'
import { defaults, type Charge, type ProjectPlan } from '../../shared/desk'
import type { DelegatedTask } from '../../shared/types'

const run = promisify(execFile)
export async function gitRead(cwd: string, args: string[]) {
  return (await run('git', args, { cwd, windowsHide: true, timeout: 10000, maxBuffer: 4000000 })).stdout
}
export async function changes(cwd: string) {
  const files = await gitRead(cwd, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'])
  return files.split('\0').filter(Boolean).map(line => line.slice(3))
}
export async function diskBytes(root: string): Promise<number> {
  let total = 0
  const pending = [root]
  while (pending.length) {
    const dir = pending.pop()!
    if ((await lstat(dir)).isSymbolicLink()) continue
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) pending.push(path)
      else if (entry.isFile()) total += (await lstat(path)).size
    }
  }
  return total
}

type Account = { plan: ProjectPlan; charges: Charge[]; reset?: Record<string, number> }
export class Ledger {
  private readonly data = new Map<string, Account>()
  private readonly file: string
  constructor(tasksFile: string) {
    this.file = join(dirname(tasksFile), 'project-limits.json')
    if (existsSync(this.file)) {
      try {
        for (const [root, value] of JSON.parse(readFileSync(this.file, 'utf8')) as [string, Account][]) {
          if (!value.plan || !Array.isArray(value.charges)) throw new Error()
          this.data.set(root, value)
        }
      } catch { this.failed = true }
    }
  }
  failed = false
  account(root: string): Account {
    let account = this.data.get(root)
    if (!account) {
      account = { plan: { ...defaults }, charges: [] }
      this.data.set(root, account)
    }
    return account
  }
  record(t: DelegatedTask) {
    if (t.startedAt == null || !t.finishedAt) return
    const account = this.account(t.repoRoot)
    if (account.charges.some(c => c.id === t.id)) return
    account.charges.push({ id: t.id, at: t.finishedAt, agent: t.target, cost: t.cost, ms: Math.max(0, t.finishedAt - t.startedAt) })
    account.charges = account.charges.filter(c => c.at >= t.finishedAt! - 35 * 86400000)
  }
  save() {
    if (this.failed) throw new Error('Project limits unavailable. Check project-limits.json before running tasks.')
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      writeFileSync(this.file + '.tmp', JSON.stringify([...this.data]), { mode: 0o600 })
      renameSync(this.file + '.tmp', this.file)
    } catch {
      this.failed = true
      throw new Error('Could not save project limits. Check disk space and restart.')
    }
  }
}
