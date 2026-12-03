import { _electron as electron, chromium, expect, test } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

// PC Mesaj screen opens from the floating button and takes each phone skin (no message is sent).
test('PC Mesaj floating button and skins', async () => {
  const root = mkdtempSync(join(tmpdir(), 'termflow-mesaj-'))
  const userData = join(root, 'user-data'); mkdirSync(userData)
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ gpuAcceleration: 'off', motion: 'off', showTips: false, closeToTray: false, confirmBeforeClose: false, restoreSession: false, agentHooks: false, autoUpdateAgents: false, remote: { enabled: true, port: 41000 + Math.floor(Math.random() * 9000) } }))
  const app = await electron.launch({ args: ['.', '--no-sandbox'], env: { ...process.env, TERMFLOW_E2E: '1', TERMFLOW_E2E_USER_DATA: userData, TERMFLOW_E2E_REMOTE_HOST: '127.0.0.1' } })
  const browser = await chromium.launch({ channel: 'msedge' })
  try {
    const win = await app.firstWindow()
    await expect.poll(() => win.evaluate(() => window.termflow.remote.status().then((s) => s.state))).toBe('running')
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
    await phone.goto((await win.evaluate(() => window.termflow.remote.pair())).url)
    await expect(phone.locator('.home-title')).toBeVisible({ timeout: 15_000 })
    await phone.screenshot({ path: 'test-results/mesaj-fab.png' })
    await phone.getByRole('button', { name: 'PC Mesaj' }).click()
    await expect(phone.locator('.mesaj .page-title')).toHaveText('PC Mesaj')
    for (const skin of ['default', 'classic', 'cyberpunk', 'brutalism', 'glass']) {
      await phone.evaluate((s) => { if (s === 'default') delete document.documentElement.dataset.skin; else document.documentElement.dataset.skin = s }, skin)
      await phone.screenshot({ path: `test-results/mesaj-${skin}.png` })
    }
  } finally {
    await browser.close(); await app.close()
    rmSync(root, { recursive: true, force: true })
  }
})
