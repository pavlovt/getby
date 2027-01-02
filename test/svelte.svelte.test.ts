import { flushSync } from 'svelte'
import { describe, expect, expectTypeOf, it, vi } from 'vitest'
import { type Client, createClient } from '../src/index.js'
import type { Fetch } from '../src/network.js'
import type { OpenStream, QueryOptions, QuerySource, RunOptions, StreamOptions } from '../src/reactive.js'
import { action, type Query, query, stream } from '../src/svelte.js'
import { type AnyStream, chat, contract, type Options, type Seen, type SeenStream } from './contract.js'

interface Row {
  at: string
  n: number
}

/** A client whose `GET`s answer with their path and a number that grows. */
function setup() {
  const requests: Request[] = []
  const server = { fail: false, gate: undefined as Promise<void> | undefined }
  const fetch: Fetch = async (request) => {
    requests.push(request)
    const n = requests.length
    const { fail, gate } = server
    if (gate) {
      await new Promise<void>((resolve, reject) => {
        request.signal.addEventListener('abort', () => reject(request.signal.reason))
        void gate.then(resolve)
      })
    }
    if (fail) throw new TypeError('offline')
    if (request.method !== 'GET') return new Response(null, { status: 204 })
    const url = new URL(request.url)
    return Response.json({ at: url.pathname + url.search, n })
  }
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
  const gets = () => requests.filter((request) => request.method === 'GET').length
  return { api: createClient({ baseURL: 'http://test', fetch }), requests, gets, server, hold }
}

/** Reads in an effect, as a template does, and keeps what each run saw. */
function watch<V>(read: () => V) {
  const seen: V[] = []
  const stop = $effect.root(() => {
    $effect(() => {
      seen.push(read())
    })
  })
  flushSync()
  return {
    seen,
    get last() {
      flushSync()
      return seen.at(-1)!
    },
    stop,
  }
}

const all = <T, C>(q: Query<T, C>) => ({ current: q.current, loading: q.loading, error: q.error })

