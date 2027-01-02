import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createClient } from '../src/index.js'

/** A page that can go offline. */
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
afterEach(() => vi.unstubAllGlobals())

const tick = () => new Promise((resolve) => setTimeout(resolve, 5))

/** A server whose answers can be held back. It fails while the page is offline, as `fetch` does. */
function site(options: Parameters<typeof createClient>[0] = {}) {
  const asked: { at: string; body: string; token: string | null }[] = []
  const gates = new Map<string, Promise<unknown>>()
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    const body = await request.text()
    asked.push({ at: new URL(request.url).pathname, body, token: request.headers.get('authorization') })
    if (!onLine) throw new TypeError('Failed to fetch')
    await gates.get(body)
    request.signal.throwIfAborted()
    return body.includes('bad') ? new Response(null, { status: 500 }) : Response.json({ n: asked.length })
  })
  const api = createClient({ baseURL: 'http://test', fetch, cache: { shared: false }, ...options })
  /** Holds the answer to this body back until the function is called. */
  const hold = (body: string) => {
    let open!: () => void
    gates.set(body, new Promise<void>((resolve) => (open = resolve)))
    return () => open()
  }
  return { api, asked, hold, bodies: () => asked.map(({ body }) => body) }
}

describe('a call that waits while offline', () => {
  it('fails at once without the option, and waits with it', async () => {
    const { api, asked } = site()
    go(false)
    await expect(api.post('/todos', {})).rejects.toThrow()
    const write = api.post('/todos', { a: 1 }, { offline: 'wait' })
    await tick()
    expect(asked).toHaveLength(1)
    go(true)
    expect(await write).toEqual({ n: 2 })
  })

  it('sends what was given, with the headers of the moment it is sent', async () => {
    let token = 'old'
    const { api, asked } = site({ headers: () => ({ authorization: token }), offline: 'wait' })
    go(false)
    const todo = { text: 'milk', tags: ['a'] }
    const write = api.post('/todos', todo)
    todo.text = 'bread'
    todo.tags.push('b')
    token = 'new'
    await tick()
    go(true)
    await write
    expect(asked).toEqual([{ at: '/todos', body: '{"text":"milk","tags":["a"]}', token: 'new' }])
  })

  it('takes the other kinds of a body too', async () => {
    const { api, bodies } = site({ offline: 'wait' })
    go(false)
    const params = new URLSearchParams({ a: '1' })
    const writes = [
      api.post('/t', 'text'),
      api.post('/t', params),
      api.post('/t', { toJSON: () => 'x' }),
      api.post('/t', { file: new Blob(['in']) }),
      api.delete('/t'),
    ]
    await tick()
    go(true)
    await Promise.all(writes)
    expect(bodies()).toEqual(expect.arrayContaining(['"x"', 'a=1', 'text', '']))
    expect(bodies().some((body) => body.includes('name="file"'))).toBe(true)
  })

  it('ends with the signal of the call, and with `cancelWaiting()`', async () => {
    const mapError = vi.fn(() => new Error('mapped'))
    const onError = vi.fn()
    const { api, asked } = site({ offline: 'wait', mapError, onError })
    go(false)
    const gone = new AbortController()
    const first = api.post('/a', {}, { signal: gone.signal })
    const second = api.create().post('/b', {})
    const third = api('/c')
    const ends = [first, second, third].map((one) => one.catch((error: Error) => error))
    await tick()
    gone.abort(new Error('left'))
    expect(await ends[0]).toMatchObject({ message: 'left' })
    api.cancelWaiting()
    expect(await ends[1]).toMatchObject({ name: 'AbortError' })
    expect(await ends[2]).toMatchObject({ name: 'AbortError' })
    const aborted = api.post('/d', {}, { signal: AbortSignal.abort(new Error('before')) })
    await expect(aborted).rejects.toThrow('before')
    go(true)
    await tick()
    expect(asked).toEqual([])
    expect(mapError).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
  })

  it('is not sent for another user than the one who made it', async () => {
    let user: string | undefined = 'ann'
    const { api, asked } = site({ offline: 'wait', cache: { shared: false, scope: () => user } })
    go(false)
    const write = api.post('/todos', {}).catch((error: Error) => error)
    user = 'bob'
    go(true)
    expect(await write).toMatchObject({ name: 'AbortError' })
    expect(asked).toEqual([])
  })

  it('gives a read what is kept, and waits with one that has nothing', async () => {
    const { api, asked } = site({ offline: 'wait', cache: { shared: false, staleTime: 60_000 } })
    await api('/fresh')
    await api('/old', { cache: { staleTime: 0, gcTime: 60_000 } })
    go(false)
    expect(await api('/fresh')).toEqual({ n: 1 })
    const old = { staleTime: 0, gcTime: 60_000 }
    expect(await api('/old', { cache: { ...old, staleIfError: true } })).toEqual({ n: 2 })
    expect(await api('/old', { cache: { ...old, staleWhileRevalidate: true }, onError: () => {} })).toEqual({
      n: 2,
    })
    await tick()
    const before = asked.length
    const read = api('/new')
    await tick()
    expect(asked).toHaveLength(before)
    go(true)
    expect(await read).toEqual({ n: before + 1 })
  })

  it('waits before the next attempt of `retry` too', async () => {
    const { api, asked, hold } = site({
      offline: 'wait',
      retry: { attempts: 1, delay: 0, methods: ['POST'] },
    })
    const open = hold('bad')
    const write = api.post('/todos', 'bad').catch((error) => error)
    await vi.waitFor(() => expect(asked).toHaveLength(1))
    // The connection is lost on the way.
    onLine = false
    open()
    await tick()
    expect(asked).toHaveLength(1)
    go(true)
    expect(await write).toMatchObject({ status: 500 })
    expect(asked).toHaveLength(2)
  })

  it('goes on when the page comes back from the memory of the browser', async () => {
    const { api } = site({ offline: 'wait' })
    go(false)
    const write = api.post('/todos', {})
    await tick()
    globalThis.dispatchEvent(new Event('online')) // and lost again at once
    await tick()
    onLine = true
    globalThis.dispatchEvent(new Event('pageshow'))
    expect(await write).toEqual({ n: 1 })
  })
})

