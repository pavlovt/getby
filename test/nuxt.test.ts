import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSSRApp, effectScope, h, watchEffect } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { type Client, createClient } from '../src/index.js'
import type { Fetch } from '../src/network.js'
import { type GetbyApp, getbyPlugin, type PluginOptions } from '../src/nuxt-runtime.js'
import { query } from '../src/vue.js'

/** The request that the composables of Nuxt read, while the plugin is set up. */
const current = vi.hoisted(() => ({
  url: new URL('http://site.test/'),
  cookie: undefined as string | undefined,
  event: undefined as unknown,
  status: undefined as number | undefined,
}))

/** What the module did, as the kit of Nuxt was told. */
const kit = vi.hoisted(() => ({
  templates: [] as { filename: string; getContents(): string }[],
  imports: [] as { name: string; from: string }[],
}))

vi.mock('nuxt/app', () => ({
  defineNuxtPlugin: (plugin: unknown) => plugin,
  useRequestURL: () => current.url,
  useRequestHeaders: () => ({ cookie: current.cookie }),
  useRequestEvent: () => current.event,
  setResponseStatus: (_event: unknown, code: number) => {
    current.status = code
  },
}))

vi.mock('nuxt/kit', () => ({
  defineNuxtModule: (module: unknown) => module,
  resolvePath: async (path: string) => path.replace('~', '/app'),
  addPluginTemplate: (template: (typeof kit.templates)[number]) => kit.templates.push(template),
  addImports: (imports: typeof kit.imports) => kit.imports.push(...imports),
}))

interface Me {
  cookie: string | null
  path: string
}

/** A `fetch` that answers with the path and the cookie it was sent, and keeps what was asked. */
function answering() {
  const requests: Request[] = []
  const fetch: Fetch = async (request) => {
    requests.push(request)
    return Response.json({ cookie: request.headers.get('cookie'), path: new URL(request.url).pathname })
  }
  return { fetch, requests }
}

const page = (api: Client, url = '/me') => ({
  setup() {
    const me = query<Me>(api, () => url)
    return () => h('p', me.current?.cookie ?? 'nobody')
  },
})

/** The address of the request, as its `Host` says it: a visitor can send any. */
let host = 'http://site.test/'

/** Renders a page as the server of Nuxt does: the plugin, the render, and the hook after it. */
async function serve(
  given: GetbyApp,
  cookie: string,
  event?: unknown,
  url?: string,
  ssrContext?: object,
  options?: PluginOptions,
) {
  current.url = new URL(host)
  current.cookie = cookie
  current.event = event
  const app = createSSRApp(page(given.default as Client, url))
  const hooks: Record<string, () => void> = {}
  const payload: { getby?: unknown } = {}
  const plugin = getbyPlugin(given, options) as unknown as { setup(nuxtApp: unknown): void }
  plugin.setup({
    vueApp: app,
    payload,
    hook: (name: string, run: () => void) => (hooks[name] = run),
    ...(ssrContext && { ssrContext }),
  })
  const html = await renderToString(app)
  hooks['app:rendered']?.()
  return { html, payload }
}

afterEach(() => {
  vi.unstubAllGlobals()
  host = 'http://site.test/'
})

