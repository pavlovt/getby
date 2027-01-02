/**
 * For the browser: a store that survives a reload, the drops of one tab brought to the others, and
 * what a feed of the server says has changed.
 */
import { type Invalidation, inBrowser, MAX_TTL } from './cache.js'
import {
  type Client,
  type ClientOptions,
  dropTagged,
  namespaceOf,
  refusedOf,
  type TypedClient,
} from './client.js'
import { GetbyError } from './errors.js'
import { joinHeaders } from './fetch.js'
import { identityOf } from './identity.js'
import type { Store, StoreFill } from './store.js'
import { eventsOf, type Said, type ServerEvent } from './stream.js'

/** The options of `indexedDBStore({ name: 'shop' })`. */
export interface IndexedDBStoreOptions {
  /** The name of the database. `getby`. */
  name?: string
  /** How many answers are kept, the oldest to end going first. 500. */
  max?: number
}

/** A store of IndexedDB, with the way to empty it. */
export interface BrowserStore extends Store {
  /** Removes every answer, also those of other names of the client. */
  clear(): Promise<void>
}

const ENTRIES = 'entries'
/** When a key or a tag was last written or dropped: a claim from before it writes nothing. */
const MARKS = 'marks'
/** The count that orders the marks. */
const COUNTS = 'counts'

interface Kept {
  value: string
  tags: readonly string[]
  end: number
}

interface Mark {
  seq: number
  /** When, for the mark to be removed once no request can be older. */
  at: number
}

/** The mark of `clear()`, which every claim looks at. */
const ALL = '*'

/** How long a mark stays: a request that takes longer than a day does not end. */
const MARKED = 86_400_000

/** How often a write looks for what has ended, and for marks that are no longer needed. */
const SWEEP_EVERY = 60_000

const asked = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })

const done = (transaction: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error)
  })

/** `gone` runs when the connection is closed by another than us. */
function open(name: string, gone: () => void): Promise<IDBDatabase> {
  const request = indexedDB.open(name, 1)
  request.onupgradeneeded = () => {
    const entries = request.result.createObjectStore(ENTRIES)
    entries.createIndex('tags', 'tags', { multiEntry: true })
    entries.createIndex('end', 'end')
    request.result.createObjectStore(MARKS)
    request.result.createObjectStore(COUNTS)
  }
  return asked(request).then((database) => {
    // A newer version in another tab, or the data of the site cleared: let go, and open again.
    database.onversionchange = () => {
      database.close()
      gone()
    }
    // The browser closed it, as Safari may for a page in the background: what is kept is still there.
    database.onclose = gone
    return database
  })
}

/** The next number of the database, within `transaction`. */
async function next(transaction: IDBTransaction): Promise<number> {
  const counts = transaction.objectStore(COUNTS)
  const seq = ((await asked(counts.get('seq') as IDBRequest<number | undefined>)) ?? 0) + 1
  counts.put(seq, 'seq')
  return seq
}

/**
 * A store of the browser, which survives a reload and is one for all tabs of the origin:
 * `createClient({ cache: { store: indexedDBStore() } })`. What it keeps can be read by whoever has
 * the browser, so empty it when the visitor signs out, with `api.invalidate()`. Where there is no
 * IndexedDB, such as on a server, it keeps nothing.
 */
