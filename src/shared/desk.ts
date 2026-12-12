import type { DelegatedTask } from './types'

export interface ProjectPlan {
  target: string
  model: string
  shell: string
  panes: 1 | 2 | 4
  daily: number
  monthly: number
  minutes: number
  backup: string
}
export const defaults: ProjectPlan = { target: '', model: '', shell: '', panes: 1, daily: 0, monthly: 0, minutes: 0, backup: '' }
export interface Charge { id: string; at: number; ms: number; cost?: number; agent: string }
export type DeskAction =
  | { kind: 'plan'; cwd: string; plan?: ProjectPlan }
  | { kind: 'launch'; cwd: string; targets: string[]; prompt: string; model?: string; check?: string; after?: string }
  | { kind: 'reset'; cwd: string; target: string }
  | { kind: 'mark'; id: string; mark: 'accepted' | 'archived' | 'open' }
  | { kind: 'inspect'; id: string; size?: boolean }
  | { kind: 'lines'; left: string; right: string }
  | { kind: 'live'; ids: string[] }
export interface DeskResult {
  error?: string
  root?: string
  plan?: ProjectPlan
  charges?: Charge[]
  paused?: string[]
  ids?: string[]
  diff?: string
  bytes?: number
  lines?: string[]
  files?: Record<string, string[]>
}

export function usage(entries: Charge[], now: number) {
  const d = new Date(now)
  const today = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const month = new Date(d.getFullYear(), d.getMonth(), 1).getTime()
  let daily = 0, monthly = 0, ms = 0, unknown = 0
  const agents = new Map<string, number>()
  for (const e of entries) {
    if (e.at < month) continue
    if (e.cost == null) unknown++
    monthly += e.cost ?? 0
    agents.set(e.agent, (agents.get(e.agent) ?? 0) + (e.cost ?? 0))
    if (e.at >= today) { daily += e.cost ?? 0; ms += e.ms }
  }
  return { daily, monthly, ms, unknown, agents }
}

export function exhausted(plan: ProjectPlan, entries: Charge[], now: number): string {
  const u = usage(entries, now)
  if (plan.daily && u.daily >= plan.daily) return 'Daily cost limit reached'
  if (plan.monthly && u.monthly >= plan.monthly) return 'Monthly cost limit reached'
  if (plan.minutes && u.ms >= plan.minutes * 60000) return 'Daily time limit reached'
  return ''
}
export function overlap(a: DelegatedTask, b: DelegatedTask, live: Record<string, string[]> = {}) {
  if (a.repoRoot !== b.repoRoot || a.id === b.id) return []
  const files = new Set(live[b.id] ?? b.changedFiles)
  return (live[a.id] ?? a.changedFiles).filter(f => files.has(f))
}
export function repeated(tasks: DelegatedTask[], root: string, target: string): boolean {
  const recent = tasks.filter(t => t.repoRoot === root && t.target === target && t.startedAt && t.finishedAt)
    .sort((a,b) => b.finishedAt! - a.finishedAt!).slice(0,3)
  return recent.length === 3 && recent.every(t => t.status === 'failed' && t.error && t.error === recent[0].error)
}
export const isQuota = (task: DelegatedTask): boolean =>
  task.status === 'failed' && /rate.?limit|quota|usage limit|too many requests|insufficient credits/i.test(task.error ?? '')
export function summary(task: DelegatedTask) {
  if (task.status === 'timeout') return 'Timed out'
  if (task.status === 'failed') return task.error || 'Failed'
  if (task.status === 'done') return task.check?.code === 0 ? 'Checks passed' : 'Ready for review'
  return task.status
}

// Compare ranges in the common parent, not post-edit line numbers.
export function sharedLines(file: string, left: string, right: string): string[] {
  const ranges = (diff: string) => [...diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+/gm)].map(m => {
    const start = Number(m[1]), count = Number(m[2] ?? 1)
    return [start, start + Math.max(0, count - 1)]
  })
  const other = ranges(right)
  const result = new Set<string>()
  for (const [lo,hi] of ranges(left)) for (const [a,b] of other) {
    const first = Math.max(lo,a), last = Math.min(hi,b)
    if (first <= last) result.add(file + (first === 0 ? ' (new content)' : ':' + first + (last > first ? '-' + last : '')))
  }
  return [...result]
}
