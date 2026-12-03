import { useState, type ReactNode } from 'react'

function CopyCodeButton({ code }: { code: string }): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  const copy = async (): Promise<void> => {
    const ipc = typeof window !== 'undefined' ? window.termflow?.clipboard?.writeText : undefined
    let ok = false
    if (ipc) ok = await ipc(code).catch(() => false)
    if (!ok && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      ok = await navigator.clipboard.writeText(code).then(() => true, () => false)
    }
    if (ok) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    }
  }
  return (
    <button type="button" className="md-copy" onClick={() => void copy()} title={copied ? 'Copied' : 'Copy code'} aria-label="Copy code">
      {copied ? 'Copied' : 'Copy'}
    </button>
  )
}

/**
 * Small Markdown renderer for agent replies: headings, lists, tables, fenced code, quotes,
 * inline code, bold/italic and links. Builds React elements, never HTML strings, so text from a
 * transcript cannot inject markup.
 */
export function Markdown({ text }: { text: string }): React.JSX.Element {
  return <div className="md">{blocks(text)}</div>
}

const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\[[^\]\n]+\]\((https?:\/\/[^)\s]+)\))|(\*[^*\n]+\*|_[^_\n]+_)/

export function inline(text: string): ReactNode[] {
  const out: ReactNode[] = []
  let rest = text
  let key = 0
  for (let m = INLINE.exec(rest); m; m = INLINE.exec(rest)) {
    const t = m[0]
    // `_x_` inside a word is a snake_case name (user_id), not emphasis. Checked here, not with a lookbehind,
    // so older iPhone WebViews still parse the regex.
    if (t.startsWith('_') && (/\w/.test(rest[m.index - 1] ?? '') || /\w/.test(rest[m.index + t.length] ?? ''))) {
      out.push(rest.slice(0, m.index + 1))
      rest = rest.slice(m.index + 1)
      continue
    }
    if (m.index) out.push(rest.slice(0, m.index))
    if (m[1]) out.push(<code key={key++}>{t.slice(1, -1)}</code>)
    else if (m[2]) out.push(<strong key={key++}>{inline(t.slice(2, -2))}</strong>)
    else if (m[3]) out.push(<a key={key++} href={m[4]} target="_blank" rel="noreferrer">{t.slice(1, t.indexOf(']('))}</a>)
    else out.push(<em key={key++}>{inline(t.slice(1, -1))}</em>)
    rest = rest.slice(m.index + t.length)
  }
  if (rest) out.push(rest)
  return out
}

const cells = (row: string): string[] => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())
const isRule = (row: string): boolean => /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(row)

export function blocks(text: string): ReactNode[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const out: ReactNode[] = []
  let i = 0
  const k = (): number => out.length
  while (i < lines.length) {
    const line = lines[i]
    const fence = /^\s*(```+|~~~+)\s*([\w+-]*)/.exec(line)
    if (fence) {
      const body: string[] = []
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) body.push(lines[i])
      i++
      const code = body.join('\n')
      out.push(
        <div key={k()} className="md-pre-wrap">
          <pre>{fence[2] && <span className="md-lang">{fence[2]}</span>}<code>{code}</code></pre>
          <CopyCodeButton code={code} />
        </div>
      )
      continue
    }
    if (!line.trim()) { i++; continue }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      const H = `h${Math.min(heading[1].length + 2, 6)}` as 'h3'
      out.push(<H key={k()}>{inline(heading[2])}</H>); i++; continue
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push(<hr key={k()} />); i++; continue }
    if (line.includes('|') && i + 1 < lines.length && isRule(lines[i + 1])) {
      const head = cells(line)
      const rows: string[][] = []
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(cells(lines[i]))
      out.push(<div key={k()} className="md-table"><table>
        <thead><tr>{head.map((c, j) => <th key={j}>{inline(c)}</th>)}</tr></thead>
        <tbody>{rows.map((r, ri) => <tr key={ri}>{head.map((_, j) => <td key={j}>{inline(r[j] ?? '')}</td>)}</tr>)}</tbody>
      </table></div>)
      continue
    }
    if (/^\s*>/.test(line)) {
      const body: string[] = []
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) body.push(lines[i].replace(/^\s*>\s?/, ''))
      out.push(<blockquote key={k()}>{blocks(body.join('\n'))}</blockquote>)
      continue
    }
    const item = /^(\s*)([-*+]|\d+[.)])\s+/
    if (item.test(line)) {
      const ordered = /\d/.test(item.exec(line)![2])
      const items: string[] = []
      for (; i < lines.length && lines[i].trim(); i++) {
        if (item.test(lines[i]) && (item.exec(lines[i])![1].length < 2)) items.push(lines[i].replace(item, ''))
        else if (items.length) items[items.length - 1] += '\n' + lines[i].replace(/^\s{2,4}/, '')
        else break
      }
      const List = ordered ? 'ol' : 'ul'
      out.push(<List key={k()}>{items.map((t, j) => <li key={j}>{t.includes('\n') ? blocks(t) : inline(t)}</li>)}</List>)
      continue
    }
    const para: string[] = []
    for (; i < lines.length && lines[i].trim() && !/^(#{1,6}\s|\s*(```|~~~)|\s*>|\s*([-*+]|\d+[.)])\s)/.test(lines[i]); i++) para.push(lines[i])
    if (!para.length) { para.push(line); i++ }
    out.push(<p key={k()}>{para.flatMap((p, j) => (j ? [<br key={`b${j}`} />, ...inline(p)] : inline(p)))}</p>)
  }
  return out
}
