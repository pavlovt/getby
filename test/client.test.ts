import { describe, expect, expectTypeOf, it, vi } from 'vitest'
import {
  type CacheOptions,
  type Client,
  type ClientOptions,
  cacheInfo,
  createClient,
  GetbyError,
  memoryStore,
  type ReadyCall,
  type ReadyOptions,
  type RequestHook,
} from '../src/index.js'
import type { Fetch } from '../src/network.js'

const json = (value: unknown, init?: ResponseInit) => Response.json(value, init)
const reply = (body: BodyInit | null, type?: string, status = 200) => {
  const response = new Response(body, { status })
  if (type) response.headers.set('content-type', type)
  else response.headers.delete('content-type')
  return response
}

/** A client whose requests are answered by `answer`, and the requests it made. */
function client(answer: (request: Request) => Response | Promise<Response>, options = {}) {
  const seen: Request[] = []
  const fetch: Fetch = async (request) => {
    seen.push(request.clone())
    return answer(request)
  }
  return { seen, api: createClient({ baseURL: 'http://test', fetch, ...options }) }
}

const failure = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => undefined,
    (error) => error,
  )
  expect(error).toBeInstanceOf(GetbyError)
  return error as GetbyError
}

describe('the answer', () => {
  it.each([
    ['application/json', '{"a":1}', { a: 1 }],
    ['application/problem+json; charset=utf-8', '[1]', [1]],
    ['text/plain', 'hi', 'hi'],
    ['application/xml', '<a/>', '<a/>'],
    ['image/svg+xml', '<svg/>', '<svg/>'],
  ])('of %s is parsed', async (type, body, value) => {
    const { api } = client(() => reply(body, type))
    expect(await api('/a')).toEqual(value)
  })

  it('of another type is a Blob', async () => {
    const { api } = client(() => reply('x', 'image/png'))
    expect(await api('/a')).toBeInstanceOf(Blob)
  })

  it.each(['text/event-stream', 'application/x-ndjson', 'application/jsonl'])(
    'of %s is the stream',
    async (type) => {
      const { api } = client(() => reply('x', type))
      expect(await api('/a')).toBeInstanceOf(ReadableStream)
    },
  )

  it('is undefined for 204, for HEAD, for empty JSON and for nothing at all', async () => {
    const { api } = client((request) =>
      request.url.endsWith('/204')
        ? reply(null, undefined, 204)
        : request.url.endsWith('/empty')
          ? reply('', 'application/json')
          : reply(null),
    )
    expect(await api('/204')).toBeUndefined()
    expect(await api('/empty')).toBeUndefined()
    expect(await api('/nothing')).toBeUndefined()
    expect(await api.head('/a')).toBeUndefined()
  })

  it('is read as `responseType` says, of the client or of the call', async () => {
    const { api } = client(() => json({ a: 1 }), { responseType: 'text' })
    expect(await api('/a')).toBe('{"a":1}')
    expect(await api('/a', { responseType: 'arrayBuffer' })).toBeInstanceOf(ArrayBuffer)
    expect(await api.create()('/a')).toBe('{"a":1}')
  })

  it('is parsed with `parseJson`', async () => {
    const { api } = client(() => json({ a: 1 }), { parseJson: (text: string) => ['mine', text] })
    expect(await api('/a')).toEqual(['mine', '{"a":1}'])
  })

  it('comes with what surrounds it from `raw`', async () => {
    const { api } = client(() => json([1], { headers: { 'x-total': '9' } }), { cache: { staleTime: 1000 } })
    const first = await api.raw('/a')
    expect(first).toMatchObject({ data: [1], status: 200, ok: true, cached: false, url: 'http://test/a' })
    expect(first.headers.get('x-total')).toBe('9')
    expect(await api.raw('/a')).toMatchObject({ data: [1], cached: true, stale: false, url: 'http://test/a' })
  })
})