export function indexedDBStore({ name = 'getby', max = 500 }: IndexedDBStoreOptions = {}): BrowserStore {
  if (!Number.isSafeInteger(max) || max < 1) {
    throw new Error(`getby: indexedDBStore(): \`max\` is ${max}. It is a number of entries, at least 1.`)
  }
  let database: Promise<IDBDatabase> | undefined
  let sweepAt = 0

  const connect = (): Promise<IDBDatabase> => {
    // Only this one: another call may have opened the next already.
    const gone = () => {
      if (database === opening) database = undefined
    }
    const opening = open(name, gone)
    opening.catch(gone)
    return opening
  }

  /** Runs `work` in one transaction, which the tabs take one at a time when it writes. */
  async function within<T>(
    stores: string[],
    mode: IDBTransactionMode,
    work: (transaction: IDBTransaction) => Promise<T>,
  ): Promise<T | undefined> {
    if (typeof indexedDB === 'undefined') return undefined
    database ??= connect()
    const used = database
    const connection = await used
    let transaction: IDBTransaction
    try {
      transaction = connection.transaction(stores, mode)
    } catch {
      // Closed under us, and nothing has run yet: it is opened again, once. A sign-out must not fail for it.
      if (database === used) database = undefined
      database ??= connect()
      transaction = (await database).transaction(stores, mode)
    }
    const ended = done(transaction)
    ended.catch(() => {})
    const result = await work(transaction)
    await ended
    return result
  }

  const mark = async (transaction: IDBTransaction, names: readonly string[]) => {
    const mark: Mark = { seq: await next(transaction), at: Date.now() }
    const marks = transaction.objectStore(MARKS)
    for (const one of names) marks.put(mark, one)
  }

  /** Removes what has ended, and the marks that no request can be older than. */
  const sweep = async (transaction: IDBTransaction) => {
    const now = Date.now()
    sweepAt = now + SWEEP_EVERY
    const entries = transaction.objectStore(ENTRIES)
    for (const key of await asked(entries.index('end').getAllKeys(IDBKeyRange.upperBound(now)))) {
      entries.delete(key)
    }
    const marks = transaction.objectStore(MARKS)
    const names = await asked(marks.getAllKeys())
    const all = await asked(marks.getAll() as IDBRequest<Mark[]>)
    for (const [index, old] of all.entries()) {
      if (old.at < now - MARKED) marks.delete(names[index]!)
    }
  }
  /** Where nothing is ever dropped by tag, the writes do it, now and then. */
  const sweepNow = async (transaction: IDBTransaction) => {
    if (Date.now() >= sweepAt) await sweep(transaction)
  }

  /**
   * Runs a drop, with its marks. A disk that is full may refuse a mark, and then nothing of the
   * transaction is done: so what is dropped goes first without marks, which makes room, and then
   * all of it runs again.
   */
  const dropping = async (work: (transaction: IDBTransaction, marked: boolean) => Promise<void>) => {
    const run = (marked: boolean) =>
      within([ENTRIES, MARKS, COUNTS], 'readwrite', (transaction) => work(transaction, marked))
    try {
      await run(true)
    } catch {
      await run(false)
      await run(true)
    }
  }

  /** Writes an entry, and lets the ones that end first go when there are too many. */
  const put = async (
    transaction: IDBTransaction,
    key: string,
    value: string,
    ttl: number,
    tags: readonly string[],
  ) => {
    const entries = transaction.objectStore(ENTRIES)
    // Without a lifetime nothing is kept, and no other entry has to go for it.
    if (!(ttl > 0)) {
      entries.delete(key)
      return
    }
    entries.put({ value, tags, end: Date.now() + Math.min(ttl, MAX_TTL) } satisfies Kept, key)
    let over = (await asked(entries.count())) - max
    if (over <= 0) return
    for (const other of await asked(entries.index('end').getAllKeys(undefined, over + 1))) {
      if (other !== key && over-- > 0) entries.delete(other)
    }
  }

  return {
    async get(key) {
      const kept = await within([ENTRIES], 'readonly', (transaction) =>
        asked(transaction.objectStore(ENTRIES).get(key) as IDBRequest<Kept | undefined>),
      )
      return kept && kept.end > Date.now() ? kept.value : undefined
    },

    async set(key, value, ttl, tags) {
      await within([ENTRIES, MARKS, COUNTS], 'readwrite', async (transaction) => {
        await sweepNow(transaction)
        await mark(transaction, [`k:${key}`])
        await put(transaction, key, value, ttl, tags)
      })
    },

    async delete(key) {
      await within([ENTRIES, MARKS, COUNTS], 'readwrite', async (transaction) => {
        await sweepNow(transaction)
        await mark(transaction, [`k:${key}`])
        transaction.objectStore(ENTRIES).delete(key)
      })
    },

    async deleteTags(tags) {
      const names = tags.map((tag) => `t:${tag}`)
      await dropping(async (transaction, marked) => {
        if (marked) await mark(transaction, names)
        const entries = transaction.objectStore(ENTRIES)
        for (const tag of tags) {
          for (const key of await asked(entries.index('tags').getAllKeys(tag))) entries.delete(key)
        }
        await sweep(transaction)
      })
    },

    async claim(key, ttl, tags): Promise<StoreFill> {
      const since = await within([COUNTS], 'readonly', async (transaction) => {
        const counts = transaction.objectStore(COUNTS)
        return (await asked(counts.get('seq') as IDBRequest<number | undefined>)) ?? 0
      })
      let used = false
      return async (value) => {
        if (used || since === undefined || value === undefined) return
        used = true
        await within([ENTRIES, MARKS, COUNTS], 'readwrite', async (transaction) => {
          const marks = transaction.objectStore(MARKS)
          for (const one of [ALL, `k:${key}`, ...tags.map((tag) => `t:${tag}`)]) {
            const last = await asked(marks.get(one) as IDBRequest<Mark | undefined>)
            if (last && last.seq > since) return
          }
          await sweepNow(transaction)
          await put(transaction, key, value, ttl, tags)
        })
      }
    },

    async clear() {
      await dropping(async (transaction, marked) => {
        transaction.objectStore(ENTRIES).clear()
        // The names of marks are keys, so URLs. The one mark that is written stands for all of them:
        // every claim of any tab is worthless after it, also of a key that has no entry yet.
        if (!marked) return
        transaction.objectStore(MARKS).clear()
        await mark(transaction, [ALL])
      })
    },
  }
}

