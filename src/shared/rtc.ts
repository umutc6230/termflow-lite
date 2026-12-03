/** No public STUN/TURN: media stays on the reachable LAN/Tailscale path. */
export function gatherIce(peer: RTCPeerConnection): Promise<void> {
  if (peer.iceGatheringState === 'complete') return Promise.resolve()
  return new Promise((resolve) => {
    const done = (): void => { clearTimeout(timer); peer.removeEventListener('icegatheringstatechange', change); resolve() }
    const change = (): void => { if (peer.iceGatheringState === 'complete') done() }
    const timer = setTimeout(done, 5000)
    peer.addEventListener('icegatheringstatechange', change)
  })
}
