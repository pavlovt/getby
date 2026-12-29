/**
 * For the browser: a store that survives a reload, and the drops of one tab brought to the others.
 */
import { MAX_TTL } from './cache.js'
import { type Client, dropTagged, type TypedClient } from './client.js'
import type { Store, StoreFill } from './store.js'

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
