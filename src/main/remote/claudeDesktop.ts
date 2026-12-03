import { execFile } from 'child_process'
import { open, readdir, readFile, stat } from 'fs/promises'
import { join } from 'path'
import { promisify } from 'util'
import { chatMarkdownFromJsonl, chatMessagesFromJsonl, claudeSessionFile, listJsonlSessions, type ChatView } from '../agentSessions'

const exec = promisify(execFile)
export interface ClaudeDesktopStatus { supported: boolean; running: boolean; pcApp?: boolean; activeIds?: string[]; busyIds?: string[] }

const run = (script: string, env: Record<string, string> = {}, timeout = 10_000) =>
  exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', script], { windowsHide: true, timeout, maxBuffer: 65_536, env: { ...process.env, ...env } })

/** Fixed commands only: a phone cannot supply a path, executable or shell argument. */
export async function claudeDesktop(action: 'status' | 'launch'): Promise<ClaudeDesktopStatus> {
  if (process.platform !== 'win32') {
    if (action === 'launch') throw new Error('Claude Desktop başlatma şu anda yalnızca Windows üzerinde destekleniyor.')
    return { supported: false, running: false }
  }
  const query = "[bool](Get-Process -Name Claude -ErrorAction SilentlyContinue | Select-Object -First 1)"
  let running = (await run(query)).stdout.trim().toLowerCase() === 'true'
  if (action === 'launch' && !running) {
    await run("$ErrorActionPreference='Stop'; $pkg=Get-AppxPackage -Name Claude | Select-Object -First 1; if ($pkg) { $exe=Join-Path $pkg.InstallLocation 'app\\claude.exe' } else { $exe=Join-Path $env:LOCALAPPDATA 'AnthropicClaude\\claude.exe'; if (!(Test-Path -LiteralPath $exe)) { $exe=Join-Path $env:LOCALAPPDATA 'Programs\\Claude\\Claude.exe' } }; if (!(Test-Path -LiteralPath $exe)) { throw 'Claude Desktop kurulu bulunamadı.' }; Start-Process -FilePath $exe")
    running = (await run(query)).stdout.trim().toLowerCase() === 'true'
  }
  return { supported: true, running, activeIds: await activeDesktopSessionIds(), busyIds: running ? await busyDesktopSessionIds() : [] }
}

/**
 * Desktop sessions whose turn is still running. Only transcripts written in the last 15 minutes are read,
 * and only their tail, so the phone can poll this every few seconds.
 */
export async function busyDesktopSessionIds(now = Date.now()): Promise<string[]> {
  const recent = (await listJsonlSessions('claude', 1000)).filter((s) => s.app === 'desktop' && now - s.updatedAt < 15 * 60_000)
  const busy: string[] = []
  for (const s of recent) {
    const file = await claudeSessionFile(s.id)
    if (!file) continue
    try {
      const fh = await open(file, 'r')
      try {
        const { size } = await fh.stat()
        const start = Math.max(0, size - 256 * 1024)
        const buf = Buffer.alloc(size - start)
        await fh.read(buf, 0, buf.length, start)
        const text = buf.toString('utf8')
        if (chatMessagesFromJsonl(start ? text.slice(text.indexOf('\n') + 1) : text, 1, now).busy) busy.push(s.id)
      } finally { await fh.close() }
    } catch { /* unreadable transcript: not shown as running */ }
  }
  return busy
}

let activeCache: { at: number; ids: string[] | undefined } | null = null

/**
 * Session ids Desktop's sidebar can show: Desktop keeps one folder per account/org and only lists the signed-in one,
 * so a session of the other account (several Claude accounts on one PC) can never be found there.
 * The signed-in folder is the one Desktop wrote to last; archived sessions are left out. undefined = unknown, do not filter.
 */
