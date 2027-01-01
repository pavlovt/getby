import '../page.js'
import '@angular/compiler'
import { createEnvironmentInjector, effect, runInInjectionContext } from '@angular/core'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { Client } from '../../../src/index.js'
import * as own from '../../../src/re-runes/angular.js'
import type {
  OpenStream,
  Query,
  QueryOptions,
  QuerySource,
  Stream,
  StreamOptions,
} from '../../../src/reactive.js'
import {
  type AnyStream,
  chat,
  type Options,
  type Row,
  type Seen,
  type SeenStream,
  setup,
} from '../../contract.js'
import { application, component, mount } from '../../support/angular.js'
import { either } from '../bound.js'
import { pagesContract } from '../pages.js'
import { resourceContract, type Tools } from '../resource.js'
import { chosen, keyed, makeBound, makeList, makeShared, page, shared, state } from './state.rune.js'

const { action, query, stream, contract } = either(own)

const app = await application()
afterAll(() => app.destroy())

contract('getby.js/re-runes/angular', () => ({
  state<V>(value: V) {
    const held = state(value)
    return {
      get: held.get,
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
    let made!: ReturnType<typeof action<Client, I, O>>
    const seen: { pending: boolean; error: unknown }[] = []
    const view = mount(
      app,
      component(() => {
        made = action(api, write)
        effect(() => void seen.push({ pending: made.pending, error: made.error }))
      }),
    )
    return {
      action: made,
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
}))

describe('getby.js/re-runes/angular', () => {
  it('follows the state that a source reads, in a component that renders again by itself', async () => {
    const { api, requests } = setup()
    makeShared(api)
    let user!: Query<Row>
    const view = mount(
      app,
      component(() => {
        user = shared.user!
        return { user }
      }, '{{ user.current?.at }}'),
    )
    // Without `view.text()`, which ticks the app: the template has to be told by itself.
    const shown = () => (view.ref.location.nativeElement as Element).textContent
    await vi.waitFor(() => expect(shown()).toBe('/users/1'))

    chosen.set(2)
    await vi.waitFor(() => expect(shown()).toBe('/users/2'))
    expect(requests.map((request) => new URL(request.url).pathname)).toEqual(['/users/1', '/users/2'])

    // A query of the module has no component of its own: it goes on after this one.
    view.destroy()
    await api.invalidate({ exact: 'http://test/users/2' })
    await vi.waitFor(() => expect(requests).toHaveLength(3))
  })

  // Angular renders in a later task, so at the drop nothing has read the source since it changed.
  it.each([
    ['a query', makeList],
    ['a bound resource', makeBound],
  ])('after a drop, %s asks for what its source says by then', async (_, make) => {
    const { api, requests } = setup()
    const paths = () => requests.map((request) => new URL(request.url).pathname)
    const later = () => new Promise((resolve) => setTimeout(resolve, 20))
    page.go('/todos')
    let list!: { current: unknown }
    const view = mount(
      app,
      component(() => {
        list = make(api) as { current: unknown }
        return { list }
      }, '{{ list.current?.at }}'),
    )
    const shown = () => (view.ref.location.nativeElement as Element).textContent
    await vi.waitFor(() => expect(shown()).toBe('/todos'))

    page.go('/users')
    await api.invalidate()
    await vi.waitFor(() => expect(shown()).toBe('/users'))
    await later()
    expect(paths()).toEqual(['/todos', '/users'])

    page.go(null)
    await api.invalidate()
    await later()
    expect(paths()).toEqual(['/todos', '/users'])
    expect(shown()).toBe('')
    view.destroy()
  })
})

describe('stream of getby.js/re-runes/angular', () => {
  it('ends its request with what made it, also when nothing read it', async () => {
    const { api, open, text, call } = chat()
    const injector = createEnvironmentInjector([], app.injector)
    const answer = runInInjectionContext(injector, () => stream(api, open, text))
    const run = answer.run('unread')
    const sent = await call('unread')
    injector.destroy()
    expect((await run).end).toBe('stopped')
    expect(sent.closed).toBe(true)
  })

  it('is made in a rune file too, with no injection context', async () => {
    const { api, open, text, call } = chat()
    const answer = stream(api, open, text)
    const run = answer.run('of a module')
    const sent = await call('of a module')
    sent.send('whole')
    sent.end()
    expect(await run).toEqual({ end: 'done', value: 'whole' })
  })
})

const tools: Tools = {
  forEver: true,
  state<V>(value: V) {
    const held = state(value)
    return {
      get: held.get,
      set(next: V) {
        held.set(next)
        app.tick()
      },
    }
  },
  watch(read) {
    const injector = createEnvironmentInjector([], app.injector)
    runInInjectionContext(injector, () => effect(read))
    app.tick()
    return () => {
      injector.destroy()
      app.tick()
    }
  },
  async settle() {
    for (let turn = 0; turn < 3; turn++) {
      await new Promise<void>((resolve) => setTimeout(resolve, 8))
      app.tick()
    }
  },
}

resourceContract('getby.js/re-runes/angular', own.bind, tools)
pagesContract('getby.js/re-runes/angular', own.bind, keyed, tools)
