import { mkdtemp, lstat, writeFile, mkdir } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { claudeHookEvent } from '../shared/agentHooks'
import { accountDirsWorthRemembering, claudeConfigDirs, linkClaudeAccount, rememberClaudeConfigDirs } from './claudeAccount'
import { normalizeAccountDirs } from './storage/SettingsStore'
import { claudeAccounts, missingAccountProfiles, nextClaudeAccount, parseClaudeLogin } from '../shared/claudeAccounts'

describe('linkClaudeAccount', () => {
  it('links projects and refuses a folder that has its own data', async () => {
    const base = await mkdtemp(join(tmpdir(), 'tfa-'))
    process.env.CLAUDE_CONFIG_DIR = join(base, 'default')
    const dir = join(base, 'acc')
    expect((await linkClaudeAccount(dir)).ok).toBe(true)
    expect((await lstat(join(dir, 'projects'))).isSymbolicLink()).toBe(true)
    expect((await linkClaudeAccount(dir)).ok).toBe(true)
    const other = join(base, 'acc2')
    await mkdir(join(other, 'projects'), { recursive: true })
    await writeFile(join(other, 'projects', 'x'), '1')
    expect((await linkClaudeAccount(other)).ok).toBe(false)
    expect((await linkClaudeAccount('relative')).ok).toBe(false)
    delete process.env.CLAUDE_CONFIG_DIR
  })
})

describe('claudeAccounts', () => {
  it('lists default claude and config-dir profiles only', () => {
    const list = claudeAccounts([
      { id: 'a', name: 'A', command: '', startupCommand: 'claude', env: { CLAUDE_CONFIG_DIR: 'C:\\x' } },
      { id: 'b', name: 'B', command: '', startupCommand: 'claude' },
      { id: 'c', name: 'C', command: '', startupCommand: 'codex', env: { CLAUDE_CONFIG_DIR: 'C:\\y' } }
    ]).map((p) => p.id)
    expect(list).toEqual(['claude', 'a'])
  })
})

describe('account detection', () => {
  it('parses a login and registers only unknown config folders', () => {
    expect(parseClaudeLogin({}, 'C:\\x')).toBeNull()
    const a = parseClaudeLogin({ oauthAccount: { emailAddress: 'a@b.c', billingType: 'stripe_subscription' } }, 'C:\\Users\\u\\.claude-two')!
    expect(a.email).toBe('a@b.c')
    const added = missingAccountProfiles([a, { email: 'd@e.f' }], [])
    expect(added).toHaveLength(1)
    expect(added[0].env).toEqual({ CLAUDE_CONFIG_DIR: 'C:\\Users\\u\\.claude-two' })
    expect(missingAccountProfiles([a], added)).toEqual([])
    expect(missingAccountProfiles([a], [{ id: 'x', name: 'x', command: '', env: { CLAUDE_CONFIG_DIR: 'c:\\users\\u\\.claude-two\\' } }])).toEqual([])
  })
})

describe('limit failover', () => {
  it('flags usage-limit failures and skips accounts that were limited recently', () => {
    expect(claudeHookEvent({ hook_event_name: 'StopFailure', error: 'rate_limit' })?.limit).toBe(true)
    expect(claudeHookEvent({ hook_event_name: 'StopFailure', error: 'server_error' })?.limit).toBeUndefined()
    const accounts = [{ id: 'claude', name: 'A', command: '' }, { id: 'b', name: 'B', command: '' }, { id: 'c', name: 'C', command: '' }]
    const limited = new Map([['b', 1000]])
    expect(nextClaudeAccount(accounts, 'claude', limited, 2000)?.id).toBe('c')
    expect(nextClaudeAccount(accounts, 'claude', new Map([['b', 1000], ['c', 1500]]), 2000)).toBeUndefined()
    expect(nextClaudeAccount(accounts, 'claude', limited, 1000 + 6 * 3600 * 1000)?.id).toBe('b')
  })
})

