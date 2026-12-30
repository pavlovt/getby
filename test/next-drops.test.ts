import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type Client, type ClientOptions, createClient, memoryStore } from '../src/index.js'
import { requestClient } from '../src/next.js'
import { takeActionDrops, useActionDrops } from '../src/next-client.js'
import { render } from './support/react.js'

// One request of Next.js, as `headers()` and `cookies()` see it: the same objects for the whole of it.
interface Visit {
  headers: Headers
  jar: Map<string, string>
  /** A page that is rendered may set no cookie. */
  rendering?: boolean
  /** A page that is made ahead has no request, and Next.js refuses its cookies. */
  ahead?: boolean
  /** What the cookies wait for. */
  held?: Promise<void>
}
let visit: Visit
vi.mock('next/headers.js', () => ({
  headers: async () => visit.headers,
  cookies: async () => {
    const { jar, rendering, ahead, held } = visit
    await held
    if (ahead) throw new Error('no request')
    return {
      set(name: string, value: string, options: object) {
        if (rendering) throw new Error('Cookies can only be modified in a Server Action or Route Handler.')
        expect(options).toEqual({ path: '/', maxAge: 60, sameSite: 'strict' })
        jar.set(name, value)
      },
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    }
  },
}))
const visitOf = (name: string): Visit => ({ headers: new Headers({ cookie: `s=${name}` }), jar: new Map() })

const origin = 'http://site.internal:3000'
const server = (options: ClientOptions = {}, actionDrops = true) =>
  requestClient({ origin, actionDrops, fetch: async () => Response.json({}), ...options })

/** The page of the visitor, with the cookies that came with the answer of an action. */
const receive = (...visits: Visit[]) =>
  vi.stubGlobal('document', {
    cookie: [
      'theme=dark',
      ...visits.flatMap(({ jar }) => [...jar].map(([n, v]) => `${n}=${encodeURIComponent(v)}`)),
    ].join('; '),
  })

function browser(options: ClientOptions = {}) {
  const api = createClient({
    baseURL: 'https://shop.test',
    fetch: async () => Response.json({}),
    ...options,
    cache: { shared: false, staleTime: 60_000, ...(options.cache as object) },
  })
  const known = async (...paths: string[]) => {
    const kept: string[] = []
    for (const path of paths) if (await api.peek(path)) kept.push(path)
    return kept
  }
  return { api, known }
}
const fill = (api: Client, ...paths: string[]) => Promise.all(paths.map((path) => api(path)))

beforeEach(() => {
  visit = visitOf('ann')
})
afterEach(() => vi.unstubAllGlobals())

