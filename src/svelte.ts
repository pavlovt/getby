import { onDestroy } from 'svelte'
import { createSubscriber } from 'svelte/reactivity'
import { type CreateStream, createAction, createQuery, createStream, type Stream } from './reactive.js'

export type {
  Action,
  CreateAction,
  CreateQuery,
  CreateStream,
  NewValue,
  OpenStream,
  Query,
  QueryCall,
  QueryOptions,
  QuerySource,
  RunOptions,
  SelectOptions,
  Stream,
  StreamOptions,
  StreamResult,
  TypedSource,
} from './reactive.js'

/**
 * A reactive query for Svelte 5: `query(api, () => '/todos')` gives `current`, `loading` and
 * `error`. Nothing is fetched until it is read in a template, a `$derived` or an `$effect`.
 */
export const query = createQuery(createSubscriber)

/** The state of a write: `action(api, (todo) => api.post('/todos', todo))` gives `run`, `pending` and `error`. */
export const action = createAction(createSubscriber)

/**
 * An answer that comes in parts: `stream(api, (question: string, signal) => open(question, signal))`
 * gives `current`, `pending`, `error`, `run`, `stop` and `reset`. `open` gives the parts, as
 * `readEvents` does, and `reduce` says what `current` is made of them. The request ends
 * when the component that made it goes, and when nothing reads it any more.
 */
export const stream = ((...given: unknown[]) => {
  const made = (createStream(createSubscriber) as (...from: unknown[]) => Stream)(...given)
  try {
    // Also when nothing of it is read, as on a page that only awaits `run()`.
    onDestroy(made.stop)
  } catch {
    // Not made while a component is: it ends with its last reader.
  }
  return made
}) as CreateStream
