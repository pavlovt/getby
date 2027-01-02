import { failureOf, ofFailure, type ParseOptions, parseAnswer, type ResponseType } from './body.js'
import { type CacheInfo, cacheInfo, type Entry, type Tag } from './cache.js'
import { GetbyError } from './errors.js'
import { type Changes, type Listener, type Patch, takenIn } from './events.js'
import {
  createFetcher,
  type Fetcher,
  type FetchInput,
  type FetchOptions,
  isRead,
  joinHeaders,
  LATER,
  type Place,
  UNTIL,
  WITHIN,
  type Within,
} from './fetch.js'
import { createMemory, type Dehydrated, type Known, type Memory, REFUSALS } from './memory.js'
import { finished } from './network.js'
import type { TypedAny, TypedCall, TypedHead, TypedKept, TypedRaw, TypedSend } from './typed.js'

/** The options of a client and of a call. */
export interface ClientOptions extends FetchOptions, ParseOptions {
  /** A status outside 200 to 299 is given as any answer, not thrown. As in ofetch. */
  ignoreResponseError?: boolean
  /**
   * Of one write: runs with its parsed answer before what it made old is dropped, and the call waits
   * for it. What it writes by hand, with `api.set` or with `set()` and `update()` of a bound resource,
   * is not dropped and not asked for again: `update: (todo) => list.update((all) => [...all, todo])`.
   * What it throws is reported with `console.error`, and then everything is dropped. An answer that
   * failed does not run it. Not in the options of a client.
   */
  update?: (answer: any) => unknown
  /**
   * Makes the failure of a call into an error of your own: `mapError: (error) => new AppError(error)`.
   * It gets the `GetbyError` of a bad status, a failure of the network, a time limit or a body
   * that cannot be parsed. What it returns is what the call rejects with, what `onError` gets and
   * the `error` of a query. Not for an abort by the caller, and not for what an `onResponse` hook throws. A call's
   * own replaces the client's. With `api.fetch` it gets what `fetch` threw, an abort too.
   */
  mapError?: (error: unknown, request: Request) => unknown
}

/** An answer with what surrounds it. */
export interface RawResponse<T = unknown> {
  /** The parsed body. */
  data: T
  /** The status code. */
  status: number
  /** The status text. */
  statusText: string
  /** The headers of the answer. */
  headers: Headers
  /** The URL that was asked for. */
  url: string
  /** False only with `ignoreResponseError`. */
  ok: boolean
  /** True when no new body came over the network for it. */
  cached: boolean
  /** True when it is older than the `staleTime`. */
  stale: boolean
  /** The body of this one has been read. */
  response: Response
}

type Bytes = ReadableStream<Uint8Array> | undefined
/** The options of a call whose answer is a `T`. */
type Options<T> = Omit<ClientOptions, 'update'> & { update?: ((answer: T) => unknown) | undefined }
type As<R extends ResponseType> = ClientOptions & { responseType: R }

/**
 * `api(url, options)` and the shortcuts that take only options. The type of the data follows
 * `responseType`; a type that is named, as in `api<User>(url)`, is taken as it is said.
 */
interface Call {
  (url: FetchInput, options: As<'blob'>): Promise<Blob>
  (url: FetchInput, options: As<'arrayBuffer'>): Promise<ArrayBuffer>
  (url: FetchInput, options: As<'text'>): Promise<string>
  (url: FetchInput, options: As<'stream'>): Promise<Bytes>
  <T = unknown>(url: FetchInput, options?: Options<T>): Promise<T>
}

/** The shortcuts that take a body before the options. */
interface Send {
  (url: FetchInput, body: ClientOptions['body'], options: As<'blob'>): Promise<Blob>
  (url: FetchInput, body: ClientOptions['body'], options: As<'arrayBuffer'>): Promise<ArrayBuffer>
  (url: FetchInput, body: ClientOptions['body'], options: As<'text'>): Promise<string>
  (url: FetchInput, body: ClientOptions['body'], options: As<'stream'>): Promise<Bytes>
  <T = unknown>(url: FetchInput, body?: ClientOptions['body'], options?: Options<T>): Promise<T>
}