describe('getby.js/nuxt on a server', () => {
  it('gives each of two visitors at once a client of its own, through `event.fetch`', async () => {
    const api = createClient({ baseURL: '/api' })
    const asked: { path: string; init: RequestInit }[] = []
    const event = {
      fetch: async (path: string, init: RequestInit) => {
        asked.push({ path, init })
        return Response.json({ cookie: (init.headers as Record<string, string>).cookie, path })
      },
    }
    const given = { default: api }
    const [ann, bob] = await Promise.all([serve(given, 'ann', event), serve(given, 'bob', event)])
    expect(ann.html).toBe('<p>ann</p>')
    expect(bob.html).toBe('<p>bob</p>')
    expect(asked.map((one) => one.path)).toEqual(['/api/me', '/api/me'])
    expect(JSON.stringify(ann.payload)).toContain('ann')
    expect(JSON.stringify(ann.payload)).not.toContain('bob')
    expect(JSON.stringify(bob.payload)).not.toContain('ann')
  })

  it('takes the `fetch` of the app for an API in the same process, with the cookie', async () => {
    const own = answering()
    const { html } = await serve(
      { default: createClient({ baseURL: '/api' }), serverFetch: own.fetch },
      'ann',
    )
    expect(html).toBe('<p>ann</p>')
    expect(own.requests[0]!.url).toBe('http://site.test/api/me')
  })

  describe('a session that is renewed while the page is rendered', () => {
    /** The event of a request, with an API in the process that renews every session, and a cookie of its own on the page. */
    const visit = (options: { redirected?: string } = {}) => {
      const headers = new Map<string, string | string[] | number>([['set-cookie', 'theme=dark']])
      const res = {
        headersSent: false,
        getHeader: (name: string) => headers.get(name),
        setHeader: (name: string, value: string | string[]) => void headers.set(name, value),
      }
      const renew = async (cookie: string | null) => {
        await new Promise((resolve) => setTimeout(resolve, cookie === 'ann' ? 5 : 0))
        const answer = Response.json({ cookie, path: '/api/me' })
        answer.headers.append('set-cookie', `s=${cookie}2; Path=/; Expires=Wed, 30 Dec 2026 10:00:00 GMT`)
        answer.headers.append('set-cookie', `seen=${cookie}`)
        if (options.redirected) {
          Object.defineProperties(answer, { redirected: { value: true }, url: { value: options.redirected } })
        }
        return answer
      }
      const event = {
        node: { res },
        fetch: (_: string, init: RequestInit) => renew(new Headers(init.headers).get('cookie')),
      }
      const serverFetch: Fetch = (request) => renew(request.headers.get('cookie'))
      return { event, headers, res, serverFetch }
    }
    const of = (name: string) => [
      'theme=dark',
      `s=${name}2; Path=/; Expires=Wed, 30 Dec 2026 10:00:00 GMT`,
      `seen=${name}`,
    ]

    it('reaches the visitor with the page, and nobody else, and no cache keeps the page', async () => {
      const given = { default: createClient({ baseURL: '/api' }) }
      const ann = visit()
      const bob = visit()
      await Promise.all([serve(given, 'ann', ann.event), serve(given, 'bob', bob.event)])
      expect(ann.headers.get('set-cookie')).toEqual(of('ann'))
      expect(bob.headers.get('set-cookie')).toEqual(of('bob'))
      expect(ann.headers.get('cache-control')).toBe('private, no-store')

      const other = visit()
      await serve({ ...given, serverFetch: other.serverFetch }, 'ann', other.event)
      expect(other.headers.get('set-cookie')).toEqual(of('ann'))
    })

    it('is left where the call was not the visitor\u2019s own, the page is sent, or it is turned off', async () => {
      const plain = createClient({ baseURL: '/api' })
      const cases: [
        GetbyApp['default'],
        string,
        PluginOptions?,
        ((one: ReturnType<typeof visit>) => void)?,
      ][] = [
        [createClient({ baseURL: '/api', headers: { cookie: 'service' } }), 'ann'],
        // The visitor's cookie goes along, but the session may be of the account that the other one names.
        ...['authorization', 'x-api-key', 'apikey', 'x-token', 'x-user-token', 'x-session-id'].map(
          (name): [GetbyApp['default'], string] => [
            createClient({ baseURL: '/api', headers: { [name]: 'service' } }),
            'ann',
          ],
        ),
        [createClient({ baseURL: '/api', credentials: 'omit' }), 'ann'],
        [plain, ''],
        [plain, 'ann', { cookies: false }],
        [plain, 'ann', {}, (one) => Object.assign(one.res, { headersSent: true })],
      ]
      for (const [client, cookie, options, change] of cases) {
        const one = visit()
        change?.(one)
        await serve({ default: client }, cookie, one.event, undefined, undefined, options)
        expect(one.headers.get('set-cookie')).toBe('theme=dark')
        expect(one.headers.has('cache-control')).toBe(false)
      }
      const led = visit({ redirected: 'https://elsewhere.test/x' })
      await serve({ default: plain, serverFetch: led.serverFetch }, 'ann', led.event)
      expect(led.headers.get('set-cookie')).toBe('theme=dark')
      const outside = visit()
      const away = createClient({ baseURL: 'https://api.example.com', fetch: outside.serverFetch })
      await serve({ default: away }, 'ann', outside.event)
      expect(outside.headers.get('set-cookie')).toBe('theme=dark')
    })
  })

  it('sends the cookie to no other origin', async () => {
    const outside = answering()
    vi.stubGlobal('fetch', outside.fetch)
    const own = answering()
    const { html } = await serve(
      { default: createClient({ baseURL: 'https://api.example.com' }), serverFetch: own.fetch },
      'ann',
    )
    expect(html).toBe('<p>nobody</p>')
    expect(own.requests).toHaveLength(0)
    expect(outside.requests[0]!.url).toBe('https://api.example.com/me')
    expect(outside.requests[0]!.headers.get('cookie')).toBeNull()
  })

  it('keeps the own `fetch` of the client for other origins, without the cookie', async () => {
    const outside = answering()
    const api = createClient({ baseURL: 'https://api.example.com', fetch: outside.fetch })
    const { html } = await serve({ default: api, serverFetch: answering().fetch }, 'ann')
    expect(html).toBe('<p>nobody</p>')
    expect(outside.requests[0]!.url).toBe('https://api.example.com/me')
    expect(outside.requests[0]!.headers.get('cookie')).toBeNull()
  })

  it('adds no cookie to a call that wants no credentials', async () => {
    const own = answering()
    const api = createClient({ baseURL: '/api', credentials: 'omit' })
    const { html } = await serve({ default: api, serverFetch: own.fetch }, 'ann')
    expect(html).toBe('<p>nobody</p>')
    expect(own.requests[0]!.headers.get('cookie')).toBeNull()

    const asked: RequestInit[] = []
    const event = {
      fetch: async (_path: string, init: RequestInit) => {
        asked.push(init)
        return Response.json({ cookie: null, path: '/api/me' })
      },
    }
    await serve({ default: createClient({ baseURL: '/api', credentials: 'omit' }) }, 'ann', event)
    // Empty, so that `event.fetch` of Nitro does not add the visitor's own.
    expect(asked[0]!.headers).toMatchObject({ cookie: '' })
  })

  it('does not go over the network to the host of the request without `event.fetch`', async () => {
    const network = answering()
    vi.stubGlobal('fetch', network.fetch)
    const { html } = await serve({ default: createClient({ baseURL: '/api' }) }, 'ann')
    expect(html).toBe('<p>nobody</p>')
    expect(network.requests).toHaveLength(0)
  })

  it('keeps a cookie that the call has set', async () => {
    const own = answering()
    const api = createClient({ baseURL: '/api', headers: { cookie: 'service' } })
    const { html } = await serve({ default: api, serverFetch: own.fetch }, 'ann')
    expect(html).toBe('<p>service</p>')
  })

  it('goes by what Nuxt says where the server defines `window` and `document`', async () => {
    vi.stubGlobal('window', {})
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} })
    // As jsdom or domino leave it: the core takes the client of the module for a browser's.
    const api = createClient({ baseURL: '/api' })
    expect(() => api.dehydrate()).not.toThrow()
    const own = answering()
    const given = { default: api, serverFetch: own.fetch }
    const ann = await serve(given, 'ann', undefined, undefined, {})
    const bob = await serve(given, 'bob', undefined, undefined, {})
    expect(ann.html).toBe('<p>ann</p>')
    expect(bob.html).toBe('<p>bob</p>')
    expect(JSON.stringify(bob.payload)).not.toContain('ann')
    expect(api.known('/me')).toBeUndefined()
  })

  it('renders a failure that is handed over, and hands over its status alone', async () => {
    const given = {
      default: createClient({ baseURL: '/api' }),
      serverFetch: (async () => Response.json({ message: 'no' }, { status: 404 })) as Fetch,
    }
    current.url = new URL('http://site.test/')
    current.cookie = 'ann'
    const app = createSSRApp({
      setup() {
        const me = query<Me>(given.default, () => '/me')
        return () => h('p', me.loading ? 'Loading' : me.error ? 'Not found' : 'There')
      },
    })
    const hooks: Record<string, () => void> = {}
    const payload: { getby?: { answers: unknown[]; failures?: unknown[] } } = {}
    current.event = {}
    current.status = undefined
    const plugin = getbyPlugin(given, { status: true }) as unknown as { setup(nuxtApp: unknown): void }
    plugin.setup({ vueApp: app, payload, hook: (name: string, run: () => void) => (hooks[name] = run) })
    expect(await renderToString(app)).toBe('<p>Not found</p>')
    hooks['app:rendered']?.()
    // With `status` of the module, the answer of the page has it.
    expect(current.status).toBe(404)
    expect(payload.getby?.answers).toEqual([])
    expect(payload.getby?.failures).toEqual([
      { name: expect.any(String), url: '/api/me', status: 404, at: expect.any(Number) },
    ])
  })
})

