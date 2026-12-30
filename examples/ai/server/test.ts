/** The routes as `examples/api` serves them: what is kept, for whom, and what ends with the reader. */
import assert from 'node:assert/strict'
import { buildApp, model } from 'example-api'
import { readEvents } from 'getby.js'

const app = await buildApp()

async function signIn(name: string): Promise<string> {
  const response = await app.request('/api/sign-in', json({ name }))
  return response.headers.get('set-cookie')!.split(';')[0]!
}

function json(body: unknown, cookie = ''): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify(body),
  }
}

const ann = await signIn('ann')
const bob = await signIn('bob')

/** The number of calls to the model that `request` makes. */
async function calls(request: () => Promise<unknown>): Promise<number> {
  const before = model.calls.length
  await request()
  return model.calls.length - before
}

const post = async <T>(path: string, body: unknown, cookie: string) =>
  (await (await app.request(`/api/${path}`, json(body, cookie))).json()) as T

// A summary is one for all.
assert.equal(await calls(() => post('summary', { text: 'a long story' }, ann)), 1)
assert.equal(await calls(() => post('summary', { text: 'a long story' }, bob)), 0)

// An advice is one for each, also when they ask the same.
assert.equal(await calls(() => post('advice', { question: 'What now?' }, ann)), 1)
assert.equal(await calls(() => post('advice', { question: 'What now?' }, ann)), 0)
assert.equal(await calls(() => post('advice', { question: 'What now?' }, bob)), 1)

// The chat gives the words as they come.
const answer = await app.request('/api/chat', json({ message: 'Hello there' }, ann))
let text = ''
for await (const { data } of readEvents(answer)) text += JSON.parse(data).text
assert.equal(text, 'You said: Hello there')

// A reader who leaves ends the call to the model.
const left = await app.request('/api/chat', json({ message: 'Count to a hundred [slow]' }, ann))
for await (const _ of readEvents(left)) break
await new Promise((resolve) => setTimeout(resolve, 100))
assert.equal(model.calls.at(-1)!.left, true)

// A busy model is a status, not an answer that fails half way.
const busy = await app.request('/api/chat', json({ message: 'Now [429]' }, ann))
assert.equal(busy.status, 429)
assert.equal((await app.request('/api/chat', json({ message: 'Now [429]' }, ann))).status, 200)

// And nobody who is not signed in.
assert.equal((await app.request('/api/chat', json({ message: 'Hello' }))).status, 401)

await app.close()
console.log('server: ok')
