import {
  addConditions,
  type CacheInfo,
  type CacheOptions,
  type CacheSetting,
  clearBody,
  credentialsOf,
  dropTags,
  type Entry,
  entryHeaders,
  entryResponse,
  freshTime,
  hasCredentials,
  hashBody,
  hasTags,
  hexOf,
  type Invalidation,
  inBrowser,
  isFresh,
  joinNames,
  keepable,
  keyOf,
  keyUrl,
  MAX_BODY_SIZE,
  NAMESPACE,
  parseEntry,
  remember,
  revalidated,
  sameVaried,
  serverWithPage,
  storable,
  type Tag,
  tagNames,
  tagsOf,
  ttlOf,
  uncovered,
  variedBy,
  variedOf,
  writeTags,
} from './cache.js'
import { GetbyError } from './errors.js'
import {
  type Changes,
  type ClientEvent,
  createEvents,
  type Events,
  type Listener,
  type Patch,
  takenIn,
  touches,
} from './events.js'
import { isPlain } from './identity.js'
import {
  checkRetry,
  checkTimeout,
  copyOf,
  type Fetch,
  finished,
  letGo,
  passOn,
  type Retry,
  send,
} from './network.js'
import { fillPath, type Params } from './path.js'
import { memoryStore, type Store, type StoreFill } from './store.js'
import { createTurns, type Turns, Unsent } from './turns.js'

type HeaderValues =
  | Headers
  | readonly (readonly [string, string])[]
  | Record<string, string | number | boolean | null | undefined>

/** An object, a `Headers`, pairs, or a function that gives one of them. In an object, `null` takes a header out. */
export type HeadersSource =
  HeaderValues | (() => HeaderValues | undefined | PromiseLike<HeaderValues | undefined>)

/** `undefined` and `null` values are left out, an array repeats the name. */
export type Query = Record<string, unknown>

type OneOrMore<T> = T | readonly T[]

/** Runs before a request, and may give another `Request`. */
export type RequestHook = (context: {
  /** The request that is about to be sent. */
  request: Request
  /** The options of the call. */
  options: FetchOptions
  // biome-ignore lint/suspicious/noConfusingVoidType: a hook that returns nothing is the usual one
}) => Request | undefined | void | PromiseLike<Request | undefined | void>

/** Runs with every answer of the server, and may give another `Response`. */
export type ResponseHook = (context: {
  /** The request of the call. */
  request: Request
  /** The answer. */
  response: Response
  /** Whether it is from the cache. */
  cached: boolean
  /** Whether it is past its `staleTime`. */
  stale: boolean
  /** The options of the call. */
  options: FetchOptions
  // biome-ignore lint/suspicious/noConfusingVoidType: a hook that returns nothing is the usual one
}) => Response | undefined | void | PromiseLike<Response | undefined | void>

/** Runs on a failure, and cannot change it: `onError: ({ error }) => log(error)`. */
export type ErrorHook = (context: {
  /** The request that failed. */
  request: Request
  /** What the call throws. */
  error: unknown
  /** The options of the call. */
  options: FetchOptions
}) => void | PromiseLike<void>

/**
 * Signs in again after a `401`. It runs once for all the calls that got one, and each of them is
 * then built again, so that `headers` gives the new credential, and sent once more. Give `false`
 * to send nothing again.
 */
export type UnauthorizedHook = (context: {
  /** The request that got a `401`. */
  request: Request
  /** A copy of the `401`, which may be read until the hook ends. */
  response: Response
  /** The options of the call. */
  options: FetchOptions
}) => unknown

/** The options of a client and of a call. Every other field of `RequestInit` goes to `fetch`. */
export interface FetchOptions extends Omit<RequestInit, 'headers' | 'body' | 'cache' | 'dispatcher'> {
  /** Node's (undici's) way to say how to connect: a proxy, a keep-alive agent. It goes to `fetch`. */
  dispatcher?: unknown
  /** Relative URLs are joined to it. In a browser, the page's origin otherwise. */
  baseURL?: string | URL
  /** Headers, or a function that gives them: `headers: async () => ({ authorization: await token() })`. */
  headers?: HeadersSource
  /** Added to the URL: `query: { page: 2 }`. */
  query?: Query
  /**
   * Writes the query, for an API that reads it in its own way, such as `role=admin,editor`. It gets what
   * is given of `query`, without `undefined` and `null`, and gives the text after the `?`, or
   * `URLSearchParams`. What a text has in its names and values it encodes itself. The key of a call is made of
   * the URL, so a server and a browser that share answers write it in the same way.
   */
  writeQuery?: (query: Query) => string | URLSearchParams
  /**
   * The values of `{id}` and the like in a URL that is a string: `/todos/{id}` with `{ id: 7 }` is
   * `/todos/7`. An option of a call: it is not merged with the client's.
   */
  params?: Params
  /**
   * A plain object or an array is sent as JSON, and a plain object with a `File` or a `Blob` in it
   * as `multipart/form-data`. Anything `fetch` takes passes through.
   */
  body?: BodyInit | object | null
  /** The function that makes the request. */
  fetch?: Fetch
  /** Milliseconds for one attempt. */
  timeout?: number
  /** How often a failed call is made again, `0` by default: `retry: 2`. */
  retry?: Retry
  /** The cache of the call: `false`, `true`, its options, or one of `fetch`'s strings. */
  cache?: CacheSetting
  /** What a write drops: at and below its path and its parent's lists, nothing, or a list. */
  invalidates?: 'auto' | false | readonly Invalidation[]
  /**
   * Gives each write an id of its own, in the header `x-getby-write` or the one named here, so
   * that the server can put it into the event it sends for the write: `followChanges` with its
   * `writeId`, or `api.invalidate(target, { writeId })`, then leaves out what the write has dropped
   * itself. Only a write to the origin of the client's `baseURL`, or of the page, carries it.
   */
  writeId?: boolean | string
  /**
   * `'wait'`: a call that is made while the browser is offline waits until it is online, and is sent
   * then, with the headers of that moment. Otherwise it fails at once. A page that is closed loses
   * what waits. `api.cancelWaiting()` ends it, such as when the visitor signs out.
   */
  offline?: 'wait' | 'fail'
  /**
   * The name of a line: calls with the same one are sent one after another, each when the one before
   * it has ended, also when that one failed. For writes that save while the user types. For a call
   * alone, not for a client.
   */
  order?: string
  /** Runs before a request, and may give another: `onRequest: ({ request }) => { ... }`. */
  onRequest?: OneOrMore<RequestHook>
  /** Runs with every answer of the server, and may give another. */
  onResponse?: OneOrMore<ResponseHook>
  /** Runs on a failure: `onError: ({ error }) => log(error)`. */
  onError?: OneOrMore<ErrorHook>
  /**
   * Runs on a `401`, such as to refresh a token. A request made inside it needs
   * `onUnauthorized: false`, or its own `401` would wait for itself. Not for a body that can be
   * read only once, such as a stream.
   */
  onUnauthorized?: UnauthorizedHook | false
  /**
   * Makes what `api.fetch` rejects with (a failure of the network, a time limit, an abort) into
   * another error. `onError` gets what it returns. A call that gives data has its own rule: see
   * `mapError` of `ClientOptions`.
   */
  mapError?: (error: unknown, request: Request) => unknown
}

/** An answer written by hand. */
export interface Answer {
  body: string
  /** 200 when left out. */
  status?: number
  statusText?: string
  /** Without a `content-type`, the body is plain text. */
  headers?: HeadersInit
}

/** What is kept for a call. */
export interface Peeked {
  entry: Entry
  /** A new `Response` made from the entry, as the `onResponse` hooks gave it, or as it was written by hand. */
  response: Response
  /** Older than the `staleTime` of the call, or stored without one of its `tags`. */
  stale: boolean
  storedAt: number
  key: string
  tags: readonly string[]
}

/** Where a call is kept: its key, and the tags that a drop names. */
export interface Place {
  /** The key of the call in the store. */
  key: string
  /** The names that a drop of it uses. */
  tags: readonly string[]
  /** The URL of the request. */
  url: string
}

/**
 * Where a call is or would be kept. The tags are those a drop names, also for a call that is not
 * cached, so that what shows it can still hear that it is old. No `key`: it is not cached.
 */
export interface Whereabouts {
  /** The full URL of the call. */
  url: string
  /** The names that a drop of it uses. */
  tags: readonly string[]
  /** Its key in the store, when the call is one that is cached. */
  key?: string
  /** Whose answer it is, when the call is cached and has a `scope`. */
  scope?: string
}

/** The options of `api.invalidate(target, { writeId })`. */
export interface InvalidateOptions {
  /**
   * The id of the write that an event of the server speaks of, as the server copied it from the
   * header of the write. When it is a write of this client, what the write dropped itself is left
   * out: it was asked for again then. Any other id, or none, drops all.
   */
  writeId?: string | null | undefined
}

/** What names a call: a URL, or a `Request`. */
export type FetchInput = string | URL | Request

/** What `put` wrote. */
export interface Written {
  entry: Entry
  key: string
  tags: readonly string[]
  scope?: string | undefined
  apart: boolean
}

