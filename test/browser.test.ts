import { forceCloseDatabase, IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { indexedDBStore, syncTabs } from '../src/browser.js'
import type { ClientEvent } from '../src/events.js'
import { createClient } from '../src/index.js'
import type { Fetch } from '../src/network.js'

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  vi.stubGlobal('IDBObjectStore', IDBObjectStore)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const minute = 60_000

/** The connections that are opened from here on. */
function connections() {
  const opened: IDBDatabase[] = []
  const open = indexedDB.open.bind(indexedDB)
  vi.spyOn(indexedDB, 'open').mockImplementation((name, version) => {
    const request = open(name, version)
    request.addEventListener('success', () => opened.push(request.result))
    return request
  })
  return opened
}

/** What lies in the database, by a connection of its own. */
async function names(of: 'marks' | 'entries', name = 'getby'): Promise<IDBValidKey[]> {
  const result = <T>(request: IDBRequest<T>) =>
    new Promise<T>((resolve) => {
      request.onsuccess = () => resolve(request.result)
    })
  const database = await result(indexedDB.open(name, 1))
  const found = await result(database.transaction(of).objectStore(of).getAllKeys())
  database.close()
  return found
}

describe('indexedDBStore', () => {
  it('keeps an answer for its lifetime, also for a store that is made again', async () => {
    const store = indexedDBStore()
    await store.set('k', 'v', minute, ['t'])
    expect(await store.get('k')).toBe('v')
    expect(await indexedDBStore().get('k')).toBe('v')
    expect(await store.get('other')).toBeUndefined()
    expect(await indexedDBStore({ name: 'another' }).get('k')).toBeUndefined()

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + minute + 1 })
    expect(await store.get('k')).toBeUndefined()
    vi.useRealTimers()
  })

  it('removes by key, by tag, and all of it', async () => {
    const store = indexedDBStore()
    await store.set('a', '1', minute, ['ns', 'ns:users'])
    await store.set('b', '2', minute, ['ns', 'ns:todos'])
    await store.set('c', '3', minute, ['ns'])
    await store.delete('c')
    expect(await store.get('c')).toBeUndefined()
    await store.deleteTags(['ns:users'])
    expect(await store.get('a')).toBeUndefined()
    expect(await store.get('b')).toBe('2')
    await store.clear()
    expect(await store.get('b')).toBeUndefined()
  })

  it('lets the ones that end first go when there are too many', async () => {
    const store = indexedDBStore({ max: 2 })
    await store.set('soon', '1', minute, [])
    await store.set('late', '2', 3 * minute, [])
    await store.set('new', '3', 2 * minute, [])
    expect(await store.get('soon')).toBeUndefined()
    expect(await store.get('late')).toBe('2')
    expect(await store.get('new')).toBe('3')
  })

  it('writes what a claim got only when nothing was written or dropped since', async () => {
    const store = indexedDBStore()
    const written = async (between: () => unknown) => {
      const fill = await store.claim('k', minute, ['ns', 'ns:x'])
      await between()
      await fill('v')
      const value = await store.get('k')
      await store.delete('k')
      return value
    }
    expect(await written(() => {})).toBe('v')
    expect(await written(() => store.set('k', 'newer', minute, ['ns']))).toBe('newer')
    expect(await written(() => store.delete('k'))).toBeUndefined()
    expect(await written(() => store.deleteTags(['ns:x']))).toBeUndefined()
    expect(await written(() => store.clear())).toBeUndefined()
    // In another tab: the marks are in the database.
    expect(await written(() => indexedDBStore().deleteTags(['ns']))).toBeUndefined()
    // A tag that is not of this claim leaves it.
    expect(await written(() => store.deleteTags(['ns:y']))).toBe('v')
  })

  it('gives a claim back with no value, and fills once', async () => {
    const store = indexedDBStore()
    const fill = await store.claim('k', minute, [])
    await fill()
    await fill('v')
    expect(await store.get('k')).toBe('v')
    await store.delete('k')
    await fill('again')
    expect(await store.get('k')).toBeUndefined()
  })

  it('keeps nothing where there is no IndexedDB', async () => {
    vi.stubGlobal('indexedDB', undefined)
    const store = indexedDBStore()
    await store.set('k', 'v', minute, [])
    const fill = await store.claim('k', minute, [])
    await fill('v')
    await store.clear()
    expect(await store.get('k')).toBeUndefined()
  })

  it('opens again after the database is deleted under it', async () => {
    const store = indexedDBStore()
    await store.set('k', 'v', minute, [])
    await new Promise((resolve) => {
      indexedDB.deleteDatabase('getby').onsuccess = resolve
    })
    expect(await store.get('k')).toBeUndefined()
    await store.set('k', 'w', minute, [])
    expect(await store.get('k')).toBe('w')
  })

  it('goes on after the browser closed the connection, with the next call', async () => {
    const opened = connections()
    const store = indexedDBStore()
    await store.set('k', 'v', minute, ['t'])
    forceCloseDatabase(opened[0] as never)
    expect(await store.get('k')).toBe('v')
    expect(opened).toHaveLength(2)
  })

  it('goes on after a connection that was closed and did not say so, for all who ask at once', async () => {
    const opened = connections()
    const store = indexedDBStore()
    await store.set('k', 'v', minute, ['t'])
    opened[0]!.close()
    expect(await Promise.all([store.get('k'), store.get('k'), store.get('none')])).toEqual([
      'v',
      'v',
      undefined,
    ])
    // One new connection, not one for each.
    expect(opened).toHaveLength(2)
  })

  it('signs out after the browser closed the connection', async () => {
    const opened = connections()
    let who = 'A'
    const page = () =>
      createClient({
        baseURL: 'https://site.test',
        cache: { store: indexedDBStore(), staleTime: minute, shared: false },
        fetch: async () => Response.json({ who }),
      })
    const api = page()
    expect(await api('/me')).toEqual({ who: 'A' })
    forceCloseDatabase(opened[0] as never)
    who = 'B'
    await api.invalidate()
    expect(api.known('/me')).toBeUndefined()
    expect(await api('/me')).toEqual({ who: 'B' })
    expect(await page()('/me')).toEqual({ who: 'B' })
  })

  it('leaves no key behind when it is emptied, and no claim from before writes', async () => {
    const store = indexedDBStore()
    await store.set('/search?q=secret', 'v', minute, ['t'])
    await store.delete('/search?q=other')
    const fill = await store.claim('/search?q=third', minute, ['t'])
    await store.clear()
    expect(await names('marks')).toEqual(['*'])
    await fill('old')
    expect(await names('entries')).toEqual([])
  })

  it('removes what has ended and old marks also where nothing is dropped by tag', async () => {
    const store = indexedDBStore()
    await store.set('short', 'v', 1000, [])
    await store.delete('gone')
    const day = 24 * 60 * minute
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + day + minute })
    try {
      await store.delete('other')
      expect(await names('entries')).toEqual([])
      expect(await names('marks')).toEqual(['k:other'])

      // The same behind a request.
      await store.set('short', 'v', 1000, [])
      vi.setSystemTime(Date.now() + day + minute)
      await (await store.claim('new', minute, []))('v')
      expect(await names('entries')).toEqual(['new'])
      expect(await names('marks')).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('removes the answers also where a full disk takes no mark until they are gone', async () => {
    const store = indexedDBStore()
    for (const empty of [() => store.deleteTags(['ns']), () => store.clear()]) {
      await store.set('k', 'v', minute, ['ns'])
      // The disk has no room while the answer lies there: a mark ends the transaction, as a browser does.
      let full = true
      const { put, clear, delete: remove } = IDBObjectStore.prototype
      vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...given) {
        const request = put.apply(this, given)
        if (full) this.transaction.abort()
        return request
      })
      const freed = (transaction: IDBTransaction) =>
        transaction.addEventListener('complete', () => {
          full = false
        })
      vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(function (this: IDBObjectStore, key) {
        freed(this.transaction)
        return remove.call(this, key)
      })
      vi.spyOn(IDBObjectStore.prototype, 'clear').mockImplementation(function (this: IDBObjectStore) {
        freed(this.transaction)
        return clear.call(this)
      })
      const fill = await store.claim('k', minute, ['ns'])
      await empty()
      vi.restoreAllMocks()
      expect(await names('entries')).toEqual([])
      // The marks are there in the end: a claim from before writes nothing.
      await fill('old')
      expect(await names('entries')).toEqual([])
    }
  })

  it('refuses a `max` below one', () => {
    expect(() => indexedDBStore({ max: 0 })).toThrow('at least 1')
  })

  // A-39 of the second audit of 2027-01-02: what `memoryStore()` refuses and leaves out.
  it('refuses a `max` that is not a whole number', () => {
    expect(() => indexedDBStore({ max: 1.5 })).toThrow('at least 1')
    expect(() => indexedDBStore({ max: Number.POSITIVE_INFINITY })).toThrow('at least 1')
    expect(() => indexedDBStore({ max: Number.NaN })).toThrow('at least 1')
  })

  it.each([0, -1, Number.NaN])(
    'keeps nothing for a lifetime of %s, and lets nothing go for it',
    async (ttl) => {
      const store = indexedDBStore({ max: 2 })
      await store.set('k1', 'v1', minute, [])
      await store.set('k2', 'v2', minute, [])
      await store.set('k3', 'v3', ttl, ['t3'])
      expect(await store.get('k1')).toBe('v1')
      expect(await store.get('k2')).toBe('v2')
      expect(await names('entries')).toEqual(['k1', 'k2'])
      // What was there under the key is gone, as after any write of it.
      await store.set('k1', 'new', ttl, [])
      expect(await store.get('k1')).toBeUndefined()
      expect(await names('entries')).toEqual(['k2'])
      // And a claim from before it is worthless.
      const fill = await store.claim('k2', minute, [])
      await store.set('k2', 'none', ttl, [])
      await fill('old')
      expect(await store.get('k2')).toBeUndefined()
    },
  )

  it('serves a client after a reload with no request', async () => {
    const asked: string[] = []
    const fetch: Fetch = async (request) => {
      asked.push(request.url)
      return Response.json({ n: asked.length })
    }
    const reload = () =>
      createClient({
        baseURL: 'https://site.test',
        cache: { store: indexedDBStore(), staleTime: minute, shared: false },
        fetch,
      })
    expect(await reload()('/a')).toEqual({ n: 1 })
    expect(await reload()('/a')).toEqual({ n: 1 })
    const api = reload()
    await api.invalidate()
    expect(await reload()('/a')).toEqual({ n: 2 })
  })
})