/** `api.raw`. */
interface Raw {
  (url: FetchInput, options: As<'blob'>): Promise<RawResponse<Blob>>
  (url: FetchInput, options: As<'arrayBuffer'>): Promise<RawResponse<ArrayBuffer>>
  (url: FetchInput, options: As<'text'>): Promise<RawResponse<string>>
  (url: FetchInput, options: As<'stream'>): Promise<RawResponse<Bytes>>
  <T = unknown>(url: FetchInput, options?: ClientOptions): Promise<RawResponse<T>>
}

/** What `api.peek` gives: an answer of the store, parsed. */
export interface Kept<T = unknown> {
  /** The parsed body. */
  data: T
  /** Whether it is past its `staleTime` or was dropped. */
  stale: boolean
  /** When it was stored, in milliseconds since 1970. */
  storedAt: number
}

/**
 * A call that is ready to be sent, as another typed client gives it, such as the `request()` of
 * Hino's client: where it goes, with its options. `~data` is never there. It carries the type of the answer.
 */
export type ReadyCall<T = unknown> = ClientOptions & {
  /** Where the call goes. */
  url: string | URL
  /** The type of the answer, for the compiler only. */
  '~data'?: T
}

/**
 * The options beside a call that is ready to be sent. Not those that make its answer another than the
 * type of the call says: they belong in the call, or in the client.
 */
export type ReadyOptions = ClientOptions & {
  /** Not here: it makes the answer another than the type of the call. */
  responseType?: never
  /** Not here: the body of a failure is not what the call is typed with. */
  ignoreResponseError?: never
}

/** What a client has beside its calls, whether it knows its API or not. */
interface Tools {
  /**
   * Sends a call that another typed client made, and gives the parsed body, typed by the call:
   * `await api.send(client.todos.create.request({ body: { title } }))`. The `options` are over those
   * of the call, and one that is `undefined` leaves the call's. Their headers and their query are
   * joined with the call's.
   */
  send<T = unknown>(call: ReadyCall<T>, options?: ReadyOptions): Promise<T>
  /** The caching fetch: a `Response`, whatever its status. */
  fetch: Fetcher['fetch']
  /**
   * Drops a path and everything below it, `{ exact }`, `{ tags }`, a list of them, or everything.
   * `{ writeId }` is for what an event of the server says has changed: when the event has the id of
   * a write of this client (see `writeId` of the options), what that write dropped is left out.
   */
  invalidate: Fetcher['invalidate']
  /**
   * Ends every call that is not sent yet because it waits for the network (`offline: 'wait'`) or for
   * its turn (`order`), such as when the visitor signs out. Each rejects with an `AbortError`. A call that was sent goes on.
   */
  cancelWaiting: Fetcher['cancelWaiting']
  /** Where a call is kept, or nothing when it is not one that is cached. The `onRequest` hooks run, as for a call. */
  keyOf(url: FetchInput, options?: ClientOptions): Promise<Place | undefined>
  /** As `keyOf`, with the URL and the tags of a call that is not cached too. */
  where: Fetcher['where']
  /** How many drops there were: who was not listening to `subscribe` sees that it missed one. */
  drops(): number
  /** The parsed body of the entry of a `set` event. */
  read<T = unknown>(entry: Entry, options?: ClientOptions): Promise<T>
  subscribe(listener: Listener): () => void
  /** Makes the client forget what it knows of a call. The store is not touched. */
  forget(url: FetchInput | ReadyCall, options?: ClientOptions): void
  /** Keeps what the client knows of a call while it is shown. Gives the function that ends that. */
  hold(url: FetchInput | ReadyCall, options?: ClientOptions): () => void
  /**
   * The answers the client knows, as plain data: what a server gives the page it has rendered.
   * It throws on a client whose cache is shared between visitors.
   */
  dehydrate(): Dehydrated
  /**
   * Takes what `dehydrate()` gave on the server. A query shows such an answer at its first read,
   * and asks nothing while the page hydrates. It throws on a client whose cache is shared.
   */
  hydrate(data: Dehydrated | null | undefined): void
  /** Runs `listener` after each `hydrate()` of this client that brought something. Gives the function that stops it. */
  onHydrate(listener: () => void): () => void
  readonly cache: { enabled: boolean }
}

/**
 * Called, it gives the parsed body, and rejects with a `GetbyError` outside 200 to 299, or
 * gives the body of the failure with `ignoreResponseError`.
 */
