import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { createServer, type Server } from 'http'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { botPush, newBotRuns, retroCall, retroDirs, retroMarkdown } from './retro'

describe('retro bot push', () => {
  it('announces nothing on the first look, then only new unread runs', () => {
    const runs = [{ id: 'a' }, { id: 'b', read: true }]
    expect(newBotRuns(null, runs)).toEqual([])
    expect(newBotRuns(new Set(['a']), [...runs, { id: 'c' }, { id: 'd', read: true }]).map((r) => r.id)).toEqual(['c'])
  })
  it('keeps the report on the PC: only the source name goes to ntfy', () => {
    const p = botPush({ id: 'x', source_name: 'Sabah özeti', ok: true })
    expect(p).toMatchObject({ tabId: 'retro', kind: 'done', title: 'Retro Bot · Sabah özeti' })
    expect(botPush({ id: 'y', ok: false }).kind).toBe('error')
  })
})

describe('retroDirs and markdown', () => {
  it('looks in RETRO_DIR, the install folder and the checkout', () => {
    expect(retroDirs({ RETRO_DIR: 'X', LOCALAPPDATA: 'L' }, 'H')).toEqual(['X', join('L', 'Programs', 'Retro Sohbet'), join('H', 'projects', 'retro-llm')])
  })
  it('exports a chat', () => {
    const md = retroMarkdown({ title: 'T', messages: [{ role: 'user', text: 'selam' }, { role: 'assistant', text: 'merhaba' }] })
    expect(md).toContain('# T')
    expect(md).toContain('## Sen\n\nselam')
    expect(md).toContain('## Retro\n\nmerhaba')
  })
})

describe('retroCall', () => {
  let server: Server
  let dir: string
  const seen: { url?: string; key?: string; body?: unknown }[] = []
  const oldDir = process.env.RETRO_DIR
  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = ''
      req.on('data', (c) => { raw += c })
      req.on('end', () => {
        seen.push({ url: req.url, key: req.headers['x-retro-key'] as string, body: !raw ? undefined : req.headers['content-type'] === 'application/octet-stream' ? raw : JSON.parse(raw) })
        const ok = req.headers['x-retro-key'] === 'k'.repeat(30)
        res.writeHead(ok ? 200 : 403, { 'content-type': 'application/json' })
        res.end(JSON.stringify(ok ? { id: 'a'.repeat(32) } : { hata: 'Yetkisiz' }))
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    dir = mkdtempSync(join(tmpdir(), 'retro-'))
    mkdirSync(join(dir, 'data'))
    writeFileSync(join(dir, 'data', 'remote.json'), JSON.stringify({ port: (server.address() as { port: number }).port, key: 'k'.repeat(30) }))
    process.env.RETRO_DIR = dir
  })
  afterAll(() => {
    server.close()
    rmSync(dir, { recursive: true, force: true })
    if (oldDir === undefined) delete process.env.RETRO_DIR
    else process.env.RETRO_DIR = oldDir
  })
  it('finds Retro from remote.json and sends with its key', async () => {
    expect(await retroCall('retro.send', { text: 'merhaba' })).toEqual({ id: 'a'.repeat(32) })
    const last = seen.at(-1)!
    expect(last).toMatchObject({ url: '/api/send', key: 'k'.repeat(30), body: { text: 'merhaba' } })
    await retroCall('retro.botAction', { action: 'task', text: 'hava nasıl', id: undefined })
    expect(seen.at(-1)).toMatchObject({ url: '/api/bot', body: { action: 'task', text: 'hava nasıl' } })
  })
  it('sends a phone upload to Retro attached to the chat, then removes the TermFlow copy', async () => {
    const uploads = join(dir, 'uploads')
    mkdirSync(uploads, { recursive: true })
    const file = join(uploads, 'not 1.txt')
    writeFileSync(file, 'merhaba dosya')
    const id = 'b'.repeat(32)
    await retroCall('retro.send', { id, text: 'bak', file }, uploads)
    const [up, send] = seen.slice(-2)
    expect(up.url).toBe(`/api/upload?name=not+1.txt&attach=1&id=${id}`)
    expect(up.body).toBe('merhaba dosya')
    expect(send).toMatchObject({ url: '/api/send', body: { id, text: 'bak' } })
    expect(existsSync(file)).toBe(false)
  })
  it('never reads or deletes a file outside the upload folder', async () => {
    const outside = join(dir, 'data', 'remote.json')
    const before = seen.length
    await expect(retroCall('retro.send', { id: 'b'.repeat(32), text: 'bak', file: outside }, join(dir, 'uploads'))).rejects.toThrow('yüklemelerinde değil')
    await expect(retroCall('retro.send', { id: 'b'.repeat(32), text: 'bak', file: join(dir, 'uploads', '..', 'data', 'remote.json') }, join(dir, 'uploads'))).rejects.toThrow()
    await expect(retroCall('retro.send', { text: 'bak', file: join(dir, 'uploads', 'x.txt') }, join(dir, 'uploads'))).rejects.toThrow('Geçersiz sohbet')
    expect(existsSync(outside)).toBe(true)
    expect(seen.length).toBe(before)
  })
  it('rejects bad input before calling Retro', async () => {
    const before = seen.length
    await expect(retroCall('retro.chat', { id: '../x' })).rejects.toThrow('Geçersiz sohbet')
    await expect(retroCall('retro.send', { text: ' ' })).rejects.toThrow()
    await expect(retroCall('retro.botAction', { action: 'rm' })).rejects.toThrow('Bilinmeyen bot')
    await expect(retroCall('retro.command', { id: 'a b' })).rejects.toThrow()
    await expect(retroCall('retro.settingsSet', { change: [] })).rejects.toThrow()
    await expect(retroCall('retro.nope', {})).rejects.toThrow('Bilinmeyen Retro')
    expect(seen.length).toBe(before)
  })
})