describe('calls in a line', () => {
  it('are sent one after another, and those of another line beside them', async () => {
    const { api, hold, bodies } = site()
    const open = hold('1')
    const first = api.put('/note', '1', { order: 'note' })
    const text = { text: 'two' }
    const second = api.put('/note', text, { order: 'note' })
    text.text = 'later'
    await api.put('/other', 'other', { order: 'other' })
    await tick()
    expect(bodies()).toEqual(['1', 'other'])
    open()
    await Promise.all([first, second])
    expect(bodies()).toEqual(['1', 'other', '{"text":"two"}'])
  })

  it('go on after one that failed', async () => {
    const { api, bodies } = site()
    const first = api.put('/note', 'bad', { order: 'note' })
    const second = api.put('/note', '2', { order: 'note' })
    await expect(first).rejects.toMatchObject({ status: 500 })
    await second
    expect(bodies()).toEqual(['bad', '2'])
  })

  it('who leaves the line lets nobody past those before it', async () => {
    const { api, hold, bodies } = site()
    const open = hold('1')
    const first = api.put('/note', '1', { order: 'note' })
    const gone = new AbortController()
    const second = api.put('/note', '2', { order: 'note', signal: gone.signal })
    const third = api.put('/note', '3', { order: 'note' })
    gone.abort(new Error('left'))
    await expect(second).rejects.toThrow('left')
    await tick()
    expect(bodies()).toEqual(['1'])
    open()
    await Promise.all([first, third])
    expect(bodies()).toEqual(['1', '3'])
  })

  it('wait in their order while offline', async () => {
    const { api, bodies } = site({ offline: 'wait' })
    go(false)
    const writes = ['1', '2', '3'].map((body) => api.put('/note', body, { order: 'note' }))
    await tick()
    go(true)
    await Promise.all(writes)
    expect(bodies()).toEqual(['1', '2', '3'])
  })

  it('is refused for a client: a hook that calls would wait for its own call', () => {
    expect(() => createClient({ order: 'x' })).toThrow('`order` is an option of a call')
  })
})
