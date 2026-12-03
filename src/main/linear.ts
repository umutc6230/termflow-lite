// Linear issues for the Tasks page (Conductor parity). The personal API key lives in the
// encrypted provider secret store under "linear" and is used only here, in the main process.

import type { LinearIssue, LinearFilter } from '../shared/ipc'

export const LINEAR_SECRET_ID = 'linear'
const ENDPOINT = 'https://api.linear.app/graphql'

const QUERY = `query Issues($filter: IssueFilter, $first: Int) {
  issues(filter: $filter, first: $first, orderBy: updatedAt) {
    nodes { identifier title url branchName updatedAt priorityLabel state { name type } assignee { name } team { key } labels { nodes { name } } }
  }
}`

/** GraphQL filter for the page's segment and search box. */
export function linearFilter(filter: LinearFilter, search: string): Record<string, unknown> {
  const f: Record<string, unknown> = filter === 'done'
    ? { state: { type: { in: ['completed', 'canceled'] } } }
    : { state: { type: { nin: ['completed', 'canceled'] } } }
  if (filter === 'mine') f.assignee = { isMe: { eq: true } }
  const q = search.trim().slice(0, 200)
  if (q) f.or = [{ title: { containsIgnoreCase: q } }, { description: { containsIgnoreCase: q } }]
  return f
}

const s = (v: unknown): string => (typeof v === 'string' ? v : '')

export function parseLinearIssues(json: unknown): LinearIssue[] {
  const nodes = (json as { data?: { issues?: { nodes?: unknown } } })?.data?.issues?.nodes
  if (!Array.isArray(nodes)) return []
  return nodes.map((raw: Record<string, unknown>) => {
    const state = (raw.state ?? {}) as Record<string, unknown>
    const labels = ((raw.labels as { nodes?: unknown })?.nodes ?? []) as Record<string, unknown>[]
    return {
      id: s(raw.identifier),
      title: s(raw.title),
      url: s(raw.url),
      branch: s(raw.branchName),
      state: s(state.name),
      stateType: s(state.type),
      assignee: s((raw.assignee as Record<string, unknown> | null)?.name),
      priority: s(raw.priorityLabel),
      labels: Array.isArray(labels) ? labels.map((l) => s(l.name)).filter(Boolean) : [],
      updatedAt: s(raw.updatedAt)
    }
  }).filter((i) => i.id && i.title)
}

/** Fetches issues; errors are short English sentences the page shows as they are (never the key). */
export async function fetchLinearIssues(key: string | undefined, filter: LinearFilter, search: string, fetcher: typeof fetch = fetch): Promise<LinearIssue[]> {
  if (!key) throw new Error('Add a Linear API key first.')
  let res: Response
  try {
    res = await fetcher(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: key },
      body: JSON.stringify({ query: QUERY, variables: { filter: linearFilter(filter, search), first: 50 } }),
      signal: AbortSignal.timeout(20000)
    })
  } catch {
    throw new Error('Linear did not answer. Check your connection.')
  }
  if (res.status === 401 || res.status === 403) throw new Error('Linear rejected the API key.')
  if (res.status === 429) throw new Error('Linear rate limit reached. Try again in a minute.')
  if (!res.ok) throw new Error(`Linear returned an error (${res.status}).`)
  const json = await res.json() as { errors?: { message?: string }[] }
  if (json.errors?.length) {
    const msg = s(json.errors[0]?.message)
    throw new Error(/auth/i.test(msg) ? 'Linear rejected the API key.' : `Linear: ${msg.slice(0, 200)}`)
  }
  return parseLinearIssues(json)
}
