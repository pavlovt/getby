// The state of the app. Between the three frameworks, only the two imports with their names differ.
import { $state } from '@re-runes/angular'
import { action, query } from 'torioki/re-runes/angular'
import { api, type Todo } from '../api.ts'

export const filter = $state({ done: false })

/** Fetched when a component reads it, and again for another `filter.done` or after a write. */
export const todos = query<Todo[]>(api, () => ({ url: '/todos', query: { done: filter.done } }))

export const add = action(api, async (title: string) => {
  await api.post('/todos', { title })
})
