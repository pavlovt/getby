/** Lines of `src/fetch.ts` and `src/memory.ts` that the coverage of step 37 found no test to run. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createClient } from '../src/index.js'
import type { Fetch } from '../src/network.js'

const client = (fetch: Fetch) => createClient({ baseURL: 'http://test', fetch, cache: { shared: false } })

afterEach(() => {
  vi.restoreAllMocks()
})

describe('a hook that fails while it is told of a failure', () => {
  it('leaves the failure of the call as it is, and the next hook hears of it', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const next = vi.fn()
    const api = createClient({
      baseURL: 'http://test',
      fetch: async () => {
        throw new TypeError('offline')
      },
      onError: [
        () => {
          throw new Error('the hook')
        },
        next,
      ],
    })
    await expect(api('/a')).rejects.toThrow('network error')
    expect(next).toHaveBeenCalledTimes(1)
    expect(logged).toHaveBeenCalledWith(expect.objectContaining({ message: 'the hook' }))
  })

  it('does not take the kept answer of `staleIfError` when `mapError` throws', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    let offline = false
    const api = client(async () => {
      if (offline) throw new TypeError('offline')
      return Response.json('kept')
    })
    const options = {
      cache: { staleTime: 0, staleIfError: true },
      mapError: () => {
        throw new Error('the map')
      },
    }
    // Of `api.fetch`: the parsed client has a `mapError` of its own.
    await api.fetch('/a', options)
    offline = true
    const answer = await api.fetch('/a', options)
    await expect(answer.json()).resolves.toBe('kept')
    expect(logged).toHaveBeenCalledWith(expect.objectContaining({ message: 'the map' }))
  })
})

describe('a `reload` that waits for the request before it', () => {
  it('hears an abort while it waits', async () => {
    let answer: (response: Response) => void = () => {}
    const fetch = vi.fn<Fetch>(() => new Promise<Response>((resolve) => (answer = resolve)))
    const api = client(fetch)
    const first = api('/a', { cache: true })
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    const abort = new AbortController()
    const second = api('/a', { cache: 'reload', signal: abort.signal })
    const refused = expect(second).rejects.toThrow('left')
    await new Promise((resolve) => setTimeout(resolve, 5))
    abort.abort(new Error('left'))
    await refused
    answer(Response.json('first'))
    await expect(first).resolves.toBe('first')
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

describe('an answer of `hydrate()` that no call of this client made', () => {
  const api = () => client(async () => Response.json('asked'))

  it('is not replaced by an older one of the server', () => {
    const browser = api()
    const at = Date.now()
    const answer = (data: string, at: number) => ({
      v: 1 as const,
      answers: [{ name: 'n', url: '/a', data, at }],
    })
    browser.hydrate(answer('new', at))
    browser.hydrate(answer('old', at - 1000))
    expect(browser.dehydrate().answers).toMatchObject([{ data: 'new' }])
  })

  it('goes when its URL of another origin is written, and one with no URL to read stays', async () => {
    const server = api()
    await server('https://other.example/feed', { cache: true })
    const data = server.dehydrate()
    // Under a name that the write does not use: it is found by its path.
    data.answers[0]!.name = 'theirs'
    data.answers.push({ name: 'n', url: 'not a url', data: 1, at: Date.now() })
    const browser = api()
    browser.hydrate(data)
    expect(await browser.set('https://other.example/feed', 'written')).toBe(true)
    const left = browser.dehydrate().answers.map((one) => one.name)
    expect(left).not.toContain('theirs')
    expect(left).toContain('n')
  })
})
