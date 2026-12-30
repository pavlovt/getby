import { createClient, ToriokiError } from 'getby.js'

export interface Todo {
  id: number
  title: string
  done: boolean
}

export interface Visitor {
  name: string
}

/**
 * The client of the browser, which the Client Components use. On the server the provider gives each
 * render one of its own in its place, and a Server Component takes the client of its request.
 */
export const api = createClient({ writeId: true, cache: { staleTime: 10_000 } })

/** An answer, or nothing when nobody is signed in or there is no such record. */
export async function optional<T>(call: Promise<T>): Promise<T | null> {
  try {
    return await call
  } catch (error) {
    if (error instanceof ToriokiError && (error.status === 401 || error.status === 404)) return null
    throw error
  }
}
