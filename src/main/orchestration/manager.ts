// Orchestration dilim 2 (docs/agent-ide/orchestration.md): devir hedefleri ve gorev kuyrugu.
// Gorevler `agentRunner`'la calisir; kayitlar userData/orchestration/tasks.json'da (worktree kayitlari kullanici silene kadar korunur).

import { redactApiKeysInAnsi } from '../../shared/secretRedaction'
import { randomBytes } from 'crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { dirname, isAbsolute } from 'path'
import { agentKindForCommand } from '../../shared/agentEvents'
import { providerEnv, providerSecret } from '../../shared/profiles'
import type { GitRepoInfo } from '../../shared/ipc'
import { DELEGATE_AGENT_KINDS, TARGET_DEFAULT_PERMISSION, type AgentPermissionMode, type AppSettings, type DelegateAgentKind, type DelegatedTask, type OrchestrationTarget } from '../../shared/types'
import { delegatePermissionArgs, discardTask, runDelegatedTask, type DelegatedTaskInput, type DelegatedTaskRun } from '../agentRunner'
import { readRepoInfo } from '../worktree'

// Record oldugu icin DELEGATE_AGENT_KINDS'a yeni ajan eklenince etiketi unutmak derlemede hata verir.
const BUILTIN_LABELS: Record<DelegateAgentKind, string> = {
  opencode: 'OpenCode', codex: 'Codex', grok: 'Grok', claude: 'Claude Code', agy: 'Antigravity',
  gemini: 'Gemini CLI', qwen: 'Qwen Code', copilot: 'GitHub Copilot CLI', kimi: 'Kimi', droid: 'Droid'
}
const BUILTIN: readonly [DelegateAgentKind, string][] = DELEGATE_AGENT_KINDS.map((agent) => [agent, BUILTIN_LABELS[agent]])
const MAX_TASKS = 50
const LOG_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
const MAX_PROMPT = 20_000
const MAX_CHECK = 2_000
/**
 * Devredilen gorevin etkin izin modu: hedefin kendi ayari, yoksa hedefin varsayilani (`TARGET_DEFAULT_PERMISSION`),
 * yoksa Orchestration modu ('inherit' ise uygulamanin varsayilan ajan modu).
 */
export const delegationMode = (settings: AppSettings, targetId?: string): AgentPermissionMode => {
  const perTarget = targetId ? settings.orchestration.targets[targetId]?.permissionMode ?? TARGET_DEFAULT_PERMISSION[targetId] : undefined
  if (perTarget) return perTarget
  const mode = settings.orchestration.permissionMode
  return mode === 'inherit' || !mode ? settings.defaultAgentPermissionMode : mode
}

const FINISHED = new Set(['done', 'failed', 'timeout', 'cancelled'])

export interface TargetContext {
  settings: AppSettings
  /** Kurulu ajan profil id'leri (agentDetect). */
  installed: readonly string[]
  hasSecret: (providerId: string) => boolean
}

/** Is verilebilecek hedefler: yerlesik ajanlar + komutu `claude` olan saglayici profilleri. */
export function listTargets(ctx: TargetContext): OrchestrationTarget[] {
  const conf = ctx.settings.orchestration.targets
  const targets: OrchestrationTarget[] = BUILTIN.map(([agent, label]) => ({
    id: agent, label, agent, installed: ctx.installed.includes(agent), enabled: conf[agent]?.enabled !== false, model: conf[agent]?.model ?? ''
  }))
  for (const provider of ctx.settings.providerProfiles) {
    if (agentKindForCommand(provider.command) !== 'claude') continue
    const id = `provider:${provider.id}`
    targets.push({
      id, label: `${provider.name} (Claude Code)`, agent: 'claude', installed: ctx.installed.includes('claude'),
      enabled: conf[id]?.enabled !== false, model: conf[id]?.model || provider.model || '', providerId: provider.id,
      hasCredential: !provider.apiKeyEnv || ctx.hasSecret(provider.id)
    })
  }
  return targets
}

export interface ResolvedTarget {
  id: string
  label: string
  agent: DelegateAgentKind
  model?: string
  env: Record<string, string>
}

