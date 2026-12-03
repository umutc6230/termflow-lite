import { spawn } from 'child_process'
import { existsSync, readFileSync, rmSync, statSync } from 'fs'
import { homedir } from 'os'
import { basename, dirname, join, resolve } from 'path'
import type { PhonePushSettings } from '../../shared/types'
import { sendPhonePush, type PhonePushEvent } from './phonePush'

/**
 * Phone control of Retro Sohbet (projects/retro-llm, a Tk app on this PC). On every start Retro opens a loopback
 * API on a random port and writes port + key to `data/remote.json` next to its exe; we read that file and call
 * its fixed endpoints. Retro runs phone messages through its own Send path, so the PC window shows them too.
 */
const KEY_HEADER = 'x-retro-key'
const SESSION_ID = /^[0-9a-f]{32}$/
const ITEM_ID = /^[A-Za-z0-9_-]{1,40}$/
/** Retro attaches files up to 10 MB to a chat (file_formats.MAX_INPUT). */
const MAX_RETRO_FILE = 10 * 1024 * 1024
const BOT_ACTIONS = new Set(['config', 'read', 'heartbeat', 'task', 'routine_toggle', 'routine_run', 'trigger_toggle', 'trigger_run'])

let conn: { port: number; key: string } | null = null

/** Install folder (Inno Setup default), the source checkout, or RETRO_DIR. */
export function retroDirs(env: NodeJS.ProcessEnv = process.env, home = homedir()): string[] {
  const local = env.LOCALAPPDATA || join(home, 'AppData', 'Local')
  return [env.RETRO_DIR, join(local, 'Programs', 'Retro Sohbet'), join(home, 'projects', 'retro-llm')].filter((d): d is string => Boolean(d))
}

/** remote.json files, newest first: the last started Retro wins. */
function infoFiles(): { port: number; key: string }[] {
  const found: { port: number; key: string; at: number }[] = []
  for (const dir of retroDirs()) {
    const file = join(dir, 'data', 'remote.json')
    try {
      const info = JSON.parse(readFileSync(file, 'utf8')) as { port?: unknown; key?: unknown }
      if (Number.isInteger(info.port) && typeof info.key === 'string' && info.key.length >= 20) found.push({ port: info.port as number, key: info.key, at: statSync(file).mtimeMs })
    } catch { /* not there */ }
  }
  return found.sort((a, b) => b.at - a.at)
}

async function connect(force = false): Promise<{ port: number; key: string } | null> {
  if (conn && !force) return conn
  conn = null
  for (const c of infoFiles()) {
    try {
      const res = await fetch(`http://127.0.0.1:${c.port}/api/state`, { headers: { [KEY_HEADER]: c.key }, signal: AbortSignal.timeout(1500) })
      if (res.ok) return (conn = { port: c.port, key: c.key })
    } catch { /* stale file of a closed Retro */ }
  }
  return null
}