export async function activeDesktopSessionIds(): Promise<string[] | undefined> {
  if (activeCache && Date.now() - activeCache.at < 15_000) return activeCache.ids
  const root = join(process.env.APPDATA ?? '', 'Claude', 'claude-code-sessions')
  let best: { dir: string; mtime: number; files: string[] } | undefined
  for (const account of await readdir(root).catch(() => [])) {
    for (const org of await readdir(join(root, account)).catch(() => [])) {
      const dir = join(root, account, org)
      const files = (await readdir(dir).catch(() => [])).filter((n) => /^local_.+\.json$/.test(n))
      for (const name of files) {
        const mtime = (await stat(join(dir, name)).catch(() => undefined))?.mtimeMs ?? 0
        if (!best || mtime > best.mtime) best = { dir, mtime, files }
      }
    }
  }
  let ids: string[] | undefined
  if (best) {
    ids = []
    for (const name of best.files) {
      try {
        const item = JSON.parse(await readFile(join(best.dir, name), 'utf8')) as { cliSessionId?: unknown; isArchived?: unknown }
        if (typeof item.cliSessionId === 'string' && item.isArchived !== true) ids.push(item.cliSessionId)
      } catch { /* half-written file: skip */ }
    }
  }
  activeCache = { at: Date.now(), ids }
  return ids
}

const ID = /^[a-zA-Z0-9_-]{1,160}$/
const TAIL_BYTES = 2 * 1024 * 1024

/** Recent chat of a Desktop session, read from the tail of its transcript so big sessions stay cheap. */
export async function claudeDesktopMessages(id: unknown, max = 120): Promise<ChatView> {
  if (typeof id !== 'string' || !ID.test(id)) throw new Error('Geçersiz oturum.')
  const file = await claudeSessionFile(id)
  if (!file) throw new Error('Oturum dökümü bulunamadı.')
  const limit = Math.max(20, Math.min(1000, Math.floor(max)))
  const tailBytes = limit > 120 ? Math.min(8 * 1024 * 1024, TAIL_BYTES * Math.ceil(limit / 120)) : TAIL_BYTES
  const fh = await open(file, 'r')
  try {
    const { size } = await fh.stat()
    const start = Math.max(0, size - tailBytes)
    const buf = Buffer.alloc(size - start)
    await fh.read(buf, 0, buf.length, start)
    const text = buf.toString('utf8')
    const view = chatMessagesFromJsonl(start ? text.slice(text.indexOf('\n') + 1) : text, limit)
    const queued = queue.get(id)
    return queued?.length ? { ...view, queued: [...queued] } : view
  } finally { await fh.close() }
}

/** Whole session as Markdown for the phone's share sheet (not tail-limited like claudeDesktopMessages). */
export async function claudeDesktopExport(id: unknown, title: unknown): Promise<string> {
  if (typeof id !== 'string' || !ID.test(id)) throw new Error('Geçersiz oturum.')
  const file = await claudeSessionFile(id)
  if (!file) throw new Error('Oturum dökümü bulunamadı.')
  return chatMarkdownFromJsonl(await readFile(file, 'utf8'), typeof title === 'string' && title.trim() ? title.slice(0, 200) : 'Claude oturumu')
}

// Messages sent while a session is working wait here (not in Claude Desktop's own composer queue, which is lost
// when the sidebar switches to another session) and go out one by one once the session is idle.
const queue = new Map<string, string[]>()
let drainTimer: ReturnType<typeof setInterval> | undefined
let draining = false
async function drainQueue(): Promise<void> {
  if (draining) return
  draining = true
  try {
    for (const [id, items] of queue) {
      if (!items.length) { queue.delete(id); continue }
      let busy = true
      try { busy = (await claudeDesktopMessages(id)).busy } catch { /* transcript unreadable: try later */ }
      if (busy) continue
      try { await drive({ TF_TITLE: await uniqueTitle(id), TF_TEXT: items[0] }); items.shift() } catch { /* Desktop closed or busy UI: retry next tick */ }
      if (!items.length) queue.delete(id)
      break // one send per tick so the transcript can show the new turn before the next check
    }
  } finally {
    draining = false
    if (!queue.size && drainTimer) { clearInterval(drainTimer); drainTimer = undefined }
  }
}

