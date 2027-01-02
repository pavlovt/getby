import { afterEach, describe, expect, it, vi } from 'vitest'
import { sameData } from '../src/identity.js'
import { type ClientEvent, type ClientOptions, createClient } from '../src/index.js'
import { HYDRATED_FRESH, MAX_KNOWN } from '../src/memory.js'
import type { Fetch } from '../src/network.js'
import { createQuery } from '../src/reactive.js'
import { idle, type Row, setup } from './contract.js'
import { plain } from './support/plain.js'

/** As a framework on a server: nothing is followed, so no reader ever comes. */
const serverQuery = createQuery(() => () => {})

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

/** A client made for one request of a server: its memory is that visitor's. */
const forRequest = (fetch: Fetch, options: ClientOptions = {}) =>
  createClient({ baseURL: 'http://test', fetch, cache: { shared: false }, ...options })

afterEach(() => {
  vi.restoreAllMocks()
})

describe('what a client knows', () => {
  it('hands over a call whose only header names the format, and no other', async () => {
    const api = forRequest(async () => Response.json(1))
    const accept = 'application/json'
    await api('/a', { headers: { accept } })
    await api('/b', { headers: { Accept: accept } })
    await api('/c', { headers: { accept, authorization: 'Bearer t' } })
    await api('/d', { headers: { 'x-user': 'ann' } })
    const { answers } = api.dehydrate()
    expect(answers.map((answer) => answer.url)).toEqual(['/a', '/b'])
    expect(JSON.stringify(answers)).not.toContain('Bearer')
  })

  it('is the parsed answer of a call that was cached, by the call as it is written', async () => {
    const { api } = setup()
    expect(api.known('/todos')).toBeUndefined()
    const data = await api('/todos', { query: { b: 1, a: 2 } })
    expect(api.known('/todos?a=2&b=1')?.data).toBe(data)
    expect(api.known('/todos', { query: { a: 2, b: 1 } })).toMatchObject({ hydrated: false, fresh: false })
    expect(api.known(new URL('http://test/todos?b=1&a=2'))?.data).toBe(data)
    // What cannot say whose the answer is does not count.
    expect(
      api.known('/todos?a=2&b=1', { timeout: 5, cache: { staleTime: 9 }, onResponse: () => {} })?.data,
    ).toBe(data)
    // What can, does: a header, a scope, another method.
    expect(api.known('/todos?a=2&b=1', { headers: { 'x-user': 'a' } })).toBeUndefined()
    expect(api.known('/todos?a=2&b=1', { cache: { scope: 'a' } })).toBeUndefined()
    expect(api.known('/todos?a=2&b=1', { method: 'HEAD' })).toBeUndefined()
    expect(api.known('/todos')).toBeUndefined()
  })

  it('never throws, and knows nothing of a `Request`', async () => {
    const api = createClient({ cache: { shared: false }, fetch: async () => Response.json(1) })
    expect(api.known('/relative')).toBeUndefined()
    await api(new Request('http://test/todos'))
    expect(api.known('http://test/todos')).toBeUndefined()
    expect(api.known(new Request('http://test/todos'))).toBeUndefined()
  })

  it('does not hold an answer that is not cached, a stream or bytes, and of a failure only a status that stays', async () => {
    const fetch: Fetch = async (request) => {
      const { pathname } = new URL(request.url)
      if (pathname === '/private') return Response.json(1, { headers: { 'cache-control': 'no-store' } })
      if (pathname === '/missing') return Response.json({ no: true }, { status: 404 })
      if (pathname === '/unsaid') {
        return Response.json({ no: true }, { status: 404, headers: { 'cache-control': 'no-store' } })
      }
      if (pathname === '/broken') return Response.json({ no: true }, { status: 500 })
      if (pathname === '/refused') return Response.json({ no: true }, { status: 401 })
      if (pathname === '/events')
        return new Response('data: 1\n\n', { headers: { 'content-type': 'text/event-stream' } })
      if (pathname === '/file') return new Response('abc', { headers: { 'content-type': 'image/png' } })
      return Response.json({ at: pathname })
    }
    const api = forRequest(fetch)
    await api('/off', { cache: false })
    await api('/private')
    // Under the rules of an answer: not of a call that is not cached or that says whose it is,
    // and not where the server says that the answer is not to be kept.
    await api('/missing', { cache: false }).catch(() => {})
    await api('/missing', { headers: { authorization: 'Bearer t' } }).catch(() => {})
    await api('/missing', { cache: { scope: 'ann' } }).catch(() => {})
    await api(new Request('http://test/missing')).catch(() => {})
    await api('/unsaid').catch(() => {})
    await api('/broken').catch(() => {})
    await api('/refused').catch(() => {})
    // A later call that is not one to hand over takes back what an earlier one left.
    await api('/missing', { ignoreResponseError: true })
    await api('/missing', { cache: false }).catch(() => {})
    expect(api.dehydrate().failures).toBeUndefined()
    await api('/missing', { ignoreResponseError: true })
    await api('/events')
    await api('/file')
    await api('/stream', { responseType: 'stream' })
    await api.post('/todos', { title: 'a' })
    await api('/kept')
    expect(api.dehydrate()).toEqual({
      v: 1,
      answers: [{ name: expect.any(String), url: '/kept', data: { at: '/kept' }, at: expect.any(Number) }],
      failures: [{ name: expect.any(String), url: '/missing', status: 404, at: expect.any(Number) }],
    })
    expect(JSON.stringify(api.dehydrate())).not.toContain('no')
    // A failure is nothing that `known()` gives.
    expect(api.known('/missing')).toBeUndefined()

    api.cache.enabled = false
    await api('/later')
    expect(api.known('/later')).toBeUndefined()
  })

  it('holds the answer of a `POST` that is cached, by its body', async () => {
    const { api } = setup()
    const first = await api.post('/search', { text: 'a' }, { cache: true, invalidates: false })
    expect(api.known('/search', { method: 'POST', body: { text: 'a' }, cache: true })?.data).toBe(first)
    expect(api.known('/search', { method: 'POST', body: { text: 'b' }, cache: true })).toBeUndefined()
  })

  it('follows `set`, `invalidate` and a write', async () => {
    const { api } = setup()
    await api('/todos')
    await api('/todos/1')
    await api('/users/1', { cache: { tags: ['people'] } })

    await api.set('/todos', { at: 'by hand', n: 0 })
    expect(api.known('/todos')?.data).toEqual({ at: 'by hand', n: 0 })

    await api.invalidate({ exact: '/todos' })
    expect(api.known('/todos')).toBeUndefined()
    expect(api.known('/todos/1')).toBeDefined()

    await api.post('/todos/1', { done: true })
    expect(api.known('/todos/1')).toBeUndefined()
    expect(api.known('/users/1', { cache: { tags: ['people'] } })).toBeDefined()

    await api.invalidate({ tags: ['people'] })
    expect(api.known('/users/1', { cache: { tags: ['people'] } })).toBeUndefined()

    await api('/a')
    await api.invalidate()
    expect(api.dehydrate().answers).toEqual([])
  })

  it('takes the newer answer of another call, and of a client made with `create()`', async () => {
    const { api } = setup()
    await api('/todos')
    await api('/todos', { cache: 'reload' })
    expect(api.known('/todos')?.data).toEqual({ at: '/todos', n: 2 })

    // The other client stores under the same key: what this one knows is old, and goes.
    const other = api.create({ timeout: 1000 })
    await other('/todos', { cache: 'reload' })
    expect(other.known('/todos')?.data).toEqual({ at: '/todos', n: 3 })
    expect(api.known('/todos')).toBeUndefined()
  })

  it('does not take an answer that a drop made old while it was on its way', async () => {
    const { api, hold } = setup()
    const open = hold()
    const call = api('/todos')
    await tick()
    await api.invalidate('/todos')
    open()
    await call
    expect(api.known('/todos')).toBeUndefined()
  })

  it('does not grow without bound', async () => {
    const { api } = setup()
    for (let i = 0; i < MAX_KNOWN + 20; i++) await api(`/rows/${i}`)
    // The one used last stays.
    expect(api.known('/rows/20')).toBeDefined()
    await api('/more')
    const { answers } = api.dehydrate()
    expect(answers).toHaveLength(MAX_KNOWN)
    expect(api.known('/rows/0')).toBeUndefined()
    expect(api.known('/rows/21')).toBeUndefined()
    expect(api.known('/rows/20')).toBeDefined()
    expect(api.known('/more')).toBeDefined()

    api.hydrate({
      v: 1,
      answers: Array.from({ length: MAX_KNOWN + 5 }, (_, i) => ({ name: `n${i}`, url: `/h/${i}`, data: i })),
    })
    expect(api.dehydrate().answers).toHaveLength(MAX_KNOWN)
  })

  it('forgets everything when more happened than the log holds while it did not look', async () => {
    const { api } = setup()
    await api('/todos')
    const other = api.create()
    for (let i = 0; i < 300; i++) await other.set(`/rows/${i}`, i)
    expect(api.known('/todos')).toBeUndefined()
  })
})

