import { create } from 'zustand'
import { nanoid } from 'nanoid'
import type { SearchAddon } from '@xterm/addon-search'
import type { AgentPermissionMode, AgentSessionRef, PersistedSession, TabActivity, TabAttention, TabWorktree, TerminalTab } from '../../../shared/types'
import { hookActivity, type AgentHookEvent } from '../../../shared/agentHooks'
import { mergeProfiles, providerFromProfileId, sshFromProfileId } from '../../../shared/profiles'
import { resolveDefaultProfileId, useSettingsStore } from './settingsStore'
import { useSavedCommandStore } from './savedCommandStore'
import { buildTiledPane, closePane, isValidPaneTree, movePane, paneTerminalIds, replacePaneTerminal, setPaneRatio, splitPane, type PaneDropEdge, type PaneNode } from '../paneUtils'

/**
 * Global per-tab stream listeners. App registers exactly ONE preload onData /
 * onExit listener and dispatches to these maps; TerminalView (re)registers its
 * handlers when it mounts. Kept outside the store so the data hot path never
 * triggers a re-render.
 */
export const dataHandlers = new Map<string, (data: string) => void>()
export const exitHandlers = new Map<string, (exitCode: number, durationMs: number) => void>()
/** Per-tab "Restart" action of the mounted TerminalView (used by Remote Access). */
export const restartHandlers = new Map<string, () => void>()
/**
 * Per-tab xterm paste of the mounted TerminalView (no Enter; review "Send to agent").
 * Returns false when the program has not enabled bracketed paste and the text is multi-line.
 */
export const pasteHandlers = new Map<string, (text: string) => boolean>()

/**
 * Per-tab SearchAddon instances (registered by TerminalView on mount, same
 * lifecycle as dataHandlers). The search bar UI (TerminalSearch) looks its
 * addon up here instead of threading refs through props.
 */
export const searchAddons = new Map<string, SearchAddon>()

function tabTitleFor(profileId: string): string {
  const st = useSettingsStore.getState()
  const profile = mergeProfiles(st.settings.profiles).find((p) => p.id === profileId)
  const shell = st.shells.find((s) => s.id === profileId)
  const provider = providerFromProfileId(st.settings, profileId)
  const ssh = sshFromProfileId(st.settings, profileId)
  return profile?.name ?? provider?.name ?? ssh?.name ?? shell?.name ?? 'Terminal'
}

/**
 * Bir insan girdisinin yazılacağı PTY id'leri. Broadcast kapalıyken ya da
 * split yokken yalnızca kendi terminaline yazılır; açıkken split'teki TÜM
 * panellere. (Protokol yanıtları — ESC ile başlayanlar — bu yoldan geçmez.)
 */
export function broadcastTargetIds(tabId: string, splitTabIds: string[] | null, broadcast: boolean): string[] {
  if (!broadcast || !splitTabIds || splitTabIds.length < 2) return [tabId]
  return splitTabIds.includes(tabId) ? [...splitTabIds] : [tabId]
}

/** Whether a pane gets the broadcast frame: it receives what is typed in the active tab, along with others. */
export function isBroadcastTarget(paneId: string, activeTabId: string | null, splitTabIds: string[] | null, broadcast: boolean): boolean {
  const targets = broadcastTargetIds(activeTabId ?? '', splitTabIds, broadcast)
  return targets.length > 1 && targets.includes(paneId)
}

function makeTab(profileId: string, cwd?: string, resumeSession?: AgentSessionRef, launchCommand?: string, permissionMode?: AgentPermissionMode, worktree?: TabWorktree): TerminalTab {
  const settings = useSettingsStore.getState().settings
  const model = providerFromProfileId(settings, profileId)?.model ?? mergeProfiles(settings.profiles).find(p => p.id === profileId)?.model
  return { id: nanoid(10), title: tabTitleFor(profileId), profileId, model, running: true, activity: 'running', startedAt: Date.now(), cwd, launchCwd: cwd, resumeSession, launchCommand, permissionMode: permissionMode ?? settings.defaultAgentPermissionMode, worktree }
}

