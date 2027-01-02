/**
 * getby for a rune file that is written once for React, Vue and Angular: the types of `query`,
 * `action`, `stream` and `bind`, and functions that throw. The plugin of `@re-runes/react` or
 * `@re-runes/vue`, or the builder of `@re-runes/angular`, reads `getby.js/re-runes` as the entry of its
 * own framework, such as `getby.js/re-runes/vue`, from version 0.19. So none of this runs in an app.
 */
import type { BoundPages, BoundResource } from '@re-runes/core/runes/reactivity'
import type { Bind, CreateAction, CreateQuery, CreateStream, ResourceCall } from '../reactive.js'
import type { FetchedResource } from './resource.js'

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
export type { FetchedResource, FetcherContext, FetcherOptions } from './resource.js'

/** What stands here for a function of the framework's entry: it ran, so nothing put that in its place. */
function refused(name: string): () => never {
  return () => {
    throw new Error(
      `getby: ${name} of getby.js/re-runes ran in a file that was not compiled. The plugin of \
@re-runes/react or @re-runes/vue, or the builder of @re-runes/angular, 0.19 or later, puts the entry of its \
framework in its place: set it up, or check its version and that it processes this file (it leaves out what \
is in node_modules). Without it, import from getby.js/re-runes/react, /vue or /angular.`,
    )
  }
}

/**
 * A query in a rune file for any of the three frameworks: `query(api, () => '/todos')` gives
 * `current`, `loading` and `error`. The source may read `$state`. Nothing is fetched until it is read.
 * When it stops is up to the framework: in React when no component reads it, in Vue and Angular with
 * the component that made it, or never when it is made at module level.
 */
export const query: CreateQuery = refused('query')

/** The state of a write: `action(api, (todo) => api.post('/todos', todo))` gives `run`, `pending` and `error`. */
export const action: CreateAction = refused('action')

/**
 * An answer that comes in parts: `stream(api, (question: string, signal) => open(question, signal))`
 * gives `current`, `pending`, `error`, `run`, `stop` and `reset`. In React the request ends when no
 * component reads it any more. In Vue and Angular one of a module runs until it ends or is stopped.
 */
export const stream: CreateStream = refused('stream')

/**
 * The three above for one client, named once, a `resource` and `pages`:
 * `export const { query, action, stream, resource, pages } = bind(api)` in a file that the apps share, and a
 * rune file writes `query(() => '/todos')`.
 */
export const bind: Bind<
  unknown,
  FetchedResource & BoundResource<ResourceCall>,
  BoundPages<ResourceCall>
> = refused('bind')
