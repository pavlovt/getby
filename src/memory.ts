import type { Entry } from './cache.js'
import { type Change, type Patch, touches } from './events.js'
import type { Fetcher, FetchInput, FetchOptions } from './fetch.js'
import { identityOf } from './identity.js'

/** What a client knows of a call at once, without a read of the store. */
export interface Known<T = unknown> {
  /** The parsed body. */
  data: T
  /** Where it is kept. Not there for an answer of the server, until a call has asked. */
  key?: string | undefined
  /** The names that a drop of it uses. */
  tags: readonly string[]
  /** Whose it is, when the call says. */
  scope?: string | undefined
  /** It came with `hydrate()`, and no call of this client has confirmed it yet. */
  hydrated: boolean
  /** It came with `hydrate()` a moment ago: the server has just fetched it. */
  fresh: boolean
  /** Until when it counts as `fresh`, in milliseconds since 1970. Only of an answer that `hydrate()` brought. */
  freshUntil?: number | undefined
  /** When the answer was stored, in milliseconds since 1970. */
  storedAt?: number | undefined
  /** Of an answer of a call of this client: it is within the `staleTime` of the call that asks. */
  young?: boolean
}

/**
 * What `api.dehydrate()` gives and `api.hydrate()` takes: plain data, for the framework to carry.
 * `name` is the call as it is written: its method, its URL and its body. `at` is when the server
 * stored the answer, by the server's clock. No header, scope or key of a call is in it.
 */
export interface Dehydrated {
  /** The form of the data. Another number is not taken. */
  v: 1
  /** The answers: the call, its URL, the data and when the server stored it. */
  answers: { name: string; url: string; data: unknown; at?: number | undefined }[]
  /**
   * The calls that the server was refused, with the status and nothing else of the answer. Left
   * out when there are none. A build from before 0.25 does not read it, and asks.
   */
  failures?: { name: string; url: string; status: number; at?: number | undefined }[]
}

/** What a client knows of a call that was refused. */
export interface Refused {
  /** The status of the answer. */
  status: number
  /** It came with `hydrate()` a moment ago: the server has just asked. */
  fresh: boolean
  /** Until when it counts as `fresh`, in milliseconds since 1970. 0 when it never did. */
  until: number
}

/**
 * The statuses of a failure that is handed over: those that say the same when the browser asks
 * again. Not `401`, which the browser may answer by signing in again, and none that may pass:
 * `408`, `429`, and `500` and above.
 */
export const REFUSALS: readonly number[] = [400, 403, 404, 405, 406, 410, 414, 422, 451]

/** Where an answer is kept, and the entry it was parsed from. */
export interface Origin {
  key: string
  tags: readonly string[]
  scope?: string | undefined
  entry: Entry
}

interface Slot {
  /** Of a call that was refused: the status, and no data. */
  failed?: number
  data: unknown
  /** The URL as `address` gives it. */
  url: string
  key?: string | undefined
  tags: readonly string[]
  scope?: string | undefined
  entry?: WeakRef<Entry>
  /** Of `hydrate()`: until when it counts as fresh. */
  fresh?: number | undefined
  at?: number | undefined
  /** The headers of the answer, which may say how long it is fresh. Of an answer of a call. */
  headers?: Entry['headers']
  /** From when its age counts, by this clock: when it was stored or last confirmed, or when `hydrate()` took it. */
  since: number
  /** Of an answer of a call: when the store lets it go. */
  end?: number | undefined
  /** When the last of those who showed it left: its keep time counts from then. */
  left?: number
  /** The call has headers other than `accept`, a scope or a key of its own: it is not handed over. */
  own?: boolean
}

/** How many answers a client remembers. The one used longest ago goes first. */
export const MAX_KNOWN = 500
/** For how long an answer of the server counts as fresh, whatever the `staleTime`. */
export const HYDRATED_FRESH = 5000
/**
 * How long after the server fetched it an answer of `hydrate()` still counts as just fetched. An
 * older one, as of a page that was built ahead or kept by a cache, is shown and asked for again.
 */
export const HYDRATED_RECENT = 60_000

/**
 * Whether the options of a call may say whose the answer is in words that must not reach a page. A
 * header may, except `accept`, which names a format: the typed client of Hino adds it to every call.
 */
function personal(options: FetchOptions): boolean {
  const { headers, cache } = options
  if (headers !== undefined && headers !== null) {
    const plain = Object.getPrototypeOf(headers) === Object.prototype
    if (!plain || Object.keys(headers).some((name) => name.toLowerCase() !== 'accept')) return true
  }
  return typeof cache === 'object' && (cache.scope !== undefined || cache.key !== undefined)
}

