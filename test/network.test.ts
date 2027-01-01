import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createClient } from '../src/index.js'
import { copyOf, eitherSignal, type Fetch, finished, letGo, type RetryOptions, send } from '../src/network.js'

afterEach(() => vi.useRealTimers())

const get = (init?: RequestInit) => new Request('http://test/a', init)

/** A fetch that gives these answers in turn: a status, or an error to throw. */
function answers(...list: (number | Error)[]) {
  return vi.fn<Fetch>(async () => {
    const next = list.shift() ?? 200
    if (next instanceof Error) throw next
    return new Response(null, { status: next })
  })
}

/** A fetch that answers only by rejecting when its signal aborts. */
const hangs: Fetch = (request, init) =>
  new Promise((_, reject) => {
    const signal = init?.signal ?? request.signal
    signal.addEventListener('abort', () => reject(new Error('aborted by the fetch')))
  })

type RetryContext = Parameters<NonNullable<RetryOptions['onRetry']>>[0]

const fast = (attempts: number) => ({ attempts, delay: 0 })

describe('send', () => {
  it('gives a failed status as a response, without retries by default', async () => {
    const fetch = answers(500)
    expect((await send(get(), { fetch })).status).toBe(500)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it.each([408, 425, 429, 500, 502, 503, 504])('tries again after %s', async (status) => {
    const fetch = answers(status, 200)
    expect((await send(get(), { fetch, retry: fast(1) })).status).toBe(200)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it.each([400, 401, 404, 501])('does not try again after %s', async (status) => {
    const fetch = answers(status, 200)
    expect((await send(get(), { fetch, retry: fast(1) })).status).toBe(status)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('gives the last answer when every try fails', async () => {
    const fetch = answers(500, 502, 503)
    expect((await send(get(), { fetch, retry: fast(2) })).status).toBe(503)
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('tries again after a failure of the network, and rejects with the last one', async () => {
    const fetch = answers(new TypeError('one'), new TypeError('two'))
    await expect(send(get(), { fetch, retry: fast(1) })).rejects.toThrow('two')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('takes the statuses and methods of the caller', async () => {
    const fetch = answers(418, 200)
    const retry = { attempts: 1, delay: 0, statuses: [418], methods: ['post'] }
    const request = get({ method: 'POST', body: 'x' })
    expect((await send(request, { fetch, retry })).status).toBe(200)
  })

  it('does not send a POST again by default', async () => {
    const fetch = answers(500)
    await send(get({ method: 'POST', body: 'x' }), { fetch, retry: fast(2) })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('sends a body again only when it can be read twice', async () => {
    const bodies: string[] = []
    const fetch: Fetch = async (request) => {
      bodies.push(await request.text())
      return new Response(null, { status: 500 })
    }
    await send(get({ method: 'PUT', body: 'x' }), { fetch, retry: fast(1) })
    expect(bodies).toEqual(['x', 'x'])
    bodies.length = 0
    await send(get({ method: 'PUT', body: 'x' }), { fetch, retry: fast(1), replayable: false })
    expect(bodies).toEqual(['x'])
  })

  it.each<[string, number, number[]]>([
    ['the whole', 1, [1000, 2000, 4000, 8000, 16_000, 30_000, 30_000]],
    ['half', 0, [500, 1000, 2000, 4000, 8000, 15_000, 15_000]],
  ])(
    'waits by default 1, 2, 4 seconds and at most 30, or less by chance: %s',
    async (_, random, expected) => {
      vi.spyOn(Math, 'random').mockReturnValue(random)
      vi.useFakeTimers()
      const at: number[] = []
      const start = Date.now()
      const fetch: Fetch = async () => {
        at.push(Date.now() - start)
        return new Response(null, { status: 500 })
      }
      const done = send(get(), { fetch, retry: 7 })
      await vi.advanceTimersByTimeAsync(200_000)
      await done
      const waits = at.slice(1).map((time, index) => time - at[index]!)
      expect(waits).toEqual(expected)
    },
  )

  it('stops waiting when the caller aborts, with the reason of the caller', async () => {
    const controller = new AbortController()
    const fetch = answers(500)
    const done = send(get({ signal: controller.signal }), { fetch, retry: { attempts: 1, delay: 60_000 } })
    setTimeout(() => controller.abort(new Error('left')), 5)
    await expect(done).rejects.toThrow('left')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('does not try again after the caller aborts a running request', async () => {
    const controller = new AbortController()
    const fetch = vi.fn(hangs)
    const done = send(get({ signal: controller.signal }), { fetch, retry: fast(3) })
    setTimeout(() => controller.abort(new Error('left')), 5)
    await expect(done).rejects.toThrow('left')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('makes no request when the caller has aborted already', async () => {
    const fetch = answers(200)
    const signal = AbortSignal.abort(new Error('gone'))
    await expect(send(get({ signal }), { fetch, retry: fast(1) })).rejects.toThrow('gone')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('ends each try at the time limit with a TimeoutError', async () => {
    const fetch = vi.fn(hangs)
    await expect(send(get(), { fetch, timeout: 5, retry: fast(1) })).rejects.toMatchObject({
      name: 'TimeoutError',
    })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('keeps the time limit for the body, but not for a stream', async () => {
    const signals: AbortSignal[] = []
    const answering =
      (type: string): Fetch =>
      async (_, init) => {
        signals.push(init!.signal!)
        return new Response('x', { headers: { 'content-type': type } })
      }
    await send(get(), { fetch: answering('application/json'), timeout: 5 })
    await send(get(), { fetch: answering('text/event-stream'), timeout: 5 })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false])
  })

  it('calls a fetch given by the caller on its own', async () => {
    let self: unknown = 'not called'
    const options = {
      fetch: function (this: unknown) {
        self = this
        return new Response()
      },
    }
    await send(get(), options)
    expect(self).toBeUndefined()
  })

  it.each([-1, 1.5, Number.NaN])('refuses retry %s', async (retry) => {
    await expect(send(get(), { fetch: answers(), retry })).rejects.toThrow('`retry`')
  })
})

describe('the time limit of a call', () => {
  const timeout = 30_000
  const client = (fetch: Fetch, cache: boolean) =>
    createClient({ baseURL: 'http://test', fetch, timeout, cache: cache && { shared: false } })
  const kinds = [
    ['kept', true],
    ['not kept', false],
  ] as const

  it.each(kinds)('ends when the body has been read (%s)', async (_, cache) => {
    vi.useFakeTimers()
    const api = client(async () => Response.json({ n: 1 }), cache)
    expect(await api('/a')).toEqual({ n: 1 })
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(kinds)(
    'ends for an answer that is an error, and for one that cannot be parsed (%s)',
    async (_, cache) => {
      vi.useFakeTimers()
      const broken = { headers: { 'content-type': 'application/json' } }
      const api = client(
        async (request) =>
          request.url.endsWith('/a') ? Response.json({ no: 1 }, { status: 404 }) : new Response('{', broken),
        cache,
      )
      await expect(api('/a')).rejects.toMatchObject({ status: 404 })
      await expect(api('/b')).rejects.toMatchObject({ kind: 'parse' })
      expect(vi.getTimerCount()).toBe(0)
    },
  )

  it.each(kinds)('ends for each try of a call that was sent again (%s)', async (_, cache) => {
    vi.useFakeTimers()
    let tries = 0
    const api = client(
      async () => (tries++ === 0 ? new Response('busy', { status: 503 }) : Response.json({ n: 1 })),
      cache,
    )
    const done = api('/a', { retry: { attempts: 1, delay: 10 } })
    await vi.advanceTimersByTimeAsync(10)
    expect(await done).toEqual({ n: 1 })
    expect(tries).toBe(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(kinds)(
    'ends with the headers of a HEAD, and of an answer without a body (%s)',
    async (_, cache) => {
      vi.useFakeTimers()
      const api = client(
        async (request) => new Response(null, { status: request.method === 'HEAD' ? 200 : 204 }),
        cache,
      )
      await api.head('/a')
      await api.fetch('/a', { method: 'HEAD' })
      await api.fetch('/b')
      await api.delete('/b')
      expect(vi.getTimerCount()).toBe(0)
    },
  )

  it('ends for a `304`', async () => {
    vi.useFakeTimers()
    const api = client(
      async (request) =>
        request.headers.has('if-none-match')
          ? new Response(null, { status: 304 })
          : Response.json({ n: 1 }, { headers: { etag: '"1"' } }),
      true,
    )
    await api('/a')
    expect(await api('/a')).toEqual({ n: 1 })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ends when a hook gave another `Response` that was read', async () => {
    vi.useFakeTimers()
    const api = client(async () => Response.json({ n: 1 }), false)
    const onResponse = async ({ response }: { response: Response }) =>
      Response.json({ ...(await response.json()), more: true })
    expect(await api('/a', { onResponse })).toEqual({ n: 1, more: true })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('leaves the body to who reads it from the error of a hook', async () => {
    const api = client(async () => Response.json({ message: 'taken' }, { status: 409 }), false)
    const onResponse = ({ response }: { response: Response }) => {
      throw Object.assign(new Error('mine'), { response })
    }
    const error = (await api('/a', { onResponse }).catch((thrown: unknown) => thrown)) as {
      response: Response
    }
    expect(await error.response.json()).toEqual({ message: 'taken' })
  })

  it('lets the body go that a hook did not read, once its own answer is read', async () => {
    const cancel = vi.fn()
    const api = client(async () => new Response(new ReadableStream({ cancel })), false)
    expect(await api('/a', { onResponse: () => Response.json(null) })).toBeNull()
    expect(cancel).toHaveBeenCalled()
  })

  it('keeps the body that a hook put into another `Response`', async () => {
    const api = client(async () => Response.json([1]), false)
    const onResponse = ({ response }: { response: Response }) => new Response(response.body, response)
    expect(await api('/a', { onResponse })).toEqual([1])
  })

  it('still covers a body that is slow', async () => {
    vi.useFakeTimers()
    const slow: Fetch = async (_, init) =>
      new Response(
        new ReadableStream({
          start: (controller) =>
            init!.signal!.addEventListener('abort', () => controller.error(init!.signal!.reason)),
        }),
        { headers: { 'content-type': 'application/json' } },
      )
    for (const cache of [true, false]) {
      const done = client(slow, cache)('/a')
      const failed = expect(done).rejects.toMatchObject({ name: 'ToriokiError', kind: 'timeout' })
      await vi.advanceTimersByTimeAsync(timeout)
      await failed
    }
  })

  it('stays while a copy of the answer is still to be read', async () => {
    vi.useFakeTimers()
    const response = await send(get(), { fetch: async () => new Response('x'), timeout })
    const copy = copyOf(response)
    letGo(response)
    expect(vi.getTimerCount()).toBe(1)
    expect(await copy.text()).toBe('x')
    finished(copy)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stays for a `Response` that `api.fetch` gives to be read', async () => {
    vi.useFakeTimers()
    const api = client(async () => Response.json({ n: 1 }), false)
    const response = await api.fetch('/a')
    expect(vi.getTimerCount()).toBe(1)
    expect(await response.json()).toEqual({ n: 1 })
  })

  it.each([0, -1, Number.NaN, Infinity, 2_147_483_648, '5'])('refuses a timeout of %s', async (value) => {
    const fetch = answers()
    const api = createClient({ baseURL: 'http://test', fetch })
    const asked = api('/a', { timeout: value as number })
    await expect(asked).rejects.toThrow(TypeError)
    await expect(asked).rejects.toThrow('`timeout`')
    await expect(send(get(), { fetch, timeout: value as number })).rejects.toThrow(TypeError)
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('`onRetry`', () => {
  it('is told before each wait what failed, which retry comes and how long it waits', async () => {
    const seen: unknown[] = []
    const fetch = answers(503, new TypeError('offline'), 200)
    const retry = {
      attempts: 3,
      delay: (attempt: number) => attempt + 1,
      onRetry: ({ attempt, request, response, error, delay }: RetryContext) => {
        seen.push({
          attempt,
          url: request.url,
          status: response?.status,
          error: (error as Error)?.message,
          delay,
        })
      },
    }
    expect((await send(get(), { fetch, retry })).status).toBe(200)
    expect(seen).toEqual([
      { attempt: 0, url: 'http://test/a', status: 503, error: undefined, delay: 1 },
      { attempt: 1, url: 'http://test/a', status: undefined, error: 'offline', delay: 2 },
    ])
  })

  it('gets the wait that the server asks for, and may read the answer', async () => {
    const seen: [number, string][] = []
    const responses = [
      new Response('slow down', { status: 429, headers: { 'retry-after-ms': '3' } }),
      new Response(null, { status: 200 }),
    ]
    const retry = {
      attempts: 1,
      onRetry: async ({ response, delay }: RetryContext) => {
        seen.push([delay, await response!.text()])
      },
    }
    await send(get(), { fetch: async () => responses.shift()!, retry })
    expect(seen).toEqual([[3, 'slow down']])
  })

  it('is not run when nothing is tried again', async () => {
    const onRetry = vi.fn()
    await send(get(), { fetch: answers(200), retry: { attempts: 2, onRetry } })
    await send(get(), { fetch: answers(500), retry: { attempts: 0, onRetry } })
    await send(get({ method: 'POST' }), { fetch: answers(500), retry: { attempts: 2, onRetry } })
    expect(onRetry).not.toHaveBeenCalled()
  })

  it('only looks: what it throws goes to the console, and the call goes on', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failure = new Error('mine')
    const onRetry = () => {
      throw failure
    }
    const retry = { attempts: 1, delay: 0, onRetry }
    expect((await send(get(), { fetch: answers(500, 200), retry })).status).toBe(200)
    expect(errors).toHaveBeenCalledWith(failure)
    errors.mockRestore()
  })
})

describe('in a browser without `AbortSignal.any`', () => {
  const any = AbortSignal.any
  beforeEach(() => {
    ;(AbortSignal as { any?: unknown }).any = undefined
  })
  afterEach(() => {
    AbortSignal.any = any
  })

  it('has a time limit, and hears the caller, before and after the request began', async () => {
    const answered = await send(get(), { fetch: answers(200), timeout: 1000 })
    expect(answered.status).toBe(200)
    await expect(send(get(), { fetch: hangs, timeout: 5 })).rejects.toMatchObject({ name: 'TimeoutError' })
    const caller = new AbortController()
    const left = send(get({ signal: caller.signal }), { fetch: hangs, timeout: 1000 })
    caller.abort(new Error('left'))
    await expect(left).rejects.toThrow('left')
  })

  it('joins two signals: the first that aborts says why, and nothing stays on them after the end', () => {
    const [one, two] = [new AbortController(), new AbortController()]
    const first = eitherSignal(one.signal, two.signal)
    const ended = eitherSignal(one.signal, two.signal)
    ended.end()
    two.abort('two')
    one.abort('one')
    expect([first.signal.aborted, first.signal.reason]).toEqual([true, 'two'])
    expect(ended.signal.aborted).toBe(false)
    expect(eitherSignal(new AbortController().signal, two.signal).signal.reason).toBe('two')
  })
})
