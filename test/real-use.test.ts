import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type ClientOptions, createClient, ToriokiError } from '../src/index.js'
import type { Fetch } from '../src/network.js'

/** What step 39 found, in the first app that was moved onto torioki. */

class AppError extends Error {
  constructor(readonly from: unknown) {
    super('the app')
  }
}

/** A client whose requests are answered by `answer`, and how often it was asked. */
function client(answer: (request: Request) => Response | Promise<Response>, options: ClientOptions = {}) {
  const fetch = vi.fn<Fetch>(async (request) => answer(request))
  return { fetch, api: createClient({ baseURL: 'http://test', fetch, ...options }) }
}

const thrown = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error('it gave an answer')
    },
    (error: unknown) => error,
  )

describe('`mapError` of the parsed client', () => {
  const mapError = (error: unknown) => new AppError(error)

  it('makes a bad status into the error of the app, from the `ToriokiError`', async () => {
    const seen = vi.fn((error: unknown, _request: Request) => mapError(error))
    const { api } = client(() => Response.json({ why: 'taken' }, { status: 409 }), { mapError: seen })
    const error = (await thrown(api('/a'))) as AppError
    expect(error).toBeInstanceOf(AppError)
    expect(error.from).toBeInstanceOf(ToriokiError)
    expect(error.from).toMatchObject({ kind: 'http', status: 409, data: { why: 'taken' } })
    expect(seen).toHaveBeenCalledTimes(1)
    expect(seen.mock.calls[0]![1]).toBeInstanceOf(Request)
  })

  it('gets a failure of the network, a time limit and a body that cannot be parsed as a `ToriokiError`', async () => {
    const offline = client(
      () => {
        throw new TypeError('offline')
      },
      { mapError },
    )
    expect(((await thrown(offline.api('/a'))) as AppError).from).toMatchObject({ kind: 'network' })

    const slow = createClient({
      baseURL: 'http://test',
      mapError,
      timeout: 5,
      // The time limit is in the signal that `fetch` is given.
      fetch: (_, init) =>
        new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('x')))),
    })
    expect(((await thrown(slow('/a'))) as AppError).from).toMatchObject({ kind: 'timeout' })

    const broken = client(() => new Response('{', { headers: { 'content-type': 'application/json' } }), {
      mapError,
    })
    expect(((await thrown(broken.api('/a'))) as AppError).from).toMatchObject({ kind: 'parse', data: '{' })
  })

  it('is that of `api.raw`, of a shortcut and of a client made with `create()`', async () => {
    const { api } = client(() => new Response(null, { status: 500 }), { mapError })
    expect(await thrown(api.raw('/a'))).toBeInstanceOf(AppError)
    expect(await thrown(api.post('/a', { n: 1 }))).toBeInstanceOf(AppError)
    expect(await thrown(api.create({ headers: { a: '1' } }).get('/a'))).toBeInstanceOf(AppError)
  })

  it('of a call is used in place of the one of the client', async () => {
    const ofClient = vi.fn(mapError)
    const { api } = client(() => new Response(null, { status: 500 }), { mapError: ofClient })
    const error = await thrown(api('/a', { mapError: () => 'of the call' }))
    expect(error).toBe('of the call')
    expect(ofClient).not.toHaveBeenCalled()
  })

  it('gives `onError` what it made, once', async () => {
    const onError = vi.fn()
    const bad = client(() => new Response(null, { status: 500 }), { mapError, onError })
    const error = await thrown(bad.api('/a'))
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0]![0].error).toBe(error)

    const offline = client(
      () => {
        throw new TypeError('offline')
      },
      { mapError, onError },
    )
    const second = await thrown(offline.api('/a'))
    expect(second).toBeInstanceOf(AppError)
    expect(onError).toHaveBeenCalledTimes(2)
    expect(onError.mock.calls[1]![0].error).toBe(second)
  })

  it('does not get an abort by the caller, which stays the reason that was given', async () => {
    const seen = vi.fn(mapError)
    const { api } = client(
      (request) =>
        new Promise<Response>((_, reject) => {
          request.signal.addEventListener('abort', () => reject(request.signal.reason))
        }),
      { mapError: seen },
    )
    const stop = new AbortController()
    const call = thrown(api('/a', { signal: stop.signal }))
    const reason = new Error('left')
    stop.abort(reason)
    expect(await call).toBe(reason)
    expect(seen).not.toHaveBeenCalled()
  })

  it('does not get a status that `ignoreResponseError` lets through', async () => {
    const seen = vi.fn(mapError)
    const { api } = client(() => Response.json({ why: 'gone' }, { status: 404 }), {
      mapError: seen,
      ignoreResponseError: true,
    })
    await expect(api('/a')).resolves.toEqual({ why: 'gone' })
    expect(seen).not.toHaveBeenCalled()
  })

  it('runs once, after the last attempt of `retry`', async () => {
    const seen = vi.fn(mapError)
    const { api, fetch } = client(() => new Response(null, { status: 503 }), {
      mapError: seen,
      retry: { attempts: 2, delay: () => 0 },
    })
    expect(await thrown(api('/a'))).toBeInstanceOf(AppError)
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(seen).toHaveBeenCalledTimes(1)
  })

  it('does not run for the caller when `staleIfError` answers, and `onError` hears what it made', async () => {
    let offline = false
    const onError = vi.fn()
    const { api } = client(
      () => {
        if (offline) throw new TypeError('offline')
        return Response.json('kept')
      },
      { mapError, onError, cache: { staleTime: 0, staleIfError: true } },
    )
    await api('/a')
    offline = true
    await expect(api('/a')).resolves.toBe('kept')
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0]![0].error).toBeInstanceOf(AppError)
    expect(onError.mock.calls[0]![0].error.from).toMatchObject({ kind: 'network' })
  })

  it('that throws: the call rejects with what it threw', async () => {
    const { api } = client(() => new Response(null, { status: 500 }), {
      mapError: () => {
        throw new Error('the map')
      },
    })
    await expect(api('/a')).rejects.toThrow('the map')
  })

  it('does not get what an `onResponse` hook throws', async () => {
    const seen = vi.fn(mapError)
    const hook = new Error('the hook')
    const { api } = client(() => Response.json(1), {
      mapError: seen,
      onResponse: () => {
        throw hook
      },
    })
    expect(await thrown(api('/a'))).toBe(hook)
    expect(seen).not.toHaveBeenCalled()
  })

  it('of `api.fetch` gets what `fetch` threw, as before', async () => {
    const failure = new TypeError('offline')
    const seen = vi.fn(mapError)
    const { api } = client(
      () => {
        throw failure
      },
      { mapError: seen },
    )
    expect(((await thrown(api.fetch('/a'))) as AppError).from).toBe(failure)
    // No status is a failure there.
    const bad = client(() => new Response(null, { status: 500 }), { mapError: seen })
    expect((await bad.api.fetch('/a')).status).toBe(500)
    expect(seen).toHaveBeenCalledTimes(1)
  })
})

