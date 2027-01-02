import { describe, expect, it, vi } from 'vitest'
import {
  type Client,
  type ClientOptions,
  createClient,
  type GetbyError,
  memoryStore,
  readEvents,
  type ServerEvent,
  type Store,
} from '../src/index.js'
import type { Fetch } from '../src/network.js'
import type {
  Action,
  OpenStream,
  Query,
  QueryOptions,
  QuerySource,
  SelectOptions,
  Stream,
  StreamOptions,
} from '../src/reactive.js'

/**
 * The cases that the query of every entry has to pass: `getby.js/svelte`, and each one that comes.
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
  /** Makes a stream and reads `current`, `pending` and `error` where reads are followed. */
  stream<I, P, V>(api: Client, open: OpenStream<I, P>, options?: StreamOptions<P, V>): MountedStream<I, V>
}

/** What a read of a stream saw. */
export interface SeenStream<V> {
  current: V
  pending: boolean
  error: unknown
}

export interface MountedStream<I, V> {
  stream: Pick<Stream<I, V>, 'run' | 'stop' | 'reset'>
  /** What each read saw, after the framework has done what was waiting. */
  readonly seen: SeenStream<V>[]
  /** The component goes: nothing reads the stream any more. */
  unmount(): void
}

/** The `stream` of an entry, as a harness calls it: the types are tested where they are written. */
export type AnyStream = <I, P, V>(
  api: Client,
  open: OpenStream<I, P>,
  options?: StreamOptions<P, V> & { injector?: never },
) => Stream<I, V>

export type Options<T> = QueryOptions<T> | SelectOptions<T, unknown>

export interface MountedAction<I, O> {
  action: Pick<Action<I, O>, 'run' | 'reset'>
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
  query: Pick<
    Query<T>,
    'refetch' | 'invalidate' | 'set' | 'load' | 'change' | 'stop' | 'clear' | 'stale' | 'storedAt'
  >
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
  const server = {
    fail: false,
    same: false,
    gate: undefined as Promise<void> | undefined,
    /** Every `GET` is refused with this status, and a body and a header that are the visitor's. */
    refuse: undefined as number | undefined,
  }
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
    if (server.refuse !== undefined) {
      return Response.json(
        { secret: 'of-the-visitor' },
        { status: server.refuse, headers: { 'x-whose': 'ada' } },
      )
    }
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

/** One answer of the chat: what the test sends is what one read of the network brings. */
export interface Call {
  question: string
  /** The reader left, or the request was aborted. */
  closed: boolean
  /** One read with an event for each text. */
  send(...texts: string[]): void
  end(): void
  /** The connection is lost. */
  cut(): void
}

/**
 * A chat as a browser has it: `POST /chat` answers with an event stream that the test writes, and
 * with `refuse` with a `429`. `open` and `text` are what an app gives to `stream`.
 */
export function chat() {
  const calls: Call[] = []
  const server = { refuse: false }
  const encoder = new TextEncoder()
  const fetch: Fetch = async (request) => {
    if (server.refuse) return Response.json({ message: 'busy' }, { status: 429 })
    const { question } = (await request.json()) as { question: string }
    let out!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        out = controller
      },
      cancel: () => {
        call.closed = true
      },
    })
    const quiet = (act: () => void) => {
      try {
        act()
      } catch {
        // The stream is closed already.
      }
    }
    const call: Call = {
      question,
      closed: false,
      send: (...texts) =>
        quiet(() =>
          out.enqueue(encoder.encode(texts.map((text) => `data: ${JSON.stringify({ text })}\n\n`).join(''))),
        ),
      end: () => quiet(() => out.close()),
      cut: () => quiet(() => out.error(new TypeError('terminated'))),
    }
    request.signal.addEventListener('abort', () => {
      call.closed = true
      quiet(() => out.error(request.signal.reason))
    })
    calls.push(call)
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
  }
  const api = createClient({ baseURL: 'http://test', fetch, cache: { shared: false }, invalidates: false })
  const open = async (question: string, signal: AbortSignal) =>
    readEvents(await api.post('/chat', { question }, { signal }))
  const text = {
    initial: '',
    reduce: (so: string, event: { data: string }) => so + (JSON.parse(event.data) as { text: string }).text,
  }
  /** The call for a question, once the server has it. */
  const call = async (question: string) =>
    vi.waitFor(
      () => {
        const found = calls.find((one) => one.question === question)
        expect(found).toBeDefined()
        return found!
      },
      { interval: 1 },
    )
  return { api, calls, server, open, text, call }
}

