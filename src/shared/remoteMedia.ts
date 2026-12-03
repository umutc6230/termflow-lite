export type MediaMode = 'camera' | 'microphone'
export interface MediaStatus {
  state: 'pending' | 'connecting' | 'live' | 'stopped' | 'error'
  mode?: MediaMode
  offer?: { type: 'offer'; sdp: string }
  error?: string
}
