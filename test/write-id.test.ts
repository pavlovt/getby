import { afterEach, describe, expect, it, vi } from 'vitest'
import { uncovered } from '../src/cache.js'
import { type ClientEvent, type ClientOptions, createClient, memoryStore, type Store } from '../src/index.js'
import { createQuery } from '../src/reactive.js'
import { idle, type Row } from './contract.js'
import { plain } from './support/plain.js'

const HEADER = 'x-torioki-write'
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

/**
 * A client as a browser has it, which names its writes. A `GET` answers with its path and a number
 * that grows. A write answers when `server.answer` lets it, with `server.status`.
 */
function setup(options: ClientOptions = {}) {
  const requests: Request[] = []
  const server = {
    status: 204,
    hold: undefined as Promise<void> | undefined,
    failGets: false,
    holdGets: undefined as Promise<void> | undefined,
  }
  let n = 0
  const api = createClient({
    baseURL: 'http://test/api',
    writeId: true,
    cache: { shared: false, staleTime: 60_000 },
    fetch: async (request, init) => {
      requests.push(request)
      const number = ++n
      if (request.method === 'GET') {
        await server.holdGets
        if (server.failGets) throw new TypeError('offline')
        const url = new URL(request.url)
        return Response.json({ at: url.pathname + url.search, n: number })
      }
      if (server.hold) {
        // As the network does, it ends when the caller gives up or the time runs out.
        await new Promise<void>((resolve, reject) => {
          // The time limit of a call comes in `init`.
          const signal = init?.signal ?? request.signal
          signal.addEventListener('abort', () => reject(signal.reason))
          void server.hold!.then(resolve)
        })
      }
      return new Response(null, { status: server.status })
    },
    ...options,
  })
  const gets = (path?: string) =>
    requests.filter((one) => one.method === 'GET' && (!path || new URL(one.url).pathname === path)).length
  const writes = () => requests.filter((one) => one.method !== 'GET')
  /** The id of the last write, as the server reads it. */
  const id = () => writes().at(-1)!.headers.get(HEADER)!
  /** Writes wait until the function it gives is called. */
  const hold = () => {
    let open = () => {}
    server.hold = new Promise((resolve) => {
      open = () => {
        server.hold = undefined
        resolve()
      }
    })
    return open
  }
  return { api, requests, gets, writes, id, server, hold }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('the id of a write', () => {
  it('is in the header of each write to the origin of the client, another for each', async () => {
    const { api, writes } = setup()
    await api.post('/todos', { title: 'a' })
    await api.patch('/todos/1', { done: true })
    await api.delete('/todos/1')
    const ids = writes().map((one) => one.headers.get(HEADER))
    expect(ids.every((one) => /^[0-9a-f]{24}$/.test(one ?? ''))).toBe(true)
    expect(new Set(ids).size).toBe(3)
  })

  it('is not sent with a read, a `POST` that reads, a write that drops nothing or one to another origin', async () => {
    const { api, requests } = setup()
    await api('/todos')
    await api.post('/search', { q: 'a' }, { cache: true })
    await api.post('/log', { at: 1 }, { invalidates: false })
    await api.post('https://other.test/todos', { title: 'a' })
    await api.post('/todos', { title: 'a' }, { writeId: false })
    expect(requests.map((one) => one.headers.get(HEADER))).toEqual([null, null, null, null, null])
  })

  it('is not sent by a client that was not asked to', async () => {
    const { api, requests } = setup({ writeId: undefined })
    await api.post('/todos', { title: 'a' })
    expect(requests[0]!.headers.get(HEADER)).toBeNull()
  })

  it('goes in the header that `writeId` names, and to the origin of the page without a `baseURL`', async () => {
    vi.stubGlobal('location', { origin: 'http://page.test', href: 'http://page.test/list' })
    const { api, requests } = setup({ baseURL: undefined, writeId: 'x-write' })
    await api.post('/api/todos', { title: 'a' })
    await api.post('http://test/api/todos', { title: 'a' })
    expect(requests[0]!.headers.get('x-write')).toMatch(/^[0-9a-f]{24}$/)
    expect(requests[0]!.headers.get(HEADER)).toBeNull()
    expect(requests[1]!.headers.get('x-write')).toBeNull()
  })

  it('is sent to no origin where the client has none of its own', async () => {
    const { api, requests } = setup({ baseURL: undefined })
    await api.post('http://test/api/todos', { title: 'a' })
    expect(requests[0]!.headers.get(HEADER)).toBeNull()
  })

  it('is the same when the write is sent again, after a failure or a sign-in', async () => {
    let attempts = 0
    const seen: (string | null)[] = []
    const { api } = setup({
      retry: { attempts: 1, delay: 0, methods: ['POST'] },
      onUnauthorized: () => {},
      fetch: async (request) => {
        seen.push(request.headers.get(HEADER))
        attempts++
        if (attempts === 1) throw new TypeError('offline')
        return new Response(null, { status: attempts === 2 ? 401 : 204 })
      },
    })
    await api.post('/todos', { title: 'a' })
    expect(seen).toHaveLength(3)
    expect(new Set(seen).size).toBe(1)
    expect(seen[0]).toMatch(/^[0-9a-f]{24}$/)
  })

  it('is made without `crypto` too', async () => {
    vi.stubGlobal('crypto', {})
    const { api, id } = setup()
    await api.post('/todos', { title: 'a' })
    expect(id()).toMatch(/^[0-9a-f]{24}$/)
  })
})

describe('an event of a write of the client itself', () => {
  it('asks for nothing again: one own write is one load', async () => {
    const { api, gets, id } = setup()
    const view = plain().mount<Row>(api, () => '/todos')
    await idle(view)
    expect(gets()).toBe(1)

    await api.post('/todos', { title: 'a' })
    await vi.waitFor(() => expect(view.last.current).toEqual({ at: '/api/todos', n: 3 }))
    // The event of the server for it, as `followChanges` hears it.
    await api.invalidate('/todos', { writeId: id() })
    await tick()
    await idle(view)
    expect(gets()).toBe(2)
    expect(view.last.current).toEqual({ at: '/api/todos', n: 3 })
    // And the answer that the write's own drop brought is still kept.
    expect((await api.peek<Row>('/todos'))?.data.n).toBe(3)
    view.unmount()
  })

  it('without the id of the event, or without `writeId` of the client, loads twice as before', async () => {
    for (const options of [{}, { writeId: false }] as ClientOptions[]) {
      const { api, gets, id } = setup(options)
      const view = plain().mount<Row>(api, () => '/todos')
      await idle(view)
      await api.post('/todos', { title: 'a' })
      await vi.waitFor(() => expect(gets()).toBe(2))
      await api.invalidate('/todos', options.writeId === false ? { writeId: id() ?? 'none' } : {})
      await vi.waitFor(() => expect(gets()).toBe(3))
      await idle(view)
      view.unmount()
    }
  })

  it('that comes before the answer of the write drops, and the write then leaves that out', async () => {
    const { api, gets, id, hold, writes } = setup()
    const view = plain().mount<Row>(api, () => '/todos')
    await idle(view)
    const open = hold()
    const written = api.post('/todos', { title: 'a' })
    await vi.waitFor(() => expect(writes()).toHaveLength(1))

    await api.invalidate('/todos', { writeId: id() })
    await vi.waitFor(() => expect(view.last.current).toEqual({ at: '/api/todos', n: 3 }))
    open()
    await written
    await tick()
    await idle(view)
    expect(gets()).toBe(2)
    view.unmount()
  })

  it.each(['before', 'after'])(
    'that comes first keeps what it has asked for, answered %s the write, also where that drops more',
    async (answered) => {
      // The write names all of `/projects`, and its event one project of them.
      const { api, gets, id, hold, writes, server } = setup({ invalidates: ['/projects', '/tasks'] })
      const entry = plain()
      const list = entry.mount<Row>(api, () => '/projects')
      const board = entry.mount<Row>(api, () => '/projects/7')
      for (const view of [list, board]) await idle(view)

      const open = hold()
      const written = api.patch('/tasks/1', { done: true })
      await vi.waitFor(() => expect(writes()).toHaveLength(1))
      let release = () => {}
      if (answered === 'after') {
        server.holdGets = new Promise((resolve) => {
          release = resolve
        })
      }
      await api.invalidate(['/projects/7', '/tasks'], { writeId: id() })
      await vi.waitFor(() => expect(gets()).toBe(3))
      if (answered === 'before') await idle(board)

      open()
      await written
      await vi.waitFor(() => expect(gets('/api/projects')).toBe(2))
      release()
      await tick()
      for (const view of [list, board]) await idle(view)
      expect(gets('/api/projects/7')).toBe(2)
      // It was asked for after the server had made the change: it is still kept.
      expect(await api.peek<Row>('/projects/7')).toBeDefined()
      for (const view of [list, board]) view.unmount()
    },
  )

  it('that comes second and names more keeps what the write has had asked for again', async () => {
    const { api, gets, id } = setup()
    const entry = plain()
    const list = entry.mount<Row>(api, () => '/todos')
    const one = entry.mount<Row>(api, () => '/todos/1')
    for (const view of [list, one]) await idle(view)

    await api.patch('/todos/1', { done: true })
    await vi.waitFor(() => expect(gets()).toBe(4))
    for (const view of [list, one]) await idle(view)
    // Its event speaks of everything below the list, which the write named alone.
    await api.invalidate('/todos', { writeId: id() })
    await tick()
    expect(gets()).toBe(4)
    expect(await api.peek<Row>('/todos')).toBeDefined()
    expect(await api.peek<Row>('/todos/1')).toBeDefined()
    for (const view of [list, one]) view.unmount()
  })

  it('drops what the write did not: each query loads once', async () => {
    const { api, gets, id } = setup()
    const entry = plain()
    const list = entry.mount<Row>(api, () => '/todos')
    const one = entry.mount<Row>(api, () => '/todos/1')
    const board = entry.mount<Row>(api, () => '/projects/7')
    const user = entry.mount<Row>(api, () => '/me')
    for (const view of [list, one, board, user]) await idle(view)
    expect(gets()).toBe(4)

    // The write drops the todo and the list. Its event speaks of the project too.
    await api.patch('/todos/1', { done: true })
    await vi.waitFor(() => expect(gets()).toBe(6))
    await api.invalidate(['/todos', '/projects'], { writeId: id() })
    await vi.waitFor(() => expect(gets()).toBe(7))
    await tick()
    for (const view of [list, one, board, user]) await idle(view)
    expect([gets('/api/todos'), gets('/api/todos/1'), gets('/api/projects/7'), gets('/api/me')]).toEqual([
      2, 2, 2, 1,
    ])
    for (const view of [list, one, board, user]) view.unmount()
  })

  it('drops all that the write did not, also in the other order', async () => {
    const { api, gets, id, hold, writes } = setup()
    const entry = plain()
    const list = entry.mount<Row>(api, () => '/todos')
    const one = entry.mount<Row>(api, () => '/todos/1')
    const board = entry.mount<Row>(api, () => '/projects/7')
    for (const view of [list, one, board]) await idle(view)
    const open = hold()
    // The write drops the todo and the list, and its event only the project and the list.
    const written = api.patch('/todos/1', { done: true })
    await vi.waitFor(() => expect(writes()).toHaveLength(1))
    await api.invalidate([{ exact: '/todos' }, '/projects'], { writeId: id() })
    await vi.waitFor(() => expect(gets()).toBe(5))
    open()
    await written
    await vi.waitFor(() => expect(gets()).toBe(6))
    await tick()
    for (const view of [list, one, board]) await idle(view)
    expect([gets('/api/todos'), gets('/api/todos/1'), gets('/api/projects/7')]).toEqual([2, 2, 2])
    for (const view of [list, one, board]) view.unmount()
  })

  it('tells who listens what was left out', async () => {
    const { api, id } = setup()
    const events: ClientEvent[] = []
    api.subscribe((event) => events.push(event))
    await api.patch('/todos/1', { done: true })
    await api.invalidate(['/todos/1', '/projects'], { writeId: id() })
    expect(events).toEqual([
      {
        type: 'invalidate',
        tags: ['torioki:under:http://test/api/todos/1', 'torioki:exact:http://test/api/todos'],
      },
      {
        type: 'invalidate',
        tags: ['torioki:under:http://test/api/todos/1', 'torioki:under:http://test/api/projects'],
        except: ['torioki:under:http://test/api/todos/1', 'torioki:exact:http://test/api/todos'],
      },
    ])
  })
})

describe('nothing stays old', () => {
  /** How many loads an event with the id of the last write brings to a list that is shown. */
  async function loadsAfter(
    act: (made: ReturnType<typeof setup>) => Promise<string | null>,
    options: ClientOptions = {},
  ) {
    const made = setup(options)
    const view = plain().mount<Row>(made.api, () => '/todos')
    await idle(view)
    const write = await act(made)
    await tick()
    await idle(view)
    const before = made.gets()
    await made.api.invalidate('/todos', { writeId: write })
    await tick()
    await idle(view)
    view.unmount()
    return made.gets() - before
  }

  it('an id that is not of this client drops all: another tab, another visitor', async () => {
    expect(await loadsAfter(async () => 'of-another-tab')).toBe(1)
    expect(
      await loadsAfter(async ({ api }) => {
        await api.post('/todos', { title: 'a' })
        return 'of-another-tab'
      }),
    ).toBe(1)
  })

  it('a second event with the id of a write drops all', async () => {
    expect(
      await loadsAfter(async ({ api, id }) => {
        await api.post('/todos', { title: 'a' })
        await api.invalidate('/todos', { writeId: id() })
        return id()
      }),
    ).toBe(1)
  })

  it('the event of a write that failed drops all, before the failure and after it', async () => {
    const failed = async ({ api, server, id }: ReturnType<typeof setup>) => {
      server.status = 500
      await api.post('/todos', { title: 'a' }).catch(() => {})
      return id()
    }
    expect(await loadsAfter(failed)).toBe(1)

    const { api, gets, id, hold, server, writes } = setup()
    const view = plain().mount<Row>(api, () => '/todos')
    await idle(view)
    const open = hold()
    server.status = 500
    const written = api.post('/todos', { title: 'a' }).catch(() => {})
    await vi.waitFor(() => expect(writes()).toHaveLength(1))
    await api.invalidate('/todos', { writeId: id() })
    await vi.waitFor(() => expect(gets()).toBe(2))
    open()
    await written
    // A second event of it, as after a second try that the server took: it drops all too.
    await api.invalidate('/todos', { writeId: id() })
    await vi.waitFor(() => expect(gets()).toBe(3))
    view.unmount()
  })

  it('the event of a write that ran out of time or was given up drops all', async () => {
    expect(
      await loadsAfter(async ({ api, id, hold, writes }) => {
        hold()
        const failure = await api.post('/todos', { title: 'a' }, { timeout: 5 }).catch((error) => error)
        expect(failure).toMatchObject({ kind: 'timeout' })
        expect(writes()).toHaveLength(1)
        return id()
      }),
    ).toBe(1)

    expect(
      await loadsAfter(async ({ api, id, hold, writes }) => {
        hold()
        const stop = new AbortController()
        const written = api.post('/todos', { title: 'a' }, { signal: stop.signal }).catch(() => {})
        await vi.waitFor(() => expect(writes()).toHaveLength(1))
        stop.abort()
        await written
        return id()
      }),
    ).toBe(1)
  })

  it('two events before the answer of a write: the write drops all of its own', async () => {
    const { api, gets, id, hold, writes } = setup()
    const view = plain().mount<Row>(api, () => '/todos')
    await idle(view)
    const open = hold()
    const written = api.post('/todos', { title: 'a' })
    await vi.waitFor(() => expect(writes()).toHaveLength(1))
    await api.invalidate('/todos', { writeId: id() })
    await vi.waitFor(() => expect(gets()).toBe(2))
    await api.invalidate('/todos', { writeId: id() })
    await vi.waitFor(() => expect(gets()).toBe(3))
    open()
    await written
    await vi.waitFor(() => expect(gets()).toBe(4))
    view.unmount()
  })

  it('a write that drops nothing itself leaves its event whole', async () => {
    expect(
      await loadsAfter(async ({ api }) => {
        await api.post('/todos', { title: 'a' }, { invalidates: [] })
        return null
      }),
    ).toBe(1)
    // With an empty list it has an id, and nothing that it dropped.
    expect(
      await loadsAfter(async ({ api, id }) => {
        await api.post('/todos', { title: 'a' }, { invalidates: [] })
        return id()
      }),
    ).toBe(1)
  })

  it('an event that comes long after its write drops all', async () => {
    expect(
      await loadsAfter(async ({ api, id }) => {
        await api.post('/todos', { title: 'a' })
        const now = Date.now()
        vi.spyOn(Date, 'now').mockReturnValue(now + 60_001)
        return id()
      }),
    ).toBe(1)
  })

  it('remembers a hundred writes: the event of an older one drops all', async () => {
    expect(
      await loadsAfter(async ({ api, id }) => {
        await api.post('/todos', { title: 'first' })
        const first = id()
        for (let index = 0; index < 100; index++) await api.post('/other', { index })
        return first
      }),
    ).toBe(1)
    expect(
      await loadsAfter(async ({ api, id }) => {
        await api.post('/todos', { title: 'first' })
        const first = id()
        for (let index = 0; index < 99; index++) await api.post('/other', { index })
        return first
      }),
    ).toBe(0)
  })

  it('a write of a library through `api.fetch` is left out as any other', async () => {
    expect(
      await loadsAfter(async ({ api, id }) => {
        const answer = await api.fetch(new Request('http://test/api/todos', { method: 'POST', body: '{}' }))
        expect(answer.status).toBe(204)
        return id()
      }),
    ).toBe(0)
  })

  it('an event that is left out is dropped after all when the drop of its write fails', async () => {
    const inner = memoryStore()
    let fail: (() => void) | undefined
    const store: Store = {
      ...inner,
      get: (key) => inner.get(key),
      set: (key, value, ttl, tags) => inner.set(key, value, ttl, tags),
      delete: (key) => inner.delete(key),
      claim: inner.claim ? (key, ttl, tags) => inner.claim!(key, ttl, tags) : undefined,
      deleteTags(tags) {
        if (!tags.includes('torioki:exact:http://test/api')) return inner.deleteTags(tags)
        // The drop of the write: it stays open, and then fails.
        return new Promise((_, reject) => {
          fail = () => reject(new Error('the store is down'))
        })
      },
    } as Store
    const failures: unknown[] = []
    const { api, gets, id } = setup({
      cache: { shared: false, staleTime: 60_000, store },
      onError: ({ error }) => void failures.push(error),
    })
    const view = plain().mount<Row>(api, () => '/todos')
    await idle(view)
    const written = api.post('/todos', { title: 'a' })
    await vi.waitFor(() => expect(fail).toBeDefined())
    // The event comes while the drop of the write runs: it is left out, for now.
    const heard = api.invalidate('/todos', { writeId: id() })
    await tick()
    expect(gets()).toBe(1)
    fail!()
    await written
    await heard
    await vi.waitFor(() => expect(gets()).toBe(2))
    expect(failures).toHaveLength(1)

    // Without an event in between, the id is forgotten: its event drops all.
    fail = undefined
    const again = api.post('/todos', { title: 'b' })
    await vi.waitFor(() => expect(fail).toBeDefined())
    fail!()
    await again
    await api.invalidate('/todos', { writeId: id() })
    await vi.waitFor(() => expect(gets()).toBe(3))
    view.unmount()
  })
})

describe('found by the review', () => {
  it('a `202` is no word that the change can be read: its event drops all', async () => {
    const { api, gets, id, server } = setup()
    const view = plain().mount<Row>(api, () => '/todos')
    await idle(view)
    server.status = 202
    await api.post('/todos', { title: 'a' })
    await vi.waitFor(() => expect(gets()).toBe(2))
    await idle(view)
    await api.invalidate('/todos', { writeId: id() })
    await vi.waitFor(() => expect(gets()).toBe(3))
    await idle(view)
    view.unmount()
  })

  it('a query whose load after the first drop failed loads at the second', async () => {
    const { api, gets, id, server } = setup()
    const view = plain().mount<Row>(api, () => '/todos')
    await idle(view)
    server.failGets = true
    await api.post('/todos', { title: 'a' })
    await vi.waitFor(() => expect(view.last.error).toBeDefined())
    await idle(view)
    server.failGets = false
    const before = gets()
    await api.invalidate('/todos', { writeId: id() })
    await vi.waitFor(() => expect(gets()).toBe(before + 1))
    await idle(view)
    expect(view.last).toMatchObject({ error: undefined, current: { at: '/api/todos' } })
    view.unmount()
  })

  it('a load that still runs at the second drop and then fails is made again', async () => {
    const { api, gets, id, server } = setup()
    const view = plain().mount<Row>(api, () => '/todos')
    await idle(view)
    let lose = () => {}
    server.holdGets = new Promise((_, reject) => {
      lose = () => reject(new TypeError('offline'))
    })
    await api.post('/todos', { title: 'a' })
    await vi.waitFor(() => expect(gets()).toBe(2))
    // The event comes while the load after the write runs: it is left out, for now.
    await api.invalidate('/todos', { writeId: id() })
    await tick()
    expect(gets()).toBe(2)
    // That load fails. The network is back for the one the event asked for.
    const lost = lose
    server.holdGets = undefined
    lost()
    await vi.waitFor(() => expect(gets()).toBe(3))
    await idle(view)
    expect(view.last).toMatchObject({ error: undefined, current: { n: 4 } })
    view.unmount()
  })

  it('a load that is made again after it failed reads the source first', async () => {
    const { api, gets, id, server } = setup()
    const page = { on: true }
    // Read once, and not again, whatever the query says: the state has changed and no render has come.
    let stop: (() => void) | undefined
    const query = createQuery((start) => () => {
      stop ??= start(() => {})
    })
    const q = query<Row>(api, () => (page.on ? '/todos' : null))
    q.current
    await q.load()
    let lose = () => {}
    server.holdGets = new Promise((_, reject) => {
      lose = () => reject(new TypeError('offline'))
    })
    await api.post('/todos', { title: 'a' })
    await vi.waitFor(() => expect(gets()).toBe(2))
    await api.invalidate('/todos', { writeId: id() })
    page.on = false
    server.holdGets = undefined
    lose()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(gets()).toBe(2)
    stop?.()
  })

  it('with a store that takes time, a write does not end before its paths are dropped', async () => {
    const inner = memoryStore()
    const store = {
      ...inner,
      get: (key: string) => inner.get(key),
      set: (...given: Parameters<Store['set']>) => inner.set(...given),
      delete: (key: string) => inner.delete(key),
      claim: (...given: Parameters<NonNullable<Store['claim']>>) => inner.claim!(...given),
      deleteTags: async (tags: readonly string[]) => {
        await new Promise((resolve) => setTimeout(resolve, 20))
        await inner.deleteTags(tags)
      },
    } as unknown as Store
    const { api, id, hold, writes } = setup({ cache: { shared: false, staleTime: 60_000, store } })
    await api('/todos')
    expect(await api.peek('/todos')).toBeDefined()
    const open = hold()
    const written = api.post('/todos', { title: 'a' })
    await vi.waitFor(() => expect(writes()).toHaveLength(1))
    // The event comes first, and its drop still runs when the write is answered.
    // It speaks of all, so the write has nothing left to drop itself.
    const heard = api.invalidate('/', { writeId: id() })
    open()
    await written
    expect(await api.peek('/todos')).toBeUndefined()
    await heard

    // And the other way round: the event does not end before the drop of the write has.
    await api('/todos')
    const again = api.post('/todos', { title: 'b' })
    await vi.waitFor(() => expect(writes()).toHaveLength(2), { interval: 1 })
    await tick()
    await api.invalidate('/todos', { writeId: id() })
    expect(await api.peek('/todos')).toBeUndefined()
    await again
  })
})

describe('what a drop has dropped already', () => {
  const tags = (...places: string[]) => places.map((place) => `app:${place}`)

  it('is a name of the other drop, or a place at or below one that it dropped with all below', () => {
    const dropped = tags('under:http://h/todos', 'exact:http://h/users', 'tag:mine')
    expect(
      uncovered(
        'app',
        tags(
          'under:http://h/todos',
          'under:http://h/todos/1',
          'exact:http://h/todos/1',
          'exact:http://h/todos',
          'under:http://h/todosX',
          'under:http://h',
          'exact:http://h/users',
          'under:http://h/users',
          'tag:mine',
          'tag:other',
        ),
        dropped,
      ),
    ).toEqual(tags('under:http://h/todosX', 'under:http://h', 'under:http://h/users', 'tag:other'))
  })

  it('is everything after a drop of everything, and never everything otherwise', () => {
    expect(uncovered('app', tags('under:http://h/a', 'tag:x'), ['app'])).toEqual([])
    expect(uncovered('app', ['app'], tags('under:http://h'))).toEqual(['app'])
  })
})
