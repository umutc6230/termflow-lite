import { describe, expect, it, vi } from 'vitest'
vi.mock('../../store/terminalStore', () => ({ useTerminalStore: Object.assign(() => undefined, { getState: () => ({}) }) }))
vi.mock('../../store/settingsStore', () => ({ useSettingsStore: Object.assign(() => undefined, { getState: () => ({}) }), resolveDefaultProfileId: () => '' }))
import { filterTree } from './ProjectTree'
import type { IdeProject } from './ideTreeModel'

const s = (title: string) => ({ tabId: title, title, agent: 'claude' }) as never
const tree = [
  { root: 'C:/a', label: 'alpha', worktrees: [{ path: 'C:/a', branch: 'main', sessions: [s('Fix login'), s('Sidebar design')] }] },
  { root: 'C:/b', label: 'beta', worktrees: [{ path: 'C:/b/wt', branch: 'feature/x', sessions: [s('Other')] }] }
] as unknown as IdeProject[]

describe('filterTree', () => {
  it('keeps only matching sessions', () => {
    const out = filterTree(tree, 'sidebar')
    expect(out).toHaveLength(1)
    expect(out[0].worktrees[0].sessions.map((x) => x.title)).toEqual(['Sidebar design'])
  })
  it('keeps a whole project or worktree whose name matches', () => {
    expect(filterTree(tree, 'beta')[0].worktrees[0].sessions).toHaveLength(1)
    expect(filterTree(tree, 'feature')[0].label).toBe('beta')
  })
  it('returns nothing when nothing matches', () => {
    expect(filterTree(tree, 'zzz')).toEqual([])
  })
})
