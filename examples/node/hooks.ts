/** Hooks run at each call: add a header, unwrap a body, hear of failures. */
import assert from 'node:assert/strict'
import { createClient } from 'getby.js'
import { baseURL, fakeServer } from './server.ts'

const server = fakeServer((request) => Response.json({ data: request.headers.get('x-request-id') ?? 'none' }))
const failures: string[] = []
const api = createClient({
  baseURL,
  fetch: server.fetch,
  onRequest: ({ request }) => {
    request.headers.set('x-request-id', 'r-1')
  },
  onResponse: async ({ response }) => {
    if (!response.ok) return
    const { data } = (await response.json()) as { data: unknown }
    return Response.json(data)
  },
  onError: ({ request }) => {
    failures.push(request.url)
  },
})

assert.equal(await api('/whoami'), 'r-1')
assert.deepEqual(failures, [])
console.log('hooks: ok')
