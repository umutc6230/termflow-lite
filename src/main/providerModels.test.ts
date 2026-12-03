import { describe, expect, it, vi } from 'vitest'
import { listProviderModels, modelListUrls } from './providerModels'

const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body })
type Init = { headers: Record<string, string> }
const headersOf = (fn: { mock: { calls: unknown[][] } }): Record<string, string> => (fn.mock.calls[0]?.[1] as Init).headers

describe('modelListUrls', () => {
  it('tries /v1/models then Ollama tags, or only /models when the base ends in /v1', () => {
    expect(modelListUrls('http://127.0.0.1:11434/')).toEqual(['http://127.0.0.1:11434/v1/models', 'http://127.0.0.1:11434/api/tags'])
    expect(modelListUrls('https://openrouter.ai/api/v1')).toEqual(['https://openrouter.ai/api/v1/models'])
    // Claude Code's OpenRouter base (no /v1) still lists models from the same endpoint first.
    expect(modelListUrls('https://openrouter.ai/api')[0]).toBe('https://openrouter.ai/api/v1/models')
    expect(() => modelListUrls('not a url')).toThrow(/valid Base URL/)
    expect(() => modelListUrls('file:///c:/x')).toThrow(/http/)
  })
})

describe('listProviderModels', () => {
  it('reads OpenAI/Anthropic shaped ids without duplicates', async () => {
    const fetchFn = vi.fn(async (_url: string, _init: Init) => reply(200, { data: [{ id: 'gemma4-e4b-heretic' }, { id: 'deepseek-heretic' }, { id: 'gemma4-e4b-heretic' }] }))
    expect(await listProviderModels('http://127.0.0.1:11434', undefined, fetchFn)).toEqual(['gemma4-e4b-heretic', 'deepseek-heretic'])
    expect(headersOf(fetchFn)).not.toHaveProperty('authorization')
  })

  it('falls back to Ollama tags and sends the stored key only as a header', async () => {
    const fetchFn = vi.fn(async (url: string, _init: Init) => url.endsWith('/v1/models') ? reply(404, {}) : reply(200, { models: [{ name: 'qwen3:8b' }] }))
    expect(await listProviderModels('http://localhost:11434', 'sk-1', fetchFn)).toEqual(['qwen3:8b'])
    expect(headersOf(fetchFn)).toMatchObject({ authorization: 'Bearer sk-1', 'x-api-key': 'sk-1' })
  })

  it('says the server is not running when nothing answers', async () => {
    const fetchFn = vi.fn(async () => { throw new Error('ECONNREFUSED') })
    await expect(listProviderModels('http://127.0.0.1:11434', undefined, fetchFn)).rejects.toThrow(/Could not reach http:\/\/127.0.0.1:11434\. Start/)
  })

  it('reports a rejected key and an empty list', async () => {
    await expect(listProviderModels('https://api.x.com/v1', 'bad', vi.fn(async () => reply(401, {})))).rejects.toThrow(/refused the request \(401\)/)
    await expect(listProviderModels('https://api.x.com/v1', undefined, vi.fn(async () => reply(200, { data: [] })))).rejects.toThrow(/returned no models/)
  })
})
