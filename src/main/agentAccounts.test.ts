import { describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { codexLogin, emailFromIdToken } from './agentAccounts'

/** Imzasiz, yalniz payload'i onemli olan bir JWT uretir (test verisi, gercek token degil). */
function fakeIdToken(payload: object): string {
  return `header.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.signature`
}

describe('emailFromIdToken', () => {
  it('reads the email out of the payload', () => {
    expect(emailFromIdToken(fakeIdToken({ email: 'kisi@ornek.com', sub: 'x' }))).toBe('kisi@ornek.com')
  })

  it('returns undefined instead of throwing on junk', () => {
    for (const value of [undefined, '', 'tek-parca', 'a.bozuk-base64!.c', fakeIdToken({ sub: 'eposta yok' })]) {
      expect(emailFromIdToken(value)).toBeUndefined()
    }
  })
})

describe('codexLogin', () => {
  it('reads the account and never returns a token', async () => {
    const home = await mkdtemp(join(tmpdir(), 'tfc-'))
    await mkdir(join(home, '.codex'), { recursive: true })
    await writeFile(join(home, '.codex', 'auth.json'), JSON.stringify({
      auth_mode: 'chatgpt',
      OPENAI_API_KEY: 'sk-gizli',
      tokens: { id_token: fakeIdToken({ email: 'kisi@ornek.com' }), access_token: 'gizli' }
    }))
    const login = await codexLogin(home)
    expect(login).toEqual({ agent: 'codex', email: 'kisi@ornek.com', billing: 'chatgpt' })
    expect(JSON.stringify(login)).not.toContain('gizli')
  })

  it('is null when Codex is not signed in', async () => {
    expect(await codexLogin(await mkdtemp(join(tmpdir(), 'tfc-')))).toBeNull()
  })
})
