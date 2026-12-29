// The state of the app. Between the three frameworks, only the two imports with their names differ.
import { $state } from '@re-runes/angular'
import { readEvents } from 'torioki'
import { action, query, stream } from 'torioki/re-runes/angular'
import { api, type Todo } from '../api.ts'

export const filter = $state({ done: false })

/** Fetched when a component reads it, and again for another `filter.done` or after a write. */
export const todos = query<Todo[]>(api, () => ({ url: '/todos', query: { done: filter.done } }))

export const add = action(api, async (title: string) => {
  await api.post('/todos', { title })
})

/** An answer that comes in parts: `current` grows until it ends or is stopped. */
export const answer = stream(
  api,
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
