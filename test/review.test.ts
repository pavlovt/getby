import { describe, expect, it, vi } from 'vitest'
import { createClient, type Store } from '../src/index.js'
import { type CreateSubscriber, createQuery } from '../src/reactive.js'
import { memoryStore } from '../src/store.js'

/** A reader that starts listening at its first read and never leaves. */
const createSubscriber: CreateSubscriber = (start) => {
  let started = false
  return () => {
    if (started) return
    started = true
    start(() => {})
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
      cache: { store, staleTime: 60_000, scope: 'service' },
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

/** A server whose answer the test sets, and that counts the requests. */
function server(first: () => Response = () => Response.json(1)) {
  const state = { answer: first, requests: 0, gate: undefined as Promise<void> | undefined }
  const fetch = async () => {
    state.requests++
    const { answer, gate: wait } = state
    await wait
    return answer()
  }
  return { state, fetch }
}

describe('a client made in a request, on a store that is not its own', () => {
  it('does not give one visitor the answer of another', async () => {
    const store = memoryStore()
    const visit = (user: string) =>
      createClient({
        baseURL: 'http://test',
        fetch: async () => Response.json(user),
        cache: { store, staleTime: 60_000 },
      })
    expect(await visit('ann')('/me')).toBe('ann')
    expect(await visit('bob')('/me')).toBe('bob')
    expect(await visit('bob').peek('/me')).toBeUndefined()
  })

  it('caches with a scope', async () => {
    const store = memoryStore()
    const visit = (user: string, name: string) =>
      createClient({
        baseURL: 'http://test',
        fetch: async () => Response.json(name),
        cache: { store, staleTime: 60_000, scope: user },
      })
    expect(await visit('u1', 'ann')('/me')).toBe('ann')
    expect(await visit('u2', 'bob')('/me')).toBe('bob')
    expect(await visit('u1', 'someone else')('/me')).toBe('ann')
  })

  it('caches with a store of its own', async () => {
    const { state, fetch } = server()
    const api = createClient({ baseURL: 'http://test', fetch, cache: { staleTime: 60_000 } })
    await api('/a')
    await api('/a')
    expect(state.requests).toBe(1)
  })
})

describe('an answer that is not stored', () => {
  const missing = () => new Response('gone', { status: 404 })

  it('ends the older one that is kept: a 404', async () => {
    const { state, fetch } = server(() => Response.json('old'))
    const api = createClient({ baseURL: 'http://test', fetch, cache: { staleTime: 60_000 } })
    expect(await api('/a')).toBe('old')
    state.answer = missing
    await expect(api('/a', { cache: 'reload' })).rejects.toMatchObject({ status: 404 })
    await expect(api('/a')).rejects.toMatchObject({ status: 404 })
    expect(await api.peek('/a')).toBeUndefined()
  })

  it('ends the older one that is kept: `no-store`', async () => {
    const { state, fetch } = server(() => Response.json('old'))
    const api = createClient({ baseURL: 'http://test', fetch, cache: { staleTime: 60_000 } })
    expect(await api('/a')).toBe('old')
    state.answer = () => Response.json('secret', { headers: { 'cache-control': 'no-store' } })
    expect(await api('/a', { cache: 'reload' })).toBe('secret')
    state.answer = () => Response.json('new')
    expect(await api('/a')).toBe('new')
  })

  it('ends the older one that is kept: too large', async () => {
    const { state, fetch } = server(() => Response.json('old'))
    const api = createClient({
      baseURL: 'http://test',
      fetch,
      cache: { staleTime: 60_000, maxBodySize: 10 },
    })
    expect(await api('/a')).toBe('old')
    state.answer = () => Response.json('a text that is too large to keep')
    await api('/a', { cache: 'reload' })
    state.answer = () => Response.json('new')
    expect(await api('/a')).toBe('new')
  })

  it('ends a stale answer that was given while it was asked for', async () => {
    const { state, fetch } = server(() => Response.json('old'))
    const api = createClient({ baseURL: 'http://test', fetch, cache: { staleWhileRevalidate: true } })
    expect(await api('/a')).toBe('old')
    state.answer = missing
    expect(await api('/a')).toBe('old')
    await settle()
    await expect(api('/a')).rejects.toMatchObject({ status: 404 })
  })

  it('keeps what is kept when the request fails or the caller asks a condition of their own', async () => {
    const { state, fetch } = server(() => Response.json('old', { headers: { etag: '"1"' } }))
    const api = createClient({ baseURL: 'http://test', fetch, cache: { staleTime: 60_000 } })
    expect(await api('/a')).toBe('old')
    state.answer = () => {
      throw new TypeError('offline')
    }
    await expect(api('/a', { cache: 'reload' })).rejects.toThrow()
    state.answer = () => new Response(null, { status: 304 })
    const response = await api.fetch('/a', { cache: 'reload', headers: { 'if-none-match': '"0"' } })
    expect(response.status).toBe(304)
    expect((await api.peek('/a'))?.data).toBe('old')
  })
})

describe('a write with the cache stage off', () => {
  const setup = () => {
    let n = 0
    const fetch = async (request: Request) =>
      request.method === 'GET' ? Response.json(++n) : new Response(null, { status: 204 })
    return createClient({ baseURL: 'http://test', fetch, cache: { staleTime: 60_000 } })
  }

  it('drops with `no-store`', async () => {
    const api = setup()
    expect(await api('/users')).toBe(1)
    await api.post('/users', { name: 'Ada' }, { cache: 'no-store' })
    expect(await api('/users')).toBe(2)
  })

  it('drops through a client that has `cache: false`', async () => {
    const api = setup()
    expect(await api('/users')).toBe(1)
    await api.create({ cache: false }).post('/users', { name: 'Ada' })
    expect(await api('/users')).toBe(2)
  })

  it('drops while the cache is switched off', async () => {
    const api = setup()
    expect(await api('/users')).toBe(1)
    api.cache.enabled = false
    await api.post('/users', { name: 'Ada' })
    api.cache.enabled = true
    expect(await api('/users')).toBe(2)
  })

  it('drops nothing with `invalidates: false`', async () => {
    const api = setup()
    expect(await api('/users')).toBe(1)
    await api.post('/users', { name: 'Ada' }, { cache: 'no-store', invalidates: false })
    expect(await api('/users')).toBe(1)
  })
})

describe('the tags of a call that did not store the answer', () => {
  const setup = () => {
    const made = server()
    let n = 0
    made.state.answer = () => Response.json(++n)
    const api = createClient({ baseURL: 'http://test', fetch: made.fetch, cache: { staleTime: 60_000 } })
    return { api, state: made.state }
  }
  const tagged = { cache: { tags: ['reports'] } }

  it('are dropped by name after a read', async () => {
    const { api } = setup()
    expect(await api('/r')).toBe(1)
    await api('/r', tagged)
    await api.invalidate({ tags: ['reports'] })
    expect(await api('/r')).toBe(3)
  })

  it('stay when the answer is stored again without them', async () => {
    const { api } = setup()
    expect(await api('/r', tagged)).toBe(1)
    await api('/r', { cache: 'no-cache' })
    await api.invalidate({ tags: ['reports'] })
    expect(await api('/r')).toBe(3)
  })

  it('are dropped by name after a request that was shared', async () => {
    const { api, state } = setup()
    const held = gate()
    state.gate = held.passed
    const plain = api('/r')
    const named = api('/r', tagged)
    held.open()
    state.gate = undefined
    await Promise.all([plain, named])
    const before = state.requests
    await api.invalidate({ tags: ['reports'] })
    await api('/r')
    expect(state.requests).toBe(before + 1)
  })

  it('stay when the answer is written by hand without them', async () => {
    const { api } = setup()
    expect(await api('/r', tagged)).toBe(1)
    await api.set('/r', 'by hand')
    await api.invalidate({ tags: ['reports'] })
    expect(await api('/r')).toBe(2)
  })

  it('make what is kept without them stale for `peek`', async () => {
    const { api } = setup()
    await api('/r')
    expect((await api.peek('/r'))?.stale).toBe(false)
    expect((await api.peek('/r', tagged))?.stale).toBe(true)
  })

  it('fetch a query again that reads an answer stored without them', async () => {
    const { api } = setup()
    expect(await api('/r')).toBe(1)
    const reports = query(api, () => '/r', { staleTime: 60_000, tags: ['reports'] })
    reports.current
    await settle()
    expect(reports.current).toBe(2)
    await api.invalidate({ tags: ['reports'] })
    await settle()
    expect(reports.current).toBe(3)
  })
})

describe('an `onResponse` that returns another `Response`', () => {
  const setup = () =>
    createClient({
      baseURL: 'http://test',
      fetch: async () => Response.json({ data: [1] }),
      cache: { staleTime: 60_000 },
      onResponse: async ({ response }) => {
        const body = (await response.clone().json()) as { data: unknown }
        return Response.json(body.data, { status: response.status })
      },
    })

  it('is what `peek` gives', async () => {
    const api = setup()
    expect(await api('/x')).toEqual([1])
    expect((await api.peek('/x'))?.data).toEqual([1])
  })

  it('is what a query shows, from the store and from a `set` event', async () => {
    const api = setup()
    expect(await api('/x')).toEqual([1])
    const x = query(api, () => '/x', { staleTime: 60_000 })
    x.current
    await settle()
    expect(x.current).toEqual([1])
    // `set` takes what a caller sees, after the hook (step 36).
    await api.set('/x', [2])
    await settle()
    expect(x.current).toEqual([2])
  })
})

describe('refetch', () => {
  it('does not take the answer of a request that ran before it', async () => {
    let requests = 0
    let wait: Promise<void> | undefined
    const api = createClient({
      baseURL: 'http://test',
      // Answers with the number of the request, as it was when the request began.
      fetch: async () => {
        const number = ++requests
        await wait
        return Response.json(number)
      },
    })
    const a = query(api, () => '/a')
    a.current
    await settle()
    expect(a.current).toBe(1)
    const held = gate()
    wait = held.passed
    const early = api('/a')
    await vi.waitFor(() => expect(requests).toBe(2))
    wait = undefined
    const done = a.refetch()
    await settle()
    held.open()
    expect(await early).toBe(2)
    await done
    expect(a.current).toBe(3)
    expect(requests).toBe(3)
  })
})

describe('a source that gives a new object each time it runs', () => {
  it('is an error, and asks for nothing', async () => {
    let requests = 0
    const api = createClient({
      baseURL: 'http://test',
      fetch: async () => {
        requests++
        // Not a microtask, so that a loop fails the test and does not stop it.
        await new Promise((resolve) => setTimeout(resolve, 1))
        return Response.json('a')
      },
    })
    const a = query(api, () => ({ url: '/a', signal: AbortSignal.timeout(5000) }))
    for (let read = 0; read < 5; read++) {
      a.current
      await settle()
    }
    expect(requests).toBe(0)
    expect(a.current).toBeUndefined()
    expect(a.error).toBeInstanceOf(TypeError)
    await a.refetch()
    expect(requests).toBe(0)
  })

  it('is no error for an object that stays the same', async () => {
    const { signal } = new AbortController()
    const api = createClient({ baseURL: 'http://test', fetch: async () => Response.json('a') })
    const a = query(api, () => ({ url: '/a', signal }))
    a.current
    await settle()
    expect(a.current).toBe('a')
    expect(a.error).toBeUndefined()
  })
})

describe('keepPrevious', () => {
  const setup = () => {
    const state = { user: 'u1', fail: false }
    const api = createClient({
      baseURL: 'http://test',
      fetch: async (request: Request) => {
        if (state.fail) throw new TypeError('offline')
        return Response.json(`${new URL(request.url).search} of ${state.user}`)
      },
    })
    return { api, state }
  }

  it('does not show the data of another scope', async () => {
    const { api, state } = setup()
    const me = query(api, () => ({ url: '/me', cache: { scope: state.user } }), { keepPrevious: true })
    me.current
    await settle()
    expect(me.current).toBe(' of u1')
    state.user = 'u2'
    state.fail = true
    expect(me.current).toBeUndefined()
    await settle()
    expect(me.current).toBeUndefined()
    expect(me.error).toBeDefined()
  })

  it('does not keep the data of another scope that a function gives', async () => {
    const { api, state } = setup()
    let page = 1
    const me = query(api, () => ({ url: '/me', query: { page } }), {
      keepPrevious: true,
      scope: () => state.user,
    })
    me.current
    await settle()
    expect(me.current).toBe('?page=1 of u1')
    state.user = 'u2'
    state.fail = true
    page = 2
    me.current
    await settle()
    expect(me.current).toBeUndefined()
    expect(me.error).toBeDefined()
  })

  it('shows the answer before while only the URL, the query or the body is another', async () => {
    const { api, state } = setup()
    let page = 1
    const list = query(api, () => ({ url: '/list', query: { page }, cache: { scope: state.user } }), {
      keepPrevious: true,
    })
    list.current
    await settle()
    state.fail = true
    page = 2
    expect(list.current).toBe('?page=1 of u1')
    await settle()
    // Not beside the error of another page, which it would pass for an answer of.
    expect(list.current).toBeUndefined()
    expect(list.error).toBeDefined()
  })
})