/** Hedefi calistirilabilir hale getirir; saglayici anahtari yalniz bu sureclerin env'ine girer. */
export function resolveTarget(ctx: TargetContext, id: string, modelOverride: string | undefined, getSecret: (providerId: string) => string | undefined): ResolvedTarget | { error: string } {
  const target = listTargets(ctx).find((item) => item.id === id)
  if (!target) return { error: `Unknown agent "${id}". Call list_agents for the available ids.` }
  if (!target.installed) return { error: `${target.label} CLI is not installed on this computer.` }
  if (!target.enabled) return { error: `${target.label} is turned off in TermFlow Settings > Orchestration.` }
  const model = modelOverride?.trim() || target.model || undefined
  if (!target.providerId) return { id, label: target.label, agent: target.agent, model, env: {} }
  const provider = ctx.settings.providerProfiles.find((item) => item.id === target.providerId)!
  const env = providerEnv(provider, model)
  if (provider.apiKeyEnv) {
    const secret = providerSecret(provider, getSecret)
    if (!secret) return { error: `${target.label}: no API key is stored for this provider (Settings > Providers).` }
    env[provider.apiKeyEnv] = secret
  }
  // Profil modeli env ile veriyorsa --model gecilmez (Claude ikisini birlikte alinca env'i ezer).
  if (provider.modelEnv && model) return { id, label: target.label, agent: 'claude', env }
  return { id, label: target.label, agent: 'claude', model, env }
}

function masked(task: DelegatedTask): DelegatedTask {
  const clean = { ...task }
  for (const key of ['prompt', 'requestedBy', 'checkCommand', 'lastMessage', 'outputTail', 'error'] as const) {
    const value = clean[key]
    if (typeof value === 'string') clean[key] = redactApiKeysInAnsi(value)
  }
  if (task.check) clean.check = { ...task.check, output: redactApiKeysInAnsi(task.check.output) }
  return clean
}

type QueuedTarget = ResolvedTarget & { timeoutS: number; permissionMode: AgentPermissionMode; prompt: string; checkCommand?: string }

export interface SubmitInput {
  target: string
  model?: string
  prompt: string
  cwd: string
  checkCommand?: string
  timeoutS?: number
  requestedBy?: string
}

export interface TaskManagerDeps {
  file: string
  getSettings: () => AppSettings
  resolve: (target: string, model?: string) => Promise<ResolvedTarget | { error: string }>
  run?: (input: DelegatedTaskInput) => DelegatedTaskRun
  repoInfo?: (cwd: string) => Promise<GitRepoInfo | null>
  discard?: typeof discardTask
  onChange?: (tasks: DelegatedTask[]) => void
  now?: () => number
  newId?: () => string
}

export class TaskManager {
  private pendingSave?: NodeJS.Timeout
  private closing = false
  private pumping = false
  private tasks: DelegatedTask[] = []
  private readonly runs = new Map<string, DelegatedTaskRun>()
  private readonly targets = new Map<string, QueuedTarget>()
  private readonly waiters = new Map<string, (() => void)[]>()
  private readonly run: (input: DelegatedTaskInput) => DelegatedTaskRun
  private readonly repoInfo: (cwd: string) => Promise<GitRepoInfo | null>
  private readonly discardImpl: typeof discardTask
  private readonly now: () => number
  private readonly newId: () => string

  constructor(private readonly deps: TaskManagerDeps) {
    this.run = deps.run ?? runDelegatedTask
    this.repoInfo = deps.repoInfo ?? readRepoInfo
    this.discardImpl = deps.discard ?? discardTask
    this.now = deps.now ?? Date.now
    this.newId = deps.newId ?? (() => randomBytes(4).toString('hex'))
    this.tasks = this.load()
    this.trim()
    if (this.tasks.length) this.save()
  }

  list(): DelegatedTask[] {
    return structuredClone(this.tasks)
  }

  get(id: string): DelegatedTask | undefined {
    const task = this.tasks.find((item) => item.id === id)
    return task && structuredClone(task)
  }

