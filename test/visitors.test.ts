/**
 * A query or an action that a module makes with the client of the module lives as long as the
 * server does. Here two visitors come one after the other, and the second reads what the first left.
 * Nothing follows on a server, and outside a browser the client of a module is shared between visitors.
 */

import { describe, expect, it } from 'vitest'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
// @ts-expect-error: the server build of Svelte, which a test for the browser does not get by its name.
import { createSubscriber as svelteOnServer } from '../node_modules/svelte/src/reactivity/index-server.js'
import { createClient, ToriokiError } from '../src/index.js'
import {
  type CreateSubscriber,
  createAction,
  createHookAction,
  createHookQuery,
  createQuery,
  type Query,
} from '../src/reactive.js'
import { action as svelteAction, query as svelteQuery } from '../src/svelte.js'
import { action as vueAction, query as vueQuery } from '../src/vue.js'

interface Mine {
  of: string
}

/** An API that knows who asks, as by a cookie, and says that its answer is one visitor's. */
function site(options: { cache?: string; fail?: () => boolean } = {}) {
  const state = { visitor: 'ann', asked: 0 }
  const api = createClient({
    baseURL: 'http://test',
    fetch: async () => {
      state.asked++
      const body = { of: state.visitor }
      if (options.fail?.()) return Response.json(body, { status: 403 })
      return Response.json(body, { headers: { 'cache-control': options.cache ?? 'private' } })
    },
  })
  return { api, state }
}

/** What a framework gives on a server: nothing is followed. */
const unfollowed: CreateSubscriber = () => () => {}

const makers = {
  'getby.js/reactive': createQuery(unfollowed),
  'torioki/svelte, outside an effect': svelteQuery,
  'torioki/svelte, with the `createSubscriber` of its server build': createQuery(
    svelteOnServer as CreateSubscriber,
  ),
  'torioki/vue, in a module': vueQuery,
}

/** Everything a page can show of a query. */
const seen = (query: Query<Mine, Mine | undefined>) => ({
  current: query.current,
  error: query.error,
  stale: query.stale,
  storedAt: query.storedAt,
})

const NOTHING = { current: undefined, error: undefined, stale: false, storedAt: undefined }

