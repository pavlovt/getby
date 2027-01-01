/** A list as a name of `tags`: a drop of `['a']` drops what has `['a', 1]` too. */
import { describe, expect, it } from 'vitest'
import { type CacheOptions, createClient, type Invalidation, memoryStore } from '../src/index.js'
import { namesOf, read, written } from '../src/next-drops.js'
import { createQuery } from '../src/reactive.js'

function site(options: CacheOptions = {}) {
  const asked: string[] = []
  const api = createClient({
    baseURL: 'http://test',
    fetch: async (request: Request) => {
      asked.push(new URL(request.url).pathname)
      return Response.json(asked.length)
    },
    cache: { shared: false, staleTime: 60_000, ...options },
  })
  /** Whether a drop of `target` leaves nothing of a call with `tags`. */
  const drops = async (tags: CacheOptions['tags'], target: Invalidation) => {
    await api('/x', { cache: { mode: 'reload', tags } })
    await api.invalidate(target)
    return (await api.peek('/x')) === undefined
  }
  return { api, asked, drops }
}

describe('a list in `tags`', () => {
  it.each<[string, CacheOptions['tags'], Invalidation, boolean]>([
    ['itself', [['a', 1]], { tags: [['a', 1]] }, true],
    ['what it begins with', [['a', 1]], { tags: [['a']] }, true],
    ['what it begins with, two above', [['a', 1, true]], { tags: [['a']] }, true],
    ['not what is below it', [['a']], { tags: [['a', 1]] }, false],
    ['not one beside it', [['a', 1]], { tags: [['a', 2]] }, false],
    ['not a number for its text', [['a', 1]], { tags: [['a', '1']] }, false],
    ['not one that begins with the same letters', [['ab', 1]], { tags: [['a']] }, false],
    ['not its end', [['a', 1]], { tags: [[1]] }, false],
    ['one of several', ['b', ['a', 1]], { tags: ['c', ['a']] }, true],
    ['a text is only itself', ['a'], { tags: ['a'] }, true],
    ['not a list for a text', ['a'], { tags: [['a']] }, false],
    ['not a text for a list', [['a', 1]], { tags: ['a'] }, false],
    ['not a list for a text that is written like it', ['["a"]'], { tags: [['a']] }, false],
    ['not a list for a text that is written like its name', ['~["a"]'], { tags: [['a']] }, false],
    ['a text that is written like the name of a list', ['~["a"]'], { tags: ['~["a"]'] }, true],
    ['not such a text with one sign more', ['~~["a"]'], { tags: ['~["a"]'] }, false],
    ['not a text that is written like a list', [['a', 1]], { tags: ['["a"]'] }, false],
    ['a number that JSON has not', [['a', Number.NaN]], { tags: [['a', Number.NaN]] }, true],
    ['not another such number', [['a', Number.NaN]], { tags: [['a', Infinity]] }, false],
    ['not one of the other sign', [['a', -Infinity]], { tags: [['a', Infinity]] }, false],
    ['not such a number for its text', [['a', Number.NaN]], { tags: [['a', 'NaN']] }, false],
    ['not two texts for one with a comma', [['a,b']], { tags: [['a', 'b']] }, false],
  ])('a drop takes %s', async (_, tags, target, gone) => {
    expect(await site().drops(tags, target)).toBe(gone)
  })

  it('is joined with the names of the client, without repeats', async () => {
    const { api } = site({ tags: [['a']] })
    const where = await api.where('/x', { cache: { tags: [['a', 1], 'b'] } })
    expect(where.tags.filter((tag) => tag.includes(':tag:'))).toEqual([
      'torioki:tag:~["a"]',
      'torioki:tag:~["a",1]',
      'torioki:tag:b',
    ])
  })

  it('has what several lists of one call begin with once', async () => {
    const { tags } = await site().api.where('/x', {
      cache: {
        tags: [
          ['a', 1],
          ['a', 2],
        ],
      },
    })
    expect(tags.filter((tag) => tag.includes('"a"'))).toHaveLength(3)
    expect(new Set(tags).size).toBe(tags.length)
  })

  it('is given to a store as texts, and a text is as it was', async () => {
    const store = memoryStore()
    const seen: (readonly string[])[] = []
    const { claim } = store
    store.claim = (key, ttl, tags) => {
      seen.push(tags)
      return claim(key, ttl, tags)
    }
    const { api } = site({ store })
    await api('/x', { cache: { tags: ['b', ['a', 1]] } })
    expect(seen[0]!.every((tag) => typeof tag === 'string')).toBe(true)
    expect(seen[0]!.slice(-3)).toEqual(['torioki:tag:b', 'torioki:tag:~["a"]', 'torioki:tag:~["a",1]'])
    // A call with a name above it finds the answer fresh, and one with a name that it lacks asks.
    expect((await api.peek('/x', { cache: { tags: [['a']] } }))?.stale).toBe(false)
    expect((await api.peek('/x', { cache: { tags: [['a', 2]] } }))?.stale).toBe(true)
  })

  it('is dropped by a write that names it', async () => {
    const { api } = site()
    await api('/x', { cache: { tags: [['a', 1]] } })
    await api.post('/other', {}, { invalidates: [{ tags: [['a']] }] })
    expect(await api.peek('/x')).toBeUndefined()
  })

  it('has a query ask again, with the names of its source and of its options', async () => {
    const { api, asked } = site()
    let stop: (() => void) | undefined
    const query = createQuery((start) => () => {
      stop ??= start(() => {})
    })
    const q = query<number>(api, () => ({ url: '/x', cache: { tags: [['a', 1]] } }), { tags: [['b', 1]] })
    const settled = () => new Promise((resolve) => setTimeout(resolve, 5))
    void q.current
    await settled()
    for (const name of ['a', 'b']) {
      await api.invalidate({ tags: [[name]] })
      await settled()
    }
    expect([asked.length, q.current]).toEqual([3, 3])
    stop?.()
  })

  it.each<[string, CacheOptions['tags'], Invalidation, boolean]>([
    ['a list', [['a', 1]], { tags: [['a']] }, true],
    ['a number that JSON has not', [['a', Number.NaN]], { tags: [['a', Number.NaN]] }, true],
    ['a text, which is not the list', [['a', 1]], { tags: ['["a"]'] }, false],
    ['a text that is written like the name of a list', ['~["a"]'], { tags: ['~["a"]'] }, true],
    ['that text, which is not the list', [['a']], { tags: ['~["a"]'] }, false],
    ['a text that is written like a list', ['["a"]'], { tags: ['["a"]'] }, true],
  ])('goes from a server action to the page: %s', async (_, tags, target, gone) => {
    const { api: server } = site()
    const names = new Set<string>()
    server.subscribe((event) => {
      if (event.type === 'invalidate')
        for (const name of namesOf('torioki', 'http://test', event.tags)) names.add(name)
    })
    await server.invalidate(target)
    const { drops } = site()
    const [target1] = read(written(names)!, 'http://test') as Invalidation[]
    expect(await drops(tags, target1!)).toBe(gone)
  })

  it.each(['["#~["]', '["#~[]"]', '["#~[1"]'])('takes nothing from a cookie with %s', (text) => {
    expect(read(text, 'http://test')).toBeUndefined()
  })

  it('refuses a drop of an empty list, which would drop nothing', async () => {
    await expect(site().api.invalidate({ tags: [[]] })).rejects.toThrow(/empty list/)
  })
})
