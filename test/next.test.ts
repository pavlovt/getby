import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { memoryStore } from '../src/index.js'
import { requestClient } from '../src/next.js'

// The headers of the request that Next.js is answering. Outside Next.js, React's `cache()` keeps
// nothing, so each call of the function below is the client of another request.
let visitor = new Headers()
vi.mock('next/headers.js', () => ({ headers: async () => visitor }))

afterEach(() => {
  visitor = new Headers()
})

/** A server that says whose cookie it got, and keeps what it was asked. */
function server() {
  const asked: { request: Request; init: RequestInit | undefined }[] = []
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    asked.push({ request, init })
    return Response.json({ cookie: request.headers.get('cookie'), url: request.url })
  }
  return { asked, fetch: fetch as typeof globalThis.fetch }
}

const origin = 'http://site.test:3000'

describe('requestClient', () => {
  it('refuses a function as `baseURL`, as `createClient` does (G-3)', () => {
    expect(() => requestClient({ origin, baseURL: (() => '/x') as never })()).toThrow(
      'getby: `baseURL` is a text or a `URL`, not a function',
    )
  })

  it('sends the cookies of the visitor to the site, and hands the answers over by their path', async () => {
    const { fetch, asked } = server()
    visitor = new Headers({ cookie: 'session=ann; theme=dark', authorization: 'Bearer of-the-visitor' })
    const api = requestClient({ origin, fetch })()
    expect(await api('/api/me')).toEqual({ cookie: 'session=ann; theme=dark', url: `${origin}/api/me` })
    // Nothing else of the visitor's request goes along.
    expect(asked[0]!.request.headers.get('authorization')).toBeNull()
    expect(api.dehydrate().answers).toMatchObject([
      {
        url: '/api/me',
        data: { cookie: 'session=ann; theme=dark', url: `${origin}/api/me` },
      },
    ])
  })

  it('sends them to no other origin: a URL with a scheme, another port, or a `baseURL` elsewhere', async () => {
    const { fetch, asked } = server()
    visitor = new Headers({ cookie: 'session=ann' })
    const api = requestClient({ origin, fetch })()
    await api('https://other.test/api/me')
    await api('http://site.test:3001/api/me')
    await api('https://site.test:3000/api/me')
    await requestClient({ origin, fetch, baseURL: 'https://api.test' })()('/api/me')
    expect(asked.map((one) => one.request.headers.get('cookie'))).toEqual([null, null, null, null])
    expect(asked[3]!.request.url).toBe('https://api.test/api/me')
  })

  it('leaves a cookie that the call has set, and sends none for a visitor without one', async () => {
    const { fetch, asked } = server()
    await requestClient({ origin, fetch })()('/api/me')
    visitor = new Headers({ cookie: 'session=ann' })
    await requestClient({ origin, fetch })()('/api/me', { headers: { cookie: 'session=service' } })
    expect(asked.map((one) => one.request.headers.get('cookie'))).toEqual([null, 'session=service'])
  })

  it('gives each request a client that knows nothing of another, also with a store in its options', async () => {
    const { fetch, asked } = server()
    const serverApi = requestClient({ origin, fetch, cache: { store: memoryStore(), staleTime: 60_000 } })
    visitor = new Headers({ cookie: 'session=ann' })
    const first = serverApi()
    expect(await first('/api/me')).toMatchObject({ cookie: 'session=ann' })
    visitor = new Headers({ cookie: 'session=bob' })
    const second = serverApi()
    expect(second).not.toBe(first)
    expect(second.known('/api/me')).toBeUndefined()
    expect(await second('/api/me')).toMatchObject({ cookie: 'session=bob' })
    expect(asked).toHaveLength(2)
    expect(second.dehydrate().answers).toHaveLength(1)
  })

  it('tells Next.js to keep nothing and to share no answer, unless the call names a `cache` of fetch', async () => {
    const { fetch, asked } = server()
    const api = requestClient({ origin, fetch })()
    await api('/api/me')
    expect(asked[0]!.init?.cache).toBe('no-store')
    expect(asked[0]!.init?.signal).toBeInstanceOf(AbortSignal)
    await api('/api/me', { timeout: 5000 })
    expect(asked[1]!.init?.signal).toBeInstanceOf(AbortSignal)
    await api('/api/other', { cache: 'force-cache' })
    expect(asked[2]!.init?.cache).toBeUndefined()
    expect(asked[2]!.request.cache).toBe('force-cache')
    await api('/api/more', { next: { revalidate: 60 } } as never)
    expect(asked[3]!.init).toMatchObject({ next: { revalidate: 60 } })
    expect(asked[3]!.init?.cache).toBeUndefined()
  })

  it('stays without a cache when the options say so', async () => {
    const { fetch, asked } = server()
    const off = requestClient({ origin, fetch, cache: false })()
    await off('/api/me')
    expect(off.dehydrate().answers).toEqual([])
    const none = requestClient({ origin, fetch, cache: 'no-store' })()
    await none('/api/me')
    expect(asked[1]!.request.cache).toBe('no-store')
    expect(none.dehydrate().answers).toEqual([])
  })

  it('needs the origin of the site, when a client is asked for', () => {
    const { fetch } = server()
    const missing = requestClient({ origin: undefined as never, fetch })
    expect(() => missing()).toThrow(/needs `origin`/)
    expect(() => requestClient({ origin: '/relative', fetch })()).toThrow(TypeError)
    expect(() => requestClient({ origin: 'file:///etc', fetch })()).toThrow(TypeError)
    expect(() => requestClient({ origin: new URL('https://site.test/some/page'), fetch })()).not.toThrow()
  })
})

describe('requestClient, over the network', () => {
  const servers: Server[] = []
  const listen = (handler: Parameters<typeof createServer>[1]) =>
    new Promise<string>((resolve) => {
      const one = createServer(handler!)
      servers.push(one)
      one.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(one.address() as AddressInfo).port}`))
    })

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((one) => new Promise((done) => one.close(done))))
  })

  it('a redirect of the site to another origin does not take the cookies there', async () => {
    const got: (string | undefined)[] = []
    const other = await listen((request, response) => {
      got.push(request.headers.cookie)
      response.setHeader('content-type', 'application/json').end('{"at":"other"}')
    })
    const site = await listen((request, response) => {
      got.push(request.headers.cookie)
      response.writeHead(302, { location: `${other}/taken` }).end()
    })
    visitor = new Headers({ cookie: 'session=ann' })
    expect(await requestClient({ origin: site })()('/api/away')).toEqual({ at: 'other' })
    expect(got).toEqual(['session=ann', undefined])
  })
})