export interface Client extends Call, Tools {
  /** A `GET`: `await api.get<User>('/users/1')`. */
  get: Call
  /** A `HEAD`, which gives nothing: `await api.head('/users')`. */
  head(url: FetchInput, options?: ClientOptions): Promise<void>
  /** A `DELETE`: `await api.delete('/users/1')`. */
  delete: Call
  /** A `POST`, its body second: `await api.post('/users', { name })`. */
  post: Send
  /** A `PUT`, its body second: `await api.put('/users/1', user)`. */
  put: Send
  /** A `PATCH`, its body second: `await api.patch('/users/1', { name })`. */
  patch: Send
  /** The data with the status and the headers: `(await api.raw('/users')).headers`. */
  raw: Raw
  /** What is kept for a call, however old. It never makes a request. The `onRequest` hooks run, as for a call. */
  peek<T = unknown>(url: FetchInput, options?: ClientOptions): Promise<Kept<T> | undefined>
  /** The same for a call that is ready to be sent, typed by it. */
  peek<T = unknown>(call: ReadyCall<T>, options?: ReadyOptions): Promise<Kept<T> | undefined>
  /**
   * Writes an answer by hand, as a call is to give it: no `onResponse` hook runs on it. The
   * `onRequest` hooks run, as for a call. False when the call is not one that is cached.
   */
  set(url: FetchInput, value: unknown, options?: ClientOptions): Promise<boolean>
  /** The same for a call that is ready to be sent: the value has the type of its answer. */
  set<T = unknown>(call: ReadyCall<T>, value: NoInfer<T>, options?: ReadyOptions): Promise<boolean>
  /**
   * What the client knows of a call at once, without a read of the store: the parsed answer of an
   * earlier call that was cached, or one that `hydrate()` gave. Nothing on a client whose cache
   * is shared between visitors. It makes no request and never throws.
   */
  known<T = unknown>(url: FetchInput, options?: ClientOptions): Known<T> | undefined
  /** The same for a call that is ready to be sent, typed by it. */
  known<T = unknown>(call: ReadyCall<T>, options?: ReadyOptions): Known<T> | undefined
  /** The same store, events and switch, with these defaults over the present ones. */
  create(defaults?: ClientOptions): Client
}

/**
 * A client that knows its API: `createClient<paths>()`, with the `paths` that openapi-typescript
 * writes from an OpenAPI document. A call takes a path of the document, and its `params`, `query`
 * and body, and what it gives, have the types of the document. A URL with a scheme is another API:
 * it is taken as it is.
 */
export interface TypedClient<Paths> extends TypedAny<Paths>, TypedKept<Paths>, Tools {
  /** A `GET` of a path of the API: `await api.get('/users/{id}', { params: { id: 1 } })`. */
  get: TypedCall<Paths, 'get'>
  /** A `HEAD` of a path: `await api.head('/users')`. */
  head: TypedHead<Paths>
  /** A `DELETE` of a path: `await api.delete('/users/{id}', { params: { id: 1 } })`. */
  delete: TypedCall<Paths, 'delete'>
  /** A `POST` to a path, its body second: `await api.post('/users', { name })`. */
  post: TypedSend<Paths, 'post'>
  /** A `PUT` to a path, its body second. */
  put: TypedSend<Paths, 'put'>
  /** A `PATCH` of a path, its body second. */
  patch: TypedSend<Paths, 'patch'>
  /** The data with the status and the headers. */
  raw: TypedRaw<Paths>
  /** The same store, events and switch, with these defaults over the present ones. */
  create(defaults?: ClientOptions): TypedClient<Paths>
}

/** Makes a client: `const api = createClient({ baseURL: '/api' })`. */
export function createClient(options?: ClientOptions): Client
export function createClient<Paths extends {}>(options?: ClientOptions): TypedClient<Paths>
export function createClient(options: ClientOptions = {}): Client | TypedClient<any> {
  return wrap(createFetcher(options), [options])
}

/** For each client, how to make another of its options for one request on a server. */
const makers = new WeakMap<object, (first: ClientOptions) => Client>()

/**
 * A client with the options of `api` and a store and a memory of its own: nothing is shared with it.
 * `first` are defaults under those of `api`. For the entries of the frameworks, not for the app:
 * a module that kept such a client on a server would show one visitor's answers to the next.
 */
