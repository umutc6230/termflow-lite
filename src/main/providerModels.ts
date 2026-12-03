/**
 * A provider's model list, read from its own server: `/v1/models` (OpenAI and Anthropic shape:
 * `data[].id`; Yerel AI Studio and Ollama serve it too), falling back to Ollama's `/api/tags`
 * (`models[].name`). Used by Settings > AI Providers > Fetch Models.
 */
type FetchFn = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>

const TIMEOUT_MS = 8000

function modelIds(body: unknown): string[] {
  if (!body || typeof body !== 'object') return []
  const { data, models } = body as { data?: unknown; models?: unknown }
  const rows = Array.isArray(data) ? data : Array.isArray(models) ? models : []
  const ids = rows.map((row) => {
    if (!row || typeof row !== 'object') return ''
    const { id, name, model } = row as Record<string, unknown>
    const value = [id, name, model].find((item) => typeof item === 'string' && item.trim())
    return typeof value === 'string' ? value.trim() : ''
  })
  return [...new Set(ids.filter(Boolean))]
}

/** Candidate list URLs: a base that already ends in /v1 only gets /models. */
export function modelListUrls(baseUrl: string): string[] {
  let url: URL
  try {
    url = new URL(baseUrl.trim())
  } catch {
    throw new Error('Enter a valid Base URL first (for example http://127.0.0.1:11434).')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Base URL must start with http:// or https://.')
  const root = `${url.origin}${url.pathname}`.replace(/\/+$/, '')
  return /\/v1$/.test(root) ? [`${root}/models`] : [`${root}/v1/models`, `${root}/api/tags`]
}

export async function listProviderModels(baseUrl: string, apiKey: string | undefined, fetchFn: FetchFn = fetch as unknown as FetchFn): Promise<string[]> {
  const urls = modelListUrls(baseUrl)
  const headers: Record<string, string> = { accept: 'application/json' }
  if (apiKey) Object.assign(headers, { authorization: `Bearer ${apiKey}`, 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' })
  let reached = false
  let lastStatus = 0
  for (const url of urls) {
    try {
      const response = await fetchFn(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) })
      reached = true
      lastStatus = response.status
      if (!response.ok) continue
      const ids = modelIds(await response.json())
      if (ids.length) return ids
    } catch {
      // Unreachable or not JSON: try the next shape.
    }
  }
  const root = urls[0].replace(/\/(v1\/)?models$/, '')
  if (!reached) throw new Error(`Could not reach ${root}. Start the model server (Yerel AI Studio, Ollama...) and try again.`)
  if (lastStatus === 401 || lastStatus === 403) throw new Error(`${root} refused the request (${lastStatus}). Check the API key.`)
  throw new Error(`${root} returned no models.`)
}
