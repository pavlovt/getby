import { afterEach, describe, expect, it, vi } from 'vitest'
import { cacheInfo } from '../src/cache.js'
import type { ClientEvent } from '../src/events.js'
import { createFetcher, type FetchOptions } from '../src/fetch.js'
import { memoryStore, type Store } from '../src/store.js'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

type Handler = (request: Request, n: number, init?: RequestInit) => Response | Promise<Response>

const json = (value: unknown, headers: Record<string, string> = {}, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', ...headers } })

/** Answers with the number of the request, so that a test sees which request an answer is of. */
const counted: Handler = (request, n) => json({ n, url: request.url })

function serve(handler: Handler = counted) {
  const requests: Request[] = []
  const fetch = vi.fn(async (request: Request, init?: RequestInit) => {
    requests.push(request)
    return handler(request, requests.length, init)
  })
  return { fetch, requests }
}

/** A client that keeps answers for a minute, so that a second call shows whether the first was kept. */
function client(options: FetchOptions = {}, handler?: Handler) {
  const server = serve(handler)
  // With a store that is given and a `fetch` that is given, nothing is cached without a scope
  // unless the store is said to be one user's: these tests are about the store.
  const cache =
    typeof options.cache === 'object' && options.cache.store ? { shared: false, ...options.cache } : undefined
  const api = createFetcher({
    baseURL: 'http://test',
    fetch: server.fetch,
    cache: { staleTime: 60_000 },
    ...options,
    ...(cache && { cache }),
  })
  const kept = async (path: string, init?: FetchOptions) => (await api.peek(path, init)) !== undefined
  return { api, server, kept, calls: () => server.fetch.mock.calls.length }
}

const n = async (response: Response | Promise<Response>) =>
  ((await (await response).json()) as { n: number }).n

function gate() {
  let open!: () => void
  const wait = new Promise<void>((resolve) => {
    open = resolve
  })
  return { open, wait }
}

/** Answers only by rejecting with the reason when the request is aborted. */
const hangs = (request: Request, init?: RequestInit) =>
  new Promise<Response>((_, reject) => {
    const signal = init?.signal ?? request.signal
    if (signal.aborted) return reject(signal.reason)
    signal.addEventListener('abort', () => reject(signal.reason))
  })

/** A memory store that tells what was filled, and can be made to fail. */
function watched() {
  const inner = memoryStore()
  const fills: (string | undefined)[] = []
  let broken = false
  const up = <T>(result: () => T): T => {
    if (broken) throw new Error('the store is down')
    return result()
  }
  const store: Store = {
    get: (key) => up(() => inner.get(key)),
    set: (...args) => up(() => inner.set(...args)),
    delete: (key) => up(() => inner.delete(key)),
    deleteTags: (tags) => up(() => inner.deleteTags(tags)),
    async claim(...args) {
      const fill = await up(() => inner.claim(...args))
      return (value) => {
        fills.push(value)
        return fill(value)
      }
    },
  }
  return {
    store,
    fills,
    fail: (now = true) => {
      broken = now
    },
  }
}

const clock = (at = 1_000_000) => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(at)
  return (ms: number) => vi.setSystemTime(Date.now() + ms)
}

describe('step 1: build', () => {
  it('joins a path to the base, and leaves an absolute URL as it is', async () => {
    const { api, server } = client({ baseURL: 'http://test/api/' })
    await api.fetch('/users')
    await api.fetch('users/7')
    await api.fetch('http://other/x')
    await api.fetch(new URL('http://other/y'))
    expect(server.requests.map((request) => request.url)).toEqual([
      'http://test/api/users',
      'http://test/api/users/7',
      'http://other/x',
      'http://other/y',
    ])
  })

  it('refuses a relative URL when there is nothing to resolve it against', async () => {
    const api = createFetcher({ fetch: serve().fetch })
    await expect(api.fetch('/users')).rejects.toThrow('relative URL')
  })

  it('names the `baseURL` that is no whole URL where there is no page to resolve it against', async () => {
    for (const baseURL of ['/api', 'api', 'http://']) {
      const api = createFetcher({ baseURL, fetch: serve().fetch })
      const failed = api.fetch('/users')
      await expect(failed).rejects.toThrow(TypeError)
      await expect(failed).rejects.toThrow(`getby: the \`baseURL\` "${baseURL}"`)
    }
  })

  it('refuses a function as `baseURL`, which would be joined as its source text', async () => {
    const baseURL = (() => 'https://api.test') as unknown as string
    const told = 'getby: `baseURL` is a text or a `URL`, not a function'
    expect(() => createFetcher({ baseURL, fetch: serve().fetch })).toThrow(told)
    const api = createFetcher({ baseURL: 'https://api.test', fetch: serve().fetch })
    expect(() => api.create({ baseURL })).toThrow(told)
    await expect(api.fetch('/users', { baseURL })).rejects.toThrow(told)
  })

  it('adds the query: no undefined or null, an array repeats, the call over the client', async () => {
    const { api, server } = client({ query: { v: 1, lang: 'bg' } })
    await api.fetch('/users?a=0', {
      query: { lang: 'en', page: 2, none: undefined, nil: null, tag: ['x', 'y'] },
    })
    expect(server.requests[0]!.url).toBe('http://test/users?a=0&v=1&lang=en&page=2&tag=x&tag=y')
  })

  it('merges the headers: the function of the client runs for every call, and the call wins', async () => {
    let token = 0
    const { api, server } = client({
      cache: false,
      headers: async () => ({ 'x-token': `t${++token}`, 'x-client': 'c', 'x-gone': 'here' }),
    })
    await api.fetch('/a', {
      headers: { 'x-client': 'call', 'x-call': 1, 'x-none': undefined, 'x-gone': null },
    })
    await api.fetch('/a', { headers: new Headers({ 'x-call': '2' }) })
    const [first, second] = server.requests.map((request) => Object.fromEntries(request.headers))
    expect(first).toEqual({ 'x-token': 't1', 'x-client': 'call', 'x-call': '1' })
    expect(second).toEqual({ 'x-token': 't2', 'x-client': 'c', 'x-gone': 'here', 'x-call': '2' })
  })

  it('takes a Request, with its method, headers and body, under those of init', async () => {
    const { api, server } = client({ headers: { 'x-a': 'client', 'x-b': 'client' } })
    const input = new Request('http://test/users', {
      method: 'POST',
      body: 'hello',
      headers: { 'x-b': 'request', 'x-c': 'request' },
    })
    await api.fetch(input, { headers: { 'x-c': 'init' }, query: { a: 1 } })
    const sent = server.requests[0]!
    expect(sent.method).toBe('POST')
    expect(sent.url).toBe('http://test/users?a=1')
    expect(await sent.text()).toBe('hello')
    expect(sent.headers.get('x-a')).toBe('client')
    expect(sent.headers.get('x-b')).toBe('request')
    expect(sent.headers.get('x-c')).toBe('init')
  })

  it('sends a plain object or an array as JSON, and passes other bodies through', async () => {
    const { api, server } = client()
    await api.fetch('/a', { method: 'post', body: { a: 1 } })
    await api.fetch('/a', { method: 'post', body: [1, 2] })
    await api.fetch('/a', {
      method: 'post',
      body: { a: 1 },
      headers: { 'content-type': 'application/vnd.x+json' },
    })
    await api.fetch('/a', { method: 'post', body: 'text' })
    await api.fetch('/a', { method: 'post', body: new URLSearchParams({ a: '1' }) })
    const types = server.requests.map((request) => request.headers.get('content-type'))
    expect(types).toEqual([
      'application/json',
      'application/json',
      'application/vnd.x+json',
      'text/plain;charset=UTF-8',
      'application/x-www-form-urlencoded;charset=UTF-8',
    ])
    expect(await Promise.all(server.requests.map((request) => request.text()))).toEqual([
      '{"a":1}',
      '[1,2]',
      '{"a":1}',
      'text',
      'a=1',
    ])
  })

  it('writes the method in capitals, and passes the other fields to fetch', async () => {
    const { api, server } = client()
    await api.fetch('/a', { method: 'patch', body: 'x', redirect: 'manual' })
    expect(server.requests[0]!.method).toBe('PATCH')
    expect(server.requests[0]!.redirect).toBe('manual')
  })

  it('runs onRequest, the hooks of the client first, and takes the Request one returns', async () => {
    const order: string[] = []
    const { api, server } = client({
      onRequest: ({ request, options }) => {
        order.push(`client ${options.timeout}`)
        request.headers.set('x-first', '1')
      },
    })
    await api.fetch('/a', {
      timeout: 5000,
      onRequest: [
        ({ request }) => {
          order.push('call')
          return new Request('http://test/b', request)
        },
      ],
    })
    expect(order).toEqual(['client 5000', 'call'])
    expect(server.requests[0]!.url).toBe('http://test/b')
    expect(server.requests[0]!.headers.get('x-first')).toBe('1')
  })

  it('gives create() the store and the events, with other defaults over the old ones', async () => {
    const { api, server } = client({ headers: { 'x-a': '1' } })
    const other = serve()
    const child = api.create({ headers: { 'x-b': '2' }, timeout: 1000 })
    await child.fetch('/a')
    expect(Object.fromEntries(server.requests[0]!.headers)).toEqual({ 'x-a': '1', 'x-b': '2' })
    // What the child stored, the parent gives.
    expect(cacheInfo(await api.fetch('/a'))!.cached).toBe(true)
    await api.create({ fetch: other.fetch, cache: { scope: 'me' } }).fetch('/b')
    expect(other.fetch).toHaveBeenCalledTimes(1)
  })
})

