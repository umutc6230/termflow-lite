import { agentKindForCommand } from './agentEvents'
import type { AgentKind, AppSettings, ProviderProfile, SshConnection, TerminalProfile } from './types'

export const providerProfileId = (id: string): string => `provider:${id}`

/** Secret store id of the OpenRouter key saved for Agent Memory (Voice uses it too). */
export const MEMORY_SECRET_ID = 'termflow-memory'

/** A provider's stored key; an OpenRouter provider without its own key uses the Memory OpenRouter key. */
export function providerSecret(provider: ProviderProfile, getSecret: (id: string) => string | undefined): string | undefined {
  return getSecret(provider.id) || (isOpenRouterUrl(provider.baseUrl) ? getSecret(MEMORY_SECRET_ID) : undefined)
}

/** Exact host check, so a look-alike URL (openrouter.ai.example.com) never receives the key. */
export function isOpenRouterUrl(url: string | undefined): boolean {
  try {
    const parsed = new URL(url ?? '')
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
    return parsed.protocol === 'https:' && (host === 'openrouter.ai' || host.endsWith('.openrouter.ai'))
  } catch {
    return false
  }
}

export const sshProfileId = (id: string): string => `ssh:${id}`

export function defaultFullPermissionArgs(command: string): string {
  const executable = command.trim().split(/\s+/)[0]?.toLowerCase().replace(/\.cmd$|\.exe$/, '')
  if (executable === 'claude') return '--dangerously-skip-permissions'
  if (executable === 'codex') return '--dangerously-bypass-approvals-and-sandbox'
  if (executable === 'opencode') return '--auto'
  return ''
}

export function commandWithPermissions(
  command: string | undefined,
  fullPermissions: boolean | undefined,
  configuredArgs: string | undefined
): string | undefined {
  const base = command?.trim()
  if (!base) return undefined
  if (fullPermissions === false) return base
  const args = configuredArgs?.trim() || defaultFullPermissionArgs(base)
  return args ? `${base} ${args}` : base
}

export function commandWithModel(command: string | undefined, model: string | undefined): string | undefined {
  const base = command?.trim()
  const selected = model?.trim()
  if (!base || !selected) return base || undefined
  return `${base} --model ${selected}`
}

/**
 * Dusunme eforu: yalnizca bunu bir baslatma argumaniyla kabul eden CLI'lar.
 * Anahtar `profileExecutable` ciktisidir (claude, codex...).
 * shortcut: seviye listeleri 2026-10-30 `--help` ciktilarindan; CLI yeni seviye
 * eklerse buraya da eklenir.
 */
export const EFFORT_SUPPORT: Record<string, { levels: readonly string[]; args: (level: string) => string[] }> = {
  claude: { levels: ['low', 'medium', 'high', 'xhigh', 'max'], args: (level) => ['--effort', level] },
  codex: { levels: ['minimal', 'low', 'medium', 'high'], args: (level) => ['-c', `model_reasoning_effort="${level}"`] }
}

export function effortLevelsFor(command: string | undefined): readonly string[] {
  if (!command?.trim()) return []
  return EFFORT_SUPPORT[profileExecutable({ command, startupCommand: undefined })]?.levels ?? []
}

/** Launch arguments for the chosen effort; empty when the CLI or the level is unknown. */
export function effortArgs(command: string | undefined, effort: string | undefined): string[] {
  const level = effort?.trim()
  if (!command?.trim() || !level) return []
  const support = EFFORT_SUPPORT[profileExecutable({ command, startupCommand: undefined })]
  return support?.levels.includes(level) ? support.args(level) : []
}

export function commandWithEffort(command: string | undefined, effort: string | undefined): string | undefined {
  const base = command?.trim()
  if (!base) return undefined
  const args = effortArgs(base, effort)
  return args.length ? `${base} ${args.join(' ')}` : base
}

/**
 * Environment a provider's CLI runs with: extra env (`{model}` -> active model), then the model and
 * base URL variables. The API key is added separately from the encrypted store.
 * A variable whose value needs `{model}` is left out while no model is selected.
 */