export function forRequest<C extends object>(api: C, first: ClientOptions): C {
  const make = makers.get(api)
  if (!make) throw new TypeError('getby: this is not a client of getby.')
  return make(first) as C
}

/** The `fetch` that a client was given, if any. */
const given = new WeakMap<object, ClientOptions['fetch']>()

/**
 * The `fetch` of the options of `api`, or nothing when it has none. For the entries that give a
 * request on a server a client of its own and put a `fetch` of theirs around the app's.
 */
export function fetchOf(api: object): ClientOptions['fetch'] {
  return given.get(api)
}

/** The fetcher of each client, for what the layers above ask that is not a part of a client. */
const fetchers = new WeakMap<object, Fetcher>()

/**
 * How many drops of `api` have begun. A drop takes as long as the store does, and its event comes
 * after: a count that differs says that one began since, also while it still runs.
 */
export function dropsBegun(api: Client): number {
  return fetchers.get(api)?.begun().count ?? api.drops()
}

/**
 * What happened to the answers of `api` since `from`, a `count` that this gave before. For the layers
 * above, which were not listening and ask which answer was dropped.
 */
export function changesOf(api: Client, from?: number): Changes {
  return fetchers.get(api)?.changes(from) ?? { count: 0, list: undefined }
}

/**
 * Hears the events of `api` as `api.subscribe` does, for a layer above that goes on hearing while
 * nobody reads. It gives what ends it, and nothing for a client that was not made here.
 */
export function listenTo(api: Client, listener: Listener): (() => void) | undefined {
  return fetchers.get(api)?.subscribe(listener)
}

/** The tags of what an app reads by itself and gives these names, for a layer above that hears drops. */
export function taggedOf(api: Client, tags: readonly Tag[] | undefined): string[] {
  return fetchers.get(api)?.tagged(tags) ?? []
}

/**
 * The client for the calls of a fetcher: they end with `signal`, are kept with `tags` too, and with
 * `reload` the server is asked. `hear` gets the tags of each that reads.
 */
export function clientWithin(
  api: Client,
  {
    signal,
    tags,
    reload,
    hear,
  }: { signal: AbortSignal; tags: readonly Tag[]; reload: boolean; hear: Within },
): Client {
  const defaults = {
    signal,
    // A read drops nothing, also one that is a `POST`: it could drop what this fetcher has just read.
    invalidates: false as const,
    cache: { tags, ...(reload && { mode: 'reload' as const }) },
    [WITHIN]: hear,
  }
  return api.create(defaults as ClientOptions)
}

export { taken } from './events.js'

/** The `update` of a write that what is written by hand now belongs to, for a layer above that keeps answers. */
export function patchingOf(api: Client): Patch | undefined {
  return fetchers.get(api)?.patching()
}

/**
 * For how long `api` keeps the answer of a call with these options, in milliseconds: the larger of
 * its `staleTime` and its `gcTime`. For the layers above, which show nothing that is older.
 */
export function lifetimeOf(api: Client, options?: ClientOptions): number {
  return fetchers.get(api)?.lifetime(options) ?? 0
}

/**
 * The `scope` of a call of `api` as it is now: nothing when it has none, and false when it cannot be
 * known at once (a function that takes the request, gives a promise or throws). For the layers
 * above, which show an answer that they remember only to the one it was stored for.
 */
export function scopeNow(api: object, options?: ClientOptions): string | undefined | false {
  const fetcher = fetchers.get(api)
  return fetcher ? fetcher.scopeNow(options) : false
}

/**
 * Drops the answers with these tags, as an event of another client gave them. For the entry that
 * brings the drops of one tab to the others.
 */
export async function dropTagged(api: object, tags: readonly string[]): Promise<void> {
  const fetcher = fetchers.get(api)
  if (!fetcher) throw new TypeError('getby: this is not a client of getby.')
  return fetcher.drop(tags)
}

/** The namespace of `api`, which is also the name of a drop of everything. */
export function namespaceOf(api: object): string {
  const fetcher = fetchers.get(api)
  if (!fetcher) throw new TypeError('getby: this is not a client of getby.')
  return fetcher.namespace
}