describe('step 2: is the cache stage on', () => {
  it.each([
    ['the client has cache: false', { cache: false }, {}],
    ['the call has cache: false', {}, { cache: false }],
    ["the call has 'no-store'", {}, { cache: 'no-store' }],
  ] as [string, FetchOptions, FetchOptions][])('not when %s', async (_, ofClient, ofCall) => {
    const { api, calls, kept } = client(ofClient)
    expect(await n(api.fetch('/a', ofCall))).toBe(1)
    expect(await n(api.fetch('/a', ofCall))).toBe(2)
    expect(calls()).toBe(2)
    expect(await kept('/a', { cache: true })).toBe(false)
  })

  it('a client with cache: false stays off for a call with cache: true', async () => {
    const { api, calls } = client({ cache: false })
    await api.fetch('/a', { cache: { staleTime: 60_000 } })
    await api.fetch('/a', { cache: { staleTime: 60_000 } })
    expect(calls()).toBe(2)
  })

  it('not while cache.enabled is false, for the client and those made from it', async () => {
    const { api, calls } = client()
    const child = api.create()
    await api.fetch('/a')
    child.cache.enabled = false
    expect(api.cache.enabled).toBe(false)
    expect(cacheInfo(await api.fetch('/a'))!.cached).toBe(false)
    expect(cacheInfo(await child.fetch('/a'))!.cached).toBe(false)
    expect(calls()).toBe(3)
    api.cache.enabled = true
    expect(cacheInfo(await child.fetch('/a'))!.cached).toBe(true)
  })

  it('gives fetch the string of the call, and takes the one of a Request', async () => {
    const { api, server, calls } = client()
    await api.fetch('/a', { cache: 'no-store' })
    expect(server.requests[0]!.cache).toBe('no-store')
    await api.fetch(new Request('http://test/a', { cache: 'no-store' }))
    await api.fetch(new Request('http://test/a', { cache: 'no-store' }))
    expect(calls()).toBe(3)
  })

  it('with the stage off, a write still goes to the network, and drops what it made old', async () => {
    const { api, kept } = client()
    await api.fetch('/users')
    await api.fetch('/users', { method: 'POST', cache: false })
    expect(await kept('/users')).toBe(false)
  })
})

describe('step 3: can this request be cached', () => {
  it('GET and HEAD: yes, each under its own key', async () => {
    const { api, calls } = client()
    await api.fetch('/a')
    await api.fetch('/a')
    await api.fetch('/a', { method: 'HEAD' })
    await api.fetch('/a', { method: 'HEAD' })
    expect(calls()).toBe(2)
  })

  it('another method: not by the options of the client alone', async () => {
    const { api, calls } = client()
    await api.fetch('/search', { method: 'POST', body: { q: 'a' }, invalidates: false })
    await api.fetch('/search', { method: 'POST', body: { q: 'a' }, invalidates: false })
    expect(calls()).toBe(2)
  })

  it.each([
    ['JSON made by getby', () => ({ q: 'a' }), () => ({ q: 'b' })],
    ['a string', () => 'q=a', () => 'q=b'],
    ['a URLSearchParams', () => new URLSearchParams({ q: 'a' }), () => new URLSearchParams({ q: 'b' })],
  ] as [string, () => object | string, () => object | string][])(
    'another method with cache: true and a body that is %s, the body being part of the key',
    async (_, one, other) => {
      const { api, calls } = client()
      const post = (body: () => object | string) =>
        api.fetch('/search', { method: 'POST', body: body(), cache: true })
      expect(await n(post(one))).toBe(1)
      expect(await n(post(one))).toBe(1)
      expect(await n(post(other))).toBe(2)
      expect(await n(post(one))).toBe(1)
      expect(calls()).toBe(2)
    },
  )

  it('another method with cache options of the call', async () => {
    const { api, calls } = client({ cache: true })
    const post = () => api.fetch('/search', { method: 'POST', body: { q: 'a' }, cache: { staleTime: 1000 } })
    await post()
    await post()
    expect(calls()).toBe(1)
  })

  it('another method with a body of another kind: not cached', async () => {
    const { api, calls } = client()
    const post = () => api.fetch('/search', { method: 'POST', body: new Blob(['q=a']), cache: true })
    await post()
    await post()
    expect(calls()).toBe(2)
    const request = () => new Request('http://test/search', { method: 'POST', body: 'q=a' })
    await api.fetch(request(), { cache: true })
    await api.fetch(request(), { cache: true })
    expect(calls()).toBe(4)
  })

  it('another method is not cached where the platform cannot hash its body', async () => {
    vi.stubGlobal('crypto', {})
    const { api, calls } = client()
    const post = () => api.fetch('/search', { method: 'POST', body: 'q=a', cache: true })
    await post()
    await post()
    expect(calls()).toBe(2)
    await api.fetch('/a')
    await api.fetch('/a')
    expect(calls()).toBe(3)
  })

  describe('the safety rule', () => {
    it('shared is true outside a browser, and false in a page', async () => {
      vi.stubGlobal('window', {})
      vi.stubGlobal('document', {})
      const { api, calls } = client()
      vi.unstubAllGlobals()
      await api.fetch('/me', { headers: { authorization: 'ada' } })
      await api.fetch('/me', { headers: { authorization: 'ada' } })
      expect(calls()).toBe(1)
    })

    const credentials = [
      'authorization',
      'cookie',
      'proxy-authorization',
      'x-api-key',
      'api-key',
      'x-goog-api-key',
      'x-auth-token',
      'x-access-token',
      'x-session-token',
      'x-session-id',
      'x-user-token',
      'x-token',
      'apikey',
    ]

    it.each(credentials)('shared: a request with %s is cached with a scope', async (name) => {
      const { api, calls } = client()
      const ask = (who: string) => api.fetch('/me', { headers: { [name]: who }, cache: { scope: who } })
      expect(await n(ask('ada'))).toBe(1)
      expect(await n(ask('ada'))).toBe(1)
      expect(await n(ask('bob'))).toBe(2)
      expect(calls()).toBe(2)
    })

    it('shared: `null` for a `key` is no `key`', async () => {
      const api = createFetcher({
        baseURL: 'http://test',
        cache: { shared: true, key: null as never },
        fetch: async () => new Response('a'),
      })
      expect((await api.keyOf('/a'))!.key).toBe('getby:["","GET","http://test/a",[],""]')
      expect(await api.keyOf('/a', { headers: { cookie: 'ann' } })).toBeUndefined()
      const own = api.create({ credentials: 'omit' })
      expect((await own.keyOf('/a', { cache: { key: null as never } }))!.key).toContain('omit')
    })

    it.each(credentials)('shared: a request with %s is not cached', async (name) => {
      const { api, calls, kept } = client()
      await api.fetch('/me', { headers: { [name]: 'ada' } })
      await api.fetch('/me', { headers: { [name]: 'bob' } })
      expect(calls()).toBe(2)
      expect(await kept('/me')).toBe(false)
      expect(await kept('/me', { headers: { [name]: 'ada' } })).toBe(false)
    })

    it('shared: also when the header comes from the client, a Request or a hook', async () => {
      const { api, calls } = client({ headers: () => ({ authorization: 'ada' }) })
      await api.fetch('/me')
      await api.fetch('/me')
      expect(calls()).toBe(2)

      const second = client()
      await second.api.fetch(new Request('http://test/me', { headers: { cookie: 'a=1' } }))
      await second.api.fetch(new Request('http://test/me', { headers: { cookie: 'a=2' } }))
      expect(second.calls()).toBe(2)

      const third = client({ onRequest: ({ request }) => request.headers.set('authorization', 'ada') })
      await third.api.fetch('/me')
      await third.api.fetch('/me')
      expect(third.calls()).toBe(2)
    })

    it('shared: cached with a scope, and each scope has its own answer', async () => {
      const { api, calls } = client()
      const me = (user: string) =>
        api.fetch('/me', { headers: { authorization: user }, cache: { scope: user } })
      expect(await n(me('ada'))).toBe(1)
      expect(await n(me('bob'))).toBe(2)
      expect(await n(me('ada'))).toBe(1)
      expect(await n(me('bob'))).toBe(2)
      expect(calls()).toBe(2)
    })

    it('shared: a scope function gets the request, and one that gives nothing is no scope', async () => {
      const scope = (request: Request) => request.headers.get('authorization') ?? undefined
      const { api, calls } = client({ cache: { staleTime: 60_000, scope } })
      await api.fetch('/me', { headers: { authorization: 'ada' } })
      expect(await n(api.fetch('/me', { headers: { authorization: 'bob' } }))).toBe(2)
      expect(await n(api.fetch('/me', { headers: { authorization: 'ada' } }))).toBe(1)

      const none = client({ cache: { staleTime: 60_000, scope: () => undefined } })
      await none.api.fetch('/me', { headers: { cookie: 'a' } })
      await none.api.fetch('/me', { headers: { cookie: 'a' } })
      expect(none.calls()).toBe(2)
      expect(calls()).toBe(2)
    })

    it('shared: cached with a key', async () => {
      const key = (request: Request) => `${request.headers.get('authorization')} ${request.url}`
      const { api, calls } = client({ cache: { staleTime: 60_000, key } })
      await api.fetch('/me', { headers: { authorization: 'ada' } })
      expect(await n(api.fetch('/me', { headers: { authorization: 'ada' } }))).toBe(1)
      expect(await n(api.fetch('/me', { headers: { authorization: 'bob' } }))).toBe(2)
      expect(calls()).toBe(2)
    })

    it("not shared: cached, the memory being one visitor's", async () => {
      const { api, calls } = client({ cache: { staleTime: 60_000, shared: false } })
      await api.fetch('/me', { headers: { authorization: 'ada' } })
      await api.fetch('/me', { headers: { authorization: 'ada' } })
      expect(calls()).toBe(1)
    })

    it('shared: a fetch given by create() or by a call may add cookies unseen, so it needs a scope', async () => {
      const { api } = client()
      const visitor = serve()
      const forRequest = api.create({ fetch: visitor.fetch })
      await forRequest.fetch('/me')
      await forRequest.fetch('/me')
      await api.fetch('/me', { fetch: visitor.fetch })
      expect(visitor.fetch).toHaveBeenCalledTimes(3)
      expect(await api.peek('/me')).toBeUndefined()

      await forRequest.fetch('/me', { cache: { scope: 'ada' } })
      await forRequest.fetch('/me', { cache: { scope: 'ada' } })
      expect(visitor.fetch).toHaveBeenCalledTimes(4)

      const page = client({ cache: { staleTime: 60_000, shared: false } })
      const inPage = page.api.create({ fetch: visitor.fetch })
      await inPage.fetch('/me')
      await inPage.fetch('/me')
      expect(visitor.fetch).toHaveBeenCalledTimes(5)
    })

    it('shared can be made true by create(), and not false', async () => {
      const page = client({ cache: { staleTime: 60_000, shared: false } })
      const strict = page.api.create({ cache: { shared: true } })
      await strict.fetch('/me', { headers: { authorization: 'ada' } })
      await strict.fetch('/me', { headers: { authorization: 'ada' } })
      expect(page.calls()).toBe(2)

      const server = client()
      const loose = server.api.create({ cache: { shared: false } })
      await loose.fetch('/me', { headers: { authorization: 'ada' } })
      await loose.fetch('/me', { headers: { authorization: 'ada' } })
      expect(server.calls()).toBe(2)
    })
  })
})

