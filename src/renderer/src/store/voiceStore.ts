import { create } from 'zustand'

export type VoicePhase = 'idle' | 'starting' | 'recording' | 'transcribing'
/** hold: Space held; handsFree: Ctrl+Shift+Space, silence ends it; click: mic button, a second click ends it. */
export type VoiceMode = 'hold' | 'handsFree' | 'click'

interface VoiceState {
  /** Read aloud (separate from dictation): synthesizing the first piece, then playing. */
  speaking: 'idle' | 'preparing' | 'playing'
  phase: VoicePhase
  /** Tab the text will go to. */
  tabId: string | null
  startedAt: number
  /** Microphone loudness 0..1 for the meter. */
  level: number
  mode: VoiceMode
  set(patch: Partial<Omit<VoiceState, 'set'>>): void
}

/** What the dictation indicator shows; driven by voice/voiceInput.ts. */
export const useVoiceStore = create<VoiceState>()((set) => ({
  speaking: 'idle',
  phase: 'idle',
  tabId: null,
  startedAt: 0,
  level: 0,
  mode: 'hold',
  set: (patch) => set(patch)
}))
