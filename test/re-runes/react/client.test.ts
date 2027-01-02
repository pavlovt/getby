import '../page.js'
import { useFactory } from '@re-runes/react'
import { keyed } from '@re-runes/react/reactivity'
import { createElement, type FunctionComponent, StrictMode } from 'react'
import { describe, expect, expectTypeOf, it, vi } from 'vitest'
import type { Client } from '../../../src/index.js'
import * as own from '../../../src/re-runes/react.js'
import type {
  Action,
  OpenStream,
  Query,
  QueryOptions,
  QuerySource,
  RunOptions,
  Stream,
  StreamOptions,
} from '../../../src/reactive.js'
import {
  type AnyStream,
  type Entry,
  type Options,
  type Row,
  type Seen,
  type SeenStream,
  setup,
} from '../../contract.js'
import { complaints, render } from '../../support/react.js'
import { either } from '../bound.js'
import { pagesContract } from '../pages.js'
import { resourceContract, type Tools } from '../resource.js'
import { Feed } from './feed.js'
import { feeds } from './feed.rune.js'
import { chosen, follow, kept, makeKept, makeShared, shared, state, watch } from './state.rune.js'

const { action, query, stream, contract } = either(own)

// A component reads a query that it keeps with `useFactory`, as a component of an app does.
function Reads({ make, note }: { make: () => Query<any>; note: (query: Query<any>) => void }) {
  const made = useFactory(make)
  note(made)
  return null
}

function Acts({ make, note }: { make: () => Action<any>; note: (action: Action<any>) => void }) {
  const made = useFactory(make)
  note(made)
  return null
}

function Streams({ make, note }: { make: () => Stream<any, any>; note: (stream: Stream<any, any>) => void }) {
  const made = useFactory(make)
  note(made)
  return null
}

// Imports the query of a rune file, and reads nothing but what it shows.
function User({ rendered }: { rendered: (at: string | undefined) => void }) {
  rendered(shared.user!.current?.at)
  return null
}

// Imports the bound resource of a rune file.
function Kept({ rendered }: { rendered: (n: number | undefined) => void }) {
  rendered(kept.todos!.current?.n)
  return null
}

function entry(Around?: typeof StrictMode): Entry {
  const views: ReturnType<typeof render>[] = []
  const around = (element: ReturnType<typeof createElement>) =>
    Around ? createElement(Around, null, element) : element
  const show = (element: ReturnType<typeof createElement>) => {
    const view = render(around(element))
    views.push(view)
    return view
  }
  /** A render of `StrictMode` runs twice and reads the same, which is not another read. */
  const push = <S extends object>(seen: S[], read: S) => {
    const last = seen.at(-1) as Record<string, unknown> | undefined
    if (!Around || !last || !Object.entries(read).every(([name, one]) => Object.is(last[name], one)))
      seen.push(read)
  }
  const flush = () => {
    for (const view of views) view.flush()
  }

  return {
    state(value) {
      const held = state(value)
      return {
        get: held.get,
        set(next) {
          views[0] ? views[0].flush(() => held.set(next)) : held.set(next)
        },
      }
    },
    mount<T>(api: Client, source: () => QuerySource, options?: Options<T>) {
      const seen: Seen<T>[] = []
      let made!: Query<T>
      const view = show(
        createElement(Reads, {
          make: () => query<T>(api, source, options as QueryOptions<T>),
          note: (one: Query<T>) => {
            made = one
            push(seen, { current: one.current, loading: one.loading, error: one.error })
          },
        }),
      )
      return {
        query: made,
        seen,
        get last() {
          flush()
          return seen.at(-1)!
        },
        unmount: view.unmount,
      }
    },
    action<I, O>(api: Client, write: (input: I) => Promise<O>) {
      const seen: { pending: boolean; error: unknown }[] = []
      let run!: Action<I, O>['run']
      let reset!: () => void
      const view = show(
        createElement(Acts, {
          make: () => action(api, write) as Action<any>,
          note: (one: Action<any>) => {
            run = one.run as typeof run
            reset = one.reset
            push(seen, { pending: one.pending, error: one.error })
          },
        }),
      )
      return {
        action: { run: (input: I, options?: RunOptions) => run(input, options), reset: () => reset() },
        get seen() {
          flush()
          return seen
        },
        unmount: view.unmount,
      }
    },
    stream<I, P, V>(api: Client, open: OpenStream<I, P>, options?: StreamOptions<P, V>) {
      const seen: SeenStream<V>[] = []
      let made!: Stream<I, V>
      const view = show(
        createElement(Streams, {
          make: () => (stream as AnyStream)(api, open, options),
          note: (one: Stream<I, V>) => {
            made = one
            push(seen, { current: one.current, pending: one.pending, error: one.error })
          },
        }),
      )
      return {
        stream: made,
        get seen() {
          flush()
          return seen
        },
        unmount: view.unmount,
      }
    },
  }
}

contract('getby.js/re-runes/react', () => entry())
contract('getby.js/re-runes/react in StrictMode', () => entry(StrictMode))