describe('step 4: the key', () => {
  it('has no fragment, and the query sorted by name', async () => {
    const { api, calls } = client()
    await api.fetch('/a?b=1&a=2#top')
    await api.fetch('/a?a=2&b=1')
    await api.fetch('/a', { query: { b: 1, a: 2 } })
    expect(calls()).toBe(1)
    await api.fetch('/a?a=2&b=2')
    expect(calls()).toBe(2)
  })

  it('keeps the order of repeated names', async () => {
    const { api, calls } = client()
    await api.fetch('/a?t=1&t=2')
    await api.fetch('/a?t=2&t=1')
    expect(calls()).toBe(2)
  })

  it('has the values of the vary headers', async () => {
    const { api, calls } = client({ cache: { staleTime: 60_000, vary: ['Accept-Language'] } })
    const get = (language: string, other = 'x') =>
      api.fetch('/a', { headers: { 'accept-language': language, 'x-other': other } })
    expect(await n(get('bg'))).toBe(1)
    expect(await n(get('en'))).toBe(2)
    expect(await n(get('bg', 'y'))).toBe(1)
    expect(calls()).toBe(2)
  })

  it('has the namespace: two clients on one store need two', async () => {
    const store = memoryStore()
    const one = client({ cache: { staleTime: 60_000, store, namespace: 'one' } })
    const two = client({ cache: { staleTime: 60_000, store, namespace: 'two' } })
    const same = client({ cache: { staleTime: 60_000, store, namespace: 'one' } })
    await one.api.fetch('/a')
    await two.api.fetch('/a')
    await same.api.fetch('/a')
    expect([one.calls(), two.calls(), same.calls()]).toEqual([1, 1, 0])
    await two.api.invalidate()
    expect(await one.kept('/a')).toBe(true)
    expect(await two.kept('/a')).toBe(false)
  })
})

describe('step 5: read', () => {
  it('fresh: answers from the cache, with a new Response that has an empty url', async () => {
    const { api, calls } = client()
    const first = await api.fetch('/a')
    const second = await api.fetch('/a')
    expect(calls()).toBe(1)
    expect(cacheInfo(first)).toMatchObject({ cached: false, stale: false, url: 'http://test/a' })
    expect(cacheInfo(second)).toMatchObject({ cached: true, stale: false, url: 'http://test/a' })
    expect(cacheInfo(second)!.storedAt).toBe(cacheInfo(first)!.storedAt)
    expect(second.url).toBe('')
    expect(second.headers.get('content-type')).toBe('application/json')
    expect(await n(first)).toBe(1)
    expect(await n(second)).toBe(1)
  })

  it('fresh until storedAt + staleTime, by the staleTime of the reader', async () => {
    const pass = clock()
    const { api, calls } = client({ cache: { staleTime: 1000 } })
    await api.fetch('/a')
    pass(999)
    expect(await n(api.fetch('/a'))).toBe(1)
    pass(1)
    expect(await n(api.fetch('/a'))).toBe(2)
    pass(5000)
    expect(await n(api.fetch('/a', { cache: { staleTime: 10_000 } }))).toBe(2)
    expect(calls()).toBe(2)
  })

  it('with the default staleTime of 0 every call goes to the network', async () => {
    const { api, calls } = client({ cache: true })
    await api.fetch('/a')
    await api.fetch('/a')
    expect(calls()).toBe(2)
  })

  it('a store that throws counts as a miss, and the answer is still given', async () => {
    const { store, fail } = watched()
    const onError = vi.fn()
    const { api, calls } = client({ cache: { staleTime: 60_000, store }, onError })
    await api.fetch('/a')
    fail()
    expect(await n(api.fetch('/a'))).toBe(2)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0]![0].error.message).toBe('the store is down')
    fail(false)
    expect(await n(api.fetch('/a'))).toBe(1)
    expect(calls()).toBe(2)
  })

  it('a value that is not an entry counts as a miss', async () => {
    const store = memoryStore()
    const { api, calls } = client({ cache: { staleTime: 60_000, store } })
    const place = (await api.keyOf('/a'))!
    await store.set(place.key, 'not an entry', 60_000, place.tags)
    expect(await api.peek('/a')).toBeUndefined()
    expect(await n(api.fetch('/a'))).toBe(1)
    expect(calls()).toBe(1)
  })

  it("'reload' does not read, but stores", async () => {
    const { api, calls } = client()
    await api.fetch('/a')
    expect(await n(api.fetch('/a', { cache: 'reload' }))).toBe(2)
    expect(await n(api.fetch('/a'))).toBe(2)
    expect(calls()).toBe(2)
  })

  it("'reload' does not ask whether the old answer changed", async () => {
    const { api, server } = client({}, (_, i) => json({ n: i }, { etag: '"1"' }))
    await api.fetch('/a')
    await api.fetch('/a', { cache: 'reload' })
    expect(server.requests[1]!.headers.has('if-none-match')).toBe(false)
  })

  it("'force-cache' gives what is kept whatever its age, and asks when there is nothing", async () => {
    const pass = clock()
    const { api, calls } = client({ cache: { staleTime: 0 } })
    expect(await n(api.fetch('/a', { cache: 'force-cache' }))).toBe(1)
    pass(60_000)
    const response = await api.fetch('/a', { cache: 'force-cache' })
    expect(cacheInfo(response)).toMatchObject({ cached: true, stale: true })
    expect(await n(response)).toBe(1)
    expect(calls()).toBe(1)
  })

  it("'no-cache' always asks, with the validators of what is kept", async () => {
    const { api, server } = client({}, (request, i) =>
      request.headers.get('if-none-match') === '"1"'
        ? new Response(null, { status: 304 })
        : json({ n: i }, { etag: '"1"' }),
    )
    await api.fetch('/a')
    const response = await api.fetch('/a', { cache: 'no-cache' })
    expect(server.requests).toHaveLength(2)
    expect(response.status).toBe(200)
    expect(await n(response)).toBe(1)
  })

  describe('staleWhileRevalidate', () => {
    it('gives the stale answer at once and fetches behind it', async () => {
      const pass = clock()
      const waiting = gate()
      const { api, calls } = client(
        { cache: { staleTime: 1000, staleWhileRevalidate: true } },
        async (request, i) => {
          if (i === 2) await waiting.wait
          return counted(request, i)
        },
      )
      await api.fetch('/a')
      pass(2000)
      const stale = await api.fetch('/a')
      expect(cacheInfo(stale)).toMatchObject({ cached: true, stale: true })
      expect(await n(stale)).toBe(1)
      // A second caller does not start a second request behind.
      expect(await n(api.fetch('/a'))).toBe(1)
      await vi.waitFor(() => expect(calls()).toBe(2))
      waiting.open()
      await vi.waitFor(async () => expect((await api.peek('/a'))!.stale).toBe(false))
      const fresh = await api.fetch('/a')
      expect(cacheInfo(fresh)).toMatchObject({ cached: true, stale: false })
      expect(await n(fresh)).toBe(2)
      expect(calls()).toBe(2)
    })

    it('reports a failure behind only to onError, and the abort of the caller does not stop it', async () => {
      const pass = clock()
      const onError = vi.fn()
      const failure = new TypeError('offline')
      const waiting = gate()
      const { api, calls } = client(
        { cache: { staleTime: 1000, staleWhileRevalidate: true }, onError },
        async (request, i, init) => {
          if (i === 1) return counted(request, i)
          await waiting.wait
          expect((init?.signal ?? request.signal).aborted).toBe(false)
          throw failure
        },
      )
      await api.fetch('/a')
      pass(2000)
      const caller = new AbortController()
      expect(await n(api.fetch('/a', { signal: caller.signal }))).toBe(1)
      caller.abort()
      waiting.open()
      await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1))
      expect(onError.mock.calls[0]![0].error).toBe(failure)
      expect(calls()).toBe(2)
      expect(await api.peek('/a')).toBeDefined()
    })
  })
})

