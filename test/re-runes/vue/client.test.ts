import '../page.js'
import { keyed } from '@re-runes/vue/reactivity'
import { describe, expect, it, vi } from 'vitest'
import { effectScope, h, watchEffect } from 'vue'
import type { Client } from '../../../src/index.js'
import * as own from '../../../src/re-runes/vue.js'
import type {
  OpenStream,
  Query,
  QueryOptions,
  QuerySource,
  Stream,
  StreamOptions,
} from '../../../src/reactive.js'
import { type AnyStream, chat, type Options, type Seen, type SeenStream, setup } from '../../contract.js'
import { component, mount } from '../../support/vue.js'
import { either } from '../bound.js'
import { pagesContract } from '../pages.js'
import { resourceContract, type Tools } from '../resource.js'
import { chosen, follow, makeShared, shared, state } from './state.rune.js'

const { action, query, stream, contract } = either(own)

contract('getby.js/re-runes/vue', () => ({
  state,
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
    let made!: ReturnType<typeof action<Client, I, O>>
    const seen: { pending: boolean; error: unknown }[] = []
    const app = mount(
      component(() => {
        made = action(api, write)
        watchEffect(() => seen.push({ pending: made.pending, error: made.error }), { flush: 'sync' })
        return () => {}
      }),
    )
    return { action: made, seen, unmount: () => app.unmount() }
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
}))

describe('getby.js/re-runes/vue', () => {
  it('follows the state that a source reads, in a component that renders again by itself', async () => {
    const { api, requests } = setup()
    makeShared(api)
    const rendered: (string | undefined)[] = []
    const app = mount({
      render() {
        rendered.push(shared.user!.current?.at)
        return h('p')
      },
    })
    await vi.waitFor(() => expect(rendered.at(-1)).toBe('/users/1'))

    // Nothing renders the component but the state that the source read while it rendered.
    chosen.set(2)
    await vi.waitFor(() => expect(rendered.at(-1)).toBe('/users/2'))
    expect(requests.map((request) => new URL(request.url).pathname)).toEqual(['/users/1', '/users/2'])

    // A query of the module has no component of its own: it goes on after this one.
    app.unmount()
    await api.invalidate({ exact: 'http://test/users/2' })
    await vi.waitFor(() => expect(requests).toHaveLength(3))
  })
})

describe('stream of getby.js/re-runes/vue', () => {
  it('ends its request with the scope that made it, also when nothing read it', async () => {
    const { api, open, text, call } = chat()
    const scope = effectScope()
    const answer = scope.run(() => stream(api, open, text))!
    const run = answer.run('unread')
    const sent = await call('unread')
    scope.stop()
    expect((await run).end).toBe('stopped')
    expect(sent.closed).toBe(true)
  })
})

const tools: Tools = {
  forEver: true,
  state,
  watch: follow,
  settle: () => new Promise<void>((resolve) => setTimeout(resolve, 15)),
}

resourceContract('getby.js/re-runes/vue', own.bind, tools)
pagesContract('getby.js/re-runes/vue', own.bind, keyed, tools)