describe('what is thrown', () => {
  it('has the status and the parsed body outside 200 to 299', async () => {
    const { api } = client(() => json({ title: 'no' }, { status: 409 }))
    const error = await failure(api('/a'))
    expect(error).toMatchObject({ kind: 'http', status: 409, data: { title: 'no' } })
    expect(error.request.url).toBe('http://test/a')
    expect(error.response?.status).toBe(409)
  })

  it('keeps the text of an error body that cannot be parsed', async () => {
    const { api } = client(() => reply('<html>', 'application/json', 502))
    expect(await failure(api('/a'))).toMatchObject({ kind: 'http', status: 502, data: '<html>' })
  })

  it('says that a body cannot be parsed', async () => {
    const { api } = client(() => reply('{', 'application/json'))
    expect(await failure(api('/a'))).toMatchObject({ kind: 'parse', status: 200 })
  })

  it('says that the network failed', async () => {
    const cause = new TypeError('refused')
    const { api } = client(() => Promise.reject(cause))
    expect(await failure(api('/a'))).toMatchObject({ kind: 'network', cause })
  })

  it('has the parsed body of a failure, also of a call that asked for a file', async () => {
    const refused = { message: 'Export failed' }
    for (const responseType of ['blob', 'arrayBuffer', 'stream'] as const) {
      const { api } = client(() => json(refused, { status: 400 }), { responseType })
      expect(await failure(api('/export'))).toMatchObject({ kind: 'http', status: 400, data: refused })
      const text = client(() => reply('down', 'text/plain', 503), { responseType }).api
      expect(await failure(text('/export'))).toMatchObject({ status: 503, data: 'down' })
      // One that says what it is read as gets it, where the answer is given and not thrown.
      const given = await api('/export', { ignoreResponseError: true })
      expect(given).not.toEqual(refused)
    }
    // A failure that is itself a file is read as the call says, and so is a text that was asked for.
    const file = client(() => reply('x', 'application/pdf', 400), { responseType: 'arrayBuffer' }).api
    expect(((await failure(file('/export'))) as GetbyError).data).toBeInstanceOf(ArrayBuffer)
    const plain = client(() => json(refused, { status: 400 }), { responseType: 'text' }).api
    expect(await failure(plain('/a'))).toMatchObject({ data: JSON.stringify(refused) })
  })

  it('says that the time limit was reached', async () => {
    const api = createClient({
      baseURL: 'http://test',
      timeout: 5,
      fetch: (_, init) =>
        new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('x')))),
    })
    expect(await failure(api('/a'))).toMatchObject({ kind: 'timeout' })
  })

  it('is the reason of the caller after an abort, not a GetbyError', async () => {
    const onError = vi.fn()
    const { api } = client(() => json(1), { onError })
    const reason = new Error('left')
    await expect(api('/a', { signal: AbortSignal.abort(reason) })).rejects.toBe(reason)
  })
})

describe('the request', () => {
  it('has the query and the body as JSON', async () => {
    const { api, seen } = client(() => json(1))
    await api.post('/a', { name: 'Ada' }, { query: { page: 2, skip: undefined, tag: ['x', 'y'] } })
    expect(seen[0]!.url).toBe('http://test/a?page=2&tag=x&tag=y')
    expect(seen[0]!.method).toBe('POST')
    expect(seen[0]!.headers.get('content-type')).toBe('application/json')
    expect(await seen[0]!.json()).toEqual({ name: 'Ada' })
  })

  it('has the method of each shortcut', async () => {
    const { api, seen } = client(() => json(1))
    await api.get('/a')
    await api.head('/a', { cache: false })
    await api.delete('/a')
    await api.put('/a', 'x')
    await api.patch('/a', 'x')
    await api('/a', { method: 'options' })
    expect(seen.map((request) => request.method)).toEqual([
      'GET',
      'HEAD',
      'DELETE',
      'PUT',
      'PATCH',
      'OPTIONS',
    ])
  })

  it('takes the body of the options when the shortcut has none', async () => {
    const { api, seen } = client(() => json(1))
    await api.post('/a', undefined, { body: 'from options' })
    expect(await seen[0]!.text()).toBe('from options')
  })

  it('merges the headers of the client, of `create` and of the call', async () => {
    const { api, seen } = client(() => json(1), { headers: async () => ({ a: '1', b: '1' }) })
    await api.create({ headers: { b: '2', c: '2' } })('/a', { headers: { c: '3' } })
    const { headers } = seen[0]!
    expect([headers.get('a'), headers.get('b'), headers.get('c')]).toEqual(['1', '2', '3'])
  })
})

