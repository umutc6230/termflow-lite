import { describe, expect, it } from 'vitest'
import { zoomViewport } from './screenZoom'

describe('zoomViewport', () => {
  // 1920x1080 desktop in a 390x300 phone box: fit scale = 390/1920
  it('keeps the pinched desktop point under the fingers', () => {
    const v = zoomViewport(1920, 1080, 390, 300, 4, 960, 540, 195, 150)
    expect(v.scale).toBeCloseTo((390 / 1920) * 4)
    expect(v.w).toBeCloseTo(390 / v.scale)
    expect(v.x + 195 / v.scale).toBeCloseTo(960)
    expect(v.y + 150 / v.scale).toBeCloseTo(540)
  })
  it('clamps at the desktop edges (e.g. the Start button corner)', () => {
    const v = zoomViewport(1920, 1080, 390, 300, 4, 5, 1075, 195, 150)
    expect(v.x).toBe(0)
    expect(v.y).toBeCloseTo(1080 - v.h)
  })
  it('never makes the viewport larger than the desktop', () => {
    const v = zoomViewport(1920, 1080, 390, 300, 1, 960, 540, 195, 150)
    expect(v.w).toBeLessThanOrEqual(1920)
    expect(v.h).toBeLessThanOrEqual(1080)
  })
})
