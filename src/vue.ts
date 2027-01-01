/**
 * torioki in Vue: `query`, `action` and `stream`, and for an app that a server renders a plugin that gives it
 * a client of its own.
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
  onActivated,
  onDeactivated,
  onScopeDispose,
  onServerPrefetch,
  onUnmounted,
  shallowRef,
  ssrContextKey,
  triggerRef,
} from 'vue'
import { inBrowser } from './cache.js'
import {
  type Client,
  type ClientOptions,
  forRequest,
  onRefused,
  sharedBetweenVisitors,
  statusOfPage,
  type TypedClient,
} from './client.js'
import {
  type CreateAction,
  type CreateQuery,
  type CreateStream,
  type CreateSubscriber,
  createAction,
  createQuery,
  createStream,
  type Stream,
} from './reactive.js'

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
 *
 * `whileShown`, for a query: a component that `<KeepAlive>` keeps and does not show is no reader
 * until it is shown again. An action or a stream that it started goes on.
 */
const follow = (start: Parameters<CreateSubscriber>[0], whileShown: boolean): (() => void) => {
  const version = shallowRef(0)
  const readers = new Set<object>()
  let stop: (() => void) | undefined
  // The scope first: a store of Pinia has its own, while the component that made the store renders.
  const home: EffectScope | undefined = getCurrentScope()
  const maker: ComponentInternalInstance | null = getCurrentInstance()
  const rendering = home ? null : maker
  /** Made in a `setup`: the scope is that of the component, and is left with it. */
  const ofSetup = home !== undefined && (maker as { scope?: EffectScope } | null)?.scope === home
  /** The readers that said when they go, also those that `<KeepAlive>` does not show now. */
  const met = new Set<object>()
  /** The components that `<KeepAlive>` has just taken off the page. */
  const hidden = new WeakSet<object>()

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

  /** Whether `<KeepAlive>` keeps the component, or one above it, off the page. */
  const away = (one: ComponentInternalInstance) => {
    for (let at: ComponentInternalInstance | null = one; at; at = at.parent) {
      if (at.isDeactivated || hidden.has(at)) return true
    }
    return false
  }

  const enter = (reader: object) => {
    if (readers.has(reader)) return
    readers.add(reader)
    held = false
    if (!stop) begin()
  }

  const leave = (reader: object, asks: boolean) => {
    if (!readers.delete(reader) || readers.size > 0) return
    end()
    if (asks) ask()
  }

  /** `shownIn`: the component whose place on the page the reader shares, if it has one. */
  const join = (
    reader: object,
    whenGone: (gone: () => void) => void,
    shownIn?: ComponentInternalInstance | null,
  ) => {
    const kept = whileShown ? shownIn : undefined
    if (!met.has(reader)) {
      met.add(reader)
      whenGone(() => {
        met.delete(reader)
        leave(reader, true)
      })
      if (kept) {
        onDeactivated(() => {
          hidden.add(kept)
          // What a component made is its own: only of a query of a module may a reader be left that is not counted.
          leave(reader, !maker)
        }, kept)
        onActivated(() => {
          hidden.delete(kept)
          if (!met.has(reader) || readers.has(reader)) return
          const stopped = !stop
          enter(reader)
          // What the page shows is from before: it is read again.
          if (stopped) triggerRef(version)
        }, kept)
      }
    }
    if (!kept || !away(kept)) enter(reader)
  }

  const scope = (one: EffectScope) => {
    if (one.active) join(one, (gone) => one.run(() => onScopeDispose(gone)), ofSetup ? maker : undefined)
  }

  const component = (one: ComponentInternalInstance) => {
    // By the public hook: it takes the component, also while the component renders.
    if (!one.isUnmounted) join(one, (gone) => onUnmounted(gone, one), one)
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

const following: CreateSubscriber = (start) => follow(start, false)
const followingShown: CreateSubscriber = (start) => follow(start, true)

/** A server renders once, and nothing is followed there: `onServerPrefetch` waits for the answers. */
const unfollowed: CreateSubscriber = () => () => {}

/** The client of the app, and for each client that the plugin was given, the one it gives. */
interface Provided {
  client: AnyClient
  of: Map<AnyClient, AnyClient>
  /** The app is rendered on a server. */
  server: boolean
}

/** The clients that a plugin made for the app of one request. */
const ours = new WeakSet<AnyClient>()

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
  /**
   * Whether this app is rendered on a server. Without it: where there is no `window` or no
   * `document`. Say it where a server defines both, as with jsdom or domino: `import.meta.env.SSR`
   * in Vite. A server that is taken for a browser would give every visitor the client of the module.
   */
  onServer?: boolean | undefined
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
  /**
   * On a server, after `renderToString`: the status for the answer of the page when a query that
   * was waited for was refused, and nothing otherwise. A status that is handed to the browser,
   * such as `404`, is given as it is. `401` gives nothing, as the browser may sign in again. Any
   * other failure gives `503`: the page is not whole, and the browser asks again.
   */
  readonly status: number | undefined
}

/**
 * The plugin: `app.use(createTorioki({ client: api }))`. On a server, where a client that a module
 * exports serves every visitor, the app gets one of its own with the same options. So make an app,
 * and this, for each request.
 */
export function createTorioki<C extends AnyClient = Client>({
  client,
  server,
  onServer = !inBrowser(),
}: ToriokiOptions<C>): Torioki<C> {
  let own = client
  let status: number | undefined
  if (onServer) {
    const { baseURL, ...rest } = server ?? {}
    own = forRequest(client, { baseURL: baseURL ?? NOWHERE })
    if (Object.keys(rest).length > 0) own = (own as Client).create(rest) as C
    ours.add(own)
    onRefused(
      own,
      statusOfPage((refused) => {
        status = refused
      }),
    )
  }
  return {
    client: own,
    get status() {
      return status
    },
    install(app) {
      const above = app.runWithContext(() => inject(KEY, undefined))
      app.provide(KEY, { client: own, of: new Map(above?.of).set(client, own), server: onServer })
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

const UNSAID =
  'torioki: this app is rendered on a server that defines `window` and `document`, so it was taken for a browser, ' +
  'where every visitor would get the client of the module. Say where it runs: ' +
  '`createTorioki({ client: api, onServer: true })`, or `onServer: import.meta.env.SSR` in Vite.'

/**
 * Whether what is made here is for a page that a server renders: what the plugin says, or without
 * one, where there is no `window` or no `document`. Vue itself knows of a render to a string: one
 * that was taken for a browser is refused, as it would use the client of the module for every visitor.
 */
function rendered(given: Provided | undefined): boolean {
  const server = given?.server ?? !inBrowser()
  if (!server && hasInjectionContext() && inject(ssrContextKey, undefined) !== undefined)
    throw new Error(UNSAID)
  return server
}

/**
 * Whether a server may fetch with `client` for one visitor. Not with one that every visitor shares.
 * Where the server defines `window` and `document`, the core takes every client for a browser's, so
 * only one that a plugin made is known to be of this request.
 */
const ofVisitor = (client: AnyClient) => !sharedBetweenVisitors(client) && (!inBrowser() || ours.has(client))

/**
 * A query: `const todos = query(api, () => '/todos')` gives `current`, `loading` and `error`. The
 * source is a function that reads refs and reactive state. Nothing is fetched until it is read in a
 * template, a `computed` or a watcher of a component or an effect scope. On a server that renders,
 * a query that was made in a `setup` is waited for, and its answer is in the HTML when it is one
 * that is handed to the browser: otherwise the HTML has `initial` and `loading`, as the browser has.
 *
 * Read the properties of the query where you use them: a part taken out of it is a copy.
 */
export const query = ((api: Client, source: never, options: never) => {
  const given = provided()
  const client = (given?.of.get(api) as Client | undefined) ?? api
  const server = rendered(given)
  // Not with a client that every visitor shares: nothing of it could be handed to the browser.
  const fetches = server && ofVisitor(client)
  // On a server the HTML has what the browser is handed, and no more: see `PageOf`.
  const make = createQuery(server ? unfollowed : followingShown, () =>
    server ? (fetches ? 'carried' : 'nothing') : undefined,
  )
  // A plain object with getters: a `reactive` or a store that holds it must not wrap its data.
  const made = markRaw(make(client, source, options))
  if (fetches && getCurrentInstance()) {
    onServerPrefetch(async () => {
      await made.load()
    })
  }
  return made
}) as CreateQuery

/** The state of a write: `action(api, (todo) => api.post('/todos', todo))` gives `run`, `pending` and `error`. */
export const action = ((api: AnyClient, write: (input: unknown, api: AnyClient) => unknown) => {
  const given = provided()
  const make = createAction(rendered(given) ? unfollowed : following)
  return markRaw(make((given?.of.get(api) as AnyClient | undefined) ?? api, write))
}) as CreateAction

/**
 * An answer that comes in parts: `stream(api, (question: string, signal) => open(question, signal))`
 * gives `current`, `pending`, `error`, `run`, `stop` and `reset`. `open` gives the parts, as
 * `readEvents` does, and `reduce` says what `current` is made of them. Made in a `setup` or an
 * effect scope, its request ends when that goes.
 */
export const stream = ((api: AnyClient, open: never, options: never) => {
  const given = provided()
  const make = createStream(rendered(given) ? unfollowed : following) as (...from: unknown[]) => Stream
  const made = markRaw(make((given?.of.get(api) as AnyClient | undefined) ?? api, open, options))
  // Also when nothing has read it yet: the readers are counted from the first read.
  if (getCurrentScope()) onScopeDispose(made.stop)
  return made
}) as CreateStream
