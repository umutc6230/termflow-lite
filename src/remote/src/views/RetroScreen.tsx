import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowUp, Bot, Check, ChevronDown, ChevronLeft, Mic, MessageSquare, Paperclip, Play, Plus, RefreshCw, Search, Settings2, Share, Square, TerminalSquare, X } from 'lucide-react'
import { uploadFile } from '../client'
import { client, errorText, useRemote } from '../store'
import { hasNative, onNative, postNative } from '../native'
import { Group, NumberField, Row, Sheet, TextField, Toggle } from '../ui'
import { Markdown } from '../markdown'
import { dayLabel, shareChat, timeOfDay, usePoll } from './ClaudeDesktopScreen'

/** Retro Sohbet on the PC (projects/retro-llm), through its loopback API: chats, Retro Bot, command approvals, settings. */
interface Session { id: string; title: string; open: boolean; active: boolean; busy: boolean; updated: string }
interface Command { id: string; shell: string; command: string }
interface State { busy: boolean; status: string; model: string; active: string; commands: Command[]; bot: { enabled: boolean; unread: number } }
interface Message { role: 'user' | 'assistant' | 'system'; text: string }
interface Chat { id: string; title: string; messages: Message[]; busy: boolean; status: string; model: string }
interface BotConfig { enabled: boolean; notify_on_complete: boolean; heartbeat_enabled: boolean; heartbeat_minutes: number; heartbeat_quiet_start: string; heartbeat_quiet_end: string }
interface Run { id: string; timestamp: string; source_name: string; output: string; ok: boolean; error: string; read: boolean }
interface BotView { config: BotConfig; unread: number; runs: Run[]; routines: { id: string; name: string; schedule: string; enabled: boolean; last_run: string }[]; triggers: { id: string; name: string; kind: string; enabled: boolean; last_fired: string }[] }
interface Settings { model: string; use_tools: boolean; auto_skills: boolean; hooks_enabled: boolean; permission_mode: string; permission_modes: { id: string; label: string }[] }
type View = { kind: 'list' } | { kind: 'chat'; id: string; title: string } | { kind: 'bot' } | { kind: 'settings' }

/** Retro attaches one file per message, up to 10 MB (file_formats.MAX_INPUT). */
const MAX_FILE = 10 * 1024 * 1024
const shortModel = (m: string): string => m.split('/').pop()?.split(':')[0] ?? m
const when = (iso: string): string => { const t = Date.parse(iso); return Number.isNaN(t) ? '' : `${dayLabel(t)} ${timeOfDay(t)}` }

export function RetroScreen({ startInBot = false }: { startInBot?: boolean }): React.JSX.Element {
  const [view, setView] = useState<View>(startInBot ? { kind: 'bot' } : { kind: 'list' })
  const back = (): void => setView({ kind: 'list' })
  const openChat = (id: string, title: string): void => setView({ kind: 'chat', id, title })
  if (view.kind === 'chat') return <ChatView key={view.id} id={view.id} title={view.title} onBack={back} />
  if (view.kind === 'bot') return <BotScreen onBack={back} onChat={openChat} />
  if (view.kind === 'settings') return <SettingsScreen onBack={back} />
  return <SessionList onOpen={openChat} onBot={() => setView({ kind: 'bot' })} onSettings={() => setView({ kind: 'settings' })} />
}

/** Commands the model suggested in Retro; the PC asks before running them, the phone can answer too. */
function Commands({ list, onDone }: { list: Command[]; onDone(): void }): React.JSX.Element | null {
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  if (!list.length) return null
  const answer = async (id: string, run: boolean): Promise<void> => {
    setBusy(id); setError('')
    try { await client().call('retro.command', { id, run }); onDone() } catch (e) { setError(errorText(e)) } finally { setBusy('') }
  }
  return <div className="cd-question" role="group" aria-label="Komut onayı">
    {list.map((c) => <div key={c.id} className="cd-q">
      <small className="cd-q-head"><TerminalSquare size={13} /> {c.shell} komutu onay bekliyor</small>
      <pre className="cd-q-text mono">{c.command}</pre>
      <div className="cd-q-opts">
        <button className="cd-q-opt" disabled={!!busy} onClick={() => void answer(c.id, true)}><b>{busy === c.id ? 'Gönderiliyor...' : 'Çalıştır'}</b></button>
        <button className="cd-q-opt" disabled={!!busy} onClick={() => void answer(c.id, false)}><b>Vazgeç</b></button>
      </div>
    </div>)}
    {error && <p role="alert" className="form-error">{error}</p>}
  </div>
}