describe('getby.js/re-runes/react', () => {
  it('follows the state that a source reads, in a component that renders again by itself', async () => {
    const { api, requests } = setup()
    makeShared(api)
    const rendered: (string | undefined)[] = []
    const view = render(
      createElement(User as FunctionComponent<{ rendered: (at?: string) => void }>, {
        rendered: (at) => rendered.push(at),
      }),
    )
    await vi.waitFor(() => expect(rendered.at(-1)).toBe('/users/1'))

    // Nothing renders the component but the state that the source read while it rendered.
    chosen.set(2)
    await vi.waitFor(() => expect(rendered.at(-1)).toBe('/users/2'))
    expect(requests.map((request) => new URL(request.url).pathname)).toEqual(['/users/1', '/users/2'])

    view.unmount()
    chosen.set(3)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(requests).toHaveLength(2)
    chosen.set(1)
  })

  it('follows it in an effect of a rune file too, and stops with it', async () => {
    const { api, requests } = setup()
    makeShared(api)
    const seen: (string | undefined)[] = []
    const stop = watch((at) => seen.push(at))
    await vi.waitFor(() => expect(seen.at(-1)).toBe('/users/1'))
    chosen.set(2)
    await vi.waitFor(() => expect(seen.at(-1)).toBe('/users/2'))
    stop()
    chosen.set(1)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(requests).toHaveLength(2)
  })

  // A-38 of the second audit of 2027-01-02: what nothing reads yet said that it loads, also when stopped.
  it('does not load after `stop()` while nothing reads it, until it is asked for again', async () => {
    const { api } = setup()
    const source = vi.fn(() => '/todos')
    const one = own.query<Row>(api, source)
    expect(one.loading).toBe(true)
    one.stop()
    source.mockClear()
    expect(one.loading).toBe(false)
    expect(source).not.toHaveBeenCalled()
    const loaded = one.load()
    expect(one.loading).toBe(true)
    expect(await loaded).toEqual({ at: '/todos', n: 1 })
    expect(one.loading).toBe(false)
    one.stop()
    const again = one.refetch()
    one.stop()
    await again
    expect(one.loading).toBe(false)
  })

  it('gives React nothing to complain of', () => {
    expect(complaints).toEqual([])
  })

  it('takes a client that the components share, and asks once', async () => {
    const { api, gets } = setup()
    const make = () => query<Row>(api, () => '/todos')
    let last: unknown
    const note = (one: Query<Row>) => {
      last = one.current
    }
    const views = [render(createElement(Reads, { make, note })), render(createElement(Reads, { make, note }))]
    await vi.waitFor(() => expect(last).toEqual({ at: '/todos', n: 1 }))
    expect(gets()).toBe(1)
    for (const view of views) view.unmount()
  })
})

describe.each([
  ['a component', undefined],
  ['a component in StrictMode', StrictMode],
] as const)('resource of bind(api), of getby.js/re-runes/react, in %s', (_, Around) => {
  it('shows a write through the client, listens once, and leaves no listener behind', async () => {
    const { api, gets } = setup()
    let listeners = 0
    const subscribe = api.subscribe
    Object.defineProperty(api, 'subscribe', {
      value: (listener: Parameters<Client['subscribe']>[0]) => {
        listeners++
        const off = subscribe(listener)
        return () => {
          listeners--
          off()
        }
      },
    })
    makeKept(api)
    const before = complaints.length
    const rendered: (number | undefined)[] = []
    const element = createElement(Kept as FunctionComponent<{ rendered: (n?: number) => void }>, {
      rendered: (n) => rendered.push(n),
    })
    const view = render(Around ? createElement(Around, null, element) : element)
    await vi.waitFor(() => expect(rendered.at(-1)).toBeGreaterThan(0))
    const first = rendered.at(-1)!
    await vi.waitFor(() => expect(listeners).toBe(1))

    await api.post('/todos', { title: 'new' })
    await vi.waitFor(() => expect(gets()).toBe(2))
    await vi.waitFor(() => expect(rendered.at(-1)).toBeGreaterThan(first))
    expect(listeners).toBe(1)

    view.unmount()
    await vi.waitFor(() => expect(listeners).toBe(0))
    expect(complaints.slice(before)).toEqual([])
  })
})

describe('resource of bind(api), of getby.js/re-runes/react', () => {
  it('has a list for what a component is given, with the one before until it is here', async () => {
    const seen: unknown[] = []
    const note = (now: unknown) => {
      if (JSON.stringify(seen.at(-1)) !== JSON.stringify(now)) seen.push(now)
    }
    const show = (status: string) => createElement(Feed, { status, note })
    const view = render(show('open'))
    const shows = (now: unknown) =>
      vi.waitFor(() => {
        view.flush()
        expect(seen.at(-1)).toEqual(now)
      })
    await shows([['open 1'], false])
    await feeds.of('open').more()
    await shows([['open 1', 'open 2'], false])
    view.update(show('done'))
    await shows([['done 1'], false])
    expect(seen.at(-2)).toEqual([['open 1', 'open 2'], true])
    view.unmount()
  })

  it('is typed by the name, by `initial`, or by the call', () => {
    const { resource } = own.bind(setup().api)
    expectTypeOf(resource<Row[]>(() => '/todos').current).toEqualTypeOf<Row[] | undefined>()
    expectTypeOf(resource<Row[]>(() => '/todos', { initial: [] }).current).toEqualTypeOf<Row[]>()
    expectTypeOf(resource(() => '/todos').current).toEqualTypeOf<unknown>()
    // A call that a typed client made, as the `request()` of Hino's client, carries the type of its answer.
    const ready = (): { url: string; method: string; '~data'?: Row } => ({ url: '/todos', method: 'GET' })
    expectTypeOf(resource(() => ready()).current).toEqualTypeOf<Row | undefined>()
    // The options of a call are those of the client.
    resource<Row>(() => ({ url: '/todos', query: { done: false }, cache: { staleTime: 1000 }, retry: 2 }))
    // @ts-expect-error: not a call
    resource(() => 7)
  })
})

const tools: Tools = {
  state,
  watch: follow,
  settle: () => new Promise<void>((resolve) => setTimeout(resolve, 15)),
}

resourceContract('getby.js/re-runes/react', own.bind, tools)
pagesContract('getby.js/re-runes/react', own.bind, keyed, tools)
