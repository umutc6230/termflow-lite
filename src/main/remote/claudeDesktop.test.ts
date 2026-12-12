import { beforeEach, describe, expect, it, vi } from 'vitest'
const fake = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock('fs/promises', () => ({ readdir: async () => [] }))
vi.mock('../agentSessions', () => ({ listJsonlSessions: async () => [] }))
vi.mock('util', () => ({ promisify: () => fake.run }))
import { claudeDesktop, claudeDesktopSet } from './claudeDesktop'

beforeEach(() => { fake.run.mockReset() })
describe.skipIf(process.platform !== 'win32')('Claude Desktop fixed launcher', () => {
  it('does not start another instance when already running', async () => {
    fake.run.mockResolvedValue({ stdout: 'True\r\n' })
    expect(await claudeDesktop('launch')).toMatchObject({ supported: true, running: true })
    expect(fake.run).toHaveBeenCalledTimes(1)
  })
  it('starts only a locally discovered Claude install and rechecks the process', async () => {
    fake.run.mockResolvedValueOnce({ stdout: 'False\r\n' }).mockResolvedValueOnce({ stdout: '' }).mockResolvedValueOnce({ stdout: 'True\r\n' })
    expect((await claudeDesktop('launch')).running).toBe(true)
    expect(fake.run).toHaveBeenCalledTimes(3)
    expect(fake.run.mock.calls[1][0]).toBe('powershell.exe')
    expect(fake.run.mock.calls[1][1].at(-1)).toContain('Get-AppxPackage -Name Claude')
    expect(fake.run.mock.calls[1][2]).toMatchObject({ windowsHide: true, timeout: 10_000 })
  })
  it('surfaces launch failures instead of claiming success', async () => {
    fake.run.mockResolvedValueOnce({ stdout: 'False' }).mockRejectedValueOnce(new Error('Not installed'))
    await expect(claudeDesktop('launch')).rejects.toThrow('Not installed')
  })
  it('accepts only known model and effort keys, never free text from the phone', async () => {
    for (const [model, effort] of [['Opus*', undefined], [undefined, 'Low; calc'], ['opus', 'ultra'], ['toString', undefined], [undefined, undefined]] as const) {
      await expect(claudeDesktopSet('abc', model, effort)).rejects.toThrow('Geçersiz model ya da effort.')
    }
    await expect(claudeDesktopSet('../x', 'opus', undefined)).rejects.toThrow('Geçersiz oturum.')
    expect(fake.run).not.toHaveBeenCalled()
  })
})
