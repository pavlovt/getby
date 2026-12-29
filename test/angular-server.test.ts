// What `torioki/angular` does where a server renders: a file of its own, as the platform of a server
// has to be there before that of a browser.
// First: the libraries of Angular are compiled when they are loaded.
import '@angular/compiler'
import { Component, type EnvironmentProviders, Input, input, REQUEST } from '@angular/core'
import { bootstrapApplication } from '@angular/platform-browser'
import { provideServerRendering, renderApplication } from '@angular/platform-server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { injectClient, provideTorioki, type Query, query, type ToriokiServerOptions } from '../src/angular.js'
import { type Client, createClient } from '../src/index.js'
import type { Fetch } from '../src/network.js'
import { application, component, mount, page } from './support/angular.js'

/** A browser, for the client and the queries: the tests run in Node. Angular asks its page too. */
function browser() {
  vi.stubGlobal('window', {})
  vi.stubGlobal('document', Object.assign(page(), { visibilityState: 'visible' }))
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('torioki/angular on a server', () => {
  afterEach(() => vi.unstubAllGlobals())

  /** A client as a module exports it, and an API that answers with the cookie it was sent. */
  function shared(baseURL = '/api') {
    const requests: Request[] = []
    const answer: Fetch = async (request) => {
      requests.push(request)
      await tick()
      const url = new URL(request.url)
      return Response.json({ cookie: request.headers.get('cookie'), path: url.pathname + url.search })
    }
    return { api: createClient({ baseURL }), answer, requests }
  }

  interface Me {
    cookie: string | null
    path: string
  }

  const HOST = '<x-root></x-root>'

  const root = (api: Client) =>
    component(
      () => ({ me: query<Me>(api, () => '/me') }),
      '<p>{{ me.current?.cookie ?? (me.error ? "failed" : "nobody") }}</p>',
      { selector: 'x-root' },
    )

  function render(
    type: ReturnType<typeof root>,
    api: Client | undefined,
    server: ToriokiServerOptions = {},
    cookie = 'ann',
    more: EnvironmentProviders[] = [],
  ) {
    const request = new Request('http://site.test/page', { headers: { cookie } })
    return renderApplication(
      (context) =>
        bootstrapApplication(
          type,
          {
            providers: [
              provideServerRendering(),
              ...(api ? [provideTorioki({ client: api, server })] : []),
              ...more,
              { provide: REQUEST, useValue: request },
            ],
          },
          context,
        ),
      {
        document: `<!doctype html><html><head></head><body>${HOST}</body></html>`,
        url: request.url,
        allowedHosts: ['site.test'],
      },
    )
  }

  const stateOf = (html: string) =>
    JSON.parse(/<script id="ng-state" type="application\/json">(.*?)<\/script>/s.exec(html)![1]!) as Record<
      string,
      unknown
    >

  it('waits for the answer, with a client of its own for each of two visitors at once', async () => {
    const { api, answer, requests } = shared()
    const Page = root(api)
    const [ann, bob] = await Promise.all([
      render(Page, api, { fetch: answer }, 'ann'),
      render(Page, api, { fetch: answer }, 'bob'),
    ])
    expect(ann).toContain('<p>ann</p>')
    expect(bob).toContain('<p>bob</p>')
    expect(requests.map((request) => request.url)).toEqual([
      'http://site.test/api/me',
      'http://site.test/api/me',
    ])
    expect(JSON.stringify(stateOf(ann))).toContain('ann')
    expect(JSON.stringify(stateOf(ann))).not.toContain('bob')
    expect(JSON.stringify(stateOf(bob))).not.toContain('ann')
    // The client that the module exports has none of it.
    expect(api.known('/me')).toBeUndefined()
  })

  it('hands the answers to the browser, which asks for nothing while it takes the page over', async () => {
    const server = shared()
    const html = await render(root(server.api), server.api, { fetch: server.answer })

    browser()
    vi.stubGlobal('location', new URL('http://site.test/'))
    const asked: Request[] = []
    const api = createClient({
      baseURL: '/api',
      fetch: async (request) => {
        asked.push(request)
        return Response.json({})
      },
    })
    const own = await application([provideTorioki({ client: api })], page(html))
    let me!: Query<Me>
    const view = mount(
      own,
      component(() => {
        me = query<Me>(api, () => '/me')
        return { me }
      }, '{{ me.current?.cookie }}'),
    )
    expect(view.text()).toBe('ann')
    expect(me.loading).toBe(false)
    await tick()
    expect(asked).toHaveLength(0)
    view.destroy()
    own.destroy()
  })

  it('takes what the config of the server gives again for a client, and hands over each client on its own', async () => {
    const first = shared('/api')
    const second = shared('/other')
    const Page = component(
      () => ({
        one: query<Me>(first.api, () => '/me'),
        two: query<Me>(second.api, () => '/me'),
      }),
      '<p>{{ one.current?.path }} {{ two.current?.path }}</p>',
      { selector: 'x-root' },
    )
    // As `mergeApplicationConfig` puts them: those of the app, then those of the server.
    const html = await render(Page, first.api, {}, 'ann', [
      provideTorioki({ client: second.api, server: { fetch: second.answer } }),
      provideTorioki({ client: first.api, server: { fetch: first.answer } }),
    ])
    expect(html).toContain('<p>/api/me /other/me</p>')
    // At one level the clients are numbered as they are first given, as in a browser.
    const state = stateOf(html)
    expect(JSON.stringify(state['torioki:0'])).toContain('/api/me')
    expect(JSON.stringify(state['torioki:1'])).toContain('/other/me')
  })

  it('sends the cookie to the origin of the site only, and never over one that the call set', async () => {
    const { api, answer, requests } = shared()
    const others: Request[] = []
    vi.stubGlobal('fetch', async (request: Request) => {
      others.push(request)
      return Response.json({ cookie: request.headers.get('cookie') })
    })
    const Page = component(
      () => ({
        own: query<Me>(api, () => '/me'),
        set: query<Me>(api, () => ({ url: '/set', headers: { cookie: 'mine' } })),
        away: query<Me>(api, () => 'https://other.test/x'),
      }),
      '{{ own.current?.cookie }} {{ set.current?.cookie }} {{ away.current?.cookie ?? "none" }}',
      { selector: 'x-root' },
    )
    const html = await render(Page, api, { origin: 'http://inside.test:4000', fetch: answer })
    expect(html).toContain('>ann mine none<')
    expect(requests.map((request) => request.url).sort()).toEqual([
      'http://inside.test:4000/api/me',
      'http://inside.test:4000/api/set',
    ])
    expect(others.map((request) => request.url)).toEqual(['https://other.test/x'])
  })

  it('keeps the own `fetch` of the client for other origins, without the cookie', async () => {
    const outside = shared('https://other.test')
    const api = createClient({ baseURL: 'https://other.test', fetch: outside.answer })
    const html = await render(root(api), api, { fetch: shared().answer })
    expect(html).toContain('<p>nobody</p>')
    expect(outside.requests.map((request) => request.url)).toEqual(['https://other.test/me'])
  })

  it('adds no cookie to a call that wants no credentials', async () => {
    const { answer, requests } = shared()
    const api = createClient({ baseURL: '/api', credentials: 'omit' })
    expect(await render(root(api), api, { fetch: answer })).toContain('<p>nobody</p>')
    expect(requests[0]!.headers.get('cookie')).toBeNull()
  })

  it('calls the network with no `fetch` of its own, at the origin of the request', async () => {
    const { api } = shared()
    const asked: Request[] = []
    vi.stubGlobal('fetch', async (request: Request) => {
      asked.push(request)
      return Response.json({ cookie: request.headers.get('cookie') })
    })
    expect(await render(root(api), api)).toContain('<p>ann</p>')
    expect(asked[0]!.url).toBe('http://site.test/api/me')
  })

  it('refuses an `origin` that is not an address', async () => {
    const { api } = shared()
    await expect(render(root(api), api, { origin: 'localhost:4000' })).rejects.toThrow(/server\.origin/)
  })

  it('waits for a source that reads another answer', async () => {
    const { api, answer } = shared()
    const Page = component(
      () => {
        const me = query<Me>(api, () => '/me')
        return { mine: query<Me>(api, () => me.current && `/of/${me.current.cookie}`) }
      },
      '<p>{{ mine.current?.path }}</p>',
      { selector: 'x-root' },
    )
    expect(await render(Page, api, { fetch: answer })).toContain('<p>/api/of/ann</p>')
  })

  it('waits for a source that reads a required input, which is set after the component is made', async () => {
    const { api, answer } = shared()
    class Todo {
      readonly id = input.required<string>()
      readonly todo = query<Me>(api, () => `/todos/${this.id()}`)
    }
    // What the compiler of Angular writes for a signal input: there is none here.
    Input({ isSignal: true, required: true } as Input)(Todo.prototype, 'id')
    Component({ selector: 'x-todo', template: '<p>{{ todo.current?.path }}</p>' })(Todo)
    const Page = component(() => {}, `<x-todo [id]="'7'" />`, { selector: 'x-root', imports: [Todo] })
    expect(await render(Page, api, { fetch: answer })).toContain('<p>/api/todos/7</p>')
  })

  it('does not wait for ever for a source that throws', async () => {
    const { api, answer } = shared()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const Page = component(
      () => {
        query(api, () => {
          throw new Error('no')
        })
      },
      '<p>done</p>',
      { selector: 'x-root' },
    )
    expect(await render(Page, api, { fetch: answer })).toContain('<p>done</p>')
    vi.restoreAllMocks()
  })

  it('renders nothing of a client that every visitor shares, and asks nothing', async () => {
    const { api, requests } = shared()
    expect(await render(root(api), undefined)).toContain('<p>nobody</p>')
    await tick()
    expect(requests).toHaveLength(0)
  })

  it('gives `injectClient()` the client of the request', async () => {
    const { api, answer } = shared()
    let got: Client | undefined
    let same: Client | undefined
    const Page = component(
      () => {
        got = injectClient()
        same = injectClient(api)
      },
      '',
      { selector: 'x-root' },
    )
    await render(Page, api, { fetch: answer })
    expect(got).not.toBe(api)
    expect(same).toBe(got)
  })
})
