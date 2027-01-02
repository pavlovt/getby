import { type CacheOptions, type CacheSetting, cacheInfo, type Entry, joinNames } from './cache.js'
import {
  type Client,
  type ClientOptions,
  dropsBegun,
  handedOver,
  lifetimeOf,
  refusedBy,
  refusedWith,
  scopeNow,
  sharedBetweenVisitors,
  type TypedClient,
  taken,
} from './client.js'
import { type ClientEvent, touches } from './events.js'
import { JOINS, type Whereabouts } from './fetch.js'
import { identityOf, numbered, sameData } from './identity.js'
import { eitherSignal } from './network.js'
import type { Held, InitialOf, SourceOf } from './query-types.js'

/**
 * The one function of a framework that a query needs. `start` runs when the first reader comes and
 * gets the function that makes the readers read again; what it returns runs when the last one goes.
 * The function given back is called where a value is read. `svelte/reactivity` has it.
 */
export type CreateSubscriber = (start: (update: () => void) => () => void) => () => void

/** What a query shows: a URL, or a URL with the options of a call. Nothing: do not fetch. */
export type QuerySource = string | URL | QueryCall | null | undefined | false

/** A source with the options of its call: `{ url: '/todos', query: { done: false } }`. */
export type QueryCall = ClientOptions & {
  /** Where the call goes: `url: '/todos'`. */
  url: string | URL
}

/**
 * A call that another typed client made, such as the `request()` of Hino's client. It carries the
 * type of the answer in `~data`, and the query takes it from there.
 */
export type TypedSource<T> =
  | (QueryCall & {
      /** The type of the answer, for the compiler only. */
      '~data'?: T
    })
  | null
  | undefined
  | false

type SharedCache = Pick<
  CacheOptions,
  | 'staleTime'
  | 'followMaxAge'
  | 'gcTime'
  | 'staleWhileRevalidate'
  | 'staleIfError'
  | 'tags'
  | 'vary'
  | 'scope'
  | 'key'
>

/** The options of a query: `{ initial: [], keepPrevious: true }`. */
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
  /** While read: fetch again, if stale, when the network returns. `refetchOnFocus` does that too. */
  refetchOnReconnect?: boolean
  /**
   * How many answers the query remembers by itself, to show at once when the source comes back. 50.
   * In a browser the client remembers them too, for every query.
   */
  max?: number
  /**
   * While read, and while the page is shown: ask again this many milliseconds after the last answer
   * or failure, whatever the `staleTime`. A function gets the data and can stop it with `false`.
   */
  refetchInterval?: number | ((data: T | undefined) => number | false)
  /**
   * A request ends and its answer is kept also when nobody waits for it any more: the page was left,
   * or the source is another one. Without it the request is aborted. And what was shown is kept for
   * its `gcTime` from when its last reader left, not from when it came. Only of a call that is cached.
   */
  finish?: boolean
  /** Only with `SelectOptions`, which give `current` another type. */
  select?: never
}

/** The options of a query that shows a part of its answer, or something made of it. */
export type SelectOptions<T, R> = Omit<QueryOptions<T>, 'initial' | 'select'> & {
  /** `current` is what this gives for the data. The cache and `set` have the whole of it. */
  select: (data: T) => R
  /** What `current` is while there is no answer. It is not given to `select`. */
  initial?: R
}

/** A value, or what to make of the old one. A function that gives `undefined` changes nothing. */
export type NewValue<T> = T | ((old: T | undefined) => T | undefined)

/** What a query gives: `current`, `loading`, `error` and what can be done with them. */
export interface Query<T = unknown, C = T | undefined> {
  /** The data, or `initial`. */
  readonly current: C
  /** A request runs or is about to. */
  readonly loading: boolean
  /** What the last request threw. The data of this source stays. */
  readonly error: unknown
  /**
   * What is shown is known to be old: kept longer than its `staleTime`, of a path that was just
   * dropped and is not here again yet, or of the source before (`keepPrevious`).
   */
  readonly stale: boolean
  /** When the answer that is shown was stored, in milliseconds since 1970. */
  readonly storedAt: number | undefined
  /** Always makes a request. Never rejects: a failure is in `error`. */
  refetch(): Promise<void>
  /** Drops the path of this URL with any query, so every page and filter of a list. */
  invalidate(): Promise<void>
  /** Writes the cache: every query of this URL shows it. */
  set(value: NewValue<T>): Promise<void>
  /**
   * Shows `value` now and runs `write`. When it fails, the value before comes back, the path is
   * fetched again, and the failure is thrown.
   */
  change<R>(value: NewValue<T>, write: () => R | PromiseLike<R>): Promise<R>
  /**
   * Fetches now for the present source, unless a fresh answer is kept, and gives what `current`
   * is then. Also on a server, and with nobody reading. Never rejects: a failure is in `error`.
   *
   * With nobody reading and a client that is shared between visitors, as that of a module is on a
   * server, the query keeps nothing: this gives the answer, or `initial` for a failure, and
   * `current` and `error` stay as they were.
   */
  load(): Promise<C>
  /**
   * From now on the query hears no drop, asks for nothing and keeps what it shows, also when its
   * source changes: for a page that is about to delete what it shows. A request that runs is ended.
   * `refetch()` or `load()` starts it again, such as when the delete failed.
   */
  stop(): void
  /**
   * Lets go of all that the query shows and remembers: `current` is `initial` at once, and `error`
   * is gone. A request that runs is ended. While it is read it asks again, as at its first read, so
   * an answer that the client keeps is shown: `api.invalidate()` drops those. For data of a visitor
   * who leaves. A query that was stopped stays stopped.
   */
  clear(): void
}

/**
 * The signature that reads the type from what it is given is the first, so that a source is read
 * as it is written (`const`: `status: 'open'` is not any string) before another signature reads it
 * as any string. It is the last too: the compiler shows the error of the last one, and this one
 * says what a source may be with either kind of client. Between them: the type that is named, with
 * a source that carries its type and with a plain one.
 */
export interface CreateQuery<More = unknown> {
  /**
   * With a client that knows its API, the path that the source gives says the type of the answer.
   * With any other client it is the type that the source carries, that of `initial`, or `unknown`.
   */
  <A extends Client | TypedClient<any>, const S extends SourceOf<A>, I extends InitialOf<A, S> = undefined>(
    api: A,
    source: () => S,
    options?: Omit<QueryOptions<Held<A, S, I>>, 'initial'> & { initial?: I } & More,
  ): Query<Held<A, S, I>, [I] extends [undefined] ? Held<A, S, I> | undefined : Held<A, S, I>>
  <A extends Client | TypedClient<any>, const S extends SourceOf<A>, R>(
    api: A,
    source: () => S,
    options: SelectOptions<Held<A, S, undefined>, R> & { initial: R } & More,
  ): Query<Held<A, S, undefined>, R>
  <A extends Client | TypedClient<any>, const S extends SourceOf<A>, R>(
    api: A,
    source: () => S,
    options: SelectOptions<Held<A, S, undefined>, R> & More,
  ): Query<Held<A, S, undefined>, R | undefined>
  <T, R>(
    api: Client,
    source: () => TypedSource<T>,
    options: SelectOptions<T, R> & { initial: R } & More,
  ): Query<T, R>
  <T, R>(
    api: Client,
    source: () => TypedSource<T>,
    options: SelectOptions<T, R> & More,
  ): Query<T, R | undefined>
  <T, R>(
    api: Client,
    source: () => QuerySource,
    options: SelectOptions<T, R> & { initial: R } & More,
  ): Query<T, R>
  <T, R>(api: Client, source: () => QuerySource, options: SelectOptions<T, R> & More): Query<T, R | undefined>
  <T>(
    api: Client,
    source: () => TypedSource<T>,
    options: QueryOptions<T> & { initial: T } & More,
  ): Query<T, T>
  <T>(api: Client, source: () => TypedSource<T>, options?: QueryOptions<T> & More): Query<T>
  <T>(api: Client, source: () => QuerySource, options: QueryOptions<T> & { initial: T } & More): Query<T, T>
  <T = unknown>(api: Client, source: () => QuerySource, options?: QueryOptions<T> & More): Query<T>
  <A extends Client | TypedClient<any>, const S extends SourceOf<A>, I extends InitialOf<A, S> = undefined>(
    api: A,
    source: () => S,
    options?: Omit<QueryOptions<Held<A, S, I>>, 'initial'> & { initial?: I } & More,
  ): Query<Held<A, S, I>, [I] extends [undefined] ? Held<A, S, I> | undefined : Held<A, S, I>>
}

/** An answer the query remembers, with where it is kept. One that is not cached is not remembered. */
interface Remembered<T> {
  data: T
  key: string
  tags: readonly string[]
  scope: string | undefined
  at: number | undefined
}

type Kept = Pick<Whereabouts, 'key' | 'tags' | 'scope'>

/** Whose answer is shown. With `keepPrevious` it may be that of another source. */
interface Owner {
  id: string
  key: string | undefined
  scope: string | undefined
  frame: string | undefined
  /** An answer of the server: where it is kept is not known until a load has asked. */
  adopt: boolean
  /**
   * Of an answer of the server that came a moment ago: until when the first load asks for nothing,
   * in milliseconds since 1970. 0 for any other answer.
   */
  fresh: number
}

/** Whether what a server handed over still counts as just fetched. */
const still = (until: number | undefined) => until !== undefined && Date.now() < until

const callOf = (value: QuerySource): QueryCall | undefined =>
  value ? (typeof value === 'string' || value instanceof URL ? { url: value } : value) : undefined

