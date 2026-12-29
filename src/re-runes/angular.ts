/**
 * torioki for the rune files of Angular, through `@re-runes/angular`: `query`, `action` and `stream`, made
 * with its `createSubscriber`. They are for the browser: in a render on a server nothing is fetched.
 */
import { createSubscriber } from '@re-runes/angular/reactivity'
import { createAction, createQuery, createStream } from '../reactive.js'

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
  CreateStream,
  NewValue,
  OpenStream,
  Query,
  QueryCall,
  QueryOptions,
  QuerySource,
  SelectOptions,
  Stream,
  StreamOptions,
  TypedSource,
} from '../reactive.js'

/**
 * A query for Angular with re-runes: `query(api, () => '/todos')` gives `current`, `loading` and
 * `error`. The source may read `$state` or a signal. Nothing is fetched until it is read. One that
 * is made in a component or a service stops with it; one that is made at module level is followed
 * for ever from its first read, with its `refetchInterval`.
 */
export const query = createQuery(createSubscriber, () => (SERVER ? 'nothing' : undefined))

/** The state of a write: `action(api, (todo) => api.post('/todos', todo))` gives `run`, `pending` and `error`. */
export const action = createAction(createSubscriber)

/**
 * An answer that comes in parts: `stream(api, (question: string, signal) => open(question, signal))`
 * gives `current`, `pending`, `error`, `run`, `stop` and `reset`. `open` gives the parts, as
 * `readEvents` does, and `reduce` says what `current` is made of them. The request ends
 * when what made it goes; one that is made at module level runs until it ends or is stopped.
 */
export const stream = createStream(createSubscriber)
