import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { type ClientOptions, createClient, ToriokiError } from '../src/index.js'
import type { Fetch } from '../src/network.js'
import {
  type CreateSubscriber,
  createQuery,
  type NewValue,
  type Query,
  type QueryOptions,
  type QuerySource,
} from '../src/reactive.js'

interface Row {
  at: string
  n: number
}

/**
 * A `createSubscriber` and readers for it, as a framework has them: a reader runs again after
 * every update, the first reader starts the subscription and the last one stops it. As Svelte
 * does, it refuses an update while a value is being read.
 */
function world() {
  interface Reader {
    again(): void
    leave: (() => void)[]
  }
  let reading: Reader | undefined

  const createSubscriber: CreateSubscriber = (start) => {
    const readers = new Set<Reader>()
    let stop: (() => void) | undefined
    const update = () => {
      if (reading) throw new Error('an update while a value is read')
      for (const reader of [...readers]) reader.again()
    }
    return () => {
      const reader = reading
      if (!reader || readers.has(reader)) return
      readers.add(reader)
      if (readers.size === 1) stop = start(update)
      reader.leave.push(() => {
        readers.delete(reader)
        if (readers.size > 0) return
        stop?.()
        stop = undefined
      })
    }
  }

  /** Reads all of a query where reads are followed. `run` is what a change of state does. */
  function watch<T, C>(q: Query<T, C>) {
    const seen: { current: C; loading: boolean; error: unknown }[] = []
    let gone = false
    const run = () => {
      const before = reading
      reading = reader
      try {
        seen.push({ current: q.current, loading: q.loading, error: q.error })
      } finally {
        reading = before
      }
    }
    const reader: Reader = { again: () => void (gone || run()), leave: [] }
    run()
    return {
      seen,
      run,
      get last() {
        return seen.at(-1)!
      },
      /** Waits until no request runs or is about to. */
      async idle() {
        await vi.waitFor(() => expect(seen.at(-1)!.loading).toBe(false), { interval: 1 })
        return seen.at(-1)!
      },
      stop() {
        gone = true
        for (const leave of reader.leave.splice(0)) leave()
      },
    }
  }

  return { query: createQuery(createSubscriber), watch }
}

