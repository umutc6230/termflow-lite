import { describe, expect, it } from 'vitest'
import { loadLevel } from './ProjectTree'

describe('loadLevel', () => {
  it('colors cpu and memory by thresholds', () => {
    expect(loadLevel('cpu', 5).level).toBe('ok')
    expect(loadLevel('cpu', 30).level).toBe('warn')
    expect(loadLevel('cpu', 90).level).toBe('high')
    expect(loadLevel('mem', 700 * 1024 ** 2).level).toBe('warn')
    expect(loadLevel('mem', 3 * 1024 ** 3)).toEqual({ level: 'high', fill: 1 })
    expect(loadLevel('cpu', 0).fill).toBe(0.04)
  })
})