export interface Fetcher {
  /** The caching fetch. A status of 400 or above is a `Response`, as with `fetch`. */
  fetch(input: FetchInput, init?: FetchOptions): Promise<Response>
  /**
   * Drops a path and everything below it, `{ exact }`, `{ tags }`, a list of them, or everything.
   * With the `writeId` of an event: less what that write of this client has dropped itself.
   */
  invalidate(target?: Invalidation | readonly Invalidation[], options?: InvalidateOptions): Promise<void>
  /**
   * What is kept for a call, however old. It never makes a request. The `onRequest` hooks run, since
   * they may change where the call is kept. `onResponse` runs on an answer of the server, not on one
   * written by hand, and `onError` when that one throws.
   */
  peek(input: FetchInput, init?: FetchOptions): Promise<Peeked | undefined>
  /**
   * Writes an answer by hand, as a caller is to get it: the `onResponse` hooks do not run on it.
   * The `onRequest` hooks run, as for a call. False when the call is not one that is cached.
   */
  set(input: FetchInput, answer: Answer, init?: FetchOptions): Promise<boolean>
  /** As `set`. It gives the entry it wrote and where, or nothing when the call is not one that is cached. */
  put(input: FetchInput, answer: Answer, init?: FetchOptions): Promise<Written | undefined>
  /**
   * The key and the tags a call has in the cache, or nothing when it is not one that is cached.
   * The `onRequest` hooks run, as for a call.
   */
  keyOf(input: FetchInput, init?: FetchOptions): Promise<Place | undefined>
  /** As `keyOf`, with the URL and the tags of a call that is not cached too. */
  where(input: FetchInput, init?: FetchOptions): Promise<Whereabouts>
  /**
   * A `Response` made from an entry, such as that of a `set` event, as the `onResponse` hooks give
   * it. An entry written by hand is given as it is.
   */
  answer(entry: Entry, init?: FetchOptions): Promise<Response>
  /** How many drops there were, in this client and those made with `create()`. */
  drops(): number
  /**
   * How many drops have begun, and when the last one did. A drop takes as long as the store does:
   * what is written back or taken from a page in that time may be from before it.
   */
  begun(): { count: number; at: number | undefined }
  /**
   * Runs the `update` of a write: what is written by hand until it has ended is what the drop of this
   * write leaves. Of two that run at once neither can tell what is its own, and both leave nothing
   * that was written then.
   */
  patched(update: () => unknown): Promise<Patch>
  /** Of a patch whose write drops nothing: nothing is left to do for it. */
  settle(patch: Patch): void
  /** Lets go of an answer that cannot be parsed, unless a newer one is kept by now: the next call asks. */
  spoil(key: string, entry: Entry): Promise<void>
  /** The `update` that a write by hand belongs to now. */
  patching(): Patch | undefined
  /**
   * Ends every call that is not sent yet because it waits for the network (`offline: 'wait'`) or for
   * its turn (`order`), of this client and those made with `create()`. Each rejects with an
   * `AbortError`. A call that was sent goes on.
   */
  cancelWaiting(): void
  /** The events since `from`, for who follows them without listening. */
  changes(from?: number): Changes
  /**
   * The method and the URL of a call, at once: no header, no hook and no key is worked out. A URL
   * of the client's own origin is given as its path, so that it is the same text on a server and
   * in the browser. It throws where the call would, for a URL that cannot be resolved.
   */
  address(input: string | URL, init?: FetchOptions): { method: string; url: string; href: string }
  /**
   * For how long the answer of a call is kept, in milliseconds: the larger of its `staleTime` and
   * its `gcTime`. At once, as `address`: no hook runs.
   */
  lifetime(init?: FetchOptions): number
  /**
   * For how long an answer with these headers is fresh for a call, in milliseconds from when it was
   * stored. 0 for a call that asks the server whatever is kept.
   */
  freshFor(headers: Entry['headers'], init?: FetchOptions): number
  /**
   * The `scope` of a call as it is now, at once: nothing when it has none. False when it cannot be
   * known at once: the `scope` is a function that takes the request, gives a promise or throws.
   * No hook runs.
   */
  scopeNow(init?: FetchOptions): string | undefined | false
  /** What every key and every name of a drop begins with. */
  readonly namespace: string
  /** The tags of what is known by these names alone, as a drop names them. */
  tagged(tags: readonly Tag[] | undefined): string[]
  /** The store may hold the answers of many visitors: not a browser, and no `shared: false`. */
  readonly shared: boolean
  /** `set` and `invalidate` events of this client and of those made with `create()`. */
  subscribe(listener: Listener): () => void
  /** Runs the `onError` hooks of the client and of `init`, for an error the layer above makes. */
  report(request: Request, error: unknown, init?: FetchOptions): Promise<void>
  /** The switch of the cache stage, for this client and those made with `create()`. */
  readonly cache: { enabled: boolean }
  /** The same store, events and switch, with these defaults over the present ones. */
  create(defaults?: FetchOptions): Fetcher
  /** Drops these names of the store, as they are: what another tab dropped. */
  drop(tags: readonly string[]): Promise<void>
}

/**
 * In the options of a call with `reload`, for the layers above and not for apps: a request of its key
 * that runs already will do. A query that asks by itself has it, so that several queries of one
 * address send one request. A `reload` that somebody asked for has a request that began after it.
 */
export const JOINS = Symbol('getby.joins')

/**
 * In the options of a write, for the client alone: its drop is left to who sent it, and is in the
 * `cacheInfo` of the answer. The `update` of the write comes before it, with the parsed answer.
 */
export const LATER = Symbol('getby.later')

/**
 * In the options of a call with `order`, for the client alone: resolves when the call has ended, with
 * its body read and its `update` run. The next one of the line waits for that.
 */
export const UNTIL = Symbol('getby.until')
interface Until {
  [UNTIL]?: Promise<void>
}

/**
 * In the defaults of a client that is given to a fetcher: hears the tags of each read that is made with
 * it. Its `cache` does not turn on a cache that is off, as that of a call does not.
 */
export const WITHIN = Symbol('getby.within')

/** Hears the tags of a read. */
export type Within = (tags: readonly string[]) => void

/** The names that are options of getby and not fields of `RequestInit`. */
const OWN = [
  'baseURL',
  'headers',
  'query',
  'writeQuery',
  'params',
  'body',
  'fetch',
  'timeout',
  'retry',
  'cache',
  'invalidates',
  'writeId',
  'offline',
  'order',
  'onRequest',
  'onResponse',
  'onError',
  'onUnauthorized',
  'mapError',
  // Of the parsed client, above this layer.
  'responseType',
  'parseJson',
  'ignoreResponseError',
  'update',
]

/** The fields of `RequestInit` that a `Request` keeps. Any other one is given to `fetch` beside it. */
const KEPT = [
  'method',
  'mode',
  'credentials',
  'redirect',
  'referrer',
  'referrerPolicy',
  'integrity',
  'keepalive',
  'signal',
  'window',
  'duplex',
]

/** What the client and those made from it share. */
interface Family {
  store: Store
  namespace: string
  shared: boolean
  maxBodySize: number
  /** The `fetch` of the first client. Another one may add credentials that cannot be seen. */
  fetch: Fetch | undefined
  /** The store was made for this client. One that was given may be read by a client of another visitor. */
  own: boolean
  events: Events
  flights: Map<string, Flight>
  switch: { enabled: boolean }
  /** By the hook: how often it has signed in again, and the run that is under way. */
  renewals: WeakMap<UnauthorizedHook, Renewal>
  /** The writes that were sent with an id, by the id, the oldest first. */
  writes: Map<string, Write>
  /** The writes by hand that are not stored yet. */
  puts: Set<Put>
  /** The `update` functions that run now. */
  patches: Set<Patch>
  /** Those whose drop has not ended yet: another change may come before it. */
  open: Set<Patch>
  turns: Turns
}

/** A write by hand that is not stored yet: a drop after it waits for it, and then drops it too. */
interface Put {
  done: Promise<Written | undefined>
  /** Which answers the drops that waited in vain have made old. */
  old: ((tags: readonly string[]) => boolean)[]
  /** A drop has waited for it in vain: no other one does. */
  late?: boolean
}

/** What a drop is told beside its tags. */
interface Dropping {
  /**
   * What another drop has dropped after the same change. What has one of these was asked for again
   * since: its request stays, and the store is told to keep it.
   */
  except?: readonly string[]
  /** What the event names, when the other drop took a part of it from the store already. */
  said?: readonly string[]
  /** See the event. */
  gone?: readonly string[] | undefined
  patch?: Patch | undefined
}

/** For how long a drop waits for the writes by hand before it, in milliseconds. */
const PUT_WAIT = 1000

/**
 * A write that was sent with an id. Its answer drops, and so does the event that the server sends
 * for it: the one that comes second leaves out what the first has dropped.
 */
interface Write {
  /**
   * The drop that came first, and when. `done` ends when the store has dropped it, with false when
   * it failed: the second waits for it, and drops all of its own then.
   */
  first?: { by: 'write' | 'event'; tags: readonly string[]; at: number; done: Promise<boolean> }
}

/** The header of the id of a write, unless `writeId` names another. */
const WRITE_HEADER = 'x-getby-write'
/** How many writes are remembered. One that is forgotten is dropped twice, as without an id. */
const MAX_WRITES = 100
/** How long after its answer the event of a write is still taken for its own. */
const WRITE_HEARD = 60_000

/** An id that nobody can guess: an event of another write with it would be left out. */
function newId(): string {
  const bytes = new Uint8Array(12)
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes)
  else for (let index = 0; index < bytes.length; index++) bytes[index] = Math.floor(Math.random() * 256)
  return hexOf(bytes)
}

interface Renewal {
  count: number
  running: Promise<boolean> | undefined
}

/** A request that runs for a key, and what its callers get. It never rejects. */
interface Flight {
  tags: readonly string[]
  /** The names of `tags` its answer is stored with. */
  names: readonly string[]
  /** A `set` or a drop happened since it started: no new caller joins it, and it sends no event. */
  old: boolean
  /** How many callers wait for it, besides the one who started it. */
  waiting: number
  promise: Promise<Outcome>
}

type Outcome =
  // `gone`: a `304` gave what was kept and said that it may not be kept. It is the starter's alone.
  | { type: 'entry'; entry: Entry; cached: boolean; gone?: boolean }
  // `spare` is a copy of a `401` for those who waited, when there are any: they sign in again with
  // the starter.
  | { type: 'live'; response: Response; spare?: Response }
  | { type: 'failed'; error: unknown; aborted: boolean }

interface Result {
  response: Response
  cached: boolean
  stale: boolean
  storedAt: number | undefined
  entry?: Entry
  /** Where the entry is kept. */
  located?: Located
}