function SessionList({ onOpen, onBot, onSettings }: { onOpen(id: string, title: string): void; onBot(): void; onSettings(): void }): React.JSX.Element {
  const setScreen = useRemote((s) => s.setScreen)
  const [sessions, setSessions] = useState<Session[] | null>(null)
  const [state, setState] = useState<State | null>(null)
  const [running, setRunning] = useState<boolean | null>(null)
  const [supported, setSupported] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [creating, setCreating] = useState(false)
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])
  const load = useCallback(async () => {
    try {
      const status = await client().call<{ running: boolean; supported: boolean }>('retro.status')
      if (!alive.current) return
      setRunning(status.running); setSupported(status.supported)
      if (status.running) {
        const [list, now] = await Promise.all([client().call<Session[]>('retro.sessions'), client().call<State>('retro.state')])
        if (alive.current) { setSessions(list); setState(now) }
      } else { setSessions([]); setState(null) }
      setError('')
    } catch (e) { if (alive.current) setError(errorText(e)) }
  }, [])
  usePoll(load, 4000)
  const launch = async (): Promise<void> => {
    setBusy(true)
    try {
      const status = await client().call<{ running: boolean }>('retro.launch', {}, 40_000)
      if (alive.current) { setRunning(status.running); setError(status.running ? '' : 'Başlatma istendi, durum birazdan yenilenir.'); void load() }
    } catch (e) { if (alive.current) setError(errorText(e)) } finally { if (alive.current) setBusy(false) }
  }
  const q = query.toLowerCase()
  const visible = (sessions ?? []).filter((s) => s.title.toLowerCase().includes(q))
  const groups = new Map<string, Session[]>()
  for (const s of visible) { const k = s.open ? 'PC’de açık sekmeler' : dayLabel(Date.parse(s.updated) || 0); groups.set(k, [...(groups.get(k) ?? []), s]) }
  const unread = state?.bot.unread ?? 0
  return <div className="cd">
    <header className="cd-head">
      <button className="cd-round" onClick={() => setScreen('home')} aria-label="Geri"><ChevronLeft size={22} /></button>
      <div className="cd-head-title"><b>Retro</b><small><span className={`dot ${running ? 'ok' : 'off'}`} />{running === null ? 'Kontrol ediliyor' : running ? state?.busy ? state.status || 'Yanıt yazıyor' : 'PC’de açık' : 'PC’de kapalı'}</small></div>
      <button className="cd-round" onClick={() => setSearching((v) => !v)} aria-label="Ara" aria-pressed={searching}><Search size={20} /></button>
      {running && <button className="cd-round" style={{ position: 'relative' }} onClick={onBot} aria-label={`Retro Bot${unread ? `, ${unread} yeni mesaj` : ''}`}><Bot size={20} />{unread > 0 && <span className="home-badge">{unread}</span>}</button>}
      {running && <button className="cd-round" onClick={onSettings} aria-label="Retro ayarları"><Settings2 size={20} /></button>}
    </header>
    {searching && <input className="input cd-search" autoFocus aria-label="Sohbet ara" placeholder="Başlık ara" value={query} onChange={(e) => setQuery(e.target.value)} />}
    {running === false && supported && <button className="btn primary cd-launch" disabled={busy} onClick={() => void launch()}>{busy ? 'Başlatılıyor...' : 'Retro Sohbet’i başlat'}</button>}
    {error && <p role="alert" className="form-error">{error}</p>}
    {state && <Commands list={state.commands} onDone={() => void load()} />}
    <div className="cd-section-row">
      <h2 className="cd-section">Sohbetler</h2>
      {running && <button className="cd-new" onClick={() => setCreating(true)} aria-label="Yeni sohbet"><Plus size={20} /></button>}
    </div>
    {sessions === null && <p className="page-note">Yükleniyor...</p>}
    {[...groups].map(([name, list]) => <section key={name} className="cd-project">
      <div className="cd-project-name"><MessageSquare size={20} /><span>{name}</span></div>
      {list.filter((s, i) => s.open || i < (q ? 50 : 10)).map((s) => <button key={s.id} className={`cd-session${s.busy ? ' running' : ''}`} onClick={() => onOpen(s.id, s.title)}>
        {s.busy && <i className="cd-live" aria-hidden="true" />}
        <span>{s.title}{s.active && <em className="cd-session-proj">PC’de seçili</em>}</span>
        {s.busy ? <small className="cd-working"><span className="cd-spinner" />Yazıyor</small> : <small>{s.updated ? timeOfDay(Date.parse(s.updated)) : ''}</small>}
      </button>)}
    </section>)}
    {sessions && running && visible.length === 0 && <p className="page-note">Sohbet bulunamadı.</p>}
    {creating && <NewSheet onClose={() => setCreating(false)} onDone={(id) => { setCreating(false); onOpen(id, 'Yeni sohbet') }} />}
  </div>
}

