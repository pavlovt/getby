/** A Worker with one client for all its requests. `?slow=1` asks an API that takes a while. */
import { createClient } from 'torioki'

const api = createClient({
  baseURL: 'https://api.example.com',
  timeout: 5000,
  retry: 1,
  cache: { staleTime: 60_000 },
})

export default {
  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname
    try {
      const full = await api.raw<{ n: number }>(path)
      return Response.json({ ...full.data, cached: full.cached })
    } catch (error) {
      return Response.json({ error: String(error) }, { status: 500 })
    }
  },
}