/** The options of `followChanges`. */
export interface FollowOptions {
  /** All that the feed speaks of: dropped when events may have been missed, so after a new connection. */
  drops: Invalidation | readonly Invalidation[]
  /**
   * What one event says has changed, or nothing: `({ data }) => `/projects/${JSON.parse(data).id}``.
   * Without it, every event drops all of `drops`.
   */
  change?: (event: ServerEvent) => Invalidation | readonly Invalidation[] | false | undefined
  /**
   * The id of the write that one event speaks of, as the server copied it from the header that
   * `writeId` of the client sends: `({ data }) => JSON.parse(data).write`. An event of a write of
   * this client then leaves out what that write dropped itself, so that it is not asked for twice.
   */
  writeId?: (event: ServerEvent) => string | null | undefined
  /** The options of the request of the feed: headers, a query. */
  request?: ClientOptions
  /**
   * How many milliseconds the feed is still followed after it is stopped, 0 by default: `1000` for
   * a page that leads to another one that follows the same feed. Until then `change` and `writeId` run.
   */
  linger?: number
  /**
   * When nobody follows the feed any more, drops all of `drops`: nobody says from then on when it
   * changes. With it, what the feed speaks of can be kept for long (`staleTime`).
   */
  dropAtEnd?: boolean
  /**
   * Called each time the server refuses the feed with an error status, such as a 401 after the
   * session ended, in place of the line in the console. Not for a lost connection. It gets the error
   * as `onError` does, so a `GetbyError` or what `mapError` made of it, and the status. `false` ends
   * the feed for this call, as the function that stops it does, without `linger`. The next try waits
   * for the promise it gives, and it is not called again before that has ended.
   */
  onRefused?: (
    error: unknown,
    status: number,
    // biome-ignore lint/suspicious/noConfusingVoidType: one that returns nothing is the usual one
  ) => boolean | undefined | void | PromiseLike<boolean | undefined | void>
}

/** One call of `followChanges`. */
interface Follower {
  drops: readonly Invalidation[]
  change: FollowOptions['change']
  writeId: FollowOptions['writeId']
  dropAtEnd: boolean
  onRefused: FollowOptions['onRefused']
  /** It was stopped, and is heard until this ends. */
  leaving?: ReturnType<typeof setTimeout>
  /** Its `onRefused` has not ended yet: this lets the feed go on without it. */
  answered?: (() => void) | undefined
}

/** One stream, with all who follow it. */
interface Feed {
  join(follower: Follower): void
  leave(follower: Follower, linger: number): void
}

/** The feeds that are open, by the client and by what is asked for. */
const feeds = new WeakMap<object, Map<string, Feed>>()

