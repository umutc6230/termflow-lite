/**
 * Phone-only look, kept on this phone (the desktop theme still sets light/dark). The 19 styles come from the
 * ui-design-skills-pack (umutc6230/ui-design-skills-pack, skills 01-19); styles.css maps each to tokens and a few rules.
 */
export const SKINS = [
  { value: 'default', label: 'Modern' },
  { value: 'glass', label: 'Glassmorphism' },
  { value: 'dark-dev', label: 'Dark developer' },
  { value: 'minimal', label: 'Minimal sidebar' },
  { value: 'command', label: 'Command palette' },
  { value: 'cards', label: 'Card dashboard' },
  { value: 'neumorphism', label: 'Neumorphism' },
  { value: 'fluent', label: 'Fluent / Windows 11' },
  { value: 'split', label: 'Split panel workspace' },
  { value: 'kanban', label: 'Kanban board' },
  { value: 'terminal', label: 'Terminal + GUI hybrid' },
  { value: 'floating', label: 'Floating tool window' },
  { value: 'workspace', label: 'Workspace' },
  { value: 'settings', label: 'Settings-first' },
  { value: 'datatable', label: 'Data table admin' },
  { value: 'aichat', label: 'AI chat + tool panel' },
  { value: 'classic', label: 'Classic Windows form' },
  { value: 'cyberpunk', label: 'Cyberpunk HUD' },
  { value: 'brutalism', label: 'Neo-brutalism' },
  { value: 'clay', label: 'Claymorphism' }
] as const
export type Skin = (typeof SKINS)[number]['value']
const KEY = 'termflow.skin'

/** Saved value -> skin; the removed Windows 98 looks (win98, w98-*) become Classic Windows form. */
export function parseSkin(saved: string | null): Skin {
  if (saved === 'win98' || saved?.startsWith('w98-')) return 'classic'
  return SKINS.find((s) => s.value === saved)?.value ?? 'default'
}

export function loadSkin(): Skin {
  try { return parseSkin(localStorage.getItem(KEY)) } catch { return 'default' }
}

export function applySkin(skin: Skin): void {
  if (skin === 'default') delete document.documentElement.dataset.skin
  else document.documentElement.dataset.skin = skin
}

export function saveSkin(skin: Skin): void {
  try { localStorage.setItem(KEY, skin) } catch { /* private mode: still applied for this visit */ }
  applySkin(skin)
}