describe('on a server', () => {
  it('a read starts nothing, and shows what the client of the request knows', async () => {
    const { api, gets } = setup()
    const q = serverQuery<Row | string>(api, () => '/todos', { initial: 'none' })
    expect([q.current, q.loading, q.error]).toEqual(['none', false, undefined])
    await tick()
    expect(gets()).toBe(0)

    // What `load` of the page has awaited is there for the query, also for one that was read before.
    await api('/todos')
    expect([q.current, q.loading]).toEqual([{ at: '/todos', n: 1 }, false])
    const later = serverQuery<Row>(api, () => ({ url: '/todos' }))
    expect(later.current).toEqual({ at: '/todos', n: 1 })
    await tick()
    expect(gets()).toBe(1)
  })

  it('`load()` fetches, and gives the data to every query of the request', async () => {
    const { api, gets, server } = setup()
    const q = serverQuery<Row>(api, () => '/todos')
    expect(await q.load()).toEqual({ at: '/todos', n: 1 })
    expect([q.current, q.loading, q.error]).toEqual([{ at: '/todos', n: 1 }, false, undefined])
    expect(serverQuery<Row>(api, () => '/todos').current).toEqual({ at: '/todos', n: 1 })
    expect(api.dehydrate().answers.map((answer) => answer.data)).toEqual([{ at: '/todos', n: 1 }])

    // A source that is off gives `initial`, and a failure is in `error`.
    expect(await serverQuery(api, () => null, { initial: 'none' }).load()).toBe('none')
    server.fail = true
    const failing = serverQuery<Row>(api, () => '/users/1')
    expect(await failing.load()).toBeUndefined()
    expect(failing.error).toMatchObject({ kind: 'network' })
    expect(gets()).toBe(2)
  })

  it('`load()` asks nothing for an answer that is kept and fresh', async () => {
    const { api, gets } = setup()
    await api('/todos', { cache: { staleTime: 60_000 } })
    expect(await serverQuery<Row>(api, () => '/todos', { staleTime: 60_000 }).load()).toEqual({
      at: '/todos',
      n: 1,
    })
    expect(gets()).toBe(1)
  })

  it('an answer that is not cached is shown by the query that loaded it, and is not carried', async () => {
    const { api } = setup()
    const q = serverQuery<Row>(api, () => ({ url: '/todos', cache: false }))
    expect(await q.load()).toEqual({ at: '/todos', n: 1 })
    expect(q.current).toEqual({ at: '/todos', n: 1 })
    expect(serverQuery<Row>(api, () => ({ url: '/todos', cache: false })).current).toBeUndefined()
    expect(api.dehydrate().answers).toEqual([])
  })

  it('a client that is shared between visitors remembers nothing, and hands nothing over', async () => {
    // Not a browser and no `shared: false`: the default on a server.
    const whose = { name: 'ann' }
    const fetch: Fetch = async (request) => Response.json({ for: request.headers.get('x-user') })
    const api = createClient({
      baseURL: 'http://test',
      fetch,
      headers: () => ({ 'x-user': whose.name }),
      cache: { scope: (request) => request.headers.get('x-user') ?? undefined },
    })
    const anns = serverQuery(api, () => '/me')
    expect(await anns.load()).toEqual({ for: 'ann' })
    expect((await api.peek('/me'))?.data).toEqual({ for: 'ann' })

    // The same source, and the next visitor: the name of the call is the same, the key is not.
    whose.name = 'bob'
    expect(api.known('/me')).toBeUndefined()
    const bobs = serverQuery(api, () => '/me')
    expect(bobs.current).toBeUndefined()
    expect(() => api.dehydrate()).toThrow(/shared between visitors/)
    expect(() => api.hydrate({ v: 1, answers: [{ name: 'n', url: '/me', data: 1 }] })).toThrow(/shared/)
    expect(() => api.hydrate(undefined)).not.toThrow()
    expect(await bobs.load()).toEqual({ for: 'bob' })

    // Nor does a client made from it for a request.
    const child = api.create({ headers: { 'x-user': 'cy' } })
    await child('/me')
    expect(child.known('/me')).toBeUndefined()
    expect(() => child.dehydrate()).toThrow()
  })

  it('the clients of two requests know nothing of each other', async () => {
    const fetchFor =
      (user: string): Fetch =>
      async () =>
        Response.json({ for: user })
    const ann = forRequest(fetchFor('ann'))
    const bob = forRequest(fetchFor('bob'))
    await ann('/me')
    expect(bob.known('/me')).toBeUndefined()
    expect(serverQuery(bob, () => '/me').current).toBeUndefined()
    expect(bob.dehydrate().answers).toEqual([])
    await bob('/me')
    expect(ann.dehydrate().answers.map((answer) => answer.data)).toEqual([{ for: 'ann' }])
    expect(bob.dehydrate().answers.map((answer) => answer.data)).toEqual([{ for: 'bob' }])

    // One made with `create()` has other defaults: it has a memory of its own.
    const admin = ann.create({ headers: { 'x-role': 'admin' } })
    expect(admin.known('/me')).toBeUndefined()
    await admin('/admin')
    expect(ann.known('/admin')).toBeUndefined()
  })
})

