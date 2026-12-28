/** A request that fails in a way that may pass is sent again. There are no retries by default. */
import assert from 'node:assert/strict'
import { createClient } from 'torioki'
import { baseURL, fakeServer } from './server.ts'

let failing = 2
const server = fakeServer(() => (failing-- > 0 ? new Response('busy', { status: 503 }) : Response.json('ok')))
const api = createClient({ baseURL, fetch: server.fetch, retry: { attempts: 3, delay: 10 } })

assert.equal(await api('/jobs'), 'ok')
assert.equal(server.asked.length, 3)

// A POST is not sent twice.
failing = 1
await assert.rejects(api.post('/jobs', { id: 1 }))
assert.equal(server.asked.length, 4)
console.log('retries: ok')
