import { createClient } from 'torioki'
import { visitor } from '#lib/api'
import type { LayoutServerLoad } from './$types'

export const load: LayoutServerLoad = async ({ fetch, url }) => {
  const api = createClient({ baseURL: url.origin, fetch })
  return { user: await visitor(api) }
}
