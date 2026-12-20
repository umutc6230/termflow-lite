import type { IMarker, Terminal } from '@xterm/xterm'

type Accent = { start: number; end: number; foregroundColor: string; backgroundColor?: string }
const removed = /^\s*\d+\s+[-−]\s?/
const added = /^\s*\d+\s+\+\s?/

export function accents(line: string, previous = '', next = ''): Accent[] {
  const result: Accent[] = []
  if (/^\s*[❯>]/.test(line)) return result
  const command = /^\s*[●•]?\s*Background command\s+/.exec(line)
  if (command) {
    const finish = line.indexOf(' completed (exit code')
    result.push({ start: command[0].length, end: finish < 0 ? line.length : finish, foregroundColor: '#adb6c3' })
  }
  const minus = removed.exec(line)
  const prefix = minus || added.exec(line)
  if (prefix) {
    const other = minus ? next : previous
    const pair = (minus ? added : removed).exec(other)
    const start = prefix[0].length
    const a = line.slice(start).split(/(\s+)/)
    const b = pair ? other.slice(pair[0].length).split(/(\s+)/) : []
    let left = start
    let right = line.length
    let i = 0
    while (i < a.length && a[i] === b[i]) left += a[i++].length
    for (let j = 1; j <= Math.min(a.length, b.length) - i && a.at(-j) === b.at(-j); j++) {
      right -= a[a.length - j].length
    }
    const color = minus ? '#ffb4b4' : '#98ecc1'
    const base = minus ? '#351f26' : '#163328'
    const push = (from: number, to: number, bg: string): void => {
      if (to > from) result.push({ start: from, end: to, foregroundColor: color, backgroundColor: bg })
    }
    push(0, left, base)
    push(left, right, pair ? (minus ? '#692e38' : '#20563e') : base)
    push(right, line.length, base)
    return result
  }
  const list = /^\s*\d+[.)]\s+/.exec(line)
  if (list) {
    result.push({ start: 0, end: list[0].length, foregroundColor: '#95caff' })
    const name = /^[\p{L}][\p{L}'’-]*/u.exec(line.slice(list[0].length))
    if (name) result.push({ start: list[0].length, end: list[0].length + name[0].length, foregroundColor: '#ccafff' })
  }
  const rules: [RegExp, string][] = [
    [/UserPromptSubmit|timed out after \d+s/gi, '#ffbe72'],
    [/\b(?:completed \(exit code 0\)|\d+ (?:geçti|passed|test geçti)|0 (?:hata|failed))(?=\s|[.,]|$)/gi, '#80dfa9'],
    [/\b(?:[1-9]\d* (?:failed|hata)|exit code [1-9]\d*)\b/gi, '#ff9199'],
    [/\b[\w.-]+\.(?:md|tsx?|jsx?|py|json|rs|go|css|toml|ya?ml)\b/gi, '#91caff'],
    [/\b\d+(?:[.,]\d+)?\s?(?:km|mm|cm|ms|m|GB|MB|s|dakika|%)(?!\p{L})/giu, '#82dcd0']
  ]
  for (const [pattern, foregroundColor] of rules) {
    for (const match of line.matchAll(pattern)) {
      const start = match.index!
      const end = start + match[0].length
      if (!result.some(x => x.start < end && x.end > start)) result.push({ start, end, foregroundColor })
      if (result.length >= 8) return result
    }
  }
  return result
}

// Keep markers only for visible rows. Never feed styled text back into the PTY.
export function highlightAgent(term: Terminal, enabled: () => boolean): () => void {
  const rows = new Map<number, { key: string; marker: IMarker }>()
  const plain = new Map<number, string>()
  let timer: ReturnType<typeof setTimeout> | undefined
  function refresh(): void {
    timer = undefined
    const buf = term.buffer.active
    const top = buf.viewportY
    const count = buf.type === 'normal' && enabled() ? term.rows : 0
    const lines = Array.from({ length: count }, (_, i) => buf.getLine(top + i)?.translateToString(true) ?? '')
    for (const [y, row] of rows) {
      if (y < top || y >= top + count || row.marker.line !== y || row.marker.isDisposed) {
        row.marker.dispose()
        rows.delete(y)
      }
    }
    for (const y of plain.keys()) {
      if (y < top || y >= top + count) plain.delete(y)
    }
    lines.forEach((line, i) => {
      const y = top + i
      if (plain.get(y) === line) return
      plain.delete(y)
      const before = added.test(line) ? lines[i - 1] : ''
      const after = removed.test(line) ? lines[i + 1] : ''
      const key = [before, line, after].join('\n')
      const old = rows.get(y)
      if (old?.key === key) return
      old?.marker.dispose()
      rows.delete(y)
      if (!line || rows.size >= 100) return
      const spans = accents(line, before, after)
      if (!spans.length) {
        plain.set(y, line)
        return
      }
      const row = buf.getLine(y)
      if (!row) return
      // UTF-16 indices differ from terminal columns for emoji and combined cells.
      const columns: number[] = []
      let offset = 0
      for (let x = 0; x < term.cols && offset < line.length; x++) {
        const cell = row.getCell(x)
        if (!cell?.getWidth()) continue
        columns[offset] = x
        offset += cell.getChars().length || 1
        columns[offset] = x + cell.getWidth()
      }
      const marker = term.registerMarker(y - buf.baseY - buf.cursorY)
      if (!marker) return
      rows.set(y, { key, marker })
      for (const { start, end, ...colors } of spans) {
        const x = columns[start]
        const width = columns[end] - x
        if (width > 0) term.registerDecoration({ marker, x, width, ...colors })
      }
    })
  }
  function schedule(): void {
    timer ??= setTimeout(refresh, 120)
  }
  const listeners = [term.onWriteParsed(schedule), term.onScroll(schedule), term.onResize(schedule),
    term.buffer.onBufferChange(schedule)]
  schedule()
  return () => {
    clearTimeout(timer)
    listeners.forEach(l => l.dispose())
    rows.forEach(r => r.marker.dispose())
  }
}