/** The origin of the `baseURL` of `api`, or of the page: that of a path. */
export function homeOf(api: object): string {
  const fetcher = fetchers.get(api)
  if (!fetcher) throw new TypeError('getby: this is not a client of getby.')
  return new URL(fetcher.address('').href).origin
}

/** The memory of each client that has one. */
const memories = new WeakMap<object, Memory>()

/**
 * What `api` knows of a call and `dehydrate()` gives: as `api.known`, without an answer of a call
 * with headers other than `accept`, a `scope` or a `key` of its own. For the entries that render a page on a server
 * with the client that fetched: the page then shows what the browser is handed, and no more.
 */
export function handedOver<T = unknown>(
  api: object,
  url: FetchInput,
  options?: ClientOptions,
): Known<T> | undefined {
  return memories.get(api)?.known(url, options, true) as Known<T> | undefined
}

/** For each client, the failure that it knows of a call, as a query shows it. */
const refusals = new WeakMap<
  object,
  (url: FetchInput, options: ClientOptions | undefined, page: boolean) => Refusal | undefined
>()

/** A failure that a server handed over: the error of the query, and whether the server has just asked. */
export interface Refusal {
  error: unknown
  /** Until when the server counts as having just asked, in milliseconds since 1970. */
  until: number
}

/**
 * The failure that `api` knows of a call: its status, as a `GetbyError` that the `mapError` of
 * the call has seen, with no body and no header of the answer. `page`: for a page that a server
 * renders with this client, one of its own calls that `dehydrate()` gives; otherwise only what
 * `hydrate()` brought. For the layers above.
 */
export function refusedBy(
  api: object,
  url: FetchInput,
  options: ClientOptions | undefined,
  page: boolean,
): Refusal | undefined {
  return refusals.get(api)?.(url, options, page)
}

/**
 * The status that the server refused a call with, by the signal of the call. A load of a query
 * has a signal of its own, so this is the status of that load and of no other, whatever `mapError`
 * made of the failure. The feed of `followChanges` has one signal for many requests, and takes the
 * status out before each.
 */
export const refusedOf = new WeakMap<AbortSignal, number>()

/** What hears of the failures of the queries of a page. No status: there was no answer. */
export type Refused = (status: number | undefined) => void

/** For each client of a request, who sets the status of the page that a server renders. */
const pages = new WeakMap<object, Refused>()

/**
 * Chooses the status of one page from the failures of its queries, and runs `set` with it. A
 * status that is handed over to the browser is the page's, and the first of them stays. `401` sets
 * nothing: the browser may sign in again. Any other failure, also one without an answer, is `503`:
 * the page is not whole, and the browser asks again. One for each answer of a server, also where
 * the page has several clients.
 */
export function statusOfPage(set: (status: number) => void): Refused {
  let chosen: number | undefined
  return (status) => {
    if (status === 401) return
    const next = status !== undefined && REFUSALS.includes(status) ? status : 503
    if (chosen !== undefined && (chosen !== 503 || next === 503)) return
    chosen = next
    set(next)
  }
}

/** For the entries that render a page on a server: `tell` hears of each query of `api` that was refused. */
export function onRefused(api: object, tell: Refused): void {
  pages.set(api, tell)
}

/** The load of a query with `signal`, of a page that a server renders, failed: the entry of the page hears of it. */
export function refusedWith(api: object, signal: AbortSignal): void {
  pages.get(api)?.(refusedOf.get(signal))
}

/** The clients whose cache is shared between visitors: they remember nothing. */
const sharing = new WeakSet<object>()

/**
 * Whether `api` may serve more than one visitor: it is not in a browser, and has no
 * `cache: { shared: false }`. For the entries of the frameworks, which never render a page with one.
 */
export function sharedBetweenVisitors(api: object): boolean {
  return sharing.has(api)
}

const SHARED =
  'getby: this client may be shared between visitors (it is not in a browser, and has no `cache: { shared: false }`), ' +
  'so it remembers no answers to hand over. Make a client for each request, with `cache: { shared: false }`.'

/** Whether a call with this `cache` reads what is kept. */
const reads = (cache: ClientOptions['cache']) => {
  const mode = typeof cache === 'object' ? cache.mode : cache
  return mode !== false && mode !== 'no-store'
}

