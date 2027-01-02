import { describe, expect, expectTypeOf, it } from 'vitest'
import type { paths } from '../examples/openapi/schema.js'
import {
  type BodyOf,
  createClient,
  type DataOf,
  type ParamsOf,
  type PathsOf,
  type QueryOf,
} from '../src/index.js'
import type { Fetch } from '../src/network.js'
import { fillPath } from '../src/path.js'
import { useAction, useClient, useQuery } from '../src/react.js'
import { createAction, createQuery, type Query } from '../src/reactive.js'

interface Todo {
  id: number
  title: string
  done: boolean
}

/** By hand, for what the example's document does not have. */
interface Edge {
  '/files': {
    get?: never
    post: {
      parameters: { query: { folder: string; public?: boolean }; path?: never }
      requestBody: {
        content: { 'multipart/form-data': { title: string; file: string; cover?: string; more?: string[] } }
      }
      responses: { 201: { content: { 'application/json': { id: string } } } }
    }
  }
  '/ping': {
    get: {
      parameters: { query?: never; path?: never }
      requestBody?: never
      responses: { 500: { content?: never } }
    }
    post: {
      parameters: { query?: never; path?: never }
      requestBody?: { content: { 'application/json': { note: string } } }
      responses: { 204: { content?: never }; 200: { content: { 'text/plain': string } } }
    }
    head: {
      parameters: { query?: never; path?: never }
      requestBody?: never
      responses: { 200: { content?: never } }
    }
  }
  '/a/{a}/b/{b}': {
    delete: {
      parameters: { path: { a: string; b: number } }
      requestBody?: never
      responses: { 204: { content?: never } }
    }
  }
}

interface Hit {
  id: number
  text: string
}

/** With searches that are sent as a `POST`. */
interface Searches {
  '/search': {
    get?: never
    post: {
      parameters: { query?: { page?: number }; path?: never }
      requestBody: { content: { 'application/json': { text: string; tags?: string[] } } }
      responses: {
        200: { content: { 'application/json': Hit[] } }
        400: { content: { 'text/plain': string } }
      }
    }
  }
  '/teams/{team}/search': {
    post: {
      parameters: { query: { lang: 'en' | 'bg' }; path: { team: number } }
      requestBody?: { content: { 'application/json': { text: string } } }
      responses: { 200: { content: { 'application/json': { total: number } } } }
    }
  }
  /** A list and a write, as most paths with both are. */
  '/notes': {
    get: {
      parameters: { query?: never; path?: never }
      requestBody?: never
      responses: { 200: { content: { 'application/json': string[] } } }
    }
    post: {
      parameters: { query?: never; path?: never }
      requestBody: { content: { 'application/json': { title: string } } }
      responses: { 201: { content: { 'application/json': { id: number } } } }
    }
  }
  '/count': {
    post: {
      parameters: { query?: never; path?: never }
      requestBody?: never
      responses: { 200: { content: { 'application/json': number } } }
    }
  }
  '/scan': {
    post: {
      parameters: { query?: never; path?: never }
      requestBody: { content: { 'multipart/form-data': { file: string } } }
      responses: { 200: { content: { 'application/json': Hit[] } } }
    }
  }
  /** Only a `GET`. */
  '/tags': {
    get: {
      parameters: { query?: never; path?: never }
      requestBody?: never
      responses: { 200: { content: { 'application/json': string[] } } }
    }
  }
  /** A `GET`, and a `POST` that takes only a form with files. */
  '/uploads': {
    get: {
      parameters: { query?: never; path?: never }
      requestBody?: never
      responses: { 200: { content: { 'application/json': string[] } } }
    }
    post: {
      parameters: { query?: never; path?: never }
      requestBody: { content: { 'multipart/form-data': { file: string } } }
      responses: { 201: { content: { 'application/json': { id: number } } } }
    }
  }
}

/** A client of `Paths` whose requests are answered by `answer`, and the requests it made. */
function client<Paths extends {}>(answer: (request: Request) => unknown = () => null) {
  const seen: Request[] = []
  const fetch: Fetch = async (request) => {
    seen.push(request.clone())
    const value = answer(request)
    return value instanceof Response ? value : Response.json(value)
  }
  const api = createClient<Paths>({
    baseURL: 'http://test',
    fetch,
    cache: { shared: false, staleTime: 60_000 },
  })
  return {
    api,
    seen,
    urls: () => seen.map((request) => `${request.method} ${request.url.slice('http://test'.length)}`),
  }
}

