import { ipcMain } from 'electron'
import { IPC } from '../../shared/ipc'
import type { ProviderSecretStore } from '../storage/ProviderSecretStore'
import { listProviderModels } from '../providerModels'
import { fetchLinearIssues, LINEAR_SECRET_ID } from '../linear'

function validProviderId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value)
}

export function registerProviderSecretsIpc(store: ProviderSecretStore): void {
  ipcMain.handle(IPC.PROVIDER_SECRET_HEALTH, (_event, id: unknown) => validProviderId(id) ? store.status(id) : 'missing')
  ipcMain.handle(IPC.PROVIDER_SECRET_STATUS, (_event, providerId: unknown) =>
    validProviderId(providerId) && store.has(providerId))

  ipcMain.handle(IPC.PROVIDER_SECRET_SET, (_event, providerId: unknown, secret: unknown) => {
    if (!validProviderId(providerId) || typeof secret !== 'string' || !secret.trim() || secret.length > 8192) {
      throw new Error('Invalid provider credential')
    }
    store.set(providerId, secret.trim())
    return true
  })

  ipcMain.handle(IPC.PROVIDER_SECRET_DELETE, (_event, providerId: unknown) => {
    if (validProviderId(providerId)) store.delete(providerId)
  })

  ipcMain.handle(IPC.LINEAR_ISSUES, (_event, filter: unknown, search: unknown) =>
    fetchLinearIssues(
      store.get(LINEAR_SECRET_ID),
      filter === 'mine' || filter === 'done' ? filter : 'open',
      typeof search === 'string' ? search : ''
    ))

  // The stored key is used here in the main process only; the renderer never sees it.
  ipcMain.handle(IPC.PROVIDER_MODELS, (_event, baseUrl: unknown, providerId: unknown) => {
    if (typeof baseUrl !== 'string' || baseUrl.length > 2048) throw new Error('Invalid Base URL')
    return listProviderModels(baseUrl, validProviderId(providerId) ? store.get(providerId) : undefined)
  })
}