/** An answer that can be shown again and carried: not a stream, and not bytes. */
const carried = (data: unknown) =>
  !(
    (typeof ReadableStream !== 'undefined' && data instanceof ReadableStream) ||
    (typeof Blob !== 'undefined' && data instanceof Blob) ||
    data instanceof ArrayBuffer
  )

/** A `Request` has a `url` too, and not as a field of its own: it is a getter of its class. */
const isReady = (input: FetchInput | ReadyCall): input is ReadyCall =>
  typeof input === 'object' && Object.hasOwn(input, 'url')

/**
 * The URL and the options of a call, however it is given. A call without options of its own beside it
 * is named as a query of the same source is, so that both read one answer.
 */
function split(
  input: FetchInput | ReadyCall,
  options?: ClientOptions,
): [url: FetchInput, options: ClientOptions | undefined] {
  if (!isReady(input)) return [input, options]
  const { url, '~data': _, ...call } = input
  if (!options) return [url, call]
  const said = Object.entries(options).filter(([, value]) => value !== undefined)
  const joined: ClientOptions = { ...call, ...Object.fromEntries(said) }
  // Not those of the call replaced: a body that is text already would lose its `content-type`.
  const headers = joinHeaders(call.headers, options.headers)
  if (headers !== undefined) joined.headers = headers
  if (call.query && options.query) joined.query = { ...call.query, ...options.query }
  return [url, joined]
}

/**
 * Whether a call that was sent as another account says so in its own text: as a plain header. What a
 * hook or a function added is not in the name of the call, so the client remembers nothing of it: it
 * would be shown for the same call of the client's own account.
 */
const saysWho = (place: { apart?: boolean } | undefined, call: ClientOptions = {}) =>
  !place?.apart ||
  (call.onRequest === undefined &&
    (call.headers === undefined || Object.getPrototypeOf(call.headers) === Object.prototype))