describe('what the writes of a server action dropped', () => {
  it('is dropped in the browser, once, and nothing else is', async () => {
    const serverApi = server()
    // Each call in an action gives another client, as React keeps nothing there.
    await serverApi().put('/api/todos/7', {})
    await serverApi().post(
      '/api/people',
      {},
      { invalidates: [{ exact: '/api/people' }, { tags: ['staff'] }] },
    )
    expect([...visit.jar.values()]).toEqual(['["/api/todos/7","=/api/todos","=/api/people","#staff"]'])

    const { api, known } = browser({ cache: { namespace: 'shop' } })
    const paths = ['/api/todos/7', '/api/todos/8', '/api/todos', '/api/people', '/api/people/1', '/api/rooms']
    await fill(api, ...paths)
    await api('/api/report', { cache: { tags: ['staff'] } })
    receive(visit)
    await takeActionDrops(api)
    expect(await known(...paths, '/api/report')).toEqual(['/api/todos/8', '/api/people/1', '/api/rooms'])

    await fill(api, '/api/todos')
    await takeActionDrops(api)
    expect(await known('/api/todos')).toEqual(['/api/todos'])
    // A client of another provider hears of it for itself.
    const other = browser()
    await fill(other.api, '/api/todos')
    await takeActionDrops(other.api)
    expect(await other.known('/api/todos')).toEqual([])
  })

  it('is of one request: two that run at once name only their own', async () => {
    const serverApi = server()
    const ann = visitOf('ann')
    const bob = visitOf('bob')
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    visit = ann
    const first = serverApi().put('/api/ann', {}, { onResponse: () => held })
    const late = serverApi()
    visit = bob
    const second = serverApi().put('/api/bob', {})
    await second
    release()
    await first
    await late.put('/api/ann/2', {})
    expect([...ann.jar.values()]).toEqual(['["/api/ann","=/api","/api/ann/2","=/api/ann"]'])
    expect([...bob.jar.values()]).toEqual(['["/api/bob","=/api"]'])
    expect([...ann.jar.keys()]).not.toEqual([...bob.jar.keys()])
  })

  it('says everything for a drop of everything, and for more than a cookie holds', async () => {
    const { api, known } = browser()
    for (const act of [
      () => server()().invalidate(),
      () =>
        server()().put(
          '/api/x',
          {},
          { invalidates: Array.from({ length: 200 }, (_, n) => `/api/long/${n}`) },
        ),
    ]) {
      visit = visitOf('ann')
      await fill(api, '/api/rooms')
      await act()
      expect([...visit.jar.values()]).toEqual(['*'])
      receive(visit)
      await takeActionDrops(api)
      expect(await known('/api/rooms')).toEqual([])
    }
  })

  it('names less when the browser still has those of many actions, so that its requests are not refused', async () => {
    const { api, known } = browser()
    await fill(api, '/api/rooms')
    visit.jar.set('theme', 'x'.repeat(5000))
    // A minute of one visitor: each action is a request of its own, with the cookies of those before.
    for (let one = 0; one < 100; one++) {
      visit = { headers: new Headers(), jar: visit.jar }
      const invalidates = Array.from({ length: 20 }, (_, n) => `/api/projects/${one}/tasks/${n}`)
      await server()().post('/api/x', {}, { invalidates })
    }
    visit.jar.delete('theme')
    const texts = [...visit.jar.values()]
    expect(texts).toHaveLength(100)
    expect(texts[0]).toContain('/api/projects/0/tasks/19')
    expect(texts.at(-1)).toBe('*')
    const sent = [...visit.jar].map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('; ')
    expect(sent.length).toBeLessThan(10_000)
    receive(visit)
    await takeActionDrops(api)
    expect(await known('/api/rooms')).toEqual([])
  })

  it('has the drops of each client of one action: of another `baseURL`, of another namespace', async () => {
    const site = server()
    const billing = server({ baseURL: 'https://billing.test' })
    const shop = server({ cache: { namespace: 'shop' } })
    await site().put('/api/todos', {})
    await billing().put('/invoices', {})
    await shop().put('/api/people', {})
    await site().put('/api/rooms', {})
    expect([...visit.jar.values()]).toEqual([
      '["/api/todos","=/api","/invoices","=/","/api/people","/api/rooms"]',
    ])
    const { api, known } = browser()
    await fill(api, '/api/todos', '/api/people', '/api/plans')
    receive(visit)
    await takeActionDrops(api)
    expect(await known('/api/todos', '/api/people', '/api/plans')).toEqual(['/api/plans'])
  })

  it('stays a drop of everything, whatever another client of the action drops after it', async () => {
    await server()().invalidate()
    await server({ baseURL: 'https://billing.test' })().put('/invoices', {})
    await server({ cache: { namespace: 'shop' } })().put('/api/people', {})
    expect([...visit.jar.values()]).toEqual(['*'])
  })

  it('names no address of the server: neither its own origin nor another one', async () => {
    const api = server({ baseURL: '/api' })()
    await api.post('/todos', {})
    await api.post('http://billing.internal/secret', {})
    await api.post(`${origin}0/other`, {})
    expect([...visit.jar.values()]).toEqual(['["/api/todos","=/api"]'])

    const page = browser({ baseURL: 'https://shop.test/api' })
    await fill(page.api, '/todos')
    receive(visit)
    await takeActionDrops(page.api)
    expect(await page.known('/todos')).toEqual([])
  })

  it('sets no cookie without the option, in a page that is rendered, or for a write that failed', async () => {
    await server({}, false)().post('/api/todos', {})
    await server({ fetch: async () => new Response(null, { status: 500 }) })()
      .post('/api/todos', {})
      .catch(() => {})
    expect(visit.jar.size).toBe(0)
    visit.rendering = true
    await expect(server()().post('/api/todos', {})).resolves.toEqual({})
    expect(visit.jar.size).toBe(0)
  })

  it('is taken when `pending` ends, and when the form goes while it is pending', async () => {
    await server()().post('/api/todos', {})
    receive(visit)
    const { api, known } = browser()
    const Form = ({ pending }: { pending: boolean }) => {
      useActionDrops(api, pending)
      return null
    }
    const at = (pending: boolean) => createElement(Form, { pending })
    const ends: ((view: ReturnType<typeof render>) => void)[] = [
      (view) => view.update(at(false)),
      (view) => view.unmount(),
    ]
    for (const end of ends) {
      visit = visitOf('ann')
      await server()().post('/api/todos', {})
      await fill(api, '/api/todos')
      const view = render(at(false))
      receive(visit)
      view.update(at(true))
      await Promise.resolve()
      expect(await known('/api/todos')).toEqual(['/api/todos'])
      end(view)
      await vi.waitFor(async () => expect(await known('/api/todos')).toEqual([]))
    }
  })

  it('has a drop by hand of a client made with `create()`, and does without a request', async () => {
    await server()()
      .create({ headers: { 'x-a': '1' } })
      .invalidate('/api/todos')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect([...visit.jar.values()]).toEqual(['["/api/todos"]'])
    visit = { ...visitOf('ann'), ahead: true }
    await expect(server()().post('/api/todos', {})).resolves.toEqual({})
    await server()().invalidate()
    expect(visit.jar.size).toBe(0)
  })

  it('has the cookie when a drop by hand has ended, of every client that comes from that of the request', async () => {
    const clients = [
      () => server()(),
      () => server({ cache: false })(),
      () => server()().create({ headers: { 'x-a': '1' } }),
      () => server()().create({}).create({}),
    ]
    for (const client of clients) {
      const held = new Promise<void>((resolve) => setTimeout(resolve, 5))
      visit = { ...visitOf('ann'), held }
      await client().invalidate('/api/todos')
      expect([...visit.jar.values()]).toEqual(['["/api/todos"]'])
    }
  })

  it('says a drop that fails, and goes on', async () => {
    const store = { ...memoryStore(), deleteTags: () => Promise.reject(new Error('the store is down')) }
    const { api } = browser({ cache: { store } })
    await server()().post('/api/todos', {})
    receive(visit)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(takeActionDrops(api)).resolves.toBeUndefined()
    expect(error).toHaveBeenCalledTimes(1)
    error.mockRestore()
  })

  it('takes nothing that is not one, drops nothing on a server, and never rejects', async () => {
    const { api, known } = browser()
    await fill(api, '/api/todos')
    await takeActionDrops(api)
    const bad = ['{', '{"a":1}', '[1]', '"x"', '[]', '["//evil.test/x"]']
    vi.stubGlobal('document', {
      cookie: [
        ...bad.map((text, n) => `torioki-drops-${n}=${encodeURIComponent(text)}`),
        'torioki-drops-x=%',
      ].join('; '),
    })
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await takeActionDrops(api)
    expect(error).toHaveBeenCalledTimes(1)
    error.mockRestore()
    expect(await known('/api/todos')).toEqual(['/api/todos'])
  })
})
