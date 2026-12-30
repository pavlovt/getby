/** A request that fails in a way that may pass is sent again. There are no retries by default. */
import assert from 'node:assert/strict'
import { createClient } from 'getby.js'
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
// The server says how long to wait.
const limited = fakeServer(() =>
  limited.asked.length < 2
    ? new Response('', { status: 429, headers: { 'retry-after-ms': '5' } })
    : Response.json('ok'),
)
const patient = createClient({ baseURL, fetch: limited.fetch, retry: 1 })
assert.equal(await patient('/jobs'), 'ok')

// A POST too, when the server takes an `Idempotency-Key`: the same key for both attempts.
const keys: (string | null)[] = []
const payments = fakeServer((request) => {
  keys.push(request.headers.get('idempotency-key'))
  return keys.length < 2 ? new Response('', { status: 503 }) : Response.json('paid')
})
const paying = createClient({
  baseURL,
  fetch: payments.fetch,
  retry: { attempts: 1, delay: 5, idempotencyKey: true },
})
assert.equal(await paying.post('/payments', { amount: 10 }), 'paid')
assert.ok(keys[0])
assert.equal(keys[0], keys[1])
console.log('retries: ok')
