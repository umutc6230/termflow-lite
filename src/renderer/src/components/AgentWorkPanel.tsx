import { useEffect, useState } from 'react'
import { Brain, CircleDollarSign, Clock3, Folder, ShieldCheck, Sparkles, UserRound } from 'lucide-react'
import { effortLevelsFor, mergeProfiles, providerFromProfileId } from '../../../shared/profiles'
import { accountForProfile } from '../../../shared/claudeAccounts'
import { useAccountStore } from '../store/accountStore'
import { IdeMenu, MenuItem, anchorOf, type MenuAnchor } from '../shells/ide/IdeMenu'
import { useToastStore } from '../store/toastStore'
import { useSettingsStore } from '../store/settingsStore'
import { useTerminalStore } from '../store/terminalStore'
import { useAgentEventStore } from '../store/agentEventStore'
import { MediaChips } from './MediaCards'
import { VoiceButton } from './VoiceButton'

const activityLabels = {
  running: 'Running',
  waiting: 'Waiting for input',
  unread: 'New output',
  completed: 'Completed',
  error: 'Error'
} as const

function formatDuration(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
    : `${minutes}:${String(seconds).padStart(2, '0')}`
}

interface Props {
  tabId: string
  onChangeCwd: (cwd: string) => Promise<boolean>
}

