/** What the ports of three apps to getby found: each test was seen to fail before its fix. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type ClientEvent, type ClientOptions, createClient, memoryStore, type Store } from '../src/index.js'

/** Lets everything that is on its way, and waits for no time, end. */
const settle = () => new Promise((done) => setTimeout(done, 5))

function site(
  options: ClientOptions = {},
  answer?: (request: Request, n: number) => Response | Promise<Response>,
) {
  const asked: string[] = []
  const api = createClient({
    baseURL: 'http://test',
    cache: { staleTime: 60_000, shared: false },
    fetch: async (request: Request) => {
      asked.push(`${request.method} ${new URL(request.url).pathname}`)
      return answer ? answer(request, asked.length) : Response.json({ n: asked.length })
    },
    ...options,
  })
  return { api, asked }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('a drop right after an `api.set` that is not awaited (G-2)', () => {
  /** A store that takes its time to write. */
  const slow = (wait: () => Promise<unknown>): Store => {
    const store = memoryStore()
    return {
      ...store,
      set: async (...given) => {
        await wait()
        return store.set(...given)
      },
    }
  }

  it('drops what was written, after it was heard of', async () => {
    const { api, asked } = site({
      cache: { staleTime: 60_000, shared: false, store: slow(settle) },
    })
    const heard: ClientEvent['type'][] = []
    api.subscribe((event) => heard.push(event.type))
    const written = api.set('/a', 'mine')
    await api.invalidate('/a')
    expect(await written).toBe(true)
    expect(heard).toEqual(['set', 'invalidate'])
    expect(await api('/a')).toEqual({ n: 1 })
    expect(asked).toEqual(['GET /a'])
  })

  it('leaves what was written beside it, and what is written later', async () => {
    const { api, asked } = site()
    const before = api.set('/b', 'b')
    const dropped = api.invalidate('/a')
    const after = api.set('/a', 'a')
    await Promise.all([before, dropped, after])
    expect([await api('/a'), await api('/b'), asked]).toEqual(['a', 'b', []])
  })

  it('waits a second for it, and then the write is not kept', async () => {
    vi.useFakeTimers()
    let open = () => {}
    const { api } = site({
      cache: {
        staleTime: 60_000,
        shared: false,
        store: slow(
          () =>
            new Promise<void>((done) => {
              open = done
            }),
        ),
      },
    })
    const written = api.set('/a', 'of who signed out')
    let dropped = false
    const drop = api.invalidate().then(() => {
      dropped = true
    })
    await vi.advanceTimersByTimeAsync(900)
    expect(dropped).toBe(false)
    await vi.advanceTimersByTimeAsync(200)
    await drop
    open()
    expect(await written).toBe(false)
    expect(await api.peek('/a')).toBeUndefined()
  })
})
