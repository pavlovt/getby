import { eventClient } from 'getby.js/sveltekit'
import { optional } from '#lib/api.ts'
import type { PageServerLoad } from './$types'

export const load: PageServerLoad = async (event) => {
  const api = eventClient(event)
  await optional(api('/api/todos', { query: { status: 'all' } }))
  return { answers: api.dehydrate() }
}
