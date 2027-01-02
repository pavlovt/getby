/** What the ports of three apps to getby found: each test was seen to fail before its fix. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type ClientEvent, type ClientOptions, createClient, memoryStore, type Store } from '../src/index.js'
import { createHookQuery, type Query } from '../src/reactive.js'

/** Lets everything that is on its way, and waits for no time, end. */
const settle = () => new Promise((done) => setTimeout(done, 5))

function site(
  options: ClientOptions = {},
  answer?: (request: Request, n: number) => Response | Promise<Response>,
) {
  const asked: string[] = []
  const api = createClient({
    baseURL: 'http://test',
    cache: { staleTime: 60_000, shared: false },
    fetch: async (request: Request) => {
      asked.push(`${request.method} ${new URL(request.url).pathname}`)
      return answer ? answer(request, asked.length) : Response.json({ n: asked.length })
    },
    ...options,
  })
  return { api, asked }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('a drop right after an `api.set` that is not awaited (G-2)', () => {
  /** A store that takes its time to write. */
  const slow = (wait: () => Promise<unknown>): Store => {
    const store = memoryStore()
    return {
      ...store,
      set: async (...given) => {
        await wait()
        return store.set(...given)
      },
    }
  }

  it('drops what was written, after it was heard of', async () => {
    const { api, asked } = site({
      cache: { staleTime: 60_000, shared: false, store: slow(settle) },
    })
    const heard: ClientEvent['type'][] = []
    api.subscribe((event) => heard.push(event.type))
    const written = api.set('/a', 'mine')
    await api.invalidate('/a')
    expect(await written).toBe(true)
    expect(heard).toEqual(['set', 'invalidate'])
    expect(await api('/a')).toEqual({ n: 1 })
    expect(asked).toEqual(['GET /a'])
  })

  it('leaves what was written beside it, and what is written later', async () => {
    const { api, asked } = site()
    const before = api.set('/b', 'b')
    const dropped = api.invalidate('/a')
    const after = api.set('/a', 'a')
    await Promise.all([before, dropped, after])
    expect([await api('/a'), await api('/b'), asked]).toEqual(['a', 'b', []])
  })

  it('waits a second for it, and then the write is not kept', async () => {
    vi.useFakeTimers()
    let open = () => {}
    const { api } = site({
      cache: {
        staleTime: 60_000,
        shared: false,
        store: slow(
          () =>
            new Promise<void>((done) => {
              open = done
            }),
        ),
      },
    })
    const written = api.set('/a', 'of who signed out')
    let dropped = false
    const drop = api.invalidate().then(() => {
      dropped = true
    })
    await vi.advanceTimersByTimeAsync(900)
    expect(dropped).toBe(false)
    await vi.advanceTimersByTimeAsync(200)
    await drop
    open()
    expect(await written).toBe(false)
    expect(await api.peek('/a')).toBeUndefined()
  })
})

describe('what a write has written by its `update` (U-14, U-15, C-7)', () => {
  const todos = () =>
    site({}, (request, n) =>
      request.method === 'GET' ? Response.json([{ n }]) : Response.json({ id: 9 }, { status: 201 }),
    )

  it('is not dropped by the write, and the rest is', async () => {
    const { api, asked } = todos()
    await api('/todos')
    await api('/todos?done=1')
    const made = await api.post(
      '/todos',
      { title: 'x' },
      {
        update: async (todo: { id: number }) => {
          await api.set('/todos', [todo])
        },
      },
    )
    expect(made).toEqual({ id: 9 })
    expect(await api('/todos')).toEqual([{ id: 9 }])
    expect(asked).toEqual(['GET /todos', 'GET /todos', 'POST /todos'])
    expect(api.known('/todos')?.data).toEqual([{ id: 9 }])
    expect(await api('/todos?done=1')).toEqual([{ n: 4 }])
  })

  it('may be written without being awaited', async () => {
    const { api } = todos()
    await api('/todos')
    await api.post('/todos', {}, { update: (todo) => void api.set('/todos', [todo]) })
    expect(await api('/todos')).toEqual([{ id: 9 }])
  })

  it('is dropped by the event of the write, which names what it made old later', async () => {
    const { api, asked } = todos()
    await api('/todos')
    await api.post('/todos', {}, { update: (todo) => api.set('/todos', [todo]) })
    await api.invalidate('/todos')
    await api('/todos')
    expect(asked).toHaveLength(3)
  })

  it('is dropped too when the function throws, and the write has its answer', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { api } = todos()
    await api('/todos')
    const made = await api.post(
      '/todos',
      {},
      {
        update: async () => {
          await api.set('/todos', ['half'])
          throw new Error('no')
        },
      },
    )
    expect(made).toEqual({ id: 9 })
    expect(said).toHaveBeenCalledOnce()
    expect(await api('/todos')).toEqual([{ n: 3 }])
    said.mockRestore()
  })

  it('does not run for a failure or a read', async () => {
    const update = vi.fn()
    const { api } = site(
      {},
      (request) => new Response('{}', { status: request.method === 'GET' ? 200 : 500 }),
    )
    await expect(api.post('/todos', {}, { update })).rejects.toThrow()
    await api.post('/todos', {}, { update, ignoreResponseError: true })
    await api('/todos', { update })
    expect(update).not.toHaveBeenCalled()
  })

  it('runs with `invalidates: false` too, and nothing is dropped', async () => {
    const { api, asked } = todos()
    await api('/todos')
    await api.post('/todos', {}, { invalidates: false, update: (todo) => api.set('/todos/9', todo) })
    await api('/todos')
    expect(await api('/todos/9')).toEqual({ id: 9 })
    expect(asked).toHaveLength(2)
  })

  it('leaves nothing of two writes whose functions ran at once', async () => {
    const { api } = todos()
    await Promise.all([api('/a'), api('/b')])
    const both = (path: string) =>
      api.post(
        path,
        {},
        {
          update: async (made) => {
            await settle()
            await api.set(path, made)
            await settle()
          },
        },
      )
    await Promise.all([both('/a'), both('/b')])
    expect(await api('/a')).toEqual([{ n: 5 }])
    expect(await api('/b')).toEqual([{ n: 6 }])
  })

  it('drops what the write made old when its answer cannot be read', async () => {
    const { api } = site({}, (request, n) =>
      request.method === 'GET'
        ? Response.json({ n })
        : new Response('{', { headers: { 'content-type': 'application/json' } }),
    )
    await api('/todos')
    await expect(api.post('/todos', {}, { update: () => {} })).rejects.toThrow()
    expect(await api('/todos')).toEqual({ n: 3 })
  })
})

