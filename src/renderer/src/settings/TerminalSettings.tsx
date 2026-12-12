import { resolveDefaultProfileId, useSettingsStore } from '../store/settingsStore'
import { Field, NumberInput, Select, TextInput, Toggle } from './Settings'
import type { MediaPreviewMode, SoundTheme } from '../../../shared/types'

const SCROLLBACK_OPTIONS = [
  { value: '1000', label: '1,000 lines' },
  { value: '5000', label: '5,000 lines' },
  { value: '10000', label: '10,000 lines' },
  { value: '50000', label: '50,000 lines' },
  { value: '100000', label: '100,000 lines' }
]

/** Terminal bölümü (PRD §34): default profile, startup directory, scrollback
 *  ve davranış toggle'ları. Scrollback, settings:set IPC'sinde main tarafa
 *  setScrollback ile anında uygulanır (ipc/settings.ts). */
export function TerminalSettings(): React.JSX.Element {
  const settings = useSettingsStore((s) => s.settings)
  const shells = useSettingsStore((s) => s.shells)
  const update = useSettingsStore((s) => s.update)

  // Aktif default profile'i makinede gerçekten var olanlarla çöz — select
  // değeri her zaman geçerli bir seçenek göstersin (boot'taki davranışla aynı).
  const activeDefaultId = resolveDefaultProfileId(settings, shells)

  const selectStartupDirectory = async (): Promise<void> => {
    const directory = await window.termflow.dialog.openDir()
    if (directory) await update({ startupDirectory: 'custom', customStartupDirectory: directory })
  }

  const profileOptions = [
    ...shells.map((s) => ({ value: s.id, label: s.name })),
    ...settings.profiles.map((p) => ({ value: p.id, label: `${p.name} (custom)` }))
  ]

  return (
    <>
      <section>
        <div className="settings-section-title">Profiles &amp; Startup</div>
        <Field label="Default Profile">
          <Select
            value={activeDefaultId}
            options={profileOptions}
            onChange={(v) => void update({ defaultProfileId: v })}
          />
        </Field>
        <Field label="Startup Directory">
          <span className="settings-inline">
            <Select
              value={settings.startupDirectory}
              options={[
                { value: 'home', label: 'Home' },
                { value: 'last', label: 'Last Used' },
                { value: 'custom', label: 'Custom' }
              ]}
              onChange={(v) => void update({ startupDirectory: v as 'home' | 'last' | 'custom' })}
            />
            {settings.startupDirectory === 'custom' && (
              <>
                <TextInput
                  className="settings-input-wide"
                  placeholder="C:\\path\\..."
                  value={settings.customStartupDirectory}
                  onChange={(e) => void update({ customStartupDirectory: e.target.value })}
                />
                <button className="settings-btn" type="button" onClick={() => { void selectStartupDirectory() }}>Browse...</button>
              </>
            )}
          </span>
        </Field>
      </section>

      <section>
        <div className="settings-section-title">Terminal</div>
        <Field label="Scrollback" hint="also applies immediately to open sessions">
          <Select
            value={String(settings.scrollback)}
            options={SCROLLBACK_OPTIONS}
            onChange={(v) => void update({ scrollback: Number(v) })}
          />
        </Field>
        <Field
          label="Shell Integration"
          hint="PowerShell, pwsh, Git Bash, bash and zsh: command blocks with exit status and duration, Ctrl+Up/Down to jump between commands. Applies to new terminals."
        >
          <Toggle checked={settings.shellIntegration} onChange={(v) => void update({ shellIntegration: v })} label="Shell integration" />
        </Field>
        <Field label="Inline Suggestions" hint="Grey suggestion from your history while typing; press → or End to accept. Off when PSReadLine already predicts.">
          <Toggle
            checked={settings.inlineSuggestions}
            onChange={(v) => void update({ inlineSuggestions: v })}
            label="Inline suggestions"
            disabled={!settings.shellIntegration}
          />
        </Field>
        <Field label="Media Previews" hint="Preview card for images and videos you drop or paste, and for new ones that appear in the tab's folder">
          <Select
            value={settings.mediaPreviews}
            options={[
              { value: 'all', label: 'Drop, paste and new files' },
              { value: 'manual', label: 'Drop and paste only' },
              { value: 'off', label: 'Off' }
            ]}
            onChange={(v) => void update({ mediaPreviews: v as MediaPreviewMode })}
          />
        </Field>
        <Field label="Command Notifications" hint="Notify when a command that ran longer than 10 seconds finishes in a background tab">
          <Toggle
            checked={settings.commandNotifications}
            onChange={(v) => void update({ commandNotifications: v })}
            label="Command notifications"
            disabled={!settings.shellIntegration}
          />
        </Field>
        <Field label="Shift+Enter New Line" hint="In Claude Code, Codex and OpenCode tabs, Shift+Enter adds a line instead of sending">
          <Toggle checked={settings.shiftEnterNewline} onChange={(v) => void update({ shiftEnterNewline: v })} label="Shift+Enter new line" />
        </Field>
        <Field label="Clipboard from Terminal Apps" hint="Let programs copy to your clipboard with OSC 52, also over SSH and tmux. Reading the clipboard is never allowed">
          <Toggle checked={settings.osc52Clipboard} onChange={(v) => void update({ osc52Clipboard: v })} label="OSC 52 clipboard" />
        </Field>
        <Field label="Bell">
          <Toggle checked={settings.bell} onChange={(v) => void update({ bell: v })} label="Bell" />
        </Field>
        <Field label="Tips" hint="Show the tip card in the corner">
          <Toggle checked={settings.showTips} onChange={(v) => void update({ showTips: v })} label="Show tips" />
        </Field>
        <Field label="Sounds" hint="Synthesized key clicks, bell and failure tones">
          <Select
            value={settings.soundTheme}
            options={[
              { value: 'off', label: 'Off' },
              { value: 'mechanical', label: 'Mechanical keyboard' },
              { value: 'soft', label: 'Soft' }
            ]}
            onChange={(v) => void update({ soundTheme: v as SoundTheme })}
          />
        </Field>
        <Field label="Copy on Select">
          <Toggle checked={settings.copyOnSelect} onChange={(v) => void update({ copyOnSelect: v })} label="Copy on select" />
        </Field>
        <Field label="Right Click">
          <Select
            value={settings.rightClickBehavior}
            options={[
              { value: 'context-menu', label: 'Context Menu' },
              { value: 'paste', label: 'Paste' }
            ]}
            onChange={(v) => void update({ rightClickBehavior: v as 'context-menu' | 'paste' })}
          />
        </Field>
        <Field
          label="Clickable Paths"
          hint="Existing file/folder paths in terminal output open in the default app when clicked."
        >
          <Toggle
            checked={settings.clickablePaths}
            onChange={(v) => void update({ clickablePaths: v })}
            label="Clickable paths"
          />
        </Field>
        <Field
          label="Path Menu on Right Click"
          hint="Right-clicking a path shows Open / Open File Location / Copy Path; when off, the global Right Click behavior applies."
        >
          <Toggle
            checked={settings.pathContextMenu}
            onChange={(v) => void update({ pathContextMenu: v })}
            label="Path menu on right click"
          />
        </Field>
        <Field
          label="Confirm Before Close"
          hint="Ask before closing a tab with its X button or Ctrl+W. When off, the tab closes right away."
        >
          <Toggle checked={settings.confirmBeforeClose} onChange={(v) => void update({ confirmBeforeClose: v })} label="Confirm before close" />
        </Field>
        <button className="settings-btn" onClick={() => {
          useSettingsStore.getState().closeSettings()
          window.dispatchEvent(new Event('termflow:recovery'))
        }}>View previous session</button>
        <Field
          label="Restore Session on Startup"
          hint="Open tabs and the split layout are restored on relaunch; processes are restarted."
        >
          <Toggle
            checked={settings.restoreSession}
            onChange={(v) => void update({ restoreSession: v })}
            label="Restore session on startup"
          />
        </Field>
        <Field
          label="Restore Terminal Output"
          hint="Each restored tab shows its last 2000 lines from before the restart. Saved on this computer with API keys masked. Turning it off deletes the saved output."
        >
          <Toggle
            checked={settings.restoreScrollback}
            disabled={!settings.restoreSession}
            onChange={(v) => { if (!v) window.termflow.scrollback.clear(); void update({ restoreScrollback: v }) }}
            label="Restore terminal output"
          />
        </Field>
        <Field
          label="Resume Agent Conversations"
          hint="Claude Code, Codex and OpenCode tabs continue their own conversation after a restart. Only the conversation id is saved."
        >
          <Toggle
            checked={settings.resumeAgentsOnRestore}
            disabled={!settings.restoreSession}
            onChange={(v) => void update({ resumeAgentsOnRestore: v })}
            label="Resume agent conversations"
          />
        </Field>
        <Field
          label="Continue Interrupted Tasks"
          hint="An agent that was working when TermFlow closed continues its task on its own once it has loaded. Off: the tab asks with a Continue task card."
        >
          <Toggle
            checked={settings.autoContinueInterrupted}
            disabled={!settings.restoreSession || !settings.resumeAgentsOnRestore}
            onChange={(v) => void update({ autoContinueInterrupted: v })}
            label="Continue interrupted tasks"
          />
        </Field>
        <Field label="Launch at Startup" hint="Start TermFlow automatically when you sign in to Windows (installed app only).">
          <Toggle
            checked={settings.launchAtLogin}
            onChange={(v) => void update({ launchAtLogin: v })}
            label="Launch at startup"
          />
        </Field>
        <Field
          label="Close to Tray"
          hint="Closing the window keeps the app running in the system tray; use Quit in the tray menu to exit."
        >
          <Toggle
            checked={settings.closeToTray}
            onChange={(v) => void update({ closeToTray: v })}
            label="Close to tray"
          />
        </Field>
      </section>

      <section>
        <div className="settings-section-title">Quake Mode</div>
        <Field label="Quake Mode" hint="A window that drops down from the top of the screen with a global hotkey.">
          <Toggle checked={settings.quakeMode} onChange={(v) => void update({ quakeMode: v })} label="Quake mode" />
        </Field>
        <Field label="Hotkey" hint="Electron accelerator format (e.g. F12, Ctrl+`)">
          <TextInput
            placeholder="F12"
            value={settings.quakeHotkey}
            disabled={!settings.quakeMode}
            onChange={(e) => void update({ quakeHotkey: e.target.value })}
          />
        </Field>
        <Field label="Hide on Blur">
          <Toggle
            checked={settings.quakeHideOnBlur}
            onChange={(v) => void update({ quakeHideOnBlur: v })}
            label="Hide on blur"
            disabled={!settings.quakeMode}
          />
        </Field>
        <Field label="Height" hint="percent of the work area">
          <NumberInput
            value={settings.quakeHeightPercent}
            min={20}
            max={100}
            step={5}
            onChange={(v) => void update({ quakeHeightPercent: v })}
          />
        </Field>
      </section>
    </>
  )
}
