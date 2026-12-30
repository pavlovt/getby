/** A hook that adds up the tokens. An answer that was kept costs none. */
import assert from 'node:assert/strict'
import { createClient } from 'getby.js'
import { type Completion, fakeModel } from '../model/model.ts'

const model = fakeModel()
const counted = new Set<string>()
let tokens = 0

const api = createClient({
  baseURL: 'https://model.test',
  fetch: model.request,
  invalidates: false,
  async onResponse({ response }) {
    if (!response.ok || !response.headers.get('content-type')?.includes('json')) return
    const { id, usage } = (await response.clone().json()) as Completion
    // By the id of the answer: a kept answer, or one that two calls shared, was paid once.
    if (usage && !counted.has(id)) {
      counted.add(id)
      tokens += usage.total_tokens
    }
  },
})
const ask = (question: string) =>
  api.post<Completion>(
    '/v1/chat/completions',
    { model: 'fake', messages: [{ role: 'user', content: question }] },
    { cache: { staleTime: 60_000, scope: 'service' } },
  )

const [first] = await Promise.all([ask('Count these words'), ask('Count these words')])
await ask('Count these words')
assert.equal(tokens, first.usage.total_tokens)
assert.ok(tokens > 0)
console.log('usage: ok')
