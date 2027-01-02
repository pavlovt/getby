import type { Patch } from './events.js'
import type { Store } from './store.js'

/** One of these alone, or a function that gives one. */
export type Scope = string | ((request: Request) => string | undefined | PromiseLike<string | undefined>)

/**
 * A name of `tags`. A list is a name with those above it: what has `['todos', 7]` is dropped by
 * `['todos']` too. A text is only itself: `'todos'` and `['todos']` are two names.
 */
export type Tag = string | readonly (string | number | boolean)[]

/** The options of the cache, on a client or a call: `cache: { staleTime: 60_000 }`. */
export interface CacheOptions {
  /** Where answers are kept. Client only. */
  store?: Store
  /** For how long an answer is given without a request, in milliseconds. */
  staleTime?: number
  /**
   * The server says for how long an answer is fresh: the `max-age` of its `Cache-Control`, less its
   * `Age`, in place of `staleTime`; for a client that is shared, `s-maxage` first; `no-cache` is no
   * time at all. An answer that says none of these has the `staleTime`. How long it is kept is
   * still the larger of `staleTime` and `gcTime`.
   */
  followMaxAge?: boolean | undefined
  /** For how long an answer is kept after it was stored, in milliseconds. */
  gcTime?: number
  /** Give a stale answer at once and fetch behind it. */
  staleWhileRevalidate?: boolean
  /** Give a stale answer when the request fails, or the server is down: a 500, 502, 503 or 504. */
  staleIfError?: boolean
  /** Names for `invalidate({ tags })`: `['todos']`, or lists such as `[['todos', 7]]`. */
  tags?: readonly Tag[]
  /** Header names whose values are part of the key. Not for credentials. */
  vary?: readonly string[]
  /** Whose data this is: a user id, a tenant. Part of the key. */
  scope?: Scope
  /** The store may be read for more than one user. Client only; `create()` and a call can only make it true. */
  shared?: boolean
  /** Begins every key and tag. Client only. */
  namespace?: string
  /** Larger answers are not kept. Characters of text. Client only. */
  maxBodySize?: number
  /** In place of the built-in key. The namespace and the scope are still put before it. */
  key?: (request: Request) => string | PromiseLike<string>
  /** One of fetch's strings, for a call that needs it together with other options. */
  mode?: RequestCache
}

/** `false`, `true`, cache options, or one of fetch's own strings. */
export type CacheSetting = boolean | CacheOptions | RequestCache

/** What is kept for a key, as JSON text. Freshness is worked out by the reader. */
export interface Entry {
  /** The form of the entry. One with another number is not used. */
  v: 1
  /** The URL that was asked for. */
  url: string
  /** The status of the answer. */
  status: number
  /** Its status text. */
  statusText: string
  /** Its headers, as pairs. */
  headers: [name: string, value: string][]
  /** Its body, as text. */
  body: string
  /** When it was stored or last confirmed, in milliseconds since 1970. */
  storedAt: number
  /** The names of `tags` it was stored with. Left out when there are none. */
  tags?: string[]
  /** Written with `set`, not by a request: it is what a caller sees, and no `onResponse` hook runs on it. */
  byHand?: true
  /**
   * The headers that the `Vary` of the answer names, with what the request had of each: `null` for
   * none, and a hash for a credential. A request with another value is not answered with it. Left out
   * when there are none.
   */
  vary?: [name: string, value: string | null][]
}

