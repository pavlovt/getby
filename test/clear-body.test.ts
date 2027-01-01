/**
 * A `POST` that reads, on a page that is not served securely: there is no SHA-256, so the body itself is in
 * the key. It may hold a password, so that key stays in the memory of the page.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { indexedDBStore, syncTabs } from '../src/browser.js'
import { type ClientOptions, createClient, memoryStore, type Store } from '../src/index.js'
import { createQuery } from '../src/reactive.js'

type CallOptions = Omit<ClientOptions, 'responseType'>

const SECRET = 'hunter2-of-ada'

function site(options: ClientOptions = {}) {
  const bodies: string[] = []
  const api = createClient({
    baseURL: 'http://test',
    fetch: async (request: Request) => {
      const body = await request.text()
      bodies.push(body)
      return Response.json({ body, n: bodies.length })
    },
    ...options,
  })
  const search = (body: object | string, more: CallOptions = {}) =>
    api.post<{ body: string; n: number }>('/search', body, {
      cache: { staleTime: 60_000 },
      ...more,
    } as CallOptions)
  return { api, bodies, search }
}

/** A store of an app that notes all that it is given. */
function spy() {
  const store = memoryStore()
  const told: unknown[] = []
  const noted = Object.fromEntries(
    Object.entries(store).map(([name, run]) => [
      name,
      (...given: unknown[]) => {
        told.push([name, ...given])
        return (run as (...all: unknown[]) => unknown)(...given)
      },
    ]),
  ) as unknown as Store
  return { store: noted, told }
}

