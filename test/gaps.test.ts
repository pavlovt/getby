import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { createClient, ToriokiError } from '../src/index.js'

/** A fetch that answers with what `answer` gives, and keeps what it was asked. */
function server(answer: (request: Request, n: number) => Response | Promise<Response>) {
  const asked: { request: Request; init: RequestInit | undefined }[] = []
  const fetch = async (request: Request, init?: RequestInit) => {
    asked.push({ request: request.clone(), init })
    return answer(request, asked.length)
  }
  return { fetch, asked }
}

const json = (value: unknown, init?: ResponseInit) => Response.json(value, init)

afterEach(() => vi.useRealTimers())

describe('ignoreResponseError', () => {
  it('gives a bad status with its body instead of throwing', async () => {
    const { fetch } = server(() => json({ message: 'no' }, { status: 404 }))
    const api = createClient({ baseURL: 'https://a.test', fetch, ignoreResponseError: true })
    expect(await api('/x')).toEqual({ message: 'no' })
    const full = await api.raw('/x')
    expect(full).toMatchObject({ ok: false, status: 404, data: { message: 'no' } })
  })

  it('is off by default, can be on for one call, and off again for one call', async () => {
    const { fetch } = server(() => new Response('gone', { status: 410 }))
    const api = createClient({ baseURL: 'https://a.test', fetch })
    await expect(api('/x')).rejects.toThrow(ToriokiError)
    expect(await api('/x', { ignoreResponseError: true })).toBe('gone')
    const lenient = api.create({ ignoreResponseError: true })
    await expect(lenient('/x', { ignoreResponseError: false })).rejects.toThrow(ToriokiError)
  })

  it('does not tell onError', async () => {
    const onError = vi.fn()
    const { fetch } = server(() => json(1, { status: 500 }))
    const api = createClient({ baseURL: 'https://a.test', fetch, onError })
    await api('/x', { ignoreResponseError: true })
    expect(onError).not.toHaveBeenCalled()
  })
})

describe('responseType', () => {
  it('gives the type of the data', async () => {
    const { fetch } = server(() => new Response('text'))
    const api = createClient({ baseURL: 'https://a.test', fetch })
    const blob = await api('/x', { responseType: 'blob' })
    expectTypeOf(blob).toEqualTypeOf<Blob>()
    expect(blob).toBeInstanceOf(Blob)
    expectTypeOf(await api.get('/x', { responseType: 'text' })).toEqualTypeOf<string>()
    expectTypeOf(await api.post('/x', { a: 1 }, { responseType: 'arrayBuffer' })).toEqualTypeOf<ArrayBuffer>()
    expectTypeOf((await api.raw('/x', { responseType: 'text' })).data).toEqualTypeOf<string>()
    expectTypeOf(await api<number>('/x', { responseType: 'json' }).catch(() => 0)).toEqualTypeOf<number>()
  })
})

describe('Retry-After', () => {
  async function waited(headers: Record<string, string>, retry = {}) {
    vi.useFakeTimers()
    const { fetch, asked } = server((_, n) =>
      n === 1 ? new Response('', { status: 429, headers }) : json(1),
    )
    const api = createClient({ baseURL: 'https://a.test', fetch, retry: { attempts: 1, delay: 5, ...retry } })
    const done = api('/x')
    let ms = 0
    while (asked.length < 2 && ms < 200_000) {
      await vi.advanceTimersByTimeAsync(100)
      ms += 100
    }
    await done
    return ms
  }

  it('sets the wait, in seconds', async () => {
    expect(await waited({ 'retry-after': '3' })).toBe(3000)
  })

  it('sets the wait, as an HTTP date', async () => {
    vi.useFakeTimers({ now: new Date('2026-01-01T00:00:00Z') })
    expect(await waited({ 'retry-after': 'Thu, 01 Jan 2026 00:00:02 GMT' })).toBeLessThanOrEqual(2000)
  })

  it('takes retry-after-ms over it', async () => {
    expect(await waited({ 'retry-after': '30', 'retry-after-ms': '700' })).toBe(700)
  })

  it('is cut to maxRetryAfter', async () => {
    expect(await waited({ 'retry-after': '3600' })).toBe(60_000)
    expect(await waited({ 'retry-after': '3600' }, { maxRetryAfter: 500 })).toBe(500)
  })

  it('leaves the own delay when the server says nothing readable', async () => {
    expect(await waited({ 'retry-after': 'soon' })).toBe(100)
  })
})

