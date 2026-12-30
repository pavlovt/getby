import { error } from '@sveltejs/kit'
import { eventClient } from 'getby.js/sveltekit'
import { optional } from '#lib/api.ts'
import type { PageServerLoad } from './$types'

export const load: PageServerLoad = async (event) => {
  // What a visitor writes goes into a path only when it is what it should be: `..` would lead elsewhere.
  if (!/^\d+$/.test(event.params.id)) error(404)
  const api = eventClient(event)
  await optional(api(`/api/todos/${event.params.id}`))
  return { answers: api.dehydrate() }
}
