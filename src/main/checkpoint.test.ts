import { execFileSync } from 'child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createCheckpoint, deleteCheckpoint, listCheckpoints, restoreCheckpoint } from './checkpoint'
import { readReviewFile, revertReviewFile, writeReviewFile } from './reviewFiles'

let repo = ''
const git = (...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'tf-cp-test-'))
  git('init', '-q')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init')
  writeFileSync(join(repo, 'a.txt'), 'one')
  git('add', 'a.txt')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'a')
})
afterEach(() => rmSync(repo, { recursive: true, force: true, maxRetries: 5 }))

describe('checkpoints', () => {
  it('snapshots without touching index or branch, and restores the working tree', async () => {
    writeFileSync(join(repo, 'a.txt'), 'two')
    writeFileSync(join(repo, 'new.txt'), 'kept')
    const statusBefore = git('status', '--porcelain')
    const made = await createCheckpoint(repo, 'Before agent turn')
    expect(made.ok).toBe(true)
    expect(git('status', '--porcelain')).toBe(statusBefore)

    writeFileSync(join(repo, 'a.txt'), 'three')
    writeFileSync(join(repo, 'later.txt'), 'remove me')
    rmSync(join(repo, 'new.txt'))

    const list = await listCheckpoints(repo)
    expect(list[0]).toMatchObject({ sha: made.sha, label: 'Before agent turn' })
    const restored = await restoreCheckpoint(repo, made.sha!)
    expect(restored.ok).toBe(true)
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('two')
    expect(readFileSync(join(repo, 'new.txt'), 'utf8')).toBe('kept')
    expect(existsSync(join(repo, 'later.txt'))).toBe(false)

    // The automatic "Before restore" checkpoint brings the undone state back.
    const undo = (await listCheckpoints(repo)).find((c) => c.label === 'Before restore')!
    await restoreCheckpoint(repo, undo.sha)
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('three')
    expect(existsSync(join(repo, 'later.txt'))).toBe(true)

    expect((await deleteCheckpoint(repo, undo.ref)).ok).toBe(true)
    expect((await listCheckpoints(repo)).some((c) => c.ref === undo.ref)).toBe(false)
  }, 60000)

  it('rejects unknown checkpoints and foreign refs', async () => {
    expect((await restoreCheckpoint(repo, 'f'.repeat(40))).ok).toBe(false)
    expect((await deleteCheckpoint(repo, 'refs/heads/master')).ok).toBe(false)
  })

  it('produces distinct monotonic refs when two checkpoints are created back-to-back', async () => {
    const first = await createCheckpoint(repo, 'first-turn')
    writeFileSync(join(repo, 'a.txt'), 'changed')
    const second = await createCheckpoint(repo, 'second-turn')
    expect(first.ok && second.ok).toBe(true)
    const list = await listCheckpoints(repo)
    expect(list.slice(0, 2).map((c) => c.label)).toEqual(['second-turn', 'first-turn'])
    expect(new Set(list.map((c) => c.ref)).size).toBe(list.length)
  }, 60000)
})

describe('review files', () => {
  it('reads, writes and reverts inside the repo only', async () => {
    expect((await readReviewFile(repo, 'a.txt')).text).toBe('one')
    expect((await writeReviewFile(repo, 'a.txt', 'edited')).ok).toBe(true)
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('edited')
    expect((await revertReviewFile(repo, 'a.txt')).ok).toBe(true)
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('one')

    writeFileSync(join(repo, 'fresh.txt'), 'x')
    expect((await revertReviewFile(repo, 'fresh.txt')).ok).toBe(true)
    expect(existsSync(join(repo, 'fresh.txt'))).toBe(false)

    expect((await readReviewFile(repo, '../outside.txt')).ok).toBe(false)
    expect((await writeReviewFile(repo, '.git/config', 'x')).ok).toBe(false)
    expect((await writeReviewFile(repo, '.GIT/config', 'x')).ok).toBe(false)
  }, 30000)

  it('keeps CRLF line endings when the editor saves LF text', async () => {
    writeFileSync(join(repo, 'win.txt'), 'a\r\nb\r\n')
    expect((await writeReviewFile(repo, 'win.txt', 'a\nB\n')).ok).toBe(true)
    expect(readFileSync(join(repo, 'win.txt'), 'utf8')).toBe('a\r\nB\r\n')
  })

  it('reverting a rename brings the old file back', async () => {
    git('mv', 'a.txt', 'b.txt')
    expect((await revertReviewFile(repo, 'b.txt')).ok).toBe(true)
    expect(existsSync(join(repo, 'b.txt'))).toBe(false)
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('one')
    expect(git('status', '--porcelain')).toBe('')
  }, 30000)
})

describe('checkpoint pruning', () => {
  it('keeps only the newest 50 checkpoints of a worktree', async () => {
    const first = await createCheckpoint(repo, 'first')
    const ref = (await listCheckpoints(repo))[0].ref
    const prefix = ref.slice(0, ref.lastIndexOf('/') + 1)
    for (let i = 0; i < 60; i++) git('update-ref', `${prefix}${1000000000000 + i}`, first.sha!)
    const last = await createCheckpoint(repo, 'last')
    const all = git('for-each-ref', '--format=%(refname)', prefix).split(/\r?\n/).filter(Boolean)
    expect(all).toHaveLength(50)
    expect((await listCheckpoints(repo))[0]).toMatchObject({ sha: last.sha, label: 'last' })
    expect(all).not.toContain(`${prefix}1000000000000`)
  }, 60000)
})