describe('fields that are not of RequestInit', () => {
  it('reach fetch beside the Request', async () => {
    const { fetch, asked } = server(() => json(1))
    const dispatcher = { name: 'proxy' }
    const api = createClient({ baseURL: 'https://a.test', fetch, dispatcher })
    await api('/x')
    await api('/y', { timeout: 1000 })
    expect(asked[0]!.init).toEqual({ dispatcher })
    expect(asked[1]!.init).toMatchObject({ dispatcher, signal: expect.any(AbortSignal) })
  })

  it('is nothing when there are none', async () => {
    const { fetch, asked } = server(() => json(1))
    const api = createClient({
      baseURL: 'https://a.test',
      fetch,
      ignoreResponseError: true,
      responseType: 'json',
    })
    await api('/x', { credentials: 'include', method: 'get' })
    expect(asked[0]!.init).toBeUndefined()
  })
})

describe('a body with a file', () => {
  it('is sent as a form, as the client of Hino sends it', async () => {
    const { fetch, asked } = server(() => json(1))
    const api = createClient({
      baseURL: 'https://a.test',
      fetch,
      headers: { 'content-type': 'application/json' },
    })
    await api.post('/x', {
      title: 'Plan',
      file: new Blob(['abc'], { type: 'text/plain' }),
      more: [new Blob(['1']), new Blob(['2'])],
      on: new Date('2026-01-01T00:00:00Z'),
      meta: { a: 1 },
      skip: undefined,
    })
    const { request } = asked[0]!
    expect(request.headers.get('content-type')).toMatch(/^multipart\/form-data; boundary=/)
    const form = await request.formData()
    expect(form.get('title')).toBe('Plan')
    expect(await (form.get('file') as Blob).text()).toBe('abc')
    expect(form.getAll('more')).toHaveLength(2)
    expect(form.get('on')).toBe('2026-01-01T00:00:00.000Z')
    expect(form.get('meta')).toBe('{"a":1}')
    expect(form.has('skip')).toBe(false)
  })

  it('is JSON without one', async () => {
    const { fetch, asked } = server(() => json(1))
    await createClient({ baseURL: 'https://a.test', fetch }).post('/x', { a: [1] })
    expect(asked[0]!.request.headers.get('content-type')).toBe('application/json')
  })
})

describe('idempotencyKey', () => {
  const retry = { attempts: 2, delay: 0, idempotencyKey: true }

  it('lets a POST be sent again, with one key for all attempts', async () => {
    const { fetch, asked } = server((_, n) => (n < 3 ? new Response('', { status: 503 }) : json('done')))
    const api = createClient({ baseURL: 'https://a.test', fetch, retry })
    expect(await api.post('/pay', { n: 1 })).toBe('done')
    const keys = asked.map((call) => call.request.headers.get('idempotency-key'))
    expect(keys[0]).toMatch(/\S{10,}/)
    expect(new Set(keys).size).toBe(1)
    expect(await asked[2]!.request.text()).toBe('{"n":1}')
  })

  it('gives another key to another call, keeps one that is given, and adds none to a GET', async () => {
    const { fetch, asked } = server(() => json(1))
    const api = createClient({ baseURL: 'https://a.test', fetch, retry })
    await api.post('/pay', {})
    await api.post('/pay', {})
    await api.post('/pay', {}, { headers: { 'idempotency-key': 'mine' } })
    await api('/pay')
    const keys = asked.map((call) => call.request.headers.get('idempotency-key'))
    expect(keys[0]).not.toBe(keys[1])
    expect(keys[2]).toBe('mine')
    expect(keys[3]).toBeNull()
  })

  it('is off unless asked for: a POST is then sent once', async () => {
    const { fetch, asked } = server(() => new Response('', { status: 503 }))
    const api = createClient({ baseURL: 'https://a.test', fetch, retry: { attempts: 2, delay: 0 } })
    await expect(api.post('/pay', {})).rejects.toThrow(ToriokiError)
    expect(asked).toHaveLength(1)
    expect(asked[0]!.request.headers.has('idempotency-key')).toBe(false)
  })
})
