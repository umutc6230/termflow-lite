import { useCallback, useEffect, useRef, useState } from 'react'
import { MAX_AGENT_SESSIONS, type AgentSession } from '../../shared/types'

/** Keep visible history current, without clearing it or overlapping disk scans. */
export function useAgentSessions(): {
  sessions: AgentSession[]; loading: boolean; error: string; warnings: string[]; refresh: () => void
} {
  const [sessions, setSessions] = useState<AgentSession[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [warnings, setWarnings] = useState<string[]>([])
  const request = useRef<() => void>(() => {})
  const refresh = useCallback(() => request.current(), [])

  useEffect(() => {
    let disposed = false
    let pending = false
    const scan = async (): Promise<void> => {
      if (disposed || pending) return
      pending = true
      setLoading(true)
      try {
        const next = await window.termflow.agentSessions.list({ limit: MAX_AGENT_SESSIONS })
        const notices = await window.termflow.agentSessions.warnings()
        if (!disposed) {
          setSessions(next)
          setWarnings(notices)
          setError('')
        }
      } catch {
        if (!disposed) setError('Sessions could not be read. Try Refresh.')
      } finally {
        pending = false
        if (!disposed) setLoading(false)
      }
    }
    const update = (): void => { void scan() }
    const visibleUpdate = (): void => { if (!document.hidden) update() }
    request.current = update
    update()
    const timer = window.setInterval(visibleUpdate, 5_000)
    window.addEventListener('focus', visibleUpdate)
    document.addEventListener('visibilitychange', visibleUpdate)
    return () => {
      disposed = true
      request.current = () => {}
      window.clearInterval(timer)
      window.removeEventListener('focus', visibleUpdate)
      document.removeEventListener('visibilitychange', visibleUpdate)
    }
  }, [])

  return { sessions, loading, error, warnings, refresh }
}
