/**
 * A client that knows its API: `createClient<paths>()`, with the `paths` of `schema.d.ts`. No other
 * library is between the call and torioki. The URLs come from `api-paths.ts`, which `torioki paths`
 * writes from the same document: one object, a level for each segment, to keep in a configuration.
 *
 * Both files are made by `pnpm generate`: see `generate.ts`.
 */
import assert from 'node:assert/strict'
import { buildApp } from 'example-api'
import { createClient } from 'getby.js'
import { apiPaths } from './api-paths.ts'
import type { paths } from './schema.d.ts'

const config = { apis: apiPaths }

const app = await buildApp()
let cookie = ''
let asked = 0

// The app answers in this process. A browser would send the cookie by itself.
const api = createClient<paths>({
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

// The body has the type of the document, and comes first.
await api.post(config.apis.signIn, { name: 'ada' })

// What a call gives has the type of the document: a list of todos, with no type named here.
const list = await api.get(config.apis.todos.$, { query: { status: 'all' } })
assert.equal(list[0]?.title, 'Read the guide')

// `params` fills `{id}`. The path is `/api/todos/{id}`: the request goes to `/api/todos/2`.
const second = await api.get(config.apis.todos.$id, { params: { id: 2 } })
assert.equal(second.done, false)

// A write drops by the URL that was sent: the todo, and the lists above it.
let before = asked
const changed = await api.patch(config.apis.todos.$id, { done: true }, { params: { id: 2 } })
assert.equal(changed.done, true)
assert.equal((await api.get(config.apis.todos.$id, { params: { id: 2 } })).done, true)
assert.equal((await api.get(config.apis.todos.$, { query: { status: 'all' } }))[1]?.done, true)
assert.equal(asked, before + 3)

// The same answer under the path with `params` and the path written out, which is another API to
// the compiler: it has a scheme, so it is taken as it is and gives `unknown`.
before = asked
const again = await api.get('http://app/api/todos/2')
assert.equal((again as typeof second).done, true)
assert.equal(asked, before)

// A mistake does not compile: a path that is not there, a parameter of the wrong type, a body
// without what it needs. Nothing below is sent.
const never = async () => {
  // @ts-expect-error: there is no such path
  await api.get('/api/todo')
  // @ts-expect-error: `id` is a number
  await api.get(config.apis.todos.$id, { params: { id: 'two' } })
  // @ts-expect-error: `{id}` needs its value
  await api.get(config.apis.todos.$id)
  // @ts-expect-error: the status is `all` or `open`
  await api.get(config.apis.todos.$, { query: { status: 'closed' } })
  // @ts-expect-error: a todo needs a title
  await api.post(config.apis.todos.$, {})
  // @ts-expect-error: `/api/me` has no POST
  await api.post(config.apis.me)
}
void never

console.log('typed client: ok')
