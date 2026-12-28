import { eventClient } from 'torioki/sveltekit'
import { optional } from '#lib/api'
import type { PageServerLoad } from './$types'

export const load: PageServerLoad = async (event) => {
  const api = eventClient(event)
  await optional(api(`/api/todos/${event.params.id}`))
  return { answers: api.dehydrate() }
}
