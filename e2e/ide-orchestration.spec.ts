import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { execFileSync } from 'child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { request } from 'http'
import { tmpdir } from 'os'
import { delimiter, join } from 'path'

/**
 * Orchestration (docs/agent-ide/orchestration.md), IDE build only (`npm run test:e2e:ide`).
 * A fake `opencode` CLI on PATH stands in for the real agent: the local API queues the task, the agent writes a
 * file in its own worktree, the check passes, the Delegated panel shows it and Discard removes the worktree.
 */

let app: ElectronApplication
let win: Page
let folder = ''
let repo = ''

const FAKE_AGENT = `
const fs = require('fs'), path = require('path')
const args = process.argv.slice(2)
if (args[0] === 'models') {
  console.log('opencode/demo-free')
  console.log(JSON.stringify({ cost: { input: 0, output: 0 } }))
  process.exit(0)
}
if (args[0] !== 'run' || !args.includes('--dir')) process.exit(1)
const dir = args[args.indexOf('--dir') + 1]
if (args.includes('Export a function that converts minutes to seconds.')) {
  fs.writeFileSync(path.join(dir, 'seconds.js'), 'module.exports = minutes => minutes * 60')
  console.log(JSON.stringify({type:'text',part:{type:'text',text:'Added seconds.js'}}))
  process.exit(0)
}
fs.writeFileSync(path.join(dir, 'delegated.txt'), 'hello')
fs.writeFileSync(path.join(process.env.FAKE_LOG_DIR, 'args.json'), JSON.stringify(args))
console.log(JSON.stringify({ type: 'text', part: { type: 'text', text: 'Wrote delegated.txt' } }))
console.log(JSON.stringify({ type: 'step_finish', part: { type: 'step-finish', cost: 0, tokens: { total: 42 } } }))
`

function fakeOpencode(bin: string): void {
  writeFileSync(join(bin, 'fake-opencode.js'), FAKE_AGENT)
  if (process.platform === 'win32') {
    // npm-style shim: TermFlow resolves it to node + the script, never runs it through cmd.
    writeFileSync(join(bin, 'opencode.cmd'), '@node "%~dp0\\fake-opencode.js" %*\r\n')
  } else {
    writeFileSync(join(bin, 'opencode'), `#!/usr/bin/env node\n${FAKE_AGENT}`)
    chmodSync(join(bin, 'opencode'), 0o755)
  }
}

function api(method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; json: Record<string, any> }> {
  const endpoint = JSON.parse(readFileSync(join(folder, 'user-data', 'orchestration', 'endpoint.json'), 'utf8')) as { url: string; token: string }
  const url = new URL(path, endpoint.url)
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: url.port, path: url.pathname + url.search, method, headers: { 'x-termflow-token': endpoint.token, 'content-type': 'application/json' } }, (res) => {
      let text = ''
      res.on('data', (chunk) => { text += chunk })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, json: JSON.parse(text || '{}') }))
    })
    req.on('error', reject)
    req.end(body === undefined ? undefined : JSON.stringify(body))
  })
}

test.beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'termflow-e2e-orch-'))
  const bin = join(folder, 'bin')
  mkdirSync(bin)
  mkdirSync(join(folder, 'user-data'))
  mkdirSync(join(folder, 'logs'))
  fakeOpencode(bin)
  const gemini = "require('fs').writeFileSync('seconds.js','module.exports = function seconds(m) { return m * 60 }');console.log('Alternative complete')"
  if (process.platform === 'win32') {
    writeFileSync(join(bin,'fixture.js'),gemini)
    writeFileSync(join(bin,'gemini.cmd'),'@node "%~dp0\\fixture.js" %*\r\n')
  } else {
    writeFileSync(join(bin,'gemini'),'#!/usr/bin/env node\n'+gemini)
    chmodSync(join(bin,'gemini'),0o755)
  }
  repo = join(folder, 'app')
  execFileSync('git', ['init', '-q', repo])
  writeFileSync(join(repo, 'README.md'), 'hi\n')
  execFileSync('git', ['add', '.'], { cwd: repo })
  execFileSync('git', ['-c', 'user.email=e2e@t', '-c', 'user.name=e2e', 'commit', '-qm', 'init'], { cwd: repo })
  const restore = test.info().title.includes('previous session')
  if (restore) {
    mkdirSync(join(folder,'user-data','scrollback'))
    writeFileSync(join(folder,'user-data','scrollback','demo.txt'),'Tests failed: 1 assertion')
    writeFileSync(join(folder,'user-data','session.json'), JSON.stringify({
      version:1, activeTabId:'demo', tabs:[{id:'demo',title:'Build tests',profileId:process.platform === 'win32' ? 'powershell' : 'bash', previousExit:1}]
    }))
  }
  writeFileSync(join(folder, 'user-data', 'settings.json'), JSON.stringify({
    gpuAcceleration: 'off', motion: 'off', showTips: false, closeToTray: false, confirmBeforeClose: false, restoreSession: restore, restoreScrollback: restore,
    uiMode: 'ide', uiModeChosen: true,
    orchestration: { enabled: true, maxConcurrent: 2, timeoutMinutes: 10, claudeThreshold: 70, targets: { gemini: { enabled: true, model: '', permissionMode: 'workspace' }, opencode: { enabled: true, model: 'opencode/demo-free' } } }
  }))
  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
  app = await electron.launch({
    args: ['.', '--no-sandbox'],
    env: { ...process.env, [pathKey]: `${bin}${delimiter}${process.env[pathKey] ?? ''}`, FAKE_LOG_DIR: join(folder, 'logs'), TERMFLOW_E2E: '1', TERMFLOW_E2E_AGENT_HOME: folder, TERMFLOW_E2E_USER_DATA: join(folder, 'user-data') }
  })
  win = await app.firstWindow()
  await expect(win.locator('.app.ui-ide')).toBeVisible({ timeout: 30_000 })
})

