import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowUp, Bot, ChevronDown, ChevronLeft, Clock, FolderOpen, Mic, Paperclip, Plus, Search, Share, SquareTerminal, Wrench, X } from 'lucide-react'
import type { AgentSession } from '../../../shared/types'
import { uploadFile } from '../client'
import { client, errorText, useRemote } from '../store'
import { hasNative, onNative, postNative } from '../native'
import { Confirm, Sheet, timeAgo } from '../ui'
import { Markdown } from '../markdown'

interface ChatTask { id: string; kind: 'agent' | 'shell'; title: string; running: boolean; background: boolean }
interface PendingQuestion { question: string; header?: string; multiSelect: boolean; options: { label: string; description?: string }[] }
interface Pending { id: string; questions: PendingQuestion[] }
export interface ChatMessage { role: 'user' | 'assistant' | 'tool'; text: string; at?: number; queued?: boolean }

const MODELS = { opus: 'Opus', sonnet: 'Sonnet', fable: 'Fable', haiku: 'Haiku' } as const
const EFFORTS = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra', max: 'Max' } as const
type Model = keyof typeof MODELS
type Effort = keyof typeof EFFORTS
interface Options { model?: Model; effort?: Effort }

/** "Bugün", "Dün" or e.g. "9 Kasım 2026, Pazartesi" for the date view's section headers. */
export function dayLabel(at: number, now = Date.now()): string {
  const start = (t: number): number => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime() }
  const diff = Math.round((start(now) - start(at)) / 86_400_000)
  if (diff === 0) return 'Bugün'
  if (diff === 1) return 'Dün'
  return new Date(at).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric', weekday: 'long' })
}
export const timeOfDay = (at: number): string => new Date(at).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })

/** Desktop's AskUserQuestion card on the phone: the session waits until it is answered here or on the PC. */
function QuestionCard({ sessionId, pending, onDone }: { sessionId: string; pending: Pending; onDone(): void }): React.JSX.Element {
  const [picked, setPicked] = useState<string[][]>(() => pending.questions.map(() => []))
  const [other, setOther] = useState<string[]>(() => pending.questions.map(() => ''))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const toggle = (qi: number, label: string, multi: boolean): void => {
    setPicked((prev) => prev.map((l, i) => i !== qi ? l : multi ? (l.includes(label) ? l.filter((x) => x !== label) : [...l, label]) : (l[0] === label ? [] : [label])))
    if (!multi) setOther((prev) => prev.map((o, i) => i === qi ? '' : o))
  }
  const ready = pending.questions.every((_, i) => picked[i].length > 0 || other[i].trim())
  const submit = async (): Promise<void> => {
    setBusy(true); setError('')
    try {
      await client().call('claude.answer', { id: sessionId, toolId: pending.id, answers: pending.questions.map((_, i) => ({ labels: picked[i], other: other[i].trim() || undefined })) }, 75_000)
      onDone()
    } catch (e) { setError(errorText(e)) }
    finally { setBusy(false) }
  }
  return <div className="cd-question" role="group" aria-label="Claude soruyor">
    {pending.questions.map((q, qi) => <div key={qi} className="cd-q">
      {q.header && <small className="cd-q-head">{q.header}</small>}
      <p className="cd-q-text">{q.question}</p>
      <div className="cd-q-opts">{q.options.map((o) => {
        const on = picked[qi].includes(o.label)
        return <button key={o.label} className={`cd-q-opt${on ? ' on' : ''}`} aria-pressed={on} disabled={busy} onClick={() => toggle(qi, o.label, q.multiSelect)}>
          <b>{o.label}</b>{o.description && <small>{o.description}</small>}</button>
      })}</div>
      <input className="input cd-q-other" placeholder="Diğer (kendi cevabın)" aria-label="Diğer cevap" disabled={busy} value={other[qi]}
        onChange={(e) => { const v = e.target.value; setOther((prev) => prev.map((o, i) => i === qi ? v : o)); if (!q.multiSelect && v) setPicked((prev) => prev.map((l, i) => i === qi ? [] : l)) }} />
    </div>)}
    {error && <p role="alert" className="form-error">{error}</p>}
    <button className="btn primary" disabled={busy || !ready} onClick={() => void submit()}>{busy ? 'PC’ye gönderiliyor...' : 'Cevapla'}</button>
  </div>
}

