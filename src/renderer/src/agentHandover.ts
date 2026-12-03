import type { AgentProfileOption } from '../../shared/profiles'
import type { AgentKind, AgentPermissionMode, AgentSession, AgentSessionRef, AppSettings, TerminalTab } from '../../shared/types'
import { useTerminalStore } from './store/terminalStore'
import { useHandoverStore } from './store/handoverStore'

const SESSION_MATCH_WINDOW_MS = 60_000

// Lives in shared so the phone client offers the same agents; re-exported for existing imports.
export { agentProfileOptions, type AgentProfileOption } from '../../shared/profiles'

function sameCwd(left: string | undefined, right: string | undefined): boolean {
  if (!left || !right) return !left && !right
  return left.replace(/[\\/]+$/, '').toLowerCase() === right.replace(/[\\/]+$/, '').toLowerCase()
}

/** Aktif tabın oluşturduğu native session'ı zaman, cwd ve sahip profil bilgisiyle bulur. */
export function findSessionForTab(tab: TerminalTab, agent: AgentKind, sessions: AgentSession[]): AgentSessionRef | undefined {
  if (tab.resumeSession?.agent === agent) return tab.resumeSession
  const cwd = tab.cwd || tab.launchCwd
  return sessions
    .filter((session) => session.agent === agent && sameCwd(session.cwd, cwd))
    .filter((session) => Math.abs((session.createdAt ?? session.updatedAt) - tab.startedAt) <= SESSION_MATCH_WINDOW_MS)
    .sort((left, right) => {
      const leftOwner = left.profileId === tab.profileId ? 0 : 1
      const rightOwner = right.profileId === tab.profileId ? 0 : 1
      if (leftOwner !== rightOwner) return leftOwner - rightOwner
      return Math.abs((left.createdAt ?? left.updatedAt) - tab.startedAt) - Math.abs((right.createdAt ?? right.updatedAt) - tab.startedAt)
    })[0]
}

export async function continueAgentSession(
  session: AgentSessionRef,
  target: AgentProfileOption,
  cwd: string | undefined,
  permissionMode?: AgentPermissionMode
): Promise<string> {
  const store = useTerminalStore.getState()
  if (session.agent === target.agent) return store.resumeAgentSession(target.id, session, cwd, permissionMode)
  const prompt = await window.termflow.agentSessions.handover(session)
  const approved = await useHandoverStore.getState().review({ source: `${session.agent} / ${session.id}`, target: target.name, cwd, prompt })
  if (approved === null) return ''
  const id = store.addTab(target.id, true, cwd, approved, permissionMode)
  useHandoverStore.getState().track(id)
  return id
}

/**
 * İzin seviyesi ajanın başlatma argümanıdır; çalışan oturum yerinde değiştirilemez.
 * Aynı oturum aynı profille, yeni izin seviyesiyle yeni sekmede sürdürülür.
 * Sürdürülecek transcript yoksa 'no-session' döner (çağıran varsayılanı değiştirir).
 */
export async function switchActivePermissionMode(
  tab: TerminalTab,
  agent: AgentKind,
  mode: AgentPermissionMode
): Promise<'resumed' | 'no-session'> {
  const sessions = await window.termflow.agentSessions.list({ agents: [agent], limit: 100 })
  const source = findSessionForTab(tab, agent, sessions)
  if (!source) return 'no-session'
  await continueAgentSession(source, { id: tab.profileId, name: tab.title, agent }, tab.cwd || tab.launchCwd, mode)
  return 'resumed'
}

/** Aynı işi seçilen profil/provider ile yeni sekmede sürdürür; kaynak sekme geri dönüş için korunur. */
export async function switchActiveAgentProfile(tab: TerminalTab, target: AgentProfileOption, sourceAgent: AgentKind): Promise<void> {
  const sessions = await window.termflow.agentSessions.list({ agents: [sourceAgent], limit: 100 })
  const source = findSessionForTab(tab, sourceAgent, sessions)
  const cwd = tab.cwd || tab.launchCwd
  if (source) await continueAgentSession(source, target, cwd, tab.permissionMode)
  else {
    const prompt = 'Continue the existing work in this folder. Inspect the working tree and current files first, preserve completed work, then finish the remaining task.'
    const approved = await useHandoverStore.getState().review({ source: `${sourceAgent}: no matching transcript found`, target: target.name, cwd, prompt })
    if (approved !== null) {
      const id = useTerminalStore.getState().addTab(target.id, true, cwd, approved, tab.permissionMode)
      useHandoverStore.getState().track(id)
    }
  }
}
