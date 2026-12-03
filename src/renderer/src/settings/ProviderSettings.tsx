import { useEffect, useState } from 'react'
import { Cpu, KeyRound, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { nanoid } from 'nanoid'
import type { OpenRouterModel, ProviderProfile } from '../../../shared/types'
import { LOCAL_MODELS_PROVIDER_ID, MEMORY_SECRET_ID, localModelsProvider } from '../../../shared/profiles'
import { useSettingsStore } from '../store/settingsStore'
import { ModelPicker } from './ModelPicker'
import { Field, TextInput, Toggle } from './Settings'

const emptyProvider = (): ProviderProfile => ({
  id: nanoid(10),
  name: '',
  command: '',
  model: '',
  models: [],
  baseUrl: '',
  apiKeyEnv: '',
  modelEnv: '',
  baseUrlEnv: '',
  color: '#6467f2',
  fullPermissions: false,
  fullPermissionArgs: ''
})

interface EnvRow { key: string; value: string }
const envRows = (env: Record<string, string> | undefined): EnvRow[] => Object.entries(env ?? {}).map(([key, value]) => ({ key, value }))

export function ProviderSettings(): React.JSX.Element {
  const providers = useSettingsStore((s) => s.settings.providerProfiles)
  const update = useSettingsStore((s) => s.update)
  const [draft, setDraft] = useState<ProviderProfile | null>(null)
  const [apiKey, setApiKey] = useState('')
  const [hasApiKey, setHasApiKey] = useState(false)
  const [secretError, setSecretError] = useState('')
  const [env, setEnv] = useState<EnvRow[]>([])
  const [modelStatus, setModelStatus] = useState<{ busy?: boolean; text: string; error?: boolean }>({ text: '' })
  const [keyMap, setKeyMap] = useState<Record<string, boolean>>({})
  const [hasMemoryKey, setHasMemoryKey] = useState(false)

  useEffect(() => {
    let alive = true
    void Promise.all([
      window.termflow.providerSecrets.has(MEMORY_SECRET_ID).catch(() => false),
      ...providers.map(async (p) => [p.id, await window.termflow.providerSecrets.has(p.id).catch(() => false)] as const)
    ]).then(([mem, ...entries]) => {
      if (!alive) return
      setHasMemoryKey(Boolean(mem))
      setKeyMap(Object.fromEntries(entries))
    })
    return () => { alive = false }
  }, [providers, draft])

  const open = (provider: ProviderProfile, keyStored: boolean): void => {
    setDraft({ ...provider })
    setEnv(envRows(provider.env))
    setApiKey('')
    setSecretError('')
    setModelStatus({ text: '' })
    setHasApiKey(keyStored)
  }

  const fetchModels = async (): Promise<void> => {
    if (!draft?.baseUrl?.trim()) return
    setModelStatus({ busy: true, text: 'Reading the model list...' })
    try {
      const models = await window.termflow.providerSecrets.models(draft.baseUrl.trim(), draft.id)
      const model = draft.model && models.includes(draft.model) ? draft.model : models[0]
      setDraft({ ...draft, models, model })
      setModelStatus({ text: `${models.length} model${models.length === 1 ? '' : 's'} found.` })
    } catch (error) {
      const message = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error)
      setModelStatus({ text: message, error: true })
    }
  }

  const addLocalModels = (): void => {
    const existing = providers.find((provider) => provider.id === LOCAL_MODELS_PROVIDER_ID)
    if (existing) void edit(existing)
    else open(localModelsProvider(), false)
  }

  const edit = async (provider: ProviderProfile): Promise<void> => {
    open(provider, await window.termflow.providerSecrets.has(provider.id))
    const status = await window.termflow.providerSecrets.status(provider.id)
    if (status === 'recovery-required' || status === 'unavailable') setSecretError('The saved key cannot be decrypted. Re-enter the key on this computer.')
  }

  const save = async (): Promise<void> => {
    if (!draft?.name.trim() || !draft.command.trim()) return
    const payload: ProviderProfile = {
      ...draft,
      name: draft.name.trim(),
      command: draft.command.trim(),
      model: draft.model?.trim() || undefined,
      models: draft.models?.map((model) => model.trim()).filter(Boolean),
      baseUrl: draft.baseUrl?.trim() || undefined,
      apiKeyEnv: draft.apiKeyEnv?.trim() || undefined,
      modelEnv: draft.modelEnv?.trim() || undefined,
      baseUrlEnv: draft.baseUrlEnv?.trim() || undefined,
      env: env.some((row) => row.key.trim()) ? Object.fromEntries(env.filter((row) => row.key.trim()).map((row) => [row.key.trim(), row.value])) : undefined,
      color: draft.color?.trim() || undefined,
      fullPermissions: draft.fullPermissions !== false,
      fullPermissionArgs: draft.fullPermissionArgs?.trim() || undefined
    }
    try {
      if (apiKey.trim()) {
        await window.termflow.providerSecrets.set(payload.id, apiKey)
      }
    } catch (error) {
      setSecretError(error instanceof Error ? error.message : 'API key could not be stored securely.')
      return
    }
    const exists = providers.some((provider) => provider.id === payload.id)
    await update({
      providerProfiles: exists
        ? providers.map((provider) => (provider.id === payload.id ? payload : provider))
        : [...providers, payload]
    })
    setApiKey('')
    setDraft(null)
  }

  const remove = async (id: string): Promise<void> => {
    await window.termflow.providerSecrets.delete(id)
    await update({ providerProfiles: providers.filter((provider) => provider.id !== id) })
    if (draft?.id === id) setDraft(null)
  }

  return (
    <section>
      <div className="settings-section-title">AI Providers</div>
      <p className="settings-note">
        API keys are encrypted with your operating system credential service and are exposed only to the selected provider process.
      </p>
      {providers.map((provider) => {
        if (draft?.id === provider.id) return null
        const needsKey = Boolean(provider.apiKeyEnv)
        const hasOwnKey = Boolean(keyMap[provider.id])
        const isOpenRouter = (provider.baseUrl ?? '').toLowerCase().includes('openrouter.ai')
        const usesMem = needsKey && !hasOwnKey && isOpenRouter && hasMemoryKey
        const badge = !needsKey
          ? { cls: 'provider-key-local', label: 'Local' }
          : hasOwnKey
            ? { cls: 'provider-key-ok', label: 'Key set' }
            : usesMem
              ? { cls: 'provider-key-mem', label: 'Uses Memory key' }
              : { cls: 'provider-key-missing', label: 'No key' }
        return (
          <div className="profile-row" key={provider.id}>
            <span className="menu-item-dot" style={{ background: provider.color || '#6467f2' }} />
            <span className="profile-row-info">
              <span className="profile-row-name">{provider.name}</span>
              <span className="profile-row-command">{provider.command}{provider.model ? ` · ${provider.model}` : ''}</span>
            </span>
            <span className={`provider-key-badge ${badge.cls}`} title={badge.label}>
              {needsKey && <KeyRound size={10} />}
              {badge.label}
            </span>
            <button className="settings-btn settings-btn-small" onClick={() => void edit(provider)}>Edit</button>
            <button className="settings-btn settings-btn-small settings-btn-danger" onClick={() => void remove(provider.id)} aria-label={`Delete ${provider.name}`}>
              <Trash2 size={12} />
            </button>
          </div>
        )
      })}
      {draft && (
        <div className="profile-form">
          <Field label="Name"><TextInput value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="My Provider" /></Field>
          <Field label="CLI Command" hint="started in the default shell"><TextInput className="settings-input-wide" value={draft.command} onChange={(e) => setDraft({ ...draft, command: e.target.value })} placeholder="claude" /></Field>
          <Field label="Active Model">
            {(draft.models?.length ?? 0) > 0 ? (
              <ModelPicker
                models={(draft.models ?? []).map((id): OpenRouterModel => ({
                  id,
                  name: id,
                  contextLength: 0,
                  inputPrice: id.endsWith(':free') ? 0 : null,
                  outputPrice: id.endsWith(':free') ? 0 : null,
                  structured: true,
                  audio: false
                }))}
                value={draft.model ?? ''}
                onChange={(model) => setDraft({ ...draft, model })}
                showStructured={false}
              />
            ) : (
              <TextInput className="settings-input-wide" value={draft.model ?? ''} onChange={(e) => setDraft({ ...draft, model: e.target.value })} placeholder="model-name" />
            )}
          </Field>
          <Field label="Available Models" hint={modelStatus.text || 'comma-separated model ids, or read them from the server'}>
            <div className="settings-env-row">
              <TextInput className="settings-input-wide" value={(draft.models ?? []).join(', ')} onChange={(e) => setDraft({ ...draft, models: e.target.value.split(',').map((model) => model.trim()).filter(Boolean) })} placeholder="model-a, model-b" />
              <button className="settings-btn settings-btn-small" disabled={!draft.baseUrl?.trim() || modelStatus.busy} onClick={() => void fetchModels()} title="Read the model list from the Base URL (/v1/models)"><RefreshCw size={12} /> Fetch Models</button>
            </div>
          </Field>
          {modelStatus.error && <p className="settings-note settings-error" role="alert">{modelStatus.text}</p>}
          <Field label="Base URL"><TextInput className="settings-input-wide" value={draft.baseUrl ?? ''} onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })} placeholder="https://api.example.com" /></Field>
          <Field label="API Key" hint={hasApiKey ? 'A key is securely stored. Leave blank to keep it.' : 'Encrypted by the operating system; never written to settings.json.'}>
            <TextInput className="settings-input-wide" type="password" autoComplete="off" value={apiKey} onChange={(e) => { setApiKey(e.target.value); setSecretError('') }} placeholder={hasApiKey ? 'Stored securely' : 'Paste provider API key'} />
          </Field>
          <Field label="API Key Variable" hint="environment variable expected by the CLI"><TextInput className="settings-input-wide" value={draft.apiKeyEnv ?? ''} onChange={(e) => setDraft({ ...draft, apiKeyEnv: e.target.value })} placeholder="ANTHROPIC_AUTH_TOKEN" /></Field>
          <Field label="Model Variable"><TextInput className="settings-input-wide" value={draft.modelEnv ?? ''} onChange={(e) => setDraft({ ...draft, modelEnv: e.target.value })} placeholder="PROVIDER_MODEL" /></Field>
          <Field label="Base URL Variable"><TextInput className="settings-input-wide" value={draft.baseUrlEnv ?? ''} onChange={(e) => setDraft({ ...draft, baseUrlEnv: e.target.value })} placeholder="PROVIDER_BASE_URL" /></Field>
          <div className="settings-field">
            <div className="settings-field-info">
              <div className="settings-field-label">Environment Variables</div>
              <div className="settings-field-hint">Passed only to this provider's CLI. {'{model}'} becomes the active model. Keep secrets in API Key.</div>
            </div>
            <div className="settings-env-list">
              {env.map((row, i) => (
                <div className="settings-env-row" key={i}>
                  <TextInput className="settings-input-env-key" value={row.key} placeholder="KEY" onChange={(e) => setEnv(env.map((item, j) => (j === i ? { ...item, key: e.target.value } : item)))} />
                  <TextInput className="settings-input-env-value" value={row.value} placeholder="value" onChange={(e) => setEnv(env.map((item, j) => (j === i ? { ...item, value: e.target.value } : item)))} />
                  <button className="settings-icon-btn" onClick={() => setEnv(env.filter((_, j) => j !== i))} aria-label="Remove variable"><Trash2 size={12} /></button>
                </div>
              ))}
              <button className="settings-btn settings-btn-small" onClick={() => setEnv([...env, { key: '', value: '' }])}><Plus size={12} /> Add variable</button>
            </div>
          </div>
          <Field label="Color"><TextInput className="settings-input-narrow" value={draft.color ?? ''} onChange={(e) => setDraft({ ...draft, color: e.target.value })} placeholder="#6467f2" /></Field>
          <Field label="Full Permissions" hint="Legacy custom CLI option; supported agents use the session security mode in Agent Security"><Toggle checked={draft.fullPermissions !== false} onChange={(fullPermissions) => setDraft({ ...draft, fullPermissions })} label="Provider full permissions" /></Field>
          <Field label="Permission Arguments" hint="CLI-specific bypass flags"><TextInput className="settings-input-wide" value={draft.fullPermissionArgs ?? ''} onChange={(e) => setDraft({ ...draft, fullPermissionArgs: e.target.value })} placeholder="--dangerously-skip-permissions" /></Field>
          <div className="profile-form-actions">
            <button className="settings-btn settings-btn-primary" disabled={!draft.name.trim() || !draft.command.trim()} onClick={() => void save()}>Save</button>
            <button className="settings-btn" onClick={() => { setApiKey(''); setDraft(null) }}>Cancel</button>
          </div>
          {secretError && <p className="settings-note settings-error" role="alert">{secretError}</p>}
        </div>
      )}
      {!draft && (
        <div className="profile-form-actions">
          <button className="settings-btn settings-btn-primary" onClick={() => open(emptyProvider(), false)}><Plus size={12} /> Add Provider</button>
          <button className="settings-btn" onClick={addLocalModels} title="Claude Code on models served by Yerel AI Studio or Ollama at 127.0.0.1:11434"><Cpu size={12} /> Add Local Models</button>
        </div>
      )}
      {!draft && (
        <p className="settings-note">
          Local Models runs Claude Code on a model served on this computer (Yerel AI Studio, or Ollama 0.14+). Start the server first; the first answer can take minutes on a laptop GPU.
        </p>
      )}
    </section>
  )
}
