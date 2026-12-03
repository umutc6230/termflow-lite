import { _electron as electron, chromium, expect, test } from '@playwright/test'
import type { Browser, ElectronApplication, Page } from '@playwright/test'
import { createServer, type Server } from 'http'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/** A fake Retro Sohbet loopback API (retro-llm remote_api.py) that records what the phone sends. */
const SKIN_IDS = ['default', 'glass', 'dark-dev', 'minimal', 'command', 'cards', 'neumorphism', 'fluent', 'split', 'kanban', 'terminal', 'floating', 'workspace', 'settings', 'datatable', 'aichat', 'classic', 'cyberpunk', 'brutalism', 'clay']
const CHAT = 'c'.repeat(32)
const KEY = 'k'.repeat(40)
let app: ElectronApplication
let browser: Browser
let phone: Page
let retro: Server
let root = ''
const calls: { path: string; body: string }[] = []

test.beforeEach(async () => {
  calls.length = 0
  root = mkdtempSync(join(tmpdir(), 'termflow-retro-files-'))
  const messages: { role: string; text: string }[] = []
  retro = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://x')
      const body = Buffer.concat(chunks).toString('utf8')
      if (req.headers['x-retro-key'] !== KEY) { res.writeHead(403).end('{}'); return }
      calls.push({ path: url.pathname + url.search, body })
      const reply = (data: unknown): void => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)) }
      if (url.pathname === '/api/state') return reply({ busy: false, status: '', model: 'deepseek', active: CHAT, commands: [], bot: { enabled: false, unread: 0 } })
      if (url.pathname === '/api/sessions') return reply([{ id: CHAT, title: 'Rapor sohbeti', open: true, active: true, busy: false, updated: new Date().toISOString() }])
      if (url.pathname === '/api/chat') return reply({ id: CHAT, title: 'Rapor sohbeti', messages, busy: false, status: '', model: 'deepseek' })
      if (url.pathname === '/api/upload') return reply({ root: 'uploads', path: url.searchParams.get('name'), name: url.searchParams.get('name'), attachment: url.searchParams.get('name') })
      if (url.pathname === '/api/send') {
        messages.push({ role: 'user', text: JSON.parse(body).text }, { role: 'assistant', text: 'Dosyayı aldım.' })
        return reply({ id: CHAT })
      }
      reply({})
    })
  })
  await new Promise<void>((r) => retro.listen(0, '127.0.0.1', r))
  const retroDir = join(root, 'retro'); mkdirSync(join(retroDir, 'data'), { recursive: true })
  writeFileSync(join(retroDir, 'data', 'remote.json'), JSON.stringify({ port: (retro.address() as { port: number }).port, key: KEY }))

  const userData = join(root, 'user-data'); mkdirSync(userData)
  const home = join(root, 'home'); mkdirSync(home)
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ gpuAcceleration: 'off', motion: 'off', showTips: false, closeToTray: false, confirmBeforeClose: false, restoreSession: false, agentHooks: false, autoUpdateAgents: false, remote: { enabled: true, port: 41000 + Math.floor(Math.random() * 9000) } }))
  app = await electron.launch({ args: ['.', '--no-sandbox'], env: { ...process.env, RETRO_DIR: retroDir, TERMFLOW_E2E: '1', TERMFLOW_E2E_AGENT_HOME: home, TERMFLOW_E2E_USER_DATA: userData, TERMFLOW_E2E_REMOTE_HOST: '127.0.0.1' } })
  const win = await app.firstWindow()
  await win.waitForSelector('.terminal-host .xterm')
  await expect.poll(() => win.evaluate(() => window.termflow.remote.status().then((s) => s.state))).toBe('running')
  browser = await chromium.launch({ channel: 'msedge' })
  phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const pairing = await win.evaluate(() => window.termflow.remote.pair())
  await phone.goto(pairing.url)
  await expect(phone.locator('.home-title')).toBeVisible({ timeout: 15_000 })
})
test.afterEach(async () => {
  await browser?.close(); await app?.close()
  retro?.close()
  rmSync(root, { recursive: true, force: true })
})

