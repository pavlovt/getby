/**
 * getby in SvelteKit: a client for the `load` of a request, and the client of a page, which on a
 * server knows what `load` fetched, so that the HTML has the data and the browser asks for nothing
 * while it takes the page over.
 */
import { getContext, setContext } from 'svelte'
import { inBrowser } from './cache.js'
import { type Client, type ClientOptions, createClient, forRequest, type TypedClient } from './client.js'
import { refuseFunction } from './fetch.js'

const KEY = Symbol.for('getby.client')

/** What a `load` of SvelteKit is given that the client needs. */
export interface LoadEvent {
  /** SvelteKit's `fetch` of the request. */
  fetch: typeof fetch
  /** The URL of the page. */
  url: URL
}

/**
 * The client of one request, for `load`: it calls through the `fetch` of the event, which adds the
 * visitor's cookies, and resolves a path against the origin of the page. What it keeps is this
 * request's alone, so give it no `store`; `api.dehydrate()` hands it to the page. A `fetch` in the
 * options is used in place of the event's, as for an API that is called without the visitor's cookies.
 */
export function eventClient(event: LoadEvent, options?: ClientOptions): Client
export function eventClient<Paths extends {}>(event: LoadEvent, options?: ClientOptions): TypedClient<Paths>
export function eventClient(event: LoadEvent, options: ClientOptions = {}): Client {
  const { cache, ...rest } = options
  refuseFunction(rest.baseURL)
  // A store that was given could be read by the next visitor's request, and is left out.
  const api = createClient({
    ...rest,
    // A path such as `/api` is one of the site's own.
    baseURL: new URL(rest.baseURL ?? event.url.origin, event.url.origin),
    // SvelteKit's `fetch` wants to be called on its own. One that was given is the app's choice.
    fetch: rest.fetch ?? ((request, init) => event.fetch(request, init)),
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
 * The client of a page, in the root `+layout.svelte`: `api` in a browser. On a server, where `api`
 * serves every visitor, one of this render's own with the same options. Components get it with
 * `useClient()`, and give it the answers of their `load` with `hydrate()`.
 */
export function pageClient<C extends Client | TypedClient<any>>(api: C, url: { readonly origin: string }): C {
  const client = inBrowser() ? api : forRequest(api, { baseURL: url.origin })
  setContext(KEY, client)
  return client
}

/** The client of the page, in a component below the one that called `pageClient`. */
export function useClient(): Client
export function useClient<Paths extends {}>(): TypedClient<Paths>
export function useClient(): Client {
  const client = getContext<Client | undefined>(KEY)
  if (!client) throw new Error('getby: call `pageClient(api, page.url)` in the root layout first.')
  return client
}
