import { type CacheOptions, type CacheSetting, cacheInfo, type Entry } from './cache.js'
import type { Client, ClientOptions } from './client.js'
import type { ClientEvent } from './events.js'
import type { Whereabouts } from './fetch.js'

/**
 * The one function of a framework that a query needs. `start` runs when the first reader comes and
 * gets the function that makes the readers read again; what it returns runs when the last one goes.
 * The function given back is called where a value is read. `svelte/reactivity` has it.
 */
export type CreateSubscriber = (start: (update: () => void) => () => void) => () => void

/** What a query shows: a URL, or a URL with the options of a call. Nothing: do not fetch. */
export type QuerySource = string | URL | QueryCall | null | undefined | false

export type QueryCall = ClientOptions & { url: string | URL }

type SharedCache = Pick<
  CacheOptions,
  'staleTime' | 'gcTime' | 'staleWhileRevalidate' | 'staleIfError' | 'tags' | 'vary' | 'scope' | 'key'
>

export interface QueryOptions<T = unknown> extends SharedCache {
  /** What `current` is while there is no answer. */
  initial?: T
  /**
   * While another source loads, show the answer of the one before. Only while the URL, the query
   * or the body is what changed: with another `scope`, header or option it may be another user's.
   */
  keepPrevious?: boolean
  /** While read: fetch again, if stale, when the tab is shown again or the network returns. */
  refetchOnFocus?: boolean
  /** How many answers the query remembers, to show at once when the source comes back. 50. */
  max?: number
}

export interface Query<T = unknown, C = T | undefined> {
  /** The data, or `initial`. */
  readonly current: C
  /** A request runs or is about to. */
  readonly loading: boolean
  /** What the last request threw. The data stays. */
  readonly error: unknown
  /** Always makes a request. Never rejects: a failure is in `error`. */
  refetch(): Promise<void>
  /** Drops the path of this URL with any query, so every page and filter of a list. */
  invalidate(): Promise<void>
  /** Writes the cache: every query of this URL shows it. */
  set(value: T): Promise<void>
}

export interface CreateQuery {
  <T>(api: Client, source: () => QuerySource, options: QueryOptions<T> & { initial: T }): Query<T, T>
  <T = unknown>(api: Client, source: () => QuerySource, options?: QueryOptions<T>): Query<T>
}

/** An answer the query remembers, with where it is kept: `key` is missing when it is not cached. */
interface Remembered<T> {
  data: T
  key: string | undefined
  tags: readonly string[]
  scope: string | undefined
}

type Kept = Pick<Whereabouts, 'key' | 'tags' | 'scope'>

const callOf = (value: QuerySource): QueryCall | undefined =>
  value ? (typeof value === 'string' || value instanceof URL ? { url: value } : value) : undefined

const UNSTABLE =
  'torioki: the source of a query gives a new object each time it runs (a signal, a Blob, an instance of a class), ' +
  'so every read would be another query. Make the object once, outside the source. For a time limit there is `timeout`.'

const numbers = new WeakMap<object, number>()
let count = 0

/**
 * A source as text: equal text is the same call. It has to be known at once, where the value is
 * read, and the key of the cache is not (a scope or a header may be worked out later). Functions
 * do not count, because a source makes new ones each time it runs; an object that is not plain
 * (a `Blob`, a signal) counts as itself.
 */
function identityOf(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'function') return 'f'
    return typeof value === 'string' ? JSON.stringify(value) : `${typeof value}:${String(value)}`
  }
  if (value instanceof URL) return `url:${value.href}`
  if (value instanceof Date) return `date:${value.getTime()}`
  if (value instanceof URLSearchParams) return `search:${value}`
  if (value instanceof Headers) return `headers:${identityOf([...value].sort())}`
  if (Array.isArray(value)) return `[${value.map(identityOf).join(',')}]`
  const prototype = Object.getPrototypeOf(value)
  if (prototype === Object.prototype || prototype === null) {
    const fields = Object.entries(value)
      .filter(([, field]) => field !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${fields.map(([name, field]) => `${JSON.stringify(name)}:${identityOf(field)}`).join(',')}}`
  }
  if (!numbers.has(value)) numbers.set(value, ++count)
  return `#${numbers.get(value)}`
}