function NewSheet({ onClose, onDone }: { onClose(): void; onDone(id: string): void }): React.JSX.Element {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const start = async (): Promise<void> => {
    setBusy(true); setError('')
    try {
      const o = text.trim() ? await client().call<{ id: string }>('retro.send', { text }) : await client().call<{ id: string }>('retro.new')
      onDone(o.id)
    } catch (e) { setError(errorText(e)); setBusy(false) }
  }
  return <Sheet title="Yeni Retro sohbeti" onClose={onClose}>
    <textarea className="input" rows={4} placeholder="İlk mesaj (isteğe bağlı)" aria-label="İlk mesaj" value={text} onChange={(e) => setText(e.target.value)} />
    {error && <p role="alert" className="form-error">{error}</p>}
    <div className="form-actions">
      <button className="btn" onClick={onClose}>Vazgeç</button>
      <button className="btn primary" disabled={busy} onClick={() => void start()}>{busy ? 'Başlatılıyor...' : 'Başlat'}</button>
    </div>
  </Sheet>
}

function ChatView({ id, title, onBack }: { id: string; title: string; onBack(): void }): React.JSX.Element {
  const [chat, setChat] = useState<Chat | null>(null)
  const [commands, setCommands] = useState<Command[]>([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [picking, setPicking] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const native = hasNative()
  const [dictation, setDictation] = useState<string | null>(null)
  const end = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])
  useEffect(() => onNative((event) => {
    if (event.type !== 'dictation') return
    setDictation(event.state === 'listening' || event.state === 'partial' ? event.text : null)
    if (event.state === 'error') setError(event.text || 'Ses yazıya çevrilemedi.')
    const said = event.state === 'final' ? event.text.trim() : ''
    if (said) setText((prev) => (prev.trim() ? `${prev.trimEnd()} ${said}` : said))
  }), [])
  useEffect(() => () => { postNative({ type: 'dictate', on: false }) }, [])
  const toggleMic = (): void => { postNative({ type: 'dictate', on: dictation === null, lang: 'tr-TR' }); if (dictation === null) setDictation('') }
  const load = useCallback(async () => {
    try {
      const [c, s] = await Promise.all([client().call<Chat>('retro.chat', { id }), client().call<State>('retro.state')])
      if (!alive.current) return
      setChat(c); setCommands(s.commands); setError('')
    } catch (e) { if (alive.current) setError(errorText(e)) }
  }, [id])
  usePoll(load, () => (chat?.busy ? 700 : 2500))
  const last = chat?.messages[chat.messages.length - 1]
  useEffect(() => { if (stick.current) end.current?.scrollIntoView({ block: 'end' }) }, [chat?.messages.length, last?.text, chat?.busy])

  const pick = (list: FileList | null): void => {
    const f = list?.[0]
    if (fileInput.current) fileInput.current.value = ''
    if (!f) return
    if (f.size > MAX_FILE) { setError('Retro’ya en çok 10 MB dosya eklenebilir.'); return }
    setFile(f); setError('')
  }
  const send = async (): Promise<void> => {
    if ((!text.trim() && !file) || busy) return
    const message = text.trim() || `Ekteki dosyaya bak: ${file?.name}`
    try {
      // Uploaded at send time: the PC copy is handed to Retro and removed, so a retry uploads again.
      let path: string | undefined
      if (file) { setBusy('Dosya yükleniyor...'); path = await uploadFile(file) }
      setBusy('Gönderiliyor...')
      await client().call('retro.send', { id, text: message, ...(path ? { file: path } : {}) }, 60_000)
      if (!alive.current) return
      setText(''); setFile(null); stick.current = true; void load()
    } catch (e) { if (alive.current) setError(errorText(e)) } finally { if (alive.current) setBusy('') }
  }
  const stop = async (): Promise<void> => { try { await client().call('retro.stop'); void load() } catch (e) { setError(errorText(e)) } }
  return <div className="cd cd-chat">
    <header className="cd-head">
      <button className="cd-round" onClick={onBack} aria-label="Geri"><ArrowLeft size={20} /></button>
      <div className="cd-head-title"><b>{chat?.title || title}</b><small>Retro{chat?.model ? ` · ${shortModel(chat.model)}` : ''}</small></div>
      <button className="cd-round" onClick={() => void shareChat('retro.export', id, chat?.title || title, setError)} aria-label="MD olarak paylaş"><Share size={18} /></button>
    </header>
    <div className="cd-messages" onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80 }}>
      {chat === null && <p className="page-note">Yükleniyor...</p>}
      {chat && chat.messages.length === 0 && <p className="page-note"><MessageSquare size={14} /> Henüz mesaj yok.</p>}
      {chat?.messages.map((m, i) => <div key={i} className={`cd-msg ${m.role === 'system' ? 'tool' : m.role}`}>{m.role === 'user' ? m.text : <Markdown text={m.text} />}</div>)}
      <Commands list={commands} onDone={() => void load()} />
      {chat?.busy && <div className="cd-typing"><span className="cd-spinner" />{chat.status || 'Retro yanıtlıyor...'}
        <button className="cd-model" onClick={() => void stop()} aria-label="Durdur"><Square size={12} />Durdur</button></div>}
      <div ref={end} />
    </div>
    {error && <p role="alert" className="form-error cd-error">{error}</p>}
    <div className="cd-composer">
      {dictation !== null && <div className="cd-dictation"><span className="cd-rec" />{dictation || 'Dinliyorum... bitirince mikrofona tekrar dokun'}</div>}
      {file && <div className="cd-files"><span className="cd-file"><Paperclip size={13} />{file.name}
        <button aria-label={`${file.name} kaldır`} disabled={!!busy} onClick={() => setFile(null)}><X size={13} /></button></span></div>}
      <div className="cd-input">
        {/* A label opens the iOS picker natively; click() on a hidden input is unreliable in WKWebView. */}
        <label className={`cd-plus${busy ? ' disabled' : ''}`} aria-label="Dosya ekle">
          <Plus size={22} />
          <input ref={fileInput} className="cd-file-input" type="file" disabled={!!busy} onChange={(e) => pick(e.target.files)} />
        </label>
        <textarea rows={1} placeholder={busy || 'Retro’ya yaz (/komutlar da çalışır)'} aria-label="Mesaj" value={text} onChange={(e) => setText(e.target.value)} />
        {native && <button className={`cd-mic${dictation !== null ? ' on' : ''}`} onClick={toggleMic} disabled={!!busy} aria-pressed={dictation !== null} aria-label={dictation !== null ? 'Dinlemeyi bitir' : 'Sesle yaz'}><Mic size={20} /></button>}
        <button className="cd-send" onClick={() => void send()} disabled={!!busy || (!text.trim() && !file) || chat?.busy} aria-label="Gönder"><ArrowUp size={20} /></button>
      </div>
      <div className="cd-chips">
        <button className="cd-model" onClick={() => setPicking(true)} aria-label="Model seç">{chat?.model ? shortModel(chat.model) : 'Model'}<ChevronDown size={14} /></button>
      </div>
      {picking && <ModelSheet onClose={() => { setPicking(false); void load() }} />}
    </div>
  </div>
}

