/** An answer of a model is kept by the body of its `POST`, when the call says so. */
import assert from 'node:assert/strict'
import { createClient } from 'getby.js'
import { type Completion, fakeModel } from '../model/model.ts'

const model = fakeModel()
// A call to a model changes nothing on its server: it must not drop what is kept.
const api = createClient({ baseURL: 'https://model.test', fetch: model.request, invalidates: false })

// `service`: the answer depends on nothing but the body. When a header says who asks, use their id.
const kept = { staleTime: 3_600_000, scope: 'service' }
const ask = (question: string, cache: object = kept) =>
  api.post<Completion>(
    '/v1/chat/completions',
    { model: 'fake', messages: [{ role: 'user', content: question }] },
    { cache },
  )

// Two equal calls at once make one request.
const [first, second] = await Promise.all([ask('What is a cache?'), ask('What is a cache?')])
assert.equal(first.choices[0]?.message.content, 'You said: What is a cache?')
assert.deepEqual(second, first)
assert.equal(model.calls.length, 1)

// Later it is kept, and another question is another key.
assert.deepEqual(await ask('What is a cache?'), first)
await ask('What is a key?')
assert.equal(model.calls.length, 2)

// "Try again" asks the model and keeps the new answer.
const again = await ask('What is a cache?', { ...kept, mode: 'reload' })
assert.notEqual(again.id, first.id)
assert.equal((await ask('What is a cache?')).id, again.id)
assert.equal(model.calls.length, 3)

// Embeddings are the same: a text has one vector.
const embed = (input: string[]) =>
  api.post<{ data: { embedding: number[] }[] }>('/v1/embeddings', { model: 'fake', input }, { cache: kept })
await embed(['one two'])
await embed(['one two'])
assert.equal(model.calls.length, 4)
console.log('cache-answer: ok')