describe('a write that changes answers at other paths', () => {
  it("drops every answer of the API with `invalidates: ['/']` on a client with a `baseURL`", async () => {
    const { api, fetch } = client(() => Response.json(1), {
      baseURL: 'http://test/api',
      invalidates: ['/'],
      cache: { staleTime: 60_000 },
    })
    await api('/projects/1')
    await api('/groups')
    await api('/projects/1')
    expect(fetch).toHaveBeenCalledTimes(2)

    await api.post('/projects/1/flows/2/runs', {})
    await api('/projects/1')
    await api('/groups')
    expect(fetch).toHaveBeenCalledTimes(5)
  })
})

describe('an `onRequest` hook that throws when the call is sent again after a `401`', () => {
  it('rejects with what it threw, as on the first send, and no `mapError` gets it', async () => {
    const broken = new Error('no token')
    let sent = 0
    const mapError = vi.fn((error: unknown) => new AppError(error))
    const onError = vi.fn()
    const { api, fetch } = client(() => new Response(null, { status: 401 }), {
      mapError,
      onError,
      onUnauthorized: () => undefined,
      onRequest: () => {
        if (sent++ > 0) throw broken
      },
    })
    await expect(api('/a')).rejects.toBe(broken)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(mapError).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
  })
})

/** What step 39 found in the second app, the admin of brace-cms. */