export function providerEnv(provider: ProviderProfile, model: string | undefined = provider.model): Record<string, string> {
  const active = model?.trim() ?? ''
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(provider.env ?? {})) {
    if (!key.trim() || (value.includes('{model}') && !active)) continue
    env[key.trim()] = value.split('{model}').join(active)
  }
  if (provider.modelEnv && active) env[provider.modelEnv] = active
  if (provider.baseUrlEnv && provider.baseUrl) env[provider.baseUrlEnv] = provider.baseUrl
  return env
}

export const LOCAL_MODELS_PROVIDER_ID = 'local-models'

/**
 * Claude Code on models served locally: Yerel AI Studio (or Ollama >= 0.14) on port 11434 speaks the
 * Anthropic Messages API. A local model is slow to read a long prompt, so the launch keeps the
 * request small: only the core tools, no user MCP servers (~5K tokens instead of ~28K), short
 * answers, and a context limit Claude Code compacts against. Every Claude alias (haiku/sonnet/opus,
 * subagents) maps to the selected model so nothing asks for a model the server does not have.
 */
export function localModelsProvider(): ProviderProfile {
  return {
    id: LOCAL_MODELS_PROVIDER_ID,
    name: 'Local Models (Yerel AI Studio)',
    command: 'claude --strict-mcp-config --tools "Bash,Read,Edit,Write,Glob,Grep"',
    model: 'gemma4-e4b-heretic',
    models: ['gemma4-e4b-heretic', 'gemma4-12b-heretic', 'deepseek-heretic'],
    baseUrl: 'http://127.0.0.1:11434',
    modelEnv: 'ANTHROPIC_MODEL',
    baseUrlEnv: 'ANTHROPIC_BASE_URL',
    env: {
      ANTHROPIC_AUTH_TOKEN: 'local',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: '{model}',
      ANTHROPIC_DEFAULT_SONNET_MODEL: '{model}',
      ANTHROPIC_DEFAULT_OPUS_MODEL: '{model}',
      CLAUDE_CODE_SUBAGENT_MODEL: '{model}',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: '4096',
      CLAUDE_CODE_MAX_CONTEXT_TOKENS: '32768',
      API_TIMEOUT_MS: '3600000'
    },
    color: '#22c55e',
    fullPermissions: false,
    fullPermissionArgs: '--dangerously-skip-permissions'
  }
}

export function providerFromProfileId(settings: Pick<AppSettings, 'providerProfiles'>, profileId: string): ProviderProfile | undefined {
  if (!profileId.startsWith('provider:')) return undefined
  return settings.providerProfiles.find((provider) => provider.id === profileId.slice('provider:'.length))
}

/** Bir profil/provider'ın çalıştırdığı native CLI ajanını tek yerde çözer. */
export function agentForProfile(settings: Pick<AppSettings, 'providerProfiles' | 'profiles'>, profileId: string): AgentKind | null {
  const provider = providerFromProfileId(settings, profileId)
  if (provider) return agentKindForCommand(provider.command)
  const profile = mergeProfiles(settings.profiles).find((item) => item.id === profileId)
  return agentKindForCommand(profile?.startupCommand || profile?.command)
}

/**
 * `agentForProfile` yalnızca derin entegrasyonu olan üç ajanı (hook, izin kipi,
 * kullanım sayacı) tanır. Sekmede bir ajan CLI'ı mı çalışıyor sorusunun cevabı
 * ise bu: yerleşik katalogdaki her ajan için çalıştırdığı program adını döner
 * (`claude`, `gemini`, `qwen`...), düz kabukta null. `ollama serve` bir ajan
 * değil, sunucudur: listede yoktur.
 */
/** Lazily built: BUILTIN_PROFILES is declared further down in this module. */
let agentExecutables: Set<string> | null = null

export function isAgentCliName(name: unknown): boolean {
  agentExecutables ??= new Set(BUILTIN_PROFILES.map(profileExecutable).filter((item) => item !== 'ollama'))
  return typeof name === 'string' && agentExecutables.has(name)
}

export function agentCliForCommand(command: string | undefined): string | null {
  if (!command?.trim()) return null
  const executable = profileExecutable({ command, startupCommand: undefined })
  return isAgentCliName(executable) ? executable : null
}