describe('step 6: one request per key', () => {
  it('callers who call together share one request, each with a Response of their own', async () => {
    const waiting = gate()
    const { api, calls } = client({ cache: true }, async (request, i) => {
      await waiting.wait
      return counted(request, i)
    })
    const all = [api.fetch('/a'), api.fetch('/a'), api.create().fetch('/a?')]
    waiting.open()
    const responses = await Promise.all(all)
    expect(calls()).toBe(1)
    expect(new Set(responses).size).toBe(3)
    expect(await Promise.all(responses.map(n))).toEqual([1, 1, 1])
    expect(responses.map((response) => cacheInfo(response)!.cached)).toEqual([false, false, false])
    // Taken out of the map: the next call makes a request.
    expect(await n(api.fetch('/a'))).toBe(2)
  })

  it('does not share with another key', async () => {
    const { api, calls } = client()
    await Promise.all([
      api.fetch('/a'),
      api.fetch('/b'),
      api.fetch('/a?x=1'),
      api.fetch('/a', { method: 'HEAD' }),
    ])
    expect(calls()).toBe(4)
  })

  it('claims before the request, and fills with the entry', async () => {
    const { store, fills } = watched()
    const claim = vi.spyOn(store, 'claim')
    const set = vi.spyOn(store, 'set')
    const { api, server } = client(
      { cache: { store, staleTime: 1000, gcTime: 5000, tags: ['reports'] } },
      (request, i) => {
        expect(claim).toHaveBeenCalledTimes(1)
        return counted(request, i)
      },
    )
    await api.fetch('/users/7?x=1')
    expect(server.requests).toHaveLength(1)
    const [key, ttl, tags] = claim.mock.calls[0]!
    expect(key).toBe((await api.keyOf('/users/7?x=1', { cache: { tags: ['reports'] } }))!.key)
    expect(ttl).toBe(5000)
    expect(tags).toEqual([
      'getby',
      'getby:under:http://test',
      'getby:under:http://test/users',
      'getby:under:http://test/users/7',
      'getby:exact:http://test/users/7',
      'getby:tag:reports',
    ])
    expect(fills).toHaveLength(1)
    expect(JSON.parse(fills[0]!)).toEqual({
      v: 1,
      url: 'http://test/users/7?x=1',
      status: 200,
      statusText: '',
      headers: [['content-type', 'application/json']],
      body: '{"n":1,"url":"http://test/users/7?x=1"}',
      storedAt: expect.any(Number),
      tags: ['reports'],
    })
    // The store is filled, and written with `set` only by hand.
    expect(set).not.toHaveBeenCalled()
  })

  it('a drop while the request runs: the old answer is given to its callers and not kept', async () => {
    const waiting = gate()
    const events: ClientEvent[] = []
    const { api, calls, kept } = client({}, async (request, i) => {
      if (i === 1) await waiting.wait
      return counted(request, i)
    })
    api.subscribe((event) => events.push(event))
    const early = api.fetch('/users')
    await vi.waitFor(() => expect(calls()).toBe(1))
    await api.invalidate('/users')
    // Who calls after the drop does not get the answer of the request from before it.
    expect(await n(api.fetch('/users'))).toBe(2)
    await api.invalidate('/users')
    waiting.open()
    expect(await n(early)).toBe(1)
    expect(await kept('/users')).toBe(false)
    expect(events.filter((event) => event.type === 'set')).toHaveLength(1)
  })

  it('a set while the request runs: what was written stays', async () => {
    const waiting = gate()
    const { api, calls } = client({}, async (request, i) => {
      await waiting.wait
      return counted(request, i)
    })
    const early = api.fetch('/a')
    await vi.waitFor(() => expect(calls()).toBe(1))
    await api.set('/a', { body: '{"n":99}', headers: { 'content-type': 'application/json' } })
    waiting.open()
    expect(await n(early)).toBe(1)
    expect(await n(api.fetch('/a'))).toBe(99)
    expect(calls()).toBe(1)
  })

  describe('304', () => {
    const revalidating: Handler = (request, i) =>
      request.headers.get('if-none-match') === '"v1"' &&
      request.headers.get('if-modified-since') === 'Mon, 01 Jan 2024 00:00:00 GMT'
        ? new Response(null, { status: 304 })
        : json({ n: i }, { etag: '"v1"', 'last-modified': 'Mon, 01 Jan 2024 00:00:00 GMT' })

    it('asks with the ETag and Last-Modified of previous, and answers with previous', async () => {
      const pass = clock()
      const { store, fills } = watched()
      const { api, calls } = client({ cache: { store, staleTime: 1000 } }, revalidating)
      await api.fetch('/a')
      pass(2000)
      const response = await api.fetch('/a')
      expect(calls()).toBe(2)
      expect(response.status).toBe(200)
      expect(response.headers.get('etag')).toBe('"v1"')
      expect(cacheInfo(response)).toMatchObject({ cached: true, stale: false, storedAt: Date.now() })
      expect(await n(response)).toBe(1)
      // Written again with the new storedAt: fresh for another staleTime.
      expect(JSON.parse(fills[1]!).storedAt).toBe(Date.now())
      pass(999)
      expect(cacheInfo(await api.fetch('/a'))).toMatchObject({ cached: true, stale: false })
      expect(calls()).toBe(2)
    })

    it('is not written again with a staleTime of 0', async () => {
      const { store, fills } = watched()
      const { api, calls } = client({ cache: { store } }, revalidating)
      await api.fetch('/a')
      const response = await api.fetch('/a')
      expect(calls()).toBe(2)
      expect(await n(response)).toBe(1)
      expect(fills).toEqual([expect.any(String), undefined])
    })

    it("is the caller's when the caller asked the condition", async () => {
      const { api, server } = client({ cache: { staleTime: 0 } }, (request, i) =>
        request.headers.has('if-none-match')
          ? new Response(null, { status: 304 })
          : json({ n: i }, { etag: '"v1"' }),
      )
      await api.fetch('/a')
      const response = await api.fetch('/a', { headers: { 'if-none-match': '"mine"' } })
      expect(server.requests[1]!.headers.get('if-none-match')).toBe('"mine"')
      expect(response.status).toBe(304)
      expect(cacheInfo(response)!.cached).toBe(false)
    })
  })

  it('an answer that may not be stored: the starter gets the live Response, the others ask themselves', async () => {
    const waiting = gate()
    const { store, fills } = watched()
    const { api, calls, kept } = client({ cache: { store, staleTime: 60_000 } }, async (_, i) => {
      await waiting.wait
      return new Response(new Uint8Array([i]), { headers: { 'content-type': 'image/png' } })
    })
    const all = [api.fetch('/logo'), api.fetch('/logo'), api.fetch('/logo')]
    await vi.waitFor(() => expect(calls()).toBe(1))
    waiting.open()
    const bodies = await Promise.all(
      all.map(async (response) => [...new Uint8Array(await (await response).arrayBuffer())]),
    )
    expect(bodies.flat().sort()).toEqual([1, 2, 3])
    expect(calls()).toBe(3)
    expect(fills).toEqual([undefined])
    expect(await kept('/logo')).toBe(false)
    expect(cacheInfo(await all[0]!)).toMatchObject({ cached: false, stale: false, storedAt: undefined })
  })

  describe('a failure', () => {
    const failing =
      (failure: unknown): Handler =>
      (request, i) => {
        if (i === 1) return counted(request, i)
        throw failure
      }

    it('with previous and staleIfError: gives previous, marked stale', async () => {
      const pass = clock()
      const onError = vi.fn()
      const { api } = client(
        { cache: { staleTime: 1000, staleIfError: true }, onError },
        failing(new TypeError('offline')),
      )
      await api.fetch('/a')
      pass(2000)
      const response = await api.fetch('/a')
      expect(cacheInfo(response)).toMatchObject({ cached: true, stale: true })
      expect(await n(response)).toBe(1)
      // Nothing is thrown, so this is where the failure shows.
      expect(onError).toHaveBeenCalledTimes(1)
    })

    it('without staleIfError, or without previous: rejects with what fetch threw', async () => {
      const pass = clock()
      const failure = new TypeError('offline')
      const { api, kept } = client({ cache: { staleTime: 1000 } }, failing(failure))
      await api.fetch('/a')
      pass(2000)
      await expect(api.fetch('/a')).rejects.toBe(failure)
      await expect(api.fetch('/b', { cache: { staleIfError: true } })).rejects.toBe(failure)
      // The old answer is still there for who wants it.
      expect(await kept('/a')).toBe(true)
    })

    it('rejects for the callers who waited too, and each uses its own staleIfError', async () => {
      const pass = clock()
      const waiting = gate()
      const failure = new TypeError('offline')
      const { api, calls } = client({ cache: { staleTime: 1000 } }, async (request, i) => {
        if (i === 1) return counted(request, i)
        await waiting.wait
        throw failure
      })
      await api.fetch('/a')
      pass(2000)
      const starter = api.fetch('/a')
      const waiter = api.fetch('/a')
      const lenient = api.fetch('/a', { cache: { staleIfError: true } })
      const results = Promise.allSettled([starter, waiter, lenient])
      await vi.waitFor(() => expect(calls()).toBe(2))
      waiting.open()
      const [first, second, third] = await results
      expect(first).toEqual({ status: 'rejected', reason: failure })
      expect(second).toEqual({ status: 'rejected', reason: failure })
      expect(third.status).toBe('fulfilled')
      expect(calls()).toBe(2)
      // Out of the map after a failure as well.
      await expect(api.fetch('/a')).rejects.toBe(failure)
      expect(calls()).toBe(3)
    })

    it('an abort is never answered from the cache', async () => {
      const pass = clock()
      const { api } = client({ cache: { staleTime: 1000, staleIfError: true } }, (request, i, init) =>
        i === 1 ? counted(request, i) : hangs(request, init),
      )
      await api.fetch('/a')
      pass(2000)
      const caller = new AbortController()
      const call = api.fetch('/a', { signal: caller.signal })
      const reason = new Error('mine')
      caller.abort(reason)
      await expect(call).rejects.toBe(reason)
    })
  })

  it('when the starter aborts, those who waited make the request themselves', async () => {
    const { api, calls } = client({}, (request, i, init) =>
      i === 1 ? hangs(request, init) : counted(request, i),
    )
    const starter = new AbortController()
    const first = api.fetch('/a', { signal: starter.signal })
    const second = api.fetch('/a')
    const third = api.fetch('/a')
    const settled = Promise.allSettled([first])
    await vi.waitFor(() => expect(calls()).toBe(1))
    const reason = new Error('gone')
    starter.abort(reason)
    expect((await settled)[0]).toEqual({ status: 'rejected', reason })
    expect(await n(second)).toBe(2)
    expect(await n(third)).toBe(2)
    expect(calls()).toBe(2)
  })

  it('a caller who waits and aborts gets its own reason, and the request goes on', async () => {
    const waiting = gate()
    const { api, calls } = client({}, async (request, i) => {
      await waiting.wait
      return counted(request, i)
    })
    const waiter = new AbortController()
    const first = api.fetch('/a')
    const second = api.fetch('/a', { signal: waiter.signal })
    const settled = Promise.allSettled([second])
    await vi.waitFor(() => expect(calls()).toBe(1))
    const reason = new Error('mine')
    waiter.abort(reason)
    expect((await settled)[0]).toEqual({ status: 'rejected', reason })
    waiting.open()
    expect(await n(first)).toBe(1)
    expect(calls()).toBe(1)
  })

  it('a store that fails at the claim or the fill does not fail the request', async () => {
    const onError = vi.fn()
    const inner = memoryStore()
    const failingFill: Store = { ...inner, claim: () => () => Promise.reject(new Error('no fill')) }
    const one = client({ cache: { store: failingFill, staleTime: 60_000 }, onError })
    expect(await n(one.api.fetch('/a'))).toBe(1)
    expect(onError.mock.calls.map(([context]) => context.error.message)).toEqual(['no fill'])

    const failingClaim: Store = { ...inner, claim: () => Promise.reject(new Error('no claim')) }
    const two = client({ cache: { store: failingClaim, staleTime: 60_000 }, onError })
    expect(await n(two.api.fetch('/a'))).toBe(1)
    expect(onError.mock.calls.map(([context]) => context.error.message)).toEqual(['no fill', 'no claim'])
  })
})