const inPage = () => {
  vi.stubGlobal('window', {})
  vi.stubGlobal('document', { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' })
}

beforeEach(() => {
  vi.stubGlobal('crypto', {})
  inPage()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('a POST that reads, where there is no SHA-256', () => {
  it('is kept in the memory of a page, each body for itself', async () => {
    const { bodies, search } = site()
    expect((await search({ q: 'a' })).n).toBe(1)
    expect((await search({ q: 'a' })).n).toBe(1)
    expect((await search({ q: 'b' })).n).toBe(2)
    expect((await search({ q: 'a' })).n).toBe(1)
    expect(bodies).toEqual(['{"q":"a"}', '{"q":"b"}'])
  })

  it('tells one content type from another', async () => {
    const { bodies, search } = site()
    await search('a', { headers: { 'content-type': 'text/plain' } })
    await search('a', { headers: { 'content-type': 'text/csv' } })
    expect(bodies).toHaveLength(2)
  })

  it('is not kept when its body is long', async () => {
    const { api, bodies, search } = site()
    await search('x'.repeat(1900))
    await search('x'.repeat(1900))
    expect(bodies).toHaveLength(1)
    await search('x'.repeat(2001))
    await search('x'.repeat(2001))
    expect(bodies).toHaveLength(3)
    const call = { method: 'POST', cache: true } as const
    expect(await api.keyOf('/search', { ...call, body: 'x'.repeat(2001) })).toBeUndefined()
  })

  it('asks the `key` of the app first, which stands in place of the body', async () => {
    const { store, told } = spy()
    const { bodies, search } = site({ cache: { store } })
    const keyed = { cache: { staleTime: 60_000, key: () => 'the-search' } }
    const long = { password: SECRET, pad: 'x'.repeat(3000) }
    expect([(await search(long, keyed)).n, (await search(long, keyed)).n]).toEqual([1, 1])
    expect(bodies).toHaveLength(1)
    const keys = told.map((one) => (one as [string, unknown])[1])
    expect(JSON.stringify(keys)).not.toContain(SECRET)
    // A `key` that gives nothing says that the call is not cached.
    const none = { cache: { staleTime: 60_000, key: () => undefined as unknown as string } }
    await search('a', none)
    await search('a', none)
    expect(bodies).toHaveLength(3)
  })

  it('keeps the calls of two accounts apart as before: a credential of a call is not cached', async () => {
    const { bodies, search } = site()
    for (const token of ['ada', 'bob', 'ada']) await search({ q: 'a' }, { headers: { authorization: token } })
    expect(bodies).toHaveLength(3)
  })
})

describe('the body in the key', () => {
  it('never reaches a store that was given', async () => {
    const { store, told } = spy()
    for (const options of [{ store }, { store, shared: false }]) {
      const { api, bodies, search } = site({ cache: options })
      await search({ password: SECRET })
      await search({ password: SECRET })
      await api.set('/search', { n: 9 }, { method: 'POST', body: { password: SECRET }, cache: true })
      expect(bodies).toHaveLength(2)
    }
    expect(JSON.stringify(told)).not.toContain(SECRET)
  })

  it('never reaches IndexedDB', async () => {
    const open = vi.fn()
    vi.stubGlobal('indexedDB', { open })
    const { bodies, search } = site({ cache: { store: indexedDBStore() } })
    await search({ password: SECRET })
    await search({ password: SECRET })
    expect(bodies).toHaveLength(2)
    expect(open).not.toHaveBeenCalled()
  })

  it('never reaches another tab', async () => {
    const posted: unknown[] = []
    vi.stubGlobal(
      'BroadcastChannel',
      class {
        postMessage(message: unknown) {
          posted.push(message)
        }
        close() {}
      },
    )
    const { api, search } = site()
    const off = syncTabs(api)
    await search({ password: SECRET })
    await api.invalidate('/search')
    await api.post('/search', { password: SECRET })
    off()
    expect(posted).toHaveLength(2)
    expect(JSON.stringify(posted)).not.toContain(SECRET)
  })

  it('is not made on a server, so its pages have none', async () => {
    vi.unstubAllGlobals()
    vi.stubGlobal('crypto', {})
    for (const shared of [true, false]) {
      const { api, bodies, search } = site({ cache: { shared } })
      await search({ password: SECRET })
      await search({ password: SECRET })
      expect(bodies).toHaveLength(2)
      if (!shared) expect(JSON.stringify(api.dehydrate())).not.toContain(SECRET)
    }
  })

  it('is not made for a client or a call that is shared', async () => {
    const one = site({ cache: { shared: true } })
    await one.search({ q: 'a' })
    await one.search({ q: 'a' })
    expect(one.bodies).toHaveLength(2)
    const two = site()
    const shared = { cache: { staleTime: 60_000, shared: true } }
    await two.search({ q: 'a' }, shared)
    await two.search({ q: 'a' }, shared)
    expect(two.bodies).toHaveLength(2)
  })

  it('is not written to the console, also when something fails', async () => {
    const said: unknown[][] = []
    for (const name of ['log', 'info', 'warn', 'error', 'debug'] as const)
      vi.spyOn(console, name).mockImplementation((...all) => void said.push(all))
    const { api, search } = site({ fetch: async () => Response.json({}, { status: 500 }) })
    api.subscribe(() => {
      throw new Error('a listener')
    })
    const error = await search({ password: SECRET }).catch((thrown: unknown) => thrown)
    await api.set('/search', { n: 1 }, { method: 'POST', body: { password: SECRET }, cache: true })
    expect(said.length).toBeGreaterThan(0)
    expect(said.map((all) => all.map(String).join(' ')).join('\n')).not.toContain(SECRET)
    expect(String(error)).not.toContain(SECRET)
  })
})

it('a page takes over the answer of a server that had a hash in its key', async () => {
  vi.unstubAllGlobals()
  const server = site({ cache: { shared: false } })
  const call = { method: 'POST', body: { q: 'a' }, cache: { staleTime: 60_000 } } as const
  await server.api('/search', call)
  const hashed = await server.api.keyOf('/search', call)
  const page = JSON.parse(JSON.stringify(server.api.dehydrate()))

  vi.stubGlobal('crypto', {})
  inPage()
  const { api, bodies } = site()
  expect((await api.keyOf('/search', call))?.key).not.toBe(hashed?.key)
  api.hydrate(page)
  let update = () => {}
  let stop: (() => void) | undefined
  const query = createQuery((start) => () => {
    stop ??= start(() => update())
  })
  const read = query<{ n: number }>(api, () => ({ url: '/search', ...call }))
  expect(read.current).toMatchObject({ n: 1 })
  const settled = () => new Promise((resolve) => setTimeout(resolve, 5))
  await settled()
  expect([read.loading, bodies.length]).toEqual([false, 0])
  // It is the same call from then on: what is written for it is shown, and a drop asks for it.
  update = vi.fn()
  await api.set('/search', { n: 7 }, call)
  expect(read.current).toEqual({ n: 7 })
  await api.invalidate('/search')
  await vi.waitFor(() => expect(read.current).toMatchObject({ body: '{"q":"a"}', n: 1 }))
  expect(bodies).toHaveLength(1)
  stop?.()
})
