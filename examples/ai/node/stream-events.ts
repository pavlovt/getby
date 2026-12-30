/** An answer that comes in parts, as events: OpenAI's way, and Anthropic's with names. */
import assert from 'node:assert/strict'
import { createClient, readEvents } from 'getby.js'
import { fakeModel } from '../model/model.ts'

const model = fakeModel()
const api = createClient({ baseURL: 'https://model.test', fetch: model.request, invalidates: false })

const ask = (path: string, content: string, signal?: AbortSignal) =>
  api.post<ReadableStream<Uint8Array>>(
    path,
    { model: 'fake', stream: true, messages: [{ role: 'user', content }] },
    { signal },
  )

// OpenAI ends with `[DONE]`, which is not JSON: `data` is text.
let text = ''
for await (const { data } of readEvents(await ask('/v1/chat/completions', 'Hello there'))) {
  if (data === '[DONE]') break
  text += JSON.parse(data).choices[0].delta.content ?? ''
}
assert.equal(text, 'You said: Hello there')

// Anthropic names its events.
const names = new Set<string>()
text = ''
for await (const { event, data } of readEvents(await ask('/v1/messages', 'Hello there'))) {
  names.add(event)
  if (event === 'content_block_delta') text += JSON.parse(data).delta.text
}
assert.equal(text, 'You said: Hello there')
assert.ok(names.has('message_start') && names.has('message_stop'))

// Enough was read: leaving the loop ends the call, and the model hears it.
for await (const _ of readEvents(await ask('/v1/chat/completions', 'A long story [slow]'))) break
assert.equal(model.calls.at(-1)!.left, true)

// Nothing of a stream is kept: the same question is asked again.
assert.equal(model.calls.length, 3)
console.log('stream-events: ok')