/** Desktop's next-step box and similar choice buttons; read on demand because reading selects the session on the PC. */
function ChoicesCard({ sessionId, onDone }: { sessionId: string; onDone(): void }): React.JSX.Element {
  const [list, setList] = useState<string[] | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const call = async (pick?: string): Promise<void> => {
    setBusy(pick ?? '?'); setError('')
    try {
      const out = await client().call<string[] | true>('claude.choices', { id: sessionId, ...(pick ? { pick } : {}) }, 75_000)
      if (pick) { setList(null); onDone() } else setList(out === true ? [] : out)
    } catch (e) { setError(errorText(e)) }
    finally { setBusy('') }
  }
  return <div className="cd-question" role="group" aria-label="PC'deki seçenekler">
    {list === null
      ? <button className="btn" disabled={!!busy} onClick={() => void call()}>{busy ? 'PC okunuyor...' : 'PC’de bekleyen seçenekleri göster'}</button>
      : list.length === 0
        ? <p className="page-note">PC’de bekleyen seçenek yok.</p>
        : <div className="cd-q-opts">{list.map((l) => <button key={l} className="cd-q-opt" disabled={!!busy} onClick={() => void call(l)}><b>{busy === l ? 'Gönderiliyor...' : l}</b></button>)}</div>}
    {error && <p role="alert" className="form-error">{error}</p>}
  </div>
}

const baseName =(p?: string): string => (p ?? '').split(/[\\/]/).filter(Boolean).pop() || 'Diğer'

/** Polls while mounted and visible; `ms` may be a function so the cadence can follow state (e.g. faster while the agent works). */
export function usePoll(fn: () => Promise<void>, ms: number | (() => number)): void {
  const get = useRef(ms)
  get.current = ms
  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    const next = (): void => { timer = setTimeout(run, typeof get.current === 'function' ? get.current() : get.current) }
    const run = async (): Promise<void> => {
      if (!alive) return
      if (!document.hidden) { try { await fn() } catch { /* fn reports its own errors */ } }
      if (alive) next()
    }
    void run()
    return () => { alive = false; clearTimeout(timer) }
  }, [fn])
}

export function ClaudeDesktopScreen(): React.JSX.Element {
  const [selected, setSelected] = useState<AgentSession | null>(null)
  return selected ? <ChatView session={selected} onBack={() => setSelected(null)} /> : <SessionList onOpen={setSelected} />
}