const query = createQuery(() => () => {})

describe('params', () => {
  it('fill the {name} of a path', () => {
    expect(fillPath('/todos/{id}', { id: 7 })).toBe('/todos/7')
    expect(fillPath('/a/{a}/b/{b}?x={y}#{z}', { a: 'x y', b: 'ä/ö' })).toBe(
      '/a/x%20y/b/%C3%A4%2F%C3%B6?x={y}#{z}',
    )
    expect(fillPath('https://host/{id}.json', { id: 1 })).toBe('https://host/1.json')
    expect(fillPath('/todos', undefined)).toBe('/todos')
    expect(fillPath('/todos?filter={"a":1}', {})).toBe('/todos?filter={"a":1}')
    expect(fillPath('/todos/{id}', { id: 0, other: undefined })).toBe('/todos/0')
  })

  it('throw for a name without a value', () => {
    expect(() => fillPath('/todos/{id}', undefined)).toThrow('needs `params.id`')
    expect(() => fillPath('/todos/{id}', {})).toThrow('needs `params.id`')
    expect(() => fillPath('/todos/{id}', { id: null })).toThrow('needs `params.id`')
    // Not what every object has.
    expect(() => fillPath('/todos/{constructor}', {})).toThrow('needs `params.constructor`')
  })

  it('throw for a value that would be another path', () => {
    for (const id of ['', '.', '..']) {
      expect(() => fillPath('/todos/{id}/secret', { id })).toThrow('it would be another path')
    }
    expect(fillPath('/todos/{id}', { id: '../admin' })).toBe('/todos/..%2Fadmin')
  })

  it('throw for a value without a place, which is what a query in axios is', () => {
    expect(() => fillPath('/todos', { page: 1 })).toThrow('the query is `query`')
    expect(() => fillPath('/todos/{id}', { id: 1, page: 1 })).toThrow('`params.page` has no {page}')
  })

  it('are in the URL of a call, with the query behind them', async () => {
    const { api, urls } = client<paths>(() => ({ id: 7, title: 't', done: false }))
    await api.get('/api/todos/{id}', { params: { id: 7 } })
    await api('/api/todos/{id}', { params: { id: 8 }, query: { a: 1 } })
    await api.patch('/api/todos/{id}', { done: true }, { params: { id: 9 } })
    await api.raw('/api/todos/{id}', { method: 'PATCH', params: { id: 10 }, body: { done: true } })
    expect(urls()).toEqual([
      'GET /api/todos/7',
      'GET /api/todos/8?a=1',
      'PATCH /api/todos/9',
      'PATCH /api/todos/10',
    ])
  })

  it('reject a call before it is sent', async () => {
    const seen: Request[] = []
    const api = createClient({
      baseURL: 'http://test',
      fetch: async (request) => {
        seen.push(request)
        return Response.json(null)
      },
    })
    await expect(api.get('/todos/{id}')).rejects.toThrow('needs `params.id`')
    await expect(api.get('/todos', { params: { page: 1 } })).rejects.toThrow('the query is `query`')
    await expect(api.get(new URL('http://test/todos'), { params: { id: 1 } })).rejects.toThrow(
      'a URL that is a string',
    )
    await expect(api.fetch('/todos/{id}')).rejects.toThrow('needs `params.id`')
    expect(seen).toHaveLength(0)
  })

  it('make one answer of the path with them and the path written out', async () => {
    const { api, seen } = client<paths>(() => ({ id: 7, title: 't', done: false }))
    await api.get('/api/todos/{id}', { params: { id: 7 } })
    await api.get('http://test/api/todos/7')
    expect(seen).toHaveLength(1)
    expect((await api.peek('/api/todos/{id}', { params: { id: 7 } }))?.data.title).toBe('t')
    expect(api.known('/api/todos/{id}', { params: { id: 7 } })?.data.title).toBe('t')
    expect(await api.keyOf('/api/todos/{id}', { params: { id: 7 } })).toEqual(await api.keyOf('/api/todos/7'))
  })

  it('are where a write drops', async () => {
    let done = false
    const { api, seen } = client<paths>((request) => {
      if (request.method === 'PATCH') done = true
      const todo = { id: 7, title: 't', done }
      return new URL(request.url).pathname === '/api/todos' ? [todo] : todo
    })
    await api.get('/api/todos/{id}', { params: { id: 7 } })
    await api.get('/api/todos')
    await api.patch('/api/todos/{id}', { done: true }, { params: { id: 7 } })
    expect((await api.get('/api/todos/{id}', { params: { id: 7 } })).done).toBe(true)
    expect((await api.get('/api/todos'))[0]?.done).toBe(true)
    expect(seen).toHaveLength(5)
  })

  it('are in the URL of a query', async () => {
    const { api, urls } = client<paths>(() => ({ id: 7, title: 't', done: false }))
    const todo = query(api, () => ({ url: '/api/todos/{id}', params: { id: 7 } }))
    expect((await todo.load())?.title).toBe('t')
    expect(urls()).toEqual(['GET /api/todos/7'])
  })
})