describe('claudeConfigDirs', () => {
  // Regresyon: ClaudeSwitch profilleri ev dizininin disinda duruyor, bu yuzden hesap
  // degisince diger profilin gecmisi listeden kayboluyordu.
  it('also finds the sibling profiles of CLAUDE_CONFIG_DIR, and ignores unrelated folders', async () => {
    const base = await mkdtemp(join(tmpdir(), 'tfp-'))
    const profiles = join(base, 'profiles')
    await mkdir(join(profiles, 'hesap-1', 'projects'), { recursive: true })
    await mkdir(join(profiles, 'hesap-2', 'projects'), { recursive: true })
    await mkdir(join(profiles, 'cache'), { recursive: true }) // projects yok: hesap degil
    const previous = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = join(profiles, 'hesap-1')
    try {
      const dirs = claudeConfigDirs().map((dir) => dir.toLowerCase())
      expect(dirs).toContain(join(profiles, 'hesap-1').toLowerCase())
      expect(dirs).toContain(join(profiles, 'hesap-2').toLowerCase())
      expect(dirs).not.toContain(join(profiles, 'cache').toLowerCase())
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = previous
    }
  })

  // Regresyon: ClaudeSwitch kurulu ama CLAUDE_CONFIG_DIR tanimli degilken (normal
  // masaustu oturumu) profiller hic taranmiyordu, yalniz ~/.claude gorunuyordu.
  it('finds switcher profiles without CLAUDE_CONFIG_DIR', async () => {
    const home = await mkdtemp(join(tmpdir(), 'tfs-'))
    const profiles = join(home, 'AppData', 'Local', 'ClaudeSwitch', 'profiles')
    await mkdir(join(profiles, 'hesap-1', 'projects'), { recursive: true })
    await mkdir(join(profiles, 'hesap-2', 'projects'), { recursive: true })
    await mkdir(join(profiles, 'cache'), { recursive: true }) // projects yok: hesap degil
    const previous = process.env.CLAUDE_CONFIG_DIR
    delete process.env.CLAUDE_CONFIG_DIR
    try {
      const dirs = claudeConfigDirs(home).map((dir) => dir.toLowerCase())
      expect(dirs).toContain(join(profiles, 'hesap-1').toLowerCase())
      expect(dirs).toContain(join(profiles, 'hesap-2').toLowerCase())
      expect(dirs).not.toContain(join(profiles, 'cache').toLowerCase())
      // Ev disinda durduklari icin ayarlarda hatirlanirlar.
      expect(accountDirsWorthRemembering(home).map((d) => d.toLowerCase())).toContain(join(profiles, 'hesap-2').toLowerCase())
    } finally {
      if (previous !== undefined) process.env.CLAUDE_CONFIG_DIR = previous
    }
  })

  // Sahte bir home verildiginde (testler) env'deki gercek klasore sizmaz.
  it('ignores CLAUDE_CONFIG_DIR when asked about another home', async () => {
    const home = await mkdtemp(join(tmpdir(), 'tfh-'))
    await mkdir(join(home, '.claude-work'), { recursive: true })
    const previous = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = join(home, 'baska-yer')
    try {
      expect(claudeConfigDirs(home).map((d) => d.toLowerCase()).sort())
        .toEqual([join(home, '.claude').toLowerCase(), join(home, '.claude-work').toLowerCase()])
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = previous
    }
  })
})

describe('remembered account folders', () => {
  // CLAUDE_CONFIG_DIR kalici degil; ayarda hatirlanan klasor degisken olmadan da taranir.
  it('scans a remembered folder that has projects, and skips a stale one', async () => {
    const base = await mkdtemp(join(tmpdir(), 'tfr-'))
    const live = join(base, 'hesap-2')
    await mkdir(join(live, 'projects'), { recursive: true })
    const stale = join(base, 'silinmis')
    const previous = process.env.CLAUDE_CONFIG_DIR
    delete process.env.CLAUDE_CONFIG_DIR
    try {
      rememberClaudeConfigDirs([live, stale, 'goreli/yol'])
      const dirs = claudeConfigDirs().map((dir) => dir.toLowerCase())
      expect(dirs).toContain(live.toLowerCase())
      expect(dirs).not.toContain(stale.toLowerCase())
    } finally {
      rememberClaudeConfigDirs([])
      if (previous !== undefined) process.env.CLAUDE_CONFIG_DIR = previous
    }
  })

  it('remembers only the account folders outside the home directory', async () => {
    const home = await mkdtemp(join(tmpdir(), 'tfw-'))
    await mkdir(join(home, '.claude-work', 'projects'), { recursive: true })
    expect(accountDirsWorthRemembering(home)).toEqual([])
  })
})

describe('normalizeAccountDirs', () => {
  it('keeps absolute paths once and drops the rest', () => {
    const a = join(tmpdir(), 'hesap-a')
    const b = join(tmpdir(), 'hesap-b')
    expect(normalizeAccountDirs([a, a.toUpperCase(), ' ', 'goreli/yol', 42, b])).toEqual([a, b])
    expect(normalizeAccountDirs('hayir')).toEqual([])
    expect(normalizeAccountDirs(Array.from({ length: 30 }, (_, i) => join(tmpdir(), `d${i}`)))).toHaveLength(20)
  })
})
