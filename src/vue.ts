/**
 * torioki in Vue: `query` and `action`, and for an app that a server renders a plugin that gives it
 * a client of its own.
 *
 * Experimental: not part of the promise of 1.0, so it may change in a minor version.
 */
import {
  type App,
  type ComponentInternalInstance,
  type EffectScope,
  getCurrentInstance,
  getCurrentScope,
  hasInjectionContext,
  type InjectionKey,
  inject,
  markRaw,
  nextTick,
  onScopeDispose,
  onServerPrefetch,
  onUnmounted,
  shallowRef,
  triggerRef,
} from 'vue'
import { inBrowser } from './cache.js'
import {
  type Client,
  type ClientOptions,
  forRequest,
  sharedBetweenVisitors,
  type TypedClient,
} from './client.js'
import {
  type CreateAction,
  type CreateQuery,
  type CreateSubscriber,
  createAction,
  createQuery,
} from './reactive.js'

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

type AnyClient = Client | TypedClient<any>

/**
 * `createSubscriber` of Vue. The readers are components and effect scopes, and a query is read while
 * one of them lives. Where it was made, in a `setup` or an effect scope, counts from the first read,
 * wherever that read is: in a child, or in a `computed` that is worked out outside any of them. A
 * read with none of them, as in an event handler, gives what is known and starts nothing.
 *
 * One reader is not counted: a component that shows a `computed` which was made outside any of
 * them, when another reader worked it out first. When the last counted reader goes, the query stops
 * and tells what depends on it to read again; if something does, it is followed again, until a
 * change of the query is read by nobody.
 */
const createSubscriber: CreateSubscriber = (start) => {
  // A server renders once, and nothing is followed there: `onServerPrefetch` waits for the answers.
  if (!inBrowser()) return () => {}
  const version = shallowRef(0)
  const readers = new Set<object>()
  let stop: (() => void) | undefined
  // The scope first: a store of Pinia has its own, while the component that made the store renders.
  const home: EffectScope | undefined = getCurrentScope()
  const rendering: ComponentInternalInstance | null = home ? null : getCurrentInstance()

  /** The last reader went, and what still depends on the query has a moment to read it again. */
  let asking = false
  /** Followed for a reader that is not counted: one that shows a `computed` which a module made. */
  let held = false
  let answered = false
  let checking = false

  const begin = () => {
    stop = start(() => {
      triggerRef(version)
      if (held && readers.size === 0) check()
    })
  }

  const end = () => {
    held = false
    stop?.()
    stop = undefined
  }

  /** A reader that is held for has to read after each change. When none does, it is gone. */
  const check = () => {
    answered = false
    if (checking) return
    checking = true
    void nextTick().then(() => {
      checking = false
      if (held && !answered && readers.size === 0) end()
    })
  }

  /**
   * A component that shows a `computed` made outside any component gets the value that the computed
   * has, so the query is not read for it and it is not counted. Vue works such a computed out again
   * for a reader that is left, when what it read has changed: that read is the sign of one.
   */
  const ask = () => {
    asking = true
    triggerRef(version)
    void nextTick().then(() => {
      asking = false
    })
  }

  const join = (reader: object, whenGone: (gone: () => void) => void) => {
    if (readers.has(reader)) return
    readers.add(reader)
    whenGone(() => {
      readers.delete(reader)
      if (readers.size > 0) return
      end()
      ask()
    })
    held = false
    if (!stop) begin()
  }

  const scope = (one: EffectScope) => {
    if (one.active) join(one, (gone) => one.run(() => onScopeDispose(gone)))
  }

  const component = (one: ComponentInternalInstance) => {
    // By the public hook: it takes the component, also while the component renders.
    if (!one.isUnmounted) join(one, (gone) => onUnmounted(gone, one))
  }

  return () => {
    // What makes a reader read again, also one that is not counted.
    version.value
    const instance = getCurrentInstance()
    const running = instance ? undefined : getCurrentScope()
    if (!instance && !running) {
      answered = true
      if (asking && !stop) {
        held = true
        begin()
      }
      return
    }
    if (home) scope(home)
    else if (rendering) component(rendering)
    if (instance) component(instance)
    else if (running) scope(running)
  }
}

