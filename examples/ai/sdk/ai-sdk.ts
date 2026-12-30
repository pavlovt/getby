/** The AI SDK with torioki under it. */
import assert from 'node:assert/strict'
import { createOpenAI } from '@ai-sdk/openai'
import { generateText, streamText } from 'ai'
import { createClient } from 'getby.js'
import { fakeModel } from '../model/model.ts'

const model = fakeModel()
const api = createClient({ fetch: model.request, invalidates: false })
const openai = createOpenAI({
  apiKey: 'test',
  baseURL: 'https://model.test/v1',
  fetch: (input, init) => {
    const keep = /\/(completions|embeddings)$/.test(String(input))
    return api.fetch(input, { ...init, cache: keep ? { staleTime: 3_600_000, scope: 'service' } : false })
  },
})

const ask = (prompt: string) => generateText({ model: openai.chat('fake'), prompt, maxRetries: 0 })

assert.equal((await ask('Hello there')).text, 'You said: Hello there')
assert.equal((await ask('Hello there')).text, 'You said: Hello there')
assert.equal(model.calls.length, 1)

const stream = streamText({ model: openai.chat('fake'), prompt: 'Tell me', maxRetries: 0 })
let text = ''
for await (const part of stream.textStream) text += part
assert.equal(text, 'You said: Tell me')
assert.equal(model.calls.length, 2)

// A stream that is stopped is closed at the model.
const stop = new AbortController()
const long = streamText({
  model: openai.chat('fake'),
  prompt: 'A long story [slow]',
  maxRetries: 0,
  abortSignal: stop.signal,
})
for await (const _ of long.textStream) stop.abort()
assert.equal(model.calls.at(-1)!.left, true)
console.log('sdk ai: ok')
