import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSSRApp, effectScope, h, watchEffect } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { type Client, createClient } from '../src/index.js'
import type { Fetch } from '../src/network.js'
import { type ToriokiApp, toriokiPlugin } from '../src/nuxt-runtime.js'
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

/** Renders a page as the server of Nuxt does: the plugin, the render, and the hook after it. */
async function serve(given: ToriokiApp, cookie: string, event?: unknown, url?: string, ssrContext?: object) {
  current.url = new URL('http://site.test/')
  current.cookie = cookie
  current.event = event
  const app = createSSRApp(page(given.default as Client, url))
  const hooks: Record<string, () => void> = {}
  const payload: { torioki?: unknown } = {}
  const plugin = toriokiPlugin(given) as unknown as { setup(nuxtApp: unknown): void }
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

afterEach(() => vi.unstubAllGlobals())

describe('torioki/nuxt on a server', () => {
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
    const payload: { torioki?: { answers: unknown[]; failures?: unknown[] } } = {}
    current.event = {}
    current.status = undefined
    const plugin = toriokiPlugin(given, { status: true }) as unknown as { setup(nuxtApp: unknown): void }
    plugin.setup({ vueApp: app, payload, hook: (name: string, run: () => void) => (hooks[name] = run) })
    expect(await renderToString(app)).toBe('<p>Not found</p>')
    hooks['app:rendered']?.()
    // With `status` of the module, the answer of the page has it.
    expect(current.status).toBe(404)
    expect(payload.torioki?.answers).toEqual([])
    expect(payload.torioki?.failures).toEqual([
      { name: expect.any(String), url: '/api/me', status: 404, at: expect.any(Number) },
    ])
  })
})

describe('torioki/nuxt in the browser', () => {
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
    const plugin = toriokiPlugin({ default: api }) as unknown as { setup(nuxtApp: unknown): void }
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

describe('the module of torioki/nuxt', () => {
  it('adds a plugin for the client of the app, and imports the composables', async () => {
    const { default: module } = (await import('../src/nuxt.js')) as unknown as {
      default: { setup(options: unknown, nuxt: unknown): Promise<void> }
    }
    const nuxt = { options: { build: { transpile: [] as string[] } } }
    await module.setup({ client: '~/torioki', status: false }, nuxt)
    expect(nuxt.options.build.transpile).toEqual(['torioki'])
    expect(kit.templates[0]!.getContents()).toBe(
      'import * as given from "/app/torioki"\n' +
        "import { toriokiPlugin } from 'torioki/nuxt/runtime'\n" +
        'export default toriokiPlugin(given, {"status":false})\n',
    )
    expect(kit.imports).toEqual([
      { name: 'query', from: 'torioki/vue' },
      { name: 'action', from: 'torioki/vue' },
      { name: 'stream', from: 'torioki/vue' },
      { name: 'useClient', from: 'torioki/vue' },
    ])
  })
})
