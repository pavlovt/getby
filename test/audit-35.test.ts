// What the audit of 2027-01-02 found (`docs/audits/2027-01-02.md`), each with the call that showed it.
import { describe, expect, it, vi } from 'vitest'
import { cacheInfo } from '../src/cache.js'
import { GetbyError } from '../src/errors.js'
import type { ClientEvent } from '../src/events.js'
import { createFetcher, type FetchOptions } from '../src/fetch.js'
import { memoryStore, type Store } from '../src/store.js'

type Handler = (request: Request, n: number) => Response | Promise<Response>

const json = (value: unknown, headers: Record<string, string> = {}, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', ...headers } })

function serve(handler: Handler = (_, n) => json({ n })) {
  const requests: Request[] = []
  const fetch = vi.fn(async (request: Request) => {
    requests.push(request)
    return handler(request, requests.length)
  })
  return { fetch, requests }
}

function client(options: FetchOptions = {}, handler?: Handler) {
  const server = serve(handler)
  const api = createFetcher({
    baseURL: 'http://test',
    fetch: server.fetch,
    cache: { staleTime: 60_000 },
    ...options,
  })
  const asked = () => server.requests.map((request) => `${request.method} ${new URL(request.url).pathname}`)
  const drops: ClientEvent[] = []
  api.subscribe((event) => {
    if (event.type === 'invalidate') drops.push(event)
  })
  return { api, server, asked, drops }
}

describe('A-20: a POST that is kept drops what its call names', () => {
  const search: FetchOptions = { method: 'POST', body: 'q', cache: true }

  it('drops the list of its `invalidates` when the server answered', async () => {
    const { api, asked } = client()
    await api.fetch('/reports')
    await api.fetch('/search', { ...search, invalidates: ['/reports'] })
    await api.fetch('/reports')
    expect(asked()).toEqual(['GET /reports', 'POST /search', 'GET /reports'])
  })

  it('drops nothing when it is answered from the cache: nothing was done on the server', async () => {
    const { api, asked, drops } = client()
    await api.fetch('/search', { ...search, invalidates: ['/reports'] })
    expect(drops).toHaveLength(1)
    await api.fetch('/reports')
    await api.fetch('/search', { ...search, invalidates: ['/reports'] })
    await api.fetch('/reports')
    expect(asked()).toEqual(['POST /search', 'GET /reports'])
    expect(drops).toHaveLength(1)
  })

  it('does not drop the list of the client: that is for its writes', async () => {
    const { api, asked, drops } = client({ invalidates: ['/'] })
    await api.fetch('/reports')
    await api.fetch('/search', search)
    await api.fetch('/search', search)
    await api.fetch('/reports')
    expect(asked()).toEqual(['GET /reports', 'POST /search'])
    expect(drops).toEqual([])
    // A write of that client drops it as before.
    await api.fetch('/todos', { method: 'POST', body: 'q' })
    expect(drops).toHaveLength(1)
  })

  it('nor the list of the client when it could not be kept', async () => {
    const { api, drops } = client({ invalidates: ['/'], cache: false })
    await api.fetch('/search', search)
    expect(drops).toEqual([])
  })
})

describe('A-22: no credential is in a key that a store sees', () => {
  /** A store that writes down every key it is asked for. */
  function spying() {
    const inner = memoryStore()
    const keys: string[] = []
    const seen = <A extends unknown[], R>(call: (key: string, ...rest: A) => R) => {
      return (key: string, ...rest: A) => {
        keys.push(key)
        return call(key, ...rest)
      }
    }
    const store: Store = {
      ...inner,
      get: seen((key) => inner.get(key)),
      set: seen((key, value: string, ttl: number, tags: readonly string[]) =>
        inner.set(key, value, ttl, tags),
      ),
      delete: seen((key) => inner.delete(key)),
      ...(inner.claim && {
        claim: seen((key, ttl: number, tags: readonly string[]) => inner.claim!(key, ttl, tags)),
      }),
    }
    return { store, keys }
  }
  const of = (options: FetchOptions['cache'] & object) => {
    const { store, keys } = spying()
    return { ...client({ cache: { staleTime: 60_000, store, scope: 'user-7', ...options } }), keys }
  }

  it.each(['authorization', 'cookie', 'x-api-key'])('a `vary` with %s gives its hash', async (name) => {
    const { api, keys } = of({ vary: [name] })
    await api.fetch('/me', { headers: { [name]: 'SECRET-TOKEN-123' } })
    expect(keys.length).toBeGreaterThan(0)
    expect(keys.join('\n')).not.toContain('SECRET-TOKEN-123')
  })

  it('still keeps an answer for each value, and gives it again for the same', async () => {
    const { api, asked } = of({ vary: ['Authorization'] })
    const ask = async (token: string) =>
      ((await (await api.fetch('/me', { headers: { authorization: token } })).json()) as { n: number }).n
    expect(await ask('ada')).toBe(1)
    expect(await ask('bob')).toBe(2)
    expect(await ask('ada')).toBe(1)
    expect(asked()).toHaveLength(2)
  })

  it('a header that is no credential is in the key as it is', async () => {
    const { api, keys } = of({ vary: ['accept-language'] })
    await api.fetch('/me', { headers: { 'accept-language': 'bg' } })
    expect(keys.join('\n')).toContain('"bg"')
  })

  it('where nothing can be hashed, such a call is not kept', async () => {
    vi.stubGlobal('crypto', {})
    try {
      const { api, keys, asked } = of({ vary: ['authorization'] })
      await api.fetch('/me', { headers: { authorization: 'SECRET-TOKEN-123' } })
      await api.fetch('/me', { headers: { authorization: 'SECRET-TOKEN-123' } })
      expect(asked()).toHaveLength(2)
      expect(keys).toEqual([])
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('A-28: `staleIfError` answers a server that is down with what is kept', () => {
  /** The first request is answered, and each one after it with `status`. */
  const down = (status: number, options: FetchOptions['cache'] & object = {}) => {
    const errors: unknown[] = []
    const made = client(
      {
        cache: { staleTime: 0, staleIfError: true, ...options },
        onError: ({ error }) => void errors.push(error),
      },
      (_, n) => (n === 1 ? json({ n }) : json({ failed: n }, {}, status)),
    )
    return { ...made, errors }
  }

  it.each([500, 502, 503, 504])('a %i gives the kept answer, marked stale', async (status) => {
    const { api, asked, errors } = down(status)
    await api.fetch('/a')
    const second = await api.fetch('/a')
    expect(second.status).toBe(200)
    expect(await second.json()).toEqual({ n: 1 })
    expect(cacheInfo(second)).toMatchObject({ cached: true, stale: true })
    expect(asked()).toHaveLength(2)
    // The hooks hear of it, as of a request that fails.
    expect(errors).toHaveLength(1)
    expect(errors[0]).toBeInstanceOf(GetbyError)
    expect(errors[0]).toMatchObject({ kind: 'http', status })
    // And it is still kept for the next time.
    expect((await api.fetch('/a')).status).toBe(200)
    expect(errors).toHaveLength(2)
  })

  it.each([501, 404, 429])('a %i is given as it is: the server answered', async (status) => {
    const { api, errors } = down(status)
    await api.fetch('/a')
    const second = await api.fetch('/a')
    expect(second.status).toBe(status)
    expect(await second.json()).toEqual({ failed: 2 })
    expect(errors).toEqual([])
  })

  it('without `staleIfError` a 503 is given as it is', async () => {
    const { api, errors } = down(503, { staleIfError: false })
    await api.fetch('/a')
    expect((await api.fetch('/a')).status).toBe(503)
    expect(errors).toEqual([])
  })

  it('with nothing kept a 503 is given as it is', async () => {
    const { api } = client({ cache: { staleTime: 0, staleIfError: true } }, () => json({}, {}, 503))
    expect((await api.fetch('/a')).status).toBe(503)
  })

  it('a caller who waited for the request of another is answered by their own `staleIfError`', async () => {
    const { api, asked } = down(503, { staleIfError: false })
    await api.fetch('/a')
    const [plain, kept] = await Promise.all([
      api.fetch('/a'),
      api.fetch('/a', { cache: { staleIfError: true } }),
    ])
    expect(plain.status).toBe(503)
    expect(kept.status).toBe(200)
    expect(await kept.json()).toEqual({ n: 1 })
    expect(asked().length).toBeLessThanOrEqual(3)
  })
})
