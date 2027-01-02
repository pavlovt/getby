/**
 * getby for the rune files of React, through `@re-runes/react`: `query`, `action` and `stream`, made with
 * its `createSubscriber`. They are for the browser: in a render on a server nothing is fetched.
 */
import {
  type BoundPages,
  type BoundResource,
  bindPages,
  bindResource,
  createSubscriber,
} from '@re-runes/react/reactivity'
import { testsAsBrowser } from '../cache.js'
import type { Client } from '../client.js'
import {
  type CreateQuery,
  createAction,
  createBind,
  createQuery,
  createStream,
  type QuerySource,
  type ResourceCall,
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
 * A query for React with re-runes: `query(api, () => '/todos')` gives `current`, `loading` and
 * `error`. Make it in a `*.rune.ts` file, or with `useFactory` in a component, not anew at each
 * render. The source may read `$state`. Nothing is fetched until it is read in a component, a
 * `$derived` or an `$effect`.
 */
export const query = ((api: Client, source: () => QuerySource, options: never) => {
  // A component reads before anything listens, which starts after the render. So a source that is
  // on, with nothing to show, is loading then, and what was read is read again once it is followed.
  let followed = false
  const made = createQuery(
    (start) =>
      createSubscriber((update) => {
        followed = true
        const stop = start(update)
        // After the load that `start` has left for a microtask, so that `loading` is what it is now.
        queueMicrotask(update)
        return () => {
          followed = false
          stop()
        }
      }),
    () => (SERVER ? 'nothing' : undefined),
  )(api, source, options)
  // After `stop()` no answer comes, until one is asked for again.
  let stopped = false
  const { stop, refetch, load } = made
  made.stop = () => {
    stopped = true
    stop()
  }
  made.refetch = () => {
    stopped = false
    return refetch()
  }
  made.load = () => {
    stopped = false
    return load()
  }
  const loading = Object.getOwnPropertyDescriptor(made, 'loading')!.get!
  return Object.defineProperty(made, 'loading', {
    get: () =>
      loading() ||
      (!followed && !stopped && made.storedAt === undefined && made.error === undefined && Boolean(source())),
  })
}) as CreateQuery

/** The state of a write: `action(api, (todo) => api.post('/todos', todo))` gives `run`, `pending` and `error`. */
export const action = createAction(createSubscriber)

/**
 * An answer that comes in parts: `stream(api, (question: string, signal) => open(question, signal))`
 * gives `current`, `pending`, `error`, `run`, `stop` and `reset`. `open` gives the parts, as
 * `readEvents` does, and `reduce` says what `current` is made of them. The request ends
 * when no component reads it any more.
 */
export const stream = createStream(createSubscriber)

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
