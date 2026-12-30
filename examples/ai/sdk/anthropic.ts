/** Anthropic's SDK with torioki under it. Its key is in `x-api-key`, so a shared cache needs a scope. */
import assert from 'node:assert/strict'
import Anthropic from '@anthropic-ai/sdk'
import { createClient } from 'getby.js'
import { fakeModel } from '../model/model.ts'

const model = fakeModel()
const api = createClient({
  fetch: model.request,
  invalidates: false,
  retry: { attempts: 3, methods: ['POST'], statuses: [429, 500, 502, 503, 504, 529] },
})
const anthropic = new Anthropic({
  apiKey: 'test',
  baseURL: 'https://model.test',
  maxRetries: 0,
  fetch: (input, init) => {
    const kept = { staleTime: 3_600_000, scope: 'service', vary: ['anthropic-version'] }
    // Only what depends on the body alone is kept: under an SDK every call of it goes through here.
    return api.fetch(input, { ...init, cache: /\/messages$/.test(String(input)) ? kept : false })
  },
})

const ask = (content: string) =>
  anthropic.messages.create({ model: 'fake', max_tokens: 100, messages: [{ role: 'user', content }] })

const answer = await ask('Hello there')
assert.equal(answer.content[0]?.type === 'text' && answer.content[0].text, 'You said: Hello there')
assert.deepEqual(await ask('Hello there'), answer)
assert.equal(model.calls.length, 1)

const stream = anthropic.messages.stream({
  model: 'fake',
  max_tokens: 100,
  messages: [{ role: 'user', content: 'Tell me' }],
})
assert.equal(await stream.finalText(), 'You said: Tell me')

await ask('Overloaded [529]')
assert.equal(model.calls.length, 4)

// A stream that is stopped is closed at the model.
const long = anthropic.messages.stream({
  model: 'fake',
  max_tokens: 100,
  messages: [{ role: 'user', content: 'A long story [slow]' }],
})
long.on('text', () => long.abort())
await assert.rejects(long.finalText())
assert.equal(model.calls.at(-1)!.left, true)
console.log('sdk anthropic: ok')