function wrap(fetcher: Fetcher, layers: readonly ClientOptions[]): Client {
  // Each client has its own: one made with `create()` has other defaults, and may be another visitor's.
  // A client whose cache is shared has none: nothing says whose an answer is before its key is known.
  const memory = fetcher.shared ? undefined : createMemory(fetcher)
  /** Who wants to hear of `hydrate()`. An object for each, so that one function can listen twice. */
  const listeners = new Set<{ listener: () => void }>()
  const ignores = (call: ClientOptions) =>
    [...layers, call].reduce((value, layer) => layer.ignoreResponseError ?? value, false)

  /**
   * What makes a failure into what the call rejects with. The failure is a `GetbyError` first,
   * and then the `mapError` of the call or of the client gets it. An abort by the caller is no
   * failure: it stays the reason that was given.
   */
  const mapping = (call: ClientOptions) => {
    const own = [...layers, call].reduce<ClientOptions['mapError']>(
      (value, layer) => layer.mapError ?? value,
      undefined,
    )
    return (error: unknown, request: Request) => {
      const failure = failureOf(error, request)
      return own && !request.signal.aborted ? own(failure, request) : failure
    }
  }

  const parsing = (call: ClientOptions): ParseOptions => {
    const all = [...layers, call]
    return {
      responseType: all.reduce<ParseOptions['responseType']>((v, o) => o.responseType ?? v, undefined),
      parseJson: all.reduce<ParseOptions['parseJson']>((v, o) => o.parseJson ?? v, undefined),
    }
  }

  /** The value of an answer. Its time limit ends here, unless the value is the body itself. */
  async function parsed(response: Response, request: Request, parse: ParseOptions): Promise<unknown> {
    let data: unknown
    try {
      data = await parseAnswer(response, request, parse)
      return data
    } finally {
      if (data !== response.body) finished(response)
    }
  }

  async function raw<T>(url: FetchInput, call: ClientOptions = {}): Promise<RawResponse<T>> {
    if (call.order === undefined) return sendRaw(url, call)
    let end = () => {}
    const until = new Promise<void>((resolve) => {
      end = resolve
    })
    return sendRaw<T>(url, call, { [UNTIL]: until }).finally(end)
  }

  async function sendRaw<T>(url: FetchInput, call: ClientOptions, more?: object): Promise<RawResponse<T>> {
    const before = memory ? fetcher.changes().count : 0
    const map = mapping(call)
    const { update, ...sent } = call
    const response = await fetcher.fetch(url, {
      ...sent,
      ...more,
      mapError: map,
      ...(update && { [LATER]: true }),
    })
    // Every response of the caching fetch has these.
    const {
      cached,
      stale,
      url: asked,
      request,
      entry,
      place,
      unkept,
      drop,
      reads: search,
    } = cacheInfo(response)!
    const parse = parsing(call)
    const answer = (data: T, ok: boolean): RawResponse<T> => ({
      data,
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
      url: response.url || asked,
      ok,
      cached,
      stale,
      response,
    })
    try {
      if (!response.ok) {
        if (call.signal) refusedOf.set(call.signal, response.status)
        // Under the rules of an answer: `unkept` is there for a call that is cached, when the
        // server did not say that its answer is not to be kept.
        if (saysWho(unkept, call)) memory?.fail(url, call, response.status, unkept, before)
        let data: unknown
        try {
          // Who takes the answer of a bad status as an answer gets what was asked for.
          data = await parsed(response, request, ignores(call) ? parse : ofFailure(response, parse))
        } catch (error) {
          if (request.signal.aborted) throw error
          // The status is what matters: a body that cannot be parsed is given as it came.
          data = (error as GetbyError).data
        }
        if (!ignores(call)) throw new GetbyError('http', request, { response, data })
        return answer(data as T, false)
      }
      let data: T
      try {
        data = (await parsed(response, request, parse)) as T
      } catch (error) {
        // Such as one that was cut off. Kept, it would be given again until it is old.
        if (entry && place) await fetcher.spoil(place.key, entry)
        throw error
      }
      if (update && !search && !isRead(request.method)) await updated(() => update(data), drop)
      // The drop was left for an `update` that does not run, as of a `POST` that reads.
      else await drop?.()
      // Only an answer that is cached: nothing says whose another one is.
      if (memory && entry && place && carried(data)) {
        if (saysWho(place, call)) memory.take(url, call, data, { ...place, entry }, before)
      }
      // The server's answer is one that is not kept: what was remembered of this call is not shown again.
      else if (memory && !place && reads(call.cache)) memory.forget(url, call)
      return answer(data, true)
    } catch (error) {
      // The write is done, and its answer cannot be read.
      await drop?.()
      if (request.signal.aborted) throw error
      // A bad status or a body that cannot be parsed: the failures that the layer below does not see.
      const mapped = map(error, request)
      await fetcher.report(request, mapped, call)
      throw mapped
    }
  }

  /** Runs the `update` of a write, and then its drop, which leaves what that has written. */
  async function updated(update: () => unknown, drop: CacheInfo['drop']): Promise<void> {
    let patch: Patch | undefined
    try {
      patch = await fetcher.patched(update)
    } catch (error) {
      // The write itself went well, and its caller is to know.
      console.error(error)
    }
    if (patch && !drop) fetcher.settle(patch)
    await drop?.(patch)
  }

  const call = async <T>(url: FetchInput, options?: ClientOptions) => (await raw<T>(url, options)).data
  const read = <T>(method: string) => {
    return (url: FetchInput, options?: ClientOptions) => call<T>(url, { ...options, method })
  }
  const write = (method: string) => {
    return <T>(url: FetchInput, body?: ClientOptions['body'], options?: ClientOptions) =>
      call<T>(url, { ...options, method, body: body ?? options?.body })
  }

  const members: object = Object.assign(call, {
    get: read('GET'),
    head: read('HEAD'),
    delete: read('DELETE'),
    post: write('POST'),
    put: write('PUT'),
    patch: write('PATCH'),
    raw,
    send: <T>(ready: ReadyCall<T>, options?: ClientOptions) => call<T>(...split(ready, options)),
    fetch: fetcher.fetch,
    invalidate: fetcher.invalidate,
    cancelWaiting: fetcher.cancelWaiting,

    async peek<T>(input: FetchInput | ReadyCall, given?: ClientOptions): Promise<Kept<T> | undefined> {
      const [url, options = {}] = split(input, given)
      const before = memory ? fetcher.changes().count : 0
      const found = await fetcher.peek(url, options)
      if (!found) return undefined
      const { request, entry, place } = cacheInfo(found.response)!
      try {
        const data = (await parseAnswer(found.response, request, parsing(options))) as T
        // As of a call that the cache answers: a query shows it, and comes back to it.
        if (memory && entry && place && carried(data) && saysWho(place, options)) {
          memory.take(url, options, data, { ...place, entry }, before)
        }
        return { data, stale: found.stale, storedAt: found.storedAt }
      } catch {
        // An answer that cannot be parsed is as good as none.
        return undefined
      }
    },

    async set(input: FetchInput | ReadyCall, value: unknown, given?: ClientOptions) {
      const [url, options] = split(input, given)
      // A text for a call that reads text is kept as it is: as JSON, that call would give it in quotes.
      const text = typeof value === 'string' && parsing(options ?? {}).responseType === 'text'
      const body = text ? value : JSON.stringify(value)
      const answer =
        body === undefined
          ? { body: '', status: 204 }
          : { body, headers: { 'content-type': text ? 'text/plain;charset=UTF-8' : 'application/json' } }
      const before = memory ? fetcher.changes().count : 0
      const written = await fetcher.put(url, answer, options)
      // The value itself, not a copy: it is what a query that wrote it shows.
      if (!written) return false
      if (saysWho(written, options)) memory?.take(url, options, value, written, before)
      await takenIn(written.entry)
      return true
    },

    keyOf: fetcher.keyOf,
    where: fetcher.where,
    drops: fetcher.drops,

    async read<T>(entry: Entry, options: ClientOptions = {}): Promise<T> {
      const response = await fetcher.answer(entry, options)
      return (await parseAnswer(response, cacheInfo(response)!.request, parsing(options))) as T
    },
    subscribe: fetcher.subscribe,

    onHydrate(listener: () => void) {
      const mine = { listener }
      listeners.add(mine)
      return () => void listeners.delete(mine)
    },

    known: (url: FetchInput | ReadyCall, options?: ClientOptions) => memory?.known(...split(url, options)),
    forget: (url: FetchInput | ReadyCall, options?: ClientOptions) => memory?.forget(...split(url, options)),
    hold: (url: FetchInput | ReadyCall, options?: ClientOptions) =>
      memory?.hold(...split(url, options)) ?? (() => {}),

    dehydrate(): Dehydrated {
      if (!memory) throw new TypeError(SHARED)
      return memory.dehydrate()
    },

    hydrate(data: Dehydrated | null | undefined) {
      if (!data) return
      if (!memory) throw new TypeError(SHARED)
      if (!memory.hydrate(data)) return
      for (const { listener } of [...listeners]) {
        try {
          listener()
        } catch (error) {
          console.error(error)
        }
      }
    },

    cache: fetcher.cache,
    create: (defaults: ClientOptions = {}) => wrap(fetcher.create(defaults), [...layers, defaults]),
  })
  // A layer of `create` cannot turn `shared` off or give another store, so both stay as made here.
  makers.set(members, (first) => {
    // `create()` cannot set these, so they are taken from the first client here.
    const { namespace, maxBodySize } = typeof layers[0]!.cache === 'object' ? layers[0]!.cache : {}
    const made = layers.reduce<Client>(
      (client, layer) => client.create(layer),
      createClient({ ...first, cache: { shared: false, namespace, maxBodySize } }),
    )
    // A `baseURL` such as `/api` is of the page, and a server has none: it is of the origin given.
    const base = layers.reduce<string | URL | undefined>((value, layer) => layer.baseURL ?? value, undefined)
    return base !== undefined && first.baseURL !== undefined
      ? made.create({ baseURL: new URL(base, first.baseURL) })
      : made
  })
  if (fetcher.shared) sharing.add(members)
  if (memory) {
    memories.set(members, memory)
    refusals.set(members, (url, options = {}, page) => {
      const found = memory.refused(url, options, page)
      if (!found) return undefined
      try {
        const { method, href } = fetcher.address(url as string | URL, options)
        const request = new Request(href, { method })
        const answer = new Response(null, { status: found.status })
        const error = mapping(options)(new GetbyError('http', request, { response: answer }), request)
        return { error, until: found.until }
      } catch {
        // A `mapError` that throws: nothing is known.
        return undefined
      }
    })
  }
  fetchers.set(members, fetcher)
  given.set(
    members,
    layers.reduce<ClientOptions['fetch']>((value, layer) => layer.fetch ?? value, undefined),
  )
  return members as Client
}
