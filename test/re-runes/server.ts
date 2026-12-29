/**
 * What every `torioki/re-runes/*` entry does on a server, where there is no `document` and
 * re-runes follows nothing. Not for a test that has imported `page.js`.
 */
import { describe, expect, it } from 'vitest'
import { type ClientOptions, createClient } from '../../src/index.js'
import type { CreateAction, CreateQuery } from '../../src/reactive.js'

interface Mine {
  of: string
}

export function onServer(name: string, entry: { query: CreateQuery; action: CreateAction }) {
  const { query, action } = entry

  /** An API that knows who asks, as by a cookie. */
  function site(cache?: ClientOptions['cache']) {
    const state = { visitor: 'ann', asked: 0, fails: false }
    const api = createClient({
      baseURL: 'http://test',
      ...(cache === undefined ? {} : { cache }),
      fetch: async () => {
        state.asked++
        const body = { of: state.visitor }
        if (state.fails) return Response.json(body, { status: 403 })
        return Response.json(body, { headers: { 'cache-control': 'private' } })
      },
    })
    return { api, state }
  }

  // What a browser shows at its first read, before it has asked.
  const FIRST = { current: undefined, loading: true, error: undefined, stale: false, storedAt: undefined }

  describe.each([
    ['the client of a module, which visitors share', undefined],
    ['a client of one visitor', { shared: false }],
  ] as const)(`${name} on a server, with %s`, (_, cache) => {
    it('shows what a browser shows at its first read, and asks nothing', async () => {
      const { api, state } = site(cache)
      const mine = query<Mine>(api, () => '/me')
      const { current, loading, error, stale, storedAt } = mine
      expect({ current, loading, error, stale, storedAt }).toEqual(FIRST)
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(state.asked).toBe(0)
      expect(query<Mine>(api, () => null).loading).toBe(false)
      expect(query<Mine>(api, () => '/me', { initial: { of: 'nobody' } }).current).toEqual({
        of: 'nobody',
      })
    })

    it('keeps nothing of `load()`, `refetch()`, `set()`, `change()` and a failure', async () => {
      const { api, state } = site(cache)
      const mine = query<Mine>(api, () => '/me')
      const shown = () => {
        const { current, loading, error, stale, storedAt } = mine
        return { current, loading, error, stale, storedAt }
      }
      await mine.load()
      expect(state.asked).toBe(1)
      expect(shown()).toEqual(FIRST)
      await mine.refetch()
      expect(shown()).toEqual(FIRST)
      await mine.set({ of: 'ann' })
      expect(shown()).toEqual(FIRST)
      await mine.change({ of: 'ann' }, async () => {})
      expect(shown()).toEqual(FIRST)
      await expect(mine.change({ of: 'ann' }, () => Promise.reject(new Error('refused')))).rejects.toThrow()
      expect(shown()).toEqual(FIRST)
      state.fails = true
      await mine.load()
      await mine.refetch()
      state.visitor = 'bob'
      expect(shown()).toEqual(FIRST)
    })
  })

  describe(`${name} on a server`, () => {
    it('gives `load()` of a query of a module the answer of the visitor who asked', async () => {
      const { api, state } = site()
      const mine = query<Mine>(api, () => '/me')
      expect(await mine.load()).toEqual({ of: 'ann' })
      state.visitor = 'bob'
      expect(await mine.load()).toEqual({ of: 'bob' })
    })

    it('keeps no failure of an action of a module', async () => {
      const { api, state } = site()
      state.fails = true
      const send = action(api, (title: string, own) => own.post('/todos', { title }))
      const run = send.run('of ann')
      expect(send.pending).toBe(false)
      expect(await run).toBeUndefined()
      expect(send.error).toBeUndefined()
    })
  })
}
