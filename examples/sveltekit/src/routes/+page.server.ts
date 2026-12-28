import { createClient, ToriokiError } from 'torioki'
import type { Todo } from '#lib/api'
import type { PageServerLoad } from './$types'

export const load: PageServerLoad = async ({ fetch, url }) => {
  const api = createClient({ baseURL: url.origin, fetch })
  try {
    return { todos: await api<Todo[]>('/api/todos', { query: { status: 'all' } }) }
  } catch (error) {
    // Nobody is signed in: the layout shows the form.
    if (error instanceof ToriokiError && error.status === 401) return { todos: undefined }
    throw error
  }
}