/** A client whose `GET`s answer with their path and a number that grows. */
function setup(options: ClientOptions = {}) {
  const requests: Request[] = []
  const server = { fail: false, gate: undefined as Promise<void> | undefined }
  let n = 0
  const fetch: Fetch = async (request) => {
    requests.push(request)
    const number = ++n
    const { fail, gate } = server
    if (gate) {
      await new Promise<void>((resolve, reject) => {
        request.signal.addEventListener('abort', () => reject(request.signal.reason))
        void gate.then(resolve)
      })
    }
    request.signal.throwIfAborted()
    if (fail) throw new TypeError('offline')
    if (request.method !== 'GET') return new Response(null, { status: 204 })
    const url = new URL(request.url)
    return Response.json({ at: url.pathname + url.search, n: number })
  }
  /** Requests wait until the function it gives is called. */
  const hold = () => {
    let open = () => {}
    server.gate = new Promise((resolve) => {
      open = () => {
        server.gate = undefined
        resolve()
      }
    })
    return open
  }
  const api = createClient({ baseURL: 'http://test', fetch, ...options })
  const gets = () => requests.filter((request) => request.method === 'GET').length
  return { api, requests, gets, server, hold, ...world() }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('a page that deletes what it shows', () => {
  it('cannot do it with a source that turns to nothing: `keepPrevious` shows nothing then', async () => {
    const api = createClient({
      baseURL: 'http://test',
      fetch: async () => Response.json('the task'),
      cache: { shared: false },
    })
    let on = true
    const task = createQuery(() => () => {})(api, () => on && '/tasks/7', { keepPrevious: true })
    expect(await task.load()).toBe('the task')
    on = false
    expect(task.current).toBeUndefined()
  })
})

describe('lazy', () => {
  it('fetches nothing until it is read where reads are followed', async () => {
    const { api, query, watch, gets } = setup()
    const q = query<Row>(api, () => '/todos')
    expect([q.current, q.loading, q.error]).toEqual([undefined, false, undefined])
    await tick()
    expect(gets()).toBe(0)

    const view = watch(q)
    expect(view.last).toEqual({ current: undefined, loading: true, error: undefined })
    expect(await view.idle()).toEqual({ current: { at: '/todos', n: 1 }, loading: false, error: undefined })
    expect(gets()).toBe(1)
    // A read elsewhere gives what is known.
    expect(q.current).toEqual({ at: '/todos', n: 1 })
  })

  it('starts nothing on the server, where nothing is followed', async () => {
    const { api, gets } = setup()
    const query = createQuery(() => () => {})
    const q = query(api, () => '/todos', { initial: 'none' })
    expect([q.current, q.loading, q.error]).toEqual(['none', false, undefined])
    await tick()
    expect(gets()).toBe(0)
    expect(q.current).toBe('none')
  })

  it('takes the options of a call with the URL', async () => {
    const { api, query, watch, requests } = setup()
    const q = query<Row>(api, () => ({ url: '/todos', query: { page: 2 }, headers: { 'x-a': '1' } }))
    expect((await watch(q).idle()).current?.at).toBe('/todos?page=2')
    expect(requests[0]!.headers.get('x-a')).toBe('1')
  })
})

describe('a change of source', () => {
  it('shows the new answer, and the old one at once when it comes back', async () => {
    const { api, query, watch, gets } = setup()
    let id = 1
    const q = query<Row>(api, () => `/users/${id}`)
    const view = watch(q)
    await view.idle()

    id = 2
    view.run()
    expect(view.last).toEqual({ current: undefined, loading: true, error: undefined })
    expect((await view.idle()).current).toEqual({ at: '/users/2', n: 2 })

    id = 1
    view.run()
    expect(view.last).toEqual({ current: { at: '/users/1', n: 1 }, loading: true, error: undefined })
    expect((await view.idle()).current).toEqual({ at: '/users/1', n: 3 })
    expect(gets()).toBe(3)
  })

  it('aborts the request that runs, and takes only the newest answer', async () => {
    const { api, query, watch, requests, hold } = setup()
    let id = 1
    const q = query<Row>(api, () => `/users/${id}`)
    const open = hold()
    const view = watch(q)
    await vi.waitFor(() => expect(requests).toHaveLength(1))

    id = 2
    view.run()
    expect(requests[0]!.signal.aborted).toBe(true)
    await vi.waitFor(() => expect(requests).toHaveLength(2))
    open()
    expect((await view.idle()).current).toEqual({ at: '/users/2', n: 2 })
    expect(view.seen.every((seen) => seen.current?.at !== '/users/1' && seen.error === undefined)).toBe(true)
  })

  it('is the same source when it gives an equal value with new objects and functions', async () => {
    const { api, query, watch, gets } = setup()
    const q = query<Row>(api, () => ({ url: '/todos', query: { b: 1, a: [2] }, onResponse: () => {} }))
    const view = watch(q)
    await view.idle()
    view.run()
    view.run()
    await tick()
    expect(view.last.loading).toBe(false)
    expect(gets()).toBe(1)
  })

  it('with `keepPrevious` shows the answer before while the new one loads', async () => {
    const { api, query, watch } = setup()
    let page = 1
    const q = query<Row>(api, () => ({ url: '/todos', query: { page } }), { keepPrevious: true })
    const view = watch(q)
    await view.idle()

    page = 2
    view.run()
    expect(view.last).toEqual({ current: { at: '/todos?page=1', n: 1 }, loading: true, error: undefined })
    expect((await view.idle()).current).toEqual({ at: '/todos?page=2', n: 2 })
  })

  it('remembers `max` answers', async () => {
    const { api, query, watch } = setup()
    let id = 1
    const q = query<Row>(api, () => `/users/${id}`, { max: 1 })
    const view = watch(q)
    await view.idle()
    id = 2
    view.run()
    await view.idle()
    id = 1
    view.run()
    expect(view.last.current).toBeUndefined()
    await view.idle()
    id = 2
    view.run()
    expect(view.last.current).toBeUndefined()
  })
})

describe('`initial`', () => {
  it('is what `current` is until there is an answer, and for another source', async () => {
    const { api, query, watch } = setup()
    let id = 1
    const none: Row = { at: 'none', n: 0 }
    const q = query(api, () => `/users/${id}`, { initial: none })
    expect(q.current).toBe(none)
    const view = watch(q)
    expect(view.last.current).toBe(none)
    expect((await view.idle()).current).toEqual({ at: '/users/1', n: 1 })
    id = 2
    view.run()
    expect(view.last.current).toBe(none)
  })
})

describe('a source that is off', () => {
  it.each([null, undefined, false] as const)('fetches nothing for %s', async (off) => {
    const { api, query, watch, gets } = setup()
    let source: QuerySource = off
    const q = query<Row>(api, () => source, { keepPrevious: true })
    const view = watch(q)
    await tick()
    expect(view.last).toEqual({ current: undefined, loading: false, error: undefined })
    expect(gets()).toBe(0)
    await q.refetch()
    await q.invalidate()
    await q.set({ at: 'x', n: 0 })
    expect(gets()).toBe(0)
    expect(q.current).toBeUndefined()

    source = '/users/1'
    view.run()
    expect((await view.idle()).current).toEqual({ at: '/users/1', n: 1 })

    // Nothing is shown for it, also with `keepPrevious`, and the request that runs is aborted.
    source = '/users/2'
    view.run()
    source = off
    view.run()
    expect(view.last).toEqual({ current: undefined, loading: false, error: undefined })
    await tick()
    expect(view.last).toEqual({ current: undefined, loading: false, error: undefined })
  })
})

describe('events', () => {
  it('of another query of the same URL give the new data without a request', async () => {
    const { api, query, watch, gets } = setup()
    const a = query<Row>(api, () => '/todos')
    const b = query<Row>(api, () => ({ url: '/todos' }))
    const first = watch(a)
    const second = watch(b)
    await first.idle()
    await second.idle()
    // Two that load together share one request.
    expect(gets()).toBe(1)

    await a.refetch()
    expect(gets()).toBe(2)
    await vi.waitFor(() => expect(second.last.current).toEqual({ at: '/todos', n: 2 }))
    expect(first.last.current).toEqual({ at: '/todos', n: 2 })
    expect(second.last.loading).toBe(false)
    await tick()
    expect(gets()).toBe(2)
  })

  it('of a plain call of the same URL give the new data', async () => {
    const { api, query, watch } = setup()
    const view = watch(query<Row>(api, () => '/todos'))
    await view.idle()
    await api('/todos')
    await vi.waitFor(() => expect(view.last.current).toEqual({ at: '/todos', n: 2 }))
    await api('/other')
    await tick()
    expect(view.last.current).toEqual({ at: '/todos', n: 2 })
  })

  it('of a write fetch again, with the old data still shown', async () => {
    const { api, query, watch, gets } = setup()
    const list = watch(query<Row>(api, () => ({ url: '/todos', query: { page: 1 } })))
    const other = watch(query<Row>(api, () => '/users'))
    await list.idle()
    await other.idle()
    const before = list.seen.length

    await api.post('/todos', { title: 'x' })
    expect((await list.idle()).current).toEqual({ at: '/todos?page=1', n: 4 })
    const during = list.seen.slice(before)
    expect(during.some((seen) => seen.loading)).toBe(true)
    expect(during.every((seen) => seen.current !== undefined)).toBe(true)
    expect(other.last.current).toEqual({ at: '/users', n: 2 })
    expect(gets()).toBe(3)
  })

  it('of `api.set` give the value', async () => {
    const { api, query, watch, gets } = setup()
    const view = watch(query<Row>(api, () => '/todos'))
    await view.idle()
    await api.set('/todos', { at: 'by hand', n: 0 })
    await vi.waitFor(() => expect(view.last.current).toEqual({ at: 'by hand', n: 0 }))
    expect(view.last.loading).toBe(false)
    expect(gets()).toBe(1)
  })

  it('a value written while the request runs is newer than its answer', async () => {
    const { api, query, watch, hold, requests } = setup()
    const open = hold()
    const view = watch(query<Row>(api, () => '/todos'))
    await vi.waitFor(() => expect(requests).toHaveLength(1))
    await api.set('/todos', { at: 'by hand', n: 0 })
    open()
    expect((await view.idle()).current).toEqual({ at: 'by hand', n: 0 })
  })

  it('`api.invalidate()` fetches everything that is read again', async () => {
    const { api, query, watch } = setup()
    const view = watch(query<Row>(api, () => '/todos'))
    await view.idle()
    await api.invalidate()
    expect((await view.idle()).current).toEqual({ at: '/todos', n: 2 })
    await api.invalidate({ tags: ['none'] })
    await tick()
    expect(view.last.current).toEqual({ at: '/todos', n: 2 })
  })

  it('a drop names the `tags` of the query', async () => {
    const { api, query, watch } = setup()
    const view = watch(query<Row>(api, () => '/todos', { tags: ['lists'] }))
    await view.idle()
    await api.invalidate({ tags: ['lists'] })
    expect((await view.idle()).current).toEqual({ at: '/todos', n: 2 })
  })

  it('a drop names the `tags` of the query also when its source has `tags` of its own', async () => {
    const { api, query, watch } = setup()
    const source = { url: '/todos', cache: { tags: ['mine'] } }
    const view = watch(query<Row>(api, () => source, { tags: ['lists'] }))
    await view.idle()
    await api.invalidate({ tags: ['lists'] })
    expect((await view.idle()).current).toEqual({ at: '/todos', n: 2 })
    await api.invalidate({ tags: ['mine'] })
    expect((await view.idle()).current).toEqual({ at: '/todos', n: 3 })
  })

  it('the `vary` of the query and of its source are both in the key', async () => {
    const { api, query, watch, gets } = setup()
    const cache = { vary: ['accept'] }
    const sources = {
      bg: { url: '/todos', headers: { 'accept-language': 'bg' }, cache },
      en: { url: '/todos', headers: { 'accept-language': 'en' }, cache },
    }
    let language: 'bg' | 'en' = 'bg'
    const options = { vary: ['accept-language'], staleTime: 60_000 }
    const view = watch(query<Row>(api, () => sources[language], options))
    expect((await view.idle()).current).toEqual({ at: '/todos', n: 1 })
    language = 'en'
    view.run()
    expect((await view.idle()).current).toEqual({ at: '/todos', n: 2 })
    expect(gets()).toBe(2)
  })
})

describe('the last reader goes', () => {
  it('aborts the request, stops listening, and the next reader checks again', async () => {
    const { api, query, watch, requests, gets, hold } = setup()
    const q = query<Row>(api, () => '/todos')
    const open = hold()
    const one = watch(q)
    const two = watch(q)
    await vi.waitFor(() => expect(requests).toHaveLength(1))
    one.stop()
    expect(requests[0]!.signal.aborted).toBe(false)
    two.stop()
    expect(requests[0]!.signal.aborted).toBe(true)
    expect(q.loading).toBe(false)
    open()
    await tick()
    expect(q.current).toBeUndefined()
    expect(q.error).toBeUndefined()

    const view = watch(q)
    expect((await view.idle()).current).toEqual({ at: '/todos', n: 2 })
    view.stop()
    await api.set('/todos', { at: 'by hand', n: 0 })
    await tick()
    // The answer stays, and nothing was heard.
    expect(q.current).toEqual({ at: '/todos', n: 2 })
    expect(gets()).toBe(2)

    const again = watch(q)
    expect(again.last).toEqual({ current: { at: '/todos', n: 2 }, loading: true, error: undefined })
    expect((await again.idle()).current).toEqual({ at: '/todos', n: 3 })
    // What was written while nobody read is shown as soon as it is found.
    expect(again.seen.some((seen) => seen.current?.at === 'by hand')).toBe(true)
  })

  it('does not ask again for an answer that is still fresh', async () => {
    const { api, query, watch, gets } = setup()
    const q = query<Row>(api, () => '/todos', { staleTime: 60_000 })
    const view = watch(q)
    await view.idle()
    view.stop()
    const again = watch(q)
    expect((await again.idle()).current).toEqual({ at: '/todos', n: 1 })
    expect(gets()).toBe(1)
  })

  it('forgets what it remembers of other sources when a drop was missed', async () => {
    const { api, query, watch } = setup()
    let id = 1
    const q = query<Row>(api, () => `/users/${id}`)
    const view = watch(q)
    await view.idle()
    id = 2
    view.run()
    await view.idle()
    view.stop()

    await api.invalidate()
    id = 1
    const again = watch(q)
    expect(again.last.current).toBeUndefined()
    expect((await again.idle()).current).toEqual({ at: '/users/1', n: 3 })
  })
})

describe('`refetch`', () => {
  it('always makes a request, also for a fresh answer and with nobody reading', async () => {
    const { api, query, watch, gets } = setup()
    const q = query<Row>(api, () => '/todos', { staleTime: 60_000 })
    await q.refetch()
    // Nobody reads, and outside a browser the client may serve many visitors: the query keeps nothing.
    expect(q.current).toBeUndefined()
    const view = watch(q)
    await view.idle()
    expect(gets()).toBe(1)

    const done = q.refetch()
    expect(view.last.loading).toBe(true)
    await done
    expect(view.last).toEqual({ current: { at: '/todos', n: 2 }, loading: false, error: undefined })
    // It was stored with the options of the query: it is fresh for a plain call with them.
    expect(await api('/todos', { cache: { staleTime: 60_000 } })).toEqual({ at: '/todos', n: 2 })
    expect(gets()).toBe(2)
  })

  it('never rejects: the failure is in `error`, and the data stays', async () => {
    const { api, query, watch, server } = setup()
    const q = query<Row>(api, () => '/todos')
    const view = watch(q)
    await view.idle()

    server.fail = true
    await expect(q.refetch()).resolves.toBeUndefined()
    expect(view.last.current).toEqual({ at: '/todos', n: 1 })
    expect(view.last.loading).toBe(false)
    expect(view.last.error).toBeInstanceOf(ToriokiError)
    expect((view.last.error as ToriokiError).kind).toBe('network')

    server.fail = false
    await q.refetch()
    expect(view.last).toEqual({ current: { at: '/todos', n: 3 }, loading: false, error: undefined })
  })
})

describe('errors', () => {
  it('of the first request leave `initial`', async () => {
    const { api, query, watch, server } = setup()
    server.fail = true
    const view = watch(query(api, () => '/todos', { initial: 'none' }))
    const last = await view.idle()
    expect(last.current).toBe('none')
    expect((last.error as ToriokiError).kind).toBe('network')
  })

  it('of a status are a `ToriokiError` with the status', async () => {
    const api = createClient({
      baseURL: 'http://test',
      fetch: async () => Response.json({ why: 'no' }, { status: 404 }),
    })
    const { query, watch } = world()
    const last = await watch(query(api, () => '/todos')).idle()
    expect(last.current).toBeUndefined()
    expect((last.error as ToriokiError).status).toBe(404)
  })

  it('are those of the source that is shown', async () => {
    const { api, query, watch, server } = setup()
    let id = 1
    const view = watch(query<Row>(api, () => `/users/${id}`))
    server.fail = true
    expect((await view.idle()).error).toBeDefined()
    server.fail = false
    id = 2
    view.run()
    expect(view.last.error).toBeUndefined()
    expect((await view.idle()).error).toBeUndefined()
  })

  it('a relative URL with no `baseURL` is an error of the query, not of the read', async () => {
    const api = createClient({ fetch: async () => Response.json(1) })
    const { query, watch } = world()
    const last = await watch(query(api, () => '/todos')).idle()
    expect(last.error).toBeInstanceOf(TypeError)
  })
})

describe('`invalidate`', () => {
  it('drops the path with any query, and fetches what is read', async () => {
    const { api, query, watch, gets } = setup()
    const q = query<Row>(api, () => ({ url: '/todos', query: { page: 1 } }), { staleTime: 60_000 })
    const other = query<Row>(api, () => ({ url: '/todos', query: { page: 2 } }), { staleTime: 60_000 })
    const below = query<Row>(api, () => '/todos/7', { staleTime: 60_000 })
    const views = [watch(q), watch(other), watch(below)]
    for (const view of views) await view.idle()
    expect(gets()).toBe(3)

    await q.invalidate()
    // Its own load is over when the promise is.
    expect(views[0]!.last).toEqual({
      current: { at: '/todos?page=1', n: 4 },
      loading: false,
      error: undefined,
    })
    expect((await views[1]!.idle()).current).toEqual({ at: '/todos?page=2', n: 5 })
    expect(views[2]!.last.current).toEqual({ at: '/todos/7', n: 3 })
    expect(await api.peek('/todos/7')).toBeDefined()
    expect(gets()).toBe(5)
  })

  it('with nobody reading drops what is kept, and the next reader fetches', async () => {
    const { api, query, watch } = setup()
    const q = query<Row>(api, () => '/todos', { staleTime: 60_000 })
    const view = watch(q)
    await view.idle()
    view.stop()
    await q.invalidate()
    expect(await api.peek('/todos')).toBeUndefined()
    expect((await watch(q).idle()).current).toEqual({ at: '/todos', n: 2 })
  })
})

describe('`set`', () => {
  it('writes the cache, so that every query of the URL shows it', async () => {
    const { api, query, watch, gets } = setup()
    const a = query<Row>(api, () => '/todos')
    const b = query<Row>(api, () => '/todos')
    const first = watch(a)
    const second = watch(b)
    await first.idle()
    await second.idle()

    const value = { at: 'mine', n: 0 }
    await a.set(value)
    expect(first.last).toEqual({ current: value, loading: false, error: undefined })
    // What the query was given is what it shows, not a copy.
    expect(first.last.current).toBe(value)
    await vi.waitFor(() => expect(second.last.current).toEqual(value))
    expect((await api.peek('/todos'))?.data).toEqual(value)
    expect(gets()).toBe(1)
  })

  it('takes the place of a request that runs', async () => {
    const { api, query, watch, hold, requests } = setup()
    const q = query<Row>(api, () => '/todos')
    const open = hold()
    const view = watch(q)
    await vi.waitFor(() => expect(requests).toHaveLength(1))
    await q.set({ at: 'mine', n: 0 })
    expect(view.last).toEqual({ current: { at: 'mine', n: 0 }, loading: false, error: undefined })
    open()
    await tick()
    expect(view.last.current).toEqual({ at: 'mine', n: 0 })
  })
})

describe('`refetchInterval` on a page', () => {
  it('asks nothing while the page is hidden, and at once when it is shown', async () => {
    const document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
    vi.stubGlobal('document', document)
    const { api, query, watch, gets } = setup()
    const q = query<Row>(api, () => '/todos', { refetchInterval: 10 })
    const view = watch(q)
    await view.idle()
    document.visibilityState = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    await new Promise((resolve) => setTimeout(resolve, 20))
    const hidden = gets()
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(gets()).toBe(hidden)
    document.visibilityState = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(gets()).toBeGreaterThan(hidden + 1))
    view.stop()
    vi.unstubAllGlobals()
  })
})

