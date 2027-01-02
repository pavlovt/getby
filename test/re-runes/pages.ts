/**
 * What the `pages` of `bind(api)` does in every `getby.js/re-runes/*` entry: the `pages` of re-runes,
 * a list that grows page by page, with getby under it.
 */
import { describe, expect, it, vi } from 'vitest'
import { type Client, createClient } from '../../src/index.js'
import type { BindOptions, ResourceCall } from '../../src/reactive.js'
import type { Tools } from './resource.js'

interface Page {
  items: string[]
  next?: number
}

/** What is used here of the list that re-runes gives. */
interface Listed {
  readonly current: Page[] | undefined
  readonly loading: boolean
  readonly loadingMore: boolean
  readonly hasMore: boolean
  readonly error: unknown
  more(): Promise<void>
  load(): Promise<Page[] | undefined>
  refetch(): Promise<void>
  update(change: (pages: Page[]) => Page[]): void
}

type Pages = (
  source: () => ResourceCall | null | undefined | false,
  options: {
    next(last: Page, first: ResourceCall, pages: readonly Page[]): ResourceCall | undefined
    [name: string]: unknown
  },
) => Listed

/** What is used here of `keyed` of re-runes. */
type Keyed = (make: (key: string) => Listed) => { of(key: string): Listed }

/** A search of three pages by `POST`, with the cursor in the body, that logs the cursors it was asked for. */
function site() {
  const asked: (string | number)[] = []
  /** How often each page was changed on the server. */
  const version: Record<number, number> = { 1: 0, 2: 0, 3: 0 }
  const server: { gate?: Promise<void> } = {}
  const api = createClient({
    baseURL: 'http://test',
    fetch: async (request: Request) => {
      const path = new URL(request.url).pathname
      if (path !== '/search') return Response.json({})
      const { word, cursor = 1 } = (await request.json()) as { word: string; cursor?: number }
      asked.push(word === 'a' ? cursor : `${word}${cursor}`)
      const items = [`${word}${cursor}.${version[cursor]}`]
      await server.gate
      return Response.json({
        items,
        ...(cursor < 3 && { next: cursor + 1 }),
      })
    },
  })
  return { api, asked, version, server }
}

const search = (word: string, cursor?: number) => ({
  url: '/search',
  method: 'POST' as const,
  body: { word, ...(cursor && { cursor }) },
  cache: { staleTime: 60_000, tags: [`page:${cursor ?? 1}`] },
})

/** The cursor of this API goes in the body, and each page has a tag of its own. */
const CURSOR = {
  next: (last: Page, first: ResourceCall) =>
    last.next === undefined
      ? undefined
      : search(((first as { body: unknown }).body as { word: string }).word, last.next),
}