describe('dehydrate and hydrate', () => {
  it('carries plain data that survives JSON, with a URL of the own origin as a path', async () => {
    const server = createClient({
      baseURL: 'http://internal:3000/api',
      cache: { shared: false },
      fetch: async (request) => Response.json({ at: new URL(request.url).pathname }),
    })
    await server('/todos', { query: { status: 'open' } })
    await server('https://other.example/feed')
    const data = server.dehydrate()
    expect(data.answers.map((answer) => answer.url)).toEqual([
      '/api/todos?status=open',
      'https://other.example/feed',
    ])
    expect(JSON.parse(JSON.stringify(data))).toEqual(data)

    // In the browser the same paths are under another origin.
    const fetch = vi.fn<Fetch>(async () => Response.json('asked'))
    const browser = createClient({ baseURL: 'https://site.example/api', cache: { shared: false }, fetch })
    browser.hydrate(JSON.parse(JSON.stringify(data)))
    expect(browser.known('/todos?status=open')).toEqual({
      storedAt: expect.any(Number),
      data: { at: '/api/todos' },
      key: undefined,
      tags: [],
      scope: undefined,
      hydrated: true,
      fresh: true,
      freshUntil: expect.any(Number),
      young: false,
    })
    expect(browser.known('https://other.example/feed')?.data).toEqual({ at: '/feed' })
    expect(browser.known('/feed')).toBeUndefined()
    // It can be carried on, as a server does that got it from another part of itself.
    expect(browser.dehydrate()).toEqual(data)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('ignores what is not its data', () => {
    const { api } = setup()
    api.hydrate(null)
    api.hydrate({ v: 2, answers: [{ name: 'n', url: '/a', data: 1 }] } as never)
    api.hydrate({} as never)
    expect(api.dehydrate()).toEqual({ v: 1, answers: [] })
  })

  it('tells who asked that client with `onHydrate`, and is no event of `subscribe`', () => {
    const { api } = setup()
    const events: ClientEvent[] = []
    api.subscribe((event) => events.push(event))
    const heard = vi.fn()
    const elsewhere = vi.fn()
    const off = api.onHydrate(heard)
    api.create().onHydrate(elsewhere)
    api.hydrate({ v: 1, answers: [{ name: 'n', url: '/a', data: 1 }] })
    api.hydrate({ v: 1, answers: [] })
    expect(heard).toHaveBeenCalledTimes(1)
    off()
    api.hydrate({ v: 1, answers: [{ name: 'n', url: '/a', data: 2 }] })
    expect(heard).toHaveBeenCalledTimes(1)
    expect(elsewhere).not.toHaveBeenCalled()
    expect(events).toEqual([])
  })

  it('an answer of the server goes with a drop, and with a newer answer of its URL', async () => {
    const server = setup()
    await server.api('/todos')
    await server.api('/users/1')
    const { api } = setup()
    api.hydrate(server.api.dehydrate())
    await api('/todos')
    expect(api.known('/todos')).toMatchObject({ data: { at: '/todos', n: 1 }, hydrated: false, fresh: false })
    expect(api.known('/users/1')).toMatchObject({ hydrated: true })
    // Its tags are not known, so any drop may be of it.
    await api.invalidate('/elsewhere')
    expect(api.known('/users/1')).toBeUndefined()

    // What was fetched before the drop is not taken again: only a page from after it.
    api.hydrate(server.api.dehydrate())
    expect(api.known('/users/1')).toBeUndefined()
    await new Promise((resolve) => setTimeout(resolve, 3))
    await server.api('/todos', { cache: 'reload' })
    await server.api('/users/1', { cache: 'reload' })
    api.hydrate(server.api.dehydrate())
    await api.create().set('/users/1', 'new')
    expect(api.known('/users/1')).toBeUndefined()
    expect(api.known('/todos')).toMatchObject({ hydrated: true })
  })

  it('counts as fresh for a moment only: after that the query asks', async () => {
    const server = setup()
    await server.api('/todos')
    const { api, gets } = setup()
    api.hydrate(server.api.dehydrate())
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + HYDRATED_FRESH + 1)
    const view = plain().mount<Row>(api, () => '/todos')
    expect(view.seen[0]).toEqual({ current: { at: '/todos', n: 1 }, loading: true, error: undefined })
    await idle(view)
    expect(gets()).toBe(1)
    view.unmount()
  })

  it('a fresh answer of the server is asked for again by `refetch`, and when its reader comes back', async () => {
    const server = setup()
    await server.api('/todos')
    const { api, gets } = setup()
    api.hydrate(server.api.dehydrate())
    const entry = plain()
    const view = entry.mount<Row>(api, () => '/todos')
    await tick()
    expect(gets()).toBe(0)
    view.unmount()

    const again = entry.mount<Row>(api, () => '/todos')
    await tick()
    // Another query, and the answer is still a moment old: nothing is asked.
    expect(gets()).toBe(0)
    await again.query.refetch()
    expect(gets()).toBe(1)
    expect(again.last.current).toEqual({ at: '/todos', n: 1 })
    again.unmount()
  })

  it('an answer of the server is dropped when the call turns out to be kept for another user', async () => {
    const { api, gets } = setup({ cache: { shared: false, vary: ['x-user'] } })
    const whose = { name: 'ann' }
    const source = () => ({ url: '/me', headers: () => ({ 'x-user': whose.name }) })
    const entry = plain()
    const first = entry.mount<Row>(api, source)
    await idle(first)
    first.unmount()

    // The header is a function, so the call is written the same: it is shown, until the key is known.
    whose.name = 'bob'
    const second = entry.mount<Row>(api, source)
    expect(second.seen[0]!.current).toEqual({ at: '/me', n: 1 })
    await idle(second)
    expect(second.seen.at(1)?.current).toBeUndefined()
    expect(second.last.current).toEqual({ at: '/me', n: 2 })
    expect(gets()).toBe(2)
    second.unmount()
  })
})

describe('sameData', () => {
  it('compares plain objects and arrays by what is in them', () => {
    expect(sameData({ a: [1, { b: null }], c: 'x' }, { c: 'x', a: [1, { b: null }] })).toBe(true)
    expect(sameData({ a: 1 }, { a: 1, b: undefined })).toBe(false)
    expect(sameData([1, 2], [1, 2, 3])).toBe(false)
    expect(sameData([1], { 0: 1 })).toBe(false)
    expect(sameData(Number.NaN, Number.NaN)).toBe(true)
    expect(sameData(new Date(0), new Date(0))).toBe(true)
    expect(sameData(new Date(0), new Date(1))).toBe(false)
    expect(sameData(new Date(Number.NaN), new Date(Number.NaN))).toBe(true)
    expect(sameData(new Date(0), {})).toBe(false)
    expect(sameData(undefined, null)).toBe(false)
  })
})

describe('after the audit', () => {
  it('forgets an answer when neither its entry nor that of a change can be seen', async () => {
    let collected = false
    vi.stubGlobal(
      'WeakRef',
      class {
        #value: object
        constructor(value: object) {
          this.#value = value
        }
        deref() {
          return collected ? undefined : this.#value
        }
      },
    )
    const api = forRequest(async () => Response.json(1))
    await api('/todos')
    // Stored again below the client, which therefore does not take the new answer.
    await api.fetch('/todos', { cache: 'reload' })
    collected = true
    expect(api.known('/todos')).toBeUndefined()
    vi.unstubAllGlobals()
  })

  it('knows nothing for a call that does not read the cache', async () => {
    const api = forRequest(async () => Response.json(1))
    await api('/todos')
    expect(api.known('/todos', { cache: false })).toBeUndefined()
    expect(api.known('/todos', { cache: 'no-store' })).toBeUndefined()
    expect(api.known('/todos', { cache: { mode: 'no-store' } })).toBeUndefined()
    expect(api.known('/todos')?.data).toBe(1)
  })

  it('skips what is not an answer of a server', () => {
    const api = forRequest(async () => Response.json(1))
    const heard = vi.fn()
    api.onHydrate(heard)
    const broken = [null, 1, { name: 1, url: '/a', data: 1 }, { name: 'n', data: 1 }]
    api.hydrate({ v: 1, answers: broken as never })
    expect(heard).not.toHaveBeenCalled()
    api.hydrate({ v: 1, answers: [...broken, { name: 'ok', url: '/a', data: 2 }] as never })
    expect(api.dehydrate().answers.map((answer) => answer.data)).toEqual([2])
  })
})
