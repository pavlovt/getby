import { failureOf, type ParseOptions, parseAnswer } from './body.js'
import { cacheInfo, type Entry, entryResponse, type Invalidation } from './cache.js'
import { ZapasError } from './errors.js'
import type { Listener } from './events.js'
import { createFetcher, type Fetcher, type FetchInput, type FetchOptions, type Place } from './fetch.js'

/** The options of a client and of a call. */
export interface ClientOptions extends FetchOptions, ParseOptions {}

/** An answer with what surrounds it. */
export interface RawResponse<T = unknown> {
  data: T
  status: number
  statusText: string
  headers: Headers
  url: string
  ok: boolean
  /** True when no new body came over the network for it. */
  cached: boolean
  /** True when it is older than the `staleTime`. */
  stale: boolean
  /** The body of this one has been read. */
  response: Response
}

export interface Kept<T = unknown> {
  data: T
  stale: boolean
  storedAt: number
}

export interface Client {
  /** The parsed body. Rejects with a `ZapasError` outside 200 to 299. */
  <T = unknown>(url: FetchInput, options?: ClientOptions): Promise<T>
  get<T = unknown>(url: FetchInput, options?: ClientOptions): Promise<T>
  head(url: FetchInput, options?: ClientOptions): Promise<void>
  delete<T = unknown>(url: FetchInput, options?: ClientOptions): Promise<T>
  post<T = unknown>(url: FetchInput, body?: ClientOptions['body'], options?: ClientOptions): Promise<T>
  put<T = unknown>(url: FetchInput, body?: ClientOptions['body'], options?: ClientOptions): Promise<T>
  patch<T = unknown>(url: FetchInput, body?: ClientOptions['body'], options?: ClientOptions): Promise<T>
  raw<T = unknown>(url: FetchInput, options?: ClientOptions): Promise<RawResponse<T>>
  /** The caching fetch: a `Response`, whatever its status. */
  fetch: Fetcher['fetch']
  /** Drops a path and everything below it, `{ exact }`, `{ tags }`, a list of them, or everything. */
  invalidate(target?: Invalidation | readonly Invalidation[]): Promise<void>
  /** What is kept for a call, however old. It never makes a request. */
  peek<T = unknown>(url: FetchInput, options?: ClientOptions): Promise<Kept<T> | undefined>
  /** Writes an answer by hand. False when the call is not one that is cached. */
  set(url: FetchInput, value: unknown, options?: ClientOptions): Promise<boolean>
  keyOf(url: FetchInput, options?: ClientOptions): Promise<Place | undefined>
  /** As `keyOf`, with the URL and the tags of a call that is not cached too. */
  where: Fetcher['where']
  /** How many drops there were: who was not listening to `subscribe` sees that it missed one. */
  drops(): number
  /** The parsed body of the entry of a `set` event. */
  read<T = unknown>(entry: Entry, options?: ClientOptions): Promise<T>
  subscribe(listener: Listener): () => void
  readonly cache: { enabled: boolean }
  /** The same store, events and switch, with these defaults over the present ones. */
  create(defaults?: ClientOptions): Client
}

export function createClient(options: ClientOptions = {}): Client {
  return wrap(createFetcher(options), [options])
}

function wrap(fetcher: Fetcher, layers: readonly ClientOptions[]): Client {
  const parsing = (call: ClientOptions): ParseOptions => {
    const all = [...layers, call]
    return {
      responseType: all.reduce<ParseOptions['responseType']>((v, o) => o.responseType ?? v, undefined),
      parseJson: all.reduce<ParseOptions['parseJson']>((v, o) => o.parseJson ?? v, undefined),
    }
  }

  async function raw<T>(url: FetchInput, call: ClientOptions = {}): Promise<RawResponse<T>> {
    const response = await fetcher.fetch(url, { ...call, mapError: failureOf })
    // Every response of the caching fetch has these.
    const { cached, stale, url: asked, request } = cacheInfo(response)!
    const parse = parsing(call)
    try {
      if (!response.ok) {
        let data: unknown
        try {
          data = await parseAnswer(response, request, parse)
        } catch (error) {
          if (request.signal.aborted) throw error
          // The status is what matters: a body that cannot be parsed is given as it came.
          data = (error as ZapasError).data
        }
        throw new ZapasError('http', request, { response, data })
      }
      return {
        data: (await parseAnswer(response, request, parse)) as T,
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
        url: response.url || asked,
        ok: true,
        cached,
        stale,
        response,
      }
    } catch (error) {
      if (!request.signal.aborted) await fetcher.report(request, error, call)
      throw error
    }
  }

  const call = async <T>(url: FetchInput, options?: ClientOptions) => (await raw<T>(url, options)).data
  const read = <T>(method: string) => {
    return (url: FetchInput, options?: ClientOptions) => call<T>(url, { ...options, method })
  }
  const write = (method: string) => {
    return <T>(url: FetchInput, body?: ClientOptions['body'], options?: ClientOptions) =>
      call<T>(url, { ...options, method, body: body ?? options?.body })
  }

  const members: Omit<Client, never> & object = Object.assign(call, {
    get: read('GET') as Client['get'],
    head: read('HEAD') as Client['head'],
    delete: read('DELETE') as Client['delete'],
    post: write('POST'),
    put: write('PUT'),
    patch: write('PATCH'),
    raw,
    fetch: fetcher.fetch,
    invalidate: fetcher.invalidate,

    async peek<T>(url: FetchInput, options: ClientOptions = {}): Promise<Kept<T> | undefined> {
      const found = await fetcher.peek(url, options)
      if (!found) return undefined
      const { request } = cacheInfo(found.response)!
      try {
        const data = (await parseAnswer(found.response, request, parsing(options))) as T
        return { data, stale: found.stale, storedAt: found.storedAt }
      } catch {
        // An answer that cannot be parsed is as good as none.
        return undefined
      }
    },

    set(url: FetchInput, value: unknown, options?: ClientOptions) {
      const body = JSON.stringify(value)
      const answer =
        body === undefined
          ? { body: '', status: 204 }
          : { body, headers: { 'content-type': 'application/json' } }
      return fetcher.set(url, answer, options)
    },

    keyOf: fetcher.keyOf,
    where: fetcher.where,
    drops: fetcher.drops,

    async read<T>(entry: Entry, options: ClientOptions = {}): Promise<T> {
      const method = (options.method ?? 'GET').toUpperCase()
      const request = new Request(entry.url, { method })
      return (await parseAnswer(entryResponse(entry, method), request, parsing(options))) as T
    },
    subscribe: fetcher.subscribe,
    cache: fetcher.cache,
    create: (defaults: ClientOptions = {}) => wrap(fetcher.create(defaults), [...layers, defaults]),
  })
  return members as Client
}
