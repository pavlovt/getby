/** The client of the three apps. The server is made up, so that the example needs none. */
import { createClient } from 'torioki'

export interface Todo {
  title: string
  done: boolean
}

const todos: Todo[] = [
  { title: 'Write the rune file', done: true },
  { title: 'Read it from a component', done: false },
]

export const api = createClient({
  baseURL: 'http://example.test',
  fetch: async (request) => {
    if (request.method === 'POST') {
      const { title } = (await request.json()) as { title: string }
      todos.push({ title, done: false })
      return new Response(null, { status: 204 })
    }
    const done = new URL(request.url).searchParams.get('done') === 'true'
    return Response.json(todos.filter((todo) => todo.done === done))
  },
})
