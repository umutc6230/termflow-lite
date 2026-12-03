import type { Terminal } from '@xterm/xterm'
import { agentCliForProfile, mergeProfiles, providerFromProfileId } from '../../../shared/profiles'
import { useSettingsStore } from '../store/settingsStore'
import { useTerminalStore } from '../store/terminalStore'
import { useToastStore } from '../store/toastStore'
import { useVoiceStore, type VoiceMode } from '../store/voiceStore'
import { MUTED_LEVEL, nothingHeardMessage, silenceDetector, splitSendWord } from './handsFree'
import { HoldToTalk } from './holdToTalk'
import { MAX_RECORDING_MS, microphoneError, startRecording, type Recording } from './recorder'

/** Shorter or quieter recordings are treated as "nothing said" and never uploaded. */
const MIN_SECONDS = 0.35
const MIN_PEAK = 0.008

/** Where the text goes, so the model writes a command or a prompt. */
function contextFor(tabId: string): { kind: 'agent' | 'shell'; name: string } {
  const settings = useSettingsStore.getState().settings
  const tab = useTerminalStore.getState().tabs.find((t) => t.id === tabId)
  if (!tab) return { kind: 'shell', name: 'terminal' }
  const profile = mergeProfiles(settings.profiles).find((p) => p.id === tab.profileId)
  const provider = providerFromProfileId(settings, tab.profileId)
  // Every agent CLI counts, not only the three with hooks: at a Gemini or Qwen
  // prompt the text is a request in words, never a shell command.
  const agent = agentCliForProfile(settings, tab.profileId)
  if (agent) return { kind: 'agent', name: provider?.name ?? profile?.name ?? agent }
  const shell = useSettingsStore.getState().shells.find((s) => s.id === tab.profileId)
  return { kind: 'shell', name: profile?.name ?? shell?.name ?? tab.title }
}

const toast = (text: string, tone: 'info' | 'error' = 'info'): void => useToastStore.getState().show(text, tone)

/** One dictation at a time, across all terminals. */
let session: { tabId: string; mode: VoiceMode; hold: HoldToTalk | null; recording: Recording | null; stopRequested: boolean; cancelled: boolean; limit: ReturnType<typeof setTimeout> | null } | null = null

function finishSession(): void {
  if (session?.limit) clearTimeout(session.limit)
  session = null
}

async function begin(tabId: string, hold: HoldToTalk | null, term: Terminal, mode: VoiceMode): Promise<void> {
  if (session) cancel()
  const current = { tabId, mode, hold, recording: null as Recording | null, stopRequested: false, cancelled: false, limit: null as ReturnType<typeof setTimeout> | null }
  session = current
  useVoiceStore.getState().set({ phase: 'starting', tabId, startedAt: Date.now(), level: 0, mode })
  // Hands-free: nobody releases a key, so silence ends the recording. A mic click waits for the second click.
  const silent = mode === 'handsFree' ? silenceDetector(useSettingsStore.getState().settings.voice.silenceMs, Date.now()) : null
  let loudest = 0
  const onLevel = (level: number): void => {
    useVoiceStore.getState().set({ level })
    loudest = Math.max(loudest, level)
    const verdict = silent?.(level, Date.now())
    if (!verdict || session !== current) return
    hold?.stopFromOutside()
    if (verdict === 'stop') void stop(term)
    else {
      cancel()
      toast(nothingHeardMessage(loudest, true), loudest < MUTED_LEVEL ? 'error' : 'info')
    }
  }
  try {
    current.recording = await startRecording(onLevel)
  } catch (error) {
    finishSession()
    hold?.stopFromOutside()
    useVoiceStore.getState().set({ phase: 'idle', level: 0 })
    toast(microphoneError(error), 'error')
    return
  }
  if (current.cancelled) {
    current.recording.cancel()
    return
  }
  useVoiceStore.getState().set({ phase: 'recording', startedAt: Date.now() })
  current.limit = setTimeout(() => {
    hold?.stopFromOutside()
    void stop(term)
    toast('Recording stopped after 60 seconds.')
  }, MAX_RECORDING_MS)
  if (current.stopRequested) void stop(term)
}

