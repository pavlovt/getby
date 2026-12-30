import { createClient } from 'getby.js'

export interface Todo {
  id: number
  title: string
  done: boolean
}

export interface Visitor {
  name: string
}

export const api = createClient({ writeId: true, cache: { staleTime: 10_000 } })
