import { createClient, ToriokiError } from 'torioki'

export interface Todo {
  id: number
  title: string
  done: boolean
}

/** The client of the browser. A page that renders on the server makes its own, in `load`. */
export const api = createClient({ cache: { staleTime: 10_000 } })

/** Who is signed in, or nobody. */
export async function visitor(client: typeof api): Promise<{ name: string } | null> {
  try {
    return await client<{ name: string }>('/api/me')
  } catch (error) {
    if (error instanceof ToriokiError && error.status === 401) return null
    throw error
  }
}
