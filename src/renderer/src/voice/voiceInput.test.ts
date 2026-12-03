import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Terminal } from '@xterm/xterm'
import { DEFAULT_SETTINGS } from '../../../shared/types'
import { useSettingsStore } from '../store/settingsStore'
import { useVoiceStore } from '../store/voiceStore'

const stopMock = vi.fn()
vi.mock('./recorder', () => ({
  MAX_RECORDING_MS: 60_000,
  microphoneError: () => 'mic error',
  startRecording: vi.fn(async () => ({ stop: stopMock, cancel: vi.fn() }))
}))

const { toggleClickDictation } = await import('./voiceInput')

const transcribe = vi.fn()
const term = { paste: vi.fn(), input: vi.fn() }

beforeEach(() => {
  vi.stubGlobal('window', { termflow: { voice: { transcribe } } })
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS, voice: { ...DEFAULT_SETTINGS.voice, enabled: true } }, shells: [] })
  useVoiceStore.setState({ phase: 'idle', tabId: null, mode: 'hold' })
  stopMock.mockResolvedValue({ wav: new Uint8Array(4), seconds: 2, peak: 0.3 })
  transcribe.mockResolvedValue({ ok: true, text: 'npm test' })
  term.paste.mockReset()
})

afterEach(() => vi.unstubAllGlobals())

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('toggleClickDictation', () => {
  it('first click listens without a silence stop, second click pastes the text', async () => {
    toggleClickDictation('t1', term as unknown as Terminal)
    await flush()
    expect(useVoiceStore.getState()).toMatchObject({ phase: 'recording', tabId: 't1', mode: 'click' })

    toggleClickDictation('t1', term as unknown as Terminal)
    await flush()
    expect(transcribe).toHaveBeenCalledOnce()
    expect(term.paste).toHaveBeenCalledWith('npm test')
    expect(useVoiceStore.getState().phase).toBe('idle')
  })

  it('opens Voice settings instead of recording when voice input is off', () => {
    useSettingsStore.setState({ settings: DEFAULT_SETTINGS })
    toggleClickDictation('t1', term as unknown as Terminal)
    expect(useVoiceStore.getState().phase).toBe('idle')
    expect(useSettingsStore.getState().settingsSection).toBe('voice')
  })
})