/** What `cacheInfo` knows about a `Response` of the caching fetch. */
export interface CacheInfo {
  /** The body came from the store, and not from a request made for this call or shared with it. */
  cached: boolean
  /** It is older than the caller's `staleTime`. */
  stale: boolean
  /** When the answer was stored. Not there for an answer that was not made from an entry. */
  storedAt: number | undefined
  /** The URL of the request. A `Response` made from the cache has an empty `url` of its own. */
  url: string
  /** The request as it was sent, or would have been. */
  request: Request
  /** What the answer was made from: the object that a `set` event for it carries. */
  entry?: Entry | undefined
  /** Where the entry is kept: its key, the tags a drop names, and its `scope`. With an `entry` of a call only. */
  place?: CallPlace | undefined
  /**
   * Where the answer would be kept, when the call is one that is cached and this answer was not
   * stored, such as a failure. Not there when the server said that it is not to be kept
   * (`no-store`): that is decided from the server's answer, before any `onResponse` hook.
   */
  unkept?: CallPlace | undefined
  /** It is the answer of a `POST` that reads, by its cache options. */
  reads?: boolean
  /** Of a write sent with `LATER`: what drops what it made old. It does not fail. */
  drop?: ((patch?: Patch) => Promise<void>) | undefined
}

/** Where the answer of a call is kept, or would be. */
export interface CallPlace {
  /** Its key in the store. */
  key: string
  /** The names that a drop of it uses. */
  tags: readonly string[]
  /** Whose it is, when the call has a `scope`. */
  scope?: string | undefined
  /** The call was sent as another account than the client's: with a credential of its own, or without the client's. */
  apart?: boolean
}

/** What is dropped: a path and everything below it, a path with any query, or names. */
export type Invalidation =
  | string
  | URL
  | {
      /** This path and everything below it: `{ under: '/todos' }`. */
      under?: string | URL
      /** This path, with any query: `{ exact: '/todos' }`. */
      exact?: string | URL
      /** The answers with one of these names, or with a list that begins with one: `{ tags: ['todos'] }`. */
      tags?: readonly Tag[]
    }

/** A store's lifetime cannot be longer: a timer of the platform holds 2^31 ms at most. */
export const MAX_TTL = 24 * 24 * 60 * 60 * 1000
export const GC_TIME = 300_000
export const MAX_BODY_SIZE = 2_000_000
export const NAMESPACE = 'getby'

const information = new WeakMap<Response, CacheInfo>()

/** Whether a `Response` of the caching fetch came from the cache, and how old it is. */
export function cacheInfo(response: Response): CacheInfo | undefined {
  return information.get(response)
}

export function remember(response: Response, info: CacheInfo): Response {
  information.set(response, info)
  return response
}

/** The lifetime in the store: the larger of the two, 24 days at most. 0 or less: nothing is kept. */
export function ttlOf(staleTime = 0, gcTime = GC_TIME): number {
  const ttl = Math.max(staleTime, gcTime)
  return Number.isNaN(ttl) ? 0 : Math.min(ttl, MAX_TTL)
}

export function isFresh(entry: Entry, staleTime = 0, now = Date.now()): boolean {
  return now < entry.storedAt + staleTime
}

/**
 * The number of a directive such as `max-age=60`, or nothing. A value that is not a whole number says
 * nothing, also one that begins with digits: `max-age=60abc` is not a minute.
 */
function seconds(control: string, name: string): number | undefined {
  const value = new RegExp(`(?:^|,)\\s*${name}\\s*=([^,]*)`, 'i').exec(control)?.[1]
  if (value === undefined) return undefined
  const digits = /^\s*(?:(\d+)|"(\d+)")\s*$/.exec(value)
  return digits ? Number(digits[1] ?? digits[2]) : undefined
}

/**
 * For how long the headers of an answer say that it is fresh, in milliseconds: nothing when they
 * do not say. `shared`: the store is one for many, where `s-maxage` counts first.
 */
export function maxAgeOf(headers: Entry['headers'], shared: boolean): number | undefined {
  const value = (name: string) => headers.find(([header]) => header === name)?.[1]
  const control = value('cache-control') ?? ''
  if (directives(new Headers({ 'cache-control': control })).includes('no-cache')) return 0
  const max = (shared ? seconds(control, 's-maxage') : undefined) ?? seconds(control, 'max-age')
  if (max === undefined) return undefined
  const age = Number(value('age') ?? 0)
  // An `Age` below 0 is not one: it would make the answer fresh for longer than the server said.
  return Math.max(0, max - (Number.isFinite(age) ? Math.max(0, age) : 0)) * 1000
}

