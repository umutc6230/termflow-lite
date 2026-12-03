import { createReadStream, existsSync } from 'fs'
import { readdir, readFile, realpath, stat } from 'fs/promises'
import { homedir } from 'os'
import { basename, join } from 'path'
import { createInterface } from 'readline'
import { createZstdDecompress } from 'zlib'
import { redactApiKeys } from '../shared/secretRedaction'
import { MAX_AGENT_SESSIONS, type AgentKind, type AgentSession, type AgentSessionRef } from '../shared/types'
import { claudeConfigDirs, detectClaudeLogins } from './claudeAccount'
import { codexLogin } from './agentAccounts'
import { runCli } from './terminal/cli'

const sessionFiles = new Map<string, string>()
let sessionWarnings: string[] = []
export const getSessionWarnings = (): string[] => [...sessionWarnings]

// Text the CLI or a hook injects into the user turn; the person's own words come after it.
const INJECTED_BLOCKS = /<(system-reminder|local-command-caveat|local-command-stdout|local-command-stderr|command-message|environment_context|user_instructions)\b[^>]*>[\s\S]*?<\/\1>/g

/** The person's words in a user turn, without injected blocks and tags (`<command-name>/x</command-name>` -> `/x`). */
export function promptText(value: unknown): string {
  const parts = typeof value === 'string' ? [value] : Array.isArray(value)
    ? value.flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const record = item as Record<string, unknown>
      return record.type === 'tool_result' ? [] : [typeof record.text === 'string' ? record.text : '']
    })
    : []
  return parts.join(' ').replace(INJECTED_BLOCKS, ' ').replace(/<\/?[a-z][\w-]*>/gi, ' ').trim()
}

function cleanTitle(value: string, fallback: string): string {
  const oneLine = value.replace(/\s+/g, ' ').trim()
  return oneLine ? oneLine.slice(0, 100) : fallback
}

/** Codex eski dokumleri `.jsonl.zst` olarak sikistirir; ikisi de satir satir okunur. Kapatinca iki akis da biter. */
function openTranscript(file: string): { input: NodeJS.ReadableStream; close: () => void } {
  const raw = createReadStream(file)
  if (!file.endsWith('.zst')) return { input: raw, close: () => raw.destroy() }
  const unzip = createZstdDecompress()
  raw.on('error', (error) => unzip.destroy(error))
  return { input: raw.pipe(unzip), close: () => { raw.destroy(); unzip.destroy() } }
}

function timestampFrom(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value < 10_000_000_000 ? value * 1000 : value
  if (typeof value !== 'string') return undefined
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

export async function jsonlMetadata(file: string, agent: 'claude' | 'codex'): Promise<Pick<AgentSession, 'id' | 'title' | 'cwd' | 'createdAt' | 'app'> | null> {
  let id = agent === 'claude' ? basename(file, '.jsonl') : ''
  let cwd: string | undefined
  let app: 'desktop' | undefined
  let title = ''
  let createdAt: number | undefined
  // `lines.close()` girdi akisini kapatmaz: asagidaki `break` ile cikilinca fd acik kalirdi
  // (uzun oturumda binlerce dosya taraninca EMFILE). Akis her durumda `destroy()` edilir.
  const transcript = openTranscript(file)
  const lines = createInterface({ input: transcript.input, crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      let item: Record<string, any>
      try { item = JSON.parse(line) as Record<string, any> } catch { continue }
      createdAt ??= timestampFrom(item.timestamp)
      if (agent === 'claude') {
        if (typeof item.sessionId === 'string') id = item.sessionId
        if (!cwd && typeof item.cwd === 'string') cwd = item.cwd
        if (!title && item.type === 'user' && !item.isMeta) title = promptText(item.message?.content)
      } else {
        if (item.type === 'session_meta') {
          if (typeof item.payload?.id === 'string') id = item.payload.id
          if (typeof item.payload?.cwd === 'string') cwd = item.payload.cwd
          if (item.payload?.originator === 'Codex Desktop') app = 'desktop'
          createdAt ??= timestampFrom(item.payload?.timestamp)
        }
        if (!title && item.type === 'response_item' && item.payload?.type === 'message' && item.payload?.role === 'user') {
          title = promptText(item.payload.content)
        }
      }
      if (id && cwd && title) break
    }
  } finally {
    lines.close()
    transcript.close()
  }
  return id ? { id, cwd, title: cleanTitle(title, `${agent === 'claude' ? 'Claude' : 'Codex'} session`), ...(createdAt ? { createdAt } : {}), ...(app ? { app } : {}) } : null
}

async function jsonlFiles(root: string, maxCandidates: number): Promise<Array<{ path: string; updatedAt: number }>> {
  if (!existsSync(root)) return []
  const found: Array<{ path: string; updatedAt: number }> = []
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    await Promise.all(entries.map(async (entry) => {
      const path = join(dir, entry.name)
      // Subagent transcripts carry their parent's session id; they are not sessions to resume.
      if (entry.isDirectory()) return entry.name === 'subagents' ? undefined : walk(path)
      if (!entry.isFile() || !/\.jsonl(\.zst)?$/.test(entry.name)) return
      const info = await stat(path).catch(() => null)
      if (info) found.push({ path, updatedAt: info.mtimeMs })
    }))
  }
  await walk(root)
  return found.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, maxCandidates)
}

