import { describe, expect, it, vi } from 'vitest'

vi.mock('./DelegatedPanel', () => ({ DelegatedPanel: () => null }))

import { formatTabCount } from './RightPanel'

describe('formatTabCount', () => {
  it('returns empty string for zero or negative values', () => {
    expect(formatTabCount(0)).toBe('')
    expect(formatTabCount(-3)).toBe('')
  })

  it('formats values up to 99 directly and caps larger counts at 99+', () => {
    expect(formatTabCount(1)).toBe('1')
    expect(formatTabCount(42)).toBe('42')
    expect(formatTabCount(99)).toBe('99')
    expect(formatTabCount(100)).toBe('99+')
    expect(formatTabCount(2986)).toBe('99+')
  })
})