/** JSON body, or a Buffer sent as raw bytes (Retro's `/api/upload`). */
async function api<T>(path: string, body?: unknown, retry = true): Promise<T> {
  const c = await connect()
  if (!c) throw new Error('Retro Sohbet PC’de açık değil.')
  let res: Response
  try {
    res = await fetch(`http://127.0.0.1:${c.port}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { [KEY_HEADER]: c.key, ...(body === undefined ? {} : { 'content-type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json' }) },
      ...(body === undefined ? {} : { body: Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000)
    })
  } catch (e) {
    if (retry && await connect(true)) return api(path, body, false)
    throw e
  }
  if (res.status === 403 && retry && await connect(true)) return api(path, body, false) // Retro restarted: new key
  if (!res.ok) {
    let msg = `Retro hatası (${res.status})`
    try { msg = ((await res.json()) as { hata?: string }).hata || msg } catch { /* not JSON */ }
    throw new Error(msg)
  }
  return res.json() as Promise<T>
}

function exeCandidates(): string[] {
  return [process.env.RETRO_EXE, ...retroDirs().flatMap((d) => [join(d, 'RetroSohbet.exe'), join(d, 'dist', 'final', 'RetroSohbet.exe')])].filter((p): p is string => Boolean(p))
}

async function launch(): Promise<unknown> {
  if (!await connect(true)) {
    const exe = exeCandidates().find((p) => existsSync(p))
    if (!exe) throw new Error('Retro Sohbet (RetroSohbet.exe) bulunamadı.')
    spawn(exe, [], { cwd: dirname(exe), detached: true, stdio: 'ignore', windowsHide: false }).unref()
    for (let i = 0; i < 25 && !await connect(true); i++) await new Promise((r) => setTimeout(r, 1000))
  }
  return status()
}

async function status(): Promise<{ supported: boolean; running: boolean }> {
  if (process.platform !== 'win32') return { supported: false, running: false }
  return { supported: true, running: Boolean(await connect(true)) }
}

interface Chat { title?: string; messages: { role: string; text: string }[] }

/** A Retro chat as Markdown for the phone's share sheet. */
export function retroMarkdown(chat: Chat): string {
  const names: Record<string, string> = { user: 'Sen', assistant: 'Retro', system: 'Özet' }
  return [`# ${chat.title || 'Retro sohbeti'}`, '', ...chat.messages.flatMap((m) => [`## ${names[m.role] ?? m.role}`, '', m.text, ''])].join('\n')
}

const text = (v: unknown, max: number, what = 'Mesaj'): string => {
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw new Error(`${what} boş ya da çok uzun.`)
  return v
}
const sid = (v: unknown): string => { if (typeof v !== 'string' || !SESSION_ID.test(v)) throw new Error('Geçersiz sohbet.'); return v }
const obj = (v: unknown): Record<string, unknown> => { if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Geçersiz değişiklik.'); return v as Record<string, unknown> }

/**
 * A phone file (already in TermFlow's upload folder) goes to Retro's uploads and is attached to chat `id`.
 * Only files directly in `uploadDir` are accepted; the TermFlow copy is removed either way (the phone re-uploads on retry).
 */
async function attachFile(file: unknown, id: string, uploadDir: string): Promise<void> {
  if (typeof file !== 'string') throw new Error('Geçersiz dosya.')
  const path = resolve(file)
  if (dirname(path).toLowerCase() !== resolve(uploadDir).toLowerCase()) throw new Error('Dosya telefon yüklemelerinde değil.')
  try {
    if (statSync(path).size > MAX_RETRO_FILE) throw new Error('Retro’ya en çok 10 MB dosya eklenebilir.')
    await api(`/api/upload?${new URLSearchParams({ name: basename(path), attach: '1', id })}`, readFileSync(path))
  } finally {
    rmSync(path, { force: true })
  }
}

/** Single entry point for the phone: method names are fixed, ids and values are checked here and again in Retro. */
export async function retroCall(method: string, p: Record<string, unknown>, uploadDir = ''): Promise<unknown> {
  switch (method) {
    case 'retro.status': return status()
    case 'retro.launch': return launch()
    case 'retro.state': return api('/api/state')
    case 'retro.sessions': return api('/api/sessions')
    case 'retro.chat': return api(`/api/chat?id=${sid(p.id)}`)
    case 'retro.export': return retroMarkdown(await api<Chat>(`/api/chat?id=${sid(p.id)}`))
    case 'retro.send': {
      const message = text(p.text, 6000)
      if (p.file !== undefined) {
        if (!uploadDir) throw new Error('PC uygulamasını güncelleyin.')
        await attachFile(p.file, sid(p.id), uploadDir)
      }
      return api('/api/send', { ...(p.id ? { id: sid(p.id) } : {}), text: message })
    }
    case 'retro.new': return api('/api/new', {})
    case 'retro.stop': return api('/api/stop', {})
    case 'retro.models': return api('/api/models')
    case 'retro.model': return api('/api/model', { model: text(p.model, 200, 'Model') })
    case 'retro.command': {
      if (typeof p.id !== 'string' || !ITEM_ID.test(p.id)) throw new Error('Geçersiz komut.')
      return api('/api/command', { id: p.id, run: p.run === true })
    }
    case 'retro.settings': return api('/api/settings')
    case 'retro.settingsSet': return api('/api/settings', { change: obj(p.change) })
    case 'retro.bot': return api('/api/bot')
    case 'retro.botAction': {
      if (typeof p.action !== 'string' || !BOT_ACTIONS.has(p.action)) throw new Error('Bilinmeyen bot komutu.')
      if (p.id !== undefined && (typeof p.id !== 'string' || !ITEM_ID.test(p.id))) throw new Error('Geçersiz rutin.')
      return api('/api/bot', {
        action: p.action,
        ...(p.id ? { id: p.id } : {}),
        ...(p.action === 'task' ? { text: text(p.text, 4000, 'Görev') } : {}),
        ...(p.action === 'config' ? { config: obj(p.config) } : {})
      })
    }
    case 'retro.botReply': {
      if (typeof p.run !== 'string' || !ITEM_ID.test(p.run)) throw new Error('Geçersiz bot mesajı.')
      return api('/api/bot/reply', { run: p.run, text: text(p.text, 6000) })
    }
    default: throw new Error('Bilinmeyen Retro komutu.')
  }
}

export interface BotRun { id: string; source_name?: string; ok?: boolean; read?: boolean }

/** Bot messages to announce: none on the first look (baseline), then only new unread ones, at most 3 per look. */
export function newBotRuns(seen: Set<string> | null, runs: BotRun[]): BotRun[] {
  if (!seen) return []
  return runs.filter((r) => !seen.has(r.id) && !r.read).slice(0, 3)
}

/** Only the source name leaves the PC (ntfy may be a public server); the report itself is read in the Retro tab. */
export function botPush(r: BotRun): PhonePushEvent {
  return {
    tabId: 'retro',
    kind: r.ok === false ? 'error' : 'done',
    title: `Retro Bot · ${r.source_name || 'Rapor'}`.slice(0, 80),
    body: r.ok === false ? 'Görev hata verdi. Görmek için dokun.' : 'Sana yeni bir mesaj bıraktı. Okuyup cevaplamak için dokun.'
  }
}

/** Retro Bot reaches the phone: new bot reports become ntfy pushes that open the Retro tab. */
export function watchRetroBot(getPush: () => PhonePushSettings | null, every = 30_000): () => void {
  let seen: Set<string> | null = null
  let running = false
  const tick = async (): Promise<void> => {
    const push = getPush()
    if (!push?.enabled || running || !infoFiles().length) return
    running = true
    try {
      const runs = (await api<{ runs: BotRun[] }>('/api/bot')).runs
      const fresh = newBotRuns(seen, runs)
      seen = new Set(runs.map((r) => r.id))
      for (const r of fresh) {
        const error = await sendPhonePush(push, botPush(r))
        if (error) console.warn('[retro-bot-push]', error)
      }
    } catch { /* Retro closed: try again next time */ } finally { running = false }
  }
  const timer = setInterval(() => void tick(), every)
  timer.unref?.()
  return () => clearInterval(timer)
}
