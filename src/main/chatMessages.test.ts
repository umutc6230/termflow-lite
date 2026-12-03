import { describe, expect, it } from 'vitest'
import { chatMessagesFromJsonl } from './agentSessions'

const T = Date.parse('2026-11-11T10:00:00Z')
const jsonl = (rows: object[]): string => rows.map((r) => JSON.stringify(r)).join('\n')

describe('chatMessagesFromJsonl', () => {
  it('shows prompts, answers and tool steps; drops tool results, meta and broken lines', () => {
    const raw = jsonl([
      { type: 'user', message: { content: 'merhaba' }, timestamp: '2026-11-11T10:00:00Z' },
      { type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'thinking', thinking: 'x' }, { type: 'text', text: 'bakiyorum' }, { type: 'tool_use', name: 'Bash', input: { command: 'npm  test' } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', content: 'out' }] } },
      { type: 'user', isMeta: true, message: { content: 'gizli' } },
      { type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'bitti' }] } }
    ]) + '\n{bozuk'
    expect(chatMessagesFromJsonl(raw, 120, T)).toEqual({
      busy: false,
      messages: [
        { role: 'user', text: 'merhaba', at: T },
        { role: 'assistant', text: 'bakiyorum', at: undefined },
        { role: 'tool', text: 'Bash: npm test', at: undefined },
        { role: 'assistant', text: 'bitti', at: undefined }
      ]
    })
  })
  it('shows messages queued while busy and keeps the turn busy', () => {
    const raw = jsonl([
      { type: 'user', message: { content: 'is' }, timestamp: '2026-11-11T10:00:00Z' },
      { type: 'queue-operation', operation: 'enqueue', content: 'emilen' },
      { type: 'queue-operation', operation: 'remove', content: 'emilen' },
      { type: 'attachment', attachment: { type: 'queued_command', prompt: 'emilen' } },
      { type: 'queue-operation', operation: 'enqueue', content: 'tuketilen' },
      { type: 'queue-operation', operation: 'dequeue' },
      { type: 'queue-operation', operation: 'enqueue', content: 'bekleyen' }
    ])
    const view = chatMessagesFromJsonl(raw, 120, T)
    expect(view.busy).toBe(true)
    expect(view.messages.map((m) => [m.text, m.queued ?? false])).toEqual([['is', false], ['emilen', false], ['bekleyen', true]])
  })
  it('stops showing busy for a turn that never ended long ago', () => {
    const raw = jsonl([{ type: 'user', message: { content: 'eski' }, timestamp: '2026-11-11T09:00:00Z' }])
    expect(chatMessagesFromJsonl(raw, 120, T).busy).toBe(false)
  })

  it('attaches expandable tool details for edits and described commands and reports truncation', () => {
    const raw = jsonl([
      { type: 'user', message: { content: '1' } },
      { type: 'assistant', message: { stop_reason: 'tool_use', content: [
        { type: 'tool_use', name: 'Edit', input: { file_path: 'a.ts', old_string: 'a', new_string: 'b' } },
        { type: 'tool_use', name: 'Bash', input: { description: 'Run suite', command: 'npx vitest run' } }
      ] } },
      { type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } }
    ])
    const full = chatMessagesFromJsonl(raw, 120, T)
    expect(full.truncated).toBeUndefined()
    expect(full.messages[1].detail).toBe('- a\n+ b')
    expect(full.messages[2].detail).toBe('npx vitest run')

    const cut = chatMessagesFromJsonl(raw, 2, T)
    expect(cut.truncated).toBe(true)
    expect(cut.total).toBe(4)
    expect(cut.messages).toHaveLength(2)
  })
})

describe('chatMessagesFromJsonl background tasks', () => {
  it('tracks sub-agents and background commands until they finish', async () => {
    const { chatMessagesFromJsonl } = await import('./agentSessions')
    const t = '2026-11-12T10:00:00Z'
    const rows = [
      { type: 'assistant', timestamp: t, message: { stop_reason: 'tool_use', content: [
        { type: 'tool_use', id: 'toolu_a', name: 'Agent', input: { description: 'Kodu tara', prompt: 'x' } },
        { type: 'tool_use', id: 'toolu_b', name: 'Bash', input: { command: 'npm test', run_in_background: true } },
        { type: 'tool_use', id: 'toolu_c', name: 'Bash', input: { command: 'ls' } }
      ] } },
      { type: 'user', timestamp: t, message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_b', content: 'running in background' }] } }
    ]
    const now = Date.parse(t) + 1000
    let view = chatMessagesFromJsonl(rows.map((r) => JSON.stringify(r)).join('\n'), 120, now)
    expect(view.tasks?.map((x) => [x.id, x.kind, x.running])).toEqual([['toolu_a', 'agent', true], ['toolu_b', 'shell', true]])
    rows.push({ type: 'user', timestamp: t, message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_a', content: 'done' }] } })
    rows.push({ type: 'user', timestamp: t, message: { content: '<task-notification>\n<tool-use-id>toolu_b</tool-use-id>\n</task-notification>' } } as never)
    view = chatMessagesFromJsonl(rows.map((r) => JSON.stringify(r)).join('\n'), 120, now)
    expect(view.tasks?.every((x) => !x.running)).toBe(true)
    expect(view.tasks?.[0].title).toBe('Kodu tara')
  })
})