describe('hooks', () => {
  it('run for the client and then for the call', async () => {
    const order: string[] = []
    const mark =
      (name: string): RequestHook =>
      () =>
        void order.push(name)
    const { api } = client(() => json(1), {
      onRequest: mark('client'),
      onResponse: () => void order.push('after'),
    })
    await api('/a', { onRequest: [mark('call')] })
    expect(order).toEqual(['client', 'call', 'after'])
  })

  it('may give another request and another response', async () => {
    const { api, seen } = client(() => json('server'), {
      onRequest: (({ request }) => new Request(`${request.url}?x=1`, request)) as RequestHook,
      onResponse: () => json('hook'),
    })
    expect(await api('/a')).toBe('hook')
    expect(seen[0]!.url).toBe('http://test/a?x=1')
  })

  it.each([
    ['a status', () => json(1, { status: 500 }), 'http'],
    ['the network', () => Promise.reject(new TypeError('x')), 'network'],
    ['a body', () => reply('{', 'application/json'), 'parse'],
  ])('give `onError` the GetbyError of %s, once', async (_, answer, kind) => {
    const onError = vi.fn()
    const { api } = client(answer, { onError })
    const error = await failure(api('/a'))
    expect(error.kind).toBe(kind)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0]![0].error).toBe(error)
  })

  it('give `onError` a failure of the store as it is', async () => {
    const onError = vi.fn()
    const broken = new Error('store down')
    const store = {
      get: () => undefined,
      set: () => {},
      delete: () => {},
      deleteTags: () => Promise.reject(broken),
      claim: () => Promise.reject(broken),
    }
    const { api } = client(() => json(1), { onError, cache: { store, scope: 'service' } })
    await api('/a')
    await api.post('/a')
    expect(onError.mock.calls.map(([context]) => context.error)).toEqual([broken, broken])
  })
})

describe('the cache, from the client', () => {
  const kept = () => {
    let n = 0
    return client(() => json(++n), { cache: { staleTime: 60_000 } })
  }

  it('gives what is kept until a write drops it', async () => {
    const { api } = kept()
    expect(await api('/users')).toBe(1)
    expect(await api('/users')).toBe(1)
    await api.post('/users', {})
    expect(await api('/users')).toBe(3)
  })

  it('is read with `peek` and written with `set`, without a request', async () => {
    const { api, seen } = kept()
    expect(await api.peek('/a')).toBeUndefined()
    expect(await api.set('/a', { name: 'Ada' })).toBe(true)
    expect(await api.peek('/a')).toMatchObject({ data: { name: 'Ada' }, stale: false })
    expect(await api('/a')).toEqual({ name: 'Ada' })
    await api.set('/a', undefined)
    expect(await api('/a')).toBeUndefined()
    expect(seen).toHaveLength(0)
  })

  it('tells subscribers, is dropped by hand and can be switched off', async () => {
    const { api } = kept()
    const events: string[] = []
    api.subscribe((event) => void events.push(event.type))
    await api('/a')
    await api.invalidate('/a')
    expect(events).toEqual(['set', 'invalidate'])
    expect(await api('/a')).toBe(2)
    api.cache.enabled = false
    expect(await api('/a')).toBe(3)
    expect(await api.keyOf('/a')).toBeUndefined()
  })

  it('serves the caching fetch too', async () => {
    const { api, seen } = kept()
    await api('/a')
    const response = await api.fetch('/a')
    expect(await response.json()).toBe(1)
    expect(seen).toHaveLength(1)
  })
})

describe('an answer without a content type', () => {
  it('gets none from being kept', async () => {
    const { api } = client(() => reply(null), { cache: { staleTime: 60_000 } })
    await api('/a')
    const kept = await api.raw('/a')
    expect(kept.cached).toBe(true)
    expect(kept.headers.has('content-type')).toBe(false)
  })
})

