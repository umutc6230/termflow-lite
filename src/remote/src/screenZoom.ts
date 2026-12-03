export const MAX_ZOOM = 8

/**
 * Viewport (in desktop pixels) for a zoom level relative to "fit to screen", keeping the desktop point
 * (fx, fy) under the same spot (ox, oy) of the phone box, clamped to the desktop edges.
 */
export function zoomViewport(fbW: number, fbH: number, cw: number, ch: number, zoom: number, fx: number, fy: number, ox: number, oy: number): { scale: number; w: number; h: number; x: number; y: number } {
  const scale = Math.min(cw / fbW, ch / fbH) * zoom
  const w = Math.min(fbW, cw / scale)
  const h = Math.min(fbH, ch / scale)
  const clamp = (v: number, max: number): number => Math.max(0, Math.min(max, v))
  return { scale, w, h, x: clamp(fx - ox / scale, fbW - w), y: clamp(fy - oy / scale, fbH - h) }
}