/** A function has no text that says what it does: it is the same only as itself. */
const functions = new WeakMap<object, number>()
let numbered = 0
function nameOf(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(nameOf).join(',')}]`
  if (typeof value !== 'function') return identityOf(value)
  if (!functions.has(value)) functions.set(value, ++numbered)
  return `f${functions.get(value)}`
}

/** The same feed: the same address, asked for with the same options. */
const feedName = (url: string | URL, request: ClientOptions) =>
  Object.entries(request)
    .filter(([, value]) => value !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .reduce((name, [option, value]) => `${name} ${option}=${nameOf(value)}`, JSON.stringify(String(url)))

const listOf = (target: Invalidation | readonly Invalidation[]): readonly Invalidation[] =>
  Array.isArray(target) ? (target as readonly Invalidation[]) : [target as Invalidation]

/** Whether `one` follows all that `other` does. */
function covers(one: Follower, other: Follower): boolean {
  const names = one.drops.map(identityOf)
  return other.drops.every((drop) => names.includes(identityOf(drop)))
}

/**
 * An id as a header can carry it: its UTF-8 bytes, one character for each, as an `EventSource` sends
 * it. A header takes no character above 255, and setting one throws.
 */
const inHeader = (id: string) =>
  Array.from(new TextEncoder().encode(id), (byte) => String.fromCharCode(byte)).join('')

/** A connection that lasted this long was a good one: the next wait begins small again. */
const GOOD = 10_000

/**
 * Follows the event stream at `url`, and drops what its events say has changed, so that the queries
 * of those paths load again. When the stream ends or is lost it is opened again, with
 * `Last-Event-ID`, after a wait that grows up to 30 seconds, and all of `drops` is dropped, as a
 * change may have been missed. An answer of `204` ends it. Gives the function that stops it. Where
 * there is no page, as on a server, it does nothing.
 *
 * Calls with the same client, `url` and `request` share one stream, whatever their other options
 * are, and one event is one drop. The last one to be stopped closes it.
 */
export function followChanges(
  api: Client | TypedClient<any>,
  url: string | URL,
  { drops, change, writeId, request = {}, linger = 0, dropAtEnd = false, onRefused }: FollowOptions,
): () => void {
  if (!inBrowser()) return () => {}
  const open = feeds.get(api) ?? new Map<string, Feed>()
  feeds.set(api, open)
  const name = feedName(url, request)
  const feed =
    open.get(name) ??
    openFeed(api as Client, url, request, () => {
      if (open.get(name) === feed) open.delete(name)
    })
  open.set(name, feed)
  const follower: Follower = { drops: listOf(drops), change, writeId, dropAtEnd, onRefused }
  feed.join(follower)
  return () => feed.leave(follower, linger)
}

/** Opens the stream when the first one joins. `closed` runs when it is over, for good. */
function openFeed(client: Client, url: string | URL, request: ClientOptions, closed: () => void): Feed {
  const followers = new Set<Follower>()
  let connection: AbortController | undefined
  /** Ends the wait for the next connection. */
  let hurry: (() => void) | undefined
  /** After a refusal that was told: what holds for the next connection too, until a stream opens. */
  let held: { failures: number; until: number } | undefined

  const drop = (targets: readonly Invalidation[], write?: string) => {
    // What several pages name is named once.
    const named = new Map(targets.map((one) => [identityOf(one), one]))
    if (named.size === 0) return
    const target = named.size === 1 ? targets[0]! : [...named.values()]
    const dropped =
      write === undefined ? client.invalidate(target) : client.invalidate(target, { writeId: write })
    dropped.catch((error) => console.error(error))
  }
  const all = () => [...followers].flatMap(({ drops }) => drops)

  /** One drop for all who follow: two of one event would ask for everything twice. */
  const heard = (event: ServerEvent) => {
    const targets: Invalidation[] = []
    const writes = new Set<string>()
    let unread = false
    for (const { drops, change, writeId } of [...followers]) {
      try {
        const target = change ? change(event) : drops
        const id = writeId?.(event)
        if (typeof id === 'string' && id !== '') writes.add(id)
        if (target) targets.push(...listOf(target))
      } catch (error) {
        // An event that cannot be read: all of it goes.
        console.error(error)
        unread = true
        targets.push(...drops)
      }
    }
    // Two ids for one event, or one that could not be read: nothing is left out.
    drop(targets, !unread && writes.size === 1 ? [...writes][0] : undefined)
  }

  /** Tells all who follow of a refusal. Ends when each has answered, or was stopped. */
  const tell = (error: unknown, status: number, signal: AbortSignal) =>
    Promise.all(
      [...followers].map((one) => {
        const { onRefused } = one
        // One told before may have stopped another, or dropped everything.
        if (!onRefused || one.answered || one.leaving !== undefined) return undefined
        if (signal.aborted || !followers.has(one)) return undefined
        return new Promise<void>((done) => {
          one.answered = () => {
            one.answered = undefined
            done()
          }
          const ask = async () => {
            try {
              // Also when it was waited for no more, or the stream was opened again meanwhile.
              if ((await onRefused(error, status)) === false) remove(one)
            } catch (thrown) {
              console.error(thrown)
            }
            one.answered?.()
          }
          void ask()
        })
      }),
    )

  const follow = async (signal: AbortSignal, again: boolean) => {
    const said: Said = {}
    let failures = held?.failures ?? 0
    /** Waits for `ms` and for `answers`, or until a page comes that follows too. */
    const pause = async (ms: number, answers?: Promise<unknown>) => {
      await wait(ms, signal, answers, (end) => {
        hurry = end
      })
      if (!signal.aborted) hurry = undefined
    }
    // One that is told of a refusal and drops everything would ask again and again with no wait.
    const rest = held ? held.until - Date.now() : 0
    if (rest > 0) await pause(rest)
    /** A stream was open before: a change may have been missed since. */
    let gap = again
    while (!signal.aborted) {
      let opened: number | undefined
      let refusal: { error: unknown; status: number } | undefined
      refusedOf.delete(signal)
      try {
        // Joined as those of any call: a function is asked for each connection, and `null` takes one out.
        const headers = joinHeaders(request.headers, {
          accept: 'text/event-stream',
          ...(said.id && { 'last-event-id': inHeader(said.id) }),
        })
        const answer = await client.raw<ReadableStream<Uint8Array> | undefined>(url, {
          ...request,
          ...(headers && { headers }),
          // Not only getby's cache: Firefox holds a second request for a URL back while the first
          // one streams into its own, so the feed of a second tab would wait for that of the first.
          cache: 'no-store',
          retry: 0,
          responseType: 'stream',
          // A bad status is a refusal, whatever the client says.
          ignoreResponseError: false,
          signal,
        })
        // `204`: the server says there is nothing to follow, so nobody speaks of it from now on.
        if (answer.status === 204) {
          const owed = [...followers].flatMap(({ drops, dropAtEnd }) => (dropAtEnd ? drops : []))
          close()
          // Also at the first connection: what is kept is spoken of by nobody from here on.
          return drop(owed)
        }
        const body = answer.data
        const type = answer.headers.get('content-type') ?? ''
        // Such as the page of an app at a wrong path: not a feed, and nothing is dropped for it.
        if (!body || !/^\s*text\/event-stream\b/i.test(type)) {
          body?.cancel().catch(() => {})
          throw new TypeError(`getby: ${url} is not an event stream: \`${type}\``)
        }
        opened = Date.now()
        held = undefined
        if (gap) drop(all())
        for await (const event of eventsOf(body, said)) {
          // What is still read of a stream that was closed may be for the visitor before.
          if (signal.aborted) return
          heard(event)
        }
      } catch (error) {
        // A lost connection is the life of a feed, also when the page is left or loaded again, and
        // nothing is said of it. A refusal is said, once for a row of failures, unless all are told.
        const lost = error instanceof GetbyError && error.kind !== 'http'
        // By the signal: a `mapError` may have made anything of the error.
        const status = refusedOf.get(signal)
        if (status !== undefined) refusal = { error, status }
        const told = refusal && [...followers].every((one) => one.onRefused)
        if (!lost && !told && !signal.aborted && failures === 0) console.error(error)
      }
      gap = true
      if (opened !== undefined && Date.now() - opened >= GOOD) failures = 0
      const grown = Math.min(1000 * 2 ** failures++, 30_000) * (0.5 + Math.random() / 2)
      // A timer cannot wait for longer than `MAX_TTL`: a larger number would fire it at once.
      const ms = Math.min(Math.max(said.retry ?? 0, grown), MAX_TTL)
      if (signal.aborted) return
      // Before they are told, as what they do may open the stream again.
      if (refusal && [...followers].some((one) => one.onRefused)) held = { failures, until: Date.now() + ms }
      await pause(ms, refusal && tell(refusal.error, refusal.status, signal))
    }
  }

  const connect = (again: boolean) => {
    connection?.abort()
    connection = new AbortController()
    hurry = undefined
    void follow(connection.signal, again)
  }

  const close = () => {
    off()
    connection?.abort()
    for (const { leaving } of followers) clearTimeout(leaving)
    followers.clear()
    closed()
  }

  const remove = (gone: Follower) => {
    clearTimeout(gone.leaving)
    if (!followers.delete(gone)) return
    gone.answered?.()
    const heir = [...followers].find((one) => covers(one, gone))
    if (heir) heir.dropAtEnd ||= gone.dropAtEnd
    // First closed, so that who hears the drop and follows again opens another.
    if (followers.size === 0) close()
    if (!heir && gone.dropAtEnd) drop(gone.drops)
  }

  /**
   * Everything was dropped, as when a visitor signs in or out: the stream was opened as the one who
   * was there before, so another takes its place. Who was leaving is of the visitor before.
   */
  const off = client.subscribe((event) => {
    if (event.type !== 'invalidate' || !event.tags.includes(namespaceOf(client))) return
    for (const one of [...followers]) {
      if (one.leaving === undefined) continue
      clearTimeout(one.leaving)
      followers.delete(one)
    }
    if (followers.size === 0) close()
    else connect(true)
  })

  return {
    join(follower) {
      followers.add(follower)
      // It takes over from the page before, whose own functions are not asked any more.
      for (const one of [...followers]) {
        if (one.leaving !== undefined && covers(follower, one)) remove(one)
      }
      if (!connection) connect(false)
      // Not after up to 30 seconds: a page that opens asks, as with a stream of its own.
      else hurry?.()
    },
    leave(follower, linger) {
      if (!followers.has(follower) || follower.leaving !== undefined) return
      if (linger > 0) {
        follower.leaving = setTimeout(remove, Math.min(linger, MAX_TTL), follower)
        follower.answered?.()
      } else remove(follower)
    },
  }
}