/** The client of the app, and for each client that the plugin was given, the one it gives. */
interface Provided {
  client: AnyClient
  of: Map<AnyClient, AnyClient>
}

const KEY: InjectionKey<Provided> = Symbol.for('torioki.client')

/**
 * On a server a path has no page to be resolved against. An app that renders there gives its origin
 * as `server.baseURL`; without it the answers that the server hands over are still named by path.
 */
const NOWHERE = 'http://torioki.invalid'

/** The options of `createTorioki({ client: api })`. */
export interface ToriokiOptions<C extends AnyClient = Client> {
  /** The client of the app, such as a module exports. */
  client: C
  /**
   * On a server only, for the client of this app: the origin of the site as `baseURL` when the
   * client has none, the visitor's `headers`, or a `fetch` that calls the API in the same process.
   */
  server?: ClientOptions | undefined
}

/** The plugin that `createTorioki` makes. */
export interface Torioki<C extends AnyClient = Client> {
  /** What `app.use` calls. */
  install(app: App): void
  /**
   * The client of this app: in a browser the one that was given, on a server one of the app's own.
   * After `renderToString`, `client.dehydrate()` is what the browser gives to `hydrate()`.
   */
  readonly client: C
}

/**
 * The plugin: `app.use(createTorioki({ client: api }))`. On a server, where a client that a module
 * exports serves every visitor, the app gets one of its own with the same options. So make an app,
 * and this, for each request.
 */
export function createTorioki<C extends AnyClient = Client>({
  client,
  server,
}: ToriokiOptions<C>): Torioki<C> {
  let own = client
  if (!inBrowser()) {
    const { baseURL, ...rest } = server ?? {}
    own = forRequest(client, { baseURL: baseURL ?? NOWHERE })
    if (Object.keys(rest).length > 0) own = (own as Client).create(rest) as C
  }
  return {
    client: own,
    install(app) {
      const above = app.runWithContext(() => inject(KEY, undefined))
      app.provide(KEY, { client: own, of: new Map(above?.of).set(client, own) })
    },
  }
}

const provided = (): Provided | undefined => (hasInjectionContext() ? inject(KEY, undefined) : undefined)

/** The client that the plugin gives for `api`: on a server, the one of this app. */
const ownOf = <A extends AnyClient>(api: A): A => (provided()?.of.get(api) as A | undefined) ?? api

/**
 * The client of the app's plugin, in a `setup`. With a client, the one that the plugin gives for
 * it, or itself when there is no plugin: what `query` and `action` do with theirs.
 */
export function useClient(): Client
export function useClient<Paths extends {}>(): TypedClient<Paths>
export function useClient<C extends Client | TypedClient<any>>(api: C): C
export function useClient(api?: AnyClient): AnyClient {
  if (api) return ownOf(api)
  const given = provided()
  if (!given) {
    throw new Error(
      'torioki: `useClient()` needs `app.use(createTorioki({ client: api }))`, and is called in `setup`.',
    )
  }
  return given.client
}

const makeQuery = createQuery(createSubscriber)
const makeAction = createAction(createSubscriber)

/**
 * A query: `const todos = query(api, () => '/todos')` gives `current`, `loading` and `error`. The
 * source is a function that reads refs and reactive state. Nothing is fetched until it is read in a
 * template, a `computed` or a watcher of a component or an effect scope. On a server that renders,
 * a query that was made in a `setup` is waited for, and its answer is in the HTML.
 *
 * Read the properties of the query where you use them: a part taken out of it is a copy.
 */
export const query = ((api: Client, source: never, options: never) => {
  const client = ownOf(api)
  // A plain object with getters: a `reactive` or a store that holds it must not wrap its data.
  const made = markRaw(makeQuery(client, source, options))
  // Not for a client that every visitor shares: nothing of it could be handed to the browser.
  if (!inBrowser() && getCurrentInstance() && !sharedBetweenVisitors(client)) {
    onServerPrefetch(async () => {
      await made.load()
    })
  }
  return made
}) as CreateQuery

/** The state of a write: `action(api, (todo) => api.post('/todos', todo))` gives `run`, `pending` and `error`. */
export const action = ((api: AnyClient, write: (input: unknown, api: AnyClient) => unknown) =>
  markRaw(makeAction(ownOf(api), write))) as CreateAction