/** The `cache` of a call: that of the source over the options of the query. */
function cacheOf(
  own: CacheSetting | undefined,
  shared: SharedCache,
  reload: boolean,
): CacheSetting | undefined {
  if (own === false) return own
  // A string says how to read the cache. The options of the query, the `scope` among them, stay.
  if (typeof own === 'string') {
    const mode = reload && own !== 'no-store' ? 'reload' : own
    return Object.values(shared).some((value) => value !== undefined) ? { ...shared, mode } : mode
  }
  const options: CacheOptions = { ...shared, ...(typeof own === 'object' ? own : undefined) }
  if (reload) options.mode = 'reload'
  return Object.values(options).some((value) => value !== undefined) ? options : own
}

const touches = (tags: readonly string[], dropped: readonly string[]) =>
  dropped.some((tag) => tags.includes(tag))

/** Runs `again` when the tab is shown again or the network returns. Gives the function that stops. */
function watchReturn(again: () => void): () => void {
  const page = typeof document === 'undefined' ? undefined : document
  const shown = () => {
    if (page?.visibilityState === 'visible') again()
  }
  page?.addEventListener('visibilitychange', shown)
  globalThis.addEventListener?.('online', again)
  return () => {
    page?.removeEventListener('visibilitychange', shown)
    globalThis.removeEventListener?.('online', again)
  }
}

/**
 * Makes `query` for a framework. Nothing of the framework is used but `createSubscriber`: what a
 * query knows is in plain variables, and the readers are told to read again.
 */
