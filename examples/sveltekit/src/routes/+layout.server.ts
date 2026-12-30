import { eventClient } from 'getby.js/sveltekit'
import { visitor } from '#lib/api.ts'
import type { LayoutServerLoad } from './$types'

export const load: LayoutServerLoad = async (event) => {
  return { user: await visitor(eventClient(event)) }
}