/** The `staleTime` of an answer that is kept, as the options of a call have it. */
export function freshTime(
  entry: Pick<Entry, 'headers'>,
  options: { staleTime?: number | undefined; followMaxAge?: boolean | undefined },
  shared: boolean,
): number {
  const said = options.followMaxAge ? maxAgeOf(entry.headers, shared) : undefined
  return said ?? options.staleTime ?? 0
}

/** Headers of a `304` that are of its own message, not of what is kept. */
const OF_THE_MESSAGE = [
  'connection',
  'content-encoding',
  'content-length',
  'content-range',
  'content-type',
  'keep-alive',
  'set-cookie',
  'transfer-encoding',
]

/**
 * The headers of what is kept, with those of the `304` that confirmed it over them, as the cache of
 * a browser does (RFC 9111). `changed`: something besides the date is another, so it is written.
 */
export function revalidated(
  kept: Entry['headers'],
  headers: Headers,
): { headers: Entry['headers']; changed: boolean } {
  // The age was of the answer as it came then: it begins again, unless the `304` gives one.
  const merged = new Map(kept.filter(([name]) => name !== 'age'))
  let changed = false
  headers.forEach((value, name) => {
    if (OF_THE_MESSAGE.includes(name)) return
    if (name !== 'date' && name !== 'age' && merged.get(name) !== value) changed = true
    merged.set(name, value)
  })
  return { headers: [...merged], changed }
}

/**
 * The `vary` or the `tags` of two layers of options as one list without repeats. A layer adds to
 * the one under it: a longer `vary` can only miss, and a name of `tags` that stays is still dropped.
 */
export function joinNames<T = string>(
  under: readonly T[] | undefined,
  over: readonly T[] | undefined,
): readonly T[] | undefined {
  return under && over ? [...new Set([...under, ...over])] : (over ?? under)
}

/** Whether an entry has every one of the names: a drop of one that it lacks would leave it. */
export function hasTags(entry: Entry, names: readonly string[]): boolean {
  return names.every((name) => entry.tags?.includes(name))
}

const isPair = (header: unknown) =>
  Array.isArray(header) && header.length === 2 && header.every((text) => typeof text === 'string')

/** The entry of a stored text, or nothing when it is not one of ours: that counts as a miss. */
export function parseEntry(text: string | undefined | null): Entry | undefined {
  if (typeof text !== 'string') return undefined
  try {
    const entry = JSON.parse(text) as Entry
    // Throws for a header or a `statusText` that no `Response` takes: such an entry is a miss too.
    new Response(null, { statusText: entry?.statusText, headers: entry?.headers })
    const ours =
      entry?.v === 1 &&
      typeof entry.url === 'string' &&
      Number.isInteger(entry.status) &&
      entry.status >= 200 &&
      entry.status <= 599 &&
      typeof entry.statusText === 'string' &&
      typeof entry.body === 'string' &&
      typeof entry.storedAt === 'number' &&
      Array.isArray(entry.headers) &&
      entry.headers.every(isPair) &&
      (entry.tags === undefined || Array.isArray(entry.tags)) &&
      (entry.byHand === undefined || entry.byHand === true) &&
      (entry.vary === undefined || (Array.isArray(entry.vary) && entry.vary.every(Array.isArray)))
    return ours ? entry : undefined
  } catch {
    return undefined
  }
}

const NO_BODY = [204, 205, 304]

/** A new `Response` for each caller: a body can be read once. */
export function entryResponse(entry: Entry, method = 'GET'): Response {
  const empty = method === 'HEAD' || NO_BODY.includes(entry.status)
  // A string body gives a `Response` a `content-type` that the answer did not have.
  const typed = entry.headers.some(([name]) => name === 'content-type')
  const body = typed ? entry.body : entry.body === '' ? null : new TextEncoder().encode(entry.body)
  return new Response(empty ? null : body, {
    status: entry.status,
    statusText: entry.statusText,
    headers: entry.headers,
  })
}