describe('`refetchInterval` that is no time', () => {
  it.each<[string, number | (() => number)]>([
    ['Infinity', Number.POSITIVE_INFINITY],
    ['more than a timer holds', 2 ** 31],
    ['NaN', Number.NaN],
    [
      'a function that throws',
      () => {
        throw new Error('no interval')
      },
    ],
  ])('%s asks once', async (_, refetchInterval) => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { api, query, watch, gets } = setup()
    const q = query<Row>(api, () => '/todos', { refetchInterval })
    const view = watch(q)
    await view.idle()
    await new Promise((resolve) => setTimeout(resolve, 30))
    view.stop()
    errors.mockRestore()
    expect(gets()).toBe(1)
  })
})

/** A page whose tab can be hidden and shown, and whose network can return. */
function page() {
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  const window = new EventTarget()
  vi.stubGlobal('document', document)
  vi.stubGlobal('addEventListener', window.addEventListener.bind(window))
  vi.stubGlobal('removeEventListener', window.removeEventListener.bind(window))
  return {
    show(state: 'visible' | 'hidden') {
      document.visibilityState = state
      document.dispatchEvent(new Event('visibilitychange'))
    },
    online: () => window.dispatchEvent(new Event('online')),
  }
}

describe('`refetchOnFocus`', () => {
  it('fetches a stale answer when the tab is shown again or the network returns', async () => {
    const tab = page()
    const { api, query, watch, gets } = setup()
    const q = query<Row>(api, () => '/todos', { refetchOnFocus: true })
    const view = watch(q)
    await view.idle()

    tab.show('hidden')
    await tick()
    expect(gets()).toBe(1)
    tab.show('visible')
    expect(view.last.loading).toBe(true)
    expect((await view.idle()).current).toEqual({ at: '/todos', n: 2 })
    tab.online()
    expect((await view.idle()).current).toEqual({ at: '/todos', n: 3 })

    // Only while it is read.
    view.stop()
    tab.show('visible')
    tab.online()
    await tick()
    expect(gets()).toBe(3)
  })

  it('leaves a fresh answer, and does nothing when it is not asked for', async () => {
    const tab = page()
    const { api, query, watch, gets } = setup()
    const fresh = watch(query<Row>(api, () => '/todos', { refetchOnFocus: true, staleTime: 60_000 }))
    const plain = watch(query<Row>(api, () => '/users'))
    await fresh.idle()
    await plain.idle()
    tab.show('visible')
    tab.online()
    await tick()
    await fresh.idle()
    expect(gets()).toBe(2)
  })
})

