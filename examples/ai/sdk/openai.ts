/** OpenAI's SDK with torioki under it: its `fetch` is a wrapper of one line. */
import assert from 'node:assert/strict'
import { createClient } from 'getby.js'
import OpenAI from 'openai'
import { fakeModel } from '../model/model.ts'

const model = fakeModel()
const api = createClient({
  fetch: model.request,
  invalidates: false,
  retry: { attempts: 3, methods: ['POST'], statuses: [429, 500, 502, 503, 504] },
})
const openai = new OpenAI({
  apiKey: 'test',
  baseURL: 'https://model.test/v1',
  // One side retries, not both: torioki does.
  maxRetries: 0,
  // Only what depends on the body alone is kept: under an SDK every call of it goes through here.
  fetch: (input, init) => {
    const keep = /\/(completions|embeddings)$/.test(String(input))
    return api.fetch(input, { ...init, cache: keep ? { staleTime: 3_600_000, scope: 'service' } : false })
  },
})

const ask = (content: string) =>
  openai.chat.completions.create({ model: 'fake', messages: [{ role: 'user', content }] })

const answer = await ask('Hello there')
assert.equal(answer.choices[0]?.message.content, 'You said: Hello there')
assert.deepEqual(await ask('Hello there'), answer)
assert.equal(model.calls.length, 1)

const embeddings = await openai.embeddings.create({ model: 'fake', input: 'one two' })
assert.deepEqual(embeddings.data[0]?.embedding, [7, 2, 1])

// A stream passes through untouched, and is never kept.
for (const _ of [1, 2]) {
  const stream = await openai.chat.completions.create({
    model: 'fake',
    messages: [{ role: 'user', content: 'Tell me' }],
    stream: true,
  })
  let text = ''
  for await (const chunk of stream) text += chunk.choices[0]?.delta.content ?? ''
  assert.equal(text, 'You said: Tell me')
}
assert.equal(model.calls.length, 4)

// A stream that the reader leaves is closed at the model, through the SDK and through torioki.
const long = await openai.chat.completions.create({
  model: 'fake',
  messages: [{ role: 'user', content: 'A long story [slow]' }],
  stream: true,
})
for await (const _ of long) break
assert.equal(model.calls.at(-1)!.left, true)

// Busy twice: tried again by torioki alone, so three requests and not nine.
await ask('Busy [429 x2]')
assert.equal(model.calls.length, 8)
console.log('sdk openai: ok')
