import { describe, expect, it, vi } from 'vitest'
import { type Client, type ClientOptions, createClient } from '../src/index.js'
import type { Fetch } from '../src/network.js'
import type { Action, Query, QueryOptions, QuerySource, SelectOptions } from '../src/reactive.js'

/**
 * The cases that the query of every entry has to pass: `torioki/svelte`, and each one that comes.
 * An entry gives two things, written with its framework: state that it follows, and a query that
 * is read as a component reads it. Nothing else of the framework is used here.
 */
export interface Entry {
  /** A value that the framework follows. A source that reads it is asked again when it is set. */
  state<V>(value: V): State<V>
  /**
   * Makes a query and reads `current`, `loading` and `error` where reads are followed, as a
   * component that is shown does. Where a query is a hook, `source` is called at each render.
   */
  mount<T>(api: Client, source: () => QuerySource, options?: Options<T>): Mounted<T>
  /** Makes an action and reads `pending` and `error` where reads are followed. */
  action<I, O>(api: Client, write: (input: I) => Promise<O>): MountedAction<I, O>
}

export type Options<T> = QueryOptions<T> | SelectOptions<T, unknown>

export interface MountedAction<I, O> {
  action: Pick<Action<I, O>, 'run'>
  seen: { pending: boolean; error: unknown }[]
  unmount(): void
}

export interface State<V> {
  get(): V
  /** Sets it, and lets the framework do at once what follows from it. */
  set(value: V): void
}

export interface Seen<T> {
  current: T | undefined
  loading: boolean
  error: unknown
}

export interface Mounted<T> {
  /** The functions of the query. */
  query: Pick<Query<T>, 'refetch' | 'invalidate' | 'set' | 'load' | 'change' | 'stale' | 'storedAt'>
  /** What each read saw, the first one first. */
  seen: Seen<T>[]
  /** What the last read saw, after the framework has done what was waiting. */
  readonly last: Seen<T>
  /** The component goes: nothing reads the query any more. */
  unmount(): void
}

export interface Row {
  at: string
  n: number
}

/**
 * A client as a browser has it, whose `GET`s answer with their path and a number that grows. With
 * `server.same` the number is left out, so that every answer of a path is the same text.
 */