describe('an origin that is named, and a `Host` that is forged', () => {
  const forged = 'http://attacker.test/'

  it.each([
    ['`serverOrigin` of the file of the client', { serverOrigin: 'http://api.internal:4000/' }, undefined],
    ['`origin` of the module', {}, { origin: 'http://api.internal:4000' }],
  ])('%s is where `serverFetch` is asked, whatever the `Host` says', async (_, exported, options) => {
    host = forged
    const own = answering()
    const given = { default: createClient({ baseURL: '/api' }), serverFetch: own.fetch, ...exported }
    const { html } = await serve(given, 'ann', undefined, undefined, undefined, options)
    expect(html).toBe('<p>ann</p>')
    expect(own.requests.map((request) => request.url)).toEqual(['http://api.internal:4000/api/me'])
  })

  it('what the file exports stands over the option of the module', async () => {
    host = forged
    const own = answering()
    const given = {
      default: createClient({ baseURL: '/api' }),
      serverFetch: own.fetch,
      serverOrigin: 'http://a.test',
    }
    await serve(given, 'ann', undefined, undefined, undefined, { origin: 'http://b.test' })
    expect(own.requests[0]!.url).toBe('http://a.test/api/me')
  })

  it('the host of the request is another origin then, and gets no cookie', async () => {
    host = forged
    const outside = answering()
    vi.stubGlobal('fetch', outside.fetch)
    const own = answering()
    const given = {
      default: createClient({ baseURL: '/api' }),
      serverFetch: own.fetch,
      serverOrigin: 'http://a.test',
    }
    const { html } = await serve(given, 'ann', undefined, 'http://attacker.test/me')
    expect(html).toBe('<p>nobody</p>')
    expect(own.requests).toHaveLength(0)
    expect(outside.requests[0]!.headers.get('cookie')).toBeNull()
  })

  it('without `serverFetch` it is asked over the network, with the cookie, and not the app itself', async () => {
    host = forged
    const network = answering()
    vi.stubGlobal('fetch', network.fetch)
    const event = { fetch: vi.fn() }
    const given = { default: createClient({ baseURL: '/api' }), serverOrigin: 'http://a.test' }
    const { html } = await serve(given, 'ann', event)
    expect(html).toBe('<p>ann</p>')
    expect(network.requests.map((request) => request.url)).toEqual(['http://a.test/api/me'])
    expect(event.fetch).not.toHaveBeenCalled()
  })

  it('a cookie that the named origin sets reaches the visitor with the page', async () => {
    host = forged
    vi.stubGlobal('fetch', async () =>
      Response.json({ cookie: 'ann', path: '/api/me' }, { headers: { 'set-cookie': 'session=new; Path=/' } }),
    )
    const headers: Record<string, unknown> = {}
    const res = {
      headersSent: false,
      getHeader: (name: string) => headers[name] as string[] | undefined,
      setHeader: (name: string, value: unknown) => (headers[name] = value),
    }
    const given = { default: createClient({ baseURL: '/api' }), serverOrigin: 'http://a.test' }
    await serve(given, 'ann', { node: { res } })
    expect(headers['set-cookie']).toEqual(['session=new; Path=/'])
  })

  it('is handed to a browser at another address, which asks for nothing', async () => {
    const own = answering()
    const given = {
      default: createClient({ baseURL: '/api' }),
      serverFetch: own.fetch,
      serverOrigin: 'http://a.test',
    }
    const served = await serve(given, 'ann')

    vi.stubGlobal('window', {})
    vi.stubGlobal('document', {
      visibilityState: 'visible',
      addEventListener: () => {},
      removeEventListener: () => {},
    })
    vi.stubGlobal('location', new URL('https://www.site.test/'))
    const browser = answering()
    const api = createClient({ baseURL: '/api', fetch: browser.fetch })
    const plugin = getbyPlugin({ default: api }) as unknown as { setup(nuxtApp: unknown): void }
    plugin.setup({ vueApp: createSSRApp({}), payload: served.payload, hook: () => {} })
    const scope = effectScope()
    const me = query<Me>(api, () => '/me')
    scope.run(() => watchEffect(() => me.current))
    expect(me.current).toEqual({ cookie: 'ann', path: '/api/me' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(browser.requests).toHaveLength(0)
    scope.stop()
  })

  it.each(['ftp://a.test', 'a.test', '/api'])('%s is no origin, and says so', async (origin) => {
    const given = { default: createClient({ baseURL: '/api' }), serverOrigin: origin }
    await expect(serve(given, 'ann')).rejects.toThrow(/`serverOrigin`.*http:\/\/localhost:3000/)
  })
})

describe('getby.js/nuxt in the browser', () => {
  it('takes the answers of the payload, and asks for nothing', async () => {
    const own = answering()
    const served = await serve({ default: createClient({ baseURL: '/api' }), serverFetch: own.fetch }, 'ann')

    vi.stubGlobal('window', {})
    vi.stubGlobal('document', {
      visibilityState: 'visible',
      addEventListener: () => {},
      removeEventListener: () => {},
    })
    vi.stubGlobal('location', new URL('http://site.test/'))
    const browser = answering()
    const api = createClient({ baseURL: '/api', fetch: browser.fetch })
    const plugin = getbyPlugin({ default: api }) as unknown as { setup(nuxtApp: unknown): void }
    plugin.setup({ vueApp: createSSRApp({}), payload: served.payload, hook: () => {} })
    const scope = effectScope()
    const me = query<Me>(api, () => '/me')
    scope.run(() => watchEffect(() => me.current))
    expect(me.current).toEqual({ cookie: 'ann', path: '/api/me' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(browser.requests).toHaveLength(0)
    scope.stop()
  })
})

describe('the module of getby.js/nuxt', () => {
  it('adds a plugin for the client of the app, and imports the composables', async () => {
    const { default: module } = (await import('../src/nuxt.js')) as unknown as {
      default: { setup(options: unknown, nuxt: unknown): Promise<void> }
    }
    const nuxt = { options: { build: { transpile: [] as string[] } } }
    await module.setup({ client: '~/getby', status: false }, nuxt)
    expect(nuxt.options.build.transpile).toEqual(['getby.js'])
    expect(kit.templates[0]!.getContents()).toBe(
      'import * as given from "/app/getby"\n' +
        "import { getbyPlugin } from 'getby.js/nuxt/runtime'\n" +
        'export default getbyPlugin(given, {"status":false})\n',
    )
    expect(kit.imports).toEqual([
      { name: 'query', from: 'getby.js/vue' },
      { name: 'action', from: 'getby.js/vue' },
      { name: 'stream', from: 'getby.js/vue' },
      { name: 'useClient', from: 'getby.js/vue' },
    ])
    await module.setup(
      { client: '~/getby', status: false, cookies: true, origin: 'http://a.test' },
      { options: { build: { transpile: [] } } },
    )
    expect(kit.templates[1]!.getContents()).toContain(
      'getbyPlugin(given, { ...{"status":false,"cookies":true}, origin: import.meta.server ? "http://a.test" : undefined })',
    )
  })

  // A-42 and A-44 of the second audit of 2027-01-02: `''` was "none", and the visitor's word was taken.
  it.each(['', 'localhost:3000', 'ftp://a.test', '/api'])(
    'refuses an `origin` of %j when the app is built, not at the first request',
    async (origin) => {
      const { default: module } = (await import('../src/nuxt.js')) as unknown as {
        default: { setup(options: unknown, nuxt: unknown): Promise<void> }
      }
      const before = kit.templates.length
      await expect(
        module.setup({ client: '~/getby', status: false, origin }, { options: { build: { transpile: [] } } }),
      ).rejects.toThrow('`origin` of the module')
      expect(kit.templates).toHaveLength(before)
    },
  )
})