// E2E reads made-up transcripts from a temp folder (Electron does not start with USERPROFILE changed).
const sessionHome = (): string => (process.env.TERMFLOW_E2E === '1' && process.env.TERMFLOW_E2E_AGENT_HOME) || homedir()

/** Metadata by file, reused while the file is unchanged: the phone history lists hundreds. */
const metadataCache = new Map<string, { updatedAt: number; metadata: Awaited<ReturnType<typeof jsonlMetadata>> }>()
/** Listeler en yeni dosyalardan baslar; en eski kayitlar atilarak cache sinirli tutulur. */
const METADATA_CACHE_MAX = 2000

function rememberMetadata(path: string, entry: { updatedAt: number; metadata: Awaited<ReturnType<typeof jsonlMetadata>> }): void {
  metadataCache.delete(path)
  metadataCache.set(path, entry)
  while (metadataCache.size > METADATA_CACHE_MAX) metadataCache.delete(metadataCache.keys().next().value as string)
}

/**
 * Transcript klasorleri: Claude icin her `~/.claude*` hesap klasorunun `projects`'i (junction'la
 * paylasilanlar bir kez), Codex icin `~/.codex/sessions`. Hesap degisse de dokumler buralarda kalir.
 */
async function sessionRoots(agent: 'claude' | 'codex', home: string): Promise<string[]> {
  if (agent === 'codex') return [join(home, '.codex', 'sessions')]
  const roots: string[] = []
  const seen = new Set<string>()
  for (const dir of claudeConfigDirs(home)) {
    const root = join(dir, 'projects')
    const real = await realpath(root).catch(() => null)
    if (!real || seen.has(real.toLowerCase())) continue
    seen.add(real.toLowerCase())
    roots.push(root)
  }
  return roots
}

const appDataDir = (home: string): string => home === homedir() && process.env.APPDATA
  ? process.env.APPDATA
  : join(home, process.platform === 'win32' ? 'AppData/Roaming' : '.config')

/** Claude Desktop Code sekmesinin kayitlari (hesap/org basina klasor); dosya degismedikce yeniden okunmaz. */
const desktopCache = new Map<string, { updatedAt: number; id?: string; title?: string }>()

