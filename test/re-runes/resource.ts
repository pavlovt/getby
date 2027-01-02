/**
 * What the `resource` of `bind(api)` does in every `getby.js/re-runes/*` entry: the `resource` of
 * re-runes, with getby under it. Each entry gives its own state and its own way to read in an effect.
 */
import { bindResource } from '@re-runes/core/reactivity'
import { describe, expect, it, vi } from 'vitest'
import { type Client, createClient } from '../../src/index.js'
import { createResource, type FetcherContext } from '../../src/re-runes/resource.js'
import type { BindOptions, ResourceCall } from '../../src/reactive.js'

interface Todo {
  id: number
  title: string
  done: boolean
}

/** What is used here of the resource that re-runes gives. */
interface Made<T> {
  readonly current: T | undefined
  readonly loading: boolean
  readonly error: unknown
  refetch(): Promise<void>
  invalidate(): Promise<void>
  set(value: T, options?: { for: ResourceCall }): void
  update(change: (value: T) => T, options?: { for: ResourceCall }): void
  load(): Promise<T | undefined>
  clear(): void
}

type Fetched = <S, T>(
  source: () => S,
  fetcher: (value: S, context: FetcherContext) => Promise<T>,
  options?: object,
) => Made<T>

type Resource = <T>(source: () => ResourceCall | null | undefined | false, options?: object) => Made<T>

export interface Tools {
  /** A value in `$state`. */
  state<V>(value: V): { get(): V; set(next: V): void }
  /** Reads in an effect, until what it gives is called. */
  watch(read: () => void): () => void
  /** Lets what waits happen: a request, and the effects after it. */
  settle(): Promise<void>
  /**
   * Whether a resource that nothing reads any more is still followed: in Vue and Angular one of a
   * module is, for ever, as re-runes says in its limits.
   */
  forEver?: boolean
}

/** An API of todos that counts what it is asked, and a client of it that counts who listens. */
function site() {
  const todos: Todo[] = [
    { id: 1, title: 'one', done: false },
    { id: 2, title: 'two', done: true },
  ]
  const asked: string[] = []
  const state: { fails: boolean; gate?: Promise<void> } = { fails: false }
  const api = createClient({
    baseURL: 'http://test',
    fetch: async (request: Request) => {
      const url = new URL(request.url)
      asked.push(`${request.method} ${url.pathname}${url.search}`)
      const body = JSON.stringify(todos)
      if (state.gate) {
        // As the `fetch` of a platform: an abort ends it.
        const { signal } = request
        await new Promise<void>((resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason))
          void state.gate!.then(resolve)
        })
        return new Response(body, { headers: { 'content-type': 'application/json' } })
      }
      if (state.fails) return Response.json({ message: 'down' }, { status: 500 })
      if (request.method === 'POST') {
        const todo = { id: todos.length + 1, done: false, ...((await request.json()) as { title: string }) }
        todos.push(todo)
        return Response.json(todo)
      }
      if (url.pathname === '/other') return Response.json({ other: asked.length })
      const done = url.searchParams.get('done')
      return Response.json(done === null ? todos : todos.filter((todo) => String(todo.done) === done))
    },
  })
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
  const gets = (path = '/todos') => asked.filter((one) => one.startsWith(`GET ${path}`)).length
  return { api, asked, state, todos, gets, listeners: () => listeners }
}

/** Whether re-runes asks a client which answers are old, which it does from the version after 0.20.1. */
export const asks = (() => {
  const client = { send: async () => 1, isOld: () => true }
  const probe = bindResource(client)<number>(() => '/', { staleTime: 60_000 })
  probe.set(1)
  return probe.loading
})()

/** What `bind(api)` gives to re-runes, with a resource that keeps nothing: what it answers, in any version. */
function asked(api: Client, options?: object, paged = false) {
  let client!: {
    send(call: ResourceCall, context: { signal: AbortSignal }): Promise<unknown>
    follow(old: () => void, shown: () => ResourceCall | undefined): () => void
    isOld(call: ResourceCall, at: number): boolean
  }
  const stub = { error: undefined, dehydrate: () => undefined }
  for (const name of ['set', 'update', 'refetch', 'invalidate', 'load'])
    Object.assign(stub, { [name]: () => {} })
  createResource<(source: () => ResourceCall, options?: object) => unknown>(
    (given) => {
      client = given as typeof client
      return () => stub
    },
    false,
    paged,
  )(api)(() => '/todos', options)
  const { signal } = new AbortController()
  return { client, send: (call: ResourceCall) => client.send(call, { signal }) }
}