interface Resolved {
  options: FetchOptions
  headers: (HeadersSource | undefined)[]
  hooks: { onRequest: RequestHook[]; onResponse: ResponseHook[]; onError: ErrorHook[] }
  /** For each layer, those of the client first: how many `onRequest` hooks there are up to it, and the `credentials`. */
  layers: { hooks: number; credentials: RequestCredentials | undefined }[]
  /** The layer that says whose the answer is, with its `scope` or its `key`, and the one that gave the `fetch`. */
  said: { scope: number; key: number; fetch: number }
  cache: {
    on: boolean
    mode: RequestCache | undefined
    /** With the names of `tags` as an entry has them. */
    options: Omit<CacheOptions, 'tags'> & { tags?: readonly string[] | undefined }
    explicit: boolean
  }
  /** See `JOINS`. */
  joins: boolean
  /** Who hears the tags of the call, when it reads. */
  within: Within[]
  /** See `LATER`. */
  later: boolean
  /** The `invalidates` of the call itself: all that a `POST` which reads drops. */
  drops?: FetchOptions['invalidates']
}

/** What is known of the body of a built request. */
interface Body {
  /** The text, when it was a string, a `URLSearchParams` or made JSON here. */
  text: string | undefined
  /** False when the body can be read only once, as a stream. */
  replayable: boolean
}

/** A built request, and what is known of it. */
interface Built {
  request: Request
  body: Body
  /**
   * The last layer that changed the credentials: 0 is the first client, then one for each `create()`,
   * and one that is not the client's is the call, which was sent as another than the client is.
   */
  as: number
}

/** Gives an error to the `onError` hooks. */
type Report = (error: unknown, ofStore?: boolean) => Promise<void>

interface Located extends Place {
  ttl: number
  scope: string | undefined
  apart: boolean
  /** The names of `tags`. */
  names: readonly string[]
}

const list = <T>(value: OneOrMore<T> | undefined): T[] =>
  value === undefined ? [] : Array.isArray(value) ? [...(value as readonly T[])] : [value as T]

export const isRead = (method: string) => method === 'GET' || method === 'HEAD'

/** The statuses of a server that is down, which `staleIfError` answers with what is kept (RFC 5861). */
const isDown = (response: Response) => [500, 502, 503, 504].includes(response.status)

/** What is sent as JSON. */
const isJson = (value: object) => Array.isArray(value) || isPlain(value)

/**
 * The options of a call: each layer over the one before. Headers, hooks and the query are merged,
 * and so are the `vary` and the `tags` of the cache.
 */
function resolve(layers: readonly FetchOptions[], init?: FetchOptions, from?: Request): Resolved {
  const options: Record<string, unknown> = {}
  const resolved: Resolved = {
    options: options as FetchOptions,
    headers: [],
    hooks: { onRequest: [], onResponse: [], onError: [] },
    layers: [],
    said: { scope: 0, key: 0, fetch: 0 },
    cache: { on: true, mode: undefined, options: {}, explicit: false },
    joins: init !== undefined && JOINS in init,
    within: [],
    later: init !== undefined && LATER in init,
  }
  let query: Query | undefined
  /** A fetcher that asks the server: no call inside says otherwise. */
  let anew = false
  const add = (layer: FetchOptions, call: boolean) => {
    for (const [name, value] of Object.entries(layer)) if (value !== undefined) options[name] = value
    resolved.headers.push(layer.headers)
    if (layer.query) query = { ...query, ...layer.query }
    resolved.hooks.onRequest.push(...list(layer.onRequest))
    resolved.hooks.onResponse.push(...list(layer.onResponse))
    resolved.hooks.onError.push(...list(layer.onError))
    const at = resolved.layers.length
    resolved.layers.push({
      hooks: resolved.hooks.onRequest.length,
      credentials: resolved.options.credentials,
    })
    if (layer.fetch) resolved.said.fetch = at
    if (call && layer.invalidates !== undefined) resolved.drops = layer.invalidates
    const { cache } = resolved
    const within = (layer as { [WITHIN]?: Within })[WITHIN]
    if (within) resolved.within.push(within)
    const setting = layer.cache
    if (setting === undefined) return
    if (typeof setting === 'string') cache.mode = setting === 'default' ? undefined : setting
    // Also where the cache stays off: a call that asks for it says that it reads.
    if (call) cache.explicit = setting === true || typeof setting === 'object'
    if (typeof setting === 'object') {
      if (setting.scope !== undefined) resolved.said.scope = at
      if (setting.key !== undefined) resolved.said.key = at
    }
    // A client with `cache: false` stays off whatever a call says.
    if ((call || within) && !cache.on) return
    cache.on = setting !== false
    if (typeof setting === 'object') {
      if (within && setting.mode === 'reload') anew = true
      for (const [name, value] of Object.entries(setting)) {
        // It says nothing: the `no-store` of a client stays.
        if (value === undefined) continue
        // A client that stores nothing stores nothing in a fetcher either.
        if (name === 'mode' && within && cache.mode === 'no-store') continue
        if (name === 'mode') cache.mode = value === 'default' ? undefined : (value as RequestCache)
        // `shared` can only be made true: `false` would turn the safety rule off.
        else if (name === 'vary' || name === 'tags') {
          // Joined with those of the layers before: a call cannot take a header out of the key.
          const names = name === 'tags' ? tagNames(setting.tags) : setting.vary
          cache.options[name] = joinNames(cache.options[name], names)
        } else if (!(name === 'shared' && !value)) {
          ;(cache.options as Record<string, unknown>)[name] = value
        }
      }
    }
  }
  for (const layer of layers) add(layer, false)
  // The headers of a `Request` are over the client's and under those of `init`, as with `fetch`.
  if (from) add({ headers: from.headers }, true)
  if (init) add(init, true)
  if (anew && resolved.cache.mode !== 'no-store') resolved.cache.mode = 'reload'
  if (query) options.query = query
  delete options.headers
  return resolved
}

function addHeaders(to: Headers, from: HeaderValues | undefined): void {
  if (!from) return
  if (from instanceof Headers) from.forEach((value, name) => void to.set(name, value))
  else if (Array.isArray(from)) for (const [name, value] of from as [string, string][]) to.set(name, value)
  else {
    for (const [name, value] of Object.entries(from)) {
      if (value === null) to.delete(name)
      else if (value !== undefined) to.set(name, String(value))
    }
  }
}

/** The headers of `second` over those of `first`, as one source. Two plain objects stay one. */
export function joinHeaders(
  first: HeadersSource | undefined,
  second: HeadersSource | undefined,
): HeadersSource | undefined {
  if (!first || !second) return second ?? first
  const plain = (value: HeadersSource) =>
    typeof value === 'object' && !(value instanceof Headers) && isPlain(value)
  if (plain(first) && plain(second)) return { ...(first as object), ...(second as object) }
  return async () => {
    const headers = new Headers()
    for (const source of [first, second]) {
      addHeaders(headers, typeof source === 'function' ? await source() : source)
    }
    return headers
  }
}

const ABSOLUTE = /^[a-z][a-z\d+.-]*:/i

/** The types refuse a function too. Without them its source text would become a part of the path. */
export function refuseFunction(baseURL: unknown): void {
  if (typeof baseURL !== 'function') return
  throw new TypeError(
    'getby: `baseURL` is a text or a `URL`, not a function. Where it depends on the call, give it with the call.',
  )
}

/**
 * A path is joined to the base, so that `/users` on `https://host/api` is `https://host/api/users`.
 * `//host/x` is a path too: a path that a visitor wrote must not lead to another host, with the
 * headers of the client. Another host is written with its scheme.
 */
function resolveUrl(input: string | URL, baseURL: string | URL | undefined): URL {
  if (input instanceof URL) return new URL(input)
  if (ABSOLUTE.test(input)) return new URL(input)
  const location = (globalThis as { location?: { origin: string; href: string } }).location
  refuseFunction(baseURL)
  const base = baseURL ?? location?.origin
  if (base === undefined) {
    throw new TypeError(
      `getby: "${input}" is a relative URL, and there is no \`baseURL\` to resolve it against.`,
    )
  }
  let root: URL
  try {
    root = new URL(String(base), location?.href)
  } catch {
    throw new TypeError(
      `getby: the \`baseURL\` "${base}" is no whole URL, and there is no page to resolve it against.`,
    )
  }
  const folder = root.origin + root.pathname.replace(/\/+$/, '')
  if (input === '' || input.startsWith('?') || input.startsWith('#'))
    return new URL((folder || root.origin) + input)
  return new URL(`${folder}/${input.replace(/^\/+/, '')}`)
}

/** The URL of a call with `params` in its `{name}`. Only a string has such places. */
function placed<T extends FetchInput>(input: T, params: Params | undefined): T {
  if (typeof input === 'string') return fillPath(input, params) as T
  if (params !== undefined) {
    throw new TypeError(
      'getby: `params` fills the {name} of a URL that is a string, not of a `URL` or a `Request`.',
    )
  }
  return input
}

/**
 * A value of `query` as text. As in a form: a date is its ISO text, which is the same on a server
 * and in every browser, and an object is JSON.
 */
const queryText = (value: unknown): string =>
  value instanceof Date
    ? value.toISOString()
    : typeof value === 'object' && value !== null && isJson(value)
      ? JSON.stringify(value)
      : String(value)

function addQuery(url: URL, { query, writeQuery }: FetchOptions): void {
  if (writeQuery) {
    const is = (value: unknown) => value !== undefined && value !== null
    const given = Object.entries(query ?? {})
      .map(([name, value]) => [name, Array.isArray(value) ? value.filter(is) : value] as const)
      .filter(([, value]) => (Array.isArray(value) ? value.length : is(value)))
    if (!given.length) return
    const text = String(writeQuery(Object.fromEntries(given))).replace(/^[?&]/, '')
    if (text) url.search += `${url.search ? '&' : '?'}${text}`
    return
  }
  for (const [name, value] of Object.entries(query ?? {})) {
    for (const one of Array.isArray(value) ? value : [value]) {
      if (one !== undefined && one !== null) url.searchParams.append(name, queryText(one))
    }
  }
}

/** The `scope` of this moment, or `false` when it is not known at once. */
function scopeOf({ cache }: Resolved): string | false | undefined {
  const { scope } = cache.options
  if (typeof scope !== 'function') return scope || undefined
  // One that takes the request reads it, and there is none here.
  if (scope.length > 0) return false
  try {
    const now = (scope as () => unknown)()
    if (typeof now === 'string' || now === undefined) return now || undefined
    // A promise: its failure is the call's to hear, not this question's.
    if (typeof (now as PromiseLike<unknown> | null)?.then === 'function') {
      ;(now as PromiseLike<unknown>).then(undefined, () => {})
    }
    return false
  } catch {
    return false
  }
}