describe('`refetchOnReconnect`', () => {
  it('fetches a stale answer when the network returns, and not when the tab is shown', async () => {
    const tab = page()
    const { api, query, watch, gets } = setup()
    const view = watch(query<Row>(api, () => '/todos', { refetchOnReconnect: true }))
    await view.idle()
    tab.show('hidden')
    tab.show('visible')
    await tick()
    expect(gets()).toBe(1)
    tab.online()
    expect((await view.idle()).current).toEqual({ at: '/todos', n: 2 })
    view.stop()
    tab.online()
    await tick()
    expect(gets()).toBe(2)
  })

  it('leaves a fresh answer, and does not take it from `refetchOnFocus`', async () => {
    const tab = page()
    const { api, query, watch, gets } = setup()
    const fresh = watch(query<Row>(api, () => '/todos', { refetchOnReconnect: true, staleTime: 60_000 }))
    await fresh.idle()
    tab.online()
    await tick()
    expect(gets()).toBe(1)
    const both = watch(query<Row>(api, () => '/users', { refetchOnFocus: true, refetchOnReconnect: false }))
    await both.idle()
    tab.online()
    expect((await both.idle()).current).toEqual({ at: '/users', n: 3 })
  })
})

describe('a call that is not cached', () => {
  const cases: [string, ClientOptions, QuerySource][] = [
    ['`cache: false` of the call', {}, { url: '/todos', cache: false }],
    ['`cache: false` of the client', { cache: false }, '/todos'],
    ['the safety rule', { cache: { shared: true }, headers: { authorization: 'Bearer a' } }, '/todos'],
  ]

  it.each(cases)('still loads, fetches again and is written: %s', async (_, options, source) => {
    const { api, query, watch, gets } = setup(options)
    expect(
      await api.keyOf('/todos', typeof source === 'object' ? (source as ClientOptions) : {}),
    ).toBeUndefined()
    const q = query<Row>(api, () => source)
    const view = watch(q)
    expect((await view.idle()).current).toEqual({ at: '/todos', n: 1 })

    await q.refetch()
    expect(view.last.current).toEqual({ at: '/todos', n: 2 })
    await q.invalidate()
    expect(view.last).toEqual({ current: { at: '/todos', n: 3 }, loading: false, error: undefined })
    await q.set({ at: 'mine', n: 0 })
    expect(view.last.current).toEqual({ at: 'mine', n: 0 })
    expect(gets()).toBe(3)

    // Nothing says whose it is, so it is not shown to a reader that comes later.
    view.stop()
    expect(q.current).toBeUndefined()
    const again = watch(q)
    expect(again.last.current).toBeUndefined()
    expect((await again.idle()).current).toEqual({ at: '/todos', n: 4 })
  })

  it('fetches again after a write of the client', async () => {
    const { api, query, watch } = setup()
    const view = watch(query<Row>(api, () => ({ url: '/todos', cache: false })))
    await view.idle()
    await api.post('/todos', {})
    expect((await view.idle()).current).toEqual({ at: '/todos', n: 3 })
  })

  it('works while `api.cache.enabled` is false, and when it is switched while read', async () => {
    const { api, query, watch, gets } = setup()
    api.cache.enabled = false
    const q = query<Row>(api, () => '/todos', { staleTime: 60_000 })
    const view = watch(q)
    expect((await view.idle()).current).toEqual({ at: '/todos', n: 1 })
    await q.refetch()
    expect(view.last.current).toEqual({ at: '/todos', n: 2 })
    expect(await api.peek('/todos')).toBeUndefined()

    api.cache.enabled = true
    await q.refetch()
    expect(view.last.current).toEqual({ at: '/todos', n: 3 })
    expect((await api.peek('/todos'))?.data).toEqual({ at: '/todos', n: 3 })
    expect(gets()).toBe(3)
  })
})

