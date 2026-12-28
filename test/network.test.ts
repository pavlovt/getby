import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Fetch, send } from '../src/network.js'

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

  it('waits 1, 2, 4 seconds and at most 30 by default', async () => {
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
    expect(waits).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000])
  })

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
