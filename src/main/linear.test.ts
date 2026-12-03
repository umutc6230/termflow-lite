import { describe, expect, it } from 'vitest'
import { fetchLinearIssues, linearFilter, parseLinearIssues } from './linear'

const node = { identifier: 'ENG-1', title: 'Fix login', url: 'https://linear.app/x/ENG-1', branchName: 'umut/eng-1-fix-login', updatedAt: '2026-11-18T10:00:00Z', priorityLabel: 'High', state: { name: 'In Progress', type: 'started' }, assignee: { name: 'Umut' }, labels: { nodes: [{ name: 'bug' }] } }
const reply = (status: number, body: unknown): typeof fetch => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch

describe('linear', () => {
  it('builds filters for each segment and search', () => {
    expect(linearFilter('open', '')).toEqual({ state: { type: { nin: ['completed', 'canceled'] } } })
    expect(linearFilter('mine', '')).toMatchObject({ assignee: { isMe: { eq: true } } })
    expect(linearFilter('done', ' login ')).toMatchObject({ state: { type: { in: ['completed', 'canceled'] } }, or: [{ title: { containsIgnoreCase: 'login' } }, expect.anything()] })
  })

  it('parses issues and drops broken ones', () => {
    expect(parseLinearIssues({ data: { issues: { nodes: [node, { identifier: '' }] } } })).toEqual([
      { id: 'ENG-1', title: 'Fix login', url: node.url, branch: node.branchName, state: 'In Progress', stateType: 'started', assignee: 'Umut', priority: 'High', labels: ['bug'], updatedAt: node.updatedAt }
    ])
    expect(parseLinearIssues(null)).toEqual([])
  })

  it('sends the key only as the authorization header and maps errors without it', async () => {
    let auth = ''
    const ok = (async (_url: unknown, init: RequestInit) => { auth = String((init.headers as Record<string, string>).authorization); return new Response(JSON.stringify({ data: { issues: { nodes: [node] } } })) }) as typeof fetch
    expect(await fetchLinearIssues('lin_api_secret', 'open', '', ok)).toHaveLength(1)
    expect(auth).toBe('lin_api_secret')

    await expect(fetchLinearIssues(undefined, 'open', '')).rejects.toThrow('Add a Linear API key first.')
    await expect(fetchLinearIssues('lin_api_secret', 'open', '', reply(401, {}))).rejects.toThrow('Linear rejected the API key.')
    await expect(fetchLinearIssues('lin_api_secret', 'open', '', reply(429, {}))).rejects.toThrow(/rate limit/)
    const err = await fetchLinearIssues('lin_api_secret', 'open', '', reply(500, {})).catch((e: Error) => e.message)
    expect(err).not.toContain('lin_api_secret')
  })
})
