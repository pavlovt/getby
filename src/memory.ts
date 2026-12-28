import type { Entry } from './cache.js'
import type { Fetcher, FetchInput, FetchOptions } from './fetch.js'
import { identityOf } from './identity.js'

/** What a client knows of a call at once, without a read of the store. */
export interface Known<T = unknown> {
  data: T
  /** Where it is kept. Not there for an answer of the server, until a call has asked. */
  key?: string | undefined
  tags: readonly string[]
  scope?: string | undefined
  /** It came with `hydrate()`, and no call of this client has confirmed it yet. */
  hydrated: boolean
  /** It came with `hydrate()` a moment ago: the server has just fetched it. */
  fresh: boolean
  /** When the answer was stored, in milliseconds since 1970. */
  storedAt?: number | undefined
}

/** What `api.dehydrate()` gives and `api.hydrate()` takes: plain data, for the framework to carry. */
export interface Dehydrated {
  v: 1
  answers: { name: string; url: string; data: unknown; at?: number | undefined }[]
}

/** Where an answer is kept, and the entry it was parsed from. */
export interface Origin {
  key: string
  tags: readonly string[]
  scope?: string | undefined
  entry: Entry
}

interface Slot {
  data: unknown
  /** The URL as `address` gives it. */
  url: string
  key?: string | undefined
  tags: readonly string[]
  scope?: string | undefined
  entry?: WeakRef<Entry>
  /** Of `hydrate()`: until when it counts as fresh. */
  fresh?: number
  at?: number | undefined
}

/** How many answers a client remembers. The one used longest ago goes first. */
export const MAX_KNOWN = 500
/** For how long an answer of the server counts as fresh, whatever the `staleTime`. */
export const HYDRATED_FRESH = 5000

/** The options of a call that cannot say whose the answer is, or that are in the URL. */
const APART = new Set([
  'query',
  'params',
  'method',
  'baseURL',
  'signal',
  'timeout',
  'retry',
  'invalidates',
  'ignoreResponseError',
  'mapError',
  'cache',
  'onRequest',
  'onResponse',
  'onError',
  'onUnauthorized',
  'parseJson',
  'keepalive',
  'priority',
])

const touches = (tags: readonly string[], dropped: readonly string[]) =>
  dropped.some((tag) => tags.includes(tag))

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
  /** What is known of a call. It never throws. */
  known(url: FetchInput, options?: FetchOptions): Known | undefined
  /** Remembers the parsed answer of a call. `before` is the count of events when the call began. */
  take(
    url: FetchInput,
    options: FetchOptions | undefined,
    data: unknown,
    origin: Origin,
    before: number,
  ): void
  forget(url: FetchInput, options?: FetchOptions): void
  dehydrate(): Dehydrated
  /** True when it took something. */
  hydrate(data: Dehydrated | null | undefined): boolean
}

/**
 * The parsed answers of one client, by the call as it is written: its method, its URL and the
 * options that may say whose the answer is. The store cannot answer at once, and neither can the
 * key (a hash, a scope), so this is what a query shows at its first read. It follows the events
 * of the client from their log, without listening: a client made for one request leaves nothing.
 */
export function createMemory(fetcher: Fetcher, max = MAX_KNOWN): Memory {
  /** The one used last at the end. */
  const slots = new Map<string, Slot>()
  let seen = fetcher.changes().count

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
        if (change.key === undefined) old = slot.key === undefined || touches(slot.tags, change.tags)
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
      slots.delete(oldest)
    }
  }

  return {
    known(url, options) {
      const cache = options?.cache
      const mode = typeof cache === 'object' ? cache.mode : cache
      // Such a call does not read the cache, and what is remembered is a copy of it.
      if (mode === false || mode === 'no-store') return undefined
      const name = nameOf(url, options)
      if (name === undefined) return undefined
      catchUp()
      const slot = slots.get(name)
      if (!slot) return undefined
      put(name, slot)
      const { data, key, tags, scope, at } = slot
      const fresh = slot.fresh !== undefined && Date.now() < slot.fresh
      return { data, key, tags, scope, hydrated: key === undefined, fresh, storedAt: at }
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
        if (change.key === undefined) newest &&= !touches(origin.tags, change.tags)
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
      })
    },

    forget(url, options) {
      const name = nameOf(url, options)
      if (name !== undefined) slots.delete(name)
    },

    dehydrate() {
      catchUp()
      return { v: 1, answers: [...slots].map(([name, { url, data, at }]) => ({ name, url, data, at })) }
    },

    hydrate(data) {
      if (data?.v !== 1 || !Array.isArray(data.answers) || data.answers.length === 0) return false
      // First what happened before: it says nothing of answers that come now.
      catchUp()
      const fresh = Date.now() + HYDRATED_FRESH
      let took = false
      for (const one of data.answers) {
        // It comes from the page: what is not an answer is left out.
        if (typeof one?.name !== 'string' || typeof one.url !== 'string') continue
        // A page built long ago says when: without it, the answer is from now.
        put(one.name, { data: one.data, url: one.url, tags: [], fresh, at: one.at ?? Date.now() })
        took = true
      }
      return took
    },
  }
}