describe('what a client remembers has an age', () => {
  const MINUTE = 60_000
  /** A client of one visitor, as in a browser: it remembers its answers. */
  const own = (options: ClientOptions = {}) =>
    client(() => Response.json({ n: 1 }), {
      ...options,
      cache: { shared: false, ...(options.cache as object) },
    })
  const later = (ms: number) => vi.setSystemTime(Date.now() + ms)

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('is gone when its `gcTime` is over, as it is from the store', async () => {
    const { api } = own()
    await api('/files')
    later(5 * MINUTE - 1000)
    expect(api.known('/files')?.data).toEqual({ n: 1 })
    later(1000)
    expect(await api.peek('/files')).toBeUndefined()
    expect(api.known('/files')).toBeUndefined()
  })

  it('is kept for the `staleTime` when that is longer, and for the `gcTime` of the call', async () => {
    const long = own({ cache: { staleTime: 10 * MINUTE } }).api
    await long('/files')
    later(9 * MINUTE)
    expect(long.known('/files')?.data).toEqual({ n: 1 })
    later(MINUTE)
    expect(long.known('/files')).toBeUndefined()

    const { api } = own()
    await api('/files', { cache: { gcTime: MINUTE } })
    later(MINUTE)
    // Also for who asks with a longer one: the store has it no more.
    expect(api.known('/files')).toBeUndefined()
  })

  it('is not given to a call that keeps answers for a shorter time', async () => {
    const { api } = own()
    await api('/files')
    later(MINUTE)
    expect(api.known('/files', { cache: { gcTime: MINUTE } })).toBeUndefined()
  })

  it('counts from the last time the server confirmed it', async () => {
    const { api, fetch } = client(
      (request) =>
        request.headers.get('if-none-match')
          ? new Response(null, { status: 304 })
          : Response.json({ n: 1 }, { headers: { etag: '"a"' } }),
      { cache: { shared: false } },
    )
    await api('/files')
    later(4 * MINUTE)
    await api('/files')
    expect(fetch).toHaveBeenCalledTimes(2)
    later(4 * MINUTE)
    expect(api.known('/files')?.data).toEqual({ n: 1 })
    later(MINUTE)
    expect(api.known('/files')).toBeUndefined()
  })

  it('of the server counts from the hand-over, however old the page is', async () => {
    const server = own().api
    await server('/files')
    const page = server.dehydrate()
    // A page that was built ahead.
    later(7 * 24 * 60 * MINUTE)
    const { api } = own()
    api.hydrate(page)
    expect(api.known('/files')).toMatchObject({ data: { n: 1 }, hydrated: true, fresh: false })
    later(5 * MINUTE)
    expect(api.known('/files')).toBeUndefined()
  })

  it('written by hand counts from the write', async () => {
    const { api } = own()
    await api.set('/files', { n: 2 })
    later(5 * MINUTE)
    expect(api.known('/files')).toBeUndefined()
  })
})

describe('an answer that is not what the call expects', () => {
  /** A session has ended: the redirect to the sign-in page was followed, and its HTML came with a 200. */
  const page = () => new Response('<!doctype html><form>', { headers: { 'content-type': 'text/html' } })

  it('is given as text when nothing says what it is to be', async () => {
    const { api } = client(page)
    expect(await api('/items')).toBe('<!doctype html><form>')
  })

  it('is a failure of the kind `parse` with `responseType: "json"`, and is not remembered', async () => {
    const { api } = client(page, { responseType: 'json', cache: { shared: false } })
    const error = (await thrown(api('/items'))) as ToriokiError
    expect(error).toBeInstanceOf(ToriokiError)
    expect(error).toMatchObject({ kind: 'parse', status: 200, data: '<!doctype html><form>' })
    expect(api.known('/items')).toBeUndefined()
  })
})
