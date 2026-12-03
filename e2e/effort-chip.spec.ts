import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { delimiter, join } from 'path'

/** Effort and permission chips open their menus without taking the window down (black screen). */

let app: ElectronApplication
let win: Page
let folder = ''
const errors: string[] = []

test.beforeEach(async () => {
  errors.length = 0
  folder = mkdtempSync(join(tmpdir(), 'termflow-e2e-effort-'))
  const bin = join(folder, 'bin')
  mkdirSync(bin)
  mkdirSync(join(folder, 'user-data'))
  writeFileSync(join(folder, 'user-data', 'settings.json'), JSON.stringify({ gpuAcceleration: 'off', motion: 'off', showTips: false, closeToTray: false, confirmBeforeClose: false, restoreSession: false }))
  writeFileSync(join(bin, process.platform === 'win32' ? 'claude.cmd' : 'claude'), process.platform === 'win32' ? '@echo off\r\npause >nul\r\n' : '#!/bin/sh\nsleep 600\n', { mode: 0o755 })
  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
  app = await electron.launch({
    args: ['.', '--no-sandbox'],
    env: { ...process.env, [pathKey]: `${bin}${delimiter}${process.env[pathKey] ?? ''}`, TERMFLOW_E2E: '1', TERMFLOW_E2E_USER_DATA: join(folder, 'user-data') }
  })
  win = await app.firstWindow()
  win.on('pageerror', (error) => errors.push(`pageerror: ${error.stack ?? error.message}`))
  win.on('console', (message) => { if (message.type() === 'error') errors.push(`console: ${message.text()}`) })
  await win.waitForSelector('.tab')
})

test.afterEach(async () => {
  if (app) await app.close()
  rmSync(folder, { recursive: true, force: true })
})

test('effort and permission chips open their menus', async () => {
  await win.click('.new-tab-caret')
  await win.getByRole('menuitem', { name: 'Claude Code' }).first().click()
  const chip = win.locator('.agent-work-effort:visible')
  await expect(chip).toBeVisible()
  await chip.click()
  await expect(win.getByRole('menuitemcheckbox', { name: 'high', exact: true })).toBeVisible()
  await win.getByRole('menuitemcheckbox', { name: 'high', exact: true }).click()
  await expect(chip).toHaveText('high')
  await win.locator('.status-security').click()
  await expect(win.getByRole('menu', { name: 'Agent permission level' })).toBeVisible()
  await win.keyboard.press('Escape')
  expect(errors.filter((line) => line.startsWith('pageerror'))).toEqual([])
})