describe('syncTabs', () => {
  const channel = () => `test-${Math.random()}`
  const tab = () =>
    createClient({
      baseURL: 'https://site.test',
      cache: { shared: false, staleTime: minute },
      fetch: async () => Response.json({ at: Math.random() }),
    })
  const events = (api: ReturnType<typeof tab>) => {
    const heard: ClientEvent[] = []
    api.subscribe((event) => heard.push(event))
    return heard
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

  it('drops in the other tab what one dropped, once, and no answer is sent', async () => {
    vi.stubGlobal('window', {})
    const name = channel()
    const one = tab()
    const two = tab()
    const stops = [syncTabs(one, { channel: name }), syncTabs(two, { channel: name })]
    const first = await two('/users/1')
    const kept = await two('/todos')
    const atOne = events(one)
    const atTwo = events(two)

    await one.invalidate('/users')
    await settle()
    expect(atTwo).toEqual([{ type: 'invalidate', tags: ['getby:under:https://site.test/users'] }])
    // Not sent back: the first tab hears its own drop only.
    expect(atOne).toHaveLength(1)
    expect(await two('/users/1')).not.toEqual(first)
    expect(await two('/todos')).toEqual(kept)

    for (const stop of stops) stop()
    await one.invalidate()
    await settle()
    expect(await two('/todos')).toEqual(kept)
  })

  it('takes no message that is not a list of names', async () => {
    vi.stubGlobal('window', {})
    const name = channel()
    const api = tab()
    const stop = syncTabs(api, { channel: name })
    const atApi = events(api)
    const other = new BroadcastChannel(name)
    other.postMessage({ type: 'x' })
    other.postMessage([1, 2])
    await settle()
    expect(atApi).toEqual([])
    other.close()
    stop()
  })

  it('does nothing on a server', async () => {
    const api = tab()
    const stop = syncTabs(api)
    stop()
    await api.invalidate()
  })

  it('refuses what is not a client', async () => {
    vi.stubGlobal('window', {})
    const name = channel()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const stop = syncTabs({ subscribe: () => () => {} } as never, { channel: name })
    const other = new BroadcastChannel(name)
    other.postMessage(['getby'])
    await settle()
    expect(errors).toHaveBeenCalled()
    other.close()
    stop()
    errors.mockRestore()
  })
})