describe('whose data it is', () => {
  it('drops what is shown when the same source is kept under another scope', async () => {
    const { api, query, watch, hold, requests } = setup()
    let user = 'ada'
    const q = query<Row>(api, () => '/me', { scope: () => user })
    const view = watch(q)
    expect((await view.idle()).current).toEqual({ at: '/me', n: 1 })

    user = 'bob'
    const open = hold()
    const done = q.refetch()
    await vi.waitFor(() => expect(requests).toHaveLength(2))
    expect(view.last).toEqual({ current: undefined, loading: true, error: undefined })
    open()
    await done
    expect(view.last.current).toEqual({ at: '/me', n: 2 })
  })

  it('does not take an event of another scope', async () => {
    const { api, query, watch } = setup()
    const view = watch(query<Row>(api, () => '/me', { scope: 'ada' }))
    await view.idle()
    await api('/me', { cache: { scope: 'bob' } })
    await api.set('/me', { at: 'bob', n: 0 }, { cache: { scope: 'bob' } })
    await tick()
    expect(view.last.current).toEqual({ at: '/me', n: 1 })
  })
})

describe('a source that never stays', () => {
  it('stops with an error when the source differs on every run', async () => {
    const { api, query, watch, gets } = setup()
    let t = 0
    const q = query<Row>(api, () => ({ url: '/todos', query: { t: t++ } }))
    const view = watch(q)
    await vi.waitFor(() => expect(view.last.error).toBeInstanceOf(TypeError), { interval: 1, timeout: 5000 })
    expect(String(view.last.error)).toContain('100 times in a row')
    expect(view.last).toMatchObject({ current: undefined, loading: false })
    const asked = gets()
    expect(asked).toBeLessThanOrEqual(100)
    // Also after the time that a source has to stay: it is another one then too.
    await new Promise((resolve) => setTimeout(resolve, 1200))
    expect(gets()).toBe(asked)
    expect(view.last.error).toBeInstanceOf(TypeError)
    view.stop()
  })

  it('asks for the last source when it changed often with no answer and then stays', async () => {
    const { api, query, watch, gets, hold } = setup()
    const open = hold()
    let page = 0
    const q = query<Row>(api, () => `/todos/${page}`)
    const view = watch(q)
    for (let i = 0; i < 150; i++) {
      page++
      view.run()
    }
    expect(view.last.error).toBeInstanceOf(TypeError)
    open()
    await vi.waitFor(() => expect(view.last.current?.at).toBe('/todos/150'), { timeout: 3000 })
    expect(view.last.error).toBeUndefined()
    const asked = gets()
    // Its answer was read, so the count begins again.
    for (let i = 0; i < 60; i++) {
      page++
      view.run()
    }
    expect(view.last.error).toBeUndefined()
    await view.idle()
    expect(view.last.current?.at).toBe('/todos/210')
    expect(gets()).toBeGreaterThan(asked)
    view.stop()
  })

  it('does not stop a source that changes often when each answer is read', async () => {
    const { api, query, watch } = setup()
    let page = 0
    const q = query<Row>(api, () => `/todos/${page}`)
    const view = watch(q)
    for (let i = 0; i < 150; i++) {
      page++
      view.run()
      await view.idle()
      expect(view.last.error).toBeUndefined()
    }
    expect(view.last.current?.at).toBe('/todos/150')
    view.stop()
  })
})

