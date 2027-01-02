import { describe, expect, it } from 'vitest'
import { forRequest } from '../src/client.js'
import { createClient, memoryStore } from '../src/index.js'
import { eventClient } from '../src/sveltekit.js'

/** A server that says who asks, and counts. */
function server() {
  const asked: Request[] = []
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    asked.push(request)
    return Response.json({ who: request.headers.get('x-who'), url: request.url })
  }
  return { asked, fetch: fetch as typeof globalThis.fetch }
}

const event = (fetch: typeof globalThis.fetch) => ({ fetch, url: new URL('https://site.test/todos') })

describe('eventClient', () => {
  it('calls the fetch of the event, against the origin of the page, and hands the answers over', async () => {
    const { fetch, asked } = server()
    const api = eventClient(event(fetch))
    await api('/api/me')
    await api('/api/me')
    expect(asked[0]!.url).toBe('https://site.test/api/me')
    // Outside a browser a client keeps nothing fresh without a `staleTime`.
    expect(asked.length).toBe(2)
    expect(api.dehydrate().answers).toHaveLength(1)
  })

  it('leaves out a store that was given: the next request must not read it', async () => {
    const store = memoryStore()
    const first = server()
    const second = server()
    const options = { cache: { store, staleTime: 60_000 } }
    await eventClient(event(first.fetch), options)('/api/me')
    await eventClient(event(second.fetch), options)('/api/me')
    expect(second.asked).toHaveLength(1)
  })

  it('refuses a function as `baseURL`, as `createClient` does (G-3)', () => {
    const { fetch } = server()
    expect(() => eventClient(event(fetch), { baseURL: (() => '/x') as never })).toThrow(
      'getby: `baseURL` is a text or a `URL`, not a function',
    )
  })

  it('stays without a cache when the options say so', async () => {
    const { fetch } = server()
    const api = eventClient(event(fetch), { cache: false })
    await api('/api/me')
    expect(api.dehydrate().answers).toEqual([])
  })
})

describe('eventClient with a `fetch` of its own', () => {
  it('calls that one, and not the fetch of the event', async () => {
    const site = server()
    const inside = server()
    const api = eventClient(event(site.fetch), { fetch: inside.fetch as never, baseURL: 'https://cms.test' })
    await api('/items')
    expect(site.asked).toHaveLength(0)
    expect(inside.asked.map((request) => request.url)).toEqual(['https://cms.test/items'])
  })

  it('is still of one request: calls that run together share one, and nothing is read by the next', async () => {
    const inside = server()
    const options = {
      fetch: inside.fetch as never,
      baseURL: 'https://cms.test',
      cache: { staleTime: 60_000 },
    }
    const api = eventClient(event(server().fetch), options)
    await Promise.all([api('/items'), api('/items')])
    expect(inside.asked).toHaveLength(1)
    await eventClient(event(server().fetch), options)('/items')
    expect(inside.asked).toHaveLength(2)
  })
})

describe('eventClient and a token given to a call', () => {
  it('keeps the answers of the tokens apart, with no `vary`', async () => {
    const asked: (string | null)[] = []
    const fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const who = new Request(input, init).headers.get('authorization')
      asked.push(who)
      return Response.json({ who })
    }
    const api = eventClient(event(fetch as typeof globalThis.fetch), { cache: { staleTime: 60_000 } })
    const as = (authorization?: string) => api('/api/me', { headers: { authorization } })

    expect(await Promise.all([as('Bearer ann'), as('Bearer bob'), as()])).toEqual([
      { who: 'Bearer ann' },
      { who: 'Bearer bob' },
      { who: null },
    ])
    // Each is kept, and given to its own token alone.
    expect(await as('Bearer bob')).toEqual({ who: 'Bearer bob' })
    expect(await as()).toEqual({ who: null })
    expect(await as('Bearer ann')).toEqual({ who: 'Bearer ann' })
    expect(asked).toHaveLength(3)
    // No answer of a token is handed to the page.
    expect(JSON.stringify(api.dehydrate())).not.toContain('Bearer')
  })
})

describe('forRequest, the client of a render on a server', () => {
  it('has the options of the client, and nothing of what it keeps', async () => {
    const { fetch, asked } = server()
    const api = createClient({
      baseURL: 'https://api.test',
      fetch: fetch as never,
      headers: { 'x-who': 'module' },
      cache: { shared: false, staleTime: 60_000 },
    }).create({ headers: { 'x-more': '1' } })
    await api('/a')

    const own = forRequest(api, { baseURL: 'https://site.test' })
    expect(own.known('/a')).toBeUndefined()
    await own('/a')
    expect(asked).toHaveLength(2)
    expect(asked[1]!.url).toBe('https://api.test/a')
    expect(asked[1]!.headers.get('x-who')).toBe('module')
    expect(asked[1]!.headers.get('x-more')).toBe('1')

    const other = forRequest(api, { baseURL: 'https://site.test' })
    expect(other.known('/a')).toBeUndefined()
    expect(own.known('/a')).toBeDefined()
  })

  it('remembers, also for a client that a server shares, and takes the origin as a default', () => {
    const shared = createClient()
    const own = forRequest(shared, { baseURL: 'https://site.test' })
    own.hydrate({ v: 1, answers: [] })
    expect(own.known('/a')).toBeUndefined()
    expect(() => forRequest({}, {})).toThrow(/not a client/)
  })
})

describe('after the audit', () => {
  it('keeps a `cache` that is one of the strings of fetch', async () => {
    const { fetch, asked } = server()
    const api = eventClient(event(fetch), { cache: 'no-store' })
    await api('/api/me')
    expect(asked[0]!.cache).toBe('no-store')
    expect(api.dehydrate().answers).toEqual([])
  })

  it('gives the client of a request the namespace and the size limit of the first', async () => {
    const { fetch, asked } = server()
    const api = createClient({
      baseURL: 'https://site.test',
      fetch,
      cache: { namespace: 'app', maxBodySize: 5, staleTime: 60_000 },
    })
    const one = forRequest(api, {})
    expect((await one.keyOf('/api/me'))!.key.startsWith('app:')).toBe(true)
    await one('/api/me')
    await one('/api/me')
    expect(asked).toHaveLength(2)
  })
})
