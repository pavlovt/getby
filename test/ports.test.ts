/** What the ports of three apps to getby found: each test was seen to fail before its fix. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type ClientEvent, type ClientOptions, createClient, memoryStore, type Store } from '../src/index.js'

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
