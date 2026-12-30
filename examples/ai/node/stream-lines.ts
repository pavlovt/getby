/** An answer in lines of JSON, as Ollama gives it. */
import assert from 'node:assert/strict'
import { createClient, readLines } from 'getby.js'
import { fakeModel } from '../model/model.ts'

const model = fakeModel()
const api = createClient({ baseURL: 'https://model.test', fetch: model.request, invalidates: false })

interface Line {
  message: { content: string }
  done: boolean
}

const body = await api.post<ReadableStream<Uint8Array>>('/api/chat', {
  model: 'fake',
  messages: [{ role: 'user', content: 'Tell me more' }],
})

let text = ''
let done = false
for await (const line of readLines<Line>(body)) {
  text += line.message.content
  done = line.done
}
assert.equal(text, 'You said: Tell me more')
assert.ok(done)
console.log('stream-lines: ok')
