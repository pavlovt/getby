import { describe, expect, it } from 'vitest'
import { type ClientEvent, type ClientOptions, createClient, memoryStore } from '../src/index.js'

/** What the review of the whole of 0.33.0 found. */

const json = (value: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json', ...headers } })

describe('a value written by hand, where the server names a header in `Vary`', () => {
  /** A client whose requests say `who` in `header`, and a server whose answers vary by it. */
  function visitors(header: string, shared: boolean) {
    const at = { who: 'ann', calls: 0 }
    const api = createClient({
      baseURL: 'http://site.test',
      cache: { shared, staleTime: 60_000 },
      headers: () => ({ [header]: at.who }),
      fetch: async (request) => {
        at.calls++
        return json(`of ${request.headers.get(header)}`, { vary: header })
      },
    })
    return { at, api }
  }

  it.each([
    ['x-user', true],
    ['x-user', false],
    ['authorization', false],
  ])('is not given to who sends another `%s` (shared: %s)', async (header, shared) => {
    const { at, api } = visitors(header, shared)
    await api('/me')
    expect(await api.set('/me', 'edited by ann')).toBe(true)
    at.who = 'bob'
    expect(await api.peek('/me')).toBeUndefined()
    expect(await api('/me')).toBe('of bob')
  })

  it('is given to who wrote it, with no request', async () => {
    const { at, api } = visitors('x-user', true)
    await api('/me')
    await api.set('/me', 'edited by ann')
    expect(await api('/me')).toBe('edited by ann')
    expect(at.calls).toBe(1)
  })

  it('is not given to another after a second write either', async () => {
    const { at, api } = visitors('x-user', true)
    await api('/me')
    await api.set('/me', 'once')
    await api.set('/me', 'twice')
    at.who = 'bob'
    expect(await api('/me')).toBe('of bob')
  })

  it('is of who wrote it, and not of who the answer before it was for', async () => {
    const { at, api } = visitors('x-user', true)
    await api('/me')
    at.who = 'bob'
    await api.set('/me', 'edited by bob')
    expect(await api('/me')).toBe('edited by bob')
    at.who = 'ann'
    expect(await api('/me')).toBe('of ann')
  })
})

describe('a drop that the store fails', () => {
  function failing() {
    const events: ClientEvent[] = []
    const store = {
      ...memoryStore(),
      deleteTags() {
        throw new Error('The store is down')
      },
    }
    const api = createClient({
      baseURL: 'http://site.test',
      cache: { shared: false, staleTime: 60_000, store },
      fetch: async () => json('the old one'),
    })
    api.subscribe((event) => events.push(event))
    return { api, drops: () => events.filter((event) => event.type === 'invalidate').length }
  }

  it('is still told to who shows the answers, and `invalidate` rejects', async () => {
    const { api, drops } = failing()
    await api('/me')
    expect(api.known('/me')?.data).toBe('the old one')
    await expect(api.invalidate()).rejects.toThrow('The store is down')
    expect(drops()).toBe(1)
    expect(api.known('/me')).toBeUndefined()
  })

  it('is told after a write too, which went well', async () => {
    const { api, drops } = failing()
    await api('/todos')
    await api.post('/todos', { title: 'new' })
    expect(drops()).toBe(1)
    expect(api.known('/todos')).toBeUndefined()
  })
})

describe('`mode: undefined`', () => {
  const unsaid = { cache: { staleTime: 60_000, mode: undefined } } as unknown as ClientOptions

  function storesNothing() {
    let calls = 0
    return createClient({
      baseURL: 'http://site.test',
      cache: 'no-store',
      fetch: async () => json(++calls),
    })
  }

  it('of a call leaves the `no-store` of the client', async () => {
    const api = storesNothing()
    expect([await api('/a', unsaid), await api('/a', unsaid)]).toEqual([1, 2])
  })

  it('of `create()` leaves it too', async () => {
    const api = storesNothing().create(unsaid)
    expect([await api('/a'), await api('/a')]).toEqual([1, 2])
  })

  it('is not `default`, which takes the mode of the client away', async () => {
    const api = storesNothing()
    const said: ClientOptions = { cache: { staleTime: 60_000, mode: 'default' } }
    expect([await api('/a', said), await api('/a', said)]).toEqual([1, 1])
  })
})

describe('a path that is written in two ways', () => {
  function counting() {
    let calls = 0
    return createClient({
      baseURL: 'http://site.test',
      cache: { shared: false, staleTime: 60_000 },
      fetch: async () => json(++calls),
    })
  }
  const filled = (id: string): [string, ClientOptions] => ['/users/{id}', { params: { id } }]

  it.each(['a@b.c', 'a:b', 'a,b', 'a+b', 'a$b', 'a&b=c', "it's", 'ж', 'a b'])(
    'is one path for a drop and for a write: %s',
    async (id) => {
      const api = counting()
      expect(await api(...filled(id))).toBe(1)
      await api.invalidate(`/users/${id}`)
      expect(await api(...filled(id))).toBe(2)
      await api.invalidate({ exact: `/users/${id}` })
      expect(await api(...filled(id))).toBe(3)
      await api.put(`/users/${id}`, {}) // 4
      expect(await api(...filled(id))).toBe(5)
    },
  )

  it('is one path the other way round, and for what is below it', async () => {
    const api = counting()
    expect(await api('/users/a@b.c/posts')).toBe(1)
    await api.put('/users/{id}', {}, { params: { id: 'a@b.c' } }) // 2
    expect(await api('/users/a@b.c/posts')).toBe(3)
  })

  it('is one path for the list that a write is in', async () => {
    const api = counting()
    expect(await api('/users/a@b.c/posts')).toBe(1)
    await api.post('/users/{id}/posts/7', {}, { params: { id: 'a@b.c' } }) // 2
    expect(await api('/users/a@b.c/posts')).toBe(3)
  })

  it('is two paths when an encoded slash makes it another', async () => {
    const api = counting()
    expect(await api('/files/{name}', { params: { name: 'a/b' } })).toBe(1)
    await api.invalidate('/files/a')
    await api.invalidate('/files/a/b')
    expect(await api('/files/{name}', { params: { name: 'a/b' } })).toBe(1)
    await api.invalidate('/files/a%2fb')
    expect(await api('/files/{name}', { params: { name: 'a/b' } })).toBe(2)
  })

  it('that is no valid encoding is dropped as it is written', async () => {
    const api = counting()
    expect(await api('/rates/100%')).toBe(1)
    await api.invalidate('/rates/100%')
    expect(await api('/rates/100%')).toBe(2)
  })
})
