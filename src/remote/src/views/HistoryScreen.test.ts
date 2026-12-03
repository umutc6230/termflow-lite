import { describe, expect, it } from 'vitest'
import type { AgentSession } from '../../../shared/types'
import { dayLabel, filterSessions } from './HistoryScreen'

const NOW = new Date(2026, 10, 5, 12, 0).getTime()
const HOUR = 3_600_000
const session = (id: string, agent: AgentSession['agent'], hoursAgo: number, title: string, cwd?: string): AgentSession =>
  ({ id, agent, title, cwd, updatedAt: NOW - hoursAgo * HOUR })

describe('history list', () => {
  const sessions = [
    session('a', 'claude', 50, 'Fix login page', 'C:\Projects\shop'),
    session('b', 'codex', 1, 'Add tests', 'C:\Projects\api'),
    session('c', 'claude', 2, 'Deploy shop', 'C:\Projects\shop'),
    session('d', 'opencode', 26, 'Write docs')
  ]

  it('groups newest first by day', () => {
    const groups = filterSessions(sessions, 'all', '', NOW)
    expect(groups.map((g) => [g.label, g.items.map((s) => s.id)])).toEqual([
      ['Today', ['b', 'c']],
      ['Yesterday', ['d']],
      [dayLabel(NOW - 50 * HOUR, NOW), ['a']]
    ])
  })

  it('filters by agent and by every typed word over title, folder and id', () => {
    expect(filterSessions(sessions, 'claude', '', NOW).flatMap((g) => g.items.map((s) => s.id))).toEqual(['c', 'a'])
    expect(filterSessions(sessions, 'all', 'shop fix', NOW).flatMap((g) => g.items.map((s) => s.id))).toEqual(['a'])
    expect(filterSessions(sessions, 'codex', 'shop', NOW)).toEqual([])
  })
})