describe("an empty body with `responseType: 'json'` (C-19)", () => {
  const empty = (status: number) => () =>
    new Response([204, 205].includes(status) ? null : '', {
      status,
      headers: { 'content-type': 'application/json' },
    })
  const json = { responseType: 'json' } as const

  it('is a failure of a `GET` that says it', async () => {
    const { api } = site(json, empty(200))
    await expect(api('/a')).rejects.toMatchObject({
      name: 'GetbyError',
      kind: 'parse',
      status: 200,
      data: '',
    })
    await expect(api.get('/a', { responseType: 'json' })).rejects.toMatchObject({ kind: 'parse' })
  })

  it('is `undefined` for a write, a 204, a 205, a HEAD, a status that is a failure, and without the option', async () => {
    const { api } = site(json, empty(200))
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']) {
      expect(await api('/a', { method })).toBeUndefined()
    }
    expect(await site(json, empty(204)).api('/a')).toBeUndefined()
    expect(await site(json, empty(205)).api('/a')).toBeUndefined()
    expect(await site(json, empty(500)).api('/a', { ignoreResponseError: true })).toBeUndefined()
    expect(await site({}, empty(200)).api('/a')).toBeUndefined()
  })

  it('leaves `onError` and an answer that came before as with any other failure', async () => {
    let cut = false
    const onError = vi.fn()
    const { api } = site({ ...json, onError }, () => (cut ? empty(200)() : Response.json([1])))
    expect(await api('/a')).toEqual([1])
    cut = true
    await expect(api('/a', { cache: 'reload' })).rejects.toMatchObject({ kind: 'parse' })
    expect(onError).toHaveBeenCalledOnce()
  })
})

