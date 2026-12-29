import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { type ClientOptions, createClient, type Dehydrated } from '../src/index.js'
import { type CreateSubscriber, createQuery } from '../src/reactive.js'
import { createTorioki, query } from '../src/vue.js'

/** What the review of the handed-over failure found. */

afterEach(() => {
  vi.restoreAllMocks()
})

/** The status that a page of Vue gets, for an API that answers `/one` with `status`. */
async function pageStatus(status: number, options: ClientOptions) {
  const api = createClient({
    baseURL: '/api',
    fetch: async () => new Response(null, { status }),
    ...options,
  })
  const app = createSSRApp({
    setup() {
      const one = query(api, () => '/one')
      return () => h('p', one.error ? 'failed' : 'none')
    },
  })
  const torioki = createTorioki({ client: api, server: { baseURL: 'http://site.test' } })
  app.use(torioki)
  await renderToString(app)
  return torioki.status
}

describe('the status of a page', () => {
  it('is that of its own visitor when `mapError` gives every failure the same object', async () => {
    const same = new Error('failed')
    const options = { mapError: () => same }
    const pages = await Promise.all([
      pageStatus(404, options),
      pageStatus(500, options),
      pageStatus(410, options),
    ])
    expect(pages).toEqual([404, 503, 410])
  })

  it('is known when `mapError` gives something that is no object', async () => {
    expect(await pageStatus(404, { mapError: () => 'gone' })).toBe(404)
    expect(await pageStatus(500, { mapError: () => undefined })).toBe(503)
  })
})

/** A client as a browser has it, and what a server hands it for `/todos/9`. */
function handed(status: number | undefined) {
  let asked = 0
  const client = (refuse?: number) =>
    createClient({
      baseURL: 'http://test',
      cache: { shared: false },
      fetch: async () => {
        asked++
        return refuse ? new Response(null, { status: refuse }) : Response.json({ n: asked })
      },
    })
  const server = client(status)
  return {
    carried: async () => {
      await server('/todos/9').catch(() => {})
      asked = 0
      return JSON.parse(JSON.stringify(server.dehydrate())) as Dehydrated
    },
    api: client(),
    asked: () => asked,
  }
}

describe('what a server handed over is fresh for a moment', () => {
  /** A query that is followed from when `follow()` is called. */
  function later() {
    let begin: (() => void) | undefined
    let on = false
    const createSubscriber: CreateSubscriber = (start) => {
      let started = false
      begin = () => {
        if (!started) start(() => {})
        started = true
      }
      return () => {
        if (on) begin?.()
      }
    }
    return {
      query: createQuery(createSubscriber),
      follow() {
        on = true
      },
    }
  }

  for (const status of [404, undefined]) {
    it(`and not ten minutes later, when it was read unfollowed first: ${status ?? 'an answer'}`, async () => {
      const { carried, api, asked } = handed(status)
      api.hydrate(await carried())
      const made = later()
      const todo = made.query<{ n: number }>(api, () => '/todos/9')
      // Read where nothing follows, as in an event handler.
      if (status) expect(todo.error).toMatchObject({ status })
      else expect(todo.current).toEqual({ n: 1 })
      const now = Date.now()
      vi.spyOn(Date, 'now').mockImplementation(() => now + 600_000)
      made.follow()
      void todo.current
      await vi.waitFor(() => expect(asked()).toBe(1))
    })
  }
})

describe('what `hydrate()` takes', () => {
  it('reads a status only from `failures`, not from an answer', async () => {
    const { api } = handed(undefined)
    const name = JSON.stringify(['GET', '/todos/9', {}])
    api.hydrate({
      v: 1,
      answers: [{ name, url: '/todos/9', data: { n: 7 }, status: 500 } as never],
    })
    expect(api.known('/todos/9')?.data).toEqual({ n: 7 })
  })
})

describe('a failure that says `no-store`', () => {
  it('is not handed over, also when an `onResponse` hook gives another `Response`', async () => {
    const api = createClient({
      baseURL: 'http://test',
      cache: { shared: false },
      fetch: async () => new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } }),
      onResponse: ({ response }) => new Response(null, { status: response.status }),
    })
    await api('/todos/9').catch(() => {})
    expect(api.dehydrate()).toEqual({ v: 1, answers: [] })
  })
})