const UNSTABLE =
  'getby: the source of a query gives a new object each time it runs (a signal, a Blob, an instance of a class), ' +
  'so every read would be another query. Make the object once, outside the source. For a time limit there is `timeout`.'

/** The `cache` of a call: that of the source over the options of the query. `vary` and `tags` are joined. */
export function cacheOf(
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
  if (typeof own === 'object') {
    const vary = joinNames(shared.vary, own.vary)
    const tags = joinNames(shared.tags, own.tags)
    if (vary) options.vary = vary
    if (tags) options.tags = tags
  }
  if (reload) options.mode = 'reload'
  return Object.values(options).some((value) => value !== undefined) ? options : own
}

/** What a timer of the platform holds, in milliseconds. */
const LONGEST_WAIT = 2 ** 31 - 1

/** A `change` that wrote: what it found, what it showed, and how many drops had begun when it was called. */
interface Changed<T> {
  name: string
  before: T | undefined
  next: T
  drops: number
  failed: boolean
  /** The change that wrote `before`, while it ran or after it failed. */
  earlier: Changed<T> | undefined
}

/**
 * Runs `again` when the tab is shown again or the network returns, which `online` says. Gives the
 * function that stops.
 */
function watchReturn(again: (online: boolean) => void): () => void {
  const page = typeof document === 'undefined' ? undefined : document
  const shown = () => {
    if (page?.visibilityState === 'visible') again(false)
  }
  const online = () => again(true)
  page?.addEventListener('visibilitychange', shown)
  globalThis.addEventListener?.('online', online)
  return () => {
    page?.removeEventListener('visibilitychange', shown)
    globalThis.removeEventListener?.('online', online)
  }
}

/**
 * Makes `query` for a framework. Nothing of the framework is used but `createSubscriber`: what a
 * query knows is in plain variables, and the readers are told to read again.
 */
export function createQuery(createSubscriber: CreateSubscriber, page?: PageOf): CreateQuery {
  // The types of a client that knows its API are checked where it is called: it runs as any other.
  return ((api: Client, source: () => QuerySource, options?: Loose<unknown>) =>
    builder(createSubscriber, false, page)(api, source, options).query) as CreateQuery
}

/**
 * For an entry of this package that renders a page on a server with the client that fetched, as
 * Vue and Angular do. It says what a query may show there, so that the HTML has what the browser
 * will have at its first read, and no more:
 *
 * - `'carried'`: only an answer that `dehydrate()` gives. A failure, an answer that is not cached
 *   and one of a call with headers, a `scope` or a `key` of its own are not shown.
 * - `'nothing'`: no answer, as with a client whose answers are not handed over.
 *
 * In both, `loading` is true while the source is on and no answer is shown, as it is in the browser
 * that has to ask. Nothing, as in a browser, leaves the query as it is.
 */
export type PageOf = () => 'carried' | 'nothing' | undefined

/** The options of a query as the code reads them, whatever `select` makes of the types. */
type Loose<T> = Omit<QueryOptions<T>, 'select' | 'initial'> & {
  select?: ((data: T) => unknown) | undefined
  initial?: unknown
}

/** The options that are the cache's, as text: a hook counts them as a part of its source. */
function sharedOf(options: Loose<never>): SharedCache {
  const {
    initial,
    keepPrevious,
    refetchOnFocus,
    refetchOnReconnect,
    max,
    refetchInterval,
    select,
    ...shared
  } = options
  return shared
}

/** What differs between two sources that differ only in an object that is not plain. */
/** How many sources in a row a query goes over to with no answer read in between, before it stops. */
const RESTLESS = 100
/** The milliseconds a source has to stay before a query that stopped asks again. Twice as long each time. */
const REST = 1000

const NEVER_STAYS =
  `getby: the source of a query was another one ${RESTLESS} times in a row, and none stayed until its answer was read. ` +
  'A source that differs on every run by time or chance, such as `query: { t: Date.now() }`, would ask without end. ' +
  'The query asks again when its source has stayed the same for a while.'