  async submit(input: SubmitInput): Promise<DelegatedTask | { error: string }> {
    if (this.closing) return { error: 'TermFlow is closing' }
    const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
    if (!prompt) return { error: 'prompt is empty.' }
    if (prompt.length > MAX_PROMPT) return { error: `prompt is longer than ${MAX_PROMPT} characters.` }
    if (typeof input.cwd !== 'string' || !isAbsolute(input.cwd)) return { error: 'cwd must be an absolute path inside a git repository.' }
    const checkCommand = typeof input.checkCommand === 'string' ? input.checkCommand.trim() : ''
    if (checkCommand.length > MAX_CHECK) return { error: `check_command is longer than ${MAX_CHECK} characters.` }
    const repo = await this.repoInfo(input.cwd)
    if (!repo) return { error: `Not inside a git repository: ${input.cwd}` }
    const resolved = await this.deps.resolve(String(input.target ?? ''), input.model)
    if ('error' in resolved) return resolved
    if (this.closing) return { error: 'TermFlow is closing' }
    const permissionMode = delegationMode(this.deps.getSettings(), resolved.id)
    const perm = delegatePermissionArgs(resolved.agent, permissionMode)
    if ('error' in perm) return perm
    const settings = this.deps.getSettings().orchestration
    const timeoutS = typeof input.timeoutS === 'number' && Number.isFinite(input.timeoutS)
      ? Math.min(3600, Math.max(30, Math.round(input.timeoutS)))
      : settings.timeoutMinutes * 60
    const id = this.newId()
    const task: DelegatedTask = {
      id, target: resolved.id, label: resolved.label, ...(resolved.model ? { model: resolved.model } : {}),
      prompt, repoRoot: repo.root, ...(input.requestedBy ? { requestedBy: String(input.requestedBy).slice(0, 100) } : {}),
      ...(checkCommand ? { checkCommand } : {}), status: 'queued', createdAt: this.now(), branch: `deleg/${id}`,
      lastMessage: '', exitCode: null, diffStat: '', changedFiles: [], outputTail: ''
    }
    this.targets.set(id, { ...resolved, timeoutS, permissionMode, prompt, checkCommand: checkCommand || undefined })
    const record = masked(task)
    this.tasks.unshift(record)
    this.trim()
    this.pump()
    if (record.status === 'queued') this.changed(true)
    return structuredClone(record)
  }

  /** Kuyruktaki gorev hemen iptal olur; calisan gorevin sureci (agaciyla) oldurulur. */
  cancel(id: string): DelegatedTask | undefined {
    const task = this.tasks.find((item) => item.id === id)
    if (!task) return undefined
    if (task.status === 'queued') {
      this.finish(id, { status: 'cancelled', error: 'Cancelled before it started' })
    } else if (task.status === 'running') {
      this.runs.get(id)?.cancel()
    }
    return this.get(id)
  }

  /** Worktree'yi ve dali siler, kaydi listeden kaldirir. Calisan gorev once iptal edilir. */
  async discard(id: string): Promise<{ ok: true } | { ok: false; error: string }> {
    const task = this.tasks.find((item) => item.id === id)
    if (!task) return { ok: false, error: `Unknown task "${id}".` }
    if (!FINISHED.has(task.status)) {
      this.cancel(id)
      await this.wait(id, 15_000)
    }
    const current = this.tasks.find((item) => item.id === id)
    if (current && !FINISHED.has(current.status)) return { ok: false, error: 'Task is still stopping; try again.' }
    if (current?.worktreePath) {
      const removed = await this.discardImpl(current.repoRoot, { worktreePath: current.worktreePath, branch: current.branch })
      if (!removed.ok) return removed
    }
    this.tasks = this.tasks.filter((item) => item.id !== id)
    this.changed()
    return { ok: true }
  }