describe('a call that is ready to be sent', () => {
  interface Todo {
    id: number
  }
  const list = (): ReadyCall<Todo[]> => ({
    url: '/todos',
    method: 'GET',
    headers: { accept: 'application/json' },
  })
  const setup = () => {
    const requests: Request[] = []
    const api = createClient({
      baseURL: 'http://test',
      cache: { shared: false, staleTime: 60_000 },
      fetch: async (request) => {
        requests.push(request)
        return Response.json([{ id: requests.length }])
      },
    })
    return { api, requests }
  }

  it('is sent as it is, typed by what it carries, and is read by the same call', async () => {
    const { api, requests } = setup()
    const todos = await api.send(list())
    expectTypeOf(todos).toEqualTypeOf<Todo[]>()
    expect(todos).toEqual([{ id: 1 }])
    expect(requests[0]!.headers.get('accept')).toBe('application/json')

    const known = api.known(list())
    expectTypeOf(known?.data).toEqualTypeOf<Todo[] | undefined>()
    expect(known?.data).toEqual([{ id: 1 }])
    expect((await api.peek(list()))?.data).toEqual([{ id: 1 }])
    expect(await api.set(list(), [{ id: 9 }])).toBe(true)
    // @ts-expect-error: not what the call answers with.
    await api.set(list(), 'text', { cache: false })
    expect(await api.send(list())).toEqual([{ id: 9 }])
    api.forget(list())
    expect(api.known(list())).toBeUndefined()
    expect(requests).toHaveLength(1)
  })

  it('takes options over its own, with the headers and the query joined', async () => {
    const { api, requests } = setup()
    const add = {
      ...list(),
      method: 'POST',
      body: '{"a":1}',
      headers: { 'content-type': 'application/json' },
    }
    await api.send({ ...add, query: { a: 1 } }, { headers: { 'x-one': '1' }, query: { b: 2 } })
    await api.send(add, { headers: () => ({ 'x-one': '2' }) })
    await api.send(add, { headers: new Headers({ 'content-type': 'text/plain' }) })
    const sent = requests.map((one) => [one.headers.get('content-type'), one.headers.get('x-one')])
    expect(sent).toEqual([
      ['application/json', '1'],
      ['application/json', '2'],
      ['text/plain', null],
    ])
    expect(requests[0]!.url).toBe('http://test/todos?a=1&b=2')
    expect(await requests[0]!.text()).toBe('{"a":1}')
  })

  it('keeps its own value where an option beside it is `undefined`', async () => {
    const { api, requests } = setup()
    const add = { ...list(), method: 'POST', body: '{"a":1}', query: { a: 1 } }
    const nothing = {
      method: undefined,
      body: undefined,
      headers: undefined,
      query: undefined,
      url: undefined,
    }
    await api.send(add, nothing as ReadyOptions)
    const [sent] = requests
    expect([sent!.method, sent!.url, await sent!.text()]).toEqual([
      'POST',
      'http://test/todos?a=1',
      '{"a":1}',
    ])
    expect(sent!.headers.get('accept')).toBe('application/json')
    await api.send(list())
    expect(api.known(list(), { timeout: undefined } as ReadyOptions)?.data).toEqual([{ id: 2 }])
  })

  it('takes no option beside it that makes its answer another than its type says', async () => {
    const { api } = setup()
    const later: ClientOptions = { responseType: 'text' }
    const wrong = () => [
      // @ts-expect-error: a text is not the answer that the call is typed with.
      api.send(list(), { responseType: 'text' }),
      // @ts-expect-error: neither is the body of a failure.
      api.send(list(), { ignoreResponseError: true }),
      // @ts-expect-error: nor where nobody can see which options they are.
      api.send(list(), later),
      // @ts-expect-error: and so for what is kept.
      api.peek(list(), { responseType: 'text' }),
      // @ts-expect-error
      api.known(list(), { responseType: 'text' }),
      // @ts-expect-error
      api.set(list(), [], { responseType: 'text' }),
    ]
    expect(wrong).toBeTypeOf('function')
    // In the call itself it is the maker's, who gives the type too.
    const text: ReadyCall<string> = { url: '/todos', responseType: 'text' }
    expect(await api.send(text)).toBe('[{"id":1}]')
  })

  it('drops as a write does, and rejects as any call does', async () => {
    const { api } = setup()
    await api.send(list())
    await api.send({ url: '/todos', method: 'POST' })
    expect(api.known(list())).toBeUndefined()
    const refused = createClient({
      baseURL: 'http://test',
      fetch: async () => new Response(null, { status: 403 }),
      mapError: (error) => new Error(`mapped ${(error as GetbyError).status}`),
    })
    await expect(refused.send({ url: '/todos', method: 'POST' })).rejects.toThrow('mapped 403')
  })

  it('is not taken for a `Request`, whose `url` is not a field of its own', async () => {
    const { api, requests } = setup()
    await api.set('/todos', [{ id: 5 }])
    const request = new Request('http://test/todos', { headers: { accept: 'text/plain' } })
    expect((await api.peek(request))?.data).toEqual([{ id: 5 }])
    expect(api.known(request)).toBeUndefined()
    expect(requests).toHaveLength(0)
  })
})

