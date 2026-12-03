import { describe, expect, it } from 'vitest'
import { SKINS, parseSkin } from './skin'

describe('phone skins', () => {
  it('offers Modern plus the 19 ui-design-skills-pack styles, with unique ids', () => {
    expect(SKINS).toHaveLength(20)
    expect(new Set(SKINS.map((s) => s.value)).size).toBe(20)
  })
  it('moves the removed Windows 98 looks to Classic Windows form and unknown values to Modern', () => {
    expect(parseSkin('win98')).toBe('classic')
    expect(parseSkin('w98-lilac')).toBe('classic')
    expect(parseSkin('cyberpunk')).toBe('cyberpunk')
    expect(parseSkin('nope')).toBe('default')
    expect(parseSkin(null)).toBe('default')
  })
})