describe('step 7: network', () => {
  it('uses the timeout and the retries of the options', async () => {
    const { api, calls } = client({ retry: { attempts: 2, delay: 0 } }, (request, i) =>
      i < 3 || request.url.endsWith('/b') ? new Response(null, { status: 503 }) : counted(request, i),
    )
    expect(await n(api.fetch('/a'))).toBe(3)
    expect((await api.fetch('/b', { retry: 0 })).status).toBe(503)
    expect(calls()).toBe(4)
  })

  it('rejects with a TimeoutError after the timeout', async () => {
    const { api } = client({}, (request, _, init) => hangs(request, init))
    await expect(api.fetch('/a', { timeout: 10 })).rejects.toMatchObject({ name: 'TimeoutError' })
  })

  it('rejects with the reason of the caller after an abort', async () => {
    const { api } = client({}, (request, _, init) => hangs(request, init))
    const caller = new AbortController()
    const call = api.fetch('/a', { signal: caller.signal })
    const reason = new Error('mine')
    caller.abort(reason)
    await expect(call).rejects.toBe(reason)
  })

  it('gives a status of 400 or above as a Response, and does not keep it', async () => {
    const { api, calls } = client({}, () => json({ title: 'no' }, {}, 404))
    expect((await api.fetch('/a')).status).toBe(404)
    expect((await api.fetch('/a')).status).toBe(404)
    expect(calls()).toBe(2)
  })

  it('gives failures to onError, as mapError made them', async () => {
    const failure = new TypeError('offline')
    const seen: unknown[] = []
    const { api } = client({ onError: ({ error }) => void seen.push(['client', error]) }, () => {
      throw failure
    })
    await expect(api.fetch('/a', { onError: ({ error }) => void seen.push(['call', error]) })).rejects.toBe(
      failure,
    )
    expect(seen).toEqual([
      ['client', failure],
      ['call', failure],
    ])
    const mapped = new Error('mapped')
    const mapError = vi.fn(() => mapped)
    await expect(api.fetch('/a', { mapError })).rejects.toBe(mapped)
    expect(mapError.mock.calls[0]).toEqual([failure, expect.any(Request)])
    expect(seen.at(-1)).toEqual(['client', mapped])
  })
})

describe('step 8: a write drops what it made old', () => {
  const paths = ['/users', '/users?page=2', '/users/7', '/users/7/posts', '/users/8', '/other', '/']

  async function leftAfter(write: (api: ReturnType<typeof client>['api']) => Promise<unknown>, status = 200) {
    const made = client({}, (request, i) =>
      request.method === 'GET' ? counted(request, i) : json({}, {}, status),
    )
    for (const path of paths) await made.api.fetch(path)
    await write(made.api)
    const left: string[] = []
    for (const path of paths) if (await made.kept(path)) left.push(path)
    return left
  }

  it('POST /users drops /users and below', async () => {
    expect(await leftAfter((api) => api.fetch('/users', { method: 'POST', body: { name: 'Ada' } }))).toEqual([
      '/other',
    ])
  })

  it('PATCH /users/7 drops /users/7 and below, and the lists at /users', async () => {
    expect(
      await leftAfter((api) => api.fetch('/users/7/', { method: 'patch', body: { name: 'Ada' } })),
    ).toEqual(['/users/8', '/other', '/'])
  })

  it.each(['PUT', 'DELETE'])('%s drops as well', async (method) => {
    expect(await leftAfter((api) => api.fetch('/users/7/posts', { method }))).toEqual([
      '/users',
      '/users?page=2',
      '/users/8',
      '/other',
      '/',
    ])
  })

  it('drops nothing after an answer that is not 2xx', async () => {
    expect(await leftAfter((api) => api.fetch('/users', { method: 'POST' }), 422)).toEqual(paths)
  })

  it('drops nothing with invalidates: false, and what the list says with a list', async () => {
    expect(await leftAfter((api) => api.fetch('/users', { method: 'POST', invalidates: false }))).toEqual(
      paths,
    )
    const list = ['/other', { exact: '/users' }]
    expect(await leftAfter((api) => api.fetch('/login', { method: 'POST', invalidates: list }))).toEqual([
      '/users/7',
      '/users/7/posts',
      '/users/8',
      '/',
    ])
  })

  it('drops nothing for GET, or for a write that was cached itself', async () => {
    expect(await leftAfter((api) => api.fetch('/users/9'))).toEqual(paths)
    expect(await leftAfter((api) => api.fetch('/users', { method: 'POST', body: 'q', cache: true }))).toEqual(
      paths,
    )
  })

  it('drops for a write that the safety rule kept out of the cache', async () => {
    const write = (api: ReturnType<typeof client>['api']) =>
      api.fetch('/users', { method: 'POST', headers: { authorization: 'ada' } })
    expect(await leftAfter(write)).toEqual(['/other'])
  })

  it('has dropped before the answer is given, and tells the subscribers', async () => {
    const { api, kept } = client()
    const events: ClientEvent[] = []
    await api.fetch('/users')
    api.subscribe((event) => events.push(event))
    const response = await api.fetch('/users', {
      method: 'POST',
      onResponse: async () => expect(await kept('/users')).toBe(false),
    })
    expect(response.ok).toBe(true)
    expect(events).toEqual([
      { type: 'invalidate', tags: ['getby:under:http://test/users', 'getby:exact:http://test'] },
    ])
  })

  it('still gives the answer when the store fails, and the failure goes to onError', async () => {
    const { store, fail } = watched()
    const onError = vi.fn()
    const { api } = client({ cache: { store, staleTime: 60_000 }, onError })
    await api.fetch('/users')
    fail()
    const response = await api.fetch('/users', { method: 'POST' })
    expect(response.ok).toBe(true)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0]![0].error.message).toBe('the store is down')
  })
})