/** Fresh shells and agents share one configured startup directory. */
export function resolveStartupCwd(): string | undefined {
  const settings = useSettingsStore.getState().settings
  if (settings.startupDirectory === 'custom') return settings.customStartupDirectory.trim() || undefined
  if (settings.startupDirectory === 'last') return settings.lastCwd?.trim() || undefined
  return undefined
}

interface TerminalState {
  tabs: TerminalTab[]
  /**
   * Last explicitly opened folder (Explorer launch, saved workspace). Only a hint for
   * the GitHub panel and worktree launcher; new shells always use the startup directory.
   */
  workspaceCwd?: string
  activeTabId: string | null
  splitDirection: 'vertical' | 'horizontal' | null
  splitTabIds: string[] | null
  splitRatio: number
  paneTree: PaneNode | null
  /** Girdi tüm split panellerine yazılsın mı (oturum içi, kalıcı DEĞİL). */
  broadcastInput: boolean
  toggleBroadcastInput(): void
  /** id nanoid(10); title = profile adı. activate=false ile arka planda açar (sonraki fazlar). */
  addTab(profileId: string, activate?: boolean, cwd?: string, launchCommand?: string, permissionMode?: AgentPermissionMode, worktree?: TabWorktree, elevated?: boolean): string
  /**
   * Worktree'si TermFlow tarafından oluşturulmuş, kapanmış bir sekme; kullanıcı
   * checkout'u silmeyi seçene kadar burada bekler. null = temizlik sorulmuyor.
   */
  pendingWorktreeCleanup: TabWorktree | null
  dismissWorktreeCleanup(): void
  /** Kayıtlı oturumu (sekmeler + pane düzeni) geri yükler; bozuk ağaç reddedilir. */
  hydrateSession(session: PersistedSession, startupCwd?: string, overrideCwd?: boolean): boolean
  resumeAgentSession(profileId: string, session: AgentSessionRef, cwd?: string, permissionMode?: AgentPermissionMode): string
  /** Onay bekleyen sekme (uygulama içi modal); null = onay istenmiyor. */
  pendingCloseTabId: string | null
  /** UI girişi: settings.confirmBeforeClose ise onay modalını açar, değilse direkt kapatır. */
  requestCloseTab(id: string): void
  /** Modaldaki "Close": bekleyen sekmeyi kapatır. */
  confirmCloseTab(): void
  /** Modaldaki "Cancel" / Escape / dışa tık. */
  cancelCloseTab(): void
  /** Onay sormadan kapatır; aktifse komşuya geçer, son sekme kapanırsa default profile ile yenisi açılır. */
  closeTab(id: string): void
  setActiveTab(id: string): void
  renameTab(id: string, title: string): void
  setTabRunning(id: string, running: boolean): void
  setTabActivity(id: string, activity: TabActivity): void
  setTabLastCommand(id: string, exitCode: number, durationMs: number): void
  /** Ajanin kendi bildirdigi olay; `running` (surec canli) degismez. */
  applyAgentHook(id: string, event: AgentHookEvent): void
  setAgentCost(id: string, cost: NonNullable<AgentHookEvent['cost']>): void
  clearAgentHook(id: string): void
  markAttention(id: string, attention: TabAttention): void
  clearAttention(ids: string[]): void
  /** Surdurulemeyen konusmayi birakir; sekme yeni oturumla baslar (agent-resume). */
  dropResume(id: string): void
  /** "Calisirken kapandi" karti yanitlandi. */
  clearInterrupted(id: string): void
  setTabColor(id: string, color: string | undefined): void
  /**
   * Agent IDE sekme menusu (Close Others / Right / Left). Kapatma onayi aciksa calisan ya da girdi bekleyen
   * sekmeler kapatilmaz (toplu onay yok); kac sekmenin birakildigini dondurur.
   */
  closeTabs(ids: string[]): number
  /** Reorder (Faz 7'de sürükleme; store şimdi hazır). */
  moveTab(id: string, toIndex: number): void
  setTabCwd(id: string, cwd: string): void
  setTabWorkingDirectory(id: string, cwd: string): void
  openProject(root: string, shell: string, count: 1 | 2 | 4): void
  splitActive(direction: 'vertical' | 'horizontal'): void
  /** Var olan sekmeyi aktif panenin yanina split olarak getirir (jump palette Shift+Enter). */
  openBeside(id: string): void
  setSplitDirection(direction: 'vertical' | 'horizontal'): void
  closeSplit(): void
  setSplitRatio(ratio: number): void
  focusSplitPane(pane: 'first' | 'second'): void
  setPaneRatio(path: number[], ratio: number): void
  /**
   * Bir paneli başka bir panelin kenarına taşır (tmux join-pane'in fare ile
   * yapılan hali); 'center' iki paneli yer değiştirir.
   */
  movePaneTo(sourceId: string, targetId: string, edge: PaneDropEdge): void
}