describe('a client that knows its API', () => {
  const { api } = client<paths>()
  const edge = client<Edge>().api

  // Nothing below is called: the compiler reads it.
  it('gives what the document says', () => {
    ;async () => {
      expectTypeOf(await api.get('/api/todos')).toEqualTypeOf<Todo[]>()
      expectTypeOf(await api.get('/api/todos', { query: { status: 'open' } })).toEqualTypeOf<Todo[]>()
      expectTypeOf(await api.get('/api/todos/{id}', { params: { id: 7 } })).toEqualTypeOf<Todo>()
      expectTypeOf(await api('/api/todos/{id}', { params: { id: 7 } })).toEqualTypeOf<Todo>()
      expectTypeOf(await api('/api/me')).toEqualTypeOf<{ name: string }>()
      expectTypeOf(await api('/api/todos', { method: 'GET' })).toEqualTypeOf<Todo[]>()
      expectTypeOf((await api.raw('/api/todos')).data).toEqualTypeOf<Todo[]>()
      expectTypeOf(await api.head('/api/todos')).toEqualTypeOf<void>()
      // No answer from 200 to 299 in the document, and one without a body.
      expectTypeOf(await edge.get('/ping')).toEqualTypeOf<unknown>()
      expectTypeOf(await edge.post('/ping')).toEqualTypeOf<string | undefined>()
      expectTypeOf(await edge.delete('/a/{a}/b/{b}', { params: { a: 'x', b: 2 } })).toEqualTypeOf<undefined>()
      await edge.head('/ping')
    }
  })

  it('takes only a path and a method of the document', () => {
    ;async () => {
      // @ts-expect-error
      await api.get('/api/todo')
      // @ts-expect-error
      await api.get('/api/sign-in')
      // @ts-expect-error
      await api.post('/api/me')
      // @ts-expect-error
      await api('/api/me', { method: 'POST' })
      // @ts-expect-error
      await api.head('/api/sign-in')
      // @ts-expect-error
      await edge('/files')
      // @ts-expect-error: the type comes from the document, it is not named
      await api.get<Todo>('/api/todos')
    }
  })

  it('checks the path parameters', () => {
    ;async () => {
      // @ts-expect-error
      await api.get('/api/todos/{id}')
      // @ts-expect-error
      await api.get('/api/todos/{id}', { params: { id: 'seven' } })
      // @ts-expect-error
      await api.get('/api/todos/{id}', { params: { nr: 7 } })
      // @ts-expect-error
      await api.get('/api/todos', { params: { id: 7 } })
      // @ts-expect-error
      await edge.delete('/a/{a}/b/{b}', { params: { a: 'x' } })
      await edge('/a/{a}/b/{b}', { method: 'DELETE', params: { a: 'x', b: 2 } })
    }
  })

  it('checks the query, and leaves one that the document does not declare', () => {
    ;async () => {
      // @ts-expect-error
      await api.get('/api/todos', { query: { status: 'closed' } })
      // @ts-expect-error
      await api.get('/api/todos', { query: { state: 'open' } })
      // @ts-expect-error
      await api.get('/api/todos', { qurey: { status: 'open' } })
      await api.get('/api/me', { query: { now: 1 } })
      // @ts-expect-error: the document requires `folder`
      await edge.post('/files', { title: 't', file: new Blob([]) })
      // @ts-expect-error
      await edge.post('/files', { title: 't', file: new Blob([]) }, { query: {} })
    }
  })

  it('keeps the other options of a call', () => {
    ;async () => {
      await api.get('/api/todos', { timeout: 5, cache: { staleTime: 1 }, headers: { a: 'b' } })
      expectTypeOf(await api.get('/api/todos', { responseType: 'text' })).toEqualTypeOf<string>()
      expectTypeOf(await api.get('/api/todos', { responseType: 'json' })).toEqualTypeOf<Todo[]>()
      expectTypeOf(
        await api('/api/todos/{id}', { params: { id: 1 }, responseType: 'blob' }),
      ).toEqualTypeOf<Blob>()
      expectTypeOf(
        await api.post('/api/todos', { title: 'x' }, { responseType: 'text' }),
      ).toEqualTypeOf<string>()
      // @ts-expect-error: a GET has no body
      await api.get('/api/todos', { body: {} })
    }
  })

  it('checks the body of a write', () => {
    ;async () => {
      expectTypeOf(await api.post('/api/todos', { title: 'x' })).toEqualTypeOf<Todo>()
      expectTypeOf(
        await api.patch('/api/todos/{id}', { done: true }, { params: { id: 2 } }),
      ).toEqualTypeOf<Todo>()
      expectTypeOf(await api.post('/api/sign-out')).toEqualTypeOf<undefined>()
      expectTypeOf(await api.post('/api/sign-in', { name: 'ada' })).toEqualTypeOf<undefined>()
      expectTypeOf(
        await api('/api/todos/{id}', { method: 'PATCH', params: { id: 2 }, body: { done: true } }),
      ).toEqualTypeOf<Todo>()
      expectTypeOf(await api('/api/todos', { method: 'post', body: { title: 'x' } })).toEqualTypeOf<Todo>()
      expectTypeOf(
        (await api.raw('/api/todos', { method: 'POST', body: { title: 'x' } })).data,
      ).toEqualTypeOf<Todo>()
      // @ts-expect-error
      await api.post('/api/todos', { titel: 'x' })
      // @ts-expect-error
      await api.post('/api/todos')
      // @ts-expect-error
      await api.patch('/api/todos/{id}', { done: true })
      // @ts-expect-error
      await api.patch('/api/todos/{id}', { done: 'yes' }, { params: { id: 2 } })
      // @ts-expect-error
      await api('/api/todos/{id}', { method: 'PATCH', params: { id: 2 } })
      // @ts-expect-error
      await api('/api/todos', { method: 'POST', body: { title: 1 } })
      // A form with a file, and a body that may be left out.
      expectTypeOf(
        await edge.post('/files', { title: 't', file: new Blob([]) }, { query: { folder: 'a' } }),
      ).toEqualTypeOf<{ id: string }>()
      // An optional field of a form takes a file too.
      await edge.post(
        '/files',
        { title: 't', file: new Blob([]), cover: new Blob([]), more: [new Blob([])] },
        { query: { folder: 'a' } },
      )
      await edge.post('/files', new FormData(), { query: { folder: 'a' } })
      await edge.post('/ping', { note: 'n' })
      // @ts-expect-error
      await edge.post('/ping', { nota: 'n' })
    }
  })

  it('takes a URL with a scheme as it is', () => {
    ;async () => {
      expectTypeOf(await api.get('https://other.example.com/x')).toEqualTypeOf<unknown>()
      await api(new URL('https://other.example.com/x'), { method: 'POST', body: { any: 'thing' } })
      await api.post('https://other.example.com/x', { any: 'thing' })
    }
  })

  it('knows what is kept', () => {
    ;async () => {
      const kept = await api.peek('/api/todos/{id}', { params: { id: 1 } })
      expectTypeOf(kept).toEqualTypeOf<{ data: Todo; stale: boolean; storedAt: number } | undefined>()
      expectTypeOf(api.known('/api/me')?.data).toEqualTypeOf<{ name: string } | undefined>()
      await api.set('/api/me', { name: 'ada' })
      // @ts-expect-error
      await api.set('/api/me', { nmae: 'ada' })
      expectTypeOf(api.create({ timeout: 1 })).toEqualTypeOf(api)
    }
  })

  it('names the parts of a path', () => {
    expectTypeOf<DataOf<paths, '/api/todos/{id}', 'get'>>().toEqualTypeOf<Todo>()
    expectTypeOf<ParamsOf<paths, '/api/todos/{id}', 'get'>>().toEqualTypeOf<{ id: number }>()
    expectTypeOf<QueryOf<paths, '/api/todos', 'get'>>().toEqualTypeOf<{ status?: 'all' | 'open' }>()
    expectTypeOf<BodyOf<paths, '/api/todos', 'post'>>().toEqualTypeOf<{ title: string }>()
    expectTypeOf<PathsOf<paths, 'patch'>>().toEqualTypeOf<'/api/todos/{id}'>()
  })

  it('types a query', () => {
    ;() => {
      expectTypeOf(query(api, () => '/api/todos').current).toEqualTypeOf<Todo[] | undefined>()
      expectTypeOf(
        query(api, () => ({ url: '/api/todos', query: { status: 'open' } }), { initial: [] }).current,
      ).toEqualTypeOf<Todo[]>()
      const id = 7 as number | undefined
      const one = query(api, () => (id === undefined ? null : { url: '/api/todos/{id}', params: { id } }))
      expectTypeOf(one.current).toEqualTypeOf<Todo | undefined>()
      // @ts-expect-error
      query(api, () => '/api/todo')
      // @ts-expect-error: it needs `params`
      query(api, () => '/api/todos/{id}')
      // @ts-expect-error
      query(api, () => ({ url: '/api/todos/{id}', params: { id: 'seven' } }))
      // @ts-expect-error
      query(api, () => ({ url: '/api/todos', query: { status: 'closed' } }))
      // @ts-expect-error: a write is not a query
      query(api, () => '/api/sign-in')
    }
  })

  it('types a query with `select`, and an action', () => {
    ;() => {
      const count = query(api, () => '/api/todos', { select: (todos) => todos.length })
      expectTypeOf(count.current).toEqualTypeOf<number | undefined>()
      expectTypeOf(
        query(api, () => '/api/todos', { select: (todos) => todos[0]!.title, initial: '' }).current,
      ).toEqualTypeOf<string>()

      const plain = createClient()
      const at = query(plain, () => '/anything', { select: (todo: Todo) => todo.id })
      expectTypeOf(at.current).toEqualTypeOf<number | undefined>()
      expectTypeOf(at.set).parameter(0).toEqualTypeOf<Parameters<Query<Todo>['set']>[0]>()

      const action = createAction(() => () => {})
      const add = action(api, (title: string, client) => client.post('/api/todos', { title }))
      expectTypeOf(add.run).parameter(0).toEqualTypeOf<string>()
      expectTypeOf(add.run).returns.resolves.toEqualTypeOf<Todo | undefined>()
      void action(plain, () => plain.post('/sign-out')).run()
    }
  })

  it('types the hook of React as it types a query', () => {
    ;() => {
      expectTypeOf(useQuery(api, '/api/todos').current).toEqualTypeOf<Todo[] | undefined>()
      expectTypeOf(
        useQuery(api, { url: '/api/todos', query: { status: 'open' } }, { initial: [] }).current,
      ).toEqualTypeOf<Todo[]>()
      const id = 7 as number | undefined
      const one = useQuery(api, id === undefined ? null : { url: '/api/todos/{id}', params: { id } })
      expectTypeOf(one.current).toEqualTypeOf<Todo | undefined>()
      expectTypeOf(one.set).parameter(0).toEqualTypeOf<Parameters<Query<Todo>['set']>[0]>()
      // @ts-expect-error
      useQuery(api, '/api/todo')
      // @ts-expect-error: it needs `params`
      useQuery(api, '/api/todos/{id}')
      // @ts-expect-error
      useQuery(api, { url: '/api/todos/{id}', params: { id: 'seven' } })
      // @ts-expect-error
      useQuery(api, { url: '/api/todos', query: { status: 'closed' } })
      // @ts-expect-error: a write is not a query
      useQuery(api, '/api/sign-in')

      const count = useQuery(api, '/api/todos', { select: (todos) => todos.length })
      expectTypeOf(count.current).toEqualTypeOf<number | undefined>()
      expectTypeOf(
        useQuery(api, '/api/todos', { select: (todos) => todos[0]!.title, initial: '' }).current,
      ).toEqualTypeOf<string>()

      const add = useAction(api, (title: string, client) => client.post('/api/todos', { title }))
      expectTypeOf(add.run).parameter(0).toEqualTypeOf<string>()
      expectTypeOf(add.run).returns.resolves.toEqualTypeOf<Todo | undefined>()
      expectTypeOf(useClient<paths>()).toEqualTypeOf<typeof api>()
      expectTypeOf(useClient(api)).toEqualTypeOf<typeof api>()
    }
  })

  it('leaves a client without the type as it was', () => {
    ;async () => {
      const plain = createClient()
      expectTypeOf(await plain.get<Todo>('/anything/{id}', { params: { id: 1 } })).toEqualTypeOf<Todo>()
      expectTypeOf(query<Todo>(plain, () => '/anything').current).toEqualTypeOf<Todo | undefined>()
    }
  })
})