describe('step 9: onResponse and cacheInfo', () => {
  it('runs for every answer with cached and stale, the hooks of the client first', async () => {
    const pass = clock()
    const seen: unknown[] = []
    const { api } = client({
      cache: { staleTime: 1000, staleWhileRevalidate: true },
      onResponse: ({ response, cached, stale, request }) =>
        void seen.push([request.method, response.status, cached, stale]),
    })
    await api.fetch('/a', { onResponse: () => void seen.push('call') })
    await api.fetch('/a')
    pass(2000)
    await api.fetch('/a')
    await api.fetch('/b', { method: 'POST' })
    expect(seen).toEqual([
      ['GET', 200, false, false],
      'call',
      ['GET', 200, true, false],
      ['GET', 200, true, true],
      ['POST', 200, false, false],
    ])
  })

  it('takes the Response a hook returns, and still knows where it came from', async () => {
    const { api } = client({
      onResponse: ({ response }) => new Response('other', { status: response.status }),
    })
    await api.fetch('/a')
    const response = await api.fetch('/a')
    expect(await response.text()).toBe('other')
    expect(cacheInfo(response)).toMatchObject({ cached: true, stale: false })
  })

  it('cacheInfo knows nothing of a Response that is not of the caching fetch', () => {
    expect(cacheInfo(new Response('x'))).toBeUndefined()
  })
})

describe('what may be stored', () => {
  it('keeps text and JSON, and passes other answers through', async () => {
    const { api, calls, kept } = client({}, (request) => {
      const type = new URL(request.url).searchParams.get('type')!
      return new Response('x', { headers: type ? { 'content-type': type } : {} })
    })
    const stored = async (type: string) => {
      await api.fetch('/a', { query: { type } })
      return kept('/a', { query: { type } })
    }
    expect(await stored('application/json')).toBe(true)
    expect(await stored('application/problem+json')).toBe(true)
    expect(await stored('text/html')).toBe(true)
    expect(await stored('application/xml')).toBe(true)
    expect(await stored('application/rss+xml')).toBe(true)
    expect(await stored('text/event-stream')).toBe(false)
    expect(await stored('application/x-ndjson')).toBe(false)
    expect(await stored('application/jsonl')).toBe(false)
    expect(await stored('image/png')).toBe(false)
    expect(calls()).toBe(9)
  })

  it('keeps an answer without a body: 204 and HEAD', async () => {
    const { api, calls } = client({}, (request) =>
      request.method === 'HEAD'
        ? new Response(null, { headers: { 'content-type': 'image/png', 'content-length': '5' } })
        : new Response(null, { status: 204 }),
    )
    await api.fetch('/a')
    const empty = await api.fetch('/a')
    expect(empty.status).toBe(204)
    expect(empty.body).toBeNull()
    await api.fetch('/a', { method: 'HEAD' })
    const head = await api.fetch('/a', { method: 'HEAD' })
    expect(head.headers.get('content-length')).toBe('5')
    expect(head.body).toBeNull()
    expect(calls()).toBe(2)
  })

  it.each([
    ['a status outside 200 to 299', () => json({}, {}, 500)],
    ['206', () => json({}, { 'content-range': 'bytes 0-1/9' }, 206)],
    ['Cache-Control: no-store', () => json({}, { 'cache-control': 'no-store' })],
    ['Set-Cookie when shared', () => json({}, { 'set-cookie': 'a=1' })],
    ['Cache-Control: private when shared', () => json({}, { 'cache-control': 'private' })],
    ['a content-length above maxBodySize', () => json({}, { 'content-length': '21' })],
    ['a text above maxBodySize', () => json({ long: 'x'.repeat(50) })],
  ] as [string, Handler][])('does not keep an answer with %s, and still gives it', async (_, handler) => {
    const { api, calls, kept } = client({ cache: { staleTime: 60_000, maxBodySize: 20 } }, handler)
    const expected = await (await handler(new Request('http://test/a'), 1)).text()
    expect(await (await api.fetch('/a')).text()).toBe(expected)
    expect(await kept('/a')).toBe(false)
    await api.fetch('/a')
    expect(calls()).toBe(2)
  })

  it('keeps Set-Cookie and private answers when not shared, without the cookie', async () => {
    const { api, calls } = client({ cache: { staleTime: 60_000, shared: false } }, () =>
      json({}, { 'set-cookie': 'a=1', 'cache-control': 'private' }),
    )
    await api.fetch('/a')
    const response = await api.fetch('/a')
    expect(calls()).toBe(1)
    expect(response.headers.has('set-cookie')).toBe(false)
  })

  it('keeps for the larger of gcTime and staleTime, counted from the write', async () => {
    const pass = clock()
    const { api, kept } = client({ cache: { staleTime: 0, gcTime: 1000 } })
    await api.fetch('/a')
    pass(600)
    expect(await kept('/a')).toBe(true)
    await api.peek('/a')
    pass(600)
    expect(await kept('/a')).toBe(false)

    await api.fetch('/b', { cache: { staleTime: 5000 } })
    pass(4000)
    expect(await kept('/b')).toBe(true)
  })

  it('keeps nothing with a lifetime of 0, and still shares the request', async () => {
    const { api, calls, kept } = client({ cache: { staleTime: 0, gcTime: 0 } })
    await Promise.all([api.fetch('/a'), api.fetch('/a')])
    expect(calls()).toBe(1)
    expect(await kept('/a')).toBe(false)
  })
})

