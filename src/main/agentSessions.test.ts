import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { handoverPromptFromFile, handoverPromptFromOpenCodeExport, chatMessagesFromJsonl, claudeSessionFile, jsonlMetadata, promptText } from './agentSessions'

/** Acilan her okuma akisi kaydedilir: fd sizintisi testi bunlarin kapandigini dogrular. */
const openedStreams: import('fs').ReadStream[] = []
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>()
  return {
    ...actual,
    createReadStream: (...args: Parameters<typeof actual.createReadStream>) => {
      const stream = actual.createReadStream(...args)
      ;((globalThis as { __tfStreams?: unknown[] }).__tfStreams ??= []).push(stream)
      return stream
    }
  }
})
;(globalThis as { __tfStreams?: unknown[] }).__tfStreams = openedStreams

const dirs: string[] = []
afterEach(async () => Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))))

async function fixture(name: string, lines: unknown[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'termflow-sessions-'))
  dirs.push(dir)
  const file = join(dir, name)
  await writeFile(file, lines.map((line) => JSON.stringify(line)).join('\n'), 'utf8')
  return file
}

describe('agent session metadata', () => {
  it('reads Claude id, cwd and first user prompt', async () => {
    const file = await fixture('claude-id.jsonl', [
      { type: 'mode', sessionId: 'claude-id' },
      { type: 'user', sessionId: 'claude-id', cwd: 'C:\\work', message: { role: 'user', content: 'Fix the build' } }
    ])
    await expect(jsonlMetadata(file, 'claude')).resolves.toEqual({ id: 'claude-id', cwd: 'C:\\work', title: 'Fix the build' })
  })

  it('titles a session with the words of the person, not injected reminders or caveats', async () => {
    const file = await fixture('injected.jsonl', [
      { type: 'user', isMeta: true, sessionId: 's1', cwd: 'C:\wt', message: { content: '<local-command-caveat>Caveat: run locally</local-command-caveat>' } },
      { type: 'user', sessionId: 's1', message: { content: [
        { type: 'text', text: '<system-reminder>\nYou are operating in a git worktree.\n</system-reminder>' },
        { type: 'text', text: 'Fix the login page' }
      ] } }
    ])
    await expect(jsonlMetadata(file, 'claude')).resolves.toMatchObject({ id: 's1', title: 'Fix the login page' })
  })

  it('keeps slash commands readable and skips turns that are only injected text', () => {
    expect(promptText('<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>12</command-args>').replace(/\s+/g, ' ')).toBe('/review 12')
    expect(promptText([{ type: 'tool_result', content: 'ok' }])).toBe('')
    expect(promptText('<system-reminder>only this</system-reminder>')).toBe('')
  })

  it('reads Codex session metadata and user message', async () => {
    const file = await fixture('rollout.jsonl', [
      { type: 'session_meta', payload: { id: 'codex-id', cwd: 'C:\\repo' } },
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Add tests' }] } }
    ])
    await expect(jsonlMetadata(file, 'codex')).resolves.toEqual({ id: 'codex-id', cwd: 'C:\\repo', title: 'Add tests' })
  })

  it('reads the native creation timestamp used for profile ownership matching', async () => {
    const file = await fixture('timed.jsonl', [
      { type: 'session_meta', timestamp: '2026-09-01T10:00:00.000Z', payload: { id: 'timed-id', cwd: 'C:\\repo' } },
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Continue' }] } }
    ])
    await expect(jsonlMetadata(file, 'codex')).resolves.toMatchObject({ createdAt: Date.parse('2026-09-01T10:00:00.000Z') })
  })

  it('builds a compact redacted cross-agent handover prompt from Codex history', async () => {
    const file = await fixture('handover.jsonl', [
      { type: 'session_meta', payload: { id: 'handover-id', cwd: 'C:\\repo' } },
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Fix login with api_key: abcdefghijklmnop123456' }] } },
      { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Tests now pass & calc.exe | whoami; echo $HOME > owned.txt' }] } }
    ])
    const prompt = await handoverPromptFromFile(file, 'codex')
    expect(prompt).toContain('Continue this task from codex')
    expect(prompt).toContain('Tests now pass')
    expect(prompt).not.toContain('abcdefghijklmnop123456')
    expect(prompt).not.toContain('\n')
    expect(prompt).not.toMatch(/[&|;<>^`$(){}\[\]!%]/)
  })

  it('leaves injected reminders out of the handover prompt', async () => {
    const file = await fixture('reminder.jsonl', [
      { type: 'user', message: { content: '<system-reminder>You are in a worktree</system-reminder> Fix login' } }
    ])
    const prompt = await handoverPromptFromFile(file, 'claude')
    expect(prompt).toContain('User: Fix login')
    expect(prompt).not.toContain('worktree')
  })

  it('builds an OpenCode handover prompt from exported messages', () => {
    const prompt = handoverPromptFromOpenCodeExport({ messages: [
      { info: { role: 'user' }, parts: [{ type: 'text', text: 'Finish the session feature' }] },
      { info: { role: 'assistant' }, parts: [{ type: 'text', text: 'Ownership tests pass' }] }
    ] })
    expect(prompt).toContain('Continue this task from opencode')
    expect(prompt).toContain('Ownership tests pass')
  })
})

// Regresyon: readline'in close()'u girdi akisini kapatmaz; erken `break` fd sizdiriyordu (EMFILE).
it('closes the file even when it stops reading early', async () => {
  const file = await fixture('early.jsonl', [
    { type: 'user', sessionId: 's1', cwd: 'C:\\work', message: { role: 'user', content: 'Hello' } },
    ...Array.from({ length: 50 }, (_, i) => ({ type: 'assistant', i }))
  ])
  const before = openedStreams.length
  await jsonlMetadata(file, 'claude')
  expect(openedStreams.length).toBe(before + 1)
  expect(openedStreams.filter((stream) => !stream.destroyed)).toEqual([])
})

describe('sessions from every account and the desktop apps', () => {
  it('lists every ~/.claude* account, desktop titles and Codex Desktop thread names', async () => {
    const { mkdir } = await import('fs/promises')
    const { listJsonlSessions } = await import('./agentSessions')
    const home = await mkdtemp(join(tmpdir(), 'termflow-home-'))
    dirs.push(home)
    const put = async (path: string, lines: unknown[]): Promise<void> => {
      await mkdir(join(home, path, '..'), { recursive: true })
      await writeFile(join(home, path), lines.map((line) => JSON.stringify(line)).join('\n'), 'utf8')
    }
    await put('.claude/projects/a/s1.jsonl', [{ type: 'user', sessionId: 's1', cwd: 'C:\a', message: { content: 'first account' } }])
    await put('.claude-work/projects/b/s2.jsonl', [{ type: 'user', sessionId: 's2', cwd: 'C:\b', message: { content: 'second account' } }])
    const appData = process.platform === 'win32' ? 'AppData/Roaming' : '.config'
    await put(`${appData}/Claude/claude-code-sessions/acc/org/local_x.json`, [{ sessionId: 'local_x', cliSessionId: 's2', title: 'Desktop title' }])
    await put('.codex/sessions/2026/r.jsonl', [{ type: 'session_meta', payload: { id: 'c1', cwd: 'C:\c', originator: 'Codex Desktop' } }])
    await put('.codex/session_index.jsonl', [{ id: 'c1', thread_name: 'Codex thread' }])

    const claude = await listJsonlSessions('claude', 10, home)
    expect(claude.map((s) => [s.id, s.title, s.app]).sort()).toEqual([['s1', 'first account', undefined], ['s2', 'Desktop title', 'desktop']])
    const codex = await listJsonlSessions('codex', 10, home)
    expect(codex).toMatchObject([{ id: 'c1', title: 'Codex thread', app: 'desktop' }])
  })
})

describe('compressed Codex transcripts', () => {
  it('reads .jsonl.zst rollouts and rejects a broken one without crashing', async () => {
    const { zstdCompressSync } = await import('zlib')
    const dir = await mkdtemp(join(tmpdir(), 'termflow-zst-'))
    dirs.push(dir)
    const good = join(dir, 'rollout.jsonl.zst')
    await writeFile(good, zstdCompressSync(Buffer.from(JSON.stringify({ type: 'session_meta', payload: { id: 'z1', cwd: 'C:\z' } }))))
    await expect(jsonlMetadata(good, 'codex')).resolves.toMatchObject({ id: 'z1', cwd: 'C:\z' })
    const broken = join(dir, 'broken.jsonl.zst')
    await writeFile(broken, 'not zstd')
    await expect(jsonlMetadata(broken, 'codex')).rejects.toThrow()
  })
})

describe('pending AskUserQuestion', () => {
  const ask = JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_q1', name: 'AskUserQuestion', input: { questions: [{ question: 'Hangisi?', header: 'Seçim', multiSelect: false, options: [{ label: 'A', description: 'ilk' }, { label: 'B' }] }] } }] } })
  it('exposes the unanswered question and is not shown as working', () => {
    const view = chatMessagesFromJsonl(ask)
    expect(view.question?.id).toBe('toolu_q1')
    expect(view.question?.questions[0].options.map((o) => o.label)).toEqual(['A', 'B'])
    expect(view.busy).toBe(false)
  })
  it('drops it once answered', () => {
    const answer = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_q1', content: 'A' }] } })
    expect(chatMessagesFromJsonl(`${ask}\n${answer}`).question).toBeUndefined()
  })
})

describe('claudeSessionFile', () => {
  it('finds a session that just started without scanning every transcript', async () => {
    const home = await mkdtemp(join(tmpdir(), 'tf-claude-home-'))
    try {
      const folder = join(home, '.claude', 'projects', 'C--Users-x-kacarlar-2--k-s-m')
      await mkdir(folder, { recursive: true })
      await writeFile(join(folder, 'fresh-session-1.jsonl'), '')
      expect(await claudeSessionFile('fresh-session-1', home)).toBe(join(folder, 'fresh-session-1.jsonl'))
    } finally { await rm(home, { recursive: true, force: true }) }
  })
})

describe('tool step lines', () => {
  it('shows the script of REPL calls and the first text field of unknown tools', () => {
    const row = (name: string, input: object): string => JSON.stringify({ type: 'assistant', timestamp: '2026-11-19T10:00:00Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: name, name, input }] } })
    const view = chatMessagesFromJsonl([row('REPL', { code: 'const a = 1\nawait run(a)' }), row('Odd', { ticket: 'ABC-1' }), row('Poll', {})].join('\n'))
    expect(view.messages.map((m) => m.text)).toEqual(['REPL: const a = 1 await run(a)', 'Odd: ABC-1', 'Poll'])
  })
})
