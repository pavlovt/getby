import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { createClient } from '../src/index.js'
import { Hydrate, ToriokiProvider, useQuery } from '../src/react.js'
import { eventClient } from '../src/sveltekit.js'

/** A server that refuses the token `old`, and takes the next one. */
function guarded(slow: () => Promise<void>) {
  let token = 'old'
  let renewals = 0
  const api = createClient({
    baseURL: 'http://test',
    cache: { shared: false },
    onRequest: ({ request }) => request.headers.set('x-token', token),
    onUnauthorized: async () => {
      await slow()
      renewals++
      token = 'new'
    },
    fetch: async (request) => {
      const refused = request.headers.get('x-token') === 'old'
      // The answer of the old token comes late, after the sign-in.
      if (refused && request.headers.has('x-late')) await new Promise((resolve) => setTimeout(resolve, 30))
      return refused ? new Response(null, { status: 401 }) : Response.json({ ok: true })
    },
  })
  return { api, renewals: () => renewals }
}

describe('found in the read of step 21', () => {
  it('does not let a retry after a sign-in wait for a request sent before it', async () => {
    const { api, renewals } = guarded(() => new Promise((resolve) => setTimeout(resolve, 10)))
    const first = api('/first', { cache: true })
    // While the sign-in runs, another call of `/second` goes out with the old token.
    await new Promise((resolve) => setTimeout(resolve, 5))
    const late = api('/first', { cache: true, headers: { 'x-late': '1' } })
    expect(await first).toEqual({ ok: true })
    expect(await late).toEqual({ ok: true })
    expect(renewals()).toBe(1)
  })

  it('takes a `baseURL` such as `/api` as a path of the origin that a server is given', async () => {
    const asked: string[] = []
    const fetch = async (input: string | URL | Request) => {
      asked.push(new Request(input).url)
      return Response.json([])
    }
    const inLoad = eventClient(
      { fetch: fetch as never, url: new URL('http://site.test/x') },
      { baseURL: '/api' },
    )
    await inLoad('/todos')
    expect(asked).toEqual(['http://site.test/api/todos'])

    const api = createClient({ baseURL: '/api', fetch: fetch as never })
    const Page = () => createElement('p', null, String(useQuery(api, '/todos', { initial: 'none' }).current))
    const html = renderToString(
      createElement(ToriokiProvider, { client: api, baseURL: 'http://site.test' }, createElement(Page)),
    )
    expect(html).toBe('<p>none</p>')
  })

  it('keeps the client of a render in a provider inside another', async () => {
    const api = createClient({ baseURL: 'http://test', cache: { shared: false } })
    const server = createClient({
      baseURL: 'http://test',
      cache: { shared: false },
      fetch: async () => Response.json('handed'),
    })
    await server('/a', { cache: true })
    const answers = server.dehydrate()
    const Page = () => createElement('p', null, String(useQuery<string>(api, '/a').current))
    const inner = createElement(ToriokiProvider, { client: api }, createElement(Page))
    const html = renderToString(
      createElement(ToriokiProvider, { client: api }, createElement(Hydrate, { data: answers }, inner)),
    )
    expect(html).toBe('<p>handed</p>')
  })
})