/**
 * The headers that are kept. `set-cookie` is one visitor's. The text that is kept is decoded, so
 * `content-encoding` and the length of the encoded body would be wrong for it.
 */
export function entryHeaders(headers: Headers, method = 'GET'): [string, string][] {
  const kept: [string, string][] = []
  headers.forEach((value, name) => {
    if (name === 'set-cookie' || name === 'content-encoding') return
    if (name === 'content-length' && method !== 'HEAD') return
    kept.push([name, value])
  })
  return kept
}

const TEXT = /^(application\/json|application\/xml|[\w.+-]+\/[\w.+-]+\+(json|xml)|text\/[\w.+-]+)$/
const STREAMS = ['text/event-stream', 'application/x-ndjson', 'application/ndjson', 'application/jsonl']

const directives = (headers: Headers) =>
  (headers.get('cache-control') ?? '')
    .toLowerCase()
    .split(',')
    .map((directive) => directive.trim().split('=')[0]!.trim())

/**
 * Whether the headers of an answer let it be kept: no `no-store`, and for a store that is shared
 * nothing that is one visitor's. Also asked of a `304`, which speaks for what is kept.
 */
export function keepable(headers: Headers, shared: boolean): boolean {
  const control = directives(headers)
  if (control.includes('no-store')) return false
  // `Vary: *`: the answer depends on something that no request shows, so it is the answer of none.
  if ((headers.get('vary') ?? '').split(',').some((name) => name.trim() === '*')) return false
  if (shared && (control.includes('private') || headers.has('set-cookie'))) return false
  // `fetch` hides `set-cookie` in a browser, where `getSetCookie` is the only way to see one.
  return !(shared && (headers.getSetCookie?.().length ?? 0) > 0)
}

/**
 * Whether an answer may be stored, by its status and headers. The size of the text that was read
 * is checked by the caller.
 */
export function storable(
  response: Response,
  method: string,
  rules: { shared: boolean; maxBodySize: number },
): boolean {
  const { status, headers } = response
  if (status < 200 || status > 299 || status === 206) return false
  if (!keepable(headers, rules.shared)) return false
  if (method === 'HEAD' || status === 204 || status === 205 || response.body === null) return true
  const [type = '', ...parameters] = (headers.get('content-type') ?? '').toLowerCase().split(';')
  const mime = type.trim()
  if (STREAMS.includes(mime) || !TEXT.test(mime)) return false
  // The body is kept as text that was read as UTF-8, and given back under the same content type.
  const charset = parameters.map((parameter) => parameter.trim()).find((p) => p.startsWith('charset='))
  if (charset && !/^charset="?utf-?8"?$/.test(charset)) return false
  const length = headers.get('content-length')
  if (length !== null && !(Number(length) <= rules.maxBodySize)) return false
  return true
}

/**
 * The parts of a path, each in one spelling: `params` writes `%40` where a path that is typed has `@`, and
 * a drop of one is a drop of the other. An encoded slash stays one. What is no valid encoding is as written.
 */
const partsOf = (url: URL) =>
  url.pathname.split('/').map((part) => {
    try {
      return encodeURIComponent(decodeURIComponent(part))
    } catch {
      return part
    }
  })

/** The origin and the path, without a trailing slash: what the `under:` and `exact:` tags name. */
export function placeOf(url: URL): string {
  return url.origin + partsOf(url).join('/').replace(/\/+$/, '')
}

/** The place and each place above it, the origin first. */
function placesOf(url: URL): string[] {
  const places = [url.origin]
  let place = url.origin
  // The first part is the empty one before the leading slash.
  for (const part of partsOf(url).slice(1)) {
    place += `/${part}`
    // An empty part, as in `/p/https://host`, is kept in the names of the places below it.
    if (part !== '') places.push(place)
  }
  return places
}

