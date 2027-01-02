// What `getby.js/angular` does where a server renders: a file of its own, as the platform of a server
// has to be there before that of a browser.
// First: the libraries of Angular are compiled when they are loaded.
import '@angular/compiler'
import {
  Component,
  createComponent,
  type EnvironmentProviders,
  Input,
  input,
  makeEnvironmentProviders,
  REQUEST,
  RESPONSE_INIT,
} from '@angular/core'
import { bootstrapApplication } from '@angular/platform-browser'
import { provideServerRendering, renderApplication } from '@angular/platform-server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  type GetbyServerOptions,
  injectClient,
  provideGetby,
  type Query,
  type QuerySource,
  query,
} from '../src/angular.js'
import { type Client, type ClientOptions, createClient } from '../src/index.js'
import type { Fetch } from '../src/network.js'
import { application, component, mount, page } from './support/angular.js'

/** A browser, for the client and the queries: the tests run in Node. Angular asks its page too. */
function browser() {
  vi.stubGlobal('window', {})
  vi.stubGlobal('document', Object.assign(page(), { visibilityState: 'visible' }))
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('getby.js/angular on a server', () => {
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
    server: GetbyServerOptions = {},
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
              ...(api ? [provideGetby({ client: api, server })] : []),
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

  it('puts a session that is renewed on the answer of the page, for that visitor alone', async () => {
    const renew: Fetch = async (request) => {
      const cookie = request.headers.get('cookie')
      await new Promise((resolve) => setTimeout(resolve, cookie === 'ann' ? 5 : 0))
      const answer = Response.json({ cookie, path: '/api/me' })
      answer.headers.append('set-cookie', `s=${cookie}2`)
      answer.headers.append('set-cookie', `seen=${cookie}`)
      return answer
    }
    // As the headers of a route: one object that the answers of all visitors could share.
    const route = new Headers({ 'cache-control': 'public, max-age=60', 'set-cookie': 'theme=dark' })
    const headersOf = async (cookie: string, options: ClientOptions = {}, cookies?: boolean) => {
      const api = createClient({ baseURL: '/api', ...options })
      const init: ResponseInit = { headers: route }
      await render(root(api), undefined, {}, cookie, [
        provideGetby({ client: api, server: { fetch: renew }, cookies }),
        makeEnvironmentProviders([{ provide: RESPONSE_INIT, useValue: init }]),
      ])
      const headers = new Headers(init.headers)
      return [headers.get('cache-control'), ...headers.getSetCookie()]
    }
    const [ann, bob] = await Promise.all([headersOf('ann'), headersOf('bob')])
    expect(ann).toEqual(['private, no-store', 'theme=dark', 's=ann2', 'seen=ann'])
    expect(bob).toEqual(['private, no-store', 'theme=dark', 's=bob2', 'seen=bob'])
    const left = ['public, max-age=60', 'theme=dark']
    expect(await headersOf('ann', { headers: { cookie: 'service' } })).toEqual(left)
    // The visitor's cookie goes along, but the session may be of the account that the other one names.
    for (const name of ['authorization', 'x-api-key', 'apikey', 'x-token', 'x-user-token', 'x-session-id']) {
      expect(await headersOf('ann', { headers: { [name]: 'service' } })).toEqual(left)
    }
    expect(await headersOf('ann', { credentials: 'omit' })).toEqual(left)
    expect(await headersOf('ann', {}, false)).toEqual(left)
    expect(route.getSetCookie()).toEqual(['theme=dark'])
  })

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
    const own = await application([provideGetby({ client: api })], page(html))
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

  it('refuses a function as `baseURL` of `server` (G-3)', () => {
    const api = createClient({ baseURL: '/api' })
    expect(() => provideGetby({ client: api, server: { baseURL: (() => '/x') as never } })).toThrow(
      'getby: `baseURL` is a text or a `URL`, not a function',
    )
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
      provideGetby({ client: second.api, server: { fetch: second.answer } }),
      provideGetby({ client: first.api, server: { fetch: first.answer } }),
    ])
    expect(html).toContain('<p>/api/me /other/me</p>')
    // At one level the clients are numbered as they are first given, as in a browser.
    const state = stateOf(html)
    expect(JSON.stringify(state['getby:0'])).toContain('/api/me')
    expect(JSON.stringify(state['getby:1'])).toContain('/other/me')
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
    // The answer of a call with a header of its own is not handed over, so it is not in the HTML.
    expect(html).toContain('>ann  none<')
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

  describe('what the HTML has', () => {
    interface Named {
      name: string
    }
    const varied: Fetch = async (request) => {
      const { pathname } = new URL(request.url)
      if (pathname === '/api/gone') return Response.json({ message: 'no' }, { status: 404 })
      if (pathname === '/api/broken') return Response.json({ message: 'later' }, { status: 500 })
      if (pathname === '/api/secret') {
        return Response.json({ name: 'secret' }, { headers: { 'cache-control': 'no-store' } })
      }
      return Response.json({ name: pathname.slice(5) })
    }
    const SOURCES = [
      '/kept',
      '/gone',
      '/secret',
      { url: '/token', headers: { authorization: 'Bearer t' } },
      { url: '/scoped', cache: { scope: 'ann' } },
      { url: '/keyed', cache: { key: () => 'k' } },
      { url: '/uncached', cache: false },
      '/broken',
      { url: '/gone', headers: { authorization: 'Bearer t' } },
    ] as const
    const textOf = (one: Query<Named>) =>
      one.loading ? 'loading' : one.error ? 'failed' : (one.current?.name ?? 'none')
    const Varied = (api: Client, selector?: string) =>
      component(
        () => {
          const all = SOURCES.map((source) => query<Named>(api, () => source))
          return { text: () => all.map(textOf).join(' ') }
        },
        '<p>{{ text() }}</p>',
        selector ? { selector } : {},
      )

    it('is only what is handed over: a failure that stays as its status, and no answer that `dehydrate()` leaves out', async () => {
      const { api } = shared()
      const asked: string[] = []
      const html = await render(Varied(api, 'x-root'), api, {
        fetch: (request) => {
          asked.push(new URL(request.url).pathname)
          return varied(request, undefined)
        },
      })
      expect(asked).toHaveLength(SOURCES.length)
      const shown = '<p>kept failed loading loading loading loading loading loading loading</p>'
      expect(html).toContain(shown)
      const answers = stateOf(html)['getby:0'] as { answers: { url: string }[]; failures: unknown[] }
      expect(answers.answers.map((one) => one.url)).toEqual(['/api/kept'])
      // The status, and nothing of the answer: not its body, and not a `500` or a call that says whose it is.
      expect(answers.failures).toEqual([
        { name: expect.any(String), url: '/api/gone', status: 404, at: expect.any(Number) },
      ])

      // The browser shows the same at its first read, before it has asked for anything.
      browser()
      vi.stubGlobal('location', new URL('http://site.test/'))
      const requests: Request[] = []
      const mine = createClient({
        baseURL: '/api',
        fetch: (request) => {
          requests.push(request)
          return new Promise(() => {})
        },
      })
      const own = await application([provideGetby({ client: mine })], page(html))
      const type = Varied(mine)
      const ref = createComponent(type, { environmentInjector: own.injector })
      ref.changeDetectorRef.detectChanges()
      expect(`<p>${(ref.location.nativeElement as Element).textContent}</p>`).toBe(shown)
      expect(requests).toHaveLength(0)
      ref.destroy()
      own.destroy()
    })

    it('with `status`, gives the answer of the page the status of a query that was refused', async () => {
      const Page = (api: Client, sources: readonly QuerySource[]) =>
        component(
          () => {
            const all = sources.map((source) => query<Named>(api, () => source))
            return { text: () => all.map(textOf).join(' ') }
          },
          '<p>{{ text() }}</p>',
          { selector: 'x-root' },
        )
      const statusOf = async (
        sources: readonly QuerySource[],
        status: boolean | undefined,
        fetch = varied,
      ) => {
        const { api } = shared()
        const init: ResponseInit = {}
        await render(Page(api, sources), undefined, {}, 'ann', [
          provideGetby({ client: api, server: { fetch }, status }),
          makeEnvironmentProviders([{ provide: RESPONSE_INIT, useValue: init }]),
        ])
        return init.status
      }
      expect(await statusOf(['/kept'], true)).toBeUndefined()
      expect(await statusOf(['/kept', '/gone'], true)).toBe(404)
      // Not asked for: the answer of the page is left alone.
      expect(await statusOf(['/kept', '/gone'], undefined)).toBeUndefined()
      // Also of a call that is not handed over: the status of the page is the visitor's own.
      expect(await statusOf([{ url: '/gone', headers: { authorization: 'Bearer t' } }], true)).toBe(404)
      // A failure that may pass: the page is not whole. One that stays counts first.
      expect(await statusOf(['/broken'], true)).toBe(503)
      expect(await statusOf(['/broken', '/gone', '/broken'], true)).toBe(404)
      const fails = async () => {
        throw new TypeError('offline')
      }
      expect(await statusOf(['/kept'], true, fails)).toBe(503)
      // The browser may sign in again, and show the page.
      expect(await statusOf(['/kept'], true, async () => new Response(null, { status: 401 }))).toBeUndefined()
    })

    it('with `status` of two clients, keeps a status that stays when the other client fails later', async () => {
      const one = shared().api
      const two = shared().api
      const slow: Fetch = async (request) => {
        await new Promise((resolve) => setTimeout(resolve, 10))
        return varied(request, undefined)
      }
      const Page = component(
        () => {
          const gone = query<Named>(one, () => '/gone')
          const broken = query<Named>(two, () => '/broken')
          return { text: () => `${textOf(gone)} ${textOf(broken)}` }
        },
        '<p>{{ text() }}</p>',
        { selector: 'x-root' },
      )
      const init: ResponseInit = {}
      await render(Page, undefined, {}, 'ann', [
        provideGetby({ client: one, server: { fetch: varied }, status: true }),
        provideGetby({ client: two, server: { fetch: slow }, status: true }),
        makeEnvironmentProviders([{ provide: RESPONSE_INIT, useValue: init }]),
      ])
      expect(init.status).toBe(404)
    })

    it('says `loading` for a query that the server does not wait for, as the browser does', async () => {
      const { api, requests } = shared()
      // No providers: the client of the module serves every visitor.
      const html = await render(Varied(api, 'x-root'), undefined)
      expect(html).toContain('<p>loading loading loading loading loading loading loading loading loading</p>')
      expect(requests).toHaveLength(0)
    })
  })

  describe('where the server defines `window` and `document`', () => {
    it('goes by the platform of Angular: each visitor has a client of its own', async () => {
      // As domino or jsdom leave it: the core takes the client of the module for a browser's.
      browser()
      const { api, answer } = shared()
      expect(() => api.dehydrate()).not.toThrow()
      const Page = root(api)
      const ann = await render(Page, api, { fetch: answer }, 'ann')
      const bob = await render(Page, api, { fetch: answer }, 'bob')
      expect(ann).toContain('<p>ann</p>')
      expect(bob).toContain('<p>bob</p>')
      expect(JSON.stringify(stateOf(bob))).not.toContain('ann')
      expect(api.known('/me')).toBeUndefined()
    })

    it('does not fetch with a client that the providers did not make', async () => {
      browser()
      const { api } = shared()
      const asked: Request[] = []
      vi.stubGlobal('fetch', async (request: Request) => {
        asked.push(request)
        return Response.json({ cookie: 'ann' })
      })
      vi.stubGlobal('location', new URL('http://site.test/'))
      expect(await render(root(api), undefined)).toContain('<p>nobody</p>')
      await tick()
      expect(asked).toHaveLength(0)
    })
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
