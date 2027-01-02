/** What a review found in the fetcher of a bound resource, `refetchInterval` and `update` of a write. */
import '../page.js'
import { expect, it } from 'vitest'
import { createClient } from '../../../src/index.js'
import { bind } from '../../../src/re-runes/react.js'
import { follow } from './state.rune.js'

const settle = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms))

function site(answer: (path: string, request: Request) => unknown, cache = {}) {
  const asked: string[] = []
  const api = createClient({
    baseURL: 'http://test',
    cache,
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      const { pathname } = new URL(request.url)
      asked.push(`${request.method} ${pathname}`)
      const body = await answer(pathname, request)
      return body instanceof Response ? body : Response.json(body)
    },
  })
  return { api, asked }
}

it('asks again for a list and its members when one of them is deleted', async () => {
  let ids = [1, 2]
  const { api } = site((path, { method }) => {
    if (method === 'DELETE') ids = [1]
    return method === 'DELETE' ? new Response(null, { status: 204 }) : path === '/cards' ? ids : path
  })
  const board = bind(api).resource(
    () => 1,
    async (_, { api }) =>
      Promise.all((await api<number[]>('/cards')).map((id) => api<string>(`/cards/${id}`))),
  )
  const stop = follow(() => void board.current)
  await settle()
  await api.delete('/cards/2')
  await settle()
  stop()
  expect(board.current).toEqual(['/cards/1'])
})

it('asks again after `update` of a write when a request from before it was on its way', async () => {
  const list = [1]
  let gate: Promise<void> | undefined
  let open = () => {}
  const { api } = site(async (_, { method }) => {
    if (method === 'POST') return list.push(2)
    const now = [...list]
    await gate
    return now
  })
  const all = bind(api).resource<number[]>(() => '/n')
  const stop = follow(() => void all.current)
  await settle()
  gate = new Promise((resolve) => {
    open = resolve
  })
  void all.refetch()
  await settle()
  await api.post('/n', {}, { update: () => all.update((kept) => [...kept!, 2]) })
  open()
  await settle()
  stop()
  expect(all.current).toEqual([1, 2])
})

it('drops nothing with a `POST` that reads in a fetcher', async () => {
  let runs = 0
  const { api } = site(() => 1)
  const found = bind(api).resource(
    () => 1,
    async (_, { api }) => {
      if (++runs > 20) throw new Error('enough')
      return [await api('/things'), await api.post('/things/search', { text: 'a' })]
    },
  )
  const stop = follow(() => void found.current)
  await settle(150)
  stop()
  expect(runs).toBe(1)
})

it.each(['call', 'fetcher'])('goes on asking the server after a poll that failed: %s', async (kind) => {
  let down = false
  const { api } = site(
    () => {
      if (down) throw new TypeError('network')
      return 'old'
    },
    { staleTime: 60_000 },
  )
  const { resource } = bind(api)
  const one: { readonly current: unknown; readonly error: unknown; readonly loading: boolean } =
    kind === 'call'
      ? resource(() => '/a', { refetchInterval: 30 })
      : resource(
          () => 1,
          (_, { api }) => api('/a'),
          { refetchInterval: 30 },
        )
  const ended: unknown[] = []
  const stop = follow(() => void (one.loading || ended.push(one.error ? 'failed' : one.current)))
  await settle(80)
  down = true
  await settle(300)
  stop()
  expect(ended).toContain('failed')
  expect(ended.slice(ended.indexOf('failed'))).not.toContain('old')
})

it.each([1, 0])('takes the value %s of a source as one', async (value) => {
  const { api, asked } = site(() => 1)
  const one = bind(api).resource(
    () => value,
    (_, { api }) => api<number>('/n'),
  )
  const stop = follow(() => void one.current)
  await settle()
  await api.post('/n', {}, { update: () => one.update((n) => n + 1) })
  await settle()
  stop()
  expect([one.current, asked]).toEqual([2, ['GET /n', 'POST /n']])
})

it('hears what the answer was made of after a run that failed before it got there', async () => {
  let down = false
  let runs = 0
  const { api } = site((path) => (down && path === '/a' ? new Response(null, { status: 500 }) : path))
  const both = bind(api).resource(
    () => 1,
    async (_, { api }) => {
      runs++
      return [await api('/a'), await api('/b')]
    },
  )
  const stop = follow(() => void [both.current, both.error])
  await settle()
  down = true
  await api.invalidate('/a')
  await settle()
  down = false
  await api.invalidate('/b')
  await settle()
  stop()
  expect([runs, both.error]).toEqual([3, undefined])
})

it('asks the server for a call with `force-cache` in a fetcher at `refetch()`', async () => {
  const { api, asked } = site(() => 1)
  const { resource } = bind(api)
  const plain = resource(() => ({ url: '/plain', cache: 'force-cache' as const }))
  const fetched = resource(
    () => 1,
    (_, { api }) => api('/fetched', { cache: 'force-cache' }),
  )
  const stop = follow(() => void [plain.current, fetched.current])
  await settle()
  await Promise.all([plain.refetch(), fetched.refetch()])
  stop()
  expect(asked.sort()).toEqual(['GET /fetched', 'GET /fetched', 'GET /plain', 'GET /plain'])
})
