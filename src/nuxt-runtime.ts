/**
 * The plugin that the module of `getby.js/nuxt` adds to the app. It gives the app its client, on the
 * server one for each request, and carries the answers of that one to the browser in the payload.
 */
import {
  defineNuxtPlugin,
  type Plugin,
  setResponseStatus,
  useRequestEvent,
  useRequestHeaders,
  useRequestURL,
} from 'nuxt/app'
import { inBrowser } from './cache.js'
import { type Client, type ClientOptions, fetchOf, type TypedClient } from './client.js'
import type { Dehydrated } from './memory.js'
import type { Fetch } from './network.js'
import { PRIVATE, renewedBy } from './renewed.js'
import { createGetby } from './vue.js'

/** What the file of the app that the module names exports. */
export interface GetbyApp {
  /** The client of the app, such as `createClient({ baseURL: '/api' })`. */
  default: Client | TypedClient<any>
  /**
   * On a server, how the calls to the site's own origin are made, such as `app.fetch` of an API in
   * the same process. It is given the request with the visitor's cookie. Without it Nuxt's own
   * `event.fetch` is used, which also calls a server route of the app in the same process.
   */
  serverFetch?: Fetch | undefined
  /**
   * On a server, the address at which it reaches the site itself, such as `http://localhost:3000` or
   * the address of the API behind the same proxy. Without it the origin is what the request says, which
   * is the visitor's word. With it, and without `serverFetch`, the calls to it go over the network.
   * It stands over `origin` of the module, and may come from the environment of the server.
   */
  serverOrigin?: string | URL | undefined
}

/** The origin of an address with `http` or `https`. */
function originOf(address: string | URL): string {
  let url: URL | undefined
  try {
    url = new URL(address)
  } catch {}
  if (url?.protocol !== 'http:' && url?.protocol !== 'https:') {
    throw new TypeError(
      'getby: `serverOrigin`, or `origin` of the module, is the address at which the server reaches the site, ' +
        'such as `http://localhost:3000`.',
    )
  }
  return url.origin
}

/** What Nuxt puts on the event of a request: a `fetch` that answers in the same process. */
interface LocalEvent {
  fetch?: (path: string, init: RequestInit) => Promise<Response>
  /** The answer to the visitor. */
  node?: {
    res?: {
      headersSent: boolean
      getHeader(name: string): number | string | string[] | undefined
      setHeader(name: string, value: string | string[]): unknown
    }
  }
}

/** Puts cookies on the answer of the page, unless it is on its way already. */
function pass(event: LocalEvent | undefined, cookies: readonly string[]): void {
  const res = event?.node?.res
  if (!res || res.headersSent || cookies.length === 0) return
  const before = [res.getHeader('set-cookie') ?? []].flat().map(String)
  res.setHeader('set-cookie', [...before, ...cookies])
  res.setHeader('cache-control', PRIVATE)
}

/**
 * The options of the client of one request: its origin, and a `fetch` that sends the visitor's
 * cookie to that origin and nowhere else. `appFetch` is the client's own, which other origins get.
 */
function ofRequest(
  serverFetch: Fetch | undefined,
  appFetch: Fetch | undefined,
  cookies: boolean,
  named: string | URL | undefined,
): ClientOptions {
  const other: Fetch = appFetch ?? ((request, init) => fetch(request, init))
  // What the app names, and only without it what the request says.
  const origin = named === undefined ? useRequestURL().origin : originOf(named)
  const event = useRequestEvent() as LocalEvent | undefined
  const { cookie } = useRequestHeaders(['cookie'])
  return {
    baseURL: origin,
    fetch: async (request, init) => {
      const url = new URL(request.url)
      if (url.origin !== origin) return other(request, init)
      let sent = request
      // Never over a cookie that the call has set, and not for a call that wants no credentials.
      const omit = request.credentials === 'omit'
      if (cookie && !omit && !request.headers.has('cookie')) {
        sent = new Request(request)
        sent.headers.set('cookie', cookie)
      }
      /** The API may renew the session of the visitor with any answer, and the page is the way to them. */
      const passed = (answer: Response) => {
        if (cookies) pass(event, renewedBy(answer, sent, cookie))
        return answer
      }
      if (serverFetch) return passed(await serverFetch(sent, init))
      // An origin that the app named is reached over the network, as the API may be another server.
      if (named !== undefined) return passed(await other(sent, init))
      // Not over the network: the origin is the request's `Host`, which is the visitor's word.
      if (!event?.fetch) {
        throw new TypeError(
          'getby: this request has no `event.fetch`. Export `serverFetch` or `serverOrigin` from the file of the client.',
        )
      }
      // A path is answered in the same process. The headers as an object: Nitro spreads them.
      const answer = await event.fetch(url.pathname + url.search, {
        method: sent.method,
        // `event.fetch` adds the visitor's headers where there are none, so an empty one stands.
        headers: { ...(omit && { cookie: '' }), ...Object.fromEntries(sent.headers) },
        body: sent.body ? await sent.arrayBuffer() : null,
        signal: init?.signal ?? sent.signal,
      })
      return passed(answer)
    },
  }
}

/** What the module passes on of its options. */
export interface PluginOptions {
  /** The answer of a page has the status of a query that was refused: see `status` of the module. */
  status?: boolean | undefined
  /** The answer of a page has the cookies that the API sets for the visitor: see `cookies` of the module. */
  cookies?: boolean | undefined
  /** The address at which the server reaches the site: see `origin` of the module. */
  origin?: string | undefined
}

/** The plugin for `given`, the file of the app: the module writes the call. */
export function getbyPlugin(given: GetbyApp, options: PluginOptions = {}): Plugin {
  return defineNuxtPlugin({
    name: 'getby',
    setup(nuxtApp) {
      // What Nuxt says, and not what the globals look like: a server may define `window` and `document`.
      const onServer =
        (import.meta as { server?: boolean }).server ?? (nuxtApp.ssrContext !== undefined || !inBrowser())
      const browser = !onServer
      const getby = createGetby({
        client: given.default as Client,
        server: browser
          ? undefined
          : ofRequest(
              given.serverFetch,
              fetchOf(given.default),
              options.cookies !== false,
              given.serverOrigin ?? options.origin,
            ),
        onServer,
      })
      nuxtApp.vueApp.use(getby)
      const payload = nuxtApp.payload as { getby?: Dehydrated }
      if (browser) {
        if (payload.getby) getby.client.hydrate(payload.getby)
        return
      }
      const event = options.status ? useRequestEvent() : undefined
      // After the render, when every query that was waited for has its answer.
      nuxtApp.hook('app:rendered', () => {
        payload.getby = getby.client.dehydrate()
        if (event && getby.status !== undefined) setResponseStatus(event, getby.status)
      })
    },
  })
}
