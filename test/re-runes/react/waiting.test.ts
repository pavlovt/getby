/** What a review found in `offline: 'wait'`, `order` and `finish`: each test was seen to fail before its fix. */
import '../page.js'
import { effect, effectRoot } from '@re-runes/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createClient } from '../../../src/index.js'
import { bind } from '../../../src/re-runes/react.js'
import { createHookQuery } from '../../../src/reactive.js'

let onLine = true
const go = (online: boolean) => {
  onLine = online
  if (online) globalThis.dispatchEvent(new Event('online'))
}
beforeEach(() => {
  onLine = true
  const target = new EventTarget()
  vi.stubGlobal('addEventListener', target.addEventListener.bind(target))
  vi.stubGlobal('removeEventListener', target.removeEventListener.bind(target))
  vi.stubGlobal('dispatchEvent', target.dispatchEvent.bind(target))
  vi.stubGlobal('navigator', {
    get onLine() {
      return onLine
    },
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
const settle = (ms = 15) => new Promise((resolve) => setTimeout(resolve, ms))
/** Reads in an effect, with no component, until what it gives is called. */
const follow = (read: () => void): (() => void) => effectRoot(() => void effect(read))
/** A server that answers `{ n }` when `open()` is called, and ends with an abort as `fetch` does. */
function held() {
  const sent: Request[] = []
  const opens: (() => void)[] = []
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    const n = sent.push(request)
    await new Promise<void>((resolve, reject) => {
      opens.push(resolve)
      request.signal.addEventListener('abort', () => reject(request.signal.reason))
    })
    return Response.json({ n })
  }
  return { sent, fetch, open: () => opens.splice(0).forEach((one) => void one()) }
}

it('a read that waited while the scope changed is not stored for who left', async () => {
  // The server knows the visitor by the cookie of the moment a request is sent.
  let user: string | undefined = 'ann'
  const api = createClient({
    baseURL: 'http://test',
    cache: { shared: false, scope: () => user, staleTime: 60_000 },
    offline: 'wait',
    fetch: async () => Response.json({ me: user }),
  })
  go(false)
  const read = api('/me').catch((error: unknown) => error)
  await settle()
  user = 'bob' // Ann signed out and Bob signed in, with no `cancelWaiting()`.
  go(true)
  await read
  user = 'ann' // Ann is back.
  expect(await api('/me')).toEqual({ me: 'ann' })
})

it('a write whose next attempt waited is not sent when the scope has changed', async () => {
  let user: string | undefined = 'ann'
  const asked: string[] = []
  const api = createClient({
    baseURL: 'http://test',
    cache: { shared: false, scope: () => user },
    offline: 'wait',
    retry: { attempts: 1, delay: 0, methods: ['PUT'] },
    fetch: async (request: Request) => {
      asked.push(`${request.method} as ${user}`)
      if (asked.length > 1) return Response.json({ ok: true })
      onLine = false // The connection is lost on the way.
      throw new TypeError('Failed to fetch')
    },
  })
  const write = api.put('/note', { text: 'of ann' }).catch((error: unknown) => error)
  await settle()
  user = 'bob'
  go(true)
  expect(await write).toMatchObject({ name: 'AbortError' })
  expect(asked).toEqual(['PUT as ann'])
})

it('with `finish`, `refetch()` of a reader that came back ends the request that was left, and asks', async () => {
  for (const finish of [false, true]) {
    const { sent, fetch } = held()
    const api = createClient({ baseURL: 'http://test', cache: { shared: false }, fetch })
    const options = { staleTime: 60_000, finish }
    const made = createHookQuery(api, '/a', options)
    const stop = made.subscribe(() => {})
    made.go('/a', options)
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    stop()
    await settle()
    const again = made.subscribe(() => {})
    made.go('/a', options)
    await settle()
    const before = sent.length
    void made.query.refetch()
    await settle()
    expect([finish, sent[0]!.signal.aborted, sent.length]).toEqual([finish, true, before + 1])
    again()
  }
})

it('with `finish` of `bind`, `clear()` of a resource ends the request, and asks anew', async () => {
  for (const finish of [false, true]) {
    const { sent, fetch, open } = held()
    const api = createClient({ baseURL: 'http://localhost', cache: { staleTime: 60_000 }, fetch })
    const todos = bind(api, { resource: { finish } }).resource<{ n: number }>(() => '/todos')
    const stop = follow(() => void todos.current)
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    todos.clear()
    await settle()
    open()
    await settle()
    open()
    await settle()
    // Not the answer of the request that was sent before `clear()`.
    expect([finish, sent[0]!.signal.aborted, todos.current]).toEqual([finish, true, { n: 2 }])
    stop()
  }
})

it('an object with a file is a form also when the call may wait', async () => {
  const types: (string | undefined)[] = []
  const api = createClient({
    baseURL: 'http://test',
    cache: { shared: false },
    headers: { 'content-type': 'application/json' },
    fetch: async (request: Request) => {
      types.push(request.headers.get('content-type')?.split(';')[0])
      return Response.json({})
    },
  })
  const upload = () => ({ name: 'a', file: new Blob(['in']) })
  await api.post('/files', upload())
  await api.post('/files', upload(), { offline: 'wait' })
  await api.post('/files', upload(), { order: 'files' })
  expect(types).toEqual(['multipart/form-data', 'multipart/form-data', 'multipart/form-data'])
})

it('in a line, the second write is sent when the first has ended, with its `update`', async () => {
  const ran: string[] = []
  const api = createClient({
    baseURL: 'http://test',
    cache: { shared: false },
    fetch: async (request: Request) => {
      const text = await request.text()
      ran.push(`sent ${text}`)
      if (text !== 'first') return Response.json({ saved: text })
      // The headers come at once, and the body a moment later.
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          await settle(40)
          controller.enqueue(new TextEncoder().encode(JSON.stringify({ saved: text })))
          controller.close()
        },
      })
      return new Response(body, { headers: { 'content-type': 'application/json' } })
    },
  })
  const write = (text: string) =>
    api.put<{ saved: string }>('/note', text, {
      order: 'note',
      update: (made) => void ran.push(`update ${made.saved}`),
    })
  await Promise.all([write('first'), write('second')])
  expect(ran).toEqual(['sent first', 'update first', 'sent second', 'update second'])
})