export function agentCliForProfile(settings: Pick<AppSettings, 'providerProfiles' | 'profiles'>, profileId: string): string | null {
  const provider = providerFromProfileId(settings, profileId)
  if (provider) return agentCliForCommand(provider.command)
  const profile = mergeProfiles(settings.profiles).find((item) => item.id === profileId)
  return agentCliForCommand(profile?.startupCommand || profile?.command)
}

/** `ssh:<connectionId>` profil id'sini kayıtlı SSH bağlantısına çözer. */
export function sshFromProfileId(settings: AppSettings, profileId: string): SshConnection | undefined {
  if (!profileId.startsWith('ssh:')) return undefined
  return (settings.sshConnections ?? []).find((conn) => conn.id === profileId.slice('ssh:'.length))
}

/**
 * Yerleşik CLI ajan profilleri (TermFlow paritesi). Bunlar KABUK DEĞİL: her biri
 * platformun varsayılan kabuğunda açılıp `startupCommand` ile başlatılır — bu
 * yüzden `command` bilinçli olarak boştur (profileResolver platforma göre çözer).
 *
 * Windows'ta bu profiller PowerShell yerine cmd.exe altında açılır: `claude.cmd`
 * / `codex.cmd` gibi npm shim'leri PowerShell altında argüman/çıkış kodu
 * aktarımını bozabiliyor, cmd.exe altında doğru çalışıyor.
 *
 * Kullanıcı ayarlarında (settings.profiles) aynı id tanımlanırsa kullanıcının
 * profili kazanır (mergeProfiles).
 */
export const BUILTIN_PROFILES: readonly TerminalProfile[] = [
  { id: 'claude', name: 'Claude Code', command: '', startupCommand: 'claude', model: 'opus', color: '#d97757', fullPermissions: true, fullPermissionArgs: '--dangerously-skip-permissions' },
  { id: 'codex', name: 'Codex', command: '', startupCommand: 'codex', color: '#3b82f6', fullPermissions: true, fullPermissionArgs: '--dangerously-bypass-approvals-and-sandbox' },
  { id: 'opencode', name: 'OpenCode', command: '', startupCommand: 'opencode', color: '#3fb950', fullPermissions: true, fullPermissionArgs: '--auto' },
  { id: 'ollama-serve', name: 'Ollama Serve', command: '', startupCommand: 'ollama serve', color: '#b48ead', fullPermissions: true, fullPermissionArgs: '' },
  // Tam yetki bayraklari kurulu CLI'larin `--help` ciktisindan (2026-10-14).
  { id: 'agy', name: 'Antigravity', command: '', startupCommand: 'agy', color: '#6366f1', fullPermissions: true, fullPermissionArgs: '--dangerously-skip-permissions' },
  { id: 'gemini', name: 'Gemini CLI', command: '', startupCommand: 'gemini', color: '#4285f4', fullPermissions: true, fullPermissionArgs: '--yolo' },
  { id: 'qwen', name: 'Qwen Code', command: '', startupCommand: 'qwen', color: '#615ced', fullPermissions: true, fullPermissionArgs: '--yolo' },
  { id: 'copilot', name: 'GitHub Copilot CLI', command: '', startupCommand: 'copilot', color: '#8957e5', fullPermissions: true, fullPermissionArgs: '--allow-all' },
  { id: 'grok', name: 'Grok', command: '', startupCommand: 'grok', color: '#a3a3a3', fullPermissions: true, fullPermissionArgs: '--always-approve' },
  { id: 'droid', name: 'Droid', command: '', startupCommand: 'droid', color: '#f97316', fullPermissions: true, fullPermissionArgs: '--auto high' },
  { id: 'kimi', name: 'Kimi', command: '', startupCommand: 'kimi', color: '#22d3ee', fullPermissions: true, fullPermissionArgs: '--yolo' },
  // Pi ve Codebuff onay sormaz; ek bayrak yok.
  { id: 'pi', name: 'Pi', command: '', startupCommand: 'pi', color: '#e5c07b', fullPermissions: true, fullPermissionArgs: '' },
  { id: 'codebuff', name: 'Codebuff', command: '', startupCommand: 'codebuff', color: '#10b981', fullPermissions: true, fullPermissionArgs: '' },
  // shortcut: bu dordunun bayragi yerel kurulumla dogrulanmadi (belgelerden); kurulu bir makinede `--help` ile bakilmali.
  { id: 'cursor-agent', name: 'Cursor Agent', command: '', startupCommand: 'cursor-agent', color: '#e5e5e5', fullPermissions: true, fullPermissionArgs: '--force' },
  { id: 'amp', name: 'Amp', command: '', startupCommand: 'amp', color: '#f43f5e', fullPermissions: true, fullPermissionArgs: '--dangerously-allow-all' },
  { id: 'aider', name: 'Aider', command: '', startupCommand: 'aider', color: '#14b8a6', fullPermissions: true, fullPermissionArgs: '--yes-always' },
  { id: 'crush', name: 'Crush', command: '', startupCommand: 'crush', color: '#d946ef', fullPermissions: true, fullPermissionArgs: '--yolo' }
]