describe('the types', () => {
  it('`current` is `T | undefined`, or `T` with `initial`', () => {
    const { api, query } = setup()
    const plain = query<Row>(api, () => '/todos')
    expectTypeOf(plain.current).toEqualTypeOf<Row | undefined>()
    expectTypeOf(plain).toEqualTypeOf<Query<Row>>()
    expectTypeOf(plain.set).parameter(0).toEqualTypeOf<NewValue<Row>>()
    expectTypeOf(plain.loading).toEqualTypeOf<boolean>()
    expectTypeOf(plain.error).toEqualTypeOf<unknown>()
    expectTypeOf(plain.refetch()).toEqualTypeOf<Promise<void>>()

    expectTypeOf(query<Row>(api, () => '/todos', { keepPrevious: true }).current).toEqualTypeOf<
      Row | undefined
    >()
    expectTypeOf(query<Row[]>(api, () => '/todos', { initial: [] }).current).toEqualTypeOf<Row[]>()
    expectTypeOf(query(api, () => '/todos', { initial: [] as Row[], staleTime: 1 }).current).toEqualTypeOf<
      Row[]
    >()
    expectTypeOf(query(api, () => '/todos').current).toEqualTypeOf<unknown>()
    expectTypeOf(query(api, () => null)).toEqualTypeOf<Query<unknown>>()
    // @ts-expect-error a source object needs a `url`
    query(api, () => ({ query: { a: 1 } }))
    // @ts-expect-error `initial` is a `T`
    query<Row>(api, () => '/todos', { initial: 1 })
  })
})