describe('`retry` of a `POST` that reads (D-26)', () => {
  const busy = (_: Request, n: number) => (n < 3 ? new Response(null, { status: 503 }) : Response.json({ n }))
  const retry = { attempts: 2, delay: 0 }

  it('sends one that asks for the cache again, as a `GET`', async () => {
    const { api, asked } = site({ retry }, busy)
    expect(await api.post('/search', { text: 'x' }, { cache: true })).toEqual({ n: 3 })
    expect(asked).toHaveLength(3)
  })

  it('never does so for a write, nor where `methods` says which', async () => {
    const write = site({ retry }, busy)
    await expect(write.api.post('/todos', {})).rejects.toMatchObject({ status: 503 })
    await expect(write.api.post('/todos', {}, { cache: 'no-store' })).rejects.toMatchObject({ status: 503 })
    expect(write.asked).toHaveLength(2)
    const named = site({ retry: { ...retry, methods: ['GET'] } }, busy)
    await expect(named.api.post('/search', {}, { cache: true })).rejects.toMatchObject({ status: 503 })
    expect(named.asked).toHaveLength(1)
  })
})

describe('a test in plain Node that says it is a browser (C-6)', () => {
  const mark = Symbol.for('re-runes.browser')
  const scope = globalThis as { [mark]?: boolean }

  afterEach(() => {
    delete scope[mark]
    vi.unstubAllEnvs()
  })

  /** What `testAsBrowser()` of `@re-runes/core/testing` sets. */
  const client = () => {
    const fetch = vi.fn(async () => Response.json({ secret: 1 }))
    const api = createClient({ baseURL: 'http://test', fetch, headers: { authorization: 'me' } })
    return { api, fetch }
  }

  it('has clients that are one visitor’s, and nothing on the console', async () => {
    const said = vi.spyOn(console, 'warn')
    scope[mark] = true
    const { api } = client()
    await api('/me')
    expect(api.known('/me')?.data).toEqual({ secret: 1 })
    vi.stubEnv('VITEST', '')
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubGlobal('window', {})
    vi.stubGlobal('document', {})
    client()
    vi.unstubAllGlobals()
    expect(said).not.toHaveBeenCalled()
  })

  it('is a server again without the mark, and always in production', async () => {
    const plain = client()
    await plain.api('/me')
    expect(plain.api.known('/me')).toBeUndefined()
    scope[mark] = true
    vi.stubEnv('NODE_ENV', 'production')
    const live = client()
    await live.api('/me')
    expect(live.api.known('/me')).toBeUndefined()
  })
})

