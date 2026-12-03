import { _electron as electron, chromium, expect, test } from '@playwright/test'
import type { Browser, ElectronApplication, Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

let app: ElectronApplication
let browser: Browser
let phone: Page
let root = ''
test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'termflow-pc-tools-'))
  const userData = join(root, 'user-data'); mkdirSync(userData)
  const home = join(root, 'home'); mkdirSync(home)
  const sessions = join(home, '.claude', 'projects', 'test')
  const desktop = join(home, 'AppData', 'Roaming', 'Claude', 'claude-code-sessions', 'account', 'org')
  mkdirSync(sessions, { recursive: true }); mkdirSync(desktop, { recursive: true })
  const id = '11111111-2222-3333-4444-555555555555'
  writeFileSync(join(sessions, `${id}.jsonl`), JSON.stringify({ type: 'user', sessionId: id, cwd: home, timestamp: new Date().toISOString(), message: { role: 'user', content: 'Synthetic Desktop task' } }) + '\n')
  writeFileSync(join(desktop, 'local_test.json'), JSON.stringify({ cliSessionId: id, title: 'Synthetic Desktop task' }))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ gpuAcceleration: 'off', motion: 'off', showTips: false, closeToTray: false, confirmBeforeClose: false, restoreSession: false, agentHooks: false, autoUpdateAgents: false, remote: { enabled: true, port: 41000 + Math.floor(Math.random() * 9000) } }))
  app = await electron.launch({ args: ['.', '--no-sandbox', '--use-fake-device-for-media-stream'], env: { ...process.env, TERMFLOW_E2E: '1', TERMFLOW_E2E_AGENT_HOME: home, TERMFLOW_E2E_USER_DATA: userData, TERMFLOW_E2E_REMOTE_HOST: '127.0.0.1' } })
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
  rmSync(root, { recursive: true, force: true })
})

test('PC camera requires consent, streams synthetic frames and closes when leaving', async () => {
  await phone.getByRole('button', { name: 'PC camera', exact: true }).click()
  const opened = app.waitForEvent('window')
  await phone.getByRole('button', { name: 'Request sharing on PC' }).click()
  const host = await opened
  await expect(host.getByText('Allow this time')).toBeVisible()
  await expect(phone.getByRole('status')).toContainText('Waiting for approval')
  expect(await host.locator('video').evaluate((v: HTMLVideoElement) => v.srcObject === null)).toBe(true)
  await host.getByRole('button', { name: 'Allow this time' }).click()
  await expect(phone.getByRole('status')).toContainText('Live stream', { timeout: 25_000 })
  await expect.poll(() => phone.locator('video').evaluate((v: HTMLVideoElement) => v.videoWidth)).toBeGreaterThan(0)
  await phone.screenshot({ path: 'test-results/remote-pc-camera.png' })
  await phone.getByRole('button', { name: 'Back', exact: true }).click()
  await expect.poll(() => host.isClosed()).toBe(true)
})

test('PC microphone can be refused without capture', async () => {
  await phone.getByRole('button', { name: 'PC microphone', exact: true }).click()
  const opened = app.waitForEvent('window')
  await phone.getByRole('button', { name: 'Request sharing on PC' }).click()
  const host = await opened
  await host.getByRole('button', { name: 'Reject / Stop sharing' }).click()
  await expect(phone.getByRole('status')).toContainText('Sharing stopped')
  await expect.poll(() => host.isClosed()).toBe(true)
})

test('Desktop sessions are searchable and clearly separate live control from resume', async () => {
  await phone.getByRole('button', { name: 'Claude Desktop', exact: true }).click()
  await expect(phone.getByRole('heading', { name: 'Claude Desktop', exact: true })).toBeVisible()
  await expect(phone.getByText('Synthetic Desktop task', { exact: true })).toBeVisible({ timeout: 20_000 })
  await phone.getByLabel('Search Desktop sessions').fill('no-match')
  await expect(phone.getByText('Synthetic Desktop task', { exact: true })).toHaveCount(0)
  await phone.getByLabel('Search Desktop sessions').fill('Synthetic')
  await expect(phone.getByText('Synthetic Desktop task', { exact: true })).toBeVisible()
  await expect(phone.getByRole('link', { name: 'Open Claude Remote Control' })).toHaveAttribute('href', 'https://claude.ai/code')
  await phone.screenshot({ path: 'test-results/remote-claude-desktop.png' })
})

test('approved microphone sends only synthetic audio and disconnect stops it', async () => {
  await phone.getByRole('button', { name: 'PC microphone', exact: true }).click()
  const opened = app.waitForEvent('window')
  await phone.getByRole('button', { name: 'Request sharing on PC' }).click()
  const host = await opened
  await host.getByRole('button', { name: 'Allow this time' }).click()
  await expect(phone.getByRole('status')).toContainText('Live stream', { timeout: 25_000 })
  expect(await phone.locator('video').evaluate((v: HTMLVideoElement) => {
    const stream = v.srcObject as MediaStream
    return { audio: stream.getAudioTracks().length, video: stream.getVideoTracks().length }
  })).toEqual({ audio: 1, video: 0 })
  await phone.close()
  await expect.poll(() => host.isClosed(), { timeout: 15_000 }).toBe(true)
})
