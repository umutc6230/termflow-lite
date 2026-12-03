import { Loader2, Mic } from 'lucide-react'
import { useVoiceStore } from '../store/voiceStore'
import { terminalFor, toggleClickDictation } from '../voice/voiceInput'

/**
 * Dikte dugmesi: her terminalin kendi alt cubugunda (AgentWorkPanel) durur, uygulama genelinde degil.
 * Split'te uc terminal yan yanayken hangisine yazilacagi belirsiz kalmasin diye dugme sekmeye baglidir;
 * onceki iki konum (imlec satirina yapisik kayan dugme, sonra uygulama durum cubugu) bu yuzden birakildi.
 */
export function VoiceButton({ tabId }: { tabId: string }): React.JSX.Element {
  const phase = useVoiceStore((s) => (s.tabId === tabId ? s.phase : 'idle'))
  const label = phase === 'idle' ? 'Dictate into this terminal' : 'Stop dictation and insert text'
  return (
    <button
      className={`agent-work-mic agent-work-mic-${phase}`}
      type="button"
      // Odak xterm'de kalsin: tiklamadan sonra yazmaya devam edilebilsin.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        const term = terminalFor(tabId)
        if (term) toggleClickDictation(tabId, term)
      }}
      disabled={phase === 'transcribing'}
      title={label}
      aria-label={label}
      aria-pressed={phase === 'starting' || phase === 'recording'}
    >
      {phase === 'transcribing' ? <Loader2 size={12} className="voice-spin" /> : <Mic size={12} />}
    </button>
  )
}