function SessionList({ onOpen }: { onOpen(s: AgentSession): void }): React.JSX.Element {
  const setScreen = useRemote((s) => s.setScreen)
  const [sessions, setSessions] = useState<AgentSession[] | null>(null)
  const [running, setRunning] = useState<boolean | null>(null)
  const [supported, setSupported] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [newIn, setNewIn] = useState<string | null>(null)
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set())
  const [sortBy, setSortBy] = useState<'project' | 'date'>(() => { try { return localStorage.getItem('cd-sort') === 'date' ? 'date' : 'project' } catch { return 'project' } })
  const pickSort = (v: 'project' | 'date'): void => { setSortBy(v); try { localStorage.setItem('cd-sort', v) } catch { /* per-phone convenience only */ } }
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])
  const load = useCallback(async () => {
    try {
      const [status, all] = await Promise.all([
        client().call<{ running: boolean; supported: boolean; activeIds?: string[]; busyIds?: string[] }>('claude.status'),
        client().ipc<AgentSession[]>('agent-sessions:list', { limit: 1000 })
      ])
      if (!alive.current) return
      setRunning(status.running); setSupported(status.supported); setBusyIds(new Set(status.busyIds ?? []))
      // Only the account Desktop is signed into: other accounts' sessions are not in its sidebar and cannot take messages.
      const active = status.activeIds && new Set(status.activeIds)
      setSessions(all.filter((s) => s.agent === 'claude' && s.app === 'desktop' && (!active || active.has(s.id))).sort((a, b) => b.updatedAt - a.updatedAt))
      setError('')
    } catch (e) { if (alive.current) setError(errorText(e)) }
  }, [])
  usePoll(load, 4000)
  const launch = async (): Promise<void> => {
    setBusy(true)
    try {
      const status = await client().call<{ running: boolean }>('claude.launch')
      if (alive.current) { setRunning(status.running); setError(status.running ? '' : 'Başlatma istendi, durum birazdan yenilenir.') }
    } catch (e) { if (alive.current) setError(errorText(e)) }
    finally { if (alive.current) setBusy(false) }
  }
  const q = query.toLowerCase()
  const visible = (sessions ?? []).filter((s) => `${s.title} ${s.cwd ?? ''}`.toLowerCase().includes(q))
  const groups = new Map<string, AgentSession[]>()
  for (const s of visible) if (s.cwd) groups.set(s.cwd, [...(groups.get(s.cwd) ?? []), s])
  // A running session is always listed, even past the per-group limit, and its row is animated.
  const shownOf = (list: AgentSession[], n: number): AgentSession[] => list.filter((s, i) => i < n || busyIds.has(s.id))
  const row = (s: AgentSession, when: string, withProject: boolean): React.JSX.Element => {
    const busy = busyIds.has(s.id)
    return <button key={s.id} className={`cd-session${busy ? ' running' : ''}`} onClick={() => onOpen(s)}>
      {busy && <i className="cd-live" aria-hidden="true" />}
      <span>{s.title || s.id}{withProject && <em className="cd-session-proj">{baseName(s.cwd)}</em>}</span>
      {busy ? <small className="cd-working"><span className="cd-spinner" />Çalışıyor</small> : <small>{when}</small>}
    </button>
  }
  // Date view: one section per day (newest first), like the project groups.
  const days = new Map<string, AgentSession[]>()
  for (const s of visible) { const d = dayLabel(s.updatedAt); days.set(d, [...(days.get(d) ?? []), s]) }
  return <div className="cd">
    <header className="cd-head">
      <button className="cd-round" onClick={() => setScreen('home')} aria-label="Geri"><ChevronLeft size={22} /></button>
      <div className="cd-head-title"><b>Claude Code</b><small><span className={`dot ${running ? 'ok' : 'off'}`} />{running === null ? 'Kontrol ediliyor' : running ? 'Desktop açık' : 'Desktop kapalı'}</small></div>
      <button className="cd-round" onClick={() => setSearching((v) => !v)} aria-label="Ara" aria-pressed={searching}><Search size={20} /></button>
    </header>
    {searching && <input className="input cd-search" autoFocus aria-label="Oturum ara" placeholder="Başlık ya da klasör ara" value={query} onChange={(e) => setQuery(e.target.value)} />}
    {running === false && supported && <button className="btn primary cd-launch" disabled={busy} onClick={() => void launch()}>{busy ? 'Başlatılıyor...' : 'Claude Desktop’u başlat'}</button>}
    {error && <p role="alert" className="form-error">{error}</p>}
    <div className="cd-section-row">
      <h2 className="cd-section">{sortBy === 'project' ? 'Projeler' : 'Tarihe göre'}</h2>
      <div className="cd-sort" role="group" aria-label="Sıralama">
        <button className={sortBy === 'project' ? 'on' : ''} aria-pressed={sortBy === 'project'} onClick={() => pickSort('project')}><FolderOpen size={14} />Proje</button>
        <button className={sortBy === 'date' ? 'on' : ''} aria-pressed={sortBy === 'date'} onClick={() => pickSort('date')}><Clock size={14} />Tarih</button>
      </div>
    </div>
    {sessions === null && <p className="page-note">Yükleniyor...</p>}
    {sortBy === 'date' && [...days].map(([day, list]) => <section key={day} className="cd-project">
      <div className="cd-project-name"><Clock size={20} /><span>{day}</span></div>
      {shownOf(list, q ? 50 : 8).map((s) => row(s, timeOfDay(s.updatedAt), true))}
    </section>)}
    {sortBy === 'project' && [...groups].map(([cwd, list]) => <section key={cwd} className="cd-project">
      <div className="cd-project-name"><FolderOpen size={20} /><span>{baseName(cwd)}</span>
        <button className="cd-new" onClick={() => setNewIn(cwd)} aria-label={`${baseName(cwd)} içinde yeni oturum`}><Plus size={20} /></button></div>
      {shownOf(list, q ? 50 : 5).map((s) => row(s, timeAgo(s.updatedAt), false))}
    </section>)}
    {sessions && visible.length === 0 && <p className="page-note">Desktop oturumu bulunamadı.</p>}
    {newIn && <NewSessionSheet cwd={newIn} onClose={() => setNewIn(null)} onDone={() => { setNewIn(null); void load() }} />}
  </div>
}