/** What `fetch` takes as a body, besides text, `URLSearchParams` and a stream. */
const BODIES = new Set(['ArrayBuffer', 'SharedArrayBuffer', 'Blob', 'File', 'FormData'])

/** Whether `fetch` knows what to send for this object. One of another realm, as of a frame, counts too. */
const isBody = (value: object): boolean =>
  ArrayBuffer.isView(value) ||
  BODIES.has(Object.prototype.toString.call(value).slice(8, -1)) ||
  // Node sends what can be read in parts, such as a stream of its own.
  Symbol.asyncIterator in value

const isBlob = (value: unknown): value is Blob => typeof Blob !== 'undefined' && value instanceof Blob

/**
 * A plain object with a file in it, as a form: the field names are the object's, a list is one
 * field several times, a date is its ISO text, and a nested object is JSON in its field. The same
 * as Hino's client makes. Nothing, when there is no file in it.
 */
function formOf(body: object): FormData | undefined {
  if (Array.isArray(body) || !isPlain(body)) return undefined
  const entries = Object.entries(body)
  if (!entries.some(([, value]) => isBlob(value) || (Array.isArray(value) && value.some(isBlob)))) {
    return undefined
  }
  const form = new FormData()
  for (const [name, value] of entries) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item === undefined || item === null) continue
      if (isBlob(item)) form.append(name, item)
      else if (item instanceof Date) form.append(name, item.toISOString())
      else form.append(name, typeof item === 'object' ? JSON.stringify(item) : String(item))
    }
  }
  return form
}

/** A body as it is now, for a call that is sent later: an object that becomes JSON or a form is copied. */
function taken(body: FetchOptions['body']): FetchOptions['body'] {
  if (typeof body !== 'object' || body === null) return body
  if (body instanceof URLSearchParams) return new URLSearchParams(body)
  if (formOf(body)) {
    // Not the form itself: who makes it of an object also leaves the `content-type` to `fetch`.
    const one = (value: unknown) =>
      typeof value !== 'object' || value === null || isBlob(value)
        ? value
        : value instanceof Date
          ? new Date(value)
          : JSON.parse(JSON.stringify(value) ?? 'null')
    const fields = Object.entries(body).map(([name, value]) => [
      name,
      Array.isArray(value) ? value.map(one) : one(value),
    ])
    return Object.fromEntries(fields)
  }
  if (!isJson(body) && typeof (body as { toJSON?: unknown }).toJSON !== 'function') return body
  const copy: unknown = JSON.parse(JSON.stringify(body) ?? 'null')
  return typeof copy === 'object' && copy !== null ? copy : { toJSON: () => copy }
}

/** The fields of the options that a `Request` would drop, such as `dispatcher`, or nothing. */
function extrasOf(options: FetchOptions): Record<string, unknown> | undefined {
  const extras = Object.entries(options).filter(([name]) => !OWN.includes(name) && !KEPT.includes(name))
  return extras.length > 0 ? Object.fromEntries(extras) : undefined
}

/** As whom a request is sent, as text. */
const sentAs = (credentials: RequestCredentials | undefined, headers: Headers) =>
  `${credentials ?? 'same-origin'}\n${credentialsOf(headers)}`

/** Step 1 without the hooks: the `Request` of a call. */
async function build(input: FetchInput, resolved: Resolved, own: number): Promise<Built> {
  const { options } = resolved
  const at = placed(input, options.params)
  const from = at instanceof Request ? at : undefined
  const url = from ? new URL(from.url) : resolveUrl(at as string | URL, options.baseURL)
  const before = url.href
  addQuery(url, options)

  const headers = new Headers()
  let as = 0
  let last: string | undefined
  for (const [index, source] of resolved.headers.entries()) {
    addHeaders(headers, typeof source === 'function' ? await source() : source)
    const { credentials } = resolved.layers[index]!
    // Those of a `Request` are the call's, where nothing else says them.
    const now = sentAs(credentials ?? (index < own ? undefined : from?.credentials), headers)
    if (last !== undefined && now !== last) as = index
    last = now
  }

  const init: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(options)) if (!OWN.includes(name)) init[name] = value
  // `fetch` writes only some methods in capitals itself, and `patch` is not one of them.
  init.method = (options.method ?? from?.method ?? 'GET').toUpperCase()
  init.headers = headers
  // `only-if-cached` is answered here: a `Request` takes it only for a call of the page's own origin.
  if (resolved.cache.mode && resolved.cache.mode !== 'only-if-cached') init.cache = resolved.cache.mode

  const body: Body = { text: undefined, replayable: true }
  const given = options.body
  const form = typeof given === 'object' && given !== null ? formOf(given) : undefined
  if (form) {
    // `fetch` writes the content type, with the boundary between the fields.
    headers.delete('content-type')
    init.body = form
  } else if (given !== undefined && given !== null) {
    if (typeof given === 'string') body.text = given
    else if (given instanceof URLSearchParams) body.text = given.toString()
    else if (isJson(given) || typeof (given as { toJSON?: unknown }).toJSON === 'function') {
      body.text = JSON.stringify(given)
      if (!headers.has('content-type')) headers.set('content-type', 'application/json')
    } else if (given instanceof ReadableStream) {
      body.replayable = false
      init.duplex ??= 'half'
    } else if (!isBody(given)) {
      // `fetch` would send the text `[object Object]` for it.
      throw new TypeError(
        `getby: the body is an instance of ${given.constructor?.name || 'a class'}, which is not sent as JSON ` +
          'and is no body of `fetch`. Give a plain object or an array, or give the class a `toJSON()`.',
      )
    }
    init.body = body.text !== undefined && !(given instanceof URLSearchParams) ? body.text : given
  } else if (from?.body) {
    // What it was made from is not known any more: it is a stream now.
    body.replayable = false
  }

  if (!from) return { request: new Request(url, init as RequestInit), body, as }
  if (url.href === before) return { request: new Request(from, init as RequestInit), body, as }
  // The query changed the URL, and a `Request` cannot be given another: its fields are copied.
  const copy: Record<string, unknown> = {
    signal: from.signal,
    credentials: from.credentials,
    redirect: from.redirect,
    integrity: from.integrity,
    keepalive: from.keepalive,
    referrerPolicy: from.referrerPolicy,
  }
  if (from.mode !== 'navigate') copy.mode = from.mode
  if (from.body && init.body === undefined) {
    copy.body = from.body
    copy.duplex = 'half'
  }
  return { request: new Request(url, { ...copy, ...init } as RequestInit), body, as }
}

/**
 * The text of a body of at most `max` characters. A longer one is given back as an answer that is
 * still to be read, with what was read of it first, so that it is not held in memory whole.
 */
async function textUpTo(response: Response, max: number): Promise<string | Response> {
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  const read: Uint8Array[] = []
  let text = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return text + decoder.decode()
    read.push(value)
    text += decoder.decode(value, { stream: true })
    if (text.length > max) break
  }
  const rest = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const first = read.shift()
      if (first) return controller.enqueue(first)
      const { done, value } = await reader.read()
      if (done) controller.close()
      else controller.enqueue(value)
    },
    cancel: (reason) => reader.cancel(reason),
  })
  const { status, statusText, headers } = response
  const whole = new Response(rest, { status, statusText, headers })
  // The time limit goes on until the rest is read.
  passOn(response, whole)
  return whole
}

/** What one who waited gets of a `401`: a copy of the spare, and the last of them the spare itself. */
function spareOf(flight: Flight, outcome: Outcome): Response | undefined {
  if (outcome.type !== 'live' || !outcome.spare) return undefined
  return --flight.waiting > 0 ? copyOf(outcome.spare) : outcome.spare
}

/** Waits for a request another caller started, and stops waiting when this caller aborts. */
function until<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

async function reportTo(
  hooks: readonly ErrorHook[],
  request: Request,
  error: unknown,
  options: FetchOptions,
) {
  for (const hook of hooks) {
    try {
      await hook({ request, error, options })
    } catch (failure) {
      // A hook that only looks must not change what the call gives.
      console.error(failure)
    }
  }
}

/**
 * The lowest layer: a `fetch` with the cache, the shared requests, the time limit and the retries
 * of its options, and the functions that read, write and drop what is kept.
 */
/** A server that is taken for a browser is told so once. */
let warned = false

export function createFetcher(options: FetchOptions = {}): Fetcher {
  const cache = typeof options.cache === 'object' ? options.cache : {}
  if (!warned && cache.shared === undefined && options.cache !== false && serverWithPage()) {
    warned = true
    console.warn(
      "getby: a `window` and a `document` are defined, so this client counts as one visitor's. " +
        'On a server say `cache: { shared: true }`, otherwise `shared: false`.',
    )
  }
  const family: Family = {
    store: cache.store ?? memoryStore(),
    namespace: cache.namespace ?? NAMESPACE,
    shared: cache.shared ?? !inBrowser(),
    maxBodySize: cache.maxBodySize ?? MAX_BODY_SIZE,
    fetch: options.fetch,
    own: cache.store === undefined,
    events: createEvents(),
    flights: new Map(),
    switch: { enabled: true },
    renewals: new WeakMap(),
    turns: createTurns(),
    writes: new Map(),
    puts: new Set(),
    patches: new Set(),
    open: new Set(),
  }
  return make(family, [options])
}