describe.each(Object.entries(makers))('a query of a module on a server: %s', (_, make) => {
  it('gives `load()` the answer, and keeps none of it for the next visitor', async () => {
    const { api, state } = site()
    const mine = make<Mine>(api, () => '/me')
    expect(await mine.load()).toEqual({ of: 'ann' })
    state.visitor = 'bob'
    expect(seen(mine)).toEqual(NOTHING)
    expect(await mine.load()).toEqual({ of: 'bob' })
  })

  it('keeps no answer of `refetch()`', async () => {
    const { api, state } = site()
    const mine = make<Mine>(api, () => '/me')
    await mine.refetch()
    state.visitor = 'bob'
    expect(state.asked).toBe(1)
    expect(seen(mine)).toEqual(NOTHING)
  })

  it('keeps no failure', async () => {
    const { api, state } = site({ fail: () => true })
    const mine = make<Mine>(api, () => '/me')
    expect(await mine.load()).toBeUndefined()
    await mine.refetch()
    state.visitor = 'bob'
    expect(seen(mine)).toEqual(NOTHING)
  })

  it('shows no data of one visitor beside the failure of the next', async () => {
    let fails = false
    const { api, state } = site({ fail: () => fails })
    const mine = make<Mine>(api, () => '/me')
    await mine.load()
    state.visitor = 'bob'
    fails = true
    expect(await mine.load()).toBeUndefined()
    expect(seen(mine)).toEqual(NOTHING)
  })

  it('keeps no value of `set()`', async () => {
    const { api, state } = site()
    const mine = make<Mine>(api, () => '/me')
    await mine.set({ of: 'ann' })
    await mine.set(() => ({ of: 'ann, again' }))
    state.visitor = 'bob'
    expect(seen(mine)).toEqual(NOTHING)
  })

  it('keeps no value of `change()`, whether the write holds or fails', async () => {
    const { api, state } = site()
    const mine = make<Mine>(api, () => '/me')
    await mine.change({ of: 'ann' }, async () => {})
    expect(seen(mine)).toEqual(NOTHING)
    await mine.load()
    await expect(
      mine.change({ of: 'ann, unsaved' }, async () => {
        throw new Error('refused')
      }),
    ).rejects.toThrow('refused')
    state.visitor = 'bob'
    expect(seen(mine)).toEqual(NOTHING)
    expect(await mine.load()).toEqual({ of: 'bob' })
  })

  it('shows `initial`, and gives it for a failure', async () => {
    let fails = false
    const { api, state } = site({ fail: () => fails })
    const mine = make<Mine>(api, () => '/me', { initial: { of: 'nobody' } })
    expect(await mine.load()).toEqual({ of: 'ann' })
    state.visitor = 'bob'
    expect(mine.current).toEqual({ of: 'nobody' })
    fails = true
    expect(await mine.load()).toEqual({ of: 'nobody' })
  })

  it('gives `load()` what `select` makes of the answer', async () => {
    const { api, state } = site()
    const mine = make(api, () => '/me', { select: (data: Mine) => data.of.toUpperCase() })
    expect(await mine.load()).toBe('ANN')
    state.visitor = 'bob'
    expect(mine.current).toBeUndefined()
  })

  it('keeps nothing with `keepPrevious` when the source is another', async () => {
    const { api, state } = site()
    let id = 1
    const mine = make<Mine>(api, () => `/me/${id}`, { keepPrevious: true })
    await mine.load()
    state.visitor = 'bob'
    id = 2
    expect(seen(mine)).toEqual(NOTHING)
  })

  it('gives each of two visitors that load at once an answer of their own', async () => {
    const waiting: (() => void)[] = []
    let visitor = 'ann'
    const api = createClient({
      baseURL: 'http://test',
      // Who asks, as a server reads it from the request it serves.
      headers: () => ({ authorization: visitor }),
      fetch: async (input, init) => {
        const body = { of: new Request(input, init).headers.get('authorization') }
        await new Promise<void>((resolve) => waiting.push(resolve))
        return Response.json(body, { headers: { 'cache-control': 'private' } })
      },
    })
    const mine = make<Mine>(api, () => '/me')
    const ann = mine.load()
    await new Promise((resolve) => setTimeout(resolve, 5))
    visitor = 'bob'
    const bob = mine.load()
    await new Promise((resolve) => setTimeout(resolve, 5))
    for (const answer of waiting) answer()
    expect(await ann).toEqual({ of: 'ann' })
    expect(await bob).toEqual({ of: 'bob' })
    expect(seen(mine)).toEqual(NOTHING)
  })

  it('still gives an answer that the cache of all visitors keeps, to each who loads', async () => {
    const { api, state } = site({ cache: 'public, max-age=60' })
    const mine = make<Mine>(api, () => '/terms', { staleTime: 60_000 })
    expect(await mine.load()).toEqual({ of: 'ann' })
    state.visitor = 'bob'
    expect(seen(mine)).toEqual(NOTHING)
    // Kept by the client, as for any call: the safety rule of the cache has said that it may be.
    expect(await mine.load()).toEqual({ of: 'ann' })
    expect(state.asked).toBe(1)
  })

  it('with a client of one visitor, keeps what it has loaded', async () => {
    const api = createClient({
      baseURL: 'http://test',
      cache: { shared: false },
      fetch: async () => Response.json({ of: 'ann' }, { headers: { 'cache-control': 'private' } }),
    })
    const mine = createQuery(unfollowed)<Mine>(api, () => '/me')
    expect(await mine.load()).toEqual({ of: 'ann' })
    expect(mine.current).toEqual({ of: 'ann' })
    await mine.set({ of: 'ann, written' })
    expect(mine.current).toEqual({ of: 'ann, written' })
  })
})

