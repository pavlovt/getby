// What the second audit of 2027-01-02 found (`docs/audits/2027-01-02-2.md`), each with the call that showed it.
import { describe, expect, it, vi } from 'vitest'
import { createClient } from '../src/client.js'

function serve(answer: (request: Request) => Response = () => Response.json({ ok: true })) {
  const requests: Request[] = []
  const fetch = vi.fn(async (request: Request) => {
    requests.push(request)
    return answer(request)
  })
  const asked = () => requests.map((request) => `${request.method} ${new URL(request.url).pathname}`)
  return { fetch, asked }
}

describe('A-35: `api.set` of a text for a call that reads text', () => {
  const make = () => {
    const server = serve(() => new Response('from the server'))
    const api = createClient({
      baseURL: 'http://test',
      fetch: server.fetch,
      responseType: 'text',
      cache: { staleTime: 60_000, shared: false },
    })
    return { api, ...server }
  }

  it('gives the text as it was written, from the memory, the store and a call', async () => {
    const { api, asked } = make()
    expect(await api.set('/readme', 'hello')).toBe(true)
    expect(api.known('/readme')?.data).toBe('hello')
    expect((await api.peek('/readme'))?.data).toBe('hello')
    expect(await api('/readme')).toBe('hello')
    expect(asked()).toEqual([])
  })

  it('keeps a text that looks like JSON as it is', async () => {
    const { api } = make()
    await api.set('/readme', '{"a":1}')
    expect(await api('/readme')).toBe('{"a":1}')
  })

  it('writes what is not a text as JSON, as before', async () => {
    const { api } = make()
    await api.set('/readme', { a: 1 })
    expect(await api('/readme')).toBe('{"a":1}')
    expect(await api('/readme', { responseType: 'json' })).toEqual({ a: 1 })
  })

  it('still writes a text as JSON for a call that reads JSON', async () => {
    const server = serve()
    const api = createClient({ baseURL: 'http://test', fetch: server.fetch, cache: { staleTime: 60_000 } })
    await api.set('/name', 'hello')
    expect(await api('/name')).toBe('hello')
    expect(server.asked()).toEqual([])
  })
})

describe('A-37: a POST that reads, with `invalidates` and `update`', () => {
  it('drops what it names, though its `update` does not run', async () => {
    const { fetch, asked } = serve()
    const api = createClient({ baseURL: 'http://test', fetch, cache: { staleTime: 60_000 } })
    const update = vi.fn()
    await api('/reports')
    await api.post('/search', { q: 1 }, { cache: true, invalidates: ['/reports'], update })
    await api('/reports')
    expect(asked()).toEqual(['GET /reports', 'POST /search', 'GET /reports'])
    expect(update).not.toHaveBeenCalled()
  })
})