describe('tags and dropping', () => {
  const paths = ['/users', '/users?page=2', '/users/7', '/usersx', '/other']

  async function filled(options: FetchOptions = {}) {
    const made = client(options)
    for (const path of paths) await made.api.fetch(path)
    await made.api.fetch('/tagged', { cache: { tags: ['reports', 'lists'] } })
    await made.api.fetch('/tagged/too', { cache: { tags: ['lists'] } })
    const left = async () => {
      const still: string[] = []
      for (const path of [...paths, '/tagged', '/tagged/too']) if (await made.kept(path)) still.push(path)
      return still
    }
    return { ...made, left }
  }

  it('invalidate(path) drops the path and everything below it, with any query', async () => {
    const { api, left } = await filled()
    await api.invalidate('/users/')
    expect(await left()).toEqual(['/usersx', '/other', '/tagged', '/tagged/too'])
  })

  it('invalidate({ exact }) drops that path alone, with any query', async () => {
    const { api, left } = await filled()
    await api.invalidate({ exact: '/users' })
    expect(await left()).toEqual(['/users/7', '/usersx', '/other', '/tagged', '/tagged/too'])
  })

  it('invalidate({ tags }) drops the names', async () => {
    const { api, left } = await filled()
    await api.invalidate({ tags: ['reports'] })
    expect(await left()).toEqual([...paths, '/tagged/too'])
    await api.invalidate({ tags: ['none', 'lists'] })
    expect(await left()).toEqual(paths)
  })

  it('invalidate() drops everything this client stored', async () => {
    const { api, left } = await filled()
    await api.invalidate()
    expect(await left()).toEqual([])
  })

  it('a pattern is a path, not a glob, and takes an absolute URL and the base of the client', async () => {
    const { api, left } = await filled({ baseURL: 'http://test/' })
    await api.invalidate('/users*')
    await api.invalidate('http://elsewhere/users')
    expect(await left()).toHaveLength(7)
    await api.invalidate(['http://test/usersx', new URL('http://test/other')])
    expect(await left()).toEqual(['/users', '/users?page=2', '/users/7', '/tagged', '/tagged/too'])
  })

  it('sends an invalidate event with the tags, to the client and those made from it', async () => {
    const { api } = client()
    const events: ClientEvent[] = []
    const off = api.create().subscribe((event) => events.push(event))
    await api.invalidate('/users')
    await api.create().invalidate({ exact: '/a', tags: ['t'] })
    await api.invalidate()
    off()
    await api.invalidate()
    expect(events).toEqual([
      { type: 'invalidate', tags: ['getby:under:http://test/users'] },
      { type: 'invalidate', tags: ['getby:exact:http://test/a', 'getby:tag:t'] },
      { type: 'invalidate', tags: ['getby'] },
    ])
  })

  it('rejects when the store fails, and sends its event all the same', async () => {
    const { store, fail } = watched()
    const { api } = client({ cache: { store, staleTime: 60_000 } })
    const listener = vi.fn()
    api.subscribe(listener)
    fail()
    await expect(api.invalidate('/users')).rejects.toThrow('the store is down')
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ type: 'invalidate' }))
  })

  it('a stored answer sends a set event with what keyOf gives for the call', async () => {
    const { api } = client()
    const events: ClientEvent[] = []
    api.subscribe((event) => events.push(event))
    await api.fetch('/users/7', { cache: { tags: ['t'] } })
    await api.fetch('/users/7', { cache: { tags: ['t'] } })
    await api.fetch('/img', { cache: false })
    const place = (await api.keyOf('/users/7', { cache: { tags: ['t'] } }))!
    expect(place.url).toBe('http://test/users/7')
    expect(place.tags).toContain('getby:tag:t')
    expect(events).toEqual([
      {
        type: 'set',
        key: place.key,
        tags: place.tags,
        url: place.url,
        entry: expect.objectContaining({ v: 1, status: 200 }),
      },
    ])
  })

  describe('set', () => {
    it('writes with store.set, sends a set event, and the answer is given from then on', async () => {
      const pass = clock()
      const store = memoryStore()
      const set = vi.spyOn(store, 'set')
      const { api, calls } = client({ cache: { store, staleTime: 1000, gcTime: 5000 } })
      const events: ClientEvent[] = []
      api.subscribe((event) => events.push(event))
      const written = await api.set('/users/7', {
        body: '{"id":7}',
        headers: { 'content-type': 'application/json' },
      })
      expect(written).toBe(true)
      const place = (await api.keyOf('/users/7'))!
      expect(set).toHaveBeenCalledWith(place.key, expect.any(String), 5000, place.tags)
      expect(events).toEqual([
        {
          type: 'set',
          key: place.key,
          tags: place.tags,
          url: 'http://test/users/7',
          entry: expect.objectContaining({ body: '{"id":7}' }),
        },
      ])
      const response = await api.fetch('/users/7')
      expect(cacheInfo(response)).toMatchObject({ cached: true, stale: false, storedAt: Date.now() })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ id: 7 })
      expect(calls()).toBe(0)
      await api.invalidate('/users')
      pass(1)
      expect(await api.peek('/users/7')).toBeUndefined()
    })

    it('takes a status and plain text', async () => {
      const { api } = client()
      await api.set('/note', { body: 'hello', status: 203, statusText: 'By hand' })
      const response = await api.fetch('/note')
      expect([response.status, response.statusText, response.headers.get('content-type')]).toEqual([
        203,
        'By hand',
        'text/plain;charset=UTF-8',
      ])
      expect(await response.text()).toBe('hello')
    })

    it('writes nothing for a call that is not cached, and says so', async () => {
      const { api, kept } = client({ cache: { staleTime: 60_000, maxBodySize: 5 } })
      expect(await api.set('/me', { body: 'x' }, { headers: { authorization: 'ada' } })).toBe(false)
      expect(await api.set('/a', { body: 'x' }, { cache: false })).toBe(false)
      expect(await api.set('/a', { body: 'x' }, { method: 'POST' })).toBe(false)
      expect(await api.set('/a', { body: 'too long' })).toBe(false)
      api.cache.enabled = false
      expect(await api.set('/a', { body: 'x' })).toBe(false)
      api.cache.enabled = true
      expect(await kept('/a')).toBe(false)
    })

    it('rejects when the store fails', async () => {
      const { store, fail } = watched()
      const { api } = client({ cache: { store, staleTime: 60_000 } })
      fail()
      await expect(api.set('/a', { body: 'x' })).rejects.toThrow('the store is down')
    })
  })

  describe('peek', () => {
    it('gives what is kept, however old, and never makes a request', async () => {
      const pass = clock()
      const hook = vi.fn()
      const answered = vi.fn()
      const { api, calls } = client({ cache: { staleTime: 1000 }, onRequest: hook, onResponse: answered })
      expect(await api.peek('/a')).toBeUndefined()
      await api.fetch('/a?x=1')
      hook.mockClear()
      const fresh = (await api.peek('/a', { query: { x: 1 } }))!
      expect(fresh).toMatchObject({ stale: false, storedAt: Date.now() })
      expect(fresh.entry.url).toBe('http://test/a?x=1')
      expect(await n(fresh.response)).toBe(1)
      expect(cacheInfo(fresh.response)).toMatchObject({ cached: true, stale: false })
      pass(2000)
      expect((await api.peek('/a?x=1'))!.stale).toBe(true)
      expect((await api.peek('/a?x=1', { cache: { staleTime: 10_000 } }))!.stale).toBe(false)
      expect(calls()).toBe(1)
      // `onRequest` runs for each: it may change where the call is kept (step 36).
      expect(hook).toHaveBeenCalledTimes(3)
      // `onResponse` runs, as for an answer from the cache: what it returns is what is given.
      expect(answered).toHaveBeenCalledTimes(4)
      expect(answered.mock.calls[1]![0]).toMatchObject({ cached: true, stale: false })
    })

    it('gives nothing when the stage is off or the store throws', async () => {
      const { store, fail } = watched()
      const { api } = client({ cache: { store, staleTime: 60_000 } })
      await api.fetch('/a')
      expect(await api.peek('/a', { cache: false })).toBeUndefined()
      expect(await api.keyOf('/a', { cache: 'no-store' })).toBeUndefined()
      api.cache.enabled = false
      expect(await api.peek('/a')).toBeUndefined()
      api.cache.enabled = true
      fail()
      expect(await api.peek('/a')).toBeUndefined()
      fail(false)
      expect(await api.peek('/a')).toBeDefined()
    })
  })

  it('report runs the onError hooks of the client and of the call', async () => {
    const seen: unknown[] = []
    const { api } = client({ onError: ({ error }) => void seen.push(['client', error]) })
    const request = new Request('http://test/a')
    await api.report(request, 'failure', {
      onError: ({ error, request: of }) => void seen.push(['call', error, of]),
    })
    expect(seen).toEqual([
      ['client', 'failure'],
      ['call', 'failure', request],
    ])
  })
})

describe('after the audit: // is a path', () => {
  it.each([
    '//attacker.test/x',
    '///attacker.test/x',
    '/\\attacker.test/x',
    new URL('https://w.example//attacker.test/x').pathname,
  ])('%s stays on the host of the base', async (input) => {
    const { api, server } = client({ baseURL: 'http://test/api', headers: { authorization: 'ada' } })
    await api.fetch(input)
    expect(new URL(server.requests[0]!.url).host).toBe('test')
    expect(new URL(server.requests[0]!.url).pathname).toMatch(/^\/api\/.*attacker\.test\/x$/)
  })

  it('is a path of the page too, with no baseURL', async () => {
    vi.stubGlobal('location', { origin: 'http://page.test', href: 'http://page.test/' })
    const { api, server } = client({ baseURL: undefined })
    await api.fetch('//attacker.test/x')
    expect(new URL(server.requests[0]!.url).host).toBe('page.test')
  })
})

describe('after the audit: a POST that asks for the cache reads also when it is not kept', () => {
  const events = async (options: FetchOptions, ask: (api: ReturnType<typeof client>['api']) => unknown) => {
    const { api } = client(options)
    const seen: ClientEvent[] = []
    api.subscribe((event) => seen.push(event))
    await ask(api)
    return seen.filter((event) => event.type === 'invalidate')
  }
  const search: FetchOptions = { method: 'POST', body: 'q', cache: true }

  it('with the switch of the cache off', async () => {
    const seen = await events({}, (api) => {
      api.cache.enabled = false
      return api.fetch('/todos/search', search)
    })
    expect(seen).toEqual([])
  })

  it('on a server without a scope', async () => {
    const seen = await events({}, (api) =>
      api.fetch('/todos/search', { ...search, headers: { authorization: 'ada' } }),
    )
    expect(seen).toEqual([])
  })

  it('on a client with `cache: false`, and with no SHA-256', async () => {
    expect(await events({ cache: false }, (api) => api.fetch('/todos/search', search))).toEqual([])
    vi.stubGlobal('crypto', {})
    expect(await events({}, (api) => api.fetch('/todos/search', search))).toEqual([])
  })

  it('but it drops what `invalidates` names, and a plain POST drops as before', async () => {
    const named = await events({ cache: false }, (api) =>
      api.fetch('/todos/search', { ...search, invalidates: [{ tags: ['todos'] }] }),
    )
    expect(named).toHaveLength(1)
    expect(await events({}, (api) => api.fetch('/todos', { method: 'POST', body: 'q' }))).toHaveLength(1)
  })
})

describe('after the audit: an entry that is not one is a miss', () => {
  const entry = {
    v: 1,
    url: 'http://test/a',
    status: 200,
    statusText: '',
    headers: [['content-type', 'application/json']],
    body: '{"n":0}',
    storedAt: Date.now(),
  }

  it.each<[string, object]>([
    ['status 99', { status: 99 }],
    ['status 600', { status: 600 }],
    ['status 200.5', { status: 200.5 }],
    ['no statusText', { statusText: undefined }],
    ['a header that is not a pair', { headers: [['x']] }],
    ['a header that is not text', { headers: [['x', 1]] }],
    ['headers that are not pairs', { headers: [null] }],
  ])('%s', async (_, broken) => {
    const store = memoryStore()
    const { api, calls } = client({ cache: { store, staleTime: 60_000 } })
    const place = (await api.keyOf('/a'))!
    await store.set(place.key, JSON.stringify({ ...entry, ...broken }), 60_000, place.tags)
    expect(await n(api.fetch('/a'))).toBe(1)
    expect(calls()).toBe(1)
  })
})

