import { AsyncLocalStorage } from 'node:async_hooks'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  type CacheOptions,
  type Client,
  type ClientOptions,
  createClient,
  memoryStore,
} from '../src/index.js'
import type { Fetch } from '../src/network.js'

// The table of docs/server.md, "Who gets which answer": each row is tried with two people.

const WHO = ['the client', '`create()`', 'a call'] as const
const FROM = ['headers', 'function', 'hook', 'credentials', 'fetch'] as const
const SCOPE = [
  'none',
  'of the client, without the request',
  'of the client, with the request',
  'its own',
] as const
const SHARED = ['yes', 'no'] as const

interface Case {
  who: (typeof WHO)[number]
  from: (typeof FROM)[number]
  scope: (typeof SCOPE)[number]
  shared: (typeof SHARED)[number]
}

const table = /^\| Who asks[\s\S]*?\n\n/m
  .exec(readFileSync('docs/server.md', 'utf8').replaceAll('\r\n', '\n'))![0]
  .trim()
  .split('\n')
  .slice(2)
  .map((line) => {
    const [who, from, scope, shared, key, crosses] = line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim())
    return { line, who, from, scope, shared, key, crosses }
  })

const rowsOf = (one: Case) =>
  table.filter(
    (row) =>
      row.who!.split(', ').includes(one.who) &&
      (row.from === 'any' || row.from!.split(', ').includes(one.from)) &&
      row.scope === one.scope &&
      (row.shared === 'any' || row.shared === one.shared),
  )

const cases: Case[] = WHO.flatMap((who) =>
  FROM.flatMap((from) =>
    // What is said by the client is its own.
    SCOPE.filter((scope) => who !== 'the client' || !scope.startsWith('of the client')).flatMap((scope) =>
      SHARED.map((shared) => ({ who, from, scope, shared })),
    ),
  ),
)

/** A `scope` and a `key` of an app that leaves the account out: only the table keeps two people apart then. */
const careless: Record<Case['scope'], CacheOptions[]> = {
  none: [{}, { scope: '' }, { scope: () => undefined }, { scope: (_: Request) => undefined }],
  'of the client, without the request': [
    { scope: 'all' },
    { scope: () => 'all' },
    { key: () => 'all' },
    // What `vary` names is in the built-in key, and not in one of the app's own.
    { key: () => 'all', vary: ['cookie'] },
  ],
  'of the client, with the request': [
    { scope: (_: Request) => 'all' },
    { scope: async (_: Request) => 'all' },
    { key: (_: Request) => 'all' },
  ],
  'its own': [
    { scope: 'all' },
    { scope: () => 'all' },
    { scope: (_: Request) => 'all' },
    { key: () => 'all' },
    { key: (_: Request) => 'all' },
  ],
}

/** Who asks at present: a server, or a page where one person leaves and another comes. */
const visitor = new AsyncLocalStorage<string>()
/** The platform adds the cookie of who is there, as a browser does. */
const personOf = (request: Request) =>
  request.headers.get('cookie') ??
  (request.credentials === 'omit' ? 'nobody' : (visitor.getStore() ?? 'the client'))

const answer: Fetch = async (request) => {
  await new Promise((resolve) => setTimeout(resolve, 1))
  return Response.json(personOf(request))
}

/** The options that make somebody else of who asks, for the two people of a case. */
function peopleOf(from: Case['from']): [name: string, options: ClientOptions][] {
  const current = () => visitor.getStore()!
  const same = (options: ClientOptions): [string, ClientOptions][] => [
    ['ann', options],
    ['bob', options],
  ]
  switch (from) {
    case 'headers':
      return ['ann', 'bob'].map((name) => [name, { headers: { cookie: name } }])
    case 'function':
      return same({ headers: () => ({ cookie: current() }) })
    case 'hook':
      return same({ onRequest: ({ request }) => request.headers.set('cookie', current()) })
    case 'credentials':
      // It says that a cookie goes along, and not whose.
      return same({ credentials: 'include' })
    case 'fetch':
      return same({
        fetch: (request) => {
          const sent = new Request(request)
          sent.headers.set('cookie', current())
          return answer(sent)
        },
      })
  }
}

type Ask = { name: string; client: Client; call: ClientOptions | undefined }

/** Two people of a case. Who shares a client in an app shares it here, and who shares a store too. */
function setup({ who, from, scope, shared }: Case, said: CacheOptions): Ask[] {
  const people = peopleOf(from)
  // The global `fetch` is used: one that is given together with a store may add what nobody sees.
  const store = memoryStore()
  const cache = { store, staleTime: 60_000, shared: shared === 'yes' }
  if (who === 'the client') {
    // A `fetch` is trusted where the store is the client's own.
    const own = from === 'fetch' ? { ...cache, store: undefined } : cache
    const clients = new Map<ClientOptions, Client>()
    return people.map(([name, options]) => {
      const client =
        clients.get(options) ??
        createClient({ baseURL: 'http://test', ...options, cache: { ...own, ...said } })
      clients.set(options, client)
      return { name, client, call: undefined }
    })
  }
  const own = scope === 'its own'
  const first = createClient({ baseURL: 'http://test', cache: { ...cache, ...(!own && said) } })
  const made = new Map<ClientOptions, Client>()
  return people.map(([name, options]) => {
    const layer = own ? { ...options, cache: said } : options
    if (who === 'a call') return { name, client: first, call: layer }
    const client = made.get(options) ?? first.create(layer)
    made.set(options, client)
    return { name, client, call: undefined }
  })
}