  /** Gorev bitene ya da sure dolana kadar bekler; bilinmeyen gorevde undefined. */
  wait(id: string, ms: number): Promise<DelegatedTask | undefined> {
    const task = this.tasks.find((item) => item.id === id)
    if (!task || FINISHED.has(task.status) || ms <= 0) return Promise.resolve(task && structuredClone(task))
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        resolve(this.get(id))
      }
      const timer = setTimeout(() => {
        this.waiters.set(id, (this.waiters.get(id) ?? []).filter((fn) => fn !== done))
        resolve(this.get(id))
      }, ms)
      this.waiters.set(id, [...(this.waiters.get(id) ?? []), done])
    })
  }

  /** Uygulama kapanirken: calisan surecler oldurulur (kayitlar 'failed' olarak kalir). */
  dispose(): void {
    if (this.closing) return
    this.closing = true
    for (const run of this.runs.values()) run.cancel()
    for (const task of this.tasks.filter((item) => item.status === 'queued')) this.cancel(task.id)
    if (this.pendingSave) this.save()
  }

  private pump(): void {
    if (this.closing || this.pumping) return
    this.pumping = true
    try { this.drain() } finally { this.pumping = false }
  }

  private drain(): void {
    const limit = this.deps.getSettings().orchestration.maxConcurrent
    const running = (): DelegatedTask[] => this.tasks.filter((item) => item.status === 'running')
    // En eski kuyruk gorevi once; OpenCode ayni anda tek (paralel baslatmada hepsi asildi, dilim 0).
    for (const task of this.tasks.filter((item) => item.status === 'queued').reverse()) {
      if (this.closing) break
      if (task.status !== 'queued') continue
      const active = running()
      if (active.length >= limit) break
      const target = this.targets.get(task.id)
      if (!target) {
        this.finish(task.id, { status: 'failed', error: 'Task target was lost' })
        continue
      }
      if (target.agent === 'opencode' && active.some((item) => this.targets.get(item.id)?.agent === 'opencode')) continue
      this.start(task, target)
    }
  }

  private start(task: DelegatedTask, target: QueuedTarget): void {
    const settings = this.deps.getSettings()
    const current = delegationMode(settings, target.id)
    const permissionMode = current === 'full' ? target.permissionMode : current
    const perm = delegatePermissionArgs(target.agent, permissionMode)
    if (settings.orchestration.targets[target.id]?.enabled === false || 'error' in perm) {
      this.finish(task.id, { status: 'failed', error: 'error' in perm ? perm.error : 'Agent disabled while queued' })
      return
    }
    task.status = 'running'
    task.startedAt = this.now()
    this.changed(true)
    let run: DelegatedTaskRun
    try {
      run = this.run({
        id: task.id, repoRoot: task.repoRoot, agent: target.agent, model: target.model, prompt: target.prompt,
        checkCommand: target.checkCommand, timeoutMs: target.timeoutS * 1000, env: target.env,
        permissionMode,
        // Yol sonucu beklemeden yazilir: uygulama gorev sirasinda kapanirsa Discard yine de silebilsin.
        onWorktree: (worktreePath) => { task.worktreePath = worktreePath; this.changed() }
      })
    } catch (error) {
      this.finish(task.id, { status: 'failed', error: error instanceof Error ? error.message : String(error) })
      return
    }
    this.runs.set(task.id, run)
    run.done.then(
      (result) => {
        const { id: _id, agent: _agent, durationMs: _duration, ...rest } = result
        this.finish(task.id, rest)
      },
      (error: unknown) => this.finish(task.id, { status: 'failed', error: error instanceof Error ? error.message : String(error) })
    )
  }

  private finish(id: string, patch: Partial<DelegatedTask>): void {
    const task = this.tasks.find((item) => item.id === id)
    this.runs.delete(id)
    this.targets.delete(id)
    if (task) Object.assign(task, masked({ ...task, ...patch, finishedAt: this.now() }))
    this.changed()
    for (const done of this.waiters.get(id) ?? []) done()
    this.waiters.delete(id)
    this.pump()
  }

  // History limits must never remove a checkout, branch or its recovery record.
  private trim(): void {
    const cutoff = this.now() - LOG_RETENTION_MS
    for (const task of this.tasks) {
      if (!FINISHED.has(task.status) || (task.finishedAt ?? task.createdAt) >= cutoff) continue
      task.prompt = '[Expired]'
      task.outputTail = ''
      task.lastMessage = ''
      delete task.requestedBy
      delete task.checkCommand
      delete task.error
      if (task.check) task.check.output = ''
    }
    let remaining = MAX_TASKS
    this.tasks = this.tasks.filter((task) =>
      !!task.worktreePath || !!task.commit || !FINISHED.has(task.status) || remaining-- > 0)
  }

  private changed(transient = false): void {
    // Batch queue churn. A checkout path, result or explicit discard always flushes immediately.
    if (transient) {
      this.pendingSave ??= setTimeout(() => this.save(), 50)
    } else {
      this.save()
    }
    this.deps.onChange?.(this.list())
  }

  private load(): DelegatedTask[] {
    try {
      const parsed = JSON.parse(readFileSync(this.deps.file, 'utf8')) as { tasks?: DelegatedTask[] }
      const tasks = Array.isArray(parsed.tasks) ? parsed.tasks.filter((task) => task && typeof task.id === 'string').map(masked) : []
      // Onceki oturumda yarim kalanlarin sureci yok; worktree durur, Discard ile silinebilir.
      for (const task of tasks) {
        if (!FINISHED.has(task.status)) Object.assign(task, { status: 'failed', error: 'TermFlow closed before the task finished' })
      }
      return tasks
    } catch {
      return []
    }
  }

  private save(): void {
    clearTimeout(this.pendingSave)
    this.pendingSave = undefined
    try {
      mkdirSync(dirname(this.deps.file), { recursive: true })
      const temp = `${this.deps.file}.tmp`
      writeFileSync(temp, JSON.stringify({ tasks: this.tasks }))
      renameSync(temp, this.deps.file)
    } catch (error) {
      console.warn('[orchestration] task list could not be saved:', error)
    }
  }
}