describe('what the review of the fixes found', () => {
  const gate = () => {
    let open!: () => void
    const until = new Promise<void>((resolve) => {
      open = resolve
    })
    return { until, open }
  }

  it('an `update` brings nothing back that was dropped while it ran', async () => {
    const { api } = site()
    await api.post(
      '/todos',
      {},
      {
        update: async () => {
          await api.set('/todos', 'of who left')
          await api.invalidate()
        },
      },
    )
    expect(await api.peek('/todos')).toBeUndefined()
  })

  it('nor what an answer of the server or a newer write has replaced', async () => {
    const { api } = site()
    const { until, open } = gate()
    const first = api.post(
      '/todos',
      {},
      {
        update: async () => {
          await api.set('/todos', 'by hand')
          await until
        },
      },
    )
    await settle()
    await api.post('/todos', {})
    await api('/todos')
    open()
    await first
    expect((await api.peek('/todos'))?.data).not.toBe('by hand')
  })

  it('leaves nothing where another `update` began while it ran', async () => {
    const { api } = site()
    const { until, open } = gate()
    const first = api.post(
      '/todos',
      {},
      {
        update: async () => {
          await api.set('/todos', ['first'])
          await until
        },
      },
    )
    await settle()
    await api.post('/todos', {}, { update: () => api.set('/todos', ['first', 'second']) })
    open()
    await first
    expect(await api.peek('/todos')).toBeUndefined()
  })

  it('keeps what was written by hand while the store dropped', async () => {
    const store = memoryStore()
    const slow: Store = {
      ...store,
      deleteTags: async (...given) => {
        await store.deleteTags(...given)
        await settle()
        await settle()
      },
    }
    const { api } = site({ cache: { staleTime: 60_000, shared: false, store: slow } })
    const write = api.post('/todos', {}, { update: () => api.set('/todos', 'older') })
    await settle()
    await settle()
    await api.set('/todos', 'newer')
    await write
    expect((await api.peek('/todos'))?.data).toBe('newer')
  })

  it('a write by hand that never ends is waited for once', async () => {
    const store = memoryStore()
    let calls = 0
    const hung: Store = {
      ...store,
      set: (...given) => (calls++ ? store.set(...given) : new Promise<void>(() => {})),
    }
    const { api } = site({ cache: { staleTime: 60_000, shared: false, store: hung } })
    void api.set('/a', 'by hand')
    await api.invalidate('/a')
    const from = Date.now()
    await api.invalidate('/b')
    await api.post('/other', {})
    expect(Date.now() - from).toBeLessThan(500)
  })

  it('an answer that cannot be parsed is asked for again', async () => {
    const { api, asked } = site({ responseType: 'json' }, (_, n) =>
      n === 1 ? new Response('') : Response.json([n]),
    )
    await expect(api('/a')).rejects.toMatchObject({ kind: 'parse' })
    expect(await api('/a')).toEqual([2])
    expect(await api('/a')).toEqual([2])
    expect(asked).toHaveLength(2)
  })

  it('leaves the newer answer where an older one could not be parsed', async () => {
    const { api } = site({}, () => new Response('{', { headers: { 'content-type': 'application/json' } }))
    const parseJson = async () => {
      await api.set('/a', 'mine')
      throw new Error('cut off')
    }
    await expect(api('/a', { parseJson: parseJson as never })).rejects.toThrow()
    expect((await api.peek('/a'))?.data).toBe('mine')
  })

  it('`update` does not run for a `POST` that reads', async () => {
    const { api } = site()
    const update = vi.fn()
    await api.post('/search', {}, { cache: true, update })
    expect(update).not.toHaveBeenCalled()
  })

  it('`clear()` leaves the reason why a source is not asked for', async () => {
    const { api } = site()
    const source = () => ({ url: '/a', method: 'POST', body: new Blob(['x']) })
    const made = createHookQuery(api, source(), {})
    const stop = made.subscribe(() => {})
    for (let i = 0; i < 6; i++) made.go(source(), {})
    await settle()
    expect((made.query as Query).error).toBeInstanceOf(TypeError)
    made.query.clear()
    made.go(source(), {})
    expect((made.query as Query).error).toBeInstanceOf(TypeError)
    stop()
  })

  it('a `set()` that is under way at `clear()` is not shown', async () => {
    const { api } = site({}, () => new Promise<Response>(() => {}))
    const made = createHookQuery<string>(api, '/a', {})
    const stop = made.subscribe(() => {})
    made.go('/a', {})
    const writing = made.query.set('of who left')
    const dropping = api.invalidate()
    made.query.clear()
    await Promise.all([writing, dropping])
    await settle()
    expect((made.query as Query).current).toBeUndefined()
    stop()
  })

  it('a load from before a `DELETE` ends with an old answer', async () => {
    const { until, open } = gate()
    const { api } = site({}, async (request, n) => {
      if (request.method === 'GET' && n === 2) await until
      return Response.json({ n })
    })
    const made = createHookQuery(api, '/todos/1', {})
    const stop = made.subscribe(() => {})
    made.go('/todos/1', {})
    await settle()
    const again = made.query.refetch()
    await settle()
    await api.delete('/todos/1')
    open()
    await again
    expect((made.query as Query).stale).toBe(true)
    stop()
  })
})

describe('`finish`: the keep time counts from the last reader (U-33)', () => {
  const cache = { staleTime: 0, gcTime: 60_000 }

  /** A page that is left after `shown`, and opened again after `away`. What does it show at once? */
  async function back(shown: number, away: number, finish: boolean) {
    vi.useFakeTimers()
    const { api } = site({ cache: { shared: false } })
    const options = { ...cache, finish }
    const open = () => {
      const made = createHookQuery(api, '/a', options)
      const first = made.snapshot('/a', options, false).current
      const stop = made.subscribe(() => {})
      made.go('/a', options)
      return { first, stop }
    }
    const page = open()
    await vi.advanceTimersByTimeAsync(shown)
    page.stop()
    await vi.advanceTimersByTimeAsync(away)
    const again = open()
    again.stop()
    return again.first
  }

  it('shows what was there, also after a page that was open for long', async () => {
    expect(await back(50_000, 50_000, false)).toBeUndefined()
    expect(await back(50_000, 50_000, true)).toEqual({ n: 1 })
    expect(await back(600_000, 50_000, true)).toEqual({ n: 1 })
  })

  it('lets it go after the `gcTime` all the same, and after a drop at once', async () => {
    expect(await back(50_000, 61_000, true)).toBeUndefined()
    vi.useFakeTimers()
    const { api } = site({ cache: { shared: false } })
    const options = { ...cache, finish: true }
    const made = createHookQuery(api, '/a', options)
    const stop = made.subscribe(() => {})
    made.go('/a', options)
    await vi.advanceTimersByTimeAsync(10)
    stop()
    await api.invalidate()
    expect(createHookQuery(api, '/a', options).snapshot('/a', options, false).current).toBeUndefined()
  })

  it('what is shown stays when much else is remembered', async () => {
    const { api } = site()
    await api('/shown')
    const end = api.hold('/shown')
    const other = api.hold('/shown')
    for (let i = 0; i < 510; i++) await api(`/a/${i}`)
    expect(api.known('/shown')?.data).toEqual({ n: 1 })
    expect(api.known('/a/0')).toBeUndefined()
    end()
    for (let i = 0; i < 510; i++) await api(`/b/${i}`)
    other()
    for (let i = 0; i < 510; i++) await api(`/c/${i}`)
    expect(api.known('/shown')).toBeUndefined()
    // A call that has no name, as a `Request`.
    api.hold(new Request('http://test/a'))()
  })
})

