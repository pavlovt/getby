import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import {
  type Component,
  computed,
  createSSRApp,
  effectScope,
  h,
  KeepAlive,
  nextTick,
  reactive,
  ref,
  shallowRef,
  watchEffect,
} from 'vue'
import { renderToString } from 'vue/server-renderer'
import { type Client, createClient } from '../src/index.js'
import type { Fetch } from '../src/network.js'
import type { OpenStream, QueryOptions, QuerySource, Stream, StreamOptions } from '../src/reactive.js'
import { action, createTorioki, type Query, query, stream, useClient } from '../src/vue.js'
import { type AnyStream, contract, type Options, type Seen, type SeenStream, setup } from './contract.js'
import { component, mount } from './support/vue.js'

interface Row {
  at: string
  n: number
}

/** A browser, for Vue and for the client: the tests run in Node. */
function browser() {
  vi.stubGlobal('window', {})
  vi.stubGlobal('document', {
    visibilityState: 'visible',
    addEventListener: () => {},
    removeEventListener: () => {},
  })
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

// The cases of every entry, with refs for the state and a component for the reader.
contract('getby.js/vue', () => {
  browser()
  return {
    state<V>(value: V) {
      const held = shallowRef(value)
      return {
        get: () => held.value,
        set(next: V) {
          held.value = next
        },
      }
    },
    mount<T>(api: Client, source: () => QuerySource, options?: Options<T>) {
      let q!: Query<T>
      const seen: Seen<T>[] = []
      const app = mount(
        component(() => {
          q = query<T>(api, source, options as QueryOptions<T>)
          watchEffect(() => seen.push({ current: q.current, loading: q.loading, error: q.error }), {
            flush: 'sync',
          })
          return () => {}
        }),
      )
      return {
        query: q,
        seen,
        get last() {
          return seen.at(-1)!
        },
        unmount: () => app.unmount(),
      }
    },
    action<I, O>(api: Client, write: (input: I) => Promise<O>) {
      let state!: ReturnType<typeof action<Client, I, O>>
      const seen: { pending: boolean; error: unknown }[] = []
      const app = mount(
        component(() => {
          state = action(api, write)
          watchEffect(() => seen.push({ pending: state.pending, error: state.error }), { flush: 'sync' })
          return () => {}
        }),
      )
      return { action: state, seen, unmount: () => app.unmount() }
    },
    stream<I, P, V>(api: Client, open: OpenStream<I, P>, options?: StreamOptions<P, V>) {
      let made!: Stream<I, V>
      const seen: SeenStream<V>[] = []
      const app = mount(
        component(() => {
          made = (stream as AnyStream)(api, open, options)
          watchEffect(() => seen.push({ current: made.current, pending: made.pending, error: made.error }), {
            flush: 'sync',
          })
          return () => {}
        }),
      )
      return { stream: made, seen, unmount: () => app.unmount() }
    },
  }
})

describe('query in Vue', () => {
  beforeEach(browser)
  afterEach(() => vi.unstubAllGlobals())

  it('is lazy, and a read outside a component or a scope starts nothing', async () => {
    const { api, gets } = setup()
    const q = query<Row>(api, () => '/todos')
    expect(q.current).toBeUndefined()
    expect(q.loading).toBe(false)
    await tick()
    expect(gets()).toBe(0)

    const scope = effectScope()
    scope.run(() => watchEffect(() => q.current))
    await vi.waitFor(() => expect(q.current).toEqual({ at: '/todos', n: 1 }), { interval: 1 })
    scope.stop()
  })

  it('is followed while the component that made it lives, also when only a child reads it', async () => {
    const { api, gets, hold, requests } = setup()
    let shown: Row | undefined
    const open = hold()
    const show = ref(true)
    const Child = component(() => () => {
      shown = q.current
    })
    let q!: Query<Row>
    const app = mount({
      setup() {
        q = query<Row>(api, () => '/todos')
        return () => (show.value ? h(Child) : null)
      },
    })
    await vi.waitFor(() => expect(requests).toHaveLength(1))
    // The child goes: the parent still holds the query.
    show.value = false
    await nextTick()
    expect(requests[0]!.signal.aborted).toBe(false)
    open()
    await tick()
    show.value = true
    await nextTick()
    await vi.waitFor(() => expect(shown).toEqual({ at: '/todos', n: 1 }), { interval: 1 })
    app.unmount()
    await api.post('/todos', {})
    await tick()
    expect(gets()).toBe(1)
  })

  it('stops when the last reader goes, and aborts its request', async () => {
    const { api, requests, hold } = setup()
    const q = query<Row>(api, () => '/todos')
    hold()
    const first = effectScope()
    const second = effectScope()
    first.run(() => watchEffect(() => q.current))
    second.run(() => watchEffect(() => q.current))
    await vi.waitFor(() => expect(requests).toHaveLength(1))
    first.stop()
    expect(requests[0]!.signal.aborted).toBe(false)
    second.stop()
    expect(requests[0]!.signal.aborted).toBe(true)
  })

  it('shows a `computed` of the component the data, and follows the refs its source reads', async () => {
    const { api } = setup()
    const id = ref(1)
    let title!: { readonly value: string }
    const app = mount(
      component(() => {
        const q = query<Row>(api, () => `/users/${id.value}`)
        const made = computed(() => q.current?.at ?? (q.loading ? 'loading' : 'nothing'))
        title = made
        return () => made.value
      }),
    )
    await vi.waitFor(() => expect(title.value).toBe('/users/1'), { interval: 1 })
    id.value = 2
    await vi.waitFor(() => expect(title.value).toBe('/users/2'), { interval: 1 })
    app.unmount()
  })

  it('has its own scope as a store of Pinia does, whatever component made the store', async () => {
    const { api, gets } = setup()
    const store = effectScope(true)
    let q!: Query<Row>
    const app = mount(
      component(() => {
        q = store.run(() => query<Row>(api, () => '/todos'))!
        return () => q.current
      }),
    )
    await vi.waitFor(() => expect(gets()).toBe(1), { interval: 1 })
    await tick()
    app.unmount()
    // The store lives on, so the query does: a write is heard, and the list is loaded again.
    await api.post('/todos', {})
    await vi.waitFor(() => expect(gets()).toBe(2), { interval: 1 })
    store.stop()
    await api.post('/todos', {})
    await tick()
    expect(gets()).toBe(2)
  })

  it('is followed for a component that shows a `computed` which a module made, when the first reader goes', async () => {
    const { api, gets } = setup()
    // As a module does: no component and no scope.
    const q = query<Row>(api, () => '/todos')
    const count = computed(() => q.current?.n)
    let shown: number | undefined
    const first = mount(component(() => () => count.value))
    await vi.waitFor(() => expect(gets()).toBe(1), { interval: 1 })
    await tick()
    // It gets the value that the computed has: the query is not read for it.
    const second = mount(
      component(() => () => {
        shown = count.value
      }),
    )
    expect(shown).toBe(1)
    first.unmount()
    await tick()
    await api.post('/todos', {})
    await vi.waitFor(() => expect(shown).toBe(2), { interval: 1 })
    expect(gets()).toBe(2)
    // The last one goes: the next change is asked for by nobody, and the query stops.
    second.unmount()
    await api.post('/todos', {})
    await tick()
    await api.post('/todos', {})
    await tick()
    expect(gets()).toBeLessThanOrEqual(3)
    const after = gets()
    await api.post('/todos', {})
    await tick()
    expect(gets()).toBe(after)
  })

  describe('in a component that `<KeepAlive>` keeps', () => {
    /** Shows `Page` in a `<KeepAlive>` while `on` is true. */
    const keep = (Page: Component) => {
      const on = ref(true)
      const inner = () => (on.value ? h(Page) : null)
      const app = mount({ setup: () => () => h(KeepAlive, null, { default: inner }) })
      return { on, app }
    }

    it('stops while the component is not shown, and asks again when it is', async () => {
      const { api, gets, requests, hold } = setup()
      let shown: number | undefined
      const { on, app } = keep(
        component(() => {
          const q = query<Row>(api, () => '/todos', { refetchInterval: 5 })
          watchEffect(() => q.loading)
          watchEffect(() => q.current, { flush: 'sync' })
          return () => {
            shown = q.current?.n
          }
        }),
      )
      await vi.waitFor(() => expect(shown).toBeGreaterThan(1), { interval: 1 })
      on.value = false
      await nextTick()
      const before = gets()
      await api.post('/todos', {})
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(gets()).toBe(before)

      on.value = true
      await vi.waitFor(() => expect(shown).toBeGreaterThan(before + 1), { interval: 1 })
      // A second time, with a request that runs.
      const open = hold()
      const count = requests.length
      await vi.waitFor(() => expect(requests.length).toBeGreaterThan(count), { interval: 1 })
      on.value = false
      await nextTick()
      expect(requests.at(-1)!.signal.aborted).toBe(true)
      open()
      app.unmount()
      const after = requests.length
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(requests.length).toBe(after)
    })

    it('stops for a child of it that reads, and follows a source that changed in between', async () => {
      const { api, requests } = setup()
      const id = ref(1)
      let shown: string | undefined
      const Child = component(() => {
        const q = query<Row>(api, () => `/users/${id.value}`)
        return () => {
          shown = q.current?.at
        }
      })
      const { on, app } = keep({ setup: () => () => h(Child) })
      await vi.waitFor(() => expect(shown).toBe('/users/1'), { interval: 1 })
      on.value = false
      await nextTick()
      id.value = 2
      await tick()
      expect(requests).toHaveLength(1)
      on.value = true
      await vi.waitFor(() => expect(shown).toBe('/users/2'), { interval: 1 })
      expect(requests).toHaveLength(2)
      app.unmount()
    })

    it('goes on for another reader, and for a store that made it', async () => {
      const { api, gets } = setup()
      const store = effectScope(true)
      const ofStore = store.run(() => query<Row>(api, () => '/todos'))!
      const ofModule = query<Row>(api, () => '/users')
      const { on, app } = keep(component(() => () => [ofStore.current, ofModule.current]))
      const other = mount(component(() => () => ofModule.current))
      await vi.waitFor(() => expect(gets()).toBe(2), { interval: 1 })
      await tick()
      on.value = false
      await nextTick()
      await api.invalidate()
      await vi.waitFor(() => expect(gets()).toBe(4), { interval: 1 })
      await tick()
      // The last one that shows it goes: nobody asks, though the kept component read it too.
      other.unmount()
      await tick()
      await api.invalidate('/users')
      await tick()
      expect(gets()).toBe(4)
      app.unmount()
      store.stop()
    })

    it('leaves a stream alone: an answer goes on while another tab of the page is shown', async () => {
      const { api } = setup()
      let signal!: AbortSignal
      let answer!: Stream<void, string[]>
      const { on, app } = keep(
        component(() => {
          answer = stream(api, async function* (_, given): AsyncGenerator<string> {
            signal = given
            yield 'a'
            await new Promise<void>((resolve) => given.addEventListener('abort', () => resolve()))
          } as OpenStream<void, string>)
          return () => answer.current
        }),
      )
      void answer.run()
      await tick()
      on.value = false
      await tick()
      expect(signal.aborted).toBe(false)
      app.unmount()
      expect(signal.aborted).toBe(true)
    })
  })

  it('is not wrapped by `reactive`, so its data stays what the cache gave', () => {
    const { api } = setup()
    const q = query<Row>(api, () => '/todos')
    expect(reactive({ q }).q).toBe(q)
    const write = action(api, () => 1)
    expect(reactive({ write }).write).toBe(write)
  })

  it('has `current` as `T | undefined`, or `T` with `initial`', () => {
    const { api } = setup()
    expectTypeOf(query<Row>(api, () => '/todos').current).toEqualTypeOf<Row | undefined>()
    expectTypeOf(query<Row[]>(api, () => '/todos', { initial: [] }).current).toEqualTypeOf<Row[]>()
  })
})

describe('torioki/vue on a server', () => {
  afterEach(() => vi.unstubAllGlobals())

  /** A client as a module exports it, which answers with the cookie it was sent. */
  function shared() {
    const requests: Request[] = []
    const fetch: Fetch = async (request) => {
      requests.push(request)
      return Response.json({ cookie: request.headers.get('cookie'), path: new URL(request.url).pathname })
    }
    return { api: createClient({ baseURL: '/api', fetch }), requests }
  }

  const Page = (api: Client) => ({
    setup() {
      const me = query<{ cookie: string; path: string }>(api, () => '/me')
      return () => h('p', me.current?.cookie ?? 'nobody')
    },
  })

  async function render(api: Client, cookie: string) {
    const app = createSSRApp(Page(api))
    const torioki = createTorioki({
      client: api,
      server: { baseURL: 'http://site.test', headers: { cookie } },
    })
    app.use(torioki)
    return { html: await renderToString(app), torioki }
  }

  it('waits for a query of a `setup`, with a client of the app and the visitor of each', async () => {
    const { api, requests } = shared()
    const [ann, bob] = await Promise.all([render(api, 'ann'), render(api, 'bob')])
    expect(ann.html).toBe('<p>ann</p>')
    expect(bob.html).toBe('<p>bob</p>')
    expect(requests.map((request) => request.url).sort()).toEqual([
      'http://site.test/api/me',
      'http://site.test/api/me',
    ])
    expect(ann.torioki.client).not.toBe(api)
    const answers = ann.torioki.client.dehydrate()
    expect(JSON.stringify(answers)).toContain('ann')
    expect(JSON.stringify(answers)).not.toContain('bob')

    // The browser takes the answers, and asks for nothing while it takes the page over.
    browser()
    vi.stubGlobal('location', new URL('http://site.test/'))
    const page = shared()
    page.api.hydrate(answers)
    const scope = effectScope()
    const me = query<{ cookie: string }>(page.api, () => '/me')
    scope.run(() => watchEffect(() => me.current))
    expect(me.current).toEqual({ cookie: 'ann', path: '/api/me' })
    expect(me.loading).toBe(false)
    await tick()
    expect(page.requests).toHaveLength(0)
    scope.stop()
  })

  it('asks for nothing with a client that every visitor shares', async () => {
    const { api, requests } = shared()
    const app = createSSRApp(Page(api))
    expect(await renderToString(app)).toBe('<p>nobody</p>')
    await tick()
    expect(requests).toHaveLength(0)
  })

  it('has `useClient()` in a `setup` for the client of the plugin', async () => {
    const { api } = shared()
    let got: Client | undefined
    let own: Client | undefined
    const app = createSSRApp({
      setup() {
        got = useClient()
        own = useClient(api)
        return () => h('p')
      },
    })
    const torioki = createTorioki({ client: api })
    app.use(torioki)
    await renderToString(app)
    expect(got).toBe(torioki.client)
    expect(own).toBe(torioki.client)
    expect(() => useClient()).toThrow(/createTorioki/)
    expect(useClient(api)).toBe(api)
  })

  /** An API with a list, a page that is not there, and an answer that must not be kept. */
  function varied() {
    const requests: Request[] = []
    const fetch: Fetch = async (request) => {
      requests.push(request)
      const { pathname } = new URL(request.url)
      if (pathname === '/api/gone') return Response.json({ message: 'no' }, { status: 404 })
      if (pathname === '/api/broken') return Response.json({ message: 'later' }, { status: 500 })
      if (pathname === '/api/secret') {
        return Response.json({ name: 'secret' }, { headers: { 'cache-control': 'no-store' } })
      }
      return Response.json({ name: pathname.slice(5) })
    }
    return { api: createClient({ baseURL: '/api', fetch }), requests }
  }

  type Named = { name: string }
  const SOURCES: QuerySource[] = [
    '/kept',
    '/gone',
    '/secret',
    { url: '/token', headers: { authorization: 'Bearer t' } },
    { url: '/scoped', cache: { scope: 'ann' } },
    { url: '/keyed', cache: { key: () => 'k' } },
    { url: '/uncached', cache: false },
    '/broken',
    { url: '/gone', headers: { authorization: 'Bearer t' } },
  ]
  const textOf = (one: Query<Named>) =>
    one.loading ? 'loading' : one.error ? 'failed' : (one.current?.name ?? 'none')
  const Varied = (api: Client) => ({
    setup() {
      const all = SOURCES.map((source) => query<Named>(api, () => source))
      return () => h('p', all.map(textOf).join(' '))
    },
  })

  it('renders only what is handed over: a failure that stays as its status, and no answer that `dehydrate()` leaves out', async () => {
    const { api, requests } = varied()
    const app = createSSRApp(Varied(api))
    const torioki = createTorioki({ client: api, server: { baseURL: 'http://site.test' } })
    app.use(torioki)
    const html = await renderToString(app)
    // Each was asked for, and only the one that the browser gets is in the HTML.
    expect(requests).toHaveLength(SOURCES.length)
    expect(html).toBe('<p>kept failed loading loading loading loading loading loading loading</p>')
    const answers = torioki.client.dehydrate()
    expect(answers.answers.map((one) => one.url)).toEqual(['/api/kept'])
    // The status, and nothing of the answer: not its body, and not a `500` or a call that says whose it is.
    expect(answers.failures).toEqual([
      { name: expect.any(String), url: '/api/gone', status: 404, at: expect.any(Number) },
    ])
    // For the answer of the page: the failure that stays, before the one that may pass.
    expect(torioki.status).toBe(404)

    // The browser shows the same at its first read, before it has asked for anything.
    browser()
    vi.stubGlobal('location', new URL('http://site.test/'))
    const page = varied()
    page.api.hydrate(answers)
    const scope = effectScope()
    let first = ''
    scope.run(() => {
      const all = SOURCES.map((source) => query<Named>(page.api, () => source))
      watchEffect(() => {
        first ||= all.map(textOf).join(' ')
      })
    })
    expect(`<p>${first}</p>`).toBe(html)
    expect(page.requests).toHaveLength(0)
    scope.stop()
  })

  it('has the status for the answer of a page: of a failure that stays, 503 for another, nothing for a 401', async () => {
    const statusOf = async (answer: () => Response | Promise<Response>) => {
      const api = createClient({ baseURL: '/api', fetch: async () => answer() })
      const app = createSSRApp({
        setup() {
          const one = query<Named>(api, () => '/one')
          return () => h('p', textOf(one))
        },
      })
      const torioki = createTorioki({ client: api, server: { baseURL: 'http://site.test' } })
      app.use(torioki)
      await renderToString(app)
      return torioki.status
    }
    expect(await statusOf(() => Response.json({ name: 'a' }))).toBeUndefined()
    expect(await statusOf(() => new Response(null, { status: 410 }))).toBe(410)
    expect(await statusOf(() => new Response(null, { status: 500 }))).toBe(503)
    expect(await statusOf(() => new Response(null, { status: 429 }))).toBe(503)
    expect(await statusOf(() => Promise.reject(new TypeError('offline')))).toBe(503)
    expect(await statusOf(() => new Response(null, { status: 401 }))).toBeUndefined()
    // In a browser there is no page to answer.
    browser()
    expect(createTorioki({ client: createClient() }).status).toBeUndefined()
  })

  it('says `loading` on a server for a query that it does not wait for, as the browser does', async () => {
    const { api, requests } = varied()
    // No plugin: the client of the module serves every visitor.
    const html = await renderToString(createSSRApp(Varied(api)))
    expect(html).toBe('<p>loading loading loading loading loading loading loading loading loading</p>')
    expect(requests).toHaveLength(0)
    const off = createSSRApp({
      setup() {
        const none = query<Named>(api, () => null)
        return () => h('p', textOf(none))
      },
    })
    expect(await renderToString(off)).toBe('<p>none</p>')
  })

  describe('where the server defines `window` and `document`', () => {
    const Me = (api: Client) => ({
      setup() {
        const me = query<{ cookie: string }>(api, () => '/me')
        return () => h('p', me.current?.cookie ?? 'nobody')
      },
    })

    it('gives each visitor a client of its own with `onServer`', async () => {
      // As jsdom or domino leave it: the core takes the client of the module for a browser's.
      browser()
      const { api } = shared()
      expect(() => api.dehydrate()).not.toThrow()
      const serve = async (cookie: string) => {
        const app = createSSRApp(Me(api))
        const torioki = createTorioki({
          client: api,
          server: { baseURL: 'http://site.test', headers: { cookie } },
          onServer: true,
        })
        app.use(torioki)
        return { html: await renderToString(app), torioki }
      }
      const ann = await serve('ann')
      const bob = await serve('bob')
      expect(ann.html).toBe('<p>ann</p>')
      expect(bob.html).toBe('<p>bob</p>')
      expect(JSON.stringify(bob.torioki.client.dehydrate())).not.toContain('ann')
      expect(api.known('/me')).toBeUndefined()
    })

    it('does not fetch with a client that the plugin did not make', async () => {
      browser()
      const { api } = shared()
      const other = shared()
      const app = createSSRApp(Me(other.api))
      app.use(createTorioki({ client: api, onServer: true }))
      expect(await renderToString(app)).toBe('<p>nobody</p>')
      expect(other.requests).toHaveLength(0)
    })

    it('follows a query in a browser that is told so, whatever the globals', async () => {
      const { api, requests } = shared()
      const torioki = createTorioki({ client: api, onServer: false })
      expect(torioki.client).toBe(api)
      browser()
      vi.stubGlobal('location', new URL('http://site.test/'))
      const scope = effectScope()
      const me = query<{ cookie: string | null }>(api, () => '/me')
      scope.run(() => watchEffect(() => me.current))
      await tick()
      expect(requests).toHaveLength(1)
      scope.stop()
    })

    // Last: a `setup` that throws leaves its component as the current one of Vue.
    it('refuses to render with the client of the module when it was taken for a browser', async () => {
      browser()
      const { api, requests } = shared()
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const app = createSSRApp(Me(api))
      app.use(createTorioki({ client: api }))
      await expect(renderToString(app)).rejects.toThrow(/onServer/)
      await expect(renderToString(createSSRApp(Me(api)))).rejects.toThrow(/onServer/)
      expect(requests).toHaveLength(0)
      vi.restoreAllMocks()
    })
  })
})
