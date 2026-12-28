import { describe, expect, it, vi } from 'vitest'
import { createClient, type Store } from '../src/index.js'
import { type CreateSubscriber, createQuery } from '../src/reactive.js'
import { memoryStore } from '../src/store.js'

/** A reader that starts listening at its first read and never leaves. */
const createSubscriber: CreateSubscriber = (start) => {
  let stop: unknown
  return () => {
    stop ??= start(() => {}) ?? true
  }
}
const query = createQuery(createSubscriber)

const settle = () => new Promise((resolve) => setTimeout(resolve, 30))
const gate = () => {
  let open!: () => void
  const passed = new Promise<void>((resolve) => {
    open = resolve
  })
  return { passed, open }
}

describe('problems the review found', () => {
  it('asks once for a query with POST that is not cached', async () => {
    const fetch = vi.fn(async () => Response.json('found'))
    const api = createClient({ baseURL: 'http://test', fetch })
    const found = query(api, () => ({ url: '/search', method: 'POST', body: { q: 'a' } }))
    expect(found.current).toBeUndefined()
    await settle()
    expect(found.current).toBe('found')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('does not show what was written for the old scope while the new key is asked for', async () => {
    let user = 'u1'
    let wait = Promise.resolve()
    const api = createClient({
      baseURL: 'http://test',
      fetch: async () => {
        if (user === 'u2') throw new TypeError('down')
        return Response.json('data of u1')
      },
    })
    const scope = async () => {
      const asked = user
      await wait
      return asked
    }
    const me = query<string>(api, () => '/me', { scope })
    me.current
    await settle()
    expect(me.current).toBe('data of u1')

    user = 'u2'
    const held = gate()
    wait = held.passed
    const done = me.refetch()
    await api.set('/me', 'late data of u1', { cache: { scope: 'u1' } })
    held.open()
    await done
    expect(me.current).toBeUndefined()
    expect(me.error).toBeDefined()
  })

  it('keeps the scope of the query with a cache string in the source', async () => {
    let user = 'u1'
    const api = createClient({ baseURL: 'http://test', fetch: async () => Response.json(`data of ${user}`) })
    const read = async () => {
      const me = query(api, () => ({ url: '/me', cache: 'force-cache' as const }), { scope: () => user })
      me.current
      await settle()
      return me.current
    }
    expect(await read()).toBe('data of u1')
    user = 'u2'
    expect(await read()).toBe('data of u2')
  })

  it('takes a write made while the store was read', async () => {
    const inner = memoryStore()
    let held: ReturnType<typeof gate> | undefined
    const store: Store = {
      ...inner,
      async get(key) {
        const value = await inner.get(key)
        const wait = held
        held = undefined
        await wait?.passed
        return value
      },
    }
    const api = createClient({
      baseURL: 'http://test',
      fetch: async () => Response.json('network'),
      cache: { store, staleTime: 60_000 },
    })
    await api.set('/a', 'old')
    const read = gate()
    held = read
    const a = query(api, () => '/a', { staleTime: 60_000 })
    a.current
    await settle()
    await api.set('/a', 'new')
    read.open()
    await settle()
    expect(a.current).toBe('new')
  })

  it('keeps apart queries whose bytes are not UTF-8', async () => {
    let n = 0
    const api = createClient({ fetch: async () => Response.json(++n), cache: { staleTime: 60_000 } })
    expect(await api('http://test/s?q=%E0')).toBe(1)
    expect(await api('http://test/s?q=%E1')).toBe(2)
  })

  it('drops a path with an empty part', async () => {
    let n = 0
    const api = createClient({
      baseURL: 'http://test',
      fetch: async () => Response.json(++n),
      cache: { staleTime: 60_000 },
    })
    expect(await api('/p/https://x.com/y')).toBe(1)
    await api.invalidate('/p/https://x.com/y')
    expect(await api('/p/https://x.com/y')).toBe(2)
    await api.post('/p/https://x.com/y')
    expect(await api('/p/https://x.com/y')).toBe(4)
  })

  it('does not give a GET the answer of a HEAD under one custom key', async () => {
    const api = createClient({
      baseURL: 'http://test',
      fetch: async (request) => (request.method === 'HEAD' ? new Response(null) : Response.json('body')),
      cache: { staleTime: 60_000, key: () => 'same' },
    })
    await api.head('/a')
    expect(await api('/a')).toBe('body')
  })

  it('does not let a call undo `shared`', async () => {
    let n = 0
    const api = createClient({
      baseURL: 'http://test',
      fetch: async () => Response.json(++n),
      cache: { shared: false, staleTime: 60_000 },
    }).create({ cache: { shared: true } })
    const call = { headers: { authorization: 'Bearer a' }, cache: { shared: false } }
    expect(await api('/me', call)).toBe(1)
    expect(await api('/me', call)).toBe(2)
  })
})