export function pagesContract(
  name: string,
  bind: (api: Client, options?: BindOptions) => { pages: unknown },
  keyed: unknown,
  tools: Tools,
) {
  const { watch, settle } = tools
  const make = () => {
    const made = site()
    return { ...made, pages: bind(made.api).pages as Pages }
  }
  const items = (list: Listed) => list.current?.flatMap((page) => page.items)
  /** Waits until the list shows this: several requests one after another take longer than one `settle()`. */
  const shows = async (list: Listed, expected: string[]) => {
    for (let turn = 0; turn < 40 && String(items(list)) !== String(expected); turn++) await settle()
    expect(items(list)).toEqual(expected)
  }
  /** A list that is read, with its first `count` pages. */
  const opened = async (pages: Pages, count: number) => {
    const list = pages(() => search('a'), CURSOR)
    const stop = watch(() => void [list.current, list.hasMore, list.loadingMore])
    for (let turn = 0; turn < 40 && !list.current; turn++) await settle()
    for (let page = 1; page < count; page++) await list.more()
    await settle()
    return { list, stop }
  }

  describe(`pages of bind(api), of ${name}`, () => {
    it.skipIf(tools.forEver)('forgets a list of which a page was dropped, with `forgetDropped`', async () => {
      const { api } = site()
      const { pages } = bind(api, { resource: { forgetDropped: true } }) as { pages: Pages }
      const word = tools.state('a')
      const list = pages(() => search(word.get()), CURSOR)
      const visit = async (one: string, count: number) => {
        word.set(one)
        const stop = watch(() => void [list.current, list.hasMore])
        for (let turn = 0; turn < 40 && !list.current; turn++) await settle()
        for (let page = 1; page < count; page++) await list.more()
        stop()
        await settle()
      }
      const at = (one: string) => {
        word.set(one)
        return items(list)
      }
      await visit('a', 2)
      await visit('b', 1)
      await api.invalidate({ tags: ['page:3'] })
      expect([at('a'), at('b')]).toEqual([['a1.0', 'a2.0'], ['b1.0']])
      // Only the list that has the second page.
      await api.invalidate({ tags: ['page:2'] })
      expect([at('a'), at('b')]).toEqual([undefined, ['b1.0']])
      await api.invalidate({ tags: ['page:1'] })
      expect([at('a'), at('b')]).toEqual([undefined, undefined])
    })

    it('asks for the next page alone, and getby keeps each page under its own key', async () => {
      const { api, pages, asked } = make()
      const { list, stop } = await opened(pages, 1)
      expect([items(list), list.hasMore]).toEqual([['a1.0'], true])
      const more = list.more()
      expect(list.loadingMore).toBe(true)
      await more
      expect(asked).toEqual([1, 2])
      expect([items(list), list.hasMore, list.loadingMore]).toEqual([['a1.0', 'a2.0'], true, false])
      await list.more()
      await list.more()
      expect(asked).toEqual([1, 2, 3])
      expect([items(list), list.hasMore]).toEqual([['a1.0', 'a2.0', 'a3.0'], false])
      const keys = await Promise.all(
        [undefined, 2, 3].map(async (cursor) => {
          const { url, ...rest } = search('a', cursor)
          return (await api.where(url, rest)).key
        }),
      )
      expect(new Set(keys).size).toBe(3)
      // So another list of the same calls asks the server for nothing.
      const other = await opened(pages, 3)
      expect(items(other.list)).toEqual(['a1.0', 'a2.0', 'a3.0'])
      expect(asked).toEqual([1, 2, 3])
      other.stop()
      stop()
    })

    it('asks again for the pages that are shown when a write drops a tag of one, in order and once', async () => {
      const { api, pages, asked, version } = make()
      const { list, stop } = await opened(pages, 2)
      const sent: unknown[] = []
      const send = api.send
      Object.defineProperty(api, 'send', {
        value: (call: { body: { cursor?: number } }, ...rest: never[]) => {
          sent.push(call.body.cursor ?? 1)
          return (send as (...given: unknown[]) => unknown)(call, ...rest)
        },
      })
      version[2] = 1
      await api.invalidate({ tags: ['page:2'] })
      await shows(list, ['a1.0', 'a2.1'])
      expect(sent).toEqual([1, 2])
      // getby still keeps the first page, so the server is asked for the second alone.
      expect(asked).toEqual([1, 2, 2])
      await api.invalidate({ tags: ['page:3'] })
      await settle()
      expect(sent).toEqual([1, 2])
      stop()
    })

    it('sees at the next reader a drop that came while nobody read', async () => {
      const { api, pages, version } = make()
      const { list, stop } = await opened(pages, 2)
      stop()
      await settle()
      version[2] = 1
      await api.invalidate({ tags: ['page:2'] })
      const again = watch(() => void list.current)
      await shows(list, ['a1.0', 'a2.1'])
      again()
    })

    it('puts an answer that was stored anew in the place of its page, and asks for nothing', async () => {
      const { api, pages, asked } = make()
      const { list, stop } = await opened(pages, 3)
      const { url, ...call } = search('a', 2)
      await api.set(url, { items: ['written'], next: 3 }, call)
      await shows(list, ['a1.0', 'written', 'a3.0'])
      expect(asked).toEqual([1, 2, 3])
      stop()
    })

    it('shows what `api.set` wrote for a page while a drop right after it has the server asked', async () => {
      const { api, pages, asked, server } = make()
      const { list, stop } = await opened(pages, 2)
      server.gate = new Promise(() => {})
      const { url, ...call } = search('a', 2)
      await api.set(url, { items: ['written'], next: 3 }, call)
      await api.invalidate({ tags: ['page:2'] })
      await shows(list, ['a1.0', 'written'])
      await vi.waitFor(() => expect(asked).toEqual([1, 2, 2]))
      expect([items(list), list.loading]).toEqual([['a1.0', 'written'], true])
      stop()
    })

    it('takes what `api.set` wrote for a page while that page is asked for', async () => {
      const { api, pages, asked, server } = make()
      const { list, stop } = await opened(pages, 1)
      let open = () => {}
      server.gate = new Promise((resolve) => {
        open = resolve
      })
      const more = list.more()
      await settle()
      expect(asked).toEqual([1, 2])
      const { url, ...call } = search('a', 2)
      await api.set(url, { items: ['written'], next: 3 }, call)
      open()
      await more
      await settle()
      expect(items(list)).toEqual(['a1.0', 'written'])
      expect(asked).toEqual([1, 2])
      stop()
    })

    it('takes the newest answer for a page that is asked for, not its own from before a write', async () => {
      const { api, pages, version, server } = make()
      const { list, stop } = await opened(pages, 1)
      let open = () => {}
      server.gate = new Promise((resolve) => {
        open = resolve
      })
      const more = list.more()
      await settle()
      const { url, ...call } = search('a', 2)
      await api.set(url, { items: ['written'], next: 3 }, call)
      delete server.gate
      version[2] = 1
      // Another caller asks the server, while the request of the list still runs.
      await api(url, { ...call, cache: { ...call.cache, mode: 'reload' } })
      await settle()
      open()
      await more
      await settle()
      const kept = (await api.peek<Page>(url, call))?.data
      expect([items(list), kept?.items]).toEqual([['a1.0', 'a2.1'], ['a2.1']])
      stop()
    })

    it('has a page that was stored while nothing read the list, from the first read', async () => {
      const { api, pages, asked } = make()
      const { list, stop } = await opened(pages, 2)
      stop()
      await settle()
      const { url, ...call } = search('a', 2)
      await api.set(url, { items: ['written'], next: 3 }, call)
      const seen: string[] = []
      const again = watch(() => void seen.push(String(items(list))))
      await settle()
      expect(seen[0]).toBe('a1.0,written')
      expect(seen).not.toContain('a1.0,a2.0')
      expect(asked).toEqual([1, 2])
      again()
    })

    it('does not fail `api.set` when `next` throws', async () => {
      const { api, pages } = make()
      let fails = false
      const list = pages(() => search('a'), {
        next: (last, first) => {
          if (fails) throw new Error('next failed')
          return CURSOR.next(last, first)
        },
      })
      const stop = watch(() => void list.current)
      await shows(list, ['a1.0'])
      await list.more()
      const told = vi.spyOn(console, 'error').mockImplementation(() => {})
      fails = true
      const { url, ...call } = search('a', 2)
      const done = await api.set(url, { items: ['written'], next: 3 }, call).catch((error) => error)
      fails = false
      const said = told.mock.calls.flat().map(String)
      told.mockRestore()
      expect(done).toBe(true)
      expect(said).toContain('Error: next failed')
      stop()
    })

    it('puts it in a list that it keeps and does not show too', async () => {
      const { api, pages, asked } = make()
      const word = tools.state('a')
      const list = pages(() => search(word.get()), { ...CURSOR, staleTime: 60_000 })
      const stop = watch(() => void list.current)
      await shows(list, ['a1.0'])
      await list.more()
      word.set('b')
      await shows(list, ['b1.0'])
      const { url, ...call } = search('a', 2)
      await api.set(url, { items: ['written'], next: 3 }, call)
      await settle()
      word.set('a')
      await shows(list, ['a1.0', 'written'])
      expect(asked).toEqual([1, 2, 'b1'])
      stop()
    })

    it('asks the server for every page at `refetch()`, also where getby keeps a fresh answer', async () => {
      const { pages, asked, version } = make()
      const { list, stop } = await opened(pages, 2)
      version[1] = version[2] = 1
      await list.refetch()
      await shows(list, ['a1.1', 'a2.1'])
      expect(asked).toEqual([1, 2, 1, 2])
      stop()
    })

    // A-34 of the second audit of 2027-01-02: the poll was known by the call before it, which for a
    // list of two pages is always the other page.
    it('`refetchInterval` asks the server for every page, also where getby keeps a fresh answer', async () => {
      const { pages, asked, version } = make()
      const list = pages(() => search('a'), { ...CURSOR, refetchInterval: 40 })
      const stop = watch(() => void [list.current, list.hasMore, list.loadingMore])
      await shows(list, ['a1.0'])
      await list.more()
      await shows(list, ['a1.0', 'a2.0'])
      version[1] = version[2] = 1
      await vi.waitFor(() => expect(items(list)).toEqual(['a1.1', 'a2.1']))
      // Not in which order: on a slow machine an interval ends before the second page is here.
      expect(asked.filter((cursor) => cursor === 2).length).toBeGreaterThan(1)
      stop()
    })

    it('does not go back to the pages of getby from before `update()`', async () => {
      const { pages, asked, version } = make()
      const on = tools.state(true)
      const list = pages(() => on.get() && search('a'), CURSOR)
      const stop = watch(() => void list.current)
      await shows(list, ['a1.0'])
      await list.more()
      version[2] = 1
      list.update((all) => all.map((page, at) => (at === 1 ? { ...page, items: ['a2.1'] } : page)))
      on.set(false)
      await settle()
      on.set(true)
      for (let turn = 0; turn < 40 && asked.length < 3; turn++) await settle()
      await shows(list, ['a1.0', 'a2.1'])
      // The first page was not written, so getby still has it.
      expect(asked).toEqual([1, 2, 2])
      stop()
    })

    it('finds the page also where `next` counts the pages so far', async () => {
      const { api, pages, asked } = make()
      const list = pages(() => search('a'), {
        next: (_last, _first, all) => (all.length < 3 ? search('a', all.length + 1) : undefined),
      })
      const stop = watch(() => void list.current)
      await shows(list, ['a1.0'])
      await list.more()
      await list.more()
      const { url, ...call } = search('a', 3)
      await api.set(url, { items: ['written'] }, call)
      await shows(list, ['a1.0', 'a2.0', 'written'])
      expect([list.hasMore, asked]).toEqual([false, [1, 2, 3]])
      stop()
    })

    it('has the new page also when a write drops the list while `more()` runs', async () => {
      const { api, pages, version } = make()
      const { list, stop } = await opened(pages, 1)
      const more = list.more()
      version[1] = version[2] = 1
      await api.invalidate('/search')
      await more
      await shows(list, ['a1.1', 'a2.1'])
      stop()
    })

    it('does not make two lists of the same calls ask each other', async () => {
      const { api, pages, asked, version } = make()
      const first = await opened(pages, 2)
      const second = await opened(pages, 2)
      expect(asked).toEqual([1, 2])
      version[1] = version[2] = 1
      await api.invalidate('/search')
      await shows(first.list, ['a1.1', 'a2.1'])
      await shows(second.list, ['a1.1', 'a2.1'])
      expect(asked.length).toBeLessThanOrEqual(6)
      const now = asked.length
      for (let turn = 0; turn < 4; turn++) await settle()
      expect(asked.length).toBe(now)
      first.stop()
      second.stop()
    })

    it('goes on from the pages of a server, and hears of each of them', async () => {
      const { api, pages, asked, version } = make()
      const list = pages(() => search('a'), {
        ...CURSOR,
        staleTime: 60_000,
        hydrate: {
          key: keyOf(search('a')),
          data: [
            { items: ['s1'], next: 2 },
            { items: ['s2'], next: 3 },
          ],
        },
      })
      const stop = watch(() => void [list.current, list.hasMore])
      await settle()
      expect([items(list), list.hasMore, asked]).toEqual([['s1', 's2'], true, []])
      const { url, ...call } = search('a', 2)
      await api.set(url, { items: ['written'], next: 3 }, call)
      await shows(list, ['s1', 'written'])
      expect(asked).toEqual([])
      await api.invalidate({ tags: ['page:3'] })
      await settle()
      expect(asked).toEqual([])
      await list.more()
      expect([items(list), asked]).toEqual([['s1', 'written', 'a3.0'], [3]])
      version[2] = 1
      await api.invalidate({ tags: ['page:2'] })
      await shows(list, ['a1.0', 'a2.1', 'a3.0'])
      stop()
    })

    // G-1: the load ended with the pages as it had collected them, before what was written since.
    it('keeps a page that is written while the rest of the list is on its way', async () => {
      const { api, asked, pages, server } = make()
      const list = pages(() => search('a'), CURSOR)
      const stop = watch(() => void list.current)
      await shows(list, ['a1.0'])
      await list.more()
      await list.more()
      const { url, ...call } = search('a', 2)
      // At each step of the last answer, too: how many there are until the list has it is not said.
      for (let steps = 0; steps < 50; steps++) {
        asked.length = 0
        const open: (() => void)[] = []
        const next = () => {
          server.gate = new Promise((done) => open.push(done))
        }
        next()
        const loaded = list.refetch()
        for (const page of [1, 2, 3]) {
          await vi.waitFor(() => expect(asked.length).toBe(page), { interval: 1 })
          if (page === 3 && !steps) {
            await api.set(url, { items: ['written'], next: 3 }, call)
            await shows(list, ['a1.0', 'written', 'a3.0'])
          }
          if (page < 3) next()
          if (page < 3 || steps < 25) open[page - 1]!()
        }
        // The answer comes first by some steps, or the write does.
        const wait = async (count: number) => {
          for (let step = 0; step < count; step++) await Promise.resolve()
        }
        if (steps < 25) await wait(steps)
        const written = steps && api.set(url, { items: ['written'], next: 3 }, call)
        if (steps >= 25) {
          await wait(steps - 25)
          open[2]!()
        }
        await written
        await loaded
        await settle()
        expect([steps, items(list)]).toEqual([steps, ['a1.0', 'written', 'a3.0']])
      }
      stop()
    })

    it('shows the answer of the server for a page that was written before a drop', async () => {
      const { api, asked, pages, server, version } = make()
      const list = pages(() => search('a'), CURSOR)
      const stop = watch(() => void list.current)
      await shows(list, ['a1.0'])
      await list.more()
      asked.length = 0
      const open: (() => void)[] = []
      const next = () => {
        server.gate = new Promise((done) => open.push(done))
      }
      next()
      const loaded = list.refetch()
      await vi.waitFor(() => expect(asked).toEqual([1]), { interval: 1 })
      next()
      open[0]!()
      await vi.waitFor(() => expect(asked).toEqual([1, 2]), { interval: 1 })
      const { url, ...call } = search('a', 1)
      await api.set(url, { items: ['written'], next: 2 }, call)
      version[1] = 1
      const dropped = api.invalidate({ tags: ['page:1'] })
      server.gate = undefined
      open[1]!()
      await dropped
      await loaded
      await shows(list, ['a1.1', 'a2.0'])
      stop()
    })

    it('reads to the end with `all`, one list for each key of `keyed`, each with its own answer', async () => {
      const { pages, asked } = make()
      const found = (keyed as Keyed)((word) => pages(() => search(word), { ...CURSOR, all: true }))
      const lists = await Promise.all(['a', 'b'].map((word) => found.of(word).load()))
      expect(lists.map((list) => list?.flatMap((page) => page.items))).toEqual([
        ['a1.0', 'a2.0', 'a3.0'],
        ['b1.0', 'b2.0', 'b3.0'],
      ])
      expect([...asked].map(String).sort()).toEqual(['1', '2', '3', 'b1', 'b2', 'b3'])
    })
  })
}

/** The key that re-runes gives a call: its JSON, with the properties in order. */
function keyOf(value: unknown): string {
  return JSON.stringify(value, (_, one) =>
    one && typeof one === 'object' && !Array.isArray(one)
      ? Object.fromEntries(Object.entries(one).sort(([a], [b]) => (a < b ? -1 : 1)))
      : one,
  )
}
