/** An agent loop whose tools call the example API through torioki. */
import assert from 'node:assert/strict'
import { buildApp } from 'example-api'
import { createClient, ToriokiError } from 'getby.js'
import { type Completion, fakeModel, type Message } from '../model/model.ts'

const app = await buildApp()
const asked: string[] = []
const fetch = async (request: Request) => {
  asked.push(`${request.method} ${new URL(request.url).pathname}`)
  return app.fetch(request)
}
const baseURL = 'https://api.test'
const signIn = await createClient({ baseURL, fetch }).raw('/api/sign-in', {
  method: 'POST',
  body: { name: 'ada' },
})
const cookie = signIn.headers.get('set-cookie')!.split(';')[0]!
asked.length = 0

// The tools of one user: their cookie, and their id as the scope of what is kept.
const todos = createClient({
  baseURL,
  fetch,
  headers: { cookie },
  cache: { scope: 'ada', staleTime: 60_000 },
})

type Args = { id?: number; title?: string; status?: string }
const tools: Record<string, (args: Args) => Promise<unknown>> = {
  list_todos: ({ status }) => todos('/api/todos', { query: { status } }),
  get_todo: ({ id }) => todos(`/api/todos/${id}`),
  // A write drops the kept list by itself: the next read asks again.
  add_todo: ({ title }) => todos.post('/api/todos', { title }),
}

async function use(name: string, args: Args): Promise<string> {
  try {
    return JSON.stringify(await tools[name]!(args))
  } catch (error) {
    // The model can do something about a 404: give it the words, not a stack.
    if (!(error instanceof ToriokiError) || !error.status) throw error
    return `Error ${error.status}: ${(error.data as { detail?: string }).detail ?? error.statusText}`
  }
}

const model = fakeModel()
const llm = createClient({ baseURL: 'https://model.test', fetch: model.request, invalidates: false })

async function agent(prompt: string): Promise<string> {
  const messages: (Message & { tool_call_id?: string })[] = [{ role: 'user', content: prompt }]
  for (let turn = 0; turn < 10; turn++) {
    const { choices } = await llm.post<Completion>('/v1/chat/completions', { model: 'fake', messages })
    const message = choices[0]!.message
    messages.push(message)
    if (!message.tool_calls) return message.content ?? ''
    for (const call of message.tool_calls) {
      const content = await use(call.function.name, JSON.parse(call.function.arguments))
      messages.push({ role: 'tool', tool_call_id: call.id, content })
    }
  }
  throw new Error('The model asked for a tool too many times')
}

const answer = await agent(
  '[tool list_todos] [tool list_todos] [tool add_todo {"title":"Buy milk"}] [tool list_todos] [tool get_todo {"id":99}]',
)
assert.equal(answer, 'The tool said: Error 404: No todo with id 99')
// The model asked for the list three times: once before the write, once after it.
assert.deepEqual(asked, ['GET /api/todos', 'POST /api/todos', 'GET /api/todos', 'GET /api/todos/99'])
console.log('tools agent: ok')
