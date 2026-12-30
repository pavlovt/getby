import { afterEach, describe, expect, it, vi } from 'vitest'
import { cacheInfo, parseEntry } from '../src/cache.js'
import { createClient } from '../src/index.js'
import { send } from '../src/network.js'
import { createHookQuery } from '../src/reactive.js'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** An answer whose body says when it is let go. */
function watched(status: number) {
  const seen = { cancelled: false }
  const body = new ReadableStream({
    pull() {},
    cancel() {
      seen.cancelled = true
    },
  })
  return { seen, response: new Response(body, { status, headers: { 'content-type': 'application/json' } }) }
}

const json = (headers: Record<string, string> = {}, status = 200) =>
  new Response(status === 304 ? null : '{"a":1}', {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })

const get = () => new Request('http://test/a')

describe('found in the read after the audit', () => {
  it('lets go of a body that a hook replaced, also with no `timeout`', async () => {
    const first = watched(200)
    const api = createClient({ fetch: async () => first.response, cache: false })
    await api('http://test/a', { onResponse: () => json() })
    expect(first.seen.cancelled).toBe(true)
  })

  it('ends both time limits when a hook gives an answer of `api.fetch`', async () => {
    vi.useFakeTimers()
    const api = createClient({ fetch: async () => json(), cache: false, timeout: 60_000 })
    await api('http://test/a', { onResponse: () => api.fetch('http://test/b', { onResponse: [] }) })
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([200, 304])('does not remember an answer that a %i with `no-store` removed', async (status) => {
    let n = 0
    const api = createClient({
      baseURL: 'http://test',
      cache: { shared: false },
      fetch: async () => (n++ === 0 ? json({ etag: '"1"' }) : json({ 'cache-control': 'no-store' }, status)),
    })
    await api('/a', { cache: true })
    expect(api.known('/a', { cache: true })).toBeDefined()
    // Stale at once on a server, so it is asked again, with the `ETag`.
    await api('/a', { cache: true })
    expect(api.known('/a', { cache: true })).toBeUndefined()
    expect(api.dehydrate().answers).toEqual([])
  })

  it('lets the refused answer go when `retry.delay` throws', async () => {
    const refused = watched(503)
    const delay = () => {
      throw new Error('no delay')
    }
    await expect(
      send(get(), { fetch: async () => refused.response, retry: { attempts: 1, delay } }),
    ).rejects.toThrow('no delay')
    expect(refused.seen.cancelled).toBe(true)
  })

  it('hears an abort while `onRetry` runs', async () => {
    const refused = watched(503)
    const abort = new AbortController()
    // A hook that waits for something real, as a timer: a promise that nothing holds may be collected
    // with the whole call, and on Node 22 the abort is then never heard.
    let held: ReturnType<typeof setTimeout> | undefined
    const onRetry = () =>
      new Promise<void>((resolve) => {
        held = setTimeout(resolve, 60_000)
      })
    const sent = send(new Request('http://test/a', { signal: abort.signal }), {
      fetch: async () => refused.response,
      retry: { attempts: 1, delay: 0, onRetry },
    })
    setTimeout(() => abort.abort(new Error('left')), 10)
    await expect(sent).rejects.toThrow('left')
    clearTimeout(held)
    expect(refused.seen.cancelled).toBe(true)
  })

  it('tells `onError` of a hook that throws while a kept answer is read', async () => {
    const onError = vi.fn()
    const api = createClient({ baseURL: 'http://test', fetch: async () => json(), cache: { shared: false } })
    const { entry } = cacheInfo((await api.raw('/a', { cache: true })).response)!
    const broken = () => {
      throw new Error('broken hook')
    }
    await expect(api.read(entry!, { onResponse: broken, onError })).rejects.toThrow('broken hook')
    expect(onError).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a header name', { statusText: 'OK', headers: [['bad name', 'x']] }],
    ['a status text', { statusText: 'O\nK', headers: [] }],
  ])('counts an entry with %s that no `Response` takes as a miss', (_, part) => {
    const entry = { v: 1, url: 'http://test/a', status: 200, body: '', storedAt: 0, ...part }
    expect(parseEntry(JSON.stringify(entry))).toBeUndefined()
  })

  it('logs a `refetchInterval` that throws once for a wait, not at every render', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const api = createClient({ baseURL: 'http://test', fetch: async () => json(), cache: { shared: false } })
    const options = {
      refetchInterval: () => {
        throw new Error('no time')
      },
    }
    const made = createHookQuery(api, '/a', options)
    const stop = made.subscribe(() => {})
    made.go('/a', options)
    // Until the first load has ended and has asked for the interval.
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(logged).toHaveBeenCalled()
    const before = logged.mock.calls.length
    for (let i = 0; i < 5; i++) made.go('/a', options)
    expect(logged.mock.calls.length).toBe(before)
    stop()
  })
})
