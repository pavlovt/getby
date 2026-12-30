/** What is fresh is answered without a request, and calls that run together share one. */
import assert from 'node:assert/strict'
import { createClient } from 'getby.js'
import { baseURL, fakeServer } from './server.ts'

let version = 1
const server = fakeServer((request) => {
  const etag = `"v${version}"`
  if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304 })
  return Response.json({ version }, { headers: { etag } })
})
const api = createClient({ baseURL, fetch: server.fetch })

// Three calls at once, one request.
await Promise.all([api('/settings'), api('/settings'), api('/settings')])
assert.equal(server.asked.length, 1)

// Stale at once by default: asked again, and a `304` costs no body.
assert.equal((await api.raw('/settings')).cached, true)
assert.equal(server.asked.length, 2)

// Fresh for a minute: no request.
assert.deepEqual(await api('/settings', { cache: { staleTime: 60_000 } }), { version: 1 })
assert.equal(server.asked.length, 2)

// Read without a request.
assert.equal((await api.peek('/settings'))?.stale, true)

version = 2
assert.deepEqual(await api('/settings'), { version: 2 })
console.log('cache: ok')
