import { eventClient } from 'torioki/sveltekit'
import { visitor } from '#lib/api'
import type { LayoutServerLoad } from './$types'

export const load: LayoutServerLoad = async (event) => {
  return { user: await visitor(eventClient(event)) }
}
