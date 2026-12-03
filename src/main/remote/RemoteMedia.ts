import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { MediaMode, MediaStatus } from '../../shared/remoteMedia'

/** A standing approval lasts this long, so an unattended PC is not asked on every connection. */
const GRANT_MS = 30 * 24 * 60 * 60_000

/** One locally approved broadcast, owned by exactly one authenticated socket. */
export class RemoteMedia {
  private window: BrowserWindow | null = null
  private owner: object | null = null
  private status: MediaStatus = { state: 'stopped' }
  private approved = false
  private touched = 0
  private started = 0
  private timer: NodeJS.Timeout | null = null
  private deviceName = ''
  private deviceId = ''
  private mode: MediaMode = 'camera'
  /** `${deviceId}:${mode}` -> expiry; a device the user approved once is trusted until it expires. */
  private grants = new Map<string, number>()
  private readonly grantsFile = join(app.getPath('userData'), 'remote-media-grants.json')

  constructor() {
    try {
      for (const [k, v] of Object.entries(JSON.parse(readFileSync(this.grantsFile, 'utf8')) as Record<string, number>)) {
        if (typeof v === 'number' && v > Date.now()) this.grants.set(k, v)
      }
    } catch { /* no grants yet */ }
    ipcMain.handle('remote-media:host', (event, action: unknown, value: unknown) => {
      if (!this.window || event.sender !== this.window.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Unauthorized media host')
      if (action === 'init') return { mode: this.status.mode, device: this.deviceName, preapproved: this.approved }
      if (action === 'approve' && this.status.state === 'pending') { this.approve(); return true }
      if (action === 'stop') { this.stop(); return true }
      if (action === 'offer' && this.approved && typeof value === 'string' && value.length <= 64_000) this.status.offer = { type: 'offer', sdp: value }
      if (action === 'live' && this.approved) this.status.state = 'live'
      if (action === 'error') this.stop(typeof value === 'string' ? value.slice(0, 300) : 'Yayın başlatılamadı.')
      return true
    })
  }

  private approve(): void {
    this.approved = true
    this.status.state = 'connecting'
    this.grants.set(`${this.deviceId}:${this.mode}`, Date.now() + GRANT_MS)
    try { writeFileSync(this.grantsFile, JSON.stringify(Object.fromEntries(this.grants))) } catch { /* grant is best-effort */ }
  }

  /** A device was unpaired (null: all of them): its standing approvals go, and its running stream ends. */
  forget(deviceId: string | null): void {
    for (const key of [...this.grants.keys()]) {
      if (deviceId === null || key.startsWith(`${deviceId}:`)) this.grants.delete(key)
    }
    try { writeFileSync(this.grantsFile, JSON.stringify(Object.fromEntries(this.grants))) } catch { /* best-effort */ }
    if (this.window && (deviceId === null || deviceId === this.deviceId)) this.stop()
  }

  private trusted(deviceId: string, mode: MediaMode): boolean {
    const until = this.grants.get(`${deviceId}:${mode}`)
    return until !== undefined && until > Date.now()
  }

  start(owner: object, device: string, mode: MediaMode, deviceId: string): MediaStatus {
    if (this.window) throw new Error('PC üzerinde başka bir yayın isteği açık. Önce kapatın.')
    this.owner = owner
    this.deviceName = device
    this.deviceId = deviceId
    this.mode = mode
    // A trusted device skips the prompt; its window still opens (without taking focus) so a running
    // camera or microphone is never invisible on the PC. A new device is asked once.
    const preapproved = this.trusted(deviceId, mode)
    this.approved = preapproved
    this.status = { state: preapproved ? 'connecting' : 'pending', mode }
    this.started = this.touched = Date.now()
    const win = new BrowserWindow({ width: 480, height: 560, title: 'TermFlow - Kamera / mikrofon paylaşımı', alwaysOnTop: true, minimizable: false,
      show: !preapproved,
      webPreferences: { preload: join(__dirname, '../preload/media.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, partition: 'termflow-remote-media', backgroundThrottling: false } })
    this.window = win
    if (preapproved) win.once('ready-to-show', () => { if (this.window === win) win.showInactive() })
    const allowed = (contents: Electron.WebContents | null, permission: string): boolean => this.window === win && contents === win.webContents && this.approved && permission === 'media'
    win.webContents.session.setPermissionCheckHandler((contents, permission) => allowed(contents, permission))
    win.webContents.session.setPermissionRequestHandler((contents, permission, callback) => callback(allowed(contents, permission)))
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event, url) => {
      event.preventDefault()
      if (url === 'https://x.com/umutc6230' || url === 'https://github.com/umutc6230') void shell.openExternal(url)
    })
    win.webContents.on('render-process-gone', () => { if (this.window === win) this.stop('Yayın penceresi kapandı.') })
    win.on('closed', () => { if (this.window === win) this.stop() })
    this.timer = setInterval(() => {
      if (Date.now() - this.touched > 12_000 || Date.now() - this.started > 15 * 60_000 || (!this.approved && Date.now() - this.started > 60_000)) this.stop()
    }, 1000)
    const loading = process.env.ELECTRON_RENDERER_URL
      ? win.loadURL(`${process.env.ELECTRON_RENDERER_URL}/media.html`)
      : win.loadFile(join(__dirname, '../renderer/media.html'))
    void loading.catch(() => { if (this.window === win) this.stop('Yayın penceresi yüklenemedi.') })
    return { ...this.status }
  }

  /**
   * The socket that started the stream, or a new socket of the same paired device: phones reconnect their
   * WebSocket on every network change, and that must not end a running stream.
   */
  private owns(owner: object, deviceId?: string): boolean {
    if (owner === this.owner) return true
    if (this.window && deviceId && deviceId === this.deviceId) { this.owner = owner; return true }
    return false
  }

  poll(owner: object, deviceId?: string): MediaStatus {
    if (!this.owns(owner, deviceId)) return { state: 'stopped' }
    this.touched = Date.now()
    return { ...this.status }
  }

  answer(owner: object, sdp: unknown, deviceId?: string): boolean {
    if (!this.owns(owner, deviceId) || !this.approved || !this.window || !this.status.offer) throw new Error('Aktif yayın bulunamadı.')
    if (typeof sdp !== 'string' || sdp.length > 64_000 || !sdp.startsWith('v=0')) throw new Error('Geçersiz bağlantı yanıtı.')
    this.window.webContents.send('remote-media:answer', sdp)
    return true
  }

  disconnect(owner: object, deviceId?: string): void { if (this.owns(owner, deviceId)) this.stop() }

  stop(error?: string): void {
    const win = this.window
    this.window = null
    this.approved = false
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.status = error ? { state: 'error', error } : { state: 'stopped' }
    if (win && !win.isDestroyed()) win.destroy()
  }
}