/** The options of a call that cannot say whose the answer is, or that are in the URL. */
const APART = new Set([
  'query',
  'writeQuery',
  'params',
  'method',
  'baseURL',
  'signal',
  'timeout',
  'retry',
  'invalidates',
  'writeId',
  'ignoreResponseError',
  'mapError',
  'cache',
  'onRequest',
  'onResponse',
  'onError',
  'onUnauthorized',
  'parseJson',
  'update',
  'offline',
  'order',
  'keepalive',
  'priority',
])

/** Whether a drop made old what has `tags`: not what the other drop of the same change has dropped before. */
const dropped = (
  { key, tags }: { key?: string | undefined; tags: readonly string[] },
  change: { tags: readonly string[]; except?: readonly string[] | undefined; patch?: Patch | undefined },
) =>
  touches(tags, change.tags) &&
  !(change.except && touches(tags, change.except)) &&
  !(key !== undefined && change.patch?.keys.has(key))

/** The path and the query of a URL, with or without its origin. */
function pathOf(url: string): string {
  if (url.startsWith('/')) return url
  try {
    const parsed = new URL(url)
    return parsed.pathname + parsed.search
  } catch {
    return url
  }
}

const isRequest = (value: unknown): value is Request =>
  typeof Request !== 'undefined' && value instanceof Request

export interface Memory {
  /**
   * What is known of a call. It never throws. `carried`: only an answer that `dehydrate()` gives,
   * so not one of a call with headers other than `accept`, a scope or a key of its own.
   */
  known(url: FetchInput, options?: FetchOptions, carried?: boolean): Known | undefined
  /** Remembers the parsed answer of a call. `before` is the count of events when the call began. */
  take(
    url: FetchInput,
    options: FetchOptions | undefined,
    data: unknown,
    origin: Origin,
    before: number,
  ): void
  /**
   * Remembers that a call was refused, in place of an older refusal. Only a status of `REFUSALS`
   * of a call that has a `place`, so one that is cached, and nothing when something was written
   * or dropped there since the call began.
   */
  fail(
    url: FetchInput,
    options: FetchOptions | undefined,
    status: number,
    place: Omit<Origin, 'entry'> | undefined,
    before: number,
  ): void
  /**
   * The failure that is known of a call. `page`: for a page that a server renders with this
   * client, so one of its own calls that `dehydrate()` gives. Otherwise only one that `hydrate()`
   * brought: what a browser was refused itself, it asks for again.
   */
  refused(url: FetchInput, options: FetchOptions | undefined, page: boolean): Refused | undefined
  forget(url: FetchInput, options?: FetchOptions): void
  /** Keeps what is known of a call, now or later, while it is shown. Gives what ends that: its keep time begins. */
  hold(url: FetchInput, options?: FetchOptions): () => void
  dehydrate(): Dehydrated
  /** True when it took something. */
  hydrate(data: Dehydrated | null | undefined): boolean
}

/**
 * The parsed answers of one client, by the call as it is written: its method, its URL and the
 * options that may say whose the answer is. The store cannot answer at once, and neither can the
 * key (a hash, a scope), so this is what a query shows at its first read. It follows the events
 * of the client from their log, without listening: a client made for one request leaves nothing.
 *
 * An answer has an age, as in the store: it is not given once the call that stored it would keep
 * it no longer, or the call that asks (the larger of the `staleTime` and the `gcTime` of each).
 */
