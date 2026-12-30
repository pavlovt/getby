import { afterEach, describe, expect, it, vi } from 'vitest'
import { identityOf } from '../src/identity.js'
import { createClient, type ToriokiError } from '../src/index.js'
import { type CreateSubscriber, createQuery } from '../src/reactive.js'
import { memoryStore } from '../src/store.js'

// What the audit of 0.28.0 found in the core. Each of these failed before its fix.

const json = (data: unknown, headers: Record<string, string> = {}, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } })

const later = (ms = 10) => new Promise((done) => setTimeout(done, ms))

/** One reader of a query, as a framework has it: the first read starts the subscription. */
function reader() {
  let stop: (() => void) | undefined
  let started = false
  let update = () => {}
  const createSubscriber: CreateSubscriber = (start) => () => {
    if (started) return
    started = true
    stop = start(() => update())
  }
  return {
    createSubscriber,
    onUpdate: (run: () => void) => {
      update = run
    },
    leave: () => {
      stop?.()
      started = false
    },
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('a scope that is a function, and what is remembered', () => {
  const made = (scope: (request: Request) => string) => {
    const state = { user: 'A' }
    const fetch = vi.fn(async () => json({ who: state.user }))
    const api = createClient({
      baseURL: 'http://test',
      fetch,
      cache: { shared: false, staleTime: 60_000, scope },
    })
    return { state, fetch, api }
  }

  it('the client shows nothing of the visitor before', async () => {
    let user = 'A'
    const fetch = vi.fn(async () => json({ who: user }))
    const api = createClient({
      baseURL: 'http://test',
      fetch,
      cache: { shared: false, staleTime: 60_000, scope: () => user },
    })
    await api('/me')
    expect(api.known('/me')?.data).toEqual({ who: 'A' })
    user = 'B'
    expect(api.known('/me')).toBeUndefined()
    expect(await api('/me')).toEqual({ who: 'B' })
    expect(api.known('/me')?.data).toEqual({ who: 'B' })
    // And the first is kept under its own key still.
    user = 'A'
    expect(await api('/me')).toEqual({ who: 'A' })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('a new query shows nothing of the visitor before, at any read', async () => {
    let user = 'A'
    const api = createClient({
      baseURL: 'http://test',
      fetch: async () => json({ who: user }),
      cache: { shared: false, staleTime: 60_000, scope: () => user },
    })
    await api('/me')
    user = 'B'
    const world = reader()
    const query = createQuery(world.createSubscriber)(api, () => '/me')
    const seen: unknown[] = [query.current]
    world.onUpdate(() => seen.push(query.current))
    await later()
    seen.push(query.current)
    expect(seen).not.toContainEqual({ who: 'A' })
    expect(seen.at(-1)).toEqual({ who: 'B' })
    world.leave()
  })

  it('a query does not show what it remembers itself of the visitor before', async () => {
    let user = 'A'
    let path = '/me'
    const api = createClient({
      baseURL: 'http://test',
      fetch: async (request) => json({ who: user, at: new URL(request.url).pathname }),
      cache: { shared: false, staleTime: 60_000, scope: () => user },
    })
    const world = reader()
    const query = createQuery(world.createSubscriber)(api, () => path)
    const seen: unknown[] = []
    world.onUpdate(() => seen.push(query.current))
    seen.push(query.current)
    await later()
    expect(query.current).toEqual({ who: 'A', at: '/me' })
    path = '/other'
    seen.push(query.current)
    await later()
    user = 'B'
    // What the client knows goes with the visitor: the query has the answer by itself still.
    api.forget('/me')
    path = '/me'
    seen.length = 0
    seen.push(query.current)
    await later()
    seen.push(query.current)
    expect(seen).not.toContainEqual({ who: 'A', at: '/me' })
    expect(seen.at(-1)).toEqual({ who: 'B', at: '/me' })
    world.leave()
  })

  it('a scope that takes the request cannot be asked at once: nothing is remembered', async () => {
    const { api, fetch, state } = made((request) => request.headers.get('x-user') ?? state.user)
    await api('/me')
    expect(api.known('/me')).toBeUndefined()
    // The store keeps it all the same.
    await api('/me')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('a scope that is given later, or throws, is not known either', async () => {
    const quiet = vi.fn()
    process.on('unhandledRejection', quiet)
    const slow = made((async () => 'A') as never)
    await slow.api('/me')
    expect(slow.api.known('/me')).toBeUndefined()
    let fail = false
    const thrown = made((() => {
      if (fail) throw new Error('no session')
      return 'A'
    }) as never)
    await thrown.api('/me')
    expect(thrown.api.known('/me')?.data).toEqual({ who: 'A' })
    fail = true
    expect(thrown.api.known('/me')).toBeUndefined()
    await later()
    process.off('unhandledRejection', quiet)
    expect(quiet).not.toHaveBeenCalled()
  })

  it('a scope that is text is as before', async () => {
    const api = createClient({
      baseURL: 'http://test',
      fetch: async () => json({ n: 1 }),
      cache: { shared: false, staleTime: 60_000, scope: 'A' },
    })
    await api('/me')
    expect(api.known('/me')?.data).toEqual({ n: 1 })
    expect(api.known('/me')?.scope).toBe('A')
  })
})

describe('an answer that was dropped while a request ran', () => {
  const slow = () => {
    let fail = false
    let release = () => {}
    const fetch = vi.fn(async () => {
      if (!fail) return json({ v: 'old' })
      await new Promise<void>((done) => {
        release = done
      })
      throw new TypeError('down')
    })
    const api = createClient({ baseURL: 'http://test', fetch, cache: { shared: false, staleIfError: true } })
    return {
      api,
      failing: () => {
        fail = true
      },
      release: () => release(),
    }
  }

  it('is not given back by `staleIfError`', async () => {
    const { api, failing, release } = slow()
    await api('/a')
    failing()
    const pending = api.raw('/a').then(
      (answer) => answer.data,
      (error: ToriokiError) => error.kind,
    )
    await later(5)
    await api.invalidate()
    release()
    expect(await pending).toBe('network')
  })

  it('what was written by hand in that time is given', async () => {
    const { api, failing, release } = slow()
    await api('/a')
    failing()
    const pending = api.raw<{ v: string }>('/a')
    await later(5)
    await api.set('/a', { v: 'by hand' })
    release()
    const answer = await pending
    expect(answer.data).toEqual({ v: 'by hand' })
    expect(answer.stale).toBe(true)
  })

  it('with no drop, the old answer is given as before', async () => {
    const { api, failing, release } = slow()
    await api('/a')
    failing()
    const pending = api.raw('/a')
    await later(5)
    release()
    expect((await pending).data).toEqual({ v: 'old' })
  })
})

describe('a `key` that gives nothing', () => {
  it.each([undefined, null, ''])('%j: the call is not cached', async (nothing) => {
    let n = 0
    const fetch = vi.fn(async () => json({ n: ++n }))
    const api = createClient({
      baseURL: 'http://test',
      fetch,
      cache: { shared: false, staleTime: 60_000, key: (() => nothing) as never },
    })
    expect(await api('/a')).toEqual({ n: 1 })
    expect(await api('/completely/other')).toEqual({ n: 2 })
    expect(await api.keyOf('/a')).toBeUndefined()
  })
})

describe('`Vary: *`', () => {
  it('is not kept', async () => {
    let n = 0
    const fetch = vi.fn(async () => json({ n: ++n }, { vary: 'Accept, *' }))
    const api = createClient({ baseURL: 'http://test', fetch, cache: { shared: false, staleTime: 60_000 } })
    expect(await api('/a')).toEqual({ n: 1 })
    expect(await api('/a')).toEqual({ n: 2 })
  })

  it('on a `304` removes what is kept', async () => {
    let asked = 0
    const fetch = vi.fn(async (request: Request) => {
      asked++
      if (request.headers.has('if-none-match')) {
        return new Response(null, { status: 304, headers: { etag: '"1"', vary: '*' } })
      }
      return json({ n: asked }, { etag: '"1"' })
    })
    const api = createClient({ baseURL: 'http://test', fetch, cache: { shared: false } })
    await api('/a')
    expect(await api('/a')).toEqual({ n: 1 })
    expect(await api.peek('/a')).toBeUndefined()
  })

  it('a `Vary` of names is kept as before', async () => {
    const fetch = vi.fn(async () => json({ n: 1 }, { vary: 'Accept-Encoding, Origin' }))
    const api = createClient({ baseURL: 'http://test', fetch, cache: { shared: false, staleTime: 60_000 } })
    await api('/a')
    await api('/a')
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

describe('a `retry` that is no number of retries', () => {
  it('is a mistake of the caller, thrown as it is', async () => {
    const heard = vi.fn()
    const fetch = vi.fn(async () => json({}))
    const api = createClient({ baseURL: 'http://test', fetch, cache: false, onError: heard })
    await expect(api('/a', { retry: -1 })).rejects.toThrow(TypeError)
    await expect(api('/a', { retry: { attempts: 1.5 } })).rejects.toThrow(/`retry` is 1.5/)
    await expect(api('/a', { retry: {} as never })).rejects.toThrow(TypeError)
    expect(fetch).not.toHaveBeenCalled()
    expect(heard).not.toHaveBeenCalled()
  })
})

describe('a store that fails on a read', () => {
  it('is told to `onError`, once for a request', async () => {
    const store = memoryStore()
    const down = new Error('store down')
    const failing = { ...store, get: vi.fn(async () => Promise.reject(down)) }
    const heard = vi.fn()
    const api = createClient({
      baseURL: 'http://test',
      fetch: async () => json({ n: 1 }),
      cache: { shared: false, store: failing },
      onError: ({ error }) => heard(error),
    })
    expect(await api('/a')).toEqual({ n: 1 })
    expect(heard).toHaveBeenCalledTimes(1)
    expect(heard).toHaveBeenCalledWith(down)
    expect(await api.peek('/a')).toBeUndefined()
    expect(heard).toHaveBeenCalledTimes(2)
  })
})

describe("`cache: 'only-if-cached'`", () => {
  it('never asks: with nothing kept the answer is a 504', async () => {
    const fetch = vi.fn(async () => json({ n: 1 }))
    const api = createClient({ baseURL: 'http://test', fetch, cache: { shared: false } })
    const answer = await api.fetch('/a', { cache: 'only-if-cached' })
    expect(answer.status).toBe(504)
    await expect(api('/a', { cache: 'only-if-cached' })).rejects.toMatchObject({ kind: 'http', status: 504 })
    await expect(api('/a', { cache: { mode: 'only-if-cached', staleTime: 5 } })).rejects.toMatchObject({
      status: 504,
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('gives what is kept, however old', async () => {
    const fetch = vi.fn(async () => json({ n: 1 }))
    const api = createClient({ baseURL: 'http://test', fetch, cache: { shared: false } })
    await api('/a')
    const answer = await api.raw('/a', { cache: 'only-if-cached' })
    expect(answer.data).toEqual({ n: 1 })
    expect(answer.cached).toBe(true)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('asks nothing for a call that is not cached, and drops nothing', async () => {
    const fetch = vi.fn(async () => json({ n: 1 }))
    const api = createClient({ baseURL: 'http://test', fetch, cache: { shared: false, staleTime: 60_000 } })
    await api('/todos')
    const answer = await api.fetch('/todos', { method: 'POST', body: { a: 1 }, cache: 'only-if-cached' })
    expect(answer.status).toBe(504)
    api.cache.enabled = false
    expect((await api.fetch('/todos', { cache: 'only-if-cached' })).status).toBe(504)
    api.cache.enabled = true
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(await api.peek('/todos')).toBeDefined()
  })
})

describe('the values of `query`', () => {
  it('a date is its ISO text and an object is JSON, as in a form', async () => {
    const urls: string[] = []
    const api = createClient({
      baseURL: 'http://test',
      cache: false,
      fetch: async (request) => {
        urls.push(request.url)
        return json({})
      },
    })
    await api('/a', { query: { since: new Date(0), filter: { done: true }, ids: [1, 2], none: null } })
    const sent = new URL(urls[0]!).searchParams
    expect(sent.get('since')).toBe('1970-01-01T00:00:00.000Z')
    expect(sent.get('filter')).toBe('{"done":true}')
    expect(sent.getAll('ids')).toEqual(['1', '2'])
    expect(sent.has('none')).toBe(false)
  })
})

describe('a body that is neither JSON nor one of `fetch`', () => {
  const sending = () => {
    const sent: { type: string | null; text: string }[] = []
    const api = createClient({
      baseURL: 'http://test',
      cache: false,
      fetch: async (request) => {
        sent.push({ type: request.headers.get('content-type'), text: await request.text() })
        return json({})
      },
    })
    return { api, sent }
  }

  it('throws, and nothing is sent', async () => {
    class Todo {
      title = 'x'
    }
    const { api, sent } = sending()
    await expect(api.post('/a', new Todo())).rejects.toThrow(/an instance of Todo/)
    await expect(api.post('/a', new Map([['a', 1]]))).rejects.toThrow(TypeError)
    await expect(api.post('/a', new Set([1]))).rejects.toThrow(TypeError)
    expect(sent).toEqual([])
  })

  it('what `fetch` takes passes, and so does an object with `toJSON`', async () => {
    class Money {
      toJSON() {
        return { amount: 1 }
      }
    }
    const { api, sent } = sending()
    await api.post('/a', new Money())
    await api.post('/a', new Uint8Array([104, 105]))
    await api.post('/a', new Uint8Array([104, 105]).buffer)
    await api.post('/a', new Blob(['hi'], { type: 'text/x-test' }))
    await api.post('/a', new URLSearchParams({ a: '1' }))
    const form = new FormData()
    form.set('a', '1')
    await api.post('/a', form)
    expect(sent.slice(0, 5)).toEqual([
      { type: 'application/json', text: '{"amount":1}' },
      { type: null, text: 'hi' },
      { type: null, text: 'hi' },
      { type: 'text/x-test', text: 'hi' },
      { type: 'application/x-www-form-urlencoded;charset=UTF-8', text: 'a=1' },
    ])
    expect(sent[5]!.type).toMatch(/^multipart\/form-data/)
  })
})

describe('`application/ndjson`', () => {
  it('is a stream as `application/x-ndjson` is, and is not kept', async () => {
    const fetch = vi.fn(
      async () => new Response('{"a":1}\n', { headers: { 'content-type': 'application/ndjson' } }),
    )
    const api = createClient({ baseURL: 'http://test', fetch, cache: { shared: false, staleTime: 60_000 } })
    const body = await api('/lines')
    expect(body).toBeInstanceOf(ReadableStream)
    await (body as ReadableStream).cancel()
    await api('/lines').then((again) => (again as ReadableStream).cancel())
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})

describe('the identity of a `URL` and of `URLSearchParams`', () => {
  it('two lists that differ are not one', () => {
    const one = [new URL('http://a/?x,url:http://b/')]
    const two = [new URL('http://a/?x'), new URL('http://b/')]
    expect(identityOf(one)).not.toBe(identityOf(two))
    const three = [new URLSearchParams('a=1,search:b=2')]
    const four = [new URLSearchParams('a=1'), new URLSearchParams('b=2')]
    expect(identityOf(three)).not.toBe(identityOf(four))
  })
})
