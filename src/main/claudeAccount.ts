import { existsSync, readdirSync } from 'fs'
import { lstat, mkdir, readdir, readFile, rmdir, symlink } from 'fs/promises'
import { homedir } from 'os'
import { dirname, isAbsolute, join, normalize } from 'path'
import { CLAUDE_CONFIG_ENV, parseClaudeLogin, type ClaudeLogin } from '../shared/claudeAccounts'

/** Folders shared with the default account so a session started there can be resumed here. */
const SHARED = ['projects', 'skills']

export const defaultClaudeDir = (): string => process.env[CLAUDE_CONFIG_ENV] || join(homedir(), '.claude')

/**
 * Bu bilgisayardaki butun Claude config klasorleri: varsayilan (ya da
 * CLAUDE_CONFIG_DIR) + `~/.claude*` kardesleri + CLAUDE_CONFIG_DIR'in yanindaki
 * diger hesap klasorleri. Ikinci hesapla acilmis bir sekmenin dokumu/alt ajanlari
 * varsayilan klasorde degil, kendi klasorundedir.
 *
 * Son madde ClaudeSwitch gibi hesap degistiricileri icin: onlar profilleri ev
 * dizininin disinda tutuyor (`AppData/Local/ClaudeSwitch/profiles/hesap-1`), bu
 * yuzden yalniz o an secili profil gorunuyordu ve hesap degisince gecmis
 * kayboluyordu. Kardes klasor ancak icinde `projects` varsa hesap sayilir, boylece
 * ilgisiz klasorler listeye girmez.
 */
/**
 * Hesap degistiricilerin profil kokleri. ClaudeSwitch her hesabi
 * `%LOCALAPPDATA%/ClaudeSwitch/profiles/<hesap>` altinda tutuyor; ev dizininin
 * disinda oldugu icin `~/.claude*` taramasina takilmiyordu ve o hesaplarin
 * gecmisi uygulamada hic gorunmuyordu (CLAUDE_CONFIG_DIR yalniz ClaudeSwitch'in
 * kendi baslattigi kabukta tanimli oldugundan oradan da yakalanmiyordu).
 */
function switcherProfileRoots(home: string): string[] {
  // Env yalniz gercek ev dizini icin: test sahte bir home verince oraya sizmasin.
  const localAppData = home === homedir() && process.env.LOCALAPPDATA
    ? process.env.LOCALAPPDATA
    : join(home, 'AppData', 'Local')
  return [join(localAppData, 'ClaudeSwitch', 'profiles')]
}

export function claudeConfigDirs(home = homedir()): string[] {
  // Env yalniz gercek ev dizini icin gecerli: test sahte bir home verince oraya sizmasin.
  const configured = home === homedir() ? process.env[CLAUDE_CONFIG_ENV] : undefined
  const dirs = [configured || join(home, '.claude')]
  const remembered = home === homedir() ? rememberedDirs : []
  const same = (a: string, b: string): boolean => a.replace(/[\/]+$/, '').toLowerCase() === b.replace(/[\/]+$/, '').toLowerCase()
  const add = (dir: string): void => { if (!dirs.some((known) => same(known, dir))) dirs.push(dir) }
  try {
    for (const entry of readdirSync(home, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith('.claude')) add(join(home, entry.name))
    }
  } catch {
    // Home okunamadi: varsayilan klasorle devam.
  }
  if (configured) {
    const parent = dirname(configured)
    try {
      for (const entry of readdirSync(parent, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const dir = join(parent, entry.name)
        if (existsSync(join(dir, 'projects'))) add(dir)
      }
    } catch {
      // Profil klasorunun ustu okunamadi: secili profille devam.
    }
  }
  for (const root of switcherProfileRoots(home)) {
    try {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (entry.isDirectory() && existsSync(join(root, entry.name, 'projects'))) add(join(root, entry.name))
      }
    } catch {
      // Degistirici kurulu degil ya da kok okunamadi.
    }
  }
  // Ayarlarda hatirlananlar en sona: silinmis bir klasor listeyi sismesin.
  for (const dir of remembered) if (existsSync(join(dir, 'projects'))) add(dir)
  return dirs
}

/**
 * Ayarlardaki `claudeAccountDirs` burada tutulur: `claudeConfigDirs` ayar deposuna
 * erisemiyor (dort yerden senkron cagriliyor), bu yuzden main baslangicta bir kez
 * buraya veriyor ve ayar degistikce yeniliyor.
 */
let rememberedDirs: string[] = []

export function rememberClaudeConfigDirs(dirs: readonly string[]): void {
  rememberedDirs = dirs.filter((dir) => typeof dir === 'string' && isAbsolute(dir))
}

/**
 * Bulunan hesap klasorlerinden hatirlanmaya deger olanlar: ev dizininin disinda
 * duranlar. `~/.claude*` her acilista zaten taraniyor, onlari kaydetmek gereksiz.
 */
export function accountDirsWorthRemembering(home = homedir()): string[] {
  return claudeConfigDirs(home).filter((dir) => dirname(dir).toLowerCase() !== home.toLowerCase())
}

export function suggestAccountDir(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'account'
  return join(homedir(), `.claude-${slug}`)
}

/** Creates the config folder and junctions `projects`/`skills` to the default account's. Never deletes user data. */
export async function linkClaudeAccount(configDir: string): Promise<{ ok: boolean; error?: string }> {
  if (!isAbsolute(configDir)) return { ok: false, error: 'The Claude config folder must be an absolute path.' }
  const dir = normalize(configDir)
  const source = defaultClaudeDir()
  if (dir.toLowerCase() === normalize(source).toLowerCase()) return { ok: true }
  try {
    await mkdir(dir, { recursive: true })
    for (const name of SHARED) {
      const from = join(source, name)
      const to = join(dir, name)
      await mkdir(from, { recursive: true })
      const existing = await lstat(to).catch(() => null)
      if (existing?.isSymbolicLink()) continue
      if (existing) {
        if (!existing.isDirectory() || (await readdir(to)).length > 0) return { ok: false, error: `${to} already has its own ${name}; move or delete it so it can be shared.` }
        await rmdir(to)
      }
      await symlink(from, to, 'junction')
    }
    return { ok: true }
  } catch (e) {
    return { ok: false, error: `Could not prepare the account folder: ${(e as Error).message}` }
  }
}

async function readLogin(file: string, configDir?: string): Promise<ClaudeLogin | null> {
  try { return parseClaudeLogin(JSON.parse(await readFile(file, 'utf8')), configDir) } catch { return null }
}

/**
 * Bu bilgisayarda giris yapilmis Claude abonelikleri: varsayilan `~/.claude.json`
 * ve `claudeConfigDirs`'in buldugu her hesap klasorunun kendi `.claude.json`'i
 * (hesap degistirici profilleri dahil, yoksa yalniz o an secili hesap gorunurdu).
 */
export async function detectClaudeLogins(home = homedir()): Promise<ClaudeLogin[]> {
  const found: ClaudeLogin[] = []
  const main = await readLogin(join(home, '.claude.json'))
  if (main) found.push(main)
  for (const dir of claudeConfigDirs(home)) {
    const login = await readLogin(join(dir, '.claude.json'), dir)
    if (login) found.push(login)
  }
  return found
}