/** Starts a new Desktop Code session in the project; the first message is optional. */
function NewSessionSheet({ cwd, onClose, onDone }: { cwd: string; onClose(): void; onDone(): void }): React.JSX.Element {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [needTrust, setNeedTrust] = useState(false)
  const start = async (trust = false): Promise<void> => {
    setBusy(true); setError(''); setNeedTrust(false)
    try { await client().call('claude.new', { cwd, text, trust }); onDone() }
    catch (e) {
      const msg = errorText(e)
      if (!trust && msg.includes('TRUST_REQUIRED')) setNeedTrust(true)
      else setError(msg)
      setBusy(false)
    }
  }
  return <Sheet title={`Yeni oturum · ${baseName(cwd)}`} onClose={onClose}>
    <p className="page-note">{cwd}</p>
    <textarea className="input" rows={4} placeholder="İlk mesaj (isteğe bağlı)" aria-label="İlk mesaj" value={text} onChange={(e) => setText(e.target.value)} />
    {error && <p role="alert" className="form-error">{error}</p>}
    {needTrust && <Confirm title="Klasöre güvenilsin mi?" text={`Claude Desktop PC'de "${baseName(cwd)}" klasörü için güven onayı istiyor. Onaylarsan klasördeki ayarlar ve hook'lar çalışabilir.`}
      confirmLabel="Güven ve başlat" onConfirm={() => void start(true)} onCancel={() => setNeedTrust(false)} />}
    <div className="form-actions">
      <button className="btn" onClick={onClose}>Vazgeç</button>
      <button className="btn primary" disabled={busy} onClick={() => void start()}>{busy ? 'Başlatılıyor...' : 'Desktop’ta başlat'}</button>
    </div>
    <p className="page-note">Oturum PC’deki Claude Desktop’ta açılır; ilk mesajı gönderince listede görünür.</p>
  </Sheet>
}

/** Consecutive tool steps become one group so a long run of Bash/Read lines does not bury the answers. */
export function groupTools(list: ChatMessage[]): (ChatMessage | ChatMessage[])[] {
  const out: (ChatMessage | ChatMessage[])[] = []
  for (const m of list) {
    const last = out[out.length - 1]
    if (m.role !== 'tool') out.push(m)
    else if (Array.isArray(last)) last.push(m)
    else out.push([m])
  }
  return out
}

/** One tool step is shown as is; a run shows the latest step and opens to all of them. */
/** Whole chat as a .md file: the iOS share sheet in the app, the Web Share API or a download in a browser. */
export async function shareChat(method: 'claude.export' | 'retro.export', id: string, title: string, onError: (text: string) => void): Promise<void> {
  try {
    const text = await client().call<string>(method, { id, title })
    const name = `${(title || id).replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'sohbet'}.md`
    const file = new File([text], name, { type: 'text/markdown' })
    try {
      if (navigator.canShare?.({ files: [file] })) return await navigator.share({ files: [file], title: name })
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') return
      // NotAllowedError: the tap's activation expired while the PC built the file; fall through
    }
    if (hasNative()) {
      // shortcut: apps older than the 'share' message ignore it, so the text also goes to the clipboard
      postNative({ type: 'copy', text })
      postNative({ type: 'share', name, text })
      return onError('Sohbet MD olarak panoya kopyalandı.')
    }
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: name })
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
  } catch (e) {
    if ((e as Error)?.name !== 'AbortError') onError(errorText(e))
  }
}