/** Native uygulamalarin verdigi basliklar: Claude Desktop (her hesap) ve Codex Desktop thread adlari. */
export async function nativeTitles(agent: 'claude' | 'codex', home: string): Promise<Map<string, { title: string; desktop?: true }>> {
  const titles = new Map<string, { title: string; desktop?: true }>()
  if (agent === 'codex') {
    const index = await readFile(join(home, '.codex', 'session_index.jsonl'), 'utf8').catch(() => '')
    for (const line of index.split('\n')) {
      try {
        const item = JSON.parse(line) as { id?: unknown; thread_name?: unknown }
        if (typeof item.id === 'string' && typeof item.thread_name === 'string' && item.thread_name.trim()) titles.set(item.id, { title: item.thread_name })
      } catch { /* yarim satir */ }
    }
    return titles
  }
  const root = join(appDataDir(home), 'Claude', 'claude-code-sessions')
  for (const account of await readdir(root).catch(() => [])) {
    for (const org of await readdir(join(root, account)).catch(() => [])) {
      const dir = join(root, account, org)
      for (const name of await readdir(dir).catch(() => [])) {
        if (!/^local_.+\.json$/.test(name)) continue
        const path = join(dir, name)
        const info = await stat(path).catch(() => null)
        if (!info) continue
        let entry = desktopCache.get(path)
        if (entry?.updatedAt !== info.mtimeMs) {
          entry = { updatedAt: info.mtimeMs }
          try {
            const item = JSON.parse(await readFile(path, 'utf8')) as { cliSessionId?: unknown; title?: unknown }
            if (typeof item.cliSessionId === 'string') entry.id = item.cliSessionId
            if (typeof item.title === 'string') entry.title = item.title
          } catch { /* yazilirken okundu: sonraki listede */ }
          desktopCache.set(path, entry)
        }
        if (entry.id) titles.set(entry.id, { title: cleanTitle(entry.title ?? '', ''), desktop: true })
      }
    }
  }
  return titles
}

/**
 * Kok klasor -> hesap e-postasi. Bir dokum hangi hesap klasorunun altindaysa oturum
 * o hesapla baslatilmistir; Codex'in tek bir kokü ve tek hesabi var.
 */
async function accountByRoot(agent: 'claude' | 'codex', home: string, roots: readonly string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>()
  if (agent === 'codex') {
    const codex = await codexLogin(home)
    if (codex) for (const root of roots) map.set(root, codex.email)
    return map
  }
  const defaultRoot = join(home, '.claude', 'projects')
  for (const login of await detectClaudeLogins(home)) {
    map.set(login.configDir ? join(login.configDir, 'projects') : defaultRoot, login.email)
  }
  return map
}

export async function listJsonlSessions(agent: 'claude' | 'codex', limit: number, home = sessionHome()): Promise<AgentSession[]> {
  const [roots, titles] = await Promise.all([sessionRoots(agent, home), nativeTitles(agent, home)])
  const accounts = await accountByRoot(agent, home, roots)
  const files = (await Promise.all(roots.map(async (root) =>
    (await jsonlFiles(root, Math.max(limit * 3, 60))).map((file) => ({ ...file, account: accounts.get(root) })))))
    .flat().sort((a, b) => b.updatedAt - a.updatedAt)
  const sessions: AgentSession[] = []
  const byId = new Map<string, AgentSession>()
  for (const file of files) {
    const cached = metadataCache.get(file.path)
    // Bozuk/yarim dosya listeyi dusurmesin.
    const metadata = cached?.updatedAt === file.updatedAt ? cached.metadata : await jsonlMetadata(file.path, agent).catch(() => null)
    rememberMetadata(file.path, { updatedAt: file.updatedAt, metadata })
    if (!metadata) continue
    // Ayni oturum iki hesap klasorunde kopyalanmissa en yenisi (once gelen) kalir.
    const known = byId.get(metadata.id)
    if (known) {
      // Iki farkli hesabin klasorunde ayni dokum: hangisinde baslatildigi dosyadan
      // okunamaz, o yuzden yanlis hesabi gostermektense hic gosterilmez.
      if (file.account && known.account && file.account !== known.account) delete known.account
      continue
    }
    {
      sessionFiles.set(`${agent}:${metadata.id}`, file.path)
      const native = titles.get(metadata.id)
      const session: AgentSession = {
        agent,
        ...metadata,
        ...(native?.title ? { title: native.title } : {}),
        ...(native?.desktop ? { app: 'desktop' as const } : {}),
        ...(file.account ? { account: file.account } : {}),
        updatedAt: file.updatedAt
      }
      byId.set(metadata.id, session)
      sessions.push(session)
    }
    if (sessions.length >= limit) break
  }
  return sessions
}

