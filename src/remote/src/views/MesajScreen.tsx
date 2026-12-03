import { useEffect, useRef, useState } from 'react'
import { mesajApi } from '../client'

interface Mesaj { id: number; kimden: 'telefon' | 'pc'; metin: string; acil: boolean; ses: string | null; alarm: boolean; saat: string; goruldu: string | null }

/** PC Mesaj: messages to the PC; drawn with the shared classes so every phone skin applies. */
export function MesajScreen(): React.JSX.Element {
  const [list, setList] = useState<Mesaj[]>([])
  const [text, setText] = useState('')
  const [acil, setAcil] = useState(false)
  const [ses, setSes] = useState('')
  const [error, setError] = useState('')
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let alive = true
    const poll = async (): Promise<void> => {
      try {
        // whole list each time: "goruldu" changes on old messages too
        const r = await mesajApi<{ mesajlar: Mesaj[] }>(0)
        if (alive) { setList(r.mesajlar.slice(-100)); setError('') }
      } catch (e) { if (alive) setError(e instanceof Error ? e.message : String(e)) }
    }
    void poll()
    const t = setInterval(() => void poll(), 2500)
    return () => { alive = false; clearInterval(t) }
  }, [])
  useEffect(() => { box.current?.scrollTo(0, box.current.scrollHeight) }, [list.length])

  const send = async (metin = text, alarm = false): Promise<void> => {
    if (!metin.trim()) return
    try {
      const m = await mesajApi<Mesaj>(null, { metin, acil, ses: ses || null, alarm })
      setList((l) => [...l, m]); setText(''); setError('')
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }
  const last = [...list].reverse().find((m) => m.kimden === 'telefon')

  return (
    <div className="page mesaj">
      <h1 className="page-title">PC Mesaj</h1>
      <div ref={box} className="mesaj-list">
        {list.length === 0 && <p className="page-note">Henüz mesaj yok.</p>}
        {list.map((m) => (
          <div key={m.id} className={`mesaj-item ${m.kimden}${m.acil || m.alarm ? ' acil' : ''}`}>
            <div className="mesaj-meta">{m.kimden === 'pc' ? 'PC' : 'Ben'} · {m.saat.slice(11, 16)}{m.alarm ? ' · 🔔' : ''}{m.ses ? ' · 🔊' : ''}</div>
            <div className="mesaj-text">{m.metin}</div>
          </div>
        ))}
      </div>
      <div className="chips">
        {['Beni ara', 'Yemeğe gel', 'Bilgisayarı kapat'].map((h) => <button key={h} className="chip" onClick={() => void send(h)}>{h}</button>)}
      </div>
      <div className="mesaj-compose">
        <textarea className="input" value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={2000} placeholder="Mesajın..." />
        <button className="btn primary" onClick={() => void send()}>Gönder</button>
      </div>
      <label className="mesaj-option"><input type="checkbox" checked={acil} onChange={(e) => setAcil(e.target.checked)} /> Acil (PC'de en önde, sesli, kapatılamaz)</label>
      <div className="mesaj-option">
        Sesli oku:
        <select className="select" value={ses} onChange={(e) => setSes(e.target.value)}>
          <option value="">Sessiz</option><option value="kadin">Kadın sesi</option><option value="erkek">Erkek sesi</option>
        </select>
      </div>
      <button className="btn danger wide" onClick={() => void send(text.trim() || 'Uyarı! Telefona bak.', true)}>🔔 Uyarı sesi çal</button>
      {error ? <p className="form-error" role="alert">{error}</p> : <p className="page-note">{last ? (last.goruldu ? `Son mesaj ${last.goruldu.slice(11, 16)} görüldü.` : 'Son mesaj gönderildi, henüz görülmedi.') : 'Hazır.'}</p>}
    </div>
  )
}