test('a file picked in a Retro chat is attached to that chat and sent with the message', async () => {
  await phone.getByRole('button', { name: 'Retro', exact: true }).click()
  await phone.getByRole('button', { name: /Rapor sohbeti/ }).click()
  await expect(phone.getByText('Henüz mesaj yok.')).toBeVisible()
  await phone.locator('.cd-file-input').setInputFiles({ name: 'butce.csv', mimeType: 'text/csv', buffer: Buffer.from('kalem;tutar\nkira;1000\n') })
  await expect(phone.locator('.cd-file')).toContainText('butce.csv')
  await phone.getByLabel('Mesaj').fill('Bu tabloyu özetle')
  await phone.screenshot({ path: 'test-results/remote-retro-file-picked.png' })
  await phone.getByRole('button', { name: 'Gönder' }).click()
  await expect(phone.getByText('Dosyayı aldım.')).toBeVisible({ timeout: 15_000 })
  await expect(phone.locator('.cd-file')).toHaveCount(0)
  const upload = calls.find((c) => c.path.startsWith('/api/upload'))
  expect(upload?.path).toBe(`/api/upload?name=butce.csv&attach=1&id=${CHAT}`)
  expect(upload?.body).toBe('kalem;tutar\nkira;1000\n')
  const send = calls.filter((c) => c.path === '/api/send')
  expect(send.map((c) => JSON.parse(c.body))).toEqual([{ id: CHAT, text: 'Bu tabloyu özetle' }])
  expect(calls.indexOf(upload!)).toBeLessThan(calls.indexOf(send[0]))
  await phone.screenshot({ path: 'test-results/remote-retro-file-sent.png' })

  // Every phone style over the same chat (chip shown) and the home screen, for a visual check.
  await phone.locator('.cd-file-input').setInputFiles({ name: 'rapor.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF') })
  const skin = (v: string): Promise<void> => phone.evaluate((value) => {
    if (value === 'default') delete document.documentElement.dataset.skin
    else document.documentElement.dataset.skin = value
  }, v)
  for (const v of SKIN_IDS) { await skin(v); await phone.screenshot({ path: `test-results/skin-chat-${v}.png` }) }
  await phone.getByRole('button', { name: 'Home', exact: true }).click()
  for (const v of SKIN_IDS) { await skin(v); await phone.screenshot({ path: `test-results/skin-home-${v}.png` }) }
  await skin('default'); await phone.waitForTimeout(3000); await phone.screenshot({ path: 'test-results/skin-home-after.png' })
})

test('the phone style list offers the design pack styles, keeps the choice and moves old Windows 98 looks', async () => {
  const appearance = async (): Promise<void> => {
    await phone.getByRole('button', { name: 'Settings', exact: true }).click()
    await phone.getByText('Appearance', { exact: true }).click()
  }
  await appearance()
  const style = phone.getByLabel('Phone style')
  await expect(style.locator('option')).toHaveCount(SKIN_IDS.length)
  await style.selectOption('cyberpunk')
  expect(await phone.evaluate(() => document.documentElement.dataset.skin)).toBe('cyberpunk')
  await phone.reload()
  await expect(phone.locator('.home-title')).toBeVisible({ timeout: 15_000 })
  expect(await phone.evaluate(() => document.documentElement.dataset.skin)).toBe('cyberpunk')
  await phone.evaluate(() => localStorage.setItem('termflow.skin', 'w98-lilac'))
  await phone.reload()
  await expect(phone.locator('.home-title')).toBeVisible({ timeout: 15_000 })
  expect(await phone.evaluate(() => document.documentElement.dataset.skin)).toBe('classic')
  await appearance()
  await style.selectOption('default')
  expect(await phone.evaluate(() => document.documentElement.dataset.skin ?? '')).toBe('')
})
