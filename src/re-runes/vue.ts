/**
 * torioki for the rune files of Vue, through `@re-runes/vue`: `query` and `action`, made with its
 * `createSubscriber`. They are for the browser: in a render on a server nothing is fetched.
 */
import { createSubscriber } from '@re-runes/vue/reactivity'
import { createAction, createQuery } from '../reactive.js'

/**
 * Where re-runes follows nothing: it goes by `document`, when it is loaded. A query shows there
 * what a browser shows at its first read, before it has asked: `initial`, no `error`, and `loading`
 * while its source is on.
 */
const SERVER = typeof document === 'undefined'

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
} from '../reactive.js'

/**
 * A query for Vue with re-runes: `query(api, () => '/todos')` gives `current`, `loading` and
 * `error`. The source may read `$state`, a ref or reactive state. Nothing is fetched until it is
 * read. One that is made in a component stops with that component; one that is made at module level
 * is followed for ever from its first read, with its `refetchInterval`.
 */
export const query = createQuery(createSubscriber, () => (SERVER ? 'nothing' : undefined))

/** The state of a write: `action(api, (todo) => api.post('/todos', todo))` gives `run`, `pending` and `error`. */
export const action = createAction(createSubscriber)