/**
 * A tag as one text: a list is `~` and its JSON, and a text is as it is. A text that looks like a list
 * has one `~` more, so that it is never the name of one. JSON has no `NaN` and no `Infinity`: each is
 * there as a list with its text, which no other part of a tag is. `tagOf` of `next-drops.ts` reads it.
 */
const nameOfTag = (tag: Tag): string =>
  typeof tag === 'string'
    ? tag.replace(/^~+\[/, '~$&')
    : `~${JSON.stringify(tag.map((part) => (typeof part === 'number' && !Number.isFinite(part) ? [`${part}`] : part)))}`

/**
 * The names of `tags` as an entry has them, each once. A list is there with each list that it begins
 * with, so that a drop of one of those finds it by its name, in any store.
 */
export const tagNames = (tags: readonly Tag[] | undefined): readonly string[] | undefined =>
  tags && [
    ...new Set(
      tags.flatMap((tag) =>
        typeof tag === 'string' ? nameOfTag(tag) : tag.map((_, last) => nameOfTag(tag.slice(0, last + 1))),
      ),
    ),
  ]

/** The one name that a drop of a tag names. */
function dropName(tag: Tag): string {
  // No answer has it, so the drop would do nothing and say nothing.
  if (typeof tag !== 'string' && tag.length === 0)
    throw new TypeError('getby: an empty list in `tags` names nothing.')
  return nameOfTag(tag)
}

/** The tags of an entry. Each begins with the namespace. */
export function tagsOf(namespace: string, url: URL, names: readonly string[] = []): string[] {
  return [
    namespace,
    ...placesOf(url).map((place) => `${namespace}:under:${place}`),
    `${namespace}:exact:${placeOf(url)}`,
    ...names.map((name) => `${namespace}:tag:${name}`),
  ]
}

/** The tags that `invalidate` drops. `resolve` makes a path a URL. Nothing given: the namespace. */
export function dropTags(
  namespace: string,
  target: Invalidation | readonly Invalidation[] | undefined,
  resolve: (path: string | URL) => URL,
): string[] {
  if (target === undefined) return [namespace]
  const tags = new Set<string>()
  for (const one of Array.isArray(target) ? (target as readonly Invalidation[]) : [target as Invalidation]) {
    if (typeof one === 'string' || one instanceof URL) {
      tags.add(`${namespace}:under:${placeOf(resolve(one))}`)
      continue
    }
    if (one.under !== undefined) tags.add(`${namespace}:under:${placeOf(resolve(one.under))}`)
    if (one.exact !== undefined) tags.add(`${namespace}:exact:${placeOf(resolve(one.exact))}`)
    for (const tag of one.tags ?? []) tags.add(`${namespace}:tag:${dropName(tag)}`)
  }
  return [...tags]
}

/**
 * What a write makes old: everything at or below its path, and the answers of the parent path
 * alone, which are the lists it is in.
 */
export function writeTags(namespace: string, url: URL): string[] {
  const place = placeOf(url)
  const tags = [`${namespace}:under:${place}`]
  if (place !== url.origin)
    tags.push(`${namespace}:exact:${place.slice(0, place.lastIndexOf('/')).replace(/\/+$/, '')}`)
  return tags
}

/**
 * The names of `tags` that a drop of `dropped` has not dropped already: a name that is not in it,
 * and no place at or below a place that it dropped with all below. A name of `tags` is only itself.
 */
export function uncovered(namespace: string, tags: readonly string[], dropped: readonly string[]): string[] {
  if (dropped.includes(namespace)) return []
  const under = `${namespace}:under:`
  const exact = `${namespace}:exact:`
  const above = dropped.filter((tag) => tag.startsWith(under)).map((tag) => tag.slice(under.length))
  return tags.filter((tag) => {
    if (dropped.includes(tag)) return false
    const place = tag.startsWith(under)
      ? tag.slice(under.length)
      : tag.startsWith(exact)
        ? tag.slice(exact.length)
        : undefined
    return place === undefined || !above.some((top) => place === top || place.startsWith(`${top}/`))
  })
}

/** The URL as it is in a key: no fragment, the query sorted by name, repeated names in their order. */
export function keyUrl(url: URL): string {
  const sorted = new URL(url)
  sorted.hash = ''
  // Sorted as written: decoding would give one key to bytes that are not UTF-8.
  const name = (pair: string) => pair.split('=', 1)[0]!
  sorted.search = sorted.search
    .slice(1)
    .split('&')
    .filter(Boolean)
    .sort((a, b) => (name(a) < name(b) ? -1 : name(a) > name(b) ? 1 : 0))
    .join('&')
  return sorted.href
}

/** Bytes as text, two characters for each. */
export const hexOf = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')

/**
 * A hash for the key: of a request body, or of credentials. Nothing where the platform has no SHA-256
 * (a page that is not served securely): a weaker hash could give one the answer of another. Such a
 * request is not cached, unless its body can be in the key as it is: see `clearBody`.
 */
export async function hashBody(text: string): Promise<string | undefined> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) return undefined
  const digest = new Uint8Array(await subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return hexOf(digest)
}