function ModelSheet({ onClose }: { onClose(): void }): React.JSX.Element {
  const [list, setList] = useState<{ model: string; models: string[] } | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { client().call<{ model: string; models: string[] }>('retro.models', {}, 15_000).then(setList, (e) => setError(errorText(e))) }, [])
  const choose = async (model: string): Promise<void> => {
    setBusy(true); setError('')
    try { await client().call('retro.model', { model }, 20_000); onClose() } catch (e) { setError(errorText(e)); setBusy(false) }
  }
  return <Sheet title="Model" onClose={onClose}>
    {!list && !error && <p className="page-note">Kurulu Ollama modelleri yükleniyor...</p>}
    <div className="cd-pick">{list?.models.map((m) => <button key={m} className={list.model === m ? 'on' : ''} aria-pressed={list.model === m} disabled={busy} onClick={() => void choose(m)}>{shortModel(m)}</button>)}</div>
    {error && <p role="alert" className="form-error">{error}</p>}
    <p className="page-note">Seçim PC’deki açık sekmeye uygulanır, sonraki mesajdan itibaren geçerli olur.</p>
  </Sheet>
}

/** Retro Bot: its messages (inbox) with a reply that continues as a chat, routines, triggers and a one-off task. */
function BotScreen({ onBack, onChat }: { onBack(): void; onChat(id: string, title: string): void }): React.JSX.Element {
  const [bot, setBot] = useState<BotView | null>(null)
  const [error, setError] = useState('')
  const [working, setWorking] = useState('')
  const [task, setTask] = useState('')
  const [replyTo, setReplyTo] = useState<Run | null>(null)
  const [reply, setReply] = useState('')
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])
  const load = useCallback(async () => {
    try { const b = await client().call<BotView>('retro.bot'); if (alive.current) { setBot(b); setError('') } } catch (e) { if (alive.current) setError(errorText(e)) }
  }, [])
  usePoll(load, 4000)
  const act = async (label: string, params: Record<string, unknown>): Promise<boolean> => {
    setWorking(label); setError('')
    try { await client().call('retro.botAction', params, 30_000); await load(); return true } catch (e) { if (alive.current) setError(errorText(e)); return false } finally { if (alive.current) setWorking('') }
  }
  const sendReply = async (): Promise<void> => {
    if (!replyTo || !reply.trim()) return
    setWorking('reply'); setError('')
    try {
      const o = await client().call<{ id: string }>('retro.botReply', { run: replyTo.id, text: reply }, 30_000)
      onChat(o.id, `Bot: ${replyTo.source_name}`)
    } catch (e) { if (alive.current) { setError(errorText(e)); setWorking('') } }
  }
  return <div className="cd">
    <header className="cd-head">
      <button className="cd-round" onClick={onBack} aria-label="Geri"><ArrowLeft size={20} /></button>
      <div className="cd-head-title"><b>Retro Bot</b><small>{bot ? `${bot.config.enabled ? 'Aktif' : 'Duraklatıldı'} · ${bot.unread} yeni` : 'Yükleniyor'}</small></div>
      <button className="cd-round" onClick={() => void load()} aria-label="Yenile"><RefreshCw size={18} /></button>
    </header>
    {error && <p role="alert" className="form-error">{error}</p>}
    {bot && <>
      <Group>
        <Row label="Bot çalışsın" hint="Rutinler, tetikleyiciler ve nabız kontrolü"><Toggle label="Bot çalışsın" checked={bot.config.enabled} onChange={(v) => void act('on', { action: 'config', config: { enabled: v } })} /></Row>
        <Row label="Şimdi nabız kontrolü" hint="HEARTBEAT.md maddelerine bakar; önemli bir şey varsa mesaj bırakır.">
          <button className="btn" disabled={!!working} onClick={() => void act('hb', { action: 'heartbeat' })}>{working === 'hb' ? '...' : 'Çalıştır'}</button>
        </Row>
      </Group>
      <div className="cd-or-key">
        <input className="input" placeholder="Bota arka planda iş ver" aria-label="Arka plan görevi" value={task} onChange={(e) => setTask(e.target.value)} />
        <button className="btn" disabled={!!working || !task.trim()} onClick={() => void act('task', { action: 'task', text: task }).then((ok) => { if (ok) setTask('') })}><Play size={16} /></button>
      </div>
      <div className="cd-section-row">
        <h2 className="cd-section">Gelen kutusu</h2>
        {bot.unread > 0 && <button className="btn" disabled={!!working} onClick={() => void act('read', { action: 'read' })}><Check size={16} /> Okundu</button>}
      </div>
      {bot.runs.length === 0 && <p className="page-note">Bot henüz mesaj bırakmadı.</p>}
      {bot.runs.map((r) => <div key={r.id} className="cd-question">
        <div className="cd-q">
          <small className="cd-q-head">{r.read ? '' : '● '}{r.source_name} · {when(r.timestamp)}{r.ok ? '' : ' · hata'}</small>
          <div className="cd-msg assistant"><Markdown text={r.output || r.error || 'Boş rapor.'} /></div>
          {replyTo?.id === r.id
            ? <>
              <textarea className="input" rows={3} autoFocus placeholder="Bota cevap yaz; konuşma Retro’da yeni sekmede sürer" aria-label="Bota cevap" value={reply} onChange={(e) => setReply(e.target.value)} />
              <div className="form-actions">
                <button className="btn" onClick={() => { setReplyTo(null); setReply('') }}>Vazgeç</button>
                <button className="btn primary" disabled={!!working || !reply.trim()} onClick={() => void sendReply()}>{working === 'reply' ? 'Gönderiliyor...' : 'Gönder'}</button>
              </div>
            </>
            : <button className="btn" onClick={() => { setReplyTo(r); setReply('') }}>Cevapla</button>}
        </div>
      </div>)}
      <Group title="Rutinler">
        {bot.routines.length === 0 && <p className="page-note">Rutin yok; PC’de Bot penceresinden ya da sohbette /cron ile eklenir.</p>}
        {bot.routines.map((t) => <Row key={t.id} label={t.name} hint={`${t.schedule}${t.last_run ? ` · son: ${when(t.last_run)}` : ''}`}>
          <button className="btn" disabled={!!working} onClick={() => void act(t.id, { action: 'routine_run', id: t.id })} aria-label={`${t.name} şimdi çalıştır`}><Play size={14} /></button>
          <Toggle label={t.name} checked={t.enabled} onChange={() => void act(t.id, { action: 'routine_toggle', id: t.id })} />
        </Row>)}
      </Group>
      <Group title="Tetikleyiciler">
        {bot.triggers.length === 0 && <p className="page-note">Tetikleyici yok.</p>}
        {bot.triggers.map((t) => <Row key={t.id} label={t.name} hint={`${t.kind}${t.last_fired ? ` · son: ${when(t.last_fired)}` : ''}`}>
          <button className="btn" disabled={!!working} onClick={() => void act(t.id, { action: 'trigger_run', id: t.id })} aria-label={`${t.name} şimdi kontrol et`}><Play size={14} /></button>
          <Toggle label={t.name} checked={t.enabled} onChange={() => void act(t.id, { action: 'trigger_toggle', id: t.id })} />
        </Row>)}
      </Group>
    </>}
  </div>
}

