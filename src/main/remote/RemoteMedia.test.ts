import { EventEmitter } from 'events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({ handler: null as null | ((event: unknown, action: string, value?: unknown) => unknown), windows: [] as any[], files: new Map<string, string>() }))
vi.mock('fs', () => ({
  readFileSync: (p: string): string => { const v = fake.files.get(p); if (v === undefined) throw new Error('ENOENT'); return v },
  writeFileSync: (p: string, data: string): void => { fake.files.set(p, data) }
}))
vi.mock('electron', () => ({
  app: { getPath: () => '/userData' },
  ipcMain: { handle: (_name: string, handler: typeof fake.handler) => { fake.handler = handler } },
  shell: { openExternal: vi.fn() },
  BrowserWindow: class extends EventEmitter {
    dead = false
    opts: any
    webContents = Object.assign(new EventEmitter(), {
      mainFrame: {}, send: vi.fn(), setWindowOpenHandler: vi.fn(),
      session: { setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn() }
    })
    constructor(opts: any) { super(); this.opts = opts; fake.windows.push(this) }
    showInactive = vi.fn()
    loadURL = async (): Promise<void> => undefined
    loadFile = async (): Promise<void> => undefined
    isDestroyed = (): boolean => this.dead
    destroy(): void { this.dead = true; this.emit('closed') }
  }
}))
import { RemoteMedia } from './RemoteMedia'

beforeEach(() => { vi.useFakeTimers(); fake.windows.length = 0; fake.files.clear() })
afterEach(() => { vi.useRealTimers() })
const host = (action: string, value?: unknown): unknown => {
  const win = fake.windows.at(-1)
  return fake.handler!({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, action, value)
}

describe('RemoteMedia consent and lifetime', () => {
  it('denies capture until local consent and rejects other renderer IPC', () => {
    const media = new RemoteMedia(); const owner = {}
    expect(media.start(owner, 'Phone', 'camera', 'dev1').state).toBe('pending')
    const win = fake.windows[0]
    const check = win.webContents.session.setPermissionCheckHandler.mock.calls[0][0]
    expect(check(win.webContents, 'media')).toBe(false)
    expect(() => fake.handler!({ sender: {}, senderFrame: {} }, 'approve')).toThrow('Unauthorized')
    host('approve')
    expect(check(win.webContents, 'media')).toBe(true)
    expect(check({}, 'media')).toBe(false)
    expect(check(win.webContents, 'display-capture')).toBe(false)
    media.stop()
    expect(check(win.webContents, 'media')).toBe(false)
  })
  it('remembers an approved device: next time no prompt, window shown without focus', () => {
    const first = new RemoteMedia(); const owner = {}
    expect(first.start(owner, 'Phone', 'camera', 'dev1').state).toBe('pending')
    expect(fake.windows[0].opts.show).toBe(true)
    host('approve')
    first.stop()
    // A fresh instance loads the persisted grant from disk.
    const next = new RemoteMedia()
    expect(next.start({}, 'Phone', 'camera', 'dev1').state).toBe('connecting')
    expect(fake.windows[1].opts.show).toBe(false)
    fake.windows[1].emit('ready-to-show')
    expect(fake.windows[1].showInactive).toHaveBeenCalled()
    // A different device, and the same device for the other mode, are still asked.
    expect(next.poll({})).toBeDefined()
    const other = new RemoteMedia()
    expect(other.start({}, 'Phone', 'microphone', 'dev1').state).toBe('pending')
  })
  it('forgets a revoked device: grant removed, running stream stopped', () => {
    const media = new RemoteMedia()
    media.start({}, 'Phone', 'camera', 'dev1'); host('approve'); media.stop()
    const owner = {}
    expect(media.start(owner, 'Phone', 'camera', 'dev1').state).toBe('connecting')
    media.forget('dev1')
    expect(media.poll(owner)).toEqual({ state: 'stopped' })
    expect(media.start({}, 'Phone', 'camera', 'dev1').state).toBe('pending')
    expect(new RemoteMedia().start({}, 'Phone', 'camera', 'dev1')).toBeDefined()
  })
  it('isolates sockets, rejects concurrent requests and stops on owner disconnect', () => {
    const media = new RemoteMedia(); const owner = {}; const other = {}
    media.start(owner, 'Phone', 'microphone', 'dev1')
    expect(() => media.start(other, 'Other', 'camera', 'dev2')).toThrow()
    expect(media.poll(other)).toEqual({ state: 'stopped' })
    host('approve'); host('offer', 'v=0\r\n')
    expect(() => media.answer(other, 'v=0\r\n')).toThrow()
    expect(() => media.answer(owner, 'bad')).toThrow()
    expect(media.answer(owner, 'v=0\r\n')).toBe(true)
    media.disconnect(other)
    expect(fake.windows[0].dead).toBe(false)
    media.disconnect(owner)
    expect(fake.windows[0].dead).toBe(true)
  })
  it('lets a reconnected socket of the same device take over, not another device', () => {
    const media = new RemoteMedia(); const first = {}; const again = {}; const stranger = {}
    media.start(first, 'Phone', 'camera', 'dev1'); host('approve')
    expect(media.poll(stranger, 'dev2')).toEqual({ state: 'stopped' })
    expect(media.poll(again, 'dev1').state).toBe('connecting')
    const sdp = 'v=0\r\n'
    host('offer', sdp)
    expect(media.answer(again, sdp, 'dev1')).toBe(true)
    expect(() => media.answer(stranger, sdp, 'dev2')).toThrow()
  })
  it('ends on heartbeat timeout even after consent', async () => {
    const media = new RemoteMedia(); const owner = {}
    media.start(owner, 'Phone', 'camera', 'dev1'); host('approve')
    await vi.advanceTimersByTimeAsync(13_000)
    expect(fake.windows[0].dead).toBe(true)
    expect(media.poll(owner).state).toBe('stopped')
  })
  it('expires pending consent even with a phone polling', async () => {
    const media = new RemoteMedia(); const owner = {}
    media.start(owner, 'Phone', 'camera', 'dev1')
    for (let i = 0; i < 62; i++) { media.poll(owner); await vi.advanceTimersByTimeAsync(1000) }
    expect(fake.windows[0].dead).toBe(true)
  })
  it('closing the visible window ends the session', () => {
    const media = new RemoteMedia(); const owner = {}
    media.start(owner, 'Phone', 'camera', 'dev1'); host('approve')
    fake.windows[0].destroy()
    expect(media.poll(owner).state).toBe('stopped')
  })
})