/** Profilin calistirdigi program adi (`ollama serve` -> `ollama`, `C:\x\claude.cmd` -> `claude`). */
export function profileExecutable(profile: Pick<TerminalProfile, 'command' | 'startupCommand'>): string {
  const first = (profile.startupCommand?.trim() || profile.command.trim()).match(/^"([^"]+)"|^(\S+)/)?.slice(1).find(Boolean) ?? ''
  return first.split(/[\\/]/).at(-1)!.toLowerCase().replace(/\.(cmd|exe|bat|ps1)$/, '')
}

/**
 * Secicilerde gosterilen profiller: kurulu olmayan yerlesik ajan gizlenir, kullanicinin ayni
 * programi calistiran kendi profili varsa yerlesik kopyasi da gizlenir. `installed` hic
 * taranmadiysa (undefined) yerlesiklerin hepsi gorunur.
 */
export function availableProfiles(userProfiles: readonly TerminalProfile[], installed: readonly string[] | undefined): TerminalProfile[] {
  const builtinIds = new Set(BUILTIN_PROFILES.map((b) => b.id))
  // A profile with its own Claude config folder is a second account, not a replacement for the built-in one.
  const own = new Set(userProfiles.filter((p) => !builtinIds.has(p.id) && !p.env?.CLAUDE_CONFIG_DIR?.trim()).map(profileExecutable))
  return mergeProfiles(userProfiles).filter((p) =>
    !builtinIds.has(p.id) || ((!installed || installed.includes(p.id)) && !own.has(profileExecutable(p))))
}

/**
 * Yerleşik profiller + kullanıcı profilleri. Aynı id'de kullanıcının tanımı
 * yerleşiği ezer; yalnızca kullanıcıya ait olanlar sona eklenir. Yerleşikler
 * settings'e persist EDİLMEZ, bu yüzden eski kurulumlarda da görünürler.
 */
export function mergeProfiles(userProfiles: readonly TerminalProfile[]): TerminalProfile[] {
  const byId = new Map(userProfiles.map((p) => [p.id, p]))
  const merged = BUILTIN_PROFILES.map((b) => ({ ...b, ...(byId.get(b.id) ?? {}) }))
  const builtinIds = new Set(BUILTIN_PROFILES.map((b) => b.id))
  return [...merged, ...userProfiles.filter((p) => !builtinIds.has(p.id))]
}

/** Every profile and provider that starts a session-backed agent: targets for continuing a past session. */
export interface AgentProfileOption {
  id: string
  name: string
  agent: AgentKind
}

export function agentProfileOptions(settings: AppSettings): AgentProfileOption[] {
  const profiles = availableProfiles(settings.profiles, settings.installedAgents).flatMap((profile) => {
    const agent = agentForProfile(settings, profile.id)
    return agent ? [{ id: profile.id, name: profile.name, agent }] : []
  })
  const providers = settings.providerProfiles.flatMap((provider) => {
    const id = providerProfileId(provider.id)
    const agent = agentForProfile(settings, id)
    return agent ? [{ id, name: provider.name, agent }] : []
  })
  return [...profiles, ...providers]
}
