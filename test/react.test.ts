import {
  createElement as h,
  type ReactNode,
  StrictMode,
  Suspense,
  startTransition,
  useEffect,
  useState,
  version,
} from 'react'
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import type { Dehydrated } from '../src/index.js'
import {
  GetbyProvider,
  Hydrate,
  type Query,
  type RunOptions,
  useAction,
  useClient,
  useQuery,
} from '../src/react.js'
import { contract, type Row, setup } from './contract.js'
import { complaints, react, render } from './support/react.js'

// React says on the console what it does not like: a snapshot that is not kept, an update in a render.
afterEach(() => {
  expect(complaints.splice(0)).toEqual([])
})

contract('getby.js/react', () => react())
contract('getby.js/react in StrictMode', () => react(StrictMode))

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** A component that keeps the query of its last render that stayed, and counts its renders. */
function watch<T>(use: () => Query<T>) {
  const seen = { renders: 0, query: undefined as Query<T> | undefined }
  function Watch(): ReactNode {
    const query = use()
    seen.renders++
    useEffect(() => {
      seen.query = query
    })
    return null
  }
  return { seen, Watch }
}

describe.each([
  ['', undefined],
  [' in StrictMode', StrictMode],
] as const)('useQuery%s', (_name, Around) => {
  const show = (element: ReactNode) => render(Around ? h(Around, null, element) : element)

  it('changes nothing in a render that is thrown away', async () => {
    const { api, requests, hold } = setup()
    const never = new Promise<void>(() => {})
    let go!: (id: number) => void
    const rendered: number[] = []
    let shown: Query<Row> | undefined
    function Reads({ id }: { id: number }) {
      const query = useQuery<Row>(api, `/users/${id}`)
      rendered.push(id)
      useEffect(() => {
        shown = query
      })
      return null
    }
    function Waits({ wait }: { wait: boolean }) {
      if (wait) throw never
      return null
    }
    function App() {
      const [id, set] = useState(1)
      go = set
      return h(Suspense, { fallback: null }, h(Reads, { id }), h(Waits, { wait: id === 2 }))
    }
    const view = show(h(App))
    await vi.waitFor(() => {
      view.flush()
      expect(shown?.current).toEqual({ at: '/users/1', n: 1 })
    })

    // A request runs, and a render for another source begins that never ends.
    const open = hold()
    void shown!.refetch()
    await vi.waitFor(() => expect(requests).toHaveLength(2))
    startTransition(() => go(2))
    await vi.waitFor(() => expect(rendered).toContain(2))
    await sleep(20)
    expect(requests).toHaveLength(2)
    expect(requests[1]!.signal.aborted).toBe(false)
    open()
    await vi.waitFor(() => {
      view.flush()
      expect(shown?.current).toEqual({ at: '/users/1', n: 2 })
    })
    expect(shown?.loading).toBe(false)
    expect(requests.some((request) => request.url.endsWith('/users/2'))).toBe(false)

    startTransition(() => go(3))
    await vi.waitFor(() => {
      view.flush()
      expect(shown?.current).toEqual({ at: '/users/3', n: 3 })
    })
    view.unmount()
  })

  it('waits anew when a render gives another `refetchInterval`, and not at all for none', async () => {
    const { api, gets } = setup()
    let change!: (ms: number | undefined) => void
    const { seen, Watch } = watch(() => {
      const [ms, set] = useState<number | undefined>(60_000)
      change = set
      return useQuery<Row>(api, '/todos', { refetchInterval: ms })
    })
    const view = show(h(Watch))
    await vi.waitFor(() => {
      view.flush()
      expect(seen.query?.current).toBeDefined()
    })
    expect(gets()).toBe(1)
    view.flush(() => change(5))
    await vi.waitFor(() => {
      view.flush()
      expect(gets()).toBeGreaterThan(2)
    })
    view.flush(() => change(undefined))
    await sleep(20)
    view.flush()
    const asked = gets()
    await sleep(30)
    expect(gets()).toBe(asked)
    view.unmount()
  })

  it('asks on time, though the renders come more often than a varying `refetchInterval`', async () => {
    const { api, gets } = setup()
    let again!: () => void
    let calls = 0
    const { seen, Watch } = watch(() => {
      const [, set] = useState(0)
      again = () => set((n) => n + 1)
      return useQuery<Row>(api, '/todos', { refetchInterval: () => 40 + (calls++ % 3) })
    })
    const view = show(h(Watch))
    await vi.waitFor(() => {
      view.flush()
      expect(seen.query?.current).toBeDefined()
    })
    for (let i = 0; i < 25; i++) {
      await sleep(10)
      view.flush(again)
    }
    expect(gets()).toBeGreaterThan(2)
    view.unmount()
  })

  it('takes equal sources as one, and gives the same object while nothing changes', async () => {
    const { api, gets } = setup()
    let again!: () => void
    const results = new Set<unknown>()
    const { seen, Watch } = watch(() => {
      const [, set] = useState(0)
      again = () => set((n) => n + 1)
      // Written here: another object, and another function, at each render.
      const query = useQuery<Row>(
        api,
        { url: '/todos', query: { page: 1, tags: ['a'] }, headers: { 'x-a': '1' } },
        { staleTime: 60_000, tags: ['todos'], refetchInterval: () => false },
      )
      results.add(query)
      return query
    })
    const view = show(h(Watch))
    await vi.waitFor(() => {
      view.flush()
      expect(seen.query?.current).toEqual({ at: '/todos?page=1&tags=a', n: 1 })
    })
    const before = seen.query
    results.clear()
    const renders = seen.renders
    for (let i = 0; i < 3; i++) view.flush(again)
    await sleep(10)
    view.flush()
    expect(seen.renders).toBeGreaterThan(renders)
    expect(gets()).toBe(1)
    expect([...results]).toEqual([before])
    expect(seen.query!.refetch).toBe(before!.refetch)
    view.unmount()
  })

  it('counts the options of the cache as a part of the source', async () => {
    const { api, gets } = setup()
    let become!: (user: string) => void
    const { seen, Watch } = watch(() => {
      const [user, set] = useState('ann')
      become = set
      return useQuery<Row>(api, '/me', { scope: user, staleTime: 60_000, keepPrevious: true })
    })
    const view = show(h(Watch))
    await vi.waitFor(() => {
      view.flush()
      expect(seen.query?.current).toEqual({ at: '/me', n: 1 })
    })
    view.flush(() => become('bob'))
    // Another visitor: nothing of the one before is shown, also with `keepPrevious`.
    expect(seen.query).toMatchObject({ current: undefined, loading: true })
    await vi.waitFor(() => {
      view.flush()
      expect(seen.query?.current).toEqual({ at: '/me', n: 2 })
    })
    view.flush(() => become('ann'))
    expect(seen.query?.current).toEqual({ at: '/me', n: 1 })
    await sleep(10)
    expect(gets()).toBe(2)
    view.unmount()
  })

  /** What each render that stayed has shown of the query of `use`, without those that are the same. */
  function renders<T>(use: () => Query<T>) {
    const seen: string[] = []
    function Watch(): ReactNode {
      const { current, loading, error } = use()
      const shown = `${JSON.stringify(current) ?? '-'}${loading ? ' loading' : ''}${error ? ' error' : ''}`
      useEffect(() => {
        if (seen.at(-1) !== shown) seen.push(shown)
      })
      return null
    }
    return { seen, Watch }
  }

  it('does not load where an answer is kept and fresh (U-31)', async () => {
    const { api, gets, server } = setup()
    server.same = true
    const row = (at: string) => JSON.stringify({ at, list: [1, { two: 2 }] })
    let go!: (url: string) => void
    const { seen, Watch } = renders(() => {
      const [url, set] = useState('/a')
      go = set
      return useQuery<Row>(api, url, { staleTime: 60_000 })
    })
    const settled = async (view: { flush(change?: () => void): void }) => {
      await sleep(10)
      view.flush()
    }
    const first = show(h(Watch))
    await settled(first)
    first.flush(() => go('/b'))
    await settled(first)
    seen.splice(0)
    first.flush(() => go('/a'))
    await settled(first)
    expect(seen).toEqual([row('/a')])
    first.unmount()
    seen.splice(0)
    const again = show(h(Watch))
    await settled(again)
    expect(seen).toEqual([row('/a')])
    expect(gets()).toBe(2)
    // What was dropped is asked for, and says so.
    await api.invalidate('/b')
    again.flush(() => go('/b'))
    await settled(again)
    expect(seen.slice(1)).toEqual(['- loading', row('/b')])
    again.unmount()
  })

  it('with `keepPrevious` shows the answer before until the next one, and not beside its error (U-31)', async () => {
    const { api, server } = setup()
    server.same = true
    const row = (at: string) => JSON.stringify({ at, list: [1, { two: 2 }] })
    let go!: (url: string) => void
    const { seen, Watch } = renders(() => {
      const [url, set] = useState('/a')
      go = set
      return useQuery<Row>(api, url, { keepPrevious: true })
    })
    const view = show(h(Watch))
    const to = async (url: string) => {
      seen.splice(0)
      view.flush(() => go(url))
      await sleep(10)
      view.flush()
      return seen.slice()
    }
    await to('/a')
    expect(await to('/b')).toEqual([`${row('/a')} loading`, row('/b')])
    server.refuse = 500
    expect(await to('/c')).toEqual([`${row('/b')} loading`, '- error'])
    server.refuse = undefined
    expect(await to('/d')).toEqual(['- loading', row('/d')])
    view.unmount()
  })

  it('stops with an error when the component makes a new object for the source at each render', async () => {
    const { api, gets } = setup()
    const { seen, Watch } = watch(() =>
      useQuery<Row>(api, { url: '/todos', signal: new AbortController().signal }),
    )
    const view = show(h(Watch))
    await vi.waitFor(() => {
      view.flush()
      expect(seen.query?.error).toBeInstanceOf(TypeError)
    })
    expect(String(seen.query!.error)).toContain('new object')
    expect(seen.query).toMatchObject({ current: undefined, loading: false })
    const asked = gets()
    const renders = seen.renders
    await sleep(30)
    view.flush()
    expect(gets()).toBe(asked)
    expect(asked).toBeLessThan(4)
    expect(seen.renders).toBe(renders)
    view.unmount()
  })

  it('takes another object for the source when it stays', async () => {
    const { api } = setup()
    let swap!: () => void
    const { seen, Watch } = watch(() => {
      const [controller, set] = useState(() => new AbortController())
      swap = () => set(new AbortController())
      return useQuery<Row>(api, { url: '/todos', signal: controller.signal })
    })
    const view = show(h(Watch))
    for (const n of [1, 2, 3]) {
      await vi.waitFor(() => {
        view.flush()
        expect(seen.query).toMatchObject({ current: { at: '/todos', n }, loading: false, error: undefined })
      })
      view.flush(swap)
    }
    view.unmount()
  })

  /** A source with a `File` that is picked, and what each render that stayed has shown. */
  function upload(api: ReturnType<typeof setup>['api'], first: File) {
    const shown: { error: unknown; loading: boolean }[] = []
    const seen = { shown, pick: (_: File) => {} }
    function Upload(): ReactNode {
      const [file, set] = useState(first)
      seen.pick = set
      const { error, loading } = useQuery<Row>(api, { url: '/scan', method: 'POST', body: file })
      useEffect(() => {
        shown.push({ error, loading })
      })
      return null
    }
    return { seen, Upload }
  }
  const file = (name: string) => new File([name], `${name}.txt`)
  const bodies = (requests: Request[]) => Promise.all(requests.map((request) => request.clone().text()))

  it('takes another object for the source twice while a request runs, and loses nothing', async () => {
    const { api, requests, hold } = setup()
    const { seen, Upload } = upload(api, file('one'))
    const view = show(h(Upload))
    await vi.waitFor(() => {
      view.flush()
      expect(seen.shown.at(-1)).toEqual({ error: undefined, loading: false })
    })

    const open = hold()
    view.flush(() => seen.pick(file('two')))
    await vi.waitFor(() => expect(requests).toHaveLength(2))
    seen.shown.length = 0
    view.flush(() => seen.pick(file('three')))
    await sleep(10)
    open()
    await vi.waitFor(() => {
      view.flush()
      expect(seen.shown.at(-1)).toEqual({ error: undefined, loading: false })
    })
    expect(seen.shown.filter((one) => one.error !== undefined)).toEqual([])
    expect(await bodies(requests)).toEqual(['one', 'two', 'three'])
    view.unmount()
  })

  it('shows the error for one render when the object changes three times in a row, and then asks', async () => {
    const { api, requests, hold } = setup()
    const { seen, Upload } = upload(api, file('one'))
    const view = show(h(Upload))
    await vi.waitFor(() => {
      view.flush()
      expect(seen.shown.at(-1)).toEqual({ error: undefined, loading: false })
    })

    const open = hold()
    seen.shown.length = 0
    for (const name of ['two', 'three', 'four']) view.flush(() => seen.pick(file(name)))
    await sleep(10)
    open()
    await vi.waitFor(() => {
      view.flush()
      expect(seen.shown.at(-1)).toEqual({ error: undefined, loading: false })
    })
    // The render after the error has the same object, so it is no longer taken as made each time.
    const failed = seen.shown.filter((one) => one.error !== undefined)
    expect(failed).toHaveLength(1)
    expect(String(failed[0]!.error)).toContain('new object')
    expect((await bodies(requests)).at(-1)).toBe('four')
    view.unmount()
  })

  it('runs the write of the last render, with a `run` that stays', async () => {
    const { api } = setup()
    let rename!: (name: string) => void
    const runs = new Set<unknown>()
    let action!: ReturnType<typeof useAction<Client, string, string>>
    type Client = typeof api
    function Form() {
      const [name, set] = useState('a')
      rename = set
      action = useAction(api, async (title: string, own) => {
        expect(own).toBe(api)
        return `${name}:${title}`
      })
      runs.add(action.run)
      return null
    }
    const view = show(h(Form))
    expect(await action.run('x')).toBe('a:x')
    view.flush(() => rename('b'))
    expect(await action.run('y')).toBe('b:y')
    view.flush()
    expect(runs.size).toBe(1)
    expect(action).toMatchObject({ pending: false, error: undefined })
    view.unmount()
  })
})

