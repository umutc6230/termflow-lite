import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { Markdown } from './markdown'

const html = (t: string): string => renderToStaticMarkup(<Markdown text={t} />)

describe('Markdown', () => {
  it('renders tables, code, lists and inline styles', () => {
    const out = html('## Baslik\n\n| A | B |\n|---|:-:|\n| `x` | **y** |\n\n```ts\nconst a = 1\n```\n\n- bir\n- iki\n\n1. ilk\n\nmetin *vurgu* [link](https://x.com)')
    expect(out).toContain('<h4>Baslik</h4>')
    expect(out).toContain('<th>A</th>')
    expect(out).toContain('<td><code>x</code></td><td><strong>y</strong></td>')
    expect(out).toContain('<span class="md-lang">ts</span><code>const a = 1</code>')
    expect(out).toContain('<div class="md-pre-wrap">')
    expect(out).toContain('class="md-copy"')
    expect(out).toContain('<ul><li>bir</li><li>iki</li></ul>')
    expect(out).toContain('<ol><li>ilk</li></ol>')
    expect(out).toContain('<em>vurgu</em>')
    expect(out).toContain('<a href="https://x.com" target="_blank" rel="noreferrer">link</a>')
  })
  it('keeps snake_case names whole but still reads _emphasis_', () => {
    expect(html('use agent_chat_view and user_id')).toContain('<p>use agent_chat_view and user_id</p>')
    expect(html('this is _important_ here')).toContain('<p>this is <em>important</em> here</p>')
  })

  it('never turns text into markup', () => {
    const out = html('<img src=x onerror=alert(1)> [x](javascript:alert(1))')
    expect(out).not.toContain('<img')
    expect(out).not.toContain('href="javascript')
  })
})