export async function listOpenCodeSessions(limit: number): Promise<AgentSession[]> {
  try {
    // Plain name: executablePath tries .exe/.cmd/.bat, so Scoop and WinGet installs work too.
    const stdout = await runCli('opencode', ['session', 'list', '--format', 'json', '--max-count', String(limit)])
    const parsed = JSON.parse(stdout || '[]') as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((value): AgentSession[] => {
      if (!value || typeof value !== 'object') return []
      const item = value as Record<string, unknown>
      const id = typeof item.id === 'string' ? item.id : typeof item.sessionID === 'string' ? item.sessionID : ''
      if (!id) return []
      const time = typeof item.time === 'object' && item.time ? item.time as Record<string, unknown> : {}
      const updated = typeof item.updatedAt === 'number' ? item.updatedAt : typeof time.updated === 'number' ? time.updated : Date.now()
      const created = typeof item.createdAt === 'number' ? item.createdAt : typeof time.created === 'number' ? time.created : undefined
      return [{
        agent: 'opencode',
        id,
        title: cleanTitle(typeof item.title === 'string' ? item.title : '', 'OpenCode session'),
        cwd: typeof item.directory === 'string' ? item.directory : typeof item.cwd === 'string' ? item.cwd : undefined,
        ...(created !== undefined ? { createdAt: created < 10_000_000_000 ? created * 1000 : created } : {}),
        updatedAt: updated < 10_000_000_000 ? updated * 1000 : updated
      }]
    }).slice(0, limit)
  } catch {
    throw new Error('OpenCode sessions could not be read. Check the installed CLI in Profile Health.')
  }
}

interface HandoverMessage {
  role: 'User' | 'Assistant'
  text: string
}

