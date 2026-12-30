/** The client of the three apps. The server is made up, so that the example needs none. */
import { createClient } from 'getby.js'

export interface Todo {
  title: string
  done: boolean
}

const todos: Todo[] = [
  { title: 'Write the rune file', done: true },
  { title: 'Read it from a component', done: false },
]

/** How often a reader left an answer of the chat, for the test. */
export const chat = { left: 0 }

/** A model that counts and never ends, as server-sent events: only its reader ends it. */
function counting(): Response {
  let count = 0
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      await new Promise((resolve) => setTimeout(resolve, 5))
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ text: `${++count} ` })}\n\n`))
    },
    cancel() {
      chat.left++
    },
  })
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
}

export const api = createClient({
  baseURL: 'http://example.test',
  fetch: async (request) => {
    if (new URL(request.url).pathname === '/chat') return counting()
    if (request.method === 'POST') {
      const { title } = (await request.json()) as { title: string }
      todos.push({ title, done: false })
      return new Response(null, { status: 204 })
    }
    const done = new URL(request.url).searchParams.get('done') === 'true'
    return Response.json(todos.filter((todo) => todo.done === done))
  },
})