test.afterEach(async () => {
  if (app) await app.close()
  rmSync(folder, { recursive: true, force: true })
})

test('a delegated task runs in its own worktree, shows up in the Delegated panel and is discarded', async () => {
  await expect.poll(() => existsSync(join(folder, 'user-data', 'orchestration', 'endpoint.json')), { timeout: 15_000 }).toBe(true)

  // Settings > Orchestration lists the fake OpenCode as installed and running.
  await win.keyboard.press('Control+,')
  await win.locator('.settings-nav-item', { hasText: 'Orchestration' }).click()
  await expect(win.locator('.memory-status', { hasText: 'Running' })).toBeVisible()
  await expect(win.locator('.orchestration-target .profile-row', { hasText: 'OpenCode' })).toContainText('Installed')
  const permissions = win.getByRole('combobox', { name: 'OpenCode permissions' })
  await expect(permissions.locator('option[value="workspace"]')).toBeDisabled()
  await expect(permissions.locator('option[value="edits"]')).toBeDisabled()
  await expect(permissions.locator('option[value="safe"]')).toBeEnabled()
  if (process.platform === 'win32') {
    const codex = win.getByRole('combobox', { name: 'Codex permissions' })
    if (await codex.count()) await expect(codex.locator('option[value="workspace"]')).toBeDisabled()
  }
  await permissions.selectOption('safe')
  await expect(win.getByText('Safe mode blocks delegation.', { exact: true }).first()).toBeVisible()
  await permissions.selectOption('')
  await expect(permissions).toHaveValue('')
  await permissions.scrollIntoViewIfNeeded()
  await win.locator('.orchestration-target').filter({ has: permissions }).screenshot({ path: 'output/orchestration-review.png' })
  await win.getByRole('button', { name: 'Back to app' }).click()

  const agents = await api('GET', '/v1/agents')
  expect(agents.status).toBe(200)
  expect(agents.json.report).toContain('- opencode · OpenCode · opencode/demo-free · FREE')

  const check = `node -e "process.exit(require('fs').readFileSync('delegated.txt','utf8')==='hello'?0:1)"`
  const created = await api('POST', '/v1/tasks', { agent: 'opencode', prompt: 'Write delegated.txt', cwd: repo, check_command: check, requested_by: 'e2e' })
  expect(created.status).toBe(201)
  const id = created.json.task.id as string

  const done = await api('GET', `/v1/tasks/${id}?wait=30&full_diff=1`)
  expect(done.json.task.error).toBeUndefined()
  expect(done.json.task).toMatchObject({ status: 'done', changedFiles: ['delegated.txt'], lastMessage: 'Wrote delegated.txt', tokens: 42, check: { code: 0 } })
  expect(done.json.diff).toContain('+hello')
  // The agent got the worktree and the model explicitly; the user's checkout is untouched.
  const args = JSON.parse(readFileSync(join(folder, 'logs', 'args.json'), 'utf8')) as string[]
  expect(args.slice(0, 5)).toEqual(['run', '--dir', done.json.task.worktreePath, '-m', 'opencode/demo-free'])
  expect(existsSync(join(repo, 'delegated.txt'))).toBe(false)
  expect(execFileSync('git', ['branch', '--list', `deleg/${id}`], { cwd: repo }).toString()).toContain(`deleg/${id}`)

  await win.getByRole('tab', { name: 'Delegated' }).click()
  const row = win.locator('.delegated-task').filter({ has: win.getByText('Write delegated.txt', { exact: true }) })
  await expect(row).toContainText('done')
  await expect(row).toContainText('1 file')
  await row.locator('.delegated-head').click()
  await expect(row.getByRole('button', { name: 'Copy apply command' })).toBeVisible()
  await expect(row).toContainText('From e2e')
  await row.screenshot({ path: 'output/delegated-review.png' })
  await win.getByRole('button', { name: 'Task center' }).click()
  const desk = win.getByRole('dialog', { name: 'Task center' })
  await expect(desk.getByRole('button', { name: 'New task' })).toBeEnabled()
  await desk.getByRole('button', { name: 'View diff' }).click()
  await expect(desk).toContainText('+hello')
  await desk.screenshot({ path: 'output/desk-inbox.png' })
  await desk.getByRole('button', { name: 'Project', exact: true }).click()
  await desk.getByLabel('Daily USD').fill('4')
  await desk.getByRole('button', { name: 'Save project' }).click()
  await expect(desk).toContainText('Project defaults saved')
  await desk.locator('main').evaluate(node => node.scrollTop = 0)
  await desk.screenshot({ path: 'output/desk-project.png' })
  await desk.getByRole('button', { name: 'Cleanup' }).click()
  await desk.getByRole('button', { name: 'Measure' }).click()
  await expect(desk).toContainText('0 local changes')
  await desk.getByRole('button', { name: 'Timeline' }).click()
  await expect(desk).toContainText('delegated.txt')
  await desk.getByRole('button', { name: 'Inbox' }).click()
  await desk.getByRole('button', { name: 'Archive', exact: true }).last().click()
  await desk.locator('nav').getByRole('button', { name: 'Archive' }).click()
  await desk.getByRole('button', { name: 'Restore' }).click()
  await desk.getByRole('button', { name: 'New task' }).click()
  await desk.getByLabel('Instructions').fill('Export a function that converts minutes to seconds.')
  await desk.getByRole('combobox', { name: 'Agent', exact: true }).selectOption('opencode')
  await desk.getByRole('checkbox', { name:'Gemini CLI' }).check()
  await desk.getByLabel('Verification command').fill('node --check seconds.js')
  await desk.screenshot({ path: 'output/desk-launch.png' })
  await desk.getByRole('button', { name: 'Run comparison' }).click()
  await expect(desk.getByText('Checks passed', {exact:false})).toHaveCount(2,{timeout:30000})
  for (const button of await desk.getByRole('button', {name:'View diff'}).all()) await button.click()
  await expect(desk).toContainText('module.exports')
  await desk.screenshot({path:'output/desk-compare.png'})
  await desk.getByRole('button', {name:'Accept',exact:true}).first().click()
  await expect(desk).toContainText('Accepted for review')
  await desk.locator('nav').getByRole('button', { name: /Conflicts/ }).click()
  await expect(desk).toContainText('seconds.js')
  await desk.getByRole('button', { name: 'Check overlapping lines' }).first().click()
  await expect(desk).toContainText('seconds.js (new content)')
  await desk.screenshot({ path:'output/desk-conflicts.png' })
  await desk.getByRole('button', { name: 'Close task center' }).click()
  await row.getByRole('button', { name: 'Discard' }).click()
  await row.getByRole('button', { name: 'Click again to delete' }).click()
  await expect(win.locator('.delegated-task')).toHaveCount(2)
  await win.getByRole('button', { name: 'Automations', exact: true }).click()
  const audit = win.getByRole('button', { name: /Daily repo audit/ })
  await expect(audit).toContainText('Every day at 09:00')
  await audit.screenshot({ path: 'output/audit-review.png' })
  expect(existsSync(done.json.task.worktreePath)).toBe(false)
  expect(execFileSync('git', ['branch', '--list', `deleg/${id}`], { cwd: repo }).toString().trim()).toBe('')
})