describe('a `POST` that reads, of a client that knows its API', () => {
  const { api } = client<Searches>()

  it('is one answer for a call, a query, `peek`, `known` and `set`', async () => {
    const { api, urls } = client<Searches>(() => [{ id: 1, text: 'one' }])
    const call = { method: 'POST', body: { text: 'o' }, cache: true } as const
    expect(await api.peek('/search', call)).toBeUndefined()
    const found = query(api, () => ({ url: '/search', ...call }))
    expect(await found.load()).toEqual([{ id: 1, text: 'one' }])
    expect((await api.peek('/search', call))?.data[0]?.id).toBe(1)
    expect(api.known('/search', { ...call, method: 'post' })?.data[0]?.text).toBe('one')
    // Another body is another answer.
    const other = { ...call, body: { text: 'x' } }
    expect(api.known('/search', other)).toBeUndefined()
    expect(await api.set('/search', [], other)).toBe(true)
    expect((await api.peek('/search', { ...other, method: 'post' }))?.data).toEqual([])
    expect(await api.post('/search', { text: 'x' }, { cache: true })).toEqual([])
    expect(urls()).toEqual(['POST /search'])
  })

  // What the types leave out is what is not kept.
  it('is not one without cache options, with a form that has a file, or of another method', async () => {
    const plain = createClient({ baseURL: 'http://test', cache: { shared: false, staleTime: 60_000 } })
    const body = { text: 'o' }
    expect(await plain.set('/search', [], { method: 'POST', body })).toBe(false)
    expect(await plain.set('/search', [], { method: 'POST', body, cache: 'reload' })).toBe(false)
    expect(await plain.set('/search', [], { method: 'POST', body, cache: { mode: 'no-store' } })).toBe(false)
    expect(await plain.set('/scan', [], { method: 'POST', body: { file: new Blob([]) }, cache: true })).toBe(
      false,
    )
    expect(await plain.set('/search', [], { method: 'PUT', body, cache: true })).toBe(false)
    expect(await plain.set('/count', 1, { method: 'POST', cache: true })).toBe(true)
  })

  it('has the type of its answer in `peek`, `set` and `known`', () => {
    ;async () => {
      const call = { method: 'POST', body: { text: 'a' }, cache: { staleTime: 5 } } as const
      expectTypeOf(await api.peek('/search', call)).toEqualTypeOf<
        { data: Hit[]; stale: boolean; storedAt: number } | undefined
      >()
      expectTypeOf(api.known('/search', call)?.data).toEqualTypeOf<Hit[] | undefined>()
      await api.set('/search', [{ id: 1, text: 'a' }], { ...call, query: { page: 2 } })
      expectTypeOf(
        api.known('/teams/{team}/search', {
          method: 'post',
          params: { team: 1 },
          query: { lang: 'bg' },
          cache: true,
        })?.data,
      ).toEqualTypeOf<{ total: number } | undefined>()
      expectTypeOf(api.known('/count', { method: 'POST', cache: true })?.data).toEqualTypeOf<
        number | undefined
      >()
      // One path with both: the method says which.
      expectTypeOf(api.known('/notes')?.data).toEqualTypeOf<string[] | undefined>()
      expectTypeOf(
        api.known('/notes', { method: 'POST', body: { title: 't' }, cache: true })?.data,
      ).toEqualTypeOf<{ id: number } | undefined>()
      // Another API is taken as it is, as before.
      expectTypeOf(
        api.known('https://other.example.com/x', { method: 'POST', body: { any: 1 }, cache: true })?.data,
      ).toEqualTypeOf<unknown>()
      // A method that is any string is not known to be a `POST`: as before.
      const loose = { method: 'GET', cache: true }
      expectTypeOf(api.known('/notes', loose)?.data).toEqualTypeOf<string[] | undefined>()
      // They fit a type that asks for one path of them, and a function that hands its arguments on.
      const one: {
        peek(url: '/notes'): Promise<{ data: string[] } | undefined>
        known(url: '/count', options: { method: 'POST'; cache: true }): { data: number } | undefined
      } = api
      void one
      void ((...call: Parameters<typeof api.peek>) => api.peek(...call))
    }
  })

  it('is checked in `peek`, `set` and `known`', () => {
    ;async () => {
      // @ts-expect-error: a body is required
      await api.peek('/search', { method: 'POST', cache: true })
      // @ts-expect-error
      await api.peek('/search', { method: 'POST', body: { txet: 'a' }, cache: true })
      // @ts-expect-error
      api.known('/search', { method: 'POST', body: { text: 1 }, cache: true })
      // @ts-expect-error: a body is required, also where the path has a `GET`
      api.known('/notes', { method: 'POST', cache: true })
      // @ts-expect-error
      await api.set('/search', [], { method: 'POST', cache: true })
      // @ts-expect-error: the value is the answer's
      await api.set('/search', [{ id: 'one' }], { method: 'POST', body: { text: 'a' }, cache: true })
      // @ts-expect-error: the value is the `POST`'s, not the `GET`'s
      await api.set('/notes', ['a'], { method: 'POST', body: { title: 't' }, cache: true })
      // @ts-expect-error: no such path
      await api.peek('/serach', { method: 'POST', body: { text: 'a' }, cache: true })
      // @ts-expect-error: a `GET` has to be one
      await api.peek('/search')
      // @ts-expect-error: without `cache` it is a write
      await api.peek('/search', { method: 'POST', body: { text: 'a' } })
      // @ts-expect-error: and with a string of `fetch` too
      await api.peek('/search', { method: 'POST', body: { text: 'a' }, cache: 'reload' })
      // @ts-expect-error
      await api.peek('/search', { method: 'POST', body: { text: 'a' }, cache: { mode: 'no-store' } })
      // @ts-expect-error: no other method reads
      await api.peek('/search', { method: 'PUT', body: { text: 'a' }, cache: true })
      // @ts-expect-error: a form with a file is not kept
      await api.peek('/scan', { method: 'POST', body: new FormData(), cache: true })
      // A-36 of the second audit of 2027-01-02: a path that has a `GET` took any `POST`, typed `unknown`.
      // @ts-expect-error: the path has no `POST`
      await api.peek('/tags', { method: 'POST', cache: true })
      // @ts-expect-error
      await api.set('/tags', 12345, { method: 'POST', cache: true })
      // @ts-expect-error
      api.known('/tags', { method: 'POST', cache: true })
      // @ts-expect-error: a form with a file is not kept, also where the path has a `GET`
      await api.peek('/uploads', { method: 'POST', body: new FormData(), cache: true })
      // @ts-expect-error
      await api.set('/uploads', { id: 1 }, { method: 'POST', body: new FormData(), cache: true })
      // @ts-expect-error
      api.known('/uploads', { method: 'POST', body: new FormData(), cache: true })
      // The `GET` of such paths is kept as any other.
      await api.peek('/tags')
      await api.set('/uploads', ['a'])
      // @ts-expect-error: it needs `params`
      api.known('/teams/{team}/search', { method: 'POST', query: { lang: 'en' }, cache: true })
      // @ts-expect-error: and its query
      api.known('/teams/{team}/search', { method: 'POST', params: { team: 1 }, cache: true })
    }
  })

  it('has the type of its answer in a query', () => {
    ;() => {
      const text = 'a' as string
      const found = query(api, () => ({ url: '/search', method: 'POST', body: { text }, cache: true }))
      expectTypeOf(found).toEqualTypeOf<Query<Hit[]>>()
      expectTypeOf(
        query(
          api,
          () =>
            (text && {
              url: '/search',
              method: 'POST',
              body: { text, tags: ['a'] },
              query: { page: 1 },
              cache: { staleTime: 5, tags: ['hits'] },
            }) ||
            null,
          { initial: [], keepPrevious: true },
        ).current,
      ).toEqualTypeOf<Hit[]>()
      expectTypeOf(
        query(api, () => ({ url: '/search', method: 'post', body: { text }, cache: true }), {
          select: (hits) => hits.length,
        }).current,
      ).toEqualTypeOf<number | undefined>()
      expectTypeOf(query(api, () => ({ url: '/count', method: 'POST', cache: true })).current).toEqualTypeOf<
        number | undefined
      >()
      // One path with both: the method says which.
      expectTypeOf(query(api, () => '/notes').current).toEqualTypeOf<string[] | undefined>()
      expectTypeOf(query(api, () => ({ url: '/notes', cache: true })).current).toEqualTypeOf<
        string[] | undefined
      >()
      const made = query(api, () => ({ url: '/notes', method: 'POST', body: { title: text }, cache: true }))
      expectTypeOf(made.current).toEqualTypeOf<{ id: number } | undefined>()
      // One or the other.
      expectTypeOf(
        query(api, () => (text ? { url: '/search', method: 'POST', body: { text }, cache: true } : '/notes'))
          .current,
      ).toEqualTypeOf<Hit[] | string[] | undefined>()
      // A document that has no `POST` at all.
      const reads = client<Pick<Edge, '/a/{a}/b/{b}'> & { '/me': paths['/api/me'] }>().api
      expectTypeOf(query(reads, () => '/me').current).toEqualTypeOf<{ name: string } | undefined>()
    }
  })

  it('is checked in a query', () => {
    ;() => {
      // @ts-expect-error: a body is required
      query(api, () => ({ url: '/search', method: 'POST', cache: true }))
      // @ts-expect-error
      query(api, () => ({ url: '/search', method: 'POST', body: { text: 1 }, cache: true }))
      // @ts-expect-error: no such path
      query(api, () => ({ url: '/serach', method: 'POST', body: { text: 'a' }, cache: true }))
      // @ts-expect-error: without `cache` it is a write
      query(api, () => ({ url: '/search', method: 'POST', body: { text: 'a' } }))
      // @ts-expect-error
      query(api, () => ({ url: '/scan', method: 'POST', body: new FormData(), cache: true }))
      // @ts-expect-error: a URL alone is a `GET`
      query(api, () => '/search')
      const call = { url: '/search', method: 'POST', body: { text: 'a' }, cache: true } as const
      // @ts-expect-error: what is shown first has the type of the answer
      query(api, () => call, { initial: {} })
      // @ts-expect-error
      query(api, () => ({ url: '/notes', method: 'POST', body: { title: 1 }, cache: true }))
      // Names that do not belong in the `GET` are not searched for: it passes as one, without its type.
      const lacking = query(api, () => ({ url: '/notes', method: 'POST', cache: true }))
      expectTypeOf(lacking.current).toEqualTypeOf<unknown>()
    }
  })

  it('has its types in the hook of React', () => {
    ;() => {
      const text = 'a' as string
      const found = useQuery(api, { url: '/search', method: 'POST', body: { text }, cache: true })
      expectTypeOf(found).toEqualTypeOf<Query<Hit[]>>()
      expectTypeOf(
        useQuery(
          api,
          { url: '/search', method: 'POST', body: { text }, cache: { staleTime: 5 } },
          { select: (hits) => hits.length, initial: 0 },
        ).current,
      ).toEqualTypeOf<number>()
      expectTypeOf(
        useQuery(api, text === '' ? null : { url: '/search', method: 'POST', body: { text }, cache: true })
          .current,
      ).toEqualTypeOf<Hit[] | undefined>()
      // @ts-expect-error: a body is required
      useQuery(api, { url: '/search', method: 'POST', cache: true })
      // @ts-expect-error
      useQuery(api, { url: '/search', method: 'POST', body: { text: 1 }, cache: true })
      // @ts-expect-error: no such path
      useQuery(api, { url: '/serach', method: 'POST', body: { text }, cache: true })
    }
  })
})
