import { useEffect, useLayoutEffect, useRef, useState } from 'react'

export interface MenuAnchor { left: number; right: number; top: number; bottom: number }

export function anchorOf(element: Element): MenuAnchor {
  const r = element.getBoundingClientRect()
  return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
}

/**
 * Agent IDE acilir menusu/popover'i: dugmeye baglanir, pencereden tasmaz (tasan oge odak alinca uygulama kayardi),
 * disari tiklama, Escape ve pencere odak kaybinda kapanir. `up`: dugmenin ustune acilir (alt cubuklar).
 */
export function IdeMenu({ anchor, up = false, width, label, onClose, children, className = '' }: {
  anchor: MenuAnchor
  up?: boolean
  width?: number
  label: string
  onClose: () => void
  children: React.ReactNode
  className?: string
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)

  // Konum her boyut degisiminde yeniden hesaplanir: icerik sonradan yuklenir (Resource Manager satirlari)
  // ve pencere kuculebilir; menu hicbir zaman pencerenin disina tasmaz, uzunsa kayar.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const place = (): void => {
      const margin = 8
      const available = window.innerHeight - margin * 2
      el.style.maxHeight = `${available}px`
      const { width: w, height: h } = el.getBoundingClientRect()
      const left = Math.max(margin, Math.min(anchor.left, window.innerWidth - w - margin))
      const top = up ? anchor.top - h - 4 : anchor.bottom + 4
      const next = { left, top: Math.max(margin, Math.min(top, window.innerHeight - h - margin)) }
      setPos((previous) => (previous && previous.left === next.left && previous.top === next.top ? previous : next))
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(el)
    window.addEventListener('resize', place)
    return () => { observer.disconnect(); window.removeEventListener('resize', place) }
  }, [anchor.left, anchor.top, anchor.bottom, up])

  useEffect(() => {
    const onDown = (e: MouseEvent): void => { if (!ref.current?.contains(e.target as Node)) onClose() }
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', onClose)
    return () => {
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', onClose)
    }
  }, [onClose])

  return (
    <div
      ref={ref}
      className={`ctx-menu ide-menu ${className}`}
      role="menu"
      aria-label={label}
      style={{ left: pos?.left ?? anchor.left, top: pos?.top ?? anchor.bottom, width, visibility: pos ? undefined : 'hidden' }}
    >
      {children}
    </div>
  )
}

export function MenuItem({ onSelect, children, hint, danger = false, checked, disabled = false }: {
  onSelect: () => void
  children: React.ReactNode
  hint?: string
  danger?: boolean
  checked?: boolean
  disabled?: boolean
}): React.JSX.Element {
  return (
    <button
      className={`ctx-menu-item ide-menu-item${danger ? ' ide-menu-danger' : ''}`}
      role={checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
      aria-checked={checked}
      disabled={disabled}
      onClick={onSelect}
    >
      {checked !== undefined && <span className="ide-menu-check" aria-hidden="true">{checked ? '✓' : ''}</span>}
      <span className="ide-menu-text">{children}</span>
      {hint && <kbd className="ide-menu-hint">{hint}</kbd>}
    </button>
  )
}