describe('after the audit: `vary` and `tags` are joined', () => {
  it('a call has the `vary` of the client and its own in its key', async () => {
    const { api, calls } = client({ cache: { staleTime: 60_000, vary: ['accept-language'] } })
    const get = (language: string, accept: string) =>
      api.fetch('/a', { headers: { 'accept-language': language, accept }, cache: { vary: ['accept'] } })
    expect(await n(get('bg', 'a/b'))).toBe(1)
    expect(await n(get('en', 'a/b'))).toBe(2)
    expect(await n(get('en', 'c/d'))).toBe(3)
    expect(await n(get('bg', 'a/b'))).toBe(1)
    expect(calls()).toBe(3)
  })

  it('a tag of the client drops a call that has tags of its own', async () => {
    const { api, kept } = client({ cache: { staleTime: 60_000, tags: ['all'] } })
    const lists: FetchOptions = { cache: { tags: ['lists'] } }
    await api.fetch('/a', lists)
    await api.invalidate({ tags: ['all'] })
    expect(await kept('/a', lists)).toBe(false)
    await api.fetch('/a', lists)
    await api.invalidate({ tags: ['lists'] })
    expect(await kept('/a', lists)).toBe(false)
  })

  it('the lists of the client, of `create()` and of the call are one list without repeats', async () => {
    const { api } = client({ cache: { staleTime: 60_000, tags: ['one'], vary: ['x-one'] } })
    const made = api.create({ cache: { tags: ['two', 'one'], vary: ['x-two'] } })
    const call = (headers: Record<string, string>): FetchOptions => ({
      headers,
      cache: { tags: ['three', 'two'], vary: ['x-three', 'X-One'] },
    })
    const place = (await made.keyOf('/a', call({})))!
    expect(place.tags.filter((tag) => tag.includes(':tag:'))).toEqual([
      'getby:tag:one',
      'getby:tag:two',
      'getby:tag:three',
    ])
    for (const name of ['x-one', 'x-two', 'x-three']) {
      expect((await made.keyOf('/a', call({ [name]: '1' })))!.key).not.toBe(place.key)
    }
    // The first client has only its own.
    expect((await api.keyOf('/a', { headers: { 'x-two': '1' } }))!.key).toBe((await api.keyOf('/a'))!.key)
  })
})

describe('after the audit: what a 304 does', () => {
  /** A `304` with these headers for a request that asks a condition. */
  const confirming =
    (headers: Record<string, string> = {}): Handler =>
    (request, i) =>
      request.headers.get('if-none-match') === '"v1"'
        ? new Response(null, { status: 304, headers })
        : json({ n: i }, { etag: '"v1"' })

  it.each<[string, Record<string, string>, boolean]>([
    ['no-store', { 'cache-control': 'no-store' }, false],
    ['private, on a shared client', { 'cache-control': 'max-age=0, private' }, true],
    ['set-cookie, on a shared client', { 'set-cookie': 'a=1' }, true],
  ])('with %s: gives the kept answer once and removes the entry', async (_, headers, shared) => {
    const pass = clock()
    const { api, calls, kept } = client({ cache: { staleTime: 1000, shared } }, confirming(headers))
    await api.fetch('/a')
    pass(2000)
    const response = await api.fetch('/a')
    expect(response.status).toBe(200)
    expect(cacheInfo(response)).toMatchObject({ cached: true, stale: false })
    expect(cacheInfo(response)!.place).toBeUndefined()
    expect(await n(response)).toBe(1)
    expect(await kept('/a')).toBe(false)
    expect(await n(api.fetch('/a'))).toBe(3)
    expect(calls()).toBe(3)
  })

  it("with private or set-cookie on a client that is one visitor's: the entry stays", async () => {
    const pass = clock()
    for (const [name, value] of [
      ['cache-control', 'private'],
      ['set-cookie', 'a=1'],
    ] as const) {
      const headers = { [name]: value }
      const { api, kept } = client({ cache: { staleTime: 1000, shared: false } }, confirming(headers))
      await api.fetch('/a')
      pass(2000)
      expect(await n(api.fetch('/a'))).toBe(1)
      expect(await kept('/a')).toBe(true)
    }
  })

  it('with no-store: a caller who waited asks for its own', async () => {
    const pass = clock()
    const waiting = gate()
    const { api, calls, kept } = client({ cache: { staleTime: 1000 } }, async (request, i) => {
      if (i > 1) await waiting.wait
      return confirming({ 'cache-control': 'no-store' })(request, i)
    })
    await api.fetch('/a')
    pass(2000)
    const both = [api.fetch('/a'), api.fetch('/a')]
    await vi.waitFor(() => expect(calls()).toBe(2))
    waiting.open()
    // The one who waited has nothing that was confirmed, so it gets an answer of its own.
    expect(await Promise.all(both.map(n))).toEqual([1, 3])
    expect(calls()).toBe(3)
    // Its own answer may be stored, and is.
    expect(await kept('/a')).toBe(true)
  })

  /** The first answer has an `ETag`; every later one says `no-store`. */
  const removing: Handler = (request, i) => {
    const headers = { 'cache-control': 'no-store' }
    if (i === 1) return json({ n: i }, { etag: '"v1"' })
    if (request.headers.has('if-none-match')) return new Response(null, { status: 304, headers })
    return json({ n: i }, headers)
  }

  it('with no-store: the callers who waited do not ask one after another', async () => {
    const pass = clock()
    let running = 0
    let most = 0
    const { api } = client({ cache: { staleTime: 1000 } }, async (request, i) => {
      most = Math.max(most, ++running)
      await new Promise((resolve) => setTimeout(resolve, 5))
      running--
      return removing(request, i)
    })
    await api.fetch('/a')
    pass(2000)
    await Promise.all(Array.from({ length: 5 }, () => api.fetch('/a')))
    expect(most).toBeGreaterThan(2)
  })

  it('with no-store: a caller who waited is not given what was removed when its request fails', async () => {
    const pass = clock()
    const { api } = client({ cache: { staleTime: 1000, staleIfError: true } }, (request, i) => {
      if (i > 2) throw new TypeError('down')
      return removing(request, i)
    })
    await api.fetch('/a')
    pass(2000)
    const both = await Promise.allSettled([api.fetch('/a'), api.fetch('/a')])
    expect(both.map((one) => one.status)).toEqual(['fulfilled', 'rejected'])
  })

  it('with no-store behind a stale answer: the entry is removed', async () => {
    const pass = clock()
    const { api, calls, kept } = client(
      { cache: { staleTime: 1000, staleWhileRevalidate: true } },
      confirming({ 'cache-control': 'no-store' }),
    )
    await api.fetch('/a')
    pass(2000)
    expect(cacheInfo(await api.fetch('/a'))).toMatchObject({ cached: true, stale: true })
    await vi.waitFor(async () => expect(await kept('/a')).toBe(false))
    expect(calls()).toBe(2)
  })

  it('with a staleTime of 0: an entry that is asked for every minute outlives its gcTime', async () => {
    const pass = clock()
    const { store, fills } = watched()
    const { api, calls } = client({ cache: { store } }, confirming())
    await api.fetch('/a')
    for (let minute = 1; minute <= 12; minute++) {
      pass(60_000)
      const response = await api.fetch('/a')
      expect(await n(response)).toBe(1)
      expect(cacheInfo(response)).toMatchObject({ cached: true, storedAt: Date.now() })
    }
    expect(calls()).toBe(13)
    // Written again when more than half of the five minutes are over, not on every `304`.
    const written = fills
      .map((fill, i) => (fill === undefined ? undefined : i))
      .filter((i) => i !== undefined)
    expect(written).toEqual([0, 3, 6, 9, 12])
    expect(JSON.parse(fills[12]!)).toMatchObject({
      storedAt: Date.now(),
      headers: expect.arrayContaining([['etag', '"v1"']]),
    })
  })

  it('with a staleTime of 0: the entry that is written again keeps the names of its tags', async () => {
    const pass = clock()
    const { store } = watched()
    const { api, kept } = client({ cache: { store } }, confirming())
    await api.fetch('/a', { cache: { tags: ['lists'] } })
    pass(200_000)
    await api.fetch('/a')
    expect((await api.peek('/a'))!.entry.tags).toEqual(['lists'])
    await api.invalidate({ tags: ['lists'] })
    expect(await kept('/a')).toBe(false)
  })
})

describe('after the audit: errors that nobody heard', () => {
  const broken = () => {
    throw new Error('the hook is broken')
  }

  it('tells onError once of a hook of onResponse that throws, and does not map it', async () => {
    const onError = vi.fn()
    const mapError = vi.fn(() => new Error('mapped'))
    const { api } = client({ onError, onResponse: broken, mapError })
    await expect(api.fetch('/a')).rejects.toThrow('the hook is broken')
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0]![0].error.message).toBe('the hook is broken')
    expect(mapError).not.toHaveBeenCalled()
  })

  it('tells onError of it in peek too', async () => {
    const onError = vi.fn()
    const { api } = client({ onError })
    await api.fetch('/a')
    await expect(api.peek('/a', { onResponse: broken })).rejects.toThrow('the hook is broken')
    expect(onError).toHaveBeenCalledTimes(1)
  })

  it('tells onError of the failure that staleIfError answered', async () => {
    let down = false
    const onError = vi.fn()
    const { api } = client({ onError, cache: { staleIfError: true } }, () => {
      if (down) throw new TypeError('down')
      return json({ n: 1 })
    })
    await api.fetch('/a')
    down = true
    expect(await n(api.fetch('/a'))).toBe(1)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0]![0].error.message).toBe('down')
  })
})

describe('after the audit: what still drops', () => {
  const dropped = async (
    ask: (api: ReturnType<typeof client>['api']) => unknown,
    options: FetchOptions = {},
  ) => {
    const { api } = client(options)
    const seen: ClientEvent[] = []
    api.subscribe((event) => seen.push(event))
    await ask(api)
    return seen.filter((event) => event.type === 'invalidate').length
  }

  it('a POST with `mode: no-store`, also beside other cache options', async () => {
    const cache = { mode: 'no-store', tags: ['x'] } as const
    expect(await dropped((api) => api.fetch('/todos', { method: 'POST', body: 'q', cache }))).toBe(1)
  })

  it('a PUT with cache options that the safety rule kept out', async () => {
    const put = { method: 'PUT', body: 'q', cache: { tags: ['x'] }, headers: { authorization: 'ada' } }
    expect(await dropped((api) => api.fetch('/todos/1', put))).toBe(1)
  })
})