it('with `finish`, what was shown from the store is there after a long stay too', async () => {
  vi.useFakeTimers()
  const options = { staleTime: 60_000, gcTime: 60_000, finish: true }
  /** What a page shows at once when it is opened again, a second after ten minutes. */
  const back = async (fromStore: boolean) => {
    let n = 0
    const api = createClient({
      baseURL: 'http://test',
      cache: { shared: false },
      fetch: async () => Response.json({ n: ++n }),
    })
    // In the store and not in the client's memory: as after a reload with `indexedDBStore`, or a
    // call of a typed client that was given `api.fetch`.
    if (fromStore) await (await api.fetch('/a', { cache: options })).text()
    const open = () => {
      const made = createHookQuery(api, '/a', options)
      const first = made.snapshot('/a', options, false).current
      const stop = made.subscribe(() => {})
      made.go('/a', options)
      return { made, first, stop }
    }
    const page = open()
    await vi.advanceTimersByTimeAsync(10)
    expect([page.made.snapshot('/a', options, true).current, n]).toEqual([{ n: 1 }, 1])
    await vi.advanceTimersByTimeAsync(600_000)
    page.stop()
    await vi.advanceTimersByTimeAsync(1000)
    const again = open()
    again.stop()
    return again.first
  }
  expect(await back(false)).toEqual({ n: 1 })
  expect(await back(true)).toEqual({ n: 1 })
})

it('with `finish`, a request whose answer is kept nowhere is aborted with its reader', async () => {
  for (const finish of [false, true]) {
    // Of a bound resource, with `gcTime: 0`.
    const one = held()
    const api = createClient({
      baseURL: 'http://localhost',
      cache: { staleTime: 0, gcTime: 0 },
      fetch: one.fetch,
    })
    const todos = bind(api, { resource: { finish } }).resource<{ n: number }>(() => '/todos')
    const stop = follow(() => void todos.current)
    await vi.waitFor(() => expect(one.sent).toHaveLength(1))
    stop()
    await settle()
    // Of a query, with `gcTime: 0`.
    const two = held()
    const other = createClient({ baseURL: 'http://test', cache: { shared: false }, fetch: two.fetch })
    const options = { staleTime: 0, gcTime: 0, finish }
    const made = createHookQuery(other, '/a', options)
    const leave = made.subscribe(() => {})
    made.go('/a', options)
    await vi.waitFor(() => expect(two.sent).toHaveLength(1))
    leave()
    await settle()
    expect([finish, one.sent[0]!.signal.aborted, two.sent[0]!.signal.aborted]).toEqual([finish, true, true])
  }
})

it('a write made with no scope is not sent as who signed in meanwhile', async () => {
  let user: string | undefined
  const asked: string[] = []
  const api = createClient({
    baseURL: 'http://test',
    cache: { shared: false, scope: () => user },
    offline: 'wait',
    fetch: async (request: Request) => {
      asked.push(`${request.method} as ${user}`)
      return Response.json({})
    },
  })
  go(false)
  const write = api.post('/todos', {}).catch((error: Error) => error)
  user = 'bob'
  go(true)
  expect(await write).toMatchObject({ name: 'AbortError' })
  expect(asked).toEqual([])
})

it('with `finish`, `stop()` and `clear()` end the request that was left', async () => {
  for (const by of ['stop', 'clear'] as const) {
    const { sent, fetch } = held()
    const api = createClient({ baseURL: 'http://test', cache: { shared: false }, fetch })
    const options = { staleTime: 60_000, finish: true }
    const made = createHookQuery(api, '/a', options)
    const leave = made.subscribe(() => {})
    made.go('/a', options)
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    leave()
    await settle()
    expect(sent[0]!.signal.aborted).toBe(false)
    made.query[by]()
    await settle()
    expect([by, sent[0]!.signal.aborted]).toEqual([by, true])
  }
})

it('with `finish` of `bind`, `refetch()` ends the request that was left, and asks', async () => {
  const { sent, fetch } = held()
  const api = createClient({ baseURL: 'http://localhost', cache: { staleTime: 60_000 }, fetch })
  const todos = bind(api, { resource: { finish: true } }).resource<{ n: number }>(() => '/todos')
  const leave = follow(() => void todos.current)
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  leave()
  await settle()
  const again = follow(() => void todos.current)
  await settle()
  void todos.refetch()
  await settle()
  expect([sent[0]!.signal.aborted, sent.length]).toEqual([true, 2])
  again()
})