// UI Automation: open a deep link (TF_URL, new session) or select the session row in Claude Desktop's sidebar, paste into its "Prompt" box, press Enter.
// Title and text arrive through env vars, never inside the script text.
const SEND_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms
Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h); [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr p); [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId(); [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool f); [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);'
$A = [System.Windows.Automation.AutomationElement]; $S = [System.Windows.Automation.TreeScope]::Descendants
if ($env:TF_URL) { Start-Process $env:TF_URL; Start-Sleep -Milliseconds 2500 }
$p = Get-Process -Name Claude -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (!$p) {
  # Only in the tray (window closed): launching the exe again makes the single running instance open its window.
  $exe = Get-Process -Name Claude -ErrorAction SilentlyContinue | Where-Object { $_.Path } | Select-Object -First 1 -ExpandProperty Path
  if (!$exe) { throw 'Claude Desktop PC''de calismiyor.' }
  Start-Process -FilePath $exe
  for ($i = 0; $i -lt 30 -and !$p; $i++) {
    Start-Sleep -Milliseconds 300
    $p = Get-Process -Name Claude -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  }
  if (!$p) { throw 'Claude Desktop penceresi açılamadı.' }
  Start-Sleep -Milliseconds 1500
}
$h = $p.MainWindowHandle
if ([W.U]::IsIconic($h)) { [W.U]::ShowWindow($h, 9) | Out-Null }
if ([W.U]::GetForegroundWindow() -ne $h) {
  # Windows only lets a process that just produced input take the foreground. An unassigned key (0xE8) does that;
  # Alt would toggle Electron's hidden menu bar, which then swallows the keys meant for the page.
  [W.U]::keybd_event(0xE8, 0, 0, [UIntPtr]::Zero); [W.U]::keybd_event(0xE8, 0, 2, [UIntPtr]::Zero)
  [W.U]::SetForegroundWindow($h) | Out-Null
  Start-Sleep -Milliseconds 300
}
if ([W.U]::GetForegroundWindow() -ne $h) {
  # A background app (TermFlow in the tray, PC idle) is often refused the foreground: borrow the input queue of the window that has it.
  $fg = [W.U]::GetWindowThreadProcessId([W.U]::GetForegroundWindow(), [IntPtr]::Zero); $me = [W.U]::GetCurrentThreadId()
  [W.U]::AttachThreadInput($me, $fg, $true) | Out-Null
  try { [W.U]::BringWindowToTop($h) | Out-Null; [W.U]::SetForegroundWindow($h) | Out-Null } finally { [W.U]::AttachThreadInput($me, $fg, $false) | Out-Null }
  Start-Sleep -Milliseconds 300
}
$root = $A::FromHandle($h)
$trust = $root.FindFirst($S, (New-Object System.Windows.Automation.PropertyCondition($A::NameProperty, 'Trust this workspace?')))
if ($trust) {
  if (!$env:TF_TRUST) { throw 'TRUST_REQUIRED: Claude Desktop bu klasor icin guven onayi bekliyor.' }
  # Accept button of the trust dialog; its exact label is not documented, so match the usual ones.
  # Only buttons next to the dialog text are candidates (up to three ancestors), never the whole window.
  $ok = $null; $scope = $trust; $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  for ($i = 0; $i -lt 3 -and !$ok; $i++) {
    $scope = $walker.GetParent($scope)
    if (!$scope -or $scope -eq $root) { break }
    $ok = $scope.FindAll($S, (New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button))) |
      Where-Object { $_.Current.Name -match '^(Trust|Yes|Allow|Continue)' } | Select-Object -First 1
  }
  if (!$ok) { throw 'Guven onayi dugmesi bulunamadi; PC''de onaylayin.' }
  $ok.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
  Start-Sleep -Milliseconds 1200
}
if ($env:TF_TITLE) {
# Row names can carry a badge after the title ("<title> Open", "<title> Started by Claude from ..."): exact match first, then title + space.
# Older sessions sit behind "Show N more in Older": press it until the row shows up.
# Desktop 2026-11: session rows became Hyperlink (were Button); accept both.
$RowCond = New-Object System.Windows.Automation.OrCondition((New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)), (New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Hyperlink)))
function Find-Rows {
  $all = @($root.FindAll($S, $RowCond) |
    Where-Object { $_.Current.ClassName -like '*hit-row-main*' })
  $exact = @($all | Where-Object { $_.Current.Name -eq $env:TF_TITLE })
  if ($exact.Count) { return ,$exact }
  return ,@($all | Where-Object { $_.Current.Name.StartsWith($env:TF_TITLE + ' ') })
}
$rows = Find-Rows
for ($more = 0; $rows.Count -eq 0 -and $more -lt 12; $more++) {
  $show = $root.FindAll($S, (New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button))) |
    Where-Object { $_.Current.Name -like 'Show * more*' } | Select-Object -First 1
  if (!$show) { break }
  $show.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); Start-Sleep -Milliseconds 900
  $rows = Find-Rows
}
# Rows scrolled out of the sidebar are not in the UIA tree: scroll the list that holds the rows step by step and look again.
if ($rows.Count -eq 0) {
  $first = $root.FindAll($S, $RowCond) |
    Where-Object { $_.Current.ClassName -like '*hit-row-main*' } | Select-Object -First 1
  $list = $first; $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  while ($list -and $list -ne $root -and !($list.GetCurrentPropertyValue($A::IsScrollPatternAvailableProperty))) { $list = $walker.GetParent($list) }
  if ($list -and $list -ne $root) {
    $sp = $list.GetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern)
    $pct = 0; $n = 0
    while ($rows.Count -eq 0 -and $pct -le 100 -and $n -lt 40 -and $sp.Current.VerticallyScrollable) {
      $n++
      $sp.SetScrollPercent([System.Windows.Automation.ScrollPattern]::NoScroll, $pct); Start-Sleep -Milliseconds 400
      $rows = Find-Rows
      if ($rows.Count) { break }
      $show = $root.FindAll($S, (New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button))) |
        Where-Object { $_.Current.Name -like 'Show * more*' } | Select-Object -First 1
      # A newly shown "Show more" grows the list: press it and look at the same spot again.
      if ($show) { $show.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); Start-Sleep -Milliseconds 900; $rows = Find-Rows } else { $pct += 10 }
    }
  }
}
if ($rows.Count -gt 1) { throw 'Ayni baslikta birden fazla oturum var; mesaj yanlis oturuma gidebilecegi icin gonderilmedi.' }
$btn = $rows | Select-Object -First 1
if (!$btn) { throw 'Oturum Claude Desktop kenar cubugunda bulunamadi (arsivlenmis ya da listede gorunmuyor olabilir).' }
$btn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
}
if ($env:TF_MODEL -or $env:TF_EFFORT) {
  # Composer's "Model: <name> <effort>" menu: models are radio items, effort levels sit in the "Effort" submenu.
  Start-Sleep -Milliseconds 700
  $BT = [System.Windows.Automation.ControlType]
  function Find-Named($type, $pattern) {
    $root.FindAll($S, (New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, $type))) | Where-Object { $_.Current.Name -like $pattern } | Select-Object -First 1
  }
  function Open-Menu {
    $m = $null
    for ($i = 0; $i -lt 20 -and !$m; $i++) { $m = Find-Named ($BT::Button) 'Model: *'; if (!$m) { Start-Sleep -Milliseconds 150 } }
    if (!$m) { throw 'Claude Desktop model menusu bulunamadi.' }
    $e = $m.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
    if ($e.Current.ExpandCollapseState -ne 'Expanded') { $e.Expand(); Start-Sleep -Milliseconds 600 }
    $e
  }
  function Pick-Radio($pattern, $missing) {
    $r = Find-Named ($BT::RadioButton) $pattern
    if (!$r) { throw $missing }
    if (!$r.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected) {
      $r.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); Start-Sleep -Milliseconds 500
    }
  }
  # Selecting the session row re-renders the composer and can close a menu opened too early: start over a few times.
  for ($try = 1; ; $try++) {
  $menu = $null
  try {
    if ($env:TF_MODEL) {
      $menu = Open-Menu; Pick-Radio "$($env:TF_MODEL)*" 'Bu model Claude Desktop menusunde yok.'
      # Mid-session switch asks for confirmation ("Switch model?"); the phone already chose, so accept it.
      for ($i = 0; $i -lt 8; $i++) {
        $ok = $root.FindAll($S, (New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, $BT::Button))) | Where-Object { $_.Current.Name -match '^(Switch|Switch model|Switch anyway|Confirm|Continue)$' -and $_.Current.IsEnabled } | Select-Object -First 1
        if ($ok) { $ok.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); Start-Sleep -Milliseconds 500; break }
        Start-Sleep -Milliseconds 150
      }
    }
    if ($env:TF_EFFORT) {
      $menu = Open-Menu
      $eff = Find-Named ($BT::MenuItem) 'Effort*'
      if (!$eff) { throw 'Bu model icin effort ayari yok.' }
      # The submenu only opens from the keyboard, so the key must land on the Effort item of Claude's own window.
      $sub = $eff.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
      for ($i = 0; $i -lt 4 -and $sub.Current.ExpandCollapseState -ne 'Expanded'; $i++) {
        if ([W.U]::GetForegroundWindow() -ne $h) { [W.U]::SetForegroundWindow($h) | Out-Null; Start-Sleep -Milliseconds 200 }
        $eff.SetFocus(); Start-Sleep -Milliseconds 250
        if ([W.U]::GetForegroundWindow() -ne $h -or !$eff.Current.HasKeyboardFocus) { throw 'Claude Desktop odakta degil (PC kilitli ya da baska pencere one gecti); effort degistirilmedi.' }
        [System.Windows.Forms.SendKeys]::SendWait('{RIGHT}'); Start-Sleep -Milliseconds 700
      }
      Pick-Radio "$($env:TF_EFFORT)*" 'Bu effort seviyesi bu modelde yok.'
    }
    break
  } catch {
    if ($try -ge 3 -or "$_" -like '*odakta degil*') { throw }
    Start-Sleep -Milliseconds 900
  } finally {
    try { if ($menu -and $menu.Current.ExpandCollapseState -ne 'Collapsed') { $menu.Collapse(); Start-Sleep -Milliseconds 300 } } catch {}
  }
  }
}
if ($env:TF_CHOICES) {
  # Next-step box / other choice prompts: the buttons after the box's "Dismiss" and before the composer's "Add".
  Start-Sleep -Milliseconds 800
  $all = @($root.FindAll($S, (New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button))))
  $names = @($all | ForEach-Object { $_.Current.Name })
  $add = [Array]::LastIndexOf($names, 'Add'); $dis = if ($add -gt 0) { [Array]::LastIndexOf($names, 'Dismiss', $add) } else { -1 }
  # a..b counts down when a > b: no buttons between them means no choices
  $opts = @(); if ($dis -ge 0 -and $add - $dis -gt 1) { $opts = @($all[($dis + 1)..($add - 1)] | Where-Object { $_.Current.Name -and $_.Current.IsEnabled -and $_.Current.ClassName -notlike '*railcard*' }) }
  if ($env:TF_CHOICES -eq '?') { ConvertTo-Json -Compress @(@($opts | ForEach-Object { $_.Current.Name })); exit 0 }
  $b = $opts | Where-Object { $_.Current.Name -eq $env:TF_CHOICES } | Select-Object -First 1
  if (!$b) { throw 'Bu secenek artik Claude Desktop''ta yok.' }
  $b.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
  'ok'; exit 0
}
if ($env:TF_ANSWERS) {
  # AskUserQuestion card: option buttons ("<label> <description>"), an "Other" button with a text box, then Submit/Next.
  $answers = @($env:TF_ANSWERS | ConvertFrom-Json)
  $BT = [System.Windows.Automation.ControlType]
  function Buttons($scope) { @($scope.FindAll($S, (New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, $BT::Button)))) }
  function Invoke-El($el) { $el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); Start-Sleep -Milliseconds 350 }
  foreach ($ans in $answers) {
    $card = $null
    for ($i = 0; $i -lt 25 -and !$card; $i++) {
      $card = @($root.FindAll($S, (New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, $BT::Group))) | Where-Object { $_.Current.ClassName -like '*epitaxy-question-card*' }) | Select-Object -First 1
      if (!$card) { Start-Sleep -Milliseconds 200 }
    }
    if (!$card) { throw 'Claude Desktop''ta bekleyen soru karti bulunamadi (soru zaten cevaplanmis olabilir).' }
    $want = ([string]$ans.question -replace '\s+', ' ').Trim()
    $have = ($card.Current.Name -replace '\s+', ' ').Trim()
    if ($want -and !$have.StartsWith($want.Substring(0, [Math]::Min(60, $want.Length)))) { throw 'Desktop''taki soru beklenenle ayni degil; cevap gonderilmedi.' }
    $opts = @(Buttons $card | Where-Object { $_.Current.ClassName -like '*epitaxy-answer-option*' })
    foreach ($label in @($ans.labels)) {
      if (!$label) { continue }
      $b = @($opts | Where-Object { $_.Current.Name -eq $label }) + @($opts | Where-Object { $_.Current.Name.StartsWith($label + ' ') }) | Select-Object -First 1
      if (!$b) { throw "Secenek bulunamadi: $label" }
      Invoke-El $b
    }
    if ($ans.other) {
      $o = Buttons $card | Where-Object { $_.Current.Name -eq 'Other' } | Select-Object -First 1
      if (!$o) { throw 'Other secenegi bulunamadi.' }
      Invoke-El $o
      $box = $null
      for ($i = 0; $i -lt 15 -and !$box; $i++) { $box = $card.FindFirst($S, (New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, $BT::Edit))); if (!$box) { Start-Sleep -Milliseconds 150 } }
      if (!$box) { throw 'Other metin kutusu bulunamadi.' }
      $box.SetFocus(); Start-Sleep -Milliseconds 150
      if ([W.U]::GetForegroundWindow() -ne $h -or !$box.Current.HasKeyboardFocus) { throw 'Claude Desktop odakta degil; cevap yazilmadi.' }
      $old = [System.Windows.Forms.Clipboard]::GetDataObject()
      try { [System.Windows.Forms.Clipboard]::SetText([string]$ans.other); [System.Windows.Forms.SendKeys]::SendWait('^v'); Start-Sleep -Milliseconds 250 }
      finally { try { if ($old) { [System.Windows.Forms.Clipboard]::SetDataObject($old, $true) } else { [System.Windows.Forms.Clipboard]::Clear() } } catch {} }
    }
    Start-Sleep -Milliseconds 300
    # Single-choice cards may move on by themselves; otherwise press Next/Submit (they sit beside the card, not inside it).
    $go = Buttons $root | Where-Object { $_.Current.Name -match '^(Submit|Next)$' -and $_.Current.IsEnabled } | Select-Object -First 1
    if ($go) { Invoke-El $go }
    Start-Sleep -Milliseconds 500
  }
  'ok'; exit 0
}
if (!$env:TF_TEXT) { 'ok'; exit 0 }
$box = $null
for ($i = 0; $i -lt 20 -and !$box; $i++) {
  Start-Sleep -Milliseconds 150
  $box = $root.FindFirst($S, (New-Object System.Windows.Automation.AndCondition(
    (New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)),
    (New-Object System.Windows.Automation.PropertyCondition($A::NameProperty, 'Prompt')))))
}
if (!$box) { throw 'Claude Desktop mesaj kutusu bulunamadi.' }
# Keys go to whatever has the focus: refuse to type unless Claude's window and its Prompt box really have it.
function Assert-Focus {
  if ([W.U]::GetForegroundWindow() -ne $h -or !$box.Current.HasKeyboardFocus) { throw 'Claude Desktop odakta degil; mesaj baska bir pencereye yazilmasin diye gonderilmedi.' }
}
$box.SetFocus(); Start-Sleep -Milliseconds 100
Assert-Focus
$old = [System.Windows.Forms.Clipboard]::GetDataObject()
try {
  [System.Windows.Forms.Clipboard]::SetText($env:TF_TEXT)
  Assert-Focus
  [System.Windows.Forms.SendKeys]::SendWait('^v'); Start-Sleep -Milliseconds 250
  Assert-Focus
  [System.Windows.Forms.SendKeys]::SendWait('{ENTER}'); Start-Sleep -Milliseconds 200
} finally {
  # The message never stays on the clipboard, also when sending failed half way.
  try { if ($old) { [System.Windows.Forms.Clipboard]::SetDataObject($old, $true) } else { [System.Windows.Forms.Clipboard]::Clear() } } catch {}
}
'ok'
`

/** Sends a message to the live Desktop session by driving its window. */
export async function claudeDesktopSend(id: unknown, text: unknown): Promise<true> {
  if (process.platform !== 'win32') throw new Error('Yalnızca Windows üzerinde destekleniyor.')
  if (typeof id !== 'string' || !ID.test(id)) throw new Error('Geçersiz oturum.')
  if (typeof text !== 'string' || !text.trim() || text.length > 20_000) throw new Error('Mesaj boş ya da çok uzun.')
  const waiting = queue.get(id)
  let busy = Boolean(waiting?.length)
  if (!busy) { try { busy = (await claudeDesktopMessages(id)).busy } catch { /* unknown: send directly */ } }
  if (busy) {
    await uniqueTitle(id) // fail now (wrong account etc.), not silently later
    queue.set(id, [...(waiting ?? []), text])
    drainTimer ??= setInterval(() => { void drainQueue() }, 4000)
    return true
  }
  await drive({ TF_TITLE: await uniqueTitle(id), TF_TEXT: text })
  return true
}

export interface QuestionAnswer { labels: string[]; other?: string }

/** Answers a pending AskUserQuestion card of a Desktop session; only labels of the card's own options are accepted. */
export async function claudeDesktopAnswer(id: unknown, toolId: unknown, answers: unknown): Promise<true> {
  if (process.platform !== 'win32') throw new Error('Yalnızca Windows üzerinde destekleniyor.')
  if (typeof id !== 'string' || !ID.test(id)) throw new Error('Geçersiz oturum.')
  const pending = (await claudeDesktopMessages(id)).question
  if (!pending || pending.id !== toolId) throw new Error('Bu soru artık beklemiyor; ekran yenileniyor.')
  if (!Array.isArray(answers) || answers.length !== pending.questions.length) throw new Error('Her soruya bir cevap gerekli.')
  const list = pending.questions.map((q, i) => {
    const a = (answers[i] ?? {}) as { labels?: unknown; other?: unknown }
    const labels = Array.isArray(a.labels) ? a.labels.filter((l): l is string => typeof l === 'string') : []
    if (labels.some((l) => !q.options.some((o) => o.label === l))) throw new Error('Geçersiz seçenek.')
    const other = typeof a.other === 'string' ? a.other.trim().slice(0, 5000) : ''
    if (!labels.length && !other) throw new Error('Her soru için bir seçim yapın ya da cevap yazın.')
    if (!q.multiSelect && labels.length + (other ? 1 : 0) > 1) throw new Error('Bu soruda tek seçim yapılabilir.')
    return { question: q.question, labels, ...(other ? { other } : {}) }
  })
  await drive({ TF_TITLE: await uniqueTitle(id), TF_ANSWERS: JSON.stringify(list) })
  return true
}

/** Title of the Desktop session; the sidebar row is found by it, so two sessions with one title cannot be told apart. */
async function uniqueTitle(id: string): Promise<string> {
  const sessions = (await listJsonlSessions('claude', 1000)).filter((s) => s.app === 'desktop')
  const session = sessions.find((s) => s.id === id)
  if (!session?.title) throw new Error('Desktop oturumu bulunamadı.')
  const active = await activeDesktopSessionIds()
  if (active && !active.includes(id)) throw new Error('Bu oturum Claude Desktop’ta şu an açık olan hesaba ait değil (ya da arşivlenmiş); o hesaba geçince gönderilebilir.')
  if (sessions.some((s) => s.id !== id && s.title === session.title)) throw new Error('Aynı başlıkta birden fazla Desktop oturumu var; birini yeniden adlandırın.')
  return session.title
}

// Menu labels in Claude Desktop start with these words; the phone only picks a key, never free text.
const MODELS = { opus: 'Opus', sonnet: 'Sonnet', fable: 'Fable', haiku: 'Haiku' } as const
const EFFORTS = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra', max: 'Max' } as const
export interface ClaudeDesktopOptions { model?: keyof typeof MODELS; effort?: keyof typeof EFFORTS }

const optionFiles = new Map<string, string>()

/** Model and effort of a Desktop session, as Desktop itself stores them. */
export async function claudeDesktopOptions(id: unknown): Promise<ClaudeDesktopOptions> {
  if (typeof id !== 'string' || !ID.test(id)) throw new Error('Geçersiz oturum.')
  const parse = async (path: string): Promise<ClaudeDesktopOptions | undefined> => {
    try {
      const item = JSON.parse(await readFile(path, 'utf8')) as { cliSessionId?: unknown; model?: unknown; effort?: unknown }
      if (item.cliSessionId !== id) return undefined
      const model = (Object.keys(MODELS) as (keyof typeof MODELS)[]).find((m) => typeof item.model === 'string' && item.model.includes(m))
      const effort = typeof item.effort === 'string' && item.effort in EFFORTS ? item.effort as keyof typeof EFFORTS : undefined
      return { model, effort }
    } catch { return undefined }
  }
  const known = optionFiles.get(id)
  const hit = known && await parse(known)
  if (hit) return hit
  const root = join(process.env.APPDATA ?? '', 'Claude', 'claude-code-sessions')
  for (const account of await readdir(root).catch(() => [])) {
    for (const org of await readdir(join(root, account)).catch(() => [])) {
      for (const name of await readdir(join(root, account, org)).catch(() => [])) {
        if (!/^local_.+\.json$/.test(name)) continue
        const path = join(root, account, org, name)
        const found = await parse(path)
        if (found) { optionFiles.set(id, path); return found }
      }
    }
  }
  return {}
}

/** Changes model and/or effort of a Desktop session through the composer's model menu. */
export async function claudeDesktopSet(id: unknown, model: unknown, effort: unknown): Promise<ClaudeDesktopOptions> {
  if (process.platform !== 'win32') throw new Error('Yalnızca Windows üzerinde destekleniyor.')
  if (typeof id !== 'string' || !ID.test(id)) throw new Error('Geçersiz oturum.')
  const m = typeof model === 'string' && Object.hasOwn(MODELS, model) ? MODELS[model as keyof typeof MODELS] : undefined
  const e = typeof effort === 'string' && Object.hasOwn(EFFORTS, effort) ? EFFORTS[effort as keyof typeof EFFORTS] : undefined
  if ((model !== undefined && !m) || (effort !== undefined && !e) || (!m && !e)) throw new Error('Geçersiz model ya da effort.')
  await drive({ TF_TITLE: await uniqueTitle(id), ...(m ? { TF_MODEL: m } : {}), ...(e ? { TF_EFFORT: e } : {}) })
  // Desktop saves the choice to the session file a moment later (measured: a bit over 2 s).
  let now: ClaudeDesktopOptions = {}
  for (let i = 0; i < 24; i++) {
    now = await claudeDesktopOptions(id)
    if ((!m || now.model === model) && (!e || now.effort === effort)) break
    await new Promise((r) => setTimeout(r, 250))
  }
  return now
}

/** Choice buttons Desktop shows for a session (next-step box etc.); `pick` presses one of them instead. */
export async function claudeDesktopChoices(id: unknown, pick?: unknown): Promise<string[] | true> {
  if (process.platform !== 'win32') throw new Error('Yalnızca Windows üzerinde destekleniyor.')
  if (typeof id !== 'string' || !ID.test(id)) throw new Error('Geçersiz oturum.')
  if (pick !== undefined && (typeof pick !== 'string' || !pick.trim() || pick === '?' || pick.length > 200)) throw new Error('Geçersiz seçenek.')
  const out = await drive({ TF_TITLE: await uniqueTitle(id), TF_CHOICES: pick === undefined ? '?' : pick })
  if (pick !== undefined) return true
  const list: unknown = JSON.parse(out.trim().split(/\r?\n/).pop() || '[]')
  return (Array.isArray(list) ? list : [list]).filter((s): s is string => typeof s === 'string')
}

async function drive(env: Record<string, string>): Promise<string> {
  try {
    return (await run(SEND_SCRIPT, env, 60_000)).stdout
  } catch (e) {
    const msg = (e as { stderr?: string }).stderr?.split(/\r?\n/).find((l) => l.trim() && !/^\s*(At |\+|CategoryInfo|FullyQualified)/.test(l))
    throw new Error(msg?.trim() || 'Claude Desktop’a gönderilemedi.')
  }
}

/**
 * New Desktop Code session in a project folder via Desktop's own `claude://code/new?folder=` deep link,
 * then sends the first message if one was given. Only folders of existing Desktop sessions are accepted.
 */