describe('a call that is sent as another account', () => {
  const setup = (cache: CacheOptions = {}, headers: ClientOptions['headers'] = {}) => {
    const asked: string[] = []
    const api = createClient({
      baseURL: 'http://test',
      cache: { shared: false, staleTime: 60_000, ...cache },
      headers,
      fetch: async (request) => {
        const who =
          request.credentials === 'omit'
            ? 'nobody'
            : (request.headers.get('cookie') ?? request.headers.get('authorization') ?? 'ann')
        asked.push(who)
        return Response.json(who)
      },
    })
    return { api, asked }
  }
  const asBob: [string, ClientOptions][] = [
    ['a header', { headers: { cookie: 'bob' } }],
    ['another header', { headers: { authorization: 'bob' } }],
    ['a function', { headers: () => ({ cookie: 'bob' }) }],
    ['pairs', { headers: [['Cookie', 'bob']] }],
    ['a hook', { onRequest: ({ request }) => request.headers.set('cookie', 'bob') }],
    [
      'another request of a hook',
      { onRequest: ({ request }) => new Request(request, { headers: { cookie: 'bob' } }) },
    ],
    ['an empty `scope` beside it', { headers: { cookie: 'bob' }, cache: { scope: '' } }],
    ['`null` for a `scope`', { headers: { cookie: 'bob' }, cache: { scope: null as never } }],
    ['a `scope` that finds nobody', { headers: { cookie: 'bob' }, cache: { scope: () => undefined } }],
  ]

  it.each(asBob)('is not the client\u2019s: %s', async (_, options) => {
    const { api, asked } = setup()
    const [bob, ann] = await Promise.all([api('/me', options), api('/me')])
    expect([bob, ann]).toEqual(['bob', 'ann'])
    expect(await api('/me')).toBe('ann')
    expect(api.known('/me')?.data).toBe('ann')
    // And the other order: what is kept of the client is not given to the other account.
    expect(await api('/me', options)).toBe('bob')
    expect([...asked].sort()).toEqual(['ann', 'bob'])
    expect(JSON.stringify(api.dehydrate())).not.toContain('bob')
    // A drop finds both.
    await api.invalidate('/me')
    expect(await api('/me', options)).toBe('bob')
    expect(await api('/me')).toBe('ann')
    expect(asked).toHaveLength(4)
  })

  it('is one without the credentials of the client, too', async () => {
    const { api, asked } = setup({}, { authorization: 'service' })
    expect(await api('/me')).toBe('service')
    expect(await api('/me', { headers: { authorization: null } })).toBe('ann')
    expect(await api('/me', { credentials: 'omit' })).toBe('nobody')
    expect(await api('/me')).toBe('service')
    // The same credential, said again, is the client's.
    expect(await api('/me', { headers: { authorization: 'service' } })).toBe('service')
    expect(asked).toHaveLength(3)
    // A header is not handed over, whoever it names. `credentials` is no secret: the page is given the
    // answer under the name of just that call.
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('document', {})
    const browser = createClient({ baseURL: 'http://test' })
    vi.unstubAllGlobals()
    browser.hydrate(api.dehydrate())
    expect(browser.known('/me')?.data).toBe('service')
    expect(browser.known('/me', { credentials: 'omit' })?.data).toBe('nobody')
    expect(JSON.stringify(api.dehydrate())).not.toContain('ann')
  })

  it('is one whose own hook gives a request with other `credentials`', async () => {
    const { api, asked } = setup()
    const omit: ClientOptions = {
      onRequest: ({ request }) => new Request(request, { credentials: 'omit' }),
    }
    expect(await Promise.all([api('/me', omit), api('/me')])).toEqual(['nobody', 'ann'])
    expect(await api('/me')).toBe('ann')
    expect(await api('/me', omit)).toBe('nobody')
    expect(asked).toHaveLength(2)
    expect(JSON.stringify(api.dehydrate())).not.toContain('nobody')
  })

  it('does not put a credential into a key, and leaves the keys of all other calls as they were', async () => {
    const { api } = setup()
    const plain = await api.keyOf('/me')
    expect(plain!.key).toBe('getby:["","GET","http://test/me",[],""]')
    expect((await api.keyOf('/me', { headers: { 'x-page': '1' } }))!.key).toBe(plain!.key)
    const own = await api.keyOf('/me', { headers: { cookie: 'of-bob' } })
    expect(own!.key).not.toBe(plain!.key)
    expect(own!.key).not.toContain('of-bob')
  })

  it('is what `vary`, a `scope` of the call and a `key` say it is', async () => {
    const vary = setup({ vary: ['Cookie'] }).api
    // By its hash: a credential is not written to a store.
    const varied = async (cookie: string) => (await vary.keyOf('/me', { headers: { cookie } }))!.key
    expect(await varied('bob')).not.toContain('bob')
    expect(await varied('bob')).toBe(await varied('bob'))
    expect(await varied('bob')).not.toBe(await varied('ada'))
    const scoped = setup().api
    const as = (cookie: string) => ({ headers: { cookie }, cache: { scope: 'bob' } })
    expect((await scoped.keyOf('/me', as('a')))!.key).toBe((await scoped.keyOf('/me', as('b')))!.key)
    // A `scope` of the client is the client's account, and a call with another cookie is not of it.
    const service = createClient({
      baseURL: 'http://test',
      cache: { scope: 'service', staleTime: 60_000 },
      fetch: async (request) => Response.json(request.headers.get('cookie')),
    })
    expect(await service('/me', { headers: { cookie: 'bob' } })).toBe('bob')
    expect(await service('/me')).toBeNull()
  })

  it('is a refusal of that account alone', async () => {
    const api = createClient({
      baseURL: 'http://test',
      cache: { shared: false },
      fetch: async (request) => new Response(null, { status: request.headers.has('cookie') ? 403 : 200 }),
    })
    const hook: ClientOptions = { onRequest: ({ request }) => request.headers.set('cookie', 'bob') }
    await expect(api('/me', hook)).rejects.toMatchObject({ status: 403 })
    expect(api.dehydrate().failures).toBeUndefined()
  })

  describe('through a client of `create()`', () => {
    const omit = { credentials: 'omit' } as const
    const layers: [string, ClientOptions, string][] = [
      ['a cookie', { headers: { cookie: 'bob' } }, 'bob'],
      ['an authorization', { headers: { authorization: 'bob' } }, 'bob'],
      ['a function', { headers: async () => ({ cookie: 'bob' }) }, 'bob'],
      ['`credentials`', omit, 'nobody'],
      ['a hook', { onRequest: ({ request }) => request.headers.set('cookie', 'bob') }, 'bob'],
      ['a request of a hook', { onRequest: ({ request }) => new Request(request, omit) }, 'nobody'],
    ]

    it.each(layers)('shares no answer with the first: %s', async (_, layer, name) => {
      const { api, asked } = setup()
      const other = api.create(layer)
      // Running at the same time, in both orders, and kept.
      expect(await Promise.all([other('/me'), api('/me')])).toEqual([name, 'ann'])
      expect(await Promise.all([api('/you'), other('/you')])).toEqual(['ann', name])
      expect([await api('/me'), await other('/me')]).toEqual(['ann', name])
      expect(asked).toHaveLength(4)
      // Written by hand.
      await other.set('/me', 'theirs')
      expect([await api('/me'), await other('/me')]).toEqual(['ann', 'theirs'])

      expect(JSON.stringify(api.dehydrate())).not.toMatch(/bob|nobody|theirs/)
      const { key } = (await other.keyOf('/me'))!
      const [, id] = /"([0-9a-f]{64}|omit)"\]$/.exec(key)!
      expect(key).not.toContain('bob')
      for (const one of [api, other]) expect(JSON.stringify(one.dehydrate())).not.toContain(id)

      // A drop reaches both, whichever makes it.
      await api.invalidate('/me')
      expect([await other('/me'), await api('/me')]).toEqual([name, 'ann'])
      await other.post('/me')
      asked.length = 0
      expect([await other('/me'), await api('/me')]).toEqual([name, 'ann'])
      expect(asked).toHaveLength(2)
    })

    it('goes on through more of them, by the last that has another credential', async () => {
      const { api, asked } = setup()
      const bob = api.create({ headers: { cookie: 'bob' } })
      const keyOf = async (one: Client) => (await one.keyOf('/me'))!.key
      // Nothing that says who asks: the same account as the one it was made from.
      const slow = bob.create({ timeout: 1000 }).create({ headers: { accept: 'text/plain' } })
      const again = slow.create({ headers: { cookie: 'bob' }, credentials: 'same-origin' })
      const hooked = again.create({ onRequest: ({ request }) => request.headers.set('x-page', '1') })
      for (const one of [slow, again, hooked]) expect(await keyOf(one)).toBe(await keyOf(bob))
      const carol = slow.create({ headers: { cookie: 'carol' } })
      const back = carol.create({ headers: { cookie: null } })
      const all = [api, bob, carol, back]
      expect(new Set(await Promise.all(all.map(keyOf))).size).toBe(4)
      expect(await Promise.all([...all, slow].map((one) => one('/me')))).toEqual([
        'ann',
        'bob',
        'carol',
        'ann',
        'bob',
      ])
      expect(asked).toHaveLength(4)
      // One for another purpose than another account shares with the first, as before.
      expect(await keyOf(api.create({ headers: { accept: 'text/plain' }, retry: 0 }))).toBe(await keyOf(api))
      // A call as another account has the key of that account, whoever sends it.
      const as = { headers: { cookie: 'dan' } }
      expect((await bob.keyOf('/me', as))!.key).toBe((await api.keyOf('/me', as))!.key)
    })

    it('has another key when its token is another, which may be of another person, unless it has a `scope`', async () => {
      const { api } = setup()
      let token: string | undefined
      const other = api.create({ headers: () => ({ authorization: token }) })
      const keyOf = async (one: Client) => (await one.keyOf('/me'))!.key
      expect(await keyOf(other)).toBe(await keyOf(api))
      token = 'one'
      const before = await keyOf(other)
      expect(before).not.toBe(await keyOf(api))
      const scoped = api.create({
        headers: () => ({ authorization: token }),
        cache: { scope: () => 'service' },
      })
      const named = await keyOf(scoped)
      token = 'two'
      expect(await keyOf(other)).not.toBe(before)
      expect(await keyOf(scoped)).toBe(named)
      // The first client is one person\u2019s: a token that is renewed changes nothing there.
      const first = setup({}, () => ({ authorization: token })).api
      const plain = await keyOf(first)
      token = 'three'
      expect(await keyOf(first)).toBe(plain)
    })

    it('is told by a `scope` of its own, and not by one of the first, also in a store that others read', async () => {
      const store = memoryStore()
      const asked: string[] = []
      /** One process, on a server. */
      const process = (scope?: CacheOptions['scope']) => {
        const first = createClient({
          baseURL: 'http://test',
          cache: { store, staleTime: 60_000, ...(scope !== undefined && { scope }) },
          fetch: async (request) => {
            asked.push(request.headers.get('cookie') ?? 'service')
            return Response.json(asked.at(-1))
          },
        })
        return {
          first,
          bob: first.create({ headers: { cookie: 'bob' } }),
          empty: first.create({ headers: { cookie: 'bob' }, cache: { scope: '' } }),
          named: first.create({ headers: { cookie: 'bob' }, cache: { scope: 'user-bob' } }),
        }
      }
      const one = process('tenant')
      expect(await one.bob('/me')).toBe('bob')
      expect(await one.first('/me')).toBe('service')
      expect(await one.bob('/me')).toBe('bob')
      expect(asked).toEqual(['bob', 'service'])
      // The safety rule: a store for many keeps nothing of a request with a credential and no `scope`.
      expect(await one.empty.keyOf('/me')).toBeUndefined()

      // Another process finds all of it: the same credential has the same key.
      asked.length = 0
      await one.named('/me')
      const two = process('tenant')
      expect([await two.first('/me'), await two.named('/me')]).toEqual(['service', 'bob'])
      expect(asked).toEqual(['bob'])
      expect(await two.bob('/me')).toBe('bob')
      expect(asked).toHaveLength(1)

      // A `scope` that sees the request says it for every client.
      const seen = process((request) => request.headers.get('cookie') ?? undefined)
      const other = process((request) => request.headers.get('cookie') ?? undefined)
      expect(await seen.bob('/you')).toBe('bob')
      asked.length = 0
      expect(await other.bob('/you')).toBe('bob')
      expect(asked).toEqual([])
    })
  })
})

