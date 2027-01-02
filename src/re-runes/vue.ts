/**
 * getby for the rune files of Vue, through `@re-runes/vue`: `query`, `action` and `stream`, made with its
 * `createSubscriber`. They are for the browser: in a render on a server nothing is fetched.
 */
import {
  type BoundPages,
  type BoundResource,
  bindPages,
  bindResource,
  createSubscriber,
} from '@re-runes/vue/reactivity'
import { getCurrentScope, onScopeDispose } from 'vue'
import { testsAsBrowser } from '../cache.js'
import {
  type CreateStream,
  createAction,
  createBind,
  createQuery,
  createStream,
  type ResourceCall,
  type Stream,
} from '../reactive.js'
import { createResource, type FetchedResource } from './resource.js'

export type { FetchedResource, FetcherContext, FetcherOptions } from './resource.js'

/**
 * Where re-runes follows nothing: it goes by `document`, when it is loaded. A query shows there
 * what a browser shows at its first read, before it has asked: `initial`, no `error`, and `loading`
 * while its source is on.
 */
const SERVER = typeof document === 'undefined' && !testsAsBrowser()

export type {
  Action,
  Bind,
  BindOptions,
  Bound,
  BoundAction,
  BoundQuery,
  BoundStream,
  CreateAction,
  CreateQuery,
  CreateStream,
  NewValue,
  OpenStream,
  Query,
  QueryCall,
  QueryOptions,
  QuerySource,
  ResourceCall,
  RunOptions,
  SelectOptions,
  Stream,
  StreamOptions,
  StreamResult,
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

/**
 * An answer that comes in parts: `stream(api, (question: string, signal) => open(question, signal))`
 * gives `current`, `pending`, `error`, `run`, `stop` and `reset`. `open` gives the parts, as
 * `readEvents` does, and `reduce` says what `current` is made of them. The request ends
 * when what made it goes; one that is made at module level runs until it ends or is stopped.
 */
export const stream = ((...given: unknown[]) => {
  const made = (createStream(createSubscriber) as (...from: unknown[]) => Stream)(...given)
  // Also when nothing of it is read, as in a component that only awaits `run()`.
  if (getCurrentScope()) onScopeDispose(made.stop)
  return made
}) as CreateStream

/**
 * The three above for one client, named once: `export const { query, action, stream } = bind(api)` in a
 * file of the app, and a rune file writes `query(() => '/todos')`.
 */
export const bind = createBind(
  query,
  action,
  stream,
  createResource<FetchedResource & BoundResource<ResourceCall>>(bindResource, SERVER),
  createResource<BoundPages<ResourceCall>>(bindPages, SERVER, true),
)
