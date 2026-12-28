import { describe, expect, it, vi } from 'vitest'
import { createClient, type RequestHook, ZapasError } from '../src/index.js'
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
  expect(error).toBeInstanceOf(ZapasError)
  return error as ZapasError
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

  it('says that the time limit was reached', async () => {
    const api = createClient({
      baseURL: 'http://test',
      timeout: 5,
      fetch: (_, init) =>
        new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('x')))),
    })
    expect(await failure(api('/a'))).toMatchObject({ kind: 'timeout' })
  })

  it('is the reason of the caller after an abort, not a ZapasError', async () => {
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
  ])('give `onError` the ZapasError of %s, once', async (_, answer, kind) => {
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
    const { api } = client(() => json(1), { onError, cache: { store } })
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