export function createQuery(createSubscriber: CreateSubscriber): CreateQuery {
  return <T>(api: Client, source: () => QuerySource, options: QueryOptions<T> = {}): Query<T, any> => {
    const { initial, keepPrevious = false, refetchOnFocus = false, max = 50, ...shared } = options

    /** The answers by the identity of their source, the one used last at the end. */
    const remembered = new Map<string, Remembered<T>>()
    let id: string | undefined
    /** The source without its URL, query and body: what `keepPrevious` needs to be the same. */
    let frame: string | undefined
    /** The source gives another object at each run: it is off, with an error. */
    let broken = false
    let call: QueryCall | undefined
    /** Where the call of `id` is kept. Known once a load has asked. */
    let place: Whereabouts | undefined

    let has = false
    let data: T | undefined
    /** Whose answer `data` is. With `keepPrevious` it may be that of another source. */
    let owner:
      | { id: string; key: string | undefined; scope: string | undefined; frame: string | undefined }
      | undefined
    let loading = false
    let error: unknown

    /** Grows with everything that makes a running load old. Only the newest one is taken. */
    let turn = 0
    let controller: AbortController | undefined
    /** A load of this turn runs: it is the one that takes the `set` events of its key. */
    let busy = false
    let latest: Entry | undefined
    let running: Promise<void> = Promise.resolve()
    let writing = 0

    let active = false
    let due = false
    let queued = false
    let update: () => void = () => {}
    let seen = api.drops()

    const next = () => {
      busy = false
      latest = undefined
      controller?.abort()
      controller = undefined
      return ++turn
    }

    /** A drop that nobody heard: which answers it made old is not known, so none is remembered. */
    const catchUp = () => {
      const drops = api.drops()
      if (drops !== seen) remembered.clear()
      seen = drops
    }

    /**
     * An answer that is not cached has no key that says whose it is, so it is shown only while the
     * query is read: a reader that comes later may be another user.
     */
    const forgetUncached = () => {
      for (const [name, answer] of remembered) if (answer.key === undefined) remembered.delete(name)
      if (has && owner?.key === undefined) {
        has = false
        data = undefined
        owner = undefined
      }
    }

    const remember = (name: string, value: T, where: Kept) => {
      remembered.delete(name)
      remembered.set(name, { data: value, key: where.key, tags: where.tags, scope: where.scope })
      for (const oldest of remembered.keys()) {
        if (remembered.size <= max) break
        remembered.delete(oldest)
      }
    }

    /** Of the source that `id` names. */
    const show = (name: string, value: T, where: Kept) => {
      has = true
      data = value
      owner = { id: name, key: where.key, scope: where.scope, frame }
      remember(name, value, where)
    }

    /**
     * Runs the source, so that who reads follows the state it reads. With another source: what is
     * known of it is shown, and the load is left for later. Only plain variables change here: a
     * framework refuses a change of its state while a value is being worked out.
     */
    const sync = () => {
      let to = callOf(source())
      const objects = count
      let name = to && identityOf(to)
      // An object that was not seen before. If a second run gives yet another one, every read is
      // another source: each answer would make the readers read again, and ask again, without end.
      const unstable = count !== objects && identityOf(callOf(source())) !== name
      if (unstable) {
        to = undefined
        name = undefined
      }
      call = to
      if (name === id && unstable === broken) return
      if (!active) catchUp()
      id = name
      broken = unstable
      next()
      place = undefined
      error = unstable ? new TypeError(UNSTABLE) : undefined
      frame = to && identityOf({ ...to, url: undefined, query: undefined, body: undefined })
      const known = name === undefined ? undefined : remembered.get(name)
      if (known) {
        has = true
        data = known.data
        owner = { id: name!, key: known.key, scope: known.scope, frame }
        remember(name!, known.data, known)
      } else if (name === undefined || !keepPrevious || owner?.frame !== frame) {
        // A source that is off shows nothing, also with `keepPrevious`: it may be a user who left.
        // So does one that differs in more than what it asks for: it may be another user's.
        has = false
        data = undefined
        owner = undefined
      }
      due = name !== undefined
      loading = false
      if (active) schedule()
    }

    const schedule = () => {
      if (queued) return
      queued = true
      queueMicrotask(() => {
        queued = false
        if (active && due) void load(false)
      })
    }

    /** Shows what is kept, then asks when there was nothing or it is stale. It never rejects. */
    const load = (reload: boolean): Promise<void> => {
      const mine = next()
      const name = id!
      const { url, ...rest } = call!
      const current = () => turn === mine
      const abort = new AbortController()
      controller = abort
      const signal = rest.signal ? AbortSignal.any([rest.signal, abort.signal]) : abort.signal
      // Who read `loading` while the load was due has seen it true already.
      const told = loading || due
      due = false
      busy = true
      loading = true
      if (!told) update()
      running = (async () => {
        try {
          const base = { ...rest, cache: cacheOf(rest.cache, shared, false) }
          const where = await api.where(url, base)
          if (!current()) return
          if (has && owner && (owner.id === name ? owner.key !== where.key : owner.scope !== where.scope)) {
            // The same source is kept elsewhere now: another scope or header. Or what is shown is
            // the answer of the source before, and the scope is another. It may be another user's.
            has = false
            data = undefined
            owner = undefined
            remembered.delete(name)
            update()
          }
          // Heard while the key was asked for, under the old one: it may be another user's.
          if (place && place.key !== where.key) latest = undefined
          place = where
          if (!reload && where.key !== undefined) {
            const kept = await api.peek<T>(url, base)
            if (!current()) return
            if (kept) {
              show(name, kept.data, where)
              if (!kept.stale) {
                // Written while it was read, and newer than what was read.
                for (let entry = latest; entry; entry = latest === entry ? undefined : latest) {
                  const value = await api.read<T>(entry, rest)
                  if (!current()) return
                  show(name, value, where)
                }
                error = undefined
                return
              }
              update()
            }
          }

          let value: T | undefined
          let from: Entry | undefined
          let failure: unknown
          let failed = false
          try {
            // A query reads, whatever its method: were its POST taken for a write, it would drop itself and
            // load again without end.
            const cache = cacheOf(rest.cache, shared, reload)
            // A bad status is a failure of a query, whatever the client says.
            const call = { ...rest, cache, invalidates: false, signal, ignoreResponseError: false } as const
            const raw = await api.raw<T>(url, call)
            value = raw.data
            from = cacheInfo(raw.response)?.entry
          } catch (thrown) {
            failed = true
            failure = thrown
          }
          if (!current()) return
          // An answer stored while the request ran, which is not its own, was written after it began.
          for (let entry = latest; entry && (failed || entry !== from); entry = latest) {
            value = await api.read<T>(entry, rest)
            if (!current()) return
            from = entry
            failed = false
          }
          if (failed) throw failure
          show(name, value as T, where)
          error = undefined
        } catch (thrown) {
          if (current()) error = thrown
        } finally {
          if (current()) {
            busy = false
            latest = undefined
            controller = undefined
            loading = false
            update()
          }
        }
      })()
      return running
    }

    const hear = (event: ClientEvent) => {
      // An event that was on its way when the last reader went.
      if (!active) return
      if (event.type === 'invalidate') {
        seen = api.drops()
        for (const [name, answer] of remembered) {
          if (touches(answer.tags, event.tags)) remembered.delete(name)
        }
        // The old data stays while the new is fetched.
        if (id !== undefined && place && touches(place.tags, event.tags)) void load(false)
        return
      }
      // What this query writes, it shows itself.
      if (writing > 0) return
      for (const [name, answer] of remembered) {
        if (answer.key === event.key && name !== id) remembered.delete(name)
      }
      if (id === undefined || !place || place.key !== event.key) return
      if (busy) {
        latest = event.entry
        return
      }
      const mine = next()
      const name = id
      const where = place
      const settle = (apply: () => void) => {
        if (turn !== mine) return
        apply()
        loading = false
        update()
      }
      api.read<T>(event.entry, call).then(
        (value) =>
          settle(() => {
            show(name, value, where)
            error = undefined
          }),
        (thrown) =>
          settle(() => {
            error = thrown
          }),
      )
    }

    const subscribe = createSubscriber((notify) => {
      update = notify
      active = true
      catchUp()
      forgetUncached()
      // The next reader checks again.
      if (id !== undefined) due = true
      schedule()
      const off = api.subscribe(hear)
      const stop = refetchOnFocus
        ? watchReturn(() => {
            if (active && id !== undefined) void load(false)
          })
        : undefined
      return () => {
        active = false
        update = () => {}
        off()
        stop?.()
        next()
        loading = false
        seen = api.drops()
        forgetUncached()
      }
    })

    const read = () => {
      subscribe()
      sync()
    }

    return {
      get current() {
        read()
        return has ? data : initial
      },
      get loading() {
        read()
        return loading || (active && due)
      },
      get error() {
        read()
        return error
      },

      async refetch() {
        sync()
        if (id !== undefined) await load(true)
      },

      async invalidate() {
        sync()
        if (id === undefined) return
        const { url, ...rest } = call!
        const where = place ?? (await api.where(url, { ...rest, cache: cacheOf(rest.cache, shared, false) }))
        await api.invalidate({ exact: where.url })
        // While it is read, the event has started the load.
        if (active) await running
      },

      async set(value: T) {
        sync()
        if (id === undefined) return
        const name = id
        const { url, ...rest } = call!
        const base = { ...rest, cache: cacheOf(rest.cache, shared, false) }
        let where: Whereabouts
        writing++
        try {
          where = await api.where(url, base)
          await api.set(url, value, base)
        } finally {
          writing--
        }
        if (id !== name) {
          if (active) remember(name, value, where)
          return
        }
        next()
        place = where
        show(name, value, where)
        error = undefined
        loading = false
        update()
      },
    }
  }
}