/** The longest body, with its content type, that is in a key as it is, in characters. */
const MAX_CLEAR_BODY = 2000

/**
 * A request body for the key where it cannot be hashed: the text itself, which has a line break and so
 * is never the same as a hash. It may hold a password, so it is given only for the memory of a page:
 * `own` says that the store is the one the client made for itself, for one visitor. Not for credentials.
 */
export const clearBody = (text: string, own: boolean): string | undefined =>
  own && inBrowser() && !serverWithPage() && text.length <= MAX_CLEAR_BODY ? text : undefined

/**
 * What a request has of the headers that `vary` names, for the key: sorted by name, and a hash for a
 * credential, which must not be written to a store. Nothing where one cannot be hashed.
 */
export async function variedOf(
  vary: readonly string[] = [],
  headers: Headers,
): Promise<[string, string | null][] | undefined> {
  const varied: [string, string | null][] = []
  for (const name of [...new Set(vary.map((name) => name.toLowerCase()))].sort()) {
    const value = await variedValue(headers, name)
    if (value === undefined) return undefined
    varied.push([name, value])
  }
  return varied
}

/** The key of a request. Written as JSON, so that no two lists of parts give the same text. */
export function keyOf(parts: {
  namespace: string
  scope?: string | undefined
  method: string
  url: URL
  /** What `variedOf` gave. */
  varied?: readonly (readonly [string, string | null])[] | undefined
  hash?: string | undefined
  /** As whom the call was sent, where that is not as the first client: a hash, or its `credentials` alone. */
  account?: string | undefined
  /** What the caller's `key` function gave, in place of the URL, the headers and the body. */
  custom?: string | undefined
}): string {
  const { namespace, scope = '', method, url, varied = [], hash = '', account, custom } = parts
  const rest = account === undefined ? [] : [account]
  if (custom !== undefined) return `${namespace}:${JSON.stringify(['key', scope, method, custom, ...rest])}`
  return `${namespace}:${JSON.stringify([scope, method, keyUrl(url), varied, hash, ...rest])}`
}

// With the keys of model providers: Anthropic's `x-api-key`, Azure's `api-key`, Google's `x-goog-api-key`.
const CREDENTIALS = [
  'authorization',
  'cookie',
  'proxy-authorization',
  'x-api-key',
  'api-key',
  'x-goog-api-key',
  'x-auth-token',
  'x-access-token',
  'x-session-token',
  'x-session-id',
  'x-user-token',
  'x-token',
  'apikey',
]

/** Whether the request says who is asking: its answer may be for that one alone. */
export function hasCredentials(headers: Headers): boolean {
  return CREDENTIALS.some((name) => headers.has(name))
}

/** The credentials of a request, as text. The names of `vary` are left out: they are in the key already. */
export function credentialsOf(headers: Headers, vary: readonly string[] = []): string {
  const varied = vary.map((name) => name.toLowerCase())
  const names = CREDENTIALS.filter((name) => !varied.includes(name) && headers.has(name))
  return names.length === 0 ? '' : JSON.stringify(names.map((name) => [name, headers.get(name)]))
}

