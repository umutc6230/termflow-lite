import { create } from 'zustand'
import type { AgentLogin } from '../../../shared/types'

/**
 * Oturum acmis ajan hesaplari. Ajan taramasiyla birlikte (acilista ve pencere odak
 * alinca) yenilenir; sekme cubugu ve gecmis listesi hangi hesabin kullanildigini
 * buradan gosterir.
 */
interface AccountState {
  logins: AgentLogin[]
  refresh(): Promise<void>
}

export const useAccountStore = create<AccountState>((set) => ({
  logins: [],
  refresh: async () => {
    const logins = await window.termflow.files.agentAccounts().catch(() => [])
    set({ logins })
  }
}))
