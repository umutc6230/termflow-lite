import { describe, expect, it } from 'vitest'
import { chatMarkdownFromJsonl } from '../agentSessions'

describe('sohbet MD disa aktarimi', () => {
  it('Claude dokumu: mesaj, komut, duzenleme ve sonuc', () => {
    const rows = [
      { type: 'user', timestamp: '2026-11-14T10:00:00Z', message: { content: 'testleri calistir' } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Calistiriyorum' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }, { type: 'tool_use', id: 't2', name: 'Edit', input: { file_path: 'a.ts', old_string: 'x', new_string: 'y' } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: '5 passed' }] } }
    ]
    const md = chatMarkdownFromJsonl(rows.map((r) => JSON.stringify(r)).join('\n'), 'Baslik')
    expect(md).toContain('# Baslik')
    expect(md).toContain('testleri calistir')
    expect(md).toContain('```bash\nnpm test\n```')
    expect(md).toContain('- x\n+ y')
    expect(md).toContain('5 passed')
  })
})
