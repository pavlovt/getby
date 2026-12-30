/** A stop in the middle, and a connection that is lost there: what each throws. */
import assert from 'node:assert/strict'
import { createClient, readEvents, ToriokiError } from 'getby.js'
import { fakeModel } from '../model/model.ts'

const model = fakeModel()
const api = createClient({ baseURL: 'https://model.test', fetch: model.request, invalidates: false })

async function read(content: string, signal?: AbortSignal, after?: () => void) {
  const body = await api.post<ReadableStream<Uint8Array>>(
    '/v1/chat/completions',
    { model: 'fake', stream: true, messages: [{ role: 'user', content }] },
    { signal },
  )
  let text = ''
  for await (const { data } of readEvents(body)) {
    if (data === '[DONE]') break
    text += JSON.parse(data).choices[0].delta.content ?? ''
    if (text) after?.()
  }
  return text
}

// The person presses Stop: an abort, thrown as it is.
const stop = new AbortController()
await assert.rejects(
  read('A long story of the sea [slow]', stop.signal, () => stop.abort()),
  { name: 'AbortError' },
)
assert.equal(model.calls.at(-1)!.left, true)

// The connection goes: a `ToriokiError`, as of every call.
await assert.rejects(
  read('Tell me [cut]'),
  (error) => error instanceof ToriokiError && error.kind === 'network',
)
console.log('stop: ok')
