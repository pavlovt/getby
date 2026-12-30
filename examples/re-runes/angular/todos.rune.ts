// The state of the app. Between the three frameworks, only the import of the runes differs, and `api.ts`
// beside this file, which binds the client with the entry of its framework.
import { $state } from '@re-runes/angular'
import { readEvents } from 'getby.js'
import type { Todo } from '../api.ts'
import { action, api, query, resource, stream } from './api.ts'

export const filter = $state({ done: false })

/**
 * A resource of re-runes with torioki under it: the source gives the call. Fetched when a component
 * reads it, and again for another `filter.done` or after a write, with no `refetch()`.
 */
export const todos = resource<Todo[]>(() => ({ url: '/todos', query: { done: filter.done } }), {
  initial: [],
})

/** A query of torioki, of the same client: how many are left to do, whatever the filter shows. */
export const open = query<Todo[]>(() => ({ url: '/todos', query: { done: false } }))

export const add = action(async (title: string) => {
  await api.post('/todos', { title })
})

/** An answer that comes in parts: `current` grows until it ends or is stopped. */
export const answer = stream(
  async (message: string, signal) =>
    readEvents(await api.post<ReadableStream<Uint8Array>>('/chat', { message }, { signal })),
  {
    initial: '',
    reduce: (text, event) => {
      // A failure in the middle comes as an event named `error`: thrown here, it ends the run as failed.
      if (event.event === 'error') throw new Error(JSON.parse(event.data).title)
      return text + JSON.parse(event.data).text
    },
  },
)