const shapeOf = (name: string) => name.replace(/#\d+/g, '#')

/**
 * Makes a query, and for a hook what is beside it. `hook`: the source is a value that is set with
 * `go`, and the options may be others at each render.
 */
function builder(createSubscriber: CreateSubscriber, hook = false, page?: PageOf) {
  return <T>(api: Client, source: () => QuerySource, options: Loose<T> = {}) => {
    let { initial, keepPrevious = false, max = 50, refetchInterval, finish = false, select } = options
    let { refetchOnFocus = false, refetchOnReconnect = false } = options
    let shared = sharedOf(options as Loose<never>)
    /** Of a hook: the options of the cache, which are a part of what the source is. */
    let tail = hook ? identityOf(shared) : ''
    /** Of a hook: the source gave another object at three renders, one after another. */
    let verdict = false
    /** How many renders in a row have given another object. */
    let suspect = 0
    let lastName: string | undefined
    let lastShape: string | undefined

    /** The answers by the identity of their source, the one used last at the end. */
    const remembered = new Map<string, Remembered<T>>()
    let id: string | undefined
    /** The source without its URL, query, path parameters and body: what `keepPrevious` needs to be the same. */
    let frame: string | undefined
    /** Why the query is off, with an error: the source gives another object at each run, or it never stays. */
    let broken: string | undefined
    /** The source as it was read last, also while the query is stopped. */
    let wanted: string | undefined
    /** How many sources in a row it went over to, with no answer read in between. */
    let restless = 0
    /** The load of the source it is at has ended, with an answer or a failure. */
    let ended = false
    /** It went over too often: nothing is asked until the source has stayed for `rest` milliseconds. */
    let stopped = false
    let rest = 0
    let pause: ReturnType<typeof setTimeout> | undefined
    let call: QueryCall | undefined
    /** Where the call of `id` is kept. Known once a load has asked. */
    let place: Whereabouts | undefined

    let has = false
    let data: T | undefined
    let owner: Owner | undefined
    let loading = false
    let error: unknown
    /** `error` is a failure that a server handed over, for this source. `fresh`: until when nothing is asked. */
    let refused: { id: string; fresh: number } | undefined

    /** Grows with everything that makes a running load old. Only the newest one is taken. */
    let turn = 0
    let controller: AbortController | undefined
    /** A load of this turn runs: it is the one that takes the `set` events of its key. */
    let busy = false
    /** That load was left to stand for a second drop of one change: if it fails, another is made. */
    let skipped = false
    let latest: Entry | undefined
    let running: Promise<void> = Promise.resolve()
    let writing = 0
    /** Writes of `change` that run: nothing is asked in between them by itself. */
    let changing = 0
    /** One write after another, so that a function gets what the one before left. */
    let writes: Promise<unknown> = Promise.resolve()
    /** The changes since the first of those that run, so that one that fails knows what was saved. */
    let changes: Changed<T>[] = []
    /** The paths of changes that failed: the server is asked when none runs any more. */
    const owed = new Map<string, { url: string | URL; base: ClientOptions }>()

    /** When the answer that is shown was stored, and whether it is known to be old. */
    let at: number | undefined
    let old = false
    let chosen: { value: unknown } | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    /** The milliseconds that `timer` was set for, and when that wait began. */
    let waiting = 0
    let since = 0

    let active = false
    /** Of `stop()`: nothing is asked, and what is shown stays, until it is asked for by hand. */
    let quit = false
    /** How often `clear()` was called: a write that began before it does not show what it wrote. */
    let cleared = 0
    /** The load that was running when what it asks for was deleted: its answer is old. */
    let overtaken: number | undefined
    let due = false
    let queued = false
    let update: () => void = () => {}
    let seen = api.drops()
    /** The client may serve many visitors, as that of a module does on a server. */
    const apart = sharedBetweenVisitors(api)
    /**
     * Nobody follows the query, and its client may serve many visitors: nothing says whose a read
     * is, and the next one may be another visitor's. So the query keeps nothing of what is done
     * then: no answer, no failure and no value that was written. `load()` gives the answer to the
     * one who asked. While it is followed it is one sitting, as a page in a browser is.
     */
    const nobody = () => apart && !active
    /** Of a hook: the source it has gone over to. */
    let value = hook ? source() : undefined
    const from = hook ? () => value : source

    /** With `finish`: the answer of the load that runs is kept somewhere, so it may outlive its readers. */
    let keeps = false
    /** With `finish`: the loads that were left and go on, by source. */
    const leftOver = new Map<AbortController, string>()
    const endLeft = (name?: string) => {
      for (const [one, of] of leftOver) if (name === undefined || of === name) one.abort()
    }
    /** What the load that runs asks for. */
    let runsFor = ''

    /** With `finish`: ends what has the client keep the answer that is shown. */
    let release: (() => void) | undefined
    /** When the last reader left. */
    let left = 0

    /** `leaves`: nobody waits for the request any more, and no other one takes its place. */
    const next = (leaves = false) => {
      clearTimeout(timer)
      timer = undefined
      busy = false
      skipped = false
      latest = undefined
      if (leaves) {
        release?.()
        release = undefined
      }
      if (!(leaves && keeps && place?.key !== undefined)) controller?.abort()
      else if (controller) leftOver.set(controller, runsFor)
      controller = undefined
      return ++turn
    }

    /** A drop that nobody heard: which answers it made old is not known, so none is remembered. */
    const catchUp = () => {
      const drops = api.drops()
      if (drops !== seen) {
        remembered.clear()
        // An answer of the server may be one of those: it is checked as any other.
        if (owner) owner.fresh = 0
        if (refused) refused.fresh = 0
      }
      seen = drops
    }

    /**
     * An answer that is not cached has no key that says whose it is, so it is shown only while the
     * query is read: a reader that comes later may be another user.
     */
    const forgetUncached = () => {
      if (has && owner?.key === undefined && !owner?.adopt) {
        has = false
        data = undefined
        owner = undefined
      }
    }

    /**
     * What is shown was stored longer ago than its call keeps an answer: a reader that comes now
     * does not see it. While the query is read it stays, as on any page that is left open. Not an
     * answer of the server that no call has confirmed: its time is the server's, and the page has it.
     */
    const forgetOld = () => {
      if (!has || !call || !owner || owner.id !== id || owner.adopt) return
      if (Date.now() < Math.max(at ?? 0, finish ? left : 0) + lifetimeOf(api, baseOf(call).base)) return
      has = false
      data = undefined
      owner = undefined
    }

    /**
     * Only an answer that is cached, and so has an age and a key that says whose it is. One of a
     * call with `cache: false` is shown while its source stays, and asked for anew when it comes back.
     */
    const remember = (name: string, value: T, where: Kept, stored: number | undefined) => {
      remembered.delete(name)
      if (where.key === undefined) return
      remembered.set(name, { data: value, key: where.key, tags: where.tags, scope: where.scope, at: stored })
      for (const oldest of remembered.keys()) {
        if (remembered.size <= max) break
        remembered.delete(oldest)
      }
    }

    /**
     * Of the source that `id` names. An answer that says the same as the one shown keeps its
     * object, so that who compares `current` sees no change. `exact`: the value itself.
     */
    const show = (name: string, value: T, where: Kept, stored = Date.now(), isOld = false, exact = false) => {
      if (!exact && has && owner?.id === name && sameData(data, value)) value = data as T
      has = true
      data = value
      at = stored
      old = isOld
      refused = undefined
      owner = { id: name, key: where.key, scope: where.scope, frame, adopt: false, fresh: 0 }
      remember(name, value, where, stored)
    }

    /** How long until the next request of `refetchInterval`. 0: none. */
    const interval = (report = true) => {
      let ms: number | false | undefined
      try {
        ms = typeof refetchInterval === 'function' ? refetchInterval(has ? data : undefined) : refetchInterval
      } catch (error) {
        if (report) console.error(error)
      }
      // A timer given more than this fires at once: the query would ask without end.
      return ms && ms > 0 && ms <= LONGEST_WAIT ? ms : 0
    }

    /** Starts the wait for the next request of `refetchInterval`, after an answer or a failure. */
    const arm = (from = Date.now()) => {
      clearTimeout(timer)
      timer = undefined
      const ms = active && !quit && id !== undefined ? interval() : 0
      if (!ms) return
      waiting = ms
      since = from
      timer = setTimeout(
        () => {
          timer = undefined
          // A hidden page asks nothing: it catches up when it is shown.
          if (!active || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return
          if (busy || changing > 0) arm()
          else if (unmoved()) void load(true, true)
          // It is another source, or it threw: the wait begins anew for what the query is at.
          else arm()
        },
        Math.max(0, from + ms - Date.now()),
      )
    }

    /** The options of the present call as the client gets them, without what a request adds. */
    const baseOf = (to: QueryCall) => {
      const { url, ...rest } = to
      return { url, rest, base: { ...rest, cache: cacheOf(rest.cache, shared, false) } }
    }

    /** What the client knows of the present source: the answer of any query, or of the server. */
    const known = () => {
      if (!call) return undefined
      const { url, base } = baseOf(call)
      const where = page?.()
      if (where === 'nothing') return undefined
      // Of a page that a server renders: only what the browser is handed.
      return where ? handedOver<T>(api, url, base) : api.known<T>(url, base)
    }

    /** What the query itself remembers of a source, unless it is older than its call keeps an answer. */
    const mine = (name: string, options: ClientOptions) => {
      // Of a page that a server renders: what the query has is not handed over.
      if (page?.()) return undefined
      const own = remembered.get(name)
      if (!own || Date.now() >= (own.at ?? 0) + lifetimeOf(api, options)) return undefined
      // A `scope` that is a function is not in the name of the source: it may say another visitor now.
      return scopeNow(api, options) === own.scope ? own : undefined
    }

    /** Shows what the client or the query itself knows of `name`. False: nothing is known. */
    const recall = (name: string): boolean => {
      // The client's first: it follows every event, also while nobody reads the query.
      const theirs = known()
      const own = theirs || !call ? undefined : mine(name, baseOf(call).base)
      const found = theirs ?? own
      if (!found) return false
      has = true
      data = found.data
      at = theirs ? theirs.storedAt : own!.at
      // An answer of the server that is not just fetched, as of a page built ahead, is asked for.
      old = theirs?.hydrated === true && !theirs.fresh
      owner = {
        id: name,
        key: found.key,
        scope: found.scope,
        frame,
        adopt: theirs?.hydrated ?? false,
        fresh: theirs?.freshUntil ?? 0,
      }
      if (own) remember(name, own.data, own, own.at)
      return true
    }

    /**
     * Shows the failure that a server handed over for `name`: the status alone. On a server that
     * renders with the client that fetched, the failure of its own call, as the browser will have
     * it. False: none is known.
     */
    const refuse = (name: string): boolean => {
      const where = page?.()
      if (!call || where === 'nothing') return false
      const { url, base } = baseOf(call)
      const found = refusedBy(api, url, base, where !== undefined)
      if (!found) return false
      error = found.error
      refused = { id: name, fresh: found.until }
      return true
    }

    /**
     * Of a page that a server renders, after a load: the query shows what the browser is handed, and
     * no more. A failure, and an answer that `dehydrate()` leaves out, would be in the HTML alone.
     */
    const carry = (name: string) => {
      error = undefined
      has = false
      data = undefined
      owner = undefined
      remembered.delete(name)
      refused = undefined
      if (!recall(name)) refuse(name)
    }

    /** A source without what it asks for, with the options of the cache of a hook behind it. */
    const frameOf = (to: QueryCall, behind: string) =>
      identityOf({ ...to, url: undefined, query: undefined, params: undefined, body: undefined }) + behind

    /** The first load of an answer that the server has just fetched asks for nothing. */
    const settled = () =>
      (has && still(owner?.fresh) && owner?.id === id) || (still(refused?.fresh) && refused?.id === id)

    /**
     * Whether a load that is due is not spoken of as `loading`: the answer that is shown was just
     * fetched by the server, or is kept and within its `staleTime`. The load still looks, and says
     * that it loads when it finds that it has to ask.
     */
    const calm = (): boolean => {
      if (settled()) return true
      if (!has || owner?.id !== id || page?.()) return false
      const theirs = known()
      return theirs?.young === true && theirs.data === data
    }

    /**
     * Runs the source, so that who reads follows the state it reads. With another source: what is
     * known of it is shown, and the load is left for later. Only plain variables change here: a
     * framework refuses a change of its state while a value is being worked out.
     */
    const sync = () => {
      if (quit) return
      let to = callOf(from())
      const objects = numbered()
      let name = to && identityOf(to) + tail
      // An object that was not seen before. If a second run gives yet another one, every read is
      // another source: each answer would make the readers read again, and ask again, without end.
      // A hook cannot run its source again: `go` has compared it with that of the render before.
      const unstable = hook ? verdict : numbered() !== objects && identityOf(callOf(from())) + tail !== name
      if (unstable) {
        to = undefined
        name = undefined
      }
      if (name !== wanted) {
        wanted = name
        // Counted only where reads are followed: nothing is asked elsewhere.
        if (name !== undefined && active) {
          if (stopped) wait()
          else if (++restless > RESTLESS) {
            stopped = true
            rest = rest ? Math.min(rest * 2, LONGEST_WAIT) : REST
            wait()
          }
        }
      } else if (ended && !stopped && name === id) {
        // The answer of this source is read while it is still the source: it stays.
        restless = 0
        rest = 0
      }
      const why = unstable ? UNSTABLE : stopped ? NEVER_STAYS : undefined
      if (stopped) {
        to = undefined
        name = undefined
      }
      call = to
      if (name === id && why === broken) {
        // A load that was due and not made, as the source threw then: it is made now.
        if (active && due) schedule()
        // With nobody reading, as on a server, nothing loads: what the client has learned since is shown.
        if (!active && !has && name !== undefined && !recall(name) && error === undefined) refuse(name)
        return
      }
      if (!active) catchUp()
      id = name
      broken = why
      ended = false
      next(true)
      place = undefined
      error = why ? new TypeError(why) : undefined
      refused = undefined
      frame = to && frameOf(to, tail)
      const shows = name !== undefined && recall(name)
      if (shows) {
        // Shown at once.
      } else if (name === undefined || !keepPrevious || owner?.frame !== frame || page?.()) {
        // A source that is off shows nothing, also with `keepPrevious`: it may be a user who left.
        // So does one that differs in more than what it asks for: it may be another user's.
        has = false
        data = undefined
        owner = undefined
      }
      // What the server was refused, it shows too: the browser does not ask to hear the same.
      if (name !== undefined && !shows && !why) refuse(name)
      due = name !== undefined
      loading = false
      if (active) schedule()
    }

    /**
     * Before a load that nothing asked for by hand: the state that the source reads may have changed
     * with no read of the query since, as before a render that comes in a later task. True: the call
     * is the same, and the load is made. Otherwise `sync` has gone over to the other source and left
     * its load, if it has one, and the readers are told.
     */
    const unmoved = (): boolean => {
      const before = turn
      try {
        sync()
      } catch (error) {
        // Who reads gets it too. Nothing is asked for a call that may be gone, until then.
        console.error(error)
        due = true
        return false
      }
      if (turn === before) return true
      update()
      return false
    }

    /**
     * Of a query that stopped: looks at the source again when it has not been another one for `rest`
     * milliseconds, and asks if it is still the one read last. A source that differs on every run
     * is another one then too, and nothing is asked.
     */
    const wait = () => {
      clearTimeout(pause)
      pause = setTimeout(() => {
        pause = undefined
        if (!active || !stopped || quit) return
        const now = callOf(from())
        const objects = numbered()
        const name = now && identityOf(now) + tail
        // An object that was not seen before is another source, as in `sync`.
        if (name !== wanted || numbered() !== objects) return
        stopped = false
        sync()
        update()
      }, rest)
    }

    const schedule = () => {
      if (queued) return
      queued = true
      queueMicrotask(() => {
        queued = false
        if (active && due && !quit && unmoved()) void load(false)
      })
    }

    /**
     * Shows what is kept, then asks when there was nothing or it is stale. It never rejects. With
     * `joins`, a `reload` takes the answer of a request that runs already.
     */
    const load = (reload: boolean, joins = false): Promise<void> => {
      const mine = next()
      const name = id!
      const { url, rest, base } = baseOf(call!)
      const current = () => turn === mine
      if (finish && active) release ??= api.hold(url, base)
      if (reload && !joins) endLeft(name)
      const abort = new AbortController()
      controller = abort
      runsFor = name
      keeps = Boolean(finish) && lifetimeOf(api, base) > 0
      const both = rest.signal ? eitherSignal(rest.signal, abort.signal) : undefined
      const signal = both?.signal ?? abort.signal
      // An answer of the server that came while the source stayed is newer than what is shown.
      const news = reload ? undefined : known()
      const took = news?.fresh === true && !(has && owner?.id === name && news.data === data)
      if (took) {
        has = true
        data = news!.data
        at = news!.storedAt
        old = false
        owner = {
          id: name,
          key: undefined,
          scope: undefined,
          frame,
          adopt: true,
          fresh: news!.freshUntil ?? 0,
        }
        error = undefined
      }
      // Nothing is asked for an answer the server has just fetched: `loading` stays false.
      const quiet = !reload && settled()
      const hushed = !reload && (quiet || calm())
      // Who read `loading` while the load was due has seen it true already.
      const told = (loading || due || hushed) && !took
      due = false
      busy = true
      loading = !hushed
      if (!told) update()
      let silent = false
      running = (async () => {
        try {
          const where = await api.where(url, base)
          if (!current()) return
          if (has && owner?.adopt && owner.id === name) {
            // An answer of the server: it is kept where this call is.
            owner.adopt = false
            owner.key = where.key
            owner.scope = where.scope
          }
          if (has && owner && (owner.id === name ? owner.key !== where.key : owner.scope !== where.scope)) {
            // The same source is kept elsewhere now: another scope or header. Or what is shown is
            // the answer of the source before, and the scope is another. It may be another user's.
            if (owner.id === name) api.forget(url, base)
            has = false
            data = undefined
            owner = undefined
            remembered.delete(name)
            if (!quiet) loading = true
            update()
          }
          // Heard while the key was asked for, under the old one: it may be another user's.
          if (place && place.key !== where.key) latest = undefined
          place = where
          if (quiet) {
            if (has && owner && still(owner.fresh) && owner.id === name) {
              owner.fresh = 0
              error = undefined
              silent = true
              return
            }
            if (refused && still(refused.fresh) && refused.id === name) {
              // The server was refused a moment ago: the failure stays, and nothing is asked.
              refused.fresh = 0
              silent = true
              return
            }
            // A drop came in between: it is asked for as any other.
            loading = true
            update()
          }
          if (!reload && where.key !== undefined) {
            const kept = await api.peek<T>(url, base)
            if (!current()) return
            // What was written by hand while it was read is shown already, and is newer.
            if (kept && !(kept.stale && latest?.byHand)) {
              show(name, kept.data, where, kept.storedAt, kept.stale)
              if (!kept.stale) {
                // Written while it was read, and newer than what was read.
                for (let entry = latest; entry; entry = latest === entry ? undefined : latest) {
                  const value = await api.read<T>(entry, rest)
                  if (!current()) return
                  show(name, value, where, entry.storedAt)
                }
                error = undefined
                return
              }
              loading = true
              update()
            }
          }
          if (!loading) {
            // What was known is not in the store: it is asked for after all.
            loading = true
            update()
          }

          let value: T | undefined
          let from: Entry | undefined
          let stored: number | undefined
          let dated = false
          let failure: unknown
          let failed = false
          try {
            // A query reads, whatever its method: were its POST taken for a write, it would drop itself and
            // load again without end.
            const cache = cacheOf(rest.cache, shared, reload)
            // A bad status is a failure of a query, whatever the client says.
            const call = {
              ...rest,
              cache,
              invalidates: false,
              signal,
              ignoreResponseError: false,
              ...(joins && { [JOINS]: true }),
            } as const
            const raw = await api.raw<T>(url, call)
            value = raw.data
            const info = cacheInfo(raw.response)
            from = info?.entry
            stored = info?.storedAt
            dated = info?.stale ?? false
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
            stored = entry.storedAt
            dated = false
            failed = false
          }
          if (failed) throw failure
          show(name, value as T, where, stored, dated || overtaken === mine)
          error = undefined
        } catch (thrown) {
          if (current()) {
            error = thrown
            refused = undefined
            if (has && owner?.id !== name) {
              // Shown by `keepPrevious` until this answer: beside its error it would pass for it.
              has = false
              data = undefined
              owner = undefined
            }
            // The entry of a page that a server renders may answer with the status.
            if (page?.() === 'carried') refusedWith(api, signal)
          }
        } finally {
          both?.end()
          leftOver.delete(abort)
          if (current()) {
            busy = false
            latest = undefined
            controller = undefined
            loading = false
            ended = true
            if (page?.()) carry(name)
            // Nobody is told of an answer of the server, so nobody reads it: it counts as read.
            if (silent) restless = 0
            if (!silent) update()
            arm()
          }
        }
        // Once: the load that is made now has nothing left to stand for.
        if (current() && skipped && error !== undefined && unmoved()) await load(false)
      })()
      return running
    }

    /**
     * A call for the one who asked, of which the query keeps nothing. Each has its own: one that
     * waited for the call of another would get that visitor's answer. A failure gives nothing.
     */
    const alone = async (to: QueryCall, reload: boolean): Promise<{ data: T } | undefined> => {
      const { url, rest } = baseOf(to)
      const cache = cacheOf(rest.cache, shared, reload)
      try {
        return { data: await api<T>(url, { ...rest, cache, invalidates: false, ignoreResponseError: false }) }
      } catch {
        return undefined
      }
    }

    const hear = (event: ClientEvent) => {
      // An event that was on its way when the last reader went.
      if (!active) return
      if (event.type === 'invalidate') {
        seen = api.drops()
        if (owner) owner.fresh = 0
        if (refused) refused.fresh = 0
        const patched = (key: string | undefined) => key !== undefined && event.patch?.keys.has(key)
        for (const [name, answer] of remembered) {
          if (touches(answer.tags, event.tags) && !patched(answer.key)) remembered.delete(name)
        }
        // The old data stays while the new is fetched. Not for what a write of this client and its
        // event both speak of: it was asked for again at the first of the two.
        // Only while that load runs, or when it brought an answer: one that failed is asked for now.
        const asked =
          event.except !== undefined &&
          place !== undefined &&
          touches(place.tags, event.except) &&
          (busy || error === undefined)
        // It is asked for when the query is started again: the store has it no longer.
        if (quit) return
        if (asked && busy) skipped = true
        if (id !== undefined && place && !asked && touches(place.tags, event.tags) && !patched(place.key)) {
          old = true
          // What was deleted is not asked for: who shows it is about to go.
          if (event.gone && touches(place.tags, event.gone)) {
            if (busy) overtaken = turn
            return
          }
          if (!unmoved()) return
          void load(false)
          update()
        }
        return
      }
      // What this query writes, it shows itself.
      if (writing > 0) return
      for (const [name, answer] of remembered) {
        if (answer.key === event.key && name !== id) remembered.delete(name)
      }
      if (quit || id === undefined || !place || place.key !== event.key) return
      const { entry } = event
      const during = busy
      if (during) {
        latest = entry
        // Written by hand: it is shown while the load goes on, as a drop right after it would begin
        // another load, which knows nothing of it. Not in a page that a server renders.
        if (!entry.byHand || page?.()) return
      }
      const mine = during ? turn : next()
      const name = id
      const where = place
      const settle = (apply: () => void) => {
        if (turn !== mine) return
        // The load has ended, or has found another place by now and cleared it: that may be another visitor's.
        if (during && latest !== entry) return
        apply()
        if (!during) loading = false
        update()
        if (!during) arm()
      }
      const done = api.read<T>(entry, call).then(
        (value) =>
          settle(() => {
            show(name, value, where, entry.storedAt)
            error = undefined
          }),
        (thrown) =>
          settle(() => {
            // While a load runs, it is an error when that ends.
            if (!during) error = thrown
          }),
      )
      // `api.set` ends after this, so that a drop right after it finds the answer shown. What a reader
      // throws must not fail it.
      taken(entry, done.catch(console.error))
    }

    /** The server's answer for the source that is shown: the load takes it, and asks for nothing. */
    const hydrated = () => {
      const take = () => {
        if (!active || quit) return
        const news = id === undefined ? undefined : known()
        if (news?.fresh && !(has && owner?.id === id && news.data === data) && unmoved()) void load(false)
      }
      // A hook is told in a render, by `<Hydrate>`, where nothing may change: a moment later.
      if (hook) queueMicrotask(take)
      else take()
    }

    const subscribe = createSubscriber((notify) => {
      update = notify
      active = true
      if (stopped) wait()
      catchUp()
      forgetUncached()
      forgetOld()
      // The next reader checks again.
      if (id !== undefined && !quit) due = true
      schedule()
      const off = api.subscribe(hear)
      const offHydrate = api.onHydrate(hydrated)
      // The options of a hook may ask for it at a later render.
      const stop =
        hook || refetchOnFocus || refetchOnReconnect || refetchInterval !== undefined
          ? watchReturn((online) => {
              if (!active || quit || id === undefined || changing > 0) return
              // What an interval would have asked while the page was away is asked now.
              const polls = interval() !== 0
              const asks = polls || refetchOnFocus || (online && refetchOnReconnect)
              if (asks && unmoved()) void load(polls, polls)
            })
          : undefined
      return () => {
        active = false
        update = () => {}
        off()
        offHydrate()
        stop?.()
        next(true)
        left = Date.now()
        clearTimeout(pause)
        pause = undefined
        loading = false
        seen = api.drops()
        forgetUncached()
      }
    })

    const read = () => {
      subscribe()
      sync()
    }

    /** What `current` is. An answer of `select` that says the same as the last keeps its object. */
    const shown = () => {
      if (!has) return initial
      if (!select) return data
      const value = select(data as T)
      if (!chosen || !sameData(chosen.value, value)) chosen = { value }
      return chosen.value
    }

    /**
     * Writes the cache and shows it, after the writes before. `name`, `url` and `base` are those of
     * the source when it was asked. Gives what was there and what is there now.
     */
    const write = (name: string, url: string | URL, base: ClientOptions, value: NewValue<T>) => {
      const since = cleared
      const run = async () => {
        const before =
          has && owner?.id === name && !nobody()
            ? (data as T)
            : (api.known<T>(url, base)?.data ?? (await api.peek<T>(url, base))?.data)
        const next = typeof value === 'function' ? (value as (old?: T) => T | undefined)(before) : value
        if (next === undefined) return undefined
        await put(name, url, base, next, undefined, since)
        return { before, next }
      }
      const done = writes.then(run, run)
      writes = done.catch(() => {})
      return done
    }

    /** `allowed`, of a rollback: asked before and after the write. False: it did not hold, and nothing is shown. */
    const put = async (
      name: string,
      url: string | URL,
      base: ClientOptions,
      value: T,
      allowed: () => boolean = () => true,
      since = cleared,
    ): Promise<boolean> => {
      let where: Whereabouts
      writing++
      try {
        where = await api.where(url, base)
        if (!allowed()) return false
        await api.set(url, value, base)
      } finally {
        writing--
      }
      if (!allowed()) {
        // A drop began while it was written, and may have passed this key already.
        api.forget(url, base)
        await api.invalidate({ exact: where.url })
        return false
      }
      // The cache has it, by its own rule of what all visitors may get. The query shows nothing of it.
      if (nobody() || cleared !== since) return true
      if (id !== name) {
        if (active) remember(name, value, where, Date.now())
        return true
      }
      next()
      place = where
      show(name, value, where, Date.now(), false, true)
      error = undefined
      loading = false
      // Of a page that a server renders: a value that was written is shown as an answer is.
      if (page?.()) carry(name)
      update()
      arm()
      return true
    }

    /**
     * After a write that failed: what was saved last comes back, if the value of this change is
     * still what is shown and no drop began since the change did. The value before may be that of
     * a change that failed too, and after a drop it may be another visitor's: neither is written.
     * The server is asked when the last change has ended.
     */
    const undo = async (url: string | URL, base: ClientOptions, mine: Changed<T>) => {
      const { name } = mine
      mine.failed = true
      owed.set(name, { url, base })
      // Nothing was shown, so nothing comes back: the path is dropped when the last change has ended.
      if (nobody()) return
      const allowed = () => dropsBegun(api) === mine.drops
      const shows = () => has && owner?.id === name && data === mine.next
      /** The value that was not saved goes, and nothing takes its place. */
      const clear = () => {
        api.forget(url, base)
        remembered.delete(name)
        if (!shows()) return
        has = false
        data = undefined
        owner = undefined
        update()
      }
      if (!allowed()) return clear()
      if (id !== name) {
        // The query is elsewhere: what is kept of this source may be a later value, so it is asked for.
        api.forget(url, base)
        remembered.delete(name)
        return
      }
      // A later change, a `set` or the server wrote over it.
      if (!shows()) return
      let before = mine.before
      for (let earlier = mine.earlier; earlier?.failed; earlier = earlier.earlier) before = earlier.before
      if (before === undefined || !(await put(name, url, base, before, allowed))) clear()
    }

    const query: Query<T, any> = {
      get current() {
        read()
        return shown()
      },
      get loading() {
        read()
        if (loading) return true
        // On a server that renders: what the browser says at its first read, where it has to ask.
        if (page?.()) return !quit && id !== undefined && !(has && owner?.id === id) && refused?.id !== id
        return active && due && !calm()
      },
      get error() {
        read()
        return error
      },
      get stale() {
        read()
        return has && (old || owner?.id !== id)
      },
      get storedAt() {
        read()
        return has ? at : undefined
      },

      async refetch() {
        quit = false
        sync()
        if (nobody()) {
          if (call) await alone(call, true)
          return
        }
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

      set(value: NewValue<T>) {
        sync()
        if (id === undefined) return Promise.resolve()
        const { url, ...rest } = call!
        return write(id, url, { ...rest, cache: cacheOf(rest.cache, shared, false) }, value).then(() => {})
      },

      async change<R>(value: NewValue<T>, send: () => R | PromiseLike<R>): Promise<R> {
        sync()
        // With the source off nothing is shown, and nothing has to come back.
        if (id === undefined) return send()
        const name = id
        const { url, ...rest } = call!
        const base = { ...rest, cache: cacheOf(rest.cache, shared, false) }
        const drops = dropsBegun(api)
        changing++
        try {
          const done = await write(name, url, base, value)
          // The change whose value this one found: if that one fails too, its value was never saved.
          const earlier = done && changes.findLast((one) => one.name === name && one.next === done.before)
          const mine = done && { ...done, name, drops, failed: false, earlier }
          if (mine) changes.push(mine)
          try {
            return await send()
          } catch (failure) {
            if (mine) await undo(url, base, mine)
            throw failure
          }
        } finally {
          changing--
          if (changing === 0) {
            changes = []
            const paths = [...owed.values()]
            owed.clear()
            // What the server says, once: a request between two changes would show neither.
            for (const path of paths) {
              try {
                await api.invalidate({ exact: (await api.where(path.url, path.base)).url })
              } catch (error) {
                console.error(error)
              }
            }
          }
          if (!busy) arm()
        }
      },

      async load() {
        quit = false
        sync()
        if (nobody()) {
          const found = call && (await alone(call, false))
          if (!found) return initial
          return select ? select(found.data) : found.data
        }
        // A load that runs for this source is the one to wait for.
        if (id !== undefined) await (busy ? running : load(false))
        return shown()
      },

      stop() {
        sync()
        quit = true
        due = false
        next()
        endLeft()
        clearTimeout(pause)
        pause = undefined
        // Who waited for the first answer sees that none comes.
        loading = false
        update()
      },

      clear() {
        sync()
        next()
        endLeft()
        remembered.clear()
        has = false
        data = undefined
        owner = undefined
        chosen = undefined
        // What says why a source is not asked for stays.
        if (!broken) error = undefined
        refused = undefined
        loading = false
        cleared++
        due = id !== undefined && !quit
        if (active && due) schedule()
        update()
      },
    }

    if (!hook) return { query }

    /** The last two that were given: a render reads the one of the source it goes over to, then of the one it is at. */
    const given: Snapshot[] = []
    const snap = (
      current: unknown,
      isLoading: boolean,
      failure: unknown,
      stale: boolean,
      storedAt: number | undefined,
    ): Snapshot => {
      const same = given.find(
        (one) =>
          Object.is(one.current, current) &&
          one.loading === isLoading &&
          Object.is(one.error, failure) &&
          one.stale === stale &&
          one.storedAt === storedAt,
      )
      if (same) return same
      const made: Snapshot = { current, loading: isLoading, error: failure, stale, storedAt }
      given.unshift(made)
      given.length = Math.min(given.length, 2)
      return made
    }

    let picked: { value: unknown } | undefined
    /** What `select` of these options makes of an answer: the same object while it says the same. */
    const pick = (opts: Loose<T>, answer: T): unknown => {
      if (!opts.select) return answer
      const made = opts.select(answer)
      if (!picked || !sameData(picked.value, made)) picked = { value: made }
      return picked.value
    }

    /** A render asks several times with the same source and options: they are named once. */
    let asked:
      | { source: QuerySource; opts: Loose<T>; to: QueryCall | undefined; name: string | undefined }
      | undefined
    const named = (of: QuerySource, opts: Loose<T>) => {
      if (asked && asked.source === of && asked.opts === opts) return asked
      const to = callOf(of)
      asked = {
        source: of,
        opts,
        to,
        name: to && identityOf(to) + identityOf(sharedOf(opts as Loose<never>)),
      }
      return asked
    }

    /**
     * What `of` shows with these options, and nothing changes: a render may be thrown away. For the
     * source the query is at, what it has. For another, what it would show after going over to it.
     * `following` is false where nothing will be loaded, as on a server.
     */
    const snapshot = (of: QuerySource, opts: Loose<T>, following: boolean): Snapshot => {
      const { to, name } = named(of, opts)
      // A query that stopped shows that for every source: one that never stays is another at each render.
      const off = name !== undefined && (stopped || (verdict && shapeOf(name) === lastShape))
      if (name === id || off || quit) {
        // With nobody following, what the client has learned since is shown: it is no other answer.
        if (!active && !quit && !has && id !== undefined) recall(id)
        return snap(
          has ? pick(opts, data as T) : opts.initial,
          loading || (following && due && !calm()),
          error,
          has && (old || owner?.id !== id),
          has ? at : undefined,
        )
      }
      if (!to || name === undefined) return snap(opts.initial, false, undefined, false, undefined)
      const { url, ...rest } = to
      const behind = sharedOf(opts as Loose<never>)
      const base = { ...rest, cache: cacheOf(rest.cache, behind, false) }
      const theirs = api.known<T>(url, base)
      const own = theirs ? undefined : mine(name, base)
      const found = theirs ?? own
      if (found) {
        const stored = theirs ? theirs.storedAt : own?.at
        return snap(
          pick(opts, found.data),
          following && !theirs?.fresh && !theirs?.young,
          undefined,
          false,
          stored,
        )
      }
      if (opts.keepPrevious && has && owner?.frame === frameOf(to, identityOf(behind)))
        return snap(pick(opts, data as T), following, undefined, true, at)
      return snap(opts.initial, following, undefined, false, undefined)
    }

    /** Goes over to a source and to the options of its render. In an effect: the render has stayed. */
    const go = (to: QuerySource, opts: Loose<T>) => {
      const before = snapshot(to, opts, true)
      ;({ initial, keepPrevious = false, max = 50, refetchInterval, finish = false, select } = opts)
      ;({ refetchOnFocus = false, refetchOnReconnect = false } = opts)
      shared = sharedOf(opts as Loose<never>)
      tail = identityOf(shared)
      const { name } = named(to, opts)
      const shape = name === undefined ? undefined : shapeOf(name)
      if (name === lastName) {
        suspect = 0
        verdict = false
      } else if (name !== undefined && shape === lastShape) {
        // The same but for an object that is not plain. Once or twice, it may be another one that
        // stays: a file that is picked again while the first is sent. At a third render in a row,
        // the component makes one each time, and each answer would ask again.
        verdict ||= suspect >= 2
        suspect++
      } else {
        suspect = 0
        verdict = false
      }
      lastName = name
      lastShape = shape
      value = to
      sync()
      // The options may ask for another interval than the one that is waited for, or for none.
      // Counted from when the wait began, or renders that come often would put it off for ever.
      if (
        active &&
        !quit &&
        !busy &&
        id !== undefined &&
        interval(false) !== (timer === undefined ? 0 : waiting)
      )
        arm(timer === undefined ? Date.now() : since)
      // What the render has shown is what it would show: going over says nothing new, unless it failed.
      if (snapshot(to, opts, true) !== before) update()
    }

    const first = named(value, options)
    lastName = first.name
    lastShape = first.name === undefined ? undefined : shapeOf(first.name)
    sync()
    return { query, snapshot, go }
  }
}

/** What a hook shows of a query at one render: plain values, in an object that stays while they do. */
export interface Snapshot<C = unknown> {
  /** The data, or `initial`. */
  readonly current: C
  /** Whether a request runs or is about to. */
  readonly loading: boolean
  /** What the last request threw. */
  readonly error: unknown
  /** Whether what is shown is old. */
  readonly stale: boolean
  /** When what is shown was stored, in milliseconds since 1970. */
  readonly storedAt: number | undefined
}

/**
 * A query for a framework that runs a component again as a whole, such as React: its source is a
 * value given at each render, and a render may be thrown away, so reading changes nothing.
 */
export interface HookQuery<T = unknown, C = T | undefined> {
  /** As `useSyncExternalStore` takes it. The query loads while somebody listens. */
  subscribe(listener: () => void): () => void
  /**
   * What a source shows with the options of a render. It changes nothing, and gives the same object
   * while that says the same. `following: false` where nothing will be loaded, as on a server.
   */
  snapshot(
    source: QuerySource,
    options?: QueryOptions<T> | SelectOptions<T, C>,
    following?: boolean,
  ): Snapshot<C>
  /** Goes over to the source and the options of a render that has stayed: in an effect. */
  go(source: QuerySource, options?: QueryOptions<T> | SelectOptions<T, C>): void
  /** The functions of a query, for the source it has gone over to. */
  readonly query: Pick<Query<T, C>, 'refetch' | 'invalidate' | 'set' | 'change' | 'load' | 'stop' | 'clear'>
}

const NONE = {}

/** A `createSubscriber` for one thing that is followed with `subscribe(listener)`. */
function followed() {
  const listeners = new Set<{ listener: () => void }>()
  let begin: ((update: () => void) => () => void) | undefined
  let stop: (() => void) | undefined
  const update = () => {
    for (const { listener } of [...listeners]) listener()
  }
  const createSubscriber: CreateSubscriber = (start) => {
    begin = start
    return () => {}
  }
  const subscribe = (listener: () => void) => {
    // An object for each, so that one function can listen twice.
    const mine = { listener }
    listeners.add(mine)
    if (listeners.size === 1) stop = begin?.(update)
    return () => {
      if (!listeners.delete(mine) || listeners.size > 0) return
      stop?.()
      stop = undefined
    }
  }
  return { createSubscriber, subscribe }
}

/** Makes the query of a hook. Equal sources are one source, so an object written in a component is taken. */
export function createHookQuery<T = unknown, C = T | undefined>(
  api: Client | TypedClient<any>,
  source: QuerySource,
  options?: QueryOptions<T> | SelectOptions<T, C>,
): HookQuery<T, C> {
  const { createSubscriber, subscribe } = followed()
  const made = builder(createSubscriber, true)<T>(api as Client, () => source, (options ?? NONE) as Loose<T>)
  return {
    subscribe,
    snapshot: (to, opts, following = true) =>
      made.snapshot!(to, (opts ?? NONE) as Loose<T>, following) as Snapshot<C>,
    go: (to, opts) => made.go!(to, (opts ?? NONE) as Loose<T>),
    query: made.query,
  }
}

/** The state of a write for a hook, followed as `HookQuery` is. */
export interface HookAction<Input = void, Out = unknown> {
  /** Runs `listener` when `pending` or `error` changes. Gives the function that stops it. */
  subscribe(listener: () => void): () => void
  /** The same object while it says the same. */
  snapshot(): { readonly pending: boolean; readonly error: unknown }
  /** Runs the write. It rejects only with `{ throw: true }`: a failure is in `error`. */
  run(input: Input, options?: RunOptions): Promise<Out | undefined>
  /** Puts the `error` away, also of a run that has not ended. */
  reset(): void
}

/** The `useAction` of a framework that renders again on a change. */
export function createHookAction<A extends Client | TypedClient<any>, Input = void, Out = unknown>(
  api: A,
  write: (input: Input, api: A) => Out | PromiseLike<Out>,
): HookAction<Input, Out> {
  const { createSubscriber, subscribe } = followed()
  const action = createAction(createSubscriber)(api, write)
  let last = { pending: action.pending, error: action.error }
  return {
    subscribe,
    snapshot() {
      const { pending, error } = action
      if (last.pending !== pending || !Object.is(last.error, error)) last = { pending, error }
      return last
    },
    run: action.run,
    reset: action.reset,
  }
}

/** The options of one run of an action: `save.run(todo, { throw: true })`. */
export interface RunOptions {
  /**
   * The promise rejects with what this run threw. `error` is of the run that was started last, so it
   * does not say how an earlier one ended that ran at the same time.
   */
  throw?: boolean | undefined
}

/**
 * The state of a write, such as a form that is sent. With nobody reading it and a client that is
 * shared between visitors, as on a server, it keeps no `error` and is not `pending`.
 */
export interface Action<Input = void, Out = unknown> {
  /**
   * Runs it. A failure is in `error`, and the promise gives `undefined`. It rejects only with
   * `{ throw: true }`, for who must know how this very run ended.
   */
  run(input: Input, options?: RunOptions): Promise<Out | undefined>
  /** A run has not ended. */
  readonly pending: boolean
  /** What the run that was started last threw. */
  readonly error: unknown
  /**
   * Puts the `error` away. A run that has not ended goes on, and is `pending` until then: its failure
   * is given to who called it with `{ throw: true }`, and is not in `error`.
   */
  reset(): void
}

/** The `action` of a framework: `action(api, (title: string) => api.post('/todos', { title }))`. */
export type CreateAction = <A extends Client | TypedClient<any>, Input = void, Out = unknown>(
  api: A,
  write: (input: Input, api: A) => Out | PromiseLike<Out>,
) => Action<Input, Out>

/** Makes `action` for a framework, as `createQuery` makes `query`. */
export function createAction(createSubscriber: CreateSubscriber): CreateAction {
  return <A extends Client | TypedClient<any>, Input, Out>(
    api: A,
    write: (input: Input, api: A) => Out | PromiseLike<Out>,
  ): Action<Input, Out> => {
    let runs = 0
    let latest = 0
    let error: unknown
    let active = false
    let update: () => void = () => {}
    const subscribe = createSubscriber((notify) => {
      update = notify
      active = true
      return () => {
        active = false
        update = () => {}
      }
    })
    /** As for a query: nobody follows, and the client may serve many visitors, so nothing is kept. */
    const apart = sharedBetweenVisitors(api)
    const nobody = () => apart && !active

    return {
      async run(input, options) {
        const mine = ++latest
        runs++
        error = undefined
        update()
        try {
          return await write(input, api)
        } catch (thrown) {
          // The failure of one visitor's write is as personal as an answer.
          if (mine === latest && !nobody()) error = thrown
          if (options?.throw === true) throw thrown
          return undefined
        } finally {
          runs--
          update()
        }
      },
      get pending() {
        subscribe()
        return runs > 0 && !nobody()
      },
      get error() {
        subscribe()
        return error
      },
      reset() {
        latest++
        error = undefined
        update()
      },
    }
  }
}

/** The options of a stream: `{ initial: '', reduce: (text, part) => text + part.text }`. */
export interface StreamOptions<Part = unknown, Value = Part[]> {
  /** What `current` is before the first part, and again at each `run()` and `reset()`. `[]` when left out. */
  initial?: Value
  /**
   * What `current` becomes with a part: `(text, event) => text + JSON.parse(event.data).text`.
   * Left out, the parts are a list. It gives a new value and leaves the one it got as it is.
   */
  reduce?: (value: Value, part: Part) => Value
}

/**
 * An answer that comes in parts, such as the text of a model. It is an action whose answer grows:
 * `run`, `pending` and `error` mean the same. Nothing of it is kept anywhere but in this object.
 * With nobody reading it and a client that is shared between visitors, as on a server, it keeps
 * nothing at all: `run()` gives the value, and a failure, to the one who called it.
 */
export interface Stream<Input = void, Value = unknown> {
  /** What has come so far. It changes at most once for the parts that one read of the network brought. */
  readonly current: Value
  /** From `run()` until the stream ends, fails or is stopped. */
  readonly pending: boolean
  /**
   * What the run that was started last threw. `current` keeps what had come. A stop is no failure.
   * For the failure of one run, read what its `run()` gave.
   */
  readonly error: unknown
  /**
   * Opens a stream and takes its parts: `const { end, value } = await answer.run(question)`. It
   * ends the run before, and `current` starts at `initial` again. It never rejects: `end` says
   * whether `value` is the whole answer (`'done'`) or what had come when the run was stopped or failed.
   */
  run(input: Input): Promise<StreamResult<Value>>
  /** Ends the request, by the signal that `open` got. `current` stays. */
  stop(): void
  /** Stops, and `current` is `initial` again, with no `error`. */
  reset(): void
}

/**
 * How a run of a stream ended, and what it had then: `if (result.end === 'done') keep(result.value)`.
 * Only `'done'` is a whole answer.
 */
export type StreamResult<Value = unknown> =
  | {
      /** The stream came to its end: `value` is the whole answer. */
      end: 'done'
      /** The whole answer. */
      value: Value
    }
  | {
      /** The run was left before its end: by `stop()`, `reset()`, a newer run, or its last reader going. */
      end: 'stopped'
      /** What had come by then. */
      value: Value
    }
  | {
      /** The stream failed, at its start or in the middle. Nothing is tried again. */
      end: 'failed'
      /** What had come by then: `initial` when it failed at its start. */
      value: Value
      /** What was thrown: by the call, by the stream, or by `reduce`. */
      error: unknown
    }

/** What opens a stream: it gets the input of `run` and the signal that ends the request. */
export type OpenStream<Input, Part> = (
  input: Input,
  signal: AbortSignal,
) => AsyncIterable<Part> | PromiseLike<AsyncIterable<Part>>

/**
 * The `stream` of a framework. Without `reduce`, `current` is the list of the parts. With it,
 * `initial` says what `current` is before the first part, and so its type.
 */
export interface CreateStream<More = unknown> {
  /**
   * `stream(api, (question: string, signal) => open(question, signal), { initial: '', reduce })`:
   * `current` is what `reduce` makes of the parts.
   */
  <Input = void, Part = unknown, Value = Part[]>(
    api: Client | TypedClient<any>,
    open: OpenStream<Input, Part>,
    options: StreamOptions<Part, Value> & {
      initial: Value
      reduce: (value: Value, part: Part) => Value
    } & More,
  ): Stream<Input, Value>
  <Input = void, Part = unknown>(
    api: Client | TypedClient<any>,
    open: OpenStream<Input, Part>,
    options?: { initial?: Part[]; reduce?: undefined } & More,
  ): Stream<Input, Part[]>
}

/** Why a run was left: `stop()`, `reset()`, a newer run, or the last reader went. Never given to a signal. */
const LEFT = Symbol('left')

/**
 * What `step` gives, or a rejection with `LEFT` once the signal is aborted. It listens for one step
 * only: a promise that lived as long as the run would hold something for every part.
 */
function unlessLeft<T>(signal: AbortSignal, step: T | PromiseLike<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const left = () => reject(LEFT)
    if (signal.aborted) left()
    else signal.addEventListener('abort', left, { once: true })
    Promise.resolve(step).then(
      (value) => {
        signal.removeEventListener('abort', left)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', left)
        reject(error)
      },
    )
  })
}

/** Leaves a loop over parts before its end, which closes the connection. Whatever `return()` does is borne. */
function close(parts: AsyncIterator<unknown> | undefined): void {
  try {
    void Promise.resolve(parts?.return?.()).catch(() => {})
  } catch {
    // An iterator that cannot be left.
  }
}

/**
 * Makes `stream` for a framework, as `createQuery` makes `query`. It ends its request when the
 * last reader goes, as a query does.
 */
export function createStream(createSubscriber: CreateSubscriber): CreateStream {
  return (<Input, Part, Value>(
    api: Client | TypedClient<any>,
    open: OpenStream<Input, Part>,
    options: StreamOptions<Part, Value> = {},
  ): Stream<Input, Value> => {
    const initial = (options.reduce ? options.initial : (options.initial ?? [])) as Value
    const add = options.reduce ?? ((value: Value, part: Part) => [...(value as Part[]), part] as Value)

    /** The run that is shown: the one started last, until it ends. */
    let running: { controller: AbortController; value: Value } | undefined
    let shown = initial
    let error: unknown
    /** Parts have come that `current` does not show yet. */
    let timer: ReturnType<typeof setTimeout> | undefined
    let active = false
    let update: () => void = () => {}

    /** Shows what the run has, and ends it for this object. Its request is aborted, unless it `ended` by itself. */
    const leave = (ended = false) => {
      const run = running
      if (!run) return false
      running = undefined
      clearTimeout(timer)
      timer = undefined
      shown = run.value
      // With no reason, as a query does: what `open` and the client's hooks get is an `AbortError`.
      if (!ended) run.controller.abort()
      return true
    }

    const subscribe = createSubscriber((notify) => {
      update = notify
      active = true
      return () => {
        active = false
        update = () => {}
        // Nobody reads the answer any more: the server need not write it.
        leave()
      }
    })
    /** As for a query: nobody follows, and the client may serve many visitors, so nothing is kept. */
    const apart = sharedBetweenVisitors(api)
    const nobody = () => apart && !active

    /**
     * One change for the parts of one read: they come one microtask after another, and a timer
     * runs after all of them.
     */
    const later = () => {
      timer ??= setTimeout(() => {
        timer = undefined
        if (!running) return
        shown = running.value
        update()
      }, 0)
    }

    return {
      async run(input) {
        // One visitor's run is not another's to end, and nothing of it is kept.
        const alone = nobody()
        const mine = { controller: new AbortController(), value: initial }
        const { signal } = mine.controller
        if (!alone) {
          leave()
          running = mine
          shown = initial
          error = undefined
          update()
        }
        let parts: AsyncIterator<Part> | undefined
        let opening: ReturnType<OpenStream<Input, Part>> | undefined
        let result: StreamResult<Value> | undefined
        try {
          opening = open(input, signal)
          // By a race, so that a stop ends the run also when `open` does nothing with the signal.
          const opened = await unlessLeft(signal, opening)
          opening = undefined
          parts = opened[Symbol.asyncIterator]()
          for (;;) {
            const next = await unlessLeft(signal, parts.next())
            if (next.done) {
              parts = undefined
              break
            }
            mine.value = add(mine.value, next.value)
            if (running === mine) later()
          }
          result = { end: 'done', value: mine.value }
        } catch (thrown) {
          // An abort that the signal asked for is no failure, whatever `open` throws for it.
          result = signal.aborted
            ? { end: 'stopped', value: mine.value }
            : { end: 'failed', value: mine.value, error: thrown }
        }
        // Left before its end: this closes the connection, as leaving a loop does.
        close(parts)
        // Left before `open` answered: an answer that still comes, as when the signal was not given
        // to the call, is closed unread.
        if (opening) {
          Promise.resolve(opening)
            .then((late) => close(late[Symbol.asyncIterator]()))
            .catch(() => {})
        }
        if (running === mine) {
          if (result.end === 'failed') error = result.error
          leave(true)
          update()
        }
        return result
      },
      stop() {
        if (leave()) update()
      },
      reset() {
        leave()
        shown = initial
        error = undefined
        update()
      },
      get current() {
        subscribe()
        return shown
      },
      get pending() {
        subscribe()
        return running !== undefined
      },
      get error() {
        subscribe()
        return error
      },
    }
  }) as CreateStream
}

/** What a hook shows of a stream at one render: plain values, in an object that stays while they do. */
export interface StreamSnapshot<Value = unknown> {
  /** What has come so far. */
  readonly current: Value
  /** Whether a run has not ended. */
  readonly pending: boolean
  /** What the last run threw. */
  readonly error: unknown
}

/** A stream for a hook, followed as `HookQuery` is. The request ends when the last listener goes. */
export interface HookStream<Input = void, Value = unknown> {
  /** Runs `listener` when `current`, `pending` or `error` changes. Gives the function that stops it. */
  subscribe(listener: () => void): () => void
  /** The same object while it says the same. */
  snapshot(): StreamSnapshot<Value>
  /** Opens a stream and takes its parts. It never rejects: what it gives says how the run ended. */
  run(input: Input): Promise<StreamResult<Value>>
  /** Ends the request. `current` stays. */
  stop(): void
  /** Stops, and `current` is `initial` again. */
  reset(): void
}

/** The signatures of `createHookStream`: those of `CreateStream`, which give a `HookStream`. */
export interface CreateHookStream {
  /** `createHookStream(api, open, { initial: '', reduce })`: `current` is what `reduce` makes of the parts. */
  <Input = void, Part = unknown, Value = Part[]>(
    api: Client | TypedClient<any>,
    open: OpenStream<Input, Part>,
    options: StreamOptions<Part, Value> & { initial: Value; reduce: (value: Value, part: Part) => Value },
  ): HookStream<Input, Value>
  <Input = void, Part = unknown>(
    api: Client | TypedClient<any>,
    open: OpenStream<Input, Part>,
    options?: { initial?: Part[]; reduce?: undefined },
  ): HookStream<Input, Part[]>
}

/** The `useStream` of a framework that renders again on a change. */
export const createHookStream = (<Input, Value>(
  api: Client | TypedClient<any>,
  open: OpenStream<Input, unknown>,
  options?: StreamOptions<unknown, Value>,
): HookStream<Input, Value> => {
  const { createSubscriber, subscribe } = followed()
  const made = (createStream(createSubscriber) as (...given: unknown[]) => Stream<Input, Value>)(
    api,
    open,
    options,
  )
  let last: StreamSnapshot<Value> = { current: made.current, pending: made.pending, error: made.error }
  return {
    subscribe,
    snapshot() {
      const { current, pending, error } = made
      if (!Object.is(last.current, current) || last.pending !== pending || !Object.is(last.error, error))
        last = { current, pending, error }
      return last
    },
    run: made.run,
    stop: made.stop,
    reset: made.reset,
  }
}) as CreateHookStream

/**
 * The `query` of `bind(api)`: that of the entry, with its client given once. The signatures are
 * those of `CreateQuery` without their first argument, in the same order and for the same reason.
 */
export interface BoundQuery<A extends Client | TypedClient<any>, More = unknown> {
  /**
   * With a client that knows its API, the path that the source gives says the type of the answer.
   * With any other client it is the type that the source carries, that of `initial`, or `unknown`.
   */
  <const S extends SourceOf<A>, I extends InitialOf<A, S> = undefined>(
    source: () => S,
    options?: Omit<QueryOptions<Held<A, S, I>>, 'initial'> & { initial?: I } & More,
  ): Query<Held<A, S, I>, [I] extends [undefined] ? Held<A, S, I> | undefined : Held<A, S, I>>
  <const S extends SourceOf<A>, R>(
    source: () => S,
    options: SelectOptions<Held<A, S, undefined>, R> & { initial: R } & More,
  ): Query<Held<A, S, undefined>, R>
  <const S extends SourceOf<A>, R>(
    source: () => S,
    options: SelectOptions<Held<A, S, undefined>, R> & More,
  ): Query<Held<A, S, undefined>, R | undefined>
  <T, R>(
    source: () => Named<A, TypedSource<T>>,
    options: SelectOptions<T, R> & { initial: R } & More,
  ): Query<T, R>
  <T, R>(source: () => Named<A, TypedSource<T>>, options: SelectOptions<T, R> & More): Query<T, R | undefined>
  <T, R>(
    source: () => Named<A, QuerySource>,
    options: SelectOptions<T, R> & { initial: R } & More,
  ): Query<T, R>
  <T, R>(source: () => Named<A, QuerySource>, options: SelectOptions<T, R> & More): Query<T, R | undefined>
  <T>(source: () => Named<A, TypedSource<T>>, options: QueryOptions<T> & { initial: T } & More): Query<T, T>
  <T>(source: () => Named<A, TypedSource<T>>, options?: QueryOptions<T> & More): Query<T>
  <T>(source: () => Named<A, QuerySource>, options: QueryOptions<T> & { initial: T } & More): Query<T, T>
  <T = unknown>(source: () => Named<A, QuerySource>, options?: QueryOptions<T> & More): Query<T>
  <const S extends SourceOf<A>, I extends InitialOf<A, S> = undefined>(
    source: () => S,
    options?: Omit<QueryOptions<Held<A, S, I>>, 'initial'> & { initial?: I } & More,
  ): Query<Held<A, S, I>, [I] extends [undefined] ? Held<A, S, I> | undefined : Held<A, S, I>>
}

/**
 * A source of a query whose type is named, as `query<Todo[]>(…)`. Those signatures of `query(api, …)`
 * take a client that does not know its API, so with one that does they take nothing here either.
 */
type Named<A, Source> = A extends Client ? Source : never

/** The `action` of `bind(api)`: `action((title: string) => api.post('/todos', { title }))`. */
export type BoundAction<A extends Client | TypedClient<any>> = <Input = void, Out = unknown>(
  write: (input: Input, api: A) => Out | PromiseLike<Out>,
) => Action<Input, Out>

/** The `stream` of `bind(api)`: that of the entry, with its client given once. */
export interface BoundStream<More = unknown> {
  <Input = void, Part = unknown, Value = Part[]>(
    open: OpenStream<Input, Part>,
    options: StreamOptions<Part, Value> & {
      initial: Value
      reduce: (value: Value, part: Part) => Value
    } & More,
  ): Stream<Input, Value>
  <Input = void, Part = unknown>(
    open: OpenStream<Input, Part>,
    options?: { initial?: Part[]; reduce?: undefined } & More,
  ): Stream<Input, Part[]>
}

/**
 * A call of a bound resource: a URL, or one with its options, as a query takes. It is the key of its
 * answer in the resource, so it is plain data: a string for the URL, and no `Headers` object or function.
 */
export type ResourceCall = string | QueryCall

/** What `bind(api)` gives: the `query`, `action`, `stream`, `resource` and `pages` of the entry, of that client. */
export interface Bound<
  A extends Client | TypedClient<any>,
  More = unknown,
  Resource = unknown,
  Pages = unknown,
> {
  /** `query(() => '/todos')`: as `query(api, () => '/todos')` of the entry. */
  query: BoundQuery<A, More>
  /** `action((title: string) => api.post('/todos', { title }))`: as `action(api, …)` of the entry. */
  action: BoundAction<A>
  /** `stream((question: string, signal) => open(question, signal))`: as `stream(api, …)` of the entry. */
  stream: BoundStream<More>
  /**
   * `resource<Todo[]>(() => ({ url: '/todos', query: { done: filter.done } }))`: the `resource` of
   * re-runes with no fetcher. The source gives the call, getby sends it, and a write through the
   * client that drops it has it asked for again.
   */
  resource: Resource
  /**
   * `pages<TodoPage>(() => '/todos', { next: (last) => last.next })`: the `pages` of re-runes with no
   * fetcher, a list that grows with `more()`. `next` gives the call of the page after `last`, or
   * `undefined` at the end. A write that drops one of its pages has the pages asked for again.
   */
  pages: Pages
}

/** The options of `bind(api, { resource: { forgetDropped: true } })`. */
export interface BindOptions {
  /** What every `resource` and `pages` that it gives does, besides the options of its own. */
  resource?: {
    /**
     * What a drop names is forgotten by a resource that nothing reads, as a query forgets it: its next
     * reader begins with `initial`. Without it, it begins with the answer from before the drop, and
     * what was deleted is seen until the new answer is here. While it is read, the old answer stays.
     */
    forgetDropped?: boolean
    /** While read: fetch again, if stale, when the network returns. `refetchOnFocus` does that too. */
    refetchOnReconnect?: boolean
    /**
     * A request ends and its answer is kept in getby's cache also when nothing waits for it any more:
     * the last reader left, or the source is another one. Without it the request is aborted. Only for a
     * call that is cached.
     */
    finish?: boolean
  }
}

/** The `bind` of an entry: `export const { query, action, stream, resource, pages } = bind(api)`. */
export type Bind<More = unknown, Resource = unknown, Pages = unknown> = <A extends Client | TypedClient<any>>(
  api: A,
  options?: BindOptions,
) => Bound<A, More, Resource, Pages>

/**
 * Makes `bind` for an entry, of its `query`, `action` and `stream`. What it gives is made once for
 * a client, so that a file exports it and the rune files of an app name no client.
 */
export function createBind<More = unknown, Resource = unknown, Pages = unknown>(
  query: CreateQuery<More>,
  action: CreateAction,
  stream: CreateStream<More>,
  resource: (api: Client, options?: BindOptions['resource']) => Resource,
  pages: (api: Client, options?: BindOptions['resource']) => Pages,
): Bind<More, Resource, Pages> {
  type Loosely = (...given: unknown[]) => never
  return (api, options) => ({
    resource: resource(api as Client, options?.resource),
    pages: pages(api as Client, options?.resource),
    query: ((...given: unknown[]) => (query as Loosely)(api, ...given)) as BoundQuery<typeof api, More>,
    action: (write) => action(api, write),
    stream: ((...given: unknown[]) => (stream as Loosely)(api, ...given)) as BoundStream<More>,
  })
}
