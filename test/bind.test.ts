import { describe, expect, expectTypeOf, it } from 'vitest'
import type { paths } from '../examples/openapi/schema.js'
import { type Client, createClient } from '../src/index.js'
import {
  type Action,
  createAction,
  createBind,
  createQuery,
  createStream,
  type Query,
  type Stream,
} from '../src/reactive.js'

interface Todo {
  id: number
  title: string
  done: boolean
}

/** What the `request()` of a typed client, such as Hino's, gives. */
interface Described<T> {
  url: string
  method: string
  '~data'?: T
}

const still = () => () => {}
const bind = createBind(
  createQuery(still),
  createAction(still),
  createStream(still),
  () => undefined,
  () => undefined,
)

describe('bind(api)', () => {
  const asked: Request[] = []
  const fetch = async (request: Request) => {
    asked.push(request)
    return Response.json([{ id: 1, title: 'one', done: false }])
  }

  it('gives the three of the entry for one client, which they are called without', async () => {
    const api = createClient({ baseURL: 'https://a.test', cache: { shared: false }, fetch })
    const { query, action, stream } = bind(api)

    const todos = query<Todo[]>(() => ({ url: '/todos', query: { done: false } }))
    expect(await todos.load()).toEqual([{ id: 1, title: 'one', done: false }])
    expect(asked.at(-1)!.url).toBe('https://a.test/todos?done=false')

    // The write gets the client that was bound, as the one of `action(api, …)` does.
    let given: unknown
    const add = action(async (title: string, client) => {
      given = client
      return title.length
    })
    expect(await add.run('four')).toBe(4)
    expect(given).toBe(api)

    const parts = stream(async function* (count: number) {
      for (let n = 0; n < count; n++) yield n
    })
    expect(await parts.run(3)).toEqual({ end: 'done', value: [0, 1, 2] })
  })

  it('types a query of a client that does not know its API as `query(api, …)` does', () => {
    ;() => {
      const { query, action, stream } = bind(createClient())
      expectTypeOf(query(() => '/x')).toEqualTypeOf<Query<unknown>>()
      expectTypeOf(query(() => ({ url: '/x' }))).toEqualTypeOf<Query<unknown>>()
      expectTypeOf(query<Todo>(() => ({ url: '/x', query: { a: 1 } }))).toEqualTypeOf<Query<Todo>>()
      expectTypeOf(query(() => '/x', { initial: 0 }).current).toEqualTypeOf<number>()
      expectTypeOf(query<Todo[]>(() => '/x', { initial: [] }).current).toEqualTypeOf<Todo[]>()
      expectTypeOf(
        query<Todo[], number>(() => '/x', { select: (todos) => todos.length }).current,
      ).toEqualTypeOf<number | undefined>()
      // The type that a call of another typed client carries.
      const call = (): Described<Todo[]> => ({ url: '/todos', method: 'GET' })
      expectTypeOf(query(() => call())).toEqualTypeOf<Query<Todo[]>>()
      expectTypeOf(query(() => (asked.length ? null : call()), { initial: [] }).current).toEqualTypeOf<
        Todo[]
      >()
      // @ts-expect-error: a source is a function
      query('/x')
      // @ts-expect-error: the client is not given again
      query(createClient(), () => '/x')

      expectTypeOf(action(async (title: string) => title.length)).toEqualTypeOf<Action<string, number>>()
      action(async (_: undefined, client) => expectTypeOf(client).toEqualTypeOf<Client>())
      expectTypeOf(
        stream(
          async function* (question: string) {
            yield question
          },
          { initial: '', reduce: (text, part: string) => text + part },
        ),
      ).toEqualTypeOf<Stream<string, string>>()
    }
  })

  it('types a query of a client that knows its API by the path', () => {
    ;() => {
      const api = createClient<paths>()
      const { query, action } = bind(api)
      expectTypeOf(query(() => '/api/todos').current).toEqualTypeOf<Todo[] | undefined>()
      expectTypeOf(
        query(() => ({ url: '/api/todos', query: { status: 'open' } }), { initial: [] }).current,
      ).toEqualTypeOf<Todo[]>()
      const id = 7 as number | undefined
      const one = query(() => (id === undefined ? null : { url: '/api/todos/{id}', params: { id } }))
      expectTypeOf(one.current).toEqualTypeOf<Todo | undefined>()
      expectTypeOf(query(() => '/api/todos', { select: (todos) => todos.length }).current).toEqualTypeOf<
        number | undefined
      >()
      // @ts-expect-error
      query(() => '/api/todo')
      // @ts-expect-error: it needs `params`
      query(() => '/api/todos/{id}')
      // @ts-expect-error
      query(() => ({ url: '/api/todos/{id}', params: { id: 'seven' } }))
      // @ts-expect-error
      query(() => ({ url: '/api/todos', query: { status: 'closed' } }))
      // @ts-expect-error: a write is not a query
      query(() => '/api/sign-in')
      // @ts-expect-error: a type that is named does not open a path that the document has not
      query<Todo[]>(() => '/api/todo')
      action(async (_: undefined, client) => expectTypeOf(client).toEqualTypeOf(api))

      // A `POST` that reads, with the type of its own answer and not of the `GET`.
      const title = 'a' as string
      expectTypeOf(
        query(() => ({ url: '/api/todos', method: 'POST', body: { title }, cache: true })).current,
      ).toEqualTypeOf<Todo | undefined>()
      // @ts-expect-error: a body is required
      query(() => ({ url: '/api/sign-in', method: 'POST', cache: true }))
      // @ts-expect-error
      query(() => ({ url: '/api/todos', method: 'POST', body: { title: 1 }, cache: true }))
      // @ts-expect-error: no such path
      query(() => ({ url: '/api/todo', method: 'POST', body: { title }, cache: true }))
    }
  })
})