export function setup(options: ClientOptions = {}) {
  const requests: Request[] = []
  const server = { fail: false, same: false, gate: undefined as Promise<void> | undefined }
  let n = 0
  const fetch: Fetch = async (request) => {
    requests.push(request)
    const number = ++n
    const { fail, same, gate } = server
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
    const at = url.pathname + url.search
    return Response.json(same ? { at, list: [1, { two: 2 }] } : { at, n: number })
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
  // In a page the memory is one visitor's. The tests run in Node, where it has to be said.
  const api = createClient({ baseURL: 'http://test', fetch, cache: { shared: false }, ...options })
  const gets = () => requests.filter((request) => request.method === 'GET').length
  return { api, requests, gets, server, hold }
}

/** Waits until a read has seen that no request runs or is about to. */
export async function idle<T>(view: Mounted<T>): Promise<Seen<T>> {
  await vi.waitFor(() => expect(view.last.loading).toBe(false), { interval: 1 })
  return view.last
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

/** Runs the cases against an entry. `make` is called for each case. */
export function contract(name: string, make: () => Entry): void {
  describe(`the contract of a query: ${name}`, () => {
    it('fetches when it is read, and shows the answer', async () => {
      const { api, gets } = setup()
      const view = make().mount<Row>(api, () => '/todos')
      expect(view.seen[0]).toEqual({ current: undefined, loading: true, error: undefined })
      expect(await idle(view)).toEqual({ current: { at: '/todos', n: 1 }, loading: false, error: undefined })
      expect(gets()).toBe(1)
      view.unmount()
    })

    it('shows `initial` while there is no answer, and asks nothing for a source that is off', async () => {
      const { api, gets } = setup()
      const entry = make()
      const on = entry.state(false)
      const view = entry.mount<Row | string>(api, () => on.get() && '/todos', { initial: 'none' })
      expect(view.last).toEqual({ current: 'none', loading: false, error: undefined })
      await tick()
      expect(gets()).toBe(0)

      on.set(true)
      expect(view.last).toEqual({ current: 'none', loading: true, error: undefined })
      expect((await idle(view)).current).toEqual({ at: '/todos', n: 1 })
      on.set(false)
      expect(view.last).toEqual({ current: 'none', loading: false, error: undefined })
      view.unmount()
    })

    it('follows the state its source reads, and shows a known answer at once', async () => {
      const { api, requests, hold } = setup()
      const entry = make()
      const id = entry.state(1)
      const view = entry.mount<Row>(api, () => `/users/${id.get()}`)
      await idle(view)

      const open = hold()
      id.set(2)
      expect(view.last).toEqual({ current: undefined, loading: true, error: undefined })
      await vi.waitFor(() => expect(requests).toHaveLength(2))
      // The request of a source that is left is aborted, and its answer is never shown.
      id.set(3)
      expect(requests[1]!.signal.aborted).toBe(true)
      open()
      expect((await idle(view)).current).toEqual({ at: '/users/3', n: 3 })
      expect(view.seen.some((seen) => seen.current?.at === '/users/2')).toBe(false)

      id.set(1)
      expect(view.last).toEqual({ current: { at: '/users/1', n: 1 }, loading: true, error: undefined })
      expect((await idle(view)).current).toEqual({ at: '/users/1', n: 4 })
      view.unmount()
    })

    it('with `keepPrevious` shows the answer before while the new one loads', async () => {
      const { api } = setup()
      const entry = make()
      const page = entry.state(1)
      const source = () => ({ url: '/todos', query: { page: page.get() } })
      const view = entry.mount<Row>(api, source, { keepPrevious: true })
      await idle(view)
      page.set(2)
      expect(view.last).toEqual({ current: { at: '/todos?page=1', n: 1 }, loading: true, error: undefined })
      expect((await idle(view)).current).toEqual({ at: '/todos?page=2', n: 2 })
      expect(view.seen.some((seen) => seen.current === undefined && seen !== view.seen[0])).toBe(false)
      view.unmount()
    })

    it('puts a failure in `error`, and keeps the data', async () => {
      const { api, server } = setup()
      const view = make().mount<Row>(api, () => '/todos')
      await idle(view)
      server.fail = true
      await view.query.refetch()
      expect(view.last.current).toEqual({ at: '/todos', n: 1 })
      expect(view.last.error).toMatchObject({ kind: 'network' })
      server.fail = false
      await view.query.refetch()
      expect(view.last).toEqual({ current: { at: '/todos', n: 3 }, loading: false, error: undefined })
      view.unmount()
    })

    it('shows what the client writes, and fetches again after a write or a drop', async () => {
      const { api, gets } = setup()
      const view = make().mount<Row>(api, () => '/todos', { staleTime: 60_000 })
      await idle(view)

      await api.set('/todos', { at: 'by hand', n: 0 }, { cache: { staleTime: 60_000 } })
      await vi.waitFor(() => expect(view.last.current).toEqual({ at: 'by hand', n: 0 }))
      expect(gets()).toBe(1)

      await api.post('/todos', { title: 'new' })
      await vi.waitFor(() => expect(view.last.current).toEqual({ at: '/todos', n: 3 }))

      await api.invalidate('/todos')
      await vi.waitFor(() => expect(view.last.current).toEqual({ at: '/todos', n: 4 }))
      expect(view.last.loading).toBe(false)
      view.unmount()
    })

    it('stops when the last reader goes, and checks again when one comes', async () => {
      const { api, requests, hold } = setup()
      const entry = make()
      const open = hold()
      const view = entry.mount<Row>(api, () => '/todos')
      await vi.waitFor(() => expect(requests).toHaveLength(1))
      view.unmount()
      // A framework may wait a moment, in case a reader comes back at once.
      await vi.waitFor(() => expect(requests[0]!.signal.aborted).toBe(true))
      open()
      await tick()
      expect(requests).toHaveLength(1)

      const again = entry.mount<Row>(api, () => '/todos')
      expect((await idle(again)).current).toEqual({ at: '/todos', n: 2 })
      again.unmount()
    })

    it('has `refetch`, `invalidate` and `set`', async () => {
      const { api, gets } = setup()
      const view = make().mount<Row>(api, () => '/todos', { staleTime: 60_000 })
      await idle(view)

      await view.query.refetch()
      expect(view.last).toEqual({ current: { at: '/todos', n: 2 }, loading: false, error: undefined })

      await view.query.invalidate()
      expect(view.last).toEqual({ current: { at: '/todos', n: 3 }, loading: false, error: undefined })

      const value = { at: 'set', n: 0 }
      await view.query.set(value)
      expect(view.last.current).toBe(value)
      expect(gets()).toBe(3)
      // Every query of the URL shows it, also one that is made later.
      expect((await api.peek('/todos', { cache: { staleTime: 60_000 } }))?.data).toEqual(value)
      view.unmount()
    })

    it('`load()` gives the data, shares the load that runs, and never rejects', async () => {
      const { api, gets, server } = setup()
      const view = make().mount<Row>(api, () => '/todos')
      expect(await view.query.load()).toEqual({ at: '/todos', n: 1 })
      expect(gets()).toBe(1)
      expect(view.last).toEqual({ current: { at: '/todos', n: 1 }, loading: false, error: undefined })

      server.fail = true
      expect(await view.query.load()).toEqual({ at: '/todos', n: 1 })
      expect(view.last.error).toMatchObject({ kind: 'network' })
      view.unmount()
    })

    it('a query that is made later shows a known answer at its first read', async () => {
      const { api, gets } = setup()
      const entry = make()
      const first = entry.mount<Row>(api, () => '/todos', { staleTime: 60_000 })
      await idle(first)

      // Written another way, it is the same call.
      const second = entry.mount<Row>(api, () => ({ url: '/todos' }), {
        staleTime: 60_000,
        initial: undefined,
      })
      expect(second.seen[0]!.current).toEqual({ at: '/todos', n: 1 })
      expect(second.seen.some((seen) => seen.current === undefined)).toBe(false)
      await idle(second)
      expect(gets()).toBe(1)

      // A call of the client is known as well.
      await api('/users/1')
      const third = entry.mount<Row>(api, () => '/users/1')
      expect(third.seen[0]!.current).toEqual({ at: '/users/1', n: 2 })
      for (const view of [first, second, third]) view.unmount()
    })

    it('does not show a later query an answer that is not cached', async () => {
      const { api } = setup()
      const entry = make()
      const first = entry.mount<Row>(api, () => ({ url: '/todos', cache: false }))
      await idle(first)
      const second = entry.mount<Row>(api, () => ({ url: '/todos', cache: false }))
      expect(second.seen[0]).toEqual({ current: undefined, loading: true, error: undefined })
      expect((await idle(second)).current).toEqual({ at: '/todos', n: 2 })
      first.unmount()
      second.unmount()
    })

    it('shows an answer of the server at its first read, and asks nothing while the page hydrates', async () => {
      const server = setup()
      await server.api('/warm')
      await server.api('/todos')
      await server.api('/users/1', { query: { full: true } })
      const carried = JSON.parse(JSON.stringify(server.api.dehydrate()))

      const { api, gets } = setup()
      api.hydrate(carried)
      const entry = make()
      const todos = entry.mount<Row>(api, () => '/todos')
      const user = entry.mount<Row>(api, () => ({ url: '/users/1', query: { full: true } }))
      // Two queries of one answer: neither asks.
      const twice = entry.mount<Row>(api, () => '/todos')
      expect(todos.seen[0]).toEqual({ current: { at: '/todos', n: 2 }, loading: false, error: undefined })
      expect(user.seen[0]).toEqual({
        current: { at: '/users/1?full=true', n: 3 },
        loading: false,
        error: undefined,
      })
      expect(twice.seen[0]).toEqual(todos.seen[0])
      await tick()
      await tick()
      expect(gets()).toBe(0)
      for (const view of [todos, user, twice]) {
        expect(view.seen.every((seen) => !seen.loading && seen.current !== undefined)).toBe(true)
      }

      // After that the usual rules: a drop is heard, and it is fetched.
      await api.invalidate('/todos')
      await vi.waitFor(() => expect(todos.last.current).toEqual({ at: '/todos', n: 1 }))
      await vi.waitFor(() => expect(twice.last.current).toEqual({ at: '/todos', n: 1 }))
      expect(gets()).toBe(1)
      expect(user.last.current).toEqual({ at: '/users/1?full=true', n: 3 })
      for (const view of [todos, user, twice]) view.unmount()
    })

    it('shows an answer of the server that comes while it is read', async () => {
      const server = setup()
      const { api, gets } = setup()
      const view = make().mount<Row>(api, () => '/todos')
      await idle(view)
      expect(gets()).toBe(1)

      await server.api('/todos')
      await server.api('/todos', { cache: 'reload' })
      api.hydrate(server.api.dehydrate())
      await vi.waitFor(() => expect(view.last.current).toEqual({ at: '/todos', n: 2 }))
      await tick()
      expect(gets()).toBe(1)
      expect(view.last.loading).toBe(false)
      view.unmount()
    })

    it('asks again after `refetchInterval`, until a function says no or nobody reads', async () => {
      const { api, gets } = setup()
      const entry = make()
      const done = entry.mount<Row>(api, () => '/jobs', {
        refetchInterval: (data: Row | undefined) => (data && data.n >= 3 ? false : 5),
      })
      await vi.waitFor(() => expect(done.last.current).toEqual({ at: '/jobs', n: 3 }))
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(gets()).toBe(3)
      done.unmount()

      const forever = entry.mount<Row>(api, () => '/todos', { refetchInterval: 5, staleTime: 60_000 })
      await vi.waitFor(() => expect(gets()).toBeGreaterThan(6))
      forever.unmount()
      await new Promise((resolve) => setTimeout(resolve, 20))
      const after = gets()
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(gets()).toBe(after)
    })

    it('shows what `select` gives, keeps the same object, and writes the whole answer', async () => {
      const { api, server } = setup()
      server.same = true
      const entry = make()
      const take = entry.state(1)
      type List = { at: string; list: unknown[] }
      const view = entry.mount<unknown[]>(api, () => '/todos', {
        initial: [],
        staleTime: 60_000,
        select: (data: unknown) => (data as List).list.slice(0, take.get()),
      })
      expect(view.seen[0]!.current).toEqual([])
      expect((await idle(view)).current).toEqual([1])
      const first = view.last.current
      await view.query.refetch()
      expect(view.last.current).toBe(first)
      take.set(2)
      expect(view.last.current).toEqual([1, { two: 2 }])
      await view.query.set({ at: '/todos', list: [3] } as never)
      expect(view.last.current).toEqual([3])
      expect(await view.query.load()).toEqual([3])
      view.unmount()
    })

    it('takes a function of the old value in `set`, one after another', async () => {
      const { api } = setup()
      const view = make().mount<Row>(api, () => '/todos', { staleTime: 60_000 })
      await idle(view)
      const more = (old: Row | undefined) => ({ at: old!.at, n: old!.n + 10 })
      await Promise.all([view.query.set(more), view.query.set(more)])
      expect(view.last.current).toEqual({ at: '/todos', n: 21 })
      expect((await api.peek<Row>('/todos'))!.data).toEqual({ at: '/todos', n: 21 })
      await view.query.set(() => undefined)
      expect(view.last.current).toEqual({ at: '/todos', n: 21 })
      view.unmount()
    })

    it('says when the answer is old, and when it was stored', async () => {
      const { api, hold } = setup()
      const entry = make()
      const page = entry.state(1)
      const view = entry.mount<Row>(api, () => `/todos?page=${page.get()}`, { keepPrevious: true })
      expect(view.query.storedAt).toBeUndefined()
      const before = Date.now()
      await idle(view)
      expect(view.query.stale).toBe(false)
      expect(view.query.storedAt).toBeGreaterThanOrEqual(before)

      let open = hold()
      const dropped = api.invalidate('/todos')
      await vi.waitFor(() => expect(view.query.stale).toBe(true))
      open()
      await dropped
      await idle(view)
      expect(view.query.stale).toBe(false)

      open = hold()
      page.set(2)
      expect(view.query.stale).toBe(true)
      open()
      await idle(view)
      expect(view.query.stale).toBe(false)
      view.unmount()
    })

    it('shows the value of `change` at once, and the one before when the write fails', async () => {
      const { api } = setup()
      const view = make().mount<Row>(api, () => '/todos')
      await idle(view)

      let finish = () => {}
      const written = view.query.change(
        (old) => ({ at: old!.at, n: 100 }),
        () => new Promise<string>((resolve) => (finish = () => resolve('saved'))),
      )
      await vi.waitFor(() => expect(view.last.current).toEqual({ at: '/todos', n: 100 }))
      finish()
      expect(await written).toBe('saved')

      const seen = view.seen.length
      const refused = new Error('refused')
      await expect(view.query.change({ at: '/todos', n: 200 }, () => Promise.reject(refused))).rejects.toBe(
        refused,
      )
      // The value before is back, and then the server is asked.
      await vi.waitFor(() => expect(view.last.current).toEqual({ at: '/todos', n: 2 }))
      const shown = view.seen.slice(seen).map((read) => read.current?.n)
      expect(shown.indexOf(200)).toBeLessThan(shown.indexOf(100))
      view.unmount()
    })

    it('goes back to what was saved when two changes that overlap both fail', async () => {
      const { api, server } = setup()
      const view = make().mount<Row>(api, () => '/todos')
      await idle(view)
      // The network is down, so nothing but the rollback says what is shown.
      server.fail = true
      const fail: (() => void)[] = []
      const send = () => new Promise<never>((_, reject) => fail.push(() => reject(new Error('refused'))))
      const one = view.query.change({ at: '/todos', n: 100 }, send)
      const two = view.query.change({ at: '/todos', n: 200 }, send)
      await vi.waitFor(() => expect(view.last.current).toEqual({ at: '/todos', n: 200 }))
      await vi.waitFor(() => expect(fail).toHaveLength(2))
      fail[0]!()
      await expect(one).rejects.toThrow('refused')
      fail[1]!()
      await expect(two).rejects.toThrow('refused')
      await idle(view)
      expect(view.last.current).toEqual({ at: '/todos', n: 1 })
      view.unmount()
    })

    it('puts nothing back when a change fails after a drop', async () => {
      const { api } = setup()
      const view = make().mount<Row>(api, () => '/todos')
      await idle(view)
      let fail = () => {}
      const written = view.query.change(
        { at: '/todos', n: 100 },
        () => new Promise<never>((_, reject) => (fail = () => reject(new Error('refused')))),
      )
      await vi.waitFor(() => expect(view.last.current).toEqual({ at: '/todos', n: 100 }))
      // Everything is dropped, as when another visitor signs in, and the query loads again.
      await api.invalidate()
      await vi.waitFor(() => expect(view.last.current).toEqual({ at: '/todos', n: 2 }))
      const from = view.seen.length
      fail()
      await expect(written).rejects.toThrow('refused')
      await vi.waitFor(() => expect(view.last.current).toEqual({ at: '/todos', n: 3 }))
      // The value from before the drop is never shown again.
      expect(view.seen.slice(from).some((read) => read.current?.n === 1)).toBe(false)
      view.unmount()
    })

    it('shows an answer of the server that was fetched long ago, and asks for it again', async () => {
      const server = setup()
      await server.api('/todos')
      const carried = JSON.parse(JSON.stringify(server.api.dehydrate()))
      for (const answer of carried.answers) answer.at -= 3 * 24 * 3600 * 1000

      const { api, gets } = setup()
      api.hydrate(carried)
      const view = make().mount<Row>(api, () => '/todos')
      // What the HTML of the page has, at the first read.
      expect(view.seen[0]!.current).toEqual({ at: '/todos', n: 1 })
      await vi.waitFor(() => expect(gets()).toBe(1))
      await idle(view)
      expect(view.last.current).toEqual({ at: '/todos', n: 1 })
      expect(view.query.stale).toBe(false)
      view.unmount()
    })

    it('gives the state of a write', async () => {
      const { api } = setup()
      let fail = false
      const view = make().action<string, string>(api, async (title) => {
        await api.post('/todos', { title })
        if (fail) throw new Error('no')
        return title
      })
      expect(view.seen.at(-1)).toEqual({ pending: false, error: undefined })
      const run = view.action.run('a')
      expect(view.seen.at(-1)).toEqual({ pending: true, error: undefined })
      expect(await run).toBe('a')
      expect(view.seen.at(-1)).toEqual({ pending: false, error: undefined })
      fail = true
      expect(await view.action.run('b')).toBeUndefined()
      expect(view.seen.at(-1)).toEqual({ pending: false, error: new Error('no') })
      view.unmount()
    })

    it('keeps the same object when a refetch brings the same', async () => {
      const { api, gets, server } = setup()
      server.same = true
      const view = make().mount<{ at: string; list: unknown[] }>(api, () => '/todos')
      const before = (await idle(view)).current
      expect(before).toEqual({ at: '/todos', list: [1, { two: 2 }] })
      await view.query.refetch()
      expect(gets()).toBe(2)
      expect(view.last.current).toBe(before)

      server.same = false
      await view.query.refetch()
      expect(view.last.current).not.toBe(before)
      view.unmount()
    })
  })
}
