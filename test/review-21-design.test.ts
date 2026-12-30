import { describe, expect, it, vi } from 'vitest'
import { createClient, type Dehydrated, memoryStore, type Store } from '../src/index.js'
import { HYDRATED_RECENT } from '../src/memory.js'
import type { Fetch } from '../src/network.js'
import { idle, type Row, setup } from './contract.js'
import { plain } from './support/plain.js'

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** What a server hands over for `/todos`, with another answer and another time. */
function payload(data: unknown, at: number | undefined, path = '/todos'): Dehydrated {
  return { v: 1, answers: [{ name: JSON.stringify(['GET', path, {}]), url: path, data, at }] }
}

describe('the problems of design that the read of step 21 found', () => {
  describe('1: what `dehydrate()` puts in the page', () => {
    it('has no header, scope or key of a call, and leaves such an answer out', async () => {
      const fetch: Fetch = async (request) => Response.json({ at: new URL(request.url).pathname })
      const api = createClient({
        baseURL: 'http://test',
        fetch,
        headers: { cookie: 'sid=SECRET-OF-THE-CLIENT' },
        cache: { shared: false },
      })
      await api('/todos')
      await api('/me', { headers: { authorization: 'Bearer SECRET' } })
      await api('/plain', { headers: { 'x-tenant': 'SECRET-TENANT' } })
      await api('/mine', { cache: { scope: 'SECRET-SCOPE' } })
      await api('/keyed', { cache: { key: () => 'SECRET-KEY' } })
      await api('/varied', { cache: { vary: ['accept-language'] } })

      const carried = api.dehydrate()
      expect(JSON.stringify(carried)).not.toContain('SECRET')
      expect(carried.answers.map((answer) => answer.url)).toEqual(['/todos', '/varied'])
      // The name is what the browser writes for the same call.
      expect(carried.answers[0]!.name).toBe(payload(0, 0).answers[0]!.name)

      // In one client they are known as before: only the hand-over leaves them out.
      expect(api.known('/me', { headers: { authorization: 'Bearer SECRET' } })?.data).toEqual({ at: '/me' })
      expect(api.known('/mine', { cache: { scope: 'SECRET-SCOPE' } })?.data).toEqual({ at: '/mine' })
    })
  })

  describe('2 and 3: the rollback of `change`', () => {
    for (const order of ['the first fails first', 'the second fails first'] as const) {
      it(`goes back to what was saved when two changes overlap and both fail: ${order}`, async () => {
        const { api, server } = setup()
        const view = plain().mount<Row>(api, () => '/todos')
        await idle(view)
        server.fail = true

        const fail: (() => void)[] = []
        const send = () => new Promise<never>((_, reject) => fail.push(() => reject(new Error('refused'))))
        const one = view.query.change({ at: '/todos', n: 100 }, send)
        const two = view.query.change({ at: '/todos', n: 200 }, send)
        await vi.waitFor(() => expect(view.last.current?.n).toBe(200))
        expect(fail).toHaveLength(2)
        if (order === 'the first fails first') {
          fail[0]!()
          await expect(one).rejects.toThrow('refused')
          fail[1]!()
          await expect(two).rejects.toThrow('refused')
        } else {
          fail[1]!()
          await expect(two).rejects.toThrow('refused')
          fail[0]!()
          await expect(one).rejects.toThrow('refused')
        }
        await idle(view)
        // The network is down: what the server said last is what stays.
        expect(view.last.current).toEqual({ at: '/todos', n: 1 })
        expect((await api.peek<Row>('/todos'))?.data.n ?? 1).toBe(1)
        view.unmount()
      })
    }

    it('goes back to the change before when that one was saved', async () => {
      const { api, server } = setup()
      const view = plain().mount<Row>(api, () => '/todos')
      await idle(view)
      server.fail = true
      let fail = () => {}
      const one = view.query.change({ at: '/todos', n: 100 }, async () => 'saved')
      const two = view.query.change(
        (old) => ({ at: '/todos', n: old!.n + 1 }),
        () => new Promise<never>((_, reject) => (fail = () => reject(new Error('refused')))),
      )
      expect(await one).toBe('saved')
      await vi.waitFor(() => expect(view.last.current?.n).toBe(101))
      fail()
      await expect(two).rejects.toThrow('refused')
      await idle(view)
      expect(view.last.current).toEqual({ at: '/todos', n: 100 })
      view.unmount()
    })

    it('writes nothing back after a drop that is still running: the next visitor never sees it', async () => {
      const inner = memoryStore()
      const store: Store = {
        get: (key) => inner.get(key),
        set: (key, value, ttl, tags) => inner.set(key, value, ttl, tags),
        delete: (key) => inner.delete(key),
        claim: (key, ttl, tags) => inner.claim(key, ttl, tags),
        async deleteTags(tags) {
          await wait(15)
          await inner.deleteTags(tags)
        },
      }
      const { api, server } = setup({ cache: { shared: false, store } })
      const view = plain().mount<Row>(api, () => '/me')
      await idle(view)
      expect(view.last.current).toEqual({ at: '/me', n: 1 })

      // Ann's write is on its way when she leaves.
      let fail = () => {}
      const written = view.query.change(
        { at: '/me', n: 100 },
        () => new Promise<never>((_, reject) => (fail = () => reject(new Error('refused')))),
      )
      await vi.waitFor(() => expect(view.last.current?.n).toBe(100))
      const from = view.seen.length
      const dropped = api.invalidate()
      server.fail = true
      fail()
      await expect(written).rejects.toThrow('refused')
      await dropped
      await wait(30)
      await idle(view)

      // Bob's query could not load: it shows nothing of Ann, and the store has nothing of her.
      expect(view.seen.slice(from).some((read) => read.current?.n === 1)).toBe(false)
      expect(view.last.current).toBeUndefined()
      expect(await api.peek('/me')).toBeUndefined()
      expect(api.known('/me')).toBeUndefined()
      view.unmount()
    })
  })

  describe('4: `hydrate()` and what is newer', () => {
    it('keeps a newer answer of the browser, and asks for nothing', async () => {
      const { api, gets } = setup()
      const view = plain().mount<Row>(api, () => '/todos')
      await idle(view)
      api.hydrate(payload({ at: '/todos', n: -1 }, Date.now() - 60_000))
      await tick()
      await tick()
      expect(view.last.current).toEqual({ at: '/todos', n: 1 })
      expect(api.known<Row>('/todos')?.data.n).toBe(1)
      expect(gets()).toBe(1)
      view.unmount()
    })

    it('shows an answer that was fetched long ago, as the HTML has it, and asks again', async () => {
      const { api, gets } = setup()
      api.hydrate(payload({ at: '/todos', n: -1 }, Date.now() - 3 * 24 * 3600 * 1000))
      expect(api.known('/todos')).toMatchObject({ hydrated: true, fresh: false })
      const view = plain().mount<Row>(api, () => '/todos')
      expect(view.seen[0]!.current).toEqual({ at: '/todos', n: -1 })
      await vi.waitFor(() => expect(view.last.current).toEqual({ at: '/todos', n: 1 }))
      expect(gets()).toBe(1)
      view.unmount()
    })

    it('counts an answer as fresh up to a minute after it was fetched', () => {
      const recent = setup().api
      recent.hydrate(payload('a', Date.now() - HYDRATED_RECENT + 1000))
      expect(recent.known('/todos')?.fresh).toBe(true)
      const late = setup().api
      late.hydrate(payload('a', Date.now() - HYDRATED_RECENT - 1000))
      expect(late.known('/todos')?.fresh).toBe(false)
      // With no time it is from now, as before.
      const undated = setup().api
      undated.hydrate(payload('a', undefined))
      expect(undated.known('/todos')?.fresh).toBe(true)
    })

    it('does not take an answer that was fetched before a drop of this client', async () => {
      const { api, gets } = setup()
      const before = Date.now()
      await wait(3)
      // Another visitor signs in: everything is dropped.
      await api.invalidate()
      api.hydrate(payload({ at: '/todos', n: -1 }, before))
      expect(api.known('/todos')).toBeUndefined()
      const view = plain().mount<Row>(api, () => '/todos')
      expect(view.seen[0]!.current).toBeUndefined()
      expect((await idle(view)).current).toEqual({ at: '/todos', n: 1 })
      expect(gets()).toBe(1)
      view.unmount()

      // One that was fetched after it is taken.
      await wait(3)
      api.hydrate(payload({ at: '/users', n: -2 }, Date.now(), '/users'))
      expect(api.known('/users')).toMatchObject({ fresh: true })
    })

    it('does not take it while such a drop still runs', async () => {
      const { api } = setup()
      const before = Date.now()
      await wait(3)
      const dropped = api.invalidate()
      api.hydrate(payload('old', before))
      expect(api.known('/todos')).toBeUndefined()
      await dropped
    })

    it('reckons with a server whose clock is ahead, once an answer has shown it', async () => {
      const { api } = setup()
      const ahead = 5 * 60_000
      // The page as the server rendered it: fetched now, by a clock five minutes ahead.
      api.hydrate(payload('first', Date.now() + ahead, '/first'))
      expect(api.known('/first')?.fresh).toBe(true)
      // Fetched a minute before the drop, which by that clock is four minutes from now.
      const fetched = Date.now() - 60_000 + ahead
      await api.invalidate()
      api.hydrate(payload('old', fetched))
      expect(api.known('/todos')).toBeUndefined()

      // And it does not count an answer of the browser as older than it is.
      const other = setup().api
      other.hydrate(payload('first', Date.now() + ahead, '/first'))
      await other.set('/todos', 'mine')
      other.hydrate(payload('old', Date.now() - 60_000 + ahead))
      expect(other.known('/todos')?.data).toBe('mine')
      other.hydrate(payload('new', Date.now() + 60_000 + ahead))
      expect(other.known('/todos')?.data).toBe('new')
    })
  })

  describe('5: `set` and a credential that a hook adds', () => {
    it('writes nothing on a shared client whose `onRequest` adds a credential', async () => {
      let sent = 0
      const fetch: Fetch = async () => Response.json(`from the server ${++sent}`)
      const api = createClient({
        baseURL: 'http://test',
        fetch,
        onRequest: ({ request }) => request.headers.set('authorization', 'Bearer of-the-visitor'),
      })
      expect(await api.set('/me', 'private')).toBe(false)
      expect(await api.peek('/me')).toBeUndefined()
      expect(await api('/me')).toBe('from the server 1')

      // A hook that adds no credential leaves `set` as it was, and so does a scope.
      const traced = createClient({
        baseURL: 'http://test',
        fetch,
        onRequest: ({ request }) => request.headers.set('x-trace', '1'),
      })
      expect(await traced.set('/public', 'kept')).toBe(true)
      expect((await traced.peek('/public'))?.data).toBe('kept')
      expect(await api.set('/me', 'ann', { cache: { scope: 'ann' } })).toBe(true)
    })
  })
})