describe('`<Hydrate>` in a page that is shown', () => {
  it('takes what `<Hydrate>` gives before the first read, once, and tells a query that is shown later', async () => {
    const server = setup()
    await server.api('/todos')
    const first = server.api.dehydrate()
    const { api, gets } = setup()
    const { seen, Watch } = watch(() => useQuery<Row>(useClient(), '/todos'))
    const reads: unknown[] = []
    function Reads() {
      const todos = useQuery<Row>(api, '/todos')
      reads.push(todos.current, todos.loading)
      return null
    }
    const page = (data: Dehydrated, more?: ReactNode) =>
      h(StrictMode, null, h(GetbyProvider, { client: api }, h(Watch), h(Hydrate, { data }, h(Reads), more)))
    const view = render(page(first))
    // `StrictMode` renders twice, which the test renderer of React 18 leaves out.
    const once = [{ at: '/todos', n: 1 }, false]
    expect(reads).toEqual(version.startsWith('18.') ? once : [...once, ...once])
    await sleep(10)
    view.flush()
    expect(gets()).toBe(0)
    // The query above `<Hydrate>` was read before it, and takes the answer without a request.
    expect(seen.query).toMatchObject({ current: { at: '/todos', n: 1 }, loading: false })

    // A newer answer of the server, given while both are shown: no update in a render.
    await server.api('/todos', { cache: 'reload' })
    view.update(page(server.api.dehydrate()))
    await vi.waitFor(() => {
      view.flush()
      expect(seen.query?.current).toEqual({ at: '/todos', n: 2 })
    })
    expect(reads.at(-2)).toEqual({ at: '/todos', n: 2 })
    expect(gets()).toBe(0)
    view.unmount()
  })
})

