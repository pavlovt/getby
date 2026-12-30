/** What a store holds and what a page carries have a format number: another number is not used. */
import { describe, expect, it, vi } from 'vitest'
import { parseEntry } from '../src/cache.js'
import { createClient } from '../src/index.js'
import type { Fetch } from '../src/network.js'
import type { Store } from '../src/store.js'

describe('an entry of another format', () => {
  it('is not read', () => {
    const entry = {
      url: 'http://test/a',
      status: 200,
      statusText: '',
      headers: [],
      body: '1',
      storedAt: Date.now(),
    }
    expect(parseEntry(JSON.stringify({ v: 1, ...entry }))).toBeDefined()
    expect(parseEntry(JSON.stringify({ v: 2, ...entry }))).toBeUndefined()
  })

  it('in a store is asked for again, and written over', async () => {
    const kept = new Map<string, string>()
    const store: Store = {
      get: (key) => kept.get(key),
      set: (key, value) => void kept.set(key, value),
      delete: (key) => void kept.delete(key),
      deleteTags: () => {},
      claim: (key) => (value) => void (value !== undefined && kept.set(key, value)),
    }
    const fetch = vi.fn<Fetch>(async () => Response.json('server'))
    const api = createClient({
      baseURL: 'http://test',
      fetch,
      cache: { store, staleTime: 60_000, scope: 'me' },
    })
    await api('/a')
    await expect(api('/a')).resolves.toBe('server')
    expect(fetch).toHaveBeenCalledTimes(1)
    const [key, value] = [...kept][0]!
    kept.set(key, value.replace('"v":1', '"v":2'))
    await expect(api('/a')).resolves.toBe('server')
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(kept.get(key)).toContain('"v":1')
  })
})

describe('a hand-over of another format', () => {
  it('is not taken', async () => {
    const client = () =>
      createClient({
        baseURL: 'http://test',
        cache: { shared: false },
        fetch: async () => Response.json('server'),
      })
    const server = client()
    await server('/a', { cache: true })
    const data = server.dehydrate()
    const browser = client()
    browser.hydrate({ ...data, v: 2 } as never)
    expect(browser.known('/a')).toBeUndefined()
    browser.hydrate(data)
    expect(browser.known('/a')?.data).toBe('server')
  })
})
