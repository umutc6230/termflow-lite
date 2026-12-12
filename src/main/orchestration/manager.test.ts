import { defaults, overlap, usage } from '../../shared/desk'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type AppSettings } from '../../shared/types'
import type { DelegatedTaskInput, DelegatedTaskResult } from '../agentRunner'
import { delegationMode, listTargets, resolveTarget, TaskManager, type ResolvedTarget, type TargetContext } from './manager'

const REPO = join(tmpdir(), 'repo')

function settingsWith(patch: Partial<AppSettings['orchestration']> = {}, providers: AppSettings['providerProfiles'] = []): AppSettings {
  return { ...DEFAULT_SETTINGS, providerProfiles: providers, orchestration: { ...DEFAULT_SETTINGS.orchestration, ...patch } }
}

const DEEPSEEK = { id: 'deepseek', name: 'DeepSeek', command: 'claude', model: 'deepseek-v4-pro', baseUrl: 'https://api.deepseek.com/anthropic', apiKeyEnv: 'ANTHROPIC_AUTH_TOKEN', modelEnv: 'ANTHROPIC_MODEL', baseUrlEnv: 'ANTHROPIC_BASE_URL' }
const OLLAMA = { id: 'ollama', name: 'Ollama', command: 'ollama run gemma3' }

describe('listTargets / resolveTarget', () => {
  const ctx = (settings: AppSettings, installed = ['opencode', 'claude', 'grok']): TargetContext => ({ settings, installed, hasSecret: (id) => id === 'deepseek' })

  it('lists built-in agents plus claude-based provider profiles only', () => {
    const targets = listTargets(ctx(settingsWith({}, [DEEPSEEK, OLLAMA])))
    expect(targets.map((t) => t.id)).toEqual(['opencode', 'codex', 'grok', 'claude', 'agy', 'gemini', 'qwen', 'copilot', 'kimi', 'droid', 'provider:deepseek'])
    expect(targets.find((t) => t.id === 'codex')?.installed).toBe(false)
    expect(targets.find((t) => t.id === 'opencode')?.model).toBe('opencode/deepseek-v4.1-flash-free')
    expect(targets.at(-1)).toMatchObject({ agent: 'claude', model: 'deepseek-v4-pro', hasCredential: true, providerId: 'deepseek' })
  })

  it('refuses missing, disabled and unknown targets', () => {
    const settings = settingsWith({ targets: { grok: { enabled: false, model: '' } } })
    expect(resolveTarget(ctx(settings), 'codex', undefined, () => undefined)).toEqual({ error: 'Codex CLI is not installed on this computer.' })
    expect(resolveTarget(ctx(settings), 'grok', undefined, () => undefined)).toEqual({ error: 'Grok is turned off in TermFlow Settings > Orchestration.' })
    expect(resolveTarget(ctx(settings), 'aider', undefined, () => undefined)).toMatchObject({ error: expect.stringContaining('Unknown agent') })
  })

  it('passes a provider profile through env and never as an argument', () => {
    const resolved = resolveTarget(ctx(settingsWith({}, [DEEPSEEK])), 'provider:deepseek', 'deepseek-v4-flash', () => 'sk-secret') as ResolvedTarget
    expect(resolved).toEqual({
      id: 'provider:deepseek', label: 'DeepSeek (Claude Code)', agent: 'claude',
      env: { ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic', ANTHROPIC_AUTH_TOKEN: 'sk-secret', ANTHROPIC_MODEL: 'deepseek-v4-flash' }
    })
    expect(resolveTarget(ctx(settingsWith({}, [DEEPSEEK])), 'provider:deepseek', undefined, () => undefined)).toMatchObject({ error: expect.stringContaining('no API key') })
  })

  it('uses the model override, then the saved model', () => {
    expect(resolveTarget(ctx(settingsWith()), 'opencode', ' opencode/glm-5.3-flash-free ', () => undefined)).toMatchObject({ model: 'opencode/glm-5.3-flash-free' })
    expect(resolveTarget(ctx(settingsWith()), 'claude', undefined, () => undefined)).toMatchObject({ agent: 'claude', model: undefined, env: {} })
  })
})

interface Pending {
  input: DelegatedTaskInput
  finish: (patch?: Partial<DelegatedTaskResult>) => void
  cancel: ReturnType<typeof vi.fn>
}

describe('TaskManager', () => {
  let dir = ''
  let pending: Pending[] = []
  let settings = settingsWith({ permissionMode: 'full' })
  let ids = 0

  const fakeRun = (input: DelegatedTaskInput) => {
    let resolve!: (result: DelegatedTaskResult) => void
    const done = new Promise<DelegatedTaskResult>((r) => { resolve = r })
    const base: DelegatedTaskResult = { id: input.id, agent: input.agent, status: 'done', branch: `deleg/${input.id}`, lastMessage: 'ok', exitCode: 0, outputTail: '', durationMs: 1, diffStat: '1 file', changedFiles: ['a.txt'], worktreePath: join(dir, input.id), commit: 'abc' }
    const cancel = vi.fn(() => resolve({ ...base, status: 'cancelled', error: 'Cancelled' }))
    input.onWorktree?.(join(dir, input.id)) // gercek runner da worktree'yi hemen bildirir
    pending.push({ input, finish: (patch = {}) => resolve({ ...base, ...patch }), cancel })
    return { done, cancel }
  }

  const manager = (extra: Partial<ConstructorParameters<typeof TaskManager>[0]> = {}): TaskManager => new TaskManager({
    file: join(dir, 'tasks.json'),
    getSettings: () => settings,
    resolve: async (target, model) => target === 'missing' ? { error: 'nope' } : { id: target, label: target, agent: target === 'oc' ? 'opencode' : 'codex', model, env: { K: 'v' } },
    run: fakeRun,
    repoInfo: async (cwd) => cwd.startsWith(REPO) ? { root: REPO, branch: 'main' } : null,
    discard: vi.fn(async () => ({ ok: true as const })),
    newId: () => `t${++ids}`,
    ...extra
  })
  const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'termflow-orch-'))
    pending = []
    settings = settingsWith({ permissionMode: 'full' })
    ids = 0
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('validates the request before queueing', async () => {
    const m = manager()
    expect(await m.submit({ target: 'cx', prompt: '  ', cwd: REPO })).toEqual({ error: 'prompt is empty.' })
    expect(await m.submit({ target: 'cx', prompt: 'x', cwd: 'relative' })).toMatchObject({ error: expect.stringContaining('absolute') })
    expect(await m.submit({ target: 'cx', prompt: 'x', cwd: join(tmpdir(), 'elsewhere') })).toMatchObject({ error: expect.stringContaining('Not inside a git repository') })
    expect(await m.submit({ target: 'missing', prompt: 'x', cwd: REPO })).toEqual({ error: 'nope' })
    expect(await m.submit({ target: 'cx', prompt: 'x'.repeat(20_001), cwd: REPO })).toMatchObject({ error: expect.stringContaining('longer') })
    expect(m.list()).toEqual([])
  })

  it('applies the delegation permission mode and refuses unsupported ones before queueing', async () => {
    const m = manager()
    settings = { ...settingsWith({ permissionMode: 'inherit' }), defaultAgentPermissionMode: 'safe' }
    expect(await m.submit({ target: 'cx', prompt: 'x', cwd: REPO })).toMatchObject({ error: expect.stringContaining('Safe') })
    settings = settingsWith({ permissionMode: 'workspace', targets: { oc: { enabled: true, model: '', permissionMode: 'workspace' } } })
    expect(await m.submit({ target: 'oc', prompt: 'x', cwd: REPO })).toMatchObject({ error: expect.stringContaining('Full access') })
    expect(m.list()).toEqual([])
    settings = { ...settingsWith({ permissionMode: 'inherit' }), defaultAgentPermissionMode: 'edits' }
    if (process.platform !== 'win32') {
      await m.submit({ target: 'cx', prompt: 'x', cwd: REPO })
      expect(pending[0].input.permissionMode).toBe('edits')
    }
  })

  it('runs OpenCode with Full access by default, unless its target overrides it', () => {
    const base = { ...settingsWith({ permissionMode: 'inherit' }), defaultAgentPermissionMode: 'workspace' as const }
    expect(delegationMode(base, 'opencode')).toBe('full')
    expect(delegationMode(base, 'codex')).toBe('workspace')
    const overridden = { ...base, orchestration: { ...base.orchestration, targets: { opencode: { enabled: true, model: '', permissionMode: 'safe' as const } } } }
    expect(delegationMode(overridden, 'opencode')).toBe('safe')
  })

  it('runs a task with the resolved target, env and timeout, then records the result', async () => {
    const changes = vi.fn()
    const m = manager({ onChange: changes })
    const task = await m.submit({ target: 'cx', model: 'gpt', prompt: 'do it', cwd: join(REPO, 'src'), checkCommand: 'npm test', timeoutS: 5, requestedBy: 'claude-code' })
    expect(task).toMatchObject({ id: 't1', status: 'running', repoRoot: REPO, branch: 'deleg/t1', requestedBy: 'claude-code' })
    expect(pending[0].input).toMatchObject({ id: 't1', repoRoot: REPO, agent: 'codex', model: 'gpt', prompt: 'do it', checkCommand: 'npm test', timeoutMs: 30_000, env: { K: 'v' }, permissionMode: 'full' })
    pending[0].finish()
    await tick()
    expect(m.get('t1')).toMatchObject({ status: 'done', lastMessage: 'ok', commit: 'abc', changedFiles: ['a.txt'] })
    expect(m.get('t1')?.finishedAt).toBeTypeOf('number')
    expect(changes).toHaveBeenCalled()
  })

  it('respects the concurrency limit and runs OpenCode one at a time', async () => {
    settings = settingsWith({ maxConcurrent: 2, permissionMode: 'full' })
    const m = manager()
    await m.submit({ target: 'oc', prompt: 'a', cwd: REPO })
    await m.submit({ target: 'oc', prompt: 'b', cwd: REPO })
    await m.submit({ target: 'cx', prompt: 'c', cwd: REPO })
    await m.submit({ target: 'cx', prompt: 'd', cwd: REPO })
    expect(m.list().map((t) => [t.id, t.status])).toEqual([['t4', 'queued'], ['t3', 'running'], ['t2', 'queued'], ['t1', 'running']])
    pending[0].finish()
    await tick()
    // t1 bitti: siradaki en eski (t2, OpenCode) baslar.
    expect(m.get('t2')?.status).toBe('running')
    expect(m.get('t4')?.status).toBe('queued')
  })

  it('cancels queued and running tasks and waits for completion', async () => {
    settings = settingsWith({ maxConcurrent: 1, permissionMode: 'full' })
    const m = manager()
    await m.submit({ target: 'cx', prompt: 'a', cwd: REPO })
    await m.submit({ target: 'cx', prompt: 'b', cwd: REPO })
    expect(m.cancel('t2')?.status).toBe('cancelled')
    const waiting = m.wait('t1', 5_000)
    m.cancel('t1')
    expect(pending[0].cancel).toHaveBeenCalled()
    expect((await waiting)?.status).toBe('cancelled')
    expect(await m.wait('t1', 10)).toMatchObject({ status: 'cancelled' })
    expect(await m.wait('nope', 10)).toBeUndefined()
  })

  it('wait returns the current state when the time runs out', async () => {
    const m = manager()
    await m.submit({ target: 'cx', prompt: 'a', cwd: REPO })
    expect((await m.wait('t1', 20))?.status).toBe('running')
  })

  it('discards the worktree and drops the record', async () => {
    const discard = vi.fn(async () => ({ ok: true as const }))
    const m = manager({ discard })
    await m.submit({ target: 'cx', prompt: 'a', cwd: REPO })
    pending[0].finish()
    await tick()
    expect(await m.discard('t1')).toEqual({ ok: true })
    expect(discard).toHaveBeenCalledWith(REPO, { worktreePath: join(dir, 't1'), branch: 'deleg/t1' })
    expect(m.list()).toEqual([])
    expect(await m.discard('t1')).toMatchObject({ ok: false })
  })

  it('records the worktree while the task runs, so a crash does not orphan it', async () => {
    const discard = vi.fn(async () => ({ ok: true as const }))
    const file = join(dir, 'tasks.json')
    const m = manager({ discard, file })
    await m.submit({ target: 'cx', prompt: 'a', cwd: REPO })
    expect(m.get('t1')).toMatchObject({ status: 'running', worktreePath: join(dir, 't1') })
    // Yeniden acilis: gorev 'failed' olur ama yol kayitli oldugu icin Discard silebilir.
    const reopened = manager({ discard, file, newId: () => 'tx' })
    expect(reopened.get('t1')).toMatchObject({ status: 'failed', worktreePath: join(dir, 't1') })
    expect(await reopened.discard('t1')).toEqual({ ok: true })
    expect(discard).toHaveBeenCalledWith(REPO, { worktreePath: join(dir, 't1'), branch: 'deleg/t1' })
  })

  it('preserves unclaimed worktrees across history limits and restarts', async () => {
    const discard = vi.fn(async () => ({ ok: true as const }))
    const m = manager({ discard })
    for (let i = 0; i < 51; i++) {
      await m.submit({ target: 'cx', prompt: 'a', cwd: REPO })
      pending[i].finish()
      await tick()
    }
    expect(m.list()).toHaveLength(51)
    expect(manager().get('t1')?.commit).toBe('abc')
    expect(discard).not.toHaveBeenCalled()
  })

  it('stops queued and future submissions on shutdown', async () => {
    settings = settingsWith({ maxConcurrent: 1, permissionMode: 'full' })
    const m = manager()
    const input = { target: 'cx', prompt: 'test', cwd: REPO }
    await m.submit(input)
    await m.submit(input)
    m.dispose()
    await tick()
    expect(pending).toHaveLength(1)
    expect(m.get('t2')?.status).toBe('cancelled')
    expect(await m.submit(input)).toHaveProperty('error')
  })

  it('never upgrades queued edits and checks disabled targets again', async () => {
    settings = settingsWith({ maxConcurrent: 1, permissionMode: 'workspace' })
    const m = manager({ resolve: async (id) => ({ id, label: id, agent: 'claude', env: {} }) })
    for (const target of ['a', 'b', 'c']) await m.submit({ target, prompt: 'test', cwd: REPO })
    settings = settingsWith({ maxConcurrent: 1, permissionMode: 'full', targets: { b: { enabled: false, model: '' } } })
    pending[0].finish()
    await tick()
    expect(m.get('t2')?.status).toBe('failed')
    expect(pending).toHaveLength(2)
    expect(pending[1].input.permissionMode).toBe('workspace')
  })

  it('blocks queued work after the agent switches to Safe', async () => {
    settings = settingsWith({ maxConcurrent: 1, permissionMode: 'full' })
    const m = manager()
    await m.submit({ target: 'cx', prompt: 'first', cwd: REPO })
    await m.submit({ target: 'cx', prompt: 'second', cwd: REPO })
    settings = settingsWith({ targets: { cx: { enabled: true, model: '', permissionMode: 'safe' } } })
    pending[0].finish()
    await tick()
    expect(pending).toHaveLength(1)
    expect(m.get('t2')).toMatchObject({ status: 'failed', error: expect.stringContaining('Safe') })
  })

  it('retains recovery details when explicit cleanup fails', async () => {
    const m = manager({ discard: async () => ({ ok: false, error: 'branch locked' }) })
    await m.submit({ target: 'cx', prompt: 'test', cwd: REPO })
    pending[0].finish()
    await tick()
    expect(await m.discard('t1')).toEqual({ ok: false, error: 'branch locked' })
    expect(manager().get('t1')?.worktreePath).toBe(join(dir, 't1'))
  })

  it('masks credentials in history without changing the actual invocation', async () => {
    const m = manager()
    const key = 'test0123456789abcdefghij'
    const prompt = 'API_KEY=' + key
    await m.submit({ target: 'cx', prompt, cwd: REPO, checkCommand: prompt })
    expect(pending[0].input.prompt).toBe(prompt)
    pending[0].finish({ outputTail: prompt, lastMessage: prompt, check: { code: 0, timedOut: false, output: prompt } })
    await tick()
    expect(readFileSync(join(dir, 'tasks.json'), 'utf8')).not.toContain(key)
    expect(JSON.stringify(m.list())).not.toContain(key)
  })

  it('reports a runner that throws as a failed task', async () => {
    const m = manager({ run: () => { throw new Error('CLI not found: grok') } })
    await m.submit({ target: 'cx', prompt: 'a', cwd: REPO })
    expect(m.get('t1')).toMatchObject({ status: 'failed', error: 'CLI not found: grok' })
  })

  it('persists tasks and marks unfinished ones failed after a restart', async () => {
    const m = manager()
    await m.submit({ target: 'cx', prompt: 'a', cwd: REPO })
    expect(JSON.parse(readFileSync(join(dir, 'tasks.json'), 'utf8')).tasks[0].status).toBe('running')
    const reloaded = manager()
    expect(reloaded.get('t1')).toMatchObject({ status: 'failed', error: 'TermFlow closed before the task finished' })
  })

  it('expires old logs without deleting the recovery reference', async () => {
    const m = manager({ now: () => 100 })
    await m.submit({ target: 'cx', prompt: 'private', cwd: REPO })
    pending[0].finish({ outputTail: 'sensitive output' })
    await tick()
    const reopened = manager({ now: () => 31 * 86400000 })
    expect(reopened.get('t1')).toMatchObject({ prompt: '[Expired]', outputTail: '', commit: 'abc', branch: 'deleg/t1' })
  })

  it('runs a dependent task on the successful parent commit only', async () => {
    const m = manager()
    const input = { cwd: REPO, target: 'cx', prompt: 'change' }
    await m.submit(input)
    await m.submit({ ...input, after: 't1' })
    expect(pending).toHaveLength(1)
    pending[0].finish()
    await tick()
    expect(pending[1].input.baseRef).toBe('abc')
    await m.submit({ ...input, after: 't2' })
    pending[1].finish({ status: 'failed' })
    await tick()
    expect(m.get('t3')?.status).toBe('failed')
    expect(pending).toHaveLength(2)
  })

  it('blocks queued and future tasks when costs reach the saved limit even after discard', async () => {
    settings = settingsWith({ maxConcurrent: 1, permissionMode: 'full' })
    const m = manager()
    await m.desk({ kind: 'plan', cwd: REPO, plan: { ...defaults, daily: 1, minutes: 1 } })
    const input = { cwd: REPO, target: 'cx', prompt: 'change' }
    await m.submit(input)
    await m.submit(input)
    expect(pending[0].input.timeoutMs).toBeLessThanOrEqual(60000)
    pending[0].finish({ cost: 1 })
    await tick()
    expect(m.get('t2')?.error).toContain('Daily cost')
    await m.discard('t1')
    expect(await manager().submit(input)).toMatchObject({ error: 'Daily cost limit reached' })
  })

  it('hands off quota failures only once when a backup was explicitly saved', async () => {
    settings = settingsWith({ enabled: true, permissionMode: 'full' })
    const m = manager()
    await m.desk({ kind: 'plan', cwd: REPO, plan: { ...defaults, backup: 'oc' } })
    await m.submit({ cwd: REPO, target: 'cx', prompt: 'change', base: 'abc' })
    pending[0].finish({ status: 'failed', error: 'Quota exceeded' })
    await tick()
    expect(pending[1].input).toMatchObject({ agent: 'opencode', prompt: 'change', baseRef: 'abc' })
    expect(m.get('t2')?.from).toBe('t1')
    pending[1].finish({ status: 'failed', error: 'Quota exceeded' })
    await tick()
    expect(pending).toHaveLength(2)
  })

  it('pauses repeated failures until reset and highlights shared files', async () => {
    const m = manager()
    const input = { cwd: REPO, target: 'cx', prompt: 'change' }
    for (let i=0; i<3; i++) {
      await m.submit(input)
      pending[i].finish({ status: 'failed', error: 'Same failure' })
      await tick()
    }
    expect(await m.submit(input)).toMatchObject({ error: expect.stringContaining('Three identical') })
    expect(overlap(m.get('t1')!,m.get('t2')!)).toEqual(['a.txt'])
    await m.desk({ kind: 'reset', target: 'cx', cwd: REPO })
    expect(await m.submit(input)).toHaveProperty('id')
  })

  it('selects a single winner and preserves both results', async () => {
    const m = manager()
    for (const target of ['cx','oc']) {
      await m.submit({ cwd: REPO, target, prompt: 'test', group: 'same', base: 'abcd', checkCommand: 'npm test' })
      pending.at(-1)!.finish()
      await tick()
    }
    for (const id of ['t1','t2']) await m.desk({ kind:'mark', id, mark:'accepted' })
    expect(m.get('t1')?.mark).toBe('open')
    expect(m.get('t2')?.mark).toBe('accepted')
    expect(pending.every(p => p.input.baseRef === 'abcd' && p.input.checkCommand === 'npm test')).toBe(true)
    const summary = usage((await m.desk({kind:'plan',cwd:REPO})).charges!,Date.now())
    expect(summary.unknown).toBe(2)
  })

  it('ignores a corrupt task file', () => {
    writeFileSync(join(dir, 'tasks.json'), '{not json')
    expect(manager().list()).toEqual([])
  })
})