export function AgentWorkPanel({ tabId, onChangeCwd }: Props): React.JSX.Element | null {
  const tab = useTerminalStore((state) => state.tabs.find((item) => item.id === tabId))
  const settings = useSettingsStore((state) => state.settings)
  const [now, setNow] = useState(Date.now())
  const [savingCwd, setSavingCwd] = useState(false)
  const [effortAnchor, setEffortAnchor] = useState<MenuAnchor | null>(null)
  const profile = tab ? mergeProfiles(settings.profiles).find((item) => item.id === tab.profileId) : undefined
  const provider = tab ? providerFromProfileId(settings, tab.profileId) : undefined
  // Saglayici (API anahtarli) profillerde abonelik hesabi yoktur: yalniz CLI ajanlarinda gosterilir.
  const account = useAccountStore((state) => (provider ? undefined : accountForProfile(state.logins, profile)))
  const isAgent = !!provider || !!profile?.startupCommand
  const latestEvent = useAgentEventStore((state) => {
    for (let index = state.events.length - 1; index >= 0; index -= 1) {
      if (state.events[index].tabId === tabId) return state.events[index]
    }
    return undefined
  })

  useEffect(() => {
    if (!tab?.running) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [tab?.running])

  if (!tab) return null
  const permissionMode = tab.permissionMode ?? settings.defaultAgentPermissionMode
  const name = provider?.name || profile?.name || tab.title
  const cwd = tab.cwd || tab.launchCwd || 'Default directory'
  // Profil adi zaten e-postayi tasiyorsa ayri hesap rozeti ayni adresi ikinci kez
  // yazardi; o durumda rozet gizlenir (ornek: "Claude Code (umut@ornek.com)").
  const showAccount = !!account && !name.toLowerCase().includes(account.email.toLowerCase())

  // Effort bir baslatma argumanidir: calisan oturumu degistirmez, bu ajanin
  // (ve varsa modelinin) yeni sekmeleri bu seviyeyle acilir.
  const effortLevels = effortLevelsFor(provider ? provider.command : profile?.startupCommand || profile?.command)
  const effort = provider?.effort ?? profile?.effort
  const chooseEffort = async (level: string): Promise<void> => {
    setEffortAnchor(null)
    const next = level === effort ? undefined : level
    if (provider) {
      await useSettingsStore.getState().update({
        providerProfiles: settings.providerProfiles.map((item) => (item.id === provider.id ? { ...item, effort: next } : item))
      })
    } else if (profile) {
      const exists = settings.profiles.some((item) => item.id === profile.id)
      await useSettingsStore.getState().update({
        profiles: exists
          ? settings.profiles.map((item) => (item.id === profile.id ? { ...item, effort: next } : item))
          : [...settings.profiles, { ...profile, effort: next }]
      })
    } else return
    useToastStore.getState().show(next ? `New ${name} tabs start at ${next} effort.` : `New ${name} tabs use the CLI default effort.`)
  }

  const selectCwd = async (): Promise<void> => {
    if (savingCwd) return
    const nextCwd = await window.termflow.dialog.openDir()
    if (!nextCwd) return
    setSavingCwd(true)
    try {
      await onChangeCwd(nextCwd)
    } finally {
      setSavingCwd(false)
    }
  }

  return (
    <section className="agent-work-panel" aria-label={isAgent ? 'Agent work session' : 'Terminal work session'}>
      <span className="agent-work-primary"><strong>{name}</strong></span>
      {isAgent && tab.model && <span className="agent-work-model" title="Active model"><Sparkles size={12} />{tab.model}</span>}
      {isAgent && account && showAccount && (
        <span className="agent-work-account" title={`Signed in as ${account.email}${account.billing ? ` (${account.billing})` : ''}`}>
          <UserRound size={12} />{account.email}
        </span>
      )}
      {isAgent && effortLevels.length > 0 && (
        <button
          type="button"
          className="agent-work-effort"
          title={`Thinking effort for new ${name} tabs${effort ? `: ${effort}` : ' (CLI default)'}`}
          aria-haspopup="menu"
          onClick={(event) => setEffortAnchor(effortAnchor ? null : anchorOf(event.currentTarget))}
        >
          <Brain size={12} />{effort ?? 'effort'}
        </button>
      )}
      {effortAnchor && (
        <IdeMenu anchor={effortAnchor} up label="Thinking effort" onClose={() => setEffortAnchor(null)} width={260}>
          {effortLevels.map((level) => (
            <MenuItem key={level} checked={level === effort} onSelect={() => void chooseEffort(level)}>{level}</MenuItem>
          ))}
          <p className="ide-awake-hint">Effort is a launch argument: the running session keeps its level, new tabs of this agent start at the selected one.</p>
        </IdeMenu>
      )}
      <span className={`agent-work-state status-process agent-work-${tab.activity}`}>{activityLabels[tab.activity]}</span>
      {isAgent && tab.agentCost && (
        <span
          className="agent-work-clock agent-work-cost"
          title={`Estimated session cost (Claude's own estimate, API prices; a subscription is not billed per call)${tab.agentCost.contextPct !== undefined ? `\nContext window ${Math.round(tab.agentCost.contextPct)}% used` : ''}`}
        >
          <CircleDollarSign size={12} />${tab.agentCost.usd.toFixed(2)}
          {tab.agentCost.contextPct !== undefined && <span className={tab.agentCost.contextPct >= 80 ? 'agent-work-cost-high' : ''}> · {Math.round(tab.agentCost.contextPct)}% ctx</span>}
        </span>
      )}
      <span className="agent-work-clock" title="Session duration"><Clock3 size={12} />{formatDuration(now - tab.startedAt)}</span>
      {isAgent && <span className={`agent-work-perm${permissionMode === 'full' ? ' agent-work-full' : ''}`} title="Permission mode"><ShieldCheck size={12} />{permissionMode === 'safe' ? 'Safe' : permissionMode === 'workspace' ? 'Workspace' : permissionMode === 'edits' ? 'Edits' : 'Full access'}</span>}
      {isAgent && latestEvent && <span className={`agent-work-event agent-work-event-${latestEvent.kind}`} title={latestEvent.detail}>{latestEvent.title}</span>}
      <VoiceButton tabId={tabId} />
      <MediaChips tabId={tabId} />
      <button className="agent-work-cwd" type="button" title={`${cwd} - click to select a folder`} disabled={savingCwd} onClick={() => { void selectCwd() }}><Folder size={12} /><span>{cwd}</span></button>
    </section>
  )
}
