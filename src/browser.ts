/**
 * For the browser: a store that survives a reload, the drops of one tab brought to the others, and
 * what a feed of the server says has changed.
 */
import { type Invalidation, inBrowser, MAX_TTL } from './cache.js'
import { type Client, type ClientOptions, dropTagged, type TypedClient } from './client.js'
import { ToriokiError } from './errors.js'
import type { Store, StoreFill } from './store.js'
import { eventsOf, type Said, type ServerEvent } from './stream.js'

/** The options of `indexedDBStore({ name: 'shop' })`. */
export interface IndexedDBStoreOptions {
  /** The name of the database. `torioki`. */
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

function open(name: string): Promise<IDBDatabase> {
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
    database.onversionchange = () => database.close()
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
export function indexedDBStore({ name = 'torioki', max = 500 }: IndexedDBStoreOptions = {}): BrowserStore {
  if (!(max >= 1)) {
    throw new Error(`torioki: indexedDBStore(): \`max\` is ${max}. It is a number of entries, at least 1.`)
  }
  let database: Promise<IDBDatabase> | undefined

  /** Runs `work` in one transaction, which the tabs take one at a time when it writes. */
  async function within<T>(
    stores: string[],
    mode: IDBTransactionMode,
    work: (transaction: IDBTransaction) => Promise<T>,
  ): Promise<T | undefined> {
    if (typeof indexedDB === 'undefined') return undefined
    database ??= open(name).catch((error) => {
      database = undefined
      throw error
    })
    let transaction: IDBTransaction
    try {
      transaction = (await database).transaction(stores, mode)
    } catch (error) {
      // Closed under us: the next call opens it again.
      database = undefined
      throw error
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

  /** Writes an entry, and lets the oldest go when there are too many. */
  const put = async (
    transaction: IDBTransaction,
    key: string,
    value: string,
    ttl: number,
    tags: readonly string[],
  ) => {
    const entries = transaction.objectStore(ENTRIES)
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
        await mark(transaction, [`k:${key}`])
        await put(transaction, key, value, ttl, tags)
      })
    },

    async delete(key) {
      await within([ENTRIES, MARKS, COUNTS], 'readwrite', async (transaction) => {
        await mark(transaction, [`k:${key}`])
        transaction.objectStore(ENTRIES).delete(key)
      })
    },

    async deleteTags(tags) {
      await within([ENTRIES, MARKS, COUNTS], 'readwrite', async (transaction) => {
        await mark(
          transaction,
          tags.map((tag) => `t:${tag}`),
        )
        const entries = transaction.objectStore(ENTRIES)
        for (const tag of tags) {
          for (const key of await asked(entries.index('tags').getAllKeys(tag))) entries.delete(key)
        }
        // What has ended, and the marks that no request can be older than.
        for (const key of await asked(entries.index('end').getAllKeys(IDBKeyRange.upperBound(Date.now())))) {
          entries.delete(key)
        }
        const marks = transaction.objectStore(MARKS)
        const names = await asked(marks.getAllKeys())
        const all = await asked(marks.getAll() as IDBRequest<Mark[]>)
        for (const [index, old] of all.entries()) {
          if (old.at < Date.now() - MARKED) marks.delete(names[index]!)
        }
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
          await put(transaction, key, value, ttl, tags)
        })
      }
    },

    async clear() {
      await within([ENTRIES, MARKS, COUNTS], 'readwrite', async (transaction) => {
        // Every claim of any tab is worthless after it, also of a key that has no entry yet.
        await mark(transaction, [ALL])
        transaction.objectStore(ENTRIES).clear()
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
}

/** A connection that lasted this long was a good one: the next wait begins small again. */
const GOOD = 10_000

/**
 * Follows the event stream at `url`, and drops what its events say has changed, so that the queries
 * of those paths load again. When the stream ends or is lost it is opened again, with
 * `Last-Event-ID`, after a wait that grows up to 30 seconds, and all of `drops` is dropped, as a
 * change may have been missed. An answer of `204` ends it. Gives the function that stops it. Where
 * there is no page, as on a server, it does nothing.
 */
export function followChanges(
  api: Client | TypedClient<any>,
  url: string | URL,
  { drops, change, writeId, request = {} }: FollowOptions,
): () => void {
  if (!inBrowser()) return () => {}
  const client = api as Client
  const stopped = new AbortController()
  const drop = (target: Invalidation | readonly Invalidation[], write?: string) => {
    const dropped =
      write === undefined ? client.invalidate(target) : client.invalidate(target, { writeId: write })
    dropped.catch((error) => console.error(error))
  }
  const heard = (event: ServerEvent) => {
    let target: ReturnType<NonNullable<typeof change>> = drops
    let write: string | undefined
    try {
      if (change) target = change(event)
      const id = writeId?.(event)
      if (typeof id === 'string' && id !== '') write = id
    } catch (error) {
      // An event that cannot be read: all of it goes.
      console.error(error)
      return drop(drops)
    }
    // Not `invalidate(undefined)`, which drops everything.
    if (target) drop(target, write)
  }

  const follow = async () => {
    const said: Said = {}
    let failures = 0
    for (let first = true; !stopped.signal.aborted; first = false) {
      let opened: number | undefined
      try {
        const headers = new Headers(request.headers as HeadersInit | undefined)
        headers.set('accept', 'text/event-stream')
        if (said.id) headers.set('last-event-id', said.id)
        const answer = await client.raw<ReadableStream<Uint8Array> | undefined>(url, {
          ...request,
          headers,
          // Not only torioki's cache: Firefox holds a second request for a URL back while the first
          // one streams into its own, so the feed of a second tab would wait for that of the first.
          cache: 'no-store',
          retry: 0,
          responseType: 'stream',
          signal: stopped.signal,
        })
        // `204`: the server says there is nothing to follow.
        if (answer.status === 204) return
        const body = answer.data
        const type = answer.headers.get('content-type') ?? ''
        // Such as the page of an app at a wrong path: not a feed, and nothing is dropped for it.
        if (!body || !/^\s*text\/event-stream\b/i.test(type)) {
          body?.cancel().catch(() => {})
          throw new TypeError(`torioki: ${url} is not an event stream: \`${type}\``)
        }
        opened = Date.now()
        if (!first) drop(drops)
        for await (const event of eventsOf(body, said)) heard(event)
      } catch (error) {
        // A lost connection is the life of a feed, also when the page is left or loaded again, and
        // nothing is said of it. A refusal is said, once for a row of failures.
        const lost = error instanceof ToriokiError && error.kind !== 'http'
        if (!lost && !stopped.signal.aborted && failures === 0) console.error(error)
      }
      if (opened !== undefined && Date.now() - opened >= GOOD) failures = 0
      const grown = Math.min(1000 * 2 ** failures++, 30_000) * (0.5 + Math.random() / 2)
      // A timer cannot wait for longer than `MAX_TTL`: a larger number would fire it at once.
      await wait(Math.min(Math.max(said.retry ?? 0, grown), MAX_TTL), stopped.signal)
    }
  }
  void follow()
  return () => stopped.abort()
}

/** Waits, or ends at once when `signal` aborts. */
const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    if (signal.aborted) return done()
    const end = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', end)
      done()
    }
    const timer = setTimeout(end, ms)
    signal.addEventListener('abort', end)
  })

/** The options of `syncTabs(api, { channel: 'shop' })`. */
export interface SyncTabsOptions {
  /** The name of the channel: the same for the tabs that share it. `torioki`. */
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
  { channel = 'torioki' }: SyncTabsOptions = {},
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
