import { _electron as electron, chromium, expect, test } from '@playwright/test'
import type { Browser, ElectronApplication, Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * Phone History: every agent session on the computer, searchable, continued with
 * the same agent (resume) or another one (handover). Session folders point at a
 * temp home with made-up Claude/Codex sessions, and the agents are stand-in scripts
 * that print what they were started with, so no real CLI or model runs.
 */

let app: ElectronApplication
let win: Page
let browser: Browser
let phone: Page
let root = ''
const port = 41000 + Math.floor(Math.random() * 9000)
const CLAUDE_ID = '11111111-2222-3333-4444-555555555555'

const jsonl = (file: string, lines: unknown[]): void => writeFileSync(file, lines.map((line) => JSON.stringify(line)).join('\n'), 'utf8')

test.skip(process.platform !== 'win32', 'stand-in agents are .cmd scripts')

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'termflow-e2e-history-'))
  const home = join(root, 'home')
  const project = join(root, 'shop')
  const bin = join(root, 'bin')
  const userData = join(root, 'user-data')
  for (const dir of [project, bin, userData]) mkdirSync(dir, { recursive: true })

  // A Claude session whose first turn starts with an injected reminder, plus its subagent transcript.
  const claudeDir = join(home, '.claude', 'projects', 'C--shop')
  mkdirSync(join(claudeDir, CLAUDE_ID, 'subagents'), { recursive: true })
  jsonl(join(claudeDir, `${CLAUDE_ID}.jsonl`), [
    { type: 'user', sessionId: CLAUDE_ID, cwd: project, timestamp: new Date().toISOString(), message: { role: 'user', content: [
      { type: 'text', text: '<system-reminder>You are operating in a git worktree.</system-reminder>' },
      { type: 'text', text: 'Fix the login page' }
    ] } },
    { type: 'assistant', sessionId: CLAUDE_ID, message: { role: 'assistant', content: [{ type: 'text', text: 'The form now validates the email.' }] } }
  ])
  jsonl(join(claudeDir, CLAUDE_ID, 'subagents', 'agent-1.jsonl'), [
    { type: 'user', sessionId: CLAUDE_ID, cwd: project, message: { role: 'user', content: 'Fix the login page' } }
  ])
  const codexDir = join(home, '.codex', 'sessions', '2026', '11', '05')
  mkdirSync(codexDir, { recursive: true })
  jsonl(join(codexDir, 'rollout-1.jsonl'), [
    { type: 'session_meta', payload: { id: 'codex-1', cwd: project } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Add API tests' }] } }
  ])

  for (const name of ['claude', 'codex']) {
    // npm-style shim: TermFlow runs the Node entry point it names, never the .cmd itself.
    writeFileSync(join(bin, `${name}.js`), `console.log('STARTED-${name} ' + process.argv.slice(2).join(' ')); setTimeout(() => {}, 60000)\n`)
    writeFileSync(join(bin, `${name}.cmd`), `@node "%~dp0\\${name}.js" %*\r\n`)
  }
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({
    gpuAcceleration: 'off', motion: 'off', showTips: false, closeToTray: false, confirmBeforeClose: false, restoreSession: false,
    agentHooks: false, defaultAgentPermissionMode: 'workspace',
    remote: { enabled: true, port },
    profiles: [
      { id: 'fake-claude', name: 'Test Claude', command: join(bin, 'claude.cmd') },
      { id: 'fake-codex', name: 'Test Codex', command: join(bin, 'codex.cmd') }
    ]
  }))
  app = await electron.launch({
    args: ['.', '--no-sandbox'],
    env: { ...process.env, TERMFLOW_E2E_AGENT_HOME: home, TERMFLOW_E2E: '1', TERMFLOW_E2E_USER_DATA: userData, TERMFLOW_E2E_REMOTE_HOST: '127.0.0.1' }
  })
  win = await app.firstWindow()
  await win.waitForSelector('.terminal-host .xterm')
  await expect.poll(() => win.evaluate(() => window.termflow.remote.status().then((s) => s.state))).toBe('running')
  browser = await chromium.launch({ channel: 'msedge' })
  phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 })
  const pairing = await win.evaluate(() => window.termflow.remote.pair())
  await phone.goto(pairing.url)
  await expect(phone.locator('.home-title')).toBeVisible({ timeout: 15_000 })
})

test.afterEach(async () => {
  await browser?.close()
  if (app) await app.close()
  rmSync(root, { recursive: true, force: true })
})

const phoneText = (): Promise<string> => phone.evaluate(() => document.querySelector('.term-host .xterm-rows')?.textContent ?? '')

test('History lists every session cleanly, searches, and continues with the same or another agent', async () => {
  await phone.locator('.home-tile', { hasText: 'History' }).click()
  const rows = phone.locator('.row.clickable')
  await expect(rows.filter({ hasText: 'Fix the login page' })).toHaveCount(1, { timeout: 30_000 })
  await expect(rows.filter({ hasText: 'Add API tests' })).toHaveCount(1)
  await expect(phone.getByText('system-reminder')).toHaveCount(0)

  await phone.getByLabel('Search sessions').fill('login page')
  await expect(rows).toHaveCount(1)
  await phone.screenshot({ path: 'test-results/remote-history.png' })

  // Same agent: the conversation itself is resumed.
  await rows.first().click()
  await expect(phone.getByText('Continue session')).toBeVisible()
  await expect(phone.getByLabel('Continue with')).toHaveValue('fake-claude')
  await phone.getByRole('button', { name: 'Resume in a new tab' }).click()
  await expect.poll(phoneText, { timeout: 20_000 }).toContain(`STARTED-claude`)
  await expect.poll(phoneText).toContain(`--resume ${CLAUDE_ID}`)

  // Another agent: a handover prompt from the last messages, shown before starting.
  await phone.getByRole('button', { name: 'Agents', exact: true }).click()
  await phone.locator('.home-link', { hasText: 'All history' }).click()
  await rows.filter({ hasText: 'Fix the login page' }).click()
  await phone.getByLabel('Continue with').selectOption('fake-codex')
  await phone.getByRole('button', { name: 'Prepare handover' }).click()
  const prompt = phone.getByLabel('Handover prompt')
  await expect(prompt).toHaveValue(/Continue this task from claude.*Fix the login page.*validates the email/)
  await expect(prompt).not.toHaveValue(/system-reminder/)
  await phone.screenshot({ path: 'test-results/remote-history-handover.png' })
  await phone.getByRole('button', { name: 'Start Test Codex' }).click()
  await expect.poll(phoneText, { timeout: 20_000 }).toContain('STARTED-codex')
  await expect.poll(phoneText).toContain('Continue this task from claude')
  await expect.poll(() => win.locator('.tab').count()).toBeGreaterThanOrEqual(3)
})