export function ToolSteps({ steps }: { steps: ChatMessage[] }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const line = (m: ChatMessage, k: number): React.JSX.Element => {
    const at = m.text.indexOf(': ')
    return <div key={k} className="cd-tool"><Wrench size={12} />
      <span>{at > 0 ? <><b>{m.text.slice(0, at)}</b> {m.text.slice(at + 2)}</> : <b>{m.text}</b>}</span></div>
  }
  if (steps.length === 1) return <div className="cd-tools">{line(steps[0], 0)}</div>
  return <div className="cd-tools">
    <button className="cd-tools-head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
      <Wrench size={12} /><span>{steps.length} araç adımı</span><ChevronDown size={14} className={open ? 'cd-rot' : ''} />
    </button>
    {(open ? steps : steps.slice(-1)).map(line)}
  </div>
}

function ChatView({ session, onBack }: { session: AgentSession; onBack(): void }): React.JSX.Element {
  const [messages, setMessages] = useState<ChatMessage[] | null>(null)
  const [tasks, setTasks] = useState<ChatTask[]>([])
  const [question, setQuestion] = useState<Pending | null>(null)
  const [showTasks, setShowTasks] = useState(false)
  // iPhone app dictation: tap the mic, speak, tap again; the text is added to the message box (not sent).
  const native = hasNative()
  const [dictation, setDictation] = useState<string | null>(null)
  useEffect(() => onNative((event) => {
    if (event.type !== 'dictation') return
    setDictation(event.state === 'listening' || event.state === 'partial' ? event.text : null)
    if (event.state === 'error') setError(event.text || 'Ses yazıya çevrilemedi.')
    const said = event.state === 'final' ? event.text.trim() : ''
    if (said) setText((prev) => (prev.trim() ? `${prev.trimEnd()} ${said}` : said))
  }), [])
  useEffect(() => () => { postNative({ type: 'dictate', on: false }) }, [])
  // Speech language, remembered on this phone; iOS otherwise uses the phone's own (often English) language.
  const [lang, setLang] = useState<'tr-TR' | 'en-US'>(() => { try { return localStorage.getItem('cd-lang') === 'en-US' ? 'en-US' : 'tr-TR' } catch { return 'tr-TR' } })
  const flipLang = (): void => { const next = lang === 'tr-TR' ? 'en-US' : 'tr-TR'; setLang(next); try { localStorage.setItem('cd-lang', next) } catch { /* per-phone convenience only */ } }
  const toggleMic = (): void => { postNative({ type: 'dictate', on: dictation === null, lang }); if (dictation === null) setDictation('') }
  const [busyPc, setBusyPc] = useState(false)
  // Sent from the phone but not in the transcript yet (Desktop writes it once the turn starts).
  const [pending, setPending] = useState<string[]>([])
  const [text, setText] = useState('')
  const [files, setFiles] = useState<{ name: string; path: string }[]>([])
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [options, setOptions] = useState<Options>({})
  const [picking, setPicking] = useState(false)
  const [setting, setSetting] = useState('')
  const [pickError, setPickError] = useState('')
  const end = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const stick = useRef(true)
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])
  const load = useCallback(async () => {
    try {
      const view = await client().call<{ messages: ChatMessage[]; busy: boolean; tasks?: ChatTask[]; queued?: string[]; question?: Pending }>('claude.messages', { id: session.id })
      if (!alive.current) return
      const users = new Set(view.messages.filter((m) => m.role === 'user').map((m) => m.text.trim()))
      setMessages(view.messages); setBusyPc(view.busy); setTasks(view.tasks ?? [])
      setQuestion((prev) => view.question ? (prev?.id === view.question.id ? prev : view.question) : null)
      // PC-side queue survives leaving the session; local entries cover the gap until the transcript shows them.
      setPending((prev) => [...new Set([...prev.filter((p) => !users.has(p.trim())), ...(view.queued ?? [])])])
      setError('')
    } catch (e) { if (alive.current) setError(errorText(e)) }
  }, [session.id])
  const runningTasks = tasks.filter((t) => t.running)
  usePoll(load, () => (busyPc || pending.length > 0) ? 700 : runningTasks.length ? 1500 : 2500)
  const shown = [...(messages ?? []), ...pending.map((p): ChatMessage => ({ role: 'user', text: p, queued: true }))]
  const last = shown[shown.length - 1]
  useEffect(() => { if (stick.current) end.current?.scrollIntoView({ block: 'end' }) }, [shown.length, last?.text, busyPc, question?.id])
  const attach = async (list: FileList | null): Promise<void> => {
    if (!list?.length) return
    setBusy('Dosya yükleniyor...')
    try {
      for (const f of Array.from(list)) {
        const path = await uploadFile(f)
        if (alive.current) setFiles((prev) => [...prev, { name: f.name, path }])
      }
    } catch (e) { if (alive.current) setError(errorText(e)) }
    finally { if (alive.current) setBusy(''); if (fileInput.current) fileInput.current.value = '' }
  }
  useEffect(() => {
    client().call<Options>('claude.options', { id: session.id }).then((o) => { if (alive.current) setOptions(o) }).catch(() => { /* older PC app: chip stays generic */ })
  }, [session.id])
  const choose = async (change: Options): Promise<void> => {
    setSetting('PC’de değiştiriliyor...'); setPickError('')
    try {
      const now = await client().call<Options>('claude.set', { id: session.id, ...change }, 75_000)
      if (!alive.current) return
      setOptions(now)
      const ok = (!change.model || now.model === change.model) && (!change.effort || now.effort === change.effort)
      if (ok) setPicking(false)
      else setPickError('Değişiklik doğrulanamadı; PC’deki Claude Desktop’u kontrol edin.')
    } catch (e) { if (alive.current) setPickError(errorText(e)) }
    finally { if (alive.current) setSetting('') }
  }
  const send = async (): Promise<void> => {
    const body = [text.trim(), ...files.map((f) => `Ekli dosya: ${f.path}`)].filter(Boolean).join('\n\n')
    if (!body || busy) return
    setBusy('Gönderiliyor...')
    try {
      await client().call('claude.send', { id: session.id, text: body })
      if (!alive.current) return
      setText(''); setFiles([]); setError(''); setPending((prev) => [...prev, body]); stick.current = true
    } catch (e) { if (alive.current) setError(errorText(e)) }
    finally { if (alive.current) setBusy('') }
  }
  return <div className="cd cd-chat">
    <header className="cd-head">
      <button className="cd-round" onClick={onBack} aria-label="Geri"><ArrowLeft size={20} /></button>
      <div className="cd-head-title"><b>{session.title || session.id}</b><small>Claude Desktop · {baseName(session.cwd)}</small></div>
      <button className="cd-round" onClick={() => void shareChat('claude.export', session.id, session.title, setError)} aria-label="MD olarak paylaş"><Share size={18} /></button>
    </header>
    <div className="cd-messages" onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80 }}>
      {messages === null && <p className="page-note">Yükleniyor...</p>}
      {groupTools(shown).map((m, i) => Array.isArray(m)
        ? <ToolSteps key={i} steps={m} />
        : <div key={i} className={`cd-msg ${m.role}${m.queued ? ' queued' : ''}`}>{m.role === 'assistant' ? <Markdown text={m.text} /> : m.text}{m.queued && <small className="cd-queued">Sırada</small>}</div>)}
      {question && <QuestionCard key={question.id} sessionId={session.id} pending={question} onDone={() => void load()} />}
      {!question && !busyPc && pending.length === 0 && messages !== null && <ChoicesCard key={messages.length} sessionId={session.id} onDone={() => void load()} />}
      {!question && (busyPc || pending.length > 0) && <div className="cd-typing"><span className="cd-spinner" />Claude çalışıyor...</div>}
      <div ref={end} />
    </div>
    {error && <p role="alert" className="form-error cd-error">{error}</p>}
    <div className="cd-composer">
      {tasks.length > 0 && <div className="cd-tasks">
        <button className="cd-tasks-head" onClick={() => setShowTasks((v) => !v)} aria-expanded={showTasks}>
          {runningTasks.length > 0 && <span className="cd-spinner" />}
          <span>Arka plan görevleri · {runningTasks.length ? `${runningTasks.length} çalışıyor` : 'hepsi bitti'}</span>
          <ChevronDown size={14} className={showTasks ? '' : 'cd-rot'} />
        </button>
        {showTasks && <ul className="cd-task-list">{[...tasks].reverse().map((t) => <li key={t.id} className={t.running ? 'running' : 'done'}>
          {t.kind === 'agent' ? <Bot size={14} /> : <SquareTerminal size={14} />}
          <span className="cd-task-title">{t.title}</span>
          <small>{t.kind === 'agent' ? 'Alt ajan' : 'Komut'}{t.background ? ' · arka plan' : ''} · {t.running ? 'çalışıyor' : 'bitti'}</small>
        </li>)}</ul>}
      </div>}
      {dictation !== null && <div className="cd-dictation"><span className="cd-rec" />{dictation || 'Dinliyorum... bitirince mikrofona tekrar dokun'}</div>}
      {files.length > 0 && <div className="cd-files">{files.map((f) => <span key={f.path} className="cd-file"><Paperclip size={13} />{f.name}
        <button aria-label={`${f.name} kaldır`} onClick={() => setFiles((prev) => prev.filter((x) => x.path !== f.path))}><X size={13} /></button></span>)}</div>}
      <div className="cd-input">
        {/* A label opens the iOS picker natively; click() on a hidden input is unreliable in WKWebView. */}
        <label className={`cd-plus${busy ? ' disabled' : ''}`} aria-label="Dosya ekle">
          <Plus size={22} />
          <input ref={fileInput} className="cd-file-input" type="file" multiple disabled={!!busy} onChange={(e) => void attach(e.target.files)} />
        </label>
        <textarea rows={1} placeholder={busy || 'Claude’a yaz'} aria-label="Mesaj" value={text} onChange={(e) => setText(e.target.value)} />
        {native && <button className={`cd-mic${dictation !== null ? ' on' : ''}`} onClick={toggleMic} disabled={!!busy} aria-pressed={dictation !== null} aria-label={dictation !== null ? 'Dinlemeyi bitir' : 'Sesle yaz'}><Mic size={20} /></button>}
        <button className="cd-send" onClick={() => void send()} disabled={!!busy || (!text.trim() && !files.length)} aria-label="Gönder"><ArrowUp size={20} /></button>
      </div>
      <div className="cd-chips">
      {native && <button className="cd-model cd-lang" onClick={flipLang} disabled={dictation !== null} aria-label={`Konuşma dili: ${lang === 'tr-TR' ? 'Türkçe' : 'İngilizce'}`}><Mic size={12} />{lang === 'tr-TR' ? 'TR' : 'EN'}</button>}
      <button className="cd-model" onClick={() => setPicking(true)} aria-label="Model ve effort">
        {options.model ? MODELS[options.model] : 'Model'} · {options.effort ? EFFORTS[options.effort] : 'Effort'}<ChevronDown size={14} />
      </button>
      </div>
      {picking && <Sheet title="Model ve effort" onClose={() => setPicking(false)}>
        <p className="cd-pick-label">Model</p>
        <div className="cd-pick">{(Object.keys(MODELS) as Model[]).map((m) =>
          <button key={m} className={options.model === m ? 'on' : ''} aria-pressed={options.model === m} disabled={!!setting} onClick={() => void choose({ model: m })}>{MODELS[m]}</button>)}</div>
        <p className="cd-pick-label">Effort</p>
        <div className="cd-pick">{(Object.keys(EFFORTS) as Effort[]).map((e) =>
          <button key={e} className={options.effort === e ? 'on' : ''} aria-pressed={options.effort === e} disabled={!!setting} onClick={() => void choose({ effort: e })}>{EFFORTS[e]}</button>)}</div>
        {setting && <p className="page-note">{setting}</p>}
        {pickError && <p role="alert" className="form-error">{pickError}</p>}
        <p className="page-note">Seçim PC’deki Claude Desktop’ta bu oturumun model menüsünden yapılır; sonraki mesajdan itibaren geçerli olur.</p>
      </Sheet>}
    </div>
  </div>
}