describe('a page that Vue renders on a server with a query of a module', () => {
  it('has nothing of what `load()`, `set()` and `change()` gave to the visitor before', async () => {
    const { api, state } = site()
    const mine = vueQuery<Mine>(api, () => '/me')
    const page = () =>
      renderToString(createSSRApp({ render: () => h('p', `${mine.current?.of ?? 'none'} ${mine.loading}`) }))
    await mine.load()
    expect(await page()).toBe('<p>none true</p>')
    await mine.set({ of: 'ann' })
    expect(await page()).toBe('<p>none true</p>')
    await mine.change({ of: 'ann' }, async () => {})
    state.visitor = 'bob'
    expect(await page()).toBe('<p>none true</p>')
  })
})

describe('a query of a hook that a module makes on a server', () => {
  it('keeps nothing of `load()`, `refetch()`, `set()` and a failure', async () => {
    let fails = false
    const { api, state } = site({ fail: () => fails })
    const made = createHookQuery<Mine>(api, '/me')
    const shown = () => made.snapshot('/me', undefined, false)
    expect(await made.query.load()).toEqual({ of: 'ann' })
    expect(shown()).toMatchObject({ ...NOTHING, loading: false })
    await made.query.refetch()
    await made.query.set({ of: 'ann' })
    state.visitor = 'bob'
    expect(shown()).toMatchObject({ ...NOTHING, loading: false })
    fails = true
    await made.query.load()
    expect(shown()).toMatchObject({ ...NOTHING, loading: false })
  })
})

describe.each([
  ['getby.js/reactive', createAction(unfollowed)],
  ['getby.js/svelte', svelteAction],
  ['getby.js/vue', vueAction],
])('an action of a module on a server: %s', (_, make) => {
  it('keeps no failure for the next visitor, and is not pending for them', async () => {
    const { api, state } = site({ fail: () => true })
    const send = make(api, (title: string, own) => own.post('/todos', { title }))
    const run = send.run('of ann')
    expect(send.pending).toBe(false)
    expect(await run).toBeUndefined()
    state.visitor = 'bob'
    expect(send.error).toBeUndefined()
    expect(send.pending).toBe(false)
  })

  it('with a client of one visitor, keeps the failure', async () => {
    const api = createClient({
      baseURL: 'http://test',
      cache: { shared: false },
      fetch: async () => Response.json({ of: 'ann' }, { status: 403 }),
    })
    const send = make(api, (title: string, own) => own.post('/todos', { title }))
    await send.run('of ann')
    expect(send.error).toBeInstanceOf(ToriokiError)
  })
})

describe('an action of a hook that a module makes on a server', () => {
  it('keeps no failure for the next visitor', async () => {
    const { api } = site({ fail: () => true })
    const send = createHookAction(api, (title: string, own) => own.post('/todos', { title }))
    expect(await send.run('of ann')).toBeUndefined()
    expect(send.snapshot()).toEqual({ pending: false, error: undefined })
  })
})

describe('a value that is written on a server that renders with the client that fetched', () => {
  const own = () => createClient({ baseURL: 'http://test', cache: { shared: false } })

  it('is not shown where nothing is handed over', async () => {
    const mine = createQuery(unfollowed, () => 'nothing')<Mine>(own(), () => '/me')
    await mine.set({ of: 'ann' })
    expect(mine.current).toBeUndefined()
    await mine.change({ of: 'ann' }, async () => {})
    expect(mine.current).toBeUndefined()
    expect(mine.loading).toBe(true)
  })

  it('is shown when it is handed over, and not when its call says whose it is', async () => {
    const api = own()
    const make = createQuery(unfollowed, () => 'carried')
    const all = make<Mine>(api, () => '/terms')
    await all.set({ of: 'everyone' })
    expect(all.current).toEqual({ of: 'everyone' })
    const mine = make<Mine>(api, () => ({ url: '/me', headers: { authorization: 'Bearer ann' } }))
    await mine.set({ of: 'ann' })
    expect(mine.current).toBeUndefined()
    expect(JSON.stringify(api.dehydrate())).not.toContain('ann')
  })
})
