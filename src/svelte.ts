import { createSubscriber } from 'svelte/reactivity'
import { createAction, createQuery } from './reactive.js'

export type {
  Action,
  CreateAction,
  CreateQuery,
  NewValue,
  Query,
  QueryCall,
  QueryOptions,
  QuerySource,
  SelectOptions,
  TypedSource,
} from './reactive.js'

/**
 * A reactive query for Svelte 5: `query(api, () => '/todos')` gives `current`, `loading` and
 * `error`. Nothing is fetched until it is read in a template, a `$derived` or an `$effect`.
 */
export const query = createQuery(createSubscriber)

/** The state of a write: `action(api, (todo) => api.post('/todos', todo))` gives `run`, `pending` and `error`. */
export const action = createAction(createSubscriber)
