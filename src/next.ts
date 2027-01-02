/**
 * getby in Next.js: the client of a request, for Server Components. It is one for each request,
 * through React's `cache()`, and sends the visitor's cookies to the site's own origin. What it
 * fetched goes to the Client Components with `<Hydrate data={api.dehydrate()}>` of `getby.js/react`.
 */
import { cookies, headers } from 'next/headers.js'
import { cache as once } from 'react'
import {
  type Client,
  type ClientOptions,
  createClient,
  homeOf,
  namespaceOf,
  type TypedClient,
} from './client.js'
import { refuseFunction } from './fetch.js'
import { COOKIE, namesOf, SECONDS, written } from './next-drops.js'

/** The options of `requestClient`: `{ origin: 'https://example.com' }` and those of a client. */
export interface RequestClientOptions extends ClientOptions {
  /**
   * The address at which this server reaches the site itself, such as `http://localhost:3000`. A
   * path is resolved against it, and the visitor's cookies go to it and nowhere else. It is the
   * app's to say: the `Host` of a request is the visitor's word.
   */
  origin: string | URL
  /**
   * Tells the browser what the writes of a server action dropped, for `useActionDrops` of
   * `getby.js/next/client`. It is a cookie of the answer that the page can read, for a minute: the
   * paths and the `tags` that were dropped, and nothing of an answer. Next.js renders the page again
   * after an action that sets a cookie. Off by default.
   */
  actionDrops?: boolean
}

/**
 * What the action of a request has dropped so far, by the headers of the request: an action gets
 * another client each time it asks for one, as React's `cache()` keeps nothing outside a render,
 * and the headers are one object for the whole request. The names are those of the cookie, as each
 * client may have a namespace and an origin of its own.
 */
const actions = new WeakMap<object, { id: string; names: Set<string> }>()

type Jar = Awaited<ReturnType<typeof cookies>>

/** The request and its cookies, or nothing where there are none, as in a page that is made ahead. */
const present = (asked: Promise<object>): Promise<{ request: object; jar: Jar } | undefined> =>
  Promise.all([asked, cookies()]).then(
    ([request, jar]) => ({ request, jar }),
    () => undefined,
  )

/** Sends the drops of `api` to the browser, while the request is one that may set a cookie. */
function tell(api: Client, where: ReturnType<typeof present>): void {
  let ready: Awaited<typeof where>
  /** Dropped before `where` was known. */
  let early: string[] = []
  const send = (tags: readonly string[]) => {
    if (!ready || tags.length === 0) return
    const { request, jar } = ready
    const action = actions.get(request) ?? { id: crypto.randomUUID(), names: new Set<string>() }
    actions.set(request, action)
    for (const name of namesOf(namespaceOf(api), homeOf(api), tags)) action.names.add(name)
    // The name is the action's, so a second write of it writes the same cookie, with both.
    const name = COOKIE + action.id
    const others = jar.getAll().filter((one) => one.name.startsWith(COOKIE) && one.name !== name)
    const values = others.map(({ value }) => value)
    const text = written(action.names, values)
    if (text === undefined) return
    try {
      jar.set(name, text, { path: '/', maxAge: SECONDS, sameSite: 'strict' })
    } catch {
      // Not an action and not a route handler: a page that is rendered can set no cookie.
    }
  }
  api.subscribe((event) => {
    if (event.type !== 'invalidate') return
    if (ready) send(event.tags)
    else early.push(...event.tags)
  })
  void where.then((found) => {
    ready = found
    send(early)
    early = []
  })
  waiting(api, where)
}

/**
 * The cookie has to be there when the action ends, so a drop by hand waits for `where`, as a call does.
 * Also one of a client that `create()` makes of `api`: its drops are told as those of `api` are.
 */
function waiting(api: Client, where: ReturnType<typeof present>): Client {
  const { invalidate, create } = api
  api.invalidate = async (...what) => {
    await where
    return invalidate(...what)
  }
  api.create = (defaults) => waiting(create(defaults), where)
  return api
}

/** The origin of an address with `http` or `https`, or nothing. */
function originOf(address: string | URL | undefined): string | undefined {
  try {
    const url = new URL(String(address))
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : undefined
  } catch {
    return undefined
  }
}

function makeClient(options: RequestClientOptions): Client {
  const { origin, cache, fetch: given, actionDrops, ...rest } = options
  const own = originOf(origin)
  if (!own) {
    throw new TypeError(
      'getby: `requestClient` needs `origin`, the address at which the server reaches the site itself, ' +
        'such as `http://localhost:3000`.',
    )
  }
  // Asked for here, not in a call: Next.js stops a page that it tries to render ahead of any request
  // by throwing from `headers()`, and a call would give that as a failure of its own.
  const asked = headers()
  asked.catch(() => {})
  const where = actionDrops ? present(asked) : undefined
  refuseFunction(rest.baseURL)
  const api = createClient({
    ...rest,
    // A path such as `/api` is one of the site's own.
    baseURL: new URL(rest.baseURL ?? own, own),
    fetch: async (request, init) => {
      if (where) await where
      let sent = request
      // Only to the site itself, and never over a cookie that the call has set.
      if (
        new URL(request.url).origin === own &&
        request.credentials !== 'omit' &&
        !request.headers.has('cookie')
      ) {
        const cookie = (await asked).get('cookie')
        if (cookie) {
          sent = new Request(request)
          sent.headers.set('cookie', cookie)
        }
      }
      return (given ?? fetch)(sent, {
        ...init,
        // Next.js gives a second `GET` of a render the answer of the first, unless a signal is given
        // here: one of the `Request` is not seen. The client decides by itself what is asked again.
        signal: init?.signal ?? sent.signal,
        // And it keeps an answer for other requests where a route says so (`fetchCache`). A visitor's
        // answer is kept only when the call says so, with a `cache` of `fetch` or with `next`.
        ...(sent.cache === 'default' &&
          !(init && ('cache' in init || 'next' in init)) && { cache: 'no-store' }),
      })
    },
    // A store that was given could be read by the next visitor's request, and is left out.
    cache: {
      ...(typeof cache === 'object' ? cache : typeof cache === 'string' ? { mode: cache } : undefined),
      store: undefined,
      shared: false,
    },
  })
  if (where) tell(api, where)
  // Turned off above the client, so that it still counts as this request's own, and hands over nothing.
  return cache === false ? api.create({ cache: false }) : api
}

/**
 * Gives a function that gives the client of the present request: the same one wherever a Server
 * Component of that request calls it, and another for the next request. It takes the options of
 * `createClient`, and `origin`. What it keeps is this request's alone, so a `store` is left out.
 *
 * ```ts
 * export const serverApi = requestClient({ origin: process.env.ORIGIN! })
 * // In a page: const api = serverApi()
 * ```
 */
export function requestClient(options: RequestClientOptions): () => Client
export function requestClient<Paths extends {}>(options: RequestClientOptions): () => TypedClient<Paths>
export function requestClient(options: RequestClientOptions): () => Client {
  return once(() => makeClient(options))
}