describe('for the reactive layer', () => {
  const counted = (options = {}) => {
    let n = 0
    return client(() => json(++n), options)
  }

  it('`where` gives the URL and the tags of a call, and its key when it is cached', async () => {
    const { api } = counted()
    const place = await api.where('/a/b', { query: { x: 1 }, cache: { tags: ['t'] } })
    expect(place).toEqual(await api.keyOf('/a/b', { query: { x: 1 }, cache: { tags: ['t'] } }))
    expect(place.url).toBe('http://test/a/b?x=1')

    const off = await api.where('/a/b', { cache: false })
    expect(off.key).toBeUndefined()
    expect(off.url).toBe('http://test/a/b')
    expect(off.tags).toEqual(place.tags.filter((tag) => !tag.endsWith(':tag:t')))
    api.cache.enabled = false
    expect((await api.where('/a/b', { cache: { tags: ['t'] } })).tags).toEqual(place.tags)
  })

  it('`drops` counts the drops, and `read` parses the entry of a `set` event', async () => {
    const { api } = counted()
    const entries: Parameters<typeof api.read>[0][] = []
    api.subscribe((event) => void (event.type === 'set' && entries.push(event.entry)))
    expect(api.drops()).toBe(0)
    const raw = await api.raw('/a')
    expect(api.drops()).toBe(0)
    await api.invalidate('/a')
    await api.create().post('/a')
    expect(api.drops()).toBe(2)

    expect(entries).toHaveLength(1)
    expect(await api.read(entries[0]!)).toBe(1)
    expect(await api.read(entries[0]!, { responseType: 'text' })).toBe('1')
    // The answer of the request that stored it is made from that same entry.
    expect(cacheInfo(raw.response)?.entry).toBe(entries[0])
  })

  it("`mode` in the cache options is one of fetch's strings with the other options", async () => {
    const { api, seen } = counted()
    const cache = { staleTime: 60_000, scope: 'me' }
    expect(await api('/a', { cache })).toBe(1)
    expect(await api('/a', { cache })).toBe(1)
    expect(await api('/a', { cache: { ...cache, mode: 'reload' } })).toBe(2)
    expect(seen[1]!.cache).toBe('reload')
    expect(await api('/a', { cache })).toBe(2)
    expect(seen).toHaveLength(2)
  })
})
