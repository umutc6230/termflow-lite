import { describe, expect, it } from 'vitest'
import { defaults, exhausted, usage, sharedLines } from './desk'

describe('project limits and shared ranges', () => {
  const now = new Date(2026, 11, 12, 9).getTime()
  const entries = [
    { id:'a', agent:'x', at:now - 86400000, cost:3, ms:6000 },
    { id:'b', agent:'x', at:now, ms:60000 },
    { id:'c', agent:'y', at:now, cost:2, ms:500 },
    { id:'d', agent:'z', at:now - 15*86400000, cost:99, ms:100 }
  ]
  it('separates daily, monthly and unknown costs using local dates', () => {
    expect(usage(entries, now)).toMatchObject({daily:2,monthly:5,ms:60500,unknown:1})
    expect(exhausted(defaults, entries, now)).toBe('')
    expect(exhausted({...defaults, monthly:5}, entries, now)).toContain('Monthly')
    expect(exhausted({...defaults, minutes:1}, entries, now)).toContain('time')
  })
  it('intersects shared base hunks regardless of new line numbers', () => {
    expect(sharedLines('a', '@@ -3,6 +7 @@', '@@ -6,4 +1 @@')).toEqual(['a:6-8'])
    expect(sharedLines('a', '@@ -3 +7 @@', '@@ -6 +7 @@')).toEqual([])
    expect(sharedLines('a', '@@ -0,0 +1 @@', '@@ -0,0 +1 @@')).toEqual(['a (new content)'])
  })
})