const ask = ({ name, client, call }: Ask, path: string) =>
  visitor.run(name, () => client<string>(path, call && { ...call }))

/** Whether one is given what is another's, in turn or at once. */
async function crosses(people: Ask[]): Promise<boolean> {
  const all = [...people, ...people]
  const got: [string, string][] = []
  for (const one of all) got.push([one.name, await ask(one, '/in-turn')])
  const atOnce = await Promise.all(all.map((one) => ask(one, '/at-once')))
  got.push(...all.map((one, index): [string, string] => [one.name, atOnce[index]!]))
  return got.some(([name, answered]) => name !== answered)
}

const HELD: Record<string, (key: string | undefined) => void> = {
  'not cached': (key) => expect(key).toBeUndefined(),
  'a hash': (key) => expect(key).toMatch(/"[0-9a-f]{64}"\]$/),
  'the option': (key) => expect(key).toMatch(/"include"\]$/),
  nothing: (key) => expect(key).toBe('torioki:["","GET","http://test/key",[],""]'),
  'what the app says': (key) => {
    expect(key).toContain('all')
    expect(key).not.toMatch(/[0-9a-f]{64}/)
  },
}

describe('who gets which answer', () => {
  beforeEach(() => void vi.stubGlobal('fetch', answer))
  afterEach(() => void vi.unstubAllGlobals())

  it('has one row for each case, and no other row', () => {
    for (const one of cases) expect([one, rowsOf(one).length]).toEqual([one, 1])
    const used = new Set(cases.flatMap(rowsOf))
    expect(table.filter((row) => !used.has(row))).toEqual([])
  })

  it.each(cases.map((one) => [`${one.who}, ${one.from}, ${one.scope}, shared: ${one.shared}`, one] as const))(
    '%s',
    async (_, one) => {
      const [row] = rowsOf(one)
      for (const said of careless[one.scope]) {
        const label = Object.entries(said).map(String).join()
        expect([label, await crosses(setup(one, said))]).toEqual([label, row!.crosses !== 'no'])
        for (const { name, client, call } of setup(one, said)) {
          HELD[row!.key!]!((await visitor.run(name, () => client.keyOf('/key', call)))?.key)
        }
      }
    },
  )

  // The other side of "the app decides": what the docs tell it to do keeps the two apart.
  const right: CacheOptions[] = [
    { scope: () => visitor.getStore() },
    { scope: (_: Request) => visitor.getStore() },
    { key: ({ url }: Request) => `${visitor.getStore()} ${url}` },
  ]
  const decided = cases.filter((one) => rowsOf(one)[0]!.crosses !== 'no' && one.scope !== 'none')
  it.each(
    decided.map((one) => [`${one.who}, ${one.from}, ${one.scope}, shared: ${one.shared}`, one] as const),
  )('is as the app says, where it says who: %s', async (_, one) => {
    for (const said of right) {
      // What the client says without the request is of the person of the client.
      if (one.scope === 'of the client, with the request' && Object.values(said)[0].length === 0) continue
      const people = setup(one, said)
      expect(await crosses(people)).toBe(false)
    }
  })

  it('`credentials` keeps the answer without a cookie from that with one, also without SHA-256', async () => {
    vi.stubGlobal('crypto', {})
    for (const shared of [true, false]) {
      const api = createClient({ baseURL: 'http://test', cache: { shared, staleTime: 60_000 } })
      const people: Ask[] = [
        { name: 'ann', client: api, call: undefined },
        { name: 'nobody', client: api, call: { credentials: 'omit' } },
        { name: 'nobody', client: api.create({ credentials: 'omit' }), call: undefined },
      ]
      expect(await crosses(people)).toBe(false)
      for (const { client, call } of people) expect(await client.keyOf('/me', call)).toBeDefined()
      expect(await api.keyOf('/me', { headers: { cookie: 'bob' } })).toBeUndefined()
    }
  })

  it('a shared client with a `fetch` and a `store` keeps nothing without a `scope`', async () => {
    const options = { baseURL: 'http://test', fetch: answer }
    const cache = { store: memoryStore(), shared: true }
    expect(await createClient({ ...options, cache }).keyOf('/me')).toBeUndefined()
    expect(await createClient({ ...options, cache: { ...cache, scope: 'all' } }).keyOf('/me')).toBeDefined()
  })

  it('a client that is not shared is one person\u2019s, until `invalidate()`', async () => {
    for (const who of WHO) {
      for (const from of ['function', 'credentials'] as const) {
        const [ann, bob] = setup({ who, from, scope: 'none', shared: 'no' }, {}) as [Ask, Ask]
        expect(await ask(ann, '/me')).toBe('ann')
        // What the client shows goes by the call alone, also where the key says who.
        if (who !== 'a call') expect(bob.client.known('/me')?.data).toBe('ann')
        await ann.client.invalidate()
        expect(bob.client.known('/me', bob.call)).toBeUndefined()
        expect(await ask(bob, '/me')).toBe('bob')
      }
    }
  })
})