export async function claudeDesktopNew(cwd: unknown, text: unknown, trust?: unknown): Promise<true> {
  if (process.platform !== 'win32') throw new Error('Yalnızca Windows üzerinde destekleniyor.')
  if (typeof cwd !== 'string' || !cwd) throw new Error('Geçersiz proje.')
  if (text !== undefined && (typeof text !== 'string' || text.length > 20_000)) throw new Error('Mesaj çok uzun.')
  const known = (await listJsonlSessions('claude', 1000)).some((s) => s.app === 'desktop' && s.cwd === cwd)
  if (!known) throw new Error('Bu proje Claude Desktop oturumlarında bulunamadı.')
  await drive({ TF_URL: `claude://code/new?folder=${encodeURIComponent(cwd)}`, TF_TEXT: (text ?? '').trim(), ...(trust === true ? { TF_TRUST: '1' } : {}) })
  return true
}

/** Lock or shut down the PC. Fixed commands; the phone only picks which one. */
export async function pcPower(action: 'lock' | 'shutdown'): Promise<true> {
  if (process.platform !== 'win32') throw new Error('Yalnızca Windows üzerinde destekleniyor.')
  if (action === 'lock') await exec('rundll32.exe', ['user32.dll,LockWorkStation'], { windowsHide: true })
  else await exec('shutdown.exe', ['/s', '/t', '5'], { windowsHide: true })
  return true
}