describe('`mapError` of the client', () => {
  it('makes the `error` of a query, as it makes what a call rejects with', async () => {
    class AppError extends Error {
      constructor(readonly from: unknown) {
        super('the app')
      }
    }
    const { api, query, watch, server } = setup({ mapError: (error) => new AppError(error) })
    server.fail = true
    const view = watch(query<Row>(api, () => '/todos'))
    const { error } = await view.idle()
    expect(error).toBeInstanceOf(AppError)
    expect((error as AppError).from).toBeInstanceOf(ToriokiError)
    expect((error as AppError).from).toMatchObject({ kind: 'network' })
  })
})

/** Step 39, the second app: what a query shows at once must not be older than the cache keeps it. */
describe('an answer that a query remembers has an age', () => {
  const MINUTE = 60_000
  const later = (ms: number) => vi.setSystemTime(Date.now() + ms)

  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    ['a client that many visitors may share', {}],
    ['a client of one visitor', { cache: { shared: false } }],
  ])('is not shown when the source comes back after its `gcTime`: %s', async (_, options) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { api, query, watch } = setup(options)
    let id: number | undefined = 1
    const view = watch(query<Row>(api, () => id !== undefined && `/users/${id}`))
    await view.idle()
    id = undefined
    view.run()
    later(5 * MINUTE - 1000)
    id = 1
    view.run()
    expect(view.last.current).toEqual({ at: '/users/1', n: 1 })
    await view.idle()

    id = undefined
    view.run()
    later(5 * MINUTE)
    id = 1
    view.run()
    expect(view.last).toEqual({ current: undefined, loading: true, error: undefined })
    expect((await view.idle()).current).toEqual({ at: '/users/1', n: 3 })
  })

  it('is kept for the `gcTime` of the query', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { api, query, watch } = setup()
    let id: number | undefined = 1
    const view = watch(query<Row>(api, () => id !== undefined && `/users/${id}`, { gcTime: MINUTE }))
    await view.idle()
    id = undefined
    view.run()
    later(MINUTE)
    id = 1
    view.run()
    expect(view.last.current).toBeUndefined()
  })

  it('is not shown to a reader that comes after its `gcTime`', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { api, query, watch, server } = setup()
    const q = query<Row>(api, () => '/todos')
    const view = watch(q)
    await view.idle()
    view.stop()
    later(5 * MINUTE)
    server.fail = true
    const again = watch(q)
    expect(again.last.current).toBeUndefined()
    expect((await again.idle()).current).toBeUndefined()
    expect(again.last.error).toBeInstanceOf(ToriokiError)
  })

  it('stays while it is read: nothing is taken from a page that is open', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { api, query, watch } = setup()
    const view = watch(query<Row>(api, () => '/todos'))
    await view.idle()
    later(10 * MINUTE)
    view.run()
    expect(view.last.current).toEqual({ at: '/todos', n: 1 })
  })
})

describe('a query that is not cached shows nothing that it remembers', () => {
  it('asks, with nothing shown, when its source comes back', async () => {
    const { api, query, watch, server } = setup()
    let v = 1
    const view = watch(query<Row>(api, () => ({ url: '/versions', query: { v }, cache: false })))
    await view.idle()
    v = 2
    view.run()
    await view.idle()

    server.fail = true
    v = 1
    view.run()
    expect(view.last).toEqual({ current: undefined, loading: true, error: undefined })
    // The request failed: no old answer stands beside the error.
    expect((await view.idle()).current).toBeUndefined()
    expect(view.last.error).toBeInstanceOf(ToriokiError)
  })

  it('still shows the answer before with `keepPrevious`, marked as stale', async () => {
    const { api, query, watch } = setup()
    let v = 1
    const q = query<Row>(api, () => ({ url: '/versions', query: { v }, cache: false }), {
      keepPrevious: true,
    })
    const view = watch(q)
    await view.idle()
    v = 2
    view.run()
    expect(view.last.current).toEqual({ at: '/versions?v=1', n: 1 })
    expect(q.stale).toBe(true)
    expect((await view.idle()).current).toEqual({ at: '/versions?v=2', n: 2 })
    expect(q.stale).toBe(false)
  })
})

/**
 * The state that a source reads has changed, and nothing has read the query since, as in a zoneless
 * Angular app, where the render comes in a later task. `page.url` is that state.
 */