/** Waits until the effect has seen that nothing runs. */
async function idle<V extends { loading: boolean }>(view: { last: V }): Promise<V> {
  await vi.waitFor(() => expect(view.last.loading).toBe(false), { interval: 1 })
  return view.last
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('query in Svelte', () => {
  it('is lazy: nothing is fetched until an effect reads it', async () => {
    const { api, gets } = setup()
    const q = query<Row>(api, () => '/todos')
    expect(all(q)).toEqual({ current: undefined, loading: false, error: undefined })
    await tick()
    expect(gets()).toBe(0)

    const view = watch(() => all(q))
    expect(view.last).toEqual({ current: undefined, loading: true, error: undefined })
    expect(await idle(view)).toEqual({ current: { at: '/todos', n: 1 }, loading: false, error: undefined })
    expect(gets()).toBe(1)
    view.stop()
  })

  it('follows the state its source reads', async () => {
    const { api, requests, hold } = setup()
    let id = $state(1)
    const q = query<Row>(api, () => `/users/${id}`)
    const view = watch(() => all(q))
    await idle(view)

    const open = hold()
    id = 2
    expect(view.last).toEqual({ current: undefined, loading: true, error: undefined })
    await vi.waitFor(() => expect(requests).toHaveLength(2))
    // The request of a source that is left is aborted.
    id = 3
    flushSync()
    expect(requests[1]!.signal.aborted).toBe(true)
    open()
    expect((await idle(view)).current).toEqual({ at: '/users/3', n: 3 })
    expect(view.seen.some((seen) => seen.current?.at === '/users/2')).toBe(false)

    // What it has seen before is shown at once.
    id = 1
    expect(view.last).toEqual({ current: { at: '/users/1', n: 1 }, loading: true, error: undefined })
    expect((await idle(view)).current).toEqual({ at: '/users/1', n: 4 })
    view.stop()
  })

  it('with `keepPrevious` shows the answer before while the new one loads', async () => {
    const { api } = setup()
    const filter = $state({ page: 1 })
    const q = query<Row>(api, () => ({ url: '/todos', query: { page: filter.page } }), { keepPrevious: true })
    const view = watch(() => all(q))
    await idle(view)
    filter.page = 2
    expect(view.last).toEqual({ current: { at: '/todos?page=1', n: 1 }, loading: true, error: undefined })
    expect((await idle(view)).current).toEqual({ at: '/todos?page=2', n: 2 })
    view.stop()
  })

  it('does not fetch for a source that is off, and shows `initial`', async () => {
    const { api, gets } = setup()
    let id = $state<number | undefined>(undefined)
    const none: Row = { at: 'none', n: 0 }
    const q = query(api, () => (id ? `/users/${id}` : null), { initial: none })
    expectTypeOf(q.current).toEqualTypeOf<Row>()
    const view = watch(() => all(q))
    await tick()
    expect(view.last).toEqual({ current: none, loading: false, error: undefined })
    expect(gets()).toBe(0)
    id = 7
    expect((await idle(view)).current).toEqual({ at: '/users/7', n: 1 })
    id = undefined
    expect(view.last).toEqual({ current: none, loading: false, error: undefined })
    view.stop()
  })

  it('can be read in a `$derived`', async () => {
    const { api, gets } = setup()
    let id = $state(1)
    const q = query<Row>(api, () => `/users/${id}`)
    const at = $derived(q.current?.at ?? (q.loading ? 'loading' : 'nothing'))
    await tick()
    expect(gets()).toBe(0)

    // Svelte refuses a change of state while a `$derived` is worked out: the getters make none.
    const view = watch(() => at)
    expect(view.last).toBe('loading')
    await vi.waitFor(() => expect(view.last).toBe('/users/1'), { interval: 1 })
    id = 2
    expect(view.last).toBe('loading')
    await vi.waitFor(() => expect(view.last).toBe('/users/2'), { interval: 1 })
    expect(gets()).toBe(2)
    view.stop()
  })

  it('hears another query of the same URL, a write and `api.set`', async () => {
    const { api, gets } = setup()
    const a = query<Row>(api, () => '/todos')
    const b = query<Row>(api, () => '/todos')
    const first = watch(() => all(a))
    const second = watch(() => all(b))
    await idle(first)
    await idle(second)
    expect(gets()).toBe(1)

    await a.refetch()
    await vi.waitFor(() => expect(second.last.current).toEqual({ at: '/todos', n: 2 }), { interval: 1 })
    expect(first.last.current).toEqual({ at: '/todos', n: 2 })
    expect(gets()).toBe(2)

    await api.post('/todos', { title: 'x' })
    await vi.waitFor(() => expect(first.last.current?.n).toBe(4), { interval: 1 })
    await vi.waitFor(() => expect(second.last.current?.n).toBe(4), { interval: 1 })
    // The old data stayed while it was fetched again.
    expect(first.seen.slice(1).every((seen) => seen.current !== undefined)).toBe(true)
    expect(gets()).toBe(3)

    await api.set('/todos', { at: 'by hand', n: 0 })
    await vi.waitFor(() => expect(first.last.current).toEqual({ at: 'by hand', n: 0 }), { interval: 1 })
    await vi.waitFor(() => expect(second.last.current).toEqual({ at: 'by hand', n: 0 }), { interval: 1 })
    expect(gets()).toBe(3)
    first.stop()
    second.stop()
  })

  it('stops when the last reader goes, and the next reader checks again', async () => {
    const { api, requests, gets, hold } = setup()
    const q = query<Row>(api, () => '/todos')
    const open = hold()
    const view = watch(() => all(q))
    await vi.waitFor(() => expect(requests).toHaveLength(1))
    view.stop()
    await tick()
    expect(requests[0]!.signal.aborted).toBe(true)
    expect(q.loading).toBe(false)
    open()

    const again = watch(() => all(q))
    expect((await idle(again)).current).toEqual({ at: '/todos', n: 2 })
    again.stop()
    await tick()
    await api.post('/todos', {})
    await tick()
    expect(gets()).toBe(2)
    expect(q.current).toEqual({ at: '/todos', n: 2 })

    const third = watch(() => all(q))
    expect(third.last).toEqual({ current: { at: '/todos', n: 2 }, loading: true, error: undefined })
    expect((await idle(third)).current).toEqual({ at: '/todos', n: 4 })
    third.stop()
  })

  it('`refetch`, `invalidate` and `set`', async () => {
    const { api, gets, server } = setup()
    const q = query<Row>(api, () => ({ url: '/todos', query: { page: 1 } }), { staleTime: 60_000 })
    const other = query<Row>(api, () => ({ url: '/todos', query: { page: 2 } }), { staleTime: 60_000 })
    const view = watch(() => all(q))
    const second = watch(() => all(other))
    await idle(view)
    await idle(second)
    expect(gets()).toBe(2)

    await q.refetch()
    expect(view.last).toEqual({ current: { at: '/todos?page=1', n: 3 }, loading: false, error: undefined })

    await q.invalidate()
    expect(view.last.current).toEqual({ at: '/todos?page=1', n: 4 })
    expect((await idle(second)).current).toEqual({ at: '/todos?page=2', n: 5 })

    await q.set({ at: 'mine', n: 0 })
    expect(view.last).toEqual({ current: { at: 'mine', n: 0 }, loading: false, error: undefined })
    expect((await api.peek('/todos', { query: { page: 1 } }))?.data).toEqual({ at: 'mine', n: 0 })
    expect(gets()).toBe(5)

    // A failure is in `error`, and the data stays.
    server.fail = true
    await q.refetch()
    expect(view.last.current).toEqual({ at: 'mine', n: 0 })
    expect(view.last.error).toBeInstanceOf(Error)
    view.stop()
    second.stop()
  })

  it('has `current` as `T | undefined`, or `T` with `initial`', () => {
    const { api } = setup()
    expectTypeOf(query<Row>(api, () => '/todos').current).toEqualTypeOf<Row | undefined>()
    expectTypeOf(query<Row[]>(api, () => '/todos', { initial: [] }).current).toEqualTypeOf<Row[]>()
    expectTypeOf(query(api, () => '/todos').current).toEqualTypeOf<unknown>()
  })
})

// The cases of every entry, with Svelte's runes for the state and an effect for the component.
contract('getby.js/svelte', () => ({
  state<V>(value: V) {
    let held = $state.raw(value)
    return {
      get: () => held,
      set(next: V) {
        held = next
        flushSync()
      },
    }
  },
  mount<T>(api: Client, source: () => QuerySource, options?: Options<T>) {
    const q: Query<T> = query<T>(api, source, options as QueryOptions<T>)
    const seen: Seen<T>[] = []
    const unmount = $effect.root(() => {
      $effect(() => {
        seen.push({ current: q.current, loading: q.loading, error: q.error })
      })
    })
    flushSync()
    return {
      query: q,
      seen,
      get last() {
        flushSync()
        return seen.at(-1)!
      },
      unmount,
    }
  },
  action<I, O>(api: Client, write: (input: I) => Promise<O>) {
    const state = action(api, write)
    const seen: { pending: boolean; error: unknown }[] = []
    const unmount = $effect.root(() => {
      $effect(() => {
        seen.push({ pending: state.pending, error: state.error })
      })
    })
    flushSync()
    return {
      action: {
        reset() {
          state.reset()
          flushSync()
        },
        run(input: I, options?: RunOptions) {
          const done = state.run(input, options)
          flushSync()
          return done.finally(() => flushSync())
        },
      },
      seen,
      unmount,
    }
  },
  stream<I, P, V>(api: Client, open: OpenStream<I, P>, options?: StreamOptions<P, V>) {
    const state = (stream as AnyStream)(api, open, options)
    const seen: SeenStream<V>[] = []
    const unmount = $effect.root(() => {
      $effect(() => {
        seen.push({ current: state.current, pending: state.pending, error: state.error })
      })
    })
    flushSync()
    return {
      stream: state,
      get seen() {
        flushSync()
        return seen
      },
      unmount,
    }
  },
}))

describe('stream in Svelte', () => {
  it('is made outside a component too, and ends with its last reader', async () => {
    const { api, open, text, call } = chat()
    const answer = stream(api, open, text)
    const leave = $effect.root(() => {
      $effect(() => void answer.pending)
    })
    flushSync()
    const run = answer.run('of a module')
    const sent = await call('of a module')
    leave()
    expect((await run).end).toBe('stopped')
    expect(sent.closed).toBe(true)
  })
})
