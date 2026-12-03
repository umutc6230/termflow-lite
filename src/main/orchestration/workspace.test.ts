import { describe, expect, it } from 'vitest'
import { parseReviewComment, sessionViews } from './workspace'

const cwd = process.platform === 'win32' ? 'C:\\repo' : '/repo'

describe('parseReviewComment', () => {
  it('accepts a relative path inside the worktree', () => {
    expect(parseReviewComment({ cwd, path: 'src\\a.ts', line: 3, body: ' fix this ', author: 'codex' }))
      .toEqual({ cwd, path: 'src/a.ts', line: 3, side: 'new', body: 'fix this', author: 'codex' })
  })
  it('rejects escapes and bad input', () => {
    expect(parseReviewComment({ cwd, path: '../x', line: 1, body: 'x' })).toHaveProperty('error')
    expect(parseReviewComment({ cwd, path: 'C:/x', line: 1, body: 'x' })).toHaveProperty('error')
    expect(parseReviewComment({ cwd: 'relative', path: 'a', line: 1, body: 'x' })).toHaveProperty('error')
    expect(parseReviewComment({ cwd, path: 'a', line: 0, body: 'x' })).toHaveProperty('error')
    expect(parseReviewComment({ cwd, path: 'a', line: 1, body: '  ' })).toHaveProperty('error')
  })
})

describe('sessionViews', () => {
  it('prefers the worktree folder and drops empty fields', () => {
    expect(sessionViews({
      activeTabId: null,
      tabs: [{ id: 't1', title: 'Claude', profileId: 'claude', running: true, activity: 'running', cwd: 'C:/a', visible: true, worktree: { repoRoot: 'C:/a', path: 'C:/wt', branch: 'feat', createdByApp: true } }]
    })).toEqual([{ id: 't1', title: 'Claude', agent: 'claude', activity: 'running', cwd: 'C:/wt', branch: 'feat' }])
    expect(sessionViews(null)).toEqual([])
  })
})