describe('the types of `useQuery`', () => {
  const { api } = setup()
  /** The type of what a hook gives. It is not run: a hook needs a component. */
  const use = <T>(_read: () => T) => expectTypeOf<T>()

  it('are those of `query`', () => {
    use(() => useQuery<Row>(api, '/todos')).toEqualTypeOf<Query<Row>>()
    use(() => useQuery<Row>(api, '/todos').current).toEqualTypeOf<Row | undefined>()
    use(() => useQuery<Row[]>(api, '/todos', { initial: [] }).current).toEqualTypeOf<Row[]>()
    use(() => useQuery(api, '/todos').current).toEqualTypeOf<unknown>()
    use(() => useQuery(api, { url: '/x', query: { a: 1 } })).toEqualTypeOf<Query<unknown>>()
    use(() => useQuery(api, null, { initial: 0 }).current).toEqualTypeOf<number>()
    use(() => useQuery(api, '/todos', { select: (row: Row) => row.n }).current).toEqualTypeOf<
      number | undefined
    >()
    use(
      () => useQuery(api, '/todos', { select: (row: Row) => row.at, initial: '' }).current,
    ).toEqualTypeOf<string>()
    const carried: { url: string; '~data'?: Row[] } = { url: '/todos' }
    use(() => useQuery(api, carried)).toEqualTypeOf<Query<Row[]>>()
    use(
      () => useQuery(api, false, { refetchInterval: 5, keepPrevious: true, max: 3 }).stale,
    ).toEqualTypeOf<boolean>()
  })

  it('has an action with the types of its write, and the client of a provider', () => {
    use(() => useAction(api, async (title: string) => ({ title })).run).toEqualTypeOf<
      (input: string, options?: RunOptions) => Promise<{ title: string } | undefined>
    >()
    use(() => useClient()).toEqualTypeOf<typeof api>()
  })
})
