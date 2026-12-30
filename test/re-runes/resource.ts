/**
 * What the `resource` of `bind(api)` does in every `torioki/re-runes/*` entry: the `resource` of
 * re-runes, with torioki under it. Each entry gives its own state and its own way to read in an effect.
 */
import { describe, expect, it } from 'vitest'
import { type Client, createClient } from '../../src/index.js'
import type { ResourceCall } from '../../src/reactive.js'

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
}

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
  const state = { fails: false }
  const api = createClient({
    baseURL: 'http://test',
    fetch: async (request: Request) => {
      const url = new URL(request.url)
      asked.push(`${request.method} ${url.pathname}${url.search}`)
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

export function resourceContract(name: string, bind: (api: Client) => { resource: unknown }, tools: Tools) {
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
      // The resource says itself that its answers stay fresh: torioki must still reach them.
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

    it('leaves what is fresh to torioki: a call that it keeps is not sent to the server again', async () => {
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
