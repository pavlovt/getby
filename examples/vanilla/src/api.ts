import { createClient, ToriokiError } from 'getby.js'

export interface Todo {
  id: number
  title: string
  done: boolean
}

export const api = createClient({ writeId: true, cache: { staleTime: 10_000 } })

/** Who is signed in, or nobody. */
export async function visitor(): Promise<{ name: string } | null> {
  try {
    return await api<{ name: string }>('/api/me')
  } catch (error) {
    if (error instanceof ToriokiError && error.status === 401) return null
    throw error
  }
}