describe('a load that the query starts by itself reads the source first', () => {
  /** A query that was read once, and that no reader reads again, whatever it is told. */
  function unread(source: () => QuerySource, options: QueryOptions<Row> = {}, client: ClientOptions = {}) {
    const made = setup(client)
    const told = { times: 0 }
    let stop: (() => void) | undefined
    const query = createQuery((start) => () => {
      stop ??= start(() => void told.times++)
    })
    const q = query<Row>(made.api, source, options)
    q.current
    const paths = () => made.requests.map((request) => new URL(request.url).pathname)
    return { ...made, q, told, paths, stop: () => stop?.() }
  }

  async function onPage(options: QueryOptions<Row> = {}, client: ClientOptions = {}) {
    const page = { url: '/todos' as string | null }
    const made = unread(() => page.url, options, client)
    await made.q.load()
    return { ...made, page }
  }

  /** A document that can be shown, and a network that can return. */
  function tab() {
    const document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
    const window = new EventTarget()
    vi.stubGlobal('document', document)
    vi.stubGlobal('addEventListener', window.addEventListener.bind(window))
    vi.stubGlobal('removeEventListener', window.removeEventListener.bind(window))
    return {
      shown: () => document.dispatchEvent(new Event('visibilitychange')),
      online: () => window.dispatchEvent(new Event('online')),
    }
  }

  const later = () => new Promise((resolve) => setTimeout(resolve, 20))

  it('after a drop, a source that is off by then asks nothing, and the readers are told', async () => {
    const { api, page, q, told, paths, stop } = await onPage()
    const before = told.times
    page.url = null
    await api.invalidate()
    await later()
    expect(paths()).toEqual(['/todos'])
    expect(told.times).toBeGreaterThan(before)
    expect([q.current, q.loading]).toEqual([undefined, false])
    stop()
  })

  it('after a drop, a source that names another call by then asks for that one, once', async () => {
    const { api, page, q, paths, stop } = await onPage()
    page.url = '/users'
    await api.invalidate()
    await later()
    expect(paths()).toEqual(['/todos', '/users'])
    expect(q.current).toEqual({ at: '/users', n: 2 })
    stop()
  })

  it('after a drop, a source that is the same asks once', async () => {
    const { api, paths, stop } = await onPage()
    await api.invalidate()
    await later()
    expect(paths()).toEqual(['/todos', '/todos'])
    stop()
  })

  it('a source that throws by then asks nothing, and the failure is logged', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    let gone = false
    const { api, q, paths, stop } = unread(() => {
      if (gone) throw new Error('gone')
      return '/todos'
    })
    await q.load()
    gone = true
    await api.invalidate()
    await later()
    expect(paths()).toEqual(['/todos'])
    expect(errors).toHaveBeenCalledWith(new Error('gone'))
    // It is asked for when the source gives the call again and the query is read.
    gone = false
    q.current
    await later()
    expect(paths()).toEqual(['/todos', '/todos'])
    stop()
    errors.mockRestore()
  })

  it('the first load, which is left for a microtask', async () => {
    const page = { on: true }
    const { q, paths, stop } = unread(() => (page.on ? '/todos' : null))
    page.on = false
    await later()
    expect(paths()).toEqual([])
    expect(q.loading).toBe(false)
    stop()
  })

  it('`refetchInterval`', async () => {
    const { page, paths, stop } = await onPage({ refetchInterval: 5 })
    await vi.waitFor(() => expect(paths().length).toBeGreaterThan(1), { interval: 1 })
    page.url = '/users'
    await vi.waitFor(() => expect(paths().filter((path) => path === '/users').length).toBeGreaterThan(1), {
      interval: 1,
    })
    const asked = paths()
    expect(asked.slice(asked.indexOf('/users'))).not.toContain('/todos')
    page.url = null
    await later()
    const count = paths().length
    await later()
    expect(paths()).toHaveLength(count)
    stop()
  })

  it('`refetchInterval` goes on after a source that threw', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    let gone = false
    const { q, paths, stop } = unread(
      () => {
        if (gone) throw new Error('gone')
        return '/todos'
      },
      { refetchInterval: 5 },
    )
    await q.load()
    gone = true
    await vi.waitFor(() => expect(errors).toHaveBeenCalled(), { interval: 1 })
    const count = paths().length
    gone = false
    await vi.waitFor(() => expect(paths().length).toBeGreaterThan(count), { interval: 1 })
    stop()
    errors.mockRestore()
  })

  it.each([
    ['`refetchOnFocus`', { refetchOnFocus: true }],
    ['the return to a page with an interval', { refetchInterval: 60_000 }],
  ])('%s, with a source that is off by then', async (_, options) => {
    const browser = tab()
    const { page, paths, stop } = await onPage(options)
    page.url = null
    browser.shown()
    browser.online()
    await later()
    expect(paths()).toEqual(['/todos'])
    stop()
  })

  it('`refetchOnFocus` with another call asks for that one', async () => {
    const browser = tab()
    const { page, paths, stop } = await onPage({ refetchOnFocus: true })
    page.url = '/users'
    browser.shown()
    await later()
    expect(paths()).toEqual(['/todos', '/users'])
    stop()
  })

  it('the answer that a server handed over is not taken for a source that is off by then', async () => {
    const server = createClient({
      baseURL: 'http://test',
      cache: { shared: false },
      fetch: async () => Response.json({ at: '/todos', n: 99 }),
    })
    const prepared = vi.fn()
    const { api, page, q, paths, stop } = await onPage({}, { cache: { shared: false }, onRequest: prepared })
    await later()
    await server('/todos')
    page.url = null
    prepared.mockClear()
    api.hydrate(server.dehydrate())
    await later()
    // Not even the hooks of a request run for the call that is gone.
    expect(prepared).not.toHaveBeenCalled()
    expect(paths()).toEqual(['/todos'])
    expect(q.current).toBeUndefined()
    stop()
  })
})

describe('a query with a `signal`, in a browser without `AbortSignal.any`', () => {
  const any = AbortSignal.any
  afterEach(() => {
    AbortSignal.any = any
  })

  it('fetches, and ends with the signal', async () => {
    ;(AbortSignal as { any?: unknown }).any = undefined
    const { api, query, watch, hold } = setup()
    const caller = new AbortController()
    const q = query<{ n: number }>(api, () => ({ url: '/todos', signal: caller.signal }))
    const view = watch(q)
    await vi.waitFor(() => expect(view.last).toMatchObject({ current: { n: 1 }, loading: false }))
    hold()
    void q.refetch()
    await tick()
    caller.abort(new Error('left'))
    await vi.waitFor(() => expect(view.last.error).toEqual(new Error('left')))
    view.stop()
  })
})
