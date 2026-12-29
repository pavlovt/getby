/**
 * torioki in Next.js: the client of a request, for Server Components. It is one for each request,
 * through React's `cache()`, and sends the visitor's cookies to the site's own origin. What it
 * fetched goes to the Client Components with `<Hydrate data={api.dehydrate()}>` of `torioki/react`.
 */
import { headers } from 'next/headers.js'
import { cache as once } from 'react'
import { type Client, type ClientOptions, createClient, type TypedClient } from './client.js'

/** The options of `requestClient`: `{ origin: 'https://example.com' }` and those of a client. */
export interface RequestClientOptions extends ClientOptions {
  /**
   * The address at which this server reaches the site itself, such as `http://localhost:3000`. A
   * path is resolved against it, and the visitor's cookies go to it and nowhere else. It is the
   * app's to say: the `Host` of a request is the visitor's word.
   */
  origin: string | URL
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
  const { origin, cache, fetch: given, ...rest } = options
  const own = originOf(origin)
  if (!own) {
    throw new TypeError(
      'torioki: `requestClient` needs `origin`, the address at which the server reaches the site itself, ' +
        'such as `http://localhost:3000`.',
    )
  }
  // Asked for here, not in a call: Next.js stops a page that it tries to render ahead of any request
  // by throwing from `headers()`, and a call would give that as a failure of its own.
  const asked = headers()
  asked.catch(() => {})
  const api = createClient({
    ...rest,
    // A path such as `/api` is one of the site's own.
    baseURL: new URL(rest.baseURL ?? own, own),
    fetch: async (request, init) => {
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
