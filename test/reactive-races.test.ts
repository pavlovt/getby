/** Paths of `src/reactive.ts` that the coverage found no test to run. */
import { describe, expect, it, vi } from 'vitest'
import { memoryStore, type Store } from '../src/index.js'
import { idle, type Row, setup } from './contract.js'
import { plain } from './support/plain.js'

describe('an entry that another write put in the cache', () => {
  it('is an error of the query when it cannot be read, and the next one that can takes it away', async () => {
    const { api, gets } = setup()
    const parseJson = (text: string) => {
      const row = JSON.parse(text) as Row
      if (row.n < 0) throw new Error('not a row')
      return row
    }
    const view = plain().mount<Row>(api, () => ({ url: '/todos', parseJson }))
    await idle(view)
    await api.set('/todos', { at: '/todos', n: -1 })
    await vi.waitFor(() => expect(view.last.error).toMatchObject({ kind: 'parse' }))
    expect(view.last.loading).toBe(false)
    // What was shown stays.
    expect(view.last.current).toEqual({ at: '/todos', n: 1 })

    await api.set('/todos', { at: '/todos', n: 7 })
    await vi.waitFor(() => expect(view.last.current?.n).toBe(7))
    expect(view.last.error).toBeUndefined()
    expect(gets()).toBe(1)
    view.unmount()
  })
})

describe('a write by hand for one visitor while the query goes over to another', () => {
  it('does not stay with the next visitor', async () => {
    const { api, hold } = setup()
    let user = 'ada'
    let asking: Promise<void> | undefined
    const scope = async (_: Request) => {
      await asking
      return user
    }
    const view = plain().mount<Row>(api, () => '/me', { scope })
    await idle(view)
    let found = () => {}
    asking = new Promise((resolve) => {
      found = resolve
    })
    const open = hold()
    user = 'bob'
    await api.invalidate('/me')
    // The query does not know yet whose the next answer is, and has it when the value has been read.
    let ready = () => {}
    const slow = new Promise<void>((resolve) => {
      ready = resolve
    })
    const read = vi.fn(api.read)
    Object.defineProperty(api, 'read', {
      value: async (...given: Parameters<typeof api.read>) => {
        const value = await read(...given)
        await slow
        return value
      },
    })
    const written = api.set('/me', { at: 'ada', n: 100 }, { cache: { scope: 'ada' } })
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce())
    found()
    await vi.waitFor(() => expect(view.last.current).toBeUndefined())
    const from = view.seen.length
    ready()
    await written
    open()
    await idle(view)
    expect(view.last.current?.at).toBe('/me')
    expect(view.seen.slice(from).some((read) => read.current?.at === 'ada')).toBe(false)
    view.unmount()
  })
})

describe('a rollback that a drop overtakes', () => {
  it('takes back what it wrote, and shows none of it', async () => {
    const inner = memoryStore()
    let onSet: (() => void) | undefined
    const store: Store = {
      get: (key) => inner.get(key),
      async set(key, value, ttl, tags) {
        await inner.set(key, value, ttl, tags)
        // The value is in the store, and the write has not ended.
        const then = onSet
        onSet = undefined
        then?.()
      },
      delete: (key) => inner.delete(key),
      claim: (key, ttl, tags) => inner.claim(key, ttl, tags),
      deleteTags: (tags) => inner.deleteTags(tags),
    }
    const { api, server } = setup({ cache: { shared: false, store } })
    const view = plain().mount<Row>(api, () => '/me')
    await idle(view)

    let fail = () => {}
    const written = view.query.change(
      { at: '/me', n: 100 },
      () => new Promise<never>((_, reject) => (fail = () => reject(new Error('refused')))),
    )
    await vi.waitFor(() => expect(view.last.current?.n).toBe(100))
    const from = view.seen.length
    server.fail = true
    let dropped: Promise<unknown> | undefined
    onSet = () => {
      dropped = api.invalidate()
    }
    fail()
    await expect(written).rejects.toThrow('refused')
    expect(dropped).toBeDefined()
    await dropped
    await idle(view)

    expect(view.seen.slice(from).some((read) => read.current?.n === 1)).toBe(false)
    expect(view.last.current).toBeUndefined()
    expect(await api.peek('/me')).toBeUndefined()
    expect(api.known('/me')).toBeUndefined()
    view.unmount()
  })
})