export function resourceContract(
  name: string,
  bind: (api: Client, options?: BindOptions) => { resource: unknown },
  tools: Tools,
) {
  const { state, watch, settle, forEver = false } = tools
  const make = () => {
    const made = site()
    return { ...made, resource: bind(made.api).resource as Resource }
  }
  const titles = (list: Todo[] | undefined) => list?.map((todo) => todo.title)

  describe(`resource of bind(api), of ${name}`, () => {
    it('sends the call that the source gives, and again when its state changes', async () => {
      const { resource, asked } = make()
      const done = state(false)
      const todos = resource<Todo[]>(() => ({ url: '/todos', query: { done: done.get() } }))
      expect(asked).toEqual([])
      const stop = watch(() => void todos.current)
      await settle()
      expect(asked).toEqual(['GET /todos?done=false'])
      expect(titles(todos.current)).toEqual(['one'])
      done.set(true)
      await settle()
      expect(asked).toEqual(['GET /todos?done=false', 'GET /todos?done=true'])
      expect(titles(todos.current)).toEqual(['two'])
      stop()
    })

    it('shows a write through the client, with no `refetch()`', async () => {
      const { api, resource, gets } = make()
      const todos = resource<Todo[]>(() => '/todos')
      const stop = watch(() => void todos.current)
      await settle()
      expect(titles(todos.current)).toEqual(['one', 'two'])
      await api.post('/todos', { title: 'three' })
      await settle()
      expect(titles(todos.current)).toEqual(['one', 'two', 'three'])
      expect(gets()).toBe(2)
      stop()
    })

    it('asks nothing for a write to another path', async () => {
      const { api, resource, gets } = make()
      const todos = resource<Todo[]>(() => '/todos')
      const stop = watch(() => void todos.current)
      await settle()
      await api.post('/other', { title: 'elsewhere' })
      await api.invalidate('/other')
      await settle()
      expect(gets()).toBe(1)
      stop()
    })

    it('hears a drop of an answer that it keeps and does not show', async () => {
      const { api, resource, asked } = make()
      const path = state('/todos')
      // The resource says itself that its answers stay fresh: getby must still reach them.
      const shown = resource<unknown>(() => path.get(), { staleTime: 60_000 })
      const stop = watch(() => void shown.current)
      await settle()
      path.set('/other')
      await settle()
      expect(asked).toEqual(['GET /todos', 'GET /other'])
      await api.post('/todos', { title: 'three' })
      await settle()
      path.set('/todos')
      await settle()
      expect(titles(shown.current as Todo[])).toEqual(['one', 'two', 'three'])
      stop()
    })

    it(`listens while it is read, and ${forEver ? 'goes on, as re-runes does there' : 'leaves no listener after the last reader'}`, async () => {
      const { resource, listeners } = make()
      const todos = resource<Todo[]>(() => '/todos')
      expect(listeners()).toBe(0)
      const first = watch(() => void todos.current)
      const second = watch(() => void todos.loading)
      await settle()
      expect(listeners()).toBe(1)
      first()
      await settle()
      expect(listeners()).toBe(1)
      second()
      await settle()
      expect(listeners()).toBe(forEver ? 1 : 0)
    })

    it('sees at the next reader a drop that came while nobody read', async () => {
      const { api, resource, gets } = make()
      const todos = resource<Todo[]>(() => ({ url: '/todos', cache: { staleTime: 60_000 } }), {
        staleTime: 60_000,
      })
      const stop = watch(() => void todos.current)
      await settle()
      stop()
      await settle()
      await api.post('/todos', { title: 'three' })
      const again = watch(() => void todos.current)
      await settle()
      expect(titles(todos.current)).toEqual(['one', 'two', 'three'])
      expect(gets()).toBe(2)
      again()
    })

    it.skipIf(!asks)('is loading from the first read after a drop that came while nobody read', async () => {
      const { api, resource, gets } = make()
      const path = state('/todos')
      const shown = resource<unknown>(() => path.get(), { staleTime: 60_000 })
      const load = async () => {
        const stop = watch(() => void shown.current)
        await settle()
        stop()
        await settle()
      }
      await load()
      path.set('/other')
      await load()
      expect(shown.loading).toBe(false)
      if (forEver) return
      await api.post('/todos', { title: 'three' })
      // Each call for itself: this one was not dropped, and its reader sees nothing of the drop.
      expect(shown.loading).toBe(false)
      const seen: boolean[] = []
      const stop = watch(() => void seen.push(shown.loading))
      await settle()
      expect([new Set(seen), gets('/other')]).toEqual([new Set([false]), 1])
      // The drop is not forgotten for the other.
      path.set('/todos')
      expect(shown.loading).toBe(true)
      await settle()
      expect(titles(shown.current as Todo[])).toEqual(['one', 'two', 'three'])
      expect(gets()).toBe(2)
      stop()
    })

    it('answers which call was dropped while nobody read', async () => {
      const { api } = make()
      const { client, send } = asked(api)
      const at = Date.now()
      await send('/todos')
      await send('/other')
      const old = () => [client.isOld('/todos', at), client.isOld('/other', at)]
      expect(old()).toEqual([false, false])
      await api.invalidate('/todos')
      expect(old()).toEqual([true, false])
      // No blanket drop at the next reader: re-runes asks. And what was missed stays so after it.
      let all = 0
      const end = client.follow(
        () => void all++,
        () => '/other',
      )
      expect([all, old()]).toEqual([0, [true, false]])
      // What is written after it is new, and so is a new answer.
      await settle()
      expect(client.isOld('/todos', Date.now())).toBe(false)
      await send('/todos')
      expect(old()).toEqual([false, false])
      end()
      await api.invalidate()
      expect(old()).toEqual([true, true])
    })

    it('takes any missed drop for one of an answer whose place is not known', async () => {
      const { api } = make()
      const { client } = asked(api, { hydrate: { key: '"/todos"', data: [] } })
      const at = Date.now()
      expect(client.isOld('/todos', at)).toBe(false)
      await api.invalidate('/elsewhere')
      expect(client.isOld('/todos', at)).toBe(true)
      client.follow(
        () => {},
        () => '/todos',
      )()
      expect(client.isOld('/todos', at)).toBe(true)
    })

    it('takes an answer for old when too much has happened since to know', async () => {
      const { api } = make()
      const { client, send } = asked(api)
      await send('/todos')
      for (let n = 0; n < 300; n++) await api.invalidate('/elsewhere')
      expect(client.isOld('/todos', Date.now())).toBe(true)
    })

    it('tells a re-runes that does not ask that all are old, as before', async () => {
      const { api } = make()
      const { client, send } = asked(api)
      await send('/todos')
      await api.invalidate('/elsewhere')
      let all = 0
      client.follow(
        () => void all++,
        () => '/todos',
      )()
      expect(all).toBe(1)
    })

    it('has a list of pages old when one of its pages was dropped', async () => {
      const { api } = make()
      const { client, send } = asked(api, { next: () => '/other' }, true)
      const at = Date.now()
      await send('/todos')
      await send('/other')
      await api.invalidate('/elsewhere')
      expect(client.isOld('/todos', at)).toBe(false)
      let all = 0
      const old = () => void all++
      client.follow(old, () => '/todos')()
      expect(all).toBe(0)
      await api.invalidate('/other')
      expect(client.isOld('/todos', at)).toBe(true)
      client.follow(old, () => '/todos')()
      expect(all).toBe(1)
    })

    it('shows an answer that `api.set` stored, and asks for nothing', async () => {
      const { api, resource, gets } = make()
      const call = { url: '/todos', cache: { staleTime: 60_000 } }
      const todos = resource<Todo[]>(() => call)
      const stop = watch(() => void todos.current)
      await settle()
      expect(gets()).toBe(1)
      await api.set('/todos', [{ id: 9, title: 'written', done: false }], { cache: { staleTime: 60_000 } })
      await settle()
      expect(titles(todos.current)).toEqual(['written'])
      // Its own answer is stored too: that is no news, and it asks without end for none of them.
      await settle()
      expect(gets()).toBe(1)
      stop()
    })

    describe('with an answer of the server, given as `hydrate`', () => {
      const answer = (key: string) => ({
        hydrate: { key, data: [{ id: 1, title: 'of the server', done: false }] },
      })

      it('asks for nothing at first, nor for a drop of another path, and shows a write to its own', async () => {
        const { api, resource, gets } = make()
        const todos = resource<Todo[]>(() => '/todos', answer('"/todos"'))
        const stop = watch(() => void todos.current)
        await settle()
        await api.invalidate('/other')
        await settle()
        expect([titles(todos.current), gets()]).toEqual([['of the server'], 0])
        await api.post('/todos', { title: 'three' })
        await settle()
        expect(titles(todos.current)).toEqual(['one', 'two', 'three'])
        expect(gets()).toBe(1)
        stop()
      })

      it('hears a drop that comes as soon as it is read', async () => {
        const { api, resource, gets } = make()
        const todos = resource<Todo[]>(() => '/todos', answer('"/todos"'))
        const stop = watch(() => void todos.current)
        void api.invalidate('/todos')
        await settle()
        expect(titles(todos.current)).toEqual(['one', 'two'])
        expect(gets()).toBe(1)
        stop()
      })

      it('shows what `api.set` stored for its call, and asks for nothing', async () => {
        const { api, resource, gets } = make()
        const todos = resource<Todo[]>(() => '/todos', answer('"/todos"'))
        const stop = watch(() => void todos.current)
        await settle()
        await api.set('/todos', [{ id: 9, title: 'written', done: false }])
        await settle()
        expect([titles(todos.current), gets()]).toEqual([['written'], 0])
        stop()
      })

      it('shows what `api.set` stored as soon as it is read, also with a drop right after it', async () => {
        const { api, resource, state: server, gets } = make()
        server.gate = new Promise(() => {})
        const todos = resource<Todo[]>(() => '/todos', answer('"/todos"'))
        // Where its answer is kept takes longer to find than the write.
        const where = api.where
        Object.defineProperty(api, 'where', {
          value: async (...given: Parameters<Client['where']>) => {
            const found = await where(...given)
            await new Promise((resolve) => setTimeout(resolve, 20))
            return found
          },
        })
        const stop = watch(() => void todos.current)
        // Until it is followed, in every framework.
        await Promise.resolve()
        await api.set('/todos', [{ id: 9, title: 'written', done: false }])
        await api.invalidate('/todos')
        await new Promise((resolve) => setTimeout(resolve, 60))
        await settle()
        expect([titles(todos.current), todos.loading, gets()]).toEqual([['written'], true, 1])
        stop()
      })

      it('hears a drop of it also when the source has moved on before it was read', async () => {
        const { api, resource } = make()
        const path = state('/todos')
        const shown = resource<unknown>(() => path.get(), { ...answer('"/todos"'), staleTime: 60_000 })
        path.set('/other')
        const stop = watch(() => void shown.current)
        await settle()
        await api.post('/todos', { title: 'three' })
        await settle()
        path.set('/todos')
        await settle()
        expect(titles(shown.current as Todo[])).toEqual(['one', 'two', 'three'])
        stop()
      })
    })

    it('leaves what is fresh to getby: a call that it keeps is not sent to the server again', async () => {
      const { resource, gets } = make()
      const done = state(false)
      const todos = resource<Todo[]>(() => ({
        url: '/todos',
        query: { done: done.get() },
        cache: { staleTime: 60_000 },
      }))
      const stop = watch(() => void todos.current)
      await settle()
      done.set(true)
      await settle()
      done.set(false)
      await settle()
      expect(titles(todos.current)).toEqual(['one'])
      expect(gets()).toBe(2)
      stop()
    })

    it('has the error of the client, and asks again after a drop', async () => {
      const { api, resource, state: server, gets } = make()
      server.fails = true
      const todos = resource<Todo[]>(() => '/todos')
      const stop = watch(() => void [todos.current, todos.error])
      await settle()
      expect((todos.error as { status?: number }).status).toBe(500)
      expect(todos.current).toBeUndefined()
      server.fails = false
      await api.invalidate('/todos')
      await settle()
      expect(todos.error).toBeUndefined()
      expect(titles(todos.current)).toEqual(['one', 'two'])
      expect(gets()).toBe(2)
      stop()
    })

    it('is the resource of re-runes: `when`, `initial`, `set` with `for`, and `refetch()`', async () => {
      const { resource, gets } = make()
      const on = state(false)
      const done = state(false)
      const todos = resource<Todo[]>(() => ({ url: '/todos', query: { done: done.get() } }), {
        when: () => on.get(),
        // Its own answers stay: what `set` wrote is not asked for again at once.
        staleTime: 60_000,
      })
      expect(resource<Todo[]>(() => '/other', { initial: [] }).current).toEqual([])
      const stop = watch(() => void todos.current)
      await settle()
      expect([todos.current, gets()]).toEqual([undefined, 0])
      on.set(true)
      await settle()
      expect(titles(todos.current)).toEqual(['one'])
      todos.set([{ id: 7, title: 'set', done: true }], { for: { url: '/todos', query: { done: true } } })
      done.set(true)
      await settle()
      expect(titles(todos.current)).toEqual(['set'])
      await todos.refetch()
      await settle()
      expect(titles(todos.current)).toEqual(['two'])
      stop()
    })

    it('asks the server at `refetch()` and `invalidate()`, also where getby keeps a fresh answer', async () => {
      const { resource, gets, todos: rows } = make()
      const todos = resource<Todo[]>(() => ({ url: '/todos', cache: { staleTime: 60_000 } }))
      const stop = watch(() => void todos.current)
      await settle()
      rows[0]!.title = 'changed elsewhere'
      await todos.refetch()
      await settle()
      expect([titles(todos.current), gets()]).toEqual([['changed elsewhere', 'two'], 2])
      rows[0]!.title = 'and again'
      await todos.invalidate()
      await settle()
      expect([titles(todos.current), gets()]).toEqual([['and again', 'two'], 3])
      // A load is answered from what is fresh, as the one of a query is.
      await todos.load()
      expect(gets()).toBe(3)
      stop()
    })

    it('does not ask for what its own `set()` or `update()` has written in the `update` of a write', async () => {
      const { api, resource, gets } = make()
      const todos = resource<Todo[]>(() => '/todos')
      const done = resource<Todo[]>(() => '/todos?done=true')
      const stop = watch(() => void [todos.current, done.current])
      await settle()
      const add = { update: (todo: Todo) => todos.update((all) => [...all, { ...todo, title: 'mine' }]) }
      await api.post('/todos', { title: 'three' }, add)
      await settle()
      expect([titles(todos.current), gets('/todos?done')]).toEqual([['one', 'two', 'mine'], 2])
      expect(gets()).toBe(3)
      // A drop after it is another one.
      await api.invalidate('/todos')
      await settle()
      expect([titles(todos.current), gets()]).toEqual([['one', 'two', 'three'], 5])
      stop()
    })

    it.runIf(asks)(
      'asks only for what it shows, and for the calls before it when they are read',
      async () => {
        const { api, resource, gets } = make()
        const url = state('/todos')
        const todos = resource<Todo[]>(() => url.get(), { staleTime: 60_000 })
        const stop = watch(() => void todos.current)
        await settle()
        url.set('/todos?done=true')
        await settle()
        const add = { update: () => todos.update((all) => all.slice(1)) }
        const shown = titles(todos.current)!
        await api.post('/todos', { title: 'three' }, add)
        await settle()
        expect([titles(todos.current), gets('/todos?done')]).toEqual([shown.slice(1), 1])
        url.set('/todos')
        await settle()
        expect([titles(todos.current), gets()]).toEqual([['one', 'two', 'three'], 3])
        stop()
      },
    )

    it('does not ask for what was deleted, until somebody reads it anew', async () => {
      const { api, resource, gets } = make()
      const on = state(true)
      const other = state(0)
      const one = resource<Todo[]>(() => on.get() && '/other', { staleTime: 60_000 })
      const list = resource<Todo[]>(() => '/todos', { staleTime: 60_000 })
      const stop = watch(() => void [other.get(), one.current, one.loading, list.current])
      await settle()
      await api.delete('/other', { invalidates: 'auto' })
      await settle()
      other.set(1)
      await settle()
      expect([gets('/other'), gets()]).toEqual([1, 1])
      on.set(false)
      await settle()
      on.set(true)
      await settle()
      expect(gets('/other')).toBe(asks ? 2 : 1)
      stop()
    })

    it('keeps to `cache: false` of a call at `refetch()`', async () => {
      const { api, resource, gets } = make()
      const call = { url: '/todos', cache: false as const }
      const todos = resource<Todo[]>(() => call)
      const stop = watch(() => void todos.current)
      await settle()
      await todos.refetch()
      expect(gets()).toBe(2)
      expect(await api.peek('/todos')).toBeUndefined()
      stop()
    })

    it('does not go back to an answer of getby from before `set()` or `update()`', async () => {
      const { resource, gets, todos: rows } = make()
      const call = (done: boolean) => ({ url: '/todos', query: { done }, cache: { staleTime: 60_000 } })
      const on = state(true)
      const todos = resource<Todo[]>(() => on.get() && call(false))
      let stop = watch(() => void todos.current)
      await settle()
      expect([titles(todos.current), gets()]).toEqual([['one'], 1])
      // Saved in a way that drops nothing here, and written by hand.
      rows[0]!.title = 'saved'
      todos.update((list) => list.map((todo) => ({ ...todo, title: 'saved' })))
      expect(titles(todos.current)).toEqual(['saved'])
      on.set(false)
      await settle()
      on.set(true)
      await settle()
      expect([titles(todos.current), gets()]).toEqual([['saved'], 2])
      on.set(false)
      await settle()
      stop()

      // Another resource of the same client has no more than getby's answer to start from.
      rows[0]!.title = 'saved twice'
      todos.set([{ id: 1, title: 'saved twice', done: false }], { for: call(false) })
      const other = resource<Todo[]>(() => call(false))
      stop = watch(() => void other.current)
      await settle()
      expect([titles(other.current), gets()]).toEqual([['saved twice'], 3])
      stop()

      // What was stored after the write is as good as ever.
      const third = resource<Todo[]>(() => call(false))
      stop = watch(() => void third.current)
      await settle()
      expect([titles(third.current), gets()]).toEqual([['saved twice'], 3])
      stop()
    })

    it('takes an answer that `api.set` stored for a call that it keeps and does not show', async () => {
      const { api, resource, asked } = make()
      const path = state('/todos')
      // The resource says itself that its answers stay fresh, so it asks getby for nothing.
      const shown = resource<unknown>(() => path.get(), { staleTime: 60_000 })
      const stop = watch(() => void shown.current)
      await settle()
      path.set('/other')
      await settle()
      await api.set('/todos', [{ id: 9, title: 'written', done: false }])
      await settle()
      path.set('/todos')
      await settle()
      expect(titles(shown.current as Todo[])).toEqual(['written'])
      expect(asked).toEqual(['GET /todos', 'GET /other'])
      stop()
    })

    describe('with a write by `api.set`', () => {
      const cache = { staleTime: 60_000 }
      const written: Todo[] = [{ id: 9, title: 'written', done: false }]

      it('shows it from the first read, where nothing read the resource when it came', async () => {
        const { api, resource, gets } = make()
        const todos = resource<Todo[]>(() => ({ url: '/todos', cache }))
        const stop = watch(() => void todos.current)
        await settle()
        stop()
        await settle()
        await api.set('/todos', written, { cache })
        const seen: unknown[] = []
        const again = watch(() => void seen.push(titles(todos.current)))
        await settle()
        expect(seen.length).toBeGreaterThan(0)
        expect(seen.every((one) => JSON.stringify(one) === '["written"]')).toBe(true)
        expect(gets()).toBe(1)
        again()
      })

      it('shows it while a drop right after it has the server asked, also a second time', async () => {
        const { api, resource, state: server, gets } = make()
        const todos = resource<Todo[]>(() => '/todos')
        const stop = watch(() => void todos.current)
        await settle()
        server.gate = new Promise(() => {})
        for (const title of ['first', 'second']) {
          await api.set('/todos', [{ id: 9, title, done: false }])
          await api.invalidate('/todos')
          await settle()
          expect([titles(todos.current), todos.loading]).toEqual([[title], true])
        }
        expect(gets()).toBe(3)
        stop()
      })

      it('shows it, and has the server asked, also when it was not awaited before the drop', async () => {
        const { api, resource, state: server, gets } = make()
        const todos = resource<Todo[]>(() => '/todos')
        const stop = watch(() => void todos.current)
        await settle()
        server.gate = new Promise(() => {})
        void api.set('/todos', [{ id: 9, title: 'mine', done: false }])
        await api.invalidate('/todos')
        await settle()
        expect([titles(todos.current), todos.loading, gets()]).toEqual([['mine'], true, 2])
        stop()
      })

      it('gives nothing to a resource that was cleared, when nothing reads it', async () => {
        const { api } = make()
        const who = state('a')
        const call = () => ({ url: '/todos', cache })
        const mine = api.create({ cache: { scope: () => who.get() } })
        const todos = (bind(mine).resource as Resource)<Todo[]>(call, { staleTime: 60_000 })
        const stop = watch(() => void todos.current)
        await settle()
        stop()
        await settle()
        if (forEver) return
        todos.clear()
        // It is still of the one who has gone.
        await mine.set('/todos', written, { cache })
        await settle()
        who.set('b')
        const seen: unknown[] = []
        const again = watch(() => void seen.push(titles(todos.current)))
        await settle()
        expect(seen).not.toContainEqual(['written'])
        expect(titles(todos.current)).toEqual(['one', 'two'])
        again()
      })

      it('keeps it when it comes while the call is asked for', async () => {
        const { api, resource, state: server, gets } = make()
        let open = () => {}
        server.gate = new Promise((resolve) => {
          open = resolve
        })
        const todos = resource<Todo[]>(() => ({ url: '/todos', cache }))
        const seen: unknown[] = []
        const stop = watch(() => void seen.push(titles(todos.current)))
        await settle()
        expect(gets()).toBe(1)
        await api.set('/todos', written, { cache })
        open()
        await settle()
        expect([titles(todos.current), todos.loading, todos.error]).toEqual([['written'], false, undefined])
        expect(seen).not.toContainEqual(['one', 'two'])
        // What is asked for after it is newer.
        await todos.refetch()
        await settle()
        expect([titles(todos.current), gets()]).toEqual([['one', 'two'], 2])
        stop()
      })

      it('shows an answer that was asked for after it, as the cache does', async () => {
        const { api, resource, state: server, todos: rows } = make()
        let open = () => {}
        server.gate = new Promise((resolve) => {
          open = resolve
        })
        const todos = resource<Todo[]>(() => '/todos')
        const stop = watch(() => void todos.current)
        await settle()
        await api.set('/todos', written)
        delete server.gate
        rows[0]!.title = 'newer'
        // The request of the resource still runs, and its answer is the oldest.
        await api.get('/todos')
        await settle()
        open()
        await settle()
        const kept = (await api.peek<Todo[]>('/todos'))?.data
        expect([titles(todos.current), titles(kept)]).toEqual([
          ['newer', 'two'],
          ['newer', 'two'],
        ])
        stop()
      })

      it('leaves the request to a query and a plain call that wait for it too', async () => {
        const { api, resource, state: server, gets } = make()
        let open = () => {}
        server.gate = new Promise((resolve) => {
          open = resolve
        })
        // With no `staleTime`: one who asks again is answered by the server, not by what was written.
        const call = { url: '/todos' }
        const todos = resource<Todo[]>(() => call)
        const stop = watch(() => void todos.current)
        await settle()
        const { query } = bind(api) as unknown as { query: (source: () => ResourceCall) => Made<Todo[]> }
        const asked = query(() => call)
        const end = watch(() => void asked.current)
        const plain = api.get<Todo[]>('/todos')
        await settle()
        expect(gets()).toBe(1)
        await api.set('/todos', written)
        await settle()
        expect(titles(todos.current)).toEqual(['written'])
        open()
        await plain
        await settle()
        expect(gets()).toBe(1)
        const kept = (await api.peek<Todo[]>('/todos'))?.data
        expect([titles(todos.current), titles(asked.current), titles(kept)]).toEqual([
          ['written'],
          ['written'],
          ['written'],
        ])
        end()
        stop()
      })

      it.each(['query', 'plain call'])('leaves it to a %s alone', async (kind) => {
        const { api, resource, state: server, gets } = make()
        let open = () => {}
        server.gate = new Promise((resolve) => {
          open = resolve
        })
        // With no `staleTime`: one who asks again is answered by the server, not by what was written.
        const call = { url: '/todos' }
        const todos = resource<Todo[]>(() => call)
        const stop = watch(() => void todos.current)
        await settle()
        const { query } = bind(api) as unknown as { query: (source: () => ResourceCall) => Made<Todo[]> }
        const asked = kind === 'query' ? query(() => call) : undefined
        const end = asked && watch(() => void asked.current)
        const plain = asked ? undefined : api.get<Todo[]>('/todos')
        await settle()
        await api.set('/todos', written)
        open()
        await plain
        await settle()
        const kept = (await api.peek<Todo[]>('/todos'))?.data
        expect([gets(), titles(todos.current), titles(kept)]).toEqual([1, ['written'], ['written']])
        if (asked) expect(titles(asked.current)).toEqual(['written'])
        end?.()
        stop()
      })

      it('asks the server for nothing after `set()`, when it stored the same', async () => {
        const { api, resource, gets } = make()
        const read = async () => {
          const todos = resource<Todo[]>(() => ({ url: '/todos', cache }))
          const stop = watch(() => void todos.current)
          await settle()
          stop()
          await settle()
          return todos
        }
        const todos = await read()
        await api.set('/todos', written, { cache })
        await settle()
        todos.set(written.map((todo) => ({ ...todo })))
        expect([titles((await read()).current), gets()]).toEqual([['written'], 1])
        todos.update((list) => [...list])
        expect([titles((await read()).current), gets()]).toEqual([['written'], 1])
        // Another answer is not the one that is kept, and what was said to be old stays so.
        todos.set([])
        expect([titles((await read()).current), gets()]).toEqual([['one', 'two'], 2])
        void todos.invalidate()
        todos.set([...(await api.peek<Todo[]>('/todos', { cache }))!.data])
        expect([titles((await read()).current), gets()]).toEqual([['one', 'two'], 3])
      })
    })

    describe('with a fetcher', () => {
      const made = (options?: object, binding?: BindOptions) => {
        const all = site()
        const resource = bind(all.api, binding).resource as Fetched
        const which = state('/todos')
        let runs = 0
        const board = resource(
          () => which.get(),
          async (path, { api }) => {
            runs++
            const [todos, other] = await Promise.all([api<Todo[]>(path), api<{ other: number }>('/other')])
            return { titles: titles(todos), other: other.other }
          },
          options,
        )
        return { ...all, which, board, runs: () => runs }
      }

      it('runs it for the value of the source, and again when a call inside is dropped', async () => {
        const { api, board, which, runs, gets } = made()
        const stop = watch(() => void board.current)
        await settle()
        expect(board.current?.titles).toEqual(['one', 'two'])
        which.set('/todos?done=true')
        await settle()
        expect([board.current?.titles, runs()]).toEqual([['two'], 2])
        await api.post('/todos', { title: 'three', done: true })
        await settle()
        expect([board.current?.titles, runs()]).toEqual([['two', 'three'], 3])
        // What no call inside has read is nothing to it.
        await api.invalidate('/elsewhere')
        await api.invalidate({ tags: ['board'] })
        await settle()
        expect(runs()).toBe(3)
        await api.invalidate('/other')
        await settle()
        expect([runs(), gets('/other')]).toEqual([4, 4])
        await api.invalidate()
        await settle()
        expect(runs()).toBe(5)
        stop()
      })

      it('hears a drop of its `tags`, which reaches the calls inside too', async () => {
        for (const tags of [['board', ['user', 1]], (path: string) => [path, 'board', ['user', 1]]]) {
          const { api, board, runs, asked } = made({ tags, staleTime: 60_000 })
          const stop = watch(() => void board.current)
          await settle()
          expect(asked).toHaveLength(2)
          await api.invalidate({ tags: ['board'] })
          await settle()
          expect([runs(), asked.length]).toEqual([2, 4])
          await api.invalidate({ tags: [['user']] })
          await settle()
          expect([runs(), asked.length]).toEqual([3, 6])
          stop()
        }
      })

      it('hears a drop that came while nothing read it', async () => {
        const { api, board, runs } = made({ staleTime: 60_000 })
        const stop = watch(() => void board.current)
        await settle()
        if (!forEver) stop()
        await api.invalidate('/other')
        const end = watch(() => void board.current)
        await settle()
        expect(runs()).toBe(2)
        end()
        if (forEver) stop()
      })

      it('asks the server at `refetch()` and after a write by hand, and the cache of getby else', async () => {
        const { board, asked, which } = made()
        const stop = watch(() => void board.current)
        await settle()
        await board.refetch()
        await settle()
        expect(asked).toHaveLength(4)
        // `/other` is as fresh as it was.
        board.set({ titles: ['mine'], other: 0 }, { for: '/todos' })
        expect(board.current?.titles).toEqual(['mine'])
        await board.invalidate()
        await settle()
        expect([board.current?.titles, asked.length]).toEqual([['one', 'two'], 6])
        which.set('/todos?done=true')
        await settle()
        expect(board.current?.titles).toEqual(['two'])
        stop()
      })

      it.skipIf(tools.forEver)('ends its calls with the last reader, and not with `finish`', async () => {
        for (const finish of [false, true]) {
          const { api, board, state: server, gets } = made({}, { resource: { finish } })
          let open = () => {}
          server.gate = new Promise((resolve) => {
            open = resolve
          })
          const stop = watch(() => void board.current)
          await vi.waitFor(() => expect(gets()).toBe(1))
          stop()
          await settle()
          open()
          await settle()
          expect((await api.peek('/todos')) !== undefined).toBe(finish)
        }
      })

      it('puts the failure of a call in `error`', async () => {
        const { board, state: server } = made()
        server.fails = true
        const stop = watch(() => void [board.current, board.error])
        await settle()
        expect(board.error).toMatchObject({ status: 500 })
        stop()
      })

      it('leaves a client with `cache: false` without a cache', async () => {
        const { api, asked } = site()
        const off = api.create({ cache: false })
        const resource = bind(off).resource as Fetched
        const one = resource(
          () => 1,
          (_, { api: own }) => own<Todo[]>('/todos'),
          { tags: ['a'] },
        )
        const stop = watch(() => void one.current)
        await settle()
        expect(titles(one.current)).toEqual(['one', 'two'])
        expect(await api.peek('/todos')).toBeUndefined()
        expect(asked).toHaveLength(1)
        stop()
      })
    })

    it('`refetchInterval` asks the server, whatever is fresh, while it is read', async () => {
      const { resource, gets } = make()
      const call = { url: '/todos', cache: { staleTime: 60_000 } }
      const todos = resource<Todo[]>(() => call, { refetchInterval: 40 })
      const stop = watch(() => void todos.current)
      await vi.waitFor(() => expect(gets()).toBeGreaterThan(2))
      if (forEver) return
      stop()
      await settle()
      const before = gets()
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(gets()).toBe(before)
      // A new reader has the answer that is fresh.
      const end = watch(() => void todos.current)
      await settle()
      expect(gets()).toBe(before)
      end()
    })

    it.skipIf(tools.forEver)(
      'with `finish` keeps the answer of a request that nobody waits for',
      async () => {
        for (const finish of [false, true]) {
          const sent: Request[] = []
          let open = () => {}
          const api = createClient({
            baseURL: 'http://localhost',
            cache: { staleTime: 60_000 },
            fetch: async (input, init) => {
              const request = new Request(input, init)
              sent.push(request)
              await new Promise<void>((resolve, reject) => {
                open = resolve
                request.signal.addEventListener('abort', () => reject(request.signal.reason))
              })
              return Response.json([{ id: 1, title: 'one' }])
            },
          })
          const resource = bind(api, { resource: { finish } }).resource as Resource
          const todos = resource<Todo[]>(() => '/todos')
          const stop = watch(() => void todos.current)
          await vi.waitFor(() => expect(sent).toHaveLength(1))
          stop()
          await settle()
          expect(sent[0]!.signal.aborted).toBe(!finish)
          open()
          await settle()
          const again = resource<Todo[]>(() => '/todos')
          const end = watch(() => void again.current)
          await settle()
          open()
          await settle()
          expect([titles(again.current), sent.length]).toEqual([['one'], finish ? 1 : 2])
          // A drop and `refetch()` do not wait for the one before.
          for (const anew of [() => api.invalidate('/todos'), () => void again.refetch()]) {
            const before = sent.length
            void again.refetch()
            await vi.waitFor(() => expect(sent).toHaveLength(before + 1))
            void anew()
            await vi.waitFor(() => expect(sent).toHaveLength(before + 2))
            expect(sent[before]!.signal.aborted).toBe(true)
            open()
            await settle()
          }
          end()
        }
      },
    )

    describe('with `forgetDropped`', () => {
      const forgetful = (given: object = {}) => {
        const made = site()
        const options = { resource: { forgetDropped: true } }
        const resource = bind(made.api, options).resource as Resource
        const path = state<string>('/todos')
        const shown = resource<unknown>(() => path.get(), given)
        /** Reads each of the paths, one after another, and leaves. */
        const visit = async (...paths: string[]) => {
          for (const one of paths) {
            path.set(one)
            const stop = watch(() => void shown.current)
            await settle()
            stop()
            await settle()
          }
        }
        /** What a reader that comes now begins with. */
        const at = (one: string) => {
          path.set(one)
          return shown.current
        }
        return { ...made, resource, path, shown, visit, at }
      }

      it.skipIf(forEver)('forgets what was dropped while nobody read it, and nothing else', async () => {
        const { api, shown, visit, at, gets } = forgetful({ initial: 'none' })
        await visit('/todos', '/other')
        const other = at('/other')
        expect([titles(at('/todos') as Todo[]), other]).toEqual([['one', 'two'], { other: 2 }])
        await api.invalidate('/elsewhere')
        expect(titles(at('/todos') as Todo[])).toEqual(['one', 'two'])
        await api.post('/todos', { title: 'three' })
        expect([at('/other'), at('/todos'), shown.loading]).toEqual([other, 'none', true])
        await visit('/todos')
        expect([titles(at('/todos') as Todo[]), gets()]).toEqual([['one', 'two', 'three'], 2])
      })

      it.skipIf(forEver)('keeps what was written after a drop when another address is dropped', async () => {
        const { api, shown, visit, at } = forgetful({ initial: 'none' })
        await visit('/todos', '/other')
        await api.post('/todos', { title: 'three' })
        at('/other')
        const mine = [{ id: 9, title: 'mine' }]
        shown.set(mine, { for: '/todos' })
        await api.invalidate('/elsewhere')
        expect(titles(at('/todos') as Todo[])).toEqual(['mine'])
        await api.invalidate('/todos')
        expect(at('/todos')).toBe('none')
      })

      it.skipIf(forEver)('has the answers from before without the option', async () => {
        const { api, resource } = make()
        const todos = resource<Todo[]>(() => '/todos')
        const stop = watch(() => void todos.current)
        await settle()
        stop()
        await settle()
        await api.invalidate('/todos')
        expect(titles(todos.current)).toEqual(['one', 'two'])
      })

      it.skipIf(forEver)('forgets what was dropped and not answered when its reader left', async () => {
        const { api, state: server, path, shown, at } = forgetful()
        const stop = watch(() => void shown.current)
        await settle()
        path.set('/other')
        await settle()
        path.set('/todos')
        await settle()
        let open = () => {}
        server.gate = new Promise((resolve) => {
          open = resolve
        })
        await api.invalidate('/todos')
        await settle()
        // While it is read the old answer stays.
        expect(titles(shown.current as Todo[])).toEqual(['one', 'two'])
        stop()
        await settle()
        open()
        expect([at('/todos'), at('/other')]).toEqual([undefined, { other: 2 }])
      })

      it.skipIf(forEver)('keeps what was answered after a drop, when its reader leaves', async () => {
        const { api, shown, at } = forgetful()
        const stop = watch(() => void shown.current)
        await settle()
        await api.post('/todos', { title: 'three' })
        await settle()
        stop()
        await settle()
        await api.invalidate('/elsewhere')
        expect(titles(at('/todos') as Todo[])).toEqual(['one', 'two', 'three'])
      })

      it.skipIf(forEver)('has what `api.set` stored after the drop', async () => {
        const { api, visit, at } = forgetful()
        await visit('/other', '/todos')
        await api.set('/other', { other: 'written' })
        await api.invalidate('/todos')
        expect([at('/other'), at('/todos')]).toEqual([{ other: 'written' }, undefined])
      })

      it('forgets the answer of a server, and what was written by hand, that nothing has read', async () => {
        const { api, resource } = forgetful()
        const hydrate = { key: '"/todos"', data: [{ id: 1, title: 'server', done: false }] }
        const given = resource<Todo[]>(() => '/todos', { hydrate })
        const mine = resource<Todo[]>(() => '/todos')
        mine.set([{ id: 1, title: 'mine', done: false }])
        // In Vue and Angular the first read would have it followed for ever.
        if (!forEver) expect([titles(given.current), titles(mine.current)]).toEqual([['server'], ['mine']])
        await api.invalidate('/todos')
        expect([given.current, mine.current]).toEqual([undefined, undefined])
      })

      it('gives the answer to who called `load()` while it was dropped', async () => {
        const { api, state: server, resource } = forgetful()
        const todos = resource<Todo[]>(() => '/todos')
        let open = () => {}
        server.gate = new Promise((resolve) => {
          open = resolve
        })
        const loaded = todos.load()
        await settle()
        await api.invalidate('/todos')
        open()
        expect(titles(await loaded)).toEqual(['one', 'two'])
      })
    })

    it('asks again when the network returns, with `refetchOnReconnect`', async () => {
      const window = new EventTarget()
      vi.stubGlobal('addEventListener', window.addEventListener.bind(window))
      vi.stubGlobal('removeEventListener', window.removeEventListener.bind(window))
      try {
        const { api, gets, state: server } = site()
        const { resource } = bind(api, { resource: { refetchOnReconnect: true } }) as { resource: Resource }
        const todos = resource<Todo[]>(() => '/todos')
        const fresh = resource<unknown>(() => '/other', { staleTime: 60_000 })
        const kept = resource<unknown>(() => ({
          url: '/other',
          query: { a: 1 },
          cache: { staleTime: 60_000 },
        }))
        const stop = watch(() => void [todos.current, fresh.current, kept.current])
        await settle()
        const online = async () => {
          window.dispatchEvent(new Event('online'))
          await settle()
        }
        expect([gets(), gets('/other')]).toEqual([1, 2])
        await online()
        expect([gets(), gets('/other')]).toEqual([2, 2])
        // What failed while there was no network is asked for, however fresh the answer before it is.
        server.fails = true
        await fresh.refetch()
        expect(fresh.error).toBeDefined()
        server.fails = false
        await online()
        expect(fresh.error).toBeUndefined()
        stop()
        await settle()
        if (forEver) return
        const before = gets()
        await online()
        expect(gets()).toBe(before)
      } finally {
        vi.unstubAllGlobals()
      }
    })

    it('fetches nothing while its source is idle', async () => {
      const { resource, asked, listeners } = make()
      const id = state<number | undefined>(undefined)
      const todo = resource<Todo>(() => id.get() !== undefined && `/todos/${id.get()}`)
      const stop = watch(() => void todo.current)
      await settle()
      expect([asked.length, todo.loading, listeners()]).toEqual([0, false, 1])
      stop()
    })

    it('refuses a call that is not plain data, where the source gives it', () => {
      const { resource } = make()
      expect(() => resource(() => ({ url: '/todos', headers: new Headers({ a: '1' }) }))).toThrow(/JSON/)
    })
  })
}
