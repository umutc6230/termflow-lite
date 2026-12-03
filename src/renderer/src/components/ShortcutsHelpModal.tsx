import { useEffect } from 'react'
import { Keyboard, X } from 'lucide-react'
import { useSettingsStore } from '../store/settingsStore'

interface ShortcutGroup {
  title: string
  items: { keys: string[]; label: string }[]
}

const GROUPS: ShortcutGroup[] = [
  {
    title: 'Navigation & IDE',
    items: [
      { keys: ['Ctrl', 'Shift', 'J'], label: 'Quick jump / Search' },
      { keys: ['Ctrl', 'Shift', 'I'], label: 'Toggle Agent IDE / Lite layout' },
      { keys: ['Ctrl', ','], label: 'Open Settings' },
      { keys: ['Ctrl', '/'], label: 'Toggle this shortcuts guide' },
      { keys: ['Esc'], label: 'Close active overlay or page' }
    ]
  },
  {
    title: 'Tabs & Panes',
    items: [
      { keys: ['Ctrl', 'T'], label: 'New terminal tab' },
      { keys: ['Ctrl', 'W'], label: 'Close active tab / pane' },
      { keys: ['Ctrl', 'Shift', 'D'], label: 'Split pane / Delegated panel (IDE)' },
      { keys: ['Ctrl', 'Tab'], label: 'Next tab' }
    ]
  },
  {
    title: 'Panels & Tools',
    items: [
      { keys: ['Ctrl', 'Shift', 'E'], label: 'Explorer / File panel' },
      { keys: ['Ctrl', 'Shift', 'G'], label: 'Source Control (Changes)' },
      { keys: ['Ctrl', 'Shift', 'A'], label: 'Agents panel' },
      { keys: ['Ctrl', 'Shift', 'K'], label: 'Checks / Commands' }
    ]
  }
]

interface Props {
  onClose: () => void
}

export function ShortcutsHelpModal({ onClose }: Props): React.JSX.Element {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' || (e.ctrlKey && e.key === '/')) {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  return (
    <div className="shortcuts-backdrop" onMouseDown={onClose} role="dialog" aria-modal="true" aria-label="Keyboard Shortcuts">
      <div className="shortcuts-modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="shortcuts-head">
          <span className="shortcuts-title"><Keyboard size={15} /> Keyboard Shortcuts</span>
          <button className="settings-icon-btn" onClick={onClose} aria-label="Close"><X size={15} /></button>
        </div>
        <div className="shortcuts-grid">
          {GROUPS.map((group) => (
            <div className="shortcuts-group" key={group.title}>
              <div className="shortcuts-group-title">{group.title}</div>
              {group.items.map((item) => (
                <div className="shortcuts-row" key={item.label}>
                  <span className="shortcuts-label">{item.label}</span>
                  <span className="shortcuts-keys">
                    {item.keys.map((k) => <kbd key={k}>{k}</kbd>)}
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
        <div className="shortcuts-foot">
          <button
            className="settings-btn settings-btn-small"
            onClick={() => {
              onClose()
              useSettingsStore.getState().openSettings('keyboard')
            }}
          >
            Customize in Settings
          </button>
        </div>
      </div>
    </div>
  )
}