function SettingsScreen({ onBack }: { onBack(): void }): React.JSX.Element {
  const [s, setS] = useState<Settings | null>(null)
  const [bot, setBot] = useState<BotConfig | null>(null)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])
  const load = useCallback(async () => {
    try {
      const [a, b] = await Promise.all([client().call<Settings>('retro.settings'), client().call<BotView>('retro.bot')])
      if (alive.current) { setS(a); setBot(b.config); setError('') }
    } catch (e) { if (alive.current) setError(errorText(e)) }
  }, [])
  useEffect(() => { void load() }, [load])
  const flash = (): void => { setNote('Kaydedildi'); setTimeout(() => { if (alive.current) setNote('') }, 1500) }
  const save = async (change: Partial<Settings>): Promise<void> => {
    try { const v = await client().call<Settings>('retro.settingsSet', { change }, 30_000); if (alive.current) { setS(v); setError(''); flash() } } catch (e) { if (alive.current) setError(errorText(e)) }
  }
  const saveBot = async (config: Partial<BotConfig>): Promise<void> => {
    try { await client().call('retro.botAction', { action: 'config', config }, 30_000); await load(); flash() } catch (e) { if (alive.current) setError(errorText(e)) }
  }
  return <div className="cd">
    <header className="cd-head">
      <button className="cd-round" onClick={onBack} aria-label="Geri"><ArrowLeft size={20} /></button>
      <div className="cd-head-title"><b>Retro ayarları</b><small>PC{note ? ` · ${note}` : ''}</small></div>
      <button className="cd-round" onClick={() => void load()} aria-label="Yenile"><RefreshCw size={18} /></button>
    </header>
    {error && <p role="alert" className="form-error">{error}</p>}
    {!s && !error && <p className="page-note">Yükleniyor...</p>}
    {s && <Group title="Sohbet">
      <Row label="Araçlar" hint="Dosya, terminal, web araçları"><Toggle label="Araçlar" checked={s.use_tools} onChange={(v) => void save({ use_tools: v })} /></Row>
      <Row label="Otomatik beceri" hint="İsteğe uyan SKILL.md seçilir"><Toggle label="Otomatik beceri" checked={s.auto_skills} onChange={(v) => void save({ auto_skills: v })} /></Row>
      <Row label="Hook’lar" hint=".claude/settings.json hook’ları çalışır"><Toggle label="Hook’lar" checked={s.hooks_enabled} onChange={(v) => void save({ hooks_enabled: v })} /></Row>
      <p className="cd-pick-label">İzin modu</p>
      <div className="cd-pick">{s.permission_modes.map((m) => <button key={m.id} className={s.permission_mode === m.id ? 'on' : ''} aria-pressed={s.permission_mode === m.id} onClick={() => void save({ permission_mode: m.id })}>{m.label}</button>)}</div>
      <p className="page-note">Model, sohbet ekranındaki model düğmesinden seçilir. Şu an: {shortModel(s.model)}</p>
    </Group>}
    {bot && <Group title="Retro Bot">
      <Row label="PC bildirimi" hint="Görev bitince sistem tepsisinde bildirim (telefona bildirim TermFlow ntfy ayarından gelir)"><Toggle label="PC bildirimi" checked={bot.notify_on_complete} onChange={(v) => void saveBot({ notify_on_complete: v })} /></Row>
      <Row label="Nabız kontrolü"><Toggle label="Nabız kontrolü" checked={bot.heartbeat_enabled} onChange={(v) => void saveBot({ heartbeat_enabled: v })} /></Row>
      <Row label="Nabız aralığı (dk)"><NumberField label="Nabız aralığı" value={bot.heartbeat_minutes} min={5} max={1440} onCommit={(v) => void saveBot({ heartbeat_minutes: v })} /></Row>
      <Row label="Sessiz saat başlangıcı" hint="SS:DD, boş = yok"><TextField label="Sessiz saat başlangıcı" placeholder="23:00" value={bot.heartbeat_quiet_start} onCommit={(v) => void saveBot({ heartbeat_quiet_start: v.trim() })} /></Row>
      <Row label="Sessiz saat bitişi" hint="SS:DD, boş = yok"><TextField label="Sessiz saat bitişi" placeholder="08:00" value={bot.heartbeat_quiet_end} onCommit={(v) => void saveBot({ heartbeat_quiet_end: v.trim() })} /></Row>
    </Group>}
  </div>
}