test('the API refuses bad requests and Orchestration stays out of the Terminal layout', async () => {
  await expect.poll(() => existsSync(join(folder, 'user-data', 'orchestration', 'endpoint.json')), { timeout: 15_000 }).toBe(true)
  expect((await api('POST', '/v1/tasks', { agent: 'opencode', prompt: 'x', cwd: folder })).json.error).toContain('Not inside a git repository')
  expect((await api('POST', '/v1/tasks', { agent: 'unknown-test-agent', prompt: 'x', cwd: repo })).json.error).toContain('Unknown agent')

  await expect(win.locator('.app')).toHaveClass(/ui-ide/)
  await win.keyboard.press('Control+Shift+I')
  await expect(win.locator('.app')).not.toHaveClass(/ui-ide/)
  await win.keyboard.press('Control+,')
  await expect(win.locator('.settings-nav-item', { hasText: 'Memory' })).toBeVisible()
  await expect(win.locator('.settings-nav-item', { hasText: 'Orchestration' })).toHaveCount(0)
})

test('previous session shows saved output and the last exit without replaying a command', async () => {
  await win.keyboard.press('Control+,')
  await win.locator('.settings-nav-item', { hasText: 'Terminal' }).first().click()
  await win.getByRole('button', { name: 'View previous session' }).click()
  const recovery = win.getByRole('dialog', { name: 'Previous session' })
  await expect(recovery).toContainText('Last command exit 1')
  await recovery.getByRole('button', { name: 'View output' }).click()
  await expect(recovery).toContainText('Tests failed: 1 assertion')
  await recovery.screenshot({path:'output/desk-recovery.png'})
  await recovery.getByRole('button', {name:'Go to tab'}).click()
  await expect(recovery).toHaveCount(0)
})