async function stop(term: Terminal): Promise<void> {
  const current = session
  if (!current) return
  if (!current.recording) {
    current.stopRequested = true // the microphone is still opening
    return
  }
  finishSession()
  const result = await current.recording.stop()
  if (!result || result.seconds < MIN_SECONDS || result.peak < MIN_PEAK) {
    useVoiceStore.getState().set({ phase: 'idle', level: 0 })
    const loudest = result?.peak ?? 0
    toast(nothingHeardMessage(loudest, current.mode !== 'hold'), loudest < MUTED_LEVEL ? 'error' : 'info')
    return
  }
  useVoiceStore.getState().set({ phase: 'transcribing', level: 0 })
  try {
    const context = contextFor(current.tabId)
    const answer = await window.termflow.voice.transcribe(result.wav, context)
    if (!answer.ok) toast(answer.error ?? 'The recording could not be transcribed.', 'error')
    else if (!answer.text) toast('No speech was recognized.')
    else {
      // Spoken "send" presses Enter, only in agent tabs: at a shell it would run a command unseen.
      const { text, send } = context.kind === 'agent' && useSettingsStore.getState().settings.voice.sendWord
        ? splitSendWord(answer.text)
        : { text: answer.text, send: false }
      // paste() follows bracketed paste, so a multi-line prompt stays one block; Enter is left to the user.
      if (text) term.paste(text)
      // A short gap so the agent has taken the paste before Enter arrives.
      if (send) setTimeout(() => term.input('\r', true), 80)
    }
  } catch {
    toast('The recording could not be transcribed.', 'error')
  } finally {
    useVoiceStore.getState().set({ phase: 'idle', level: 0 })
  }
}

function cancel(): void {
  const current = session
  if (!current) return
  current.cancelled = true
  current.recording?.cancel()
  finishSession()
  useVoiceStore.getState().set({ phase: 'idle', level: 0 })
}

/** Hold-to-talk for one terminal; feed it key events from xterm's key handler. */
export function createVoiceInput(tabId: string, term: Terminal): HoldToTalk {
  const hold: HoldToTalk = new HoldToTalk({
    holdMs: () => useSettingsStore.getState().settings.voice.holdMs,
    enabled: () => useSettingsStore.getState().settings.voice.enabled && useVoiceStore.getState().phase !== 'transcribing',
    onTap: () => term.input(' ', true),
    onStart: (locked) => void begin(tabId, hold, term, locked ? 'handsFree' : 'hold'),
    onStop: () => void stop(term),
    onCancel: () => {
      cancel()
      toast('Dictation cancelled.')
    },
    setTimer: (callback, ms) => setTimeout(callback, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>)
  })
  return hold
}

/**
 * Canli xterm ornekleri, sekme kimligine gore. Mikrofon dugmesi durum cubugunda durdugu icin
 * (terminalin uzerinde kayan dugme yerine) metnin nereye yazilacagini buradan bulur.
 * TerminalView acilista kaydeder, kapanista siler.
 */
const terminals = new Map<string, Terminal>()

export function registerTerminal(tabId: string, term: Terminal): () => void {
  terminals.set(tabId, term)
  return () => { if (terminals.get(tabId) === term) terminals.delete(tabId) }
}

export function terminalFor(tabId: string): Terminal | undefined {
  return terminals.get(tabId)
}

/**
 * Mic button in the status bar: first click listens, second click
 * transcribes and inserts at the cursor. Clicking while starting stops as soon as the mic opens.
 */
export function toggleClickDictation(tabId: string, term: Terminal): void {
  if (session?.tabId === tabId) {
    void stop(term)
    return
  }
  if (useVoiceStore.getState().phase === 'transcribing') return
  if (!useSettingsStore.getState().settings.voice.enabled) {
    toast('Turn on Voice Input to dictate with the microphone.')
    useSettingsStore.getState().openSettings('voice')
    return
  }
  void begin(tabId, null, term, 'click')
}
