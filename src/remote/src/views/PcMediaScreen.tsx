import { useEffect, useRef, useState } from 'react'
import type { MediaMode, MediaStatus } from '../../../shared/remoteMedia'
import { gatherIce } from '../../../shared/rtc'
import { client, errorText, useRemote } from '../store'
import { hasNative, postNative } from '../native'

export function PcMediaScreen({ mode }: { mode: MediaMode }): React.JSX.Element {
  const setScreen = useRemote((s) => s.setScreen)
  const video = useRef<HTMLVideoElement>(null)
  const peer = useRef<RTCPeerConnection | null>(null)
  const generation = useRef(0)
  const [state, setState] = useState<MediaStatus['state']>('stopped')
  const [error, setError] = useState('')
  const [needsTap, setNeedsTap] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const grace = useRef<ReturnType<typeof setTimeout> | null>(null)
  const stop = (): void => {
    generation.current++
    if (timer.current) clearTimeout(timer.current)
    if (grace.current) { clearTimeout(grace.current); grace.current = null }
    peer.current?.close(); peer.current = null
    if (video.current) { video.current.pause(); video.current.srcObject = null }
    void useRemote.getState().client?.call('media.stop').catch(() => undefined)
    if (hasNative()) postNative({ type: 'audioSession', on: false })
    setState('stopped'); setNeedsTap(false)
  }
  useEffect(() => {
    const hidden = (): void => { if (document.hidden) stop() }
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', hidden)
    return () => { stop(); document.removeEventListener('visibilitychange', hidden); window.removeEventListener('pagehide', hidden) }
  }, [])
  const start = async (): Promise<void> => {
    const current = ++generation.current
    setError(''); setState('pending'); setNeedsTap(false)
    // iOS only lets media play after a tap: start the (still empty) element inside this tap so the
    // stream that arrives later may play without a second gesture.
    void video.current?.play().catch(() => undefined)
    let answered = false
    const poll = async (): Promise<void> => {
      if (current !== generation.current) return
      try {
        const status = await client().call<MediaStatus>('media.poll')
        if (current !== generation.current) return
        setState(status.state)
        if (status.state === 'stopped' || status.state === 'error') { stop(); setError(status.error ?? 'Yayın PC’den kapatıldı veya izin süresi doldu.'); return }
        if (status.offer && !answered) {
          answered = true
          const pc = new RTCPeerConnection({ iceServers: [] })
          peer.current = pc
          pc.ontrack = (event) => {
            // Route WebRTC audio to the speaker over the mute switch (iOS AVAudioSession .playback).
            if (hasNative()) postNative({ type: 'audioSession', on: true })
            if (video.current) { video.current.srcObject = event.streams[0]; void video.current.play().catch(() => setNeedsTap(true)) }
          }
          pc.oniceconnectionstatechange = () => {
            if (current === generation.current && pc.iceConnectionState === 'failed') { stop(); setError('PC ile doğrudan bağlantı kurulamadı (ICE). Telefon ve PC aynı Tailscale ağında mı?') }
          }
          pc.onconnectionstatechange = () => {
            if (current !== generation.current) return
            // 'disconnected' is a normal blip on mobile networks and usually recovers; only 'failed' or a long outage ends it.
            if (grace.current) { clearTimeout(grace.current); grace.current = null }
            const lost = (): void => { stop(); setError('Yayın bağlantısı kesildi. Tailscale bağlantısını kontrol edin.') }
            if (pc.connectionState === 'failed') lost()
            else if (pc.connectionState === 'disconnected') grace.current = setTimeout(() => { if (current === generation.current && pc.connectionState !== 'connected') lost() }, 15_000)
          }
          await pc.setRemoteDescription(status.offer)
          await pc.setLocalDescription(await pc.createAnswer())
          await gatherIce(pc)
          if (current !== generation.current) { pc.close(); return }
          await client().call('media.answer', { sdp: pc.localDescription!.sdp })
        }
        if (current === generation.current) timer.current = setTimeout(() => void poll(), 1500)
      } catch (e) { if (current === generation.current) { stop(); setError(errorText(e)) } }
    }
    try {
      if (typeof RTCPeerConnection === 'undefined') throw new Error('Bu tarayıcıda WebRTC kullanılamıyor. Güncel iOS uygulamasını kullanın.')
      await client().call('media.start', { mode })
      if (current === generation.current) void poll()
    } catch (e) { if (current === generation.current) { setState('stopped'); setError(errorText(e)) } }
  }
  return <div className="page">
    <button className="btn" onClick={() => setScreen('home')}>Back</button>
    <h1 className="page-title">PC {mode === 'camera' ? 'camera + microphone' : 'microphone'}</h1>
    <p className="page-note">Approve once on the PC; after that this device connects without asking for 30 days (a hidden window runs on the PC). No recording. Leaving this screen stops sharing. Maximum 15 minutes.</p>
    <p role="status">{state === 'pending' ? 'Waiting for approval on PC...' : state === 'connecting' ? 'Connecting stream...' : state === 'live' ? 'Live stream' : 'Sharing stopped'}</p>
    <div className="media-stage">
      <video ref={video} autoPlay playsInline controls muted={false} style={{ width: '100%', maxHeight: '50vh' }} />
      {needsTap && <button className="btn primary media-play" onClick={() => { void video.current?.play().then(() => setNeedsTap(false)).catch(() => undefined) }}>Oynatmak için dokunun</button>}
    </div>
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="form-actions">
      <button className="btn primary" disabled={state !== 'stopped' && state !== 'error'} onClick={() => void start()}>Request sharing on PC</button>
      <button className="btn" disabled={state === 'stopped'} onClick={stop}>Stop</button>
    </div>
  </div>
}
