/** A model that is busy says how long to wait, and the client waits that long. */
import assert from 'node:assert/strict'
import { createClient } from 'getby.js'
import { type Completion, fakeModel } from '../model/model.ts'

const model = fakeModel()
const api = createClient({
  baseURL: 'https://model.test',
  fetch: model.request,
  invalidates: false,
  // Not in the defaults: a model call is a `POST`, and `529` is Anthropic's "overloaded". A call
  // that is sent twice is paid twice and changes nothing else.
  retry: { attempts: 3, methods: ['POST'], statuses: [429, 500, 502, 503, 504, 529] },
})
const ask = (question: string, options = {}) =>
  api.post<Completion>(
    '/v1/chat/completions',
    { model: 'fake', messages: [{ role: 'user', content: question }] },
    options,
  )

const started = Date.now()
const answer = await ask('Hello [429 x2]')
assert.equal(answer.choices[0]?.message.content, 'You said: Hello')
assert.equal(model.calls.length, 3)
// It waited as `retry-after-ms` said, 30 ms twice, not the one and two seconds of its own.
assert.ok(Date.now() - started >= 55 && Date.now() - started < 900)

await ask('Hello [529]')
assert.equal(model.calls.length, 5)

// For a provider that knows `Idempotency-Key`: one key for all the attempts of a call.
await ask('Pay once [529]', { retry: { attempts: 1, statuses: [529], idempotencyKey: true } })
const [one, two] = model.calls.slice(-2)
assert.ok(one!.headers['idempotency-key'])
assert.equal(one!.headers['idempotency-key'], two!.headers['idempotency-key'])
console.log('rate-limit: ok')
