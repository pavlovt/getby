// First: the libraries of Angular are compiled when they are loaded.
import '@angular/compiler'
import { computed, createEnvironmentInjector, effect, runInInjectionContext, signal } from '@angular/core'
import { afterAll, afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { action, injectClient, provideTorioki, type Query, query, stream } from '../src/angular.js'
import { type Client, createClient } from '../src/index.js'
import type { OpenStream, QueryOptions, QuerySource, Stream, StreamOptions } from '../src/reactive.js'
import {
  type AnyStream,
  chat,
  contract,
  type Options,
  type Seen,
  type SeenStream,
  setup,
} from './contract.js'
import { application, component, mount, page } from './support/angular.js'

interface Row {
  at: string
  n: number
}

/** A browser, for the client and the queries: the tests run in Node. Angular asks its page too. */
function browser() {
  vi.stubGlobal('window', {})
  vi.stubGlobal('document', Object.assign(page(), { visibilityState: 'visible' }))
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

const app = await application()
afterAll(() => app.destroy())

// The cases of every entry, with signals for the state and a component for the reader. An effect runs
// when the app renders, so what was seen is asked after a tick of the app.
contract('getby.js/angular', () => {
  browser()
  return {
    state<V>(value: V) {
      const held = signal(value)
      return {
        get: () => held(),
        set(next: V) {
          held.set(next)
          app.tick()
        },
      }
    },
    mount<T>(api: Client, source: () => QuerySource, options?: Options<T>) {
      let q!: Query<T>
      const seen: Seen<T>[] = []
      const view = mount(
        app,
        component(() => {
          q = query<T>(api, source, options as QueryOptions<T>)
          effect(() => void seen.push({ current: q.current, loading: q.loading, error: q.error }))
        }),
      )
      return {
        query: q,
        get seen() {
          app.tick()
          return seen
        },
        get last() {
          app.tick()
          return seen.at(-1)!
        },
        unmount: () => view.destroy(),
      }
    },
    action<I, O>(api: Client, write: (input: I) => Promise<O>) {
      let state!: ReturnType<typeof action<Client, I, O>>
      const seen: { pending: boolean; error: unknown }[] = []
      const view = mount(
        app,
        component(() => {
          state = action(api, write)
          effect(() => void seen.push({ pending: state.pending, error: state.error }))
        }),
      )
      return {
        action: state,
        get seen() {
          app.tick()
          return seen
        },
        unmount: () => view.destroy(),
      }
    },
    stream<I, P, V>(api: Client, open: OpenStream<I, P>, options?: StreamOptions<P, V>) {
      let made!: Stream<I, V>
      const seen: SeenStream<V>[] = []
      const view = mount(
        app,
        component(() => {
          made = (stream as unknown as AnyStream)(api, open, options)
          effect(() => void seen.push({ current: made.current, pending: made.pending, error: made.error }))
        }),
      )
      return {
        stream: made,
        get seen() {
          app.tick()
          return seen
        },
        unmount: () => view.destroy(),
      }
    },
  }
})

/** What the `request()` of a typed client, such as Hino's, gives. */
interface Described<T> {
  url: string
  method: string
  headers: Record<string, string>
  '~data'?: T
}

describe('query in Angular', () => {
  beforeEach(browser)
  afterEach(() => vi.unstubAllGlobals())

  /** An injector as a service has it: it lives until it is destroyed. */
  const owner = () => createEnvironmentInjector([], app.injector)

  it('needs an injection context or an `injector`, so a module cannot make one', () => {
    const { api } = setup()
    expect(() => query(api, () => '/todos')).toThrow(/NG0203/)
    expect(() => action(api, () => 1)).toThrow(/NG0203/)
    expect(() => injectClient(api)).toThrow(/NG0203/)
    const injector = owner()
    expect(() => query(api, () => '/todos', { injector })).not.toThrow()
    expect(() => action(api, () => 1, { injector })).not.toThrow()
    injector.destroy()
  })

  it('is lazy, and shows its data in a template, which follows the signals of the source', async () => {
    const { api, gets } = setup()
    const id = signal(1)
    let q!: Query<Row>
    const unread = mount(
      app,
      component(() => {
        query<Row>(api, () => '/never')
      }),
    )
    const view = mount(
      app,
      component(() => {
        q = query<Row>(api, () => `/users/${id()}`)
        return { q }
      }, '{{ q.current?.at ?? (q.loading ? "loading" : "nothing") }}'),
    )
    expect(view.text()).toBe('loading')
    await vi.waitFor(() => expect(view.text()).toBe('/users/1'), { interval: 1 })
    id.set(2)
    await vi.waitFor(() => expect(view.text()).toBe('/users/2'), { interval: 1 })
    expect(gets()).toBe(2)
    view.destroy()
    unread.destroy()
  })

  it('stops when what made it is destroyed, and aborts its request, whoever read it', async () => {
    const { api, requests, hold, gets } = setup()
    hold()
    const injector = owner()
    const q = query<Row>(api, () => '/todos', { injector })
    const first = mount(
      app,
      component(() => ({ q }), '{{ q.current?.n }}'),
    )
    const second = mount(
      app,
      component(() => ({ q }), '{{ q.current?.n }}'),
    )
    await vi.waitFor(() => expect(requests).toHaveLength(1))
    first.destroy()
    second.destroy()
    // A component that only reads it does not own it.
    expect(requests[0]!.signal.aborted).toBe(false)
    injector.destroy()
    expect(requests[0]!.signal.aborted).toBe(true)
    // A read after that gives what is known, and starts nothing.
    expect(q.current).toBeUndefined()
    await tick()
    expect(gets()).toBe(1)
  })

  it('stops with the component that made it', async () => {
    const { api, requests, hold } = setup()
    hold()
    const view = mount(
      app,
      component(() => ({ q: query<Row>(api, () => '/todos') }), '{{ q.current?.n }}'),
    )
    await vi.waitFor(() => expect(requests).toHaveLength(1))
    view.destroy()
    expect(requests[0]!.signal.aborted).toBe(true)
  })

  it('is followed through a `computed` of a module, whichever of its readers goes', async () => {
    const { api, gets } = setup()
    // As a service in the root has it, with a `computed` that is worked out once for all.
    const injector = owner()
    const q = query<Row>(api, () => '/todos', { injector })
    const count = computed(() => q.current?.n)
    const first = mount(
      app,
      component(() => ({ count }), '{{ count() }}'),
    )
    await vi.waitFor(() => expect(first.text()).toBe('1'), { interval: 1 })
    // It gets the value that the computed has: the query is not read for it.
    const second = mount(
      app,
      component(() => ({ count }), '{{ count() }}'),
    )
    expect(second.text()).toBe('1')
    first.destroy()
    await api.post('/todos', {})
    // The third request: the write was the second.
    await vi.waitFor(() => expect(second.text()).toBe('3'), { interval: 1 })
    expect(gets()).toBe(2)
    second.destroy()
    injector.destroy()
    await api.post('/todos', {})
    await tick()
    expect(gets()).toBe(2)
  })

  it('leaves who reads it after its maker is gone with what it knew', async () => {
    const { api, gets } = setup()
    let q!: Query<Row>
    const maker = mount(
      app,
      component(() => {
        q = query<Row>(api, () => '/todos')
        return { q }
      }, '{{ q.current?.n }}'),
    )
    const count = computed(() => q.current?.n)
    const other = mount(
      app,
      component(() => ({ count }), '{{ count() }}'),
    )
    await vi.waitFor(() => expect(other.text()).toBe('1'), { interval: 1 })
    maker.destroy()
    await api.post('/todos', {})
    await tick()
    expect(other.text()).toBe('1')
    expect(gets()).toBe(1)
    other.destroy()
  })

  it('takes the type of a call that a typed client made', async () => {
    type Todo = { id: number; title: string }
    const asked: Request[] = []
    const api = createClient({
      cache: { shared: false },
      fetch: async (request) => {
        asked.push(request)
        return Response.json([{ id: 1, title: 'one' }])
      },
    })
    const describeTodos = (status: string): Described<Todo[]> => ({
      url: `https://a.test/todos?status=${status}`,
      method: 'GET',
      headers: { accept: 'application/json' },
    })
    const injector = owner()
    runInInjectionContext(injector, () => {
      const todos = query(api, () => describeTodos('open'))
      expectTypeOf(todos).toEqualTypeOf<Query<Todo[]>>()
      expectTypeOf(query(api, () => describeTodos('all'), { initial: [] }).current).toEqualTypeOf<Todo[]>()
      expectTypeOf(query(api, () => '/x')).toEqualTypeOf<Query<unknown>>()
      expectTypeOf(query<Todo>(api, () => ({ url: '/x' }))).toEqualTypeOf<Query<Todo>>()
      expectTypeOf(query<Todo>(api, () => '/x', { injector }).current).toEqualTypeOf<Todo | undefined>()
    })
    const todos = query(api, () => describeTodos('open'), { injector })
    expect(await todos.load()).toEqual([{ id: 1, title: 'one' }])
    expect(asked[0]!.url).toBe('https://a.test/todos?status=open')
    expect(asked[0]!.headers.get('accept')).toBe('application/json')
    injector.destroy()
  })

  it('has `injectClient()` for the client of the providers, or else what it is given', async () => {
    const { api } = setup()
    const { api: other } = setup()
    const own = await application([provideTorioki({ client: api })])
    runInInjectionContext(own.injector, () => {
      expect(injectClient()).toBe(api)
      expect(injectClient(api)).toBe(api)
      expect(injectClient(other)).toBe(other)
    })
    expect(() => runInInjectionContext(app.injector, () => injectClient())).toThrow(/provideTorioki/)
    // As the providers of a route: they add their client, and those above stay.
    const route = createEnvironmentInjector([provideTorioki({ client: other })], own.injector)
    runInInjectionContext(route, () => {
      expect(injectClient()).toBe(other)
      expect(injectClient(api)).toBe(api)
    })
    route.destroy()
    own.destroy()
  })
})

describe('stream in Angular', () => {
  beforeEach(browser)
  afterEach(() => vi.unstubAllGlobals())

  it('needs an injection context or an `injector`, and ends its request with it, also when nothing read it', async () => {
    const { api, open, text, call } = chat()
    expect(() => stream(api, open, text)).toThrow(/NG0203/)
    const injector = createEnvironmentInjector([], app.injector)
    const answer = stream(api, open, { ...text, injector })
    expectTypeOf(answer.current).toBeString()
    const run = answer.run('unread')
    const sent = await call('unread')
    sent.send('some')
    // Not by a read: the part has come when the timers have run twice.
    await tick()
    await tick()
    injector.destroy()
    expect(await run).toEqual({ end: 'stopped', value: 'some' })
    expect(sent.closed).toBe(true)
  })
})