export function createMemory(fetcher: Fetcher, max = MAX_KNOWN): Memory {
  /** The one used last at the end. */
  const slots = new Map<string, Slot>()
  /** What is shown, and by how many. */
  const shown = new Map<string, number>()
  let seen = fetcher.changes().count
  /**
   * By how much the server's clock has been seen ahead of this one: an answer of `hydrate()` that
   * says it was stored later than now. The least it can be, and 0 for a clock that is behind.
   */
  let ahead = 0

  function nameOf(url: FetchInput, options: FetchOptions = {}): string | undefined {
    // The headers of a `Request` are not seen here, and they may say whose the answer is.
    if (isRequest(url)) return undefined
    try {
      const at = fetcher.address(url, options)
      const rest: Record<string, unknown> = {}
      for (const [name, value] of Object.entries(options)) if (!APART.has(name)) rest[name] = value
      if (typeof options.cache === 'object') {
        const { scope, vary, key } = options.cache
        if (scope !== undefined || vary !== undefined || key !== undefined) rest.cache = { scope, vary, key }
      }
      return identityOf([at.method, at.url, rest])
    } catch {
      return undefined
    }
  }

  /** What a `set` or a drop made old goes. An answer of the server has no key and no tags to compare. */
  function catchUp(): void {
    const { count, list } = fetcher.changes(seen)
    seen = count
    if (!list) {
      slots.clear()
      return
    }
    for (const change of list) {
      // Worked out for an answer of the server only: the URL of the change as `address` gives it.
      let path: string | undefined
      for (const [name, slot] of slots) {
        let old: boolean
        if (change.key === undefined) old = slot.key === undefined || dropped(slot, change)
        else if (slot.key !== undefined) {
          // Two entries that are both gone say nothing of each other: the slot goes.
          const mine = slot.entry?.deref()
          old = slot.key === change.key && (mine === undefined || mine !== change.entry.deref())
        } else {
          path ??= pathOf(fetcher.address(change.url).url)
          old = pathOf(slot.url) === path
        }
        if (old) slots.delete(name)
      }
    }
  }

  function put(name: string, slot: Slot): void {
    slots.delete(name)
    slots.set(name, slot)
    for (const oldest of slots.keys()) {
      if (slots.size <= max) break
      if (!shown.has(oldest)) slots.delete(oldest)
    }
  }

  /** What is remembered of a call, an answer or a failure, unless it is too old. */
  function find(url: FetchInput, options: FetchOptions | undefined, failed: boolean, page = false) {
    const cache = options?.cache
    const mode = typeof cache === 'object' ? cache.mode : cache
    // Such a call does not read the cache, and what is remembered is a copy of it.
    if (mode === false || mode === 'no-store') return undefined
    const name = nameOf(url, options)
    if (name === undefined) return undefined
    catchUp()
    const slot = slots.get(name)
    if (!slot || (slot.failed !== undefined) !== failed) return undefined
    const now = Date.now()
    const { since, end = Number.POSITIVE_INFINITY, left = since } = slot
    if (!shown.has(name) && (now >= end + (left - since) || now >= left + fetcher.lifetime(options))) {
      // The store has let it go, or would have for this call: what is remembered is a copy of it.
      slots.delete(name)
      return undefined
    }
    // Not of a page that a server renders with this client: it is one visitor's, from its first call on.
    if (slot.key !== undefined && !page) {
      // A `scope` that is a function is not in the name, and may say another visitor now than when
      // the call was made. One that cannot be asked at once says nothing, so nothing is known.
      const scope = fetcher.scopeNow(options)
      if (scope === false || scope !== slot.scope) {
        slots.delete(name)
        return undefined
      }
    }
    return { name, slot, fresh: slot.fresh !== undefined && now < slot.fresh }
  }

  return {
    known(url, options, carried = false) {
      const found = find(url, options, false, carried)
      if (!found || (carried && found.slot.own)) return undefined
      put(found.name, found.slot)
      const { data, key, tags, scope, at, headers } = found.slot
      return {
        data,
        key,
        tags,
        scope,
        hydrated: key === undefined,
        fresh: found.fresh,
        freshUntil: found.slot.fresh,
        storedAt: at,
        young: headers !== undefined && Date.now() < at! + fetcher.freshFor(headers, options),
      }
    },

    refused(url, options, page) {
      const found = find(url, options, true, page)
      if (!found) return undefined
      const { slot } = found
      if (page ? slot.own : slot.key !== undefined) return undefined
      return { status: slot.failed!, fresh: found.fresh, until: slot.fresh ?? 0 }
    },

    fail(url, options, status, place, before) {
      const name = nameOf(url, options)
      if (name === undefined) return
      catchUp()
      // Whatever it is now, it is not what it was refused with before.
      if (slots.get(name)?.failed !== undefined) slots.delete(name)
      if (!place || !REFUSALS.includes(status)) return
      // Something was written or dropped there since the call began: the refusal may be older.
      const { list } = fetcher.changes(before)
      const since = (change: Change) =>
        change.key === undefined ? dropped(place, change) : change.key === place.key
      if (!list || list.some(since)) return
      const now = Date.now()
      put(name, {
        failed: status,
        data: undefined,
        url: fetcher.address(url as string | URL, options).url,
        key: place.key,
        tags: place.tags,
        scope: place.scope,
        at: now,
        since: now,
        end: now + fetcher.lifetime(options),
        own: options !== undefined && personal(options),
      })
    },

    take(url, options, data, origin, before) {
      const name = nameOf(url, options)
      if (name === undefined) return
      catchUp()
      // The answer has to be the newest of its key: a drop or another answer since the call began
      // makes it old, unless the answer that was stored last is this one.
      const { list } = fetcher.changes(before)
      if (!list) return
      let newest = true
      for (const change of list) {
        if (change.key === undefined) newest &&= !dropped(origin, change)
        else if (change.key === origin.key) newest = change.entry.deref() === origin.entry
      }
      if (!newest) return void slots.delete(name)
      const { key, tags, scope } = origin
      put(name, {
        data,
        url: fetcher.address(url as string | URL, options).url,
        key,
        tags,
        scope,
        entry: new WeakRef(origin.entry),
        at: origin.entry.storedAt,
        headers: origin.entry.headers,
        since: origin.entry.storedAt,
        end: origin.entry.storedAt + fetcher.lifetime(options),
        own: options !== undefined && personal(options),
      })
    },

    forget(url, options) {
      const name = nameOf(url, options)
      if (name !== undefined) slots.delete(name)
    },

    hold(url, options) {
      const name = nameOf(url, options)
      if (name === undefined) return () => {}
      shown.set(name, (shown.get(name) ?? 0) + 1)
      return () => {
        const others = shown.get(name)! - 1
        if (others > 0) return void shown.set(name, others)
        shown.delete(name)
        const slot = slots.get(name)
        if (slot) slot.left = Date.now()
      }
    },

    dehydrate() {
      catchUp()
      // A name has the options of its call as they are written. Those that may be a credential
      // (a header, a scope, a key) must not reach the page: such an answer stays here.
      const carried = [...slots].filter(([, slot]) => !slot.own)
      const answers = carried.filter(([, slot]) => slot.failed === undefined)
      // The status alone: the body and the headers of a refusal are not remembered at all.
      const failures = carried.flatMap(([name, { url, failed, at }]) =>
        failed === undefined ? [] : [{ name, url, status: failed, at }],
      )
      return {
        v: 1,
        answers: answers.map(([name, { url, data, at }]) => ({ name, url, data, at })),
        ...(failures.length > 0 && { failures }),
      }
    },

    hydrate(data) {
      if (data?.v !== 1 || !Array.isArray(data.answers)) return false
      const failures = Array.isArray(data.failures) ? data.failures : []
      // It comes from the page: a status is read only from `failures`, and only one that a server hands over.
      const all: { name?: unknown; url?: unknown; data?: unknown; failed?: number; at?: unknown }[] = [
        ...data.answers.map((one) => ({ name: one?.name, url: one?.url, data: one?.data, at: one?.at })),
        ...failures
          .filter((one) => REFUSALS.includes(one?.status))
          .map((one) => ({ name: one.name, url: one.url, failed: one.status, at: one.at })),
      ]
      if (all.length === 0) return false
      // First what happened before: it says nothing of answers that come now.
      catchUp()
      const now = Date.now()
      const dropped = fetcher.begun().at
      const dated = (one: { at?: unknown }) =>
        typeof one?.at === 'number' && Number.isFinite(one.at) ? one.at : undefined
      // An answer from after now: the server's clock is ahead by that much, or more.
      for (const one of all) ahead = Math.max(ahead, (dated(one) ?? now) - now)
      let took = false
      for (const one of all) {
        // It comes from the page: what is not an answer is left out.
        if (typeof one?.name !== 'string' || typeof one.url !== 'string') continue
        const at = dated(one)
        /** When the server stored it, by this clock, as late as it can have been. */
        const here = at === undefined ? undefined : at - ahead
        // Fetched before a drop of this client, or nothing says when: it may be from before a
        // write, or another visitor's, as a page that was fetched ahead. The query asks.
        if (dropped !== undefined && (here === undefined || here <= dropped)) continue
        const mine = slots.get(one.name)
        if (mine?.key !== undefined) {
          // An answer of a call of this client. Only a newer one of the server takes its place.
          if (here === undefined || (mine.at !== undefined && here < mine.at)) continue
        } else if (mine && at !== undefined && mine.at !== undefined && at < mine.at) {
          // An answer of the server, by the same clock.
          continue
        }
        // Just fetched: nothing is asked. A page that was built long ago is shown, and asked for.
        // Without a time, the answer is from now.
        const recent = here === undefined || now - here <= HYDRATED_RECENT
        const fresh = recent ? now + HYDRATED_FRESH : undefined
        // Its age counts from now: a page that was built ahead is shown, however old its answers are.
        const { failed, url } = one
        put(one.name, { failed, data: one.data, url, tags: [], fresh, at: at ?? now, since: now })
        took = true
      }
      return took
    },
  }
}