const MAX_HANDOVER_MESSAGES = 12
const MAX_HANDOVER_MESSAGE_LENGTH = 5_000
// Handover metni PTY'ye yazılır. Hedef CLI başlatılamazsa aynı metin shell'e
// düşebileceği için cmd/PowerShell/bash komut ayraçlarını tamamen kaldırırız.
const SHELL_METACHARACTERS = /[&|;<>^`$(){}\[\]!%]/g
const FALLBACK_HANDOVER = 'Continue the existing work in this folder. Inspect the working tree and current files first, preserve completed work, then finish the remaining task.'

function handoverText(value: unknown): string {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return ''
  return value.flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const record = item as Record<string, unknown>
    const text = typeof record.text === 'string' ? record.text : typeof record.content === 'string' ? record.content : ''
    return text ? [text] : []
  }).join(' ')
}

function formatHandoverPrompt(agent: AgentKind, messages: HandoverMessage[]): string {
  const transcript = messages.slice(-MAX_HANDOVER_MESSAGES).map(({ role, text }) => {
    const safe = redactApiKeys(text.replace(INJECTED_BLOCKS, ' '))
      .replace(/[\x00-\x1f\x7f]/g, ' ')
      .replace(SHELL_METACHARACTERS, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 1200)
    return `${role}: ${safe}`
  }).filter((line) => line.length > 6).join('. ').slice(-6500)
  if (!transcript) return FALLBACK_HANDOVER
  return `Continue this task from ${agent}. Do not redo completed work. Inspect the working tree, verify the current state, and finish what remains. Previous session: ${transcript}`
}

/** Son konuşma parçalarını tek satırlık, anahtarları maskelenmiş bir devir prompt'una dönüştürür. */
export async function handoverPromptFromFile(file: string, agent: 'claude' | 'codex'): Promise<string> {
  const messages: HandoverMessage[] = []
  const remember = (message: HandoverMessage): void => {
    messages.push({ ...message, text: message.text.slice(0, MAX_HANDOVER_MESSAGE_LENGTH) })
    if (messages.length > MAX_HANDOVER_MESSAGES) messages.shift()
  }
  const transcript = openTranscript(file)
  const lines = createInterface({ input: transcript.input, crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      let item: Record<string, any>
      try { item = JSON.parse(line) as Record<string, any> } catch { continue }
      if (agent === 'claude' && (item.type === 'user' || item.type === 'assistant')) {
        const text = handoverText(item.message?.content)
        if (text) remember({ role: item.type === 'user' ? 'User' : 'Assistant', text })
      }
      if (agent === 'codex' && item.type === 'response_item' && item.payload?.type === 'message') {
        const role = item.payload.role === 'user' ? 'User' : item.payload.role === 'assistant' ? 'Assistant' : null
        const text = handoverText(item.payload.content)
        if (role && text) remember({ role, text })
      }
    }
  } finally {
    lines.close()
    transcript.close()
  }

  return formatHandoverPrompt(agent, messages)
}

export function handoverPromptFromOpenCodeExport(value: unknown): string {
  if (!value || typeof value !== 'object') return FALLBACK_HANDOVER
  const root = value as Record<string, unknown>
  if (!Array.isArray(root.messages)) return FALLBACK_HANDOVER
  const messages = root.messages.slice(-MAX_HANDOVER_MESSAGES).flatMap((value): HandoverMessage[] => {
    if (!value || typeof value !== 'object') return []
    const message = value as Record<string, unknown>
    const info = message.info && typeof message.info === 'object' ? message.info as Record<string, unknown> : {}
    const role = (info.role ?? message.role) === 'user' ? 'User' : (info.role ?? message.role) === 'assistant' ? 'Assistant' : null
    const text = handoverText(message.parts ?? message.content)
    return role && text ? [{ role, text: text.slice(0, MAX_HANDOVER_MESSAGE_LENGTH) }] : []
  })
  return formatHandoverPrompt('opencode', messages)
}

export async function buildAgentHandoverPrompt(session: AgentSessionRef): Promise<string> {
  if (session.agent === 'opencode') {
    try {
      const stdout = await runCli('opencode', ['export', session.id], 4 * 1024 * 1024)
      return handoverPromptFromOpenCodeExport(JSON.parse(stdout))
    } catch {
      throw new Error('OpenCode session export failed. Check the CLI in Profile Health before retrying.')
    }
  }
  let file = sessionFiles.get(`${session.agent}:${session.id}`)
  if (!file) {
    await listJsonlSessions(session.agent, 200)
    file = sessionFiles.get(`${session.agent}:${session.id}`)
  }
  return file
    ? handoverPromptFromFile(file, session.agent)
    : Promise.reject(new Error('Session transcript was not found. Refresh sessions and try again.'))
}

/** Phone history asks for everything; Claude Code itself keeps about 30 days. */
export const MAX_SESSIONS = MAX_AGENT_SESSIONS

export async function listAgentSessions(agents: AgentKind[] = ['claude', 'codex', 'opencode'], limit = 80): Promise<AgentSession[]> {
  const safeLimit = Math.max(1, Math.min(MAX_SESSIONS, Math.floor(limit)))
  const results = await Promise.allSettled(agents.map((agent) => agent === 'opencode'
    ? listOpenCodeSessions(safeLimit)
    : listJsonlSessions(agent, safeLimit)))
  sessionWarnings = results.flatMap((r, index) => r.status === 'rejected' ? [`${agents[index]} sessions could not be read. Check Profile Health.`] : [])
  return results.flatMap(r => r.status === 'fulfilled' ? r.value : []).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, safeLimit)
}

export interface ChatMessage { role: 'user' | 'assistant' | 'tool'; text: string; detail?: string; at?: number; queued?: true }

/** Path of a Claude transcript by session id; refreshes the index once if it is not known yet. */
export async function claudeSessionFile(id: string, home = homedir()): Promise<string | undefined> {
  const key = `claude:${id}`
  if (sessionFiles.has(key)) return sessionFiles.get(key)
  // A session that just started is not in the index yet; a full scan reads every transcript (seconds),
  // while its file is simply <config>/projects/<folder>/<id>.jsonl.
  for (const dir of claudeConfigDirs(home)) {
    const root = join(dir, 'projects')
    const folders = await readdir(root).catch(() => [] as string[])
    const hit = folders.map((f) => join(root, f, `${id}.jsonl`)).find((p) => existsSync(p))
    if (hit) { sessionFiles.set(key, hit); return hit }
  }
  await listJsonlSessions('claude', MAX_SESSIONS)
  return sessionFiles.get(`claude:${id}`)
}

/** A sub-agent or background command started in the session; `running` until its result or task notification arrives. */
export interface ChatTask { id: string; kind: 'agent' | 'shell'; title: string; running: boolean; background: boolean; at?: number }
export interface PendingQuestion { question: string; header?: string; multiSelect: boolean; options: { label: string; description?: string }[] }
export interface ChatView { messages: ChatMessage[]; busy: boolean; truncated?: boolean; total?: number; tasks?: ChatTask[]; queued?: string[]; question?: { id: string; questions: PendingQuestion[] } }

function pendingQuestions(input: unknown): PendingQuestion[] {
  const list = (input as { questions?: unknown } | undefined)?.questions
  if (!Array.isArray(list)) return []
  const str = (v: unknown): string | undefined => typeof v === 'string' && v.trim() ? v.slice(0, 2000) : undefined
  return list.flatMap((q: Record<string, unknown>) => {
    const question = str(q?.question)
    if (!question) return []
    const options = (Array.isArray(q.options) ? q.options as Record<string, unknown>[] : [])
      .flatMap((o) => { const label = str(o?.label); return label ? [{ label, ...(str(o.description) ? { description: str(o.description) } : {}) }] : [] })
    return [{ question, ...(str(q.header) ? { header: str(q.header) } : {}), multiSelect: q.multiSelect === true, options }]
  })
}

/** One-line summary of a tool call, e.g. "Bash: npm test". */
function toolLine(block: Record<string, unknown>): string {
  const input = (block.input ?? {}) as Record<string, unknown>
  // REPL carries its script in `code`; unknown tools fall back to their first text field.
  const arg = [input.description, input.command, input.file_path, input.path, input.pattern, input.url, input.query, input.prompt, input.code, ...Object.values(input)]
    .find((v) => typeof v === 'string' && v.trim()) as string | undefined
  return `${String(block.name ?? 'Tool')}${arg ? `: ${arg.replace(/\s+/g, ' ').trim().slice(0, 160)}` : ''}`
}

const DETAIL_MAX = 3000

/** Additional expandable detail (diff, script, multiline command) only when it adds beyond `toolLine`. */
function toolDetail(block: Record<string, unknown>): string | undefined {
  const name = String(block.name ?? '')
  const input = (block.input ?? {}) as Record<string, unknown>
  if (name === 'Edit' || name === 'MultiEdit') {
    if (typeof input.old_string === 'string' || typeof input.new_string === 'string') {
      const diff = [
        ...String(input.old_string ?? '').split('\n').map((l) => `- ${l}`),
        ...String(input.new_string ?? '').split('\n').map((l) => `+ ${l}`)
      ].join('\n')
      return diff.slice(0, DETAIL_MAX)
    }
    if (Array.isArray(input.edits)) {
      const chunks = (input.edits as Record<string, unknown>[]).slice(0, 5).map((e) => [
        ...String(e?.old_string ?? '').split('\n').map((l) => `- ${l}`),
        ...String(e?.new_string ?? '').split('\n').map((l) => `+ ${l}`)
      ].join('\n'))
      const joined = chunks.join('\n---\n')
      if (joined) return joined.slice(0, DETAIL_MAX)
    }
  }
  if (name === 'Write' && typeof input.content === 'string' && input.content.trim()) {
    return input.content.slice(0, DETAIL_MAX)
  }
  if (name === 'Bash' && typeof input.command === 'string') {
    const cmd = input.command.trim()
    if (cmd && (Boolean(input.description) || cmd.includes('\n') || cmd.length > 150)) {
      return input.command.slice(0, DETAIL_MAX)
    }
  }
  if (typeof input.code === 'string' && (input.code.includes('\n') || input.code.length > 150)) {
    return input.code.slice(0, DETAIL_MAX)
  }
  return undefined
}

const IDLE_AFTER_MS = 10 * 60_000

/**
 * Chat of a Claude transcript as Desktop shows it: prompts (also ones queued while the agent was busy),
 * answers and tool steps. `busy` is true while the last turn has not ended.
 */
export function chatMessagesFromJsonl(raw: string, max = 120, now = Date.now()): ChatView {
  const out: ChatMessage[] = []
  const queued = new Map<string, number>()
  let busy = false
  let lastAt: number | undefined
  const tasks = new Map<string, ChatTask>()
  // AskUserQuestion waiting for an answer: its tool_use has no tool_result yet.
  let question: ChatView['question']
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    // A finished background task is announced as <task-notification> carrying the id of the tool call that started it.
    if (line.includes('task-notification')) {
      for (const m of line.matchAll(/<tool-use-id>(toolu_[A-Za-z0-9_-]+)<\/tool-use-id>/g)) { const t = tasks.get(m[1]); if (t) t.running = false }
    }
    let row: Record<string, unknown>
    try { row = JSON.parse(line) } catch { continue }
    if (row.isSidechain) continue
    const at = timestampFrom(row.timestamp)
    if (row.type === 'queue-operation') {
      const text = typeof row.content === 'string' ? row.content.trim() : ''
      if (row.operation === 'enqueue' && text) queued.set(text, at ?? now)
      // A dequeue row carries no text: the queue is FIFO, so the oldest entry left.
      else if (text) queued.delete(text)
      else { const first = queued.keys().next(); if (!first.done) queued.delete(first.value) }
      continue
    }
    const attachment = row.attachment as { type?: string; prompt?: unknown } | undefined
    if (row.type === 'attachment' && attachment?.type === 'queued_command' && typeof attachment.prompt === 'string') {
      out.push({ role: 'user', text: attachment.prompt, at })
      continue
    }
    if (row.type === 'system' && (row.subtype === 'stop_hook_summary' || row.subtype === 'turn_duration')) { busy = false; continue }
    if ((row.type !== 'user' && row.type !== 'assistant') || row.isMeta) continue
    lastAt = at ?? lastAt
    const message = (row.message ?? {}) as { content?: unknown; stop_reason?: unknown }
    if (row.type === 'user') {
      for (const c of Array.isArray(message.content) ? message.content as Record<string, unknown>[] : []) {
        const t = c?.type === 'tool_result' && typeof c.tool_use_id === 'string' ? tasks.get(c.tool_use_id) : undefined
        // A background call answers at once ("running in background"); only a foreground sub-agent ends with its result.
        if (t && !t.background) t.running = false
        if (question && c?.type === 'tool_result' && c.tool_use_id === question.id) question = undefined
      }
      busy = true
      const text = promptText(message.content)
      if (text) out.push({ role: 'user', text, at })
      continue
    }
    busy = message.stop_reason !== 'end_turn'
    for (const c of Array.isArray(message.content) ? message.content as Record<string, unknown>[] : []) {
      if (c?.type === 'text' && typeof c.text === 'string' && c.text.trim()) out.push({ role: 'assistant', text: c.text.trim(), at })
      else if (c?.type === 'tool_use') {
        const detail = toolDetail(c)
        out.push({ role: 'tool', text: toolLine(c), at, ...(detail ? { detail } : {}) })
        if (c.name === 'AskUserQuestion' && typeof c.id === 'string') {
          const questions = pendingQuestions(c.input)
          question = questions.length ? { id: c.id, questions } : undefined
        }
        const input = (c.input ?? {}) as Record<string, unknown>
        const background = input.run_in_background === true
        const agent = c.name === 'Agent' || c.name === 'Task'
        if (typeof c.id === 'string' && (agent || background)) {
          const title = [input.description, input.subagent_type, input.command].find((v) => typeof v === 'string' && v.trim()) as string | undefined
          tasks.set(c.id, { id: c.id, kind: agent ? 'agent' : 'shell', title: (title ?? String(c.name)).replace(/\s+/g, ' ').trim().slice(0, 120), running: true, background, at })
        }
      }
    }
  }
  for (const [text, at] of queued) out.push({ role: 'user', text, at, queued: true })
  // A crashed or killed turn never writes its end; do not show it as working forever.
  if (busy && lastAt && now - lastAt > IDLE_AFTER_MS) busy = false
  // Same rule for tasks: one never announced within a day is not shown as running.
  for (const t of tasks.values()) if (t.running && t.at && now - t.at > 24 * 3600_000) t.running = false
  const view: ChatView = { messages: out.slice(-max), busy: busy || queued.size > 0 }
  if (out.length > max) { view.truncated = true; view.total = out.length }
  if (tasks.size) view.tasks = [...tasks.values()].slice(-20)
  if (question) { view.question = question; view.busy = false }
  return view
}

const fence = (text: string, lang = ''): string => {
  const ticks = '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)))
  return `${ticks}${lang}\n${text}\n${ticks}`
}
const RESULT_MAX = 6000

/**
 * Whole Claude transcript as Markdown for sharing: prompts, answers and every tool call with its full input
 * (commands, edits) and its result (cut at RESULT_MAX chars; a file read can be megabytes).
 */
export function chatMarkdownFromJsonl(raw: string, title: string): string {
  const out: string[] = [`# ${title}`, '']
  for (const line of raw.split('\n')) {
    let row: Record<string, unknown>
    try { row = JSON.parse(line) } catch { continue }
    if (row.isSidechain || row.isMeta || (row.type !== 'user' && row.type !== 'assistant')) continue
    const when = typeof row.timestamp === 'string' ? ` _${row.timestamp.slice(0, 16).replace('T', ' ')}_` : ''
    const content = (row.message as { content?: unknown } | undefined)?.content
    if (row.type === 'user') {
      const text = promptText(content)
      if (text) out.push(`## Sen${when}`, '', text, '')
      for (const c of Array.isArray(content) ? content as Record<string, unknown>[] : []) {
        if (c?.type !== 'tool_result') continue
        const body = typeof c.content === 'string' ? c.content : Array.isArray(c.content)
          ? (c.content as Record<string, unknown>[]).map((p) => typeof p?.text === 'string' ? p.text : '').join('\n') : ''
        if (!body.trim()) continue
        const cut = body.length > RESULT_MAX ? `${body.slice(0, RESULT_MAX)}\n... (${body.length - RESULT_MAX} karakter kesildi)` : body
        out.push(`<details><summary>Sonuç${c.is_error ? ' (hata)' : ''}</summary>`, '', fence(cut), '', '</details>', '')
      }
      continue
    }
    for (const c of Array.isArray(content) ? content as Record<string, unknown>[] : []) {
      if (c?.type === 'text' && typeof c.text === 'string' && c.text.trim()) out.push(`## Claude${when}`, '', c.text.trim(), '')
      else if (c?.type === 'tool_use') {
        const input = (c.input ?? {}) as Record<string, unknown>
        out.push(`### ${toolLine(c)}`, '')
        if (typeof input.command === 'string') out.push(fence(input.command, 'bash'), '')
        if (typeof input.old_string === 'string' || typeof input.new_string === 'string') {
          out.push(fence([...String(input.old_string ?? '').split('\n').map((l) => `- ${l}`), ...String(input.new_string ?? '').split('\n').map((l) => `+ ${l}`)].join('\n'), 'diff'), '')
        }
        const rest = Object.fromEntries(Object.entries(input).filter(([k]) => !['command', 'old_string', 'new_string'].includes(k)))
        if (Object.keys(rest).length) out.push(fence(JSON.stringify(rest, null, 2), 'json'), '')
      }
    }
  }
  return out.join('\n')
}
