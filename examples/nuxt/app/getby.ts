import { createClient } from 'getby.js'

export interface Todo {
  id: number
  title: string
  done: boolean
}

export interface Visitor {
  name: string
}

/** The client of the app. `getby.js/nuxt` gives each request on the server one of its own, like it. */
export default createClient({ writeId: true, cache: { staleTime: 10_000 } })
