import { gatherIce } from '../../shared/rtc'
import type { MediaMode } from '../../shared/remoteMedia'

declare global {
  interface Window {
    remoteMediaHost: {
      init(): Promise<{ mode: MediaMode; device: string; preapproved: boolean }>
      approve(): Promise<boolean>; stop(): Promise<void>; offer(sdp: string): Promise<void>
      live(): Promise<void>; error(message: string): Promise<void>; onAnswer(listener: (sdp: string) => void): void
    }
  }
}

const api = window.remoteMediaHost
const status = document.querySelector<HTMLParagraphElement>('#status')!
const button = document.querySelector<HTMLButtonElement>('#approve')!
let peer: RTCPeerConnection | null = null
let stream: MediaStream | null = null
let grace: ReturnType<typeof setTimeout> | undefined
const stop = (): void => { stream?.getTracks().forEach((t) => t.stop()); peer?.close() }
window.addEventListener('beforeunload', stop)
document.querySelector<HTMLButtonElement>('#stop')!.onclick = () => { stop(); void api.stop() }
api.onAnswer((sdp) => { void peer?.setRemoteDescription({ type: 'answer', sdp }).catch((e) => api.error(String(e))) })
void api.init().then(({ mode, device, preapproved }) => {
  document.querySelector('#request')!.textContent = `${device}: ${mode === 'camera' ? 'view the PC camera and hear its microphone' : 'listen to the PC microphone'} requested.`
  const go = async (needApprove: boolean): Promise<void> => {
    button.disabled = true
    try {
      if (needApprove && !await api.approve()) throw new Error('İzin isteği sona erdi.')
      stream = await navigator.mediaDevices.getUserMedia({ video: mode === 'camera' ? { width: { ideal: 640 }, height: { ideal: 480 } } : false, audio: true })
      document.querySelector<HTMLVideoElement>('#preview')!.srcObject = stream
      status.textContent = 'SHARING ON - Connecting. You can stop at any time.'
      peer = new RTCPeerConnection({ iceServers: [] })
      for (const track of stream.getTracks()) { peer.addTrack(track, stream); track.onended = () => { stop(); void api.stop() } }
      peer.onconnectionstatechange = () => {
        if (peer?.connectionState === 'connected') { status.textContent = 'LIVE SHARING ON - The phone is receiving this stream.'; void api.live() }
        clearTimeout(grace)
        if (peer?.connectionState === 'failed') { stop(); void api.stop() }
        // Mobile networks blip: give 'disconnected' time to recover before ending.
        else if (peer?.connectionState === 'disconnected') grace = setTimeout(() => { if (peer?.connectionState !== 'connected') { stop(); void api.stop() } }, 15_000)
      }
      await peer.setLocalDescription(await peer.createOffer())
      await gatherIce(peer)
      await api.offer(peer.localDescription!.sdp)
    } catch (error) { stop(); void api.error(error instanceof Error ? error.message : 'Kamera/mikrofon açılamadı.') }
  }
  button.onclick = () => void go(true)
  // A trusted device needs no click: start capture right away (the window is shown as the indicator).
  if (preapproved) void go(false)
})