const isBusy = (activity: TabActivity): boolean => activity === 'running' || activity === 'unread'

/**
 * Tracks the tab's current busy period (running/unread) so the widget can show
 * how long the current task has been running, or how long the last one took.
 */
export function withBusyPeriod(tab: TerminalTab, previous: TabActivity): TerminalTab {
  const now = Date.now()
  if (isBusy(tab.activity) && !isBusy(previous)) return { ...tab, busySince: now, busyUntil: undefined }
  if (!isBusy(tab.activity) && isBusy(previous)) return { ...tab, busySince: tab.busySince ?? tab.startedAt, busyUntil: now }
  return tab
}

export const useTerminalStore = create<TerminalState>()((set, get) => ({
  tabs: [],
  workspaceCwd: undefined,
  activeTabId: null,
  splitDirection: null,
  splitTabIds: null,
  splitRatio: 0.5,
  paneTree: null,
  broadcastInput: false,

  toggleBroadcastInput() {
    set((s) => ({ broadcastInput: !s.broadcastInput }))
  },

  hydrateSession(session, startupCwd, overrideCwd = false) {
    if (!session || !Array.isArray(session.tabs) || session.tabs.length === 0) return false
    // Process'ler yeniden başlatılır: cwd, PTY'nin o klasörde açılması için
    // launchCwd olarak da verilir.
    const tabs: TerminalTab[] = session.tabs.map((tab) => ({
      id: tab.id,
      title: tab.title || tabTitleFor(tab.profileId),
      profileId: tab.profileId,
      running: true,
      activity: 'running',
      startedAt: Date.now(),
      // A worktree tab is pinned to its own checkout: a workspace/startup path
      // must never relocate it into another repository.
      cwd: tab.worktree?.path ?? (overrideCwd ? startupCwd : startupCwd || tab.cwd),
      launchCwd: tab.worktree?.path ?? (overrideCwd ? startupCwd : startupCwd || tab.cwd),
      permissionMode: tab.permissionMode ?? useSettingsStore.getState().settings.defaultAgentPermissionMode,
      previousExit: tab.previousExit,
      model: tab.model,
      resumeSession: tab.resumeSession,
      interrupted: tab.resumeSession ? tab.interrupted : undefined,
      worktree: tab.worktree,
      color: tab.color
    }))
    const ids = new Set(tabs.map((tab) => tab.id))
    // Bozuk dosyaya karşı savunma: ağaçtaki her id gerçekten bir sekme olmalı.
    const paneTree = isValidPaneTree(session.paneTree, ids) ? session.paneTree : null
    const splitTabIds = paneTree ? paneTerminalIds(paneTree) : null
    set({
      tabs,
      activeTabId: session.activeTabId && ids.has(session.activeTabId) ? session.activeTabId : tabs[0].id,
      workspaceCwd: overrideCwd ? startupCwd : startupCwd || session.workspaceCwd,
      paneTree,
      splitTabIds,
      splitDirection: paneTree ? session.splitDirection : null,
      splitRatio: Number.isFinite(session.splitRatio) ? Math.max(0.15, Math.min(0.85, session.splitRatio)) : 0.5
    })
    return true
  },

  addTab(profileId, activate = true, cwd, launchCommand, permissionMode, worktree, elevated) {
    // An explicit folder belongs to this tab only; it must not become the path of
    // every later shell, so plain new tabs always follow the startup directory.
    const effectiveCwd = worktree?.path || cwd || resolveStartupCwd()
    const tab = makeTab(profileId, effectiveCwd, undefined, launchCommand, permissionMode, worktree)
    // The title prefix is the admin marker everywhere a tab is listed (desktop, IDE, widget, phone).
    if (elevated) Object.assign(tab, { elevated: true, title: `Admin: ${tab.title}` })
    set((s) => ({
      tabs: [...s.tabs, tab],
      // An isolated checkout is this tab's cwd only; it must not become the
      // inherited workspace path for every future shell.
      workspaceCwd: worktree ? s.workspaceCwd : cwd || s.workspaceCwd,
      activeTabId: activate ? tab.id : s.activeTabId,
      paneTree: activate && s.paneTree && s.activeTabId ? splitPane(s.paneTree, s.activeTabId, tab.id, s.splitDirection ?? 'vertical') : s.paneTree,
      splitTabIds: activate && s.splitTabIds ? [...s.splitTabIds, tab.id] : s.splitTabIds
    }))
    return tab.id
  },

  resumeAgentSession(profileId, session, cwd, permissionMode) {
    const id = get().addTab(profileId, true, cwd, undefined, permissionMode)
    set(state => ({ tabs: state.tabs.map(tab => tab.id === id ? { ...tab, resumeSession: session } : tab) }))
    return id
  },

  pendingCloseTabId: null,

  requestCloseTab(id) {
    if (!get().tabs.some((t) => t.id === id)) return
    // settings.confirmBeforeClose: in-app onay modalı (native confirm renderer'ı
    // bloke ettiği için kullanılmaz).
    if (useSettingsStore.getState().settings.confirmBeforeClose) {
      set({ pendingCloseTabId: id })
      return
    }
    get().closeTab(id)
  },

  confirmCloseTab() {
    const id = get().pendingCloseTabId
    set({ pendingCloseTabId: null })
    if (id) get().closeTab(id)
  },

  cancelCloseTab() {
    set({ pendingCloseTabId: null })
  },

  pendingWorktreeCleanup: null,

  dismissWorktreeCleanup() {
    set({ pendingWorktreeCleanup: null })
  },

  closeTab(id) {
    const { tabs, activeTabId, splitTabIds } = get()
    const idx = tabs.findIndex((t) => t.id === id)
    if (idx < 0) return

    // Offer to clean up an isolated checkout we created — but only once the
    // last tab using it is gone, otherwise a sibling pane would lose its cwd.
    const worktree = tabs[idx].worktree
    const stillInUse = worktree
      ? tabs.some((t) => t.id !== id && t.worktree?.path === worktree.path)
      : false
    if (worktree?.createdByApp && !stillInUse) set({ pendingWorktreeCleanup: worktree })

    // Tear the PTY down and drop the stream handlers for this tab.
    window.termflow.pty.kill(id)
    window.termflow.scrollback?.remove(id) // kapanan sekmenin kayitli ciktisi silinir
    useSavedCommandStore.getState().finishRun(id, -1, 0, 'Terminal closed before completion.')
    dataHandlers.delete(id)
    exitHandlers.delete(id)

    const next = tabs.filter((t) => t.id !== id)
    if (next.length === 0) {
      // Uygulama hiç boş kalmasın: default profile ile yeni tab aç.
      const { settings, shells } = useSettingsStore.getState()
      const tab = makeTab(resolveDefaultProfileId(settings, shells), resolveStartupCwd())
      set({ tabs: [tab], activeTabId: tab.id, splitDirection: null, splitTabIds: null, paneTree: null })
      return
    }

    let nextActive = activeTabId
    if (activeTabId === id) {
      nextActive = next[Math.min(idx, next.length - 1)]?.id ?? next[0].id
    }
    const nextTree = get().paneTree ? closePane(get().paneTree!, id) : null
    const nextPaneIds = nextTree ? paneTerminalIds(nextTree) : null
    const closesSplit = !!nextPaneIds && nextPaneIds.length < 2
    set({
      tabs: next,
      activeTabId: nextActive,
      splitDirection: closesSplit ? null : get().splitDirection,
      splitTabIds: closesSplit ? null : nextPaneIds,
      paneTree: closesSplit ? null : nextTree
    })
  },

  setActiveTab(id) {
    const state = get()
    if (!state.tabs.some((t) => t.id === id)) return
    // Split düzeninde ağaç dışı (arka plan) sekmesi seçilirse aktif yaprakla
    // yer değiştirir; aksi halde sekme yalnızca vurgulanır ama terminali hiç
    // gösterilemezdi. Yer değişen önceki sekme arka plana düşer, PTY'si yaşar.
    let paneTree = state.paneTree
    if (paneTree && state.activeTabId && !paneTerminalIds(paneTree).includes(id)) {
      paneTree = replacePaneTerminal(paneTree, state.activeTabId, id)
    }
    set((s) => ({
      activeTabId: id,
      paneTree,
      splitTabIds: paneTree !== state.paneTree ? paneTerminalIds(paneTree!) : s.splitTabIds,
      tabs: s.tabs.map((tab) => tab.id === id && tab.activity === 'unread' ? { ...tab, activity: 'running' } : tab)
    }))
  },

  renameTab(id, title) {
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, title } : t)) }))
  },

  applyAgentHook(id, event) {
    set((s) => ({
      tabs: s.tabs.map((tab) => {
        if (tab.id !== id) return tab
        const previous = tab.agentHook
        const state = event.state ?? previous?.state ?? 'idle'
        const agentHook = {
          state,
          sessionId: event.sessionId ?? previous?.sessionId,
          detail: event.state ? event.detail : previous?.detail,
          approval: event.state ? event.approval : previous?.approval,
          at: Date.now()
        }
        return withBusyPeriod({ ...tab, agentHook, activity: hookActivity(state) }, tab.activity)
      })
    }))
  },

  setAgentCost(id, agentCost) {
    set((s) => ({ tabs: s.tabs.map((tab) => (tab.id === id ? { ...tab, agentCost } : tab)) }))
  },

  markAttention(id, attention) {
    set((s) => ({ tabs: s.tabs.map((tab) => (tab.id === id && tab.attention !== attention ? { ...tab, attention } : tab)) }))
  },

  clearAttention(ids) {
    if (!get().tabs.some((tab) => tab.attention && ids.includes(tab.id))) return
    set((s) => ({ tabs: s.tabs.map((tab) => (tab.attention && ids.includes(tab.id) ? { ...tab, attention: undefined } : tab)) }))
  },

  setTabColor(id, color) {
    set((s) => ({ tabs: s.tabs.map((tab) => (tab.id === id ? { ...tab, color } : tab)) }))
  },

  closeTabs(ids) {
    const confirm = useSettingsStore.getState().settings.confirmBeforeClose
    let kept = 0
    for (const id of ids) {
      const tab = get().tabs.find((t) => t.id === id)
      if (!tab) continue
      const busy = tab.agentHook?.state === 'working' || tab.agentHook?.state === 'needs-input'
      if (confirm && busy) { kept++; continue }
      get().closeTab(id)
    }
    return kept
  },

  dropResume(id) {
    set((s) => ({ tabs: s.tabs.map((tab) => (tab.id === id ? { ...tab, resumeSession: undefined, interrupted: undefined, agentHook: undefined } : tab)) }))
  },

  clearInterrupted(id) {
    set((s) => ({ tabs: s.tabs.map((tab) => (tab.id === id && tab.interrupted ? { ...tab, interrupted: undefined } : tab)) }))
  },

  clearAgentHook(id) {
    set((s) => ({ tabs: s.tabs.map((tab) => (tab.id === id && tab.agentHook ? { ...tab, agentHook: undefined } : tab)) }))
  },

  setTabRunning(id, running) {
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? withBusyPeriod({ ...t, running, activity: running ? 'running' : 'completed' }, t.activity) : t)) }))
  },

  setTabActivity(id, activity) {
    set((s) => ({
      tabs: s.tabs.map((tab) => tab.id === id && tab.activity !== activity
        ? withBusyPeriod({ ...tab, activity, running: activity !== 'completed' && activity !== 'error' }, tab.activity)
        : tab)
    }))
  },

  setTabLastCommand(id, exitCode, durationMs) {
    const lastCommand = { exitCode, durationMs, finishedAt: Date.now() }
    set((s) => ({ tabs: s.tabs.map((tab) => (tab.id === id ? { ...tab, lastCommand } : tab)) }))
  },

  moveTab(id, toIndex) {
    set((s) => {
      const from = s.tabs.findIndex((t) => t.id === id)
      if (from < 0) return s
      const tabs = [...s.tabs]
      const [moved] = tabs.splice(from, 1)
      const clamped = Math.max(0, Math.min(toIndex, tabs.length))
      tabs.splice(clamped, 0, moved)
      return { tabs }
    })
  },

  setTabCwd(id, cwd) {
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, cwd } : t)) }))
  },

  setTabWorkingDirectory(id, cwd) {
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, cwd, launchCwd: cwd } : t)) }))
  },

  openProject(root, shell, count) {
    const tabs = Array.from({ length: count }, () => makeTab(shell, root))
    const ids = tabs.map(tab => tab.id)
    set(s => ({ tabs: [...s.tabs, ...tabs], activeTabId: ids[0], workspaceCwd: root,
      paneTree: count > 1 ? buildTiledPane(ids, 'vertical') : null,
      splitTabIds: count > 1 ? ids : null, splitDirection: count > 1 ? 'vertical' : null, splitRatio: 0.5 }))
  },

  splitActive(direction) {
    const state = get()
    if (!state.activeTabId) return
    if (state.paneTree) {
      const { settings, shells } = useSettingsStore.getState()
      const tab = makeTab(resolveDefaultProfileId(settings, shells), resolveStartupCwd())
      const paneTree = splitPane(state.paneTree, state.activeTabId, tab.id, direction)
      set({ tabs: [...state.tabs, tab], paneTree, splitDirection: direction, splitTabIds: paneTerminalIds(paneTree), activeTabId: tab.id })
      return
    }
    let second = state.tabs.find((tab) => tab.id !== state.activeTabId)
    let tabs = state.tabs
    if (!second) {
      const { settings, shells } = useSettingsStore.getState()
      second = makeTab(resolveDefaultProfileId(settings, shells), resolveStartupCwd())
      tabs = [...tabs, second]
    }
    const paneTree = buildTiledPane(tabs.map((tab) => tab.id), direction)!
    set({ tabs, paneTree, splitDirection: direction, splitTabIds: paneTerminalIds(paneTree), splitRatio: 0.5, activeTabId: second.id })
  },

  openBeside(id) {
    const state = get()
    const active = state.activeTabId
    const base: PaneNode | null = state.paneTree ?? (active ? { type: 'leaf', terminalId: active } : null)
    if (!active || active === id || !base || !state.tabs.some((tab) => tab.id === id) || paneTerminalIds(base).includes(id)) {
      get().setActiveTab(id)
      return
    }
    const direction = state.splitDirection ?? 'vertical'
    const paneTree = splitPane(base, active, id, direction)
    set({ paneTree, splitDirection: direction, splitTabIds: paneTerminalIds(paneTree), activeTabId: id })
  },

  setSplitDirection(direction) {
    const tree = get().paneTree
    if (tree?.type === 'split') set({ splitDirection: direction, paneTree: { ...tree, dir: direction } })
  },

  closeSplit() {
    set({ splitDirection: null, splitTabIds: null, paneTree: null })
  },

  setSplitRatio(ratio) {
    if (get().splitTabIds) set({ splitRatio: Math.max(0.15, Math.min(0.85, ratio)) })
  },

  focusSplitPane(pane) {
    const ids = get().splitTabIds
    if (ids) get().setActiveTab(ids[pane === 'first' ? 0 : 1])
  },

  movePaneTo(sourceId, targetId, edge) {
    const tree = get().paneTree
    if (!tree) return
    const next = movePane(tree, sourceId, targetId, edge)
    // movePane returns the same object for a no-op; skip the re-render then.
    if (next === tree) return
    set({ paneTree: next, splitTabIds: paneTerminalIds(next), activeTabId: sourceId })
  },

  setPaneRatio(path, ratio) {
    const tree = get().paneTree
    if (tree) set({ paneTree: setPaneRatio(tree, path, ratio), splitRatio: path.length === 0 ? Math.max(0.15, Math.min(0.85, ratio)) : get().splitRatio })
  }
}))
