import { describe, expect, expectTypeOf, it } from 'vitest'
import { createClient } from '../src/index.js'
import { createQuery, type Query } from '../src/reactive.js'

/** What the `request()` of a typed client, such as Hino's, gives. */
interface Described<T> {
  url: string
  method: string
  headers: Record<string, string>
  body?: string
  '~data'?: T
}

type Todo = { id: number; title: string }

const describeTodos = (status: string): Described<Todo[]> => ({
  url: `https://a.test/todos?status=${status}`,
  method: 'GET',
  headers: { accept: 'application/json' },
})

describe('a source made by a typed client', () => {
  const asked: Request[] = []
  const api = createClient({
    cache: { shared: false },
    fetch: async (request) => {
      asked.push(request)
      return Response.json([{ id: 1, title: 'one' }])
    },
  })
  const query = createQuery(() => () => {})

  it('is sent as it says, and the type of its answer is the query’s', async () => {
    const todos = query(api, () => describeTodos('open'))
    expectTypeOf(todos).toEqualTypeOf<Query<Todo[]>>()
    expect(await todos.load()).toEqual([{ id: 1, title: 'one' }])
    expect(asked[0]!.url).toBe('https://a.test/todos?status=open')
    expect(asked[0]!.headers.get('accept')).toBe('application/json')
  })

  it('keeps the type with an initial value and with no source for a while', () => {
    const todos = query(api, () => (asked.length < 0 ? null : describeTodos('all')), { initial: [] })
    expectTypeOf(todos.current).toEqualTypeOf<Todo[]>()
  })

  it('leaves a plain source as it was: unknown, or the type that is named', () => {
    expectTypeOf(query(api, () => '/x')).toEqualTypeOf<Query<unknown>>()
    expectTypeOf(query(api, () => ({ url: '/x' }))).toEqualTypeOf<Query<unknown>>()
    expectTypeOf(query<Todo>(api, () => ({ url: '/x', query: { a: 1 } }))).toEqualTypeOf<Query<Todo>>()
    expectTypeOf(query(api, () => '/x', { initial: 0 }).current).toEqualTypeOf<number>()
  })
})
