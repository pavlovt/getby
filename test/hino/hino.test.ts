import { memoryStore, type redisStore } from 'hinojs/cache'
import { createClient as createTypedClient } from 'hinojs/client'
import { createClientManifest } from 'hinojs/client/manifest'
import { createTestApp } from 'hinojs/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'
import { createClient, type Store } from '../../src/index.js'
import { createQuery } from '../../src/reactive.js'
import { TodoController } from './app.js'

/**
 * A client on a store of Hino, and how many requests it made. The `fetch` is given and so is the
 * store, so a `scope` says that the answers are the same for everyone.
 */
function counted(store: Store) {
  let requests = 0
  const api = createClient({
    baseURL: 'http://test',
    fetch: async () => Response.json(++requests),
    cache: { store, staleTime: 60_000, scope: 'service' },
  })
  return { api, requests: () => requests }
}

describe('a store of Hino', () => {
  it('fits the store type', () => {
    expectTypeOf(memoryStore()).toExtend<Store>()
    expectTypeOf<ReturnType<typeof redisStore>>().toExtend<Store>()
  })

  it('keeps the answers and drops them after a write', async () => {
    const { api, requests } = counted(memoryStore())
    expect(await api('/users')).toBe(1)
    expect(await api('/users')).toBe(1)
    await api.post('/users')
    expect(await api('/users')).toBe(3)
    await api.invalidate('/users')
    expect(await api('/users')).toBe(4)
    expect(requests()).toBe(4)
  })

  it('does not keep an answer that was dropped while it was loading', async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let started!: () => void
    const running = new Promise<void>((resolve) => {
      started = resolve
    })
    const store = memoryStore()
    const api = createClient({
      baseURL: 'http://test',
      fetch: async () => {
        started()
        await held
        return Response.json('old')
      },
      cache: { store, staleTime: 60_000, scope: 'service' },
    })
    const first = api('/users')
    await running
    await api.invalidate('/users')
    release()
    expect(await first).toBe('old')
    expect(await api.peek('/users')).toBeUndefined()
  })
})

describe('a call that Hino gives with `request()`', () => {
  it('is handed from a server to a browser, which does not ask again', async () => {
    const app = await createTestApp({ controllers: [TodoController] })
    const calls = createTypedClient<{ todos: typeof TodoController }>(
      createClientManifest(app, { todos: TodoController }),
    )
    let asked = 0
    const client = () =>
      createClient({
        baseURL: 'http://test',
        fetch: (request, init) => {
          asked += 1
          return app.request(request, init)
        },
        cache: { shared: false, staleTime: 60_000 },
      })
    const server = client()
    const sent = await server.send(calls.todos.list.request())
    expectTypeOf(sent).toEqualTypeOf<Awaited<ReturnType<typeof calls.todos.list>>>()

    const browser = client()
    browser.hydrate(server.dehydrate())
    const todos = createQuery(() => () => {})(browser, () => calls.todos.list.request())
    expect(todos.current).toHaveLength(1)
    // And what the client knows of the call is read with the call itself.
    expect(browser.known(calls.todos.list.request())?.data).toEqual(sent)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(asked).toBe(1)
  })
})

describe('the typed client of Hino on `api.fetch`', () => {
  it('gets the cache of torioki', async () => {
    const app = await createTestApp({ controllers: [TodoController] })
    const seen: string[] = []
    const api = createClient({
      fetch: (request, init) => {
        seen.push(`${request.method} ${new URL(request.url).pathname}`)
        return app.request(request, init)
      },
      cache: { staleTime: 60_000 },
    })
    const typed = createTypedClient<{ todos: typeof TodoController }>(
      createClientManifest(app, { todos: TodoController }),
      { baseUrl: 'http://test', fetch: api.fetch },
    )

    expect(await typed.todos.list()).toHaveLength(1)
    expect(await typed.todos.list()).toHaveLength(1)
    expect(seen).toEqual(['GET /todos'])

    // A write through the typed client drops what it made old.
    await typed.todos.add()
    expect(await typed.todos.list()).toHaveLength(2)
    expect(seen).toEqual(['GET /todos', 'POST /todos', 'GET /todos'])
    await app.close()
  })

  it('names its writes as the client does, so that their events are left out', async () => {
    const app = await createTestApp({ controllers: [TodoController] })
    const seen: string[] = []
    let write: string | null = null
    const api = createClient({
      baseURL: 'http://test',
      writeId: true,
      fetch: (request, init) => {
        seen.push(`${request.method} ${new URL(request.url).pathname}`)
        if (request.method === 'POST') write = request.headers.get('x-torioki-write')
        return app.request(request, init)
      },
      cache: { staleTime: 60_000 },
    })
    const typed = createTypedClient<{ todos: typeof TodoController }>(
      createClientManifest(app, { todos: TodoController }),
      { baseUrl: 'http://test', fetch: api.fetch },
    )
    await typed.todos.add()
    expect(write).toMatch(/^[0-9a-f]{24}$/)
    expect(await typed.todos.list()).toHaveLength(2)
    // The event of the server for that write: what the write dropped is still kept.
    await api.invalidate('/todos', { writeId: write })
    expect(await typed.todos.list()).toHaveLength(2)
    expect(seen).toEqual(['POST /todos', 'GET /todos'])
    await app.close()
  })
})
