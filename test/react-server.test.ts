import { createElement as h } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { createClient, type Dehydrated } from '../src/index.js'
import { GetbyProvider, Hydrate, type Query, useClient, useQuery } from '../src/react.js'

// The tests run in Node, which is a server: a client is one that serves every visitor, unless it says
// otherwise. Here a page is rendered as a server renders it, to a string.
describe('the client of a render', () => {
  /** A site whose API says who asks. */
  function site(options: Parameters<typeof createClient>[0] = {}) {
    const asked: Request[] = []
    const fetch = async (request: Request) => {
      asked.push(request)
      return Response.json({ who: request.headers.get('x-who'), at: new URL(request.url).pathname })
    }
    // As a module of an app exports it. The tests run in Node, where it serves every visitor.
    const api = createClient({ fetch, ...options })
    /** What a server does for one visitor before it renders: a client of the request, and its answers. */
    const visit = async (who: string, base = 'http://internal:3000'): Promise<Dehydrated> => {
      const own = createClient({ fetch, baseURL: base, headers: { 'x-who': who }, cache: { shared: false } })
      await own('/api/me')
      return own.dehydrate()
    }
    return { api, asked, visit }
  }

  type Me = { who: string; at: string }
  const text = (query: Query<Me>) =>
    query.current ? `is ${query.current.who}` : query.loading ? 'loads' : 'nobody'

  it('refuses a function as `baseURL` (G-3)', () => {
    const api = createClient({ baseURL: '/api' })
    expect(() => renderToString(h(GetbyProvider, { client: api, baseURL: (() => '/x') as never }))).toThrow(
      'getby: `baseURL` is a text or a `URL`, not a function',
    )
  })

  it('on a server is one for each render, with what `<Hydrate>` gives it and nothing else', async () => {
    const { api, asked, visit } = site()
    const clients = new Set<unknown>()
    function Page() {
      const own = useClient()
      clients.add(own)
      expect(useClient(api)).toBe(own)
      const mine = useQuery<Me>(api, '/api/me')
      const theirs = useQuery<Me>(own, { url: '/api/me' })
      return h('p', null, text(mine), ' and ', text(theirs))
    }
    const page = (data?: Dehydrated) =>
      renderToString(h(GetbyProvider, { client: api }, h(Hydrate, { data }, h(Page))))

    expect(page(await visit('ann'))).toContain('is ann<!-- --> and <!-- -->is ann')
    expect(page(await visit('bob'))).toContain('is bob<!-- --> and <!-- -->is bob')
    // Nothing of a visitor is left for a render that was given nothing, and nothing is loaded.
    expect(page()).toContain('nobody<!-- --> and <!-- -->nobody')
    expect(clients.size).toBe(3)
    expect(clients.has(api)).toBe(false)
    expect(asked).toHaveLength(2)
  })

  it('on a server shows nothing with a client that a module exports and no provider', async () => {
    const { api, visit } = site({ baseURL: 'http://internal:3000' })
    await api('/api/me', { headers: { 'x-who': 'ann' } })
    const Page = () => h('p', null, text(useQuery<Me>(api, '/api/me')))
    expect(renderToString(h(Page))).toContain('nobody')

    const data = await visit('ann')
    expect(() => renderToString(h(Hydrate, { data, client: api }, h(Page)))).toThrow(/GetbyProvider/)
    expect(() => renderToString(h(Hydrate, { data }, h(Page)))).toThrow(/GetbyProvider/)
    expect(() => renderToString(h(() => h('p', null, String(useClient()))))).toThrow(/GetbyProvider/)
  })

  it('gives each client a provider was given its own, and leaves any other as it is', async () => {
    const { api, visit } = site()
    const second = createClient({ baseURL: 'http://internal:3000' })
    const other = createClient({ baseURL: 'http://other.test' })
    const data = await visit('ann')
    let seen: unknown[] = []
    function Page() {
      seen = [useClient(), useClient(api), useClient(second), useClient(other)]
      return h('p', null, text(useQuery<Me>(api, '/api/me')), ' and ', text(useQuery<Me>(second, '/api/me')))
    }
    const html = renderToString(
      h(
        GetbyProvider,
        { client: api },
        h(GetbyProvider, { client: second }, h(Hydrate, { data, client: second }, h(Page))),
      ),
    )
    // The answers went to the client they were given for.
    expect(html).toContain('nobody<!-- --> and <!-- -->is ann')
    expect(seen[0]).toBe(seen[2])
    expect(seen[1]).not.toBe(api)
    expect(seen[2]).not.toBe(second)
    expect(seen[1]).not.toBe(seen[2])
    expect(seen[3]).toBe(other)
  })

  it("is another one for a client that says it is one visitor's: a module may have made it", async () => {
    const { visit } = site()
    const own = createClient({ baseURL: 'http://internal:3000', cache: { shared: false } })
    own.hydrate(await visit('ann'))
    const Page = () => h('p', null, text(useQuery<Me>(own, '/api/me')))
    expect(renderToString(h(Page))).toContain('is ann')
    expect(renderToString(h(GetbyProvider, { client: own }, h(Page)))).toContain('nobody')
  })
})