function make(family: Family, layers: readonly FetchOptions[]): Fetcher {
  refuseFunction(layers.at(-1)?.baseURL)
  // All the calls of a client in one line: one that a hook makes would wait for the call it runs in.
  if (layers.at(-1)?.order !== undefined) {
    throw new TypeError('getby: `order` is an option of a call, and not of a client.')
  }
  const { store, namespace, events, flights, writes, puts, patches, open, turns } = family

  const stageOn = (resolved: Resolved) =>
    resolved.cache.on && resolved.cache.mode !== 'no-store' && family.switch.enabled

  /** The options of a call, with the `cache` string of a `Request` taken as the call's. */
  const optionsOf = (input: FetchInput, init?: FetchOptions) => {
    const from = input instanceof Request ? input : undefined
    const mode = from && from.cache !== 'default' && init?.cache === undefined ? from.cache : undefined
    return resolve(layers, mode ? { ...init, cache: mode } : init, from)
  }

  /** Whether a `POST` says by its cache options that it reads, as a search does. */
  const readsBy = (method: string, { cache }: Resolved) =>
    method.toUpperCase() === 'POST' && cache.explicit && cache.mode !== 'no-store'

  /** Whoever is there after a wait: a call that was made as one visitor is not sent as another. */
  const sameScope = (resolved: Resolved, before: ReturnType<typeof scopeOf>) => {
    if (before !== false && scopeOf(resolved) !== before) throw new Unsent('the `scope` changed')
  }

  const network = (request: Request, resolved: Resolved, body: Body, waits = true) => {
    const before = scopeOf(resolved)
    const ready = () => turns.online(request.signal)?.then(() => sameScope(resolved, before))
    return send(request, {
      fetch: resolved.options.fetch,
      timeout: resolved.options.timeout,
      retry: resolved.options.retry,
      replayable: body.replayable,
      reads: readsBy(request.method, resolved),
      ready: waits && resolved.options.offline === 'wait' ? ready : undefined,
      extras: extrasOf(resolved.options),
    })
  }

  /** Steps 3 and 4: the key of a request, or nothing when it is not one that is cached. */
  async function locate({ request, body, as }: Built, resolved: Resolved): Promise<Located | undefined> {
    const { options: cache, explicit } = resolved.cache
    const method = request.method.toUpperCase()
    const read = isRead(method)
    // Only a `POST` can be a read by what its call says, as a search is. Any other method is a write
    // whatever its call says: answered from the cache, it would not be sent, and it would drop nothing.
    if (!read && (method !== 'POST' || !explicit || (body.text === undefined && request.body !== null))) {
      return undefined
    }

    const scope = (typeof cache.scope === 'function' ? await cache.scope(request) : cache.scope) || undefined
    const { said } = resolved
    /** Whether a `scope` or a `key` is said by this layer or a later one: one from before is of the account before. */
    const since = (layer: number) =>
      (scope !== undefined && said.scope >= layer) || (Boolean(cache.key) && said.key >= layer)
    if (family.shared || cache.shared === true) {
      const named = scope !== undefined || cache.key
      // The safety rule: one user's answer must never reach another.
      if (!named && hasCredentials(request.headers)) return undefined
      // A `fetch` that was given, such as SvelteKit's `event.fetch`, may add a visitor's cookies unseen.
      // The first client's is trusted only with a store of its own: a store that was given may be
      // that of a client made for each request, and then it is read for the next visitor.
      // A `scope` from before such a `fetch` is of the account before, and none can read what it adds.
      const trusted = resolved.options.fetch === family.fetch && (family.fetch === undefined || family.own)
      if (!trusted && !since(said.fetch)) return undefined
    }

    let hash: string | undefined
    // A `key` of the app's own stands in place of the body.
    if (!read && body.text !== undefined && !cache.key) {
      const text = `${request.headers.get('content-type') ?? ''}\n${body.text}`
      hash = (await hashBody(text)) ?? clearBody(text, family.own && !family.shared && cache.shared !== true)
      if (hash === undefined) return undefined
    }
    // The answer to another account than the first client's, or to nobody, is kept under a key of its
    // own, for the same credentials alone: of a call, and of a client of `create()`, whose function or
    // hook may give each visitor's. A `scope` or a `key` that is said with the credential or after it
    // says whose it is, and so does one that takes the request, where it can read the credential.
    const reads =
      (scope !== undefined && typeof cache.scope === 'function' && cache.scope.length > 0) ||
      (cache.key?.length ?? 0) > 0
    let account: string | undefined
    if (as > 0 && !reads && !since(as)) {
      // The names of `vary` are in the built-in key already, and not in one of the app's own.
      const known = credentialsOf(request.headers, cache.key ? [] : cache.vary)
      const mode = String(request.credentials)
      // `credentials` alone is no secret, and needs no hash.
      account = known === '' ? mode : await hashBody(`${mode}\n${known}`)
      if (account === undefined) return undefined
    }
    const url = new URL(request.url)
    let custom: string | undefined
    if (cache.key) {
      const given: unknown = await cache.key(request)
      // No key: as text it would be one key, `"undefined"`, for every such call. It is not cached.
      if (given === undefined || given === null || given === '') return undefined
      custom = String(given)
    }
    // Not for a `key` of the app's own, which stands in place of the headers too.
    const varied = custom === undefined ? await variedOf(cache.vary, request.headers) : []
    if (!varied) return undefined
    return {
      key: keyOf({
        namespace,
        scope,
        method,
        url,
        varied,
        hash,
        account,
        custom,
      }),
      tags: tagsOf(namespace, url, cache.tags),
      url: request.url,
      ttl: ttlOf(cache.staleTime, cache.gcTime),
      scope,
      apart: as >= layers.length,
      names: [...new Set(cache.tags)],
    }
  }

  /**
   * The place with the names of what is kept there as well. An answer keeps the names it has when
   * a call without them stores it again, so that a drop of one of them still finds it.
   */
  function joined(located: Located, entry: Entry | undefined): Located {
    const more = (entry?.tags ?? []).filter((name) => !located.names.includes(name))
    if (more.length === 0) return located
    const names = [...located.names, ...more]
    return { ...located, names, tags: tagsOf(namespace, new URL(located.url), names) }
  }

  /**
   * Step 9: the `onResponse` hooks. One may give another `Response`. They do not run on an answer
   * that was written by hand: it is what a caller sees already, after the hooks.
   */
  async function answered(response: Response, info: CacheInfo, resolved: Resolved): Promise<Response> {
    const { request, cached, stale } = info
    let given = remember(response, info)
    if (info.entry?.byHand) return given
    // A hook that throws may have put the answer in its error: its body stays, under the time limit.
    for (const hook of resolved.hooks.onResponse) {
      const other = await hook({ request, response: given, cached, stale, options: resolved.options })
      if (!(other instanceof Response)) continue
      // What was read of the first is in the other, or will be: the time limit ends with it.
      passOn(given, other)
      given = remember(other, info)
    }
    return given
  }

  /**
   * A store that throws counts as a miss, and so does a value that is not an entry. `failed` hears
   * of a store that threw.
   */
  async function read(key: string, failed?: (error: unknown) => unknown): Promise<Entry | undefined> {
    try {
      return parseEntry(await store.get(key))
    } catch (error) {
      await failed?.(error)
      return undefined
    }
  }

  /**
   * The headers that the `Vary` of an answer names, with what the request had of each, for its entry.
   * None with a `key` of the app's own, which stands in place of the headers. False: not to be kept.
   */
  const varied = (answer: Headers, request: Request, resolved: Resolved) => {
    const { key, vary } = resolved.cache.options
    return key ? [] : variedBy(answer, request.headers, vary)
  }

  /** No new caller joins a request whose answer a `set` or a drop made old. */
  function detach(old: (key: string, flight: Flight) => boolean): void {
    for (const [key, flight] of flights) {
      if (!old(key, flight)) continue
      flight.old = true
      flights.delete(key)
    }
  }

  async function drop(
    tags: readonly string[],
    { except, said = tags, gone, patch }: Dropping = {},
  ): Promise<void> {
    if (said.length === 0) return
    events.begin()
    try {
      if (tags.length > 0) {
        const old = (of: readonly string[]) => touches(of, tags) && !(except && touches(of, except))
        const before = [...puts]
        // What another write is to leave is old now too: it must not come back after this drop.
        for (const other of open) if (other !== patch) disown(other, (_, of) => old(of))
        detach((_, flight) => old(flight.tags))
        await store.deleteTags(tags, except)
        if (before.length > 0) await dropWritten(before, old, patch)
        for (const [key, one] of [...(patch?.back ?? [])]) {
          // Gone from there, when a drop or something newer came while the store was busy.
          if (old(one.tags) && patch?.back.get(key) === one) await one.store()
        }
      }
    } finally {
      // Also when the store fails: what is shown and remembered is as old then.
      events.emit({
        type: 'invalidate',
        tags: said,
        ...(except?.length && { except }),
        ...(gone && { gone }),
        ...(patch && { patch }),
      })
    }
  }

  /** A drop or a newer answer came for what the `update` of a write has written: its own drop does not leave it. */
  function disown(patch: Patch, old: (key: string | undefined, tags: readonly string[]) => boolean): void {
    for (const [key, { tags }] of patch.back) {
      if (!old(key, tags)) continue
      patch.back.delete(key)
      patch.keys.delete(key)
    }
    for (const place of patch.places)
      if (!place.tags || old(undefined, place.tags)) patch.places.delete(place)
  }

  /**
   * Drops the writes by hand that began before a drop, and were not stored when it came. Who listens
   * hears of them first. One that takes too long, or never ends, is not kept when it comes.
   */
  async function dropWritten(
    before: readonly Put[],
    old: Put['old'][number],
    patch: Patch | undefined,
  ): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<true>((resolve) => {
      timer = setTimeout(resolve, PUT_WAIT, true)
    })
    try {
      await Promise.all(
        before.map(async (put) => {
          const written = put.late || (await Promise.race([put.done, late]))
          // A resource that is bound puts it in its place first: the drop is of that place.
          if (written && written !== true) await Promise.race([takenIn(written.entry), late])
          if (written === true) {
            put.late = true
            // One that never ends hears of each drop: after many it is not kept whatever it is.
            if (put.old.length < 100) put.old.push(old)
            else put.old.splice(0, put.old.length, () => true)
          } else if (written && old(written.tags) && !patch?.keys.has(written.key))
            await store.delete(written.key)
        }),
      )
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * The drop of a write that has an id, or of the event that speaks of it. Whichever comes first
   * drops all of its own. The other one comes after the same change, and leaves out what the first
   * dropped: that was asked for again then. An id that is not known, a second event of an id, and
   * an event that comes long after its write drop all.
   */
  async function dropOnce(
    id: string | undefined,
    by: 'write' | 'event',
    tags: readonly string[],
    more: Pick<Dropping, 'gone' | 'patch'> = {},
  ) {
    const write = id === undefined ? undefined : writes.get(id)
    if (id === undefined || !write) return drop(tags, more)
    const { first } = write
    if (first) {
      writes.delete(id)
      if (first.by === by || (by === 'event' && Date.now() - first.at > WRITE_HEARD)) return drop(tags, more)
      // The event names all of it: what the first could not ask for again is asked for now.
      await drop(uncovered(namespace, tags, first.tags), { ...more, except: first.tags, said: tags })
      // Not done before the first is: a call made after this one must not read what that still drops.
      // And when the first failed, what was left out for it is dropped after all.
      if (!(await first.done)) await drop(tags, more)
      return
    }
    let settle!: (dropped: boolean) => void
    const done = new Promise<boolean>((resolve) => {
      settle = resolve
    })
    write.first = { by, tags, at: Date.now(), done }
    try {
      await drop(tags, more)
      settle(true)
    } catch (error) {
      if (writes.get(id) === write) writes.delete(id)
      settle(false)
      throw error
    }
  }

  const baseOf = () =>
    layers.reduce<string | URL | undefined>((base, layer) => layer.baseURL ?? base, undefined)

  /** What the answer of a request drops, by its method and its options. False: it reads. */
  function dropsOf(request: Request, resolved: Resolved): 'auto' | false | readonly Invalidation[] {
    const method = request.method.toUpperCase()
    if (isRead(method)) return false
    // A `POST` that asked for the cache reads, also when it could not be kept: it drops only what
    // the `invalidates` of its own call names. The list of a client is for its writes: a search would
    // drop it each time, and its own answer with it. One that asked for no store asked for no cache.
    // Nothing inside a fetcher: it would drop what the fetcher has just read, and so ask for it without end.
    if (readsBy(method, resolved)) return resolved.within.length > 0 ? false : (resolved.drops ?? false)
    return resolved.options.invalidates ?? 'auto'
  }

  /**
   * Gives a write its id, in its header, and remembers it. Only a request that drops, and that
   * goes to the origin of the client: a header of our own makes a browser ask another origin
   * first whether it may be sent. `id` is that of the same call, when it is sent again.
   */
  function named(request: Request, resolved: Resolved, id?: string): string | undefined {
    const header = resolved.options.writeId
    if (!header || dropsOf(request, resolved) === false) return undefined
    let home: string | undefined
    try {
      home = resolveUrl('', baseOf()).origin
    } catch {
      // No base and no page: no origin is the client's own.
    }
    if (new URL(request.url).origin !== home) return undefined
    const mine = id ?? newId()
    request.headers.set(header === true ? WRITE_HEADER : header, mine)
    if (!writes.has(mine)) writes.set(mine, {})
    for (const oldest of writes.keys()) {
      if (writes.size <= MAX_WRITES) break
      writes.delete(oldest)
    }
    return mine
  }

  /** Step 6: the one request of a key. Its claim is taken before the request is sent. */
  function start(
    located: Located,
    request: Request,
    body: Body,
    resolved: Resolved,
    previous: Entry | undefined,
    report: Report,
    behind = false,
  ): Flight {
    const { key, tags, ttl, names } = joined(located, previous)
    const named = names.length > 0 ? { tags: [...names] } : undefined
    const flight: Flight = { tags, names, old: false, waiting: 0, promise: undefined as never }
    flights.set(key, flight)
    flight.promise = (async (): Promise<Outcome> => {
      let fill: StoreFill | undefined
      let down = false
      // The store must not fail the request: the answer is then given and not kept. A store that
      // is down is reported once for a request.
      const failed = async (error: unknown) => {
        if (!down) await report(error, true)
        down = true
      }
      const end = async (value?: string) => {
        const mine = fill
        fill = undefined
        try {
          await mine?.(value)
        } catch (error) {
          await failed(error)
        }
      }
      // What is kept is older than an answer that is not stored, and must not be given after it.
      const forget = async () => {
        try {
          await store.delete(key)
        } catch (error) {
          await failed(error)
        }
      }
      try {
        if (ttl > 0) {
          try {
            fill = await store.claim(key, ttl, tags)
          } catch (error) {
            await failed(error)
          }
        }
        const asked = previous !== undefined && addConditions(request.headers, previous)
        // Who can be given what is kept does not wait for the network.
        const waits = !(previous && (behind || resolved.cache.options.staleIfError))
        const response = await network(request, resolved, body, waits)

        const shared = family.shared || resolved.cache.options.shared === true
        if (asked && previous && response.status === 304) {
          letGo(response)
          const updated = revalidated(previous.headers, response.headers)
          const entry: Entry = { ...previous, headers: updated.headers, storedAt: Date.now(), ...named }
          // By the `Vary` as it is now, and for this request, which the `304` confirmed it for.
          const about = await varied(new Headers(updated.headers), request, resolved)
          delete entry.vary
          if (about && about.length > 0) entry.vary = about
          // The server says now that the answer may not be kept: it is given this once.
          if (!about || !keepable(response.headers, shared)) {
            await end()
            await forget()
            return { type: 'entry', entry, cached: true, gone: true }
          }
          // With a `staleTime` of 0 it would be stale again at once: the write would change nothing,
          // unless the `304` has another header, such as a new `ETag`, or the write gives the entry a
          // name of `tags` that it did not have, or the entry is past half of its lifetime and would
          // be lost, with its `ETag`, while it is still confirmed.
          const changes =
            freshTime(entry, resolved.cache.options, shared) > 0 ||
            updated.changed ||
            !hasTags(previous, names) ||
            entry.storedAt - previous.storedAt > ttl / 2
          await end(changes ? JSON.stringify(entry) : undefined)
          return { type: 'entry', entry, cached: true }
        }

        const method = request.method.toUpperCase()
        if (!storable(response, method, { shared, maxBodySize: family.maxBodySize })) {
          await end()
          // A `304` here answers a condition of the caller's own, and says nothing of what is kept.
          // A server that is down says nothing of it either, to a caller who takes what is kept then.
          // Also after a `reload`, which read nothing of it.
          const stays = response.status === 304 || (resolved.cache.options.staleIfError && isDown(response))
          if (!stays) await forget()
          // Nobody joins from here on: the request is taken out of the map before anything else runs.
          const wanted = response.status === 401 && resolved.options.onUnauthorized && flight.waiting > 0
          return { type: 'live', response, spare: wanted ? copyOf(response) : undefined }
        }
        let text = ''
        if (method !== 'HEAD' && response.body !== null) {
          let read: string | Response
          try {
            read = await textUpTo(response, family.maxBodySize)
          } catch (error) {
            finished(response)
            throw error
          }
          // Longer than what is kept, which no header said: handed on as it comes, and not kept.
          if (typeof read !== 'string') {
            await end()
            await forget()
            return { type: 'live', response: read }
          }
          finished(response)
          text = read
        }
        const entry: Entry = {
          v: 1,
          url: request.url,
          status: response.status,
          statusText: response.statusText,
          headers: entryHeaders(response.headers, method),
          body: text,
          storedAt: Date.now(),
          ...named,
        }
        const about = await varied(response.headers, request, resolved)
        if (about && about.length > 0) entry.vary = about
        const keep = fill !== undefined && about !== false
        await end(keep ? JSON.stringify(entry) : undefined)
        if (!keep) await forget()
        if (keep && !flight.old) {
          for (const other of open) disown(other, (of) => of === key)
          events.emit({ type: 'set', key, tags, url: request.url, entry })
        }
        // What its `Vary` names could not be written down: it is the answer of this request alone.
        return { type: 'entry', entry, cached: false, ...(about === false && { gone: true }) }
      } catch (error) {
        await end()
        return { type: 'failed', error, aborted: request.signal.aborted }
      } finally {
        if (flights.get(key) === flight) flights.delete(key)
      }
    })()
    return flight
  }

  /** Steps 2 to 7. `kept` says whether the request was one that is cached. */
  async function run(built: Built, resolved: Resolved, tell: Report): Promise<Result & { kept: boolean }> {
    const { request, body } = built
    const located = stageOn(resolved) ? await locate(built, resolved) : undefined
    const live = (response: Response, kept: boolean) => ({
      response,
      cached: false,
      stale: false,
      storedAt: undefined,
      kept,
      ...(kept && { located }),
    })
    // `only-if-cached` never asks. With nothing kept it is answered as HTTP says: a `504`.
    const only = resolved.cache.mode === 'only-if-cached'
    const nothing = () => new Response(null, { status: 504, statusText: 'Gateway Timeout' })
    if (!located) return live(only ? nothing() : await network(request, resolved, body), false)

    // A store that is down is told once for a request, whether it fails on the read or on the claim.
    let down = false
    const report: Report = async (error, ofStore) => {
      if (ofStore && down) return
      down ||= ofStore === true
      await tell(error, ofStore)
    }
    const unread = (error: unknown) => report(error, true)

    const { key } = located
    const { mode, options: cache } = resolved.cache
    const method = request.method.toUpperCase()
    // `gone`: the entry is kept nowhere, so the answer has no place.
    const from = (entry: Entry, cached: boolean, stale: boolean, gone = false) => ({
      response: entryResponse(entry, method),
      cached,
      stale,
      storedAt: entry.storedAt,
      entry,
      ...(gone ? undefined : { located }),
      kept: true,
    })

    /**
     * An entry is the answer to this request only with the same values of the headers that its `Vary`
     * named. With another, it is as if nothing were kept: not given, and not asked about with its `ETag`.
     */
    const mine = async (entry: Entry | undefined) =>
      entry && (await sameVaried(entry, request.headers)) ? entry : undefined

    let previous: Entry | undefined
    if (mode !== 'reload') {
      const entry = await mine(await read(key, unread))
      if (entry) {
        // Stored without a name of this call's `tags`, a drop of that name would leave it: it is
        // asked for again, and stored with the name.
        const named = hasTags(entry, located.names)
        const shared = family.shared || cache.shared === true
        const fresh = named && isFresh(entry, freshTime(entry, cache, shared))
        if (named && (mode === 'force-cache' || mode === 'only-if-cached')) return from(entry, true, !fresh)
        if (fresh && mode !== 'no-cache') return from(entry, true, false)
        if (cache.staleWhileRevalidate && mode !== 'no-cache' && !only) {
          if (!flights.has(key)) {
            // The caller is gone when it ends: their signal must not stop it.
            const behind = new Request(request.body ? request.clone() : request, { signal: null })
            void start(located, behind, body, resolved, entry, report, true).promise.then(async (outcome) => {
              if (outcome.type === 'failed') await report(outcome.error)
              if (outcome.type === 'live') letGo(outcome.response)
            })
          }
          return from(entry, true, true)
        }
        previous = entry
      }
    }
    if (only) return live(nothing(), true)

    // A request that ran before a `reload` was asked for may give what was there before it.
    const earlier = mode === 'reload' && !resolved.joins ? flights.get(key) : undefined
    for (;;) {
      const running = flights.get(key)
      if (running && (running === earlier || !located.names.every((name) => running.names.includes(name)))) {
        // Not one to share, also when it stores without a name of this call's `tags`: this call
        // waits for its end and asks then.
        let ended: Outcome
        try {
          ended = await until(running.promise, request.signal)
        } catch {
          throw request.signal.reason
        }
        // What was read before the wait may have been dropped since: it is read again.
        if (mode !== 'reload') {
          previous = await mine(
            ended.type !== 'entry' ? await read(key, unread) : ended.gone ? undefined : ended.entry,
          )
        }
        continue
      }
      const flight = running ?? start(located, request, body, resolved, previous, report)
      if (running) flight.waiting++
      /** What `staleIfError` gives in place of a failure, if anything is kept. */
      const instead = async () => {
        if (!previous || !cache.staleIfError) return undefined
        // A drop or a `set` came while the request ran: what was kept before is not what is kept
        // now. A dropped answer is not given back, and one written by hand is. Who waited for the
        // request of another hears of no drop that came after it, and the other may have removed
        // what was kept: what is there now is read.
        return flight.old || running ? mine(await read(key, unread)) : previous
      }
      let outcome: Outcome
      try {
        outcome = running ? await until(flight.promise, request.signal) : await flight.promise
      } catch (error) {
        // This caller aborted while it waited for the request of another. Its copy of a `401` is
        // let go, or the connection stays taken.
        void flight.promise.then((ended) => {
          const mine = spareOf(flight, ended)
          if (mine) letGo(mine)
        })
        outcome = { type: 'failed', error, aborted: false }
      }
      if (outcome.type === 'entry') {
        // Confirmed for the one who started, and removed: who waited asks for their own. So does one
        // who sent another value of a header that the `Vary` of the answer names.
        if (running && (outcome.gone || !(await mine(outcome.entry)))) {
          // Removed, and not confirmed for this caller: it asks without it.
          previous = undefined
          continue
        }
        return from(outcome.entry, outcome.cached, false, outcome.gone)
      }
      if (outcome.type === 'live') {
        // An answer that is not stored has one body, and it is the starter's.
        let response = running ? spareOf(flight, outcome) : outcome.response
        if (!response) {
          try {
            response = await network(request, resolved, body)
          } catch (error) {
            if (request.signal.aborted) throw error
            const kept = await instead()
            if (!kept) throw error
            await report(error)
            return from(kept, true, true)
          }
        }
        // A server that is down is answered as a request that fails is: with what is kept.
        const kept = isDown(response) ? await instead() : undefined
        if (!kept) return live(response, true)
        await report(new GetbyError('http', request, { response }))
        letGo(response)
        return from(kept, true, true)
      }
      if (request.signal.aborted) throw request.signal.reason
      // The one who started it gave up. That is no failure for those who waited.
      if (running && outcome.aborted) continue
      const kept = await instead()
      if (kept) {
        // The caller gets an answer, so only the hooks hear of the failure.
        await report(outcome.error)
        return from(kept, true, true)
      }
      throw outcome.error
    }
  }

  /** Step 1: the `Request` of a call, with the `onRequest` hooks. */
  async function prepare(input: FetchInput, resolved: Resolved): Promise<Built> {
    let { request, body, as } = await build(input, resolved, layers.length)
    let before = sentAs(request.credentials, request.headers)
    for (const [index, hook] of resolved.hooks.onRequest.entries()) {
      const other = await hook({ request, options: resolved.options })
      if (other instanceof Request && other !== request) {
        request = other
        // What the body of another `Request` is made of is not known.
        body = { text: undefined, replayable: body.replayable }
      }
      const now = sentAs(request.credentials, request.headers)
      // Such as a hook of the call that adds a token to this call alone.
      if (now !== before)
        as = Math.max(
          as,
          resolved.layers.findIndex(({ hooks }) => hooks > index),
        )
      before = now
    }
    return { request, body, as }
  }

  function renewalOf(hook: UnauthorizedHook): Renewal {
    let renewal = family.renewals.get(hook)
    if (!renewal) {
      renewal = { count: 0, running: undefined }
      family.renewals.set(hook, renewal)
    }
    return renewal
  }

  /**
   * Signs in again, once for all who ask at the same time. `seen` is how often it had been done
   * when the refused request was sent: once more since, and the new credential is there already.
   */
  function renew(renewal: Renewal, seen: number, run: () => unknown, report: Report): Promise<boolean> {
    if (renewal.count !== seen) return Promise.resolve(true)
    renewal.running ??= (async () => {
      try {
        if ((await run()) === false) return false
        renewal.count++
        // What runs now was sent with the credential before: no call from here on waits for it.
        detach(() => true)
        return true
      } catch (error) {
        await report(error, true)
        return false
      } finally {
        renewal.running = undefined
      }
    })()
    return renewal.running
  }

  /** A write that has ended and dropped nothing is no longer waited for: its event drops all. */
  function forget(id: string | undefined): void {
    if (id !== undefined && writes.get(id)?.first?.by !== 'write') writes.delete(id)
  }

  async function fetchIt(input: FetchInput, init?: FetchOptions): Promise<Response> {
    const resolved = optionsOf(input, init)
    const { options } = resolved
    // Here, and not where it is used: a mistake of the caller is no failure of the network.
    checkTimeout(options.timeout)
    checkRetry(options.retry)
    const { order, signal = input instanceof Request ? input.signal : undefined } = options
    const method = (options.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    // A read waits where it is sent, after the cache: what is kept is given offline too.
    const holds = options.offline === 'wait' && !isRead(method) && !readsBy(method, resolved)
    if (order === undefined && !holds) return sendIt(input, resolved)

    // What is sent is what was given, not what it has become: the user types on.
    if (options.body !== undefined) options.body = taken(options.body)
    if (options.params) options.params = { ...options.params }
    const at = input instanceof URL ? new URL(input) : input
    const user = scopeOf(resolved)
    const go = async () => {
      if (holds) await turns.online(signal ?? undefined)
      sameScope(resolved, user)
      return sendIt(at, resolved)
    }
    return order === undefined
      ? go()
      : turns.inTurn(order, signal ?? undefined, go, (init as Until | undefined)?.[UNTIL])
  }

  async function sendIt(input: FetchInput, resolved: Resolved): Promise<Response> {
    const { options, hooks } = resolved
    const signIn = options.onUnauthorized || undefined
    const renewal = signIn && renewalOf(signIn)
    // Read before the headers are made: a sign-in that ends from here on is newer than them.
    const seen = renewal?.count ?? 0
    let built = await prepare(input, resolved)
    let { request, body } = built
    let write = named(request, resolved)
    if (resolved.within.length && dropsOf(request, resolved) === false) {
      const tags = tagsOf(namespace, new URL(request.url), resolved.cache.options.tags)
      for (const hear of resolved.within) hear(tags)
    }

    const map = (error: unknown) => (options.mapError ? options.mapError(error, request) : error)
    // It runs behind the call as well, where nobody would catch what a `mapError` throws.
    // A failure of the store is not one of the call: it is given as it is.
    const report = async (error: unknown, ofStore = false) => {
      try {
        await reportTo(hooks.onError, request, ofStore ? error : map(error), options)
      } catch (failure) {
        console.error(failure)
      }
    }
    let result: Result
    let later: ((patch?: Patch) => Promise<void>) | undefined
    // What an `onRequest` hook throws is given as it is, on the second send as on the first.
    let unmapped: { error: unknown } | undefined
    try {
      let answer = await run(built, resolved, report)
      if (signIn && renewal && answer.response.status === 401 && body.replayable) {
        const refused = answer.response
        // The copy is made when the hook runs: a call that waits for the sign-in of another has none.
        const hook = async () => {
          const copy = copyOf(refused)
          try {
            return await signIn({ request, response: copy, options })
          } finally {
            // Read or not, the hook is done with it.
            letGo(copy)
          }
        }
        let renewed: boolean
        try {
          renewed = await until(renew(renewal, seen, hook, report), request.signal)
        } catch (error) {
          // The caller left while it waited.
          letGo(refused)
          throw error
        }
        if (renewed) {
          letGo(refused)
          built = await prepare(input, resolved).catch((error: unknown) => {
            unmapped = { error }
            throw error
          })
          ;({ request, body } = built)
          write = named(request, resolved, write)
          answer = await run(built, resolved, report)
        }
      }
      result = answer
      // Step 8: a write drops what it made old, before its answer is given.
      const drops = dropsOf(request, resolved)
      // Also with the cache stage off: what is kept is as old after the write. Not for an answer
      // from the cache: this call asked nothing of the server. So the request that
      // `staleWhileRevalidate` sends behind such an answer drops nothing either.
      if (!answer.cached && answer.response.ok && drops !== false) {
        const id = write
        const dropIt = async (patch?: Patch) => {
          try {
            const url = new URL(request.url)
            // `202`: the server has taken the write and not done it yet. What is asked for now may
            // be as it was, so the id is forgotten, and the event of the write drops all.
            const accepted = answer.response.status === 202
            if (accepted && id !== undefined) writes.delete(id)
            const own = drops === 'auto' ? writeTags(namespace, url) : undefined
            await dropOnce(
              accepted ? undefined : id,
              'write',
              own ??
                dropTags(namespace, drops as Invalidation[], (path) =>
                  resolveUrl(path, options.baseURL ?? url.origin),
                ),
              // Not one that the server has only taken: it is there until it is done.
              { patch, gone: own && !accepted && request.method === 'DELETE' ? own.slice(0, 1) : undefined },
            )
          } catch (error) {
            await report(error, true)
          } finally {
            if (patch) open.delete(patch)
          }
        }
        if (resolved.later) later = dropIt
        else await dropIt()
      }
    } catch (error) {
      forget(write)
      if (unmapped) throw unmapped.error
      if (error instanceof Unsent) throw error
      const mapped = map(error)
      await reportTo(hooks.onError, request, mapped, options)
      throw mapped
    }

    const { cached, stale, storedAt, entry, located } = result
    const info: CacheInfo = { cached, stale, storedAt, url: request.url, request, entry }
    if (readsBy(request.method, resolved)) info.reads = true
    if (later) {
      info.drop = async (patch) => {
        await later!(patch)
        forget(write)
      }
    } else forget(write)
    if (entry && located) {
      // With the names the entry has: a drop of one of them makes the answer old.
      const { key, tags, scope, apart } = joined(located, entry)
      info.place = { key, tags, scope, apart }
    } else if (
      located &&
      keepable(result.response.headers, family.shared || resolved.cache.options.shared === true)
    ) {
      const { key, tags, scope, apart } = located
      info.unkept = { key, tags, scope, apart }
    }
    try {
      return await heard(answered(result.response, info, resolved), request, resolved)
    } catch (error) {
      await info.drop?.()
      throw error
    }
  }

  /** An `onResponse` hook that throws: the hooks of `onError` hear of it, as it was thrown. */
  async function heard(answer: Promise<Response>, request: Request, resolved: Resolved): Promise<Response> {
    try {
      return await answer
    } catch (error) {
      await reportTo(resolved.hooks.onError, request, error, resolved.options)
      throw error
    }
  }

  /**
   * Where a call is kept, without a request. The `onRequest` hooks run as for a call: the key is
   * that of the request as it would be sent, and so is the safety rule.
   */
  async function find(input: FetchInput, init?: FetchOptions) {
    const resolved = optionsOf(input, init)
    if (!stageOn(resolved)) return undefined
    const built = await prepare(input, resolved)
    const located = await locate(built, resolved)
    return located && { located, request: built.request, resolved }
  }

  const patching = () => (patches.size === 1 ? [...patches][0] : undefined)

  async function patched(update: () => unknown): Promise<Patch> {
    const patch: Patch = { keys: new Set(), places: new Set(), back: new Map() }
    patches.add(patch)
    open.add(patch)
    try {
      await update()
      return patch
    } catch (error) {
      open.delete(patch)
      throw error
    } finally {
      patches.delete(patch)
    }
  }

  async function spoil(key: string, entry: Entry): Promise<void> {
    try {
      const kept = await read(key, () => {})
      if (kept?.storedAt === entry.storedAt && kept.body === entry.body) await store.delete(key)
    } catch {
      // The store is down. What was wrong with the answer is what the caller hears.
    }
  }

  /** Writes an answer by hand. */
  function put(input: FetchInput, answer: Answer, init?: FetchOptions): Promise<Written | undefined> {
    const old: Put['old'] = []
    const written = putIt(input, answer, init, old, patching())
    return underWay(written, old)
  }

  /** Has a drop that comes before `written` is stored wait for it. */
  function underWay(written: Promise<Written | undefined>, old: Put['old']) {
    const mine: Put = { done: written.catch(() => undefined), old }
    puts.add(mine)
    void mine.done.then(() => puts.delete(mine))
    return written
  }

  async function putIt(
    input: FetchInput,
    answer: Answer,
    init: FetchOptions | undefined,
    old: Put['old'],
    patch: Patch | undefined,
  ): Promise<Written | undefined> {
    const found = await find(input, init)
    if (!found || found.located.ttl <= 0 || answer.body.length > family.maxBodySize) return undefined
    // The names of what is kept stay: a drop of one of them finds what is written here too.
    const unread = (error: unknown) =>
      reportTo(found.resolved.hooks.onError, found.request, error, found.resolved.options)
    const kept = await read(found.located.key, unread)
    const { key, tags, ttl, url, names, scope, apart } = joined(found.located, kept)
    const headers = new Headers(answer.headers)
    if (!headers.has('content-type')) headers.set('content-type', 'text/plain;charset=UTF-8')
    // The server named these in the `Vary` of what is kept: what is written here is for this request's
    // values of them, and no other's.
    const vary = new Headers(headers)
    for (const [name] of kept?.vary ?? []) vary.append('vary', name)
    const about = await varied(vary, found.request, found.resolved)
    if (!about) return undefined
    const entry: Entry = {
      v: 1,
      url,
      status: answer.status ?? 200,
      statusText: answer.statusText ?? '',
      headers: entryHeaders(headers),
      body: answer.body,
      storedAt: Date.now(),
      ...(names.length > 0 ? { tags: [...names] } : undefined),
      byHand: true,
      ...(about.length > 0 && { vary: about }),
    }
    const dropped = () => old.some((of) => of(tags))
    if (dropped()) return undefined
    detach((other) => other === key)
    const keep = async () => store.set(key, JSON.stringify(entry), ttl, tags)
    for (const other of open) if (other !== patch) disown(other, (of) => of === key)
    if (patch) {
      const written: Written = { entry, key, tags, scope, apart }
      patch.keys.add(key)
      // A drop that comes while it is put back waits for it, as for any write by hand.
      patch.back.set(key, {
        tags,
        store: () =>
          underWay(
            keep().then(() => written),
            old,
          ),
      })
    }
    await keep()
    if (dropped()) {
      await store.delete(key)
      return undefined
    }
    events.emit({ type: 'set', key, tags, url, entry })
    return { entry, key, tags, scope, apart }
  }

  return {
    fetch: fetchIt,

    async invalidate(target, { writeId } = {}) {
      const tags = dropTags(namespace, target, (path) => resolveUrl(path, baseOf()))
      await dropOnce(typeof writeId === 'string' ? writeId : undefined, 'event', tags)
    },

    async peek(input, init) {
      const found = await find(input, init)
      if (!found) return undefined
      const { located, request, resolved } = found
      const entry = await read(located.key, (error) =>
        reportTo(resolved.hooks.onError, request, error, resolved.options),
      )
      if (!entry || !(await sameVaried(entry, request.headers))) return undefined
      const options = resolved.cache.options
      const shared = family.shared || options.shared === true
      const stale = !isFresh(entry, freshTime(entry, options, shared)) || !hasTags(entry, located.names)
      const { storedAt } = entry
      const { key, tags, scope, apart } = joined(located, entry)
      const place = { key, tags, scope, apart }
      const info: CacheInfo = { cached: true, stale, storedAt, url: request.url, request, entry, place }
      const given = answered(entryResponse(entry, request.method.toUpperCase()), info, resolved)
      const response = await heard(given, request, resolved)
      return { entry, response, stale, storedAt, key, tags: located.tags }
    },

    set: async (input, answer, init) => (await put(input, answer, init)) !== undefined,

    put,

    async keyOf(input, init) {
      const found = await find(input, init)
      return found && { key: found.located.key, tags: found.located.tags, url: found.located.url }
    },

    async where(input, init) {
      const resolved = optionsOf(input, init)
      const built = await prepare(input, resolved)
      const { request } = built
      const located = stageOn(resolved) ? await locate(built, resolved) : undefined
      if (located) {
        const { url, tags, key, scope } = located
        return scope === undefined ? { url, tags, key } : { url, tags, key, scope }
      }
      return { url: request.url, tags: tagsOf(namespace, new URL(request.url), resolved.cache.options.tags) }
    },

    async answer(entry, init) {
      const resolved = resolve(layers, init)
      const method = (resolved.options.method ?? 'GET').toUpperCase()
      // The request as far as it is known: the headers it was sent with are not kept.
      const request = new Request(entry.url, { method })
      const info: CacheInfo = {
        cached: true,
        stale: false,
        storedAt: entry.storedAt,
        url: entry.url,
        request,
        entry,
      }
      return heard(answered(entryResponse(entry, method), info, resolved), request, resolved)
    },

    drops: () => events.drops,
    begun: () => events.begun,

    patched,
    settle: (patch) => void open.delete(patch),
    patching,
    spoil,

    changes: (from) => events.changes(from),

    address(input, init) {
      const { options } = resolve(layers, init)
      const url = resolveUrl(placed(input, options.params), options.baseURL)
      addQuery(url, options)
      let home: string | undefined
      try {
        // That of the client: a call with a `baseURL` of its own may ask another host for the same path.
        home = resolveUrl(
          '',
          layers.reduce<FetchOptions['baseURL']>((v, o) => o.baseURL ?? v, undefined),
        ).origin
      } catch {
        // No base and no page: every URL is a whole one.
      }
      const text = keyUrl(url)
      return {
        method: (options.method ?? 'GET').toUpperCase(),
        url: url.origin === home ? text.slice(url.origin.length) : text,
        href: text,
      }
    },

    lifetime(init) {
      const { staleTime, gcTime } = resolve(layers, init).cache.options
      return ttlOf(staleTime, gcTime)
    },

    freshFor(headers, init) {
      const { mode, options } = resolve(layers, init).cache
      const reads = mode === undefined || mode === 'default' || mode === 'force-cache'
      return reads ? freshTime({ headers }, options, family.shared || options.shared === true) : 0
    },

    scopeNow: (init) => scopeOf(resolve(layers, init)),

    cancelWaiting: turns.cancel,

    namespace,
    shared: family.shared,

    tagged: (tags) => [namespace, ...(tagNames(tags) ?? []).map((name) => `${namespace}:tag:${name}`)],
    subscribe: (listener) => events.subscribe(listener),

    drop: (tags) => drop(tags),

    async report(request, error, init) {
      const resolved = resolve(layers, init)
      await reportTo(resolved.hooks.onError, request, error, resolved.options)
    },

    cache: family.switch,

    create: (defaults = {}) => make(family, [...layers, defaults]),
  }
}

export type { ClientEvent }
