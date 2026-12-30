/**
 * Hino's typed client with torioki under it: the calls stay typed by the controllers, and get the
 * cache, the shared requests, the time limit and the retries of torioki. A query takes a typed call
 * as its source.
 */
import assert from 'node:assert/strict'
import { buildApp, SessionController, TodoController } from 'example-api'
import { createClient as createTypedClient } from 'hinojs/client'
import { createClientManifest } from 'hinojs/client/manifest'
import { createClient } from 'getby.js'
import { createQuery } from 'getby.js/reactive'

const app = await buildApp()
const controllers = { session: SessionController, todos: TodoController }
let cookie = ''
let asked = 0

// The app answers in this process. A browser would send the cookie by itself.
const api = createClient({
  baseURL: 'http://app',
  fetch: async (request) => {
    asked++
    const headers = new Headers(request.headers)
    if (cookie) headers.set('cookie', cookie)
    const response = await app.fetch(new Request(request, { headers }))
    cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie
    return response
  },
  cache: { shared: false, staleTime: 60_000 },
})
const typed = createTypedClient<typeof controllers>(createClientManifest(app, controllers), {
  baseUrl: 'http://app',
  fetch: api.fetch,
})

await typed.session.signIn({ body: { name: 'ada' } })
const list = await typed.todos.list({ query: { status: 'all' } })
assert.equal(list[0]?.title, 'Read the guide')

// The second time it comes from the cache.
const before = asked
await typed.todos.list({ query: { status: 'all' } })
assert.equal(asked, before)

// A write of the typed client drops what it made old.
await typed.todos.add({ body: { title: 'Typed' } })
assert.equal((await typed.todos.list({ query: { status: 'all' } })).length, 3)
// `request()` gives the call without sending it: a query sends it, and is typed by the controller.
// Outside a framework nothing follows the query, so `load()` asks.
const query = createQuery(() => () => {})
const open = query(api, () => typed.todos.list.request({ query: { status: 'open' } }))
const titles = (await open.load())?.map((todo) => todo.title)
assert.deepEqual(titles, ['Try the cache', 'Typed'])
console.log('typed client: ok')
