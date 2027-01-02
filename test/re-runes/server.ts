/**
 * What every `getby.js/re-runes/*` entry does on a server, where there is no `document` and
 * re-runes follows nothing. Not for a test that has imported `page.js`.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { describe, expect, it } from 'vitest'
import { type Client, type ClientOptions, createClient } from '../../src/index.js'
import type { CreateAction, CreateQuery, ResourceCall } from '../../src/reactive.js'

interface Mine {
  of: string
}

/** What is used here of the resource that `bind(api)` gives. */
interface Made<T> {
  readonly current: T | undefined
  readonly error: unknown
  load(): Promise<T | undefined>
  refetch(): Promise<void>
  invalidate(): Promise<void>
  set(value: T): void
  update(change: (value: T) => T): void
  dehydrate(): unknown
}

interface Paged extends Made<Mine[]> {
  readonly hasMore: boolean
  readonly loadingMore: boolean
  more(): Promise<void>
}

type Bind = (api: Client) => { resource: unknown; pages: unknown }

export function onServer(name: string, entry: { query: CreateQuery; action: CreateAction; bind: Bind }) {
  const { query, action } = entry
  const resourceOf = (api: Client) =>
    entry.bind(api).resource as <T>(source: () => ResourceCall | null, options?: object) => Made<T>

  /** An API that knows who asks, as by a cookie. */
  function site(cache?: ClientOptions['cache']) {
    const state = { visitor: 'ann', asked: 0, fails: false }
    const api = createClient({
      baseURL: 'http://test',
      ...(cache === undefined ? {} : { cache }),
      fetch: async () => {
        state.asked++
        const body = { of: state.visitor }
        if (state.fails) return Response.json(body, { status: 403 })
        return Response.json(body, { headers: { 'cache-control': 'private' } })
      },
    })
    return { api, state }
  }

  // What a browser shows at its first read, before it has asked.
  const FIRST = { current: undefined, loading: true, error: undefined, stale: false, storedAt: undefined }

  describe.each([
    ['the client of a module, which visitors share', undefined],
    ['a client of one visitor', { shared: false }],
  ] as const)(`${name} on a server, with %s`, (_, cache) => {
    it('shows what a browser shows at its first read, and asks nothing', async () => {
      const { api, state } = site(cache)
      const mine = query<Mine>(api, () => '/me')
      const { current, loading, error, stale, storedAt } = mine
      expect({ current, loading, error, stale, storedAt }).toEqual(FIRST)
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(state.asked).toBe(0)
      expect(query<Mine>(api, () => null).loading).toBe(false)
      expect(query<Mine>(api, () => '/me', { initial: { of: 'nobody' } }).current).toEqual({
        of: 'nobody',
      })
    })

    it('keeps nothing of `load()`, `refetch()`, `set()`, `change()` and a failure', async () => {
      const { api, state } = site(cache)
      const mine = query<Mine>(api, () => '/me')
      const shown = () => {
        const { current, loading, error, stale, storedAt } = mine
        return { current, loading, error, stale, storedAt }
      }
      await mine.load()
      expect(state.asked).toBe(1)
      expect(shown()).toEqual(FIRST)
      await mine.refetch()
      expect(shown()).toEqual(FIRST)
      await mine.set({ of: 'ann' })
      expect(shown()).toEqual(FIRST)
      await mine.change({ of: 'ann' }, async () => {})
      expect(shown()).toEqual(FIRST)
      await expect(mine.change({ of: 'ann' }, () => Promise.reject(new Error('refused')))).rejects.toThrow()
      expect(shown()).toEqual(FIRST)
      state.fails = true
      await mine.load()
      await mine.refetch()
      state.visitor = 'bob'
      expect(shown()).toEqual(FIRST)
    })
  })

  describe(`${name} on a server`, () => {
    it('gives `load()` of a query of a module the answer of the visitor who asked', async () => {
      const { api, state } = site()
      const mine = query<Mine>(api, () => '/me')
      expect(await mine.load()).toEqual({ of: 'ann' })
      state.visitor = 'bob'
      expect(await mine.load()).toEqual({ of: 'bob' })
    })

    it('keeps no failure of an action of a module', async () => {
      const { api, state } = site()
      state.fails = true
      const send = action(api, (title: string, own) => own.post('/todos', { title }))
      const run = send.run('of ann')
      expect(send.pending).toBe(false)
      expect(await run).toBeUndefined()
      expect(send.error).toBeUndefined()
    })
  })

  describe(`resource of bind(api), of ${name}, on a server`, () => {
    it('with the client of a module, keeps nothing: `load()` gives the answer to the visitor who asked', async () => {
      const { api, state } = site()
      const mine = resourceOf(api)<Mine>(() => '/me')
      expect(await mine.load()).toEqual({ of: 'ann' })
      expect([mine.current, mine.error, mine.dehydrate()]).toEqual([undefined, undefined, undefined])
      state.visitor = 'bob'
      expect(await mine.load()).toEqual({ of: 'bob' })
      expect([mine.current, mine.dehydrate()]).toEqual([undefined, undefined])
      expect(state.asked).toBe(2)
      // A failure gives nothing, and none is kept for the next visitor.
      state.fails = true
      expect(await mine.load()).toBeUndefined()
      expect(mine.error).toBeUndefined()
      expect(await resourceOf(api)<Mine>(() => null).load()).toBeUndefined()
    })

    it('with the client of a module, shows no visitor what another one wrote or fetched', async () => {
      const { api, state } = site()
      const mine = resourceOf(api)<Mine>(() => '/me', { initial: { of: 'nobody' } })
      const shown = () => [mine.current, mine.error, mine.dehydrate()]
      const FIRST = [{ of: 'nobody' }, undefined, undefined]
      expect(shown()).toEqual(FIRST)
      mine.set({ of: 'ann' })
      expect(shown()).toEqual(FIRST)
      mine.update(() => ({ of: 'ann' }))
      await mine.refetch()
      await mine.invalidate()
      expect(shown()).toEqual(FIRST)
      state.fails = true
      await mine.refetch()
      state.visitor = 'bob'
      expect(shown()).toEqual(FIRST)
    })

    it('gives two visitors who ask at once each their own answer', async () => {
      const visitor = new AsyncLocalStorage<string>()
      let open!: () => void
      const both = new Promise<void>((resolve) => {
        open = resolve
      })
      let asked = 0
      const api = createClient({
        baseURL: 'http://test',
        fetch: async (request: Request) => {
          const of = request.headers.get('authorization')
          if (++asked === 2) open()
          // Both are on their way before either is answered.
          await both
          return Response.json({ of })
        },
      })
      // A credential of the visitor belongs to the call, in its headers: the source reads whose request it is.
      const mine = resourceOf(api)<Mine>(
        () => ({ url: '/me', headers: { authorization: visitor.getStore()! } }),
        {
          staleTime: 60_000,
        },
      )
      const answers = await Promise.all([
        visitor.run('ann', () => mine.load()),
        visitor.run('bob', () => mine.load()),
      ])
      expect(answers).toEqual([{ of: 'ann' }, { of: 'bob' }])
      expect([mine.current, mine.dehydrate()]).toEqual([undefined, undefined])
      expect(await visitor.run('cid', () => mine.load())).toEqual({ of: 'cid' })
    })

    it('gives a list of pages to the one who asked, and shows no visitor what another one loaded', async () => {
      const { api, state } = site()
      const pages = entry.bind(api).pages as (source: () => ResourceCall | null, options: object) => Paged
      let left = 2
      const options = {
        initial: [{ of: 'nobody' }],
        next: () => (left-- > 0 ? `/me?left=${left}` : undefined),
      }
      const mine = pages(() => '/me', options)
      const shown = () => [mine.current, mine.error, mine.loadingMore, mine.dehydrate()]
      const FIRST = [[{ of: 'nobody' }], undefined, false, undefined]
      expect(await mine.load()).toEqual([{ of: 'ann' }])
      expect(shown()).toEqual(FIRST)
      expect(state.asked).toBe(1)
      mine.set([{ of: 'ann' }])
      await mine.more()
      expect(shown()).toEqual(FIRST)
      state.visitor = 'bob'
      left = 2
      expect(await pages(() => '/me', { ...options, all: true }).load()).toEqual(Array(3).fill({ of: 'bob' }))
      expect(await pages(() => null, options).load()).toBeUndefined()
      // Whether there is more is said of what is shown, which is the same for everybody.
      const ends = pages(() => '/me', { next: (last: Mine) => (last.of === 'ann' ? '/me?2' : undefined) })
      state.visitor = 'ann'
      ends.set([{ of: 'ann' }])
      await ends.load()
      expect([ends.current, ends.hasMore]).toEqual([undefined, false])
    })

    it('a fetcher gives its answer to the one who asked', async () => {
      const { api } = site(undefined)
      const fetched = entry.bind(api).resource as (
        source: () => number,
        fetcher: (id: number, context: { api: Client }) => Promise<unknown>,
        options?: object,
      ) => Made<unknown>
      const mine = fetched(
        () => 7,
        async (id, { api: own }) => ({ id, me: await own<Mine>('/me') }),
        { tags: ['me'] },
      )
      expect(await mine.load()).toMatchObject({ id: 7, me: { of: expect.any(String) } })
      expect(mine.current).toBeUndefined()
    })

    it('with a client of one visitor, is the resource of re-runes: `load()` keeps the answer for the page', async () => {
      const { api, state } = site({ shared: false })
      const mine = resourceOf(api)<Mine>(() => '/me')
      expect(mine.current).toBeUndefined()
      expect(state.asked).toBe(0)
      expect(await mine.load()).toEqual({ of: 'ann' })
      expect(mine.current).toEqual({ of: 'ann' })
      expect(JSON.stringify(mine.dehydrate())).toContain('ann')
    })
  })
}
