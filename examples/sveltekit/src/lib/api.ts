import { createClient, ToriokiError } from 'getby.js'

export interface Todo {
  id: number
  title: string
  done: boolean
}

/** The client of the browser. A `load` on the server makes one for its request, with `eventClient`. */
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

/** Who is signed in, or nobody. */
export const visitor = (client: typeof api) => optional(client<{ name: string }>('/api/me'))
