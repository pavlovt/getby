import { describe, expect, it, vi } from 'vitest'
import { createClient } from '../src/index.js'
import type { Fetch } from '../src/network.js'
import { createHookQuery } from '../src/reactive.js'

/** The rules that step 36 of `PLAN.md` decided. */

const unwrap = async ({ response }: { response: Response }) => {
  if (!response.ok || !response.body) return
  const { data } = await response.json()
  return Response.json(data, { status: response.status, headers: response.headers })
}

describe('`set` takes what the caller sees', () => {
  it('gives the value as it was written, with a hook that unwraps', async () => {
    let sent = 0
    const fetch: Fetch = async () => Response.json({ data: { n: ++sent } })
    const api = createClient({
      baseURL: 'http://test',
      fetch,
      cache: { shared: false, staleTime: 60_000 },
      onResponse: unwrap,
    })
    expect(await api('/a')).toEqual({ n: 1 })
    expect(await api.set('/a', { n: 7 })).toBe(true)
    expect(api.known('/a')?.data).toEqual({ n: 7 })
    expect((await api.peek('/a'))?.data).toEqual({ n: 7 })
    expect(await api('/a')).toEqual({ n: 7 })
    // Another client of the same store has no memory of it: it reads the entry.
    expect(await api.create()('/a')).toEqual({ n: 7 })
    expect(await (await api.fetch('/a')).json()).toEqual({ n: 7 })
    expect(sent).toBe(1)
    // An answer of the server takes its place, and the hook runs on it as before.
    expect(await api('/a', { cache: 'reload' })).toEqual({ n: 2 })
    expect(await api('/a')).toEqual({ n: 2 })
    expect((await api.peek('/a'))?.data).toEqual({ n: 2 })
  })

  it('runs no `onResponse` hook on what was written by hand, and tells who listens the value', async () => {
    const seen: boolean[] = []
    const api = createClient({
      baseURL: 'http://test',
      fetch: async () => Response.json('server'),
      cache: { shared: false, staleTime: 60_000 },
      onResponse: ({ cached }) => void seen.push(cached),
    })
    const read: unknown[] = []
    const stop = api.subscribe((event) => {
      if (event.type === 'set') void api.read(event.entry).then((value) => read.push(value))
    })
    await api.set('/a', 'mine')
    expect(await api('/a')).toBe('mine')
    await vi.waitFor(() => expect(read).toEqual(['mine']))
    expect(seen).toEqual([])
    stop()
    await api('/b')
    await api('/b')
    expect(seen).toEqual([false, true])
  })
})

describe('`peek`, `set`, `keyOf` and `where` run `onRequest`', () => {
  const setup = (shared: boolean) => {
    const state = { language: 'de', runs: 0, sent: 0 }
    const api = createClient({
      baseURL: 'http://test',
      fetch: async (request) => {
        state.sent++
        return Response.json(`${request.headers.get('accept-language')} ${new URL(request.url).search}`)
      },
      cache: { shared, staleTime: 60_000, vary: ['accept-language'] },
      onRequest: ({ request }) => {
        state.runs++
        request.headers.set('accept-language', state.language)
        return new Request(`${request.url}?v=2`, request)
      },
    })
    return { api, state }
  }

  it('finds and writes where the call is kept, with a hook that changes the URL and a `vary` header', async () => {
    const { api, state } = setup(false)
    expect(await api('/a')).toBe('de ?v=2')
    expect((await api.peek('/a'))?.data).toBe('de ?v=2')
    const german = await api.keyOf('/a')
    expect(german?.url).toBe('http://test/a?v=2')
    expect((await api.where('/a')).key).toBe(german?.key)
    expect(await api.set('/a', 'geschrieben')).toBe(true)
    expect(await api.create()('/a')).toBe('geschrieben')

    state.language = 'en'
    expect((await api.keyOf('/a'))?.key).not.toBe(german?.key)
    expect(await api.peek('/a')).toBeUndefined()
    expect(await api.create()('/a')).toBe('en ?v=2')
    expect(state.sent).toBe(2)
  })

  it('has no place on a shared client for a call that a hook signs', async () => {
    const api = createClient({
      baseURL: 'http://test',
      fetch: async () => Response.json('private'),
      onRequest: ({ request }) => request.headers.set('authorization', 'Bearer of-the-visitor'),
    })
    expect(await api.set('/me', 'private')).toBe(false)
    expect(await api.keyOf('/me')).toBeUndefined()
    expect((await api.where('/me')).key).toBeUndefined()
    expect(await api.peek('/me')).toBeUndefined()
  })
})

describe('a hook whose source never stays', () => {
  it('stops with an error, shows it for every source, and asks when the source has stayed', async () => {
    let sent = 0
    const api = createClient({
      baseURL: 'http://test',
      cache: { shared: false },
      fetch: async (request) => {
        sent++
        return Response.json(new URL(request.url).search)
      },
    })
    const made = createHookQuery<string>(api, '/a?t=0')
    const stop = made.subscribe(() => {})
    for (let i = 1; i <= 150; i++) made.go(`/a?t=${i}`)
    expect(String(made.snapshot('/a?t=150').error)).toContain('100 times in a row')
    expect(made.snapshot('/a?t=151')).toMatchObject({ loading: false, current: undefined })
    expect(made.snapshot('/a?t=151').error).toBeInstanceOf(TypeError)
    await new Promise((resolve) => setTimeout(resolve, 50))
    const before = sent
    expect(before).toBeLessThanOrEqual(100)
    // The source stays: a second later it is asked for.
    await vi.waitFor(() => expect(made.snapshot('/a?t=150').current).toBe('?t=150'), { timeout: 3000 })
    expect(made.snapshot('/a?t=150').error).toBeUndefined()
    expect(sent).toBe(before + 1)
    stop()
  })
})
