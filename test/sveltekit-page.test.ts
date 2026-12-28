/** `pageClient` and `useClient`, which want the context of a component that is being set up. */
// @ts-expect-error Svelte has no types for what its compiler imports.
import { pop, push } from 'svelte/internal/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Client, createClient } from '../src/index.js'
import { pageClient, useClient } from '../src/sveltekit.js'

const page = new URL('https://site.test/todos')

/** Runs `setup` as the script of a component: what a compiled one does around it. */
function component<T>(setup: () => T): T {
  push({}, true)
  try {
    return setup()
  } finally {
    pop()
  }
}

const client = (asked: string[] = []) =>
  createClient({
    baseURL: '/api',
    fetch: async (request) => {
      asked.push(request.url)
      return Response.json('answer')
    },
    cache: { shared: false, staleTime: 60_000 },
  })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('pageClient', () => {
  it('on a server is a client of this render alone, against the origin of the page', async () => {
    const asked: string[] = []
    const api = client(asked)
    const one = component(() => pageClient(api, page))
    const other = component(() => pageClient(api, page))
    expect(one).not.toBe(api)
    expect(other).not.toBe(one)

    await one('/todos')
    expect(asked).toEqual(['https://site.test/api/todos'])
    expect(one.known('/todos')?.data).toBe('answer')
    expect(other.known('/todos')).toBeUndefined()
    expect(api.known('/todos')).toBeUndefined()
  })

  it('in a browser is the client that was given', () => {
    vi.stubGlobal('window', {})
    vi.stubGlobal('document', {})
    const api = client()
    expect(component(() => pageClient(api, page))).toBe(api)
  })
})

describe('useClient', () => {
  it('gives a component below the client of the page', () => {
    let below: Client | undefined
    const given = component(() => {
      const own = pageClient(client(), page)
      component(() => {
        below = useClient()
      })
      return own
    })
    expect(below).toBe(given)
  })

  it('says what is missing when no layout called `pageClient`', () => {
    expect(() => component(() => useClient())).toThrow(
      /call `pageClient\(api, page\.url\)` in the root layout/,
    )
  })
})