/**
 * What a request has of a header, as an entry keeps it: `null` for none, and a hash for a credential,
 * which must not be written to a store. Nothing where it cannot be hashed.
 */
async function variedValue(request: Headers, name: string): Promise<string | null | undefined> {
  const value = request.get(name)
  return value === null || !CREDENTIALS.includes(name) ? value : hashBody(`${name}\n${value}`)
}

/**
 * The headers that the `Vary` of an answer names, with what the request had of each. Not those of
 * `named`, which are in the key, and not `accept-encoding`: what is kept is the decoded text. False
 * when one cannot be written down, so the answer is not kept.
 */
export async function variedBy(
  answer: Headers,
  request: Headers,
  named: readonly string[] = [],
): Promise<NonNullable<Entry['vary']> | false> {
  const skipped = ['accept-encoding', ...named.map((name) => name.toLowerCase())]
  const said = (answer.get('vary') ?? '').toLowerCase().split(',')
  const names = [...new Set(said.map((name) => name.trim()))].filter(
    (name) => name && !skipped.includes(name),
  )
  const varied: NonNullable<Entry['vary']> = []
  for (const name of names.sort()) {
    const value = await variedValue(request, name)
    if (value === undefined) return false
    varied.push([name, value])
  }
  return varied
}

/** Whether an entry is the answer to a request with these headers, by what its `Vary` named. */
export async function sameVaried(entry: Entry, request: Headers): Promise<boolean> {
  for (const [name, kept] of entry.vary ?? []) {
    if ((await variedValue(request, name)) !== kept) return false
  }
  return true
}

const CONDITIONS = ['if-none-match', 'if-modified-since', 'if-match', 'if-unmodified-since', 'if-range']

/**
 * Asks for the answer only if it changed since `previous`. False when there is nothing to ask
 * with, or when the caller asks a condition of their own: a `304` is then theirs.
 */
export function addConditions(headers: Headers, previous: Entry): boolean {
  if (CONDITIONS.some((name) => headers.has(name))) return false
  const kept = new Headers(previous.headers)
  const etag = kept.get('etag')
  const modified = kept.get('last-modified')
  if (etag) headers.set('if-none-match', etag)
  if (modified) headers.set('if-modified-since', modified)
  return Boolean(etag || modified)
}

const BROWSER = Symbol.for('re-runes.browser')

/**
 * True in a test that runs in plain Node and has said that it is a browser, with `testAsBrowser()` of
 * `@re-runes/core/testing`: one switch for both libraries. Never in production, where a server would
 * keep what one visitor is given for the next.
 */
export function testsAsBrowser(): boolean {
  const scope = globalThis as {
    [BROWSER]?: boolean
    process?: { env?: Record<string, string | undefined> }
  }
  return scope[BROWSER] === true && scope.process?.env?.NODE_ENV !== 'production'
}

/** True in a page, where the memory is one visitor's. A worker of any kind may serve many. */
export function inBrowser(): boolean {
  if (testsAsBrowser()) return true
  const scope = globalThis as { window?: unknown; document?: unknown }
  return typeof scope.window !== 'undefined' && typeof scope.document !== 'undefined'
}

/**
 * True for a process of Node that has a `window` and a `document`, as a server with jsdom has, and
 * that is no test and no Electron: `inBrowser()` takes it for a page, and it may serve many.
 */
export function serverWithPage(): boolean {
  const { process } = globalThis as {
    process?: { versions?: Record<string, string | undefined>; env?: Record<string, string | undefined> }
  }
  if (testsAsBrowser() || !inBrowser() || !process?.versions?.node || process.versions.electron) return false
  const { NODE_ENV, VITEST, JEST_WORKER_ID } = process.env ?? {}
  return NODE_ENV !== 'test' && !VITEST && !JEST_WORKER_ID
}
