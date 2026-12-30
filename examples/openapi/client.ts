/**
 * A client made from an OpenAPI document, with torioki under it. openapi-fetch takes a `fetch`:
 * given `api.fetch`, its typed calls get the cache, the shared requests, the time limit and the
 * retries of torioki, and a write drops what it made old.
 *
 * `openapi.json` describes the example API, and `schema.d.ts` is made from it: see `generate.ts`.
 */
import assert from 'node:assert/strict'
import { buildApp } from 'example-api'
import createTypedClient from 'openapi-fetch'
import { createClient } from 'getby.js'
import type { paths } from './schema.d.ts'

const app = await buildApp()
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
const typed = createTypedClient<paths>({ baseUrl: 'http://app', fetch: api.fetch })

await typed.POST('/api/sign-in', { body: { name: 'ada' } })
const all = { params: { query: { status: 'all' } } } as const
const { data: list } = await typed.GET('/api/todos', all)
assert.equal(list?.[0]?.title, 'Read the guide')

// The second time it comes from the cache.
let before = asked
await typed.GET('/api/todos', all)
assert.equal(asked, before)

// `fetch`'s own `cache` of a call reaches torioki: this one asks again.
await typed.GET('/api/todos', { ...all, cache: 'reload' })
assert.equal(asked, before + 1)

// Calls that run together share one request.
before = asked
const [me] = await Promise.all([typed.GET('/api/me'), typed.GET('/api/me'), typed.GET('/api/me')])
assert.equal(me.data?.name, 'ada')
assert.equal(asked, before + 1)

// openapi-fetch fills in `{id}` before torioki sees the request, so a write drops by the URL that
// was sent: the todo, and the lists above it.
const second = { params: { path: { id: 2 } } }
assert.equal((await typed.GET('/api/todos/{id}', second)).data?.done, false)
await typed.PATCH('/api/todos/{id}', { ...second, body: { done: true } })
assert.equal((await typed.GET('/api/todos/{id}', second)).data?.done, true)
assert.equal((await typed.GET('/api/todos', all)).data?.[1]?.done, true)

// A bad status is not thrown here: openapi-fetch gives it as `error`, with the type of the document.
const missing = await typed.GET('/api/todos/{id}', { params: { path: { id: 99 } } })
assert.equal(missing.response.status, 404)
assert.equal(missing.error?.status, 404)
assert.equal(missing.data, undefined)

// torioki's own calls find the same answers, because the URL is the same. The document names the type.
type Todos = paths['/api/todos']['get']['responses'][200]['content']['application/json']
before = asked
const same = await api<Todos>('/api/todos', { query: { status: 'all' } })
assert.equal(asked, before)
assert.equal(same.length, 2)

// And a write of one drops what the other kept.
await api.post('/api/todos', { title: 'By hand' })
assert.equal((await typed.GET('/api/todos', all)).data?.length, 3)
console.log('openapi client: ok')
