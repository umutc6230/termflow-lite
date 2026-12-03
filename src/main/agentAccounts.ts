import { readFile } from 'fs/promises'
import { homedir } from 'os'
import { join } from 'path'
import type { AgentLogin } from '../shared/types'
import { detectClaudeLogins } from './claudeAccount'

/**
 * Codex oturum acmis hesabi `~/.codex/auth.json`'daki id_token'in icinde tasiyor.
 * Yalniz JWT'nin payload bolumu cozulur (imza dogrulanmaz, gerek yok: dosya zaten
 * kullanicinin kendi diskinde) ve hicbir token degeri okunup saklanmaz.
 */
export function emailFromIdToken(token: unknown): string | undefined {
  if (typeof token !== 'string') return undefined
  const payload = token.split('.')[1]
  if (!payload) return undefined
  try {
    const json = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { email?: unknown }
    return typeof json.email === 'string' && json.email ? json.email : undefined
  } catch {
    return undefined
  }
}

export async function codexLogin(home = homedir()): Promise<AgentLogin | null> {
  try {
    const auth = JSON.parse(await readFile(join(home, '.codex', 'auth.json'), 'utf8')) as {
      tokens?: { id_token?: unknown }
      auth_mode?: unknown
    }
    const email = emailFromIdToken(auth.tokens?.id_token)
    if (!email) return null
    return { agent: 'codex', email, ...(typeof auth.auth_mode === 'string' ? { billing: auth.auth_mode } : {}) }
  } catch {
    return null
  }
}

/** Bu bilgisayarda oturum acmis ajan hesaplari: her Claude hesap klasoru + Codex. */
export async function agentLogins(home = homedir()): Promise<AgentLogin[]> {
  const [claude, codex] = await Promise.all([detectClaudeLogins(home), codexLogin(home)])
  const logins: AgentLogin[] = claude.map((login) => ({ agent: 'claude' as const, ...login }))
  if (codex) logins.push(codex)
  return logins
}