describe('the URL of a call (U-1, U-3)', () => {
  const commas = (query: Record<string, unknown>) =>
    Object.entries(query)
      .map(([name, value]) => `${name}=${[value].flat().join(',')}`)
      .join('&')

  it('is written by `writeQuery`, and the key is made of it', async () => {
    const asked: string[] = []
    const { api } = site({
      writeQuery: commas,
      fetch: async (request: Request) =>
        Response.json({ n: asked.push(request.url.replace('http://test', 'GET ')) }),
    })
    const query = { a: [1, 2], b: undefined, c: null, d: 'x' }
    await api('/a', { query })
    await api('/a?z=1', { query })
    await api('/a?a=1,2&d=x')
    await api('/a', { query: { b: undefined } })
    await api('/a', {
      query: { q: 'x y' },
      writeQuery: (one) => new URLSearchParams(one as Record<string, string>),
    })
    await api('/a', { query, writeQuery: () => '' })
    expect(asked).toEqual(['GET /a?a=1,2&d=x', 'GET /a?z=1&a=1,2&d=x', 'GET /a', 'GET /a?q=x+y'])
    expect(api.known('/a', { query })?.data).toEqual({ n: 1 })
    expect((await api.where('/a', { query })).url).toBe('http://test/a?a=1,2&d=x')
  })

  it('has the `baseURL` of the call in its key and in its tags', async () => {
    const urls: string[] = []
    const { api } = site({
      fetch: async (request: Request) => {
        urls.push(request.url)
        return Response.json(urls.length)
      },
    })
    const other = { baseURL: 'http://other/v2' }
    expect([await api('/a'), await api('/a', other), await api('/a', other), await api('/a')]).toEqual([
      1, 2, 2, 1,
    ])
    expect(urls).toEqual(['http://test/a', 'http://other/v2/a'])
    expect([api.known('/a')?.data, api.known('/a', other)?.data]).toEqual([1, 2])
    await api.invalidate('/a')
    expect([await api.peek('/a'), (await api.peek('/a', other))?.data]).toEqual([undefined, 2])
    await api.invalidate('http://other/v2/a')
    expect(await api.peek('/a', other)).toBeUndefined()
  })

  it('gives `writeQuery` nothing that `query` leaves out', async () => {
    const asked: string[] = []
    const { api } = site({
      writeQuery: commas,
      fetch: async (request: Request) =>
        Response.json(asked.push(request.url.replace('http://test', 'GET '))),
    })
    await api('/a', { query: { role: [], none: [null], tag: ['a', undefined] } })
    await api('/a', { query: { role: [] } })
    expect(asked).toEqual(['GET /a?tag=a', 'GET /a'])
  })

  it('does not show what another host gave for the same path', async () => {
    const make = () =>
      createClient({
        baseURL: 'https://a.test',
        cache: { shared: false, staleTime: 60_000 },
        fetch: async (request: Request) => Response.json(new URL(request.url).host),
      })
    const api = make()
    const other = { baseURL: 'https://b.test' }
    await api('/me', other)
    const page = make()
    page.hydrate(api.dehydrate())
    expect([api.known('/me')?.data, page.known('/me')?.data]).toEqual([undefined, undefined])
    expect([api.known('/me', other)?.data, page.known('/me', other)?.data]).toEqual(['b.test', 'b.test'])
  })
})