/** Waits until a read of a stream has seen this. */
const sees = <V>(view: MountedStream<unknown, V>, read: Partial<SeenStream<V>>) =>
  vi.waitFor(() => expect(view.seen.at(-1)).toMatchObject(read), { interval: 1 })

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

    it('asks again when the network returns, with `refetchOnReconnect`', async () => {
      const window = new EventTarget()
      vi.stubGlobal('addEventListener', window.addEventListener.bind(window))
      vi.stubGlobal('removeEventListener', window.removeEventListener.bind(window))
      try {
        const { api, gets } = setup()
        const view = make().mount<Row>(api, () => '/todos', { refetchOnReconnect: true })
        await idle(view)
        window.dispatchEvent(new Event('online'))
        await vi.waitFor(() => expect(view.last.current).toEqual({ at: '/todos', n: 2 }), { interval: 1 })
        await idle(view)
        view.unmount()
        expect(gets()).toBe(2)
      } finally {
        vi.unstubAllGlobals()
      }
    })

    it('begins with nothing after a drop that came while nobody read, and with what was not dropped', async () => {
      const { api } = setup()
      for (const path of ['/todos', '/users']) {
        const view = make().mount<Row>(api, () => path)
        await idle(view)
        view.unmount()
      }
      await api.invalidate('/todos')
      const todos = make().mount<Row>(api, () => '/todos')
      const users = make().mount<Row>(api, () => '/users')
      expect([todos.seen[0]!.current, users.seen[0]!.current]).toEqual([undefined, { at: '/users', n: 2 }])
      await idle(todos)
      await idle(users)
      todos.unmount()
      users.unmount()
    })

    it('begins with nothing when it was left before the answer after a drop', async () => {
      const { api, hold } = setup()
      const view = make().mount<Row>(api, () => '/todos')
      await idle(view)
      const open = hold()
      await api.invalidate('/todos')
      view.unmount()
      open()
      const next = make().mount<Row>(api, () => '/todos')
      expect(next.seen[0]!.current).toBeUndefined()
      await idle(next)
      next.unmount()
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

    it('shows what `api.set` wrote while a drop right after it has the server asked', async () => {
      const { api, gets, hold } = setup()
      const view = make().mount<Row>(api, () => '/todos')
      await idle(view)
      const open = hold()
      await api.set('/todos', { at: 'by hand', n: 0 })
      await api.invalidate('/todos')
      await vi.waitFor(() => expect(gets()).toBe(2))
      await vi.waitFor(() => expect(view.last.current).toEqual({ at: 'by hand', n: 0 }))
      expect(view.last.loading).toBe(true)

      // Again, while the request of the first drop still runs.
      await api.set('/todos', { at: 'by hand', n: -1 })
      await api.invalidate('/todos')
      await vi.waitFor(() => expect(gets()).toBe(3))
      await vi.waitFor(() => expect(view.last.current).toEqual({ at: 'by hand', n: -1 }))
      expect(view.last.loading).toBe(true)

      // The server has the last word.
      open()
      await vi.waitFor(() => expect(view.last.current).toEqual({ at: '/todos', n: 3 }))
      expect(view.last.loading).toBe(false)
      view.unmount()
    })

    it('with `finish` a request goes on without readers, and the next one has its answer', async () => {
      const cache = { staleTime: 60_000 }
      const { api, requests, gets, hold } = setup()
      for (const finish of [false, true]) {
        const before = gets()
        const open = hold()
        const view = make().mount<Row>(api, () => `/me?${finish}`, { ...cache, finish })
        await vi.waitFor(() => expect(gets()).toBe(before + 1))
        view.unmount()
        await tick()
        expect(requests.at(-1)!.signal.aborted).toBe(!finish)
        open()
        await tick()
        const again = make().mount<Row>(api, () => `/me?${finish}`, { ...cache, finish })
        await idle(again)
        expect(gets()).toBe(before + (finish ? 1 : 2))
        // What is asked for anew takes the place of the one before, also with it.
        const closed = hold()
        void again.query.refetch()
        await vi.waitFor(() => expect(gets()).toBe(before + (finish ? 2 : 3)))
        again.query.stop()
        await vi.waitFor(() => expect(requests.at(-1)!.signal.aborted).toBe(true))
        closed()
        again.unmount()
      }
    })

    it('`clear()` shows nothing at once, and asks again while it is read', async () => {
      const { api, server, gets } = setup()
      const view = make().mount<Row>(api, () => '/me')
      await idle(view)
      server.refuse = 401
      // Who signs out: a drop alone goes on showing the data, beside the error of the next request.
      await api.invalidate()
      await idle(view)
      expect(view.last).toMatchObject({ current: { at: '/me' }, error: { status: 401 } })
      view.query.clear()
      await vi.waitFor(() => expect(view.last).toMatchObject({ current: undefined, loading: true }))
      expect(view.last.error).toBeUndefined()
      await idle(view)
      expect(view.last).toMatchObject({ current: undefined, error: { status: 401 } })
      expect(gets()).toBe(3)
      // Nobody reads it: it asks for nothing, and what it remembered is gone.
      view.unmount()
      view.query.clear()
      await tick()
      expect(gets()).toBe(3)
    })

    it('`clear()` ends the request that runs, and of a query that was stopped asks for nothing', async () => {
      const { api, requests, gets, hold } = setup()
      const view = make().mount<Row>(api, () => '/me', { initial: { at: 'initial', n: 0 } })
      await idle(view)
      const open = hold()
      void view.query.refetch()
      await vi.waitFor(() => expect(gets()).toBe(2))
      view.query.clear()
      await vi.waitFor(() => expect(requests[1]!.signal.aborted).toBe(true))
      open()
      expect((await idle(view)).current?.at).toBe('/me')
      view.query.stop()
      const before = gets()
      view.query.clear()
      await vi.waitFor(() => expect(view.last.current?.at).toBe('initial'))
      await tick()
      expect([gets(), view.last.loading]).toEqual([before, false])
      view.unmount()
    })

    it('says that it loads only when it asks: not of an answer that is kept and fresh', async () => {
      const { api, gets, hold } = setup()
      const options = { staleTime: 60_000 }
      const first = make().mount<Row>(api, () => '/todos', options)
      await idle(first)
      first.unmount()
      const again = make().mount<Row>(api, () => '/todos', options)
      await tick()
      await tick()
      expect(again.seen.filter((seen) => seen.loading || !seen.current)).toEqual([])
      again.unmount()
      // Dropped while nobody read: it is asked for, and says so.
      await api.invalidate('/todos')
      const open = hold()
      const third = make().mount<Row>(api, () => '/todos', options)
      await vi.waitFor(() => expect(gets()).toBe(2))
      expect(third.last.loading).toBe(true)
      open()
      expect((await idle(third)).current?.n).toBe(2)
      third.unmount()
    })

    it('says that it loads when the store has lost what the page still knows', async () => {
      let kept = memoryStore()
      const store: Store = {
        get: (...given) => kept.get(...given),
        set: (...given) => kept.set(...given),
        delete: (...given) => kept.delete(...given),
        deleteTags: (...given) => kept.deleteTags(...given),
        claim: (...given) => kept.claim(...given),
      }
      const { api, gets, hold } = setup({ cache: { shared: false, store } })
      const options = { staleTime: 60_000 }
      const first = make().mount<Row>(api, () => '/todos', options)
      await idle(first)
      first.unmount()
      kept = memoryStore()
      const open = hold()
      const again = make().mount<Row>(api, () => '/todos', options)
      await vi.waitFor(() => expect(gets()).toBe(2))
      expect(again.last).toMatchObject({ current: { n: 1 }, loading: true })
      open()
      expect((await idle(again)).current?.n).toBe(2)
      again.unmount()
    })

    it('does not ask for what was deleted, and asks for the list above', async () => {
      const { api, requests } = setup()
      const one = make().mount<Row>(api, () => '/todos/1')
      const list = make().mount<Row>(api, () => '/todos')
      await Promise.all([idle(one), idle(list)])
      await api.delete('/todos/1')
      await vi.waitFor(() => expect(list.last.current?.n).toBe(4))
      await idle(one)
      expect(one.last.current?.at).toBe('/todos/1')
      expect(
        requests.map((request) => `${request.method} ${new URL(request.url).pathname}`).slice(2),
      ).toEqual(['DELETE /todos/1', 'GET /todos'])
      one.unmount()
      list.unmount()
      // Nothing keeps it: who reads it next asks.
      await api('/todos/1')
      expect(requests).toHaveLength(5)
    })

    it('does not ask for what the `update` of a write has written', async () => {
      const { api, gets } = setup()
      const list = make().mount<Row>(api, () => '/todos')
      const other = make().mount<Row>(api, () => '/todos?done=1')
      await Promise.all([idle(list), idle(other)])
      await api.post('/todos', {}, { update: () => api.set('/todos', { at: 'by hand', n: 0 }) })
      await vi.waitFor(() => expect(other.last.current?.n).toBe(4))
      await idle(list)
      expect(list.last.current).toEqual({ at: 'by hand', n: 0 })
      expect(gets()).toBe(3)
      list.unmount()
      other.unmount()
    })

    it('asks the server after a drop right after an `api.set` that was not awaited', async () => {
      const { api, gets } = setup()
      const view = make().mount<Row>(api, () => '/todos')
      await idle(view)
      void api.set('/todos', { at: 'by hand', n: 0 })
      await api.invalidate('/todos')
      await vi.waitFor(() => expect(view.last.current).toEqual({ at: '/todos', n: 2 }))
      expect(gets()).toBe(2)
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

    it('shows what the server was refused at its first read, the status alone, and asks nothing', async () => {
      const server = setup()
      server.server.refuse = 404
      await server.api('/todos/9').catch(() => {})
      const carried = JSON.parse(JSON.stringify(server.api.dehydrate()))
      expect(carried).toEqual({
        v: 1,
        answers: [],
        failures: [{ name: expect.any(String), url: '/todos/9', status: 404, at: expect.any(Number) }],
      })
      // Nothing of the answer but its status: no body, no header.
      expect(JSON.stringify(carried)).not.toMatch(/of-the-visitor|ada/)

      const { api, gets } = setup()
      api.hydrate(carried)
      const view = make().mount<Row>(api, () => '/todos/9')
      expect(view.seen[0]).toMatchObject({ current: undefined, loading: false })
      expect(view.seen[0]!.error).toMatchObject({ kind: 'http', status: 404, data: undefined })
      await tick()
      await tick()
      expect(gets()).toBe(0)
      expect(view.seen.every((seen) => !seen.loading && (seen.error as GetbyError).status === 404)).toBe(true)

      // After that the usual rules: a drop is heard, and it is asked for.
      await api.invalidate('/todos')
      await vi.waitFor(() => expect(view.last.current).toEqual({ at: '/todos/9', n: 1 }))
      expect(view.last.error).toBeUndefined()
      expect(gets()).toBe(1)
      view.unmount()
    })

    it('is not handed a `401` or a failure that may pass, and asks for it', async () => {
      for (const status of [401, 408, 429, 500, 503]) {
        const server = setup()
        server.server.refuse = status
        await server.api('/todos/9').catch(() => {})
        const carried = server.api.dehydrate()
        expect(carried).toEqual({ v: 1, answers: [] })

        const { api, gets } = setup()
        // Nor does it take one from a page that says so.
        api.hydrate({ ...carried, failures: [{ name: 'x', url: '/todos/9', status }] })
        api.hydrate({ v: 1, answers: [], failures: [{ name: 5, url: '/todos/9', status: 404 }] } as never)
        const view = make().mount<Row>(api, () => '/todos/9')
        expect(view.seen[0]!.error).toBeUndefined()
        expect((await idle(view)).current).toEqual({ at: '/todos/9', n: 1 })
        expect(gets()).toBe(1)
        view.unmount()
      }
    })

    it('gives a failure of the server to `mapError`, as one of its own calls', async () => {
      class Gone extends Error {
        constructor(readonly status: number | undefined) {
          super('gone')
        }
      }
      const options = { mapError: (error: unknown) => new Gone((error as GetbyError).status) }
      const server = setup(options)
      server.server.refuse = 410
      await server.api('/todos/9').catch(() => {})

      const { api, gets } = setup(options)
      api.hydrate(server.api.dehydrate())
      const view = make().mount<Row>(api, () => '/todos/9')
      expect(view.seen[0]!.error).toBeInstanceOf(Gone)
      expect(view.seen[0]!.error).toMatchObject({ status: 410 })
      await tick()
      expect(gets()).toBe(0)
      view.unmount()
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

    it('sends one request at each `refetchInterval` of several queries of one address', async () => {
      const { api, gets, hold } = setup()
      const entry = make()
      const options = { refetchInterval: 60 }
      const views = [1, 2, 3].map(() => entry.mount<Row>(api, () => '/todos', options))
      for (const view of views) await idle(view)
      expect(gets()).toBe(1)
      const open = hold()
      await vi.waitFor(() => expect(gets()).toBe(2))
      // The others are due while that request runs.
      await new Promise((resolve) => setTimeout(resolve, 20))
      open()
      for (const view of views) {
        await vi.waitFor(() => expect(view.last).toMatchObject({ current: { n: 2 }, loading: false }))
      }
      expect(gets()).toBe(2)
      for (const view of views) view.unmount()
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

    it('hears and asks nothing after `stop()`, and keeps what it shows until it is asked by hand', async () => {
      const { api, requests, gets } = setup()
      const entry = make()
      const id = entry.state<number | undefined>(7)
      const source = () => (id.get() === undefined ? null : `/todos/${id.get()}`)
      const view = entry.mount<Row>(api, source, { staleTime: 60_000, refetchInterval: 20 })
      const list = entry.mount<Row>(api, () => '/todos', { staleTime: 60_000 })
      await idle(view)
      await idle(list)
      const shown = view.last.current
      const before = gets()

      // As a page does that deletes what it shows, and then leads to another one.
      view.query.stop()
      await api.delete('/todos/7')
      await vi.waitFor(() => expect(gets()).toBe(before + 1))
      expect((await idle(list)).current?.at).toBe('/todos')
      await api.set('/todos/7', { at: 'by hand', n: 0 })
      await api.invalidate()
      id.set(undefined)
      id.set(8)
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(view.last).toEqual({ current: shown, loading: false, error: undefined })
      expect(view.query.stale).toBe(false)
      expect(requests.filter((one) => /todos\/\d/.test(one.url) && one.method === 'GET')).toHaveLength(1)

      // By hand it goes over to the source of now, and hears again.
      await view.query.load()
      expect((await idle(view)).current?.at).toBe('/todos/8')
      const asked = gets()
      await api.invalidate('/todos/8')
      await vi.waitFor(() => expect(gets()).toBeGreaterThan(asked))
      view.unmount()
      list.unmount()
    })

    it('`stop()` ends the request that runs, and what comes for it is not shown', async () => {
      const { api, requests, gets, hold } = setup()
      const view = make().mount<Row>(api, () => '/todos/7')
      await idle(view)
      const open = hold()
      void view.query.refetch()
      await vi.waitFor(() => expect(gets()).toBe(2))
      view.query.stop()
      expect(requests[1]!.signal.aborted).toBe(true)
      expect(view.last).toEqual({ current: { at: '/todos/7', n: 1 }, loading: false, error: undefined })
      open()
      await tick()
      await tick()
      expect(view.last.current).toEqual({ at: '/todos/7', n: 1 })
      // The delete was refused: the page goes on.
      await view.query.refetch()
      expect((await idle(view)).current).toEqual({ at: '/todos/7', n: 3 })
      view.unmount()
    })

    it('`stop()` before the first answer: nothing is asked, and `loading` ends', async () => {
      const { api, gets } = setup()
      const view = make().mount<Row>(api, () => '/todos/7')
      view.query.stop()
      await tick()
      expect(view.last).toEqual({ current: undefined, loading: false, error: undefined })
      expect(gets()).toBe(0)
      view.unmount()
    })

    it('shows no answer of a call that was sent as another account, kept, running or handed over', async () => {
      // As the client of a request on a server: a call without a cookie gets the visitor's below the cache.
      const asked: string[] = []
      let hold: Promise<void> | undefined
      const fetch: Fetch = async (request) => {
        const who = request.headers.get('cookie') ?? 'ann'
        asked.push(who)
        await hold
        return Response.json({ at: who, n: 0 })
      }
      const make1 = () =>
        createClient({ baseURL: 'http://test', fetch, cache: { shared: false, staleTime: 60_000 } })
      const other = { headers: { cookie: 'bob' } }

      // Kept before the query asks.
      const kept = make1()
      expect(await kept('/me', other)).toMatchObject({ at: 'bob' })
      expect(JSON.stringify(kept.dehydrate())).not.toContain('bob')
      const first = make().mount<Row>(kept, () => '/me')
      expect(first.last.current).toBeUndefined()
      expect((await idle(first)).current?.at).toBe('ann')
      // Stored, dropped and written while the query is read: nothing of it is shown.
      expect(await kept('/me', { ...other, cache: 'reload' })).toMatchObject({ at: 'bob' })
      await kept.set('/me', { at: 'bob by hand', n: 1 }, other)
      await tick()
      expect(first.last.current?.at).toBe('ann')
      expect((await kept.peek<Row>('/me'))?.data.at).toBe('ann')
      // The same account asks again: it has its own.
      expect(await kept('/me', other)).toMatchObject({ at: 'bob by hand' })
      first.unmount()

      // Running while the query asks: each has a request of its own.
      const running = make1()
      let open = () => {}
      hold = new Promise((resolve) => {
        open = resolve
      })
      asked.length = 0
      const theirs = running('/me', other)
      const second = make().mount<Row>(running, () => '/me')
      await vi.waitFor(() => expect(asked).toHaveLength(2))
      open()
      expect(await theirs).toMatchObject({ at: 'bob' })
      expect((await idle(second)).current?.at).toBe('ann')
      expect(second.seen.some((seen) => seen.current?.at === 'bob')).toBe(false)
      second.unmount()
    })

    it('shows no answer of a client of `create()` that is another account, and hears its writes', async () => {
      const asked: string[] = []
      let hold: Promise<void> | undefined
      const fetch: Fetch = async (request) => {
        const who = request.headers.get('authorization') ?? 'ann'
        asked.push(who)
        await hold
        return Response.json({ at: who, n: asked.length })
      }
      const setupOf = () => {
        const api = createClient({
          baseURL: 'http://test',
          fetch,
          cache: { shared: false, staleTime: 60_000 },
        })
        return { api, service: api.create({ headers: () => ({ authorization: 'service' }) }) }
      }

      const kept = setupOf()
      expect(await kept.service('/me')).toMatchObject({ at: 'service' })
      const first = make().mount<Row>(kept.api, () => '/me')
      expect(first.last.current).toBeUndefined()
      expect((await idle(first)).current?.at).toBe('ann')
      // Stored and written while the query is read: nothing of it is shown.
      await kept.service('/me', { cache: 'reload' })
      await kept.service.set('/me', { at: 'service by hand', n: 1 })
      await tick()
      expect(first.last.current?.at).toBe('ann')
      expect(JSON.stringify(kept.api.dehydrate())).not.toContain('service')
      // What it writes makes the page's answer old.
      const before = first.last.current!.n
      await kept.service.post('/me')
      await vi.waitFor(() => expect(first.last.current?.n).toBeGreaterThan(before))
      expect((await idle(first)).current?.at).toBe('ann')
      expect(first.seen.some((seen) => seen.current?.at.startsWith('service'))).toBe(false)
      first.unmount()

      // One whose token is that of another person now: a call gives nothing of the one before, and a query
      // that loads again shows nothing of it from then on, not even with `keepPrevious`.
      const page = setupOf()
      let token = 'bob'
      const person = page.api.create({ headers: () => ({ authorization: token }) })
      const third = make().mount<Row>(person, () => '/me', { keepPrevious: true })
      expect((await idle(third)).current?.at).toBe('bob')
      token = 'carol'
      expect(await person.peek('/me')).toBeUndefined()
      let answered = () => {}
      hold = new Promise((resolve) => {
        answered = resolve
      })
      const both = Promise.all([person<Row>('/me'), third.query.refetch()])
      await vi.waitFor(() => expect(third.last.current).toBeUndefined())
      answered()
      const [ofCarol] = await both
      expect(ofCarol.at).toBe('carol')
      expect((await idle(third)).current?.at).toBe('carol')
      expect(person.known<Row>('/me')?.data.at).toBe('carol')
      third.unmount()

      const running = setupOf()
      let open = () => {}
      hold = new Promise((resolve) => {
        open = resolve
      })
      asked.length = 0
      const theirs = running.service('/me')
      const second = make().mount<Row>(running.api, () => '/me')
      await vi.waitFor(() => expect(asked).toHaveLength(2))
      open()
      expect(await theirs).toMatchObject({ at: 'service' })
      expect((await idle(second)).current?.at).toBe('ann')
      second.unmount()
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

    it('shows what the server was refused long ago, and asks for it again', async () => {
      const server = setup()
      server.server.refuse = 404
      await server.api('/todos/9').catch(() => {})
      const carried = JSON.parse(JSON.stringify(server.api.dehydrate()))
      for (const failure of carried.failures) failure.at -= 3 * 24 * 3600 * 1000

      const { api, gets } = setup()
      api.hydrate(carried)
      const view = make().mount<Row>(api, () => '/todos/9')
      // What the HTML of the page has, at the first read.
      expect(view.seen[0]!.error).toMatchObject({ status: 404 })
      await vi.waitFor(() => expect(gets()).toBe(1))
      expect(await idle(view)).toEqual({
        current: { at: '/todos/9', n: 1 },
        loading: false,
        error: undefined,
      })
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

    it('tells each caller of two writes at once how its own ended, with `throw`', async () => {
      const { api } = setup()
      const ends: Record<string, () => void> = {}
      const view = make().action<string, string>(api, async (title) => {
        await new Promise<void>((resolve) => (ends[title] = resolve))
        if (title === 'bad') throw new Error('no')
        return title
      })
      const bad = view.action.run('bad', { throw: true })
      const good = view.action.run('good', { throw: true })
      const heard = expect(bad).rejects.toThrow('no')
      ends.bad!()
      await heard
      ends.good!()
      expect(await good).toBe('good')
      // What is shown is of the run that was started last, as without the option.
      expect(view.seen.at(-1)).toEqual({ pending: false, error: undefined })

      const last = view.action.run('bad', { throw: true })
      const refused = expect(last).rejects.toThrow('no')
      ends.bad!()
      await refused
      expect(view.seen.at(-1)).toEqual({ pending: false, error: new Error('no') })
      view.unmount()
    })

    it('`reset()` of a write puts its error away, and that of a run that has not ended', async () => {
      const { api } = setup()
      let end!: () => void
      const view = make().action<string, string>(api, async () => {
        await new Promise<void>((resolve) => (end = resolve))
        throw new Error('no')
      })
      const first = view.action.run('a')
      end()
      await first
      expect(view.seen.at(-1)).toEqual({ pending: false, error: new Error('no') })
      view.action.reset()
      expect(view.seen.at(-1)).toEqual({ pending: false, error: undefined })
      const second = view.action.run('a', { throw: true })
      view.action.reset()
      expect(view.seen.at(-1)).toEqual({ pending: true, error: undefined })
      end()
      await expect(second).rejects.toThrow('no')
      expect(view.seen.at(-1)).toEqual({ pending: false, error: undefined })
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

  describe(`the contract of a stream: ${name}`, () => {
    it('shows the parts as they come, with one change for one read, and gives the whole', async () => {
      const { api, open, text, call } = chat()
      const view = make().stream(api, open, text)
      expect(view.seen.at(-1)).toEqual({ current: '', pending: false, error: undefined })
      const run = view.stream.run('hello')
      expect(view.seen.at(-1)).toEqual({ current: '', pending: true, error: undefined })
      const answer = await call('hello')

      let from = view.seen.length
      answer.send('one ', 'two ', 'three ')
      await sees(view, { current: 'one two three ' })
      expect(view.seen.slice(from)).toEqual([{ current: 'one two three ', pending: true, error: undefined }])

      from = view.seen.length
      answer.send('four')
      await sees(view, { current: 'one two three four' })
      expect(view.seen.slice(from)).toHaveLength(1)

      answer.end()
      expect(await run).toEqual({ end: 'done', value: 'one two three four' })
      expect(view.seen.at(-1)).toEqual({ current: 'one two three four', pending: false, error: undefined })
      expect(answer.closed).toBe(false)
      view.unmount()
    })

    it('is a list of the parts without `reduce`', async () => {
      const { api, open, call } = chat()
      const view = make().stream<string, ServerEvent, ServerEvent[]>(api, open)
      expect(view.seen.at(-1)!.current).toEqual([])
      const run = view.stream.run('list')
      const answer = await call('list')
      answer.send('a', 'b')
      answer.end()
      expect((await run).value.map((event) => event.data)).toEqual(['{"text":"a"}', '{"text":"b"}'])
      expect(view.seen.at(-1)!.current).toHaveLength(2)
      view.stream.reset()
      expect(view.seen.at(-1)!.current).toEqual([])
      view.unmount()
    })

    it('ends the run before with a second one, and shows none of its parts', async () => {
      const { api, open, text, call } = chat()
      const view = make().stream(api, open, text)
      const first = view.stream.run('first')
      const old = await call('first')
      old.send('old ')
      await sees(view, { current: 'old ' })

      const second = view.stream.run('second')
      expect(view.seen.at(-1)).toEqual({ current: '', pending: true, error: undefined })
      // The first one resolves with what it had, and its request is over.
      expect(await first).toEqual({ end: 'stopped', value: 'old ' })
      expect(old.closed).toBe(true)
      const from = view.seen.length
      const next = await call('second')
      old.send('late ')
      next.send('new')
      await sees(view, { current: 'new' })
      next.end()
      expect(await second).toEqual({ end: 'done', value: 'new' })
      expect(
        view.seen.slice(from).some((read) => read.current.includes('old') || read.current.includes('late')),
      ).toBe(false)
      expect(view.seen.at(-1)).toEqual({ current: 'new', pending: false, error: undefined })
      view.unmount()
    })

    it('stops: the request ends, and what came stays', async () => {
      const { api, open, text, call } = chat()
      const view = make().stream(api, open, text)
      const run = view.stream.run('long')
      const answer = await call('long')
      answer.send('so far')
      await sees(view, { current: 'so far' })
      view.stream.stop()
      expect(view.seen.at(-1)).toEqual({ current: 'so far', pending: false, error: undefined })
      expect(await run).toEqual({ end: 'stopped', value: 'so far' })
      expect(answer.closed).toBe(true)
      // A part that has come but was not shown yet is in what stays.
      const again = view.stream.run('more')
      const more = await call('more')
      more.send('a', 'b')
      await sees(view, { current: 'ab' })
      more.send('c')
      await tick()
      view.stream.stop()
      expect(await again).toEqual({ end: 'stopped', value: view.seen.at(-1)!.current })
      // A stop with nothing running changes nothing.
      const from = view.seen.length
      view.stream.stop()
      expect(view.seen).toHaveLength(from)
      view.unmount()
    })

    it('resets: the request ends, and `current` is `initial` again', async () => {
      const { api, open, text, call } = chat()
      const view = make().stream(api, open, text)
      const run = view.stream.run('long')
      const answer = await call('long')
      answer.send('so far')
      await sees(view, { current: 'so far' })
      view.stream.reset()
      expect(view.seen.at(-1)).toEqual({ current: '', pending: false, error: undefined })
      expect(await run).toEqual({ end: 'stopped', value: 'so far' })
      expect(answer.closed).toBe(true)
      view.unmount()
    })

    it('keeps what came when the stream fails in the middle, and tries nothing again', async () => {
      const { api, open, text, call, calls, server } = chat()
      const view = make().stream(api, open, text)
      const run = view.stream.run('cut')
      const answer = await call('cut')
      answer.send('half an ')
      await sees(view, { current: 'half an ' })
      answer.cut()
      const cut = await run
      expect(cut).toMatchObject({ end: 'failed', value: 'half an ' })
      const failed = view.seen.at(-1)!
      expect(failed).toMatchObject({ current: 'half an ', pending: false })
      expect(failed.error).toBeInstanceOf(Error)
      // The failure is that run's own, also for who reads no `error`.
      expect(cut).toHaveProperty('error', failed.error)
      await tick()
      expect(calls).toHaveLength(1)

      // A failure before the first part: the status of the route. The next run starts clean.
      server.refuse = true
      expect(await view.stream.run('busy')).toMatchObject({ end: 'failed', value: '' })
      const refused = view.seen.at(-1)!
      expect(refused).toMatchObject({ current: '', pending: false })
      expect((refused.error as GetbyError).status).toBe(429)
      server.refuse = false
      const third = view.stream.run('again')
      expect(view.seen.at(-1)).toEqual({ current: '', pending: true, error: undefined })
      const next = await call('again')
      next.send('whole')
      next.end()
      expect(await third).toEqual({ end: 'done', value: 'whole' })
      expect(view.seen.at(-1)).toEqual({ current: 'whole', pending: false, error: undefined })
      // `reset` takes a failure away too.
      server.refuse = true
      await view.stream.run('busy')
      view.stream.reset()
      expect(view.seen.at(-1)).toEqual({ current: '', pending: false, error: undefined })
      view.unmount()
    })

    it('ends the request when its reader goes', async () => {
      const { api, open, text, call } = chat()
      const view = make().stream(api, open, text)
      const run = view.stream.run('leaving')
      const answer = await call('leaving')
      answer.send('some')
      await sees(view, { current: 'some' })
      view.unmount()
      expect(await run).toEqual({ end: 'stopped', value: 'some' })
      expect(answer.closed).toBe(true)
    })

    it('keeps nothing in the client, and shares nothing with another stream', async () => {
      const { api, open, text, call, calls } = chat()
      const entry = make()
      const view = entry.stream(api, open, text)
      const run = view.stream.run('secret')
      const answer = await call('secret')
      answer.send('for one reader')
      answer.end()
      await run
      expect(JSON.stringify(api.dehydrate())).not.toContain('for one reader')
      expect(await api.peek('/chat', { method: 'POST', body: { question: 'secret' } })).toBeUndefined()
      const other = entry.stream(api, open, text)
      expect(other.seen.at(-1)).toEqual({ current: '', pending: false, error: undefined })
      // The same question is asked again: nothing answers from a memory.
      const second = other.stream.run('secret')
      await vi.waitFor(() => expect(calls).toHaveLength(2))
      other.stream.stop()
      await second
      expect(view.seen.at(-1)!.current).toBe('for one reader')
      view.unmount()
      other.unmount()
    })
  })
}