/**
 * Waits for `ms` and for `also`, or ends at once when `signal` aborts. `given` gets the function that
 * ends it before.
 */
const wait = (
  ms: number,
  signal: AbortSignal,
  also: Promise<unknown> | undefined,
  given: (end: () => void) => void,
) =>
  new Promise<void>((done) => {
    if (signal.aborted) return done()
    const end = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', end)
      done()
    }
    const timer = setTimeout(() => (also ? void also.then(end) : end()), ms)
    signal.addEventListener('abort', end)
    given(end)
  })

/** The options of `syncTabs(api, { channel: 'shop' })`. */
export interface SyncTabsOptions {
  /** The name of the channel: the same for the tabs that share it. `getby`. */
  channel?: string
}

/**
 * Brings what one tab drops to the others: after a write, or `api.invalidate()` as at signing out,
 * their answers are dropped too and their queries load again. Gives the function that stops it.
 * The clients of the tabs have to have the same `namespace`, as clients of one app do. Where there
 * is no `BroadcastChannel`, or on a server, it does nothing.
 */
export function syncTabs(
  api: Client | TypedClient<any>,
  { channel = 'getby' }: SyncTabsOptions = {},
): () => void {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return () => {}
  const tabs = new BroadcastChannel(channel)
  /** The drops that came from another tab: they are not sent back. */
  const heard = new WeakSet<readonly string[]>()
  const off = (api as Client).subscribe((event) => {
    if (event.type === 'invalidate' && !heard.has(event.tags)) tabs.postMessage(event.tags)
  })
  tabs.onmessage = (event: MessageEvent<unknown>) => {
    const tags = event.data
    if (!Array.isArray(tags) || !tags.every((tag) => typeof tag === 'string')) return
    heard.add(tags)
    dropTagged(api, tags).catch((error) => console.error(error))
  }
  return () => {
    off()
    tabs.close()
  }
}
